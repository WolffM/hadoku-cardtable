/**
 * `/api/replays` — contract 2 of `docs/planning/wave77-2026-10-27.md` §C.
 *
 *   GET /api/replays?limit=20   → 200 { replays: ReplaySummary[] }   newest first, each with its `pace`,
 *                                 and each seat named as its holder is now where the recording kept their userId
 *       &humans=only            → only games between two people (the front page's: no AI seat, and
 *                                 never a recording whose seats it cannot tell)
 *   GET /api/replays/stored?ids=<matchId,…>
 *                               → 200 { stored: string[] }   which of these (≤ 50) the caller could open
 *                                 at `/:matchId` now, in the order asked | 400 for any id that is not one
 *   GET /api/replays/:matchId   → 200 { header, envs, presence, relays, end } | 404
 *
 * Reads `CARDTABLE_RECORDINGS_DIR` — never the live recorder's in-memory
 * state, so this answers the same way across a restart. The list and a
 * replay's people are answered from an index of every recording's row
 * ({@link openReplayIndex}), read once at boot and again, one recording at a
 * time, whenever a writer of the directory says that recording changed
 * (`@hadoku/game-server/play/recording/changes`): a request does no disk work.
 * A row is read a line at a time without keeping every envelope in memory: it
 * needs the header and the end, not the body. The detail route is the one
 * place a whole stream is read.
 *
 * Mounted on `api`, which is already behind `requireMinTier` (member tier) —
 * same gate as every other `/api` route; `isAdmin` only decides whether a
 * testing room's rows are in the list at all, the same rule `http/rooms.ts`
 * applies to the room list itself. A game's replay is the watcher channel's stream, every hand face
 * up, so it is also withheld from the game's own players while their series may still go on
 * (`Lobby.stillPlaying`): a Bo3's game 1 is a hidden hand in games 2 and 3.
 */

import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { createGunzip } from 'node:zlib';
import type { Request, Response, Router } from 'express';
import { Router as makeRouter } from 'express';
import { MATCH_ID_PATTERN } from '@wolffm/prefs-client/games';

import { isAdmin } from '@hadoku/game-server/edge-auth';
import { httpCaller } from '@hadoku/game-server/http/request';
import type { JsonLog } from '@hadoku/service-kernel/log';
import { onRecordingChanged } from '@hadoku/game-server/play/recording/changes';
import { ACTIONS_SUFFIX, PUBLIC_SUFFIX, recordingOf } from '@hadoku/game-server/play/recording/retention';
import { PUBLIC_VERSION, type ActionsEndLine, type PublicEndLine, type PublicEnvLine, type PublicPresenceLine, type PublicRelayLine } from '@hadoku/game-server/play/recording/writer';
import { REPLAY_BODY_VERSION, type PersonFace } from '@hadoku/shared';
import { faceOfPerson, SCREEN_WAIT_MS, type People, type Person } from '@hadoku/game-server/people';
import type { ArtIds } from '../play/art-ids.js';
import { restampWatcherFrame, type StateFrame, type WireObj } from '../play/visibility.js';

interface PublicHeaderLine {
	t: 'header';
	v: number;
	matchId: string;
	roomId: string | null;
	players: [string, string];
	ai: [boolean, boolean];
	decks: unknown[];
	art?: unknown[];
	startedAt: string;
}

interface ActionsHeaderLine {
	t: 'header';
	matchId: string;
	roomId: string | null;
	pin: string | null;
	bridge: string;
	server: string;
	startedAt: string;
	spec: unknown;
}

export type RebuildResult = { header: PublicHeaderLine; envs: { at: number; env: unknown }[]; end: PublicEndLine } | null;

export interface ReplaysDeps {
	/** `CARDTABLE_RECORDINGS_DIR`, resolved — the same directory the recorder writes to. */
	dir: string;
	/** Is this room's recording hidden from a non-admin, same rule as `http/rooms.ts`'s own testing-room guard? */
	isTesting(roomId: string | null): boolean;
	/** See `Lobby.stillPlaying`. Absent: no game is withheld from its players. */
	stillPlaying?(matchId: string, caller: string): boolean;
	/** Lane D's own check, injected. Absent: a match with no public stream always answers `source: 'none'`/404. */
	canRebuild?(header: ActionsHeaderLine): boolean;
	/** Lane D's own rebuild, injected. */
	rebuild?(matchId: string): Promise<RebuildResult>;
	/**
	 * The art resolver a match whose seats played these `.dck` texts was recorded with
	 * (`createArtIds(catalog, decks)`, as the recorder makes it). Absent: a recording from before
	 * faces carried their art is served as it was written.
	 */
	artIds?(decks: readonly (string | null)[]): ArtIds;
	/** Who played, looked up when a replay is watched (`GET /:matchId/people`). Absent: nobody is. */
	people?: People;
	log?: JsonLog;
}

/** A replay's people: who they are now can change, so this is not cached like the replay itself. */
const PEOPLE_CACHE = 'private, max-age=60';

/** Each seat holder's userId from a public stream's end line. */
function publicUsers(end: PublicEndLine | null): { seat: number; userId: string }[] {
	return (end?.t === 'end' ? (end.seats ?? []) : []).flatMap((s) => (s.userId === undefined ? [] : [{ seat: s.seat, userId: s.userId }]));
}

/** Each seat holder's userId from an action log's end line (`users`, by seat). */
function actionUsers(end: ActionsEndLine | null): { seat: number; userId: string }[] {
	return (end?.t === 'end' ? (end.users ?? []) : []).flatMap((userId, seat) => (userId === null ? [] : [{ seat, userId }]));
}

/** The end line as it leaves the server: its seats' userIds stay on disk. */
function withoutUsers(end: PublicEndLine): PublicEndLine {
	return end.seats === undefined ? end : { ...end, seats: end.seats.map(({ userId: _userId, ...seat }) => seat) };
}

/**
 * A finished match's replay never changes, so a browser keeps it: the front page's second visit draws
 * its card from the cache. `private`, never `public`: every `/api` answer is friend-gated, and a shared
 * cache in front of the gate must not hold one.
 *
 * Kept for good only under the current {@link REPLAY_BODY_VERSION}: what the server serves for a
 * recording does change (v2 laid art on faces recorded without it), and a body a browser holds as
 * immutable is never asked about again. A v1 body cached that way kept the operator's replays artless
 * after the server had fixed them. Anything else (an old bundle, no `?v=`) revalidates every time.
 */
const REPLAY_CACHE = 'private, max-age=31536000, immutable';
const REPLAY_REVALIDATE = 'private, no-cache';

function replayCache(req: Request): string {
	return req.query.v === String(REPLAY_BODY_VERSION) ? REPLAY_CACHE : REPLAY_REVALIDATE;
}
/** The list changes with every finished match: short-lived. */
const LIST_CACHE = 'private, max-age=15';
/** What a viewer may report about a replay it could not play (`POST /api/replays/report`). */
const REPORT_KINDS: ReadonlySet<string> = new Set(['load-failed', 'player-error', 'replay-art']);
const REPORT_MAX_CHARS = 2_000;
const REPORTS_PER_MINUTE = 30;

const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 100;
/** At most this many ids in one `GET /stored`: a page of stats rows. */
const MAX_STORED_IDS = 50;
/** `newMatchId` (`match.ts`) mints `m-<12 hex>`; this is generous around that so a param that is not one never becomes a path segment. */
const MATCH_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A gap between two frames longer than this is someone thinking, not something happening. */
export const WAIT_GAP_MS = 5_000;
/** The writer puts `t` then `at` first (`writer.ts`), so a frame's time is read without parsing its envelope. */
const ENV_AT = /^\{"t":"env","at":(\d+)/;

/** How busy a recording is: its frames, how long they span, and how much of that was gaps over {@link WAIT_GAP_MS}. */
export interface ReplayPace {
	envs: number;
	durationMs: number;
	waitMs: number;
}

/** Each non-empty line of a gzip JSONL file, in order, streamed: rejects on any read or gunzip error. */
function eachLine(path: string, onLine: (line: string) => void): Promise<void> {
	return new Promise((resolve, reject) => {
		const input = createReadStream(path);
		const gunzip = createGunzip();
		input.on('error', reject);
		gunzip.on('error', reject);
		const rl = createInterface({ input: input.pipe(gunzip), crlfDelay: Infinity });
		// readline re-emits its input's error on itself: unheard, a corrupt file is an uncaught exception.
		rl.on('error', reject);
		rl.on('line', (line) => {
			if (line !== '') onLine(line);
		});
		rl.on('close', () => resolve());
	});
}

/**
 * A gzip JSONL file's first line and last, never the whole body, and the recording's
 * {@link ReplayPace} on the way past.
 */
async function firstAndLastLine(path: string): Promise<{ first: string; last: string; pace: ReplayPace } | null> {
	let first: string | null = null;
	let last: string | null = null;
	const pace: ReplayPace = { envs: 0, durationMs: 0, waitMs: 0 };
	let startAt: number | null = null;
	let prevAt = 0;
	await eachLine(path, (line) => {
		first ??= line;
		last = line;
		const at = ENV_AT.exec(line);
		if (at === null) return;
		const ms = Number(at[1]);
		startAt ??= ms;
		if (ms - prevAt > WAIT_GAP_MS && pace.envs > 0) pace.waitMs += ms - prevAt;
		prevAt = ms;
		pace.envs += 1;
		pace.durationMs = ms - startAt;
	});
	return first === null || last === null ? null : { first, last, pace };
}

/** Every line, in order — the detail route needs the whole stream. */
async function allLines(path: string): Promise<string[]> {
	const lines: string[] = [];
	await eachLine(path, (line) => lines.push(line));
	return lines;
}

/** The two state frames a watcher stream's faces ride in. */
const STATE_METHODS: ReadonlySet<string> = new Set(['setGameView', 'applyDelta']);
/** How many envelopes {@link withRecordedArt} folds between turns of the event loop: a few milliseconds' work. */
const STAMP_SLICE = 100;

/**
 * A recording from before the server stamped each face's art (v0.57.0) drew its art by name in the
 * browser, which no longer looks anything up: its faces get the art the live watcher is sent now,
 * folded in order the way the watcher's own projector folds them, and its header's `{ name, set }`
 * list becomes the ids the preload asks for. A stream that already carries art is served as it was.
 */
async function withRecordedArt(header: PublicHeaderLine, envs: { at: number; env: unknown }[], art: ArtIds): Promise<{ header: PublicHeaderLine; envs: { at: number; env: unknown }[] }> {
	const named = (header.art ?? []).filter((entry): entry is { name: string; set?: string | null } => typeof entry === 'object' && entry !== null && typeof (entry as { name?: unknown }).name === 'string');
	const ids = named.length === 0 ? header.art : [...new Set([...(header.art ?? []).filter((entry) => typeof entry === 'string'), ...named.flatMap((c) => art.images(c.name, c.set ?? null))])];
	const state = new Map<string, WireObj>();
	const stamped: { at: number; env: unknown }[] = [];
	for (const { at, env } of envs) {
		// A long game's fold is tens of milliseconds: given back to the event loop a slice at a time.
		if (stamped.length % STAMP_SLICE === STAMP_SLICE - 1) await new Promise((resolve) => setImmediate(resolve));
		const frame = (env as { frame?: { kind?: string; method?: string } } | null)?.frame;
		const out = frame?.kind !== 'notify' || !STATE_METHODS.has(frame.method ?? '') ? frame : restampWatcherFrame(state, frame as StateFrame, art);
		stamped.push(out === frame ? { at, env } : { at, env: { ...(env as object), frame: out } });
	}
	return { header: ids === header.art ? header : { ...header, art: ids }, envs: stamped };
}

/** The `.dck` texts an action log's spec says each seat played; none when there is no log to say. */
function specDecks(actionsHeader: ActionsHeaderLine | null): (string | null)[] {
	const seats = (actionsHeader?.spec as { seats?: { deck?: unknown }[] } | undefined)?.seats;
	return Array.isArray(seats) ? seats.map((seat) => (typeof seat.deck === 'string' ? seat.deck : null)) : [];
}

function parseJson<T>(text: string): T | null {
	try {
		return JSON.parse(text) as T;
	} catch {
		return null;
	}
}

interface Row {
	matchId: string;
	hasPublic: boolean;
	hasActions: boolean;
}

/** {@link withRecordedArt} with the art ids the match's own decks resolve, read from its action log while that is kept. */
async function recordedArt(
	row: Row,
	header: PublicHeaderLine,
	envs: { at: number; env: unknown }[],
	artIds: NonNullable<ReplaysDeps['artIds']>,
	dir: string,
): Promise<{ header: PublicHeaderLine; envs: { at: number; env: unknown }[] }> {
	const read = row.hasActions ? await firstAndLastLine(join(dir, `${row.matchId}${ACTIONS_SUFFIX}`)) : null;
	return withRecordedArt(header, envs, artIds(specDecks(read === null ? null : parseJson<ActionsHeaderLine>(read.first))));
}

/** What the list says of a recording's header; its art and decks' cards stay on disk. */
type ListedHeader = Pick<PublicHeaderLine, 'matchId' | 'roomId' | 'players' | 'ai' | 'decks' | 'startedAt'>;
type Summary = { header: ListedHeader; seatsKnown: boolean; endedAt: string | null; winner: 0 | 1 | null; source: 'stream' | 'rebuild' | 'none'; pace: ReplayPace | null; users: { seat: number; userId: string }[] };

const listed = (h: ListedHeader): ListedHeader => ({ matchId: h.matchId, roomId: h.roomId, players: h.players, ai: h.ai, decks: h.decks, startedAt: h.startedAt });

/** A recording's list row, read from its files; null when neither is one (an older stream and no action log, or no header). */
async function readRow(dir: string, row: Row, canRebuild: (header: ActionsHeaderLine) => boolean): Promise<Summary | null> {
	if (row.hasPublic) {
		const read = await firstAndLastLine(join(dir, `${row.matchId}${PUBLIC_SUFFIX}`));
		const header = read === null ? null : parseJson<PublicHeaderLine>(read.first);
		// An older stream draws no hand: it is no replay, but its action log may still rebuild one.
		if (header !== null && header.v === PUBLIC_VERSION) {
			const end = read === null ? null : parseJson<PublicEndLine>(read.last);
			return { header: listed(header), seatsKnown: true, endedAt: end?.t === 'end' ? end.endedAt : null, winner: end?.t === 'end' ? end.winner : null, source: 'stream', pace: read === null ? null : read.pace, users: publicUsers(end) };
		}
	}
	if (!row.hasActions) return null;
	const read = await firstAndLastLine(join(dir, `${row.matchId}${ACTIONS_SUFFIX}`));
	const actionsHeader = read === null ? null : parseJson<ActionsHeaderLine>(read.first);
	if (actionsHeader === null) return null;
	// A rebuildable row's players/ai are not otherwise known without rebuilding it; the
	// list still names it from what the action log's own spec carries, decks withheld
	// (the action log's `spec` holds the raw `.dck` text, which this route never reads out).
	const spec = actionsHeader.spec as { seats?: { name: string; ai: boolean }[] } | undefined;
	const seats = Array.isArray(spec?.seats) && spec.seats.length === 2 ? spec.seats : null;
	const header: ListedHeader = {
		matchId: actionsHeader.matchId,
		roomId: actionsHeader.roomId,
		players: seats === null ? ['', ''] : [seats[0]!.name, seats[1]!.name],
		ai: seats === null ? [false, false] : [seats[0]!.ai, seats[1]!.ai],
		decks: [null, null],
		startedAt: actionsHeader.startedAt,
	};
	const end = read === null ? null : parseJson<ActionsEndLine>(read.last);
	// Whether this server's Forge can rebuild it is fixed for the process: asked once, as it is read.
	return { header, seatsKnown: seats !== null, endedAt: end?.t === 'end' ? end.endedAt : null, winner: null, source: canRebuild(actionsHeader) ? 'rebuild' : 'none', pace: null, users: actionUsers(end) };
}

/** A recording as the index holds it: which of its files are on disk, and its list row. */
interface Indexed {
	row: Row;
	summary: Summary;
}

/** How many recordings the boot index reads at once: libuv's pool is four threads, and a live match's disk work shares it. */
const INDEX_READS = 2;

const present = (path: string): Promise<boolean> => stat(path).then(() => true, (err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? false : Promise.reject(err)));

/**
 * Every recording's row, by its own id (`<matchId>`, or an earlier epoch's `<matchId>-e<N>`), in
 * memory. Built once at boot, a few files at a time, off the event loop; then each recording a writer
 * says changed (`onRecordingChanged`) is read again, alone, after any read of it already under way. A
 * restart rebuilds it. One that is no replay, or cannot be read (logged), is not held: every route
 * answers it as missing. `ready` settles once the boot read is done, whatever it found.
 */
function openReplayIndex(dir: string, canRebuild: (header: ActionsHeaderLine) => boolean, log: JsonLog): { ready: Promise<void>; entries(): IterableIterator<[string, Indexed]>; get(id: string): Indexed | undefined } {
	const entries = new Map<string, Indexed>();
	const reading = new Map<string, Promise<void>>();
	const read = async (id: string): Promise<void> => {
		try {
			const [hasPublic, hasActions] = await Promise.all([present(join(dir, `${id}${PUBLIC_SUFFIX}`)), present(join(dir, `${id}${ACTIONS_SUFFIX}`))]);
			const row = { matchId: id, hasPublic, hasActions };
			const summary = hasPublic || hasActions ? await readRow(dir, row, canRebuild) : null;
			if (summary === null) entries.delete(id);
			else entries.set(id, { row, summary });
		} catch (err) {
			entries.delete(id);
			log({ evt: 'replay-list-read-failed', matchId: id, error: (err as Error).message });
		}
	};
	const refresh = (id: string): Promise<void> => {
		const next = (reading.get(id) ?? Promise.resolve()).then(() => read(id));
		reading.set(id, next);
		void next.finally(() => reading.get(id) === next && reading.delete(id));
		return next;
	};
	// Heard from before the directory is listed, so a write during the boot read is never missed.
	onRecordingChanged(dir, (id) => void refresh(id));
	const ready = (async () => {
		const started = Date.now();
		const names = await readdir(dir).catch((err: NodeJS.ErrnoException) => {
			if (err.code !== 'ENOENT') log({ evt: 'replay-dir-read-failed', dir, error: err.message });
			return [];
		});
		const ids = [...new Set(names.flatMap((name) => recordingOf(name)?.id ?? []))];
		let next = 0;
		await Promise.all(Array.from({ length: INDEX_READS }, async () => {
			while (next < ids.length) await refresh(ids[next++]!);
		}));
		log({ evt: 'replay-index-built', recordings: entries.size, ms: Date.now() - started });
	})();
	return { ready, entries: () => entries.entries(), get: (id) => entries.get(id) };
}

export function attachReplays(api: Router, deps: ReplaysDeps): void {
	const log = deps.log ?? (() => undefined);
	const replays = makeRouter();
	const index = openReplayIndex(deps.dir, (header) => deps.canRebuild?.(header) ?? false, log);
	/** A recording the index holds, once the boot read is done; never a path for an id that is not one. */
	const indexed = async (matchId: string): Promise<Indexed | undefined> => {
		if (!MATCH_ID_RE.test(matchId)) return undefined;
		await index.ready;
		return index.get(matchId);
	};
	/** Whether this caller may not see this game's replay: a testing room's, to a non-admin, or their own series' while it goes on. */
	const hiddenFrom = (req: Request, header: { matchId: string; roomId: string | null }): boolean =>
		(!isAdmin(req) && deps.isTesting(header.roomId)) || (deps.stillPlaying?.(header.matchId, httpCaller(req)) ?? false);

	/** Each of these people's display name now (R12); one the lookup cannot name is absent, and keeps the name it was recorded with. */
	const namesNow = async (userIds: readonly string[]): Promise<Map<string, string>> => {
		if (deps.people === undefined || userIds.length === 0) return new Map();
		const found = await deps.people.resolve([...new Set(userIds)], { within: SCREEN_WAIT_MS });
		return new Map([...found].flatMap(([id, person]) => (person.name === null ? [] : [[id, person.name] as const])));
	};

	replays.get('/', async (req: Request, res: Response) => {
		const limitParam = Number(req.query.limit ?? DEFAULT_LIST_LIMIT);
		const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(Math.floor(limitParam), MAX_LIST_LIMIT) : DEFAULT_LIST_LIMIT;
		const humansOnly = req.query.humans === 'only';

		await index.ready;
		// Named by the row's own id: an earlier epoch's header carries the match's id (`<id>-e<N>` is the file's).
		const summaries = [...index.entries()].map(([id, { summary }]) => ({ ...summary, id }));

		// A recording that cannot be played is not offered (wave 81): the worst case is no replay.
		const people = (s: (typeof summaries)[number]): boolean => s.seatsKnown && !s.header.ai[0] && !s.header.ai[1];
		const visible = summaries.filter((s) => s.source !== 'none' && !hiddenFrom(req, s.header) && (!humansOnly || people(s)));
		visible.sort((a, b) => (a.header.startedAt < b.header.startedAt ? 1 : a.header.startedAt > b.header.startedAt ? -1 : 0));
		const shown = visible.slice(0, limit);
		const now = await namesNow(shown.flatMap((s) => s.users.map((u) => u.userId)));
		res.set('Cache-Control', LIST_CACHE);
		res.json({
			replays: shown.map((s) => ({
				// The file's own id: a restored match's earlier epoch (`<matchId>-e<N>`) keeps the match's id in its header.
				matchId: s.id,
				roomId: s.header.roomId,
				players: s.header.players.map((name, seat) => {
					const userId = s.users.find((u) => u.seat === seat)?.userId;
					return (userId === undefined ? undefined : now.get(userId)) ?? name;
				}) as [string, string],
				decks: s.header.decks,
				startedAt: s.header.startedAt,
				endedAt: s.endedAt,
				winner: s.winner,
				source: s.source,
				pace: s.pace,
			})),
		});
	});

	/**
	 * `GET /stored?ids=<matchId,…>` → `{ stored }`: the ids, of these, that `GET /:matchId` would serve
	 * this caller now (a finished stream, or a log this server can rebuild, neither hidden from them),
	 * in the order asked. Each id is the stats store's own match id, resolved as the detail route
	 * resolves it (an earlier epoch is its `<matchId>-e<N>`), from the index alone.
	 */
	replays.get('/stored', async (req: Request, res: Response) => {
		const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
		if (ids.length === 0 || ids.length > MAX_STORED_IDS || !ids.every((id) => MATCH_ID_PATTERN.test(id))) {
			res.status(400).json({ error: `ids is 1 to ${String(MAX_STORED_IDS)} comma-separated match ids` });
			return;
		}
		await index.ready;
		const opens = (s: Summary): boolean => (s.source === 'stream' ? s.endedAt !== null : s.source === 'rebuild' && deps.rebuild !== undefined);
		const stored = [...new Set(ids)].filter((id) => {
			const summary = index.get(id)?.summary;
			return summary !== undefined && opens(summary) && !hiddenFrom(req, summary.header);
		});
		res.set('Cache-Control', LIST_CACHE);
		res.json({ stored });
	});

	// A viewer's trouble with a replay, in the server log: the board shows none, so this is where it is seen.
	let reports = { minute: 0, count: 0 };
	replays.post('/report', (req: Request, res: Response) => {
		const body = (req.body ?? {}) as { what?: unknown; matchId?: unknown; ui?: unknown; detail?: unknown };
		const detail = typeof body.detail === 'object' && body.detail !== null && !Array.isArray(body.detail) ? body.detail : {};
		if (typeof body.what !== 'string' || !REPORT_KINDS.has(body.what) || JSON.stringify(detail).length > REPORT_MAX_CHARS) {
			res.status(400).json({ error: 'a report is { what, matchId, ui, detail } with a known what' });
			return;
		}
		const minute = Math.floor(Date.now() / 60_000);
		reports = reports.minute === minute ? { minute, count: reports.count + 1 } : { minute, count: 1 };
		if (reports.count <= REPORTS_PER_MINUTE) {
			const matchId = typeof body.matchId === 'string' && MATCH_ID_RE.test(body.matchId) ? body.matchId : null;
			log({ evt: 'replay-report', what: body.what, matchId, ui: typeof body.ui === 'string' ? body.ui.slice(0, 40) : null, detail });
		}
		res.status(204).end();
	});

	/**
	 * `GET /:matchId/people` → `{ people: { [seat]: { name?, avatarId?, look? } } }`: each seat holder
	 * as they are now (R12), from the userId the recording kept beside their seat. A seat with no
	 * userId (the AI, a recording from before it was kept) is absent, and the replay draws it from
	 * what it recorded.
	 */
	replays.get('/:matchId/people', async (req: Request, res: Response) => {
		const matchId = String(req.params.matchId);
		// The stream's own roster while it is kept; after, the action log's `users` (a rebuilt replay).
		const summary = (await indexed(matchId))?.summary;
		if (summary === undefined || hiddenFrom(req, summary.header)) {
			res.status(404).json({ error: 'no such replay' });
			return;
		}
		const seats = summary.users;
		const found = deps.people === undefined || seats.length === 0 ? new Map<string, Person>() : await deps.people.resolve(
						seats.map((s) => s.userId),
						{ within: SCREEN_WAIT_MS },
					);
		const people: Record<string, { name?: string } & PersonFace> = {};
		for (const { seat, userId } of seats) {
			const person = found.get(userId);
			if (person !== undefined) people[String(seat)] = { ...(person.name === null ? {} : { name: person.name }), ...faceOfPerson(person) };
		}
		res.set('Cache-Control', PEOPLE_CACHE);
		res.json({ people });
	});

	replays.get('/:matchId', async (req: Request, res: Response) => {
		const matchId = String(req.params.matchId);
		const publicPath = join(deps.dir, `${matchId}${PUBLIC_SUFFIX}`);
		const row = (await indexed(matchId))?.row;
		if (row === undefined) {
			res.status(404).json({ error: 'no such replay' });
			return;
		}
		try {
			const lines = row.hasPublic ? await allLines(publicPath) : [];
			const header = parseJson<PublicHeaderLine>(lines[0] ?? '');
			if (header !== null && header.v === PUBLIC_VERSION) {
				const end = parseJson<PublicEndLine>(lines[lines.length - 1] ?? '');
				if (header.t !== 'header' || end === null || end.t !== 'end') {
					res.status(404).json({ error: 'replay file is corrupt' });
					return;
				}
				if (hiddenFrom(req, header)) {
					res.status(404).json({ error: 'no such replay' });
					return;
				}
				const body = lines.slice(1, -1).map((l) => parseJson<PublicEnvLine | PublicPresenceLine | PublicRelayLine>(l));
				const envs = body.filter((l): l is PublicEnvLine => l !== null && l.t === 'env').map((l) => ({ at: l.at, env: l.env }));
				const presence = body
					.filter((l): l is PublicPresenceLine => l !== null && l.t === 'presence')
					.map((l) => ({ at: l.at, seat: l.seat, playerId: l.playerId, presence: l.presence }));
				const relays = body.filter((l): l is PublicRelayLine => l !== null && l.t === 'relay').map((l) => ({ at: l.at, event: l.event, echo: l.echo }));
				const stamped = deps.artIds === undefined || lines.some((l) => l.includes('"ScryfallId"')) ? null : await recordedArt(row, header, envs, deps.artIds, deps.dir);
				res.set('Cache-Control', replayCache(req));
				res.json({ header: stamped?.header ?? header, envs: stamped?.envs ?? envs, presence, relays, end: withoutUsers(end) });
				return;
			}
			if (!row.hasActions) {
				res.status(404).json({ error: 'no such replay' });
				return;
			}
			const actionsLines = await allLines(join(deps.dir, `${matchId}${ACTIONS_SUFFIX}`));
			const actionsHeader = parseJson<ActionsHeaderLine>(actionsLines[0] ?? '');
			if (actionsHeader === null || hiddenFrom(req, actionsHeader)) {
				res.status(404).json({ error: 'no such replay' });
				return;
			}
			if (deps.rebuild === undefined || !(deps.canRebuild?.(actionsHeader) ?? false)) {
				res.status(404).json({ error: 'this replay can no longer be rebuilt' });
				return;
			}
			const result = await deps.rebuild(matchId);
			if (result === null) {
				res.status(404).json({ error: 'rebuild failed' });
				return;
			}
			res.set('Cache-Control', replayCache(req));
			res.json(result);
		} catch (err) {
			log({ evt: 'replay-detail-read-failed', matchId, error: (err as Error).message });
			res.status(404).json({ error: 'no such replay' });
		}
	});

	api.use('/replays', replays);
}

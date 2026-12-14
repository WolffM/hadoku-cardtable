/**
 * `/api/replays`: a game's finished matches, listed and served from its recordings directory.
 *
 *   GET /api/replays?limit=20   → 200 { replays: row[] }   newest first, each with its `pace`,
 *                                 and each seat named as its holder is now where the recording kept their userId
 *       &humans=only            → only games no AI seat played (and never a recording whose seats it
 *                                 cannot tell)
 *   GET /api/replays/stored?ids=<matchId,…>
 *                               → 200 { stored: string[] }   which of these (≤ 50) the caller could open
 *                                 at `/:matchId` now, in the order asked | 400 for any id that is not one
 *   GET /api/replays/:matchId/people
 *                               → 200 { people: { [seat]: { name?, avatarId?, look? } } } | 404
 *   GET /api/replays/:matchId   → 200 { header, envs, presence, relays, end } | 404
 *
 * The game says what it serves ({@link ReplayHooks}): the `header` a replay's body carries, the
 * fields a list row carries between its `roomId` and its `startedAt`, and the version of what it
 * serves. Everything else is the recording's own, whatever the game.
 *
 * Reads the recordings directory, never the live recorder's in-memory state, so this answers the
 * same way across a restart. The list and a replay's people are answered from an index of every
 * recording's row ({@link openReplayIndex}), built at boot and read again, one recording at a time,
 * whenever a writer of the directory says that recording changed (`changes.ts`): a request does no
 * disk work. A row is read a line at a time without keeping every envelope in memory: it needs the
 * header and the end, not the body. The detail route is the one place a whole stream is read. The
 * index is saved beside the recordings ({@link REPLAY_INDEX_FILE}), so a boot reads only the
 * recordings that changed while the server was down.
 *
 * Mounted on `api`, which is already behind `requireMinTier`, the same gate as every other `/api`
 * route; `isAdmin` only decides whether a testing room's rows are in the list at all, the same rule
 * the room list applies to the rooms themselves. A game's replay is the watcher channel's stream,
 * every hand face up, so it is also withheld from the game's own players while their series may still
 * go on (`stillPlaying`): a best-of-three's game 1 is a hidden hand in games 2 and 3.
 */

import { randomUUID } from 'node:crypto';
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Request, Response, Router } from 'express';
import { Router as makeRouter } from 'express';
import { MATCH_ID_PATTERN } from '@wolffm/prefs-client/games';
import type { PersonFace } from '@hadoku/platform-wire/look';
import type { JsonLog } from '@hadoku/service-kernel/log';

import { isAdmin } from '../../edge-auth.js';
import { httpCaller } from '../../http/request.js';
import { refuse } from '../../http/room-core.js';
import { faceOfPerson, SCREEN_WAIT_MS, type People, type Person } from '../../people.js';
import { onRecordingChanged } from './changes.js';
import { ACTIONS_SUFFIX, PUBLIC_SUFFIX, recordingOf } from './retention.js';
import { eachLine, readActionsHeader, readLines, readPublicHeader, type ActionsEndLine, type ActionsHeader, type PublicEndLine, type PublicEnvLine, type PublicPresenceLine, type PublicRelayLine, type RecordedHeader } from './writer.js';

/** A rebuilt replay: its `header` is the stream's own first line, read through `readPublicHeader` as a file's is. */
export type RebuildResult = { header: unknown; envs: { at: number; env: unknown }[]; end: PublicEndLine } | null;

export interface ReplaysDeps {
	/** The recordings directory, resolved: the same directory the recorder writes to. */
	dir: string;
	/** Is this room's recording hidden from a non-admin, by the same rule as the room list's own testing-room guard? */
	isTesting(roomId: string | null): boolean;
	/** Whether this caller's series with this match may still go on. Absent: no game is withheld from its players. */
	stillPlaying?(matchId: string, caller: string): boolean;
	/** Whether this server can rebuild a match from its action log. Absent: a match with no public stream always answers `source: 'none'`/404. */
	canRebuild?(header: ActionsHeader): boolean;
	/** Rebuilds a match's public stream from its action log. */
	rebuild?(matchId: string): Promise<RebuildResult>;
	/** Who played, looked up when a replay is listed or watched. Absent: nobody is. */
	people?: People;
	log?: JsonLog;
}

/** What a game serves of its recordings. */
export interface ReplayHooks {
	/** The `header` of a replay's body, from its recording's header: a stream's own, or a rebuild's. */
	served(header: RecordedHeader): unknown;
	/**
	 * A list row's game fields, from its recording's header with each seat named as its holder is now.
	 * A row only an action log names (its stream gone) has `game: null`, and no seats where the log's
	 * spec could not tell them.
	 */
	row(header: RecordedHeader): Record<string, unknown>;
	/** The version of what `served` makes: a body asked for as `?v=<this>` is kept by the browser for good. Bump it whenever a served body would differ. */
	bodyVersion: number;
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
 * its card from the cache. `private`, never `public`: every `/api` answer is gated, and a shared
 * cache in front of the gate must not hold one.
 *
 * Kept for good only under the game's current {@link ReplayHooks.bodyVersion}: what the server serves
 * for a recording does change, and a body a browser holds as immutable is never asked about again.
 * Anything else (an old bundle, no `?v=`) revalidates every time.
 */
const REPLAY_CACHE = 'private, max-age=31536000, immutable';
const REPLAY_REVALIDATE = 'private, no-cache';

/** The list changes with every finished match: short-lived. */
const LIST_CACHE = 'private, max-age=15';

const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 100;
/** At most this many ids in one `GET /stored`: a page of stats rows. */
const MAX_STORED_IDS = 50;
/** A match id is `m-<12 hex>`; this is generous around that so a param that is not one never becomes a path segment. */
const MATCH_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A gap between two frames longer than this is someone thinking, not something happening. */
export const WAIT_GAP_MS = 5_000;
/** The writer puts `t` then `at` first (`writer.ts`), so a frame's time is read without parsing its envelope. */
const ENV_AT = /^\{"t":"env","at":(\d+)/;

/** How busy a recording is: its frames, how long they span, and how much of that was gaps over {@link WAIT_GAP_MS}. */
interface ReplayPace {
	envs: number;
	durationMs: number;
	waitMs: number;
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

/**
 * A recording's list row as its files say it. `rebuildFrom` is null for a stream, and for a row only an
 * action log names it is that log's header: whether this server can rebuild it is decided from it when
 * the row is indexed ({@link withSource}), never saved, because a deploy that moves the Forge pin or the
 * bridge changes the answer for a file that did not change.
 */
type FileRow = { header: RecordedHeader; seatsKnown: boolean; endedAt: string | null; winner: PublicEndLine['winner']; pace: ReplayPace | null; users: { seat: number; userId: string }[]; rebuildFrom: ActionsHeader | null };

type Summary = FileRow & { source: 'stream' | 'rebuild' | 'none' };

/** A recording's list row, read from its files; null when neither is one (an older stream and no action log, or no header). */
async function readRow(dir: string, row: Row): Promise<FileRow | null> {
	if (row.hasPublic) {
		const read = await firstAndLastLine(join(dir, `${row.matchId}${PUBLIC_SUFFIX}`));
		const header = read === null ? null : readPublicHeader(parseJson<unknown>(read.first));
		// An older stream draws no hand: it is no replay, but its action log may still rebuild one.
		if (header !== null) {
			const end = read === null ? null : parseJson<PublicEndLine>(read.last);
			return { header, seatsKnown: true, endedAt: end?.t === 'end' ? end.endedAt : null, winner: end?.t === 'end' ? end.winner : null, pace: read === null ? null : read.pace, users: publicUsers(end), rebuildFrom: null };
		}
	}
	if (!row.hasActions) return null;
	const read = await firstAndLastLine(join(dir, `${row.matchId}${ACTIONS_SUFFIX}`));
	const actionsHeader = read === null ? null : readActionsHeader(parseJson<unknown>(read.first));
	if (actionsHeader === null) return null;
	// A rebuildable row's seats are not otherwise known without rebuilding it; the list still names
	// them from the action log's own spec, its game withheld (the spec holds what a rebuild plays, which
	// this route never reads out).
	const spec = actionsHeader.spec as { seats?: { name: string; ai: boolean }[] } | undefined;
	const seats = Array.isArray(spec?.seats) && spec.seats.length > 0 ? spec.seats.map(({ name, ai }) => ({ name, ai })) : null;
	const header: RecordedHeader = { matchId: actionsHeader.matchId, roomId: actionsHeader.roomId, seats: seats ?? [], game: null, startedAt: actionsHeader.startedAt };
	const end = read === null ? null : parseJson<ActionsEndLine>(read.last);
	return { header, seatsKnown: seats !== null, endedAt: end?.t === 'end' ? end.endedAt : null, winner: null, pace: null, users: actionUsers(end), rebuildFrom: actionsHeader };
}

/** Each of a recording's two files' identity (`ino:ctime:size`), public stream first; null where that file is not on disk. */
type Keys = [publicKey: string | null, actionsKey: string | null];

/** A recording as the index holds it: which of its files are on disk, as what, and its list row. */
interface Indexed {
	row: Row;
	keys: Keys;
	summary: Summary;
}

/** How many recordings the boot index reads at once: libuv's pool is four threads, and a live match's disk work shares it. */
const INDEX_READS = 2;

/**
 * A file's identity, or null when it is not there. Every writer replaces a recording by a rename (a new
 * inode) and nothing can set a ctime back, so a file whose identity is the one saved is the file that
 * was read.
 */
async function keyOf(path: string): Promise<string | null> {
	try {
		const s = await stat(path, { bigint: true });
		return `${s.ino}:${s.ctimeNs}:${s.size}`;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw err;
	}
}

const keysOf = (dir: string, id: string): Promise<Keys> => Promise.all([keyOf(join(dir, `${id}${PUBLIC_SUFFIX}`)), keyOf(join(dir, `${id}${ACTIONS_SUFFIX}`))]);

/** The saved index's file in the recordings directory: neither a recording nor a temp file to retention, the erase index or this one. */
export const REPLAY_INDEX_FILE = '.replay-index.json';
const REPLAY_INDEX_VERSION = 1;

/** The index on disk: each recording's id, its files' identities when they were read, and what they said. */
interface SavedIndex {
	v: number;
	rows: [id: string, keys: Keys, row: FileRow][];
}

/**
 * Every recording's row, by its own id (`<matchId>`, or an earlier epoch's `<matchId>-e<N>`), in
 * memory. Built at boot, off the event loop; then each recording a writer says changed
 * (`onRecordingChanged`) is read again, alone, after any read of it already under way, and the index is
 * saved before the writer's notice settles (an erase awaits it, so an erased userId leaves the saved
 * index with the erase). One that is no replay, or cannot be read (logged), is not held: every route
 * answers it as missing. `ready` settles once the boot index is built and saved, whatever it found.
 *
 * The boot starts from the saved index ({@link REPLAY_INDEX_FILE}) and reads again only a recording
 * whose files' identities are not the ones saved: a restart changes no file. Read whole, the archive
 * took 4 to 12 s on PPE's 933 recordings after every boot, and every replay request waited for it
 * (#346). A saved index that is missing, unreadable or of another version is an empty one.
 */
function openReplayIndex(dir: string, canRebuild: (header: ActionsHeader) => boolean, log: JsonLog): { ready: Promise<void>; entries(): IterableIterator<[string, Indexed]>; get(id: string): Indexed | undefined } {
	const entries = new Map<string, Indexed>();
	const reading = new Map<string, Promise<void>>();
	const indexPath = join(dir, REPLAY_INDEX_FILE);
	/** Saved rows the boot has not checked yet: kept in every save until it has, so a save mid-boot loses none. */
	let unchecked = new Map<string, [Keys, FileRow]>();
	let dirty = false;
	let saving: Promise<void> = Promise.resolve();

	/** Whether this server can rebuild a row only an action log names is fixed for the process: asked as the row is indexed. */
	const withSource = (file: FileRow): Summary => ({ ...file, source: file.rebuildFrom === null ? 'stream' : canRebuild(file.rebuildFrom) ? 'rebuild' : 'none' });
	const rowOf = (id: string, [publicKey, actionsKey]: Keys): Row => ({ matchId: id, hasPublic: publicKey !== null, hasActions: actionsKey !== null });

	const read = async (id: string): Promise<void> => {
		dirty = true;
		try {
			// Before the read: a file replaced after this is read with the identity of the one before, and read again at the next boot.
			const keys = await keysOf(dir, id);
			const row = rowOf(id, keys);
			const file = row.hasPublic || row.hasActions ? await readRow(dir, row) : null;
			if (file === null) entries.delete(id);
			else entries.set(id, { row, keys, summary: withSource(file) });
		} catch (err) {
			entries.delete(id);
			log({ evt: 'replay-list-read-failed', matchId: id, error: (err as Error).message });
		}
	};
	const refresh = (id: string): Promise<void> => {
		unchecked.delete(id);
		const next = (reading.get(id) ?? Promise.resolve()).then(() => read(id));
		reading.set(id, next);
		void next.finally(() => reading.get(id) === next && reading.delete(id));
		return next;
	};

	/** The saved index, or an empty one. */
	const load = async (): Promise<Map<string, [Keys, FileRow]>> => {
		const none = new Map<string, [Keys, FileRow]>();
		let text: string;
		try {
			text = await readFile(indexPath, 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log({ evt: 'replay-index-load-failed', error: (err as Error).message });
			return none;
		}
		const saved = parseJson<Partial<SavedIndex>>(text);
		if (saved?.v !== REPLAY_INDEX_VERSION || !Array.isArray(saved.rows)) return none;
		return new Map(saved.rows.map(([id, keys, row]) => [id, [keys, row]]));
	};

	/** Write the index whole (a temp file renamed over it), if it changed since the last save. Not flushed: one lost costs a boot its reads, nothing else. */
	const save = (): Promise<void> => {
		const next = saving.then(async () => {
			if (!dirty) return;
			dirty = false;
			const rows: SavedIndex['rows'] = [];
			for (const [id, [keys, row]] of unchecked) if (!entries.has(id)) rows.push([id, keys, row]);
			for (const [id, { keys, summary }] of entries) {
				const { source: _source, ...row } = summary;
				rows.push([id, keys, row]);
			}
			const tmp = `${indexPath}.${String(process.pid)}.${randomUUID()}.tmp`;
			try {
				await writeFile(tmp, JSON.stringify({ v: REPLAY_INDEX_VERSION, rows } satisfies SavedIndex));
				await rename(tmp, indexPath);
			} catch (err) {
				dirty = true;
				await rm(tmp, { force: true });
				throw err;
			}
		});
		// The chain outlives a failed save; that failure reaches the caller that asked for it.
		saving = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	};
	const saveLogged = (): Promise<void> => save().catch((err: unknown) => log({ evt: 'replay-index-save-failed', error: (err as Error).message }));

	// Heard from before the directory is listed, so a write during the boot is never missed.
	onRecordingChanged(dir, (id) => refresh(id).then(saveLogged));
	const ready = (async () => {
		const started = Date.now();
		const saved = await load();
		for (const [id, row] of saved) if (!entries.has(id) && !reading.has(id)) unchecked.set(id, row);
		const names = await readdir(dir).catch((err: NodeJS.ErrnoException) => {
			if (err.code !== 'ENOENT') log({ evt: 'replay-dir-read-failed', dir, error: err.message });
			return [];
		});
		const ids = [...new Set(names.flatMap((name) => recordingOf(name)?.id ?? []))];
		// Every identity at once: one awaited stat per recording in turn waits behind whatever else the boot is doing.
		const keyed = await Promise.all(ids.map((id) => keysOf(dir, id).then((keys) => [id, keys] as const, () => [id, null] as const)));
		const stale: string[] = [];
		for (const [id, keys] of keyed) {
			const kept = unchecked.get(id);
			unchecked.delete(id);
			// Read again since the boot began: what that read found stands.
			if (entries.has(id) || reading.has(id)) continue;
			if (kept === undefined || keys === null || kept[0][0] !== keys[0] || kept[0][1] !== keys[1]) {
				stale.push(id);
				continue;
			}
			try {
				entries.set(id, { row: rowOf(id, keys), keys, summary: withSource(kept[1]) });
			} catch {
				// A saved row this server cannot judge is read again, and a read that fails is logged there.
				stale.push(id);
			}
		}
		// Saved, but no longer in the directory: removed while the server was down.
		if (unchecked.size > 0) dirty = true;
		unchecked = new Map();
		let next = 0;
		await Promise.all(
			Array.from({ length: INDEX_READS }, async () => {
				while (next < stale.length) await refresh(stale[next++]!);
			}),
		);
		await saveLogged();
		log({ evt: 'replay-index-built', recordings: entries.size, read: stale.length, ms: Date.now() - started });
	})();
	return { ready, entries: () => entries.entries(), get: (id) => entries.get(id) };
}

export function attachReplays(api: Router, deps: ReplaysDeps & ReplayHooks): void {
	const log = deps.log ?? (() => undefined);
	const replays = makeRouter();
	const index = openReplayIndex(deps.dir, (header) => deps.canRebuild?.(header) ?? false, log);
	const replayCache = (req: Request): string => (req.query.v === String(deps.bodyVersion) ? REPLAY_CACHE : REPLAY_REVALIDATE);
	/** A recording the index holds, once the boot read is done; never a path for an id that is not one. */
	const indexed = async (matchId: string): Promise<Indexed | undefined> => {
		if (!MATCH_ID_RE.test(matchId)) return undefined;
		await index.ready;
		return index.get(matchId);
	};
	/** Whether this caller may not see this game's replay: a testing room's, to a non-admin, or their own series' while it goes on. */
	const hiddenFrom = (req: Request, header: { matchId: string; roomId: string | null }): boolean =>
		(!isAdmin(req) && deps.isTesting(header.roomId)) || (deps.stillPlaying?.(header.matchId, httpCaller(req)) ?? false);

	/** Each of these people's display name now; one the lookup cannot name is absent, and keeps the name it was recorded with. */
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

		// A recording that cannot be played is not offered: the worst case is no replay.
		const people = (s: (typeof summaries)[number]): boolean => s.seatsKnown && s.header.seats.every((seat) => !seat.ai);
		const visible = summaries.filter((s) => s.source !== 'none' && !hiddenFrom(req, s.header) && (!humansOnly || people(s)));
		visible.sort((a, b) => (a.header.startedAt < b.header.startedAt ? 1 : a.header.startedAt > b.header.startedAt ? -1 : 0));
		const shown = visible.slice(0, limit);
		const now = await namesNow(shown.flatMap((s) => s.users.map((u) => u.userId)));
		const namedNow = (s: (typeof shown)[number]): RecordedHeader => ({
			...s.header,
			seats: s.header.seats.map((seat, n) => {
				const userId = s.users.find((u) => u.seat === n)?.userId;
				return { ...seat, name: (userId === undefined ? undefined : now.get(userId)) ?? seat.name };
			}),
		});
		res.set('Cache-Control', LIST_CACHE);
		res.json({
			replays: shown.map((s) => ({
				// The file's own id: a restored match's earlier epoch (`<matchId>-e<N>`) keeps the match's id in its header.
				matchId: s.id,
				roomId: s.header.roomId,
				...deps.row(namedNow(s)),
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
		if (ids.length === 0 || ids.length > MAX_STORED_IDS || !ids.every((id) => MATCH_ID_PATTERN.test(id))) return refuse(res, 400, `ids is 1 to ${String(MAX_STORED_IDS)} comma-separated match ids`);
		await index.ready;
		const opens = (s: Summary): boolean => (s.source === 'stream' ? s.endedAt !== null : s.source === 'rebuild' && deps.rebuild !== undefined);
		const stored = [...new Set(ids)].filter((id) => {
			const summary = index.get(id)?.summary;
			return summary !== undefined && opens(summary) && !hiddenFrom(req, summary.header);
		});
		res.set('Cache-Control', LIST_CACHE);
		res.json({ stored });
	});

	/**
	 * `GET /:matchId/people` → `{ people: { [seat]: { name?, avatarId?, look? } } }`: each seat holder
	 * as they are now, from the userId the recording kept beside their seat. A seat with no userId (the
	 * AI, a recording from before it was kept) is absent, and the replay draws it from what it recorded.
	 */
	replays.get('/:matchId/people', async (req: Request, res: Response) => {
		const matchId = String(req.params.matchId);
		// The stream's own roster while it is kept; after, the action log's `users` (a rebuilt replay).
		const summary = (await indexed(matchId))?.summary;
		if (summary === undefined || hiddenFrom(req, summary.header)) return refuse(res, 404, 'no such replay');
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
		if (row === undefined) return refuse(res, 404, 'no such replay');
		try {
			const lines = row.hasPublic ? await readLines(publicPath) : [];
			const header = readPublicHeader(parseJson<unknown>(lines[0] ?? ''));
			if (header !== null) {
				const end = parseJson<PublicEndLine>(lines[lines.length - 1] ?? '');
				if (end === null || end.t !== 'end') return refuse(res, 404, 'replay file is corrupt');
				if (hiddenFrom(req, header)) return refuse(res, 404, 'no such replay');
				const body = lines.slice(1, -1).map((l) => parseJson<PublicEnvLine | PublicPresenceLine | PublicRelayLine>(l));
				const envs = body.filter((l): l is PublicEnvLine => l !== null && l.t === 'env').map((l) => ({ at: l.at, env: l.env }));
				const presence = body
					.filter((l): l is PublicPresenceLine => l !== null && l.t === 'presence')
					// The stream keeps no `matchId` on a presence line now (older ones do): served whole, as the live seat sent it.
					.map((l) => ({ at: l.at, seat: l.seat, playerId: l.playerId, presence: { matchId: header.matchId, ...(l.presence as object) } }));
				const relays = body.filter((l): l is PublicRelayLine => l !== null && l.t === 'relay').map((l) => ({ at: l.at, event: l.event, echo: l.echo }));
				res.set('Cache-Control', replayCache(req));
				res.json({ header: deps.served(header), envs, presence, relays, end: withoutUsers(end) });
				return;
			}
			if (!row.hasActions) return refuse(res, 404, 'no such replay');
			const actionsLines = await readLines(join(deps.dir, `${matchId}${ACTIONS_SUFFIX}`));
			const actionsHeader = readActionsHeader(parseJson<unknown>(actionsLines[0] ?? ''));
			if (actionsHeader === null || hiddenFrom(req, actionsHeader)) return refuse(res, 404, 'no such replay');
			if (deps.rebuild === undefined || !(deps.canRebuild?.(actionsHeader) ?? false)) return refuse(res, 404, 'this replay can no longer be rebuilt');
			const result = await deps.rebuild(matchId);
			const rebuilt = result === null ? null : readPublicHeader(result.header);
			if (result === null || rebuilt === null) return refuse(res, 404, 'rebuild failed');
			res.set('Cache-Control', replayCache(req));
			res.json({ ...result, header: deps.served(rebuilt) });
		} catch (err) {
			log({ evt: 'replay-detail-read-failed', matchId, error: (err as Error).message });
			res.status(404).json({ error: 'no such replay' });
		}
	});

	api.use('/replays', replays);
}

/**
 * One match's two recorded files: `<matchId>.actions.jsonl.gz` and `<matchId>.public.jsonl.gz`,
 * and the one gzip JSONL writer and reader every user of the recordings
 * directory goes through (the recorder, a rebuild, the replay routes, an erase).
 *
 * Streamed, not buffered: each line goes through gzip to a temp file beside the
 * recording as it comes, and the file is put in place whole when the match ends.
 * A long game's pointer alone is ten lines a second, and holding every line as a
 * live object until the end kept ~10 MB per long match (and stringified all of it
 * at once when it ended). What a match holds now is gzip's own state. Each
 * header is still held until the end (the room links its match, and the art
 * pins land, after the match starts), and is written then as the file's first
 * gzip member: a gzip reader reads consecutive members as one stream, so the file
 * reads as it always has. A process that dies mid-match leaves its temp files,
 * which retention removes (`retention.ts`); recording a match that outlives a
 * restart is still future work.
 *
 * Nothing here may fail a match. Every public method of the match writer
 * swallows its own errors into `log`; `finish` resolves even when the disk
 * write failed.
 */

import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { rename, rm, utimes, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip, gzip as gzipCb } from 'node:zlib';
import { promisify } from 'node:util';

import type { JsonLog } from '@hadoku/service-kernel/log';
import { onRecordingChanged, recordingChanged } from './changes.js';
import { ACTIONS_SUFFIX, PUBLIC_SUFFIX } from './retention.js';

const gzip = promisify(gzipCb);

/** The action log's version. Since `3` its header carries the game's own identity opaquely, in `game`. */
export const ACTIONS_VERSION = 3;

/**
 * Line 1 of the action log. `spec` always carries a seed (the recorder assigns one if play did not).
 * `game` is the game's own part, opaque here: what a rebuild checks it can replay on (Magic's: the jar's
 * pin and the bridge's digest). A `v:2` header kept Magic's two at the top, and {@link readActionsHeader}
 * still reads it; a `v:1` log's header was the same, its `cmd` lines carried a board and a prompt to poll
 * for, and `ActionsCmdLine` says what replaces them.
 */
export interface ActionsHeader {
	t: 'header';
	v: typeof ACTIONS_VERSION;
	matchId: string;
	roomId: string | null;
	server: string;
	startedAt: string;
	spec: unknown;
	game: unknown;
}

/** A `v:1` or `v:2` action header as it is on disk: what {@link readActionsHeader} lifts into `game`. */
type ActionsHeaderV2 = Omit<ActionsHeader, 'v' | 'game'> & { v: 1 | 2; pin: unknown; bridge: unknown };

/** An action log's first line, decoded: a `v:3` header as written, a `v:2` or `v:1` one with its `{ pin, bridge }` as the game. Null for anything else. */
export function readActionsHeader(raw: unknown): ActionsHeader | null {
	const line = raw as { t?: unknown; v?: unknown } | null;
	if (line?.t !== 'header') return null;
	if (line.v === ACTIONS_VERSION) return line as ActionsHeader;
	if (line.v !== 1 && line.v !== 2) return null;
	const { v: _v, pin, bridge, ...header } = line as ActionsHeaderV2;
	return { ...header, v: ACTIONS_VERSION, game: { pin, bridge } };
}

/**
 * One `cmd` line of the action log, since `v:2`. `cmd` is the raw `BridgeCommand`: a `reply`/`abort`, or
 * an `act` built from the bridge's own `applied` echo (`SeatController.java`'s `applied`, wired in
 * `recorder.ts`'s `line` hook) rather than the browser's act at send time: Forge can drop a sent act
 * (no input was open) or apply two in a different order than they were sent, so a log of what was
 * SENT is not a log of what the game did.
 *
 * No board or prompt to poll for: an `act` line IS the applied act, in applied order, so a rebuild
 * resends the next once it sees its own `applied` echo (same ordinal, fresh JVM) for that seat, and
 * a `reply`/`abort` waits for its own ask (`ask`, below).
 *
 * Only `act`/`reply`/`abort`/`rewind` are ever logged: `stop`, `resend-pending`, `cancel-payment` and
 * `probe` are connection/UI housekeeping, never part of the deterministic move sequence a rebuild
 * replays, and `seat` is always a real seat, never null, for exactly that reason.
 */
export interface ActionsCmdLine {
	t: 'cmd';
	seat: number;
	/**
	 * For a `reply` or `abort`: which of that seat's asks it answers, counted from 0 in the order Forge
	 * sent them. The callId is the live run's own; a rebuild finds its own ask by this number. Not
	 * the reply's place among replies: the server answers some asks itself and lets others lapse.
	 */
	ask?: number;
	cmd: unknown;
}

export interface ActionsEndLine {
	t: 'end';
	endedAt: string;
	reason: string;
	/**
	 * Each seat's final board digest (`position.ts`), taken live. A rebuild that does not reach both
	 * is refused rather than served: the log alone does not reproduce every game, so this is what
	 * keeps a wrong replay off the page.
	 */
	boards?: [string, string];
	/**
	 * Each seat holder's registry userId, by seat (null for the AI and an unheld seat), so a replay
	 * rebuilt from this log names its people as they are when watched. The log keeps no name: its
	 * spec's human seats are `Player N` (`recorder.ts`'s `anonymousSpec`). Absent from an older log.
	 */
	users?: (string | null)[];
	/**
	 * How many asks each seat was sent live, by seat. Forge runs an act after the bridge echoes it, so
	 * the asks a stopped match's last act opens can come after both boards already match `boards`: a
	 * rebuild waits for these too before it settles. Absent from an older log, which settles on its boards.
	 */
	asks?: number[];
}

/**
 * The public stream's version. Since `2` the stream is the watcher channel as every player
 * (`visibility.ts`'s `EVERY_PLAYER`), so every hand is face up. In `3` the header names each seat and
 * carries the game's own part opaquely; a `2` header named two `players`, their `ai`, `decks` and `art`,
 * and {@link readPublicHeader} still reads it. A `v:1` stream drew no hand, and is never served.
 */
export const PUBLIC_VERSION = 3;

/** Line 1 of the public stream. */
export interface PublicHeader {
	t: 'header';
	v: typeof PUBLIC_VERSION;
	matchId: string;
	roomId: string | null;
	/** Each seat, by seat: the name it played under and whether the AI played it. */
	seats: { name: string; ai: boolean }[];
	/** The game's own part, opaque here: what its replay needs beside the stream (Magic's: each seat's deck colours and the art a replay warms). */
	game: unknown;
	startedAt: string;
}

/** A public stream's header as {@link readPublicHeader} reads it, of any version it serves. */
export type RecordedHeader = Omit<PublicHeader, 't' | 'v'>;

/** A `v:2` header as it is on disk: what {@link readPublicHeader} reads into a {@link RecordedHeader}. */
type HeaderV2 = Omit<PublicHeader, 'v' | 'seats' | 'game'> & { v: 2; players: string[]; ai: boolean[]; decks: unknown[]; art?: string[] };

/** A public stream's first line, decoded: a `v:3` header as written, a `v:2` one with its players as the seats and `{ decks, art }` as the game. Null for anything else. */
export function readPublicHeader(raw: unknown): RecordedHeader | null {
	const line = raw as { t?: unknown; v?: unknown } | null;
	if (line?.t !== 'header') return null;
	if (line.v === PUBLIC_VERSION) {
		const { t: _t, v: _v, ...header } = line as PublicHeader;
		return header;
	}
	if (line.v !== 2) return null;
	const { matchId, roomId, players, ai, decks, art, startedAt } = line as HeaderV2;
	return { matchId, roomId, seats: players.map((name, seat) => ({ name, ai: ai[seat] === true })), game: { decks, art }, startedAt };
}

/** One `env` line of the public stream: `env` is the watcher channel's own `ServerEnvelope`. */
export interface PublicEnvLine {
	t: 'env';
	at: number;
	env: unknown;
}

/**
 * The active seat's pointer, as `forge:presence` relayed it (`@hadoku/shared`'s `presence.ts`: it names no
 * hidden card), so a replay draws their cursor and their drags. `playerId` is that seat's Forge player: the
 * replay draws the seat at the bottom, from the player whose turn it is. Absent from an older stream.
 * `presence` is kept without its `matchId` and with its coordinates at four places (the recorder's
 * `recordedPresence`); a line written before that carries both, and a reader takes either.
 */
export interface PublicPresenceLine {
	t: 'presence';
	at: number;
	seat: number;
	playerId: number;
	presence: unknown;
}

/**
 * A table message one seat relayed to the others (`@hadoku/shared`'s `relayed.ts`: a placement, a row
 * order, a stack card's place), as its echo, so a replay lays the table out as the players saw it.
 * Absent from a recording made before they were kept.
 */
export interface PublicRelayLine {
	t: 'relay';
	at: number;
	event: string;
	echo: unknown;
}

/**
 * A seat as the `end` line keeps it: the part of `forge:seats` (`SeatIdentity`) a replay draws faces
 * from. A live board hears it on its own socket event, never through the watcher channel's envelopes,
 * so without this a replay drew every player without an avatar.
 */
export interface RecordedSeat {
	seat: number;
	claimed: boolean;
	playerId: number | null;
	/** Absent when the seat had none, as on the wire. */
	avatarId?: string;
	/**
	 * The holder's registry userId, so the replay draws them as they are when it is watched:
	 * kept on disk, and replaced by their face and name before a replay leaves the server
	 * (`play/recording/replays.ts`). Absent for the AI, and in a recording from before it was kept.
	 */
	userId?: string;
}

export interface PublicEndLine {
	t: 'end';
	endedAt: string;
	winner: number | null;
	/** The roster as the match ended. Absent from a recording made before it was kept, or when the match was already gone. */
	seats?: RecordedSeat[];
}

/* ── The gzip JSONL pair ─────────────────────────────────────────────────────────────────────── */

/** Each non-empty line of a gzip JSONL file, in order, streamed: rejects on any read or gunzip error. */
export function eachLine(path: string, onLine: (line: string) => void): Promise<void> {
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

/** Every non-empty line of a gzip JSONL file, as text, in order. */
export async function readLines(path: string): Promise<string[]> {
	const lines: string[] = [];
	await eachLine(path, (line) => lines.push(line));
	return lines;
}

/** A gzip JSONL file being written: nothing is at its path until {@link JsonlGzWriter.close}. */
export interface JsonlGzWriter {
	/** One line, gzipped on its way to the temp file. Never throws: a failure (and every line after it) is reported by `close`; one once `close` has begun is dropped and counted. */
	line(value: unknown): void;
	/**
	 * End the file and put it at `path` whole (a temp file renamed over it). `first`, when given, is its
	 * first line, written ahead of every {@link line}. `times` stamps the file before it lands (an erase
	 * keeps the mtime retention ages it by). Rejects on any write failure, and the temp files go.
	 * Resolves to how many lines came once it had begun: none of them is in the file.
	 */
	close(path: string, opts?: { first?: unknown; times?: { atime: Date; mtime: Date } }): Promise<number>;
}

const tmpBeside = (path: string): string => `${path}.${String(process.pid)}.${randomUUID()}.tmp`;

/** Open a gzip JSONL file whose temp file sits beside `near` (a path in the directory it will land in). */
export function openJsonlGz(near: string): JsonlGzWriter {
	const body = tmpBeside(near);
	const gz = createGzip();
	let failed: Error | null = null;
	// Null until `close` begins; then the lines dropped since, so a late one never spoils what was written.
	let late: number | null = null;
	// Heard at once: a failed open (a missing directory) must never be an unheard stream error.
	const written = pipeline(gz, createWriteStream(body)).catch((err: unknown) => {
		failed ??= err as Error;
	});
	return {
		line(value) {
			if (late !== null) late += 1;
			if (late !== null || failed !== null) return;
			try {
				gz.write(JSON.stringify(value) + '\n');
			} catch (err) {
				// A line that cannot be written spoils the file: `close` reports it, and nothing lands.
				failed = err as Error;
			}
		},
		async close(path, opts = {}) {
			late = 0;
			gz.end();
			await written;
			const landing = opts.first === undefined ? body : tmpBeside(path);
			try {
				if (failed !== null) throw failed;
				if (opts.first !== undefined) {
					await writeFile(landing, await gzip(Buffer.from(JSON.stringify(opts.first) + '\n', 'utf8')));
					await pipeline(createReadStream(body), createWriteStream(landing, { flags: 'a' }));
				}
				if (opts.times !== undefined) await utimes(landing, opts.times.atime, opts.times.mtime);
				await rename(landing, path);
			} finally {
				await Promise.all([rm(body, { force: true }), rm(landing, { force: true })]);
			}
			return late;
		},
	};
}

/** Write `lines` to `path` as gzip JSONL, whole or not at all. */
export async function writeLines(path: string, lines: readonly unknown[], opts: { times?: { atime: Date; mtime: Date } } = {}): Promise<void> {
	const out = openJsonlGz(path);
	for (const line of lines) out.line(line);
	await out.close(path, opts);
}

/* ── One match's recording ───────────────────────────────────────────────────────────────────── */

export interface MatchRecordingWriter {
	/** Append one `cmd` line, on its way to a temp file: nothing is at the recording's path until `finish`. */
	actionCmd(line: Omit<ActionsCmdLine, 't'>): void;
	/** Append one `env` line. */
	publicEnv(line: Omit<PublicEnvLine, 't'>): void;
	/** Append one `presence` line. */
	publicPresence(line: Omit<PublicPresenceLine, 't'>): void;
	/** Append one `relay` line. */
	publicRelay(line: Omit<PublicRelayLine, 't'>): void;
	/** Both headers' `roomId`: a room links its match only after the match's host has started. */
	room(roomId: string): void;
	/**
	 * Write the `end` line onto both files and put each in place, its header first.
	 * Never throws; a failed write is one `log` line, not a rejection. Resolves
	 * once both attempts (success or failure) are done.
	 *
	 * `aside`: this is an earlier epoch whose match already plays on under a new one (`MatchRegistry.restore`),
	 * so it is written straight to the first free `<matchId>-e<N>`, never over the match's own name.
	 */
	finish(actionsEnd: Omit<ActionsEndLine, 't'>, publicEnd: Omit<PublicEndLine, 't'>, opts?: { aside?: boolean }): Promise<void>;
}

export interface MatchRecordingWriterDeps {
	dir: string;
	matchId: string;
	actionsHeader: Omit<ActionsHeader, 't' | 'v'>;
	publicHeader: Omit<PublicHeader, 't' | 'v'>;
	log?: JsonLog;
}

async function land(file: JsonlGzWriter, path: string, header: unknown, log: JsonLog, which: 'actions' | 'public', matchId: string): Promise<void> {
	try {
		const n = await file.close(path, { first: header });
		if (n > 0) log({ evt: 'recording-late-lines', matchId, which, n });
	} catch (err) {
		// A recording nobody can read is a loss, never a crash: the match this
		// came from already finished by the time this runs.
		log({ evt: 'recording-write-failed', which, path, error: (err as Error).message });
	}
}

/**
 * A match restored on a new JVM (`MatchRegistry.restore`: a lost JVM, an agreed restart, an admin's
 * restore) keeps its id, so each of its epochs finishes onto the same two files. The one already there
 * is an earlier epoch: it moves aside to the first free `<matchId>-e<N>` before the new one is written,
 * the latest staying under the match's own id. A recording like any other under that name — retention
 * ages it, an erase rewrites it, and `/replays/<matchId>-e<N>` serves it — so the game as it was before
 * the restore survives for a dispute.
 */
const epochPaths = (dir: string, id: string) => [join(dir, `${id}${ACTIONS_SUFFIX}`), join(dir, `${id}${PUBLIC_SUFFIX}`)];

/** The first `<matchId>-e<N>` no recording holds yet. */
function freeEpoch(dir: string, matchId: string): number {
	let n = 1;
	while (epochPaths(dir, `${matchId}-e${String(n)}`).some((p) => existsSync(p))) n += 1;
	return n;
}

export function keepEarlierEpoch(dir: string, matchId: string, log: JsonLog): void {
	const current = epochPaths(dir, matchId);
	if (!current.some((p) => existsSync(p))) return;
	const n = freeEpoch(dir, matchId);
	const aside = epochPaths(dir, `${matchId}-e${String(n)}`);
	try {
		current.forEach((p, i) => {
			if (existsSync(p)) renameSync(p, aside[i]!);
		});
		log({ evt: 'recording-epoch-kept', matchId, epoch: n });
	} catch (err) {
		log({ evt: 'recording-epoch-keep-failed', matchId, epoch: n, error: (err as Error).message });
	}
	void recordingChanged(dir, matchId);
	void recordingChanged(dir, `${matchId}-e${String(n)}`);
}

const EPOCH_FILE = new RegExp(`^(.+)-e(\\d+)${PUBLIC_SUFFIX.replace(/\./g, '\\.')}$`);

/**
 * Every earlier epoch in a recordings directory, by match id, from one listing: kept until a writer says
 * a recording there changed (`changes.ts`), which is every way an epoch comes or goes. The tables'
 * live view asks for each of a room's tables on every look.
 */
const epochListings = new Map<string, Map<string, number[]>>();
/** The directories whose changes already drop their listing. */
const epochWatched = new Set<string>();

function epochListing(dir: string): Map<string, number[]> {
	const key = resolve(dir);
	const cached = epochListings.get(key);
	if (cached !== undefined) return cached;
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return new Map();
	}
	const listing = new Map<string, number[]>();
	for (const name of names) {
		const m = EPOCH_FILE.exec(name);
		if (m !== null) listing.set(m[1]!, [...(listing.get(m[1]!) ?? []), Number(m[2])]);
	}
	if (!epochWatched.has(key)) {
		epochWatched.add(key);
		onRecordingChanged(dir, () => void epochListings.delete(key));
	}
	epochListings.set(key, listing);
	return listing;
}

/** The recordings a match's earlier epochs left (`keepEarlierEpoch`), oldest first, by the id each is served under. */
export function earlierEpochs(dir: string, matchId: string): string[] {
	return [...(epochListing(dir).get(matchId) ?? [])].sort((a, b) => a - b).map((n) => `${matchId}-e${String(n)}`);
}

export function createMatchRecordingWriter(deps: MatchRecordingWriterDeps): MatchRecordingWriter {
	const log = deps.log ?? (() => undefined);
	try {
		mkdirSync(deps.dir, { recursive: true });
	} catch (err) {
		log({ evt: 'recording-dir-failed', dir: deps.dir, error: (err as Error).message });
	}
	const actionsHeader = { t: 'header', v: ACTIONS_VERSION, ...deps.actionsHeader };
	const publicHeader = { t: 'header', v: PUBLIC_VERSION, ...deps.publicHeader };
	const [actionsPath, publicPath] = epochPaths(deps.dir, deps.matchId);
	const actions = openJsonlGz(actionsPath!);
	const stream = openJsonlGz(publicPath!);

	return {
		actionCmd(line) {
			actions.line({ t: 'cmd', ...line });
		},
		publicEnv(line) {
			stream.line({ t: 'env', ...line });
		},
		publicPresence(line) {
			stream.line({ t: 'presence', ...line });
		},
		publicRelay(line) {
			stream.line({ t: 'relay', ...line });
		},
		room(roomId) {
			actionsHeader.roomId = roomId;
			publicHeader.roomId = roomId;
		},
		async finish(actionsEnd, publicEnd, opts = {}) {
			actions.line({ t: 'end', ...actionsEnd });
			stream.line({ t: 'end', ...publicEnd });
			let id = deps.matchId;
			if (opts.aside === true) {
				id = `${deps.matchId}-e${String(freeEpoch(deps.dir, deps.matchId))}`;
				log({ evt: 'recording-epoch-kept', matchId: deps.matchId, epoch: id });
			} else keepEarlierEpoch(deps.dir, deps.matchId, log);
			const [actionsAt, publicAt] = epochPaths(deps.dir, id);
			await Promise.all([land(actions, actionsAt!, actionsHeader, log, 'actions', deps.matchId), land(stream, publicAt!, publicHeader, log, 'public', deps.matchId)]);
			void recordingChanged(deps.dir, id);
		},
	};
}

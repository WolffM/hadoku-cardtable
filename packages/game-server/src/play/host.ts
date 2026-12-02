/**
 * Where a match's Forge runs: matches placed into shared `--host` bridge JVMs.
 *
 * ## Many matches per JVM
 *
 * Every bridge JVM is a `PlayBridge --host <hostId>` (`docs/spikes/multi-match-jvm.md`): it boots
 * Forge's model once, says `warm`, and then takes any number of
 * `{"t":"start","match":<hostId>,"config":{…}}` lines, each starting one match on a Forge server
 * of its own. Every line it prints carries its match's id, commands are routed by it, and a
 * match's `stop` ends that match alone, answered by `{"t":"stopped"}`. A `stop` addressed to the
 * host id ends the JVM.
 *
 * This file is the coordinator. `jvmHostFactory` places each match into a JVM with room — the
 * fullest warm one first, so idle JVMs empty out and retire — up to `perJvm` matches each
 * (`MATCHES_PER_JVM`, 25), and opens a new JVM when every one is full. Where a JVM runs and how
 * its line stream is reached is a `JvmLauncher`'s (`jvm-transport.ts`): this machine's (`local-jvm.ts`), by
 * default; a claw's, through a remote agent.
 *
 * - **A match's exit is its `stopped`.** A match asked to stop whose `stopped` never comes is let
 *   go after `MATCH_STOP_MS` and logged (`match-stop-unanswered`); its JVM keeps the others.
 * - **A JVM's death fails EVERY match on it**, with the JVM's reason (`jvm-lost`). Nothing on
 *   that JVM retries in place: a failed claw always fails over (the hosting rulings), and the
 *   failover acts on this signal.
 * - **A JVM with no matches for `IDLE_JVM_MS` is retired**, unless it is the one JVM left with
 *   room (the warm one).
 *
 * ## The warm JVM
 *
 * One JVM with room is kept booted ahead of the next match (unless `warmJvm` is off): when the
 * last JVM with room fills, another is launched behind it. A match placed into a warm JVM starts
 * at once; one placed into a JVM still booting starts the moment it is warm (its `start` waits in
 * the fifo). A JVM that dies before `warm` is a failed boot: the next is tried after
 * `WARM_RETRY_MS`, and after `WARM_MAX_FAILURES` in a row no JVM is kept warm — a match still
 * launches one when it needs one — which is logged.
 *
 * ## The ceiling: at most `MAX_CONCURRENT_MATCHES` matches being played
 *
 * **50** since 2026-10-28 (the operator: "if we hit just 50 concurrent matches that'd be fine"):
 * two claws at `MATCHES_PER_JVM` each. It was 10 while every match was its own ~0.7–1 GB JVM.
 * Counted over the matches still `starting` or `running` (a finished match keeps its slot in its
 * JVM for `overGraceMs`, not a place in the ceiling). `socket.ts` refuses one more with a 503
 * before any JVM is spent. Each person may play at most 5 at once
 * (`http/routes.ts`). The JVM count is bounded separately (`JvmPoolOptions.maxJvms`). A JVM's
 * heap is capped (`JVM_HEAP_MB` for `MATCHES_PER_JVM` matches, `local-jvm.ts`) so a runaway
 * cannot take the box.
 *
 * Nothing outside this file knows a JVM exists: `match.ts` sees a `MatchHost` — send a command,
 * get lines back, stop — and a `MatchHostFactory` makes one.
 *
 * ## A match outlives its server (Wave 22, §E)
 *
 * A deploy must not end live games. The JVM survives the server (`local-jvm.ts`, "A JVM
 * outlives its server"), and the next server has to be able to rebuild each match on it: a
 * re-attached JVM keeps Forge's games, but `Match`'s per-seat projectors, histories, cursors and
 * parked asks lived in the process that died. So:
 *
 * - **Every protocol line and every command of a match is appended to its own stream**,
 *   `<dir>/<matchId>.jsonl`, as it is read or sent; a re-attach replays that file into the new
 *   `Match` before a single live line reaches it. Replay is deterministic, so each seat's `seq`
 *   comes back identical. A line is kept as the bridge wrote it, `match` stamp and all, through
 *   a descriptor held open for the match's life; each append is synchronous, so the file is
 *   whole for any reader the moment `persist` returns — this process's own `attach`, or the next
 *   server's after a crash. A match that ends takes its stream with it; a JVM whose launcher
 *   does not settle its directory (a claw's mirror) takes that directory at its exit, and one left
 *   by a JVM that ended under no server goes once discovery has answered (`sweepMirrors`).
 * - **One record per JVM**, `<dir>/jvm.json` (`JvmRecord`): its host id, when it started, when it
 *   was handed over, and every match on it with its epoch, its seats' owners and its spec. A
 *   client therefore resyncs on the cursor it already held, and seat 2 cannot come back as seat 1.
 * - **At boot** the launcher offers back every JVM still running (`running()`); each is attached
 *   at once, and every match its record lists is offered through `orphans()`. Lines arriving for
 *   a match not yet claimed are kept in its stream and replayed when `attach` claims it.
 * - **A degraded match is never handed over** (hosting-test-plan H4): one whose stream could not
 *   be written has a hole a replay would turn into a board Forge does not have. Its stream is
 *   renamed out of the way (a rename needs no space on a disk that just filled), `handOver` refuses
 *   in words, and a later boot stops it instead of offering it.
 *
 * **Nothing keeps an orphan for ever**: a JVM `ORPHAN_MAX_MS` past its `orphanedAt` is retired,
 * not re-attached; a match nobody claims within `ORPHAN_CLAIM_MS` of boot is stopped; and a
 * re-attached match whose seats never come back is stopped by `Match.armRejoinGrace`.
 *
 * ## Going down: what must die before we do (Wave 22, lane U)
 *
 * A JVM with a match that was handed over outlives us on purpose; every other must not. Measured
 * against a real match JVM (lane U): `{"t":"stop"}` → gone 9355 ms, SIGTERM 4322 ms, SIGKILL
 * 0 ms; an idle JVM's host stop 314 ms. pm2 SIGKILLs us after 1.6 s, so there is no budget for a
 * polite end, and `reapOnExit()` is the last word, **synchronous and immediate**: every JVM with
 * no handed-over match is asked to go and killed now (confirmed gone, so its run directory is
 * settled), and every JVM with one is let go with its `orphanedAt` stamped.
 *
 * ## Liveness
 *
 * A JVM's pid says it exists, not that it runs: a SIGSTOPped bridge kept its match `running` for
 * good (hosting-test-plan C2). So the bridge says `alive` every 2 s (`PlayBridge.ALIVE_MS`) from a
 * thread of its own, and a JVM this file has heard nothing from for `UNRESPONSIVE_MS` is killed
 * and every match on it failed through the exit path, exactly as a crash.
 *
 * Why 40 s: a 30 s stop-the-world pause must not end a match, and the silence a pause of P makes
 * is at most P + one interval (2 s), so 32 s; 40 s leaves 8 s for scheduling on a loaded host.
 * Forge's own client timeout is raised far past this (`FORGE_HEARTBEAT_TIMEOUT_S`). A JVM
 * re-attached from an earlier server is watched only from its first line.
 *
 * **Per match, there is no watchdog**, because the bridge reports nothing a watchdog could read:
 * `alive` is one line per JVM from a thread of its own (`PlayBridge.startAlive`), and a match's
 * own lines stop for as long as a player thinks, which is not a fault. A game thread that dies is
 * already the bridge's to report (`MatchContext.fail` → `fatal`, then `stopped`). What a per-match
 * watchdog would need is in "What remains" of `docs/spikes/multi-match-jvm.md`.
 *
 * ## AI cutoffs
 *
 * Forge gives each AI decision a 5 s wall-clock cutoff, and past it the AI plays its best so far:
 * on a host short of CPU the AI plays worse, not slower. The bridge says `cutoff` each time
 * (`PlayBridge.CutoffWatch`), for the match whose game was cut, or for the JVM when no match owns
 * the thread. Like `alive` it is the pool's, never a match's: it is logged (`ai-cutoff`) and handed
 * to `JvmPoolOptions.onCutoff`, which placement counts against the host, and it is neither kept in
 * a stream nor forwarded, so a replay never counts one twice.
 *
 * ## The line protocol
 *
 * `bridge/PlayBridge.java` writes one JSON object per line on stdout and reads one per line on
 * stdin. Its class comment has the list. Stdout carries nothing else, so a line that is not JSON
 * is a bug and is logged, not parsed.
 */

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { writeFileAtomicSync } from '@hadoku/host-wire';
import { jsonLogger } from '@hadoku/service-kernel/log';
import type { JvmLauncher, JvmTransport } from './jvm-transport.js';
import { JVM_HEAP_MB, MATCHES_PER_JVM, RUN_DIR_NAME, localJvmLauncher, type AiFlatMc, type JvmHostConfig } from './local-jvm.js';

/* ── What a host is ──────────────────────────────────────────────────── */

export interface SeatSpec {
	/** Forge's player name. Shown to both seats, so never an identity. */
	name: string;
	ai: boolean;
}

/**
 * A bot game: Forge's AI against Forge's AI, best of `bestOf`, each game drawn past `gameS` seconds
 * (`PlayBridge.java`'s `playHeadless`). It runs on the same JVMs as every match and is never a `Match`:
 * `play/botgames.ts` reads its lines.
 */
export interface HeadlessRules {
	bestOf: 1 | 3;
	gameS: number;
}

/**
 * What a match needs to start, generic over the game `G`'s own extra fields (w119 §C, w120 §K).
 * Only `seats` (its length) and {@link MatchSpec.headless} (its presence) are read by this file's
 * own coordinator — everything else below is opaque to it: spread onto `config.json`
 * (`bridgeConfig`) and kept whole in `JvmRecord`, never interpreted here.
 *
 * `G`'s default, `unknown` (so `KnownFields & unknown` simplifies back to `KnownFields`), keeps every existing bare `MatchSpec` (no type
 * argument) call site reading exactly the shape below. w120 §K moved the four fields that were
 * Forge-only in principle AND in practice — `.dck` text (off {@link SeatSpec}), puzzle scenarios
 * (`scenario`/`skipOpening`/`restore`) and coin-toss rigging (`chooser`) — out of this base and
 * into Magic's own `games/magic/server/src/play/forge-spec.ts` (`ForgeMatchSpec`/`ForgeSeatSpec`),
 * which every Magic reader of a real match's spec now imports instead of this bare type:
 * `match.ts` (`SeatSpecWithIdentity`/`MatchSpecWithIdentity`), `botgames.ts`, `parked.ts`,
 * `deck-colors.ts`, `table-game.ts`, `art.ts`, `recording/{recorder,rebuild}.ts`,
 * `match/{registry,forge-session}.ts`, `socket.ts`, `http/routes.ts`. `format`, `handSmoothing`,
 * `clockMs`, `seed` and `headless` stay here: none of the four were named by the brief, each is
 * arguably generic to any room-hosted game (a format id, a clock, a seed, a bot game), and
 * `fixtures/toy-game/*` and `runtimes/relay-match.ts` build a bare `MatchSpec` directly, so moving
 * them would widen this change past what was asked. `seats` is a plain array, not the old 2-tuple
 * with "seat 0 is never AI" encoded in its type (that rule is `socket.ts`'s/the bridge's to
 * enforce, not this type's) — so `runtimes/relay-match.ts`'s pod-sized, no-AI roster needs no
 * `as unknown as MatchSpec` to fit it.
 */
export type MatchSpec<G = unknown> = {
	/** Every seat this match starts with. */
	seats: SeatSpec[];
	/** A bot game ({@link HeadlessRules}); absent for every match a player plays or watches. */
	headless?: HeadlessRules;
	/** Seeds Forge's shuffles and the precon pick, for a repeatable test run. Omitted in play. */
	seed?: number;
	/**
	 * Opaque per-game resume text, opened and written by `G`'s own `GameAdapter.restoreSpec`
	 * (`game-adapter.ts`) — never read here. `fixtures/toy-game/rules.ts`'s `playToy` reads its own
	 * JSON-encoded checkpoint back from this; Magic's `ForgeMatchSpec.scenario`
	 * (`games/magic/server/src/play/forge-spec.ts`, w120 §K) is the Forge-shaped equivalent, kept
	 * apart from this generic field because `PlayBridge.java`'s `configFrom` reads `scenario` by
	 * that exact key, not whatever a non-Forge `G` happens to call its own resume data.
	 */
	resumeData?: string;
	/**
	 * The room's format id (`room/lobby.ts`'s `FormatId`): what a card-name ask is
	 * narrowed to (`names.ts`). Inert in the JVM — `configFrom` never reads it — and
	 * kept in `config.json` so a match taken back after a restart still has it.
	 */
	format?: string;
	/**
	 * The room's hand smoothing setting (`room/lobby.ts`'s `RoomSettings`): the
	 * opening hand is the closer of two to the deck's land ratio, and each
	 * mulligan's redraw is weighted toward it. `PlayBridge.java`'s `configFrom`
	 * turns it into Forge's filtered hands. Absent is off, Forge's default — a
	 * spec built directly, as the jvm suites build theirs, deals what it always did.
	 */
	handSmoothing?: boolean;
	/**
	 * The chess clock: each seat's time left, in ms, when this game starts — a room
	 * with the clock on carries what the series' last game left (`play/clock.ts`).
	 * Absent: no clock. Inert in the JVM, like `format`.
	 */
	clockMs?: [number, number];
	/**
	 * When the clock may first run: `'ready'` (absent) as soon as the game waits on a seat, the game
	 * itself adding any grace; `'seated'` not before every seat's player has been at the game
	 * (`MatchShell.clockSeated`). Inert in the JVM.
	 */
	clockStart?: 'ready' | 'seated';
} & G;

/**
 * The four lines the host and placement read from any engine's own line type `L`; everything else
 * is the game's own (w103 §H's pinned shape). Forge's full `BridgeLine` (now `bridge-protocol.ts`)
 * narrows onto this through {@link isLifecycle} — TypeScript cannot narrow a generic `L extends {
 * t: string }` on its `t` member directly (w100 finding 3.2), so a caller holding an `L` checks
 * `isLifecycle(line)` first and reads the narrowed shape, never `line.t === 'ready'` on the bare `L`.
 */
export type HostLifecycleLine = { t: 'ready' } | { t: 'fatal'; message: string; /** Where it threw, top frames first, when the runtime knows. */ frames?: readonly string[] } | { t: 'frame' } | { t: 'snapshot' };

const LIFECYCLE_T = new Set(['ready', 'fatal', 'frame', 'snapshot']);

/** Narrows any engine's line onto the four the host itself understands. See {@link HostLifecycleLine}. */
export function isLifecycle<L extends { t: string }>(line: L): line is L & HostLifecycleLine {
	return LIFECYCLE_T.has(line.t);
}

/** The latest `snapshot` line a match has had: what a restore starts it from. */
export interface TurnSnapshot {
	turn: number;
	state: string;
	/** The engine's random as the turn began, so a restore replays the turn's shuffles and rolls; absent, the restore rolls afresh. */
	rng?: number;
	/** What the game held that {@link state} does not; absent or empty is the whole game. */
	lossy?: readonly string[];
}

/**
 * A bot game's (`MatchSpec.headless`) exit when Forge ended it on its own: the bridge plays the whole
 * best-of and stops, so this is the game finishing, never its host failing.
 */
export const PLAYED_OUT = 'played out';

/**
 * What a match host tells its match, generic over the engine's own line type `L` (w103 §H's pinned
 * shape: Forge instantiates this `HostEvents<BridgeLine>`, `bridge-protocol.ts`).
 */
export interface HostEvents<L extends { t: string }, C extends { t: string }> {
	line(line: L): void;
	/** The host is gone. `reason` says why, for the match's status. */
	exit(reason: string): void;
	log(entry: Record<string, unknown>): void;
	/**
	 * Replay only (`attach`): a command an EARLIER server had already sent to this
	 * JVM. Nothing the bridge says records that an ask was answered, so without
	 * this a resumed match would re-open asks Forge has already returned from.
	 */
	replayed?(command: C): void;
}

/** What a match sends its host, generic over the engine's own command type `C`. */
export interface MatchHost<C extends { t: string }> {
	send(command: C): void;
	/** Ask the match to stop; force it after a grace period. Idempotent. */
	stop(): void;
	/**
	 * Write down what a re-attach or a restore of this match would need that only
	 * the match knows: its epoch, which participant owns each seat, and its latest
	 * turn-start snapshot. Absent on a host that cannot outlive the process (the
	 * replay host in the tests).
	 */
	remember?(state: Durable & { snapshot?: TurnSnapshot | null; clockMs?: [number, number]; clockPaused?: boolean; clockSeated?: boolean }): void;
	/**
	 * The server is going down and this match is being LEFT RUNNING. Let go of
	 * the transport without killing anything and without settling the run
	 * directory, so the next process can `attach` to it. Absent on a host whose
	 * JVM cannot outlive us, and false when there was nothing to hand over — the
	 * caller then owes the seats an explanation instead.
	 */
	handOver?(): boolean;
}


/**
 * What a restart needs to resume a match, independent of the engine (w103 §H's pinned shape):
 * its epoch, so a re-attached client resyncs on the cursor it holds, and which participant owns
 * each seat, so a re-attach cannot seat someone at the wrong hand. `checkpoint` is w105's: a
 * per-engine mid-game save, opaque to the host — whatever `GameAdapter.classify`'s `{ t:
 * 'checkpoint' }` line carried last (`match/shell.ts`'s `latestCheckpoint`), beside Forge's own
 * {@link TurnSnapshot} (`MatchRecord.snapshot`); when the two are the same value, `jvm.json` holds
 * it once (`recordEntry`). Absent before a match's first checkpoint. `readJvmRecord`/`hostFace`'s `remember`
 * pass through whatever the caller sent, never forcing it to `null` themselves.
 */
export interface Durable {
	epoch: string;
	owners: (string | null)[];
	checkpoint?: unknown;
	/** What the game keeps beside its board across a restart (Magic's: each seat's own settings), opaque to the host as `checkpoint` is; absent when the game keeps nothing. */
	carry?: unknown;
}

/**
 * A match an earlier server left running, as `orphans()` offers it: everything a re-attach needs
 * and nothing a seat could not already see (`owners` are participant ids, which never leave this
 * host). `epoch`/`owners`/`checkpoint` are {@link Durable}'s; `epoch` widens to `null` here (unlike
 * `Durable`'s own, always-set `epoch`) because a freshly placed match has none yet — before its
 * first `remember()`, it has no durable identity to resume by.
 */
export interface MatchRecord extends Pick<Durable, 'owners' | 'checkpoint' | 'carry'> {
	matchId: string;
	/** The JVM it runs in. */
	hostId: string;
	startedAt: string;
	/** The match's epoch, so a re-attached client resyncs on the cursor it holds. Null before its first `remember()`. */
	epoch: string | null;
	spec: MatchSpec;
	/** The match's latest turn-start snapshot, absent before its first turn. */
	snapshot?: TurnSnapshot | null;
	/** Each seat's chess-clock time left when the match last wrote this record; absent with no clock. */
	clockMs?: [number, number];
	/** The room's leader or an operator had paused the chess clock (`ChessClock.pause`); absent while it may run. */
	clockPaused?: true;
	/** Every seat's player had been at the game, so a `clockStart: 'seated'` clock may run (`MatchShell.clockSeated`). */
	clockSeated?: true;
	/** When the server that ran it handed its JVM over. */
	orphanedAt?: string;
}

/** One JVM's record, `<dir>/jvm.json`: what a later server re-attaches it and its matches by. */
export interface JvmRecord {
	hostId: string;
	startedAt: string;
	/** Set when a server handed this JVM over on its way out. */
	orphanedAt?: string;
	matches: Omit<MatchRecord, 'hostId' | 'orphanedAt'>[];
}

/**
 * Makes a host for one match. `close`, when present, releases whatever the factory holds between
 * matches (an idle JVM); `attachPlay`'s `close()` calls it. `orphans`/`attach` are the re-attach
 * seam — a factory whose JVMs cannot outlive the process has neither.
 */
export type MatchHostFactory<L extends { t: string }, C extends { t: string }> = ((matchId: string, spec: MatchSpec, events: HostEvents<L, C>) => MatchHost<C>) & {
	close?(): void;
	/** Matches still running from an earlier server, oldest first. Asked once, at boot. */
	orphans?(): Promise<MatchRecord[]>;
	/** Take one back: replay its stream into `events` before returning, then hand it live lines. */
	attach?(record: MatchRecord, events: HostEvents<L, C>): MatchHost<C>;
	/** Leave every live match running for the next process (SIGTERM). */
	handOverAll?(): void;
	/**
	 * The last word before `process.exit`: kill every JVM this process still holds with no
	 * handed-over match, and let go of the rest. Synchronous, immediate, and idempotent — see
	 * "Going down" in the module header.
	 */
	reapOnExit?(): ReapResult;
	/**
	 * Where a match placed now would go, for `start-queue.ts`: into a warm JVM with room (it starts
	 * at once), into one still booting, nowhere yet (placing it launches a JVM), or nowhere at all
	 * (`full`: no host may take it now; it waits until `watchRoom` says otherwise).
	 */
	room?(): 'warm' | 'booting' | 'none' | 'full';
	/** JVMs booting now. */
	booting?(): number;
	/** Called whenever `room()` or `booting()` may have changed. */
	watchRoom?(listener: () => void): void;
};

/** What `reapOnExit` did, by JVM host id, for the shutdown log. */
export interface ReapResult {
	/** Confirmed gone because we killed them, and their run directories settled. */
	killed: string[];
	/** Already gone, or handed over. Nothing to do and nothing owed. */
	kept: string[];
	/** Still running after the kill. A leak, said out loud — the boot sweep is the next chance. */
	left: string[];
}

/** See "The ceiling" in the module header. Also `PlayDeps.maxMatches`'s default. */
export const MAX_CONCURRENT_MATCHES = 50;

/** See "Liveness" in the module header. */
export const UNRESPONSIVE_MS = 40_000;
const LIVENESS_CHECK_MS = 1000;

/**
 * A match asked to stop is let go after this long without its `stopped`. The bridge concedes,
 * answers parked asks as aborted until the game is over (up to 10 s), then tears the match down:
 * a real match took ~9.3 s (lane U).
 */
export const MATCH_STOP_MS = 30_000;
/** A JVM with no matches for this long is retired, unless it is the warm one. */
export const IDLE_JVM_MS = 10 * 60 * 1000;
/** After a JVM fails to boot, the next warm one is tried this much later… */
const WARM_RETRY_MS = 5000;
/** …and after this many failed boots in a row, no JVM is kept warm. */
export const WARM_MAX_FAILURES = 3;

/** `JvmRecord`'s file, in each JVM's directory. */
export const JVM_RECORD_FILE = 'jvm.json';
/** A JVM orphaned longer than this is retired, not re-attached. */
export const ORPHAN_MAX_MS = 12 * 60 * 60 * 1000;
/** A match nobody claimed this long after boot is stopped, so ignoring `orphans()` leaks nothing. */
export const ORPHAN_CLAIM_MS = 60_000;

/** A match's stream: every line and command, in order, for a re-attach to replay. */
export function streamFile(dir: string, matchId: string): string {
	return join(dir, `${matchId}.jsonl`);
}
/** Where a degraded match's stream is moved: kept for a reader, never replayed. */
function brokenStreamFile(dir: string, matchId: string): string {
	return join(dir, `${matchId}.broken.jsonl`);
}

export const LINE_TYPES: ReadonlySet<string> = new Set(['ready', 'frame', 'probe', 'gameover', 'log', 'fatal', 'rejected', 'stale', 'unsupported', 'pace', 'pace-read', 'resent', 'applied', 'input', 'dropped', 'snapshot', 'impersonated', 'scan-overtaken', 'undo', 'rewind', 'rewound', 'log-truncated']);

/**
 * The `bridge.stderr.txt` of the local JVM that hosts `matchId`, found by the `match-placed`
 * line the coordinator logged to that match's log. A JVM's run directory is named for the JVM,
 * not the match, so this is how a test or a dump reaches a match's stderr. Null before placement.
 */
export function matchStderrPath(workDir: string, log: readonly Record<string, unknown>[], matchId: string): string | null {
	const placed = log.find((l) => l.evt === 'match-placed' && l.matchId === matchId);
	return typeof placed?.hostId === 'string' ? join(workDir, placed.hostId, 'bridge.stderr.txt') : null;
}

const isClockMs = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every((ms) => Number.isInteger(ms) && ms >= 0);

/** A record's `snapshot` as a server actually wrote it: this was never checked, so it was never decoded either. */
const isTurnSnapshot = (v: unknown): v is TurnSnapshot =>
	typeof v === 'object' && v !== null && typeof (v as TurnSnapshot).turn === 'number' && typeof (v as TurnSnapshot).state === 'string';

/** `<dir>/jvm.json`, or null when it is missing, unreadable or not a record. */
export function readJvmRecord(dir: string): JvmRecord | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(join(dir, JVM_RECORD_FILE), 'utf8'));
	} catch {
		return null;
	}
	if (typeof parsed !== 'object' || parsed === null) return null;
	const r = parsed as Partial<JvmRecord>;
	if (typeof r.hostId !== 'string' || !Array.isArray(r.matches)) return null;
	const matches = r.matches.filter((m) => typeof m === 'object' && m !== null && typeof m.matchId === 'string' && Array.isArray(m.spec?.seats));
	return {
		hostId: r.hostId,
		startedAt: typeof r.startedAt === 'string' ? r.startedAt : new Date(0).toISOString(),
		...(typeof r.orphanedAt === 'string' ? { orphanedAt: r.orphanedAt } : {}),
		matches: matches.map((m) => ({
			matchId: m.matchId,
			startedAt: typeof m.startedAt === 'string' ? m.startedAt : new Date(0).toISOString(),
			epoch: typeof m.epoch === 'string' ? m.epoch : null,
			owners: Array.isArray(m.owners) ? m.owners.map((o) => (typeof o === 'string' ? o : null)) : [],
			// Durable's own field: opaque to this file, so it is passed through as whatever the
			// record holds — absent on a record written before checkpoints existed decodes as
			// null, never dropped.
			checkpoint: m.checkpoint ?? null,
			// Written beside the checkpoint only when it is a different value (`recordEntry`); Forge's
			// checkpoint IS its turn-start snapshot.
			...(isTurnSnapshot(m.snapshot) ? { snapshot: m.snapshot } : isTurnSnapshot(m.checkpoint) ? { snapshot: m.checkpoint } : {}),
			spec: m.spec,
			...(m.carry === undefined ? {} : { carry: m.carry }),
			...(isClockMs(m.clockMs) ? { clockMs: m.clockMs } : {}),
			...(m.clockPaused === true ? { clockPaused: true as const } : {}),
			...(m.clockSeated === true ? { clockSeated: true as const } : {}),
		})),
	};
}

/** A match's entry as `jvm.json` holds it: a snapshot that is its checkpoint is written once, as the checkpoint (`readJvmRecord`). */
function recordEntry(entry: JvmRecord['matches'][number]): JvmRecord['matches'][number] {
	if (entry.snapshot !== entry.checkpoint) return entry;
	const { snapshot: _same, ...once } = entry;
	return once;
}

/** The config object the bridge reads from a `start` line. `matchId` first: a refusal quotes the line's first 200 characters. */
function bridgeConfig(matchId: string, spec: MatchSpec, aiFlatMc: AiFlatMc): Record<string, unknown> {
	return { matchId, ...spec, aiFlatMc };
}

/** The match id a refused `start` named, from the `rejected` line's quote of it. */
function refusedStart(command: unknown): string | null {
	if (typeof command !== 'string' || !command.startsWith('{"t":"start"')) return null;
	return /"matchId":"([^"]+)"/.exec(command)?.[1] ?? null;
}

/* ── The coordinator ─────────────────────────────────────────────────── */

/** One match in a JVM. */
interface Hosted<L extends { t: string }, C extends { t: string }> {
	readonly id: string;
	readonly jvm: Jvm<L, C>;
	/** Null while it is an orphan nobody has claimed: its lines are kept, not delivered. */
	events: HostEvents<L, C> | null;
	entry: JvmRecord['matches'][number];
	/** Its entry changed since `jvm.json` last held it, so a failed rewrite knows whose change it lost. */
	changed: boolean;
	stopping: boolean;
	ended: boolean;
	handed: boolean;
	/** Why its stream has a hole, once it has one. */
	degraded: string | null;
	/** The message of its `fatal`, for its exit. */
	fatal: string | null;
	stopTimer: NodeJS.Timeout | null;
	/** Its stream's descriptor, open from its first entry until it ends, degrades or is let go. */
	stream: number | null;
	/**
	 * Placed behind its old copy (a restore, which keeps the id) on a JVM still stopping that copy:
	 * its `start` and every command it is sent wait here until that copy's `stopped`. Null once sent.
	 */
	held: C[] | null;
}

/** One `--host` JVM. */
interface Jvm<L extends { t: string }, C extends { t: string }> {
	readonly hostId: string;
	/** Where its record and its matches' streams live: `<workDir>/<hostId>`. */
	readonly dir: string;
	readonly transport: JvmTransport;
	readonly startedAt: string;
	orphanedAt: string | null;
	warm: boolean;
	exited: boolean;
	retiring: boolean;
	/** Takes no new match, and retires once its last one ends (`drain`). */
	draining: boolean;
	/** Taken back from an earlier server (`adopt`), not launched by this one. */
	readonly adopted: boolean;
	released: boolean;
	readonly matches: Map<string, Hosted<L, C>>;
	/** Restored matches waiting for their old copy here to stop (`Hosted.held`), by id. */
	readonly waiting: Map<string, Hosted<L, C>>;
	lastHeard: number;
	lastCheck: number;
	/** Watched for silence from its boot (`JvmTransport.onBooting`, else its launch); an attached JVM from its first line. */
	livenessArmed: boolean;
	unresponsive: string | null;
	liveness: NodeJS.Timeout | null;
	idle: NodeJS.Timeout | null;
}

export interface JvmPoolOptions {
	/** Keep one JVM with room booted ahead of the next match. Default: `config.warmJvm`. */
	warm?: boolean;
	/**
	 * JVMs this pool will run at once, or a function read at each launch (a claw's count falls while
	 * it also runs the draft bot). Default `MAX_CONCURRENT_MATCHES`.
	 */
	maxJvms?: number | (() => number);
	/** Wait before launching a warm JVM again after one failed to boot. Default `WARM_RETRY_MS`. */
	warmRetryMs?: number;
	/** A JVM empty this long is retired, unless it is the warm one. Default `IDLE_JVM_MS`. */
	idleMs?: number;
	/** A match asked to stop is let go this long without its `stopped`. Default `MATCH_STOP_MS`. */
	matchStopMs?: number;
	/** Sweep `workDir` of what an earlier process left before the first JVM. Default true. Ignored with `launcher`. */
	sweep?: boolean;
	/** Where JVMs run. Default: this machine (`localJvmLauncher`). */
	launcher?: JvmLauncher;
	/** Forge cut an AI decision short in one of this pool's JVMs ("AI cutoffs" in the module header). */
	onCutoff?: (cutoff: AiCutoff) => void;
	log?: (entry: Record<string, unknown>) => void;
}

/** One `cutoff` line: its JVM, the match whose game was cut (null: the JVM's own), and the AI's top Forge frame. */
export interface AiCutoff {
	hostId: string;
	matchId: string | null;
	where: string | null;
}

/** The JVM factory. `room()` and friends are for `start-queue.ts`, diagnostics and the benchmark. */
export type JvmHostFactory<L extends { t: string }, C extends { t: string }> = MatchHostFactory<L, C> & {
	close(): void;
	room(): 'warm' | 'booting' | 'none';
	booting(): number;
	watchRoom(listener: () => void): void;
	orphans(): Promise<MatchRecord[]>;
	attach(record: MatchRecord, events: HostEvents<L, C>): MatchHost<C>;
	handOverAll(): string[];
	reapOnExit(): ReapResult;
	/** JVMs this pool holds, with their matches and the restores waiting in them for an old copy to stop: for placement, diagnostics and tests. */
	jvms(): { hostId: string; warm: boolean; draining: boolean; adopted: boolean; matches: string[]; waiting: string[] }[];
	/** Place nothing more into this JVM, and retire it once its matches end (a heap past `recycleWanted`). */
	drain(hostId: string, why: string): void;
	/**
	 * Kill every JVM now and launch none again: the host failed, and its matches were moved. Each
	 * match's exit still reaches its events, with `why`.
	 */
	abandon(why: string): void;
};

/**
 * Matches placed into shared `--host` JVMs. A match's own `HostEvents.log` receives what is about
 * that match; what is about a JVM goes to `options.log`.
 */
export function jvmHostFactory<L extends { t: string }, C extends { t: string }>(config: JvmHostConfig, options: JvmPoolOptions = {}): JvmHostFactory<L, C> {
	const warmWanted = options.warm ?? config.warmJvm;
	const maxJvmsOption = options.maxJvms ?? MAX_CONCURRENT_MATCHES;
	const maxJvms = (): number => (typeof maxJvmsOption === 'number' ? maxJvmsOption : maxJvmsOption());
	const perJvm = config.perJvm ?? MATCHES_PER_JVM;
	const idleMs = options.idleMs ?? IDLE_JVM_MS;
	const matchStopMs = options.matchStopMs ?? MATCH_STOP_MS;
	const unresponsiveMs = config.unresponsiveMs ?? UNRESPONSIVE_MS;
	const poolLog = options.log ?? jsonLogger('cardtable-play');
	const launcher = options.launcher ?? localJvmLauncher(config, { sweep: options.sweep ?? true, log: poolLog });
	const jvms = new Set<Jvm<L, C>>();
	/** Orphans from an earlier server, not yet claimed. */
	const pending = new Map<string, Hosted<L, C>>();
	const roomWatchers: (() => void)[] = [];
	let bootFailures = 0;
	let retry: NodeJS.Timeout | null = null;
	let claimDeadline: NodeJS.Timeout | null = null;
	let closed = false;
	/** `reapOnExit` is running: a JVM's end is not news to a `Match` in a process that is going. */
	let reaping = false;

	const notifyRoom = (): void => {
		for (const listener of roomWatchers) listener();
	};
	const liveJvms = (): Jvm<L, C>[] => [...jvms].filter((j) => !j.exited && !j.retiring && !j.released);
	/** The matches a JVM holds, counting the restores waiting in it for their old copy to stop. */
	const load = (jvm: Jvm<L, C>): number => jvm.matches.size + jvm.waiting.size;
	const hasRoom = (jvm: Jvm<L, C>): boolean => load(jvm) < perJvm && !jvm.draining;

	/* ── The record and the streams ── */

	function writeRecord(jvm: Jvm<L, C>): void {
		if (jvm.released || jvm.exited) return;
		// A match being stopped is not one a later server should take back: it would replay into a
		// new `Match` only to meet its `stopped`.
		const hosted = [...jvm.matches.values()].filter((h) => !h.ended && !h.stopping && h.degraded === null);
		const record: JvmRecord = {
			hostId: jvm.hostId,
			startedAt: jvm.startedAt,
			...(jvm.orphanedAt === null ? {} : { orphanedAt: jvm.orphanedAt }),
			matches: hosted.map((h) => recordEntry(h.entry)),
		};
		try {
			writeFileAtomicSync(join(jvm.dir, JVM_RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`);
			for (const h of hosted) h.changed = false;
		} catch (err) {
			// The old record is whole (`writeFileAtomicSync`), so it names each match as it was. One whose
			// entry changed since cannot be re-attached as it is now, and must not be handed over.
			poolLog({ evt: 'jvm-record-failed', id: jvm.hostId, error: (err as Error).message });
			for (const h of hosted) if (h.changed) degrade(h, `its record could not be written (${(err as Error).message})`);
		}
	}

	/**
	 * Keep one entry — a bridge line as it came, or `{ c: command }` — in the match's stream. An
	 * entry that cannot be kept degrades the match.
	 */
	function persist(h: Hosted<L, C>, json: string): void {
		if (h.degraded !== null) return;
		try {
			h.stream ??= openSync(streamFile(h.jvm.dir, h.id), 'a');
			appendFileSync(h.stream, `${json}\n`);
		} catch (err) {
			degrade(h, `its stream could not be written (${(err as Error).message})`);
		}
	}

	/** Let go of the match's stream descriptor: it has ended, degraded, or been handed over. */
	function closeStream(h: Hosted<L, C>): void {
		if (h.stream === null) return;
		const fd = h.stream;
		h.stream = null;
		try {
			closeSync(fd);
		} catch (err) {
			(h.events?.log ?? poolLog)({ evt: 'match-stream-close-failed', matchId: h.id, error: (err as Error).message });
		}
	}

	/**
	 * Remove an ended match's stream: nothing replays a match that is over. Not a handed-over match's
	 * (the next server replays it), not a degraded one's (moved aside for a reader), and not one that
	 * never started (`held`): the file at its path is still its old copy's.
	 */
	function dropStream(h: Hosted<L, C>): void {
		if (h.held !== null || h.handed || h.degraded !== null) return;
		try {
			rmSync(streamFile(h.jvm.dir, h.id), { force: true });
		} catch (err) {
			(h.events?.log ?? poolLog)({ evt: 'match-stream-remove-failed', matchId: h.id, error: (err as Error).message });
		}
	}

	/** The match has a hole now, so it can never be replayed: it plays on here, but cannot outlive us. */
	function degrade(h: Hosted<L, C>, cause: string): void {
		if (h.degraded !== null) return;
		h.degraded = `${cause}, so a replay would give the seats a board Forge does not have`;
		const log = h.events?.log ?? poolLog;
		log({ evt: 'match-degraded', level: 'error', matchId: h.id, hostId: h.jvm.hostId, why: h.degraded });
		closeStream(h);
		try {
			renameSync(streamFile(h.jvm.dir, h.id), brokenStreamFile(h.jvm.dir, h.id));
		} catch (err) {
			// No stream yet, or the rename failed: either way no replay will find a whole one.
			log({ evt: 'match-stream-rename-failed', matchId: h.id, error: (err as Error).message });
		}
	}

	/** Feed a match's stream back to it. Returns how many entries it had. */
	function replay(h: Hosted<L, C>, events: HostEvents<L, C>): number {
		let text: string;
		try {
			text = readFileSync(streamFile(h.jvm.dir, h.id), 'utf8');
		} catch (err) {
			events.log({ evt: 'replay-unreadable', matchId: h.id, error: (err as Error).message });
			return 0;
		}
		let replayed = 0;
		for (const raw of text.split('\n')) {
			if (raw === '') continue;
			let entry: unknown;
			try {
				entry = JSON.parse(raw);
			} catch {
				// Only ever the last line, and only if the old process died between the write and the
				// newline: the seat is one frame behind, and its next delta will say so.
				events.log({ evt: 'replay-truncated', matchId: h.id, bytes: raw.length });
				continue;
			}
			if (typeof entry !== 'object' || entry === null) continue;
			const sent = (entry as { c?: unknown }).c;
			if (typeof sent === 'object' && sent !== null) {
				events.replayed?.(sent as unknown as C);
				replayed += 1;
				continue;
			}
			if (!LINE_TYPES.has(String((entry as { t?: unknown }).t))) continue;
			// Kept with the bridge's `match` stamp, which `onText` takes off a live line.
			const { match: _stamp, ...line } = entry as { match?: unknown };
			events.line(line as unknown as L);
			replayed += 1;
		}
		return replayed;
	}

	/* ── JVMs ── */

	function track(hostId: string, dir: string, transport: JvmTransport, from: { warm: boolean; startedAt: string; orphanedAt: string | null; adopted?: boolean }): Jvm<L, C> {
		const jvm: Jvm<L, C> = {
			hostId,
			dir,
			transport,
			startedAt: from.startedAt,
			orphanedAt: from.orphanedAt,
			warm: from.warm,
			exited: false,
			retiring: false,
			draining: false,
			adopted: from.adopted ?? false,
			released: false,
			matches: new Map(),
			waiting: new Map(),
			lastHeard: Date.now(),
			lastCheck: Date.now(),
			livenessArmed: !from.warm,
			unresponsive: null,
			liveness: null,
			idle: null,
		};
		jvms.add(jvm);
		// A launch still waiting on its runtime (a claw's install) is not silent yet: its clock starts with the boot.
		if (jvm.livenessArmed && transport.onBooting !== undefined) {
			jvm.livenessArmed = false;
			transport.onBooting(() => {
				jvm.lastHeard = Date.now();
				jvm.livenessArmed = true;
			});
		}
		transport.onLine((text) => onText(jvm, text));
		transport.onExit((reason) => onJvmExit(jvm, reason));
		watchLiveness(jvm);
		return jvm;
	}

	/** Boot a new JVM. Throws what the launcher throws. */
	function launch(): Jvm<L, C> {
		const down = launcher.unavailable?.() ?? null;
		if (down !== null) throw new Error(`no JVM can be launched here: ${down}`);
		const hostId = `h-${randomBytes(6).toString('hex')}`;
		const transport = launcher.launch(hostId, { xmxMb: config.xmxMb ?? JVM_HEAP_MB });
		const dir = join(config.workDir, hostId);
		mkdirSync(dir, { recursive: true });
		const jvm = track(hostId, dir, transport, { warm: false, startedAt: new Date().toISOString(), orphanedAt: null });
		writeRecord(jvm);
		poolLog({ evt: 'jvm-launched', id: hostId, jvms: jvms.size });
		notifyRoom();
		return jvm;
	}

	/**
	 * Kill a JVM that has said nothing for `unresponsiveMs`. A check that itself ran late means
	 * THIS process was not reading — its event loop stalled — so the clock restarts rather than
	 * blaming the JVM.
	 */
	function watchLiveness(jvm: Jvm<L, C>): void {
		const timer = setInterval(() => {
			const now = Date.now();
			if (now - jvm.lastCheck > 3 * LIVENESS_CHECK_MS) jvm.lastHeard = now;
			jvm.lastCheck = now;
			if (!jvm.livenessArmed || jvm.exited || jvm.released) return;
			const silentMs = now - jvm.lastHeard;
			if (silentMs < unresponsiveMs) return;
			clearInterval(timer);
			jvm.liveness = null;
			jvm.unresponsive = `the JVM stopped answering (nothing from it for ${Math.round(silentMs / 1000)} s), so it was killed`;
			poolLog({ evt: 'jvm-unresponsive', id: jvm.hostId, silentMs, matches: [...jvm.matches.keys()] });
			jvm.transport.kill();
		}, LIVENESS_CHECK_MS);
		timer.unref();
		jvm.liveness = timer;
	}

	function onText(jvm: Jvm<L, C>, text: string): void {
		jvm.lastHeard = Date.now();
		jvm.livenessArmed = true;
		// Liveness only: never kept, never forwarded. The bridge writes `t` first (`PlayBridge.line`).
		if (text.startsWith('{"t":"alive"')) return;
		let value: unknown;
		try {
			value = text.startsWith('{') ? JSON.parse(text) : null;
		} catch {
			value = null;
		}
		if (typeof value !== 'object' || value === null || typeof (value as { t?: unknown }).t !== 'string') {
			poolLog({ evt: 'bridge-noise', id: jvm.hostId, text: text.slice(0, 200) });
			return;
		}
		const { match, ...line } = value as { t: string; match?: unknown } & Record<string, unknown>;
		if (line.t === 'cutoff') {
			// Counted whoever it names: a match that has just ended was still cut short on this JVM.
			aiCutoff(jvm, typeof match === 'string' && match !== jvm.hostId ? match : null, typeof line.where === 'string' ? line.where : null);
			return;
		}
		if (match === jvm.hostId) {
			onHostLine(jvm, line);
			return;
		}
		const h = typeof match === 'string' ? jvm.matches.get(match) : undefined;
		if (h === undefined || h.ended) {
			poolLog({ evt: 'bridge-wrong-match', id: jvm.hostId, got: match, line: line.t });
			return;
		}
		if (line.t === 'stopped') {
			matchEnded(h);
			return;
		}
		if (!LINE_TYPES.has(line.t)) {
			poolLog({ evt: 'bridge-noise', id: jvm.hostId, text: text.slice(0, 200) });
			return;
		}
		// A JVM given up on (abandoned with its claw, or killed as silent) is gone for its matches: they
		// have moved, and its claw's records may already be moved aside (2026-11-09: a late line wrote
		// into a renamed run directory and logged its moved match as degraded).
		if (jvm.unresponsive !== null) return;
		if (line.t === 'fatal') h.fatal = String(line.message);
		persist(h, text);
		if (h.events !== null && !h.handed) h.events.line(line as unknown as L);
	}

	function aiCutoff(jvm: Jvm<L, C>, matchId: string | null, where: string | null): void {
		const h = matchId === null ? undefined : jvm.matches.get(matchId);
		(h?.events?.log ?? poolLog)({ evt: 'ai-cutoff', id: jvm.hostId, matchId, where });
		options.onCutoff?.({ hostId: jvm.hostId, matchId, where });
	}

	/** A line about the JVM itself: `warm`, or a `start` it refused. */
	function onHostLine(jvm: Jvm<L, C>, line: { t: string } & Record<string, unknown>): void {
		if (line.t === 'warm') {
			jvm.warm = true;
			bootFailures = 0;
			poolLog({ evt: 'jvm-warm', id: jvm.hostId, bootMs: line.bootMs, matches: jvm.matches.size });
			notifyRoom();
			replenish();
			return;
		}
		const refused = line.t === 'rejected' ? refusedStart(line.command) : null;
		const h = refused === null ? undefined : jvm.matches.get(refused);
		if (h !== undefined && !h.ended) {
			// A one-match JVM said `fatal` and exited for this; here the JVM goes on and only the match ends.
			const message = `Forge refused the match: ${String(line.message)}`;
			h.fatal = message;
			h.events?.line({ t: 'fatal', message } as unknown as L);
			matchEnded(h);
			return;
		}
		poolLog({ evt: 'bridge-host-line', id: jvm.hostId, line });
	}

	/** The match is over in Forge: its `stopped` came, or nobody is waiting for it any more. */
	function matchEnded(h: Hosted<L, C>): void {
		if (h.ended) return;
		h.ended = true;
		if (h.stopTimer !== null) clearTimeout(h.stopTimer);
		closeStream(h);
		// Before a restore waiting behind it starts: that one's stream has the same path.
		dropStream(h);
		if (pending.get(h.id) === h) pending.delete(h.id);
		const jvm = h.jvm;
		// By identity: a restore of this id may be waiting beside it (`held`), or be it.
		if (jvm.matches.get(h.id) === h) jvm.matches.delete(h.id);
		if (jvm.waiting.get(h.id) === h) jvm.waiting.delete(h.id);
		const next = h.held === null ? jvm.waiting.get(h.id) : undefined;
		if (next !== undefined) startHeld(next);
		else writeRecord(jvm);
		if (h.events !== null && !h.handed) {
			h.events.exit(
				h.stopping
					? 'stopped'
					: h.fatal !== null
						? `Forge failed: ${h.fatal}`
						: h.entry.spec.headless !== undefined
							? PLAYED_OUT
							: 'Forge ended the match without being asked to',
			);
		}
		if (load(jvm) === 0) idle(jvm);
		notifyRoom();
		replenish();
	}

	function onJvmExit(jvm: Jvm<L, C>, reason: string): void {
		if (jvm.exited) return;
		jvm.exited = true;
		jvms.delete(jvm);
		if (jvm.liveness !== null) clearInterval(jvm.liveness);
		if (jvm.idle !== null) clearTimeout(jvm.idle);
		const why = jvm.unresponsive ?? reason;
		const lost = [...jvm.matches.values(), ...jvm.waiting.values()].filter((h) => !h.ended);
		for (const h of lost) {
			h.ended = true;
			if (h.stopTimer !== null) clearTimeout(h.stopTimer);
			closeStream(h);
			if (pending.get(h.id) === h) pending.delete(h.id);
			if (!reaping && h.events !== null && !h.handed) h.events.exit(h.stopping ? 'stopped' : why);
		}
		jvm.matches.clear();
		jvm.waiting.clear();
		// A claw's mirror of its record and streams: nothing re-attaches a JVM that is gone.
		if (launcher.settlesRunDirs !== true && !lost.some((h) => h.handed)) {
			try {
				rmSync(jvm.dir, { recursive: true, force: true });
			} catch (err) {
				poolLog({ evt: 'jvm-dir-remove-failed', id: jvm.hostId, dir: jvm.dir, error: (err as Error).message });
			}
		}
		if (reaping) return;
		if (lost.some((h) => !h.stopping)) {
			poolLog({ evt: 'jvm-lost', level: 'error', id: jvm.hostId, reason: why, matches: lost.map((h) => h.id) });
		} else {
			poolLog({ evt: 'jvm-ended', id: jvm.hostId, reason: why });
		}
		if (!jvm.warm && !jvm.retiring) {
			bootFailures += 1;
			poolLog({ evt: 'jvm-boot-failed', id: jvm.hostId, reason: why, failures: bootFailures });
			if (bootFailures === WARM_MAX_FAILURES) {
				poolLog({ evt: 'warm-disabled', reason: `${bootFailures} JVMs died before warm; a match launches its own` });
			}
			notifyRoom();
			retryLater();
			return;
		}
		notifyRoom();
		replenish();
	}

	/** Ask the JVM to go, and make sure it does. Its exit is not a failure of anything. */
	function retire(jvm: Jvm<L, C>, why: string): void {
		if (jvm.retiring || jvm.exited || jvm.released) return;
		jvm.retiring = true;
		if (jvm.idle !== null) clearTimeout(jvm.idle);
		poolLog({ evt: 'jvm-retired', id: jvm.hostId, why });
		jvm.transport.send(JSON.stringify({ t: 'stop', match: jvm.hostId }));
		const kill = setTimeout(() => jvm.transport.kill(), config.stopGraceMs);
		kill.unref();
		notifyRoom();
	}

	/** The JVM has no matches: retire it now, or after `idleMs` unless it is the warm one then. */
	function idle(jvm: Jvm<L, C>): void {
		if (load(jvm) > 0 || jvm.exited || jvm.retiring || jvm.released) return;
		if (closed || !warmWanted || jvm.draining) {
			retire(jvm, closed ? 'closing' : jvm.draining ? 'drained' : 'no match left, and no JVM is kept warm');
			return;
		}
		if (jvm.idle !== null) clearTimeout(jvm.idle);
		jvm.idle = setTimeout(() => {
			jvm.idle = null;
			if (load(jvm) > 0) return;
			if (liveJvms().some((other) => other !== jvm && hasRoom(other))) retire(jvm, `no match for ${idleMs} ms`);
			else idle(jvm);
		}, idleMs);
		jvm.idle.unref();
	}

	function retryLater(): void {
		if (retry !== null || closed) return;
		retry = setTimeout(() => {
			retry = null;
			replenish();
		}, options.warmRetryMs ?? WARM_RETRY_MS);
		retry.unref();
	}

	/**
	 * Keep one JVM with room — but launch it only while no JVM is booting. Starts fill a booting JVM
	 * as readily as a warm one, so without that bound a burst would launch one warm JVM per
	 * `perJvm` starts, all booting at once, past `start-queue.ts`'s limit (a burst of 8 at 2 per
	 * JVM had 4 booting together on a claw). It is asked again when a JVM turns warm. Never throws: it runs after a placement, on a JVM's exit and from a
	 * timer, and none of those may fail for it (a full disk made staging throw from a timer, which
	 * is the whole server). A launch that throws counts as a failed boot.
	 */
	function replenish(): void {
		if (!warmWanted || closed || retry !== null || bootFailures >= WARM_MAX_FAILURES) return;
		if (liveJvms().some((j) => hasRoom(j) || !j.warm) || jvms.size >= maxJvms()) return;
		// Gone, not failing: what follows a lost link is its pool's abandonment, never a boot.
		if ((launcher.unavailable?.() ?? null) !== null) return;
		try {
			launch();
		} catch (err) {
			bootFailures += 1;
			poolLog({ evt: 'jvm-launch-failed', error: (err as Error).message, failures: bootFailures });
			if (bootFailures === WARM_MAX_FAILURES) poolLog({ evt: 'warm-disabled', reason: `${bootFailures} JVMs could not be launched; a match launches its own` });
			retryLater();
		}
	}

	/* ── Matches ── */

	/** Send a match's `start` to its JVM: at once, or (`held`) once the old copy of its id there has stopped. */
	function sendStart(h: Hosted<L, C>): void {
		h.jvm.transport.send(JSON.stringify({ t: 'start', config: bridgeConfig(h.id, h.entry.spec, config.aiFlatMc ?? 'off'), match: h.jvm.hostId }));
	}

	/**
	 * The old copy of a restored match has stopped in its JVM: the restore takes its place there, its
	 * `start` first and then every command it was sent meanwhile, in order. The bridge has let go of the
	 * id by then (`PlayBridge.startHosted` removes it before it says `stopped`).
	 */
	function startHeld(h: Hosted<L, C>): void {
		const held = h.held ?? [];
		const jvm = h.jvm;
		h.held = null;
		jvm.waiting.delete(h.id);
		jvm.matches.set(h.id, h);
		writeRecord(jvm);
		(h.events?.log ?? poolLog)({ evt: 'match-start-released', matchId: h.id, hostId: jvm.hostId, waitedMs: Date.now() - Date.parse(h.entry.startedAt), commands: held.length });
		sendStart(h);
		for (const command of held) {
			persist(h, JSON.stringify({ c: command }));
			jvm.transport.send(JSON.stringify({ ...command, match: h.id }));
		}
	}

	function stopMatch(h: Hosted<L, C>): void {
		if (h.stopping || h.ended) return;
		h.stopping = true;
		// Never started: a `stop` of its id would reach the old copy it waits behind, which is already stopping.
		if (h.held !== null) {
			matchEnded(h);
			return;
		}
		// Out of the record now, not at its `stopped`: a JVM killed before that (remote, unconfirmed)
		// would otherwise offer the match to the next server.
		writeRecord(h.jvm);
		h.jvm.transport.send(JSON.stringify({ t: 'stop', match: h.id }));
		h.stopTimer = setTimeout(() => {
			(h.events?.log ?? poolLog)({ evt: 'match-stop-unanswered', matchId: h.id, hostId: h.jvm.hostId, afterMs: matchStopMs });
			matchEnded(h);
		}, matchStopMs);
		h.stopTimer.unref();
	}

	function hostFace(h: Hosted<L, C>): MatchHost<C> {
		return {
			send: (command: C) => {
				if (command.t === 'stop') {
					stopMatch(h);
					return;
				}
				if (h.ended || h.jvm.exited) return;
				if (h.held !== null) {
					h.held.push(command);
					return;
				}
				// Kept in the same stream, in the same order, as the lines that came back: a replay
				// has to know which asks the old server had already answered.
				persist(h, JSON.stringify({ c: command }));
				h.jvm.transport.send(JSON.stringify({ ...command, match: h.id }));
			},
			stop: () => stopMatch(h),
			remember: (state) => {
				const { clockPaused: _was, clockSeated: _seated, carry: _carried, ...entry } = h.entry;
				h.entry = {
					...entry,
					epoch: state.epoch,
					owners: state.owners,
					// Whatever the caller's own game last had of its `{ t: 'checkpoint' }` line — see `Durable`'s own doc.
					checkpoint: state.checkpoint ?? null,
					...(state.snapshot === undefined ? {} : { snapshot: state.snapshot }),
					...(state.carry === undefined ? {} : { carry: state.carry }),
					...(state.clockMs === undefined ? {} : { clockMs: state.clockMs }),
					...(state.clockPaused === true ? { clockPaused: true as const } : {}),
					...(state.clockSeated === true ? { clockSeated: true as const } : {}),
				};
				h.changed = true;
				writeRecord(h.jvm);
			},
			handOver: () => {
				if (h.degraded !== null && !h.ended && !h.jvm.exited) {
					(h.events?.log ?? poolLog)({
						evt: 'jvm-handover-refused',
						matchId: h.id,
						hostId: h.jvm.hostId,
						why: `this match cannot be kept across a restart: ${h.degraded}`,
					});
					return false;
				}
				// Not started yet: Forge has no game of it for a later server to take back.
				if (h.ended || h.stopping || h.held !== null || h.jvm.exited || h.jvm.released || h.events === null) return false;
				// A bot game is not kept: nobody can watch it, and the room plays it again (`play/botgames.ts`).
				if (h.entry.spec.headless !== undefined) return false;
				h.handed = true;
				return true;
			},
		};
	}

	/**
	 * Where a new match goes: the fullest warm JVM with room, else one booting, else none. Never one
	 * still holding a match of `matchId`: a restored match keeps its id (`MatchRegistry.restore`), and
	 * a JVM routes its lines by id, so the new game must not run beside the old one there.
	 */
	function placeFor(matchId?: string): Jvm<L, C> | null {
		const open = liveJvms().filter((j) => hasRoom(j) && (matchId === undefined || (!j.matches.has(matchId) && !j.waiting.has(matchId))));
		const warm = open.filter((j) => j.warm).sort((a, b) => load(b) - load(a));
		return warm[0] ?? open[0] ?? null;
	}

	/**
	 * The JVM where `matchId`'s old copy is being stopped, when the restore can take its place there
	 * once it goes: a claw runs one JVM, so without this a Restart turn found no room (2026-11-29).
	 */
	function behindOldCopy(matchId: string): Jvm<L, C> | null {
		return (
			liveJvms().find((j) => {
				const old = j.matches.get(matchId);
				return old !== undefined && old.stopping && !old.ended && !j.draining && !j.waiting.has(matchId) && load(j) <= perJvm;
			}) ?? null
		);
	}

	/** Why no JVM of this pool takes `matchId`, JVM by JVM: "full" only when every one is. */
	function noRoom(matchId: string): string {
		const why = (j: Jvm<L, C>): string => {
			if (j.retiring) return 'is retiring';
			if (j.draining) return 'is draining';
			const old = j.matches.get(matchId);
			if (old !== undefined && !old.stopping) return 'still runs its old copy, which was not asked to stop';
			if (j.waiting.has(matchId)) return 'already holds a restore of it, waiting for its old copy to stop';
			return load(j) >= perJvm ? `is full (${load(j)} of ${perJvm})` : 'has room';
		};
		const all = [...jvms];
		if (all.every((j) => why(j).startsWith('is full'))) return `every Forge JVM is full (${jvms.size} of ${maxJvms()}, ${perJvm} matches each)`;
		return `no Forge JVM here can take ${matchId}: ${all.map((j) => `${j.hostId} ${why(j)}`).join('; ')}; ${jvms.size} of ${maxJvms()} JVMs running`;
	}

	/**
	 * Throws when the match cannot be given a JVM (none can take it at `maxJvms`, or a launch that
	 * throws), and leaves nothing behind. The caller fails the match (`Match.start`). A restore whose
	 * old copy is being stopped in a JVM waits there for it (`held`) rather than in a JVM still booting
	 * or a launch: a match's stop takes far less than a boot.
	 */
	const factory = ((matchId: string, spec: MatchSpec, events: HostEvents<L, C>): MatchHost<C> => {
		const open = placeFor(matchId);
		const after = open?.warm === true ? null : behindOldCopy(matchId);
		const behind = after !== null;
		let jvm = after ?? open;
		if (jvm === null) {
			if (jvms.size >= maxJvms()) throw new Error(noRoom(matchId));
			jvm = launch();
		}
		if (jvm.idle !== null) clearTimeout(jvm.idle);
		jvm.idle = null;
		const h: Hosted<L, C> = {
			id: matchId,
			jvm,
			events,
			entry: { matchId, startedAt: new Date().toISOString(), epoch: null, owners: [], checkpoint: null, spec },
			changed: true,
			stopping: false,
			ended: false,
			handed: false,
			degraded: null,
			fatal: null,
			stopTimer: null,
			stream: null,
			held: behind ? [] : null,
		};
		events.log({
			evt: 'match-placed',
			matchId,
			hostId: jvm.hostId,
			warm: jvm.warm,
			matches: load(jvm) + 1,
			aiFlatMc: config.aiFlatMc ?? 'off',
			...(behind ? { behind: 'its old copy, being stopped' } : {}),
		});
		if (behind) {
			jvm.waiting.set(matchId, h);
		} else {
			jvm.matches.set(matchId, h);
			writeRecord(jvm);
			sendStart(h);
		}
		notifyRoom();
		replenish();
		return hostFace(h);
	}) as JvmHostFactory<L, C>;

	factory.room = () => {
		const at = placeFor();
		return at === null ? 'none' : at.warm ? 'warm' : 'booting';
	};
	factory.booting = () => liveJvms().filter((j) => !j.warm).length;
	factory.watchRoom = (listener) => {
		roomWatchers.push(listener);
	};
	factory.jvms = () =>
		[...jvms].map((j) => ({ hostId: j.hostId, warm: j.warm, draining: j.draining, adopted: j.adopted, matches: [...j.matches.keys()], waiting: [...j.waiting.keys()] }));

	factory.drain = (hostId: string, why: string) => {
		const jvm = [...jvms].find((j) => j.hostId === hostId);
		if (jvm === undefined || jvm.draining || jvm.exited || jvm.released) return;
		jvm.draining = true;
		poolLog({ evt: 'jvm-draining', id: hostId, why, matches: [...jvm.matches.keys()] });
		idle(jvm);
		notifyRoom();
		replenish();
	};

	factory.abandon = (why: string) => {
		closed = true;
		if (retry !== null) clearTimeout(retry);
		for (const jvm of [...jvms]) {
			poolLog({ evt: 'jvm-abandoned', id: jvm.hostId, why, matches: [...jvm.matches.keys()] });
			jvm.unresponsive = why;
			jvm.transport.kill();
		}
	};

	factory.close = () => {
		closed = true;
		if (retry !== null) clearTimeout(retry);
		if (claimDeadline !== null) clearTimeout(claimDeadline);
		for (const jvm of [...jvms]) if (jvm.matches.size === 0) retire(jvm, 'closing');
	};

	/* ── Re-attach ── */

	/** Take back a JVM an earlier server left running, and every match its record names. */
	function adopt(hostId: string): void {
		const dir = join(config.workDir, hostId);
		const record = readJvmRecord(dir);
		const transport = launcher.attach(hostId);
		const jvm = track(hostId, dir, transport, { warm: true, startedAt: record?.startedAt ?? new Date().toISOString(), orphanedAt: null, adopted: true });
		const age = record === null ? 0 : Date.now() - Date.parse(record.orphanedAt ?? record.startedAt);
		if (record === null || !(age < ORPHAN_MAX_MS)) {
			retire(jvm, record === null ? 'no readable record: its matches cannot be named' : `orphaned ${age} ms ago, past ORPHAN_MAX_MS`);
			return;
		}
		jvm.orphanedAt = record.orphanedAt ?? null;
		for (const entry of record.matches) {
			const h: Hosted<L, C> = {
				id: entry.matchId,
				jvm,
				events: null,
				entry,
				changed: false,
				stopping: false,
				ended: false,
				handed: false,
				degraded: null,
				fatal: null,
				stopTimer: null,
				stream: null,
				held: null,
			};
			jvm.matches.set(h.id, h);
			if (existsSync(streamFile(dir, h.id))) {
				pending.set(h.id, h);
			} else {
				// Its stream broke under the server before: a replay would be wrong, so it ends here.
				poolLog({ evt: 'match-not-resumable', matchId: h.id, hostId, why: 'its stream is not whole' });
				stopMatch(h);
			}
		}
		poolLog({ evt: 'jvm-adopted', id: hostId, matches: [...jvm.matches.keys()], orphanedAt: jvm.orphanedAt });
		if (jvm.matches.size === 0) idle(jvm);
	}

	/**
	 * A launcher that does not settle its JVMs' directories (a claw's mirror) leaves one behind for
	 * every JVM that ended while no server held it. Once discovery has answered, a directory no
	 * running JVM and no JVM of this pool claims is nobody's: removed.
	 */
	function sweepMirrors(running: readonly string[]): void {
		if (launcher.settlesRunDirs === true) return;
		const claimed = new Set([...running, ...[...jvms].map((j) => j.hostId)]);
		const removed: string[] = [];
		let entries: string[];
		try {
			entries = readdirSync(config.workDir);
		} catch {
			return;
		}
		for (const name of entries.sort()) {
			if (!RUN_DIR_NAME.test(name) || claimed.has(name)) continue;
			try {
				rmSync(join(config.workDir, name), { recursive: true, force: true });
				removed.push(name);
			} catch (err) {
				poolLog({ evt: 'jvm-dir-remove-failed', id: name, error: (err as Error).message });
			}
		}
		if (removed.length > 0) poolLog({ evt: 'jvm-mirrors-swept', workDir: config.workDir, removed });
	}

	/** Nobody came back for these. See "A match outlives its server". */
	function dropUnclaimed(): void {
		for (const h of [...pending.values()]) {
			poolLog({ evt: 'orphan-unclaimed', matchId: h.id, hostId: h.jvm.hostId, afterMs: ORPHAN_CLAIM_MS });
			pending.delete(h.id);
			stopMatch(h);
		}
	}

	// The warm JVM is launched once discovery has answered, not before: a JVM taken back with room
	// IS the warm one, and a fresh boot beside it after every deploy only spent a boot's CPU while
	// the matches were resuming (Forge run 40566453363: each e2e restart booted a second JVM, 30 s+
	// on a loaded claw).
	const found: Promise<void> = launcher
		.running()
		.then((hostIds) => {
			sweepMirrors(hostIds);
			for (const hostId of hostIds) {
				try {
					adopt(hostId);
				} catch (err) {
					poolLog({ evt: 'jvm-adopt-failed', id: hostId, error: (err as Error).message });
				}
			}
			if (pending.size > 0) {
				claimDeadline = setTimeout(dropUnclaimed, ORPHAN_CLAIM_MS);
				claimDeadline.unref();
			}
			replenish();
		})
		.catch((err: unknown) => {
			poolLog({ evt: 'jvm-running-failed', error: (err as Error).message });
			replenish();
		});

	factory.orphans = async () => {
		await found;
		return [...pending.values()]
			.map((h) => ({ ...h.entry, hostId: h.jvm.hostId, ...(h.jvm.orphanedAt === null ? {} : { orphanedAt: h.jvm.orphanedAt }) }))
			.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
	};

	factory.attach = (record: MatchRecord, events: HostEvents<L, C>): MatchHost<C> => {
		const h = pending.get(record.matchId);
		if (h === undefined) throw new Error(`there is no orphan match ${record.matchId} to attach to`);
		pending.delete(record.matchId);
		// Replay, THEN deliver live lines. A live delta applied before the `setGameView` it follows
		// would give the seat a board Forge does not have; the order holds because the replay is
		// synchronous and Node is single-threaded.
		const replayed = replay(h, events);
		h.events = events;
		events.log({ evt: 'match-resumed', matchId: h.id, hostId: h.jvm.hostId, replayed });
		return hostFace(h);
	};

	/* ── Going down ── */

	/** Let go of a JVM with a handed-over match: stamped, released, its matches left to the next server. */
	function release(jvm: Jvm<L, C>): void {
		jvm.orphanedAt = new Date().toISOString();
		writeRecord(jvm);
		jvm.released = true;
		if (jvm.liveness !== null) clearInterval(jvm.liveness);
		if (jvm.idle !== null) clearTimeout(jvm.idle);
		for (const h of jvm.matches.values()) {
			if (h.stopTimer !== null) clearTimeout(h.stopTimer);
			closeStream(h);
		}
		jvms.delete(jvm);
		jvm.transport.release();
	}

	/** SIGTERM: every live match is left running for the next process. Returns the matches handed over. */
	factory.handOverAll = (): string[] => {
		const handed: string[] = [];
		for (const jvm of [...jvms]) {
			for (const h of jvm.matches.values()) if (hostFace(h).handOver!()) handed.push(h.id);
		}
		factory.close();
		for (const jvm of [...jvms]) if ([...jvm.matches.values()].some((h) => h.handed)) release(jvm);
		return handed;
	};

	/**
	 * The last word before `process.exit`. It asks the pool, not the match statuses: the only
	 * question is whether a JVM holds a match that was handed over. Orphans from an EARLIER server
	 * that nobody claimed are among the JVMs and are let go again if a match of theirs was handed
	 * over, else ended — a match nobody claimed was stopped.
	 */
	factory.reapOnExit = (): ReapResult => {
		closed = true;
		reaping = true;
		if (retry !== null) clearTimeout(retry);
		if (claimDeadline !== null) clearTimeout(claimDeadline);
		const result: ReapResult = { killed: [], kept: [], left: [] };
		for (const jvm of [...jvms]) {
			if ([...jvm.matches.values()].some((h) => h.handed || (pending.has(h.id) && h.degraded === null))) {
				release(jvm);
				result.kept.push(jvm.hostId);
				continue;
			}
			jvm.transport.send(JSON.stringify({ t: 'stop', match: jvm.hostId }));
			jvm.transport.kill();
			(jvm.exited ? result.killed : result.left).push(jvm.hostId);
		}
		poolLog({ evt: 'jvms-reaped', ...result });
		return result;
	};

	return factory;
}

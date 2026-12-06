/**
 * The match runtime contract: what a match needs to start (`MatchSpec`), what its host tells it
 * (`HostEvents`) and what it sends back (`MatchHost`), what a restart needs to resume it (`Durable`,
 * `MatchRecord`), and the factory that makes a host for each match (`MatchHostFactory`).
 *
 * Every runtime speaks it: the Forge JVM pool (`host.ts`), the in-process host
 * (`runtimes/in-process.ts`), the relay (`runtimes/relay-match.ts`) and the start queue's deferred
 * host (`start-queue.ts`, `deferred-host.ts`). It lives apart from the pool so that none of them,
 * nor the generic match code (`match/`), loads the JVM pool to read a type.
 */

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
 * What a match needs to start, generic over the game `G`'s own extra fields. Only `seats` (its
 * length) and {@link MatchSpec.headless} (its presence) are read by the JVM pool (`host.ts`) —
 * everything else below is opaque to it: spread onto `config.json` (`bridgeConfig`) and kept whole
 * in `JvmRecord`, never interpreted there.
 *
 * `G`'s default, `unknown` (so `KnownFields & unknown` simplifies back to `KnownFields`), keeps every
 * bare `MatchSpec` (no type argument) reading exactly the shape below. What only Forge reads — a
 * seat's `.dck` text, puzzle scenarios (`scenario`/`skipOpening`/`restore`) and coin-toss rigging
 * (`chooser`) — is Magic's own `games/magic/server/src/play/forge-spec.ts`
 * (`ForgeMatchSpec`/`ForgeSeatSpec`), which every Magic reader of a real match's spec imports
 * instead of this bare type. `format`, `handSmoothing`, `clockMs`, `seed` and `headless` are here
 * because each is generic to any room-hosted game (a format id, a clock, a seed, a bot game), and
 * `fixtures/toy-game/*` and `runtimes/relay-match.ts` build a bare `MatchSpec` directly. `seats` is
 * a plain array, with no "seat 0 is never AI" in its type (that rule is `socket.ts`'s and the
 * bridge's to enforce), so `runtimes/relay-match.ts`'s pod-sized, no-AI roster fits it as it is.
 */
export type MatchSpec<G = unknown> = {
	/** Every seat this match starts with. */
	seats: SeatSpec[];
	/** A bot game ({@link HeadlessRules}); absent for every match a player plays or watches. */
	headless?: HeadlessRules;
	/** Seeds Forge's shuffles and the precon pick, for a repeatable test run. Omitted in play. */
	seed?: number;
	/**
	 * Opaque per-game resume text, opened and written by `G`'s own `HostedMatchDeps.restoreSpec`
	 * (`match/hosted.ts`) — never read here. `fixtures/toy-game/rules.ts`'s `playToy` reads its own
	 * JSON-encoded checkpoint back from this; Magic's `ForgeMatchSpec.scenario`
	 * (`games/magic/server/src/play/forge-spec.ts`) is the Forge-shaped equivalent, kept
	 * apart from this generic field because `MatchContext.java`'s constructor reads `scenario` by
	 * that exact key, not whatever a non-Forge `G` happens to call its own resume data.
	 */
	resumeData?: string;
	/**
	 * The room's format id (`room/format-id.ts`'s `FormatId`): what a card-name ask is
	 * narrowed to (`names.ts`). Inert in the JVM — `configFrom` never reads it — and
	 * kept in `config.json` so a match taken back after a restart still has it.
	 */
	format?: string;
	/**
	 * The room's hand smoothing setting (`@hadoku/shared`'s `RoomSettings`): the
	 * opening hand is the closer of two to the deck's land ratio, and each
	 * mulligan's redraw is weighted toward it. `MatchContext.java`'s constructor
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
 * is the game's own. Forge's full `BridgeLine` (`bridge-protocol.ts`) narrows onto this through
 * {@link isLifecycle} — TypeScript cannot narrow a generic `L extends { t: string }` on its `t`
 * member directly, so a caller holding an `L` checks `isLifecycle(line)` first and reads the
 * narrowed shape, never `line.t === 'ready'` on the bare `L`.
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
 * What a match host tells its match, generic over the engine's own line type `L` (Forge
 * instantiates this `HostEvents<BridgeLine>`, `bridge-protocol.ts`).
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
 * What a restart needs to resume a match, independent of the engine: its epoch, so a re-attached
 * client resyncs on the cursor it holds, and which participant owns each seat, so a re-attach
 * cannot seat someone at the wrong hand. `checkpoint` is a per-engine mid-game save, opaque to the
 * host — whatever the game's last `{ t: 'checkpoint' }` `ClassifiedLine` (`game-adapter.ts`) carried
 * (`match/shell.ts`'s `latestCheckpoint`), beside Forge's own {@link TurnSnapshot}
 * (`MatchRecord.snapshot`); when the two are the same value, `jvm.json` holds it once (`host.ts`'s
 * `recordEntry`). Absent before a match's first checkpoint. `host.ts`'s `readJvmRecord` and
 * `remember` pass through whatever the caller sent, never forcing it to `null` themselves.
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
	 * "Going down" in `host.ts`'s header.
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

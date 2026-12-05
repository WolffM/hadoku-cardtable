/**
 * The recorder (`docs/planning/wave77-2026-10-27.md` §C, action log format
 * `v:2` since wave 78 §A): wraps the host factory `index.ts` passes to
 * `attachPlay` so every match gets a seed and an action log, and listens to
 * the watcher channel's own envelopes (fed from `PlayDeps.onEnvelope`, the
 * one-line additive hook in `socket.ts` — see that file's own doc on
 * `onEnvelope`) for the public stream. It never touches `match.ts`:
 * everything here is outside the two seams named in the brief — the host
 * factory, and the registry's `emit`.
 *
 * **An `act` cmd line is logged from the bridge's `applied` echo, not from
 * `host.send`** (`docs/planning/front-page-and-replay-plan.md`'s "Wave 77
 * results"): a sent act Forge drops (no input was open) was landing in the
 * `v:1` log anyway, and two sent in order could be applied in either order.
 * `SeatController.java`'s `SeatController` now echoes an `applied` bridge line
 * only for an act Forge actually consumed, in the order it consumed them, so
 * logging THAT — never the send — is what makes the log a log of what the
 * game did. A rewind (an undo the other seat allowed) is logged the same way, from the bridge's
 * `rewind` answer when Forge took the action back, so a rebuild goes through it. A `reply`/`abort` has no such echo (it answers an already-open
 * ask; Forge's own ask/reply plumbing, not an `IGameController` act), so it
 * is still logged at `host.send`, carrying its `ask` ordinal exactly as
 * before. Every other command kind (`stop`, `resend-pending`,
 * `cancel-payment`, `probe`) is connection/UI housekeeping, never part of the
 * move sequence a rebuild replays, and is not logged at all — dropped along
 * with the `board`/`prompt` position tracking `v:1`'s `cmd` lines carried
 * (see `writer.ts`'s `ActionsCmdLine` for why that polling is dead).
 *
 * One `Session` per live match, keyed by matchId, from its host's creation to
 * its game's end or its JVM's exit. A match an earlier server handed over
 * (`attach`) gets one too: the replay that rebuilds it feeds the recording from
 * turn 1, stamped as it is replayed; the earlier session's temp files are left
 * to the sweep, and its presence and relays are lost. `onEnvelope`/`onGameOver`
 * with no session (a call that raced `exit`) are quiet no-ops.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { PresenceMessage, RelayedEvent, SeatIdentity, ServerEnvelope } from '@hadoku/shared';

import type { JsonLog } from '@hadoku/service-kernel/log';
import { artOf } from '../art.js';
import { createArtIds, type ArtCatalog } from '../art-ids.js';
import type { DeckCosts } from '../deck-colors.js';
import { seatDeckColors } from '../deck-colors.js';
import type { HostEvents, MatchHost, MatchHostFactory } from '@hadoku/game-server/play/match-host';
import { bridgeSources } from '@hadoku/game-server/play/local-jvm';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
import type { ForgeMatchSpec, ForgeSeatSpec } from '../forge-spec.js';
import { gameOutcome } from '../match.js';
import { WATCHER_SEAT } from '../match/forge-session.js';
import type { OutcomeFacts } from '@hadoku/game-server/play/match/outcome';
import { createSeatPosition, type SeatPosition } from './position.js';
import { PUBLIC_SUFFIX } from '@hadoku/game-server/play/recording/retention';
import { createMatchRecordingWriter, keepEarlierEpoch, type MatchRecordingWriter, type RecordedSeat } from '@hadoku/game-server/play/recording/writer';

const FORGE_PIN_RE = /^[0-9a-f]{40}$/;

/**
 * The jar's own filename IS its pin (`docs/FORGE_JAR.md`, "Per-pin jars") — the full 40-char
 * `forge` submodule sha — for production's `jars/<pin>.jar` layout. Null for the `forge.jar`
 * fallback name there, which names no pin.
 *
 * CI never has that layout (`docs/FORGE_JAR.md`, "CI on the CI runners"): `scripts/
 * forge-bundle.sh` always names the file literally `forge.jar` and puts the pin in the bundle's
 * own cache DIRECTORY instead, `<pin>/forge.jar` — found live, wave 78 §A's claw dispatch: every
 * CI runner (claw or hokon alike) failed `canRebuild`'s pin gate with `pin: null`, because this
 * function had never been asked to resolve a CI-style path before (no earlier test's assertion
 * depended on a non-null pin in CI). So a name that is not itself a pin falls back to its own
 * parent directory's name.
 */
export function forgePin(jarPath: string): string | null {
	const name = basename(jarPath, '.jar');
	if (FORGE_PIN_RE.test(name)) return name;
	const dir = basename(dirname(jarPath));
	return FORGE_PIN_RE.test(dir) ? dir : null;
}

/** sha-256 of every `.java` the bridge compiles from (`bridgeSources`), in order: contract 1's `bridge` field. */
export function bridgeDigest(bridgeSourcePath: string): string {
	const hash = createHash('sha256');
	for (const file of bridgeSources(bridgeSourcePath)) hash.update(readFileSync(file));
	return hash.digest('hex');
}

/**
 * The version this server was built as, for the action log's `server` field: `dist/version.txt`,
 * which the build writes (packages/devkit/src/release/build-version.ts — the newest release in the tree plus
 * the commit). Read, never derived here: no `git` shell-out at runtime. `'unknown'` when there is
 * none (a `tsx` dev server that was never built) rather than throwing: a recording is never worth
 * failing boot over.
 */
export function serverVersion(pkgRoot: string): string {
	try {
		return readFileSync(join(pkgRoot, 'dist', 'version.txt'), 'utf8').trim() || 'unknown';
	} catch {
		return 'unknown';
	}
}

export interface RecorderIdentity {
	pin: string | null;
	bridge: string;
	server: string;
}

export interface RecorderDeps {
	/** `CARDTABLE_RECORDINGS_DIR`, resolved. */
	dir: string;
	identity: RecorderIdentity;
	/** The room a match was started from, if any (`lobby.roomOfMatch(matchId)?.id`). */
	roomOf(matchId: string): string | null;
	/** Folds a seat's deck into its colours for the public header's `decks` (`deck-colors.ts`). */
	deckCosts: DeckCosts;
	/** What the public header's art ids are decided from (`../art-ids.ts`). */
	catalog?: ArtCatalog | null;
	/** The match's roster, as `forge:seats` sends it (`ForgeSession.seatIdentities`); undefined once the match is gone. */
	seatsOf?(matchId: string): readonly SeatIdentity[] | undefined;
	/** Each seat holder's registry userId, by seat (null for the AI and the unheld); undefined once the match is gone. */
	usersOf?(matchId: string): readonly (string | null)[] | undefined;
	log?: JsonLog;
	/** Overridable for a test. Default `Date.now`. */
	now?(): number;
	/** Overridable for a test. Default a real random 32-bit seed. */
	randomSeed?(): number;
}

export interface Recorder {
	/** Wrap a host factory so every match it makes is recorded. Everything else about `inner` (its `close`, `attach`, `room`, …) passes through unchanged. */
	host(inner: MatchHostFactory<BridgeLine, BridgeCommand>): MatchHostFactory<BridgeLine, BridgeCommand>;
	/** Wire to the registry's `emit`, via `PlayDeps.onEnvelope`: every seat's envelope, every match. Only `WATCHER_SEAT` is recorded. */
	onEnvelope(matchId: string, seat: number, envelope: ServerEnvelope): void;
	/**
	 * Wire to `PlayDeps.onPresence`: the ACTIVE seat's pointer, for the replay's cursor. At most one line per
	 * {@link PRESENCE_RECORD_MS}, except that a message changing what the hands are doing (a card lifted,
	 * let go, parked, an arrow started or ended, the pointer leaving) is always kept. A position that comes
	 * inside the window is held back and written when it is up, so where the pointer came to rest is kept.
	 */
	onPresence(matchId: string, seat: number, playerId: number, presence: PresenceMessage): void;
	/** Wire to `PlayDeps.onRelay`: every placement, row order and stack card's place a seat relayed, each kept. */
	onRelay(matchId: string, event: RelayedEvent, echo: unknown): void;
	/** Wire to `PlayDeps.onGameOver`: remembers the seat that won, for the public stream's `end` line. */
	onGameOver(match: OutcomeFacts & { id: string }): void;
	/**
	 * Resolves once every recording write under way has landed: each finish, and an earlier epoch's move
	 * aside. What "on disk now" means to a caller, never a wall-clock wait (a stalled disk takes seconds).
	 */
	idle(): Promise<void>;
}

/** The recorded pointer's rate: 10 a second, a sixth of what the seats send each other (`PRESENCE_SEND_MS`). */
export const PRESENCE_RECORD_MS = 100;

/** How often the roster is re-read while the match runs: an avatar changed mid-game is kept, and so is the last one if the match is gone by the end. */
export const SEATS_RECORD_MS = 5_000;

/** Four places of a board fraction is a tenth of a pixel on a 1000-pixel board: what a replay can draw. */
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Every `x`/`y` in a presence message, at four places, wherever it nests (the pointer, its anchors, an arrow's start, a card held or parked). */
function rounded(value: unknown): unknown {
	if (value === null || typeof value !== 'object') return value;
	return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, (key === 'x' || key === 'y') && typeof v === 'number' ? round4(v) : rounded(v)]));
}

/**
 * A presence message as the public stream keeps it, a third of its lines' bytes in a long game: no
 * `matchId` (the header names the match, and the replay route puts it back) and its coordinates at four
 * places rather than seventeen digits.
 */
export function recordedPresence({ matchId: _matchId, ...presence }: PresenceMessage): unknown {
	return rounded(presence);
}

/** What a presence message says the hands are doing — the part a throttle must never drop. */
const handsState = (p: PresenceMessage): string =>
	[p.pointer === null, p.held, p.from === null, p.placing === null, p.arranging === null, p.handMove === null].join();

interface Session {
	writer: MatchRecordingWriter;
	startedAtMs: number;
	/** The last presence line kept: when, and what the hands were doing. */
	lastPresence: { at: number; seat: number; hands: string } | null;
	/** The newest presence held back inside {@link PRESENCE_RECORD_MS}, written when that is up unless a later line from its seat supersedes it. */
	heldBack: { at: number; seat: number; playerId: number; presence: PresenceMessage; timer: ReturnType<typeof setTimeout> } | null;
	/** The roster as last read, for the `end` line, and when (match time) it was read. */
	seats: RecordedSeat[] | null;
	seatsAt: number;
	/** Whether the headers carry the match's room yet. */
	roomKnown: boolean;
	/** Each seat's board, folded as it goes, for the end line's `boards`. */
	positions: [SeatPosition, SeatPosition];
	/** Every ask's callId per seat, in the order Forge sent them: a reply's `ask` number, and the end line's `asks`. */
	asks: Map<number, string[]>;
	/** Puts the seats' art pins, written while the JVM booted (`art-pins.ts`), into both headers: run before either is written. */
	carryArtPins(): void;
}

const finalBoards = (session: Session): [string, string] | undefined => {
	try {
		return [session.positions[0].digest(), session.positions[1].digest()];
	} catch {
		return undefined;
	}
};

const randomSeed32 = (): number => Math.floor(Math.random() * 0x7fffffff);

/** Recording rides a live match's own call stack: a fault in it is logged and the match goes on. */
function guarded(log: JsonLog, matchId: string, what: string, run: () => void): void {
	try {
		run();
	} catch (err) {
		log({ evt: 'recording-failed', matchId, what, error: (err as Error).message });
	}
}

/**
 * The spec as the 90-day action log keeps it: each human seat's name is `Player N`, never the
 * person's (R12; #27). Forge's own text in a replay rebuilt from it says `Player N`, and the replay
 * names its people from the log's `users` as they are when watched. The AI keeps Forge's name for it.
 */
export function anonymousSpec(spec: ForgeMatchSpec): ForgeMatchSpec {
	const named = <S extends ForgeSeatSpec>(s: S, n: number): S => (s.ai ? s : { ...s, name: `Player ${n}` });
	// Each seat keeps its own `ai`, so the pair is still the shape it came in.
	return { ...spec, seats: [named(spec.seats[0], 1), named(spec.seats[1], 2)] as ForgeMatchSpec['seats'] };
}

/** The action log's `users`, by seat, from the end line's roster; nothing when no roster was read. */
function usersOfSeats(seats: readonly RecordedSeat[] | undefined): { users?: (string | null)[] } {
	if (seats === undefined) return {};
	const users: (string | null)[] = [null, null];
	for (const s of seats) if (s.seat === 0 || s.seat === 1) users[s.seat] = s.userId ?? null;
	return { users };
}

export function createRecorder(deps: RecorderDeps): Recorder {
	const log = deps.log ?? (() => undefined);
	const now = deps.now ?? Date.now;
	/** One presence line, stamped `at`. */
	function writePresence(matchId: string, session: Session, at: number, seat: number, playerId: number, presence: PresenceMessage): void {
		session.lastPresence = { at, seat, hands: handsState(presence) };
		guarded(log, matchId, 'presence', () => session.writer.publicPresence({ at, seat, playerId, presence: recordedPresence(presence) }));
	}
	/**
	 * The held-back presence, if any. Its own timer writes it when the window is up, so the lines keep
	 * their spacing. Anything else that lets it out (a board change, the other seat's pointer, the game's
	 * end) writes it at the time it came in: by then the turn may have passed, and a line is stamped
	 * at a time its seat was the active one.
	 */
	function writeHeldBack(matchId: string, session: Session, when: 'now' | 'received'): void {
		const held = session.heldBack;
		if (held === null) return;
		clearTimeout(held.timer);
		session.heldBack = null;
		const at = when === 'now' ? now() - session.startedAtMs : held.at;
		writePresence(matchId, session, at, held.seat, held.playerId, held.presence);
	}
	/**
	 * Re-read the roster and the room into `session`. A match already gone leaves the last roster
	 * read; a room is asked for until it answers, since it links its match only after the host has
	 * started, so the first ask (in `host`) is nearly always too early.
	 */
	const noteMatch = (matchId: string, session: Session): void => {
		session.seatsAt = now() - session.startedAtMs;
		if (!session.roomKnown) {
			guarded(log, matchId, 'room', () => {
				const roomId = deps.roomOf(matchId);
				if (roomId === null) return;
				session.writer.room(roomId);
				session.roomKnown = true;
			});
		}
		guarded(log, matchId, 'seats', () => {
			const seats = deps.seatsOf?.(matchId);
			if (seats === undefined) return;
			const users = deps.usersOf?.(matchId);
			session.seats = seats.map((s) => {
				const userId = users?.[s.seat] ?? null;
				return { seat: s.seat, claimed: s.claimed, playerId: s.playerId, ...(typeof s.avatarId === 'string' ? { avatarId: s.avatarId } : {}), ...(userId === null ? {} : { userId }) };
			});
		});
	};
	const endSeats = (matchId: string, session: Session): { seats?: RecordedSeat[] } => {
		noteMatch(matchId, session);
		return session.seats === null ? {} : { seats: session.seats };
	};
	const randomSeed = deps.randomSeed ?? randomSeed32;
	const sessions = new Map<string, Session>();
	/** Each match's last finish still being written, so a restore's start moves it aside only once it is on disk. */
	const finishing = new Map<string, Promise<void>>();
	/** Every write still under way, for {@link Recorder.idle}. */
	const inFlight = new Set<Promise<unknown>>();
	const track = <T>(write: Promise<T>): Promise<T> => {
		inFlight.add(write);
		void write.then(
			() => inFlight.delete(write),
			() => inFlight.delete(write),
		);
		return write;
	};

	/** A match's recording finished, for its game over or its end without one (stopped, crashed, restored past: winnerless); `aside` for an earlier epoch. */
	const finishSession = (matchId: string, session: Session, reason: string, aside: boolean, winner: 0 | 1 | null = null): void => {
		writeHeldBack(matchId, session, 'received');
		const endedAt = new Date(now()).toISOString();
		const boards = finalBoards(session);
		const asks: [number, number] = [session.asks.get(0)?.length ?? 0, session.asks.get(1)?.length ?? 0];
		const ended = endSeats(matchId, session);
		session.carryArtPins();
		const done = track(session.writer.finish({ endedAt, reason, ...(boards === undefined ? {} : { boards }), asks, ...usersOfSeats(ended.seats) }, { endedAt, winner, ...ended }, { aside }));
		finishing.set(matchId, done);
		void done.finally(() => {
			if (finishing.get(matchId) === done) finishing.delete(matchId);
		});
	};

	/** A match's recording, around the host `open` makes from the events it is handed (a new one, or one taken back), timed from `startedAtMs`. */
	function recorded(matchId: string, seeded: ForgeMatchSpec, startedAtMs: number, events: HostEvents<BridgeLine, BridgeCommand>, open: (events: HostEvents<BridgeLine, BridgeCommand>) => MatchHost<BridgeCommand>): MatchHost<BridgeCommand> {
		const roomId = deps.roomOf(matchId);
		const startedAt = new Date(startedAtMs).toISOString();
		const recordedSpec = anonymousSpec(seeded);
		const artIdsOf = () => createArtIds(deps.catalog ?? null, seeded.seats.map((seat) => seat.deck), seeded.seats);
		// The pins land on the spec's own seats after this (`art-pins.ts`), and the headers are
		// written only at the end: `carryArtPins` copies them into both then.
		const art = artOf(seeded, artIdsOf());
		const writer = createMatchRecordingWriter({
			dir: deps.dir,
			matchId,
			actionsHeader: { matchId, roomId, pin: deps.identity.pin, bridge: deps.identity.bridge, server: deps.identity.server, startedAt, spec: recordedSpec },
			publicHeader: {
				matchId,
				roomId,
				players: [seeded.seats[0].name, seeded.seats[1].name],
				ai: [seeded.seats[0].ai, seeded.seats[1].ai],
				decks: [0, 1].map((seat) => seatDeckColors(seeded, seat, deps.deckCosts)),
				art,
				startedAt,
			},
			log,
		});
		const carryArtPins = (): void => {
			if (!seeded.seats.some((seat) => seat.artPins !== undefined)) return;
			for (const [at, seat] of seeded.seats.entries()) if (seat.artPins !== undefined && recordedSpec.seats[at] !== undefined) recordedSpec.seats[at].artPins = seat.artPins;
			// The writer holds this same array (its header is a shallow copy): the replay preloads the pinned art too.
			for (const id of artOf(seeded, artIdsOf())) if (!art.includes(id)) art.push(id);
		};
		const session: Session = { writer, startedAtMs, lastPresence: null, heldBack: null, seats: null, seatsAt: 0, roomKnown: roomId !== null, positions: [createSeatPosition(0), createSeatPosition(1)], asks: new Map(), carryArtPins: () => guarded(log, matchId, 'art-pins', carryArtPins) };
		const asks = session.asks;
		// Only a reply/abort, sent now or met in a replay: an act is logged from its `applied` echo below, and
		// every other command kind is connection/UI housekeeping, not part of the move sequence a rebuild replays.
		const logAnswer = (command: BridgeCommand): void =>
			guarded(log, matchId, 'command', () => {
				if (command.t !== 'reply' && command.t !== 'abort') return;
				const ask = asks.get(command.seat)?.indexOf(command.callId) ?? -1;
				writer.actionCmd({ seat: command.seat, ...(ask >= 0 ? { ask } : {}), cmd: command });
			});
		// A restore (`MatchRegistry.restore`) starts the same id again. The game before it is an earlier
		// epoch, kept as its own recording now, not when the new one ends: still live, it is finished aside
		// here (its exit, later, then finds it no longer the match's); already finished, its files move
		// aside once their write lands.
		const earlier = sessions.get(matchId);
		if (earlier !== undefined) {
			sessions.delete(matchId);
			finishSession(matchId, earlier, 'restored', true);
		} else {
			void track((finishing.get(matchId) ?? Promise.resolve()).then(() => keepEarlierEpoch(deps.dir, matchId, log)));
		}
		sessions.set(matchId, session);

		const host = open({
			...events,
			line: (line) => {
				if (line.t === 'frame') {
					guarded(log, matchId, 'position', () => session.positions[line.seat as 0 | 1]?.push(line));
					guarded(log, matchId, 'ask-track', () => {
						const frame = line.frame as { kind?: string; callId?: unknown };
						if (frame.kind !== 'ask' || typeof frame.callId !== 'string') return;
						const seen = asks.get(line.seat) ?? [];
						seen.push(frame.callId);
						asks.set(line.seat, seen);
					});
				} else if (line.t === 'applied') {
					// The applied-act echo IS the cmd line: see the module header for why
					// this, never `host.send`, is where an `act` is logged.
					guarded(log, matchId, 'applied', () => {
						writer.actionCmd({ seat: line.seat, cmd: { t: 'act', seat: line.seat, frame: line.act } as BridgeCommand });
					});
				} else if (line.t === 'rewind' && line.ok) {
					guarded(log, matchId, 'rewind', () => {
						writer.actionCmd({ seat: line.seat, cmd: { t: 'rewind', seat: line.seat, version: line.version } });
					});
				}
				events.line(line);
			},
			replayed: (command) => {
				logAnswer(command);
				events.replayed?.(command);
			},
			// A match that ends without a game over (stopped, crashed) is finished here, winnerless.
			exit: (reason) => {
				if (sessions.get(matchId) === session) {
					sessions.delete(matchId);
					finishSession(matchId, session, reason, false);
				}
				events.exit(reason);
			},
		});

		// Every method delegated by name, never `{ ...host }`: a spread copies own properties
		// only, and placement's host is a class (`Face`), so `stop`, `handOver` and `remember`
		// would be dropped. On the claws that made every shutdown throw in `stop()` before the
		// agents were told to hold their JVMs, so every restart killed every live match.
		return {
			stop: () => host.stop(),
			...(host.remember === undefined ? {} : { remember: (state: Parameters<NonNullable<MatchHost<BridgeCommand>['remember']>>[0]) => host.remember?.(state) }),
			...(host.handOver === undefined ? {} : { handOver: () => host.handOver?.() ?? false }),
			send(command: BridgeCommand) {
				logAnswer(command);
				host.send(command);
			},
		};
	}

	return {
		host(inner) {
			const wrapped = ((matchId, rawSpec, events) => {
				// A bot game is nobody's match: nothing to replay and nobody to name.
				if (rawSpec.headless !== undefined) return inner(matchId, rawSpec, events);
				// `inner`'s own call signature (`MatchHostFactory`) is platform-generic, bare `MatchSpec`;
				// this recorder is Forge's own (w120 §K).
				const spec = rawSpec as ForgeMatchSpec;
				const seeded: ForgeMatchSpec = spec.seed === undefined ? { ...spec, seed: randomSeed() } : spec;
				return recorded(matchId, seeded, now(), events, (fed) => inner(matchId, seeded, fed));
			}) as MatchHostFactory<BridgeLine, BridgeCommand>;
			// `close`, `orphans`, `handOverAll`, `reapOnExit`, `room`, `booting`, `watchRoom`: passed through as-is.
			Object.assign(wrapped, inner);
			if (inner.attach !== undefined) {
				wrapped.attach = (record, events) => {
					// A game that ended before the hand-over is already recorded whole: the replay only reaches its end again.
					if (record.spec.headless !== undefined || existsSync(join(deps.dir, `${record.matchId}${PUBLIC_SUFFIX}`))) return inner.attach!(record, events);
					return recorded(record.matchId, record.spec as ForgeMatchSpec, Date.parse(record.startedAt), events, (fed) => inner.attach!(record, fed));
				};
			}
			return wrapped;
		},

		onEnvelope(matchId, seat, envelope) {
			if (seat !== WATCHER_SEAT) return;
			const session = sessions.get(matchId);
			if (session === undefined) return;
			writeHeldBack(matchId, session, 'received');
			const at = now() - session.startedAtMs;
			guarded(log, matchId, 'envelope', () => session.writer.publicEnv({ at, env: envelope }));
			if (session.seats === null || at - session.seatsAt >= SEATS_RECORD_MS) noteMatch(matchId, session);
		},

		onPresence(matchId, seat, playerId, presence) {
			const session = sessions.get(matchId);
			if (session === undefined) return;
			const at = now() - session.startedAtMs;
			const hands = handsState(presence);
			const last = session.lastPresence;
			const held = session.heldBack;
			if (last !== null && last.seat === seat && last.hands === hands && at - last.at < PRESENCE_RECORD_MS) {
				// Held back, never dropped: a pointer that stops inside the window would otherwise be
				// recorded where it was 100 ms before it came to rest, and a replay draws it there.
				const timer = held?.timer ?? setTimeout(() => writeHeldBack(matchId, session, 'now'), last.at + PRESENCE_RECORD_MS - at);
				session.heldBack = { at, seat, playerId, presence, timer };
				return;
			}
			if (held !== null) {
				if (held.seat === seat) {
					clearTimeout(held.timer);
					session.heldBack = null;
				} else writeHeldBack(matchId, session, 'received');
			}
			writePresence(matchId, session, at, seat, playerId, presence);
		},

		onRelay(matchId, event, echo) {
			const session = sessions.get(matchId);
			if (session === undefined) return;
			const at = now() - session.startedAtMs;
			guarded(log, matchId, 'relay', () => session.writer.publicRelay({ at, event, echo }));
		},

		// The recording is finished when the game is, not when its JVM goes: a finished match keeps
		// its JVM through the over-grace, and its replay should not wait for that.
		onGameOver(match) {
			const session = sessions.get(match.id);
			if (session === undefined) return;
			const outcome = gameOutcome(match);
			sessions.delete(match.id);
			finishSession(match.id, session, 'game-over', false, outcome?.kind === 'won' ? outcome.winner : null);
		},
		async idle() {
			// A finish can queue another (an epoch moved aside once the write before it lands): wait until none is left.
			while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
		},
	};
}

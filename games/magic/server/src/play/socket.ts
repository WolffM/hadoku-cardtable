/**
 * Mounting a match on the running server: one HTTP route to start one, and the
 * socket.io handlers that carry it. `attachPlay` is the only export
 * `src/index.ts` needs.
 *
 * ## The gate is the draft's gate, re-applied
 *
 * Same `io`, same default path, same gate as `room/socket.ts`: `../gate.ts`'s
 * `gateSocketIo`. Installed again here rather than relied on from the draft's
 * attach, because "the play socket is gated only if something else was
 * attached first" is an ordering dependency, and an ordering dependency on a
 * gate is how a gate goes missing.
 *
 * The HTTP routes hang off the `api` router `index.ts` already mounts behind
 * `requireMinTier`, so they are gated by the same line every other API route is.
 *
 * ## Identity is derived, never accepted
 *
 * `identityFromHeaders` over the sanitized handshake, as the draft does. A
 * `participantId` in a payload is not read by anything — the envelopes are
 * strict, so it fails the parse.
 *
 * One exception, and it is dev-only: with the bare-local hatch open
 * (`CARDTABLE_INSECURE_NO_EDGE_AUTH=1` AND no `EDGE_AUTH_SECRET`), every browser
 * on the machine is the same `local-dev` participant, because a browser cannot
 * set `x-user-id` on a websocket handshake — so two local tabs would claim the
 * same seat. `devIdentity` lets a handshake name itself with
 * `auth: { devUser }` or `?devUser=`. It is refused unless the hatch is open
 * (checked here against `CONFIG`, not only against the caller's flag), because
 * with a real edge that would be identity by assertion.
 *
 * ## Per recipient
 *
 * `emitPerRecipient` with a builder that returns the seat's envelope to that
 * seat's connections and `SKIP` to everyone else. The envelope is built by
 * `Match`, which only ever builds one for a named seat.
 *
 * ## A refusal that a player can read (Wave 22 §E)
 *
 * `forge:join` used to answer `{ error: 'unknown-match' }` and the client put
 * that string on the page — *"forge:join was refused: unknown-match"*, which is
 * what the operator was left looking at when a deploy killed their game. Two
 * things were wrong with it: it did not say what had happened, and it was
 * indistinguishable from every other refusal, so the client could not treat it
 * differently.
 *
 * So a refusal that means **the match is gone** now carries two more fields:
 *
 *     { error: 'unknown-match', outcome: 'match-gone', message: '<words>' }
 *
 * `error` is unchanged — it is still the machine code, and the browser bridge
 * (`browser/session.ts`) still answers exactly that shape — so nothing that
 * only reads `error` changes behaviour. `outcome` is what the client keys off
 * (`match-gone`, one of the six states lane F renders) and `message` is what it
 * shows. **Every OTHER refusal keeps the bare `{ error }` shape it always had**:
 * a client that has not learned the new fields keeps working for `match-full`,
 * `not-joined` and a malformed request, and only `match-gone` needs it to have.
 * `MatchErrorSchema` is `.strict()` in both mirrors, so a client's mirror must
 * allow the two fields before it can parse a `match-gone`.
 */

import express, { type Request, type Response, type Router } from 'express';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import {
	RoomRegistry,
	SKIP,
	emitPerRecipient,
	joinRoom,
	leaveRoom,
	type CoreRoomState,
	type EmitPolicy,
	type RateLimitConfig,
} from '@wolffm/rooms-server';
import {
	ART_EVENT,
	ARRANGEMENT_EVENT,
	ARRANGEMENT_MAX_PER_SECOND,
	ArrangementSchema,
	CLIENT_EVENT,
	CLIENT_EVENT_MAX_PER_SECOND,
	ClientEventSchema,
	DECK_COLORS_EVENT,
	OFFERED_EVENT,
	OFFERED_MAX_PER_SECOND,
	type OfferedEcho,
	OfferedSchema,
	PLACED_EVENT,
	type PlacedEcho,
	PlacedSchema,
	PLACEMENT_EVENT,
	type PlacementEcho,
	PRESENCE_EVENT,
	PRESENCE_MAX_PER_SECOND,
	PresenceSchema,
	type PresenceMessage,
	type RelayedEvent,
	fullControlFrame,
	MATCH_EVENTS,
	MATCH_REPORT_KINDS,
	StartMatchBodySchema,
	parseAutoYield,
	parseClientEnvelope,
	parseFullControl,
	parseMatchRequest,
	parsePhaseStop,
	parseRestartTurn,
	parseStopPreference,
	phaseStopFrame,
	parseTriggerDecision,
	type MatchError,
	type MatchRole,
	type MatchSeats,
	type MatchSnapshot,
	type ServerBuild,
	type ServerEnvelope,
	type Look,
} from '@hadoku/shared';
import { createSeatTable, type ParticipantId } from '@wolffm/rooms-protocol';

import { CONFIG } from '@hadoku/game-server/config';
import { MAGIC_CONFIG } from '../config.js';
import { gateSocketIo } from '@hadoku/game-server/gate';
import { identityFromHeaders, participantHandle } from '@hadoku/game-server/room/identity';
import type { KeyBook } from '../stats/keys.js';
import { LIBRARY_CARD_COSTS } from '@hadoku/deck/library';
import { artOf } from './art.js';
import type { ArtCatalog } from './art-ids.js';
import { deckListOf, seatDeckColors, type DeckCosts } from './deck-colors.js';
import { namedStopPolicy, STOP_POLICY_NAMES, withEndStepStop, type StopPolicy } from './auto.js';
import { type MatchHostFactory, type ReapResult } from '@hadoku/game-server/play/host';
import type { BridgeCommand, BridgeLine } from './bridge-protocol.js';
import { COLD_STARTS, queueColdStarts } from '@hadoku/game-server/play/start-queue';
import type { ForgeMatchSpec } from './forge-spec.js';
import { WATCHER_SEAT } from './match/forge-session.js';
import { createMatchRegistry, type Match, type MatchRegistry, type MatchSpecWithIdentity, type SeatSpecWithIdentity } from './match.js';
import { matchKeyedMaps } from './per-match.js';
import type { EndedMatch, ResumeFrom } from './match/registry.js';
import type { SpellCopy } from './spell-copiers.js';
import { frames } from '@hadoku/game-server/frames';
import { malformedFacts } from '@hadoku/service-kernel/relays';
import { costlyActLimit, httpCaller, perCallerLimit, readBody } from '@hadoku/game-server/http/request';
import { jsonLogger } from '@hadoku/service-kernel/log';
import { callerContext, report } from '@hadoku/game-server/telemetry';
import type { SessionHandle } from '@hadoku/game-server/room/session';
import { magicUserStore } from '../users/index.js';
import { artRulesOf, pinArtAtStart, type ArtPinSeat } from './art-pins.js';

export type PlayLog = (entry: Record<string, unknown>) => void;

/**
 * Match starts per caller: a burst of 20, then one every 30 s. Each start boots a
 * JVM, so this keeps one caller from holding the whole `maxMatches` ceiling; a
 * leader starting a round's tables at once stays inside the burst.
 */
export const MATCH_START_RATE_LIMIT: RateLimitConfig = {
	capacity: 20,
	refillAmount: 1,
	refillIntervalMs: 30_000,
};

/**
 * Restart asks per caller: a burst of 6, then one a minute. Against the AI an ask is a restart on
 * the press, and every restart starts the match again on a JVM.
 */
export const RESTART_RATE_LIMIT: RateLimitConfig = {
	capacity: 6,
	refillAmount: 1,
	refillIntervalMs: 60_000,
};

/**
 * Undo asks per caller: a burst of 20, then one every 10 s. Cheaper than a restart: an undo
 * rewinds the game in its own JVM and starts nothing.
 */
export const UNDO_RATE_LIMIT: RateLimitConfig = {
	capacity: 20,
	refillAmount: 1,
	refillIntervalMs: 10_000,
};

export interface PlayDeps {
	/** The tier floor. `CONFIG.minTier` in production. */
	minTier: string;
	/** Where a match's Forge runs. Null when Forge is not configured: starting a match answers 503. */
	host: MatchHostFactory<BridgeLine, BridgeCommand> | null;
	log?: PlayLog;
	/**
	 * This server's build (`recorder.ts`'s `serverVersion`), told to every socket on connect
	 * (`forge:build`): a page whose bundle is older than the server reloads rather than misread
	 * what a newer server sends. Omitted, nothing is told, and pages behave as before.
	 */
	build?: string;
	/** How long a diagnostic probe waits for its answer. Default 10 minutes. */
	probeTimeoutMs?: number;
	/** How long a finished match keeps its JVM. Default 10 minutes. */
	overGraceMs?: number;
	/** How long `POST /play/matches` waits for Forge to open the game. Default 60 s. */
	startTimeoutMs?: number;
	/**
	 * Match JVMs booting at once; the rest wait their turn (`start-queue.ts`). Default
	 * `COLD_STARTS`; `index.ts` reads `CARDTABLE_PLAY_COLD_STARTS`.
	 */
	coldStarts?: number;
	/** How long a join waits for a starting match. Default 8 s — under the client's 10 s ack timeout. */
	joinWaitMs?: number;
	/**
	 * Matches and bot games being played at once (`MatchRegistry.full`). Default `MAX_CONCURRENT_MATCHES` (50) —
	 * a deliberate ceiling; `host.ts`'s header, "The ceiling", has the argument.
	 */
	maxMatches?: number;
	/** Overrides `MATCH_START_RATE_LIMIT`; `null` is none (`perCallerLimit`). */
	startRateLimit?: RateLimitConfig | null;
	/** Overrides `RESTART_RATE_LIMIT`; `null` is none. */
	restartRateLimit?: RateLimitConfig | null;
	/** {@link UNDO_RATE_LIMIT} unless given; `null` is no limit. */
	undoRateLimit?: RateLimitConfig | null;
	/**
	 * How long a seat with no connection keeps its open asks before they are
	 * aborted as `disconnected`. Default 30 s: a browser refresh closes the old
	 * socket before the new page joins, and must not hand Forge a null answer.
	 */
	disconnectGraceMs?: number;
	/**
	 * `POST /play/matches/:id/probe` and `GET /play/matches/:id/seats/:seat/state`
	 * exist. Diagnostics for a live check — the second returns a seat's hand to
	 * any friend-tier caller, so this is never on in production.
	 */
	probe?: boolean;
	/** Dev-only per-handshake identity; see the module header. */
	devIdentity?: boolean;
	/**
	 * How long a match with no seat here — every player gone past `disconnectGraceMs`, nobody
	 * joined yet, or taken back from an earlier server — waits for one before it is stopped.
	 * Default {@link DEFAULT_REJOIN_GRACE_MS}.
	 */
	rejoinGraceMs?: number;
	/**
	 * The stats key book: every connection that passed the gate leaves its key there, from the same
	 * sanitized handshake headers its identity is derived from. After a restart a hidden tab makes no
	 * api request, but its match socket reconnects, so this is how its player is still named by key.
	 */
	keys?: Pick<KeyBook, 'learn'>;
	/** A match's game ended: Forge's verdict and every seat's history are final. The stats reporter listens. */
	onGameOver?(match: Match): void;
	/** See {@link MatchDeps.abandoned}: nobody came back, and the match is about to stop unfinished. The parked store listens. */
	onAbandoned?(match: Match): void;
	/** The registry let go of a match (`MatchRegistry`'s `freed`): the table that started it is told at once. */
	onFreed?(match: Match): void;
	/** See {@link MatchDeps.liveChanged}: the room the match was started from reads differently. */
	liveChanged?(match: Match): void;
	/** See {@link MatchDeps.catalog}. */
	catalog?: ArtCatalog | null;
	/** See {@link MatchDeps.formatNames}. */
	formatNames?(format: string): ReadonlySet<string> | null;
	/** See {@link MatchDeps.spellCopiers}. */
	spellCopiers?(name: string): readonly SpellCopy[] | undefined;
	/** See {@link MatchDeps.seatAvatar}. */
	seatAvatar?(matchId: string, owner: string): string | undefined;
	/** See {@link MatchDeps.seatLook}. */
	seatLook?(matchId: string, owner: string): Look | undefined;
	/** What a seat's deck colours fold against (`./deck-colors.ts`). Absent: the library's costs alone. */
	deckCosts?: DeckCosts;
	/**
	 * Wave 77 §C — every envelope the registry's `emit` sends, for every match, before it is
	 * filtered to its recipient socket(s). Additive only: it changes nothing about `emit`'s existing
	 * behaviour below. The recorder (`play/recording/recorder.ts`) uses this to capture the watcher
	 * channel's own stream (`seat === WATCHER_SEAT`) — the one thing `index.ts` cannot otherwise reach
	 * from outside `match.ts`, which lane C does not own this wave.
	 */
	onEnvelope?(matchId: string, seat: number, envelope: ServerEnvelope): void;
	/**
	 * Wave 81 part 2 — the ACTIVE seat's presence (its pointer and what its hands are doing), after it
	 * is relayed: the recorder keeps it so a replay draws that seat's cursor. A message carries no
	 * card (`@hadoku/shared`'s `presence.ts`), so there is nothing to redact. Additive only.
	 */
	onPresence?(matchId: string, seat: number, playerId: number, presence: PresenceMessage): void;
	/**
	 * Every table message relayed seat to seat rather than through Forge — where a played card goes
	 * (`forge:placement`), a seat's row order (`forge:arrangement`), a stack card's place
	 * (`forge:placed`) — as its echo, the moment it is relayed: the recorder keeps them so a replay
	 * lays the table out as it was. Each schema refuses a hidden card. Additive only.
	 */
	onRelay?(matchId: string, event: RelayedEvent, echo: unknown): void;
	/** `GET /play/hosts`: where matches run, each host's eligibility and health (`placement/`). Absent: this machine only. */
	hosts?(): unknown;
	/**
	 * One live tab per player per room (`../room/session.ts`): a seat's join names its tab, and joins
	 * the tab's claim on the match's room (`room`). Absent: no claim, as before.
	 */
	sessions?: { handle: Pick<SessionHandle, 'attach'>; room(matchId: string): string };
}

/** {@link PlayHandle.start}'s answer: the match Forge opened, or why there is none, as an HTTP status and words. */
export type StartOutcome = { ok: true; match: Match } | { ok: false; status: number; error: string; matchId?: string };

export interface PlayHandle {
	matches: MatchRegistry;
	/**
	 * Start a match the way `POST /play/matches` does — refused while draining, without Forge or at the
	 * ceiling, then waited for until Forge has opened the game, and stopped if it never does. `from`: a
	 * resumed game ({@link MatchRegistry.create}). `startedFor` can read its place in the queue.
	 * `artPinSeats`: who each seat is, for its player's art pins (`art-pins.ts`), resolved while the JVM boots.
	 */
	start(req: Request, spec: ForgeMatchSpec, startedFor: readonly ParticipantId[], from?: ResumeFrom, artPinSeats?: readonly ArtPinSeat[]): Promise<StartOutcome>;
	/**
	 * Settles once every match an earlier server left running has been adopted (or refused). The
	 * host finds them asynchronously — a JVM may run on another machine — so anything that judges
	 * a match "gone" by the registry (`TablesHandle.releaseGoneMatches`) waits for this first, as
	 * play's own joins and routes do. Never rejects.
	 */
	adopted: Promise<void>;
	/** Stop every match, and release the host's idle JVMs. */
	close(): void;
	/**
	 * SIGTERM. Stop accepting new matches, leave every live one running for the
	 * next process, and tell the seats of any that cannot be left running.
	 * Returns what happened, for the shutdown log — `reaped` is the JVMs this
	 * process killed on the way out, which is the half nothing did before wave 22
	 * lane U (see `host.ts`, "Going down").
	 */
	shutdown(reason: string): { handed: string[]; ended: string[]; reaped: ReapResult };
}

/**
 * Why a join or resync was refused, and the words for it. See the module header:
 * `match-gone` carries `outcome` and `message`; everything else stays the bare
 * `{ error }` a client already understands.
 */
export type MatchRefusal = MatchError & { outcome?: 'match-gone'; message?: string };

/** What a player is told when the match they are asking for is not there any more. */
export const MATCH_GONE_WORDS =
	'This match is no longer running on the server — it ended when the server restarted or when Forge stopped. Nothing you did caused it. Start a new match to play again.';

/** What a player is told when the match they are asking for ended, and why when it failed. */
function endedWords(failure: string | null): string {
	return failure === null
		? 'This match has ended. Start a new match to play again.'
		: `This match ended and cannot continue: ${failure.split('; see ')[0]}. Start a new match to play again.`;
}

/** The `match-gone` refusal: the code the wire always carried, plus the outcome and the words. */
function matchGone(message = MATCH_GONE_WORDS): MatchRefusal {
	return { error: 'unknown-match', outcome: 'match-gone', message };
}

/**
 * Does this participant hold a seat in this match that has a board to return?
 * A finished match is still worth rejoining for someone who was playing it —
 * they get the board and the notice that ended it. For anyone else it is gone.
 */
function hasBoard(match: Match, participantId: ParticipantId): boolean {
	const seat = match.seatOf(participantId);
	return seat !== null && match.seats[seat]?.playerId !== null;
}

interface PlayApp {
	/** Null only between `RoomRegistry.seed` and `roomFor` filling it in, as in `room/draftRooms.ts`. */
	match: Match | null;
}

interface PlayClient {
	seat: number;
}

type PlayRoom = CoreRoomState<PlayApp, PlayClient>;

/**
 * The match's seats as `caller` may see them. A seat's deck is hidden
 * information until the game is over (the operator, 2026-10-21: *"even when
 * the game starts we shouldn't know what deck they picked"*): its name goes to
 * the seat's own holder, and to everyone once the match is no longer being played.
 */
function seatsSeenBy(match: Pick<Match | EndedMatch, 'status' | 'seats'>, caller: ParticipantId): { seat: number; kind: 'ai' | 'human'; deck: string | null }[] {
	const playing = match.status === 'starting' || match.status === 'running';
	return match.seats.map((s) => ({ seat: s.seat, kind: s.ai ? 'ai' : 'human', deck: !playing || s.owner === caller ? s.deck : null }));
}

const DEV_USER = /^[a-z0-9-]{1,32}$/;

/**
 * {@link PlayDeps.rejoinGraceMs}'s default: 5 minutes, counted from when the last seat's own
 * departure grace (30 s) ran out. Long enough for a browser crash, a laptop lid or a network change
 * to come back from; short enough that a match both players walked away from does not hold a slot
 * (`MAX_CONCURRENT_MATCHES`, `MAX_MATCHES_PER_PERSON`) and its share of a JVM past a coffee break. The
 * same bound a re-attached match always had, so there is one number for "nobody is here".
 */
const DEFAULT_REJOIN_GRACE_MS = 5 * 60_000;

/** The one policy: a Forge frame is never droppable (a dropped delta is a desynced board). */
function playEmitPolicy(log: PlayLog): EmitPolicy {
	return {
		thresholdBytes: 1024 * 1024,
		highPriority: new Set([MATCH_EVENTS.serverToClient]),
		lowPriorityOrder: [],
		onDrop: (info) => log({ evt: 'emit-drop', ...info }),
		onError: (info) => log({ evt: 'emit-error', event: info.event, socketId: info.socketId }),
	};
}

/** The longest seat name Forge is shown (wave 31 §S). */
const SEAT_NAME_MAX = 24;

/** What a watcher's window tells the match's log (`games/magic/ui/src/play/live/LiveBoard.tsx`'s `tells`). */
const WATCHER_KINDS: ReadonlySet<string> = new Set(['info', 'effect', 'perf']);

/**
 * A caller-supplied seat name, made safe to hand Forge as a player's name and to
 * draw anywhere: markup and control characters removed, whitespace collapsed,
 * at most {@link SEAT_NAME_MAX} characters. Absent (`undefined`) when nothing
 * printable is left, so the caller falls back to `Seat N`.
 */
function sanitizeSeatName(v: unknown): string | undefined {
	if (typeof v !== 'string') return undefined;
	const cleaned = v
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
		.replace(/<[^>]*>/g, ' ')
		.replace(/[<>]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, SEAT_NAME_MAX)
		.trim();
	return cleaned === '' ? undefined : cleaned;
}

/** Two seats' names, unique within the match: the second gets ` 2` (kept inside the limit). */
function uniqueSeatNames(names: [string | undefined, string | undefined]): [string | undefined, string | undefined] {
	const [a, b] = names;
	if (a === undefined || b === undefined || a.toLowerCase() !== b.toLowerCase()) return names;
	return [a, `${b.slice(0, SEAT_NAME_MAX - 2).trimEnd()} 2`];
}

/**
 * `POST /play/matches` body: `{ opponent?: 'human' | 'ai', decks?: [dck | null, dck | null], names?: [string?, string?], scenario?: string, format?: string, handSmoothing?: boolean, chooser?: 0 | 1, clockMs?: [number, number], clockStart?: 'ready' | 'seated' }`.
 * `format` is the room's format id, which a card-name ask is narrowed to (`names.ts`),
 * and `handSmoothing` is the room's setting of that name (`MatchSpec.handSmoothing`).
 *
 * `chooser` (wave 71 §E) names the seat Forge asks to choose play or draw —
 * see `ForgeMatchSpec.chooser`'s own doc (`host.ts`) for why a fresh match needs
 * this named rather than left to Forge's own coin toss. Absent: untouched,
 * exactly today's unrigged toss.
 *
 * `names` (wave 31 §S) is what Forge shows for each seat, in seat order — see
 * {@link sanitizeSeatName}. It IS the Forge player's name, so Forge's own
 * prompt text says it too; absent, the seat is `Seat N`. A seat's avatar is
 * read from its holder's room on every roster (`MatchDeps.seatAvatar`). The one
 * exception is `avatars`, a probe-only hatch for a match no room started (a
 * scenario filmed for the trailer): it is refused without the probe flag, like
 * `scenario`, and a room's own avatar still wins over it.
 *
 * `scenario` (wave 33 §S, shape 1) is the text of a Forge puzzle file's
 * `[state]` section — `human…` keys for seat 0, `ai…` keys for seat 1 — carried
 * straight onto {@link ForgeMatchSpec.scenario} (`host.ts`'s header has the argument
 * for why it lives there). This function does NOT gate it on the probe flag:
 * that is a server concern (`attachPlay`'s `deps.probe`, which this module
 * does not see), checked by the caller in `attachPlay`'s `POST /matches`
 * handler before a match is ever created.
 */
export function parseStartBody(body: unknown): { ok: true; spec: ForgeMatchSpec } | { ok: false; error: string } {
	const parsed = readBody(StartMatchBodySchema, body);
	if (!parsed.ok) return parsed;
	const { opponent, decks, scenario, format, handSmoothing, chooser, startingLife, clockMs, clockStart, avatars } = parsed.value;
	const names = parsed.value.names === undefined ? [undefined, undefined] : uniqueSeatNames([sanitizeSeatName(parsed.value.names[0]), sanitizeSeatName(parsed.value.names[1])]);
	// `CARDTABLE_PLAY_SEED` fixes Forge's shuffles, the coin toss and the precon
	// pick (`play/README.md`, `MatchSpec.seed`), and `bridgeConfig` spreads the
	// whole spec to the JVM. `jvm.test.ts` has always used it by building a spec
	// directly; a match started through the PRODUCT path had no way to ask for
	// one, so `e2e/play.spec.ts` played a different game every run. It hunts for
	// a castable spell to prove one resolves unattended, and on 2026-09-25 CI
	// drew a hand where Forge offered nothing but lands — `casts: []`,
	// `everOffered: ["Plains", "Celestial Colonnade"]` — so the proof failed on
	// the shuffle, not on the product.
	//
	// Read off THIS server's environment, which is the whole of the subtlety:
	// the variable has to be set on the process that starts the match. Wave 20
	// set it on `e2e/harness.ts`'s server — the one started deliberately without
	// `CARDTABLE_FORGE_JAR` — so it seeded nothing for a week, and `play.spec.ts`
	// went on dealing a fresh game every run while its own comments said
	// otherwise. It now rides on the play stack's server (`e2e/play/harness.ts`).
	//
	// Unset in production, which is every deployment: this is the test hatch,
	// and an unseeded match is what it falls back to.
	const seed = MAGIC_CONFIG.playSeed;
	// `MatchSpecWithIdentity`, not the bare `ForgeMatchSpec`, so `displayName` can sit on each
	// seat beside `deck` and `ai` without the excess-property check a literal typed directly as
	// `ForgeMatchSpec` would fail. Returned as `spec: ForgeMatchSpec` below anyway — it satisfies
	// that type structurally (`match.ts`'s header on `SeatSpecWithIdentity`).
	const spec: MatchSpecWithIdentity = {
		seats: [
			// Forge shows these names to both seats. Wave 31 §S: they are the room's
			// display names when the caller sent `names`, and `Seat N` otherwise.
			{
				name: names[0] ?? 'Seat 1',
				ai: false,
				deck: decks[0],
				...(names[0] === undefined ? {} : { displayName: names[0] }),
				...(avatars?.[0] == null ? {} : { avatarId: avatars[0] }),
			},
			{
				name: names[1] ?? (opponent === 'ai' ? 'Forge AI' : 'Seat 2'),
				ai: opponent === 'ai',
				deck: decks[1],
				...(names[1] === undefined ? {} : { displayName: names[1] }),
				...(avatars?.[1] == null ? {} : { avatarId: avatars[1] }),
			},
		],
		...(seed === undefined ? {} : { seed }),
		...(scenario === undefined ? {} : { scenario }),
		...(format === undefined ? {} : { format }),
		...(handSmoothing === undefined ? {} : { handSmoothing }),
		...(chooser === undefined ? {} : { chooser }),
		...(startingLife === undefined ? {} : { startingLife }),
		...(clockMs === undefined ? {} : { clockMs }),
		...(clockStart === undefined ? {} : { clockStart }),
	};
	return { ok: true, spec };
}

/**
 * The variable that names the {@link StopPolicy} a new match's seats start on.
 *
 * Deliberately shaped after `CARDTABLE_PLAY_SEED` above: read off THIS
 * server's environment, unset in production, and there so that a test — or a
 * screenshot — can pin behaviour the product path otherwise decides for
 * itself.
 */
export const STOP_POLICY_ENV = 'CARDTABLE_PLAY_STOP_POLICY';

/**
 * What `CARDTABLE_PLAY_STOP_POLICY` selects, or null when the hatch is shut.
 *
 * Wave 26 §E gave every seat its own `StopPolicy` and left nothing able to
 * choose one: the values are module constants in `auto.ts`, so a caller outside
 * a unit test could not name one. The visible cost was that no spec and no
 * screenshot could catch a mana payment — `DEFAULT_STOP_POLICY`'s
 * `unambiguousPayment: 'forgeAuto'` has the server press Forge's own Auto the
 * moment the window opens, so the browser is never shown the ask.
 *
 * Three states, and the third is the point:
 *
 *  - **unset or empty** → `null`. Production, and every deployment. Seats start
 *    on `DEFAULT_STOP_POLICY`, which `socket.test.ts` asserts.
 *  - **a known name** → that policy. `strictPayment` is `STRICT_PAYMENT_POLICY`,
 *    where a payment is the player's to click (`docs/.../scenarios/README.md`'s
 *    documented reason to run a hand-started server under it). `arena` still
 *    resolves and now names the default.
 *  - **an unknown name** → `{ name, policy: null }`, so `attachPlay` can LOG
 *    the typo. Falling back silently would play the whole match under the
 *    default the operator was trying to move off, and the screenshot would be
 *    of nothing — the exact failure mode `CARDTABLE_PLAY_SEED` spent a week in
 *    when it was set on a server that could not start Forge.
 *
 * **Wave 64 §S (S3) narrowed the names this hatch answers to.** `everyPriority`
 * and `fullControl` used to resolve here too, and neither had a documented
 * reason to: nothing names a path where an OPERATOR sets
 * `CARDTABLE_PLAY_STOP_POLICY=fullControl` to get what `forge:full-control` /
 * `Match.setFullControl` already give over the wire — that is the shadow this
 * item found — and no doc ever gave `everyPriority` a reason to be chosen from
 * an environment rather than imported directly, which is how the suites that
 * still pin it (`auto.test.ts`, and `games/magic/ui/src/play/live/*.jvm.test.ts`) use
 * it. `EVERY_PRIORITY_POLICY` and `FULL_CONTROL_POLICY` are still exported
 * values — this hatch is narrower, not the model.
 */
export function parseStopPolicyEnv(env: NodeJS.ProcessEnv = process.env): { name: string; policy: StopPolicy | null } | null {
	const raw = env[STOP_POLICY_ENV];
	if (raw === undefined || raw.trim() === '') return null;
	const name = raw.trim();
	return { name, policy: namedStopPolicy(name) };
}

export function attachPlay(io: SocketIOServer, api: Router, deps: PlayDeps): PlayHandle {
	const log = deps.log ?? jsonLogger('cardtable-play');
	// Every start reaches Forge through this one factory, so every start is queued here.
	const host = deps.host === null ? null : queueColdStarts(deps.host, deps.coldStarts ?? COLD_STARTS, log);
	const policy = playEmitPolicy(log);
	const rooms = new RoomRegistry<PlayApp, PlayClient>(() => ({ match: null }));
	const joinWaitMs = deps.joinWaitMs ?? 8000;
	const deckCosts: DeckCosts = deps.deckCosts ?? (() => LIBRARY_CARD_COSTS);
	const devIdentity = deps.devIdentity === true && CONFIG.allowUnverifiedEdge && CONFIG.edgeAuthSecret === '';
	if (deps.devIdentity === true && !devIdentity) {
		log({ evt: 'dev-identity-refused', reason: 'the insecure edge hatch is not open' });
	}

	// The stop-policy hatch, read once at attach and logged either way, because a
	// silent one is worth nothing: a run under a policy the operator did not ask
	// for looks identical to a run under the one they did.
	const selected = parseStopPolicyEnv();
	if (selected !== null && selected.policy === null) {
		log({ evt: 'stop-policy-unknown', env: STOP_POLICY_ENV, name: selected.name, known: STOP_POLICY_NAMES });
	} else if (selected !== null && selected.policy !== null) {
		log({
			evt: 'stop-policy-selected',
			env: STOP_POLICY_ENV,
			name: selected.name,
			unambiguousPayment: selected.policy.unambiguousPayment,
			unpayableCost: selected.policy.unpayableCost,
			skipNonStopPhases: selected.policy.skipNonStopPhases,
		});
	}
	const startingStopPolicy = selected?.policy ?? null;

	/** The socket.io room of a match's watchers, who are all sent one channel. */
	const watchersOf = (matchId: string): string => `${matchId}#watchers`;

	const roomFor = (match: Match): PlayRoom => {
		const room = rooms.seed(match.id, match.id);
		if (room.app.match === null) {
			room.app.match = match;
			// Membership only. Seat AUTHORITY is `Match.claim`, which never
			// transfers a seat; a capacity-0 table cannot be mistaken for it.
			room.seats = createSeatTable(0);
		}
		return room;
	};

	/** What is kept per match for its joiners (the maps below, `${matchId}#…`), let go of with the match. */
	const perMatch = matchKeyedMaps();
	/**
	 * The registry let go of a match: its socket room goes, with every socket still in it, and what
	 * was kept for its joiners. The room held the match itself, so without this a stopped match's
	 * whole state stayed in memory until the process restarted.
	 */
	const forget = (matchId: string): void => {
		rooms.delete(matchId);
		io.in(matchId).socketsLeave(matchId);
		io.in(watchersOf(matchId)).socketsLeave(watchersOf(matchId));
		perMatch.forget(matchId);
	};

	/** Set by `shutdown`: this process is going away, so it starts nothing new. */
	let draining: string | null = null;
	/** Set by `close`: nothing more of play's is told to anyone. */
	let closed = false;

	const attach = host?.attach;
	const matches = createMatchRegistry({
		host: (id, spec, events) => {
			if (host === null) throw new Error('no Forge host is configured');
			return host(id, spec, events);
		},
		...(attach === undefined ? {} : { attach: (record, events) => attach(record, events) }),
		...(startingStopPolicy === null ? {} : { stopPolicy: startingStopPolicy }),
		...(deps.maxMatches === undefined ? {} : { maxMatches: deps.maxMatches }),
		rejoinGraceMs: deps.rejoinGraceMs ?? DEFAULT_REJOIN_GRACE_MS,
		ownerOnline: (owner) => (online.get(owner) ?? 0) > 0,
		log,
		overGraceMs: deps.overGraceMs ?? 10 * 60_000,
		disconnectGraceMs: deps.disconnectGraceMs ?? 30_000,
		...(deps.onGameOver === undefined ? {} : { onGameOver: deps.onGameOver }),
		...(deps.onAbandoned === undefined ? {} : { abandoned: deps.onAbandoned }),
		freed: (match) => {
			forget(match.id);
			// A match let go of because this process is going away is not gone: the next server may take
			// it back, and its boot sweep (`releaseGoneMatches`) lets go of every table whose match did not.
			if (draining === null && !closed) deps.onFreed?.(match);
		},
		...(deps.liveChanged === undefined ? {} : { liveChanged: deps.liveChanged }),
		...(deps.catalog === undefined ? {} : { catalog: deps.catalog }),
		...(deps.formatNames === undefined ? {} : { formatNames: deps.formatNames }),
		...(deps.spellCopiers === undefined ? {} : { spellCopiers: deps.spellCopiers }),
		...(deps.seatAvatar === undefined ? {} : { seatAvatar: deps.seatAvatar }),
		...(deps.seatLook === undefined ? {} : { seatLook: deps.seatLook }),
		seatsChanged: (match, seats) => {
			// Wave 32, Q6: a seat's avatar changed mid-match. Every socket in the match
			// — both seats, and watchers — gets the new roster on the event a join
			// already carries (`forge:seats`), so the board and the chat agree again.
			io.to(roomFor(match).roomId).emit(MATCH_EVENTS.seats, { matchId: match.id, seats });
		},
		// A seat's stop is its own: only the sockets bound to that seat hear it.
		phaseStopChanged: (match, seat, phase) => {
			const frame = phaseStopFrame(match.id, phase);
			emitPerRecipient<PlayApp, PlayClient, typeof frame>(io, roomFor(match), MATCH_EVENTS.phaseStop, (client) => (client.app.seat === seat ? frame : SKIP), policy);
		},
		// Where a restart stands is the table's: both seats and every watcher hear it.
		restartChanged: (match, state) => {
			io.to(roomFor(match).roomId).emit(MATCH_EVENTS.restartState, state);
		},
		emit: (match, seat, envelope) => {
			deps.onEnvelope?.(match.id, seat, envelope);
			// Every watcher is sent the same envelope: to their own socket.io room, encoded once.
			if (seat === WATCHER_SEAT) {
				io.to(watchersOf(match.id)).emit(MATCH_EVENTS.serverToClient, envelope);
				return;
			}
			emitPerRecipient<PlayApp, PlayClient, typeof envelope>(
				io,
				roomFor(match),
				MATCH_EVENTS.serverToClient,
				(client) => (client.app.seat === seat ? envelope : SKIP),
				policy,
			);
		},
	});

	/* ── HTTP ───────────────────────────────────────────────────────── */

	const router = express.Router();
	router.use(express.json({ limit: '256kb' }));
	// The server listens before every match an earlier one left running is adopted (`index.ts`), so
	// nothing here answers about a match until they are: one not adopted yet is not gone.
	router.use((_req, _res, next) => {
		if (adoptedYet) next();
		else void adopted.then(() => next());
	});

	/** Starts still in flight, and who is waiting on each. */
	const waitingOn = new Map<Match, Set<ParticipantId>>();

	const restartLimit = costlyActLimit(deps.restartRateLimit === undefined ? RESTART_RATE_LIMIT : deps.restartRateLimit, {
		act: 'restart-turn',
		onRefused: () => log({ evt: 'restart-refused', reason: 'rate-limited' }),
	});
	const undoLimit = costlyActLimit(deps.undoRateLimit === undefined ? UNDO_RATE_LIMIT : deps.undoRateLimit, {
		act: 'undo',
		onRefused: () => log({ evt: 'undo-refused', reason: 'rate-limited' }),
	});
	const startLimit = perCallerLimit(deps.startRateLimit === undefined ? MATCH_START_RATE_LIMIT : deps.startRateLimit, 'too many match starts; wait a little and try again', {
		act: 'match-start',
		onRefused: () => log({ evt: 'match-start-refused', reason: 'rate-limited' }),
	});
	router.post('/matches', async (req: Request, res: Response) => {
		const parsed = parseStartBody(req.body);
		if (!parsed.ok) {
			res.status(400).json({ error: parsed.error });
			return;
		}
		if (!startLimit(req, res)) return;
		// Wave 33 §S, shape 1: a scenario is a TEST facility, never a production
		// one — honoured only behind `CARDTABLE_PLAY_PROBE=1` (`deps.probe`, which
		// `index.ts` sets from exactly that variable). A request carrying `scenario`
		// without the flag is refused, not silently ignored: a test that thinks its
		// scripted position applied would otherwise watch an ordinary shuffled game
		// and misread everything that followed.
		//
		// The one exception: a board-state testing room's OWN
		// scenario, carried here by `http/routes.ts`'s `startFromRoom` — never from
		// the request body (that field is stripped before `next()`; `res.locals`
		// is this process's own scratch space, not JSON, so nothing a client sends
		// can set it). The room that scenario came from is already admin-only and
		// the field is already unreachable from any client body
		// (`CreateRoomInput.scenario`'s doc), so this is the one legitimate
		// production path for it, not a second probe hatch.
		if (parsed.spec.scenario !== undefined && deps.probe !== true && res.locals.trustedScenario !== true) {
			res.status(400).json({ error: 'scenario-needs-probe' });
			return;
		}
		if (parsed.spec.seats.some((s) => (s as SeatSpecWithIdentity).avatarId !== undefined) && deps.probe !== true) {
			res.status(400).json({ error: 'avatars-needs-probe' });
			return;
		}
		// Who is waiting on this start, for `GET /queue`: the caller, and a room start's players
		// (`http/routes.ts`'s `startFromRoom`), whose own asks join this one.
		const startedFor: unknown = res.locals.startedFor;
		// A board room's own board opens on the board itself: no coin toss, no mulligan (`ForgeMatchSpec.skipOpening`).
		// A room start's seats, for their art pins (`http/routes.ts`'s `startFromRoom`): from `res.locals`,
		// never the body, so no client sends pins of its own or lifts a tournament's lock.
		const artPinSeats: unknown = res.locals.artPinSeats;
		const started = await start(
			req,
			res.locals.trustedScenario === true ? { ...parsed.spec, skipOpening: true } : parsed.spec,
			[httpCaller(req), ...(Array.isArray(startedFor) ? (startedFor as ParticipantId[]) : [])],
			undefined,
			Array.isArray(artPinSeats) ? (artPinSeats as ArtPinSeat[]) : undefined,
		);
		if (!started.ok) {
			res.status(started.status).json({ ...(started.matchId === undefined ? {} : { matchId: started.matchId }), error: started.error });
			return;
		}
		const { match } = started;
		res.status(201).json({
			matchId: match.id,
			epoch: match.epoch,
			seats: seatsSeenBy(match, httpCaller(req)),
		});
	});

	async function start(req: Request, spec: ForgeMatchSpec, startedFor: readonly ParticipantId[], from?: ResumeFrom, artPinSeats?: readonly ArtPinSeat[]): Promise<StartOutcome> {
		// A match started now would be handed a JVM this process is about to stop
		// watching, and its seats would never be told. Refused in words instead.
		if (draining !== null) return { ok: false, status: 503, error: draining };
		if (host === null) return { ok: false, status: 503, error: 'Forge is not configured on this server (CARDTABLE_FORGE_JAR / CARDTABLE_FORGE_RES)' };
		const max = matches.full();
		if (max !== null) {
			report('capacity-refused', { act: 'match-start', max, ...callerContext(req.headers) });
			return { ok: false, status: 503, error: `the server is already running ${max} matches` };
		}
		const match = matches.create(spec, from);
		roomFor(match);
		log({ evt: 'match-created', matchId: match.id, opponent: spec.seats[1].ai ? 'ai' : 'human', ...(from === undefined ? {} : { resumedAt: from.snapshot.turn }) });
		// Each seat's art pins, read off local disk while the JVM boots; never awaited (`art-pins.ts`).
		if (artPinSeats !== undefined && deps.catalog != null) void pinArtAtStart(match.id, match.spec as ForgeMatchSpec, artPinSeats, { read: artRulesOf(magicUserStore()), catalog: deps.catalog, log });
		waitingOn.set(match, new Set(startedFor));
		const running = await match.whenRunning(deps.startTimeoutMs ?? 60_000);
		waitingOn.delete(match);
		if (!running.ok) {
			match.stop();
			return { ok: false, status: match.unstartable === null ? 500 : 503, error: running.error, matchId: match.id };
		}
		return { ok: true, match };
	}

	/**
	 * The caller's place in the queue for a JVM (`start-queue.ts`) while a start they are waiting on
	 * waits its turn: the nearest, if several. `null` when none is waiting — booting, or no start.
	 */
	router.get('/queue', (req: Request, res: Response) => {
		const caller = httpCaller(req);
		const places = [...waitingOn].flatMap(([match, who]) => (who.has(caller) && match.queuePlace !== null ? [match.queuePlace] : []));
		res.json({ place: places.length === 0 ? null : Math.min(...places) });
	});

	/** Each host's eligibility, the bar that failed and why, its JVMs, matches and health. */
	router.get('/hosts', (_req: Request, res: Response) => {
		res.json(deps.hosts?.() ?? { mode: 'none' });
	});

	router.get('/matches/:id', (req: Request, res: Response) => {
		const match = matches.find(String(req.params.id));
		if (match === undefined) {
			res.status(404).json({ error: 'no such match' });
			return;
		}
		const seen = seatsSeenBy(match, httpCaller(req));
		res.json({
			matchId: match.id,
			status: match.status,
			failure: match.failure,
			winner: match.winner,
			seats: match.seats.map((s, i) => ({
				...seen[i]!,
				// The digest handle only — never the id itself.
				claimedBy: s.owner === null ? null : participantHandle(s.owner),
			})),
		});
	});

	/*
	 * The caller's own deck list — the operator, 2026-10-17: *"Clicking on deck icon should let you
	 * open your deck list."* Only the seat the caller holds: the other seat's list is hidden
	 * information, so a watcher, the other player and anyone else get the same 404 as a match that
	 * does not exist. Names and counts, as the room's deck peek draws them.
	 *
	 * Each line also carries its cost: `deckCosts(match.spec.format)` is the SAME map
	 * `seatDeckColors` already folds this match's music off (below), so a drafted-cube deck's cards —
	 * invisible to the LIBRARY-only fallback `deckCosts` defaults to — answer with their real cost
	 * here too, not just in the one place that already asked correctly. A name the map has nothing
	 * for (a land) carries `''`, same as `deckColorsByName` already reads absence.
	 */
	router.get('/matches/:id/deck', (req: Request, res: Response) => {
		const match = matches.find(String(req.params.id));
		const seat = match?.seatOf(httpCaller(req)) ?? null;
		const spec = match?.spec as ForgeMatchSpec | undefined;
		const deck = seat === null ? null : (spec?.seats[seat]?.deck ?? null);
		if (deck === null) {
			res.status(404).json({ error: 'no deck of yours in that match' });
			return;
		}
		res.json(deckListOf(deck, deckCosts(spec?.format)));
	});

	/*
	 * A board's trouble before its first snapshot, told over HTTP because the socket is what is in
	 * trouble (the operator, 2026-10-20, after a watcher sat on "Connecting…" with no line here: *"we
	 * absolutely need logging"*). Logged and nothing else; bounded so a stuck page cannot flood the log.
	 */
	const REPORT_KINDS = new Set<string>(MATCH_REPORT_KINDS);
	const REPORT_MAX_CHARS = 2000;
	const REPORTS_PER_MINUTE = 20;
	const reported = new Map<string, { minute: number; count: number }>();
	router.post('/matches/:id/report', (req: Request, res: Response) => {
		const body = (req.body ?? {}) as { what?: unknown; ui?: unknown; detail?: unknown };
		const detail = typeof body.detail === 'object' && body.detail !== null && !Array.isArray(body.detail) ? body.detail : {};
		const text = JSON.stringify(detail);
		if (typeof body.what !== 'string' || !REPORT_KINDS.has(body.what) || text.length > REPORT_MAX_CHARS) {
			res.status(400).json({ error: 'a report is { what, ui, detail } with a known what' });
			return;
		}
		const participantId = httpCaller(req);
		const minute = Math.floor(Date.now() / 60_000);
		const seen = reported.get(participantId);
		const count = seen !== undefined && seen.minute === minute ? seen.count + 1 : 1;
		reported.set(participantId, { minute, count });
		if (reported.size > 1000) reported.clear();
		if (count <= REPORTS_PER_MINUTE) {
			log({ evt: 'client-report', matchId: String(req.params.id), participantId, what: body.what, ui: typeof body.ui === 'string' ? body.ui.slice(0, 40) : null, detail });
		}
		res.status(204).end();
	});

	if (deps.probe === true) {
		router.post('/matches/:id/probe', async (req: Request, res: Response) => {
			const match = matches.get(String(req.params.id));
			const body = (req.body ?? {}) as { seat?: unknown; message?: unknown };
			if (match === undefined || match.status !== 'running') {
				res.status(404).json({ error: 'no running match with that id' });
				return;
			}
			const seat = body.seat;
			if (typeof seat !== 'number' || match.seats[seat] === undefined || match.seats[seat]?.ai === true) {
				res.status(400).json({ error: 'seat is a human seat index' });
				return;
			}
			const message = typeof body.message === 'string' && body.message !== '' ? body.message : 'Probe: answer me';
			res.json(await match.probe(seat, message, deps.probeTimeoutMs ?? 10 * 60_000));
		});

		// The seat's state as the server holds it, to diff against a browser's.
		// It is that seat's hand: dev only, like everything behind this flag.
		router.get('/matches/:id/seats/:seat/state', (req: Request, res: Response) => {
			const match = matches.get(String(req.params.id));
			if (match === undefined) {
				res.status(404).json({ error: 'no such match' });
				return;
			}
			const result = match.seatState(Number(req.params.seat));
			res.status('error' in result ? 404 : 200).json(result);
		});
	}

	api.use('/play', router);

	/* ── Socket ─────────────────────────────────────────────────────── */

	gateSocketIo(io, { minTier: deps.minTier, surface: 'play-socket' });

	function identityOf(socket: Socket): ParticipantId {
		const headers = socket.request.headers;
		if (devIdentity) {
			const auth = socket.handshake.auth as Record<string, unknown> | undefined;
			const fromAuth = typeof auth?.devUser === 'string' ? auth.devUser : undefined;
			const fromQuery = socket.handshake.query.devUser;
			const devUser = fromAuth ?? (typeof fromQuery === 'string' ? fromQuery : undefined);
			if (devUser !== undefined && DEV_USER.test(devUser)) {
				// identity-model-disable-next-line G5: LEGITIMATE — R8's dev carve-out. The `local-dev-seat-<user>`
				// identity is gated on `devIdentity = CONFIG.allowUnverifiedEdge && CONFIG.edgeAuthSecret === ''`,
				// re-checked defensively at the use site (socket.ts:171-172, which refuses the flag when either
				// condition fails) and validated against /^[a-z0-9-]{1,32}$/. Production sets edgeAuthSecret, so
				// the branch is unreachable there — condition (a) of the carve-out — and a dev identity only ever
				// reaches a local server's room store, never production storage, which is condition (b).
				// (Production room snapshots DO persist participant ids; that is cardtable#2.)
				return identityFromHeaders({ ...headers, 'x-user-id': `local-dev-seat-${devUser}` }, socket.id);
			}
		}
		return identityFromHeaders(headers, socket.id);
	}

	/*
	 * ONE controlling socket per seat, and it is the newest.
	 *
	 * Two browsers on an account that holds a seat may not both act: *"it would be
	 * really messy if two clients were capable of performing game actions"* (the
	 * operator, 2026-09-30). Wave 31 kept the FIRST window and made a later one a
	 * spectator of its own seat; the operator, 2026-11-05: *"the active players should
	 * not be able to reach spectator mode for the game they are assigned to"*. So the
	 * window a player opens now is the one they play in: its join takes the seat, and
	 * the window it took it from is told `elsewhere` and let go of. That page offers
	 * Play here, which is the same join the other way round.
	 *
	 * The same TAB coming back (a socket cut without a close reaching this server,
	 * match m-ca7bad04b715) takes the place of its own dead socket the same way, and
	 * is told nothing: that socket has no page left to tell.
	 */
	const connected = perMatch.map<string>();
	/** Each joined socket's tab, as `participant + tab id`: only the same participant's same tab ever matches. */
	const tabOf = new Map<string, string>();
	/** Each participant's open sockets on this server (a match, any role; the room feed): who {@link MatchDeps.ownerOnline} counts as about. */
	const online = new Map<string, number>();
	/**
	 * The last arrangement each seat sent (`@hadoku/shared`'s `arrangement.ts`),
	 * by seat key, replayed to a socket as it joins so a reload or a late seat
	 * draws the other side as it stands. Bounded: the oldest entry goes once
	 * `ARRANGEMENTS_KEPT` are held.
	 */
	const arrangements = perMatch.map<Record<string, unknown>>();
	const ARRANGEMENTS_KEPT = 512;
	/** The last placement per played card (`@hadoku/shared`'s `placement.ts`), replayed to a joiner. Bounded the same way. */
	const placements = perMatch.map<PlacementEcho>();
	/** The last move per placed SPELL (`@hadoku/shared`'s `placed.ts`), by stack item id, replayed to a joiner. Bounded the same way. */
	const placed = perMatch.map<PlacedEcho>();
	/**
	 * Who holds each stack item now, by `${matchId}#${spell}`, oldest grab first, with where each last
	 * put it: the server is the one record of a shared drag (`@hadoku/shared`'s `placed.ts`), so both
	 * screens settle on what it says, and a seat whose socket goes lets go here (`disconnect`, below).
	 */
	const grips = perMatch.map<{ seat: number; at: PlacedEcho['at'] }[]>();
	/** Each seat's last `forge:offered`, by `seatKey`, for whoever joins next (`arrangements`' own shape). */
	const offered = perMatch.map<OfferedEcho>();
	const seatKey = (matchId: string, seat: number): string => `${matchId}#${seat}`;
	const isController = (matchId: string, seat: number, socketId: string): boolean =>
		seat !== WATCHER_SEAT && connected.get(seatKey(matchId, seat)) === socketId;
	/**
	 * `'elsewhere'` is a seat's socket a newer window of the same player took the seat from.
	 * `'watcher'` (2026-10-12) is a socket with NO seat — the room's crowd —
	 * on the shared public channel (`Match.watcherSnapshot`), refused every input.
	 */
	const tellRole = (target: { emit: (event: string, payload: unknown) => unknown }, matchId: string, role: MatchRole['role']): void => {
		target.emit(MATCH_EVENTS.role, { matchId, role } satisfies MatchRole);
	};
	/** The log line a refused input gets: a watcher's, or a seat socket's that no longer holds the seat. */
	const refusedInput = (seat: number): 'c2s-watcher' | 'c2s-elsewhere' => (seat === WATCHER_SEAT ? 'c2s-watcher' : 'c2s-elsewhere');

	io.on('connection', (socket) => {
		if (deps.build !== undefined) socket.emit(MATCH_EVENTS.build, { build: deps.build } satisfies ServerBuild);
		const participantId = identityOf(socket);
		deps.keys?.learn(socket.request.headers);
		online.set(participantId, (online.get(participantId) ?? 0) + 1);
		/** matchId → seat, for this connection. */
		const joined = new Map<string, number>();

		async function snapshotFor(raw: unknown, isJoin: boolean): Promise<MatchSnapshot | MatchRefusal> {
			const request = parseMatchRequest(raw);
			if (!request.ok) return { error: `malformed: ${request.errors[0]?.path ?? '$'} ${request.errors[0]?.message ?? ''}` };
			// A seat back after a restart can ask before its match is adopted: it waits, it is not told
			// the match is gone (the screen says "Updating…" meanwhile, `games/magic/ui/src/play/live/match.ts`).
			// Only then: an act sent right behind the join must find the seat already held.
			if (!adoptedYet) await adopted;
			const match = matches.get(request.value.matchId);
			if (match === undefined) {
				// Ended, and let go of: what is left of it says how it ended. Never heard of: it never
				// existed, or — the case that actually happens — it died with an earlier process.
				const ended = matches.find(request.value.matchId);
				log({ evt: 'match-gone', matchId: request.value.matchId, ...(ended === undefined ? {} : { status: ended.status }), participantId, event: isJoin ? 'join' : 'resync' });
				return ended === undefined ? matchGone() : matchGone(endedWords(ended.failure));
			}
			// It is here, and it is finished. A seat that has a board still gets it
			// (with the notice the ending already put on its stream); one that has
			// none has nothing to come back to, and saying `match-starting` to it —
			// which is what `snapshot` would say — is a lie.
			if ((match.status === 'failed' || match.status === 'stopped') && !hasBoard(match, participantId)) {
				log({ evt: 'match-gone', matchId: match.id, status: match.status, participantId, event: isJoin ? 'join' : 'resync' });
				return matchGone(endedWords(match.failure));
			}

			let seat = joined.get(match.id) ?? null;
			if (seat === null) {
				if (!isJoin) return { error: 'not-joined' };
				const claim = match.claim(participantId);
				// Both seats held by other people: this socket WATCHES. The same
				// room, so it hears the public events (seats, presence, placements);
				// its own channel is the watcher one (`Match.watcherSnapshot`).
				if (!claim.ok && claim.error !== 'match-full') return { error: claim.error };
				seat = claim.ok ? claim.seat : WATCHER_SEAT;
				// Another live tab of this account holds the room: it is asked there, never taken from here.
				const tabId = request.value.tabId;
				if (seat !== WATCHER_SEAT && tabId !== undefined && deps.sessions !== undefined && !deps.sessions.handle.attach(deps.sessions.room(match.id), participantId, tabId, socket)) {
					return { error: 'session-elsewhere' };
				}
				// The seat is this socket's before the first await: socket.io hands every packet of one
				// read to its handler in that same tick, so an act the browser sent right behind its join
				// is read before this function resumes, and would be dropped as `c2s-not-joined`.
				joined.set(match.id, seat);
				const key = seatKey(match.id, seat);
				const tab = request.value.tabId === undefined || seat === WATCHER_SEAT ? null : `${participantId}\n${request.value.tabId}`;
				if (tab !== null) tabOf.set(socket.id, tab);
				const replaced = seat === WATCHER_SEAT ? null : (connected.get(key) ?? null);
				if (seat !== WATCHER_SEAT) connected.set(key, socket.id);
				const room = roomFor(match);
				joinRoom<PlayApp, PlayClient>(room, socket.id, socket.id, participantId, () => ({ seat: seat as number }));
				if (replaced !== null) {
					// Out of the line already, so its own `disconnect` marks no seat gone: this socket is in the room.
					const sameTab = tab !== null && tabOf.get(replaced) === tab;
					log({ evt: sameTab ? 'tab-rejoined' : 'seat-taken-over', matchId: match.id, seat, participantId, socketId: socket.id, replaced, role: 'player' });
					const old = io.sockets.sockets.get(replaced);
					if (old !== undefined && !sameTab) {
						letGo(match, seat);
						tellRole(old, match.id, 'elsewhere');
					}
					old?.disconnect(true);
				}
				// A socket that watched and now holds a seat is sent its seat's channel only.
				if (seat !== WATCHER_SEAT) await socket.leave(watchersOf(match.id));
				await socket.join(seat === WATCHER_SEAT ? [room.roomId, watchersOf(match.id)] : room.roomId);
				log({ evt: 'joined', matchId: match.id, seat, participantId, fresh: claim.ok ? claim.fresh : false, role: seat === WATCHER_SEAT ? 'watcher' : 'player' });
				for (const [k, held] of arrangements) {
					if (k.startsWith(`${match.id}#`) && k !== key) socket.emit(ARRANGEMENT_EVENT, held);
				}
				for (const [k, held] of placements) {
					if (k.startsWith(`${match.id}#`)) socket.emit(PLACEMENT_EVENT, held);
				}
				for (const [k, held] of placed) {
					if (k.startsWith(`${match.id}#`)) socket.emit(PLACED_EVENT, held);
				}
				for (const [k, held] of offered) {
					if (k.startsWith(`${match.id}#`) && k !== key) socket.emit(OFFERED_EVENT, held);
				}
				// A refresh: the old socket's close armed an abort of this seat's asks.
				if (seat !== WATCHER_SEAT) match.seatConnected(seat);
			}
			if (match.status === 'starting') {
				const running = await match.whenRunning(joinWaitMs);
				if (!running.ok) return { error: running.error };
			}
			return seat === WATCHER_SEAT ? match.watcherSnapshot() : match.snapshot(seat);
		}

		function answer(event: 'join' | 'resync') {
			return (raw: unknown, ack?: unknown): void => {
				if (typeof ack !== 'function') {
					log({ evt: 'no-ack', event, participantId });
					return;
				}
				void snapshotFor(raw, event === 'join').then((result) => {
					(ack as (r: unknown) => void)(result);
					if ('error' in result) {
						const matchId = typeof raw === 'object' && raw !== null ? (raw as { matchId?: unknown }).matchId : undefined;
						log({ evt: `${event}-refused`, matchId: typeof matchId === 'string' ? matchId : null, participantId, error: result.error });
					}
					if ('frames' in result) {
						const match = matches.get(result.matchId);
						if (match === undefined) return;
						// A watcher's snapshot names the seat it is ORIENTED as, not one it
						// holds: nothing of that seat's (its asks, its full control, its stop,
						// its trigger answers) is sent, only what the whole table is told.
						if (joined.get(result.matchId) === WATCHER_SEAT) {
							socket.emit(MATCH_EVENTS.seats, { matchId: result.matchId, seats: match.seatIdentities() });
							socket.emit(ART_EVENT, { matchId: result.matchId, ids: artOf(match.spec as ForgeMatchSpec, match.art) });
							socket.emit(DECK_COLORS_EVENT, { matchId: result.matchId, colors: null });
							tellRole(socket, result.matchId, 'watcher');
							return;
						}
						// After the ack, so the client has adopted the snapshot's cursor
						// before the next frame reaches it.
						match.resendAfterSnapshot(result.seat);
						/*
						 * And the seat's full-control state, on its own event, to THIS
						 * socket only — the same "what a fresh page needs that the state
						 * channel does not carry" as the prompt and the bar above.
						 *
						 * It is not in `MatchSnapshot` because the snapshot's schema is
						 * mirrored in two packages (`transport.ts`'s header) and this
						 * event already exists, with a payload that is identical in both
						 * directions; the client applies it in `match.ts`. Without it a
						 * refresh drew the toggle off while this seat was still in full
						 * control, and only the next click re-synced it.
						 *
						 * Sent on every join and every resync, and always — `on: false`
						 * as well — so a client that has the flag on and a server that
						 * does not is corrected too, in the one direction that is the
						 * server's to settle.
						 */
						socket.emit(MATCH_EVENTS.fullControl, fullControlFrame(result.matchId, match.fullControl(result.seat)));
						// And its stop, for the same reason: the server holds it, so a reload still draws it.
						socket.emit(MATCH_EVENTS.phaseStop, phaseStopFrame(result.matchId, match.phaseStop(result.seat)));
						// Where a restart stands, for the same reason: an open ask outlives a refresh.
						socket.emit(MATCH_EVENTS.restartState, match.restartState());
						// The seat's remembered trigger answers, for the same reason: Forge still holds them after a refresh.
						socket.emit(MATCH_EVENTS.triggerDecisions, { matchId: result.matchId, decisions: match.triggerDecisions(result.seat) });
						/*
						 * Item 4's server half (wave 29 §B): every seat's identity, on its
						 * own event and for the same reason `forge:full-control` is —
						 * `MatchSnapshotSchema` is `.strict()` and mirrored byte for byte in
						 * `games/magic/ui/src/play/live/transport.ts`, so folding a new key into it
						 * is a change to a file no lane owns this wave. `Match.seatIdentities`
						 * has the full argument. Sent on every join and every resync, to
						 * THIS socket, both seats always (an avatar is not hidden
						 * information, the same reasoning `routes.ts`'s `tableView` uses).
						 *
						 * The payload is the shared `MatchSeats`, which the client parses
						 * with `MatchSeatsSchema`.
						 */
						socket.emit(MATCH_EVENTS.seats, { matchId: result.matchId, seats: match.seatIdentities() } satisfies MatchSeats);
						// Every card either seat could show, so this browser decodes the art before any of it is drawn (`@hadoku/shared`'s `art.ts`).
						socket.emit(ART_EVENT, { matchId: result.matchId, ids: artOf(match.spec as ForgeMatchSpec, match.art) });
						// This seat's deck colours, before its role, for the match's music (`@hadoku/shared`'s `deck-colors.ts`).
						socket.emit(DECK_COLORS_EVENT, { matchId: result.matchId, colors: seatDeckColors(match.spec as ForgeMatchSpec, result.seat, deckCosts) });
						// And whether THIS socket holds the seat, every time: a newer window may have taken it since.
						tellRole(socket, result.matchId, isController(result.matchId, result.seat, socket.id) ? 'player' : 'elsewhere');
					}
				});
			};
		}

		socket.on(MATCH_EVENTS.join, answer('join'));
		socket.on(MATCH_EVENTS.resync, answer('resync'));

		socket.on(MATCH_EVENTS.clientToServer, (raw: unknown) => {
			const parsed = parseClientEnvelope(raw);
			if (!parsed.ok) {
				log({ evt: 'c2s-malformed', participantId, errors: parsed.errors.slice(0, 3) });
				return;
			}
			const match = matches.get(parsed.value.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined) {
				const { frame } = parsed.value;
				// What was dropped: a reconnect's new socket sending ahead of its join loses it.
				log({ evt: 'c2s-not-joined', participantId, matchId: parsed.value.matchId, kind: frame.kind, ...('method' in frame ? { method: frame.method } : {}), ...('callId' in frame ? { callId: frame.callId } : {}) });
				return;
			}
			if (!isController(match.id, seat, socket.id)) {
				log({ evt: refusedInput(seat), participantId, matchId: match.id, seat, input: 'c2s', kind: parsed.value.frame.kind });
				return;
			}
			const outcome = match.fromClient(seat, parsed.value.frame, parsed.value.input);
			if (!outcome.ok) {
				log({ evt: 'c2s-refused', participantId, matchId: match.id, seat, error: outcome.error, kind: parsed.value.frame.kind });
				return;
			}
			// The placement rides on the act that plays the card and goes to EVERY socket of the match
			// now — before any Forge frame about the card can (`@hadoku/shared`'s `placement.ts`).
			const placement = parsed.value.placement;
			const frame = parsed.value.frame;
			if (placement !== undefined && frame.kind === 'act' && frame.method === 'selectCard') {
				const echo: PlacementEcho = { ...placement, matchId: match.id, seat, card: frame.card.id };
				const key = `${match.id}#${frame.card.id}`;
				placements.delete(key);
				placements.set(key, echo);
				if (placements.size > ARRANGEMENTS_KEPT) placements.delete(placements.keys().next().value as string);
				io.to(roomFor(match).roomId).emit(PLACEMENT_EVENT, echo);
				deps.onRelay?.(match.id, PLACEMENT_EVENT, echo);
				log({ evt: 'placement', matchId: match.id, seat, card: frame.card.id, slot: placement.slot, target: placement.target.kind });
			}
		});

		// Wave 19 lane C: the escape hatch. A preference of the person in the
		// seat — it carries nothing about the game, and a seat may only set its
		// own (the seat is the one `claim` bound, never a payload's).
		socket.on(MATCH_EVENTS.fullControl, (raw: unknown) => {
			const parsed = parseFullControl(raw);
			if (!parsed.ok) {
				log({ evt: 'full-control-malformed', participantId, errors: parsed.errors.slice(0, 3) });
				return;
			}
			const match = matches.get(parsed.value.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined) {
				log({ evt: 'full-control-not-joined', participantId, matchId: parsed.value.matchId });
				return;
			}
			if (!isController(match.id, seat, socket.id)) {
				log({ evt: refusedInput(seat), participantId, matchId: match.id, seat, input: 'full-control' });
				return;
			}
			const outcome = match.setFullControl(seat, parsed.value.on);
			if (!outcome.ok) log({ evt: 'full-control-refused', participantId, matchId: match.id, seat, error: outcome.error });
		});

		// The opponent's-turn yield toggle, same shape as `forge:full-control`
		// right above it — a seat may only set its own, never a payload's.
		socket.on(MATCH_EVENTS.autoYield, (raw: unknown) => {
			const parsed = parseAutoYield(raw);
			if (!parsed.ok) {
				log({ evt: 'auto-yield-malformed', participantId, errors: parsed.errors.slice(0, 3) });
				return;
			}
			const match = matches.get(parsed.value.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined) {
				log({ evt: 'auto-yield-not-joined', participantId, matchId: parsed.value.matchId });
				return;
			}
			if (!isController(match.id, seat, socket.id)) {
				log({ evt: refusedInput(seat), participantId, matchId: match.id, seat, input: 'auto-yield' });
				return;
			}
			const outcome = match.setAutoYield(seat, parsed.value.on);
			if (!outcome.ok) log({ evt: 'auto-yield-refused', participantId, matchId: match.id, seat, error: outcome.error });
		});

		// A take-back, Restart turn (`docs/planning/restart-turn-plan.md`) or Undo (`docs/planning/undo-plan.md`),
		// same shape again: the seat is the claimed one, and `Match.restartAct` decides who may send which act.
		// An ask is the costly one.
		socket.on(MATCH_EVENTS.restartTurn, (raw: unknown) => {
			const parsed = parseRestartTurn(raw);
			if (!parsed.ok) {
				log({ evt: 'restart-malformed', participantId, errors: parsed.errors.slice(0, 3) });
				return;
			}
			const match = matches.get(parsed.value.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined) {
				log({ evt: 'restart-not-joined', participantId, matchId: parsed.value.matchId });
				return;
			}
			if (!isController(match.id, seat, socket.id)) {
				log({ evt: refusedInput(seat), participantId, matchId: match.id, seat, input: 'restart-turn' });
				return;
			}
			const { act, kind = 'restart' } = parsed.value;
			if (act === 'ask' && !(kind === 'undo' ? undoLimit : restartLimit)(participantId, socket.handshake.headers)) {
				socket.emit(MATCH_EVENTS.restartState, match.restartState());
				return;
			}
			const outcome = match.restartAct(seat, act, kind);
			if (!outcome.ok) {
				log({ evt: `${kind}-refused`, participantId, matchId: match.id, seat, act, error: outcome.error });
				// Whatever this socket drew on its own, the server's answer stands.
				socket.emit(MATCH_EVENTS.restartState, match.restartState());
			}
		});

		// The seat's one-shot stop at a phase, same shape again: the seat is the claimed one.
		socket.on(MATCH_EVENTS.phaseStop, (raw: unknown) => {
			const parsed = parsePhaseStop(raw);
			if (!parsed.ok) {
				log({ evt: 'phase-stop-malformed', participantId, errors: parsed.errors.slice(0, 3) });
				return;
			}
			const match = matches.get(parsed.value.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined) {
				log({ evt: 'phase-stop-not-joined', participantId, matchId: parsed.value.matchId });
				return;
			}
			if (!isController(match.id, seat, socket.id)) {
				log({ evt: refusedInput(seat), participantId, matchId: match.id, seat, input: 'phase-stop' });
				return;
			}
			const outcome = match.setPhaseStop(seat, parsed.value.phase);
			if (!outcome.ok) log({ evt: 'phase-stop-refused', participantId, matchId: match.id, seat, error: outcome.error });
		});

		// An optional trigger's remembered answer, same shape again — the seat is the claimed one,
		// never a payload's. The list goes back to this socket, so its settings draw what Forge holds.
		socket.on(MATCH_EVENTS.triggerDecision, (raw: unknown) => {
			const parsed = parseTriggerDecision(raw);
			if (!parsed.ok) {
				log({ evt: 'trigger-decision-malformed', participantId, errors: parsed.errors.slice(0, 3) });
				return;
			}
			const match = matches.get(parsed.value.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined) {
				log({ evt: 'trigger-decision-not-joined', participantId, matchId: parsed.value.matchId });
				return;
			}
			if (!isController(match.id, seat, socket.id)) {
				log({ evt: refusedInput(seat), participantId, matchId: match.id, seat, input: 'trigger-decision' });
				return;
			}
			const outcome = match.setTriggerDecision(seat, parsed.value.key, parsed.value.decision);
			if (!outcome.ok) log({ evt: 'trigger-decision-refused', participantId, matchId: match.id, seat, error: outcome.error });
			socket.emit(MATCH_EVENTS.triggerDecisions, { matchId: match.id, decisions: match.triggerDecisions(seat) });
		});

		/*
		 * The settings' End step checkbox (AF28: on by default, the opponent's End
		 * step held only for a real play), moved through the per-seat `StopPolicy`
		 * (wave 26 §E) rather than a second mechanism. This does not REPLACE the
		 * seat's policy — `withEndStepStop` toggles `END_OF_TURN` in or out of
		 * `stopWithPlayOnTheirTurn` on the CURRENT one, so any other preference
		 * already on the seat (a name from `CARDTABLE_PLAY_STOP_POLICY`) survives.
		 */
		socket.on(MATCH_EVENTS.stopPreference, (raw: unknown) => {
			const parsed = parseStopPreference(raw);
			if (!parsed.ok) {
				log({ evt: 'stop-preference-malformed', participantId, errors: parsed.errors.slice(0, 3) });
				return;
			}
			const match = matches.get(parsed.value.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined) {
				log({ evt: 'stop-preference-not-joined', participantId, matchId: parsed.value.matchId });
				return;
			}
			if (!isController(match.id, seat, socket.id)) {
				log({ evt: refusedInput(seat), participantId, matchId: match.id, seat, input: 'stop-preference' });
				return;
			}
			const current = match.stopPolicy(seat);
			const next = withEndStepStop(current, parsed.value.stopAtEndStep, parsed.value.alwaysAtEndStep === true);
			if (next === current) return;
			const outcome = match.setStopPolicy(seat, next);
			if (!outcome.ok) log({ evt: 'stop-preference-refused', participantId, matchId: match.id, seat, error: outcome.error });
		});

		/*
		 * Presence (ledger Z5): the seat's pointer and what its hands are doing,
		 * relayed to the match's other sockets as they are — Forge never sees
		 * it and nothing is kept. The schema (`@hadoku/shared`'s `presence.ts`)
		 * carries no card, so there is nothing to redact. Only a joined
		 * controller's is relayed (a watcher's pointer belongs to nobody), and
		 * a socket sending past `PRESENCE_MAX_PER_SECOND` is dropped for that
		 * second: a client bug, not a game event, owed nothing.
		 */
		let presenceWindow = 0;
		let presenceSent = 0;
		socket.on(PRESENCE_EVENT, (raw: unknown) => {
			const parsed = PresenceSchema.safeParse(raw);
			if (!parsed.success) {
				log({ evt: 'presence-malformed', participantId, errors: parsed.error.issues.slice(0, 3).map((i) => i.message) });
				return;
			}
			const match = matches.get(parsed.data.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined || !isController(match.id, seat, socket.id)) return;
			const now = Math.floor(Date.now() / 1000);
			if (now !== presenceWindow) {
				presenceWindow = now;
				presenceSent = 0;
			}
			presenceSent += 1;
			if (presenceSent > PRESENCE_MAX_PER_SECOND) return;
			socket.to(roomFor(match).roomId).emit(PRESENCE_EVENT, { ...parsed.data, seat });
			const active = match.activeSeat();
			if (active !== null && active.seat === seat) deps.onPresence?.(match.id, seat, active.playerId, parsed.data);
		});

		/*
		 * Placed (`@hadoku/shared`'s `placed.ts`, AD4 rule 3): the owner moved a
		 * spell already on the stack. The id is a stack item's — public by the
		 * time this can be sent — so, like presence, there is nothing here to
		 * redact. Relayed to the match's other sockets stamped with the seat, and
		 * kept (last one per spell) for whoever joins next, the same shape
		 * `forge:arrangement` already is.
		 */
		socket.on(PLACED_EVENT, (raw: unknown) => {
			const parsed = PlacedSchema.safeParse(raw);
			if (!parsed.success) {
				log({ evt: 'placed-malformed', participantId, errors: parsed.error.issues.slice(0, 3).map((i) => i.message) });
				return;
			}
			const match = matches.get(parsed.data.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined || !isController(match.id, seat, socket.id)) return;
			const key = `${match.id}#${parsed.data.spell}`;
			// A grab joins the holders as the newest, a drop leaves them, a move keeps its place in line.
			const prior = grips.get(key) ?? [];
			const grip = { seat, at: parsed.data.at };
			const held =
				parsed.data.grip === 'grab'
					? [...prior.filter((g) => g.seat !== seat), grip]
					: parsed.data.grip === 'drop'
						? prior.filter((g) => g.seat !== seat)
						: prior.map((g) => (g.seat === seat ? grip : g));
			if (held.length > 0) grips.set(key, held);
			else grips.delete(key);
			const echo: PlacedEcho = { ...parsed.data, seat, holders: held.map((g) => g.seat) };
			placed.delete(key);
			placed.set(key, echo);
			if (placed.size > ARRANGEMENTS_KEPT) placed.delete(placed.keys().next().value as string);
			socket.to(roomFor(match).roomId).emit(PLACED_EVENT, echo);
			deps.onRelay?.(match.id, PLACED_EVENT, echo);
		});

		/*
		 * Arrangement (`@hadoku/shared`'s `arrangement.ts`): where a seat put its
		 * battlefield cards, relayed to the match's other sockets stamped with the
		 * seat, and kept (last one per seat) for whoever joins next. The schema
		 * refuses a hand row, so nothing hidden can be in it.
		 */
		let arrangementWindow = 0;
		let arrangementSent = 0;
		socket.on(ARRANGEMENT_EVENT, (raw: unknown) => {
			const parsed = ArrangementSchema.safeParse(raw);
			if (!parsed.success) {
				log({ evt: 'arrangement-malformed', participantId, errors: parsed.error.issues.slice(0, 3).map((i) => i.message) });
				return;
			}
			const match = matches.get(parsed.data.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined || !isController(match.id, seat, socket.id)) return;
			const now = Math.floor(Date.now() / 1000);
			if (now !== arrangementWindow) {
				arrangementWindow = now;
				arrangementSent = 0;
			}
			arrangementSent += 1;
			if (arrangementSent > ARRANGEMENT_MAX_PER_SECOND) return;
			const echo = { ...parsed.data, seat };
			const key = seatKey(match.id, seat);
			arrangements.delete(key);
			arrangements.set(key, echo);
			if (arrangements.size > ARRANGEMENTS_KEPT) arrangements.delete(arrangements.keys().next().value as string);
			socket.to(roomFor(match).roomId).emit(ARRANGEMENT_EVENT, echo);
			deps.onRelay?.(match.id, ARRANGEMENT_EVENT, echo);
			// The reason `placement` is logged: the next board-order report (AE19:
			// match m-55c8f741c53f left no row order behind, and could not be
			// reproduced) needs this reconstructable from the log. One row per
			// zone — a type-separated layout sends several in one message.
			for (const [zone, piles] of Object.entries(echo.rows)) {
				log({ evt: 'arrangement', matchId: match.id, seat, zone, ids: piles.flat(), pileSizes: piles.map((pile) => pile.length) });
			}
		});

		/** `seat` lets go of every stack item it holds, each where it last put it, and the match's other sockets are told. */
		function letGo(match: Match, seat: number): void {
			for (const [key, held] of grips) {
				const mine = held.find((g) => g.seat === seat);
				if (!key.startsWith(`${match.id}#`) || mine === undefined) continue;
				const rest = held.filter((g) => g !== mine);
				if (rest.length > 0) grips.set(key, rest);
				else grips.delete(key);
				const echo: PlacedEcho = { matchId: match.id, type: 'placed', spell: Number(key.slice(match.id.length + 1)), at: mine.at, grip: 'drop', seat, holders: rest.map((g) => g.seat) };
				placed.delete(key);
				placed.set(key, echo);
				io.to(roomFor(match).roomId).emit(PLACED_EVENT, echo);
				deps.onRelay?.(match.id, PLACED_EVENT, echo);
			}
		}

		/*
		 * Offered (`@hadoku/shared`'s `offered.ts`): the battlefield cards a seat's board draws
		 * clickable, relayed to the match's other sockets stamped with the seat, so their chips keep
		 * clear of them too, and kept (last one per seat) for whoever joins next. Only the cards every
		 * other seat sees face up on a battlefield cross (`Match.offeredToOthers`): a hand card or a
		 * face-down permanent's being clickable would tell them something.
		 */
		let offeredWindow = 0;
		let offeredSent = 0;
		socket.on(OFFERED_EVENT, (raw: unknown) => {
			const parsed = OfferedSchema.safeParse(raw);
			if (!parsed.success) {
				log({ evt: 'offered-malformed', participantId, errors: parsed.error.issues.slice(0, 3).map((i) => i.message) });
				return;
			}
			const match = matches.get(parsed.data.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined || !isController(match.id, seat, socket.id)) return;
			const now = Math.floor(Date.now() / 1000);
			if (now !== offeredWindow) {
				offeredWindow = now;
				offeredSent = 0;
			}
			offeredSent += 1;
			if (offeredSent > OFFERED_MAX_PER_SECOND) return;
			const echo: OfferedEcho = { ...parsed.data, cards: match.offeredToOthers(seat, parsed.data.cards), seat };
			const key = seatKey(match.id, seat);
			offered.delete(key);
			offered.set(key, echo);
			if (offered.size > ARRANGEMENTS_KEPT) offered.delete(offered.keys().next().value as string);
			socket.to(roomFor(match).roomId).emit(OFFERED_EVENT, echo);
		});

		/*
		 * Client telemetry (`@hadoku/shared`'s `telemetry.ts`): what the seat's
		 * browser knows — its settings, what its gesture layer drew — written
		 * into this log as `client` events beside the server's own, keyed by
		 * match and seat, so a report is read from the log rather than deduced.
		 * Only a joined controller's is kept, except `connection`, which is about
		 * the socket itself and kept from any joined one, and a watcher's own window
		 * (`WATCHER_KINDS`: its settings, what its board drew, its frame rate), kept
		 * under the watcher seat so what a spectator saw is read the same way; nothing
		 * is relayed to anyone.
		 */
		let clientWindow = 0;
		let clientSent = 0;
		socket.on(CLIENT_EVENT, (raw: unknown) => {
			const parsed = ClientEventSchema.safeParse(raw);
			if (!parsed.success) {
				log({ evt: 'client-malformed', participantId, ...malformedFacts(raw, parsed.error.issues) });
				return;
			}
			const match = matches.get(parsed.data.matchId);
			const seat = match === undefined ? undefined : joined.get(match.id);
			if (match === undefined || seat === undefined) return;
			const watcherSays = seat === WATCHER_SEAT && WATCHER_KINDS.has(parsed.data.kind);
			if (parsed.data.kind !== 'connection' && !watcherSays && !isController(match.id, seat, socket.id)) return;
			const now = Math.floor(Date.now() / 1000);
			if (now !== clientWindow) {
				clientWindow = now;
				clientSent = 0;
			}
			clientSent += 1;
			if (clientSent > CLIENT_EVENT_MAX_PER_SECOND) return;
			const line = { evt: 'client', matchId: match.id, seat, participantId, kind: parsed.data.kind, ...parsed.data.data };
			log(line);
			// The frame rate, rolled up into the 5-minute `frames` event (`@hadoku/game-server/frames`).
			frames.note(line);
		});

		socket.on('disconnect', (reason: string) => {
			const left = (online.get(participantId) ?? 1) - 1;
			if (left <= 0) online.delete(participantId);
			else online.set(participantId, left);
			for (const [matchId, seat] of joined) {
				// Before the match lookup: a socket must let go of the seat even
				// when its match is gone, or a stale id would hold the control.
				const key = seatKey(matchId, seat);
				const wasController = connected.get(key) === socket.id;
				tabOf.delete(socket.id);
				if (wasController) connected.delete(key);
				const match = matches.get(matchId);
				if (match === undefined) continue;
				const room = roomFor(match);
				leaveRoom<PlayApp, PlayClient>(room, socket.id);
				const stillHere = [...room.clients.values()].some((c) => c.app.seat === seat);
				// The seat's hand on a stack item goes with the socket that held it: let go where it last put it.
				if (wasController) letGo(match, seat);
				log({ evt: 'left', matchId, seat, participantId, reason, stillHere });
				// A watcher holds nothing: no seat to mark gone.
				if (seat === WATCHER_SEAT) continue;
				if (!stillHere) match.seatDisconnected(seat);
			}
		});
	});

	/* ── Matches an earlier server left running (Wave 22 §E) ────────── */
	//
	// Inside `attachPlay` rather than in `index.ts`, because a resumed match must be in the
	// registry AND have its room before a client can ask for it — which is the ordering
	// `create` above keeps. The host finds them asynchronously (a JVM may run on another
	// machine), so a join and every `/play` route wait for `adopted`, and so does anything the
	// caller judges gone by the registry; the server itself listens without waiting for it.
	// The host offers each orphan once; anything not taken here it stops on its own deadline,
	// so an `attach` that throws costs one match, not a leaked JVM.
	const adopted = (host?.orphans?.() ?? Promise.resolve([])).then((records) => {
		for (const record of records) {
			try {
				const match = matches.adopt(record);
				if (match === null) {
					log({ evt: 'match-not-adopted', matchId: record.matchId, reason: 'the host cannot re-attach' });
					continue;
				}
				roomFor(match);
				log({
					evt: 'match-adopted',
					matchId: match.id,
					hostId: record.hostId,
					status: match.status,
					orphanedAt: record.orphanedAt ?? null,
					seats: match.seats.map((s) => ({ seat: s.seat, claimed: s.owner !== null, playerId: s.playerId })),
				});
			} catch (err) {
				log({ evt: 'match-adopt-failed', matchId: record.matchId, error: (err as Error).message });
			}
		}
	}).catch((err: unknown) => {
		log({ evt: 'orphans-failed', error: (err as Error).message });
	});
	let adoptedYet = false;
	void adopted.then(() => (adoptedYet = true));

	return {
		matches,
		start,
		adopted,
		close(): void {
			closed = true;
			matches.stopAll();
			host?.close?.();
		},
		shutdown(reason: string): { handed: string[]; ended: string[]; reaped: ReapResult } {
			draining = reason;
			// Every match that holds a JVM is in one list or the other — a finished one
			// (`over`, inside `overGraceMs`) included. Before 2026-10-17 a finished match
			// was in neither, and its JVM outlived the server with no `orphanedAt` (lane
			// S's leak); then it was ended, and its players' result screens turned into
			// "no longer running" on the deploy. Now it is handed over like a running one.
			const { handed, ending: ended } = matches.handOver();
			for (const match of ended) match.serverStopping(reason);
			for (const match of ended) match.stop();
			// An idle JVM holds no game, so it is stopped either way.
			host?.close?.();
			// And then the last word, because asking is measurably not enough: a real
			// match's JVM takes ~9.3 s to honour `{"t":"stop"}` and this process has
			// about a millisecond left. See `host.ts`, "Going down".
			const reaped = host?.reapOnExit?.() ?? { killed: [], kept: [], left: [] };
			return { handed: handed.map((m) => m.id), ended: ended.map((m) => m.id), reaped };
		},
	};
}

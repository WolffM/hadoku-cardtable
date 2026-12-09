/**
 * Mounting a Forge match on the running server: game-server's match socket
 * (`@hadoku/game-server/play/match-socket`) carries join and resync, watchers,
 * the driving socket per seat, emit, disconnect, the take-back asks, the start
 * route, adoption and the hand-over. This file is the Forge layer on it: the
 * start body and its seat names, the stop-policy hatch, the deck and probe
 * routes, every `forge:*` preference, presence, placement, arrangement and
 * offered echoes, client telemetry, and what a fresh page is sent after its
 * snapshot. `attachPlay` is the only export `src/index.ts` needs.
 *
 * The gate is cardtable's `gateSocketIo`, the same one the draft socket uses,
 * installed again by the match socket rather than relied on from whichever
 * socket attached first.
 */

import type { Request, Router } from 'express';
import type { Server as SocketIOServer } from 'socket.io';
import type { RateLimitConfig } from '@wolffm/rooms-server';
import {
	ART_EVENT, ARRANGEMENT_EVENT, ARRANGEMENT_MAX_PER_SECOND, ArrangementSchema, CLIENT_EVENT, CLIENT_EVENT_MAX_PER_SECOND,
	ClientEventSchema, type ClientEvent, type ClientEnvelope, DECK_COLORS_EVENT, OFFERED_EVENT, OFFERED_MAX_PER_SECOND,
	type OfferedEcho, OfferedSchema, PLACED_EVENT, type PlacedEcho, PlacedSchema, PLACEMENT_EVENT, type PlacementEcho,
	PRESENCE_EVENT, PRESENCE_MAX_PER_SECOND, PresenceSchema, type PresenceMessage, type RelayedEvent, fullControlFrame,
	MATCH_EVENTS, StartMatchBodySchema, parseAutoYield, parseClientEnvelope, parseFullControl, parseMatchRequest,
	type MatchWireParse, parsePhaseStop, parseRestartTurn, parseStopPreference, phaseStopFrame, parseTriggerDecision,
	type MatchError, type MatchSeats, type ServerEnvelope, type Look,
} from '@hadoku/shared';
import type { ParticipantId } from '@wolffm/rooms-protocol';

import { CONFIG } from '@hadoku/game-server/config';
import { MAGIC_CONFIG } from '../config.js';
import { gateSocketIo } from '@hadoku/game-server/gate';
import type { KeyBook } from '@hadoku/game-server/stats/keys';
import { LIBRARY_CARD_COSTS } from '@hadoku/deck/library';
import { artOf } from './art.js';
import type { ArtCatalog } from './art-ids.js';
import { deckListOf, seatDeckColors, type DeckCosts } from './deck-colors.js';
import { namedStopPolicy, STOP_POLICY_NAMES, withEndStepStop, type StopPolicy } from './auto.js';
import type { MatchHostFactory, ReapResult } from '@hadoku/game-server/play/match-host';
import type { BridgeCommand, BridgeLine } from './bridge-protocol.js';
import { COLD_STARTS, queueColdStarts } from '@hadoku/game-server/play/start-queue';
import type { ForgeMatchSpec } from './forge-spec.js';
import { WATCHER_SEAT } from './match/forge-session.js';
import { createMatchRegistry, type Match, type MatchRegistry, type MatchSpecWithIdentity, type SeatSpecWithIdentity } from './match.js';
import { matchKeyedMaps } from '@hadoku/game-server/play/per-match';
import { attachMatchSocket, WATCHER, type MatchConnection, type MatchSocketContext, type Read } from '@hadoku/game-server/play/match-socket';
import type { EndedMatch, ResumeFrom } from './match/registry.js';
import type { SpellCopy } from './spell-copiers.js';
import { frames } from '@hadoku/game-server/frames';
import { malformedFacts } from '@hadoku/service-kernel/relays';
import { httpCaller, readBody } from '@hadoku/game-server/http/request';
import { refuse } from '@hadoku/game-server/http/room-core';
import { jsonLogger } from '@hadoku/service-kernel/log';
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
	/** This server's build (`recorder.ts`'s `serverVersion`), told to every socket on connect: a page whose bundle is older reloads. */
	build?: string;
	/** How long a diagnostic probe waits for its answer. Default 10 minutes. */
	probeTimeoutMs?: number;
	/** How long a finished match keeps its JVM. Default 10 minutes. */
	overGraceMs?: number;
	/** How long `POST /play/matches` waits for Forge to open the game. Default 60 s. */
	startTimeoutMs?: number;
	/** Match JVMs booting at once; the rest wait their turn (`start-queue.ts`). Default `COLD_STARTS`. */
	coldStarts?: number;
	/** How long a join waits for a starting match. Default 8 s: under the client's 10 s ack timeout. */
	joinWaitMs?: number;
	/** Matches and bot games played at once (`MatchRegistry.full`). Default `MAX_CONCURRENT_MATCHES`; `host.ts`'s "The ceiling" says why. */
	maxMatches?: number;
	/** Overrides `MATCH_START_RATE_LIMIT`; `null` is none (`perCallerLimit`). */
	startRateLimit?: RateLimitConfig | null;
	/** Overrides `RESTART_RATE_LIMIT`; `null` is none. */
	restartRateLimit?: RateLimitConfig | null;
	/** {@link UNDO_RATE_LIMIT} unless given; `null` is no limit. */
	undoRateLimit?: RateLimitConfig | null;
	/** How long a seat with no connection keeps its open asks. Default 30 s: a refresh closes the old socket before the new page joins. */
	disconnectGraceMs?: number;
	/** The probe and seat-state diagnostic routes exist. The second returns a seat's hand, so this is never on in production. */
	probe?: boolean;
	/**
	 * Per-handshake identity on a bare local server, where every browser is the same participant.
	 * Granted only with `CARDTABLE_INSECURE_NO_EDGE_AUTH=1` and no `EDGE_AUTH_SECRET`, checked here
	 * against `CONFIG` and not only the caller's flag: with a real edge it would be identity by assertion.
	 */
	devIdentity?: boolean;
	/** How long a match with no seat here waits for one before it is stopped. Default {@link DEFAULT_REJOIN_GRACE_MS}. */
	rejoinGraceMs?: number;
	/** The stats key book: a match socket that reconnects after a restart still names its player by key, though its tab makes no api request. */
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
	/** Every envelope the registry sends, before it is filtered: the recorder keeps the watcher channel's (`seat === WATCHER_SEAT`). */
	onEnvelope?(matchId: string, seat: number, envelope: ServerEnvelope): void;
	/** The active seat's presence, after it is relayed: the recorder keeps it so a replay draws that seat's cursor. */
	onPresence?(matchId: string, seat: number, playerId: number, presence: PresenceMessage): void;
	/** Every table message relayed seat to seat rather than through Forge, as its echo: a replay lays the table out as it was. */
	onRelay?(matchId: string, event: RelayedEvent, echo: unknown): void;
	/** `GET /play/hosts`: where matches run, each host's eligibility and health (`placement/`). Absent: this machine only. */
	hosts?(): unknown;
	/** One live tab per player per room (`../room/session.ts`): a seat's join joins its tab's claim on the match's room. */
	sessions?: { handle: Pick<SessionHandle, 'attach'>; room(matchId: string): string };
}

/** {@link PlayHandle.start}'s answer: the match Forge opened, or why there is none, as an HTTP status and words. */
export type StartOutcome = { ok: true; match: Match } | { ok: false; status: number; error: string; matchId?: string };

export interface PlayHandle {
	matches: MatchRegistry;
	/** Start a match the way `POST /play/matches` does (`MatchSocketHandle.start`); `artPinSeats`: who each seat is, for its player's art pins. */
	start(req: Request, spec: ForgeMatchSpec, startedFor: readonly ParticipantId[], from?: ResumeFrom, artPinSeats?: readonly ArtPinSeat[]): Promise<StartOutcome>;
	/** Settles once every match an earlier server left running is adopted or refused: judge a match gone by the registry only after it. */
	adopted: Promise<void>;
	/** Stop every match, and release the host's idle JVMs. */
	close(): void;
	/** SIGTERM: hand every live match to the next process. `reaped` is the JVMs this process killed on the way out (`host.ts`, "Going down"). */
	shutdown(reason: string): { handed: string[]; ended: string[]; reaped: ReapResult };
}

/** Why a join or resync was refused: `match-gone` carries `outcome` and `message`, everything else the bare `{ error }`. */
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

/**
 * The match's seats as `caller` may see them. A seat's deck is hidden information until the game
 * is over, so no one learns what deck the other seat picked: its name goes to the seat's own holder,
 * and to everyone once the match is no longer being played.
 */
function seatsSeenBy(match: Pick<Match | EndedMatch, 'status' | 'seats'>, caller: ParticipantId): { seat: number; kind: 'ai' | 'human'; deck: string | null }[] {
	const playing = match.status === 'starting' || match.status === 'running';
	return match.seats.map((s) => ({ seat: s.seat, kind: s.ai ? 'ai' : 'human', deck: !playing || s.owner === caller ? s.deck : null }));
}

/**
 * {@link PlayDeps.rejoinGraceMs}'s default: 5 minutes after the last seat's own departure grace ran
 * out. Long enough to come back from a browser crash, a laptop lid or a network change; short enough
 * that a match both players walked away from does not hold a slot and a JVM past a coffee break.
 */
const DEFAULT_REJOIN_GRACE_MS = 5 * 60_000;

/** The longest seat name Forge is shown. */
const SEAT_NAME_MAX = 24;

/** What a watcher's window tells the match's log (`games/magic/ui/src/play/live/LiveBoard.tsx`'s `tells`). */
const WATCHER_KINDS: ReadonlySet<string> = new Set(['info', 'effect', 'perf']);

type Issues = readonly { path: readonly PropertyKey[]; message: string }[];

/** A `@hadoku/shared` parser's read: a refusal logs its first three `{ path, message }` errors as they are. */
function byParser<T>(parse: (raw: unknown) => MatchWireParse<T>): (raw: unknown) => Read<T> {
	return (raw) => {
		const parsed = parse(raw);
		return parsed.ok ? parsed : { ok: false, facts: { errors: parsed.errors.slice(0, 3) } };
	};
}

/** A schema's read: a refusal logs its first three issues' messages, or what `facts` makes of them. */
function bySchema<T>(
	schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false; error: { issues: Issues } } },
	facts = (_raw: unknown, issues: Issues): Record<string, unknown> => ({ errors: issues.slice(0, 3).map((i) => i.message) }),
): (raw: unknown) => Read<T> {
	return (raw) => {
		const parsed = schema.safeParse(raw);
		return parsed.success ? { ok: true, value: parsed.data } : { ok: false, facts: facts(raw, parsed.error.issues) };
	};
}

/** How many entries each map of last-sent echoes holds: past it, the oldest goes. */
const ARRANGEMENTS_KEPT = 512;

/** `value` becomes `key`'s entry, as the newest; the oldest goes once {@link ARRANGEMENTS_KEPT} are held. */
function keepLast<K, V>(map: Map<K, V>, key: K, value: V): void {
	map.delete(key);
	map.set(key, value);
	if (map.size > ARRANGEMENTS_KEPT) map.delete(map.keys().next().value as K);
}

/** A per-socket counter: true while this wall-clock second's sends are still within `max`. */
function perSecond(max: number): () => boolean {
	let window = 0;
	let sent = 0;
	return () => {
		const now = Math.floor(Date.now() / 1000);
		if (now !== window) {
			window = now;
			sent = 0;
		}
		sent += 1;
		return sent <= max;
	};
}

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
 * `POST /play/matches` body (`StartMatchBodySchema`). `format` is the room's format id, which a
 * card-name ask is narrowed to; `handSmoothing` the room's setting; `chooser` the seat Forge asks to
 * choose play or draw (`ForgeMatchSpec.chooser`), absent for Forge's own toss.
 *
 * `names` is what Forge shows for each seat, in seat order ({@link sanitizeSeatName}): it IS the
 * Forge player's name, and absent the seat is `Seat N`. `avatars` is a probe-only hatch for a match
 * no room started (a scenario filmed for a trailer); a room's own avatar still wins over it.
 *
 * `scenario` is a Forge puzzle file's `[state]` section (`human…` keys for seat 0, `ai…` for seat 1),
 * carried onto {@link ForgeMatchSpec.scenario}. The probe flag that gates it is the server's, checked
 * in `attachPlay` before a match is created.
 */
export function parseStartBody(body: unknown): { ok: true; spec: ForgeMatchSpec } | { ok: false; error: string } {
	const parsed = readBody(StartMatchBodySchema, body);
	if (!parsed.ok) return parsed;
	const { opponent, decks, scenario, format, handSmoothing, chooser, startingLife, clockMs, clockStart, avatars } = parsed.value;
	const names = parsed.value.names === undefined ? [undefined, undefined] : uniqueSeatNames([sanitizeSeatName(parsed.value.names[0]), sanitizeSeatName(parsed.value.names[1])]);
	// `CARDTABLE_PLAY_SEED` fixes Forge's shuffles, the coin toss and the precon pick (`MatchSpec.seed`),
	// so a match started through the product path can be the same game every run (`e2e/play.spec.ts`
	// hunts for a castable spell, and an unseeded hand of lands fails it on the shuffle). It is read off
	// THIS server's environment, the process that starts the match. Unset in production.
	const seed = MAGIC_CONFIG.playSeed;
	// `MatchSpecWithIdentity`, so `displayName` passes the excess-property check a literal typed as
	// `ForgeMatchSpec` would fail; it satisfies `ForgeMatchSpec` structurally (`SeatSpecWithIdentity`).
	const spec: MatchSpecWithIdentity = {
		seats: [
			// Forge shows these names to both seats.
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

/** The variable naming the {@link StopPolicy} a new match's seats start on: a test hatch like `CARDTABLE_PLAY_SEED`, unset in production. */
export const STOP_POLICY_ENV = 'CARDTABLE_PLAY_STOP_POLICY';

/**
 * What `CARDTABLE_PLAY_STOP_POLICY` selects, or null when the hatch is shut. Without it no spec or
 * screenshot could catch a mana payment: the default policy presses Forge's own Auto at once.
 *
 *  - **unset or empty** → `null`: production. Seats start on `DEFAULT_STOP_POLICY`.
 *  - **a known name** → that policy (`strictPayment`: a payment is the player's to click).
 *  - **an unknown name** → `{ name, policy: null }`, so `attachPlay` LOGS the typo rather than
 *    silently play the whole match under the default.
 *
 * `everyPriority` and `fullControl` do not resolve here: full control is the seat's own over the
 * wire, and the suites that pin `EVERY_PRIORITY_POLICY` import it directly.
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
	const deckCosts: DeckCosts = deps.deckCosts ?? (() => LIBRARY_CARD_COSTS);
	const devIdentity = deps.devIdentity === true && CONFIG.allowUnverifiedEdge && CONFIG.edgeAuthSecret === '';
	if (deps.devIdentity === true && !devIdentity) {
		log({ evt: 'dev-identity-refused', reason: 'the insecure edge hatch is not open' });
	}

	// The stop-policy hatch, read once at attach and logged either way, because a silent one is worth
	// nothing: a run under a policy nobody asked for looks identical to a run under the one they did.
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

	/**
	 * What is kept per match for its joiners, let go of with the match. A restore starts a new epoch,
	 * its cards numbered afresh, so what was kept goes with the old one.
	 *
	 * - `arrangements`: the last arrangement each seat sent (`@hadoku/shared`'s `arrangement.ts`), by
	 *   seat, replayed to a socket as it joins so a reload or a late seat draws the other side as it stands;
	 * - `placements`: the last placement per played card (`placement.ts`), by card;
	 * - `placed`: the last move per placed spell (`placed.ts`), by stack item;
	 * - `grips`: who holds each stack item now, oldest grab first, with where each last put it. The
	 *   server is the one record of a shared drag, so both screens settle on what it says, and a seat
	 *   whose socket goes lets go here ({@link letGo});
	 * - `offered`: each seat's last `forge:offered`, by seat.
	 *
	 * Each echo map is bounded: the oldest entry goes once `ARRANGEMENTS_KEPT` are held.
	 */
	const perMatch = matchKeyedMaps(() => ({
		epoch: null as string | null,
		arrangements: new Map<number, Record<string, unknown>>(),
		placements: new Map<number, PlacementEcho>(),
		placed: new Map<number, PlacedEcho>(),
		grips: new Map<number, { seat: number; at: PlacedEcho['at'] }[]>(),
		offered: new Map<number, OfferedEcho>(),
	}));
	/** Each match's epoch as its last envelope carried it: a new one empties what was kept for its joiners. */
	const enterEpoch = (matchId: string, epoch: string): void => {
		const held = perMatch.of(matchId).epoch;
		if (held !== null && held !== epoch) perMatch.reset(matchId);
		perMatch.of(matchId).epoch = epoch;
	};

	/** `seat` lets go of every stack item it holds, each where it last put it, and the match's other sockets are told. */
	const letGo = (match: Match, seat: number, ctx: MatchSocketContext<Match>): void => {
		const { grips, placed } = perMatch.of(match.id);
		for (const [spell, held] of grips) {
			const mine = held.find((g) => g.seat === seat);
			if (mine === undefined) continue;
			const rest = held.filter((g) => g !== mine);
			if (rest.length > 0) grips.set(spell, rest);
			else grips.delete(spell);
			const echo: PlacedEcho = { matchId: match.id, type: 'placed', spell, at: mine.at, grip: 'drop', seat, holders: rest.map((g) => g.seat) };
			placed.delete(spell);
			placed.set(spell, echo);
			ctx.toMatch(match, PLACED_EVENT, echo);
			deps.onRelay?.(match.id, PLACED_EVENT, echo);
		}
	};

	/** A start's art pins, read off local disk while the JVM boots; never awaited (`art-pins.ts`). */
	const pinArt =
		(seats: readonly ArtPinSeat[]) =>
		(match: Match): void => {
			if (deps.catalog != null) void pinArtAtStart(match.id, match.spec as ForgeMatchSpec, seats, { read: artRulesOf(magicUserStore()), catalog: deps.catalog, log });
		};

	const attach = host?.attach;
	const socket = attachMatchSocket<Match, ForgeMatchSpec, ResumeFrom, ClientEnvelope, EndedMatch, MatchRegistry>(io, api, {
		minTier: deps.minTier,
		gate: { gateSocketIo },
		log,
		devIdentity,
		...(deps.build === undefined ? {} : { build: deps.build }),
		...(deps.keys === undefined ? {} : { keys: deps.keys }),
		...(deps.sessions === undefined ? {} : { sessions: deps.sessions }),
		joinWaitMs: deps.joinWaitMs ?? 8000,
		startTimeoutMs: deps.startTimeoutMs ?? 60_000,
		startRateLimit: deps.startRateLimit === undefined ? MATCH_START_RATE_LIMIT : deps.startRateLimit,
		restartRateLimit: deps.restartRateLimit === undefined ? RESTART_RATE_LIMIT : deps.restartRateLimit,
		undoRateLimit: deps.undoRateLimit === undefined ? UNDO_RATE_LIMIT : deps.undoRateLimit,
		...(host === null ? { cannotStart: 'Forge is not configured on this server (CARDTABLE_FORGE_JAR / CARDTABLE_FORGE_RES)' } : {}),
		...(deps.hosts === undefined ? {} : { hosts: deps.hosts }),
		...(deps.onFreed === undefined ? {} : { onFreed: deps.onFreed }),
		orphans: () => host?.orphans?.() ?? Promise.resolve([]),
		closeHost: () => host?.close?.(),
		reapOnExit: () => host?.reapOnExit?.() ?? { killed: [], kept: [], left: [] },
		game: {
			events: MATCH_EVENTS,
			readRequest: (raw) => {
				const request = parseMatchRequest(raw);
				return request.ok ? request : { ok: false, error: `malformed: ${request.errors[0]?.path ?? '$'} ${request.errors[0]?.message ?? ''}` };
			},
			parseStart: parseStartBody,
			admitStart: (spec, _req, res) => {
				// A scenario is a test facility, honoured only behind `CARDTABLE_PLAY_PROBE=1`
				// (`deps.probe`). A request carrying one without the flag is refused, not ignored: a test
				// that thinks its scripted position applied would otherwise misread an ordinary game.
				//
				// The one exception is a board-state testing room's own scenario, carried by
				// `http/table-start.ts`'s `startFromRoom` on `res.locals`, this process's own scratch space
				// that no client body can set. That room is admin-only, so this is the one production
				// path for a scenario, not a second probe hatch.
				if (spec.scenario !== undefined && deps.probe !== true && res.locals.trustedScenario !== true) return { ok: false, error: 'scenario-needs-probe' };
				if (spec.seats.some((s) => (s as SeatSpecWithIdentity).avatarId !== undefined) && deps.probe !== true) return { ok: false, error: 'avatars-needs-probe' };
				// A room start's seats, for their art pins (`startFromRoom`): from `res.locals`, never the
				// body, so no client sends pins of its own or lifts a tournament's lock.
				const artPinSeats: unknown = res.locals.artPinSeats;
				return {
					ok: true,
					// A board room's own board opens on the board itself: no coin toss, no mulligan (`ForgeMatchSpec.skipOpening`).
					spec: res.locals.trustedScenario === true ? { ...spec, skipOpening: true } : spec,
					...(Array.isArray(artPinSeats) ? { created: pinArt(artPinSeats as ArtPinSeat[]) } : {}),
				};
			},
			startFacts: (spec, from) => ({ opponent: spec.seats[1].ai ? 'ai' : 'human', ...(from === undefined ? {} : { resumedAt: from.snapshot.turn }) }),
			snapshot: (match, seat) => match.session.snapshot(seat),
			watcherSnapshot: (match) => match.session.watcherSnapshot(),
			readInput: byParser(parseClientEnvelope),
			inputFacts: {
				// What was dropped: a reconnect's new socket sending ahead of its join loses it.
				notJoined: ({ frame }) => ({ kind: frame.kind, ...('method' in frame ? { method: frame.method } : {}), ...('callId' in frame ? { callId: frame.callId } : {}) }),
				refused: ({ frame }) => ({ kind: frame.kind }),
			},
			fromClient: (match, seat, { frame, input, placement }, { participantId, ctx }) => {
				const outcome = match.session.fromClient(seat, frame, input);
				if (!outcome.ok) {
					log({ evt: 'c2s-refused', participantId, matchId: match.id, seat, error: outcome.error, kind: frame.kind });
					return;
				}
				// The placement rides on the act that plays the card and goes to EVERY socket of the match
				// now, before any Forge frame about the card can (`@hadoku/shared`'s `placement.ts`).
				if (placement !== undefined && frame.kind === 'act' && frame.method === 'selectCard') {
					const echo: PlacementEcho = { ...placement, matchId: match.id, seat, card: frame.card.id };
					keepLast(perMatch.of(match.id).placements, frame.card.id, echo);
					ctx.toMatch(match, PLACEMENT_EVENT, echo);
					deps.onRelay?.(match.id, PLACEMENT_EVENT, echo);
					log({ evt: 'placement', matchId: match.id, seat, card: frame.card.id, slot: placement.slot, target: placement.target.kind });
				}
			},
			readTakeBack: byParser(parseRestartTurn),
			seatsSeenBy,
			goneWords: (failure) => (failure === undefined ? MATCH_GONE_WORDS : endedWords(failure)),
		},
		registry: (ctx) =>
			createMatchRegistry({
				host: (id, spec, events) => {
					if (host === null) throw new Error('no Forge host is configured');
					return host(id, spec, events);
				},
				...(attach === undefined ? {} : { attach: (record, events) => attach(record, events) }),
				...(startingStopPolicy === null ? {} : { stopPolicy: startingStopPolicy }),
				...(deps.maxMatches === undefined ? {} : { maxMatches: deps.maxMatches }),
				rejoinGraceMs: deps.rejoinGraceMs ?? DEFAULT_REJOIN_GRACE_MS,
				ownerOnline: ctx.online,
				log,
				overGraceMs: deps.overGraceMs ?? 10 * 60_000,
				disconnectGraceMs: deps.disconnectGraceMs ?? 30_000,
				...(deps.onGameOver === undefined ? {} : { onGameOver: deps.onGameOver }),
				...(deps.onAbandoned === undefined ? {} : { abandoned: deps.onAbandoned }),
				freed: (match) => {
					perMatch.forget(match.id);
					ctx.freed(match);
				},
				...(deps.liveChanged === undefined ? {} : { liveChanged: deps.liveChanged }),
				...(deps.catalog === undefined ? {} : { catalog: deps.catalog }),
				...(deps.formatNames === undefined ? {} : { formatNames: deps.formatNames }),
				...(deps.spellCopiers === undefined ? {} : { spellCopiers: deps.spellCopiers }),
				...(deps.seatAvatar === undefined ? {} : { seatAvatar: deps.seatAvatar }),
				...(deps.seatLook === undefined ? {} : { seatLook: deps.seatLook }),
				// A seat's avatar changed mid-match: every socket of the match, both seats and watchers, gets
				// the new roster on the event a join already carries, so the board and the chat agree again.
				seatsChanged: (match, seats) => ctx.toMatch(match, MATCH_EVENTS.seats, { matchId: match.id, seats }),
				// A seat's stop is its own: only the sockets bound to that seat hear it.
				phaseStopChanged: (match, seat, phase) => ctx.toSeat(match, seat, MATCH_EVENTS.phaseStop, phaseStopFrame(match.id, phase)),
				// Where a restart stands is the table's: both seats and every watcher hear it.
				restartChanged: (match, state) => ctx.toMatch(match, MATCH_EVENTS.restartState, state),
				emit: (match, seat, envelope) => {
					enterEpoch(match.id, envelope.cursor.epoch);
					deps.onEnvelope?.(match.id, seat, envelope);
					ctx.toSeat(match, seat === WATCHER_SEAT ? WATCHER : seat, MATCH_EVENTS.serverToClient, envelope);
				},
			}),
		hooks: {
			connection: (conn) => forgeEvents(conn),
			// What was kept for a joiner: the other seats' arrangements and offers, and every placement.
			onJoined: (match, seat, { socket }) => {
				const kept = perMatch.of(match.id);
				for (const [s, held] of kept.arrangements) if (s !== seat) socket.emit(ARRANGEMENT_EVENT, held);
				for (const held of kept.placements.values()) socket.emit(PLACEMENT_EVENT, held);
				for (const held of kept.placed.values()) socket.emit(PLACED_EVENT, held);
				for (const [s, held] of kept.offered) if (s !== seat) socket.emit(OFFERED_EVENT, held);
			},
			afterSnapshot: (match, seat, { socket }) => {
				const seats = (): MatchSeats => ({ matchId: match.id, seats: match.session.seatIdentities() });
				// Every card either seat could show, so this browser decodes the art before any of it is drawn (`@hadoku/shared`'s `art.ts`).
				const art = () => ({ matchId: match.id, ids: artOf(match.spec as ForgeMatchSpec, match.session.art) });
				// A watcher's snapshot names the seat it is oriented as, not one it holds: nothing of that
				// seat's (its asks, its full control, its stop, its trigger answers) is sent, only what the
				// whole table is told.
				if (seat === WATCHER) {
					socket.emit(MATCH_EVENTS.seats, seats());
					socket.emit(ART_EVENT, art());
					socket.emit(DECK_COLORS_EVENT, { matchId: match.id, colors: null });
					return;
				}
				match.session.resendAfterSnapshot(seat);
				// What a fresh page needs that the snapshot does not carry, on their own events to THIS
				// socket, sent on every join and every resync: `MatchSnapshotSchema` is `.strict()` and
				// shared with the client, and each of these is the server's to settle. Full control and the
				// stop always, `on: false` too, so a client that has one on and a server that does not is
				// corrected; where a restart stands, as an open ask outlives a refresh; the seat's
				// remembered trigger answers; every seat's identity (an avatar is not hidden information).
				socket.emit(MATCH_EVENTS.fullControl, fullControlFrame(match.id, match.session.fullControl(seat)));
				socket.emit(MATCH_EVENTS.phaseStop, phaseStopFrame(match.id, match.session.phaseStop(seat)));
				socket.emit(MATCH_EVENTS.restartState, match.restartState());
				socket.emit(MATCH_EVENTS.triggerDecisions, { matchId: match.id, decisions: match.session.triggerDecisions(seat) });
				socket.emit(MATCH_EVENTS.seats, seats());
				socket.emit(ART_EVENT, art());
				// This seat's deck colours, before its role, for the match's music (`@hadoku/shared`'s `deck-colors.ts`).
				socket.emit(DECK_COLORS_EVENT, { matchId: match.id, colors: seatDeckColors(match.spec as ForgeMatchSpec, seat, deckCosts) });
			},
			// The seat's hand on a stack item goes with the socket that held it: let go where it last put it.
			onReleased: letGo,
			routes: (router, matches) => {
				/*
				 * The caller's own deck list. Only the seat the caller holds: the other seat's list is hidden
				 * information, so a watcher, the other player and anyone else get the same 404 as a match
				 * that does not exist. Names and counts, as the room's deck peek draws them, each with its
				 * cost from the same `deckCosts(match.spec.format)` map this match's music folds off, so a
				 * drafted-cube deck's cards answer with their real cost. A name the map has nothing for (a
				 * land) carries `''`.
				 */
				router.get('/matches/:id/deck', (req, res) => {
					const match = matches.find(String(req.params.id));
					const seat = match?.seatOf(httpCaller(req)) ?? null;
					const spec = match?.spec as ForgeMatchSpec | undefined;
					const deck = seat === null ? null : (spec?.seats[seat]?.deck ?? null);
					if (deck === null) return refuse(res, 404, 'no deck of yours in that match');
					res.json(deckListOf(deck, deckCosts(spec?.format)));
				});

				if (deps.probe !== true) return;
				router.post('/matches/:id/probe', async (req, res) => {
					const match = matches.get(String(req.params.id));
					const body = (req.body ?? {}) as { seat?: unknown; message?: unknown };
					if (match === undefined || match.status !== 'running') return refuse(res, 404, 'no running match with that id');
					const seat = body.seat;
					if (typeof seat !== 'number' || match.seats[seat] === undefined || match.seats[seat]?.ai === true) return refuse(res, 400, 'seat is a human seat index');
					const message = typeof body.message === 'string' && body.message !== '' ? body.message : 'Probe: answer me';
					res.json(await match.session.probe(seat, message, deps.probeTimeoutMs ?? 10 * 60_000));
				});

				// The seat's state as the server holds it, to diff against a browser's.
				// It is that seat's hand: dev only, like everything behind this flag.
				router.get('/matches/:id/seats/:seat/state', (req, res) => {
					const match = matches.get(String(req.params.id));
					if (match === undefined) return refuse(res, 404, 'no such match');
					const result = match.session.seatState(Number(req.params.seat));
					res.status('error' in result ? 404 : 200).json(result);
				});
			},
		},
	});

	/** Each connection's Forge events: a seat's own preferences, and what is relayed seat to seat. */
	function forgeEvents({ socket, participantId, ctx, onSeated }: MatchConnection<Match>): void {
		// The full-control escape hatch: a preference of the person in the seat. It carries nothing
		// about the game, and a seat may only set its own (the seat is the one `claim` bound, never a payload's).
		onSeated(MATCH_EVENTS.fullControl, byParser(parseFullControl), { name: 'full-control', input: 'full-control' }, (match, seat, { on }) => {
			const outcome = match.session.setFullControl(seat, on);
			if (!outcome.ok) log({ evt: 'full-control-refused', participantId, matchId: match.id, seat, error: outcome.error });
		});

		// The opponent's-turn yield toggle, the same shape.
		onSeated(MATCH_EVENTS.autoYield, byParser(parseAutoYield), { name: 'auto-yield', input: 'auto-yield' }, (match, seat, { on }) => {
			const outcome = match.session.setAutoYield(seat, on);
			if (!outcome.ok) log({ evt: 'auto-yield-refused', participantId, matchId: match.id, seat, error: outcome.error });
		});

		// The seat's one-shot stop at a phase, the same shape.
		onSeated(MATCH_EVENTS.phaseStop, byParser(parsePhaseStop), { name: 'phase-stop', input: 'phase-stop' }, (match, seat, { phase }) => {
			const outcome = match.session.setPhaseStop(seat, phase);
			if (!outcome.ok) log({ evt: 'phase-stop-refused', participantId, matchId: match.id, seat, error: outcome.error });
		});

		// An optional trigger's remembered answer, the same shape. The list goes back to this socket,
		// so its settings draw what Forge holds.
		onSeated(MATCH_EVENTS.triggerDecision, byParser(parseTriggerDecision), { name: 'trigger-decision', input: 'trigger-decision' }, (match, seat, { key, decision }) => {
			const outcome = match.session.setTriggerDecision(seat, key, decision);
			if (!outcome.ok) log({ evt: 'trigger-decision-refused', participantId, matchId: match.id, seat, error: outcome.error });
			socket.emit(MATCH_EVENTS.triggerDecisions, { matchId: match.id, decisions: match.session.triggerDecisions(seat) });
		});

		// The settings' End step checkbox, moved through the seat's `StopPolicy` rather than a second
		// mechanism. It toggles `END_OF_TURN` on the CURRENT policy (`withEndStepStop`), so any other
		// preference already on the seat (a name from `CARDTABLE_PLAY_STOP_POLICY`) survives.
		onSeated(MATCH_EVENTS.stopPreference, byParser(parseStopPreference), { name: 'stop-preference', input: 'stop-preference' }, (match, seat, value) => {
			const current = match.session.stopPolicy(seat);
			const next = withEndStepStop(current, value.stopAtEndStep, value.alwaysAtEndStep === true);
			if (next === current) return;
			const outcome = match.session.setStopPolicy(seat, next);
			if (!outcome.ok) log({ evt: 'stop-preference-refused', participantId, matchId: match.id, seat, error: outcome.error });
		});

		/*
		 * Presence: the seat's pointer and what its hands are doing, relayed to the match's other
		 * sockets as they are. Forge never sees it and nothing is kept. The schema
		 * (`@hadoku/shared`'s `presence.ts`) carries no card, so there is nothing to redact. Only a
		 * joined driver's is relayed (a watcher's pointer belongs to nobody), and a socket sending past
		 * `PRESENCE_MAX_PER_SECOND` is dropped for that second: a client bug, owed nothing.
		 */
		const presenceAllowed = perSecond(PRESENCE_MAX_PER_SECOND);
		onSeated(PRESENCE_EVENT, bySchema(PresenceSchema), { name: 'presence' }, (match, seat, value) => {
			if (!presenceAllowed()) return;
			socket.to(ctx.roomOf(match)).emit(PRESENCE_EVENT, { ...value, seat });
			const active = match.session.activeSeat();
			if (active !== null && active.seat === seat) deps.onPresence?.(match.id, seat, active.playerId, value);
		});

		/*
		 * Placed (`@hadoku/shared`'s `placed.ts`): the owner moved a spell already on the stack. The id
		 * is a stack item's, public by the time this can be sent, so there is nothing to redact.
		 * Relayed to the match's other sockets stamped with the seat, and kept (last one per spell)
		 * for whoever joins next.
		 */
		onSeated(PLACED_EVENT, bySchema(PlacedSchema), { name: 'placed' }, (match, seat, value) => {
			const { grips, placed } = perMatch.of(match.id);
			const key = value.spell;
			// A grab joins the holders as the newest, a drop leaves them, a move keeps its place in line.
			const prior = grips.get(key) ?? [];
			const grip = { seat, at: value.at };
			const held =
				value.grip === 'grab'
					? [...prior.filter((g) => g.seat !== seat), grip]
					: value.grip === 'drop'
						? prior.filter((g) => g.seat !== seat)
						: prior.map((g) => (g.seat === seat ? grip : g));
			if (held.length > 0) grips.set(key, held);
			else grips.delete(key);
			const echo: PlacedEcho = { ...value, seat, holders: held.map((g) => g.seat) };
			keepLast(placed, key, echo);
			socket.to(ctx.roomOf(match)).emit(PLACED_EVENT, echo);
			deps.onRelay?.(match.id, PLACED_EVENT, echo);
		});

		/*
		 * Arrangement (`@hadoku/shared`'s `arrangement.ts`): where a seat put its battlefield cards,
		 * relayed to the match's other sockets stamped with the seat, and kept (last one per seat) for
		 * whoever joins next. The schema refuses a hand row, so nothing hidden can be in it.
		 */
		const arrangementAllowed = perSecond(ARRANGEMENT_MAX_PER_SECOND);
		onSeated(ARRANGEMENT_EVENT, bySchema(ArrangementSchema), { name: 'arrangement' }, (match, seat, value) => {
			if (!arrangementAllowed()) return;
			const echo = { ...value, seat };
			keepLast(perMatch.of(match.id).arrangements, seat, echo);
			socket.to(ctx.roomOf(match)).emit(ARRANGEMENT_EVENT, echo);
			deps.onRelay?.(match.id, ARRANGEMENT_EVENT, echo);
			// Logged so a board-order report can be rebuilt from the log: one row per zone, since a
			// type-separated layout sends several in one message.
			for (const [zone, piles] of Object.entries(echo.rows)) {
				log({ evt: 'arrangement', matchId: match.id, seat, zone, ids: piles.flat(), pileSizes: piles.map((pile) => pile.length) });
			}
		});

		/*
		 * Offered (`@hadoku/shared`'s `offered.ts`): the battlefield cards a seat's board draws
		 * clickable, relayed to the match's other sockets stamped with the seat, so their chips keep
		 * clear of them too, and kept (last one per seat) for whoever joins next. Only the cards every
		 * other seat sees face up on a battlefield cross (`ForgeSession.offeredToOthers`): a hand card or a
		 * face-down permanent's being clickable would tell them something.
		 */
		const offeredAllowed = perSecond(OFFERED_MAX_PER_SECOND);
		onSeated(OFFERED_EVENT, bySchema(OfferedSchema), { name: 'offered' }, (match, seat, value) => {
			if (!offeredAllowed()) return;
			const echo: OfferedEcho = { ...value, cards: match.session.offeredToOthers(seat, value.cards), seat };
			keepLast(perMatch.of(match.id).offered, seat, echo);
			socket.to(ctx.roomOf(match)).emit(OFFERED_EVENT, echo);
		});

		/*
		 * Client telemetry (`@hadoku/shared`'s `telemetry.ts`): what the seat's browser knows (its
		 * settings, what its gesture layer drew), written into this log as `client` events beside the
		 * server's own, keyed by match and seat, so a report is read from the log rather than deduced.
		 * Only a joined driver's is kept, except `connection`, which is about the socket itself and kept
		 * from any joined one, and a watcher's own window (`WATCHER_KINDS`), kept under the watcher seat
		 * so what a spectator saw is read the same way. Nothing is relayed to anyone.
		 */
		const clientAllowed = perSecond(CLIENT_EVENT_MAX_PER_SECOND);
		const clientOpen = ({ kind }: { kind: string }, seat: number): boolean => kind === 'connection' || (seat === WATCHER && WATCHER_KINDS.has(kind));
		onSeated<ClientEvent>(CLIENT_EVENT, bySchema<ClientEvent>(ClientEventSchema, malformedFacts), { name: 'client', open: clientOpen }, (match, seat, { kind, data }) => {
			if (!clientAllowed()) return;
			const line = { evt: 'client', matchId: match.id, seat, participantId, kind, ...data };
			log(line);
			// The frame rate, rolled up into the 5-minute `frames` event (`@hadoku/game-server/frames`).
			frames.note(line);
		});
	}

	return {
		matches: socket.matches,
		start: (req, spec, startedFor, from, artPinSeats) => socket.start(req, spec, startedFor, from, artPinSeats === undefined ? undefined : pinArt(artPinSeats)),
		adopted: socket.adopted,
		close: socket.close,
		shutdown: socket.shutdown,
	};
}

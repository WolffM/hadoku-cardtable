/**
 * The relay's socket path: joins a seat's or a watcher's connection to a
 * match's `RelaySession` (`runtimes/relay.ts`), and fans each relayed
 * message out to the right live sockets. A real roster
 * (`runtimes/relay-match.ts`'s `RelayMatch`, registered from a room's seats
 * by `room/lobby.ts`'s one hook and read back by `plugins/relay.ts`'s
 * `rosterOf`) now backs it — before that this file was proven only with a
 * directly-injected test roster, refusing every join for lack of one.
 *
 * ## The gate is the play socket's, re-applied
 *
 * `../gate.ts`'s `gateSocketIo` (or the game's own, `RelayDeps.gate`) with the SAME `surface: 'play-socket'` the
 * play socket itself uses (`play/socket.ts`) — not a new check, the
 * identical one, installed again on the same `io` for the same reason
 * `play/socket.ts`'s own header gives: an ordering dependency on who
 * attaches first is how a gate goes missing.
 *
 * ## Identity is derived, never accepted
 *
 * `identityFromHeaders` over the sanitized handshake, exactly as the play
 * socket does. `relay:join`'s `matchId` is read from the payload; nothing
 * else about who is speaking is.
 *
 * ## One session per match, created on its first join
 *
 * A `RelaySession` has nothing to do until somebody joins it, so there is
 * no reason to build one earlier. It is dropped from `live` once it ends.
 *
 * ## A room's next match is joined with the same `relay:join`
 *
 * When a match ends, its roster's owner has already put the room's next match under the same id
 * (`runtimes/relay-match.ts`'s registry), and every live socket is told `relay:ended`. A screen
 * rejoins by sending `relay:join` again on the socket it already has (`relay-channel.ts` does on
 * every `relay:ended`): no new event and no reconnect. Until it does, that socket speaks for
 * nothing — its sends and its disconnect belong to the match it joined, which is over.
 * The same `relay:join` seats a socket that joined as a watcher before the room seated its player.
 *
 * ## One tab drives a seat
 *
 * The newest socket of a seat drives it (`./seat-control.ts`). The one it replaced is sent `relay:role`
 * `elsewhere` and closed, so its page can offer Play here; the same tab's dead socket is closed silently.
 */

import type { Server as SocketIOServer, Socket } from 'socket.io';
import { isTabId, type ParticipantId } from '@wolffm/rooms-protocol';
import { MultiRateLimiter, type RateLimitConfig } from '@wolffm/rooms-server';
import { createEdgeAuth, rankOf, tierOf } from '@hadoku/service-kernel/auth';
import { createGate, type Gate } from '@hadoku/service-kernel/http';

import { identityFromHeaders } from '../room/identity.js';
import { handshakeEdgeTier } from '../room/socket-auth.js';
import { costlyActLimit } from '../http/request.js';
import { type RelayMessage, type RelayOutcome, type RelaySession, type RelaySink } from './runtimes/relay.js';
import { createSeatControl, type SeatRole } from './seat-control.js';

export const RELAY_EVENTS = {
	join: 'relay:join',
	message: 'relay:message',
	/** The host's own word that the match ended: `{ winners }` (the `over` message's seat
	 *  numbers), or `{ winners: null }` when every seat left. To every live socket of the match,
	 *  the sender of `over` and every watcher included, so the room can show the result. */
	ended: 'relay:ended',
	/** `{ matchId, role: 'elsewhere' }`: a newer tab of this player took the seat, and this socket is closed. */
	role: 'relay:role',
} as const;

/** Messages per sender: four times bomberman's own host, which sends its state at 30 Hz, so no
 *  game this relay was built for comes near it, and a bundle that floods its room does. */
export const RELAY_MESSAGE_RATE_LIMIT: RateLimitConfig = {
	capacity: 240,
	refillAmount: 120,
	refillIntervalMs: 1000,
};

/** Joins per caller: a burst of 10, then one every 10 s. A seat opens one
 *  relay connection per tab, so a burst covers a refresh storm without
 *  covering a scan. */
export const RELAY_JOIN_RATE_LIMIT: RateLimitConfig = {
	capacity: 10,
	refillAmount: 1,
	refillIntervalMs: 10_000,
};

/**
 * A match's own roster, read fresh on every join: how many seats it has,
 * and which one (if any) a participant holds. Supplied by whoever owns the
 * match's lifecycle — `runtimes/relay-match.ts`'s `RelayMatch`.
 *
 * `roleOf` answers `undefined` for a participant the match does not
 * recognise at all — refused the same way `forge:join` refuses an unknown
 * one — and `null` for a recognised watcher.
 *
 * **This file no longer builds the session itself.** `attach` is called at
 * most once per roster, the first time anybody joins, and hands the
 * lifecycle owner this file's own live-socket sink — the owner builds (or
 * finishes building) its `RelaySession` AT THAT POINT, wired to sockets that
 * did not exist a moment earlier, and returns it for this file to relay
 * through. `seatConnected`/`seatDisconnected` are the same two hooks
 * `play/match/shell.ts`'s `MatchShell` already exposes by those names; a
 * roster backed by one simply forwards them, so its own rejoin-grace timers
 * (RelaySession.seatLeft, past the grace) see the same socket transitions
 * this file does.
 */
export interface RelayRoster {
	seatCount: number;
	roleOf(participantId: ParticipantId): number | null | undefined;
	/**
	 * How the room's previous match ended, while this one has not started: a join answers with it,
	 * so a screen that loads the room after an end still shows the result. Absent: nothing to tell.
	 */
	lastEnded?(): { winners: readonly number[] | null } | undefined;
	/** This match's own session, wired to `sink`; `onEnded` is this file's own cleanup, called once. */
	attach(sink: RelaySink, onEnded: (outcome: RelayOutcome | null) => void): RelaySession;
	/** A seat's socket joined, or the socket driving it went. Absent: nothing is told. */
	seatConnected?(seat: number): void;
	seatDisconnected?(seat: number): void;
}

export type RelayJoinAck =
	| { ok: true; seat: number | null; ended?: { winners: readonly number[] | null } }
	| { ok: false; error: 'bad-request' | 'unknown-match' | 'not-joined' | 'rate-limited' };

export interface RelayDeps {
	/** The tier floor; `CONFIG.minTier` in production. */
	minTier: string;
	/**
	 * The handshake gate: the CONSUMER's own binding of the kernel's `createGate` (its edge
	 * secret, its bare-local hatch, its seal-refusal report) — bomberman builds its own
	 * (`floorGateFor`) and passes it here for exactly this reason. Absent: {@link defaultRelayGate},
	 * built fresh from nothing but the shared, unprefixed `EDGE_AUTH_SECRET` and `deps` — never
	 * `../gate.ts`'s own binding, which is cardtable's `CONFIG` (envPrefix `CARDTABLE`) and, inside
	 * a SECOND app built on this package, is still bound to that same prefix regardless of that
	 * app's own env (bm1-BS, `docs/planning/s3-2026-11-17.md` §G.3: omitting `gate` sanitized every
	 * bomberman handshake to public under bomberman's own env and refused every tier, measured).
	 */
	gate?: Pick<Gate, 'gateSocketIo'>;
	/** This match's roster, or `undefined` for a matchId nothing is running — refused as `unknown-match`. */
	rosterOf(matchId: string): RelayRoster | undefined;
	/**
	 * Whether the room holding `matchId` lets `participantId`, of edge tier `tier`, in at all — the
	 * same question its chat socket asks (`room/tier-floor.ts`'s `roomAdmits`). Refused as
	 * `not-joined`, seat or watcher alike: a watcher hears every seat's message.
	 */
	admits(matchId: string, participantId: string, tier: string): boolean;
	/** The match ended: every seat left (`null`), or the leader's own bundle said `{ t: 'over', winners }`. */
	onEnded?(matchId: string, outcome: RelayOutcome | null): void;
	/** Overrides `RELAY_JOIN_RATE_LIMIT`; `null` is none. */
	joinRateLimit?: RateLimitConfig | null;
	/** Overrides `RELAY_MESSAGE_RATE_LIMIT`; `null` is none. */
	messageRateLimit?: RateLimitConfig | null;
	log?(entry: Record<string, unknown>): void;
}

export interface RelayHandle {
	/** The live session for a match that has at least one join — a test seam, and the composition seam once something builds on it. */
	sessionOf(matchId: string): RelaySession | undefined;
	/** Ends every live session (sweeps them as `every seat left`) and forgets them. */
	close(): void;
}

interface LiveMatch {
	session: RelaySession;
	roster: RelayRoster;
	watcherSockets: Set<Socket>;
}

function readMatchId(payload: unknown): string | null {
	const matchId = (payload as { matchId?: unknown } | null)?.matchId;
	return typeof matchId === 'string' && matchId !== '' ? matchId : null;
}

/**
 * The gate used when a caller omits `deps.gate` — built fresh, every call, from nothing this
 * package's own `CONFIG` owns: the shared `EDGE_AUTH_SECRET` (unprefixed, the edge's own secret,
 * common to every app behind it — not per-game, same as `config.ts`'s own field of that name) and
 * `deps.log` for refusals. `allowUnverifiedEdge` is always `false` here: the bare-local dev hatch
 * is an explicit per-app opt-in (`CARDTABLE_INSECURE_NO_EDGE_AUTH`, `BOMBERMAN_INSECURE_NO_EDGE_AUTH`,
 * …, each its OWN app's prefix), and a generic default has no prefix of its own to read one
 * under — reading any ONE app's by guessing would be exactly the bug this replaces. A caller that
 * wants the hatch passes its own `gate` (as bomberman's `floorGateFor` does).
 */
function defaultRelayGate(deps: Pick<RelayDeps, 'minTier' | 'log'>): Pick<Gate, 'gateSocketIo'> {
	const edgeAuth = createEdgeAuth({
		edgeAuthSecret: () => process.env.EDGE_AUTH_SECRET ?? '',
		allowUnverifiedEdge: () => false,
		devTier: () => deps.minTier,
	});
	return createGate({
		sanitizeHeaders: edgeAuth.sanitizeHeaders,
		edgeProvenance: edgeAuth.edgeProvenance,
		tierOf,
		rankOf,
		reportSealRefused: (surface, headers, path) => {
			const tier = headers['x-hadoku-tier'];
			deps.log?.({ evt: 'seal-refused', surface, path, tier: typeof tier === 'string' ? tier : 'public' });
		},
		minTier: () => deps.minTier,
	});
}

/**
 * Attaches the relay's `connection`/`relay:join`/`relay:message` handlers to
 * `io`. Safe to call once per process; a second call on the same `io` would
 * install the gate twice (harmless, same precedent as `play/socket.ts`) and
 * a second, independent `live` map, so callers should not do that.
 */
export function attachRelay(io: SocketIOServer, deps: RelayDeps): RelayHandle {
	(deps.gate ?? defaultRelayGate(deps)).gateSocketIo(io, { minTier: deps.minTier, surface: 'play-socket' });
	const log = deps.log ?? ((): void => {});
	const live = new Map<string, LiveMatch>();
	const seats = createSeatControl();
	const driverOf = (matchId: string, seat: number): Socket | undefined => {
		const id = seats.driver(matchId, seat);
		return id === null ? undefined : io.sockets.sockets.get(id);
	};

	const joinLimit = costlyActLimit(deps.joinRateLimit === undefined ? RELAY_JOIN_RATE_LIMIT : deps.joinRateLimit, {
		act: 'relay-join',
		onRefused: () => log({ evt: 'relay-join-refused', reason: 'rate-limited' }),
	});

	const messageCfg = deps.messageRateLimit === undefined ? RELAY_MESSAGE_RATE_LIMIT : deps.messageRateLimit;
	const messageLimit = messageCfg === null ? null : new MultiRateLimiter<string>(messageCfg);
	/** Senders over their limit now: a refusal is logged once per burst, not once per dropped message. */
	const throttled = new Set<string>();

	function matchOf(matchId: string, roster: RelayRoster): LiveMatch {
		const found = live.get(matchId);
		if (found !== undefined) return found;
		const watcherSockets = new Set<Socket>();
		const session = roster.attach(
			{
				toSeat: (seat, msg) => {
					driverOf(matchId, seat)?.emit(RELAY_EVENTS.message, msg);
				},
				toWatchers: (msg) => {
					for (const s of watcherSockets) s.emit(RELAY_EVENTS.message, msg);
				},
			},
			(outcome) => {
				const ending = live.get(matchId);
				const word = { winners: outcome?.winners ?? null };
				for (let seat = 0; seat < roster.seatCount; seat += 1) driverOf(matchId, seat)?.emit(RELAY_EVENTS.ended, word);
				for (const s of ending?.watcherSockets ?? []) s.emit(RELAY_EVENTS.ended, word);
				live.delete(matchId);
				seats.forget(matchId);
				log({ evt: 'relay-ended', matchId, winners: word.winners });
				deps.onEnded?.(matchId, outcome);
			},
		);
		const entry: LiveMatch = { session, roster, watcherSockets };
		live.set(matchId, entry);
		return entry;
	}

	io.on('connection', (socket: Socket) => {
		const participantId = identityFromHeaders(socket.request.headers, socket.id);
		// The match this socket joined, by its live entry rather than its id: a room's next match
		// lives under the same id, and a socket that has not rejoined it speaks for nothing there.
		let joined: { matchId: string; match: LiveMatch; seat: number | null } | null = null;
		/** This socket's sends were refused for having lost its seat: said once, not once per send. */
		let refusedElsewhere = false;

		socket.on(RELAY_EVENTS.join, (payload: unknown, ack?: (res: RelayJoinAck) => void) => {
			const reply = ack ?? ((): void => {});
			const matchId = readMatchId(payload);
			if (matchId === null) {
				reply({ ok: false, error: 'bad-request' });
				return;
			}
			if (!joinLimit(participantId, socket.handshake.headers)) {
				reply({ ok: false, error: 'rate-limited' });
				return;
			}
			const roster = deps.rosterOf(matchId);
			if (roster === undefined) {
				reply({ ok: false, error: 'unknown-match' });
				return;
			}
			const role = deps.admits(matchId, participantId, handshakeEdgeTier(socket.request.headers)) ? roster.roleOf(participantId) : undefined;
			if (role === undefined) {
				reply({ ok: false, error: 'not-joined' });
				return;
			}
			const match = matchOf(matchId, roster);
			// A watcher the room has seated since its last join joins again as that seat, and watches no more.
			match.watcherSockets.delete(socket);
			if (role === null) {
				match.watcherSockets.add(socket);
			} else {
				const tab = (payload as { tabId?: unknown }).tabId;
				const { replaced, sameTab } = seats.take(matchId, role, socket.id, isTabId(tab) ? `${participantId}\n${tab}` : null);
				const old = replaced === null ? undefined : io.sockets.sockets.get(replaced);
				if (old !== undefined && !sameTab) old.emit(RELAY_EVENTS.role, { matchId, role: 'elsewhere' satisfies SeatRole });
				old?.disconnect(true);
				// Told on every seat join, the same as `MatchShell.seatConnected` itself is: harmless to
				// tell twice, and cheaper than tracking whether the seat had a driver a moment ago.
				match.roster.seatConnected?.(role);
			}
			joined = { matchId, match, seat: role };
			log({ evt: 'relay-joined', matchId, seat: role });
			const ended = match.roster.lastEnded?.();
			reply(ended === undefined ? { ok: true, seat: role } : { ok: true, seat: role, ended });
		});

		socket.on(RELAY_EVENTS.message, (msg: RelayMessage) => {
			if (joined === null) return;
			const { match } = joined;
			if (live.get(joined.matchId) !== match) return;
			if (joined.seat === null) {
				// A watcher's own send is refused, always — `RelaySession.fromWatcher`
				// is the no-op behind this, but the refusal belongs here: this is
				// the one place that knows a connection is a watcher's.
				log({ evt: 'relay-send-refused', matchId: joined.matchId, reason: 'watcher' });
				return;
			}
			if (!seats.holds(joined.matchId, joined.seat, socket.id)) {
				if (!refusedElsewhere) log({ evt: 'relay-send-refused', matchId: joined.matchId, reason: 'elsewhere' });
				refusedElsewhere = true;
				return;
			}
			if (messageLimit !== null && !messageLimit.allow(participantId)) {
				if (!throttled.has(participantId)) log({ evt: 'relay-send-refused', matchId: joined.matchId, reason: 'rate-limited' });
				throttled.add(participantId);
				return;
			}
			throttled.delete(participantId);
			match.session.fromSeat(joined.seat, msg);
		});

		socket.on('disconnect', () => {
			if (joined === null) return;
			const { match } = joined;
			if (live.get(joined.matchId) !== match) return;
			if (joined.seat === null) {
				match.watcherSockets.delete(socket);
			} else if (seats.release(joined.matchId, joined.seat, socket.id)) {
				// A plain disconnect is not a leave: rejoining is `relay:join` again on a new socket.
				// Whether this is a leave for good is the roster's own rejoin-grace timer's call, told
				// only when the seat's driver goes, never when a socket a newer tab replaced does.
				match.roster.seatDisconnected?.(joined.seat);
			}
			log({ evt: 'relay-disconnected', matchId: joined.matchId, seat: joined.seat });
		});
	});

	return {
		sessionOf: (matchId) => live.get(matchId)?.session,
		close: () => {
			for (const { session } of live.values()) session.ended('server-stopping');
			live.clear();
			messageLimit?.deregister();
		},
	};
}

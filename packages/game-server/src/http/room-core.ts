/**
 * `/api/rooms`'s GENERIC surface: list, create, join, ready, leave, close, an
 * admin's testing-room reset, the watchparty bind, "the room that started this
 * match", and the `{ gameType }` and `{ settings }` arms of `PATCH /:id`. `rooms.ts`
 * stays Magic: formats, pods, drafts, tournaments, and the `{ format }`/`{ mode }`
 * arms of the same PATCH, mounted on this file's OWN router after it.
 *
 * This file imports no `Lobby`, no `RoomView`, no `@hadoku/shared` (the ratchet
 * resolves `@hadoku/shared` as one package, magic even through `/platform`) —
 * every real Magic type is a type PARAMETER instead (`V`, `C`, `P`, `G` below),
 * and `rooms.ts` passes the real `Lobby`/schemas in structurally. `LobbyCore`'s
 * methods use method syntax on purpose, for TypeScript's bivariant parameter
 * checking — it's what lets the real, narrower-typed `Lobby` satisfy this
 * interface with no cast.
 *
 * ## The PATCH seam
 *
 * ONE registration of `PATCH /:id` (the frozen `route-table.json` admits each
 * method+path once): this file parses the body with `deps.wire.patchRoomBody`
 * and answers `{ gameType }` (and, opted in, `{ settings }`) itself; anything else goes to `opts.onPatch`, a
 * hook `rooms.ts` passes in — never a second route, never `res.locals`.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { MultiRateLimiter, type RateLimitConfig } from '@wolffm/rooms-server';
import { isDurableParticipantId } from '@wolffm/rooms-protocol';
import { SEATS_OPEN_BEFORE_MS } from '@hadoku/platform-wire/events';
import { edgeTierOf, isAdmin } from '../edge-auth.js';
import { MIN_OPEN_SEATS } from '../room/lobby.js';
import { tierAdmits } from '../room/tier-floor.js';
import { bodyErrors, callerOf, parseBody, perCallerLimit, readBody, type BodySchema } from './request.js';
import { isWatchpartyRoomId, watchpartyRoomId } from '../room/watchparty-link.js';
import { jsonLogger } from '@hadoku/service-kernel/log';

/** Who is asking — exactly what `callerOf` returns, never a redeclared shape. */
type CallerLike = ReturnType<typeof callerOf>;

/** The minimal room shape every route here touches; the real `RoomView` satisfies it and rides through untouched as `V`. */
export interface RoomViewCore {
	id: string;
	leader: string;
	members: readonly { id: string; ready: boolean }[];
	testing?: boolean;
	/** The room's own tier floor (`room/tier-floor.ts`); absent for none. */
	minTier?: string;
}

/** The slice of `room/lobby.ts`'s `Lobby` this file calls, typed against `V` and `C` alone — never the real types. */
export interface LobbyCore<V extends RoomViewCore, C> {
	get(roomId: string): V | undefined;
	offered(): V[];
	isMember(roomId: string, callerId: string): boolean;
	create(caller: CallerLike, body: C): { ok: true; room: V } | { ok: false };
	/** The tier floor a room made from `body` would have (`room/lobby.ts`'s `minTierOf`). */
	minTierOf(body: C): string | undefined;
	join(roomId: string, caller: CallerLike, password?: string): { ok: true; room: V } | { ok: false; reason: 'no-match' | 'not-durable' };
	setReady(roomId: string, callerId: string, ready: boolean): boolean;
	touch(roomId: string, callerId: string): void;
	leave(roomId: string, callerId: string): { ok: true; room: V; forfeited?: { tableId: string; matchIds: readonly string[] } } | { ok: false };
	/** Whether leaving now drops the caller from the room's event, which only an asked-for leave may do. */
	leaveDrops(roomId: string, callerId: string): boolean;
	close(roomId: string, callerId: string): { ok: true; matches: readonly string[] } | { ok: false; reason: string };
	bindWatchparty(caller: CallerLike, watchpartyRoom: string): { ok: true; room: V } | { ok: false };
	roomOfMatch(matchId: string): V | undefined;
	setGameType(roomId: string, callerId: string, gameType: string): { ok: true; room: V } | { ok: false; reason: string };
	/**
	 * The leader's three atomic seat ops (wave 119 §S; `room/lobby.ts`'s own docs on each): remove a
	 * seated member, lower the seat count under occupants, replace a human with the AI — each
	 * evicts its occupant to the spectator row in the same call. `string` reasons rather than a
	 * union: this file never names the real ones (`RemoveFromSeatResult` et al.), only maps whatever
	 * comes back to a status code below.
	 */
	removeFromSeat(roomId: string, callerId: string, targetId: string, override?: boolean): { ok: true; room: V } | { ok: false; reason: string };
	lowerSeatCapacity(roomId: string, callerId: string, count: number, override?: boolean): { ok: true; room: V; evicted: readonly string[] } | { ok: false; reason: string };
	botReplacesHuman(roomId: string, callerId: string, seat: number, override?: boolean): { ok: true; room: V; evicted: string | null } | { ok: false; reason: string };
	/** The leader hands the room's leadership to another member (`room/lobby.ts`'s `passLeader`). */
	passLeader(roomId: string, callerId: string, targetId: string, override?: boolean): { ok: true; room: V } | { ok: false; reason: string };
	/** The leader changes some of the room's settings (`room/lobby.ts`'s `setSettings`); called only when `RoomCoreDeps.settings` is set. */
	setSettings?(roomId: string, callerId: string, patch: Record<string, unknown>): { ok: true; room: V } | { ok: false; reason: string };
}

/** A settings refusal as it is answered: its status and its JSON body. */
export interface SettingsRefusal {
	status: number;
	body: { error: string; reason?: string };
}

/**
 * `{ settings }`' refusals, by the lobby's reason: the leader's alone to change (403), and a lock
 * that holds (409, with the lock's reason so a page can tell which). A game whose locks have
 * reasons of their own names them in `RoomCoreDeps.settings.refusal`.
 */
export function settingsRefusal(reason: string): SettingsRefusal {
	if (reason === 'not-leader') return { status: 403, body: { error: 'only the room leader can change the settings' } };
	if (reason === 'no-settings') return { status: 409, body: { error: 'this room has no settings', reason } };
	if (reason === 'match-live') return { status: 409, body: { error: 'a match is under way; the settings cannot change until it is over', reason } };
	return { status: 409, body: { error: 'the settings cannot change now', reason } };
}

/** A `BodySchema<T>` with no dependency the way `RoomCoreWire`'s injected ones have — this file imports no zod, no `@hadoku/shared`. */
function field<T>(check: (v: unknown) => v is T, message: string): { safeParse(body: unknown): { success: true; data: T } | { success: false; error: { issues: { code: string; path: readonly PropertyKey[]; message: string }[] } } } {
	return {
		safeParse(body) {
			if (check(body)) return { success: true, data: body };
			return { success: false, error: { issues: [{ code: 'invalid_type', path: [], message }] } };
		},
	};
}

/** A JSON object body, never an array. */
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSeat = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const removeFromSeatBody = field((v): v is { memberId: string } => isObject(v) && typeof v.memberId === 'string', 'memberId must be a string');
const lowerCapacityBody = field((v): v is { count: number } => isObject(v) && Number.isInteger(v.count), 'count must be an integer');
const sitSeatBody = field((v): v is { seat?: number } => isObject(v) && (v.seat === undefined || isSeat(v.seat)), 'seat must be a non-negative integer, or absent');
const emptyBody = field((v): v is Record<string, never> => isObject(v) && Object.keys(v).length === 0, 'expected an empty body');
const closeSeatBody = field((v): v is { seat: number; closed: boolean } => isObject(v) && isSeat(v.seat) && typeof v.closed === 'boolean', 'seat must be a non-negative integer and closed a boolean');
const botReplacesHumanBody = field((v): v is { seat: number } => isObject(v) && Number.isInteger(v.seat), 'seat must be an integer');

/** Every seat op's own refusal, mapped to a status. `'no-room'`/`no such room` reuses the create/join answer on purpose: never telling a non-member whether a room id exists. */
function seatOpStatus(res: Response, reason: string): void {
	if (reason === 'no-room') return noMatch(res);
	if (reason === 'not-member' || reason === 'target-not-member') return noMatch(res);
	if (reason === 'not-leader') {
		res.status(403).json({ error: 'only the room leader can do that' });
		return;
	}
	if (reason === 'not-draft' || reason === 'not-lobby') {
		res.status(409).json({ error: 'this room does not seat through game seats, or its seats are fixed right now' });
		return;
	}
	if (reason === 'historical') {
		res.status(409).json({ error: 'a historical room’s field is the event’s, not the leader’s to change' });
		return;
	}
	if (reason === 'too-few') {
		res.status(400).json({ error: `a room always keeps at least ${String(MIN_OPEN_SEATS)} seats open` });
		return;
	}
	if (reason === 'bad-seat') {
		res.status(400).json({ error: 'not a seat this room has' });
		return;
	}
	if (reason === 'no-bot-seat') {
		res.status(409).json({ error: 'this room has no seat the bot can take' });
		return;
	}
	if (reason === 'seat-taken') {
		res.status(409).json({ error: 'that seat is already taken' });
		return;
	}
	if (reason === 'pod-full') {
		res.status(409).json({ error: 'every seat is taken' });
		return;
	}
	if (reason === 'not-open') {
		res.status(409).json({ error: `seats open ${String(SEATS_OPEN_BEFORE_MS / 60_000)} minutes before the event starts` });
		return;
	}
	res.status(400).json({ error: reason });
}

/**
 * The leader's ops that act on another person or on the room's size, per caller: `seats/remove`,
 * `seats/capacity`, `seats/bot` (the AI replaces a seated human) and `leader`. A burst of 10, then
 * one every 10 s — the same shape as a join attempt. Setting up open seats (`seats/bot-on`,
 * `seats/bot-off`, `seats/close`) spends none of it: a leader fills a whole pod with the AI in
 * one go, and a member's own `seats/sit`/`seats/stand` never spend it either.
 */
export const SEAT_OP_RATE_LIMIT: RateLimitConfig = {
	capacity: 10,
	refillAmount: 1,
	refillIntervalMs: 10_000,
};

/** The request-body schemas and the room-id shape, injected rather than imported: the real values live in a Magic-resolved package. */
export interface RoomCoreWire<C, P extends object> {
	roomIdRe: RegExp;
	createRoomBody: BodySchema<C>;
	joinRoomBody: BodySchema<{ password?: string }>;
	readyBody: BodySchema<{ ready: boolean }>;
	emptyBody: BodySchema<unknown>;
	watchpartyBindBody: BodySchema<{ room: string }>;
	patchRoomBody: BodySchema<P>;
}

/** The single answer for "no such room" and "wrong password". Byte-identical by construction. */
export const NO_MATCH = { error: 'no room with that id and password' } as const;

/** Join attempts per caller: a burst of 10, then one more every 30 s. Only NON-member attempts spend a token. */
export const JOIN_RATE_LIMIT: RateLimitConfig = {
	capacity: 10,
	refillAmount: 1,
	refillIntervalMs: 30_000,
};

/** Rooms made per caller: a burst of 10, then one a minute. `rooms.ts`'s own `/challenge` shares this SAME limiter instance. */
export const ROOM_CREATE_RATE_LIMIT: RateLimitConfig = {
	capacity: 10,
	refillAmount: 1,
	refillIntervalMs: 60_000,
};

/**
 * The seat ops every member and the leader take on a room's own game seats (`room/lobby.ts`'s
 * `RoomLobby`): sit, stand, close or open an empty seat, give the AI one or take it back. Every game
 * hands its lobby to `RoomCoreDeps.seatRoutes`: Magic's pods and a plain room sit through the same routes.
 */
export interface SeatRouteLobby<V> {
	sitSeat(roomId: string, callerId: string, seat?: number): { ok: true; room: V } | { ok: false; reason: string };
	standSeat(roomId: string, callerId: string): { ok: true; room: V } | { ok: false; reason: string };
	closeSeat(roomId: string, callerId: string, seat: number, closed: boolean, override?: boolean): { ok: true; room: V } | { ok: false; reason: string };
	aiSeat(roomId: string, callerId: string, seat: number, on: boolean, override?: boolean): { ok: true; room: V } | { ok: false; reason: string };
}

export interface RoomCoreDeps<V extends RoomViewCore, C, P extends object, G = never> {
	/**
	 * Serve the seat routes on this lobby: `/:id/seats/sit` `{ seat? }`, `/:id/seats/stand` `{}`,
	 * `/:id/seats/close` `{ seat, closed }`, `/:id/seats/bot-on` `{ seat }` (an open seat only) and
	 * `/:id/seats/bot-off` `{ seat }` (the last three the leader's; `/seats/bot` also takes a human's
	 * seat). No body at all is `{}`. Absent: none of the five is registered.
	 */
	seatRoutes?: SeatRouteLobby<V>;
	/**
	 * Whether this caller has the leader's reach in every room (the game's operators: cardtable's are
	 * the edge's wife and admin, `isOperator`): the leader's seat ops are theirs too, member or not.
	 * Absent: only the leader.
	 */
	operator?: (req: Request) => boolean;
	lobby: LobbyCore<V, C>;
	wire: RoomCoreWire<C, P>;
	/** Structured log lines. Never carries a password, hash or salt. */
	log?: (entry: Record<string, unknown>) => void;
	closed?: (roomId: string, matches: readonly string[]) => void;
	/** A tournament entrant's drop (`Lobby.leave`): their match's games to end and its seats' decks to restore. */
	forfeited?: (roomId: string, tableId: string, loser: string, matches: readonly string[]) => void;
	/** Whether a member has a screen open (`undefined`), or since when they have not (ms, or `null` when not seen since boot). Absent: no `away` is sent. */
	away?: (memberId: string) => number | null | undefined;
	/** Who has a live room connection to `roomId` (`room/serve.ts`'s `here`). Absent, or a room watchparty draws (its roster is watchparty's): no `here` is sent. */
	here?: (roomId: string) => ReadonlySet<string>;
	/** "Reset = Close": runs AFTER `closed`, same as `index.ts`'s own `seedTestingRooms` boot call. */
	reseedTesting?: () => void;
	arrived?: (roomId: string, caller: CallerLike) => void;
	/** Each table's game, by table id (`play/table-game.ts`). A hook: this file never inspects `G`'s shape. */
	tableGames?(room: V): Record<string, G>;
	/** The room as a browser is sent it, when the game draws less than its lobby holds (Magic's `podForPeople`). Absent: the room as it is. */
	bodyView?(room: V): V;
	featured?(caller: string): { matchId: string; roomId: string } | null;
	joinRateLimit?: RateLimitConfig;
	createRateLimit?: RateLimitConfig | null;
	now?: () => number;
	/**
	 * Answer `PATCH /:id { settings }` here, through `lobby.setSettings`; `wire.patchRoomBody` has
	 * already checked the patch against the game's declaration. `refusal` maps a reason the lobby
	 * gave to its answer (default {@link settingsRefusal}). Absent: `{ settings }` goes to `onPatch`
	 * like any other variant.
	 */
	settings?: { refusal?(reason: string): SettingsRefusal };
}

/** The room, as this caller is told it: `V` untouched plus their own row. */
export type RoomBody<V extends RoomViewCore, G = never> = V & {
	you: { id: string; leader: boolean; ready: boolean };
	tableGames?: Record<string, G>;
	/** The members with no screen open now, each with when they were last seen (ISO), or `null` when this server has not seen them since it started. */
	away?: Record<string, string | null>;
	/** The members in the room now: those with a screen open on it, its lobby or any game of it. The spectator row lists only these. Absent where this server cannot say: every member is listed. */
	here?: string[];
};

/** The members `seen` says have no screen open, each with when they were last seen. */
function awayOf(members: readonly { id: string }[], seen: (memberId: string) => number | null | undefined): Record<string, string | null> {
	const away: Record<string, string | null> = {};
	for (const m of members) {
		const since = seen(m.id);
		if (since !== undefined) away[m.id] = since === null ? null : new Date(since).toISOString();
	}
	return away;
}

export function badRequest(res: Response, error: string): void {
	res.status(400).json({ error });
}

export function noMatch(res: Response): void {
	res.status(404).json(NO_MATCH);
}

export function notDurable(res: Response, verb = 'create or join'): void {
	res.status(403).json({ error: `the edge did not name you, so you cannot ${verb} a room` });
}

/** The PATCH seam's own narrowing: `P` is otherwise opaque (`{ gameType?: unknown }` trips TS's "weak type" check). */
function hasGameType(v: object): v is { gameType: string } {
	return 'gameType' in v && typeof (v as { gameType?: unknown }).gameType === 'string';
}

function hasSettings(v: object): v is { settings: Record<string, unknown> } {
	return 'settings' in v && typeof (v as { settings?: unknown }).settings === 'object' && (v as { settings?: unknown }).settings !== null;
}

/**
 * Whether `req`'s caller may know `room` exists at all: a testing room is an admin's, and a room
 * with a tier floor (`room/tier-floor.ts`) is for that tier and above, by the edge's own name for it.
 */
export function roomVisibleTo(req: Request, room: RoomViewCore): boolean {
	if (room.testing === true && !isAdmin(req)) return false;
	return tierAdmits(room.minTier, edgeTierOf(req));
}

/** A room the caller may not see ({@link roomVisibleTo}) is as if it did not exist — shared by this file's router and `rooms.ts`'s. */
export function hideRoomsParam<V extends RoomViewCore>(lobby: Pick<LobbyCore<V, never>, 'get'>): (req: Request, res: Response, next: NextFunction, id: string) => void {
	return (req, res, next, id) => {
		const room = lobby.get(id);
		if (room !== undefined && !roomVisibleTo(req, room)) return noMatch(res);
		next();
	};
}

export interface RoomCoreHandle<V extends RoomViewCore, G = never> {
	router: Router;
	roomBody(room: V, callerId: string): RoomBody<V, G>;
	/** The SAME per-caller limiter `POST /` spends from — `rooms.ts`'s `/challenge` too, never a second budget. */
	createLimit(req: Request, res: Response): boolean;
}

export function attachRoomCore<V extends RoomViewCore, C, P extends object, G = never>(
	api: Router,
	deps: RoomCoreDeps<V, C, P, G>,
	opts: {
		beforeWildcard?(router: Router): void;
		/** Every other PATCH variant (Magic's `{ format }`/`{ mode }`) — method syntax for bivariance, like `LobbyCore`. */
		onPatch?(req: Request, res: Response, body: P, caller: CallerLike, roomId: string): void;
	} = {},
): RoomCoreHandle<V, G> {
	const { lobby, wire } = deps;
	const log = deps.log ?? jsonLogger('cardtable-rooms');
	const now = deps.now ?? Date.now;
	const joinLimiter = new MultiRateLimiter<string>(deps.joinRateLimit ?? JOIN_RATE_LIMIT);
	const seatOpLimiter = new MultiRateLimiter<string>(SEAT_OP_RATE_LIMIT);

	const roomBody = (room: V, callerId: string): RoomBody<V, G> => {
		const mine = room.members.find((m) => m.id === callerId);
		const games = deps.tableGames?.(room);
		const away = deps.away === undefined ? undefined : awayOf(room.members, deps.away);
		const inRoom = isWatchpartyRoomId(room.id) ? undefined : deps.here?.(room.id);
		const here = inRoom === undefined ? undefined : room.members.filter((m) => inRoom.has(m.id)).map((m) => m.id);
		return {
			...(deps.bodyView?.(room) ?? room),
			you: { id: callerId, leader: room.leader === callerId, ready: mine?.ready === true },
			...(games === undefined ? {} : { tableGames: games }),
			...(away === undefined ? {} : { away }),
			...(here === undefined ? {} : { here }),
		};
	};

	const rooms = Router();

	rooms.param('id', hideRoomsParam(lobby));

	rooms.get('/', (req: Request, res: Response) => {
		const me = callerOf(req).id;
		// A testing room is never offered to a non-admin, nor a friends-only room below friend.
		const offered = lobby.offered().filter((room) => roomVisibleTo(req, room));
		const pick = deps.featured?.(me) ?? null;
		const featured = pick !== null && offered.some((room) => room.id === pick.roomId) ? pick : null;
		res.json({ rooms: offered.map((room) => roomBody(room, me)), featured });
	});

	const createLimit = perCallerLimit(deps.createRateLimit === undefined ? ROOM_CREATE_RATE_LIMIT : deps.createRateLimit, 'too many new rooms; wait a little and try again', {
		act: 'room-create',
		now,
		onRefused: () => log({ event: 'room-create-refused', reason: 'rate-limited' }),
	});
	rooms.post('/', (req: Request, res: Response) => {
		const body = parseBody(wire.createRoomBody, req, res);
		if (body === null) return;
		if (!tierAdmits(lobby.minTierOf(body), edgeTierOf(req))) {
			log({ event: 'room-create-refused', reason: 'tier' });
			return res.status(403).json({ error: 'this room needs a higher tier than yours' });
		}
		if (!createLimit(req, res)) return;
		const caller = callerOf(req);
		const result = lobby.create(caller, body);
		if (!result.ok) return notDurable(res);
		deps.arrived?.(result.room.id, caller);
		res.status(201).json(roomBody(result.room, caller.id));
	});

	// The embed's front door: the room bound to the watchparty room whose game slot this is.
	rooms.post('/watchparty', (req: Request, res: Response) => {
		const body = parseBody(wire.watchpartyBindBody, req, res);
		if (body === null) return;
		const caller = callerOf(req);
		if (!lobby.isMember(watchpartyRoomId(body.room), caller.id) && !joinLimiter.allow(caller.id, 1, now())) {
			log({ event: 'room-join-refused', reason: 'rate-limited' });
			res.setHeader('Retry-After', String(Math.ceil((deps.joinRateLimit ?? JOIN_RATE_LIMIT).refillIntervalMs / 1000)));
			return res.status(429).json({ error: 'too many join attempts; wait a little and try again' });
		}
		const result = lobby.bindWatchparty(caller, body.room);
		if (!result.ok) return notDurable(res);
		deps.arrived?.(result.room.id, caller);
		res.json(roomBody(result.room, caller.id));
	});

	// The room a match was started from, for its own members only.
	rooms.get('/of-match/:matchId', (req: Request, res: Response) => {
		const matchId = String(req.params.matchId);
		const room = wire.roomIdRe.test(matchId) ? lobby.roomOfMatch(matchId) : undefined;
		const me = callerOf(req).id;
		if (room === undefined || !lobby.isMember(room.id, me) || !roomVisibleTo(req, room)) return noMatch(res);
		res.json(roomBody(room, me));
	});

	// `rooms.ts`'s own exact-path GET routes (`/challenges`) MUST register here,
	// BEFORE `GET /:id` below — a bare `:id` wildcard matches any one segment,
	// "challenges" included, and Express tries routes in registration order.
	opts.beforeWildcard?.(rooms);

	rooms.get('/:id', (req: Request, res: Response) => {
		const id = String(req.params.id);
		const room = wire.roomIdRe.test(id) ? lobby.get(id) : undefined;
		if (room === undefined) return noMatch(res);
		const me = callerOf(req).id;
		lobby.touch(id, me);
		res.json(roomBody(room, me));
	});

	rooms.post('/:id/join', (req: Request, res: Response) => {
		const body = parseBody(wire.joinRoomBody, req, res);
		if (body === null) return;
		const caller = callerOf(req);
		const id = String(req.params.id);
		// A member re-entering needs no password and spends no token.
		if (wire.roomIdRe.test(id) && lobby.isMember(id, caller.id)) {
			const again = lobby.join(id, caller);
			if (again.ok) {
				deps.arrived?.(id, caller);
				return res.json(roomBody(again.room, caller.id));
			}
		}
		if (!joinLimiter.allow(caller.id, 1, now())) {
			log({ event: 'room-join-refused', reason: 'rate-limited' });
			res.setHeader('Retry-After', String(Math.ceil((deps.joinRateLimit ?? JOIN_RATE_LIMIT).refillIntervalMs / 1000)));
			return res.status(429).json({ error: 'too many join attempts; wait a little and try again' });
		}
		if (!wire.roomIdRe.test(id)) return noMatch(res);
		const result = lobby.join(id, caller, body.password);
		if (!result.ok) {
			if (result.reason === 'not-durable') return notDurable(res);
			log({ event: 'room-join-refused', reason: 'no-match' });
			return noMatch(res);
		}
		deps.arrived?.(id, caller);
		res.json(roomBody(result.room, caller.id));
	});

	rooms.post('/:id/ready', (req: Request, res: Response) => {
		const body = parseBody(wire.readyBody, req, res);
		if (body === null) return;
		const caller = callerOf(req);
		if (!isDurableParticipantId(caller.id)) return notDurable(res, 'take part in');
		const id = String(req.params.id);
		if (!wire.roomIdRe.test(id) || !lobby.setReady(id, caller.id, body.ready)) return noMatch(res);
		const room = lobby.get(id);
		if (room === undefined) return noMatch(res);
		res.json(roomBody(room, caller.id));
	});

	// A member steps out of their own room. A tournament entrant mid-event is a drop (`forfeited`), and
	// only when they said so (`?drop=1`, the room's own "Leave tournament"): no page closing, Back or
	// "Main menu" ever drops anyone from a tournament (the operator, 2026-11-28).
	rooms.post('/:id/leave', (req: Request, res: Response) => {
		if (parseBody(wire.emptyBody, req, res) === null) return;
		const caller = callerOf(req);
		if (!isDurableParticipantId(caller.id)) return notDurable(res, 'leave');
		const id = String(req.params.id);
		if (!wire.roomIdRe.test(id)) return noMatch(res);
		if (req.query.drop !== '1' && lobby.leaveDrops(id, caller.id)) return res.status(409).json({ error: 'leaving now drops you from the tournament', reason: 'drops' });
		const result = lobby.leave(id, caller.id);
		if (!result.ok) return noMatch(res);
		if (result.forfeited !== undefined) deps.forfeited?.(id, result.forfeited.tableId, caller.id, result.forfeited.matchIds);
		res.json(roomBody(result.room, caller.id));
	});

	// The owner ends the room for everyone.
	rooms.post('/:id/close', (req: Request, res: Response) => {
		if (parseBody(wire.emptyBody, req, res) === null) return;
		const caller = callerOf(req);
		if (!isDurableParticipantId(caller.id)) return notDurable(res, 'close');
		const id = String(req.params.id);
		if (!wire.roomIdRe.test(id) || !lobby.isMember(id, caller.id)) return noMatch(res);
		const wasTesting = lobby.get(id)?.testing === true;
		const result = lobby.close(id, caller.id);
		if (!result.ok) {
			if (result.reason === 'no-room') return noMatch(res);
			return res.status(403).json({ error: 'only the room owner can close it' });
		}
		deps.closed?.(id, result.matches);
		if (wasTesting) deps.reseedTesting?.();
		res.json({ ok: true });
	});

	// An admin resets a testing room from the list without joining it.
	rooms.post('/:id/reset', (req: Request, res: Response) => {
		if (parseBody(wire.emptyBody, req, res) === null) return;
		const caller = callerOf(req);
		const id = String(req.params.id);
		if (!wire.roomIdRe.test(id) || !isAdmin(req) || lobby.get(id)?.testing !== true) return noMatch(res);
		const result = lobby.close(id, caller.id);
		if (!result.ok) return noMatch(res);
		deps.closed?.(id, result.matches);
		deps.reseedTesting?.();
		res.json({ ok: true });
	});

	/** The leader's own rate limit, spent whether the op succeeds or is refused for any reason but a bad body — a flood of refusals is still a flood. */
	const seatOpLimit = (req: Request, res: Response): boolean => {
		const caller = callerOf(req);
		if (seatOpLimiter.allow(caller.id, 1, now())) return true;
		log({ event: 'seat-op-refused', reason: 'rate-limited' });
		res.setHeader('Retry-After', String(Math.ceil(SEAT_OP_RATE_LIMIT.refillIntervalMs / 1000)));
		res.status(429).json({ error: 'too many seat changes; wait a little and try again' });
		return false;
	};

	// The leader removes a seated member to the spectator row (wave 119 §S).
	rooms.post('/:id/seats/remove', (req: Request, res: Response) => {
		const body = parseBody(removeFromSeatBody, req, res);
		if (body === null || !seatOpLimit(req, res)) return;
		const caller = callerOf(req);
		const id = String(req.params.id);
		if (!wire.roomIdRe.test(id)) return noMatch(res);
		const result = lobby.removeFromSeat(id, caller.id, body.memberId, deps.operator?.(req) === true);
		if (!result.ok) return seatOpStatus(res, result.reason);
		res.json(roomBody(result.room, caller.id));
	});

	// The leader lowers the seat count, evicting whoever holds a seat past it (wave 119 §S).
	rooms.post('/:id/seats/capacity', (req: Request, res: Response) => {
		const body = parseBody(lowerCapacityBody, req, res);
		if (body === null || !seatOpLimit(req, res)) return;
		const caller = callerOf(req);
		const id = String(req.params.id);
		if (!wire.roomIdRe.test(id)) return noMatch(res);
		const result = lobby.lowerSeatCapacity(id, caller.id, body.count, deps.operator?.(req) === true);
		if (!result.ok) return seatOpStatus(res, result.reason);
		res.json({ ...roomBody(result.room, caller.id), evicted: result.evicted });
	});

	// The leader puts the AI in a seat, evicting its human occupant first (wave 119 §S).
	rooms.post('/:id/seats/bot', (req: Request, res: Response) => {
		const body = parseBody(botReplacesHumanBody, req, res);
		if (body === null || !seatOpLimit(req, res)) return;
		const caller = callerOf(req);
		const id = String(req.params.id);
		if (!wire.roomIdRe.test(id)) return noMatch(res);
		const result = lobby.botReplacesHuman(id, caller.id, body.seat, deps.operator?.(req) === true);
		if (!result.ok) return seatOpStatus(res, result.reason);
		res.json({ ...roomBody(result.room, caller.id), evicted: result.evicted });
	});

	const seats = deps.seatRoutes;
	if (seats !== undefined) {
		// Opted in (`RoomCoreDeps.seatRoutes`): a member sits and stands; the leader closes, opens, and puts the AI in an open seat or takes it back out.
		/**
		 * One opt-in seat route. `leader`: the leader's op, so an operator (`deps.operator`) may act in
		 * the leader's place; a member's own sit and stand are not. None of these spends
		 * `SEAT_OP_RATE_LIMIT`: they touch only the caller's own seat or an open one, and a leader
		 * filling a pod with the AI makes a dozen of them in a row.
		 */
		const seatRoute = (
			path: string,
			schema: typeof sitSeatBody | typeof emptyBody | typeof closeSeatBody | typeof botReplacesHumanBody,
			leader: boolean,
			run: (id: string, callerId: string, body: never, override: boolean) => { ok: true; room: V } | { ok: false; reason: string },
		): void => {
			rooms.post(`/:id/seats/${path}`, (req: Request, res: Response) => {
				// No body at all is `{}`, as it is for every other room route.
				const read = readBody(schema, req.body ?? {});
				if (!read.ok) return void res.status(400).json({ error: read.error });
				const body = read.value;
				const caller = callerOf(req);
				const id = String(req.params.id);
				if (!wire.roomIdRe.test(id)) return noMatch(res);
				const result = run(id, caller.id, body as never, leader && deps.operator?.(req) === true);
				if (!result.ok) return seatOpStatus(res, result.reason);
				res.json(roomBody(result.room, caller.id));
			});
		};
		seatRoute('sit', sitSeatBody, false, (id, callerId, body: { seat?: number }) => seats.sitSeat(id, callerId, body.seat));
		seatRoute('stand', emptyBody, false, (id, callerId) => seats.standSeat(id, callerId));
		seatRoute('close', closeSeatBody, true, (id, callerId, body: { seat: number; closed: boolean }, override) => seats.closeSeat(id, callerId, body.seat, body.closed, override));
		seatRoute('bot-on', botReplacesHumanBody, true, (id, callerId, body: { seat: number }, override) => seats.aiSeat(id, callerId, body.seat, true, override));
		seatRoute('bot-off', botReplacesHumanBody, true, (id, callerId, body: { seat: number }, override) => seats.aiSeat(id, callerId, body.seat, false, override));
	}

	// The leader hands the room to another member, seated or watching. Spends the seat-op limit.
	rooms.post('/:id/leader', (req: Request, res: Response) => {
		const body = parseBody(removeFromSeatBody, req, res);
		if (body === null || !seatOpLimit(req, res)) return;
		const caller = callerOf(req);
		const id = String(req.params.id);
		if (!wire.roomIdRe.test(id)) return noMatch(res);
		const result = lobby.passLeader(id, caller.id, body.memberId, deps.operator?.(req) === true);
		if (!result.ok) return seatOpStatus(res, result.reason);
		res.json(roomBody(result.room, caller.id));
	});

	/**
	 * `{ gameType }` is this file's own: the game-type registry is platform. So is
	 * `{ settings }` when `deps.settings` is set: the fields are the game's
	 * declaration, the route and its refusals are everyone's. Everything else `P`
	 * can be (Magic's `{ format }`/`{ mode }`) goes to `opts.onPatch`. ONE registration either way — `route-table.json`
	 * admits `PATCH /:id` once.
	 */
	rooms.patch('/:id', (req: Request, res: Response, next: NextFunction) => {
		const v = parseBody(wire.patchRoomBody, req, res);
		if (v === null) return;
		const id = String(req.params.id);
		if (!wire.roomIdRe.test(id)) return noMatch(res);
		const settings = deps.settings;
		if (settings !== undefined && lobby.setSettings !== undefined && hasSettings(v)) {
			const me = callerOf(req).id;
			const result = lobby.setSettings(id, me, v.settings);
			if (result.ok) return void res.json(roomBody(result.room, me));
			if (result.reason === 'no-room') return noMatch(res);
			const refused = (settings.refusal ?? settingsRefusal)(result.reason);
			return void res.status(refused.status).json(refused.body);
		}
		if (!hasGameType(v)) {
			if (opts.onPatch === undefined) return next();
			opts.onPatch(req, res, v, callerOf(req), id);
			return;
		}
		const me = callerOf(req).id;
		const result = lobby.setGameType(id, me, v.gameType);
		if (!result.ok) {
			if (result.reason === 'no-room') return noMatch(res);
			if (result.reason === 'draft-started') return res.status(409).json({ error: 'this room is drafting; the game type cannot change now' });
			if (result.reason === 'mode-locked') {
				return res.status(409).json({ error: 'a game is under way or a seated player is ready; the game type cannot change now', reason: result.reason });
			}
			return res.status(403).json({ error: 'only the room leader can change the game type' });
		}
		res.json(roomBody(result.room, me));
	});

	api.use('/rooms', rooms);

	return { router: rooms, roomBody, createLimit };
}

export { bodyErrors };

/**
 * The leader's three atomic seat-op routes (wave 119 §S: remove a seated member, lower seat
 * capacity, replace a human with the AI), through a REAL express app and a real `RoomLobby` on a
 * toy room type — no Magic import, same discipline as `room/lobby.test.ts`'s own toy fixture, so
 * this proves the GENERIC route wiring (status codes, leader-only, rate limit) rather than
 * anything Magic-specific. Magic's own `http/rooms.ts`/`rooms.test.ts` (not this lane's) cover the
 * same routes mounted for real pods.
 */
import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { FileRoomStore } from '@wolffm/rooms-server/store';

import * as edgeMod from '../edge-auth.ts';
import { edgeHeaders } from '../edge-headers.testing.ts';
import * as identityMod from '../room/identity.ts';
import * as lobbyMod from '../room/lobby.ts';
import { NO_BUSY_HOOK } from '../room/room-list.ts';
import { installTelemetry, type TelemetryContext } from '../telemetry.ts';
import type { PlatformRoomView, RoomCreateInput } from '../room/lobby.ts';
import type { RoomTypeHooks } from '../room/room-type.ts';
import * as roomCoreMod from './room-core.ts';
import type { RoomCoreDeps, RoomCoreWire } from './room-core.ts';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
});

function participantIdFor(userKey: string): string {
	return identityMod.identityFromHeaders(edgeHeaders(userKey) as unknown as Parameters<typeof identityMod.identityFromHeaders>[0], 'unused');
}

/** A toy room type with four seats, big enough to prove the leader's seat ops. */
const TOY = 'toy';
interface ToyGame {
	played: number;
}
type ToyView = PlatformRoomView & { game: ToyGame };
const TOY_ROOM: RoomTypeHooks<ToyGame, RoomCreateInput> = {
	newGame: () => ({ seats: [null, null], game: { played: 0 } }),
	encode: (room) => ({ ...room.game }),
	decode: (app) => ({ seats: Array.isArray(app.seats) ? [...(app.seats as (string | null)[])] : [null, null], game: { played: 0 } }),
	restore: () => ({ dropHolds: false, game: () => ({ played: 0 }) }),
	view: (room) => ({ game: { ...room.game } }),
	// The generic default `memberSeats` reads `AI_SEAT`/`CLOSED_SEAT` as open; this fixture wants
	// its view to carry them verbatim, same reasoning as `room/lobby.test.ts`'s own TOY4 fixture.
	seatsView: (room) => [...room.seats],
	busy: NO_BUSY_HOOK,
	liveMatches: () => [],
	usesSeats: () => true,
	seatsFixed: () => false,
	seatCeiling: () => 4,
	growSeats(room, seat) {
		while (room.seats.length <= seat) room.seats = [...room.seats, null];
	},
	trimSeats(room) {
		while (room.seats.length > 2 && room.seats.at(-1) === null) room.seats = room.seats.slice(0, -1);
	},
};

/** The same toy, as a game type whose every room is friends-only (`GameTypeSpec.minTier`). */
const TOY_FRIENDS = 'toy-friends';
const TOY_FRIENDS_ROOM: RoomTypeHooks<ToyGame, RoomCreateInput> = { ...TOY_ROOM, minTier: 'friend' };

/** The same toy with sixteen seats: a draft pod's size, so a leader can fill a dozen open seats in one room. */
const TOY_POD = 'toy-pod';
const TOY_POD_ROOM: RoomTypeHooks<ToyGame, RoomCreateInput> = { ...TOY_ROOM, seatCeiling: () => 16 };

function body<T>(check: (v: unknown) => v is T): RoomCoreWire<T, never>['createRoomBody'] {
	return { safeParse: (v) => (check(v) ? { success: true, data: v } : { success: false, error: { issues: [{ code: 'invalid_type', path: [], message: 'bad body' }] } }) };
}
const EMPTY_BODY = body((v): v is object => typeof v === 'object' && v !== null);
const CREATE_BODY = body((v): v is { name: string; gameType: string } => typeof v === 'object' && v !== null && typeof (v as { name?: unknown }).name === 'string' && typeof (v as { gameType?: unknown }).gameType === 'string');
const JOIN_BODY = body((v): v is { password?: string } => typeof v === 'object' && v !== null);
const READY_BODY = body((v): v is { ready: boolean } => typeof v === 'object' && v !== null && typeof (v as { ready?: unknown }).ready === 'boolean');
const WATCHPARTY_BODY = body((v): v is { room: string } => typeof v === 'object' && v !== null && typeof (v as { room?: unknown }).room === 'string');

const ROOM_ID_RE = /^(r|wp)-[0-9a-z]+$/;

/** The real `RoomLobby<ToyView, RoomCreateInput>`. */
type ToyLobby = lobbyMod.RoomLobby<ToyView, RoomCreateInput>;

/**
 * `LobbyCore` (room-core.ts's own interface) also wants `roomOfMatch`/`setGameType` — Magic's own
 * additions, not the generic `RoomLobby`'s. Neither route under test here touches them; this
 * wraps the real lobby's own methods (so `h.lobby` in a test is still the full `RoomLobby`) with
 * the narrowest stand-in for the two `attachRoomCore` structurally needs but never calls here.
 */
function asLobbyCore(lobby: ToyLobby): import('./room-core.ts').LobbyCore<ToyView, RoomCreateInput> {
	return {
		get: lobby.get.bind(lobby),
		offered: lobby.offered.bind(lobby),
		isMember: lobby.isMember.bind(lobby),
		leaveDrops: lobby.leaveDrops.bind(lobby),
		create: lobby.create.bind(lobby),
		minTierOf: lobby.minTierOf.bind(lobby),
		join: lobby.join.bind(lobby),
		setReady: lobby.setReady.bind(lobby),
		touch: lobby.touch.bind(lobby),
		leave: lobby.leave.bind(lobby),
		close: lobby.close.bind(lobby),
		bindWatchparty: lobby.bindWatchparty.bind(lobby),
		roomOfMatch: () => undefined,
		setGameType: () => ({ ok: false, reason: 'not-supported' }),
		removeFromSeat: lobby.removeFromSeat.bind(lobby),
		lowerSeatCapacity: lobby.lowerSeatCapacity.bind(lobby),
		botReplacesHuman: lobby.botReplacesHuman.bind(lobby),
		passLeader: lobby.passLeader.bind(lobby),
	};
}

interface Harness {
	port: number;
	lobby: ToyLobby;
	close: () => Promise<void>;
}

const dirs: string[] = [];
let http: HttpServer | undefined;

async function boot(
	opts: { seatRoutes?: boolean; away?: (memberId: string) => number | null | undefined; here?: (roomId: string) => ReadonlySet<string> } & Pick<RoomCoreDeps<ToyView, RoomCreateInput, never>, 'operator' | 'audit'> = {},
): Promise<Harness> {
	const dir = await mkdtemp(join(tmpdir(), 'w119s-room-core-test-'));
	dirs.push(dir);
	const lobby = new lobbyMod.RoomLobby<ToyView, RoomCreateInput>({
		store: new FileRoomStore(dir),
		now: () => Date.now(),
		log: () => undefined,
		typeOf: (t) => {
			const hooks = t === TOY ? TOY_ROOM : t === TOY_FRIENDS ? TOY_FRIENDS_ROOM : t === TOY_POD ? TOY_POD_ROOM : undefined;
			return hooks as unknown as RoomTypeHooks<unknown, RoomCreateInput> | undefined;
		},
		watchpartyRoom: { name: 'wp', gameType: TOY },
	});
	await lobby.open();

	const app = express();
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	api.use(express.json());
	roomCoreMod.attachRoomCore(api, {
		lobby: asLobbyCore(lobby),
		...(opts.seatRoutes === true ? { seatRoutes: lobby } : {}),
		...(opts.away === undefined ? {} : { away: opts.away }),
		...(opts.here === undefined ? {} : { here: opts.here }),
		...(opts.operator === undefined ? {} : { operator: opts.operator }),
		...(opts.audit === undefined ? {} : { audit: opts.audit }),
		wire: {
			roomIdRe: ROOM_ID_RE,
			createRoomBody: CREATE_BODY,
			joinRoomBody: JOIN_BODY,
			readyBody: READY_BODY,
			emptyBody: EMPTY_BODY,
			watchpartyBindBody: WATCHPARTY_BODY,
			patchRoomBody: EMPTY_BODY as unknown as RoomCoreWire<never, never>['patchRoomBody'],
		},
	});
	app.use('/api', api);
	http = createServer(app);
	await new Promise<void>((done) => http!.listen(0, '127.0.0.1', done));
	return {
		port: (http.address() as AddressInfo).port,
		lobby,
		close: () => new Promise<void>((done) => http!.close(() => done())),
	};
}

async function get(h: Harness, path: string, headers: Record<string, string>): Promise<{ status: number; json: Record<string, unknown> }> {
	const res = await fetch(`http://127.0.0.1:${h.port}/api/rooms${path}`, { headers });
	return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function post(h: Harness, path: string, headers: Record<string, string>, bodyJson: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
	const res = await fetch(`http://127.0.0.1:${h.port}/api/rooms${path}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(bodyJson) });
	return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

afterEach(async () => {
	await http?.close();
	http = undefined;
});
afterAll(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('the leader’s seat-op routes', () => {
	/** Alice (seat 0) leads; Bob sits explicitly at seat 3, so the room grows to four seats with two held in the middle open — the shape the capacity op has to evict past, not just truncate. */
	async function fourSeatRoom(h: Harness): Promise<{ id: string; alice: string; bob: string }> {
		const alice = participantIdFor('alice');
		const bob = participantIdFor('bob');
		const made = h.lobby.create({ id: alice, name: 'alice', userId: 'u-alice' }, { name: 'room', gameType: TOY });
		if (!made.ok) throw new Error('not made');
		h.lobby.join(made.room.id, { id: bob, name: 'bob', userId: 'u-bob' });
		// `sitSeat` only ever grows the room one seat past its current length, so Bob (auto-seated
		// at 1 on joining) walks forward a seat at a time to reach 3, growing the room with him.
		expect(h.lobby.sitSeat(made.room.id, bob, 2)).toMatchObject({ ok: true });
		expect(h.lobby.sitSeat(made.room.id, bob, 3)).toMatchObject({ ok: true });
		expect(h.lobby.get(made.room.id)?.seats).toEqual([alice, null, null, bob]);
		return { id: made.room.id, alice, bob };
	}

	it('POST /:id/seats/remove: the leader evicts a seated member; a non-leader is refused 403', async () => {
		const h = await boot();
		try {
			const { id, bob } = await fourSeatRoom(h);
			const refused = await post(h, `/${id}/seats/remove`, edgeHeaders('bob'), { memberId: bob });
			expect(refused.status).toBe(403);
			const ok = await post(h, `/${id}/seats/remove`, edgeHeaders('alice'), { memberId: bob });
			expect(ok.status).toBe(200);
			// `trimSeats` drops the now-trailing-null seats back to the room's floor of two.
			expect(ok.json.seats).toEqual([h.lobby.get(id)?.members[0]?.id, null]);
			expect(h.lobby.roleOf(id, bob)).toBe('spectator');
			expect(h.lobby.isMember(id, bob)).toBe(true);
		} finally {
			await h.close();
		}
	});

	it('POST /:id/seats/capacity: the leader shrinks the room, evicting from the top; never below two seats', async () => {
		const h = await boot();
		try {
			const { id, alice, bob } = await fourSeatRoom(h);
			const lowered = await post(h, `/${id}/seats/capacity`, edgeHeaders('alice'), { count: 2 });
			expect(lowered.status).toBe(200);
			expect(lowered.json.evicted).toEqual([bob]);
			expect(h.lobby.roleOf(id, bob)).toBe('spectator');
			const tooFew = await post(h, `/${id}/seats/capacity`, edgeHeaders('alice'), { count: 1 });
			expect(tooFew.status).toBe(400);
			void alice;
		} finally {
			await h.close();
		}
	});

	it('POST /:id/seats/bot: the leader replaces a seated human with the AI', async () => {
		const h = await boot();
		try {
			const { id, bob } = await fourSeatRoom(h);
			const result = await post(h, `/${id}/seats/bot`, edgeHeaders('alice'), { seat: 3 });
			expect(result.status).toBe(200);
			expect(result.json.evicted).toBe(bob);
			expect(result.json.seats).toEqual([h.lobby.get(id)?.members[0]?.id, null, null, 'ai']);
			expect(h.lobby.roleOf(id, bob)).toBe('spectator');
		} finally {
			await h.close();
		}
	});

	it('POST /:id/leader: the leader hands the room to another member, who can then act as leader; a non-leader is refused 403', async () => {
		const h = await boot();
		try {
			const { id, alice, bob } = await fourSeatRoom(h);
			expect((await post(h, `/${id}/leader`, edgeHeaders('bob'), { memberId: bob })).status).toBe(403);
			expect((await post(h, `/${id}/leader`, edgeHeaders('alice'), { memberId: 'fk:0000000000000000' })).status).toBe(404);
			const passed = await post(h, `/${id}/leader`, edgeHeaders('alice'), { memberId: bob });
			expect(passed.status).toBe(200);
			expect(h.lobby.get(id)?.leader).toBe(bob);
			expect((await post(h, `/${id}/seats/remove`, edgeHeaders('alice'), { memberId: bob })).status).toBe(403);
			expect((await post(h, `/${id}/seats/remove`, edgeHeaders('bob'), { memberId: alice })).status).toBe(200);
		} finally {
			await h.close();
		}
	});

	it.each([
		['remove', (bob: string) => ({ memberId: bob })],
		['capacity', () => ({ count: 2 })],
		['bot', () => ({ seat: 3 })],
	] as const)('POST /:id/seats/%s is rate-limited per caller: a burst of ten, then 429', async (op, bodyFor) => {
		const h = await boot();
		try {
			const burst = roomCoreMod.SEAT_OP_RATE_LIMIT.capacity;
			const { id, bob } = await fourSeatRoom(h);
			const statuses: number[] = [];
			for (let i = 0; i < burst + 1; i++) statuses.push((await post(h, `/${id}/seats/${op}`, edgeHeaders('alice'), bodyFor(bob))).status);
			expect(statuses.slice(0, burst)).not.toContain(429);
			expect(statuses[burst]).toBe(429);
		} finally {
			await h.close();
		}
	});

	it('a join flood past JOIN_RATE_LIMIT and a seat-op burst past SEAT_OP_RATE_LIMIT each post `rate-limited`, named by act, with their 429 words', async () => {
		const reports: Array<[string, TelemetryContext]> = [];
		installTelemetry((event, context) => reports.push([event, context]));
		const h = await boot();
		try {
			const { id, bob } = await fourSeatRoom(h);
			const joins: Array<{ status: number; json: Record<string, unknown> }> = [];
			for (let i = 0; i <= roomCoreMod.JOIN_RATE_LIMIT.capacity; i++) joins.push(await post(h, '/r-nosuchroom/join', edgeHeaders('dave'), {}));
			const seatOps: Array<{ status: number; json: Record<string, unknown> }> = [];
			for (let i = 0; i <= roomCoreMod.SEAT_OP_RATE_LIMIT.capacity; i++) seatOps.push(await post(h, `/${id}/seats/remove`, edgeHeaders('alice'), { memberId: bob }));
			expect([joins.at(-1), seatOps.at(-1)]).toEqual([
				{ status: 429, json: { error: 'too many join attempts; wait a little and try again' } },
				{ status: 429, json: { error: 'too many seat changes; wait a little and try again' } },
			]);
			const limited = reports.filter(([event]) => event === 'rate-limited').map(([, context]) => [context.act, context.userId]);
			expect(limited).toEqual([
				['room-join', 'user-dave'],
				['seat-op', 'user-alice'],
			]);
		} finally {
			installTelemetry(() => {});
			await h.close();
		}
	});
});

describe('who is away', () => {
	it('the room body names each member with no screen open and when they were last seen; one here is not named', async () => {
		const alice = participantIdFor('alice');
		const bob = participantIdFor('bob');
		const carol = participantIdFor('carol');
		const seen: Record<string, number | null | undefined> = { [alice]: undefined, [bob]: Date.UTC(2026, 10, 19, 1), [carol]: null };
		const h = await boot({ away: (id) => seen[id] });
		try {
			const made = h.lobby.create({ id: alice, name: 'alice', userId: 'u-alice' }, { name: 'room', gameType: TOY });
			if (!made.ok) throw new Error('not made');
			h.lobby.join(made.room.id, { id: bob, name: 'bob', userId: 'u-bob' });
			h.lobby.join(made.room.id, { id: carol, name: 'carol', userId: 'u-carol' });
			const res = await fetch(`http://127.0.0.1:${h.port}/api/rooms/${made.room.id}`, { headers: edgeHeaders('alice') });
			expect(((await res.json()) as { away: unknown }).away).toEqual({ [bob]: '2026-11-19T01:00:00.000Z', [carol]: null });
		} finally {
			await h.close();
		}
	});
});

describe('who is in the room now', () => {
	it('the room body lists the members connected to the room, in the room’s order; a connection that is no member’s is not listed', async () => {
		const [alice, bob, carol] = [participantIdFor('alice'), participantIdFor('bob'), participantIdFor('carol')];
		const h = await boot({ here: () => new Set([carol, alice, participantIdFor('passer-by')]) });
		try {
			const made = h.lobby.create({ id: alice, name: 'alice', userId: 'u-alice' }, { name: 'room', gameType: TOY });
			if (!made.ok) throw new Error('not made');
			h.lobby.join(made.room.id, { id: bob, name: 'bob', userId: 'u-bob' });
			h.lobby.join(made.room.id, { id: carol, name: 'carol', userId: 'u-carol' });
			const res = await fetch(`http://127.0.0.1:${h.port}/api/rooms/${made.room.id}`, { headers: edgeHeaders('alice') });
			expect(((await res.json()) as { here: unknown }).here).toEqual([alice, carol]);
		} finally {
			await h.close();
		}
	});

	it('a room watchparty draws carries no `here`: its roster is watchparty’s, and this server cannot say', async () => {
		const h = await boot({ here: () => new Set() });
		try {
			const bound = h.lobby.bindWatchparty({ id: participantIdFor('alice'), name: 'alice', userId: 'u-alice' }, 'some-watchparty-room');
			if (!bound.ok) throw new Error('not bound');
			const res = await fetch(`http://127.0.0.1:${h.port}/api/rooms/${bound.room.id}`, { headers: edgeHeaders('alice') });
			expect(res.status).toBe(200);
			expect((await res.json()) as object).not.toHaveProperty('here');
		} finally {
			await h.close();
		}
	});
});

describe('the opt-in seat routes (`seatRoutes`)', () => {
	it('are absent unless a lobby is handed in', async () => {
		const h = await boot();
		try {
			const made = h.lobby.create({ id: participantIdFor('alice'), name: 'alice', userId: 'u-alice' }, { name: 'room', gameType: TOY });
			if (!made.ok) throw new Error('not made');
			const res = await fetch(`http://127.0.0.1:${h.port}/api/rooms/${made.room.id}/seats/stand`, { method: 'POST', headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' }, body: '{}' });
			expect(res.status).toBe(404);
		} finally {
			await h.close();
		}
	});

	it('sit, stand, close/open and bot-off, each answering the room; the leader’s two refused to anyone else', async () => {
		const h = await boot({ seatRoutes: true });
		try {
			const alice = participantIdFor('alice');
			const bob = participantIdFor('bob');
			const made = h.lobby.create({ id: alice, name: 'alice', userId: 'u-alice' }, { name: 'room', gameType: TOY });
			if (!made.ok) throw new Error('not made');
			const id = made.room.id;
			h.lobby.join(id, { id: bob, name: 'bob', userId: 'u-bob' });
			expect(h.lobby.get(id)?.seats).toEqual([alice, bob]);

			const stood = await post(h, `/${id}/seats/stand`, edgeHeaders('bob'), {});
			expect(stood.status).toBe(200);
			expect(stood.json.seats).toEqual([alice, null]);
			const sat = await post(h, `/${id}/seats/sit`, edgeHeaders('bob'), { seat: 1 });
			expect(sat.json.seats).toEqual([alice, bob]);
			expect((await post(h, `/${id}/seats/sit`, edgeHeaders('bob'), { seat: -1 })).status).toBe(400);

			// Sitting one past the last grows the room; the leader closes that seat and opens it again.
			await post(h, `/${id}/seats/sit`, edgeHeaders('bob'), { seat: 2 });
			expect((await post(h, `/${id}/seats/close`, edgeHeaders('bob'), { seat: 1, closed: true })).status).toBe(403);
			const closed = await post(h, `/${id}/seats/close`, edgeHeaders('alice'), { seat: 1, closed: true });
			expect(closed.json.seats).toEqual([alice, 'closed', bob]);
			const opened = await post(h, `/${id}/seats/close`, edgeHeaders('alice'), { seat: 1, closed: false });
			expect(opened.json.seats).toEqual([alice, null, bob]);

			// The AI in (room-core's `seats/bot`) and back out.
			await post(h, `/${id}/seats/bot`, edgeHeaders('alice'), { seat: 1 });
			expect(h.lobby.get(id)?.seats).toEqual([alice, 'ai', bob]);
			expect((await post(h, `/${id}/seats/bot-off`, edgeHeaders('bob'), { seat: 1 })).status).toBe(403);
			const off = await post(h, `/${id}/seats/bot-off`, edgeHeaders('alice'), { seat: 1 });
			expect(off.status).toBe(200);
			expect(off.json.seats).toEqual([alice, null, bob]);
		} finally {
			await h.close();
		}
	});
});

describe('a malformed room id', () => {
	it('is the no-such-room 404 on every `:id` route, answered before the body is read', async () => {
		const h = await boot({ seatRoutes: true });
		try {
			// Every body but those of the routes that take any object is one its route refuses 400 on a
			// real room id: the id's own 404 comes first.
			const routes: [string, string, unknown][] = [
				['GET', '', undefined],
				['POST', '/join', {}],
				['POST', '/ready', {}],
				['POST', '/leave', {}],
				['POST', '/close', {}],
				['POST', '/reset', {}],
				['POST', '/seats/remove', {}],
				['POST', '/seats/capacity', {}],
				['POST', '/seats/bot', {}],
				['POST', '/seats/sit', { seat: -1 }],
				['POST', '/seats/close', {}],
				['POST', '/leader', {}],
				['PATCH', '', {}],
			];
			for (const [method, path, bodyJson] of routes) {
				const res = await fetch(`http://127.0.0.1:${h.port}/api/rooms/NOT_AN_ID${path}`, {
					method,
					headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
					...(bodyJson === undefined ? {} : { body: JSON.stringify(bodyJson) }),
				});
				expect([`${method} ${path}`, res.status, await res.json()]).toEqual([`${method} ${path}`, 404, roomCoreMod.NO_MATCH]);
			}
		} finally {
			await h.close();
		}
	});
});

describe('the leader setting up open seats', () => {
	it('bot-on, bot-off and close/open never spend the seat-op limit: a dozen AI seats and more, every one 200, and the burst is still whole', async () => {
		const h = await boot({ seatRoutes: true });
		try {
			const alice = participantIdFor('alice');
			const bob = participantIdFor('bob');
			const made = h.lobby.create({ id: alice, name: 'alice', userId: 'u-alice' }, { name: 'pod', gameType: TOY_POD });
			if (!made.ok) throw new Error('not made');
			const id = made.room.id;
			const statuses: number[] = [];
			const setup = async (path: string, bodyJson: unknown): Promise<void> => {
				statuses.push((await post(h, `/${id}/seats/${path}`, edgeHeaders('alice'), bodyJson)).status);
			};
			for (let seat = 1; seat <= 12; seat++) await setup('bot-on', { seat });
			for (let seat = 1; seat <= 4; seat++) await setup('bot-off', { seat });
			for (let seat = 1; seat <= 4; seat++) await setup('close', { seat, closed: true });
			for (let seat = 1; seat <= 4; seat++) await setup('close', { seat, closed: false });
			expect(statuses).toEqual(Array.from({ length: 24 }, () => 200));
			expect(h.lobby.get(id)?.seats).toEqual([alice, null, null, null, null, ...Array.from({ length: 8 }, () => 'ai')]);

			// None of that spent a token: the ops that act on another person still get exactly the burst.
			h.lobby.join(id, { id: bob, name: 'bob', userId: 'u-bob' });
			const burst = roomCoreMod.SEAT_OP_RATE_LIMIT.capacity;
			const removes: number[] = [];
			for (let i = 0; i < burst + 1; i++) removes.push((await post(h, `/${id}/seats/remove`, edgeHeaders('alice'), { memberId: bob })).status);
			expect(removes.slice(0, burst)).not.toContain(429);
			expect(removes[burst]).toBe(429);
		} finally {
			await h.close();
		}
	});
});

describe('the seat routes’ refusals and the AI on an open seat', () => {
	it('a taken seat is 409 with its reason; a stand with no body stands; bot-on seats the AI only on an open seat, the leader’s', async () => {
		const h = await boot({ seatRoutes: true });
		try {
			const alice = participantIdFor('alice');
			const bob = participantIdFor('bob');
			const made = h.lobby.create({ id: alice, name: 'alice', userId: 'u-alice' }, { name: 'room', gameType: TOY });
			if (!made.ok) throw new Error('not made');
			const id = made.room.id;
			h.lobby.join(id, { id: bob, name: 'bob', userId: 'u-bob' });

			const taken = await post(h, `/${id}/seats/sit`, edgeHeaders('bob'), { seat: 0 });
			expect(taken.status).toBe(409);
			expect(taken.json.error).toBe('that seat is already taken');
			const res = await fetch(`http://127.0.0.1:${h.port}/api/rooms/${id}/seats/stand`, { method: 'POST', headers: edgeHeaders('bob') });
			expect(res.status).toBe(200);
			expect(h.lobby.get(id)?.seats).toEqual([alice, null]);

			expect((await post(h, `/${id}/seats/bot-on`, edgeHeaders('bob'), { seat: 1 })).status).toBe(403);
			const on = await post(h, `/${id}/seats/bot-on`, edgeHeaders('alice'), { seat: 1 });
			expect(on.status).toBe(200);
			expect(on.json.seats).toEqual([alice, 'ai']);
			expect((await post(h, `/${id}/seats/bot-on`, edgeHeaders('alice'), { seat: 0 })).status).toBe(409);
		} finally {
			await h.close();
		}
	});
});

describe('an operator’s seat ops are audited (`audit`)', () => {
	interface Audit {
		act: string;
		roomId: string;
		outcome: Record<string, unknown>;
	}
	/** Alice leads, Bob sits at 1; anyone the edge names admin is an operator, and every `audit` call is kept. */
	async function audited(): Promise<{ h: Harness; id: string; alice: string; bob: string; audits: Audit[] }> {
		const audits: Audit[] = [];
		const h = await boot({ seatRoutes: true, operator: (req) => req.headers['x-hadoku-tier'] === 'admin', audit: (_req, act, roomId, outcome) => void audits.push({ act, roomId, outcome }) });
		const alice = participantIdFor('alice');
		const bob = participantIdFor('bob');
		const made = h.lobby.create({ id: alice, name: 'alice', userId: 'u-alice' }, { name: 'room', gameType: TOY });
		if (!made.ok) throw new Error('not made');
		h.lobby.join(made.room.id, { id: bob, name: 'bob', userId: 'u-bob' });
		expect(h.lobby.get(made.room.id)?.seats).toEqual([alice, bob]);
		return { h, id: made.room.id, alice, bob, audits };
	}

	it('an override calls `audit` once with the act, the body and the outcome, done or refused', async () => {
		const { h, id, bob, audits } = await audited();
		try {
			expect((await post(h, `/${id}/seats/remove`, edgeHeaders('carol', 'admin'), { memberId: bob })).status).toBe(200);
			expect(audits).toEqual([{ act: 'seats-remove', roomId: id, outcome: { memberId: bob, ok: true } }]);
			expect((await post(h, `/${id}/seats/bot-on`, edgeHeaders('carol', 'admin'), { seat: 0 })).status).toBe(409);
			expect(audits.slice(1)).toEqual([{ act: 'seats-bot-on', roomId: id, outcome: { seat: 0, ok: false, reason: 'seat-taken' } }]);
		} finally {
			await h.close();
		}
	});

	it('a leader’s own act is not audited, nor a member’s sit', async () => {
		const { h, id, bob, audits } = await audited();
		try {
			expect((await post(h, `/${id}/seats/remove`, edgeHeaders('alice'), { memberId: bob })).status).toBe(200);
			expect((await post(h, `/${id}/seats/bot-on`, edgeHeaders('alice'), { seat: 1 })).status).toBe(200);
			// An operator sitting in a room they are in is a member's own act, not an override.
			const carol = participantIdFor('carol');
			h.lobby.join(id, { id: carol, name: 'carol', userId: 'u-carol' });
			expect((await post(h, `/${id}/seats/stand`, edgeHeaders('carol', 'admin'), {})).status).toBe(200);
			expect((await post(h, `/${id}/seats/sit`, edgeHeaders('carol', 'admin'), {})).status).toBe(200);
			expect(audits).toEqual([]);
		} finally {
			await h.close();
		}
	});
});

describe('a friends-only room (`minTier`)', () => {
	const listed = async (h: Harness, headers: Record<string, string>): Promise<string[]> => ((await get(h, '/', headers)).json.rooms as { id: string }[]).map((r) => r.id);

	it('is made only by a caller the edge names friend or above — a member is refused, though cardtable otherwise treats a member as a friend', async () => {
		const h = await boot();
		try {
			const refused = await post(h, '/', edgeHeaders('mia', 'member'), { name: 'friends', gameType: TOY, minTier: 'friend' });
			expect(refused.status).toBe(403);
			expect(h.lobby.offered()).toEqual([]);
			const made = await post(h, '/', edgeHeaders('fred'), { name: 'friends', gameType: TOY, minTier: 'friend' });
			expect(made.status).toBe(201);
			expect(made.json.minTier).toBe('friend');
			const open = await post(h, '/', edgeHeaders('mia', 'member'), { name: 'open', gameType: TOY });
			expect(open.status).toBe(201);
			expect(open.json).not.toHaveProperty('minTier');
		} finally {
			await h.close();
		}
	});

	it('does not exist below friend: not listed, 404 to read or join; a friend and an admin see it and join', async () => {
		const h = await boot();
		try {
			const made = await post(h, '/', edgeHeaders('fred'), { name: 'friends', gameType: TOY, minTier: 'friend' });
			const id = made.json.id as string;
			// The app's own floor here is friend, which a member passes (`tierOf` promotes them); the room's does not.
			const mia = edgeHeaders('mia', 'member');
			expect(await listed(h, mia)).toEqual([]);
			expect((await get(h, `/${id}`, mia)).status).toBe(404);
			expect((await post(h, `/${id}/join`, mia, {})).status).toBe(404);
			expect(h.lobby.isMember(id, participantIdFor('mia'))).toBe(false);
			expect(await listed(h, edgeHeaders('fran'))).toEqual([id]);
			expect((await post(h, `/${id}/join`, edgeHeaders('fran'), {})).status).toBe(200);
			expect((await post(h, `/${id}/join`, edgeHeaders('ada', 'admin'), {})).status).toBe(200);
		} finally {
			await h.close();
		}
	});

	it("a game type's own floor makes every room of it friends-only, whatever the body says", async () => {
		const h = await boot();
		try {
			expect((await post(h, '/', edgeHeaders('mia', 'member'), { name: 'x', gameType: TOY_FRIENDS })).status).toBe(403);
			const made = await post(h, '/', edgeHeaders('fred'), { name: 'x', gameType: TOY_FRIENDS });
			expect(made.status).toBe(201);
			expect(made.json.minTier).toBe('friend');
			expect(await listed(h, edgeHeaders('mia', 'member'))).toEqual([]);
		} finally {
			await h.close();
		}
	});

	it('keeps its floor across a restart', async () => {
		const h = await boot();
		try {
			const made = await post(h, '/', edgeHeaders('fred'), { name: 'friends', gameType: TOY, minTier: 'friend' });
			const id = made.json.id as string;
			const again = new lobbyMod.RoomLobby<ToyView, RoomCreateInput>({
				store: new FileRoomStore(dirs.at(-1)!),
				now: () => Date.now(),
				log: () => undefined,
				typeOf: (t) => (t === TOY ? (TOY_ROOM as unknown as RoomTypeHooks<unknown, RoomCreateInput>) : undefined),
				watchpartyRoom: { name: 'wp', gameType: TOY },
			});
			await again.open();
			expect(again.get(id)?.minTier).toBe('friend');
		} finally {
			await h.close();
		}
	});
});

describe('`refuse`', () => {
	/** One route that refuses with whatever status and error the query names, and otherwise answers `{ ok: true }`. */
	async function refusing(): Promise<{ port: number; close: () => Promise<void> }> {
		const app = express();
		app.get('/x', (req, res) => {
			const status = Number(req.query.status);
			if (Number.isInteger(status)) return roomCoreMod.refuse(res, status, String(req.query.error));
			res.json({ ok: true });
		});
		app.get('/bad', (_req, res) => {
			roomCoreMod.badRequest(res, 'count must be an integer');
		});
		const server = createServer(app);
		await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
		return { port: (server.address() as AddressInfo).port, close: () => new Promise<void>((done) => server.close(() => done())) };
	}

	it('answers the status it is given with a JSON body of exactly `{ error }`, and the handler that returns it stops there', async () => {
		const s = await refusing();
		try {
			const res = await fetch(`http://127.0.0.1:${s.port}/x?status=409&error=${encodeURIComponent('that seat is already taken')}`);
			expect(res.status).toBe(409);
			expect(res.headers.get('content-type')).toMatch(/^application\/json/);
			expect(await res.json()).toStrictEqual({ error: 'that seat is already taken' });
			const forbidden = await fetch(`http://127.0.0.1:${s.port}/x?status=403&error=no`);
			expect([forbidden.status, await forbidden.json()]).toStrictEqual([403, { error: 'no' }]);
			const passed = await fetch(`http://127.0.0.1:${s.port}/x`);
			expect([passed.status, await passed.json()]).toStrictEqual([200, { ok: true }]);
		} finally {
			await s.close();
		}
	});

	it('is what `badRequest` answers at 400', async () => {
		const s = await refusing();
		try {
			const res = await fetch(`http://127.0.0.1:${s.port}/bad`);
			expect([res.status, await res.json()]).toStrictEqual([400, { error: 'count must be an integer' }]);
		} finally {
			await s.close();
		}
	});
});

describe('`refusalsOf`', () => {
	/** One route that refuses with the reason its query names, through `table`. */
	async function refusingBy(table: roomCoreMod.Refusals, opts?: { sayReason?: boolean }): Promise<{ answer: (reason: string) => Promise<[number, unknown]>; close: () => Promise<void> }> {
		const refuse = roomCoreMod.refusalsOf(table, opts);
		const app = express();
		app.get('/x', (req, res) => refuse(res, String(req.query.reason)));
		const server = createServer(app);
		await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
		const port = (server.address() as AddressInfo).port;
		return {
			answer: async (reason) => {
				const res = await fetch(`http://127.0.0.1:${port}/x?reason=${encodeURIComponent(reason)}`);
				return [res.status, await res.json()];
			},
			close: () => new Promise<void>((done) => server.close(() => done())),
		};
	}

	it('answers a named reason by the table, any other by its default, and a room that is not the caller\'s as NO_MATCH whatever the table says', async () => {
		const s = await refusingBy({
			'not-leader': [403, 'only the room leader can do that'],
			'not-member': [403, 'a table never answers this'],
			'no-room': [410, 'nor this'],
			'*': [409, 'not now'],
		});
		try {
			expect(await s.answer('not-leader')).toStrictEqual([403, { error: 'only the room leader can do that' }]);
			expect(await s.answer('seat-taken')).toStrictEqual([409, { error: 'not now' }]);
			for (const reason of ['no-room', 'not-member', 'target-not-member']) expect(await s.answer(reason), reason).toStrictEqual([404, roomCoreMod.NO_MATCH]);
		} finally {
			await s.close();
		}
	});

	it('a default with no words says the reason; `sayReason` adds the reason beside the words', async () => {
		const plain = await refusingBy({ '*': [409] });
		const said = await refusingBy({ taken: [409, 'that deck is already taken'], '*': [409] }, { sayReason: true });
		try {
			expect(await plain.answer('no-clock')).toStrictEqual([409, { error: 'no-clock' }]);
			expect(await said.answer('taken')).toStrictEqual([409, { error: 'that deck is already taken', reason: 'taken' }]);
			expect(await said.answer('played')).toStrictEqual([409, { error: 'played', reason: 'played' }]);
		} finally {
			await plain.close();
			await said.close();
		}
	});
});

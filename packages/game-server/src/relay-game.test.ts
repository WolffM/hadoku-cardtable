/**
 * `startRelayGame`, booted for real: a toy relay game on a free port with its own temp dirs,
 * driven over HTTP the way a page drives it. What a game gets from the kit and no code of its own.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_EDGE_SECRET } from './edge-headers.testing.ts';
import { httpCall } from './http-call.testing.ts';
import { PAGE_LOAD_RATE_LIMIT } from './http/page.ts';
import { relayMatches } from './play/runtimes/relay-match.ts';
import { startRelayGame, type RelayGameState } from './relay-game.ts';
import type { GameServer } from '@hadoku/service-kernel/server';
import type { UserDocShape } from './users/store.ts';
import { testSocket } from './listen.testing.ts';

// Sealed, so the account-erase hook (the edge's seal only) answers as it does in production.
vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
});

/** The toy game's per-account document: one remembered word. */
type ToyDoc = { word: string | null };
const TOY_DOC: UserDocShape<ToyDoc> = {
	empty: () => ({ word: null }),
	parse: (raw) => ({ word: typeof (raw as ToyDoc).word === 'string' ? (raw as ToyDoc).word : null }),
	merge: (from, into) => ({ word: into.word ?? from.word }),
};

let root: string;
let server: GameServer<Record<string, never>, RelayGameState<ToyDoc>>;
let base: string;
/** The seats the last result was built from: who the server says sits where. */
let lastResultSeats: readonly { clientId: string; kind: string }[] = [];

const asMember = (user: string) => ({ 'x-edge-auth': TEST_EDGE_SECRET, 'x-hadoku-tier': 'friend', 'x-user-id': user, 'content-type': 'application/json' });

const call = (method: string, path: string, user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', body?: unknown) => httpCall(base, method, path, { as: null, body, headers: asMember(user) });

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), 'relay-game-'));
	const web = join(root, 'web');
	mkdirSync(web, { recursive: true });
	writeFileSync(join(web, 'index.html'), '<!doctype html><script type="module" src="/toy/assets/app.js"></script>');
	const game = join(root, 'game');
	mkdirSync(game, { recursive: true });
	writeFileSync(join(game, 'index.html'), 'the game');
	server = await startRelayGame({
		id: 'toy',
		name: 'Toy',
		envPrefix: 'TOYRELAY',
		root,
		repoRoot: root,
		defaults: { BASE_PREFIX: '/toy', WEB_DIR: 'web', ROOMS_DIR: 'rooms', LOG_DIR: 'logs', MIN_TIER: 'friend' },
		participantDomain: 'hadoku.toy-relay.participant.test',
		gameType: 'toy',
		roomIdRe: /^r-[0-9a-f]{12}$/,
		seats: { seats: 2, max: 4, relaySeats: 4 },
		statics: [
			{ path: '/game', dir: game, missing: 'no game', health: { field: 'game', problem: 'no game bundle' } },
			{ path: '/extra', dir: join(root, 'nowhere'), missing: 'not built yet' },
		],
		results: {
			toReport: (raw, ctx) => {
				lastResultSeats = ctx.seats;
				return raw === 'bad'
					? { ok: false, reason: 'bad-result' }
					: { ok: true, report: { matchId: ctx.matchId, roomId: ctx.roomId, endedAt: ctx.endedAt, attrs: {}, counters: {}, seats: [] } };
			},
		},
		users: TOY_DOC,
		kernel: { port: 0, signals: false, handover: null, exit: () => {} },
	});
	base = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
	await server.shutdown('test');
	rmSync(root, { recursive: true, force: true });
});

describe('startRelayGame', () => {
	it('answers /health with the game’s own fields, and serves the page and its static directories', async () => {
		const health = await call('GET', '/health');
		expect(health.status).toBe(200);
		expect(health.body).toMatchObject({ status: 'ok', service: 'toy', game: 'built', rooms: 0 });
		expect((await call('GET', '/game/')).text).toBe('the game');
		expect(await call('GET', '/extra/x')).toMatchObject({ status: 503, text: 'not built yet' });
		expect((await call('GET', '/some/client/route')).text).toContain('/toy/assets/app.js');
	});

	it('refuses one caller loading the page in a loop, and nobody else', async () => {
		const looper = '12121212-1212-4121-8121-121212121212';
		const statuses: number[] = [];
		for (let i = 0; i <= PAGE_LOAD_RATE_LIMIT.capacity; i++) statuses.push((await call('GET', '/some/client/route', looper)).status);
		expect(statuses).toEqual([...Array.from({ length: PAGE_LOAD_RATE_LIMIT.capacity }, () => 200), 429]);
		expect((await call('GET', '/some/client/route', '13131313-1313-4131-8131-131313131313')).status).toBe(200);
	});

	it('makes rooms with marked seats that keep one open, and names each bot', async () => {
		const made = await call('POST', '/api/rooms', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { name: 'Toy night', gameType: 'toy' });
		expect(made.status).toBe(201);
		const id = made.body.id as string;
		expect(made.body.seats).toHaveLength(2);
		const bot = await call('POST', `/api/rooms/${id}/seats/bot`, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { seat: 1 });
		expect(bot.status).toBe(200);
		// Every seat taken: a third opens by itself.
		expect(bot.body.seats).toEqual([made.body.you && (made.body.you as { id: string }).id, 'ai', null]);
		const persona = (bot.body.aiSeats as ({ name: string } | null)[])[1];
		expect(typeof persona?.name).toBe('string');
		const off = await call('POST', `/api/rooms/${id}/seats/bot-off`, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { seat: 1 });
		expect(off.body.seats).toHaveLength(2);
		expect((await call('GET', '/health')).body.rooms).toBe(1);
	});

	it('a Start answers the room with the pending countdown; a non-member is told no such room', async () => {
		const made = await call('POST', '/api/rooms', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', { name: 'Start', gameType: 'toy' });
		const id = made.body.id as string;
		expect((await call('POST', `/api/rooms/${id}/start`, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', {})).status).toBe(404);
		const started = await call('POST', `/api/rooms/${id}/start`, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', {});
		expect(started.status).toBe(200);
		expect(started.body.start).toMatchObject({ hostId: (made.body.you as { id: string }).id });
		expect((started.body.start as { startsInMs: number }).startsInMs).toBeGreaterThan(0);
	});

	it('a Start pings the room’s watchers: a pending start is no lobby write, so nothing else would', async () => {
		const made = await call('POST', '/api/rooms', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', { name: 'Feed', gameType: 'toy' });
		const id = made.body.id as string;
		const socket = testSocket(base, { transports: ['websocket'], headers: asMember('cccccccc-cccc-4ccc-8ccc-cccccccccccc') });
		try {
			const heard: unknown[] = [];
			socket.on('room-feed:changed', (m: unknown) => heard.push(m));
			await new Promise<void>((resolve, reject) => {
				socket.on('connect', () => resolve());
				socket.on('connect_error', reject);
			});
			await socket.timeout(3000).emitWithAck('room-feed:watch', { rooms: [id], list: false });
			heard.length = 0;
			expect((await call('POST', `/api/rooms/${id}/start`, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', {})).status).toBe(200);
			await expect.poll(() => heard, { timeout: 3000 }).toContainEqual({ room: id });
		} finally {
			socket.close();
		}
	});

	it('takes a seated player’s round result, and refuses one without its round id', async () => {
		const made = await call('POST', '/api/rooms', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', { name: 'Results', gameType: 'toy' });
		const id = made.body.id as string;
		expect((await call('POST', `/api/rooms/${id}/result`, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', { result: {} })).status).toBe(400);
		expect((await call('POST', `/api/rooms/${id}/result`, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', { matchId: 'm-round-0001', result: 'bad' })).status).toBe(400);
		expect((await call('POST', `/api/rooms/${id}/result`, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', { matchId: 'm-round-0002', result: {} })).status).toBe(200);
	});

	it("holds a /room connection's friend key only while its participant is connected or in a room", async () => {
		const [member, passer] = ['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'ffffffff-ffff-4fff-8fff-ffffffffffff'];
		const made = await call('POST', '/api/rooms', member, { name: 'Keys', gameType: 'toy' });
		const id = made.body.id as string;
		const connect = async (user: string, key: string) => {
			const socket = testSocket(base, { namespace: '/room', transports: ['websocket'], headers: { ...asMember(user), 'x-user-key': key } });
			await new Promise<void>((resolve, reject) => {
				socket.on('connect', () => resolve());
				socket.on('connect_error', reject);
			});
			return socket;
		};
		const keys = () => [...server.state.userKeys.values()].filter((k) => k.startsWith('keys-test-')).sort();
		const sockets = [await connect(member, 'keys-test-member'), await connect(passer, 'keys-test-passer')];
		await expect.poll(keys, { timeout: 3000 }).toEqual(['keys-test-member', 'keys-test-passer']);
		for (const socket of sockets) socket.close();
		await expect.poll(keys, { timeout: 3000 }).toEqual(['keys-test-member']);
		expect((await call('POST', `/api/rooms/${id}/close`, member, {})).status).toBe(200);
		await expect.poll(keys, { timeout: 3000 }).toEqual([]);
	});

	it('learns a friend key from an api request and a match handshake, not only /room: an embed opens no /room socket', async () => {
		// Two embedded players (watchparty draws the room, so neither opens /room): one joins over
		// the api, the other only connects to the match. Both are signed-in seats in the result.
		const [leader, guestOfLeader] = ['12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '12345678-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
		const keyed = (user: string, key: string) => ({ ...asMember(user), 'x-user-key': key });
		const made = await httpCall(base, 'POST', '/api/rooms', { as: null, body: { name: 'Embedded', gameType: 'toy' }, headers: keyed(leader, 'keys-embed-leader') });
		const id = made.body.id as string;
		const joined = await httpCall(base, 'POST', `/api/rooms/${id}/join`, { as: null, body: {}, headers: asMember(guestOfLeader) });
		expect(joined.status).toBe(200);
		const socket = testSocket(base, { transports: ['websocket'], headers: keyed(guestOfLeader, 'keys-embed-joiner') });
		try {
			await new Promise<void>((resolve, reject) => {
				socket.on('connect', () => resolve());
				socket.on('connect_error', reject);
			});
			const keys = () => [...server.state.userKeys.values()].filter((k) => k.startsWith('keys-embed-')).sort();
			await expect.poll(keys, { timeout: 3000 }).toEqual(['keys-embed-joiner', 'keys-embed-leader']);
			const room = await call('GET', `/api/rooms/${id}`, leader);
			const seats = (room.body.seats as (string | null)[]).filter((s): s is string => typeof s === 'string' && s !== 'ai');
			expect(seats).toHaveLength(2);
			expect((await call('POST', `/api/rooms/${id}/result`, leader, { matchId: 'm-embed-0001', result: {} })).status).toBe(200);
			expect(lastResultSeats.map((s) => s.kind)).toEqual(['user', 'user']);
		} finally {
			socket.close();
		}
	});

	it('learns no key the edge did not vouch for', async () => {
		const forger = '12345678-cccc-4ccc-8ccc-cccccccccccc';
		const forged = { 'x-hadoku-tier': 'friend', 'x-user-id': forger, 'x-user-key': 'keys-forged', 'content-type': 'application/json' };
		await httpCall(base, 'GET', '/api/rooms', { as: null, headers: forged });
		await httpCall(base, 'GET', '/api/rooms', { as: null, headers: { ...asMember(forger), 'x-edge-auth': 'not-the-secret', 'x-user-key': 'keys-forged' } });
		expect([...server.state.userKeys.values()]).not.toContain('keys-forged');
	});

	it('takes a password as long as every room form allows, at create and join, and refuses a name with a control character', async () => {
		const owner = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
		const password = 'p'.repeat(150);
		const made = await call('POST', '/api/rooms', owner, { name: 'Long password', gameType: 'toy', password });
		expect(made.status).toBe(201);
		expect(made.body.locked).toBe(true);
		expect((await call('POST', `/api/rooms/${made.body.id as string}/join`, 'ffffffff-ffff-4fff-8fff-ffffffffffff', { password })).status).toBe(200);
		const bell = await call('POST', '/api/rooms', owner, { name: 'Bell\u0007', gameType: 'toy' });
		expect([bell.status, bell.body]).toEqual([400, { error: 'name must not contain control characters' }]);
	});

	it("a closed room's relay match is let go", async () => {
		const made = await call('POST', '/api/rooms', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', { name: 'Gone', gameType: 'toy' });
		const id = made.body.id as string;
		expect(relayMatches.get(id)).toBeDefined();
		expect((await call('POST', `/api/rooms/${id}/close`, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', {})).status).toBe(200);
		expect(relayMatches.get(id)).toBeUndefined();
	});

	it('keeps each account’s document under the data dir, and erases it with the account', async () => {
		const userId = 'abababab-abab-4bab-8bab-abababababab';
		await server.state.users?.update(userId, (doc) => ({ ...doc, word: 'kept' }));
		expect(await server.state.users?.get(userId)).toEqual({ word: 'kept' });
		const file = join(root, 'data', 'users', `${userId}.json`);
		expect(existsSync(file)).toBe(true);
		const erased = await fetch(`${base}/api/_account/erase`, { method: 'POST', headers: { 'x-edge-auth': TEST_EDGE_SECRET, 'x-user-id': userId } });
		expect(await erased.json()).toMatchObject({ erased: { users: 1 } });
		expect(existsSync(file)).toBe(false);
	});

	it('counts a page’s usage batches', async () => {
		expect((await call('POST', '/api/usage', undefined, { entries: [{ kind: 'view', screen: 'lobby' }] })).status).toBe(204);
	});

	it('takes a page’s client events, and refuses one from a page the platform has not named', async () => {
		expect((await call('POST', '/api/client-events', undefined, { page: 'front', kind: 'perf', data: { fps: 60 } })).status).toBe(204);
		expect((await call('POST', '/api/client-events', undefined, { page: 'toy', kind: 'perf', data: { fps: 60 } })).status).toBe(400);
	});

	it('refuses a caller below the floor', async () => {
		const res = await fetch(`${base}/api/rooms`, { headers: { 'x-hadoku-tier': 'public' } });
		expect(res.status).toBe(404);
	});
});

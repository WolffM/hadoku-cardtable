/**
 * A server-run game through the relay kit: `startRelayGame({ runtime })` with the toy game's runtime
 * (`play/fixtures/toy-game/runtime.ts`), booted for real on a free port, its rooms driven over HTTP
 * and its match over real socket.io clients, the way two pages play it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Socket as ClientSocket } from 'socket.io-client';
import type { GameServer } from '@hadoku/service-kernel/server';

import { edgeHeaders } from './edge-headers.testing.ts';
import { httpCall } from './http-call.testing.ts';
import { closeListened, testSocket } from './listen.testing.ts';
import { TOY_EVENTS, toyRuntime } from './play/fixtures/toy-game/runtime.ts';
import { startRelayGame, type RelayGameState } from './relay-game.ts';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
});

const COUNTDOWN_MS = 200;

let root: string;
let server: GameServer<Record<string, never>, RelayGameState>;
let base: string;

const call = (user: string, method: string, path: string, body?: unknown) => httpCall(base, method, path, { as: user, body });

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), 'relay-game-runtime-'));
	mkdirSync(join(root, 'web'), { recursive: true });
	writeFileSync(join(root, 'web', 'index.html'), '<!doctype html>');
	server = await startRelayGame({
		id: 'toyrun',
		name: 'Toy',
		envPrefix: 'TOYRUN',
		root,
		repoRoot: root,
		defaults: { BASE_PREFIX: '/toyrun', WEB_DIR: 'web', ROOMS_DIR: 'rooms', LOG_DIR: 'logs', MIN_TIER: 'friend' },
		participantDomain: 'hadoku.toy-run.participant.test',
		gameType: 'toy',
		roomIdRe: /^r-[0-9a-f]{12}$/,
		seats: { seats: 2, max: 4, relaySeats: 4 },
		countdownMs: COUNTDOWN_MS,
		runtime: toyRuntime,
		kernel: { port: 0, signals: false, handover: null, exit: () => {} },
	});
	base = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
});

afterEach(closeListened);

afterAll(async () => {
	await server.shutdown('test');
	rmSync(root, { recursive: true, force: true });
});

interface Peer {
	socket: ClientSocket;
	frames: unknown[];
	join(matchId: string): Promise<unknown>;
}

function connect(user: string): Promise<Peer> {
	return new Promise((done, fail) => {
		const socket = testSocket(base, { transports: ['websocket'], headers: edgeHeaders(user) });
		const peer: Peer = { socket, frames: [], join: (matchId) => socket.timeout(3000).emitWithAck(TOY_EVENTS.join, { matchId }) };
		socket.on(TOY_EVENTS.serverToClient, (f: unknown) => peer.frames.push(f));
		socket.on('connect', () => done(peer));
		socket.on('connect_error', fail);
	});
}

/** A room alice made and bob joined, each in a seat, and its Start pressed: the pending start's match id. */
async function startedRoom(name: string): Promise<{ roomId: string; matchId: string }> {
	const made = await call('alice', 'POST', '/api/rooms', { name, gameType: 'toy' });
	expect(made.status).toBe(201);
	const roomId = made.body.id as string;
	expect((await call('bob', 'POST', `/api/rooms/${roomId}/join`, {})).status).toBe(200);
	const started = await call('alice', 'POST', `/api/rooms/${roomId}/start`, {});
	expect(started.status).toBe(200);
	return { roomId, matchId: (started.body.start as { matchId: string }).matchId };
}

const described = (matchId: string) => call('alice', 'GET', `/api/play/matches/${matchId}`);

/** The match the Start opened, once its countdown is over. */
const opened = (matchId: string) => expect.poll(async () => (await described(matchId)).body.status, { timeout: 3000 }).toBe('running');

describe('a server-run game through the relay kit', () => {
	it('a room’s Start opens its match at zero, both seats play it, and both see the same winner', async () => {
		const { matchId } = await startedRoom('Toy final');
		// Not at the press: the countdown every page counts to comes first.
		expect((await described(matchId)).status).toBe(404);
		await opened(matchId);
		const [alice, bob] = [await connect('alice'), await connect('bob')];
		expect(await alice.join(matchId)).toEqual({ matchId, seat: 0 });
		expect(await bob.join(matchId)).toEqual({ matchId, seat: 1 });
		bob.socket.emit(TOY_EVENTS.clientToServer, { matchId });
		await expect.poll(() => alice.frames, { timeout: 3000 }).toEqual([{ kind: 'score', score: [0, 1] }]);
		for (let i = 0; i < 3; i++) alice.socket.emit(TOY_EVENTS.clientToServer, { matchId });
		const end = { kind: 'over', winners: [0] };
		await expect.poll(() => alice.frames.at(-1), { timeout: 3000 }).toEqual(end);
		await expect.poll(() => bob.frames.at(-1), { timeout: 3000 }).toEqual(end);
		expect(bob.frames).toEqual(alice.frames);
	});

	it('the room’s seats are the match’s owners: someone not seated who joins first only watches', async () => {
		const { matchId } = await startedRoom('Seats');
		await opened(matchId);
		const carol = await connect('carol');
		expect(await carol.join(matchId)).toEqual({ matchId, watching: true });
		const [bob, alice] = [await connect('bob'), await connect('alice')];
		expect(await bob.join(matchId)).toEqual({ matchId, seat: 1 });
		expect(await alice.join(matchId)).toEqual({ matchId, seat: 0 });
	});

	it('the room names its match from the zero until it is over: a page reloaded mid-match joins its seat from the room', async () => {
		const made = await call('alice', 'POST', '/api/rooms', { name: 'Reloaded', gameType: 'toy' });
		const roomId = made.body.id as string;
		expect((await call('bob', 'POST', `/api/rooms/${roomId}/join`, {})).status).toBe(200);
		const room = async (user: string) => (await call(user, 'GET', `/api/rooms/${roomId}`)).body;
		// Bob's page reads the room each time its feed says the room changed, and at no other time.
		const bob = await connect('bob');
		const bobRead: unknown[] = [];
		bob.socket.on('room-feed:changed', () => void room('bob').then((body) => bobRead.push(body.matchId)));
		await bob.socket.timeout(3000).emitWithAck('room-feed:watch', { rooms: [roomId], list: false });
		const started = await call('alice', 'POST', `/api/rooms/${roomId}/start`, {});
		const matchId = (started.body.start as { matchId: string }).matchId;
		expect(started.body.matchId).toBeNull();
		await opened(matchId);
		expect((await room('alice')).matchId).toBe(matchId);
		await expect.poll(() => bobRead, { timeout: 3000 }).toContain(matchId);
		const alice = await connect('alice');
		expect(await alice.join(matchId)).toEqual({ matchId, seat: 0 });
		expect(await bob.join(matchId)).toEqual({ matchId, seat: 1 });
		const reloaded = await connect('alice');
		expect(await reloaded.join((await room('alice')).matchId as string)).toEqual({ matchId, seat: 0 });
		for (let i = 0; i < 3; i++) reloaded.socket.emit(TOY_EVENTS.clientToServer, { matchId });
		await expect.poll(() => reloaded.frames.at(-1), { timeout: 3000 }).toEqual({ kind: 'over', winners: [0] });
		await expect.poll(async () => (await room('alice')).matchId, { timeout: 3000 }).toBeNull();
		await expect.poll(() => bobRead.at(-1), { timeout: 3000 }).toBeNull();
	});

	it('a room closed in its countdown opens no match, and one closed in its match stops it', async () => {
		const early = await startedRoom('Closed early');
		expect((await call('alice', 'POST', `/api/rooms/${early.roomId}/close`, {})).status).toBe(200);
		// A room started after it opens after it would have: by then the closed room's zero is past.
		const late = await startedRoom('Closed late');
		await opened(late.matchId);
		expect((await described(early.matchId)).status).toBe(404);
		expect((await call('alice', 'POST', `/api/rooms/${late.roomId}/close`, {})).status).toBe(200);
		const bob = await connect('bob');
		expect(await bob.join(late.matchId)).toMatchObject({ error: 'unknown-match', outcome: 'match-gone' });
		expect((await described(late.matchId)).body.status).toBe('stopped');
	});
});

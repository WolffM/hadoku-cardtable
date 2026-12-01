/**
 * A drafter's Play, once their build is saved, through each way the server builds that pod room's view
 * afterwards: the route itself (`POST /api/rooms/:id/pod/play`), the room's change listeners, and the draft
 * socket's `join`, a socket.io handler that no request's try covers. Every one of them asks the routes'
 * `GameHooks.built` whether a drafter who pressed Play has built, and that answer judges the build by the
 * room's ruleset. It reads the ruleset off the stored room (`Lobby.rulesetOf`), never the room's view, so
 * none of these builds the view inside its own build. When it read the view (2026-11-30), the route answered
 * 500 and the next view built outside a request ran the stack out and ended the process.
 *
 * Real wiring, as `index.ts` composes it: the lobby on disk, `attachRooms` and `attachTables` on one router
 * (the latter registers the hooks), the draft socket on the same server.
 */

import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { moveToMain } from '@hadoku/deck';
import { DRAFT_CHANNEL, joinDraft, safeParseServerMessage, type DraftCard, type ServerMessage } from '@hadoku/shared';
import { identityFromHeaders } from '@hadoku/game-server/room/identity';
import { deckFromPool, dckTextOf } from '../../../ui/src/draft/deckFromPool.ts';
import { createDraftRooms, DEFAULT_PLAN, joinDraftRoom, saveBuiltDeck, stateOf, type DraftRooms } from '../room/draftRooms.js';
import { singlePoolResolver } from '../room/draftRooms.testing.ts';
import { loadPool } from '../room/pool.js';
import { REPO_ROOT } from '../root.js';
import { loadTablesLibrary } from './library.js';

const EDGE_SECRET = 'test-edge-auth-secret';
// @reads decks/ games/magic/ui/src/draft/pool.json
const CUBE_FILE = resolve(REPO_ROOT, 'games/magic/ui/src/draft/pool.json');

let roomsMod: typeof import('./rooms.ts');
let routesMod: typeof import('./routes.ts');
let lobbyMod: typeof import('../room/lobby.ts');
let socketMod: typeof import('../room/socket.ts');
let edgeMod: typeof import('@hadoku/game-server/edge-auth');
let writerMod: typeof import('@hadoku/game-server/persist/snapshot-writer');

beforeAll(async () => {
	// config.ts reads the environment once, at load.
	process.env.EDGE_AUTH_SECRET = EDGE_SECRET;
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
	vi.resetModules();
	roomsMod = await import('./rooms.ts');
	routesMod = await import('./routes.ts');
	lobbyMod = await import('../room/lobby.ts');
	socketMod = await import('../room/socket.ts');
	edgeMod = await import('@hadoku/game-server/edge-auth');
	writerMod = await import('@hadoku/game-server/persist/snapshot-writer');
});

const library = loadTablesLibrary(REPO_ROOT);

function headersFor(user: string): Record<string, string> {
	return {
		'x-edge-auth': EDGE_SECRET,
		'x-hadoku-tier': 'friend',
		'x-user-id': `user-${user}`,
		'x-user-name': `user-${user}`,
		'x-user-key': `friend-key-${user}`,
	};
}

const ALICE = identityFromHeaders(headersFor('alice'), 'http-alice');
const BOB = identityFromHeaders(headersFor('bob'), 'http-bob');

interface Stack {
	base: string;
	port: number;
	lobby: import('../room/lobby.ts').Lobby;
	draftRooms: DraftRooms;
	/** Every line the lobby logged. */
	logged: Record<string, unknown>[];
	close: () => Promise<void>;
}

const open: Stack[] = [];
const sockets: ClientSocket[] = [];

afterEach(async () => {
	for (const socket of sockets.splice(0)) socket.close();
	for (const stack of open.splice(0)) await stack.close();
});

async function boot(): Promise<Stack> {
	const cube = loadPool(CUBE_FILE);
	if (!cube.ok) throw new Error(`cube pool did not load: ${cube.detail}`);
	const presence = socketMod.createSeatPresence({ seatReleaseMs: socketMod.SEAT_RELEASE_MS, draftGraceOf: () => 0 });
	const draftRooms = createDraftRooms({ presence, ...singlePoolResolver(cube.pool) });
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-w135a-'));
	const logged: Record<string, unknown>[] = [];
	const log = (line: Record<string, unknown>): void => {
		logged.push(line);
	};
	const lobby = await lobbyMod.openLobby({ dir, log });

	const app = express();
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	api.use(express.json({ limit: '1mb' }));
	roomsMod.attachRooms(api, { lobby, log, checkPlan: async () => ({ ok: true, cards: 1 }) });
	routesMod.attachTables(api, { library, draftRooms, rooms: lobby, matches: () => null, log });
	app.use('/api', api);
	const http: HttpServer = createServer(app);
	const io = new SocketIOServer(http, { serveClient: false });
	const draftSocket = socketMod.attachDraftSocket(io, { rooms: draftRooms, lobby, minTier: 'friend', log, presence });
	await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
	const { port } = http.address() as AddressInfo;
	const stack: Stack = {
		base: `http://127.0.0.1:${port}`,
		port,
		lobby,
		draftRooms,
		logged,
		close: async () => {
			draftSocket.close();
			io.close();
			await new Promise<void>((done) => http.close(() => done()));
			await writerMod.snapshotWriter().idle();
			await rm(dir, { recursive: true, force: true });
		},
	};
	open.push(stack);
	return stack;
}

/** A 40-card maindeck out of a drafter's own pool, as the browser writes it. */
function built(pool: readonly DraftCard[], draftId: string): string {
	let deck = deckFromPool(draftId, pool);
	for (const card of pool.slice(0, 40)) {
		const entry = deck.sideboard.find((e) => e.card.name === card.name && e.card.set === (card.setCode || null));
		if (entry !== undefined) deck = moveToMain(deck, entry.card, 1);
	}
	return dckTextOf(deck);
}

/** A two-drafter pod room past its draft, Alice's build saved and legal, nobody's Play pressed yet. */
function builtPod(s: Stack): string {
	const made = s.lobby.create({ id: ALICE, name: 'user-alice', userId: null }, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
	if (!made.ok) throw new Error(made.reason);
	const id = made.room.id;
	expect(s.lobby.join(id, { id: BOB, name: 'user-bob', userId: null }).ok).toBe(true);
	for (const member of [ALICE, BOB]) expect(s.lobby.sitSeat(id, member).ok).toBe(true);
	s.lobby.get(id)!.game!.pod!.seats.forEach((seat, at) => {
		if (seat === null) expect(s.lobby.aiSeat(id, ALICE, at, true).ok).toBe(true);
	});
	s.lobby.setPodPlan(id, ALICE, DEFAULT_PLAN, { ok: true, cards: 1 });
	for (const member of [ALICE, BOB]) expect(s.lobby.setReady(id, member, true)).toBe(true);
	expect(s.lobby.startDraft(id, ALICE).ok).toBe(true);

	const draft = s.draftRooms.open(id);
	const seatA = joinDraftRoom(draft, 'sock-a', ALICE, 'friend').seat;
	const seatB = joinDraftRoom(draft, 'sock-b', BOB, 'friend').seat;
	if (seatA === null || seatB === null) throw new Error('both drafters must be seated');
	const state = stateOf(draft);
	const cards = state.queues.flat(2);
	const alice = cards.slice(0, 45);
	state.pools[seatA] = alice;
	state.pools[seatB] = cards.slice(45, 90);
	state.status = 'complete';
	saveBuiltDeck(draft, ALICE, built(alice, id));
	return id;
}

async function call(s: Stack, method: string, path: string, as: string, body?: unknown): Promise<{ status: number; json: () => unknown }> {
	const res = await fetch(`${s.base}${path}`, {
		method,
		headers: { ...headersFor(as), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, json: () => JSON.parse(text) };
}

/** The draft socket's first answer to `user`'s `join` of `draftId`. */
function joinAs(s: Stack, user: string, draftId: string): Promise<ServerMessage> {
	return new Promise((done, fail) => {
		const socket = ioClient(`http://127.0.0.1:${s.port}`, { transports: ['polling'], extraHeaders: headersFor(user), forceNew: true, reconnection: false });
		sockets.push(socket);
		socket.on(DRAFT_CHANNEL.serverToClient, (payload: unknown) => {
			const parsed = safeParseServerMessage(payload);
			if (parsed.ok) done(parsed.value);
			else fail(new Error(`a message a browser would refuse: ${parsed.errors.map((e) => e.message).join('; ')}`));
		});
		socket.on('connect', () => socket.emit(DRAFT_CHANNEL.clientToServer, joinDraft(draftId)));
		socket.on('connect_error', fail);
	});
}

describe('Play with a saved build, through every view build it causes', () => {
	it('POST …/pod/play answers 200 with the drafter built, and the room still reads', async () => {
		const s = await boot();
		const id = builtPod(s);

		const played = await call(s, 'POST', `/api/rooms/${id}/pod/play`, 'alice', {});
		expect(played.status).toBe(200);
		expect((played.json() as { game: { pod: { built: string[] } } }).game.pod.built).toContain(ALICE);
		expect((await call(s, 'GET', `/api/rooms/${id}`, 'bob')).status).toBe(200);
		expect(
			s.logged.filter((line) => line.event === 'room-change-listener-failed'),
			'every change listener built the room’s view',
		).toEqual([]);
	});

	it('the draft socket’s join, which no request covers, is answered after Play', async () => {
		const s = await boot();
		const id = builtPod(s);
		await call(s, 'POST', `/api/rooms/${id}/pod/play`, 'alice', {});

		const answer = await joinAs(s, 'bob', id);
		expect(answer.type).toBe('state');
		expect((await call(s, 'GET', `/api/rooms/${id}`, 'alice')).status, 'the server is still up').toBe(200);
	});
});

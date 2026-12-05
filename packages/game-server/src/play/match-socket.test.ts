/**
 * A game that is not Forge, played through the match socket: the toy game (`fixtures/toy-game/`)
 * over `inProcessHost`, behind a real express app and socket.io server on a loopback port, with real
 * `socket.io-client` peers carrying edge headers. The registry is a small `Map` of `ToyMatch`es.
 */

import express from 'express';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';

import { edgeProvenance, requireMinTier } from '../edge-auth.ts';
import { edgeHeaders } from '../edge-headers.testing.ts';
import { gateSocketIo } from '../gate.ts';
import type { MatchRecord, MatchSpec } from './match-host.ts';
import { attachMatchSocket, WATCHER, type FoundMatch, type MatchSocketContext, type MatchSocketGame, type MatchSocketRegistry, type Read } from './match-socket.ts';
import { inProcessHost } from './runtimes/in-process.ts';
import type { ToyFrame } from './fixtures/toy-game/adapter.ts';
import { ToyMatch } from './fixtures/toy-game/match.ts';
import { toyEngine } from './fixtures/toy-game/rules.ts';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
});

const EVENTS = {
	join: 'toy:join',
	resync: 'toy:resync',
	role: 'toy:role',
	build: 'toy:build',
	serverToClient: 'toy:s2c',
	clientToServer: 'toy:c2s',
	restartTurn: 'toy:take-back',
	restartState: 'toy:take-back-state',
};

const GONE = 'That toy match is gone.';

/** How many joins and resyncs the socket has read. */
let requestsRead = 0;

const isObject = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null;
const matchIdOf = (raw: unknown): string | null => (isObject(raw) && typeof raw.matchId === 'string' && raw.matchId !== '' ? raw.matchId : null);

const toyGame: MatchSocketGame<ToyMatch, MatchSpec, never, { matchId: string }, FoundMatch> = {
	events: EVENTS,
	readRequest: (raw) => {
		requestsRead += 1;
		const matchId = matchIdOf(raw);
		if (matchId === null) return { ok: false, error: 'malformed' };
		const tabId = isObject(raw) && typeof raw.tabId === 'string' ? raw.tabId : undefined;
		return { ok: true, value: { matchId, ...(tabId === undefined ? {} : { tabId }) } };
	},
	parseStart: () => ({ ok: true, spec: { seats: [{ ai: false, name: 'A' }, { ai: false, name: 'B' }] } }),
	snapshot: (m, seat) => ({ matchId: m.id, seat }),
	watcherSnapshot: (m) => ({ matchId: m.id, watching: true }),
	readInput: (raw): Read<{ matchId: string }> => {
		const matchId = matchIdOf(raw);
		return matchId === null ? { ok: false, facts: {} } : { ok: true, value: { matchId } };
	},
	// Every input scores a point for the seat that sent it.
	fromClient: (m, seat) => m.act({ t: 'score', seat: seat as 0 | 1 }),
	readTakeBack: () => ({ ok: false, facts: {} }),
	seatsSeenBy: (m) => m.seats.map((_s, seat) => ({ seat })),
	goneWords: (failure) => (failure === undefined ? GONE : `ended: ${failure}`),
};

type ToyRegistry = MatchSocketRegistry<ToyMatch, MatchSpec, never, FoundMatch>;

/** The toy's registry: its live matches by id, a ceiling, and adopting a record as a fresh toy match under that id. */
function toyRegistry(ctx: MatchSocketContext<ToyMatch>, max: number, log: (e: Record<string, unknown>) => void): ToyRegistry {
	const live = new Map<string, ToyMatch>();
	let made = 0;
	const make = (id: string, spec: MatchSpec): ToyMatch => {
		const match: ToyMatch = new ToyMatch(id, spec, {
			log,
			host: inProcessHost(toyEngine()),
			emit: (seat, frame: ToyFrame) => ctx.toSeat(match, seat, EVENTS.serverToClient, frame),
			emitWatchers: (frame: ToyFrame) => ctx.toSeat(match, WATCHER, EVENTS.serverToClient, frame),
		});
		live.set(id, match);
		match.start();
		return match;
	};
	return {
		create: (spec) => make(`toy-${(made += 1)}`, spec),
		get: (id) => live.get(id),
		find: (id) => live.get(id),
		adopt: (record) => make(record.matchId, { seats: [{ ai: false, name: 'A' }, { ai: false, name: 'B' }] }),
		full: () => (live.size >= max ? max : null),
		handOver: () => ({ handed: [], ending: [...live.values()] }),
		stopAll: () => {
			for (const m of live.values()) m.stop();
		},
	};
}

/* ── Harness ─────────────────────────────────────────────────────────── */

interface Harness {
	port: number;
	logs: Record<string, unknown>[];
	matches: ToyRegistry;
	close: () => Promise<void>;
}

interface Peer {
	socket: ClientSocket;
	roles: unknown[];
	frames: unknown[];
	join(payload: unknown): Promise<unknown>;
}

const openPeers: ClientSocket[] = [];
let harness: Harness | null = null;

afterEach(async () => {
	for (const p of openPeers.splice(0)) p.disconnect();
	if (harness !== null) await harness.close();
	harness = null;
});

async function boot(options: { max?: number; orphans?: Promise<readonly MatchRecord[]> } = {}): Promise<Harness> {
	const logs: Record<string, unknown>[] = [];
	const log = (e: Record<string, unknown>): void => void logs.push(e);
	const app = express();
	app.use(edgeProvenance);
	app.use(requireMinTier);
	const api = express.Router();
	app.use('/api', api);
	const http: HttpServer = createServer(app);
	const io = new SocketIOServer(http, { serveClient: false });
	const handle = attachMatchSocket(io, api, {
		minTier: 'friend',
		gate: { gateSocketIo },
		log,
		game: toyGame,
		registry: (ctx) => toyRegistry(ctx, options.max ?? 10, log),
		devIdentity: false,
		joinWaitMs: 1000,
		startTimeoutMs: 1000,
		startRateLimit: null,
		restartRateLimit: null,
		undoRateLimit: null,
		...(options.orphans === undefined ? {} : { orphans: () => options.orphans! }),
	});
	await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
	harness = {
		port: (http.address() as AddressInfo).port,
		logs,
		matches: handle.matches,
		close: async () => {
			handle.close();
			io.close();
			await new Promise<void>((done) => http.close(() => done()));
		},
	};
	return harness;
}

function connect(port: number, user: string): Promise<Peer> {
	return new Promise((done, fail) => {
		const socket = ioClient(`http://127.0.0.1:${port}`, { transports: ['polling'], extraHeaders: edgeHeaders(user), forceNew: true, reconnection: false });
		openPeers.push(socket);
		const peer: Peer = { socket, roles: [], frames: [], join: (payload) => socket.timeout(3000).emitWithAck(EVENTS.join, payload) };
		socket.on(EVENTS.role, (r: unknown) => peer.roles.push(r));
		socket.on(EVENTS.serverToClient, (f: unknown) => peer.frames.push(f));
		socket.on('connect', () => done(peer));
		socket.on('connect_error', fail);
	});
}

async function start(h: Harness): Promise<{ status: number; body: Record<string, unknown> }> {
	const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, { method: 'POST', headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' }, body: '{}' });
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const until = (check: () => boolean, what: string): Promise<void> => vi.waitFor(() => expect(check(), what).toBe(true), { timeout: 3000 });

/* ── Cases ───────────────────────────────────────────────────────────── */

describe('a toy game through the match socket', () => {
	it('a seat joins and gets its snapshot, and its input reaches the game', async () => {
		const h = await boot();
		const { status, body } = await start(h);
		expect(status).toBe(201);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, 'alice');
		const bob = await connect(h.port, 'bob');
		expect(await alice.join({ matchId })).toEqual({ matchId, seat: 0 });
		expect(await bob.join({ matchId })).toEqual({ matchId, seat: 1 });
		await until(() => alice.roles.length > 0 && bob.roles.length > 0, 'both roles');
		expect(alice.roles).toEqual([{ matchId, role: 'player' }]);
		alice.socket.emit(EVENTS.clientToServer, { matchId });
		await until(() => bob.frames.length > 0, 'the score to reach the other seat');
		expect(bob.frames).toEqual([{ kind: 'score', score: [1, 0] }]);
	});

	it('a second tab takes the seat, and the first is told elsewhere and let go of', async () => {
		const h = await boot();
		const matchId = (await start(h)).body.matchId as string;
		const first = await connect(h.port, 'alice');
		await first.join({ matchId, tabId: 'tab-aaaaaaaa' });
		const second = await connect(h.port, 'alice');
		expect(await second.join({ matchId, tabId: 'tab-bbbbbbbb' })).toEqual({ matchId, seat: 0 });
		await until(() => !first.socket.connected, 'the first tab to be let go');
		expect(first.roles).toEqual([{ matchId, role: 'player' }, { matchId, role: 'elsewhere' }]);
		await until(() => second.roles.length > 0, 'the second tab’s role');
		expect(second.roles).toEqual([{ matchId, role: 'player' }]);
		expect(h.logs.filter((l) => l.evt === 'seat-taken-over')).toEqual([expect.objectContaining({ matchId, seat: 0, socketId: second.socket.id })]);
		// The seat is never marked gone, not even for a moment: the tab that took it is here.
		expect(h.logs.filter((l) => l.evt === 'seat-departing')).toEqual([]);
		expect(h.matches.get(matchId)?.seats[0]?.here).toBe(true);
	});

	it('the same tab coming back takes the seat silently', async () => {
		const h = await boot();
		const matchId = (await start(h)).body.matchId as string;
		const stale = await connect(h.port, 'alice');
		await stale.join({ matchId, tabId: 'tab-aaaaaaaa' });
		await until(() => stale.roles.length > 0, 'the first role');
		const back = await connect(h.port, 'alice');
		await back.join({ matchId, tabId: 'tab-aaaaaaaa' });
		await until(() => !stale.socket.connected, 'the dead socket to be retired');
		expect(stale.roles).toEqual([{ matchId, role: 'player' }]);
		expect(h.logs.filter((l) => l.evt === 'tab-rejoined')).toHaveLength(1);
		expect(h.logs.filter((l) => l.evt === 'seat-taken-over')).toEqual([]);
	});

	it('a watcher is told so, and its input is refused', async () => {
		const h = await boot();
		const matchId = (await start(h)).body.matchId as string;
		const [alice, bob, carol] = await Promise.all(['alice', 'bob', 'carol'].map((u) => connect(h.port, u)));
		await alice!.join({ matchId });
		await bob!.join({ matchId });
		expect(await carol!.join({ matchId })).toEqual({ matchId, watching: true });
		await until(() => carol!.roles.length > 0, 'the watcher’s role');
		expect(carol!.roles).toEqual([{ matchId, role: 'watcher' }]);
		carol!.socket.emit(EVENTS.clientToServer, { matchId });
		await until(() => h.logs.some((l) => l.evt === 'c2s-watcher'), 'the refusal');
		expect(h.logs.find((l) => l.evt === 'c2s-watcher')).toMatchObject({ matchId, seat: WATCHER, input: 'c2s' });
		expect(alice!.frames).toEqual([]);
	});

	it('an unknown match answers match-gone in the game’s words', async () => {
		const h = await boot();
		const peer = await connect(h.port, 'alice');
		expect(await peer.join({ matchId: 'toy-nope' })).toEqual({ error: 'unknown-match', outcome: 'match-gone', message: GONE });
	});

	it('a start past the ceiling answers 503', async () => {
		const h = await boot({ max: 1 });
		expect((await start(h)).status).toBe(201);
		expect(await start(h)).toEqual({ status: 503, body: { error: 'the server is already running 1 matches' } });
	});

	it('a join before adoption waits for it, and then finds the adopted match', async () => {
		let release!: (records: readonly MatchRecord[]) => void;
		const h = await boot({ orphans: new Promise((done) => (release = done)) });
		const peer = await connect(h.port, 'alice');
		const before = requestsRead;
		let answered: unknown = null;
		const joining = peer.join({ matchId: 'toy-adopted' }).then((ack) => (answered = ack));
		await until(() => requestsRead > before, 'the join to be read');
		// A whole handshake later, the join is still waiting.
		await connect(h.port, 'bob');
		expect(answered, 'nothing is said before the adoption').toBeNull();
		release([{ matchId: 'toy-adopted', hostId: 'here', startedAt: new Date(0).toISOString(), epoch: null } as MatchRecord]);
		await joining;
		expect(answered).toEqual({ matchId: 'toy-adopted', seat: 0 });
		expect(h.logs.filter((l) => l.evt === 'match-adopted')).toEqual([expect.objectContaining({ matchId: 'toy-adopted', hostId: 'here' })]);
	});
});

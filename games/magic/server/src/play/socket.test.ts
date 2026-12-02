/**
 * The play socket and route, end to end: a real express app and socket.io
 * server on an ephemeral loopback port, real `socket.io-client` peers with
 * edge headers, and a match whose Forge is the recorded REAL transcript
 * (`fixtures/bridge-two-seats.ndjson`) replayed through `ReplayHost`.
 *
 * The leak assertion is over bytes: everything each peer received — every
 * ack and every `forge:s2c` payload, `JSON.stringify`-ed exactly as it came
 * off the socket — is searched for every identifying string of the other
 * seat's hidden cards.
 */

import express from 'express';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';

import * as transportMod from '@hadoku/shared';
import * as socketMod from './socket.ts';
import { parseStartBody, parseStopPolicyEnv, STOP_POLICY_ENV } from './socket.ts';
import { DEFAULT_STOP_POLICY, STRICT_PAYMENT_POLICY } from './auto.ts';
import { MAX_CONCURRENT_MATCHES } from '@hadoku/game-server/play/host';
import type { HostEvents, MatchRecord, MatchHostFactory, MatchSpec } from '@hadoku/game-server/play/match-host';
import type { BotGameInput } from './botgames.js';
import type { ForgeMatchSpec } from './forge-spec.js';
import type { BridgeCommand, BridgeLine } from './bridge-protocol.js';
import { leaked, loadTranscript, rawStatesOf, replayFactory, ReplayHost, secretsFor } from './fixtures/transcript.js';
import { foldFrames, type StateFrame } from './visibility.js';
import { WATCHER_SEAT } from './match/forge-session.js';
import { identityFromHeaders } from '@hadoku/game-server/room/identity';
import { attachSessions, IDLE_MS } from '@hadoku/game-server/room/session';
import * as edgeMod from '@hadoku/game-server/edge-auth';
import { edgeHeaders } from '@hadoku/game-server/edge-headers.testing';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
});

const TRANSCRIPT = loadTranscript();
const PROBE_AT = TRANSCRIPT.findIndex((l) => l.t === 'frame' && (l.frame as { kind: string }).kind === 'ask');
const OPENING = TRANSCRIPT.slice(0, PROBE_AT);
const PROBE_ASK = TRANSCRIPT[PROBE_AT] as Extract<BridgeLine, { t: 'frame' }>;
const AFTER_PROBE = TRANSCRIPT.slice(PROBE_AT + 1);

/* ── Harness ─────────────────────────────────────────────────────────── */

interface Harness {
	port: number;
	io: SocketIOServer;
	hosts: ReplayHost[];
	handle: import('./socket.ts').PlayHandle;
	logs: Record<string, unknown>[];
	/** Every table message relayed, as `PlayDeps.onRelay` heard it — what a recording keeps. */
	relays: { matchId: string; event: string; echo: unknown }[];
	close: () => Promise<void>;
}

const openPeers: ClientSocket[] = [];
let harness: Harness | null = null;

afterEach(async () => {
	for (const p of openPeers.splice(0)) p.disconnect();
	if (harness !== null) await harness.close();
	harness = null;
});

async function boot(
	options: {
		devIdentity?: boolean;
		disconnectGraceMs?: number;
		probe?: boolean;
		maxMatches?: number;
		startRateLimit?: { capacity: number; refillAmount: number; refillIntervalMs: number };
		rejoinGraceMs?: number;
		coldStarts?: number;
		startTimeoutMs?: number;
		/** Each seat holder's avatar, by user name — what the room answers in production. */
		faces?: Map<string, string>;
		/** The JVM pool, when the test needs the re-attach seam; its hosts are listed in `hosts`. */
		host?: { factory: MatchHostFactory<BridgeLine, BridgeCommand>; hosts: ReplayHost[] };
		onAbandoned?: (match: import('./match.ts').Match) => void;
		/** The server's build, told to every socket on connect. */
		build?: string;
		/** One live tab per player per room (`../room/session.ts`), on a clock the test turns. A match is its own room here. */
		sessions?: { now: () => number };
		/** The match's cost map (`./deck-colors.ts`'s `roomDeckCosts`, production); defaults to `attachPlay`'s own `LIBRARY_CARD_COSTS` fallback. */
		deckCosts?: import('./deck-colors.ts').DeckCosts;
	} = {},
): Promise<Harness> {
	const { factory, hosts } = options.host ?? replayFactory();
	const logs: Record<string, unknown>[] = [];
	const relays: Harness['relays'] = [];
	const app = express();
	// The same order index.ts uses: provenance, the floor, then /api.
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	app.use('/api', api);
	const http: HttpServer = createServer(app);
	const io = new SocketIOServer(http, { serveClient: false });
	let played: import('./socket.ts').PlayHandle | null = null;
	const sessions =
		options.sessions === undefined
			? undefined
			: attachSessions(io, { isPlayer: (room, participantId) => (played?.matches.get(room)?.seatOf(participantId) ?? null) !== null, now: options.sessions.now, log: (e) => logs.push(e) });
	const handle = socketMod.attachPlay(io, api, {
		...(sessions === undefined ? {} : { sessions: { handle: sessions, room: (matchId: string) => matchId } }),
		minTier: 'friend',
		host: factory,
		log: (e) => logs.push(e),
		onRelay: (matchId, event, echo) => relays.push({ matchId, event, echo }),
		startTimeoutMs: options.startTimeoutMs ?? 5000,
		joinWaitMs: 1000,
		...(options.coldStarts === undefined ? {} : { coldStarts: options.coldStarts }),
		devIdentity: options.devIdentity,
		disconnectGraceMs: options.disconnectGraceMs,
		probe: options.probe,
		maxMatches: options.maxMatches,
		startRateLimit: options.startRateLimit,
		rejoinGraceMs: options.rejoinGraceMs,
		...(options.onAbandoned === undefined ? {} : { onAbandoned: options.onAbandoned }),
		...(options.build === undefined ? {} : { build: options.build }),
		...(options.deckCosts === undefined ? {} : { deckCosts: options.deckCosts }),
		seatAvatar: (_matchId, owner) => [...(options.faces ?? [])].find(([user]) => identityFromHeaders(edgeHeaders(user), 'test') === owner)?.[1],
	});
	played = handle;
	await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
	const port = (http.address() as AddressInfo).port;
	harness = {
		port,
		io,
		hosts,
		handle,
		logs,
		relays,
		close: async () => {
			sessions?.close();
			handle.close();
			io.close();
			await new Promise<void>((done) => http.close(() => done()));
		},
	};
	return harness;
}

interface Peer {
	socket: ClientSocket;
	/** Every `forge:s2c` payload, as received. */
	frames: unknown[];
	/** Every ack, as received. */
	acks: unknown[];
	/** Every `forge:full-control` payload the SERVER sent this socket, as received. */
	fullControls: unknown[];
	/**
	 * Every `forge:seats` payload the SERVER sent this socket, as received —
	 * item 4's server half (wave 29 §B). Sent on every join and every resync,
	 * beside `forge:full-control`; see `socket.ts`'s `answer`.
	 */
	seatsEvents: unknown[];
	/** Every `forge:role` payload the SERVER sent this socket (wave 31 §S). */
	roles: unknown[];
	presences: unknown[];
	arrangements: unknown[];
	placeds: unknown[];
	offereds: unknown[];
	/** Every `forge:build` payload the server sent this socket. */
	builds: unknown[];
	request(event: 'forge:join' | 'forge:resync', payload: unknown): Promise<unknown>;
	send(payload: unknown): void;
	/** Ask for full control, or give it back — the client → server direction. */
	setFullControl(payload: unknown): void;
	/** Wave 30 §B item 6: flip the "always stop at end step" setting for THIS seat. */
	setStopPreference(payload: unknown): void;
	/** Everything this peer was sent, serialised. */
	transcript(): string;
}

function connect(
	port: number,
	headers: Record<string, string>,
	auth?: Record<string, string>,
	transport: 'polling' | 'websocket' = 'polling',
): Promise<Peer> {
	return new Promise((done, fail) => {
		const socket = ioClient(`http://127.0.0.1:${port}`, {
			transports: [transport],
			extraHeaders: headers,
			forceNew: true,
			reconnection: false,
			auth,
		});
		openPeers.push(socket);
		const peer: Peer = {
			socket,
			frames: [],
			acks: [],
			fullControls: [],
			seatsEvents: [],
			roles: [],
			presences: [],
			arrangements: [],
			placeds: [],
			offereds: [],
			builds: [],
			request: async (event, payload) => {
				const ack: unknown = await socket.timeout(3000).emitWithAck(event, payload);
				peer.acks.push(ack);
				return ack;
			},
			send: (payload) => socket.emit('forge:c2s', payload),
			setFullControl: (payload) => socket.emit('forge:full-control', payload),
			setStopPreference: (payload) => socket.emit('forge:stop-preference', payload),
			transcript: () => [...peer.acks, ...peer.frames].map((x) => JSON.stringify(x)).join('\n'),
		};
		socket.on('forge:s2c', (payload: unknown) => peer.frames.push(payload));
		socket.on('forge:full-control', (payload: unknown) => peer.fullControls.push(payload));
		socket.on('forge:seats', (payload: unknown) => peer.seatsEvents.push(payload));
		socket.on('forge:presence', (payload: unknown) => peer.presences.push(payload));
		socket.on('forge:arrangement', (payload: unknown) => peer.arrangements.push(payload));
		socket.on('forge:placed', (payload: unknown) => peer.placeds.push(payload));
		socket.on('forge:offered', (payload: unknown) => peer.offereds.push(payload));
		socket.on('forge:role', (payload: unknown) => peer.roles.push(payload));
		socket.on('forge:build', (payload: unknown) => peer.builds.push(payload));
		socket.on('connect', () => done(peer));
		socket.on('connect_error', (err) => fail(err));
	});
}

const waitUntil = (p: () => boolean, label: string, timeout = 5_000) => vi.waitFor(() => expect(p(), label).toBe(true), { timeout, interval: 5 });

/** POST a match and feed the recorded opening to its host, so the route can answer. */
async function startMatch(
	h: Harness,
	user = 'alice',
	body: Record<string, unknown> = { opponent: 'human' },
): Promise<{ status: number; body: Record<string, unknown> }> {
	const hostsBefore = h.hosts.length;
	const response = fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
		method: 'POST',
		headers: { ...edgeHeaders(user), 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	await waitUntil(() => h.hosts.length > hostsBefore, 'the match host to be created');
	(h.hosts.at(-1) as ReplayHost).push(...OPENING);
	const res = await response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/* ── Tests ───────────────────────────────────────────────────────────── */

describe('POST /api/play/matches', () => {
	it('starts a match and answers once Forge has opened it for both seats', async () => {
		const h = await boot();
		const { status, body } = await startMatch(h);
		expect(status).toBe(201);
		expect(typeof body.matchId).toBe('string');
		const ready = TRANSCRIPT.find((l) => l.t === 'ready') as Extract<BridgeLine, { t: 'ready' }>;
		// Nobody holds a seat yet when the start answers, so it names no deck: whoever asked for it
		// is not necessarily who chose both (a room's start), and a deck is its chooser's alone.
		expect(body.seats).toEqual(ready.seats.map((s) => ({ seat: s.seat, kind: 'human', deck: null })));
		expect(h.hosts[0]?.spec.seats.map((s) => s.ai)).toEqual([false, false]);
	});

	it('refuses a caller below the floor with the same 404 as every other route', async () => {
		const h = await boot();
		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		});
		expect(res.status).toBe(404);
		expect(h.hosts).toHaveLength(0);
	});

	it('refuses a body it does not understand, before any JVM is spent', async () => {
		const h = await boot();
		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: JSON.stringify({ opponent: 'goldfish' }),
		});
		expect(res.status).toBe(400);
		expect(h.hosts).toHaveLength(0);
	});

	it('answers 429 once a caller has spent their starts, before any JVM is spent, and only for that caller', async () => {
		const h = await boot({ startRateLimit: { capacity: 1, refillAmount: 1, refillIntervalMs: 60_000 } });
		expect((await startMatch(h)).status).toBe(201);
		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: JSON.stringify({ opponent: 'human' }),
		});
		expect(res.status).toBe(429);
		expect(res.headers.get('retry-after')).toBe('60');
		expect(h.hosts).toHaveLength(1);
		expect((await startMatch(h, 'bob')).status).toBe(201);
	});

	it('refuses a match past the server-wide ceiling, and a finished match no longer holds a slot', async () => {
		// 2026-10-11: a conceded game kept its slot for its ten-minute grace, so the next would not start.
		const h = await boot({ maxMatches: 2 });
		expect((await startMatch(h)).status).toBe(201);
		expect((await startMatch(h)).status).toBe(201);
		const refused = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: '{}',
		});
		expect(refused.status).toBe(503);
		expect(((await refused.json()) as { error: string }).error).toBe('the server is already running 2 matches');
		expect(h.hosts).toHaveLength(2);

		h.hosts[0]!.push({ t: 'gameover', winner: 'Seat 1' });
		await waitUntil(() => h.handle.matches.active().some((m) => m.status === 'over'), 'the first match to be over');
		expect((await startMatch(h)).status).toBe(201);
	});

	it('one ceiling, the configured one, for matches and bot games alike: each holds a place the other is refused', async () => {
		const h = await boot({ maxMatches: 1 });
		const input: BotGameInput = { names: ['Bot 1', 'Bot 2'], decks: ['', ''], bestOf: 1 };
		expect((await startMatch(h)).status).toBe(201);
		expect(await h.handle.matches.botGame(input, 1000)).toEqual({ ok: false, why: 'capacity', error: 'the server is already running 1 matches' });

		h.hosts[0]!.push({ t: 'gameover', winner: 'Seat 1' });
		await waitUntil(() => h.handle.matches.active().some((m) => m.status === 'over'), 'the match to be over');
		// A bot game holds the place while it plays: a start is refused until it is done.
		const playing = h.handle.matches.botGame(input, 60_000);
		expect((await refusedStart(h)).status).toBe(503);
		for (const host of h.hosts.slice(1)) host.exit('the JVM exited');
		await playing;
		expect((await startMatch(h)).status).toBe(201);
	});

	// hosting-test-plan C6: ENOSPC out of the JVM pool escaped as Express's HTML 500 and left the match `starting`.
	it('a host that cannot start a JVM answers 503 in words, as JSON, and the match is failed rather than left starting', async () => {
		const factory = (() => {
			throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
		}) as MatchHostFactory<BridgeLine, BridgeCommand>;
		const h = await boot({ host: { factory, hosts: [] } });
		const res = await refusedStart(h);
		expect(res.status).toBe(503);
		expect(res.headers.get('content-type')).toMatch(/application\/json/);
		const body = (await res.json()) as { matchId: string; error: string };
		expect(body.error).toBe('this server could not start a match just now (ENOSPC: no space left on device, write)');
		const match = h.handle.matches.get(body.matchId);
		expect(match?.status).toBe('failed');
		expect(match?.failure).toBe(body.error);
		expect(h.handle.matches.active()).toEqual([]);
	});

	it('defaults the ceiling to MAX_CONCURRENT_MATCHES, which is 50', () => {
		expect(MAX_CONCURRENT_MATCHES).toBe(50);
	});

	/** A POST the slot ceiling refuses answers before any host exists, so `startMatch` (which waits for one) cannot send it. */
	const refusedStart = (h: Harness) =>
		fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: JSON.stringify({ opponent: 'human' }),
		});

	// Match m-13e598202544 (2026-11-07): a page older than the server could not tell it was.
	it('tells every socket the server build on connect, on its own event, and logs a page reloading for it', async () => {
		const h = await boot({ build: 'v0.57.0+915f1d2f7' });
		const alice = await connect(h.port, edgeHeaders('alice'));
		await waitUntil(() => alice.builds.length > 0, 'the build');
		expect(alice.builds).toEqual([{ build: 'v0.57.0+915f1d2f7' }]);

		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches/m-stale/report`, {
			method: 'POST',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: JSON.stringify({ what: 'stale-build-reload', ui: 'v0.56.0+91a313c62', detail: { page: 'v0.56.0+91a313c62', server: 'v0.57.0+915f1d2f7', cause: 'newer-release' } }),
		});
		expect(res.status).toBe(204);
		expect(h.logs.find((l) => l.evt === 'client-report')).toMatchObject({ matchId: 'm-stale', what: 'stale-build-reload', ui: 'v0.56.0+91a313c62', detail: { cause: 'newer-release' } });
	});

	it('a server with no build to tell sends no build event', async () => {
		const h = await boot();
		const alice = await connect(h.port, edgeHeaders('alice'));
		await alice.request('forge:join', { matchId: 'm-none' });
		expect(alice.builds).toEqual([]);
	});

	// 2026-10-11: both seats left a frozen match ("seat-departing", then nothing) and it held a slot for ~2 h.
	it('a match every seat has left stops once the rejoin grace runs out, and its slot frees', async () => {
		const h = await boot({ maxMatches: 1, disconnectGraceMs: 50, rejoinGraceMs: 1500 });
		const matchId = (await startMatch(h)).body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		expect((await refusedStart(h)).status).toBe(503);

		alice.socket.disconnect();
		bob.socket.disconnect();
		await waitUntil(() => h.handle.matches.find(matchId)?.status === 'stopped', 'the match nobody is at to stop');
		expect((h.hosts[0] as ReplayHost).stopped).toBe(true);
		expect(h.logs.find((l) => l.evt === 'match-not-rejoined')).toMatchObject({ matchId, afterMs: 1500 });
		expect((await startMatch(h)).status).toBe(201);
	});

	it('lets go of a match nobody came back to: what its readers ask is kept, its sockets leave its room, and a join hears it ended', async () => {
		const abandoned: string[] = [];
		const h = await boot({ disconnectGraceMs: 50, rejoinGraceMs: 300, onAbandoned: (m) => abandoned.push(`${m.id}:${m.status}`) });
		const matchId = (await startMatch(h)).body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		const carol = await connect(h.port, edgeHeaders('carol'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		await carol.request('forge:join', { matchId });
		alice.socket.disconnect();
		bob.socket.disconnect();
		await waitUntil(() => h.handle.matches.get(matchId) === undefined, 'the match nobody is at to be let go of');
		expect(abandoned, 'told while it still ran, before the stop').toEqual([`${matchId}:running`]);
		expect(h.handle.matches.find(matchId)?.status).toBe('stopped');
		expect(h.logs.find((l) => l.evt === 'match-freed')).toMatchObject({ matchId, status: 'stopped' });
		expect(h.io.sockets.adapter.rooms.has(matchId), 'the watcher still connected left its room').toBe(false);

		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches/${matchId}`, { headers: edgeHeaders('alice') });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ matchId, status: 'stopped', seats: [{ seat: 0, kind: 'human' }, { seat: 1, kind: 'human' }] });
		const again = await connect(h.port, edgeHeaders('alice'));
		expect(await again.request('forge:join', { matchId })).toEqual({ error: 'unknown-match', outcome: 'match-gone', message: 'This match has ended. Start a new match to play again.' });
	});

	it('reports a match Forge could not start as a failure, not a hang', async () => {
		const h = await boot();
		const response = fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: '{}',
		});
		await waitUntil(() => h.hosts.length > 0, 'the host');
		h.hosts[0]?.push({ t: 'fatal', message: 'no precon in res/quest/precons has 40 cards' });
		const res = await response;
		expect(res.status).toBe(500);
		expect(((await res.json()) as { error: string }).error).toContain('precon');
	});
});

describe('GET /api/play/matches/:id', () => {
	const seatDecks = async (h: Harness, matchId: string, user: string) => {
		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches/${matchId}`, { headers: edgeHeaders(user) });
		return ((await res.json()) as { seats: { deck: string | null }[] }).seats.map((s) => s.deck);
	};

	it('names a seat’s deck to the one who holds it, and to everyone once the game is over', async () => {
		const h = await boot();
		const matchId = (await startMatch(h)).body.matchId as string;
		const ready = TRANSCRIPT.find((l) => l.t === 'ready') as Extract<BridgeLine, { t: 'ready' }>;
		const [first, second] = ready.seats.map((s) => s.deck);
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		expect(await seatDecks(h, matchId, 'alice')).toEqual([first, null]);
		expect(await seatDecks(h, matchId, 'bob')).toEqual([null, second]);
		expect(await seatDecks(h, matchId, 'carol'), 'a watcher is told neither').toEqual([null, null]);
		h.hosts[0]!.push({ t: 'gameover', winner: 'Seat 1' });
		await waitUntil(() => h.handle.matches.get(matchId)?.status === 'over', 'the game to be over');
		for (const user of ['alice', 'bob', 'carol']) expect(await seatDecks(h, matchId, user), user).toEqual([first, second]);
	});
});

describe('GET /api/play/matches/:id/deck', () => {
	const ALICE_DECK = `[metadata]\nName=Mono White\n[main]\n4 Savannah Lions\n16 Plains\n[sideboard]\n2 Disenchant\n`;
	const BOB_DECK = `[metadata]\nName=Mono Green\n[main]\n20 Forest\n`;
	const deckOf = (h: Harness, matchId: string, user: string) =>
		fetch(`http://127.0.0.1:${h.port}/api/play/matches/${matchId}/deck`, { headers: edgeHeaders(user) });

	it('answers the caller its own seat’s list, and the other seat’s to nobody', async () => {
		const h = await boot();
		const matchId = (await startMatch(h, 'alice', { opponent: 'human', decks: [ALICE_DECK, BOB_DECK] })).body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		// The first to join takes seat 0, which plays the first deck.
		const mine = await deckOf(h, matchId, 'alice');
		expect(mine.status).toBe(200);
		expect(await mine.json()).toEqual({
			name: 'Mono White',
			main: [
				{ name: 'Savannah Lions', count: 4, cost: '{W}' },
				{ name: 'Plains', count: 16, cost: '' },
			],
			sideboard: [{ name: 'Disenchant', count: 2, cost: '{1}{W}' }],
		});
		expect(await (await deckOf(h, matchId, 'bob')).json()).toEqual({ name: 'Mono Green', main: [{ name: 'Forest', count: 20, cost: '' }], sideboard: [] });
		expect((await deckOf(h, matchId, 'carol')).status, 'a caller at no seat is told nothing').toBe(404);
		expect((await deckOf(h, 'm-nope', 'alice')).status, 'nor about a match that is not there').toBe(404);
	});

	/*
	 * measured on the operator's own pod, r-67759762d971, deck hash 81aea98e4291: of the 41
	 * distinct named cards in that drafted Abzan (W/B/G) deck, exactly ONE — Qarsi Revenant — has an
	 * entry in `LIBRARY_CARD_COSTS` (it also happens to be in a catalogued precon); the other 40,
	 * Dusyut Earthcarver among them, are cube-only cards no premade library deck plays. Before this
	 * fix the route answered every line's cost from that one static table regardless of the match's
	 * own format, so a drafted-cube deck's own-deck peek showed a cost (and so a colour) for Qarsi
	 * Revenant alone — the exact shape of the bug, not a guess at it.
	 */
	it('answers each line’s cost from the match’s own cost map, not only the static library table', async () => {
		const CUBE_DECK = `[metadata]\nName=Cube draft r-67759762d971\n[main]\n1 Qarsi Revenant\n1 Dusyut Earthcarver\n1 Forest\n`;
		const CUBE_COSTS: Readonly<Record<string, string>> = { 'Dusyut Earthcarver': '{5}{G}' };
		const costsFor: import('./deck-colors.ts').DeckCosts = (format) => (format === 'draft-r-67759762d971' ? CUBE_COSTS : {});
		const h = await boot({ deckCosts: costsFor });
		const matchId = (await startMatch(h, 'alice', { opponent: 'ai', decks: [CUBE_DECK, null], format: 'draft-r-67759762d971' })).body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		await alice.request('forge:join', { matchId });
		expect(await (await deckOf(h, matchId, 'alice')).json()).toEqual({
			name: 'Cube draft r-67759762d971',
			main: [
				// Not from `LIBRARY_CARD_COSTS` (the fixture carries none of these) — from the match's own
				// map, exactly as `seatDeckColors` already folds this match's music off.
				{ name: 'Qarsi Revenant', count: 1, cost: '' },
				{ name: 'Dusyut Earthcarver', count: 1, cost: '{5}{G}' },
				{ name: 'Forest', count: 1, cost: '' },
			],
			sideboard: [],
		});
	});
});

/*
 * Wave 33 §S, shape 1 — "a scenario is a TEST facility, never a production one.
 * It is honoured only when the server runs with CARDTABLE_PLAY_PROBE=1 …
 * A request carrying `scenario` without the flag is refused, not ignored."
 * This is the HTTP-layer half of that rule: `attachPlay`'s `deps.probe` is what
 * `index.ts` sets from the environment variable (never on in production), and
 * the gate lives ahead of `matches.create` so a scenario can never spend a JVM
 * it was refused.
 */
describe('POST /api/play/matches: scenario needs the probe flag', () => {
	const SCENARIO = 'humanlife=20\nailife=20\n';

	it('refuses a scenario with the probe flag off, before any JVM is spent', async () => {
		const h = await boot({ probe: false });
		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: JSON.stringify({ scenario: SCENARIO }),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'scenario-needs-probe' });
		expect(h.hosts).toHaveLength(0);
	});

	it('refuses a scenario when the flag is simply absent (the production default)', async () => {
		const h = await boot();
		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: JSON.stringify({ scenario: SCENARIO }),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'scenario-needs-probe' });
		expect(h.hosts).toHaveLength(0);
	});

	it('accepts a scenario with the flag on, and carries the text onto the match spec', async () => {
		const h = await boot({ probe: true });
		const { status } = await startMatch(h, 'alice', { scenario: SCENARIO });
		expect(status).toBe(201);
		expect(h.hosts[0]?.spec.scenario).toBe(SCENARIO);
	});

	it('still starts an ordinary match with the flag on and no scenario', async () => {
		const h = await boot({ probe: true });
		const { status } = await startMatch(h);
		expect(status).toBe(201);
		expect(h.hosts[0]?.spec.scenario).toBeUndefined();
	});
});

describe('POST /api/play/matches: avatars needs the probe flag', () => {
	it('refuses avatars without the probe flag, before any JVM is spent', async () => {
		const h = await boot();
		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: JSON.stringify({ avatars: ['mage', 'herald'] }),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'avatars-needs-probe' });
		expect(h.hosts).toHaveLength(0);
	});

	it('carries each seat’s avatar onto the spec with the flag on, and leaves a null seat without one', async () => {
		const h = await boot({ probe: true });
		const { status } = await startMatch(h, 'alice', { avatars: ['mage', null] });
		expect(status).toBe(201);
		expect(h.hosts[0]?.spec.seats.map((s) => (s as { avatarId?: string }).avatarId)).toEqual(['mage', undefined]);
	});

	it('refuses an avatar that is not a sprite id', () => {
		expect(parseStartBody({ avatars: ['../x', null] }).ok).toBe(false);
	});
});

describe('a burst of starts', () => {
	// Hosting test C7: ten starts at once each booted a cold JVM in ~50 s, against ~10 s for one, the
	// slowest 8 s inside the start timeout. Here each "JVM" hosts one match and boots in BOOT_MS once
	// asked for — the test plays Forge, and its pool says so through `room`/`booting`/`watchRoom` as
	// `jvmHostFactory` does — and the timeout is shorter than the burst takes, but longer than one boot.
	it('boots at most coldStarts at once, times none out while it waits, and tells each waiter its place', { timeout: 15_000 }, async () => {
		const LIMIT = 2;
		// Two margins, both in boot time alone so a starved event loop cannot close either: the burst's
		// 5 boot rounds outlast the timeout by 2 boots, and one start's timeout outlasts its own boot by
		// 2 boots. A CPU-starved box spends its slack on the burst's first round, while all ten
		// requests are handled at once: 630 ms on a claw under CI, ~450 ms at a 15 % CPU quota. BURST
		// is a fixed ten, under the ceiling, so the rounds cannot grow; the boot does.
		const BURST = 10;
		const BOOT_MS = 400;
		const TIMEOUT_MS = 3 * BOOT_MS;
		const replay = replayFactory();
		let booted = 0;
		let roomChanged = (): void => undefined;
		const pool = Object.assign(replay.factory, {
			room: () => 'none' as const,
			booting: () => replay.hosts.length - booted,
			watchRoom: (listener: () => void) => {
				roomChanged = listener;
			},
		});
		const h = await boot({ coldStarts: LIMIT, startTimeoutMs: TIMEOUT_MS, host: { factory: pool, hosts: replay.hosts } });
		let bootingNow = 0;
		let peak = 0;
		let seen = 0;
		let stop = false;
		const forge = (async () => {
			while (!stop) {
				for (const host of h.hosts.slice(seen)) {
					seen += 1;
					bootingNow += 1;
					peak = Math.max(peak, bootingNow);
					setTimeout(() => {
						bootingNow -= 1;
						booted += 1;
						host.push(...OPENING);
						roomChanged();
					}, BOOT_MS);
				}
				await new Promise((r) => setTimeout(r, 5));
			}
		})();
		const users = Array.from({ length: BURST }, (_, i) => `burst${i}`);
		const places = new Map<string, number[]>(users.map((u) => [u, []]));
		const answered = new Set<string>();
		const t0 = Date.now();
		const results = users.map(async (user) => {
			const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
				method: 'POST',
				headers: { ...edgeHeaders(user), 'content-type': 'application/json' },
				body: JSON.stringify({ opponent: 'human' }),
			});
			answered.add(user);
			return { user, status: res.status, ms: Date.now() - t0 };
		});
		while (answered.size < BURST) {
			await Promise.all(
				users
					.filter((u) => !answered.has(u))
					.map(async (user) => {
						const res = await fetch(`http://127.0.0.1:${h.port}/api/play/queue`, { headers: edgeHeaders(user) });
						if (res.status !== 200) return;
						const { place } = (await res.json()) as { place: number | null };
						if (place !== null && places.get(user)!.at(-1) !== place) places.get(user)!.push(place);
					}),
			);
			// A place changes once a boot round; polling faster only starves the server it is timing.
			await new Promise((r) => setTimeout(r, BOOT_MS / 5));
		}
		const done = await Promise.all(results);
		stop = true;
		await forge;

		expect(done.filter((r) => r.status !== 201), 'every start answered 201').toEqual([]);
		// The whole burst took longer than one start's timeout: the time in the queue did not count.
		expect(Math.max(...done.map((r) => r.ms))).toBeGreaterThan(TIMEOUT_MS);
		expect(peak, 'JVMs booting at once').toBe(LIMIT);
		const waited = [...places.values()].filter((p) => p.length > 0);
		expect(waited, 'every start past the first two was told its place').toHaveLength(BURST - LIMIT);
		for (const seen of waited) expect(seen, 'a place only falls').toEqual([...seen].sort((a, b) => b - a));
		// And nobody else is told a place for someone else's start.
		const stranger = await fetch(`http://127.0.0.1:${h.port}/api/play/queue`, { headers: edgeHeaders('stranger') });
		expect(await stranger.json()).toEqual({ place: null });
	});
});

describe('two seats over the socket', () => {
	async function twoSeats(
		options: { disconnectGraceMs?: number } = {},
	): Promise<{ h: Harness; matchId: string; alice: Peer; bob: Peer; host: ReplayHost }> {
		const h = await boot(options);
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		return { h, matchId, alice, bob, host: h.hosts[0] as ReplayHost };
	}

	it('seats the first joiner at 0 and the second at 1, each with their own Forge player and snapshot', async () => {
		const { matchId, alice, bob } = await twoSeats();
		const a = (await alice.request('forge:join', { matchId })) as Record<string, unknown>;
		const b = (await bob.request('forge:join', { matchId })) as Record<string, unknown>;
		expect(transportMod.MatchSnapshotSchema.safeParse(a).success).toBe(true);
		expect(transportMod.MatchSnapshotSchema.safeParse(b).success).toBe(true);
		expect([a.seat, a.playerId, b.seat, b.playerId]).toEqual([0, 0, 1, 1]);
		expect((a.cursor as { seq: number }).seq).toBeGreaterThan(0);
	});

	/*
	 * Presence (ledger Z5): a seat's pointer and hands, relayed as sent to the
	 * match's OTHER sockets, stamped with the seat. Forge never hears it and
	 * the message names no card, so there is nothing to redact.
	 */
	it('relays a seat’s battlefield arrangement to the other seat, stamped with the seat, refuses a hand row, and replays the last one to whoever joins next', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const message = { matchId, type: 'arrangement', layout: 'single', rows: { all: [[3, 4], [7]] } };
		alice.socket.emit('forge:arrangement', message);
		// Over the harness's polling transport a broadcast can wait for the next poll: longer than `waitFor`'s default.
		await vi.waitFor(() => expect(bob.arrangements).toHaveLength(1), { timeout: 5_000 });
		expect(bob.arrangements[0]).toEqual({ ...message, seat: 0 });
		await new Promise((r) => setTimeout(r, 60));
		expect(alice.arrangements, 'nothing comes back to the sender').toHaveLength(0);
		expect(h.relays, 'what was relayed is what a recording keeps').toEqual([{ matchId, event: 'forge:arrangement', echo: { ...message, seat: 0 } }]);
		// AE19 (match m-55c8f741c53f left no row order behind, and could not be
		// reproduced): a relay is logged with the board it carried, one row per zone.
		expect(h.logs.filter((l) => l.evt === 'arrangement')).toEqual([
			{ evt: 'arrangement', matchId, seat: 0, zone: 'all', ids: [3, 4, 7], pileSizes: [2, 1] },
		]);
		// A hand row names hidden cards: refused by the schema, logged, never relayed.
		alice.socket.emit('forge:arrangement', { ...message, rows: { hand: [[9]] } });
		await vi.waitFor(() => expect(h.logs.filter((l) => l.evt === 'arrangement-malformed')).toHaveLength(1), { timeout: 5_000 });
		expect(bob.arrangements).toHaveLength(1);
		// A later socket on bob's seat (a reload) is sent alice's last arrangement as it joins.
		const again = await connect(h.port, edgeHeaders('bob'));
		await again.request('forge:join', { matchId });
		await vi.waitFor(() => expect(again.arrangements).toHaveLength(1), { timeout: 5_000 });
		expect(again.arrangements[0]).toEqual({ ...message, seat: 0 });
	});

	// A restored game numbers its cards afresh: an echo kept from before it names cards that are not there.
	it('lets go of what it kept for a joiner when the match moves to a new epoch, and keeps what the seats send after it', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		const joined = (await bob.request('forge:join', { matchId })) as { cursor: { epoch: string } };
		const before = { matchId, type: 'arrangement', layout: 'single', rows: { all: [[3, 4]] } };
		alice.socket.emit('forge:arrangement', before);
		alice.socket.emit('forge:offered', { matchId, type: 'offered', cards: [] });
		await vi.waitFor(() => expect(bob.arrangements).toHaveLength(1), { timeout: 5_000 });

		const hostsBefore = h.hosts.length;
		expect(h.handle.matches.restore(matchId), 'restored from its spec').not.toBeNull();
		await waitUntil(() => h.hosts.length > hostsBefore, 'the restored match’s host');
		(h.hosts.at(-1) as ReplayHost).push(...OPENING);
		await waitUntil(() => bob.frames.some((f) => (f as { cursor: { epoch: string } }).cursor.epoch !== joined.cursor.epoch), 'an envelope of the new epoch');

		const reloaded = await connect(h.port, edgeHeaders('bob'));
		await reloaded.request('forge:join', { matchId });
		await new Promise((r) => setTimeout(r, 100));
		expect(reloaded.arrangements, 'nothing from before the restore').toEqual([]);
		expect(reloaded.offereds, 'nothing from before the restore').toEqual([]);

		const after = { ...before, rows: { all: [[11]] } };
		alice.socket.emit('forge:arrangement', after);
		await vi.waitFor(() => expect(reloaded.arrangements).toEqual([{ ...after, seat: 0 }]), { timeout: 5_000 });
	});

	/*
	 * Offered (the operator, 2026-11-02): the battlefield cards a seat's board draws clickable,
	 * so the other screen's chips keep clear of them. Only cards every other seat sees face up on
	 * a battlefield cross; the opening has none, so a hand card's id and an unknown id are dropped.
	 */
	it('relays a seat’s clickable battlefield cards to the other seat, stamped with the seat, never a card off the battlefield, and replays the last to whoever joins next', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		// The opening has nothing on a battlefield: none of these may cross.
		alice.socket.emit('forge:offered', { matchId, type: 'offered', cards: [1, 2, 3, 9999] });
		await vi.waitFor(() => expect(bob.offereds).toHaveLength(1), { timeout: 5_000 });
		expect(bob.offereds[0], 'nothing in it is on a battlefield').toEqual({ matchId, type: 'offered', cards: [], seat: 0 });
		await new Promise((r) => setTimeout(r, 60));
		expect(alice.offereds, 'nothing comes back to the sender').toHaveLength(0);
		const again = await connect(h.port, edgeHeaders('bob'));
		await again.request('forge:join', { matchId });
		await vi.waitFor(() => expect(again.offereds).toHaveLength(1), { timeout: 5_000 });
		expect(again.offereds[0]).toEqual({ matchId, type: 'offered', cards: [], seat: 0 });
	});

	/*
	 * Placed (AD4 rule 3): the owner moved a spell already on the stack. The id
	 * is a stack item's — public by the time this can be sent — so, like
	 * presence and arrangement, there is nothing here to redact.
	 */
	it('relays a seat’s move of a placed spell to the other seat, stamped with the seat, and replays the last one per spell to whoever joins next', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const message = { matchId, type: 'placed', spell: 48, at: { zone: 'stack' as const, x: 0.3, y: 0.4 } };
		alice.socket.emit('forge:placed', message);
		await vi.waitFor(() => expect(bob.placeds).toHaveLength(1), { timeout: 5_000 });
		expect(bob.placeds[0]).toEqual({ ...message, seat: 0, holders: [] });
		await new Promise((r) => setTimeout(r, 60));
		expect(alice.placeds, 'nothing comes back to the sender').toHaveLength(0);
		// A WAITING trigger's chip is a stack item too, and its id is its ability's negated
		// (`play/adapter.ts`'s `id: -t.id`): its drag crosses like any other's.
		alice.socket.emit('forge:placed', { ...message, spell: -1301 });
		await vi.waitFor(() => expect(bob.placeds).toHaveLength(2), { timeout: 5_000 });
		expect(bob.placeds[1], 'a waiting trigger’s chip moves on the other screen too').toEqual({ ...message, spell: -1301, seat: 0, holders: [] });
		// Malformed (an id that is no item's, a missing `at`): refused, logged, never relayed.
		alice.socket.emit('forge:placed', { ...message, spell: 1.5 });
		alice.socket.emit('forge:placed', { matchId, type: 'placed', spell: 49 });
		await vi.waitFor(() => expect(h.logs.filter((l) => l.evt === 'placed-malformed')).toHaveLength(2), { timeout: 5_000 });
		expect(bob.placeds).toHaveLength(2);
		// A move of a DIFFERENT spell is kept alongside, by its own id.
		alice.socket.emit('forge:placed', { matchId, type: 'placed', spell: 49, at: { zone: null, x: 0.6, y: 0.1 } });
		await vi.waitFor(() => expect(bob.placeds).toHaveLength(3), { timeout: 5_000 });
		// A later socket on bob's seat (a reload) is sent the last move of EACH spell as it joins —
		// the waiting trigger's chip among them, kept by its own negative id.
		const again = await connect(h.port, edgeHeaders('bob'));
		await again.request('forge:join', { matchId });
		await vi.waitFor(() => expect(again.placeds).toHaveLength(3), { timeout: 5_000 });
		expect(again.placeds).toEqual(
			expect.arrayContaining([
				{ ...message, seat: 0, holders: [] },
				{ ...message, spell: -1301, seat: 0, holders: [] },
				{ matchId, type: 'placed', spell: 49, at: { zone: null, x: 0.6, y: 0.1 }, seat: 0, holders: [] },
			]),
		);
	});

	/*
	 * Shared drags (the operator, 2026-11-02): either seat may hold any stack item, both at once. The
	 * server is the one record of who holds it: a grab joins the holders as the newest, a move keeps its
	 * place in line, a drop leaves, and a seat whose socket goes lets go where it last put the item.
	 */
	it('keeps who holds a stack item, newest grab last, and lets a seat go when its socket does', async () => {
		const { matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const at = (x: number) => ({ zone: 'stack' as const, x, y: 0.4 });
		const holdersSeen = (peer: Peer) => peer.placeds.map((p) => (p as { holders: number[] }).holders);
		alice.socket.emit('forge:placed', { matchId, type: 'placed', spell: 48, at: at(0.3), grip: 'grab' });
		await vi.waitFor(() => expect(bob.placeds).toHaveLength(1), { timeout: 5_000 });
		bob.socket.emit('forge:placed', { matchId, type: 'placed', spell: 48, at: at(0.6), grip: 'grab' });
		await vi.waitFor(() => expect(alice.placeds).toHaveLength(1), { timeout: 5_000 });
		alice.socket.emit('forge:placed', { matchId, type: 'placed', spell: 48, at: at(0.25), grip: 'move' });
		await vi.waitFor(() => expect(bob.placeds).toHaveLength(2), { timeout: 5_000 });
		expect(holdersSeen(bob), 'alice took hold; a move of hers keeps her first in line').toEqual([[0], [0, 1]]);
		expect(holdersSeen(alice), 'bob grabbed it second').toEqual([[0, 1]]);
		// Alice's tab goes: she lets go where she last put it, and bob is told.
		alice.socket.disconnect();
		await vi.waitFor(() => expect(bob.placeds).toHaveLength(3), { timeout: 5_000 });
		expect(bob.placeds[2]).toEqual({ matchId, type: 'placed', spell: 48, at: at(0.25), grip: 'drop', seat: 0, holders: [1] });
	});

	it('writes a seat’s client telemetry into the log, stamped with the seat, and relays none of it', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		alice.socket.emit('forge:client', { matchId, kind: 'info', data: { fastMode: false, boardLayout: 'single', reducedMotion: false } });
		alice.socket.emit('forge:client', { matchId, kind: 'landing', data: { card: 42, how: 'flight', dx: 180, dy: -220 } });
		await vi.waitFor(() => expect(h.logs.filter((l) => l.evt === 'client')).toHaveLength(2), { timeout: 5_000 });
		const [info, landing] = h.logs.filter((l) => l.evt === 'client');
		expect(info).toMatchObject({ matchId, seat: 0, kind: 'info', fastMode: false, boardLayout: 'single', reducedMotion: false });
		expect(landing).toMatchObject({ matchId, seat: 0, kind: 'landing', card: 42, how: 'flight', dx: 180, dy: -220 });
		// Malformed (a `null` value, an unknown kind): logged as such, naming the report and the field,
		// never written as an event. The `null` is #20's refused click, whose `said` was null.
		alice.socket.emit('forge:client', { matchId, kind: 'info', data: { what: 'click-refused', card: 7, said: null } });
		alice.socket.emit('forge:client', { matchId, kind: 'guess', data: {} });
		await vi.waitFor(() => expect(h.logs.filter((l) => l.evt === 'client-malformed')).toHaveLength(2), { timeout: 5_000 });
		const [nullValue, unknownKind] = h.logs.filter((l) => l.evt === 'client-malformed');
		expect(nullValue).toMatchObject({ kind: 'info', what: 'click-refused', errors: ['data.said: Invalid input'] });
		expect(unknownKind).toMatchObject({ kind: 'guess', errors: [expect.stringMatching(/^kind: /)] });
		expect(h.logs.filter((l) => l.evt === 'client')).toHaveLength(2);
		await new Promise((r) => setTimeout(r, 60));
		expect(bob.presences, 'nothing reaches the other seat').toHaveLength(0);
	});

	it('keeps a watcher’s own window in the log under the watcher seat, and nothing else of its', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const carol = await connect(h.port, edgeHeaders('carol'));
		await carol.request('forge:join', { matchId });
		carol.socket.emit('forge:client', { matchId, kind: 'info', data: { fastMode: false, boardLayout: 'single', reducedMotion: false } });
		carol.socket.emit('forge:client', { matchId, kind: 'perf', data: { what: 'board', n: 1, turn: 3 } });
		carol.socket.emit('forge:client', { matchId, kind: 'landing', data: { card: 42, how: 'flight', dx: 1, dy: 2 } });
		await vi.waitFor(() => expect(h.logs.filter((l) => l.evt === 'client')).toHaveLength(2), { timeout: 5_000 });
		expect(h.logs.filter((l) => l.evt === 'client')).toEqual([
			expect.objectContaining({ matchId, seat: -1, kind: 'info' }),
			expect.objectContaining({ matchId, seat: -1, kind: 'perf', what: 'board' }),
		]);
		await new Promise((r) => setTimeout(r, 60));
		expect(h.logs.filter((l) => l.evt === 'client'), 'a landing is a seat’s gesture: a watcher has none').toHaveLength(2);
	});

	it('writes a seat’s frame-rate reports into the log with every field the browser sent', async () => {
		const { h, matchId, alice } = await twoSeats();
		await alice.request('forge:join', { matchId });
		// The three shapes `frame-watch.ts` sends for one bad stretch, at their widest.
		const stretch = { what: 'stretch', n: 1, ms: 2140, frames: 31, worstMs: 412, over50: 18, over100: 9, fps: 14.5, freeze: true, suppressed: 2, attribution: 'loaf', longs: 12, longMaxMs: 412, why: 'recovered' };
		const board = { what: 'board', n: 1, beats: 2, anims: 34, animTop: 'ram×10,t:transform×12,crash×2', paceQueue: 3, phase: 'COMBAT_DAMAGE', turn: 7, whose: 'theirs', mine: 8, theirs: 9, hand: 4, stack: 0, dom: 5321, ui: '0.32.469', window: '2080x1324' };
		const loaf = { what: 'loaf', n: 1, rank: 1, atMs: 120, ms: 412, blockMs: 340, workMs: 300, renderMs: 40, layoutMs: 72, scripts: 4, forcedMs: 180, s1: 'TimerHandler:setTimeout|ram|index-abc.js:1234|260|f150' };
		for (const data of [stretch, board, loaf]) alice.socket.emit('forge:client', { matchId, kind: 'perf', data });
		await vi.waitFor(() => expect(h.logs.filter((l) => l.evt === 'client')).toHaveLength(3), { timeout: 5_000 });
		expect(h.logs.filter((l) => l.evt === 'client-malformed')).toEqual([]);
		const [a, b, c] = h.logs.filter((l) => l.evt === 'client');
		expect(a).toEqual({ evt: 'client', matchId, seat: 0, participantId: expect.any(String), kind: 'perf', ...stretch });
		expect(b).toEqual({ evt: 'client', matchId, seat: 0, participantId: expect.any(String), kind: 'perf', ...board });
		expect(c).toEqual({ evt: 'client', matchId, seat: 0, participantId: expect.any(String), kind: 'perf', ...loaf });
	});

	it('relays a seat’s presence to the other seat, stamped with the seat, never back to the sender, and never from a watcher', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const message = {
			matchId,
			type: 'presence',
			pointer: { zone: 'battlefield', x: 0.25, y: 0.5 },
			held: true,
			from: { zone: 'hand', x: 0.1, y: 0.9 },
		};
		alice.socket.emit('forge:presence', message);
		await vi.waitFor(() => expect(bob.presences).toHaveLength(1), { timeout: 5_000 });
		expect(bob.presences[0]).toEqual({ ...message, anchor: null, arranging: null, fromAnchor: null, handMove: null, placing: null, seat: 0 });
		await new Promise((r) => setTimeout(r, 60));
		expect(alice.presences, 'nothing comes back to the sender').toHaveLength(0);

		// A hand reorder's two indices relay the same way — never a card id or name.
		alice.socket.emit('forge:presence', { ...message, handMove: { from: 0, to: 2 } });
		await vi.waitFor(() => expect(bob.presences).toHaveLength(2), { timeout: 5_000 });
		expect(bob.presences[1]).toEqual({ ...message, anchor: null, arranging: null, fromAnchor: null, handMove: { from: 0, to: 2 }, placing: null, seat: 0 });

		// `anchor`: the zone, the nearest battlefield card by id (public there) and the offset in its box.
		const anchor = { zone: 'battlefield', own: true, row: null, card: 42, item: null, x: 1.4, y: 0.6 };
		alice.socket.emit('forge:presence', { ...message, anchor });
		await vi.waitFor(() => expect(bob.presences).toHaveLength(3), { timeout: 5_000 });
		expect(bob.presences[2]).toEqual({ ...message, anchor, arranging: null, fromAnchor: null, handMove: null, placing: null, seat: 0 });
		// A hand slot is an INDEX, never a card id; a pre-deploy sender's anchor (no `card`) relays with it null.
		const { card: _card, ...handSlot } = { ...anchor, zone: 'hand', item: 2 };
		alice.socket.emit('forge:presence', { ...message, anchor: handSlot });
		await vi.waitFor(() => expect(bob.presences).toHaveLength(4), { timeout: 5_000 });
		expect(bob.presences[3]).toEqual({ ...message, anchor: { ...handSlot, card: null }, arranging: null, fromAnchor: null, handMove: null, placing: null, seat: 0 });

		// Malformed: dropped and logged, not relayed. A card id would be malformed too — the schema
		// is strict — and so is an `anchor` whose card is not an id, or an offset past its bound.
		alice.socket.emit('forge:presence', { ...message, cardId: 42 });
		alice.socket.emit('forge:presence', { matchId, type: 'presence', pointer: { zone: 'hand', x: 2, y: 0 }, held: false, from: null });
		alice.socket.emit('forge:presence', { ...message, handMove: { from: 0, to: -1 } });
		alice.socket.emit('forge:presence', { ...message, anchor: { ...anchor, card: '42' } });
		alice.socket.emit('forge:presence', { ...message, anchor: { ...anchor, x: 51 } });
		await vi.waitFor(() => expect(h.logs.filter((l) => l.evt === 'presence-malformed')).toHaveLength(5), { timeout: 5_000 });
		expect(bob.presences).toHaveLength(4);

		// A match spans a deploy: a tab still on the OLD bundle sends a spot's old `owner` field, its
		// own `handRows` and no `anchor` at all. That shape still relays — never dropped, never logged
		// as malformed — with `anchor` and `fromAnchor` defaulted to null, and `owner` and `handRows` gone, not merely
		// ignored by the receiver.
		alice.socket.emit('forge:presence', { matchId, type: 'presence', pointer: { zone: 'battlefield', owner: 'you', x: 0.25, y: 0.5 }, held: false, from: null, handRows: 2 });
		await vi.waitFor(() => expect(bob.presences).toHaveLength(5), { timeout: 5_000 });
		expect(bob.presences[4]).toEqual({
			matchId,
			type: 'presence',
			pointer: { zone: 'battlefield', x: 0.25, y: 0.5 },
			anchor: null,
			held: false,
			from: null,
			fromAnchor: null,
			arranging: null,
			handMove: null,
			placing: null,
			seat: 0,
		});
		expect(Object.keys(bob.presences[4] as object), 'the old row count never crosses').not.toContain('handRows');
		expect(h.logs.filter((l) => l.evt === 'presence-malformed'), 'still 5: the old shape was never malformed').toHaveLength(5);

		// A watcher (both seats held) sends, and nobody hears it.
		const watcher = await connect(h.port, edgeHeaders('carol'));
		await watcher.request('forge:join', { matchId });
		watcher.socket.emit('forge:presence', message);
		await new Promise((r) => setTimeout(r, 80));
		expect(bob.presences, 'a watcher’s pointer belongs to nobody').toHaveLength(5);
	});

	it('keeps the last 512 placed spells for whoever joins next, and lets the oldest go', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		for (let spell = 1; spell <= 513; spell += 1) alice.socket.emit('forge:placed', { matchId, type: 'placed', spell, at: { zone: 'stack', x: 0.3, y: 0.4 } });
		await waitUntil(() => h.relays.filter((r) => r.event === 'forge:placed').length === 513, 'every move relayed');
		const again = await connect(h.port, edgeHeaders('bob'));
		await again.request('forge:join', { matchId });
		const spells = again.placeds.map((p) => (p as { spell: number }).spell);
		expect(spells).toHaveLength(512);
		expect(spells, 'the oldest went').not.toContain(1);
		expect(spells).toContain(2);
		expect(spells).toContain(513);
	});

	it('drops a seat’s presence, arrangements, offers and telemetry past each one’s cap for the second', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const caps = {
			presence: transportMod.PRESENCE_MAX_PER_SECOND,
			arrangement: transportMod.ARRANGEMENT_MAX_PER_SECOND,
			offered: transportMod.OFFERED_MAX_PER_SECOND,
			client: transportMod.CLIENT_EVENT_MAX_PER_SECOND,
		};
		expect(caps, 'the four caps').toEqual({ presence: 40, arrangement: 20, offered: 20, client: 20 });
		// Start just past a second's edge, so a burst of three caps' worth spans at most two windows.
		await new Promise((r) => setTimeout(r, 1020 - (Date.now() % 1000)));
		for (let i = 0; i < 3 * caps.presence; i += 1) alice.socket.emit('forge:presence', { matchId, type: 'presence', pointer: { zone: 'battlefield', x: 0.25, y: 0.5 }, held: false, from: null });
		for (let i = 0; i < 3 * caps.arrangement; i += 1) alice.socket.emit('forge:arrangement', { matchId, type: 'arrangement', layout: 'single', rows: { all: [[i + 1]] } });
		for (let i = 0; i < 3 * caps.offered; i += 1) alice.socket.emit('forge:offered', { matchId, type: 'offered', cards: [i + 1] });
		for (let i = 0; i < 3 * caps.client; i += 1) alice.socket.emit('forge:client', { matchId, kind: 'info', data: { fastMode: false, boardLayout: 'single', reducedMotion: false } });
		// Unlimited, and read after all of the above: when bob has it, he has everything that crossed.
		alice.socket.emit('forge:placed', { matchId, type: 'placed', spell: 48, at: { zone: 'stack', x: 0.3, y: 0.4 } });
		await vi.waitFor(() => expect(bob.placeds).toHaveLength(1), { timeout: 5_000 });
		const crossed = { presence: bob.presences.length, arrangement: bob.arrangements.length, offered: bob.offereds.length, client: h.logs.filter((l) => l.evt === 'client').length };
		for (const [kind, cap] of Object.entries(caps)) {
			const n = crossed[kind as keyof typeof crossed];
			expect(n, `${kind}: at least one second's worth`).toBeGreaterThanOrEqual(cap);
			expect(n, `${kind}: at most two seconds' worth of a burst of three`).toBeLessThanOrEqual(2 * cap);
		}
	});
	it('seats a third person as a watcher (2026-10-12), and refuses a join for a match that does not exist', async () => {
		const { h, matchId, alice, bob } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const carol = await connect(h.port, edgeHeaders('carol'));
		// Both seats held: carol WATCHES (see 'a third account watches a full match').
		expect(await carol.request('forge:join', { matchId })).toMatchObject({ matchId, seat: 0 });
		const dave = await connect(h.port, edgeHeaders('dave'));
		// A resync before any join is still refused: there is nothing to resync.
		expect(await dave.request('forge:resync', { matchId })).toEqual({ error: 'not-joined' });
		// A generic refusal keeps the bare `{ error }` shape it always had — only
		// `match-gone` carries the outcome and the words. See socket.ts's header.
		expect(await carol.request('forge:join', { matchId: 'm-000000000000' })).toMatchObject({
			error: 'unknown-match',
			outcome: 'match-gone',
		});
	});

	it("never puts one byte of the other seat's hidden cards in what either peer received", async () => {
		const { matchId, alice, bob, host } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		host.push(PROBE_ASK, ...AFTER_PROBE);
		await waitUntil(() => alice.frames.length > 0 && bob.frames.length > 0, 'live frames to both seats');
		await alice.request('forge:resync', { matchId });
		await bob.request('forge:resync', { matchId });

		for (const [seat, peer] of [
			[0, alice],
			[1, bob],
		] as const) {
			const { secrets } = secretsFor(rawStatesOf(TRANSCRIPT, seat), seat);
			expect(secrets.size).toBeGreaterThan(0);
			const raw = TRANSCRIPT.filter((l) => l.t === 'frame' && l.seat === seat).map((l) => JSON.stringify(l)).join('\n');
			expect(leaked(secrets, raw).length).toBe(secrets.size);
			expect(leaked(secrets, peer.transcript())).toEqual([]);
		}
	});

	it('streams live frames per seat on one contiguous cursor that continues from the snapshot', async () => {
		const { h, matchId, alice, bob, host } = await twoSeats();
		const snaps = [
			(await alice.request('forge:join', { matchId })) as { cursor: { seq: number; epoch: string } },
			(await bob.request('forge:join', { matchId })) as { cursor: { seq: number; epoch: string } },
		];
		// The join re-sends the prompt and buttons of the moment after the snapshot.
		await waitUntil(() => alice.frames.length >= 2 && bob.frames.length >= 2, 'the post-snapshot re-sends');
		host.push(PROBE_ASK, ...AFTER_PROBE);
		// the transcript's own closing window (seat 1's opening
		// Upkeep priority) is auto-passed — Upkeep is not a stop phase — so
		// `match.ts` withholds it whole rather than forwarding it. Two fewer
		// frames than the bridge sent, for seat 1 only; read off the log,
		// never guessed, so a different fixture change cannot hide behind it.
		await waitUntil(() => h.logs.some((l) => l.evt === 'prompt-withheld'), 'the withheld window to be decided');
		const withheld = h.logs.filter((l) => l.evt === 'prompt-withheld') as { seat: number }[];
		const expected = [0, 1].map((seat) => {
			const bridgeCount = TRANSCRIPT.slice(PROBE_AT).filter((l) => l.t === 'frame' && l.seat === seat).length;
			// Each withheld window is TWO bridge frames (prompt, buttons) that
			// become ZERO emitted ones — never one, since neither half goes out.
			const withheldForSeat = withheld.filter((w) => w.seat === seat).length * 2;
			return bridgeCount - withheldForSeat;
		});
		await waitUntil(
			() => alice.frames.length >= 2 + (expected[0] ?? 0) && bob.frames.length >= 2 + (expected[1] ?? 0),
			'every live frame',
		);
		for (const [i, peer] of [alice, bob].entries()) {
			const parsed = peer.frames.map((f) => transportMod.ServerEnvelopeSchema.parse(f));
			const base = snaps[i]?.cursor.seq ?? 0;
			expect(parsed.map((e) => e.cursor.seq)).toEqual(parsed.map((_, k) => base + k + 1));
			expect(new Set(parsed.map((e) => e.cursor.epoch))).toEqual(new Set([snaps[i]?.cursor.epoch]));
		}
		const aliceAsks = alice.frames.filter((f) => (f as { frame: { kind: string } }).frame.kind === 'ask');
		const bobAsks = bob.frames.filter((f) => (f as { frame: { kind: string } }).frame.kind === 'ask');
		expect([aliceAsks.length, bobAsks.length]).toEqual([1, 0]);
	});

	it("carries a seat's answer to Forge, and only the asked seat's", async () => {
		const { matchId, alice, bob, host } = await twoSeats();
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		host.push(PROBE_ASK);
		await waitUntil(() => alice.frames.some((f) => (f as { frame: { kind: string } }).frame.kind === 'ask'), 'the ask');
		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		const answer = { kind: 'reply', callId, method: 'showConfirmDialog', result: true };
		bob.send({ matchId, frame: answer });
		alice.send({ matchId, frame: { ...answer, result: 'yes' } }); // wrong type for the method
		alice.send({ matchId, frame: answer });
		await waitUntil(() => host.commands.length > 0, 'the reply to reach Forge');
		expect(host.commands).toEqual([{ t: 'reply', seat: 0, callId, result: true }]);
	});

	it('carries an act sent right behind the join, before its ack: the seat is held from the moment the join is read', async () => {
		const { h, matchId, host } = await twoSeats();
		// A browser's socket: over a websocket the two packets can arrive in one read, and are handled in one tick.
		const alice = await connect(h.port, edgeHeaders('alice'), undefined, 'websocket');
		const joined = alice.request('forge:join', { matchId });
		alice.send({ matchId, frame: { kind: 'act', method: 'concede' } });
		await joined;
		await waitUntil(() => host.commands.length > 0, 'the concede to reach Forge');
		expect(host.commands).toEqual([{ t: 'act', seat: 0, frame: { kind: 'act', method: 'concede' } }]);
		expect(harness?.logs.filter((l) => l.evt === 'c2s-not-joined')).toEqual([]);
	});

	it('keeps the open ask through a refresh and through a departure longer than the grace, and re-asks the returning tab (prod m-dd37bda1c441)', async () => {
		// A short grace, so the test outlives it quickly.
		const { h, matchId, alice, bob, host } = await twoSeats({ disconnectGraceMs: 200 });
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		host.push(PROBE_ASK);
		await waitUntil(() => alice.frames.length > 2, 'the ask');

		// A refresh: the new tab joins first, then the old one's close lands.
		const aliceAgain = await connect(h.port, edgeHeaders('alice'));
		const again = (await aliceAgain.request('forge:join', { matchId })) as { seat: number };
		expect(again.seat).toBe(0);
		alice.socket.disconnect();
		await waitUntil(() => h.logs.some((l) => l.evt === 'left'), 'the old tab to leave');
		expect(host.commands).toEqual([]);

		aliceAgain.socket.disconnect();
		await new Promise((r) => setTimeout(r, 600));
		expect(host.commands).toEqual([]);

		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		const aliceBack = await connect(h.port, edgeHeaders('alice'));
		await aliceBack.request('forge:join', { matchId });
		await waitUntil(() => aliceBack.frames.some((e) => (e as { frame: { callId?: string } }).frame.callId === callId), 'the ask, re-sent to the returning tab');
		aliceBack.send({ matchId, frame: { kind: 'reply', callId, method: 'showConfirmDialog', result: true } });
		await waitUntil(() => host.commands.length > 0, 'the answer to reach Forge');
		expect(host.commands).toEqual([{ t: 'reply', seat: 0, callId, result: true }]);
	});
});

/*
 * Item 4's server half (wave 29 §B): *"i noticed you're still not pulling in
 * the watchparty selected avatars. why not?"* — `ForgeSession.seatIdentities` asks
 * `deps.seatAvatar` for each seat holder's face (the room's, in production) and
 * sends it on `forge:seats`, beside `playerId`, to every socket that joins or
 * resyncs.
 *
 * These cases start a match DIRECTLY against `POST /api/play/matches` (not
 * through the room gate, which is `http/tables.test.ts`'s route) — the two
 * files' done-whens are deliberately split this way: this one proves the
 * WIRE shape reaching the client, that one proves the ROOM's member lands in
 * the right seat.
 */
describe('forge:seats: item 4’s server half', () => {
	it("carries the avatar beside playerId, and a seat with none carries the absent state — never null, never ''", async () => {
		const h = await boot({ faces: new Map([['alice', 'wanderer']]) });
		const { body } = await startMatch(h, 'alice', { opponent: 'human' });
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));

		const a = (await alice.request('forge:join', { matchId })) as Record<string, unknown>;
		// Alice joins first: at the instant HER join is answered, bob has not
		// claimed his seat yet, so her own first `forge:seats` correctly reports
		// seat 1 unclaimed — that half is asserted separately below, from a
		// resync taken once both have joined.
		const b = (await bob.request('forge:join', { matchId })) as Record<string, unknown>;
		// The join ack itself is untouched: `MatchSnapshotSchema` is `.strict()`
		// and not this lane's schema to widen, so the new field rides a separate
		// event rather than this one.
		expect(transportMod.MatchSnapshotSchema.safeParse(a).success).toBe(true);
		expect(transportMod.MatchSnapshotSchema.safeParse(b).success).toBe(true);
		expect(a).not.toHaveProperty('seats');

		await waitUntil(() => alice.seatsEvents.length > 0 && bob.seatsEvents.length > 0, 'both seats to be told their identities');
		// Bob joined second, after alice's seat was already claimed, so his own
		// first event is the one that shows BOTH seats claimed.
		const event = bob.seatsEvents[0] as { matchId: string; seats: unknown[] };
		expect(event.matchId).toBe(matchId);
		// Seat 1's own coin-toss bar is already open at this exact event (the
		// seed fixes who is asked first) — a real, current fact, not a stale one.
		// Seat 1's live Play/Draw bar is also the coin toss (AE17): both rows carry it.
		const coinToss = { winner: 1, at: expect.any(Number) as number };
		expect(event.seats).toEqual([
			{ seat: 0, claimed: true, playerId: 0, avatarId: 'wanderer', coinToss },
			{ seat: 1, claimed: true, playerId: 1, waitingOn: { method: 'confirm', hostCard: null }, holds: true, coinToss },
		]);
		// ABSENT, not `avatarId: undefined` and not `avatarId: null` — the same
		// bug `D-avatar-field.md` §3 names: an empty/null value survives a
		// `!== undefined` check and draws as a broken image where the fallback
		// belonged.
		expect(event.seats[1]).not.toHaveProperty('avatarId');
		const wire = JSON.stringify(bob.seatsEvents);
		expect(wire).toContain('"avatarId":"wanderer"');
		expect(wire).not.toContain('"avatarId":null');
		expect(wire).not.toContain('"avatarId":""');
	});

	it('is told again, the same way, on a resync', async () => {
		const h = await boot({ faces: new Map([['alice', 'sage']]) });
		const { body } = await startMatch(h, 'alice', { opponent: 'human' });
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		await alice.request('forge:join', { matchId });
		await waitUntil(() => alice.seatsEvents.length > 0, 'the join to carry it');

		await alice.request('forge:resync', { matchId });
		await waitUntil(() => alice.seatsEvents.length > 1, 'the resync to carry it too');
		expect(alice.seatsEvents[1]).toEqual(alice.seatsEvents[0]);
	});

	/*
	 * Wave 32, Q6 — *"watchparty chat and the game are desynced when i change
	 * avatars"*. `ForgeSession.seatAvatarChanged` is what `routes.ts` calls when the identity
	 * route changes a member who holds a seat, and EVERY socket in the match must
	 * hear the new roster.
	 */
	it('Q6: an avatar changed mid-match reaches every socket in the match, on forge:seats', async () => {
		const faces = new Map([
			['alice', 'sage'],
			['bob', 'herald'],
		]);
		const h = await boot({ faces });
		const { body } = await startMatch(h, 'alice', { opponent: 'human' });
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });

		faces.set('alice', 'wanderer');
		(h.handle.matches.get(matchId) as import('./match.ts').Match).session.seatAvatarChanged(0);

		// Wait on the frame the change itself sends, not on a count: seat 1's wait is told the room
		// `WAITING_ON_GRACE_MS` after the match opens, and on a loaded runner that roster goes out
		// before the change, with the old face, and can still be in flight to Alice when a count is read.
		type Seats = { matchId: string; seats: { seat: number; avatarId?: string }[] };
		const heard = (peer: Peer) => peer.seatsEvents.some((e) => (e as Seats).seats[0]?.avatarId === 'wanderer');
		await waitUntil(() => heard(alice) && heard(bob), 'every socket to hear the change');
		for (const peer of [alice, bob]) {
			const event = peer.seatsEvents.at(-1) as Seats;
			expect(event.matchId).toBe(matchId);
			expect(event.seats.map((x) => x.avatarId)).toEqual(['wanderer', 'herald']);
		}
	});

	it('a watcher (no seat of its own) is told the roster too — a face is not hidden information', async () => {
		const h = await boot();
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const carol = await connect(h.port, edgeHeaders('carol'));
		expect(await carol.request('forge:join', { matchId })).toMatchObject({ matchId, seat: 0 });
		await waitUntil(() => carol.seatsEvents.length > 0, 'the watcher’s roster');
		// Told, not told once: a wait the roster carries is told after a 150 ms grace
		// (`checkWaitingOn`), so a join inside that window hears the roster again when it is.
		const told = carol.seatsEvents.at(-1) as { matchId: string; seats: { seat: number; claimed: boolean }[] };
		expect(told.matchId).toBe(matchId);
		expect(told.seats.map((s) => [s.seat, s.claimed])).toEqual([
			[0, true],
			[1, true],
		]);
	});
});

/*
 * The match's music plays one of the viewer's own deck colours, so each seat is
 * told its own deck's, before its role; a watcher, holding no deck, is told none.
 */
describe('forge:deck-colors', () => {
	it("tells each seat its own deck's colours before its role, and a watcher null", async () => {
		const h = await boot();
		const red = '[metadata]\nName=Red\n[main]\n4 Lightning Bolt\n20 Mountain\n';
		const gruul = '[metadata]\nName=Gruul\n[main]\n4 Lightning Bolt\n4 Giant Growth\n16 Forest\n';
		const { body } = await startMatch(h, 'alice', { opponent: 'human', decks: [red, gruul] });
		const matchId = body.matchId as string;
		const told = async (user: string): Promise<string[]> => {
			const peer = await connect(h.port, edgeHeaders(user));
			const order: string[] = [];
			peer.socket.on('forge:deck-colors', (p: unknown) => order.push(JSON.stringify(p)));
			peer.socket.on('forge:role', () => order.push('role'));
			await peer.request('forge:join', { matchId });
			await waitUntil(() => order.includes('role'), `${user}'s role`);
			return order;
		};
		expect(await told('alice')).toEqual([JSON.stringify({ matchId, colors: ['R'] }), 'role']);
		expect(await told('bob')).toEqual([JSON.stringify({ matchId, colors: ['R', 'G'] }), 'role']);
		expect(await told('carol')).toEqual([JSON.stringify({ matchId, colors: null }), 'role']);
	});
});

/* ── Wave 10: crash and reconnect, over the real socket ─────────────── */

type Envelope = { cursor: { seq: number; epoch: string }; frame: { kind: string; method: string; callId?: string; title?: string; matchEnded?: boolean } };
const STATE_METHODS = new Set(['setGameView', 'openView', 'applyDelta']);

/** What a browser holds: the snapshot's frames, then every state frame after it, folded. */
function boardOf(snapshot: { frames: unknown[] }, frames: unknown[]): Map<string, unknown> {
	const after = (frames as Envelope[]).filter((e) => STATE_METHODS.has(e.frame.method)).map((e) => e.frame);
	return foldFrames([...snapshot.frames, ...after] as unknown as StateFrame[]);
}

function isEndedNotice(payload: unknown): boolean {
	const f = (payload as Envelope).frame;
	return f.method === 'showErrorDialog' && f.matchEnded === true;
}

describe('reconnect: a browser refresh mid-match', () => {
	it('closes the old socket FIRST, then rejoins: same seat, same board, the same open ask — and Forge never hears "disconnected"', async () => {
		// A 1 s grace, outlived below after the rejoin: the rejoin must DISARM the abort, not merely beat it.
		const h = await boot({ disconnectGraceMs: 1000 });
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		const first = (await alice.request('forge:join', { matchId })) as { seat: number; frames: unknown[] };
		await bob.request('forge:join', { matchId });
		const host = h.hosts[0] as ReplayHost;
		host.push(PROBE_ASK);
		await waitUntil(() => alice.frames.some((f) => (f as Envelope).frame.kind === 'ask'), 'the ask');
		const boardBefore = boardOf(first, alice.frames);
		expect(boardBefore.size).toBeGreaterThan(50);

		// The refresh, in the order a browser does it.
		alice.socket.disconnect();
		await waitUntil(() => h.logs.some((l) => l.evt === 'left' && l.seat === 0 && l.stillHere === false), 'the old page to go');
		const aliceAgain = await connect(h.port, edgeHeaders('alice'));
		const again = (await aliceAgain.request('forge:join', { matchId })) as { seat: number; frames: unknown[]; cursor: { epoch: string } };
		expect(again.seat).toBe(0);
		expect(again.cursor.epoch).toBe((alice.frames[0] as Envelope).cursor.epoch);
		expect(boardOf(again, [])).toEqual(boardBefore);

		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		await waitUntil(() => aliceAgain.frames.some((f) => (f as Envelope).frame.callId === callId), 'the same ask, re-sent');
		await new Promise((r) => setTimeout(r, 1500));
		expect(host.commands).toEqual([]);
		aliceAgain.send({ matchId, frame: { kind: 'reply', callId, method: 'showConfirmDialog', result: true } });
		await waitUntil(() => host.commands.length > 0, 'the answer to reach Forge');
		expect(host.commands).toEqual([{ t: 'reply', seat: 0, callId, result: true }]);
	});
});

/*
 * Full control is a per-seat preference the server holds and no frame carries,
 * so a page that has just joined has no way to know it — which is exactly how a
 * refresh came to draw the toggle off while the server still had the seat in
 * full control. The server now says so on `forge:full-control`, the same event
 * and the same payload the client sends, to the socket it has just answered.
 *
 * These cases are over REAL sockets: what is asserted is the bytes a browser
 * would receive. The client's half — adopting it — is
 * `games/magic/ui/src/play/live/match.test.ts`.
 */
describe('full control survives a refresh', () => {
	it('tells a joining socket what this seat is set to, and a refreshed page is told ON', async () => {
		const h = await boot({ disconnectGraceMs: 1000 });
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });

		// Every join is told, so a page that has it ON and a server that does not
		// is corrected too. The default is off, and that is what the first join says.
		await waitUntil(() => alice.fullControls.length > 0 && bob.fullControls.length > 0, 'both first joins to be told');
		expect(alice.fullControls).toEqual([{ matchId, on: false }]);
		expect(bob.fullControls).toEqual([{ matchId, on: false }]);

		// The player opens the hatch.
		alice.setFullControl({ matchId, on: true });
		await waitUntil(() => h.handle.matches.get(matchId)?.session.fullControl(0) === true, 'the server to hold full control');

		// The refresh, in the order a browser does it: the old socket goes, a new
		// one joins. It is a NEW page — it starts with the toggle off and nothing
		// of the old one's memory.
		alice.socket.disconnect();
		await waitUntil(() => h.logs.some((l) => l.evt === 'left' && l.seat === 0 && l.stillHere === false), 'the old page to go');
		const aliceAgain = await connect(h.port, edgeHeaders('alice'));
		const again = (await aliceAgain.request('forge:join', { matchId })) as { seat: number };
		expect(again.seat).toBe(0);

		await waitUntil(() => aliceAgain.fullControls.length > 0, 'the refreshed page to be told');
		expect(aliceAgain.fullControls).toEqual([{ matchId, on: true }]);
		// And it is the seat's own state, not the match's: bob is untouched.
		expect(bob.fullControls).toEqual([{ matchId, on: false }]);
		expect(h.handle.matches.get(matchId)?.session.fullControl(1)).toBe(false);

		// A resync is told too — the same reason a resync re-sends the prompt.
		await aliceAgain.request('forge:resync', { matchId });
		await waitUntil(() => aliceAgain.fullControls.length > 1, 'the resync to be told');
		expect(aliceAgain.fullControls).toEqual([
			{ matchId, on: true },
			{ matchId, on: true },
		]);

		// It is the parsed payload, nothing more: the client's own strict schema
		// accepts every one of these, which is what makes the echo adoptable.
		for (const payload of aliceAgain.fullControls) {
			expect(transportMod.FullControlSchema.safeParse(payload).success).toBe(true);
		}
	});

	it('a watcher (no seat of its own) is told no full-control state — there is no seat to have a preference', async () => {
		const h = await boot();
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const carol = await connect(h.port, edgeHeaders('carol'));
		expect(await carol.request('forge:join', { matchId })).toMatchObject({ matchId, seat: 0 });
		await waitUntil(() => carol.roles.length > 0, 'the watcher’s role');
		expect(carol.fullControls).toEqual([]);
	});
});

/*
 * The settings' End step checkbox (AF28: *"on by default … and it can be turned
 * off"*). `forge:stop-preference` is the wire half — client → server only, over
 * REAL sockets — of moving the seat's OWN `StopPolicy` (`ForgeSession.setStopPolicy`,
 * wave 26 §E); the shortcut decision itself is `auto.test.ts`'s "the opponent’s
 * End step stops only for a real play" case.
 */
describe('the End step stop preference', () => {
	it('toggles END_OF_TURN out of and back into stopWithPlayOnTheirTurn, and only this seat’s', async () => {
		const h = await boot();
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const match = h.handle.matches.get(matchId);

		// The default: on, exactly `DEFAULT_STOP_POLICY`, for both seats.
		expect(match?.session.stopPolicy(0)).toEqual(DEFAULT_STOP_POLICY);
		expect(match?.session.stopPolicy(1)).toEqual(DEFAULT_STOP_POLICY);

		alice.setStopPreference({ matchId, type: 'stopPreference', stopAtEndStep: false });
		await waitUntil(() => match?.session.stopPolicy(0).stopWithPlayOnTheirTurn.includes('END_OF_TURN') === false, 'seat 0 to drop the stop');
		expect(match?.session.stopPolicy(0)).toEqual({ ...DEFAULT_STOP_POLICY, stopWithPlayOnTheirTurn: ['COMBAT_DECLARE_ATTACKERS', 'COMBAT_DECLARE_BLOCKERS'] });
		// Bob never asked for it — a preference of the person in the seat, exactly
		// like full control.
		expect(match?.session.stopPolicy(1)).toEqual(DEFAULT_STOP_POLICY);

		// Flipping it on again restores the default exactly — not a field wiped,
		// a value re-derived from whatever the seat was already on.
		alice.setStopPreference({ matchId, type: 'stopPreference', stopAtEndStep: true });
		await waitUntil(() => match?.session.stopPolicy(0).stopWithPlayOnTheirTurn.includes('END_OF_TURN') === true, 'seat 0 to hold the stop again');
		expect(match?.session.stopPolicy(0)).toEqual(DEFAULT_STOP_POLICY);
	});

	it('composes with a policy the seat already had, rather than resetting it', async () => {
		// Wave 27 §C's hatch — `CARDTABLE_PLAY_STOP_POLICY` — starts both seats on
		// STRICT_PAYMENT_POLICY, same device the suite above this one exercises.
		const original = process.env[STOP_POLICY_ENV];
		process.env[STOP_POLICY_ENV] = 'strictPayment';
		try {
			const h = await boot();
			const { body } = await startMatch(h);
			const matchId = body.matchId as string;
			const alice = await connect(h.port, edgeHeaders('alice'));
			await alice.request('forge:join', { matchId });
			const match = h.handle.matches.get(matchId);
			expect(match?.session.stopPolicy(0)).toEqual(STRICT_PAYMENT_POLICY);

			alice.setStopPreference({ matchId, type: 'stopPreference', stopAtEndStep: false });
			await waitUntil(() => match?.session.stopPolicy(0).stopWithPlayOnTheirTurn.includes('END_OF_TURN') === false, 'the setting to land');
			// Every OTHER field of the seat's starting policy survives —
			// `unambiguousPayment` stays `'auto'`, not reset to the module default's
			// `'forgeAuto'`.
			expect(match?.session.stopPolicy(0)).toEqual({ ...STRICT_PAYMENT_POLICY, stopWithPlayOnTheirTurn: ['COMBAT_DECLARE_ATTACKERS', 'COMBAT_DECLARE_BLOCKERS'] });
		} finally {
			if (original === undefined) delete process.env[STOP_POLICY_ENV];
			else process.env[STOP_POLICY_ENV] = original;
		}
	});

	it('a malformed payload is logged and refused, never applied', async () => {
		const h = await boot();
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		await alice.request('forge:join', { matchId });
		const match = h.handle.matches.get(matchId);

		alice.setStopPreference({ matchId, type: 'somethingElse', stopAtEndStep: true });
		await waitUntil(() => h.logs.some((l) => l.evt === 'stop-preference-malformed'), 'the refusal to be logged');
		expect(match?.session.stopPolicy(0)).toEqual(DEFAULT_STOP_POLICY);
	});

	it('a socket that never joined this match cannot move a seat it is not in', async () => {
		const h = await boot();
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const outsider = await connect(h.port, edgeHeaders('outsider'));
		outsider.setStopPreference({ matchId, type: 'stopPreference', stopAtEndStep: true });
		await waitUntil(() => h.logs.some((l) => l.evt === 'stop-preference-not-joined'), 'the refusal to be logged');
		expect(h.handle.matches.get(matchId)?.session.stopPolicy(0)).toEqual(DEFAULT_STOP_POLICY);
	});
});

describe('crash: the JVM dies mid-match', () => {
	it('leaves the server and its sockets up, tells both seats, and keeps telling a seat that resyncs', async () => {
		const h = await boot();
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		(h.hosts[0] as ReplayHost).exit('the JVM exited (code null, signal SIGKILL); see /tmp/x/bridge.stderr.txt');

		await waitUntil(() => [alice, bob].every((p) => p.frames.some(isEndedNotice)), 'both seats to be told');
		for (const p of [alice, bob]) expect(transportMod.ServerEnvelopeSchema.safeParse(p.frames.find(isEndedNotice)).success).toBe(true);
		expect(alice.socket.connected && bob.socket.connected).toBe(true);

		const status = await fetch(`http://127.0.0.1:${h.port}/api/play/matches/${matchId}`, { headers: edgeHeaders('alice') });
		expect(((await status.json()) as { status: string }).status).toBe('failed');

		// A resync after the crash: the board it had, then the notice again.
		const seen = alice.frames.length;
		const snap = (await alice.request('forge:resync', { matchId })) as { frames: unknown[] };
		expect(snap.frames.length).toBeGreaterThan(0);
		await waitUntil(() => alice.frames.slice(seen).some(isEndedNotice), 'the notice after the resync');

		// The server survived: the next match starts and seats people.
		const next = await startMatch(h, 'carol');
		expect(next.status).toBe(201);
		const carol = await connect(h.port, edgeHeaders('carol'));
		expect(((await carol.request('forge:join', { matchId: next.body.matchId })) as { seat: number }).seat).toBe(0);
	});
});

describe('the gate and identity', () => {
	it('refuses a socket handshake below the floor', async () => {
		const h = await boot();
		await expect(connect(h.port, {})).rejects.toThrow();
	});

	it('ignores a dev identity unless the insecure hatch is open — with a real edge it would be identity by assertion', async () => {
		const h = await boot({ devIdentity: true });
		expect(h.logs.some((l) => l.evt === 'dev-identity-refused')).toBe(true);
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const one = await connect(h.port, edgeHeaders('alice'), { devUser: 'one' });
		const two = await connect(h.port, edgeHeaders('alice'), { devUser: 'two' });
		const a = (await one.request('forge:join', { matchId })) as { seat: number };
		const b = (await two.request('forge:join', { matchId })) as { seat: number };
		expect([a.seat, b.seat]).toEqual([0, 0]);
	});
});

/* ── the test seed reaches the match spec ────────────────────────────── */

describe('CARDTABLE_PLAY_SEED', () => {
	const ORIGINAL = process.env.CARDTABLE_PLAY_SEED;
	afterEach(() => {
		if (ORIGINAL === undefined) delete process.env.CARDTABLE_PLAY_SEED;
		else process.env.CARDTABLE_PLAY_SEED = ORIGINAL;
	});

	/*
	 * `e2e/play.spec.ts` proves a spell resolves with nobody pressing a button,
	 * which it can only do if the game ever offers a castable spell. Unseeded,
	 * the shuffle decides that: on 2026-09-25 CI drew a hand where Forge
	 * offered nothing but lands (`casts: []`), and the proof failed on luck.
	 * `MatchSpec.seed` fixes Forge's shuffles, the coin toss and the precon
	 * pick, and `bridgeConfig` spreads the whole spec to the JVM — but nothing
	 * on the PRODUCT path ever set it, so only `jvm.test.ts` (which builds a
	 * spec by hand) could ask for one.
	 */
	it('rides onto the spec when set, and is absent otherwise', () => {
		delete process.env.CARDTABLE_PLAY_SEED;
		const unseeded = parseStartBody({});
		expect(unseeded.ok).toBe(true);
		if (!unseeded.ok) return;
		expect(unseeded.spec.seed, 'production must not be seeded').toBeUndefined();

		process.env.CARDTABLE_PLAY_SEED = '20260925';
		const seeded = parseStartBody({});
		expect(seeded.ok).toBe(true);
		if (!seeded.ok) return;
		expect(seeded.spec.seed).toBe(20260925);
	});

	it('ignores a value that is not a number rather than seeding with NaN', () => {
		process.env.CARDTABLE_PLAY_SEED = 'not-a-seed';
		const r = parseStartBody({});
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.spec.seed).toBeUndefined();
	});
});

/* ── a seat can be set strict, from outside the process (wave 27 §C) ─── */

describe(STOP_POLICY_ENV, () => {
	const ORIGINAL = process.env[STOP_POLICY_ENV];
	afterEach(() => {
		if (ORIGINAL === undefined) delete process.env[STOP_POLICY_ENV];
		else process.env[STOP_POLICY_ENV] = ORIGINAL;
	});

	/*
	 * Wave 26 §E gave every seat its own `StopPolicy` (`match.ts`,
	 * `SeatState.policy`) and nothing could select one — the values are module
	 * constants in `auto.ts`, so naming `STRICT_PAYMENT_POLICY` meant importing
	 * it, which only a unit test can do. The visible cost: wave 27 §B could not
	 * screenshot a live mana payment, because `DEFAULT_STOP_POLICY`'s
	 * `unambiguousPayment: 'forgeAuto'` has the server press Forge's own Auto the
	 * instant the window opens, so no browser is ever shown the ask.
	 *
	 * Shaped after `CARDTABLE_PLAY_SEED` above, and for the same reason: read off
	 * THIS server's environment, unset in every deployment.
	 */
	it('names a policy when set, and names nothing otherwise', () => {
		delete process.env[STOP_POLICY_ENV];
		expect(parseStopPolicyEnv(process.env), 'production must not pick a policy').toBeNull();
		// An empty value is the same as unset — a shell that exports the variable
		// blank has not selected anything.
		expect(parseStopPolicyEnv({ [STOP_POLICY_ENV]: '' })).toBeNull();

		process.env[STOP_POLICY_ENV] = 'strictPayment';
		expect(parseStopPolicyEnv(process.env)).toEqual({ name: 'strictPayment', policy: STRICT_PAYMENT_POLICY });
		// …and that is the value that makes a payment the player's to click.
		expect(STRICT_PAYMENT_POLICY.unambiguousPayment).toBe('auto');
		expect(DEFAULT_STOP_POLICY.unambiguousPayment).toBe('forgeAuto');
	});

	it('resolves every name it advertises, and trims the shell whitespace off one', () => {
		expect(parseStopPolicyEnv({ [STOP_POLICY_ENV]: 'default' })?.policy).toEqual(DEFAULT_STOP_POLICY);
		expect(parseStopPolicyEnv({ [STOP_POLICY_ENV]: 'arena' })?.policy).toEqual(DEFAULT_STOP_POLICY);
		expect(parseStopPolicyEnv({ [STOP_POLICY_ENV]: '  strictPayment\n' })?.policy).toEqual(STRICT_PAYMENT_POLICY);
	});

	/*
	 * S3, wave 64: `fullControl` no longer resolves here. It duplicated the wire
	 * flag (`forge:full-control` / `ForgeSession.setFullControl`, checked ahead of any
	 * policy on every gate) with no documented reason an operator would reach
	 * for the env hatch instead — `FULL_CONTROL_POLICY` itself is untouched and
	 * still directly importable for the suites that pin it.
	 */
	it('no longer answers to `fullControl` — it duplicated the wire flag', () => {
		const r = parseStopPolicyEnv({ [STOP_POLICY_ENV]: 'fullControl' });
		expect(r).not.toBeNull();
		expect(r?.policy).toBeNull();
	});

	/*
	 * A typo must be loud. Falling back to the default silently would play the
	 * whole match under the policy the operator was trying to move off, and the
	 * screenshot would be of nothing — which is exactly the week
	 * `CARDTABLE_PLAY_SEED` spent set on a server that could not start Forge.
	 */
	it('reports an unknown name rather than quietly falling back', () => {
		const r = parseStopPolicyEnv({ [STOP_POLICY_ENV]: 'strict-payment' });
		expect(r).not.toBeNull();
		expect(r?.name).toBe('strict-payment');
		expect(r?.policy).toBeNull();
	});

	it('starts a real match’s seats on the named policy, and on the default when unset', async () => {
		delete process.env[STOP_POLICY_ENV];
		const plain = await boot();
		const { body: plainBody } = await startMatch(plain);
		const plainMatch = plain.handle.matches.get(plainBody.matchId as string);
		expect(plainMatch?.session.stopPolicy(0), 'production must keep DEFAULT_STOP_POLICY').toEqual(DEFAULT_STOP_POLICY);
		expect(plainMatch?.session.stopPolicy(1)).toEqual(DEFAULT_STOP_POLICY);
		expect(plain.logs.some((l) => l.evt === 'stop-policy-selected')).toBe(false);
		await plain.close();

		process.env[STOP_POLICY_ENV] = 'strictPayment';
		const strict = await boot();
		expect(strict.logs.find((l) => l.evt === 'stop-policy-selected')).toMatchObject({
			name: 'strictPayment',
			unambiguousPayment: 'auto',
		});
		const { body } = await startMatch(strict);
		const match = strict.handle.matches.get(body.matchId as string);
		expect(match?.session.stopPolicy(0)).toEqual(STRICT_PAYMENT_POLICY);
		expect(match?.session.stopPolicy(1)).toEqual(STRICT_PAYMENT_POLICY);
		// The per-seat mechanism is untouched: one seat still moves alone.
		expect(match?.session.setStopPolicy(1, DEFAULT_STOP_POLICY)).toEqual({ ok: true });
		expect(match?.session.stopPolicy(0)).toEqual(STRICT_PAYMENT_POLICY);
		expect(match?.session.stopPolicy(1)).toEqual(DEFAULT_STOP_POLICY);
	});

	it('logs an unknown name at attach and leaves the seats on the default', async () => {
		process.env[STOP_POLICY_ENV] = 'strict-payment';
		const h = await boot();
		expect(h.logs.find((l) => l.evt === 'stop-policy-unknown')).toMatchObject({ name: 'strict-payment' });
		const { body } = await startMatch(h);
		expect(h.handle.matches.get(body.matchId as string)?.session.stopPolicy(0)).toEqual(DEFAULT_STOP_POLICY);
	});
});

/* ── A refusal a player can read, and a shutdown that says so (Wave 22 §E) ── */

describe('a match that is gone says so, in words', () => {
	it("answers a join for a match nobody has heard of with the outcome AND the sentence, not just 'unknown-match'", async () => {
		const h = await boot();
		const alice = await connect(h.port, edgeHeaders('alice'));
		const ack = (await alice.request('forge:join', { matchId: 'm-000000000000' })) as Record<string, unknown>;
		// `error` is unchanged, so anything that only reads it behaves as before…
		expect(ack.error).toBe('unknown-match');
		// …and the two new fields are what the client renders instead of the code.
		expect(ack.outcome).toBe('match-gone');
		expect(ack.message).toBe(socketMod.MATCH_GONE_WORDS);
		expect(String(ack.message)).toMatch(/restarted/);
		expect(h.logs.find((l) => l.evt === 'match-gone')).toMatchObject({ matchId: 'm-000000000000', event: 'join' });
	});

	it('says the same to a stranger asking after a match that has ENDED, and names the reason when there is one', async () => {
		const { h, matchId, alice, host } = await twoSeatsFor();
		await alice.request('forge:join', { matchId });
		host.exit('the JVM exited (code 1, signal null); see /tmp/x/bridge.stderr.txt');
		await waitUntil(() => h.handle.matches.get(matchId)?.status === 'failed', 'the match to fail');

		// The seat that was playing still gets its board back, with the notice.
		expect(await alice.request('forge:resync', { matchId })).toMatchObject({ matchId, seat: 0 });
		// Anyone else is told it is gone, with the cause and no server path in it.
		const carol = await connect(h.port, edgeHeaders('carol'));
		const ack = (await carol.request('forge:join', { matchId })) as Record<string, unknown>;
		expect(ack).toMatchObject({ error: 'unknown-match', outcome: 'match-gone' });
		expect(String(ack.message)).toContain('code 1');
		expect(String(ack.message)).not.toContain('bridge.stderr.txt');
	});

	async function twoSeatsFor(): Promise<{ h: Harness; matchId: string; alice: Peer; host: ReplayHost }> {
		const h = await boot();
		const { body } = await startMatch(h);
		const alice = await connect(h.port, edgeHeaders('alice'));
		return { h, matchId: body.matchId as string, alice, host: h.hosts[0] as ReplayHost };
	}
});

/** The game-over notice a seat's result screen is drawn from. */
const isFinishGame = (f: unknown): boolean => (f as { frame?: { method?: string } }).frame?.method === 'finishGame';

/**
 * A JVM pool whose matches outlive the process that started them, the way the
 * real one's do: a host handed over on shutdown is offered to the next process
 * (`orphans`), which takes it back by replaying everything it ever said
 * (`attach`, as the real host replays `<run>/stream.jsonl`). A host that was
 * not handed over died with its process and is offered to nobody.
 */
function jvmPool(): { factory: MatchHostFactory<BridgeLine, BridgeCommand>; hosts: ReplayHost[] } {
	const hosts: ReplayHost[] = [];
	const handed: { host: DurableHost; record: MatchRecord }[] = [];
	const offered = new Set<string>();
	class DurableHost extends ReplayHost {
		readonly said: BridgeLine[] = [];
		epoch: string | null = null;
		owners: (string | null)[] = [];
		override push(...lines: BridgeLine[]): void {
			this.said.push(...lines);
			super.push(...lines);
		}
		remember(state: { epoch: string; owners: (string | null)[] }): void {
			this.epoch = state.epoch;
			this.owners = state.owners;
		}
		handOver(): boolean {
			const at = new Date().toISOString();
			handed.push({ host: this, record: { matchId: this.matchId, hostId: 'h-000000000000', startedAt: at, epoch: this.epoch, owners: this.owners, spec: this.spec, orphanedAt: at } });
			return true;
		}
	}
	const make = (id: string, spec: MatchSpec, events: HostEvents<BridgeLine, BridgeCommand>): DurableHost => {
		const host = new DurableHost(id, spec as ForgeMatchSpec, events);
		hosts.push(host);
		return host;
	};
	return {
		hosts,
		factory: Object.assign(make, {
			orphans: async () => handed.filter((h) => !offered.has(h.record.matchId)).map((h) => (offered.add(h.record.matchId), h.record)),
			attach: (record: MatchRecord, events: HostEvents<BridgeLine, BridgeCommand>) => {
				const back = make(record.matchId, record.spec!, events);
				back.push(...handed.find((h) => h.record.matchId === record.matchId)!.host.said);
				return back;
			},
		}),
	};
}

describe('shutdown', () => {
	it('refuses a new match in a sentence, and tells the seats of one that cannot outlive the server', async () => {
		const h = await boot();
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const mark = { alice: alice.frames.length, bob: bob.frames.length };

		// The replay host's Forge dies with this process — it has no `handOver` —
		// so this match is in the `ended` half and its seats are owed words.
		const outcome = h.handle.shutdown('The server is restarting for a deploy.');
		// `reaped` is empty because a `ReplayHost` factory has no `reapOnExit` — it
		// runs no JVM to reap. `host.test.ts` is where that half is proved.
		expect(outcome).toEqual({ handed: [], ended: [matchId], reaped: { killed: [], kept: [], left: [] } });

		await waitUntil(() => alice.frames.length > mark.alice && bob.frames.length > mark.bob, 'the ending notice at both seats');
		for (const [peer, from] of [
			[alice, mark.alice],
			[bob, mark.bob],
		] as const) {
			const notice = peer.frames.slice(from).map((f) => (f as { frame: { method?: string; message?: string } }).frame);
			expect(notice.map((f) => f.method)).toContain('showErrorDialog');
			expect(notice.find((f) => f.method === 'showErrorDialog')?.message).toBe('The server is restarting for a deploy.');
		}
		expect(h.handle.matches.find(matchId)?.status).toBe('stopped');

		// And nothing new is started by a process on its way out.
		const res = await fetch(`http://127.0.0.1:${h.port}/api/play/matches`, {
			method: 'POST',
			headers: { ...edgeHeaders('carol'), 'content-type': 'application/json' },
			body: '{}',
		});
		expect(res.status).toBe(503);
		expect((await res.json()) as { error: string }).toEqual({ error: 'The server is restarting for a deploy.' });
	});

	/**
	 * The operator, 2026-10-17 ~09:50Z: a deploy landed while both players were
	 * on a finished game's result screen (prod m-e055472e0d6e, `status:"over"` at
	 * shutdown, `handed:[]`). A finished match was never handed over, so its JVM
	 * was reaped with this process and the next one answered the join `match-gone`
	 * — "no longer running … the server restarted" over a game that had ended
	 * properly. A finished match still being looked at is a match like any other:
	 * it outlives a deploy with its board and its ending.
	 */
	// Forge run 40553022704, w32: the deploy's boot told the room its match was gone (`releaseGoneMatches`)
	// before the host's asynchronous `orphans()` had answered, so an avatar change after the deploy reached
	// no match. A host may answer late (a JVM on another machine); `adopted` is what the caller waits on.
	it('`adopted` settles only once a slow host has offered its orphans and they are in the registry', async () => {
		const pool = jvmPool();
		const before = await boot({ host: pool });
		const { body } = await startMatch(before);
		const matchId = body.matchId as string;
		before.handle.shutdown('The server is restarting for a deploy.');
		await before.close();
		harness = null;

		const offer = pool.factory.orphans!.bind(pool.factory);
		const slow = Object.assign(pool.factory, { orphans: async () => (await new Promise((r) => setTimeout(r, 50)), offer()) });
		const after = await boot({ host: { factory: slow, hosts: pool.hosts } });
		expect(after.handle.matches.get(matchId)).toBeUndefined();
		await after.handle.adopted;
		expect(after.handle.matches.get(matchId)?.status).toBe('running');
	});

	// Prod v0.53.0, 2026-11-06 16:00Z: the server listened only once adopted, 19.7 s after boot, and the
	// whole site was down for it. It listens first now, so a seat can ask before its match is back.
	it('a join and a /play read that come before the match is adopted wait for it: neither is told the match is gone', async () => {
		const pool = jvmPool();
		const before = await boot({ host: pool });
		const { body } = await startMatch(before);
		const matchId = body.matchId as string;
		before.handle.shutdown('The server is restarting for a deploy.');
		await before.close();
		harness = null;

		let release = (): void => {};
		const held = new Promise<void>((r) => (release = r));
		const offer = pool.factory.orphans!.bind(pool.factory);
		const late = Object.assign(pool.factory, { orphans: async () => (await held, offer()) });
		const after = await boot({ host: { factory: late, hosts: pool.hosts } });
		const alice = await connect(after.port, edgeHeaders('alice'));
		const join = alice.request('forge:join', { matchId }) as Promise<Record<string, unknown>>;
		const read = fetch(`http://127.0.0.1:${after.port}/api/play/matches/${matchId}`, { headers: edgeHeaders('alice') });
		let answered = false;
		void join.then(() => (answered = true));
		await new Promise((r) => setTimeout(r, 100));
		expect(answered, 'nothing answers before the match is adopted').toBe(false);

		release();
		const ack = await join;
		expect(ack.outcome).toBeUndefined();
		expect(ack).toMatchObject({ matchId, seat: 0 });
		expect((await read).status).toBe(200);
		expect(after.logs.filter((l) => l.evt === 'match-gone')).toEqual([]);
	});

	it('hands a FINISHED match over like a running one, so both seats get its board and its ending back after a deploy', async () => {
		const pool = jvmPool();
		const before = await boot({ host: pool });
		const { body } = await startMatch(before);
		const matchId = body.matchId as string;
		const alice = await connect(before.port, edgeHeaders('alice'));
		const bob = await connect(before.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		pool.hosts[0]!.push({ t: 'gameover', winner: 'Seat 1' });
		await waitUntil(() => [alice, bob].every((p) => p.frames.some(isFinishGame)), 'both seats to see the game end');

		const outcome = before.handle.shutdown('The server is restarting for a deploy.');
		await before.close();
		harness = null;

		const after = await boot({ host: pool });
		for (const [user, seat] of [
			['alice', 0],
			['bob', 1],
		] as const) {
			const peer = await connect(after.port, edgeHeaders(user));
			const ack = (await peer.request('forge:join', { matchId })) as Record<string, unknown>;
			expect(ack.outcome, `${user} is not told the match is gone`).toBeUndefined();
			expect(ack).toMatchObject({ matchId, seat });
			await waitUntil(() => peer.frames.some(isFinishGame), `${user} to be told the game ended`);
		}
		expect(after.logs.filter((l) => l.evt === 'match-gone')).toEqual([]);
		expect(outcome).toMatchObject({ handed: [matchId], ended: [] });
		expect(after.handle.matches.get(matchId)?.status).toBe('over');
	});

	/**
	 * The half lane U found missing: a game that had already finished — status
	 * `over`, where it waits out `overGraceMs`, ten minutes — used to be in
	 * neither the handed list nor the ending list, so `shutdown` never called
	 * `stop()` on it and its Forge JVM outlived the server with no `orphanedAt`.
	 * `handOver` now considers it like any match that holds a JVM; one whose host
	 * cannot outlive us (the replay host has no `handOver`) is ended and stopped.
	 */
	it("stops a FINISHED match whose host cannot be handed over — it was the leak's first half", async () => {
		const h = await boot();
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const host = h.hosts[0] as ReplayHost;
		const alice = await connect(h.port, edgeHeaders('alice'));
		await alice.request('forge:join', { matchId });

		host.push({ t: 'gameover', winner: 'Seat 1' });
		await waitUntil(() => h.handle.matches.get(matchId)?.status === 'over', 'the game to finish');
		expect(host.stopped).toBe(false);

		const outcome = h.handle.shutdown('The server is restarting for a deploy.');
		expect(outcome.handed).toEqual([]);
		expect(outcome.ended).toEqual([matchId]);
		// The point: something asked its host to stop. Before lane U nothing did.
		expect(host.stopped).toBe(true);
		expect(h.handle.matches.find(matchId)?.status).toBe('stopped');
	});
});

/*
 * One controlling socket per seat, and it is the newest (the operator, 2026-11-05: *"the active
 * players should not be able to reach spectator mode for the game they are assigned to"*). A second
 * window on a held seat takes it; the window it took it from is told `elsewhere` and let go of.
 * Two windows never both act: *"it would be really messy if two clients were capable of performing
 * game actions"*.
 */
describe('a newer connection for a seat takes it', () => {
	async function aliceTwice(tabs: { first?: string; second?: string } = {}): Promise<{
		h: Harness;
		matchId: string;
		first: Peer;
		second: Peer;
		host: ReplayHost;
		callId: string;
	}> {
		const h = await boot({ disconnectGraceMs: 1000 });
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const first = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await first.request('forge:join', { matchId, ...(tabs.first === undefined ? {} : { tabId: tabs.first }) });
		await bob.request('forge:join', { matchId });
		await waitUntil(() => first.roles.length > 0, 'the first socket’s role');
		expect(first.roles).toEqual([{ matchId, role: 'player' }]);
		const host = h.hosts[0] as ReplayHost;
		host.push(PROBE_ASK);
		await waitUntil(() => first.frames.some((f) => (f as { frame: { kind: string } }).frame.kind === 'ask'), 'the ask');
		const second = await connect(h.port, edgeHeaders('alice'));
		const joined = (await second.request('forge:join', { matchId, ...(tabs.second === undefined ? {} : { tabId: tabs.second }) })) as { seat: number };
		expect(joined.seat).toBe(0);
		return { h, matchId, first, second, host, callId: (PROBE_ASK.frame as { callId: string }).callId };
	}

	it('the new window plays: it is told player, re-sent the open ask, and its answer reaches Forge', async () => {
		const { h, matchId, second, host, callId } = await aliceTwice({ first: 'tab-aaaaaaaa', second: 'tab-bbbbbbbb' });
		await waitUntil(() => second.roles.length > 0, 'the new window’s role');
		expect(second.roles).toEqual([{ matchId, role: 'player' }]);
		await waitUntil(() => second.frames.some((f) => (f as { frame: { callId?: string } }).frame.callId === callId), 'the open ask');
		second.send({ matchId, frame: { kind: 'reply', callId, method: 'showConfirmDialog', result: true } });
		await waitUntil(() => host.commands.length > 0, 'the new window’s reply');
		expect(host.commands).toEqual([{ t: 'reply', seat: 0, callId, result: true }]);
		expect(h.logs.filter((l) => l.evt === 'seat-taken-over')).toEqual([expect.objectContaining({ matchId, seat: 0, socketId: second.socket.id, replaced: expect.any(String) })]);
	});

	it('the old window is told elsewhere and let go of; the seat is never marked gone', async () => {
		const { h, matchId, first } = await aliceTwice({ first: 'tab-aaaaaaaa', second: 'tab-bbbbbbbb' });
		await waitUntil(() => !first.socket.connected, 'the old window to be let go');
		expect(first.roles).toEqual([{ matchId, role: 'player' }, { matchId, role: 'elsewhere' }]);
		const left = h.logs.filter((l) => l.evt === 'left' && l.seat === 0);
		expect(left).toEqual([expect.objectContaining({ reason: 'server namespace disconnect', stillHere: true })]);
	});

	it('a join with no tab id (a bundle from before them) takes the seat the same way', async () => {
		const { matchId, first, second } = await aliceTwice();
		await waitUntil(() => second.roles.length > 0 && !first.socket.connected, 'the takeover');
		expect(second.roles).toEqual([{ matchId, role: 'player' }]);
		expect(first.roles.at(-1)).toEqual({ matchId, role: 'elsewhere' });
	});

	it('Play here in the old window takes the seat back: the one it lost to is told elsewhere in turn', async () => {
		const { h, matchId, first, second } = await aliceTwice({ first: 'tab-aaaaaaaa', second: 'tab-bbbbbbbb' });
		await waitUntil(() => !first.socket.connected, 'the first takeover');
		const again = await connect(h.port, edgeHeaders('alice'));
		await again.request('forge:join', { matchId, tabId: 'tab-aaaaaaaa' });
		await waitUntil(() => again.roles.length > 0 && !second.socket.connected, 'the second takeover');
		expect(again.roles).toEqual([{ matchId, role: 'player' }]);
		expect(second.roles).toEqual([{ matchId, role: 'player' }, { matchId, role: 'elsewhere' }]);
	});

	/*
	 * Match m-ca7bad04b715, 2026-10-28: the operator's tab lost its socket without a close
	 * reaching the server and reconnected 8 s later. The dead socket is `stale` here: still open
	 * as far as the server can tell, which is exactly what it was.
	 */
	describe('the same tab coming back', () => {
		const TAB = 'tab-aaaaaaaa';

		async function staleSeat(): Promise<{ h: Harness; matchId: string; stale: Peer; host: ReplayHost }> {
			const h = await boot({ disconnectGraceMs: 1000 });
			const { body } = await startMatch(h);
			const matchId = body.matchId as string;
			const stale = await connect(h.port, edgeHeaders('alice'));
			const bob = await connect(h.port, edgeHeaders('bob'));
			await stale.request('forge:join', { matchId, tabId: TAB });
			await bob.request('forge:join', { matchId });
			await waitUntil(() => stale.roles.length > 0, 'the first socket’s role');
			expect(stale.roles).toEqual([{ matchId, role: 'player' }]);
			return { h, matchId, stale, host: h.hosts[0] as ReplayHost };
		}

		it('takes the seat at once and tells the dead socket nothing', async () => {
			const { h, matchId, stale, host } = await staleSeat();
			const back = await connect(h.port, edgeHeaders('alice'));
			await back.request('forge:join', { matchId, tabId: TAB });
			await waitUntil(() => back.roles.length > 0, 'the reconnect’s role');
			expect(back.roles).toEqual([{ matchId, role: 'player' }]);
			await waitUntil(() => !stale.socket.connected, 'the old socket to be retired');
			expect(stale.roles).toEqual([{ matchId, role: 'player' }]);
			expect(h.logs.filter((l) => l.evt === 'tab-rejoined')).toEqual([expect.objectContaining({ matchId, seat: 0, socketId: back.socket.id, replaced: expect.any(String) })]);
			expect(h.logs.filter((l) => l.evt === 'seat-taken-over')).toEqual([]);

			host.push(PROBE_ASK);
			const callId = (PROBE_ASK.frame as { callId: string }).callId;
			await waitUntil(() => back.frames.some((f) => (f as { frame: { kind: string } }).frame.kind === 'ask'), 'the ask');
			back.send({ matchId, frame: { kind: 'reply', callId, method: 'showConfirmDialog', result: true } });
			await waitUntil(() => host.commands.length > 0, 'the reconnected tab’s reply');
			expect(host.commands).toEqual([{ t: 'reply', seat: 0, callId, result: true }]);
		});

		it('never crosses participants: another account sending the same tab id takes nothing', async () => {
			const { h, matchId, stale } = await staleSeat();
			// Both seats are held, so carol watches — and her copy of alice's tab id changes nothing.
			const carol = await connect(h.port, edgeHeaders('carol'));
			await carol.request('forge:join', { matchId, tabId: TAB });
			await waitUntil(() => carol.roles.length > 0, 'carol’s role');
			expect(carol.roles).toEqual([{ matchId, role: 'watcher' }]);
			// And bob, who holds the other seat, sending it from a second socket takes only his own.
			const bobAgain = await connect(h.port, edgeHeaders('bob'));
			const joined = (await bobAgain.request('forge:join', { matchId, tabId: TAB })) as { seat: number };
			expect(joined.seat).toBe(1);
			await waitUntil(() => bobAgain.roles.length > 0, 'bob’s role');
			expect(bobAgain.roles).toEqual([{ matchId, role: 'player' }]);
			await new Promise((r) => setTimeout(r, 100));
			expect(stale.socket.connected).toBe(true);
			expect(h.logs.filter((l) => l.evt === 'tab-rejoined')).toEqual([]);
		});
	});
});

/*
 * One live tab per player per room (`../room/session.ts`): a seat's join from a tab that does not hold
 * the room is refused instead of silently taking the seat, and a take — the screen's claim with `take`,
 * after its player said yes — retires the old tab's match socket with it.
 */
describe('the match socket under one live tab per player', () => {
	const TAB_A = 'tab-aaaaaaaa';
	const TAB_B = 'tab-bbbbbbbb';

	async function aliceHolds(): Promise<{ h: Harness; matchId: string; first: Peer; clock: { now: number } }> {
		const clock = { now: 1_000_000 };
		const h = await boot({ disconnectGraceMs: 1000, sessions: { now: () => clock.now } });
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const first = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await first.request('forge:join', { matchId, tabId: TAB_A });
		await bob.request('forge:join', { matchId });
		await waitUntil(() => first.roles.length > 0, 'the first socket’s role');
		expect(first.roles).toEqual([{ matchId, role: 'player' }]);
		return { h, matchId, first, clock };
	}

	it('a second tab’s join is refused while the first is live: the seat stays where it was, and nobody is told elsewhere', async () => {
		const { h, matchId, first } = await aliceHolds();
		const second = await connect(h.port, edgeHeaders('alice'));
		expect(await second.request('forge:join', { matchId, tabId: TAB_B })).toEqual({ error: 'session-elsewhere' });
		// A round trip on the first socket, which the server answers with that socket's role again, behind
		// the ack: once that second role is here, so is anything the refusal sent the socket before it.
		await first.request('forge:resync', { matchId });
		await waitUntil(() => first.roles.length > 1, 'the resync’s own role');
		expect(first.socket.connected).toBe(true);
		expect(first.roles).toEqual([
			{ matchId, role: 'player' },
			{ matchId, role: 'player' },
		]);
		expect(h.logs.filter((l) => l.evt === 'seat-taken-over')).toEqual([]);
		expect(h.logs).toContainEqual(expect.objectContaining({ evt: 'session-elsewhere', room: matchId }));
	});

	it('a take retires the old tab’s match socket, and the new tab’s join then plays the seat', async () => {
		const { h, matchId, first } = await aliceHolds();
		const taken: unknown[] = [];
		first.socket.on('session:taken', (m: unknown) => taken.push(m));
		const screen = await connect(h.port, edgeHeaders('alice'));
		expect(await screen.socket.emitWithAck('session:claim', { room: matchId, tabId: TAB_B })).toEqual({ room: matchId, status: 'held' });
		expect(await screen.socket.emitWithAck('session:claim', { room: matchId, tabId: TAB_B, take: true })).toEqual({ room: matchId, status: 'granted' });
		await waitUntil(() => !first.socket.connected, 'the old tab’s match socket to be retired');
		expect(taken).toEqual([{ room: matchId }]);

		const second = await connect(h.port, edgeHeaders('alice'));
		const joined = (await second.request('forge:join', { matchId, tabId: TAB_B })) as { seat: number };
		expect(joined.seat).toBe(0);
		await waitUntil(() => second.roles.length > 0, 'the new tab’s role');
		expect(second.roles).toEqual([{ matchId, role: 'player' }]);
		expect(h.logs.filter((l) => l.evt === 'session-taken')).toEqual([expect.objectContaining({ room: matchId, holder: 'live', retired: 1 })]);
	});

	it('the same tab reloading is the same holder: its join plays at once, no question asked', async () => {
		const { h, matchId } = await aliceHolds();
		const reloaded = await connect(h.port, edgeHeaders('alice'));
		const joined = (await reloaded.request('forge:join', { matchId, tabId: TAB_A })) as { seat: number };
		expect(joined.seat).toBe(0);
		await waitUntil(() => reloaded.roles.length > 0, 'the reload’s role');
		expect(reloaded.roles).toEqual([{ matchId, role: 'player' }]);
		expect(h.logs.filter((l) => l.evt === 'session-elsewhere')).toEqual([]);
	});

	it('a holder silent past the window is taken from without asking', async () => {
		const { h, matchId, first, clock } = await aliceHolds();
		clock.now += IDLE_MS + 1;
		const second = await connect(h.port, edgeHeaders('alice'));
		const joined = (await second.request('forge:join', { matchId, tabId: TAB_B })) as { seat: number };
		expect(joined.seat).toBe(0);
		await waitUntil(() => !first.socket.connected, 'the stale socket to be retired');
		expect(h.logs.filter((l) => l.evt === 'session-taken')).toEqual([expect.objectContaining({ room: matchId, holder: 'stale' })]);
	});

	it('a watcher is never asked: another account joins as many times as it likes', async () => {
		const { h, matchId } = await aliceHolds();
		for (const tabId of [TAB_A, TAB_B]) {
			const carol = await connect(h.port, edgeHeaders('carol'));
			await carol.request('forge:join', { matchId, tabId });
			await waitUntil(() => carol.roles.length > 0, 'carol’s role');
			expect(carol.roles).toEqual([{ matchId, role: 'watcher' }]);
		}
	});
});

describe('POST /api/play/matches names (wave 31 §S)', () => {
	it('uses them as the Forge players’ names, sanitised, unique, and falls back to Seat N', () => {
		const named = parseStartBody({ opponent: 'human', names: ['  Had\u0000oku <b>the</b>\n  Great  ', 'hadoku the great'] });
		expect(named.ok).toBe(true);
		if (!named.ok) return;
		expect(named.spec.seats.map((s) => s.name)).toEqual(['Hadoku the Great', 'hadoku the great 2']);

		const half = parseStartBody({ names: ['Ann', undefined] });
		expect(half.ok && half.spec.seats.map((s) => s.name)).toEqual(['Ann', 'Seat 2']);
		const ai = parseStartBody({ opponent: 'ai', names: ['Ann', null] });
		expect(ai.ok && ai.spec.seats.map((s) => s.name)).toEqual(['Ann', 'Forge AI']);
		const blank = parseStartBody({ names: ['   ', '<i></i>'] });
		expect(blank.ok && blank.spec.seats.map((s) => s.name)).toEqual(['Seat 1', 'Seat 2']);
	});

	it('caps a name at 24 characters, including the uniqueness suffix', () => {
		const long = 'x'.repeat(40);
		const r = parseStartBody({ names: [long, long] });
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		const [a, b] = r.spec.seats.map((s) => s.name);
		expect(a).toHaveLength(24);
		expect(b).toHaveLength(24);
		expect(b?.endsWith(' 2')).toBe(true);
		expect(a).not.toBe(b);
	});

	it('refuses a names value that is not a pair', () => {
		expect(parseStartBody({ names: ['only one'] })).toEqual({ ok: false, error: 'names is a two-element array' });
	});

	it('reaches forge:seats as name, only for a seat that was named', async () => {
		const h = await boot();
		const { body } = await startMatch(h, 'alice', { opponent: 'human', names: ['Hadoku', undefined] });
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		await alice.request('forge:join', { matchId });
		await waitUntil(() => alice.seatsEvents.length > 0, 'forge:seats');
		const seats = (alice.seatsEvents[0] as { seats: Record<string, unknown>[] }).seats;
		expect(seats[0]?.name).toBe('Hadoku');
		expect('name' in (seats[1] as object)).toBe(false);
		expect(h.hosts[0]?.spec.seats.map((s) => s.name)).toEqual(['Hadoku', 'Seat 2']);
	});
});

describe('parseStartBody: handSmoothing', () => {
	it("carries the room's setting onto the spec, and leaves it absent when the body has none", () => {
		const on = parseStartBody({ handSmoothing: true });
		const off = parseStartBody({ handSmoothing: false });
		const none = parseStartBody({});
		expect(on.ok && on.spec.handSmoothing).toBe(true);
		expect(off.ok && off.spec.handSmoothing).toBe(false);
		expect(none.ok && 'handSmoothing' in none.spec).toBe(false);
	});

	it('refuses a value that is not a boolean', () => {
		expect(parseStartBody({ handSmoothing: 'yes' })).toEqual({ ok: false, error: 'handSmoothing is a boolean' });
	});
});

describe('parseStartBody: every refusal, word for word', () => {
	const DECK = 'x'.repeat(64 * 1024);
	it.each<[unknown, string]>([
		[[], 'body must be an object'],
		['decks', 'body must be an object'],
		[7, 'body must be an object'],
		[{ bogus: 1 }, 'unknown field bogus'],
		[{ opponent: 'robot', zz: 1, aa: 2 }, 'unknown field zz'],
		[{ opponent: 'robot' }, "opponent is 'human' or 'ai'"],
		[{ opponent: 1, decks: 'x' }, "opponent is 'human' or 'ai'"],
		[{ decks: 'x' }, 'decks is a two-element array'],
		[{ decks: [null] }, 'decks is a two-element array'],
		[{ decks: [7] }, 'decks is a two-element array'],
		[{ decks: [null, null, ''] }, 'decks is a two-element array'],
		[{ decks: null, names: 1 }, 'names is a two-element array'],
		[{ decks: [null, ''] }, 'each deck is .dck text (at most 64 KiB) or null'],
		[{ decks: [7, null] }, 'each deck is .dck text (at most 64 KiB) or null'],
		[{ decks: [`${DECK}x`, null], names: 1 }, 'each deck is .dck text (at most 64 KiB) or null'],
		[{ names: null }, 'names is a two-element array'],
		[{ names: ['a', 'b', 'c'], scenario: 7 }, 'names is a two-element array'],
		[{ scenario: null }, 'scenario is the text of a puzzle [state] section (at most 64 KiB)'],
		[{ scenario: '', format: 1 }, 'scenario is the text of a puzzle [state] section (at most 64 KiB)'],
		[{ format: null }, 'format is a format id'],
		[{ format: '' }, 'format is a format id'],
		[{ format: 'f'.repeat(201), handSmoothing: 1 }, 'format is a format id'],
		[{ handSmoothing: null }, 'handSmoothing is a boolean'],
		[{ handSmoothing: 1, chooser: 2 }, 'handSmoothing is a boolean'],
		[{ chooser: null }, 'chooser is 0 or 1'],
	])('%j is refused: %s', (body, error) => {
		expect(parseStartBody(body)).toEqual({ ok: false, error });
	});

	it('reads no body, a null opponent and null decks as their defaults, and takes a deck of exactly 64 KiB', () => {
		for (const body of [undefined, null, {}, { opponent: null, decks: null }]) {
			const r = parseStartBody(body);
			expect(r.ok && r.spec.seats.map((s) => [s.ai, s.deck]), JSON.stringify(body)).toEqual([
				[false, null],
				[false, null],
			]);
		}
		const full = parseStartBody({ opponent: 'ai', decks: [DECK, null], format: 'f'.repeat(200) });
		expect(full.ok && full.spec.seats.map((s) => [s.ai, s.deck?.length ?? null])).toEqual([
			[false, 64 * 1024],
			[true, null],
		]);
		expect(full.ok && full.spec.format).toBe('f'.repeat(200));
	});
});

describe('parseStartBody: chooser (wave 71 §E)', () => {
	it('carries the named seat onto the spec, and leaves it absent when the body has none', () => {
		const zero = parseStartBody({ chooser: 0 });
		const one = parseStartBody({ chooser: 1 });
		const none = parseStartBody({});
		expect(zero.ok && zero.spec.chooser).toBe(0);
		expect(one.ok && one.spec.chooser).toBe(1);
		expect(none.ok && 'chooser' in none.spec).toBe(false);
	});

	it('refuses anything that is not literally 0 or 1', () => {
		expect(parseStartBody({ chooser: 2 })).toEqual({ ok: false, error: 'chooser is 0 or 1' });
		expect(parseStartBody({ chooser: '0' })).toEqual({ ok: false, error: 'chooser is 0 or 1' });
		expect(parseStartBody({ chooser: true })).toEqual({ ok: false, error: 'chooser is 0 or 1' });
	});
});

describe('parseStartBody: startingLife', () => {
	it('carries both seats\' starting life onto the spec, and leaves it absent when the body has none', () => {
		const three = parseStartBody({ startingLife: 3 });
		const none = parseStartBody({});
		expect(three.ok && three.spec.startingLife).toBe(3);
		expect(none.ok && 'startingLife' in none.spec).toBe(false);
		const most = parseStartBody({ startingLife: 999 });
		expect(most.ok && most.spec.startingLife).toBe(999);
	});

	it.each<unknown>([0, 1000, 2.5, '20', null])('refuses %j', (startingLife) => {
		expect(parseStartBody({ startingLife })).toEqual({ ok: false, error: 'startingLife is a whole number 1..999' });
	});
});

describe('parseStartBody: scenario (wave 33 §S, shape 1)', () => {
	it('carries the text onto the spec unchanged', () => {
		const r = parseStartBody({ scenario: 'humanlife=20\nailife=5\n' });
		expect(r.ok && r.spec.scenario).toBe('humanlife=20\nailife=5\n');
	});

	it('is absent on the spec when the body has none', () => {
		const r = parseStartBody({});
		expect(r.ok && 'scenario' in r.spec).toBe(false);
	});

	it('refuses an empty scenario, a non-string one, and one over 64 KiB', () => {
		expect(parseStartBody({ scenario: '' }).ok).toBe(false);
		expect(parseStartBody({ scenario: 7 }).ok).toBe(false);
		expect(parseStartBody({ scenario: 'x'.repeat(64 * 1024 + 1) }).ok).toBe(false);
	});

	it('is still an unknown field alongside everything else parseStartBody refuses', () => {
		expect(parseStartBody({ scenario: 'ok', bogus: 1 })).toEqual({ ok: false, error: 'unknown field bogus' });
	});
});

/*
 * 2026-10-12: the room's crowd. A third account joining a match whose two seats
 * are held does not get `match-full` any more — it WATCHES: the public channel
 * (`ForgeSession.watcherSnapshot`), the role `watcher`, and every input refused.
 */
describe('a third account watches a full match', () => {
	async function crowd(): Promise<{ h: Harness; matchId: string; alice: Peer; bob: Peer; carol: Peer; host: ReplayHost }> {
		const h = await boot();
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId });
		await bob.request('forge:join', { matchId });
		const carol = await connect(h.port, edgeHeaders('carol'));
		return { h, matchId, alice, bob, carol, host: h.hosts[0] as ReplayHost };
	}

	it('is given the public channel oriented as seat 0, told it is a watcher, and sent the roster and the art', async () => {
		const { h, matchId, carol } = await crowd();
		const joined = (await carol.request('forge:join', { matchId })) as { seat: number; playerId: number; frames: { method: string }[]; error?: string };
		expect(joined.error).toBeUndefined();
		expect(joined.seat).toBe(0);
		expect(joined.playerId).toBe(h.handle.matches.get(matchId)?.seats[0]?.playerId);
		expect(joined.frames[0]?.method).toBe('openView');
		expect(joined.frames.some((f) => f.method === 'showPromptMessage' || f.method === 'updateButtons')).toBe(false);
		await waitUntil(() => carol.roles.length > 0 && carol.seatsEvents.length > 0, 'the role and the roster');
		expect(carol.roles).toEqual([{ matchId, role: 'watcher' }]);
		expect(carol.fullControls, 'full control is a seat’s, not a watcher’s').toEqual([]);
		expect(h.logs.find((l) => l.evt === 'joined' && l.participantId !== undefined && (l as { role?: string }).role === 'watcher')).toBeDefined();
	});

	it('receives both hands and no library card — on the payload, over the whole join and every later frame', async () => {
		const { matchId, carol, host } = await crowd();
		await carol.request('forge:join', { matchId });
		const framesBefore = carol.frames.length;
		host.push(PROBE_ASK, ...AFTER_PROBE);
		await waitUntil(() => carol.frames.length > framesBefore, 'the later state frames');
		await new Promise((r) => setTimeout(r, 100));
		const [of0, of1] = [0, 1].map((seat) => secretsFor(rawStatesOf(TRANSCRIPT, seat), seat).secrets) as [Set<string>, Set<string>];
		const nobodys = new Set([...of0].filter((x) => of1.has(x)));
		const oneHand = new Set([...of0].filter((x) => !of1.has(x)));
		expect(nobodys.size).toBeGreaterThan(0);
		expect(leaked(nobodys, carol.transcript()), 'no card hidden from both players').toEqual([]);
		expect(leaked(oneHand, carol.transcript()).length, "seat 1's hand, hidden from seat 0").toBeGreaterThan(0);
		expect(carol.frames.some((f) => (f as { frame: { kind: string }; displayOnly?: boolean }).frame.kind === 'ask' && (f as { displayOnly?: boolean }).displayOnly !== true), 'no ask to answer').toBe(false);
	});

	it('a watcher frame is encoded once, however many watch, and each watcher gets it', async () => {
		const { h, matchId, carol, host } = await crowd();
		const dave = await connect(h.port, edgeHeaders('dave'));
		const erin = await connect(h.port, edgeHeaders('erin'));
		for (const w of [carol, dave, erin]) await w.request('forge:join', { matchId });
		const encoder = (h.io as unknown as { encoder: { encode(packet: { data?: unknown[] }): unknown } }).encoder;
		const encode = encoder.encode.bind(encoder);
		const encoded: unknown[] = [];
		encoder.encode = (packet) => {
			if (packet.data?.[0] === 'forge:s2c') encoded.push(packet.data[1]);
			return encode(packet);
		};
		const before = [carol, dave, erin].map((w) => w.frames.length);
		host.push(...AFTER_PROBE);
		await waitUntil(() => [carol, dave, erin].every((w, i) => w.frames.length > before[i]!), 'every watcher’s frames');
		await new Promise((r) => setTimeout(r, 100));
		const watched = (envelope: unknown): boolean => [carol, dave, erin].every((w) => w.frames.some((f) => JSON.stringify(f) === JSON.stringify(envelope)));
		const toWatchers = encoded.filter(watched);
		expect(toWatchers.length).toBeGreaterThan(0);
		// Each watcher frame once: never once per watcher.
		expect(new Set(toWatchers.map((e) => JSON.stringify(e))).size).toBe(toWatchers.length);
		expect([carol, dave, erin].map((w) => w.frames.length - before[[carol, dave, erin].indexOf(w)]!)).toEqual(Array(3).fill(toWatchers.length));
	});

	it('has every input refused and logged as c2s-watcher, and the seats go on unaffected', async () => {
		const { h, matchId, alice, bob, carol, host } = await crowd();
		await carol.request('forge:join', { matchId });
		host.push(PROBE_ASK);
		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		await waitUntil(() => alice.frames.some((f) => (f as { frame: { kind: string } }).frame.kind === 'ask'), 'alice’s ask');
		const answer = { kind: 'reply', callId, method: 'showConfirmDialog', result: true };
		carol.send({ matchId, frame: answer });
		carol.setFullControl({ matchId, on: true });
		carol.setStopPreference({ matchId, type: 'stopPreference', stopAtEndStep: true });
		await waitUntil(() => h.logs.filter((l) => l.evt === 'c2s-watcher').length === 3, 'three refusals');
		expect(h.logs.filter((l) => l.evt === 'c2s-watcher').map((l) => l.input)).toEqual(['c2s', 'full-control', 'stop-preference']);
		expect(h.logs.filter((l) => l.evt === 'c2s-elsewhere')).toEqual([]);
		expect(host.commands).toEqual([]);
		alice.send({ matchId, frame: answer });
		await waitUntil(() => host.commands.length > 0, 'alice’s reply');
		expect(host.commands).toEqual([{ t: 'reply', seat: 0, callId, result: true }]);
		expect(bob.roles).toEqual([{ matchId, role: 'player' }]);
		// Leaving marks no seat gone and takes nothing from the seats.
		carol.socket.disconnect();
		await waitUntil(() => h.logs.some((l) => l.evt === 'left' && l.seat === WATCHER_SEAT), 'the watcher leaving');
		expect(alice.roles).toEqual([{ matchId, role: 'player' }]);
	});

	/*
	 * Every seated input's refusal lines, word for word: `e2e/play.spec.ts` and `e2e/play/harness.ts` read
	 * them by name, and so does anyone reading the prod log. A seat's own input names a send from no seat
	 * `<name>-not-joined` and a watcher's `c2s-watcher` with its `input`; a relay drops both unlogged; each
	 * malformed payload is logged under its own name, in the shape its parser gives.
	 */
	it('logs each seated input refused from no seat, then from a watcher, and each malformed one, word for word', async () => {
		const { h, matchId, carol } = await crowd();
		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		const own: [string, Record<string, unknown>][] = [
			['forge:c2s', { matchId, frame: { kind: 'reply', callId, method: 'showConfirmDialog', result: true } }],
			['forge:full-control', { matchId, on: true }],
			['forge:auto-yield', { matchId, on: true }],
			['forge:restart-turn', { matchId, act: 'ask' }],
			['forge:phase-stop', { matchId, phase: null }],
			['forge:trigger-decision', { matchId, key: 'k', decision: 'ASK' }],
			['forge:stop-preference', { matchId, type: 'stopPreference', stopAtEndStep: true }],
		];
		const relays: [string, Record<string, unknown>][] = [
			['forge:presence', { matchId, type: 'presence', pointer: { zone: 'battlefield', x: 0.25, y: 0.5 }, held: false, from: null }],
			['forge:placed', { matchId, type: 'placed', spell: 48, at: { zone: 'stack', x: 0.3, y: 0.4 } }],
			['forge:arrangement', { matchId, type: 'arrangement', layout: 'single', rows: { all: [[3]] } }],
			['forge:offered', { matchId, type: 'offered', cards: [3] }],
			['forge:client', { matchId, kind: 'landing', data: { card: 42, how: 'flight', dx: 1, dy: 2 } }],
		];
		const refusals = (): Record<string, unknown>[] => h.logs.filter((l) => /-not-joined$|^c2s-(watcher|elsewhere)$/.test(String(l.evt)));
		const someone = expect.any(String);
		for (const [event, payload] of [...own, ...relays]) carol.socket.emit(event, payload);
		await waitUntil(() => refusals().length === 7, 'seven not-joined lines');
		expect(refusals()).toEqual([
			{ evt: 'c2s-not-joined', participantId: someone, matchId, kind: 'reply', method: 'showConfirmDialog', callId },
			...['full-control', 'auto-yield', 'restart', 'phase-stop', 'trigger-decision', 'stop-preference'].map((name) => ({ evt: `${name}-not-joined`, participantId: someone, matchId })),
		]);

		await carol.request('forge:join', { matchId });
		for (const [event, payload] of [...own, ...relays]) carol.socket.emit(event, payload);
		await waitUntil(() => refusals().length === 14, 'seven watcher refusals');
		expect(refusals().slice(7)).toEqual([
			{ evt: 'c2s-watcher', participantId: someone, matchId, seat: WATCHER_SEAT, input: 'c2s', kind: 'reply' },
			...['full-control', 'auto-yield', 'restart-turn', 'phase-stop', 'trigger-decision', 'stop-preference'].map((input) => ({ evt: 'c2s-watcher', participantId: someone, matchId, seat: WATCHER_SEAT, input })),
		]);

		for (const [event] of [...own, ...relays]) carol.socket.emit(event, { matchId });
		const malformed = (): Record<string, unknown>[] => h.logs.filter((l) => String(l.evt).endsWith('-malformed'));
		await waitUntil(() => malformed().length === 12, 'twelve malformed lines');
		const wireErrors = expect.arrayContaining([{ path: expect.any(String), message: expect.any(String) }]);
		const messages = expect.arrayContaining([expect.any(String)]);
		expect(malformed()).toEqual([
			...['c2s', 'full-control', 'auto-yield', 'restart', 'phase-stop', 'trigger-decision', 'stop-preference'].map((name) => ({ evt: `${name}-malformed`, participantId: someone, errors: wireErrors })),
			...['presence', 'placed', 'arrangement', 'offered'].map((name) => ({ evt: `${name}-malformed`, participantId: someone, errors: messages })),
			expect.objectContaining({ evt: 'client-malformed', participantId: someone, errors: messages }),
		]);
		expect(h.logs.filter((l) => l.evt === 'client'), 'a landing is a seat’s gesture: a watcher’s is dropped').toEqual([]);
	});
});

/*
 * The operator, 2026-11-05: *"PLAYERS shouldn't be able to reach spectator mode for that room"* —
 * the watcher channel shows every hand, and a seat holder never receives their own match's. Checked
 * on the payload, not only the role: whatever socket a seat holder joins from, nothing hidden from
 * their seat reaches it. Watching a match they hold no seat in stays as it is (the operator: "just
 * matches that they are assigned to as players").
 */
describe("a seat holder never gets their own match's watcher view", () => {
	const hiddenFromSeat0 = (): Set<string> => {
		const [of0, of1] = [0, 1].map((seat) => secretsFor(rawStatesOf(TRANSCRIPT, seat), seat).secrets) as [Set<string>, Set<string>];
		return new Set([...of0].filter((x) => !of1.has(x)));
	};

	async function seated(options: { disconnectGraceMs?: number } = {}): Promise<{ h: Harness; matchId: string; alice: Peer; host: ReplayHost }> {
		const h = await boot(options);
		const { body } = await startMatch(h);
		const matchId = body.matchId as string;
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.request('forge:join', { matchId, tabId: 'tab-aaaaaaaa' });
		await bob.request('forge:join', { matchId });
		return { h, matchId, alice, host: h.hosts[0] as ReplayHost };
	}

	/** Joins `matchId` from a fresh socket of `user`'s, plays the later frames, and answers what it was given. */
	async function joinAgain(h: Harness, host: ReplayHost, matchId: string, user: string, tabId?: string): Promise<{ peer: Peer; seat: number }> {
		const peer = await connect(h.port, edgeHeaders(user));
		const joined = (await peer.request('forge:join', { matchId, ...(tabId === undefined ? {} : { tabId }) })) as { seat: number; error?: string };
		expect(joined.error).toBeUndefined();
		await waitUntil(() => peer.roles.length > 0, 'its role');
		const before = peer.frames.length;
		host.push(PROBE_ASK, ...AFTER_PROBE);
		await waitUntil(() => peer.frames.length > before, 'the later frames');
		await new Promise((r) => setTimeout(r, 100));
		return { peer, seat: joined.seat };
	}

	it('a second window, with or without a tab id, is on its own seat and never shown the other hand', async () => {
		for (const tabId of ['tab-bbbbbbbb', undefined]) {
			const { h, matchId, host } = await seated();
			const { peer, seat } = await joinAgain(h, host, matchId, 'alice', tabId);
			expect(seat, `tab ${String(tabId)}: her own seat`).toBe(0);
			expect(peer.roles.map((r) => (r as { role: string }).role)).not.toContain('watcher');
			expect(leaked(hiddenFromSeat0(), peer.transcript()), "bob's hand").toEqual([]);
			expect(h.logs.filter((l) => l.evt === 'joined' && (l as { role?: string }).role === 'watcher')).toEqual([]);
			await h.close();
		}
	});

	it('coming back after her seat was marked gone, she takes her seat again and is never a watcher', async () => {
		const { h, matchId, alice, host } = await seated({ disconnectGraceMs: 50 });
		alice.socket.disconnect();
		await waitUntil(() => h.logs.some((l) => l.evt === 'left' && l.seat === 0), 'her leaving');
		await new Promise((r) => setTimeout(r, 200));
		const { peer, seat } = await joinAgain(h, host, matchId, 'alice', 'tab-cccccccc');
		expect(seat).toBe(0);
		expect(peer.roles).toEqual([{ matchId, role: 'player' }]);
		expect(leaked(hiddenFromSeat0(), peer.transcript()), "bob's hand").toEqual([]);
	});

	it('a player of one match still watches another, every hand face up', async () => {
		const { h, host } = await seated();
		// Bob and carol's match: alice holds a seat in another one, and none in this.
		const { body } = await startMatch(h, 'bob');
		const theirs = body.matchId as string;
		const theirHost = h.hosts.at(-1) as ReplayHost;
		expect(theirHost).not.toBe(host);
		const bob = await connect(h.port, edgeHeaders('bob'));
		const carol = await connect(h.port, edgeHeaders('carol'));
		await bob.request('forge:join', { matchId: theirs });
		await carol.request('forge:join', { matchId: theirs });
		const { peer } = await joinAgain(h, theirHost, theirs, 'alice');
		expect(peer.roles).toEqual([{ matchId: theirs, role: 'watcher' }]);
		expect(leaked(hiddenFromSeat0(), peer.transcript()).length, "seat 1's hand, as every watcher sees it").toBeGreaterThan(0);
	});
});

/**
 * The bridge refuses a match with no human seat (`MatchContext.refusal`): Forge watches an
 * AI-against-AI game through a desktop window, which a headless JVM cannot open. The create
 * route can only ever ask for one AI seat, and `MatchSpec` types seat 0 as human.
 */
describe('POST /matches: a match always has a human seat', () => {
	it('seats a human first, against a human or the AI', () => {
		for (const opponent of ['human', 'ai'] as const) {
			const r = parseStartBody({ opponent });
			expect(r.ok).toBe(true);
			if (!r.ok) return;
			expect(r.spec.seats.map((s) => s.ai)).toEqual([false, opponent === 'ai']);
		}
	});

	it('refuses a body that tries to seat the AI on both sides, in words', () => {
		const r = parseStartBody({ opponent: 'ai', seats: [{ ai: true }, { ai: true }] });
		expect(r).toEqual({ ok: false, error: expect.stringContaining('seats') });
	});
});

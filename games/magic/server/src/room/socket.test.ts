/**
 * The socket layer, end to end: a real socket.io server on an ephemeral
 * loopback port, real `socket.io-client` connections, the real cube.
 *
 * Nothing here is stubbed. A stub transport can prove the dispatch is right —
 * `games/magic/ui/src/draft/socket.test.ts` does exactly that for the client half —
 * but it cannot prove that a handshake below the tier floor is refused, or that
 * two sockets in one room receive different bytes, because in a stub there are
 * no bytes and no handshake.
 *
 * ## The lobby is real, because the readiness gate is a lobby read
 *
 * A `join` is admitted only for a room the lobby says is a `draft` whose draft
 * has STARTED (wave 23), so every test here runs against a real `openLobby` over
 * a temp directory, with three real rooms in it: a started draft (what the
 * drafting tests join), a draft still in its lobby, and a constructed room. A
 * stub lobby would let the gate agree with the test's idea of the rules instead
 * of with the lobby's.
 *
 * ## The leak assertion is positional, not nominal
 *
 * `games/magic/ui/src/draft/hiddenInfo.ts` is the existing in-repo example of this
 * shape: it walks a whole serialised payload and fails on a card-shaped object
 * anywhere it does not belong, because a payload leaks when somebody ADDS a
 * field, not when they mistype one. The same idea is applied here from the
 * other end — every card id and every card name that reached seat 0 is searched
 * for in the complete serialised transcript of what seat 1 received. Not "the
 * seat field looks right": the other seat's cards must appear NOWHERE.
 *
 * ## Every server payload is re-parsed with the wire's own rules
 *
 * `safeParseServerMessage` runs `serverMessageIssues`, which runs the full
 * semantic pass — the D13 no-images control and the cursor-agreement rule —
 * over anything the server sent. A server that emitted something a browser
 * would refuse fails here rather than in production.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { roleOf, seatOf } from '@wolffm/rooms-protocol';
import type { PresenceTracker } from '@wolffm/rooms-server';
import { MultiRateLimiter } from '@wolffm/rooms-server';
import {
	DRAFT_CHANNEL,
	answerAsk,
	joinDraft,
	leaveDraft,
	leanDraft,
	pickCard,
	resyncRequest,
	watchDraft,
	safeParseServerMessage,
	type DraftCard,
	type DraftView,
	type RoomSettings,
	type ServerMessage,
} from '@hadoku/shared';
import { isBotSeat, packOf, pick as enginePick, pickTimeMs, runBots, stepOf, timeoutPick } from '@hadoku/draft';

import type { Draftbot, DraftbotInput } from './draftbot.js';
import type { DraftRoom, DraftRooms } from './draftRooms.js';
import { singlePoolResolver } from './draftRooms.testing.ts';
import { identityFromHeaders } from '@hadoku/game-server/room/identity';
import { attachSessions, playsIn } from '@hadoku/game-server/room/session';
import type { Lobby } from './lobby.js';
import type { CubePool } from './pool.js';
import { magicView } from './magic-view.js';

const BUNDLED_POOL_FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json');
const EDGE_SECRET = 'test-edge-auth-secret';

/*
 * `config.ts` reads the environment once, at module load, so the secret has to
 * be in place before anything that imports it is evaluated. ESM import
 * declarations hoist, so the modules under test are pulled in dynamically after
 * the environment is set — the alternative is an import-ordering trick that
 * works until somebody reorders the imports.
 */
let socketMod: typeof import('./socket.ts');
let roomsMod: typeof import('./draftRooms.ts');
let lobbyMod: typeof import('./lobby.ts');
let pool: CubePool;

/** The room that owns the draft every drafting test joins. `r-<hex>`, minted by the lobby. */
let startedRoomId = '';
/** A draft room whose members have NOT all readied: the gate's own case. */
let pendingRoomId = '';
/** A room playing constructed. Nothing here may ever be dealt a pod for it. */
let constructedRoomId = '';

/** The lobby's member, and the caller that starts the draft. Durable, so `create` accepts it. */
const OWNER = { id: 'fk:1111111111111111', name: 'user-owner', userId: 'uid-user-owner' };

beforeAll(async () => {
	process.env.EDGE_AUTH_SECRET = EDGE_SECRET;
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
	vi.resetModules();
	socketMod = await import('./socket.ts');
	roomsMod = await import('./draftRooms.ts');
	lobbyMod = await import('./lobby.ts');
	// A draft finished here is recorded (`history/`): in this file's own dir, never the checkout's state dir.
	const historyDir = await mkdtemp(join(tmpdir(), 'cardtable-socket-test-history-'));
	dirs.push(historyDir);
	const history = await import('../history/index.ts');
	history.useDraftRecordStore(history.createDraftRecordStore(historyDir, () => {}));
	const poolMod = await import('./pool.ts');
	const load = poolMod.loadPool(BUNDLED_POOL_FIXTURE);
	if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
	pool = load.pool;
});

/* ── Harness ─────────────────────────────────────────────────────────── */

interface Harness {
	port: number;
	rooms: DraftRooms;
	/** The real lobby the gate reads. Its three rooms are the module-level ids. */
	lobby: Lobby;
	io: SocketIOServer;
	http: HttpServer;
	/**
	 * Every structured line the socket layer emitted, in order.
	 *
	 * Captured rather than silenced because one field on one line is a product
	 * observable rather than noise: `disconnected … guarded` is the only report
	 * that the stale-close ordering happened at all, now that
	 * `@wolffm/rooms-server` holds the seat itself and there is no seat change
	 * left to assert. `e2e/draft.spec.ts:456` reads that same field out of the
	 * real server's stdout; this makes the claim checkable without a browser.
	 */
	lines: Array<Record<string, unknown>>;
	/** The one tracker this boot's `rooms` and `attachDraftSocket` share. */
	presence: PresenceTracker<string>;
	draftbotPicks: () => Record<string, number>;
	close: () => Promise<void>;
	/** The leader's or operator's `/draft/pick-for` (`DraftSocketHandle.pickFor`). */
	pickFor(roomId: string, memberId: string, on: boolean): 'ok' | 'not-drafting' | 'not-a-drafter';
}

const openPeers: ClientSocket[] = [];
/** Every temp lobby directory this file made, removed once at the end. */
const dirs: string[] = [];
let harness: Harness | null = null;

/** Three rooms in a real lobby: a started draft, a draft still in its lobby, a constructed room. */
async function bootLobby(settings: Partial<RoomSettings> = {}): Promise<Lobby> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-socket-test-'));
	dirs.push(dir);
	const lobby = await lobbyMod.openLobby({ dir });
	const make = (name: string, gameType: 'draft' | 'constructed-1v1'): string => {
		const made = lobby.create(OWNER, { name, gameType, clientMode: 'builtin' });
		if (!made.ok) throw new Error(`the lobby refused to create ${name}: ${made.reason}`);
		return made.room.id;
	};
	startedRoomId = make('pod-socket-started', 'draft');
	pendingRoomId = make('pod-socket-pending', 'draft');
	constructedRoomId = make('table-socket', 'constructed-1v1');

	if (!lobby.setSettings(startedRoomId, OWNER.id, settings).ok) throw new Error('the lobby refused the settings');
	// Only the first one is started, through the lobby's own rules: every member
	// ready, then `startDraft`. Nothing here sets `draftStartedAt` by hand.
	if (!lobby.setReady(startedRoomId, OWNER.id, true)) throw new Error('the lobby refused a ready flag');
	// No deal with an open seat: the AI holds the other seven.
	for (let seat = 1; seat < 8; seat++) if (!lobby.aiSeat(startedRoomId, OWNER.id, seat, true).ok) throw new Error('the lobby refused an AI seat');
	// startDraft also gates on the plan's verdict (wave 73 §A follow-up) — this
	// lobby is never given a `checkPlan`, so nothing auto-checks one; approve
	// it directly, the way a PUT would, since this file is not about plans.
	const plan = lobby.get(startedRoomId)?.game!.pod?.plan;
	if (plan === undefined || plan === null) throw new Error('the started room has no plan');
	if (!lobby.setPodPlan(startedRoomId, OWNER.id, plan, { ok: true, cards: 1 }).ok) throw new Error('the lobby refused to approve the plan');
	const started = lobby.startDraft(startedRoomId, OWNER.id);
	if (!started.ok) throw new Error(`the lobby refused to start the draft: ${started.reason}`);
	if (lobby.get(pendingRoomId)?.game!.draftStartedAt !== null) throw new Error('the pending room started itself');
	return lobby;
}

async function boot(
	deps: {
		rateLimit?: { capacity: number; refillAmount: number; refillIntervalMs: number };
		botPickMs?: number;
		/** A test's own clock, so it never waits out the real 30 s. */
		seatReleaseMs?: number;
		schedule?: (fn: () => void, ms: number) => void;
		/** The started room's settings, set before its draft is dealt. */
		settings?: Partial<RoomSettings>;
		draftbot?: Draftbot;
		/** One live tab per player per room (`./session.ts`), with the lobby's own idea of who plays. */
		sessions?: boolean;
		/** Where pods are kept on disk; absent, in memory only (nothing can leave memory then). */
		storeDir?: string;
		unloadSweepMs?: number;
	} = {},
): Promise<Harness> {
	// `draftGraceOf` reads `rooms` through a closure, only CALLED once a key
	// goes offline — well after the assignment two lines down — so the
	// `let`-before-assignment here is safe, the same pattern
	// `plugins/rooms.ts` uses in production.
	let rooms: ReturnType<typeof roomsMod.createDraftRooms>;
	const presence = socketMod.createSeatPresence({
		seatReleaseMs: deps.seatReleaseMs ?? socketMod.SEAT_RELEASE_MS,
		draftGraceOf: (id) => rooms.find(id)?.app.disconnectGraceMs ?? 0,
		schedule: deps.schedule,
	});
	rooms = roomsMod.createDraftRooms({ ...singlePoolResolver(pool), presence, ...(deps.storeDir === undefined ? {} : { storeDir: deps.storeDir }) });
	const lobby = await bootLobby(deps.settings);
	const http = createServer();
	const io = new SocketIOServer(http, { serveClient: false });
	// Collected, not printed: nothing reaches the test output, and the one line
	// that is a product observable stays assertable. See `Harness.lines`.
	const lines: Array<Record<string, unknown>> = [];
	const sessions = deps.sessions === true ? attachSessions(io, { isPlayer: (room, participantId) => { const view = lobby.get(room); return view !== undefined && playsIn(view, participantId); }, log: (line) => lines.push(line) }) : undefined;
	const handle = socketMod.attachDraftSocket(io, {
		...(sessions === undefined ? {} : { sessions }),
		rooms,
		lobby,
		minTier: 'friend',
		log: (line) => {
			lines.push(line);
		},
		rateLimit: deps.rateLimit,
		botPickMs: deps.botPickMs,
		unloadSweepMs: deps.unloadSweepMs,
		draftbot: deps.draftbot,
		presence,
	});
	await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
	const port = (http.address() as AddressInfo).port;
	return {
		port,
		rooms,
		lobby,
		io,
		http,
		lines,
		presence,
		draftbotPicks: () => handle.draftbotPicks(),
		pickFor: (roomId, memberId, on) => handle.pickFor(roomId, memberId, on),
		close: async () => {
			sessions?.close();
			handle.close();
			presence.dispose();
			io.close();
			await new Promise<void>((done) => http.close(() => done()));
		},
	};
}

/** Headers the edge would stamp for a vouched friend. */
function edgeHeaders(userKey: string): Record<string, string> {
	return {
		'x-edge-auth': EDGE_SECRET,
		'x-hadoku-tier': 'friend',
		'x-user-id': `user-${userKey}`,
		'x-user-key': `friend-key-${userKey}`,
	};
}

interface Peer {
	socket: ClientSocket;
	id: string;
	/** Every envelope this socket received, in arrival order. */
	received: ServerMessage[];
	/** The raw bytes, kept so the leak assertion can search the real transcript. */
	raw: unknown[];
	send: (message: unknown) => void;
}

function connect(port: number, headers: Record<string, string>): Promise<Peer> {
	return new Promise((done, fail) => {
		// Polling only: `extraHeaders` is applied to the handshake request, which
		// is the request `io.engine.use(edgeProvenance)` sanitizes. Letting the
		// transport upgrade would not change that, but pinning it keeps the test
		// asserting one thing.
		const socket = ioClient(`http://127.0.0.1:${port}`, {
			transports: ['polling'],
			extraHeaders: headers,
			forceNew: true,
			reconnection: false,
		});
		openPeers.push(socket);
		const peer: Peer = {
			socket,
			id: '',
			received: [],
			raw: [],
			send: (message) => socket.emit(DRAFT_CHANNEL.clientToServer, message),
		};
		socket.on(DRAFT_CHANNEL.serverToClient, (payload: unknown) => {
			peer.raw.push(payload);
			const parsed = safeParseServerMessage(payload);
			if (!parsed.ok) {
				fail(
					new Error(
						`the server sent something a browser would refuse:\n${parsed.errors
							.map((e) => `  ${e.path}: ${e.message}`)
							.join('\n')}`,
					),
				);
				return;
			}
			peer.received.push(parsed.value);
		});
		socket.on('connect', () => {
			peer.id = socket.id ?? '';
			done(peer);
		});
		socket.on('connect_error', (err) => fail(err));
	});
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
		await new Promise((r) => setTimeout(r, 5));
	}
}

/** The most recent envelope carrying a payload, or null. */
function lastView(peer: Peer): DraftView | null {
	for (let i = peer.received.length - 1; i >= 0; i--) {
		const msg = peer.received[i];
		if (msg !== undefined && (msg.type === 'state' || msg.type === 'update')) return msg.view;
	}
	return null;
}

function errors(peer: Peer): Array<{ code: string; detail?: string }> {
	return peer.received.filter((m) => m.type === 'error').map((m) => m.error);
}

/**
 * Paths at which a card-shaped object appears that the recipient may not see.
 *
 * The same positional rule `games/magic/ui/src/draft/hiddenInfo.ts` enforces on the
 * browser side, restated here because that module belongs to the UI app and a
 * server test must not reach across into it. A card is anything carrying both a
 * `cardId` and a `name`; the only places one may appear are the recipient's own
 * `viewer.pack` and `viewer.pool`. Everything else — a seat summary, a debug
 * echo, a `lastPick` convenience field somebody adds later — is a leak, and the
 * assertion names the path.
 */
function leakedCardPaths(payload: unknown): string[] {
	const found: string[] = [];
	const isCard = (v: unknown): boolean => {
		if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
		const o = v as Record<string, unknown>;
		return typeof o.cardId === 'string' && typeof o.name === 'string';
	};
	const walk = (node: unknown, path: string): void => {
		if (isCard(node)) {
			found.push(path);
			return;
		}
		if (Array.isArray(node)) {
			node.forEach((child, i) => walk(child, `${path}[${i}]`));
			return;
		}
		if (typeof node === 'object' && node !== null) {
			for (const [key, child] of Object.entries(node)) walk(child, `${path}.${key}`);
		}
	};
	walk(payload, '$');
	return found.filter(
		(p) => !p.startsWith('$.view.viewer.pack[') && !p.startsWith('$.view.viewer.pool['),
	);
}

/** Every card this seat has been shown: their pack and their pool, over time. */
function cardsSeenBy(peer: Peer): DraftCard[] {
	const out: DraftCard[] = [];
	for (const msg of peer.received) {
		if (msg.type !== 'state' && msg.type !== 'update') continue;
		if (msg.view.viewer.kind !== 'seat') continue;
		out.push(...msg.view.viewer.pack, ...msg.view.viewer.pool);
	}
	return out;
}

async function joinAndSettle(peer: Peer, draftId: string = startedRoomId): Promise<void> {
	const before = peer.received.length;
	peer.send(joinDraft(draftId));
	await waitUntil(() => peer.received.length > before, `${peer.id} to be seated`);
}

beforeEach(async () => {
	harness = await boot();
});

afterEach(async () => {
	for (const socket of openPeers.splice(0)) socket.disconnect();
	await harness?.close();
	harness = null;
});

afterAll(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function live(): Harness {
	if (harness === null) throw new Error('no harness');
	return harness;
}

function room(): DraftRoom {
	const found = live().rooms.find(startedRoomId);
	if (found === undefined) throw new Error(`no room for ${startedRoomId}`);
	return found;
}

/* ── The gate ────────────────────────────────────────────────────────── */

describe('the handshake inherits the friend gate', () => {
	it('refuses a socket the edge did not vouch for', async () => {
		// No X-Edge-Auth: `sanitizeHeaders` overwrites the tier with `public` and
		// deletes the identity headers, and the floor then refuses it. Claiming
		// `admin` makes no difference, which is the point.
		await expect(
			connect(live().port, { 'x-hadoku-tier': 'admin', 'x-user-key': 'friend-key-forged' }),
		).rejects.toThrow(/not found/);
	});

	it('refuses a vouched socket that is below the floor', async () => {
		await expect(
			connect(live().port, { 'x-edge-auth': EDGE_SECRET, 'x-hadoku-tier': 'public' }),
		).rejects.toThrow(/not found/);
	});

	it('refuses a socket carrying the wrong seal', async () => {
		await expect(
			connect(live().port, { 'x-edge-auth': 'not-the-secret', 'x-hadoku-tier': 'friend' }),
		).rejects.toThrow(/not found/);
	});

	it('admits a vouched friend', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		expect(alice.socket.connected).toBe(true);
	});
});

/* ── The readiness gate ──────────────────────────────────────────────── */

/*
 * The control this wave exists for. `case 'join'` used to be
 * `rooms.open(msg.draftId)`: the first socket to name any id was dealt a whole
 * eight-seat pod against it and every seat nobody had taken was a bot. So the
 * assertion is not only "an error came back" — it is that NO DRAFT EXISTS
 * afterwards and that the socket was shown no cards at all, because that is what
 * a reverted gate would break.
 */
describe('a join against a draft that has not started', () => {
	it('is refused and deals NOTHING — no draft is built and no card is sent', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		// The lobby really has this room, and it really is a draft: the refusal
		// below is about readiness and nothing else.
		expect(live().lobby.get(pendingRoomId)?.gameType).toBe('draft');
		expect(live().lobby.get(pendingRoomId)?.game!.draftStartedAt).toBeNull();

		alice.send(joinDraft(pendingRoomId));
		await waitUntil(() => alice.received.length > 0, 'the refusal');

		expect(errors(alice)).toEqual([
			{ code: 'unknown-draft', detail: 'that draft has not started yet' },
		]);
		// Nothing but the refusal reached this socket.
		expect(alice.received.map((m) => m.type)).toEqual(['error']);
		expect(lastView(alice)).toBeNull();
		expect(cardsSeenBy(alice)).toEqual([]);
		// And no pod was dealt, for this id or any other. THIS is the assertion
		// that fails if the gate is removed.
		expect(live().rooms.find(pendingRoomId)).toBeUndefined();
		expect(live().rooms.all()).toEqual([]);
		// The refusal is logged with its reason, for the operator reading stdout.
		expect(live().lines.filter((l) => l.evt === 'join-refused')).toEqual([
			{ evt: 'join-refused', participantId: expect.any(String), draftId: pendingRoomId, reason: 'not-started' },
		]);
	});

	it('is refused for a room playing constructed, and for an id that is no room at all', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		alice.send(joinDraft(constructedRoomId));
		await waitUntil(() => errors(alice).length > 0, 'the constructed refusal');
		expect(errors(alice)[0]).toEqual({ code: 'unknown-draft', detail: 'that room is not playing a draft' });

		alice.send(joinDraft('kindly-willow-6kgg'));
		await waitUntil(() => errors(alice).length > 1, 'the no-room refusal');
		expect(errors(alice)[1]).toEqual({ code: 'unknown-draft', detail: 'no room with that id' });

		// A client-minted pod id is exactly the shape the deleted "Start a pod"
		// button used to hand out, and it buys nothing now.
		expect(live().rooms.all()).toEqual([]);
		expect(live().lines.filter((l) => l.evt === 'join-refused').map((l) => l.reason)).toEqual([
			'not-draft',
			'no-room',
		]);
	});

	it('becomes a pod the moment the LOBBY says the draft started, on the same id', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		alice.send(joinDraft(pendingRoomId));
		await waitUntil(() => errors(alice).length > 0, 'the refusal');

		// The room starts through the lobby's own rules — every member ready,
		// then `startDraft` — and nothing about the socket changed.
		expect(live().lobby.setReady(pendingRoomId, OWNER.id, true)).toBe(true);
		for (let seat = 1; seat < 8; seat++) expect(live().lobby.aiSeat(pendingRoomId, OWNER.id, seat, true).ok).toBe(true);
		const pendingPlan = live().lobby.get(pendingRoomId)?.game!.pod?.plan;
		if (pendingPlan === undefined || pendingPlan === null) throw new Error('the pending room has no plan');
		expect(live().lobby.setPodPlan(pendingRoomId, OWNER.id, pendingPlan, { ok: true, cards: 1 }).ok).toBe(true);
		expect(live().lobby.startDraft(pendingRoomId, OWNER.id).ok).toBe(true);

		alice.send(joinDraft(pendingRoomId));
		await waitUntil(() => lastView(alice) !== null, 'the pod');
		const view = lastView(alice);
		expect(view?.draftId).toBe(pendingRoomId);
		expect(view?.viewer.kind).toBe('seat');
		// One id, not two: the pod's id IS the room's, server-minted.
		expect(pendingRoomId).toMatch(/^r-[0-9a-f]{12}$/);
		expect(live().rooms.find(pendingRoomId)?.roomId).toBe(pendingRoomId);
	});

	it('seats a human into a pod whose other seven seats are bots, and only then', async () => {
		// Bots exist from the instant the draft is dealt and never before: the
		// eight-seat table does not exist at all until the room starts it.
		expect(live().rooms.find(startedRoomId)).toBeUndefined();
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const view = lastView(alice);
		expect(view?.seats).toHaveLength(8);
		expect(view?.seats.filter((seat) => seat.occupant?.kind === 'bot')).toHaveLength(7);
		expect(view?.seats.filter((seat) => seat.occupant?.kind === 'human')).toHaveLength(1);
	});
});

/* ── Identity ────────────────────────────────────────────────────────── */

describe('identity comes from the edge, never from the client', () => {
	it('refuses a message that carries a participantId', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		alice.send({ type: 'join', draftId: startedRoomId, participantId: 'fk:0000000000000000' });
		await waitUntil(() => alice.received.length > 0, 'a rejection');

		expect(errors(alice)).toHaveLength(1);
		expect(errors(alice)[0]?.code).toBe('malformed-message');
		expect(errors(alice)[0]?.detail).toContain('participantId');
		// And nothing happened: the join did not go through under any identity.
		expect(live().rooms.find(startedRoomId)).toBeUndefined();
	});

	it('refuses junk without closing the socket', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		alice.send({ type: 'nonsense' });
		await waitUntil(() => alice.received.length > 0, 'a rejection');
		expect(errors(alice)[0]?.code).toBe('malformed-message');
		expect(alice.socket.connected).toBe(true);

		// …and the socket still works afterwards.
		await joinAndSettle(alice);
		expect(lastView(alice)?.viewer.kind).toBe('seat');
	});

	it('seats the same person in the same seat whatever socket they arrive on', async () => {
		const first = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(first);
		const seat = seatOf(room().seats, room().clients.get(first.id)?.participantId ?? '');
		expect(seat).toBe(0);
	});
});

/* ── Hidden information ──────────────────────────────────────────────── */

describe('two sockets in one room', () => {
	it("each receive ONLY their own seat's cards, over whole serialised payloads", async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		const bob = await connect(live().port, edgeHeaders('bob'));
		await joinAndSettle(alice);
		await joinAndSettle(bob);
		await waitUntil(() => alice.received.length >= 2, 'alice to see bob arrive');

		const aliceView = lastView(alice);
		const bobView = lastView(bob);
		expect(aliceView?.viewer.kind).toBe('seat');
		expect(bobView?.viewer.kind).toBe('seat');
		if (aliceView?.viewer.kind !== 'seat' || bobView?.viewer.kind !== 'seat') return;
		expect(aliceView.viewer.seatId).toBe(0);
		expect(bobView.viewer.seatId).toBe(1);

		// Make the two seats' slices genuinely different: alice takes a card, so
		// she has a pool and a 14-card pack while bob still has 15.
		const taken = aliceView.viewer.pack[0];
		if (taken === undefined) throw new Error('an opening pack should not be empty');
		alice.send(pickCard(startedRoomId, taken.cardId));
		await waitUntil(() => lastView(bob)?.seq !== bobView.seq, "bob to see alice's pick");

		const aliceCards = cardsSeenBy(alice);
		const bobCards = cardsSeenBy(bob);
		expect(aliceCards.length).toBeGreaterThan(15);
		expect(bobCards.length).toBeGreaterThan(0);

		// (a) Positional, over the whole parsed tree: a card-shaped object may
		//     appear at `viewer.pack[…]` and `viewer.pool[…]` and nowhere else.
		//     This is the rule `hiddenInfo.ts` enforces, and it catches a leak
		//     that arrives as a NEW FIELD nobody thought to check.
		for (const payload of [...alice.raw, ...bob.raw]) {
			expect(leakedCardPaths(payload)).toEqual([]);
		}

		// (b) By value, over the whole serialised transcript: not one of the
		//     other seat's card ids or names appears anywhere in the bytes they
		//     received. Quoted, because `JSON.stringify` writes ids as string
		//     literals and a bare `includes('c4')` matches `"c40"` — a naive
		//     substring search reports three leaks that are not there, which is
		//     how a control ends up being weakened to make it pass.
		const bobTranscript = JSON.stringify(bob.raw);
		const aliceTranscript = JSON.stringify(alice.raw);
		const quoted = (v: string): string => JSON.stringify(v);

		const leakedToBob = aliceCards.filter(
			(c) => bobTranscript.includes(quoted(c.cardId)) || bobTranscript.includes(quoted(c.name)),
		);
		expect(leakedToBob.map((c) => c.name)).toEqual([]);

		const leakedToAlice = bobCards.filter(
			(c) => aliceTranscript.includes(quoted(c.cardId)) || aliceTranscript.includes(quoted(c.name)),
		);
		expect(leakedToAlice.map((c) => c.name)).toEqual([]);

		// The control on the control: the two seats really were handed different
		// cards, so the assertions above had something to catch.
		const aliceIds = new Set(aliceCards.map((c) => c.cardId));
		expect(bobCards.some((c) => aliceIds.has(c.cardId))).toBe(false);
		expect(aliceTranscript).toContain(quoted(aliceCards[0]?.cardId ?? ''));
	});

	it("shows someone with no seat one drafter's pack and picks, the seat they ask for, and never a drafter anyone else's", async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		const bob = await connect(live().port, edgeHeaders('bob'));
		await joinAndSettle(alice);
		await joinAndSettle(bob);
		const bobSeat = lastView(bob);
		if (bobSeat?.viewer.kind !== 'seat') throw new Error('bob should be seated');

		// Leaving releases the seat; they stay connected, watching the table's
		// first human drafter — bob, now that alice's own seat is let go.
		const before = alice.received.length;
		alice.send(leaveDraft(startedRoomId));
		await waitUntil(() => alice.received.length > before, 'the spectator payload');
		const watched = lastView(alice)?.viewer;
		const bobNow = lastView(bob)?.viewer;
		if (watched?.kind !== 'watcher' || bobNow?.kind !== 'seat') throw new Error('alice watches, bob drafts');
		expect(watched.seatId).toBe(bobNow.seatId);
		expect(watched.pack.map((c) => c.cardId)).toEqual(bobNow.pack.map((c) => c.cardId));
		expect(watched.pool.map((c) => c.cardId)).toEqual(bobNow.pool.map((c) => c.cardId));

		// Asked for another seat, a bot's, she watches that one instead.
		const bot = 2;
		alice.send(watchDraft(startedRoomId, bot));
		await waitUntil(() => {
			const v = lastView(alice)?.viewer;
			return v?.kind === 'watcher' && v.seatId === bot;
		}, 'the bot seat');
		const botView = lastView(alice);
		if (botView?.viewer.kind !== 'watcher') throw new Error('alice should be watching');
		expect(botView.seats[bot]?.occupant?.kind).toBe('bot');
		expect(botView.viewer.pack.length).toBeGreaterThan(0);
		expect(botView.viewer.pool).toHaveLength(botView.seats[bot]?.pickedCount ?? -1);

		// A drafter asking to watch is still shown their own seat.
		const bobBefore = bob.received.length;
		bob.send(watchDraft(startedRoomId, 0));
		await waitUntil(() => bob.received.length > bobBefore, "bob's answer");
		expect(lastView(bob)?.viewer).toMatchObject({ kind: 'seat', seatId: bobSeat.viewer.seatId });
		for (const msg of bob.received) {
			if (msg.type === 'state' || msg.type === 'update') expect(msg.view.viewer.kind).toBe('seat');
		}
		for (const payload of bob.raw) expect(leakedCardPaths(payload)).toEqual([]);

		// A seat the table does not have is refused.
		alice.send(watchDraft(startedRoomId, 99));
		await waitUntil(() => errors(alice).length > 0, 'the refusal');
		expect(errors(alice)[0]?.code).toBe('unknown-seat');
	});
});

/* ── Rejections are values ───────────────────────────────────────────── */

describe('a pick the engine refuses', () => {
	it("comes back as an error envelope with the engine's own code, and changes nothing", async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		const bob = await connect(live().port, edgeHeaders('bob'));
		await joinAndSettle(alice);
		await joinAndSettle(bob);

		const opening = lastView(alice);
		if (opening?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const taken = opening.viewer.pack[0];
		if (taken === undefined) throw new Error('an opening pack should not be empty');

		alice.send(pickCard(startedRoomId, taken.cardId));
		await waitUntil(() => (lastView(alice)?.seq ?? 0) > opening.seq, 'the pick to land');
		const afterPick = lastView(alice);
		if (afterPick?.viewer.kind !== 'seat') throw new Error('alice should still be seated');
		const seqAfterPick = afterPick.seq;

		// The card she just took has gone on to her pool: asking for it again is
		// a pick the engine refuses.
		alice.send(pickCard(startedRoomId, taken.cardId));
		await waitUntil(() => errors(alice).length > 0, 'the rejection');

		expect(errors(alice)).toHaveLength(1);
		expect(errors(alice)[0]?.code).toBe('card-not-in-pack');
		// The socket is fine and the draft did not move.
		expect(alice.socket.connected).toBe(true);
		expect(roomsSeq()).toBe(seqAfterPick);
		expect(lastView(alice)?.seq).toBe(seqAfterPick);
		// The rejection is stamped with the state it was evaluated against, so
		// it cannot leave anyone with a permanent gap.
		const rejection = alice.received.at(-1);
		expect(rejection?.type).toBe('error');
		expect(rejection?.cursor.seq).toBe(seqAfterPick);
	});

	it('refuses a pick from someone holding no seat', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const view = lastView(alice);
		if (view?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const card = view.viewer.pack[0];
		if (card === undefined) throw new Error('an opening pack should not be empty');

		alice.send(leaveDraft(startedRoomId));
		await waitUntil(() => lastView(alice)?.viewer.kind === 'watcher', 'the seat release');

		alice.send(pickCard(startedRoomId, card.cardId));
		await waitUntil(() => errors(alice).length > 0, 'the rejection');
		expect(errors(alice)[0]?.code).toBe('not-seated');
	});

	it('refuses anything about a draft that was never opened', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		alice.send(resyncRequest('no-such-pod', null));
		await waitUntil(() => errors(alice).length > 0, 'the rejection');
		expect(errors(alice)[0]?.code).toBe('unknown-draft');
	});
});

/* ── The pick step says it is complete ───────────────────────────────── */

describe('the step after a pick', () => {
	it('jumps seq by the bot picks behind it, in ONE envelope per recipient marked full-state', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		const bob = await connect(live().port, edgeHeaders('bob'));
		await joinAndSettle(alice);
		await joinAndSettle(bob);
		await waitUntil(() => alice.received.length >= 2, 'alice to see bob arrive');

		// A join's step is +1 and stays unmarked: nothing about it is a jump.
		const arrival = alice.received.at(-1);
		expect(arrival?.type).toBe('update');
		expect(arrival?.type === 'update' ? arrival.carries : 'not-an-update').toBeUndefined();

		const opening = lastView(alice);
		if (opening?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const taken = opening.viewer.pack[0];
		if (taken === undefined) throw new Error('an opening pack should not be empty');
		const aliceBefore = alice.received.length;
		const bobBefore = bob.received.length;
		const bobSeqBefore = lastView(bob)?.seq ?? 0;

		alice.send(pickCard(startedRoomId, taken.cardId));
		await waitUntil(
			() => alice.received.length > aliceBefore && bob.received.length > bobBefore,
			'the pick step to reach both seats',
		);

		for (const [peer, before] of [
			[alice, aliceBefore],
			[bob, bobBefore],
		] as const) {
			const step = peer.received.slice(before);
			// One envelope, not one per bot pick.
			expect(step).toHaveLength(1);
			const msg = step[0];
			expect(msg?.type).toBe('update');
			if (msg?.type !== 'update') return;
			expect(msg.carries).toBe('full-state');
			expect(msg.cursor.seq).toBe(roomsSeq());
		}
		// The bots really did move seq by more than one — the case this marker
		// exists for. Without the jump the test would prove nothing.
		expect(roomsSeq() - bobSeqBefore).toBeGreaterThan(1);
	});
});

/* ── The room's draft format ─────────────────────────────────────────── */

describe("the room's ruleset reaches the deal", () => {
	it('a started room whose ruleset holds a format for its eight seats is dealt that format', async () => {
		await harness?.close();
		const ruleset = { deck: {}, game: {}, draft: { formats: [{ title: 'Eight', seats: [8, 8] as [number, number], packs: [11, 11, 11].map((size) => ({ size, steps: null })) }], choice: null } };
		harness = await boot({ settings: { ruleset } });
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const state = roomsMod.stateOf(room());
		expect(state.packCount).toBe(3);
		expect(state.rounds.map((round) => round.map((pack) => pack.length))).toEqual([0, 1, 2].map(() => Array.from({ length: 8 }, () => 11)));
	});
});

/* ── A stepped burn draft ────────────────────────────────────────────── */

describe('a stepped burn draft over the socket', () => {
	/** Bolt Cube's 2-player pass: each drafter keeps 4 a round and every pack loses 4 to burns. */
	const STEPS = [
		{ kind: 'pick', n: 1 },
		{ kind: 'burn', n: 1 },
		{ kind: 'pass' },
		{ kind: 'pick', n: 2 },
		{ kind: 'burn', n: 2 },
		{ kind: 'pass' },
		{ kind: 'pick', n: 1 },
		{ kind: 'burn-random', n: 1 },
	] as const;
	const ruleset = { deck: {}, game: {}, draft: { formats: [{ title: 'Two', seats: [2, 2] as [number, number], packs: Array.from({ length: 8 }, () => ({ size: 8, steps: [...STEPS] })) }], choice: null } };

	/** Send one message and wait for the answer to it. */
	async function press(peer: Peer, message: unknown): Promise<ServerMessage[]> {
		const before = peer.received.length;
		peer.send(message);
		await waitUntil(() => peer.received.length > before, 'the answer to a press');
		return peer.received.slice(before);
	}

	const refused = (answer: ServerMessage[]): string[] => answer.flatMap((m) => (m.type === 'error' ? [m.error.code] : []));

	it('one person and one bot draft it to the end: 32 keeps each, 64 burns, and a press that is not the step is refused wrong-step', async () => {
		await harness?.close();
		// Sixty-odd presses in a row: the pick limiter is not what this is about.
		harness = await boot({ settings: { ruleset }, rateLimit: { capacity: 1000, refillAmount: 1000, refillIntervalMs: 1000 } });
		live().rooms.setPodLookup(() => ({ seats: 2, humans: [], bots: [], plan: singlePoolResolver(pool).defaultPlan }));
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const dealt = roomsMod.stateOf(room());
		expect([dealt.seatCount, dealt.packCount]).toEqual([2, 8]);
		const seat = dealt.table.seats.findIndex((s) => s.occupant?.kind === 'human');
		const tried = { keep: false, burn: false };
		for (let presses = 0; roomsMod.stateOf(room()).status !== 'complete'; presses++) {
			if (presses > 100) throw new Error('the draft did not finish');
			const state = roomsMod.stateOf(room());
			const card = packOf(state, seat)[0];
			if (card === undefined) throw new Error(`seat ${seat} has no pack and the draft is not done`);
			const burn = stepOf(state, seat)?.kind === 'burn';
			// Once each way: a keep pressed on a burn step, and a burn pressed on a keep step.
			if (burn && !tried.keep) {
				tried.keep = true;
				expect(refused(await press(alice, pickCard(startedRoomId, card.cardId)))).toEqual(['wrong-step']);
			}
			if (!burn && !tried.burn) {
				tried.burn = true;
				expect(refused(await press(alice, pickCard(startedRoomId, card.cardId, { burn: true })))).toEqual(['wrong-step']);
			}
			expect(refused(await press(alice, pickCard(startedRoomId, card.cardId, burn ? { burn: true } : {})))).toEqual([]);
		}
		expect(tried).toEqual({ keep: true, burn: true });
		const done = roomsMod.stateOf(room());
		expect(done.pools.map((p) => p.length)).toEqual([32, 32]);
		expect(done.burned.flat()).toHaveLength(64);
		expect(done.queues.flat()).toEqual([]);
	});
});

/* ── PF-9: a finished pod leaves memory ──────────────────────────────── */

describe('a finished pod leaves memory once its room is past deck building', () => {
	it('stays while its room builds decks, goes once the room is closed, and comes back on a read', async () => {
		await harness?.close();
		const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-socket-unload-'));
		dirs.push(storeDir);
		harness = await boot({ storeDir, unloadSweepMs: 10 });
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const seat = roomsMod.stateOf(room()).table.seats.findIndex((s) => s.occupant?.kind === 'human');
		// Alice's seat to the end as her timer would take it, the bots keeping up.
		let state = runBots(roomsMod.stateOf(room()), () => {}).state;
		while (state.status !== 'complete') {
			const taken = timeoutPick(state, seat);
			if (taken === null || !taken.ok) throw new Error('the seat could not be drafted to the end');
			state = runBots(taken.state, () => {}).state;
		}
		room().app.state = state;
		alice.socket.disconnect();
		await waitUntil(() => room().clients.size === 0, 'alice to leave the pod');

		// Deck building: kept, however many sweeps pass.
		await new Promise((r) => setTimeout(r, 100));
		expect(live().rooms.all().map((r) => r.roomId)).toEqual([startedRoomId]);

		expect(live().lobby.close(startedRoomId, OWNER.id).ok).toBe(true);
		await waitUntil(() => live().rooms.all().length === 0, 'the finished pod to leave memory');
		const back = live().rooms.find(startedRoomId);
		expect(back === undefined ? null : roomsMod.stateOf(back).pools[seat]).toEqual(state.pools[seat]);
		// Its writes land before the store directory is removed at the end of the file.
		await live().rooms.flushed();
	});
});

/* ── Bots on the clock ───────────────────────────────────────────────── */

describe('bots on the clock', () => {
	it('take one card each per turn once someone is seated, and the packs pile up in front of a seat that does not pick', async () => {
		await harness?.close();
		harness = await boot({ botPickMs: 40 });
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const opening = lastView(alice);
		if (opening?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const seat = opening.viewer.seatId;
		expect(opening.seats[seat]?.queueDepth).toBe(0);

		// One bot turn: every bot holding a pack took exactly one card.
		await waitUntil(() => lines().some((l) => l.evt === 'bot-picks'), 'the first bot turn');
		const first = lines().find((l) => l.evt === 'bot-picks');
		expect(first?.picks).toBe(7);

		// Alice never picks, so every other pack of the round ends up waiting on her.
		await waitUntil(() => lastView(alice)?.seats[seat]?.queueDepth === 7, 'the whole round to wait on alice', 10_000);
		const piled = lastView(alice);
		expect(piled?.seats.filter((s) => s.id !== seat).map((s) => s.queueDepth)).toEqual([0, 0, 0, 0, 0, 0, 0]);
		expect(piled?.waitingOn).toEqual([seat]);
		// She still sees only the pack she is picking from: her own, untouched.
		if (piled?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		expect(piled.viewer.pack.map((c) => c.cardId)).toEqual(opening.viewer.pack.map((c) => c.cardId));
		expect(piled.pickNumber).toBe(1);
	});
});

/* ── The draftbot ────────────────────────────────────────────────────── */

describe('bots on the clock with a draftbot', () => {
	/** Rates each pack's cards in reverse, so the top-rated is the pack's last card. */
	const reverseRatings = (inputs: DraftbotInput[]) => inputs.map((i) => i.pack.map((oracle, k) => ({ oracle, rating: k })));
	const botSeats = (): number[] => roomsMod.stateOf(room()).table.seats.flatMap((s, i) => (s?.occupant?.kind === 'bot' ? [i] : []));

	it('asks once per room per turn and each bot takes its top-rated card', async () => {
		const calls: DraftbotInput[][] = [];
		await harness?.close();
		harness = await boot({
			botPickMs: 40,
			draftbot: {
				batchDraft: async (inputs) => {
					calls.push(inputs);
					return reverseRatings(inputs);
				},
			},
		});
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		await waitUntil(() => lines().some((l) => l.evt === 'bot-picks'), 'the first bot turn');
		expect(lines().find((l) => l.evt === 'bot-picks')?.picks).toBe(7);
		const first = calls[0]!;
		expect(first).toHaveLength(7);
		expect(first.every((i) => i.pack.length === 15 && i.pool.length === 0)).toBe(true);
		const state = roomsMod.stateOf(room());
		expect(botSeats().map((seat) => state.pools[seat]![0]!.oracleId).sort()).toEqual(first.map((i) => i.pack.at(-1)).sort());
		// One call per turn: the turns that followed asked once each, never per seat.
		const turns = lines().filter((l) => l.evt === 'bot-picks').length;
		expect(calls.length).toBeGreaterThanOrEqual(turns);
		expect(calls.length).toBeLessThanOrEqual(turns + 1);
		expect(live().draftbotPicks().served).toBeGreaterThanOrEqual(7);
	});

	it('a draftbot that never answers in time leaves every bot on the heuristic, and the turn keeps its pace', async () => {
		await harness?.close();
		harness = await boot({
			botPickMs: 40,
			draftbot: {
				batchDraft: (_inputs, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
			},
		});
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		await waitUntil(() => lines().some((l) => l.evt === 'bot-picks'), 'the first bot turn');
		expect(lines().find((l) => l.evt === 'bot-picks')?.picks).toBe(7);
		const picks = live().draftbotPicks();
		expect(picks.served).toBe(0);
		expect(picks.timeout).toBeGreaterThanOrEqual(7);
		// The streak is logged once, however many turns it lasts.
		await waitUntil(() => lines().filter((l) => l.evt === 'bot-picks').length >= 3, 'more bot turns', 10_000);
		expect(lines().filter((l) => l.evt === 'draftbot-failing')).toHaveLength(1);
	});

	it('a bot handed a pack while the draftbot answers is held a turn and then gets the draftbot\'s pick, never the heuristic\'s', async () => {
		await harness?.close();
		harness = await boot({ botPickMs: 150, draftbot: { batchDraft: async (inputs) => reverseRatings(inputs) } });
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const opening = lastView(alice);
		if (opening?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		await waitUntil(() => lines().some((l) => l.evt === 'bot-picks'), 'the first bot turn');
		// The bot alice passes to holds nothing now; her pick reaches it inside the next turn's wait.
		alice.send(pickCard(startedRoomId, opening.viewer.pack[0]!.cardId));
		const passed = opening.viewer.pack.slice(1).map((c) => c.cardId);
		const receiver = (): number | undefined =>
			botSeats().find((seat) => roomsMod.stateOf(room()).pools[seat]!.some((c) => passed.includes(c.cardId)));
		await waitUntil(() => receiver() !== undefined, "a bot's pick from alice's pack", 10_000);
		const taken = roomsMod.stateOf(room()).pools[receiver()!]!.find((c) => passed.includes(c.cardId));
		// Rated in reverse, so the draftbot's pick is the pack's last card.
		expect(taken?.cardId).toBe(passed.at(-1));
		const picks = live().draftbotPicks();
		expect(picks.held).toBeGreaterThanOrEqual(1);
		expect(picks.stale).toBe(0);
		const botPicks = lines().filter((l) => l.evt === 'bot-picks').reduce((n, l) => n + Number(l.picks), 0);
		expect(picks.served).toBe(botPicks);
	});

	it('a room forgotten while the draftbot answers is left alone', async () => {
		await harness?.close();
		let answered = false;
		harness = await boot({
			botPickMs: 40,
			draftbot: {
				batchDraft: async (inputs) => {
					live().rooms.delete(startedRoomId);
					answered = true;
					return reverseRatings(inputs);
				},
			},
		});
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		await waitUntil(() => answered, 'the draftbot to be asked');
		await new Promise((done) => setTimeout(done, 200));
		expect(lines().some((l) => l.evt === 'bot-picks')).toBe(false);
		expect(live().draftbotPicks().served).toBe(0);
	});
});

/* ── The draft rope ──────────────────────────────────────────────────── */

describe('the draft rope', () => {
	const rope = { pickTimer: { on: true, speed: 4 } };

	it("times each human seat's pick by the cards left over the room's speed, and a pick starts the next one's", async () => {
		await harness?.close();
		harness = await boot({ settings: rope });
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const first = lastView(alice);
		if (first?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		expect(first.viewer.timer?.totalMs).toBe(pickTimeMs(15, 4));
		expect(first.viewer.timer?.msLeft).toBeLessThanOrEqual(pickTimeMs(15, 4)!);
		expect(first.viewer.timer?.msLeft).toBeGreaterThan(0);
		// Bots are never on the rope.
		const state = roomsMod.stateOf(room());
		for (const seat of room().app.rope.keys()) expect(state.table.seats[seat]?.occupant?.kind).not.toBe('bot');

		const before = alice.received.length;
		alice.send(pickCard(startedRoomId, first.viewer.pack[0]!.cardId));
		await waitUntil(() => alice.received.length > before, 'the pick to be confirmed');
		const next = lastView(alice);
		if (next?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		expect(next.viewer.pack).toHaveLength(14);
		expect(next.viewer.timer?.totalMs).toBe(pickTimeMs(14, 4));
		// Each deadline is logged when it is set, with the pick it replaced: the line a late rope is read against.
		const seat = next.viewer.seatId;
		const set = lines().filter((l) => l.evt === 'rope-set' && l.seat === seat);
		expect(set.map((l) => [l.key, l.was, l.totalMs])).toEqual([
			['1:0', null, pickTimeMs(15, 4)],
			['1:1', '1:0', pickTimeMs(14, 4)],
		]);
	});

	it("gives a seat whose time ran out the draft bot's pick, with nothing from its browser", async () => {
		await harness?.close();
		harness = await boot({ settings: rope });
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const opening = lastView(alice);
		if (opening?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const seat = opening.viewer.seatId;
		// The deadline, already past. The next change to the draft (a watcher's join) re-arms
		// the room's timer for it, which then fires at once — the real path, minus 10 s.
		const deadline = room().app.rope.get(seat);
		if (deadline === undefined) throw new Error("alice's pick has no deadline");
		deadline.endsAt = Date.now() - 1;
		await joinAndSettle(await connect(live().port, edgeHeaders('bob')));

		await waitUntil(() => roomsMod.stateOf(room()).pools[seat]?.length === 1, "the timeout's pick");
		const taken = roomsMod.stateOf(room()).pools[seat]![0]!.cardId;
		expect(opening.viewer.pack.map((c) => c.cardId)).toContain(taken);
		expect(lines().filter((l) => l.evt === 'pick-timeout' && l.seat === seat).map((l) => l.totalMs)).toEqual([pickTimeMs(15, 4)]);
		expect(lines().some((l) => l.evt === 'pick' && l.seat === seat)).toBe(false);
		// How late it was, split: past the seat's deadline (`lateMs`), and past the moment the timer asked for
		// (`loopLateMs`, the event loop's). The timer asked for no later than the deadline it was armed for,
		// or the next change to the draft, whichever came last.
		const late = lines().find((l) => l.evt === 'pick-timeout' && l.seat === seat)!;
		expect(typeof late.loopLateMs).toBe('number');
		expect(late.loopLateMs as number).toBeGreaterThanOrEqual(0);
		expect(late.loopLateMs as number).toBeLessThanOrEqual(late.lateMs as number);
		await waitUntil(() => {
			const v = lastView(alice);
			return v?.viewer.kind === 'seat' && v.viewer.pool.some((c) => c.cardId === taken);
		}, 'alice to be told');
	});

	/** Alice's opening pick, and a card in it the draft bot would NOT take. */
	async function aliceLeaning(): Promise<{ alice: Peer; seat: number; pack: string[]; lean: string; bots: string }> {
		await harness?.close();
		harness = await boot({ settings: rope });
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const opening = lastView(alice);
		if (opening?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const seat = opening.viewer.seatId;
		const botsChoice = timeoutPick(roomsMod.stateOf(room()), seat);
		if (botsChoice === null || !botsChoice.ok) throw new Error('the bot should have a pick');
		const bots = botsChoice.state.pools[seat]!.at(-1)!.cardId;
		const pack = opening.viewer.pack.map((c) => c.cardId);
		return { alice, seat, pack, lean: pack.find((id) => id !== bots)!, bots };
	}

	/** Run alice's deadline out now: the next change to the draft re-arms the room's timer for it. */
	async function runOut(seat: number): Promise<void> {
		const deadline = room().app.rope.get(seat);
		if (deadline === undefined) throw new Error("alice's pick has no deadline");
		deadline.endsAt = Date.now() - 1;
		await joinAndSettle(await connect(live().port, edgeHeaders('bob')));
		await waitUntil(() => roomsMod.stateOf(room()).pools[seat]?.length === 1, "the timeout's pick");
	}

	it('gives a seat whose time ran out the card it was pointing at, not the bot’s', async () => {
		const { alice, seat, lean } = await aliceLeaning();
		alice.send(leanDraft(startedRoomId, lean));
		await waitUntil(() => room().app.rope.get(seat)?.lean === lean, 'the lean to land');
		await runOut(seat);
		expect(roomsMod.stateOf(room()).pools[seat]![0]!.cardId).toBe(lean);
		expect(lines().filter((l) => l.evt === 'pick-timeout' && l.seat === seat).map((l) => l.chose)).toEqual(['lean']);
		expect(lines().some((l) => l.evt === 'pick' && l.seat === seat)).toBe(false);
	});

	it('takes the latest lean, and a lean taken back leaves the bot’s pick', async () => {
		const { alice, seat, pack, lean, bots } = await aliceLeaning();
		const other = pack.find((id) => id !== lean && id !== bots)!;
		alice.send(leanDraft(startedRoomId, lean));
		alice.send(leanDraft(startedRoomId, other));
		await waitUntil(() => room().app.rope.get(seat)?.lean === other, 'the second lean to land');
		alice.send(leanDraft(startedRoomId, null));
		await waitUntil(() => room().app.rope.get(seat)?.lean === undefined, 'the lean to be taken back');
		await runOut(seat);
		expect(roomsMod.stateOf(room()).pools[seat]![0]!.cardId).toBe(bots);
		expect(lines().filter((l) => l.evt === 'pick-timeout' && l.seat === seat).map((l) => l.chose)).toEqual(['bot']);
	});

	it('ignores a lean on a card that is not in the seat’s own pack', async () => {
		const { alice, seat, lean, bots } = await aliceLeaning();
		alice.send(leanDraft(startedRoomId, lean));
		await waitUntil(() => room().app.rope.get(seat)?.lean === lean, 'the lean to land');
		// Another seat's card, or one made up: the server keeps no claim it cannot check.
		alice.send(leanDraft(startedRoomId, 'not-a-card'));
		await waitUntil(() => room().app.rope.get(seat)?.lean === undefined, 'the bad lean to clear the good one');
		await runOut(seat);
		expect(roomsMod.stateOf(room()).pools[seat]![0]!.cardId).toBe(bots);
		expect(errors(alice)).toEqual([]);
	});

	/**
	 * The room's draft with every pick made and a Deal Broker face up in front of `seat`: the
	 * card asks its holder a question after the last pick, with no pack in front of anybody.
	 */
	function toTheBrokersQuestion(seat: number): void {
		let state = roomsMod.stateOf(room());
		packOf(state, seat)[0]!.name = 'Deal Broker';
		for (let guard = 0; guard < 500 && !state.finishing; guard++) {
			for (let s = 0; s < state.seatCount; s++) {
				const next = isBotSeat(state, s) ? undefined : packOf(state, s)[0];
				if (next === undefined) continue;
				const taken = enginePick(state, s, next.cardId);
				if (!taken.ok) throw new Error(`pick refused: ${taken.reason}`);
				state = taken.state;
			}
			state = runBots(state).state;
		}
		if (state.status !== 'drafting' || state.asks.length !== 1) throw new Error('the Deal Broker should be asking');
		room().app.state = state;
	}

	/** Alice seated on the rope, asked by her Deal Broker after the last pick, and her deadline for it. */
	async function aliceAsked(): Promise<{ alice: Peer; bob: Peer; seat: number; askId: number }> {
		await harness?.close();
		harness = await boot({ settings: rope });
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const opening = lastView(alice);
		if (opening?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const seat = opening.viewer.seatId;
		toTheBrokersQuestion(seat);
		// The next change to the draft (a watcher's join) brings the deadlines up to date with it.
		const bob = await connect(live().port, edgeHeaders('bob'));
		await joinAndSettle(bob);
		const before = alice.received.length;
		alice.send(resyncRequest(startedRoomId, null));
		await waitUntil(() => alice.received.length > before, 'alice to be shown the question');
		const view = lastView(alice);
		if (view?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		expect(view.viewer.pack).toEqual([]);
		expect(view.viewer.asks?.map((a) => a.source)).toEqual(['Deal Broker']);
		// Every pool is full and the draft is not over: the payload says so itself.
		expect(view.viewer.pool).toHaveLength(view.packCount * view.packSize);
		expect(view.complete).toBe(false);
		return { alice, bob, seat, askId: view.viewer.asks![0]!.id };
	}

	it('times a question asked after the last pick, with no pack in front of the seat, and the answer ends the draft', async () => {
		const { alice, seat, askId } = await aliceAsked();
		const deadline = room().app.rope.get(seat);
		expect(deadline?.key).toBe(`3:15:ask${askId}`);
		expect(deadline?.totalMs).toBe(pickTimeMs(15, 4));
		const view = lastView(alice);
		expect(view?.viewer.kind === 'seat' && view.viewer.timer?.totalMs).toBe(pickTimeMs(15, 4));

		alice.send(answerAsk(startedRoomId, askId, 'no'));
		await waitUntil(() => lastView(alice)?.complete === true, 'alice to be told the draft is over');
		expect(roomsMod.stateOf(room()).status).toBe('complete');
		expect(room().app.rope.size).toBe(0);
		expect(lines().some((l) => l.evt === 'answer' && l.seat === seat)).toBe(true);
	});

	it('answers a question asked after the last pick when its time runs out, and the draft ends', async () => {
		const { alice, bob, seat } = await aliceAsked();
		const deadline = room().app.rope.get(seat);
		if (deadline === undefined) throw new Error("alice's question has no deadline");
		deadline.endsAt = Date.now() - 1;
		// Bob joining again re-arms the room's timer for it, which then fires at once.
		await joinAndSettle(bob);

		await waitUntil(() => roomsMod.stateOf(room()).status === 'complete', 'the timeout to answer');
		expect(lines().filter((l) => l.evt === 'pick-timeout' && l.seat === seat).map((l) => l.totalMs)).toEqual([pickTimeMs(15, 4)]);
		expect(lines().some((l) => l.evt === 'answer')).toBe(false);
		await waitUntil(() => lastView(alice)?.complete === true, 'alice to be told the draft is over');
		expect(room().app.rope.size).toBe(0);
	});

	it('is absent with the room’s pick timer off', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const view = lastView(alice);
		if (view?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		expect(view.viewer.timer).toBeUndefined();
		expect(room().app.rope.size).toBe(0);
	});
});

function lines(): Array<Record<string, unknown>> {
	return live().lines;
}

function roomsSeq(): number {
	return roomsMod.stateOf(room()).seq;
}

/* ── Reconnect ───────────────────────────────────────────────────────── */

/** Alice and Bob draft with six bots, the pick timer off; Bob never connects. */
function twoDraftersMidDraft(): { id: string; bob: string; seatOfBob: () => number } {
	const { lobby, rooms } = live();
	const alice = { id: identityFromHeaders(edgeHeaders('mid-alice'), 'unused'), name: 'alice', userId: null };
	const bob = { id: identityFromHeaders(edgeHeaders('mid-bob'), 'unused'), name: 'bob', userId: null };
	const made = lobby.create(alice, { name: 'midway', gameType: 'draft', clientMode: 'builtin' });
	if (!made.ok) throw new Error(made.reason);
	const id = made.room.id;
	expect(lobby.join(id, bob).ok).toBe(true);
	for (const m of [alice, bob]) expect(lobby.sitSeat(id, m.id).ok).toBe(true);
	lobby.get(id)!.game!.pod!.seats.forEach((s, seat) => {
		if (s === null) expect(lobby.aiSeat(id, alice.id, seat, true).ok).toBe(true);
	});
	lobby.setPodPlan(id, alice.id, lobby.get(id)!.game!.pod!.plan!, { ok: true, cards: 1 });
	for (const m of [alice, bob]) expect(lobby.setReady(id, m.id, true)).toBe(true);
	expect(lobby.startDraft(id, alice.id).ok).toBe(true);
	rooms.setPodLookup((draftId) => lobby.podDraft(draftId));
	return { id, bob: bob.id, seatOfBob: () => seatOf(rooms.find(id)!.seats, bob.id)! };
}

describe('a drafter who leaves the room mid-draft', () => {
	/** Alice and Bob draft with six bots, the pick timer off (the room's default). */
	function twoDrafters(): { id: string; bob: string; seatOfBob: () => number } {
		const { lobby, rooms } = live();
		const alice = { id: identityFromHeaders(edgeHeaders('leave-alice'), 'unused'), name: 'alice', userId: null };
		const bob = { id: identityFromHeaders(edgeHeaders('leave-bob'), 'unused'), name: 'bob', userId: null };
		const made = lobby.create(alice, { name: 'leavers', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error(made.reason);
		const id = made.room.id;
		expect(lobby.join(id, bob).ok).toBe(true);
		for (const m of [alice, bob]) expect(lobby.sitSeat(id, m.id).ok).toBe(true);
		lobby.get(id)!.game!.pod!.seats.forEach((s, seat) => {
			if (s === null) expect(lobby.aiSeat(id, alice.id, seat, true).ok).toBe(true);
		});
		lobby.setPodPlan(id, alice.id, lobby.get(id)!.game!.pod!.plan!, { ok: true, cards: 1 });
		for (const m of [alice, bob]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		expect(lobby.startDraft(id, alice.id).ok).toBe(true);
		rooms.setPodLookup((draftId) => lobby.podDraft(draftId));
		return { id, bob: bob.id, seatOfBob: () => seatOf(rooms.find(id)!.seats, bob.id)! };
	}

	it('has their seat picked by the draft bot from then on, so the pod never waits on someone gone, timer or no timer', async () => {
		const { id, bob, seatOfBob } = twoDrafters();
		const alice = await connect(live().port, edgeHeaders('leave-alice'));
		await joinAndSettle(alice, id);
		const seat = seatOfBob();
		expect(roomsMod.stateOf(live().rooms.find(id)!).pools[seat]).toHaveLength(0);
		expect(live().lobby.leave(id, bob).ok).toBe(true);
		await waitUntil(() => (roomsMod.stateOf(live().rooms.find(id)!).pools[seat]?.length ?? 0) >= 1, "the bot's pick for the seat bob left");
		expect(lines().some((l) => l.evt === 'pick-timeout' && l.seat === seat)).toBe(true);
		// Alice's own pick is never taken for her: she is still here, and the room has no timer.
		const v = lastView(alice);
		if (v?.viewer.kind !== 'seat') throw new Error('alice is seated');
		expect(v.viewer.pool).toHaveLength(0);
		expect(v.viewer.timer).toBeUndefined();
	});

	it('keeps picking for them once their page has gone too, and the seat is only held for them', async () => {
		const { id, bob, seatOfBob } = twoDrafters();
		const alice = await connect(live().port, edgeHeaders('leave-alice'));
		const gone = await connect(live().port, edgeHeaders('leave-bob'));
		await joinAndSettle(alice, id);
		await joinAndSettle(gone, id);
		const seat = seatOfBob();
		const room = (): DraftRoom => live().rooms.find(id)!;
		// Leave, then the page closes: the seat is vacated and held, nobody sits in it.
		expect(live().lobby.leave(id, bob).ok).toBe(true);
		gone.socket.disconnect();
		await waitUntil(() => roomsMod.stateOf(room()).table.seats[seat]?.occupant === null, 'the seat bob left to be vacated');
		// Alice drafts on; every pack that reaches bob's seat is picked for him.
		const poolOf = (s: number): number => roomsMod.stateOf(room()).pools[s]?.length ?? 0;
		const aliceSeat = seatOf(room().seats, room().clients.get(alice.id)!.participantId)!;
		for (let pick = 1; pick <= 6; pick++) {
			await waitUntil(() => packOf(roomsMod.stateOf(room()), aliceSeat).length > 0 && poolOf(aliceSeat) === pick - 1, `alice's pack ${pick}`);
			alice.send(pickCard(id, packOf(roomsMod.stateOf(room()), aliceSeat)[0]!.cardId));
			await waitUntil(() => poolOf(aliceSeat) === pick, `alice's pick ${pick} to land`);
		}
		await waitUntil(() => poolOf(seat) >= 6, "the bot's picks for the seat bob left");
	});

	it('keeps picking for them after a restart forgot whose seat it was: the pod dealt it, and that record is the lobby\'s', async () => {
		const { id, bob, seatOfBob } = twoDrafters();
		const room = (): DraftRoom => live().rooms.find(id)!;
		const alice = await connect(live().port, edgeHeaders('leave-alice'));
		await joinAndSettle(alice, id);
		const seat = seatOfBob();
		// What a restored draft holds once someone else rejoins and the leaver never does: their seat empty,
		// nobody remembered for it, in the draft's table and the room's seats alike.
		const state = roomsMod.stateOf(room());
		room().app.state = { ...state, table: { ...state.table, seats: state.table.seats.map((s) => (s.id === seat ? { ...s, occupant: null } : s)) } };
		room().seats.seats[seat] = { ...room().seats.seats[seat]!, occupant: null };
		room().seats.remembered = {};
		expect(live().lobby.leave(id, bob).ok).toBe(true);
		const poolOf = (s: number): number => roomsMod.stateOf(room()).pools[s]?.length ?? 0;
		const aliceSeat = seatOf(room().seats, room().clients.get(alice.id)!.participantId)!;
		for (let pick = 1; pick <= 4; pick++) {
			await waitUntil(() => packOf(roomsMod.stateOf(room()), aliceSeat).length > 0 && poolOf(aliceSeat) === pick - 1, `alice's pack ${pick}`);
			alice.send(pickCard(id, packOf(roomsMod.stateOf(room()), aliceSeat)[0]!.cardId));
			await waitUntil(() => poolOf(aliceSeat) === pick, `alice's pick ${pick} to land`);
		}
		await waitUntil(() => poolOf(seat) >= 4, "the bot's picks for the seat bob was dealt");
	});
});

describe('a tournament draft seat never expires: only a DQ or the drafter’s own Leave ends it', () => {
	/** The pod seats a third member, Carol, who watches: someone who could take a seat the hold gave up. */
	function withWatcher(id: string): { carol: string } {
		const carol = { id: identityFromHeaders(edgeHeaders('tenure-carol'), 'unused'), name: 'carol', userId: null };
		expect(live().lobby.join(id, carol).ok).toBe(true);
		return { carol: carol.id };
	}

	const room = (id: string): DraftRoom => live().rooms.find(id)!;
	const poolOf = (id: string, seat: number): number => roomsMod.stateOf(room(id)).pools[seat]?.length ?? 0;

	/** Alice takes `picks` cards, each once her pack is in front of her. */
	async function alicePicks(alice: Peer, id: string, picks: number): Promise<void> {
		const aliceSeat = seatOf(room(id).seats, room(id).clients.get(alice.id)!.participantId)!;
		const from = poolOf(id, aliceSeat);
		for (let n = 1; n <= picks; n++) {
			await waitUntil(() => packOf(roomsMod.stateOf(room(id)), aliceSeat).length > 0 && poolOf(id, aliceSeat) === from + n - 1, `alice's pack ${n}`);
			alice.send(pickCard(id, packOf(roomsMod.stateOf(room(id)), aliceSeat)[0]!.cardId));
			await waitUntil(() => poolOf(id, aliceSeat) === from + n, `alice's pick ${n}`);
		}
	}

	for (const [away, reason] of [
		['30 s', 'the hold still standing'],
		['5 min', 'past the 120 s hold'],
		['30 min', 'long past the hold, and a restore forgot the table remembered them'],
	] as const) {
		it(`a drafter away ${away} (${reason}) keeps their seat: nobody takes it, nothing is picked for them, and they pick again on return`, async () => {
			const { id, bob, seatOfBob } = twoDraftersMidDraft();
			const { carol } = withWatcher(id);
			const alice = await connect(live().port, edgeHeaders('mid-alice'));
			const gone = await connect(live().port, edgeHeaders('mid-bob'));
			await joinAndSettle(alice, id);
			await joinAndSettle(gone, id);
			const seat = seatOfBob();
			gone.socket.disconnect();
			await waitUntil(() => roomsMod.stateOf(room(id)).table.seats[seat]?.occupant === null, 'bob’s page closed');
			// The hold running out is all the clock does to the seat; past a restore, even the table's memory of him.
			if (away !== '30 s') room(id).seats.reservations = {};
			if (away === '30 min') room(id).seats.remembered = {};
			const watcher = await connect(live().port, edgeHeaders('tenure-carol'));
			await joinAndSettle(watcher, id);
			expect(seatOf(room(id).seats, carol), 'carol watches: the seat is not hers to take').toBeNull();
			await alicePicks(alice, id, 3);
			await new Promise((done) => setTimeout(done, 100));
			expect(poolOf(id, seat), 'nothing is picked for an absent drafter').toBe(0);
			expect(lines().some((l) => l.evt === 'pick-timeout' && l.seat === seat), 'no bot pick at his seat').toBe(false);
			// Back: his own seat, his packs waiting, and his pick is his.
			const back = await connect(live().port, edgeHeaders('mid-bob'));
			await joinAndSettle(back, id);
			expect(seatOf(room(id).seats, bob)).toBe(seat);
			const v = lastView(back);
			if (v?.viewer.kind !== 'seat') throw new Error('bob is seated again');
			const card = v.viewer.pack?.[0]?.cardId;
			if (card === undefined) throw new Error('bob has a pack waiting');
			back.send(pickCard(id, card));
			await waitUntil(() => poolOf(id, seat) === 1, 'bob’s own pick');
			expect(roomsMod.stateOf(room(id)).pools[seat]?.[0]?.cardId).toBe(card);
		});
	}

	it('a disqualified drafter’s seat is the draft bot’s at once, their open page can no longer pick, and a return only watches', async () => {
		const { id, bob, seatOfBob } = twoDraftersMidDraft();
		const alice = await connect(live().port, edgeHeaders('mid-alice'));
		const dqd = await connect(live().port, edgeHeaders('mid-bob'));
		await joinAndSettle(alice, id);
		await joinAndSettle(dqd, id);
		const seat = seatOfBob();
		const leader = magicView(live().lobby.get(id))!.leader;
		expect(live().lobby.dqPlayer(id, leader, bob)).toEqual({ ok: true, tableId: null, matchIds: [] });
		await waitUntil(() => poolOf(id, seat) >= 1, "the bot's pick for the seat bob was disqualified from");
		expect(lines().some((l) => l.evt === 'drafter-out' && l.memberId === bob)).toBe(true);
		dqd.send(pickCard(id, packOf(roomsMod.stateOf(room(id)), seat)[0]?.cardId ?? 'none'));
		await waitUntil(() => errors(dqd).some((e) => e.code === 'not-seated'), 'bob’s pick refused');
		await alicePicks(alice, id, 3);
		await waitUntil(() => poolOf(id, seat) >= 4, 'the bot keeps picking for the seat');
		const back = await connect(live().port, edgeHeaders('mid-bob'));
		await joinAndSettle(back, id);
		expect(seatOf(room(id).seats, bob), 'a disqualified drafter only watches').toBeNull();
		expect(lastView(back)?.viewer.kind).toBe('watcher');
	});

	it('a drafter who left on their own word and joins the room again stays out: the bot keeps their seat', async () => {
		const { id, bob, seatOfBob } = twoDraftersMidDraft();
		const alice = await connect(live().port, edgeHeaders('mid-alice'));
		await joinAndSettle(alice, id);
		const seat = seatOfBob();
		expect(live().lobby.leave(id, bob).ok).toBe(true);
		await waitUntil(() => poolOf(id, seat) >= 1, "the bot's pick for the seat bob left");
		expect(live().lobby.join(id, { id: bob, name: 'bob', userId: null }).ok).toBe(true);
		const back = await connect(live().port, edgeHeaders('mid-bob'));
		await joinAndSettle(back, id);
		expect(seatOf(room(id).seats, bob), 'back in the room, out of the draft').toBeNull();
		await alicePicks(alice, id, 3);
		await waitUntil(() => poolOf(id, seat) >= 4, 'the bot keeps picking for the seat');
	});
});

describe('mid-draft, on the leader’s or an operator’s word', () => {
	it('the draft bot picks for a drafter who is still in the room but gone, at every pick, until they join again', async () => {
		const { id, bob, seatOfBob } = twoDraftersMidDraft();
		const alice = await connect(live().port, edgeHeaders('mid-alice'));
		await joinAndSettle(alice, id);
		const seat = seatOfBob();
		expect(live().pickFor(id, 'fk:nobody', true)).toBe('not-a-drafter');
		expect(live().pickFor(startedRoomId === id ? 'no-such' : startedRoomId, bob, true)).toBe('not-drafting');
		expect(live().pickFor(id, bob, true)).toBe('ok');
		await waitUntil(() => (roomsMod.stateOf(live().rooms.find(id)!).pools[seat]?.length ?? 0) >= 1, "the bot's pick for bob's seat");
		expect(lines().some((l) => l.evt === 'pick-timeout' && l.seat === seat)).toBe(true);
		// Bob comes back: his seat is his again, and nothing more is picked for him.
		const back = await connect(live().port, edgeHeaders('mid-bob'));
		await joinAndSettle(back, id);
		expect(lines().some((l) => l.evt === 'pick-for-ended' && l.memberId === bob)).toBe(true);
		const had = roomsMod.stateOf(live().rooms.find(id)!).pools[seat]!.length;
		const v = lastView(alice);
		if (v?.viewer.kind !== 'seat') throw new Error('alice is seated');
		const aliceCard = v.viewer.pack?.[0]?.cardId;
		if (aliceCard === undefined) throw new Error('alice has a pack');
		alice.send(pickCard(id, aliceCard));
		await waitUntil(() => (roomsMod.stateOf(live().rooms.find(id)!).pools[v.viewer.kind === 'seat' ? v.viewer.seatId : 0]?.length ?? 0) >= 1, 'alice picked');
		await new Promise((done) => setTimeout(done, 100));
		expect(roomsMod.stateOf(live().rooms.find(id)!).pools[seat], 'bob picks for himself again').toHaveLength(had);
	});

	it('picks for a drafter whose page has closed (the seat vacated, only remembered for them), at every pick', async () => {
		const { id, bob, seatOfBob } = twoDraftersMidDraft();
		const alice = await connect(live().port, edgeHeaders('mid-alice'));
		const gone = await connect(live().port, edgeHeaders('mid-bob'));
		await joinAndSettle(alice, id);
		await joinAndSettle(gone, id);
		const seat = seatOfBob();
		const room = (): DraftRoom => live().rooms.find(id)!;
		gone.socket.disconnect();
		await waitUntil(() => roomsMod.stateOf(room()).table.seats[seat]?.occupant === null, 'bob’s seat vacated');
		expect(live().pickFor(id, bob, true), 'still their seat, by what the table remembers').toBe('ok');
		const poolOf = (x: number): number => roomsMod.stateOf(room()).pools[x]?.length ?? 0;
		const aliceSeat = seatOf(room().seats, room().clients.get(alice.id)!.participantId)!;
		for (let n = 1; n <= 4; n++) {
			await waitUntil(() => packOf(roomsMod.stateOf(room()), aliceSeat).length > 0 && poolOf(aliceSeat) === n - 1, `alice's pack ${n}`);
			alice.send(pickCard(id, packOf(roomsMod.stateOf(room()), aliceSeat)[0]!.cardId));
			await waitUntil(() => poolOf(aliceSeat) === n, `alice's pick ${n}`);
		}
		await waitUntil(() => poolOf(seat) >= 4, 'the bot picks for bob’s vacated seat');
	});

	it('picks for a drafter a restart forgot (no occupant, nobody remembered): by the seat the pod dealt them', async () => {
		const { id, bob, seatOfBob } = twoDraftersMidDraft();
		const room = (): DraftRoom => live().rooms.find(id)!;
		const alice = await connect(live().port, edgeHeaders('mid-alice'));
		await joinAndSettle(alice, id);
		const seat = seatOfBob();
		// A restored draft once someone else rejoins and this drafter never does.
		const state = roomsMod.stateOf(room());
		room().app.state = { ...state, table: { ...state.table, seats: state.table.seats.map((x) => (x.id === seat ? { ...x, occupant: null } : x)) } };
		room().seats.seats[seat] = { ...room().seats.seats[seat]!, occupant: null };
		room().seats.remembered = {};
		expect(live().pickFor(id, bob, true), 'found by the seat it was dealt').toBe('ok');
		const poolOf = (x: number): number => roomsMod.stateOf(room()).pools[x]?.length ?? 0;
		const aliceSeat = seatOf(room().seats, room().clients.get(alice.id)!.participantId)!;
		for (let n = 1; n <= 4; n++) {
			await waitUntil(() => packOf(roomsMod.stateOf(room()), aliceSeat).length > 0 && poolOf(aliceSeat) === n - 1, `alice's pack ${n}`);
			alice.send(pickCard(id, packOf(roomsMod.stateOf(room()), aliceSeat)[0]!.cardId));
			await waitUntil(() => poolOf(aliceSeat) === n, `alice's pick ${n}`);
		}
		await waitUntil(() => poolOf(seat) >= 4, 'the bot picks for the seat bob was dealt');
	});

	it('a pick timer turned on mid-draft starts on every human seat, and the screens show it', async () => {
		const { id } = twoDraftersMidDraft();
		const alice = await connect(live().port, edgeHeaders('mid-alice'));
		await joinAndSettle(alice, id);
		const before = lastView(alice);
		if (before?.viewer.kind !== 'seat') throw new Error('alice is seated');
		expect(before.viewer.timer, 'no timer to begin with').toBeUndefined();
		const leader = magicView(live().lobby.get(id))!.leader;
		expect(live().lobby.setPickTimer(id, leader, { on: true, speed: 4 })).toEqual({ ok: true });
		await waitUntil(() => {
			const v = lastView(alice);
			return v?.viewer.kind === 'seat' && v.viewer.timer !== undefined;
		}, 'alice sees her pick timed');
		const v = lastView(alice);
		if (v?.viewer.kind !== 'seat') throw new Error('alice is seated');
		expect(v.viewer.timer?.totalMs).toBe(pickTimeMs(15, 4));
	});
});

describe('a disconnect and a reconnect inside the reservation TTL', () => {
	it('returns the participant to the same seat with their pool intact', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		const bob = await connect(live().port, edgeHeaders('bob'));
		await joinAndSettle(alice);
		await joinAndSettle(bob);

		const view = lastView(alice);
		if (view?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const taken = view.viewer.pack[0];
		if (taken === undefined) throw new Error('an opening pack should not be empty');
		alice.send(pickCard(startedRoomId, taken.cardId));
		await waitUntil(() => (lastView(alice)?.seq ?? 0) > view.seq, 'the pick to land');

		const aliceId = alice.id;
		alice.socket.disconnect();
		await waitUntil(() => !room().clients.has(aliceId), 'the disconnect to be processed');
		// The seat is empty but HELD — the pod is not handing it to a stranger.
		expect(room().seats.reservations[0]?.participantId).toBeDefined();

		// Same friend key, new socket: the same `ParticipantId`.
		const back = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(back);

		const restored = lastView(back);
		expect(restored?.viewer.kind).toBe('seat');
		if (restored?.viewer.kind !== 'seat') return;
		expect(restored.viewer.seatId).toBe(0);
		expect(restored.viewer.pool.map((c) => c.cardId)).toEqual([taken.cardId]);
	});
});

/* ── The refresh guard ───────────────────────────────────────────────── */

describe('a browser refresh', () => {
	it('leaves the drafter on the same seat when the stale socket closes behind them', async () => {
		const first = await connect(live().port, edgeHeaders('alice'));
		const bob = await connect(live().port, edgeHeaders('bob'));
		await joinAndSettle(first);
		await joinAndSettle(bob);

		const participantId = room().clients.get(first.id)?.participantId ?? '';
		expect(seatOf(room().seats, participantId)).toBe(0);

		// The refresh: the new tab connects and joins while the old one is still
		// registered, exactly as a browser does it.
		const second = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(second);
		expect(room().clients.has(first.id)).toBe(true);
		expect(seatOf(room().seats, participantId)).toBe(0);

		// …and only now does the stale socket close. Without the guard,
		// `leaveRoom` unseats a drafter who is sitting right there.
		const staleId = first.id;
		first.socket.disconnect();
		await waitUntil(() => !room().clients.has(staleId), 'the stale close to be processed');

		expect(seatOf(room().seats, participantId)).toBe(0);
		expect(roleOf(room().seats, participantId)).toBe('player');
		expect(room().clients.get(second.id)?.participantId).toBe(participantId);

		// And the surviving tab agrees, over the wire.
		const before = second.received.length;
		second.send(resyncRequest(startedRoomId, null));
		await waitUntil(() => second.received.length > before, 'the resync answer');
		const view = lastView(second);
		expect(view?.viewer.kind).toBe('seat');
		if (view?.viewer.kind !== 'seat') return;
		expect(view.viewer.seatId).toBe(0);
	});

	/*
	 * `guarded` is all that is left of the workaround this file used to test.
	 * Through 0.38.x the seat came back because `draftRooms.ts` put it back;
	 * `@wolffm/rooms-server@0.39.5` deletes the client first and unseats only a
	 * participant's LAST connection, so there is no repair left to observe —
	 * the seat simply never moves, which is indistinguishable from a stale
	 * close that was never processed at all.
	 *
	 * So the flag is the observable, and it only exists on the wire out: the
	 * `disconnected` log line. `e2e/draft.spec.ts:456-502` reads it from the
	 * real server's stdout and requires at least one. That e2e needs a browser
	 * and a built bundle; this needs neither, so the claim in `draftRooms.ts`'s
	 * header stops resting on a suite most runs skip.
	 */
	it('reports the ordering on the way out, because the seat no longer moves', async () => {
		const first = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(first);
		const participantId = room().clients.get(first.id)?.participantId ?? '';

		const second = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(second);

		const staleId = first.id;
		first.socket.disconnect();
		await waitUntil(() => !room().clients.has(staleId), 'the stale close to be processed');

		const disconnects = live().lines.filter((l) => l.evt === 'disconnected');
		expect(disconnects).toHaveLength(1);
		expect(disconnects[0]).toMatchObject({ participantId, draftId: startedRoomId, guarded: true });
		// The seat did not move, which is exactly why the flag has to exist.
		expect(seatOf(room().seats, participantId)).toBe(0);
	});

	it('says guarded:false for a drop with nobody else carrying the id', async () => {
		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const participantId = room().clients.get(alice.id)?.participantId ?? '';

		const aliceId = alice.id;
		alice.socket.disconnect();
		await waitUntil(() => !room().clients.has(aliceId), 'the disconnect to be processed');

		const disconnects = live().lines.filter((l) => l.evt === 'disconnected');
		expect(disconnects).toHaveLength(1);
		expect(disconnects[0]).toMatchObject({ participantId, guarded: false });
		// The real departure: unseated, and the reservation is what holds it.
		expect(seatOf(room().seats, participantId)).toBeNull();
		expect(room().seats.reservations[0]?.participantId).toBe(participantId);
	});
});

/* ── Rate limiting ───────────────────────────────────────────────────── */

describe('picks are rate limited per participant', () => {
	it('never refuses a human clicking through a pack against bots', () => {
		// The pick times of the draft that was refused on 2026-10-18 (05:41:32Z
		// onwards, ms from the first pick): the next pack arrived at once, and
		// the old budget refused the eleventh click.
		const at = [0, 1703, 2104, 2448, 2691, 2865, 3043, 3195, 3339, 3481, 3623, 15977, 18066, 18217, 18585, 18946, 19839, 20150, 20450, 20713, 21043, 21353, 21646];
		const limiter = new MultiRateLimiter<string>(socketMod.PICK_RATE_LIMIT);
		try {
			expect(at.map((t) => limiter.allow('p', 1, 1_000_000 + t))).not.toContain(false);
			// A script is still stopped: a pack's worth at once, then nothing.
			const burst = Array.from({ length: 20 }, () => limiter.allow('s', 1, 5_000_000));
			expect(burst.filter(Boolean)).toHaveLength(socketMod.PICK_RATE_LIMIT.capacity);
		} finally {
			limiter.deregister();
		}
	});

	it('answers over-budget picks with rate-limited, ahead of any engine verdict', async () => {
		await harness?.close();
		harness = await boot({ rateLimit: { capacity: 1, refillAmount: 1, refillIntervalMs: 600_000 } });

		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const view = lastView(alice);
		if (view?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const first = view.viewer.pack[0];
		const second = view.viewer.pack[1];
		if (first === undefined || second === undefined) throw new Error('need two cards');

		alice.send(pickCard(startedRoomId, first.cardId));
		await waitUntil(() => (lastView(alice)?.seq ?? 0) > view.seq, 'the first pick');

		alice.send(pickCard(startedRoomId, second.cardId));
		await waitUntil(() => errors(alice).length > 0, 'the rate limit');
		// The limiter runs BEFORE the engine, so this is `rate-limited` and not
		// the `already-picked` the engine would have said.
		expect(errors(alice)[0]?.code).toBe('rate-limited');
	});

	it('does not hand a reconnecting participant a fresh budget', async () => {
		await harness?.close();
		harness = await boot({ rateLimit: { capacity: 1, refillAmount: 1, refillIntervalMs: 600_000 } });

		const alice = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(alice);
		const view = lastView(alice);
		if (view?.viewer.kind !== 'seat') throw new Error('alice should be seated');
		const card = view.viewer.pack[0];
		if (card === undefined) throw new Error('an opening pack should not be empty');
		alice.send(pickCard(startedRoomId, card.cardId));
		await waitUntil(() => (lastView(alice)?.seq ?? 0) > view.seq, 'the first pick');

		const staleId = alice.id;
		alice.socket.disconnect();
		await waitUntil(() => !room().clients.has(staleId), 'the disconnect');

		// A new socket, the same person, the same bucket — the key is the
		// ParticipantId, so reconnecting is not a way to buy more picks.
		const back = await connect(live().port, edgeHeaders('alice'));
		await joinAndSettle(back);
		const restored = lastView(back);
		if (restored?.viewer.kind !== 'seat') throw new Error('alice should be seated again');
		const next = restored.viewer.pack[0];
		if (next === undefined) throw new Error('the pack should still have cards');
		back.send(pickCard(startedRoomId, next.cardId));
		await waitUntil(() => errors(back).length > 0, 'the rate limit');
		expect(errors(back)[0]?.code).toBe('rate-limited');
	});
});

/**
 * Ruled 2026-10-26: 30 s. `constructedRoomId` plays no draft, so this
 * is the one place in the file that seats somebody at its table directly
 * (`Lobby.sit`) rather than through a draft's own join — the gate this
 * socket layer puts in front of a draft is a different question from the
 * seat-release timer, which fires for ANY connection this server holds (the
 * module header's own point: `room/watching.ts`'s socket shares the same
 * handshake). `schedule` is injected so no test waits out the real 30 s.
 */
describe('a seat with nobody connected to it, for the window', () => {
	/** The id a socket connecting with `edgeHeaders(userKey)` mints — independent of its actual socket id, since a friend key is present. */
	function participantIdFor(userKey: string): string {
		return identityFromHeaders(edgeHeaders(userKey) as unknown as Parameters<typeof identityFromHeaders>[0], 'unused');
	}

	/** `userKey` joins `constructedRoomId` and sits at its one table. Returns the ids the test reads back by. */
	async function seatedAt(userKey: string): Promise<{ tableId: string; memberId: string }> {
		const memberId = participantIdFor(userKey);
		expect(live().lobby.join(constructedRoomId, { id: memberId, name: `user-${userKey}`, userId: null }).ok).toBe(true);
		const tableId = magicView(live().lobby.get(constructedRoomId))!.tables[0]!.id;
		expect(live().lobby.sit(constructedRoomId, tableId, memberId)).toBe(true);
		return { tableId, memberId };
	}

	/** Connects as `userKey` and waits for this server's own `connected` log line — proof `liveConnections` has already counted it, not just that the client's `connect` event fired. */
	async function connectCounted(userKey: string): ReturnType<typeof connect> {
		const before = live().lines.filter((l) => l.evt === 'connected' && l.participantId === participantIdFor(userKey)).length;
		const peer = await connect(live().port, edgeHeaders(userKey));
		await waitUntil(
			() => live().lines.filter((l) => l.evt === 'connected' && l.participantId === participantIdFor(userKey)).length > before,
			`${userKey}’s connection to be counted`,
		);
		return peer;
	}

	it('gives the seat back once the window elapses with nobody reconnected, and logs it', async () => {
		await harness?.close();
		const timers: Array<() => void> = [];
		harness = await boot({ schedule: (fn) => timers.push(fn) });
		const { tableId, memberId } = await seatedAt('alice');

		const alice = await connectCounted('alice');
		alice.socket.disconnect();
		await waitUntil(() => timers.length > 0, 'the release timer to be scheduled');
		// Scheduled, not fired: the seat is untouched until the window is up.
		expect(live().lobby.seats(constructedRoomId, tableId).map((s) => s.memberId)).toContain(memberId);

		timers.shift()!();
		expect(live().lobby.seats(constructedRoomId, tableId).map((s) => s.memberId)).not.toContain(memberId);
		expect(live().lines).toContainEqual({ evt: 'seat-released-disconnected', participantId: memberId, roomId: constructedRoomId, tableId });
	});

	it('keeps the seat when a reload reconnects inside the window', async () => {
		await harness?.close();
		const timers: Array<() => void> = [];
		harness = await boot({ schedule: (fn) => timers.push(fn) });
		const { tableId, memberId } = await seatedAt('alice');

		const alice = await connectCounted('alice');
		alice.socket.disconnect();
		await waitUntil(() => timers.length > 0, 'the release timer to be scheduled');

		// A reload: the SAME participant id (the edge headers mint it, never the
		// socket), a brand new connection, well inside the window, which cancels it.
		const reloaded = await connectCounted('alice');
		timers.shift()!();
		expect(live().lobby.seats(constructedRoomId, tableId).map((s) => s.memberId)).toContain(memberId);
		expect(live().lines.filter((l) => l.evt === 'seat-released-disconnected')).toEqual([]);
		reloaded.socket.disconnect();
	});

	// CI's table-door-walk, 2026-11-22: a reload at 16:28:20 and another at 16:28:50 — the first
	// reload's window ran out 48 ms into the second one and took the pod seat, so no Enter game.
	it('a reconnect cancels its window: an earlier reload’s timer never releases the seat mid a later reload', async () => {
		await harness?.close();
		const timers: Array<() => void> = [];
		harness = await boot({ schedule: (fn) => timers.push(fn) });
		const { tableId, memberId } = await seatedAt('alice');

		const first = await connectCounted('alice');
		first.socket.disconnect();
		await waitUntil(() => timers.length === 1, 'the first reload’s window');
		const second = await connectCounted('alice');
		second.socket.disconnect();
		await waitUntil(() => timers.length === 2, 'the second reload’s window');

		// The first window runs out while the second reload is still in flight.
		timers.shift()!();
		expect(live().lobby.seats(constructedRoomId, tableId).map((s) => s.memberId)).toContain(memberId);
		expect(live().lines.filter((l) => l.evt === 'seat-released-disconnected')).toEqual([]);
		// The second window is the one that counts.
		timers.shift()!();
		expect(live().lobby.seats(constructedRoomId, tableId).map((s) => s.memberId)).not.toContain(memberId);
	});

	// The e2e run of 2026-11-05: an earlier page's window ran out 4 ms after a room was made and sat
	// in over HTTP, before the new page's socket was up, and took that seat with it.
	it('keeps a seat taken inside the window, before any new connection — only what was held as the last one went is released', async () => {
		await harness?.close();
		const timers: Array<() => void> = [];
		harness = await boot({ schedule: (fn) => timers.push(fn) });

		const alice = await connectCounted('alice');
		alice.socket.disconnect();
		await waitUntil(() => timers.length > 0, 'the release timer to be scheduled');
		const { tableId, memberId } = await seatedAt('alice');

		timers.shift()!();
		expect(live().lobby.seats(constructedRoomId, tableId).map((s) => s.memberId)).toContain(memberId);
		expect(live().lines.filter((l) => l.evt === 'seat-released-disconnected')).toEqual([]);
	});

	it('never releases a seat while its table has a live match', async () => {
		await harness?.close();
		const timers: Array<() => void> = [];
		harness = await boot({ schedule: (fn) => timers.push(fn) });
		const { tableId, memberId } = await seatedAt('alice');
		expect(live().lobby.setTableMatch(constructedRoomId, tableId, 'm-live')).toBe(true);

		const alice = await connectCounted('alice');
		alice.socket.disconnect();
		await waitUntil(() => timers.length > 0, 'the release timer to be scheduled');
		timers.shift()!();
		expect(live().lobby.seats(constructedRoomId, tableId).map((s) => s.memberId)).toContain(memberId);
	});

	it('a second tab’s own connection keeps the window from ever starting', async () => {
		await harness?.close();
		const timers: Array<() => void> = [];
		harness = await boot({ schedule: (fn) => timers.push(fn) });
		await seatedAt('alice');

		const first = await connectCounted('alice');
		const second = await connectCounted('alice');
		first.socket.disconnect();
		// Still one tab open: nothing scheduled.
		await new Promise((r) => setTimeout(r, 20));
		expect(timers).toHaveLength(0);
		second.socket.disconnect();
		await waitUntil(() => timers.length > 0, 'the release timer to be scheduled once the LAST tab is gone');
	});
});

/** Nine drafters split into two pods (5 + 4) and dealt, with `settings`: the room, its people, and one drafter of each pod. */
function ninePods(settings: Partial<RoomSettings> = {}): { id: string; people: { id: string; name: string; userId: null }[]; one: number; two: number } {
	const { lobby, rooms } = live();
	const people = Array.from({ length: 9 }, (_, i) => ({ id: identityFromHeaders(edgeHeaders(`pod-m${i}`), 'unused'), name: `m${i}`, userId: null }));
	const made = lobby.create(people[0]!, { name: 'pods', gameType: 'draft', clientMode: 'builtin' });
	if (!made.ok) throw new Error(made.reason);
	const id = made.room.id;
	for (const m of people.slice(1)) expect(lobby.join(id, m).ok).toBe(true);
	for (const m of people) expect(lobby.sitSeat(id, m.id).ok).toBe(true);
	lobby.get(id)!.game!.pod!.seats.forEach((s, seat) => {
		if (s === null) expect(lobby.aiSeat(id, people[0]!.id, seat, true).ok).toBe(true);
	});
	expect(lobby.setSettings(id, people[0]!.id, settings).ok).toBe(true);
	lobby.setPodPlan(id, people[0]!.id, lobby.get(id)!.game!.pod!.plan!, { ok: true, cards: 1 });
	for (const m of people) expect(lobby.setReady(id, m.id, true)).toBe(true);
	const split = lobby.splitPod(id, people[0]!.id);
	if (!split.ok) throw new Error(split.reason);
	const pods = split.room.game!.pod!.pods!;
	expect(pods.map((p) => p.length)).toEqual([5, 4]);
	expect(lobby.startDraft(id, people[0]!.id).ok).toBe(true);
	rooms.setPodLookup((draftId) => lobby.podDraft(draftId));
	// Who drafts in which pod is the split's draw: one drafter from each.
	return { id, people, one: people.findIndex((m) => m.id === pods[0]![0]), two: people.findIndex((m) => m.id === pods[1]![0]) };
}

describe('a room of several pods', () => {
	it('the room’s pick timer runs in every pod, the second one’s too', async () => {
		const { id, one, two } = ninePods({ pickTimer: { on: true, speed: 4 } });
		for (const [n, k] of [[one, 0], [two, 1]] as const) {
			const peer = await connect(live().port, edgeHeaders(`pod-m${n}`));
			await joinAndSettle(peer, id);
			const view = lastView(peer);
			expect(view?.draftId).toBe(k === 0 ? id : `${id}~1`);
			if (view?.viewer.kind !== 'seat') throw new Error(`pod ${k + 1}: seated`);
			expect(view.viewer.timer?.totalMs, `pod ${k + 1}: the pick is timed`).toBe(pickTimeMs(15, 4));
		}
	});

	/**
	 * The seat a leaver held is read off the pod that DEALT it (`Lobby.dealtSeats`), never off the draft
	 * table's live occupant: their page closing vacates that seat, and a `goneSeats` that looked there
	 * lost them 5 s later, cleared the rope and stranded their pack for the rest of their pod for good
	 * (the 9p-leavers hang, run 46133314972). One pod's leaver is also nothing to the other pod's seats.
	 */
	it('a drafter who leaves the second pod has their seat picked from then on, their page gone and the first pod untouched', async () => {
		const { id, people, one, two } = ninePods();
		const second = `${id}~1`;
		const pod = (k: 0 | 1): DraftRoom => live().rooms.find(k === 0 ? id : second)!;
		const poolOf = (k: 0 | 1, s: number): number => roomsMod.stateOf(pod(k)).pools[s]?.length ?? 0;
		// The whole second pod drafts, as the field does; one drafter stays in the first, and never picks.
		const inPod = live().lobby.get(id)!.game!.pod!.pods![1]!;
		const stays = await connect(live().port, edgeHeaders(`pod-m${one}`));
		await joinAndSettle(stays, id);
		const peers = new Map<string, Awaited<ReturnType<typeof connect>>>();
		for (const who of inPod) {
			const n = people.findIndex((m) => m.id === who);
			const peer = await connect(live().port, edgeHeaders(`pod-m${n}`));
			await joinAndSettle(peer, id);
			peers.set(who, peer);
		}
		const leaver = people[two]!.id;
		const seat = seatOf(pod(1).seats, leaver)!;
		const staysSeat = seatOf(pod(0).seats, people[one]!.id)!;

		// Their own word, then their page closes: the seat is vacated and held, and the bot has it anyway.
		expect(live().lobby.leave(id, leaver).ok).toBe(true);
		peers.get(leaver)!.socket.disconnect();
		await waitUntil(() => roomsMod.stateOf(pod(1)).table.seats[seat]?.occupant === null, 'the vacated seat');

		// The pod drafts five more picks each, past the 5 s disconnect grace: every pack reaching the
		// seat they left is picked for it, so nobody in the pod ever waits on it.
		const rest = inPod.filter((who) => who !== leaver);
		for (let pick = 1; pick <= 5; pick++) {
			for (const who of rest) {
				const at = seatOf(pod(1).seats, who)!;
				await waitUntil(() => packOf(roomsMod.stateOf(pod(1)), at).length > 0 && poolOf(1, at) === pick - 1, `${who}'s pack ${pick}`, 15_000);
				peers.get(who)!.send(pickCard(id, packOf(roomsMod.stateOf(pod(1)), at)[0]!.cardId));
				await waitUntil(() => poolOf(1, at) === pick, `${who}'s pick ${pick}`, 15_000);
			}
			await waitUntil(() => poolOf(1, seat) >= pick, `the bot's pick ${pick} for the seat they left`, 15_000);
		}
		expect(lines().some((l) => l.evt === 'pick-timeout' && l.draftId === second && l.seat === seat)).toBe(true);
		expect(lines().some((l) => l.evt === 'drafter-out' && l.draftId === second && l.memberId === leaver)).toBe(true);

		// The first pod never heard of them: nobody's pick is taken there, and its own drafter still owes one.
		expect(lines().some((l) => l.evt === 'pick-timeout' && l.draftId === id)).toBe(false);
		expect(poolOf(0, staysSeat)).toBe(0);
	});

	it('a drafter in the second pod names the room’s id and is seated, and picks, in their own pod’s draft', async () => {
		const { rooms } = live();
		const { id, people, one, two } = ninePods();

		const first = await connect(live().port, edgeHeaders(`pod-m${one}`));
		const last = await connect(live().port, edgeHeaders(`pod-m${two}`));
		await joinAndSettle(first, id);
		await joinAndSettle(last, id);
		expect(lastView(first)?.draftId).toBe(id);
		const view = lastView(last);
		expect(view?.draftId).toBe(`${id}~1`);
		expect(view?.viewer.kind).toBe('seat');
		if (view?.viewer.kind !== 'seat') return;

		const taken = view.viewer.pack[0]!;
		last.send(pickCard(id, taken.cardId));
		await waitUntil(() => (lastView(last)?.seq ?? 0) > view.seq, 'the pod-2 pick to land');
		expect(errors(last)).toEqual([]);
		expect(roomsMod.stateOf(rooms.find(`${id}~1`)!).pools[seatOf(rooms.find(`${id}~1`)!.seats, people[two]!.id)!]!.map((c) => c.cardId)).toContain(taken.cardId);
	});
});

/*
 * One live tab per player per room (`./session.ts`) on the pod's own socket: a drafter's join from a
 * tab that does not hold the room is refused (`session-elsewhere`) and deals that tab nothing, and a
 * take retires the old tab's pod socket with the rest of it.
 */
describe('the pod socket under one live tab per player', () => {
	const TAB_A = 'tab-aaaaaaaa';
	const TAB_B = 'tab-bbbbbbbb';
	const aliceId = () => identityFromHeaders(edgeHeaders('alice') as unknown as Parameters<typeof identityFromHeaders>[0], 'unused');

	/** A started draft whose one human drafter is alice, the account the sockets connect as. */
	async function alicesDraft(): Promise<string> {
		await harness?.close();
		harness = await boot({ sessions: true });
		const lobby = live().lobby;
		const alice = { id: aliceId(), name: 'user-alice', userId: 'uid-alice' };
		const made = lobby.create(alice, { name: 'pod-session', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error(made.reason);
		const id = made.room.id;
		for (let seat = 1; seat < 8; seat++) expect(lobby.aiSeat(id, alice.id, seat, true).ok).toBe(true);
		expect(lobby.setPodPlan(id, alice.id, lobby.get(id)!.game!.pod!.plan!, { ok: true, cards: 1 }).ok).toBe(true);
		expect(lobby.setReady(id, alice.id, true)).toBe(true);
		expect(lobby.startDraft(id, alice.id).ok).toBe(true);
		return id;
	}

	async function joinFrom(peer: Peer, draftId: string, tabId: string): Promise<void> {
		const before = peer.received.length;
		peer.send(joinDraft(draftId, tabId));
		await waitUntil(() => peer.received.length > before, `${peer.id}'s answer`);
	}

	it('a second tab’s join is refused while the first plays, and is dealt nothing', async () => {
		const id = await alicesDraft();
		const first = await connect(live().port, edgeHeaders('alice'));
		await joinFrom(first, id, TAB_A);
		expect(lastView(first)?.viewer.kind).toBe('seat');
		const second = await connect(live().port, edgeHeaders('alice'));
		await joinFrom(second, id, TAB_B);
		expect(errors(second)).toEqual([expect.objectContaining({ code: 'session-elsewhere' })]);
		expect(lastView(second)).toBeNull();
		expect(first.socket.connected).toBe(true);
	});

	it('a take retires the old tab’s pod socket, and the new tab drafts', async () => {
		const id = await alicesDraft();
		const first = await connect(live().port, edgeHeaders('alice'));
		await joinFrom(first, id, TAB_A);
		const screen = await connect(live().port, edgeHeaders('alice'));
		expect(await screen.socket.emitWithAck('session:claim', { room: id, tabId: TAB_B })).toEqual({ room: id, status: 'held' });
		expect(await screen.socket.emitWithAck('session:claim', { room: id, tabId: TAB_B, take: true })).toEqual({ room: id, status: 'granted' });
		await waitUntil(() => !first.socket.connected, 'the old tab’s pod socket to be retired');
		const second = await connect(live().port, edgeHeaders('alice'));
		await joinFrom(second, id, TAB_B);
		expect(errors(second)).toEqual([]);
		expect(lastView(second)?.viewer.kind).toBe('seat');
	});

	it('the same tab rejoining drafts at once', async () => {
		const id = await alicesDraft();
		const first = await connect(live().port, edgeHeaders('alice'));
		await joinFrom(first, id, TAB_A);
		const again = await connect(live().port, edgeHeaders('alice'));
		await joinFrom(again, id, TAB_A);
		expect(errors(again)).toEqual([]);
		expect(lastView(again)?.viewer.kind).toBe('seat');
	});
});

/*
 * `presence` is shared with `draftRooms.ts` (a draft pod's seat-hold runs on
 * the SAME instance, keyed by `draftPresenceKey`), so this module's OWN
 * `offline`/`online`/`left` listener — the lobby's
 * seat-release — must ignore a draft key outright. Without that guard, a
 * pod's own disconnect would reach `lobby.releaseAbandonedSeats` with a
 * composite `roomId\0participantId` string standing in for a participant
 * id, which is nonsense on its face and exactly the kind of cross-talk one
 * shared tracker risks.
 */
describe('the shared tracker: the lobby listener ignores a draft key', () => {
	it('never calls releaseAbandonedSeats for a draft-shaped key’s own offline/left cycle', async () => {
		const tracker = live().presence;
		const released = vi.spyOn(live().lobby, 'releaseAbandonedSeats');
		// A room id this lobby never made — `deps.rooms.find` answers
		// undefined, so this key's grace is 0 and its `left` fires almost at
		// once, real-timer side (0 !== seatReleaseMs).
		const draftKey = 'no-such-pod\u0000fk:ghostparticipant000';
		let leftFired = false;
		const unsubscribe = tracker.on((event) => {
			if (event.type === 'left' && event.key === draftKey) leftFired = true;
		});
		try {
			tracker.connect(draftKey, 'synthetic-conn');
			tracker.disconnect('synthetic-conn');
			await vi.waitFor(() => expect(leftFired).toBe(true));
			expect(released).not.toHaveBeenCalled();
		} finally {
			unsubscribe();
		}
	});
});

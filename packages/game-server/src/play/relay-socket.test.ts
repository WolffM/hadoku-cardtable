/**
 * The relay's socket path, end to end: a real express app and socket.io
 * server on an ephemeral loopback port, real `socket.io-client` peers with
 * edge headers — the same harness shape `play/socket.test.ts` uses for the
 * play socket, because this reuses that socket's own gate.
 */

import { createServer, type Server as HttpServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';
import type { Socket as ClientSocket } from 'socket.io-client';

import { edgeHeaders, TEST_EDGE_SECRET } from '../edge-headers.testing.ts';
import { waitUntil } from '../wait-until.testing.ts';
import { identityFromHeaders } from '../room/identity.ts';
import * as socketMod from './relay-socket.ts';
import * as sessionMod from './runtimes/relay.ts';
import { createRelayMatchRegistry } from './runtimes/relay-match.ts';
import { closeListened, listenApp, testSocket } from '../listen.testing.ts';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
});

function participantOf(user: string): string {
	return identityFromHeaders(edgeHeaders(user) as unknown as Record<string, string>, 'unused');
}

/* ── Harness ─────────────────────────────────────────────────────────── */

interface Harness {
	port: number;
	handle: import('./relay-socket.ts').RelayHandle;
	logs: Record<string, unknown>[];
	ended: { matchId: string; outcome: unknown }[];
	close: () => Promise<void>;
}

let harness: Harness | null = null;

afterEach(async () => {
	await closeListened();
	if (harness !== null) await harness.close();
	harness = null;
});

interface Roster {
	seatCount: number;
	seats: Record<number, string>; // seat -> username
	watchers: string[];
	/** Spies for the lifecycle-owner hooks: optional, read fresh by `rosterOf` every call. */
	onSeatConnected?(seat: number): void;
	onSeatDisconnected?(seat: number): void;
}

function rosterOf(roster: Roster): import('./relay-socket.ts').RelayRoster {
	return {
		seatCount: roster.seatCount,
		roleOf: (participantId) => {
			for (const [seat, user] of Object.entries(roster.seats)) {
				if (participantOf(user) === participantId) return Number(seat);
			}
			if (roster.watchers.some((w) => participantOf(w) === participantId)) return null;
			return undefined;
		},
		// This file's own `matchOf` no longer builds the session itself, so a fixture roster —
		// this one plays the lifecycle owner's part — has to build it on `attach`, exactly as
		// `relay-socket.ts`'s own header now describes.
		attach: (sink, onEnded) => new sessionMod.RelaySession(roster.seatCount, sink, onEnded),
		seatConnected: roster.onSeatConnected,
		seatDisconnected: roster.onSeatDisconnected,
	};
}

async function boot(rosters: Record<string, Roster>, options: Parameters<typeof bootWith>[1] = {}): Promise<Harness> {
	return bootWith((matchId) => {
		const r = rosters[matchId];
		return r === undefined ? undefined : rosterOf(r);
	}, options);
}

async function bootWith(
	rosterFor: (matchId: string) => import('./relay-socket.ts').RelayRoster | undefined,
	options: {
		joinRateLimit?: { capacity: number; refillAmount: number; refillIntervalMs: number } | null;
		gate?: Parameters<typeof socketMod.attachRelay>[1]['gate'];
		admits?: Parameters<typeof socketMod.attachRelay>[1]['admits'];
		messageRateLimit?: { capacity: number; refillAmount: number; refillIntervalMs: number } | null;
	} = {},
): Promise<Harness> {
	const logs: Record<string, unknown>[] = [];
	const ended: { matchId: string; outcome: unknown }[] = [];
	const http: HttpServer = createServer();
	const io = new SocketIOServer(http, { serveClient: false });
	const handle = socketMod.attachRelay(io, {
		minTier: 'friend',
		rosterOf: rosterFor,
		admits: options.admits ?? (() => true),
		onEnded: (matchId, outcome) => ended.push({ matchId, outcome }),
		log: (e) => logs.push(e),
		joinRateLimit: options.joinRateLimit,
		...(options.messageRateLimit === undefined ? {} : { messageRateLimit: options.messageRateLimit }),
		...(options.gate === undefined ? {} : { gate: options.gate }),
	});
	harness = {
		port: (await listenApp(http)).port,
		handle,
		logs,
		ended,
		close: async () => {
			handle.close();
			io.close();
			await new Promise<void>((done) => http.close(() => done()));
		},
	};
	return harness;
}

interface Peer {
	socket: ClientSocket;
	messages: unknown[];
	/** Every `relay:role` this socket was sent. */
	roles: unknown[];
	join: (matchId: string, tabId?: string) => Promise<{ ok: boolean; seat?: number | null; error?: string }>;
	send: (msg: unknown) => void;
}

function connect(port: number, headers: Record<string, string>): Promise<Peer> {
	return new Promise((done, fail) => {
		const socket = testSocket(port, { transports: ['polling'], headers });
		const peer: Peer = {
			socket,
			messages: [],
			roles: [],
			join: async (matchId, tabId) => (await socket.timeout(3000).emitWithAck('relay:join', tabId === undefined ? { matchId } : { matchId, tabId })) as { ok: boolean; seat?: number | null; error?: string },
			send: (msg) => socket.emit('relay:message', msg),
		};
		socket.on('relay:message', (payload: unknown) => peer.messages.push(payload));
		socket.on('relay:role', (payload: unknown) => peer.roles.push(payload));
		socket.on('connect', () => done(peer));
		socket.on('connect_error', (err) => fail(err));
	});
}

/* ── Tests ───────────────────────────────────────────────────────────── */

describe('relay:join', () => {
	it('refuses a caller below the floor, the same as the play socket', async () => {
		const h = await boot({});
		await expect(connect(h.port, {})).rejects.toBeDefined();
	});

	it("the default gate (deps.gate omitted) never opens via an app-specific insecure-hatch env var — generic, not game-server's own CARDTABLE config (bm1-BS, §G.3): with no real secret at all, a headerless caller stays refused even with CARDTABLE's own hatch var set", async () => {
		delete process.env.EDGE_AUTH_SECRET; // no real secret: the one condition under which any hatch could ever open
		process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH = '1';
		process.env.BOMBERMAN_INSECURE_NO_EDGE_AUTH = '1';
		try {
			const h = await boot({});
			await expect(connect(h.port, {})).rejects.toBeDefined();
		} finally {
			process.env.EDGE_AUTH_SECRET = TEST_EDGE_SECRET;
			delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
			delete process.env.BOMBERMAN_INSECURE_NO_EDGE_AUTH;
		}
	});

	it("installs a game's own gate in place of cardtable's, at the floor it is given", async () => {
		const asked: { minTier: string; surface: string }[] = [];
		const h = await boot(
			{},
			{
				gate: {
					gateSocketIo: (io, opts) => {
						asked.push(opts);
						io.use((_socket, next) => next());
					},
				},
			},
		);
		// No edge headers at all: cardtable's gate refuses this caller (above); the game's admits it.
		const peer = await connect(h.port, {});
		expect(peer.socket.connected).toBe(true);
		expect(asked).toEqual([{ minTier: 'friend', surface: 'play-socket' }]);
	});

	it('refuses a matchId nothing is running', async () => {
		const h = await boot({});
		const peer = await connect(h.port, edgeHeaders('alice'));
		const ack = await peer.join('unknown-match');
		expect(ack).toEqual({ ok: false, error: 'unknown-match' });
	});

	it('refuses a participant the match does not recognise', async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [] } });
		const peer = await connect(h.port, edgeHeaders('carol'));
		const ack = await peer.join('m1');
		expect(ack).toEqual({ ok: false, error: 'not-joined' });
	});

	it("refuses seat and watcher alike when the room does not admit them (a friends-only room below friend), and asks with the edge's own tier", async () => {
		const asked: { matchId: string; participantId: string; tier: string }[] = [];
		const admits = (matchId: string, participantId: string, tier: string): boolean => {
			asked.push({ matchId, participantId, tier });
			return tier !== 'member';
		};
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: ['carol'] } }, { admits });
		expect(await (await connect(h.port, edgeHeaders('alice', 'member'))).join('m1')).toEqual({ ok: false, error: 'not-joined' });
		expect(await (await connect(h.port, edgeHeaders('carol', 'member'))).join('m1')).toEqual({ ok: false, error: 'not-joined' });
		expect(await (await connect(h.port, edgeHeaders('bob'))).join('m1')).toEqual({ ok: true, seat: 1 });
		expect(asked.map((a) => a.tier)).toEqual(['member', 'member', 'friend']);
		expect(asked[2]).toMatchObject({ matchId: 'm1', participantId: participantOf('bob') });
	});

	it('answers a seat with its own seat number, and a watcher with null', async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: ['carol'] } });
		const aliceAck = await (await connect(h.port, edgeHeaders('alice'))).join('m1');
		expect(aliceAck).toEqual({ ok: true, seat: 0 });
		const carolAck = await (await connect(h.port, edgeHeaders('carol'))).join('m1');
		expect(carolAck).toEqual({ ok: true, seat: null });
	});
});

describe('relay:message', () => {
	async function seated(h: Harness): Promise<{ alice: Peer; bob: Peer; carol: Peer }> {
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		const carol = await connect(h.port, edgeHeaders('carol'));
		await alice.join('m1');
		await bob.join('m1');
		await carol.join('m1');
		return { alice, bob, carol };
	}

	it("relays a seat's message to the other seat and to the watcher, never back to the sender", async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: ['carol'] } });
		const { alice, bob, carol } = await seated(h);
		alice.send({ hi: 1 });
		await waitUntil(() => bob.messages.length === 1 && carol.messages.length === 1, 'bob and carol to hear alice', 2_000);
		expect(bob.messages).toEqual([{ hi: 1 }]);
		expect(carol.messages).toEqual([{ hi: 1 }]);
		expect(alice.messages).toEqual([]);
	});

	it('keeps one sender in order: three quick messages arrive at the other seat in order, each exactly once', async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [] } });
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.join('m1');
		await bob.join('m1');
		alice.send(1);
		alice.send(2);
		alice.send(3);
		await waitUntil(() => bob.messages.length === 3, 'bob to hear all three', 2_000);
		expect(bob.messages).toEqual([1, 2, 3]);
	});

	it("drops a seat's messages past its rate limit, logs the refusal once per burst, and never touches the other seat's budget", async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [] } }, { messageRateLimit: { capacity: 3, refillAmount: 1, refillIntervalMs: 60_000 } });
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.join('m1');
		await bob.join('m1');
		for (let i = 0; i < 5; i += 1) alice.send({ n: i });
		bob.send({ from: 'bob' });
		await waitUntil(() => alice.messages.length === 1, 'bob reaches alice', 2_000);
		await waitUntil(() => bob.messages.length === 3, "alice's first three reach bob", 2_000);
		expect(bob.messages).toEqual([{ n: 0 }, { n: 1 }, { n: 2 }]);
		expect(h.logs.filter((e) => e.evt === 'relay-send-refused' && e.reason === 'rate-limited')).toHaveLength(1);
	});

	it("a watcher's send is refused: nothing is relayed, and the match keeps running", async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: ['carol'] } });
		const { alice, bob, carol } = await seated(h);
		carol.send({ sneaky: true });
		await waitUntil(() => h.logs.some((l) => l.evt === 'relay-send-refused'), 'the refusal to be logged', 2_000);
		expect(alice.messages).toEqual([]);
		expect(bob.messages).toEqual([]);
	});

	it("a seat's rejoin resumes delivery: a new connection for the same seat keeps receiving", async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [] } });
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.join('m1');
		await bob.join('m1');
		bob.socket.disconnect();
		await waitUntil(() => h.logs.some((l) => l.evt === 'relay-disconnected' && l.seat === 1), 'the old connection to be cleared', 2_000);
		const bobAgain = await connect(h.port, edgeHeaders('bob'));
		await bobAgain.join('m1');
		alice.send('after rejoin');
		await waitUntil(() => bobAgain.messages.length === 1, 'the rejoined bob to hear it', 2_000);
		expect(bobAgain.messages).toEqual(['after rejoin']);
	});

	it('a socket that joined as a watcher and joins again once the room seats it plays that seat: its sends are heard, it hears each message once, and its close holds the seat', async () => {
		const disconnected: number[] = [];
		const roster: Roster = { seatCount: 2, seats: { 0: 'alice' }, watchers: ['bob'], onSeatDisconnected: (s) => disconnected.push(s) };
		const h = await boot({ m1: roster });
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.join('m1');
		expect(await bob.join('m1')).toEqual({ ok: true, seat: null });
		roster.seats[1] = 'bob';
		roster.watchers = [];
		expect(await bob.join('m1')).toEqual({ ok: true, seat: 1 });
		bob.send('from bob');
		alice.send('one');
		alice.send('two');
		await waitUntil(() => alice.messages.length === 1 && bob.messages.includes('two'), 'each to hear the other', 2_000);
		expect(alice.messages).toEqual(['from bob']);
		expect(bob.messages, 'a seat no longer hears the match a second time as a watcher').toEqual(['one', 'two']);
		bob.socket.disconnect();
		await waitUntil(() => disconnected.length === 1, "the seat's driver to be told gone", 2_000);
		expect(disconnected).toEqual([1]);
	});

	it("the match's end is recorded: the leader's own { t: 'over', winners } ends it for everyone", async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [] } });
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		await alice.join('m1');
		await bob.join('m1');
		alice.send({ t: 'over', winners: [0] });
		await waitUntil(() => h.ended.length === 1, 'the end to be recorded', 2_000);
		expect(h.ended[0]).toEqual({ matchId: 'm1', outcome: { winners: [0] } });
		expect(h.handle.sessionOf('m1')).toBeUndefined();
	});

	it("the end reaches every screen as relay:ended — the sender of over and the watcher too — so the room can show it", async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: ['carol'] } });
		const { alice, bob, carol } = await seated(h);
		const heard = (p: Peer): unknown[] => {
			const got: unknown[] = [];
			p.socket.on('relay:ended', (w: unknown) => got.push(w));
			return got;
		};
		const [a, b, c] = [heard(alice), heard(bob), heard(carol)];
		alice.send({ t: 'over', winners: [1] });
		await waitUntil(() => a.length === 1 && b.length === 1 && c.length === 1, 'every screen to hear the end', 2_000);
		expect([a, b, c]).toEqual([[{ winners: [1] }], [{ winners: [1] }], [{ winners: [1] }]]);
		expect(h.logs).toContainEqual({ evt: 'relay-ended', matchId: 'm1', winners: [1] });
	});

	it("a rematch in the same room: every screen joins the room's next match with the same relay:join, its messages are delivered and its over recorded", async () => {
		const reg = createRelayMatchRegistry();
		const roomSeats = [participantOf('alice'), participantOf('bob')];
		reg.register('m1', 2, { log: () => {}, roomSeatOf: (p) => (roomSeats.includes(p) ? roomSeats.indexOf(p) : null), leaderSeat: () => 0 });
		const h = await bootWith((matchId) => reg.get(matchId));
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		const carol = await connect(h.port, edgeHeaders('carol'));
		for (const p of [alice, bob, carol]) await p.join('m1');
		alice.send({ t: 'over', winners: [0] });
		await waitUntil(() => h.ended.length === 1, 'the first match to end', 2_000);

		// Until it rejoins, a screen speaks for nothing, even once the room's next match is live:
		// bob's send goes nowhere after alice is already in the second match.
		expect(await alice.join('m1')).toEqual({ ok: true, seat: 0, ended: { winners: [0] } });
		bob.send('into the void');
		expect(await bob.join('m1')).toEqual({ ok: true, seat: 1, ended: { winners: [0] } });
		alice.send('second match');
		bob.send('bob in the second match');
		await waitUntil(() => bob.messages.includes('second match'), 'bob to hear the second match', 2_000);
		await waitUntil(() => alice.messages.includes('bob in the second match'), 'alice to hear bob in the second match', 2_000);
		expect(alice.messages).not.toContain('into the void');
		// Carol has not rejoined: the second match's message does not reach her.
		expect(carol.messages).not.toContain('second match');

		alice.send({ t: 'over', winners: [1] });
		await waitUntil(() => h.ended.length === 2, 'the second match to end', 2_000);
		expect(h.ended[1]).toEqual({ matchId: 'm1', outcome: { winners: [1] } });
	});

	it('a match is under way from its first message until its over, and the next one is not until it speaks (a room’s LIVE settings lock on this)', async () => {
		const reg = createRelayMatchRegistry();
		const roomSeats = [participantOf('alice'), participantOf('bob')];
		reg.register('m1', 2, { log: () => {}, roomSeatOf: (p) => (roomSeats.includes(p) ? roomSeats.indexOf(p) : null), leaderSeat: () => 0 });
		const h = await bootWith((matchId) => reg.get(matchId));
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		expect(reg.get('m1')!.underWay).toBe(false);
		await alice.join('m1');
		await bob.join('m1');
		// Joined but silent: the lobby before a round, not a round.
		expect(reg.get('m1')!.underWay).toBe(false);
		alice.send({ t: 'start' });
		await waitUntil(() => bob.messages.length === 1, 'bob to hear the start', 2_000);
		expect(reg.get('m1')!.underWay).toBe(true);
		alice.send({ t: 'over', winners: [0] });
		await waitUntil(() => h.ended.length === 1, 'the match to end', 2_000);
		expect(reg.get('m1')!.underWay).toBe(false);
	});

	it("the result on reload: a screen that joins after the end is answered with it, until the room's next match is under way", async () => {
		const reg = createRelayMatchRegistry();
		const roomSeats = [participantOf('alice'), participantOf('bob')];
		reg.register('m1', 2, { log: () => {}, roomSeatOf: (p) => (roomSeats.includes(p) ? roomSeats.indexOf(p) : null), leaderSeat: () => 0 });
		const h = await bootWith((matchId) => reg.get(matchId));
		const alice = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		// A room's first match has no result to tell.
		expect(await alice.join('m1')).toEqual({ ok: true, seat: 0 });
		await bob.join('m1');
		alice.send({ t: 'over', winners: [1] });
		await waitUntil(() => h.ended.length === 1, 'the match to end', 2_000);

		const carol = await connect(h.port, edgeHeaders('carol'));
		expect(await carol.join('m1')).toEqual({ ok: true, seat: null, ended: { winners: [1] } });

		// The next match is under way from its first message: a later screen is told nothing.
		await alice.join('m1');
		await bob.join('m1');
		alice.send({ t: 'start' });
		await waitUntil(() => bob.messages.length === 1, 'bob to hear the start', 2_000);
		const dave = await connect(h.port, edgeHeaders('dave'));
		expect(await dave.join('m1')).toEqual({ ok: true, seat: null });
	});

	it('answers 429 once a caller has spent their joins, and only for that caller', async () => {
		const h = await boot(
			{ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [] } },
			{ joinRateLimit: { capacity: 1, refillAmount: 1, refillIntervalMs: 60_000 } },
		);
		const alice = await connect(h.port, edgeHeaders('alice'));
		expect(await alice.join('m1')).toEqual({ ok: true, seat: 0 });
		expect(await alice.join('m1')).toEqual({ ok: false, error: 'rate-limited' });
		const bob = await connect(h.port, edgeHeaders('bob'));
		expect(await bob.join('m1')).toEqual({ ok: true, seat: 1 });
	});
});

describe('one tab drives a seat', () => {
	const TAB_A = 'tab-aaaaaaaa';
	const TAB_B = 'tab-bbbbbbbb';

	async function aliceTaken(): Promise<{ h: Harness; first: Peer; second: Peer; bob: Peer; disconnected: number[] }> {
		const disconnected: number[] = [];
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [], onSeatDisconnected: (s) => disconnected.push(s) } });
		const first = await connect(h.port, edgeHeaders('alice'));
		const bob = await connect(h.port, edgeHeaders('bob'));
		expect(await first.join('m1', TAB_A)).toEqual({ ok: true, seat: 0 });
		await bob.join('m1');
		const second = await connect(h.port, edgeHeaders('alice'));
		expect(await second.join('m1', TAB_B)).toEqual({ ok: true, seat: 0 });
		return { h, first, second, bob, disconnected };
	}

	it('a second tab takes the seat: the first is told elsewhere and closed, only the second is heard, and the seat is never marked gone', async () => {
		const { first, second, bob, disconnected } = await aliceTaken();
		await waitUntil(() => first.roles.length === 1, 'the first tab to be told', 2_000);
		expect(first.roles).toEqual([{ matchId: 'm1', role: 'elsewhere' }]);
		await waitUntil(() => !first.socket.connected, 'the first tab to be closed', 2_000);
		first.send('from the old tab');
		second.send('from the new tab');
		await waitUntil(() => bob.messages.includes('from the new tab'), 'bob to hear the new tab', 2_000);
		expect(bob.messages).toEqual(['from the new tab']);
		expect(second.roles).toEqual([]);
		expect(disconnected).toEqual([]);
	});

	it('a join with no tab id takes the seat the same way', async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [] } });
		const first = await connect(h.port, edgeHeaders('alice'));
		await first.join('m1');
		const second = await connect(h.port, edgeHeaders('alice'));
		await second.join('m1');
		await waitUntil(() => first.roles.length === 1 && !first.socket.connected, 'the first socket to be told and closed', 2_000);
		expect(first.roles).toEqual([{ matchId: 'm1', role: 'elsewhere' }]);
	});

	it('the same tab coming back takes the seat and nobody is told anything', async () => {
		const { h, second, bob, disconnected } = await aliceTaken();
		const back = await connect(h.port, edgeHeaders('alice'));
		expect(await back.join('m1', TAB_B)).toEqual({ ok: true, seat: 0 });
		await waitUntil(() => !second.socket.connected, 'the old socket of the same tab to be closed', 2_000);
		back.send('back again');
		await waitUntil(() => bob.messages.includes('back again'), 'bob to hear the tab that came back', 2_000);
		expect(second.roles).toEqual([]);
		expect(back.roles).toEqual([]);
		expect(bob.roles).toEqual([]);
		expect(disconnected).toEqual([]);
	});
});

describe('roster lifecycle hooks', () => {
	it('tells the roster a seat connected on every join, and disconnected only when the socket driving it goes', async () => {
		const connected: number[] = [];
		const disconnected: number[] = [];
		const h = await boot({
			m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [], onSeatConnected: (s) => connected.push(s), onSeatDisconnected: (s) => disconnected.push(s) },
		});
		const alice1 = await connect(h.port, edgeHeaders('alice'));
		await alice1.join('m1');
		expect(connected).toEqual([0]);
		// A second tab on the SAME seat takes it: connected again (harmless — `MatchShell.seatConnected`
		// is idempotent), and the first tab's socket, closed for it, does not say the seat left.
		const alice2 = await connect(h.port, edgeHeaders('alice'));
		await alice2.join('m1');
		expect(connected).toEqual([0, 0]);
		await waitUntil(() => !alice1.socket.connected && h.logs.some((l) => l.evt === 'relay-disconnected' && l.seat === 0), 'the first tab to be closed', 2_000);
		expect(disconnected).toEqual([]);
		alice2.socket.disconnect();
		await waitUntil(() => disconnected.length === 1, "the seat's driver to be told gone", 2_000);
		expect(disconnected).toEqual([0]);
	});

	it("never tells the roster a watcher connected or disconnected", async () => {
		const connected: number[] = [];
		const disconnected: number[] = [];
		const h = await boot({
			m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: ['carol'], onSeatConnected: (s) => connected.push(s), onSeatDisconnected: (s) => disconnected.push(s) },
		});
		const carol = await connect(h.port, edgeHeaders('carol'));
		await carol.join('m1');
		carol.socket.disconnect();
		await waitUntil(() => h.logs.some((l) => l.evt === 'relay-disconnected' && l.seat === null), "carol's disconnect to be logged", 2_000);
		expect(connected).toEqual([]);
		expect(disconnected).toEqual([]);
	});
});

describe('RelaySession wiring', () => {
	it('close() ends every live match as every seat left', async () => {
		const h = await boot({ m1: { seatCount: 2, seats: { 0: 'alice', 1: 'bob' }, watchers: [] } });
		const alice = await connect(h.port, edgeHeaders('alice'));
		await alice.join('m1');
		const session = h.handle.sessionOf('m1');
		expect(session).toBeInstanceOf(sessionMod.RelaySession);
		h.handle.close();
		expect(session?.isEnded).toBe(true);
		expect(session?.result).toBeNull();
	});
});

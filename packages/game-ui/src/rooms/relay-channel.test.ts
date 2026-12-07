/**
 * `openRelayChannel` against a REAL socket.io server on an ephemeral loopback port, with real
 * `socket.io-client` connections (`socket.io` is this package's dev dependency).
 *
 * The fake server below echoes exactly `relay-socket.ts`'s own wire shape (`relay:join` with an
 * ack, `relay:message` relayed to every OTHER joined socket) rather than importing the real
 * module, so this file stays a thin, self-contained proof of `relay-channel.ts`'s OWN behaviour —
 * `relay-socket.test.ts` is where the real server's own semantics are proven.
 */

import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Server as SocketIOServer, type Socket as IoSocket } from 'socket.io';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SERVER_RESTARTING_EVENT } from '@hadoku/platform-wire/restarting';
import { TAB_ID_PATTERN } from '@wolffm/rooms-protocol';

import { connectionState } from '../components/connection-state.ts';
import { openRelayChannel } from './relay-channel.ts';

interface FakeRelay {
	url: string;
	/** What the next join is answered with as `ended`; undefined: nothing. */
	lastEnded: { winners: number[] | null } | undefined;
	/** The seat the next join is answered with: null, a watcher, unless a case seats the caller. */
	seat: number | null;
	/** How long a join's answer is held back. */
	ackDelayMs: number;
	joins: { matchId: string; tabId?: string }[];
	messages: { from: string; msg: unknown }[];
	/** Every connection the server has taken. */
	connections: number;
	/** A deploy, as a client sees one: the restart notice, then every connection closed under it. */
	restart(): void;
	/** A newer tab took the seat, as `relay-socket.ts` says it: `relay:role`, then every connection closed. */
	elsewhere(matchId: string): void;
	close(): Promise<void>;
}

/** Echoes `relay-socket.ts`'s own wire shape: `relay:join` acks `{ ok: true, seat }` (a watcher,
 *  null, unless a case sets `seat`), and `relay:message` relays to every
 *  OTHER joined socket, never back to the sender — same as `RelaySession.fromSeat`'s own rule. */
async function fakeRelayServer(): Promise<FakeRelay> {
	const http: HttpServer = createServer();
	const io = new SocketIOServer(http, { serveClient: false });
	const sockets = new Set<IoSocket>();
	const relay: FakeRelay = {
		url: '',
		lastEnded: undefined,
		seat: null,
		ackDelayMs: 0,
		joins: [],
		messages: [],
		connections: 0,
		restart: () => {
			for (const socket of sockets) {
				socket.emit(SERVER_RESTARTING_EVENT);
				socket.conn.close();
			}
		},
		elsewhere: (matchId) => {
			for (const socket of sockets) {
				socket.emit('relay:role', { matchId, role: 'elsewhere' });
				socket.disconnect(true);
			}
		},
		close: () => {
			io.close();
			return new Promise<void>((done) => http.close(() => done()));
		},
	};
	const { joins, messages } = relay;
	io.on('connection', (socket) => {
		relay.connections += 1;
		sockets.add(socket);
		socket.on('disconnect', () => sockets.delete(socket));
		socket.on('relay:join', (payload: unknown, ack?: (res: unknown) => void) => {
			joins.push(payload as { matchId: string; tabId?: string });
			const answer = relay.lastEnded === undefined ? { ok: true, seat: relay.seat } : { ok: true, seat: relay.seat, ended: relay.lastEnded };
			setTimeout(() => ack?.(answer), relay.ackDelayMs);
		});
		socket.on('relay:message', (msg: unknown) => {
			messages.push({ from: socket.id, msg });
			for (const other of sockets) if (other !== socket) other.emit('relay:message', msg);
			// The host's end, as `relay-socket.ts` sends it: to every socket, the sender's too.
			const over = msg as { t?: unknown; winners?: unknown };
			if (over.t === 'over') for (const any of sockets) any.emit('relay:ended', { winners: over.winners });
		});
	});
	await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
	relay.url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
	return relay;
}

const openChannels: { close(): void }[] = [];
afterEach(async () => {
	for (const c of openChannels.splice(0)) c.close();
});

const waitUntil = (p: () => boolean, label: string, timeout = 2_000) => vi.waitFor(() => expect(p(), label).toBe(true), { timeout, interval: 5 });

/** Every join names the room and this tab. */
const JOIN = { matchId: 'room-a', tabId: expect.stringMatching(TAB_ID_PATTERN) as unknown as string };

describe('openRelayChannel', () => {
	it('joins with { matchId, tabId } the moment the socket connects', async () => {
		const server = await fakeRelayServer();
		try {
			const channel = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(channel as unknown as { close(): void });
			await waitUntil(() => server.joins.length === 1, 'the join to arrive');
			expect(server.joins[0]).toEqual(JOIN);
		} finally {
			await server.close();
		}
	});

	it('joins again once the room seats a viewer its join answered as a watcher, and only then: the seat is the one it speaks for', async () => {
		const server = await fakeRelayServer();
		try {
			const bob = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(bob);
			bob.seated(null);
			await waitUntil(() => server.joins.length === 1, 'the first join');
			server.seat = 1;
			bob.seated(1);
			await waitUntil(() => server.joins.length === 2, 'the join as a seat');
			bob.seated(1);
			// Seated while a join is on its way, and answered as a watcher: that join is sent again, once.
			// Each answer carries a result, told after any join it sends, so a send after the second is
			// heard behind any third join on the same socket.
			server.seat = null;
			server.ackDelayMs = 200;
			server.lastEnded = { winners: [0] };
			const carol = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(carol);
			const answers: unknown[] = [];
			carol.onResult((w) => answers.push(w));
			await waitUntil(() => server.joins.length === 3, "carol's first join");
			carol.seated(0);
			await waitUntil(() => answers.length === 2, 'both of her joins answered', 3_000);
			carol.send('after');
			await waitUntil(() => server.messages.some((m) => m.msg === 'after'), 'her send');
			expect(server.joins).toEqual([JOIN, JOIN, JOIN, JOIN]);
		} finally {
			await server.close();
		}
	});

	it("send() relays over relay:message; two channels hear each other, never themselves", async () => {
		const server = await fakeRelayServer();
		try {
			const alice = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			const bob = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(alice as unknown as { close(): void }, bob as unknown as { close(): void });
			await waitUntil(() => server.joins.length === 2, 'both to join');

			const bobHeard: unknown[] = [];
			const aliceHeard: unknown[] = [];
			bob.on((msg) => bobHeard.push(msg));
			alice.on((msg) => aliceHeard.push(msg));

			alice.send({ hi: 1 });
			await waitUntil(() => bobHeard.length === 1, 'bob to hear alice');
			expect(bobHeard).toEqual([{ hi: 1 }]);
			expect(aliceHeard).toEqual([]);
		} finally {
			await server.close();
		}
	});

	it("onEnded() hears the host's relay:ended on every channel, the over's own sender included", async () => {
		const server = await fakeRelayServer();
		try {
			const alice = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			const bob = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(alice, bob);
			await waitUntil(() => server.joins.length === 2, 'both to join');
			const aliceEnded: unknown[] = [];
			const bobEnded: unknown[] = [];
			alice.onEnded((w) => aliceEnded.push(w));
			bob.onEnded((w) => bobEnded.push(w));
			alice.send({ t: 'over', winners: [1] });
			await waitUntil(() => aliceEnded.length === 1 && bobEnded.length === 1, 'both to hear the end');
			expect([aliceEnded, bobEnded]).toEqual([[[1]], [[1]]]);
		} finally {
			await server.close();
		}
	});

	it("rejoins on the same socket when the match ends, before its handlers hear it: the room's next match is the one it speaks in", async () => {
		const server = await fakeRelayServer();
		try {
			const alice = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			const bob = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(alice, bob);
			await waitUntil(() => server.joins.length === 2, 'both to join');
			const joinsWhenTold: number[] = [];
			bob.onEnded(() => joinsWhenTold.push(server.joins.length));
			alice.send({ t: 'over', winners: [0] });
			await waitUntil(() => server.joins.length === 4, 'both to join the next match');
			expect(server.joins.slice(2)).toEqual([JOIN, JOIN]);
			expect(joinsWhenTold).toHaveLength(1);
		} finally {
			await server.close();
		}
	});

	it("onResult() hears a result the join answers with (a screen loading after the end), and null once the next match is under way", async () => {
		const server = await fakeRelayServer();
		server.lastEnded = { winners: [1] };
		try {
			const carol = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			const alice = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(carol, alice);
			const results: unknown[] = [];
			carol.onResult((w) => results.push(w));
			await waitUntil(() => results.length === 1, "carol's join to answer with the result");
			expect(results).toEqual([[1]]);
			server.lastEnded = undefined;
			await waitUntil(() => server.joins.length === 2, 'alice to join');
			alice.send({ t: 'start' });
			await waitUntil(() => results.length === 2, 'the result to clear');
			expect(results).toEqual([[1], null]);
		} finally {
			await server.close();
		}
	});

	it("onResult() hears a live end too, and the sender's own next send clears it", async () => {
		const server = await fakeRelayServer();
		try {
			const alice = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(alice);
			await waitUntil(() => server.joins.length === 1, 'alice to join');
			const results: unknown[] = [];
			alice.onResult((w) => results.push(w));
			alice.send({ t: 'over', winners: [0] });
			await waitUntil(() => results.length === 1, 'alice to hear the end');
			alice.send({ t: 'start' });
			expect(results).toEqual([[0], null]);
		} finally {
			await server.close();
		}
	});

	it('on() returns an unsubscribe function; after calling it, that handler hears nothing more', async () => {
		const server = await fakeRelayServer();
		try {
			const alice = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			const bob = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(alice as unknown as { close(): void }, bob as unknown as { close(): void });
			await waitUntil(() => server.joins.length === 2, 'both to join');

			const heard: unknown[] = [];
			const off = bob.on((msg) => heard.push(msg));
			alice.send(1);
			await waitUntil(() => heard.length === 1, 'the first message');
			off();
			alice.send(2);
			await waitUntil(() => server.messages.length === 2, "the server to see bob's second message go out");
			expect(heard).toEqual([1]);
		} finally {
			await server.close();
		}
	});

	it('close() disconnects: no further message is delivered, and nothing throws if called twice', async () => {
		const server = await fakeRelayServer();
		try {
			const alice = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			const bob = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			// A third, still-connected peer: ordering per sender means once IT has heard the marker
			// alice sends after `bob.close()`, the server has already finished processing `bob.close()`'s
			// own disconnect — so checking `heard` right after is a state-based wait, not a sleep.
			const carol = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(alice as unknown as { close(): void }, carol as unknown as { close(): void });
			await waitUntil(() => server.joins.length === 3, 'all three to join');

			const heard: unknown[] = [];
			bob.on((msg) => heard.push(msg));
			bob.close();
			expect(() => bob.close()).not.toThrow();
			alice.send('after close');
			const carolHeard: unknown[] = [];
			carol.on((msg) => carolHeard.push(msg));
			alice.send('marker');
			await waitUntil(() => carolHeard.includes('marker'), "carol to hear alice's marker");
			expect(heard).toEqual([]);
		} finally {
			await server.close();
		}
	});

	it('says a planned restart through onConnection: updating while the server is away, then live once its rejoin is answered', async () => {
		const server = await fakeRelayServer();
		try {
			const alice = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(alice);
			await waitUntil(() => server.joins.length === 1, 'the join');
			const phases: string[] = [];
			alice.onConnection((facts) => phases.push(connectionState(facts).phase));

			server.restart();
			await waitUntil(() => phases.includes('updating'), 'the drop to read as updating');
			await waitUntil(() => server.joins.length === 2, 'the rejoin on the new connection', 5_000);
			await waitUntil(() => phases.at(-1) === 'live', 'live again once the rejoin is answered', 5_000);
			expect(phases.slice(phases.indexOf('updating'))).not.toContain('offline');
		} finally {
			await server.close();
		}
	});

	it('a newer tab taking the seat stands the channel down: onRole hears elsewhere, nothing reconnects or says a drop, and playHere joins again', async () => {
		const server = await fakeRelayServer();
		try {
			const alice = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(alice);
			await waitUntil(() => server.joins.length === 1, 'the join');
			const roles: string[] = [];
			const phases: string[] = [];
			alice.onRole((role) => roles.push(role));
			alice.onConnection((facts) => phases.push(connectionState(facts).phase));

			server.elsewhere('room-a');
			await waitUntil(() => roles.length === 1, 'the channel to hear elsewhere');
			expect(roles).toEqual(['elsewhere']);
			// A clock: a channel opened now has joined once anything alice began on hearing it has connected.
			const bob = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(bob);
			await waitUntil(() => server.joins.length === 2, 'bob to join');
			bob.send('tick');
			await waitUntil(() => server.messages.length === 1, "the server to hear bob's tick");
			expect(server.connections).toBe(2);
			alice.send('while another tab plays');
			expect(phases).toEqual([]);

			alice.playHere();
			await waitUntil(() => server.joins.length === 3, 'Play here to join again', 5_000);
			expect(server.connections).toBe(3);
			expect(server.joins[2]).toEqual(server.joins[0]);
			await waitUntil(() => phases.at(-1) === 'live', 'live once the join is answered', 5_000);
			expect(server.messages.map((m) => m.msg)).toEqual(['tick']);
		} finally {
			await server.close();
		}
	});

	it('joins again on a SECOND real connection to the same channel (the shape a reconnect takes: a fresh socket, same matchId)', async () => {
		// `openRelayChannel`'s own `connect` handler re-sends `relay:join` on every `connect` event,
		// including socket.io's own automatic reconnect — a library guarantee this file leans on
		// rather than re-proves (simulating a real network drop reliably in a unit test is its own
		// can of worms; `relay-fixture.spec.ts`, e2e, exercises a live connection end to end). What
		// IS this file's own to prove is that a second connection for the SAME match joins again,
		// never assuming "already joined once" from anywhere outside the socket itself.
		const server = await fakeRelayServer();
		try {
			const first = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(first as unknown as { close(): void });
			await waitUntil(() => server.joins.length === 1, 'the first join');
			const second = openRelayChannel('room-a', { url: server.url, path: '/socket.io/' });
			openChannels.push(second as unknown as { close(): void });
			await waitUntil(() => server.joins.length === 2, 'the second connection to join too');
			expect(server.joins).toEqual([JOIN, JOIN]);
		} finally {
			await server.close();
		}
	});
});

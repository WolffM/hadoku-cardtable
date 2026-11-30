/**
 * The room feed over a real socket.io server, real `socket.io-client`
 * connections and a real lobby: who hears a room change, how often, and what a
 * watch does to the front page's idea of who is there.
 *
 * The handshake gate is not installed here — `room/socket.test.ts` proves it for
 * the namespace this shares — so identity is read off the bare headers, which
 * is what `identityFromHeaders` does after the gate has sanitized them.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { ROOM_FEED_CHANNEL, type RoomChanged } from '@wolffm/rooms-protocol';

import { attachRoomFeed } from '@hadoku/game-server/room/watching';
import { deriveParticipantId } from '@hadoku/game-server/room/identity';
import { openLobby, type Lobby } from './lobby.ts';
import { ROOM_STALE_MS } from '@hadoku/game-server/room/constants';
import { magicView } from './magic-view.js';
import { roomLiveFeedKey, roomOfFeedKey } from '@hadoku/shared';

interface Person {
	key: string;
	id: string;
	name: string;
}

const person = (name: string): Person => {
	const key = `friend-key-${name}`;
	return { key, name, id: deriveParticipantId({ accountId: `user-${name}`, socketId: 'unused' }) };
};
const ALICE = person('alice');
const BOB = person('bob');
const CAROL = person('carol');

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	for (const c of cleanups.splice(0).reverse()) await c();
});

async function boot(opts: { now?: () => number; touchEveryMs?: number } = {}): Promise<{ lobby: Lobby; port: number; lines: Record<string, unknown>[]; feed: ReturnType<typeof attachRoomFeed> }> {
	const dir = (await mkdtemp(join(tmpdir(), 'cardtable-feed-test-')));
	const lobby = await openLobby({ dir, ...(opts.now === undefined ? {} : { now: opts.now }) });
	const http = createServer();
	const io = new SocketIOServer(http, { serveClient: false });
	const lines: Record<string, unknown>[] = [];
	// As `plugins/play.ts` attaches it.
	const feed = attachRoomFeed(io, {
		lobby,
		roomOf: roomOfFeedKey,
		log: (line) => {
			lines.push(line);
		},
		...(opts.touchEveryMs === undefined ? {} : { touchEveryMs: opts.touchEveryMs }),
	});
	await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
	cleanups.push(async () => {
		feed.close();
		// Wait for the server to finish with every socket: a disconnect still being handled
		// writes its room into `dir` while `rm` empties it (ENOTEMPTY on a busy claw, 2026-11-28).
		await new Promise<void>((done) => io.close(() => done()));
		await rm(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return { lobby, port: (http.address() as AddressInfo).port, lines, feed };
}

interface Peer {
	socket: ClientSocket;
	heard: RoomChanged[];
}

async function connect(port: number, who: Person): Promise<Peer> {
	const socket = ioClient(`http://127.0.0.1:${port}`, {
		transports: ['websocket'],
		forceNew: true,
		extraHeaders: { 'x-user-key': who.key, 'x-user-id': `user-${who.name}` },
	});
	const heard: RoomChanged[] = [];
	socket.on(ROOM_FEED_CHANNEL.changed, (m: RoomChanged) => heard.push(m));
	await new Promise<void>((done) => socket.once('connect', () => done()));
	cleanups.push(() => {
		socket.close();
	});
	return { socket, heard };
}

/** Send a watch; resolves on the server's ack, which says it is in force. */
async function watch(peer: Peer, rooms: string[], list = false): Promise<void> {
	await peer.socket.timeout(2_000).emitWithAck(ROOM_FEED_CHANNEL.watch, { rooms, list });
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

function room(lobby: Lobby, owner: Person): string {
	const made = lobby.create({ id: owner.id, name: owner.name, userId: null }, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
	if (!made.ok) throw new Error(made.reason);
	return made.room.id;
}

describe('the room feed', () => {
	it("tells a room's members that it changed, once per change, and nobody else", async () => {
		const { lobby, port } = await boot();
		const id = room(lobby, ALICE);
		const other = room(lobby, CAROL);
		expect(lobby.join(id, { id: BOB.id, name: BOB.name, userId: null }).ok).toBe(true);
		const alice = await connect(port, ALICE);
		const bob = await connect(port, BOB);
		const carol = await connect(port, CAROL);
		await watch(alice, [id]);
		await watch(bob, [id, other]);
		await watch(carol, [id]);

		lobby.setReady(id, BOB.id, true);
		await settle();
		expect(alice.heard).toEqual([{ room: id }]);
		expect(bob.heard).toEqual([{ room: id }]);
		expect(carol.heard, 'not a member: hears nothing about the room').toEqual([]);

		lobby.setReady(other, CAROL.id, true);
		await settle();
		expect(bob.heard, 'watching a room you are not in tells you nothing').toEqual([{ room: id }]);
	});

	it('a room that reads differently with nothing written (a table’s game moved on) is said to its members, once a turn', async () => {
		const { lobby, port, feed } = await boot();
		const id = room(lobby, ALICE);
		const alice = await connect(port, ALICE);
		const carol = await connect(port, CAROL);
		await watch(alice, [id]);
		await watch(carol, [id]);
		feed.changed(id);
		feed.changed(id);
		await settle();
		expect(alice.heard).toEqual([{ room: id }]);
		expect(carol.heard, 'not a member: hears nothing about the room').toEqual([]);
	});

	it('a table’s turn is read by the screens that draw it, once each, and by no board following the room', async () => {
		const { lobby, port, feed } = await boot();
		const id = room(lobby, ALICE);
		expect(lobby.join(id, { id: BOB.id, name: BOB.name, userId: null }).ok).toBe(true);
		const live = roomLiveFeedKey(id);
		// A board (`matchFollow.ts`) follows the room; the room screen (`magic-room-ui.tsx`) follows the
		// room for its table and the live key for its table cards; Carol is no member.
		const board = await connect(port, ALICE);
		const roomScreen = await connect(port, BOB);
		const carol = await connect(port, CAROL);
		await watch(board, [id]);
		await watch(roomScreen, [id, live]);
		await watch(carol, [live]);

		// What `plugins/play.ts` says when a table's turn, its seat or a life total moves.
		for (let turn = 0; turn < 3; turn += 1) {
			feed.changed(live);
			await settle();
		}
		const reads = (peer: Peer): Record<string, number> => Object.fromEntries([id, live].map((key) => [key, peer.heard.filter((m) => 'room' in m && m.room === key).length]));
		expect({ board: reads(board), roomScreen: reads(roomScreen) }, 'three turns').toEqual({ board: { [id]: 0, [live]: 0 }, roomScreen: { [id]: 0, [live]: 3 } });
		expect(carol.heard, 'not a member: hears nothing').toEqual([]);

		// A change of the room is said to both of its keys, and still to no one else.
		lobby.setReady(id, BOB.id, true);
		feed.changed(id);
		await settle();
		expect({ board: reads(board), roomScreen: reads(roomScreen) }, 'and one change of the room').toEqual({ board: { [id]: 1, [live]: 0 }, roomScreen: { [id]: 1, [live]: 4 } });
		expect(carol.heard).toEqual([]);
	});

	it('watching only the live key keeps the room offered', async () => {
		let clock = 7_000_000_000_000;
		const { lobby, port } = await boot({ now: () => clock, touchEveryMs: 50 });
		const id = room(lobby, ALICE);
		const alice = await connect(port, ALICE);
		await watch(alice, [roomLiveFeedKey(id)]);
		clock += ROOM_STALE_MS + 60_000;
		await settle();
		expect(lobby.offered().map((r) => r.id)).toEqual([id]);
	});

	it('a match start writes the room three times and is said once', async () => {
		const { lobby, port } = await boot();
		const id = room(lobby, ALICE);
		const alice = await connect(port, ALICE);
		await watch(alice, [id]);
		lobby.setTableMatch(id, magicView(lobby.get(id))!.tables[0]!.id, 'm-000000000001');
		lobby.setPlayerState(id, ALICE.id, { ready: false });
		lobby.setReady(id, ALICE.id, false);
		await settle();
		expect(alice.heard).toEqual([{ room: id }]);
	});

	it('a watch made before the join is heard once the join makes it a member', async () => {
		const { lobby, port } = await boot();
		const id = room(lobby, ALICE);
		const bob = await connect(port, BOB);
		await watch(bob, [id]);
		lobby.setReady(id, ALICE.id, true);
		await settle();
		expect(bob.heard).toEqual([]);
		lobby.join(id, { id: BOB.id, name: BOB.name, userId: null });
		await settle();
		expect(bob.heard).toEqual([{ room: id }]);
	});

	it('the list hears every room come, change and go; a new watch replaces the old one', async () => {
		let clock = 5_000_000_000_000;
		const { lobby, port } = await boot({ now: () => clock });
		const carol = await connect(port, CAROL);
		await watch(carol, [], true);
		const id = room(lobby, ALICE);
		await settle();
		expect(carol.heard).toEqual([{ list: true }]);
		clock += 13 * 60 * 60_000;
		lobby.sweep();
		await settle();
		expect(carol.heard).toEqual([{ list: true }, { list: true }]);

		await watch(carol, [], false);
		room(lobby, BOB);
		await settle();
		expect(carol.heard, 'stopped following the list').toHaveLength(2);
		expect(lobby.get(id)).toBeUndefined();
	});

	it('a second screen on the list is pushed a new room and every member-count change, with no read on a timer', async () => {
		const { lobby, port } = await boot();
		const carol = await connect(port, CAROL);
		await watch(carol, [], true);
		const membersOf = (id: string): number | undefined => lobby.list().find((r) => r.id === id)?.members.length;

		const id = room(lobby, ALICE);
		await settle();
		expect(carol.heard, 'the new room is said').toEqual([{ list: true }]);
		expect(membersOf(id)).toBe(1);

		expect(lobby.join(id, { id: BOB.id, name: BOB.name, userId: null }).ok).toBe(true);
		await settle();
		expect(carol.heard, 'the join is said').toHaveLength(2);
		expect(membersOf(id)).toBe(2);

		lobby.leave(id, BOB.id);
		await settle();
		expect(carol.heard, 'the leave is said').toHaveLength(3);
		expect(membersOf(id)).toBe(1);
	});

	it('refuses a malformed watch in a log line, and keeps the last good one', async () => {
		const { lobby, port, lines } = await boot();
		const id = room(lobby, ALICE);
		const alice = await connect(port, ALICE);
		await watch(alice, [id]);
		alice.socket.emit(ROOM_FEED_CHANNEL.watch, { rooms: 'not a list', list: false });
		await settle();
		expect(lines.map((l) => l.evt)).toEqual(['watch-malformed']);
		lobby.setReady(id, ALICE.id, true);
		await settle();
		expect(alice.heard).toEqual([{ room: id }]);
	});

	it('a watch keeps an open room offered on the front page, even with nothing read', async () => {
		let clock = 6_000_000_000_000;
		const { lobby, port } = await boot({ now: () => clock, touchEveryMs: 50 });
		const id = room(lobby, ALICE);
		const alice = await connect(port, ALICE);
		await watch(alice, [id]);
		clock += ROOM_STALE_MS + 60_000;
		await settle();
		expect(lobby.offered().map((r) => r.id), 'touched by the watch').toEqual([id]);

		alice.socket.close();
		await settle();
		clock += ROOM_STALE_MS + 60_000;
		await settle();
		expect(lobby.offered(), 'nobody has it open any more').toEqual([]);
	});
});

/**
 * `wireRelayRooms`: a room opened puts its match in the registry, a room closed takes it out, and
 * what differs per server (whose seat ends a round, how long a dropped seat is held) is what the
 * server passed. The socket itself is `relay-socket.test.ts`'s.
 */
import { createServer, type Server as HttpServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';

import { leaderSeatOf, wireRelayRooms, type RelayRoomsLobby, type RelayRoomsOptions } from './relay-rooms.ts';
import { relayMatches } from './runtimes/relay-match.ts';

const LEADER = 'fk:llllllllllllllll';
const OTHER = 'fk:oooooooooooooooo';

let http: HttpServer | null = null;
let io: SocketIOServer | null = null;
let close: (() => void) | null = null;

afterEach(() => {
	close?.();
	io?.close();
	http?.close();
	[http, io, close] = [null, null, null];
});

/** A lobby whose open rooms are `rooms`, seating the leader at 1 and everyone else at 0, and the hooks it was given. */
function wired(rooms: Set<string>, opts: Partial<RelayRoomsOptions> = {}) {
	const hooks: { changed?: (roomId: string) => void; opened?: (roomId: string, seatCount: number, gameType: string) => void } = {};
	const logged: Record<string, unknown>[] = [];
	const lobby = {
		onChange: (listener: (roomId: string) => void) => {
			hooks.changed = listener;
			return () => {};
		},
		onRelayRoomOpened: (hook: (roomId: string, seatCount: number, gameType: string) => void) => {
			hooks.opened = hook;
		},
		get: (roomId: string) => (rooms.has(roomId) ? { leader: LEADER, locked: false } : undefined),
		isMember: () => true,
		gameSeatOf: (_roomId: string, memberId: string) => (memberId === LEADER ? 1 : 0),
	} as unknown as RelayRoomsLobby;
	http = createServer();
	io = new SocketIOServer(http, { serveClient: false });
	const relay = wireRelayRooms(lobby, io, { minTier: 'friend', log: (e) => logged.push(e), leaderSeat: (roomId) => leaderSeatOf(lobby, roomId), ...opts });
	close = relay.close;
	return { lobby, logged, open: hooks.opened!, changed: hooks.changed! };
}

describe('wireRelayRooms', () => {
	it("a room opened gets its match, with the room's seat count; a closed room's match leaves the registry, an open room's stays", () => {
		const rooms = new Set(['rr-open', 'rr-closed']);
		const { open, changed } = wired(rooms);
		open('rr-open', 3, 'toy');
		open('rr-closed', 2, 'toy');
		expect(relayMatches.get('rr-open')?.seatCount).toBe(3);
		rooms.delete('rr-closed');
		changed('rr-closed');
		changed('rr-open');
		expect(relayMatches.get('rr-closed')).toBeUndefined();
		expect(relayMatches.get('rr-open')).toBeDefined();
	});

	it('seats each participant where the room seats them', () => {
		const { open } = wired(new Set(['rr-seats']));
		open('rr-seats', 2, 'toy');
		const match = relayMatches.get('rr-seats')!;
		expect(match.roleOf(LEADER)).toBe(1);
		expect(match.roleOf(OTHER)).toBe(0);
	});

	it("ends the match only on the over of the seat the server's leaderSeat names, not the room leader's", () => {
		const { open } = wired(new Set(['rr-ends']), { leaderSeat: () => 0 });
		open('rr-ends', 2, 'toy');
		const match = relayMatches.get('rr-ends')!;
		const session = match.attach({ toSeat: () => {}, toWatchers: () => {} }, () => {});
		session.fromSeat(1, { t: 'over', winners: [1] });
		expect(match.status).toBe('running');
		session.fromSeat(0, { t: 'over', winners: [0] });
		expect(match.result).toEqual({ winners: [0] });
	});

	it("holds a dropped seat for the room's game type's grace, and not at all where it has none", () => {
		const { open, logged } = wired(new Set(['rr-held', 'rr-gone']), { seatRejoinGraceMs: (gameType) => (gameType === 'held' ? 90_000 : undefined) });
		open('rr-held', 2, 'held');
		open('rr-gone', 2, 'gone');
		for (const id of ['rr-held', 'rr-gone']) {
			const match = relayMatches.get(id)!;
			match.attach({ toSeat: () => {}, toWatchers: () => {} }, () => {});
			match.roleOf(OTHER);
			match.seatConnected(0);
			match.seatDisconnected(0);
		}
		expect(logged.filter((e) => e.evt === 'relay-seat-held')).toEqual([{ evt: 'relay-seat-held', matchId: 'rr-held', seat: 0, graceMs: 90_000 }]);
		relayMatches.get('rr-held')!.seatConnected(0);
	});

	it("leaderSeatOf is the seat the room's leader holds, and null for a room that is gone", () => {
		const { lobby } = wired(new Set(['rr-here']));
		expect(leaderSeatOf(lobby, 'rr-here')).toBe(1);
		expect(leaderSeatOf(lobby, 'rr-gone')).toBeNull();
	});
});

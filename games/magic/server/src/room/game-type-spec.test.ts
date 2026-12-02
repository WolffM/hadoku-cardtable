/**
 * Proves the `GameTypeSpec` registry (`@hadoku/platform-wire/game-type-spec`)
 * actually opens the lobby to a game Magic never wrote: register a
 * bomberman-shaped spec — up to 10 seats, its own bots, no ready step,
 * started on a countdown — and run it through the lobby's game seats
 * (`sitSeat`/`aiSeat`), with no change to `lobby.ts` beyond registering a spec:
 * the type is hosted on the platform's plain room type (`@hadoku/game-server`),
 * sized by the spec.
 *
 * `sitSeat(..., 7)` is the load-bearing line: a seat index a plain two-seat
 * table could never hold. It is in reach because the room's ceiling is its
 * own spec's `seats.max`.
 */

import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { registerGameType, type GameTypeSpec } from '@hadoku/platform-wire/game-type-spec';
import type { TablesLibrary } from '../http/library.ts';
import { attachTables } from '../http/routes.ts';
import { identityFromHeaders } from '@hadoku/game-server/room/identity';
import { openLobby, type Lobby } from './lobby.ts';
import { FileRoomStore } from '@wolffm/rooms-server/store';

/** This game's own bot marker — opaque to the registry and the lobby; only the game's own rules and the test assign it meaning. */
const BOMBERMAN_BOT = 'bomberman-bot';

/**
 * A game Magic never wrote: a free-for-all of 1 to 10, no 1v1 pairing — the
 * only fields a `GameTypeSpec` asks a STATIC game type for, with no server
 * instance or runtime service behind any of it (unlike Magic's own
 * `GameHooks`, which `lobby.ts` wires in for every Magic room through
 * `Lobby.useGameHooks`).
 */
const BOMBERMAN: GameTypeSpec = {
	id: 'bomberman',
	seats: { min: 1, max: 10 },
};
registerGameType(BOMBERMAN);
/** The game's own rules, which no spec holds: its bot fill and whether enough are seated to start. */
const BOMBERMAN_RULES = {
	fill: (seats: readonly (string | null)[]) => seats.map((s) => s ?? BOMBERMAN_BOT),
	canStart: (seated: number) => (seated >= 1 ? { ok: true } : { ok: false, reason: 'not-enough-players' }),
};
// When a game may start is its own rules' to say: a spec carries no start verdict.
registerGameType({
	id: 'starts-on-its-own-rules',
	seats: { min: 1, max: 4 },
	// @ts-expect-error canStart is not a GameTypeSpec field
	canStart: () => ({ ok: true }),
});

const ALICE = { id: 'fk:aaaaaaaaaaaaaaaa', name: 'user-alice', userId: 'uid-user-alice' };
const BOB = { id: 'fk:bbbbbbbbbbbbbbbb', name: 'user-bob', userId: 'uid-user-bob' };

const dirs: string[] = [];
async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-gametype-test-'));
	dirs.push(dir);
	return dir;
}
afterAll(async () => {
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

describe('a registered game type Magic never wrote', () => {
	it('opens, seats at an index no 1v1 table could ever hold, fills its own open seats with its own bot, and answers its own canStart', async () => {
		const lobby: Lobby = await openLobby({ dir: await tempDir() });

		// open — no `GAME_TYPES` entry for 'bomberman', and no code change: the room registry asks
		// the spec registry, not a closed enum (`room-modes.ts`'s `GameTypeSchema`).
		const made = lobby.create(ALICE, { name: 'Bomberman match', gameType: BOMBERMAN.id, clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) throw new Error(made.reason);
		const roomId = made.room.id;
		expect(made.room.gameType).toBe('bomberman');

		// seat 7 — past index 1, which is as far as a plain 1v1 table ever reaches.
		expect(lobby.sitSeat(roomId, ALICE.id, 7).ok).toBe(true);
		expect(lobby.get(roomId)?.seats[7]).toBe(ALICE.id);

		// fill bots — this game's OWN rules decide the marker; the lobby only ever sees a member id string.
		const seated = lobby.get(roomId)!.seats;
		const filled = BOMBERMAN_RULES.fill(seated);
		let bots = 0;
		filled.forEach((occupant, seat) => {
			if (occupant !== BOMBERMAN_BOT || seated[seat] !== null) return;
			expect(lobby.aiSeat(roomId, ALICE.id, seat, true).ok).toBe(true);
			bots++;
		});
		const filledCount = seated.filter((s) => s !== null).length + bots;
		expect(filledCount).toBeGreaterThan(1);
		expect(filledCount).toBeLessThanOrEqual(BOMBERMAN.seats.max);

		// start — this game's own seat-count verdict, with no Magic-specific gate (deck legality,
		// a draft's own completion, …) anywhere on its path.
		expect(BOMBERMAN_RULES.canStart(filledCount)).toEqual({ ok: true });
		expect(BOMBERMAN_RULES.canStart(0)).toEqual({ ok: false, reason: 'not-enough-players' });
	});

	it('an unregistered game type still quarantines on restore, exactly as a type outside the old closed enum always did', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Unknown game', gameType: BOMBERMAN.id, clientMode: 'builtin' });
		if (!made.ok) throw new Error(made.reason);
		// The file as a build that had a type this one never registered wrote it.
		await lobby.flushed();
		const store = new FileRoomStore(dir);
		const snapshot = (await store.load(made.room.id))!;
		store.saveSync({ ...snapshot, app: { ...(snapshot.app as object), gameType: 'some-game-nobody-registered' } });
		const reopened = await openLobby({ dir });
		expect(reopened.get(made.room.id)).toBeUndefined();
	});

	it('a type of fewer than eight seats survives a restart, its pod read back at its own size', async () => {
		// The hosted room type opens a small type's seats at its own `seats.max`, and reads them
		// back against the same type's range, not Magic's eight.
		registerGameType({ id: 'four-seat', seats: { min: 2, max: 4 } });
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Four of us', gameType: 'four-seat', clientMode: 'builtin' });
		if (!made.ok) throw new Error(made.reason);
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		const seats = lobby.get(made.room.id)?.seats;
		expect(seats).toEqual([ALICE.id, BOB.id, null, null]);

		const logged: Record<string, unknown>[] = [];
		const reopened = await openLobby({ dir, log: (entry) => logged.push(entry) });
		expect(logged.filter((e) => e.event === 'room-quarantined')).toEqual([]);
		expect(reopened.get(made.room.id)?.gameType).toBe('four-seat');
		expect(reopened.get(made.room.id)?.seats).toEqual(seats);
	});

	it('seats 10, and refuses an 11th', async () => {
		const lobby: Lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Bomberman match', gameType: BOMBERMAN.id, clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) throw new Error(made.reason);
		const roomId = made.room.id;

		// The room opens at eight seats, Alice in the first; nine bots fill the rest of this game's own ceiling.
		expect(lobby.get(roomId)?.seats).toHaveLength(8);
		for (let seat = 1; seat < 10; seat++) expect(lobby.aiSeat(roomId, ALICE.id, seat, true).ok, `seat ${seat}`).toBe(true);
		expect(lobby.get(roomId)?.seats).toHaveLength(10);

		// An 11th, by an explicit seat index past the ceiling (`RoomTypeHooks.seatCeiling`, the spec's `seats.max`) …
		expect(lobby.aiSeat(roomId, ALICE.id, 10, true)).toEqual({ ok: false, reason: 'bad-seat' });
		// … and by the auto-pick path, with every seat already full (`sitSeat`'s own `pod-full`).
		expect(lobby.join(roomId, BOB).ok).toBe(true);
		expect(lobby.sitSeat(roomId, BOB.id)).toEqual({ ok: false, reason: 'pod-full' });
	});
});

/** Answers nothing for any format or deck — the table-view route this describe drives reads neither. */
const EMPTY_LIBRARY: TablesLibrary = { formats: [], decks: [], faults: [], format: () => undefined, deck: () => undefined };

describe('a registered game type Magic never wrote, over a real table route', () => {
	it('GET /api/tables/rooms/:roomId has no table for it: its seats are the game seats, reachable to its own spec\'s ceiling', async () => {
		const lobby: Lobby = await openLobby({ dir: await tempDir() });
		const me = identityFromHeaders({ 'x-user-id': 'user-bomberman-table' }, 'http-bomberman-table');
		const made = lobby.create({ id: me, name: 'bomberman-table', userId: null }, { name: 'Bomberman table', gameType: BOMBERMAN.id, clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) throw new Error(made.reason);

		// seat 7 — reachable because this room's own pod ceiling is `BOMBERMAN.seats.max` (10), not a table's two.
		expect(lobby.sitSeat(made.room.id, me, 7).ok).toBe(true);

		const app = express();
		const api = express.Router();
		attachTables(api, { library: EMPTY_LIBRARY, draftRooms: null, rooms: lobby, log: () => {} });
		app.use('/api', api);
		const server: Server = createServer(app);
		await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
		try {
			const port = (server.address() as AddressInfo).port;
			const res = await fetch(`http://127.0.0.1:${port}/api/tables/rooms/${made.room.id}`, { headers: { 'x-user-id': 'user-bomberman-table' } });
			// Magic's table routes find only a room Magic plays; this one's seats are its game seats.
			expect(res.status).toBe(404);
			expect(lobby.get(made.room.id)?.seats[7]).toBe(me);
		} finally {
			await new Promise<void>((done) => server.close(() => done()));
		}
	});
});

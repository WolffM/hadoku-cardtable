/**
 * The lobby's own tests, at the `Lobby` interface rather than over HTTP.
 *
 * `http/rooms.test.ts` exercises the same lobby through a real express stack;
 * this file is for the properties that live BELOW the wire — chiefly the
 * restore path, where a room written by a previous build has to read back as
 * something this build understands.
 *
 * ## The pre-wave-18 room is a FIXTURE, never a live file
 *
 * A room created before `clientMode` existed has no such key in its stored
 * `app` blob, and must read back `builtin`. Proving that needs a snapshot from
 * before the field — so the test WRITES one, into a temp dir it made, through
 * the store's own `saveSync`. That is byte-for-byte how the old build wrote a
 * room, minus the one key it did not know about. Nothing here reads
 * `data/rooms`, a deployed tree, or any file this process did not create.
 */

import { newGauntlet } from './gauntlet.ts';
import { standAll } from './testing-seats.ts';
import { FileRoomStore, STORE_VERSION, type RoomSnapshot } from '@wolffm/rooms-server/store';
import { AVATAR_POOL, createSeatTable, humanSeats, seatOf } from '@wolffm/rooms-protocol';
import { packOf, pick, pickNumberOf, type DraftState } from '@hadoku/draft';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { poolFixturePath, type LibraryCollection } from '@hadoku/deck/library';
import { loadTablesLibrary } from '../http/library.ts';
import { createPrefsRowsStandIn, standInFetch } from '../http/prefsRowsStandIn.ts';
import { attachPeople, createPeople } from '@hadoku/game-server/people';
import { createDraftRooms, DEFAULT_PLAN, stateOf } from './draftRooms.ts';
import { singlePoolResolver } from './draftRooms.testing.ts';
import { loadPool } from './pool.ts';
import { roundNamesOf } from './plan.ts';
import { AVATAR_ID_MAX, clockOn, CLIENT_MODES, DEFAULT_CLIENT_MODE, FREE_PICK, POD_SEATS, ROOM_CONTROLS, SEATS_OPEN_BEFORE_MS, type ClientMode, type RoomLocks, type GauntletPlayer, type PoolVerdict, type Tournament } from '@hadoku/shared';
import {
	draftIdOfPool,
	draftPoolId,
	newestFormat,
	NO_FORMAT,
	openLobby,
	randomFormat,
	CASUAL_ROOM_IDLE_MS,
	POD_SPARED_MS,
	ROOM_IDLE_MS,
	ROOM_MATCHES_KEPT,
	MIN_DRAFT_TOURNAMENT_PEOPLE,
	type Lobby,
	type RoomView,
} from './lobby.ts';
import { UNNAMED, ROOM_STALE_MS } from '@hadoku/game-server/room/constants';
import { AI_SEAT, CLOSED_SEAT } from '@hadoku/game-server/room/record';
import { FINISHED_TOURNAMENT_SHOWN_MS, isAiEntrant, type BotGameAsk, type GameHooks, type SeriesEnd } from './pods.ts';
import { createSeatPresence, SEAT_RELEASE_MS } from './socket.js';
import { REPO_ROOT } from '../root.ts';
import { magicView } from './magic-view.js';

/** A throwaway presence tracker — this file never exercises a disconnect grace (`disconnectGraceMs` stays 0 everywhere here), so one instance shared by every `createDraftRooms` call in this file is inert, never a second REAL tracker. */
const testPresence = createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 });

/**
 * The real frozen STANDARD pools, oldest first (`http/library.ts`). Derived,
 * never restated. Filtered by `family`, not just "every format": wave 48 put
 * Modern and Legacy eras in the same catalog, and `newestFormat()`'s own
 * contract is the newest STANDARD era, never just the catalog's last entry.
 */
/** Every catalogued era, in catalog order — what a new room's format is drawn from. */
const CATALOG = loadTablesLibrary(REPO_ROOT).formats.map(({ id, family }) => ({ id, family }));
const POOLS = CATALOG.filter((f) => f.family === 'standard').map((f) => f.id);

const CAROL = { id: 'fk:3333333333333333', name: 'user-carol', userId: 'uid-user-carol' };

/** The cube the app ships with — for the tests that drive a REAL `DraftRooms` off `podDraft`. */
const CUBE_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json');

/** A draft room with `members` in it, all of them ready, and its draft started. */
/** A draft room with `members` in it, all ready, no seat open — `startDraft`'s OWN gates are all clear, but its plan verdict is still whatever the lobby gave it (null, absent a `checkPlan`). */
async function readyToStart(lobby: Lobby, members: Array<{ id: string; name: string; userId: string | null }> = [ALICE]): Promise<string> {
	const made = lobby.create(members[0], { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
	expect(made.ok).toBe(true);
	if (!made.ok) throw new Error(made.reason);
	for (const member of members.slice(1)) expect(lobby.join(made.room.id, member).ok).toBe(true);
	for (const member of members) expect(lobby.setReady(made.room.id, member.id, true)).toBe(true);
	fillWithAi(lobby, made.room.id, members[0].id);
	return made.room.id;
}

async function startedDraft(lobby: Lobby, members: Array<{ id: string; name: string; userId: string | null }> = [ALICE]): Promise<string> {
	const id = await readyToStart(lobby, members);
	approvePlan(lobby, id);
	const started = lobby.startDraft(id, members[0].id);
	expect(started.ok).toBe(true);
	return id;
}

/**
 * A plan verdict that lets `startDraft` succeed, set directly through the
 * same `setPodPlan` a PUT uses — most tests in this file are not ABOUT plan
 * verdicts, so they set one by hand rather than wiring `checkPlan` and
 * waiting for a background check (`Lobby.startDraft`'s own
 * `plan-not-ready` gate, wave 73 §A follow-up).
 */
function approvePlan(lobby: Lobby, roomId: string): void {
	const room = lobby.get(roomId);
	if (room === undefined) return;
	const plan = room.game!.pod?.plan ?? DEFAULT_PLAN;
	lobby.setPodPlan(roomId, room.leader, plan, { ok: true, cards: 1 });
}

/**
 * The owner closes every open pod seat: a pod of just the members sitting, with no bot in it — the
 * operator, 2026-11-07: bots play the Swiss as entrants, so a pod "of three humans" seats none.
 */
function closeOpenSeats(lobby: Lobby, roomId: string, by: string): void {
	const seats = lobby.get(roomId)?.game!.pod?.seats ?? [];
	seats.forEach((occupant, seat) => {
		if (occupant === null) expect(lobby.closeSeat(roomId, by, seat, true).ok).toBe(true);
	});
}

/** The AI button on every open pod seat: the draft deals only once none is open. */
function fillWithAi(lobby: Lobby, roomId: string, by: string): void {
	const seats = lobby.get(roomId)?.game!.pod?.seats ?? [];
	seats.forEach((occupant, seat) => {
		if (occupant === null) expect(lobby.aiSeat(roomId, by, seat, true).ok).toBe(true);
	});
}

const ALICE = { id: 'fk:1111111111111111', name: 'user-alice', userId: 'uid-user-alice' };
const BOB = { id: 'fk:2222222222222222', name: 'user-bob', userId: 'uid-user-bob' };

const dirs: string[] = [];

async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-lobby-test-'));
	dirs.push(dir);
	return dir;
}

afterAll(async () => {
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

/** Write one room snapshot into `dir` the way a previous process would have, `app` verbatim at app version 1. */
function writeFixtureRoom(dir: string, roomId: string, app: Record<string, unknown>, updatedAt = 1_700_000_000_000): void {
	const snapshot: RoomSnapshot = {
		storeVersion: STORE_VERSION,
		roomId,
		roomKey: roomId,
		lastEventSeq: 0,
		createdAt: 1_700_000_000_000,
		updatedAt,
		members: [{ participantId: ALICE.id, accountId: ALICE.userId, joinedAt: 1_700_000_000_000, lastSeen: 1_700_000_000_000, app: null }],
		usedAvatars: [],
		seats: createSeatTable(null),
		app,
		appVersion: 1,
	};
	new FileRoomStore(dir).saveSync(snapshot);
}

/**
 * The room-level blob app version 1 wrote (before 2026-11-13): Magic's fields flat beside the rest,
 * the oldest shape prod and PPE still hold (testing rooms are never swept). `matchId` is the one
 * table's live match.
 */
function legacyApp({ matchId = null, ...overrides }: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		name: 'Kitchen table',
		creator: ALICE.id,
		leader: ALICE.id,
		gameType: 'constructed-1v1',
		format: POOLS[POOLS.length - 1],
		settings: { handSmoothing: true },
		mode: 'classic',
		modeOptions: {},
		clientMode: 'builtin',
		tables: [
			{
				id: 't-c7440857',
				seats: [null, null],
				ready: [false, false],
				matchId,
				series: { length: 1, wins: [0, 0], games: [], phase: matchId === null ? 'seating' : 'playing', played: [null, null], mode: 'classic', settled: false },
			},
		],
		matchId,
		matches: [],
		draftStartedAt: null,
		plan: DEFAULT_PLAN,
		planVerdict: null,
		podSeats: new Array(POD_SEATS).fill(null),
		podAi: new Array(POD_SEATS).fill(null),
		podPlaying: [],
		lockedDecks: {},
		gauntlets: {},
		pod: null,
		secret: null,
		...overrides,
	};
}

/* ── the vocabulary ──────────────────────────────────────────────────── */

describe('ClientMode', () => {
	it('is exactly two modes, and the default is builtin', () => {
		expect([...CLIENT_MODES]).toEqual(['builtin', 'streamed']);
		expect(DEFAULT_CLIENT_MODE).toBe('builtin');
	});
});

/* ── create is the only place the mode is set ────────────────────────── */

describe('Lobby.create', () => {
	it('stores the mode it was given, and both list() and get() carry it', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made: RoomView[] = [];
		for (const clientMode of CLIENT_MODES) {
			const result = lobby.create(ALICE, { name: `room-${clientMode}`, gameType: 'constructed-1v1', clientMode });
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.room.game!.clientMode).toBe(clientMode);
			made.push(result.room);
		}
		expect(lobby.list().map((r) => r.game!.clientMode), 'newest first').toEqual(['streamed', 'builtin']);
		for (const room of made) {
			expect(lobby.get(room.id)?.game!.clientMode).toBe(room.game!.clientMode);
		}
	});

	it('survives a restart with the mode it was created with', async () => {
		const dir = await tempDir();
		const first = await openLobby({ dir });
		const streamed = first.create(BOB, { name: 'Forge night', gameType: 'draft', clientMode: 'streamed' });
		const builtin = first.create(BOB, { name: 'Our table', gameType: 'draft', clientMode: 'builtin' });
		expect(streamed.ok && builtin.ok).toBe(true);
		if (!streamed.ok || !builtin.ok) return;

		const second = await openLobby({ dir });
		expect(second.get(streamed.room.id)?.game!.clientMode).toBe('streamed');
		expect(second.get(builtin.room.id)?.game!.clientMode).toBe('builtin');
	});
});

/* ── the room that predates the field ────────────────────────────────── */

describe('a room stored at app version 1', () => {
	it('reads back as it was stored', async () => {
		const dir = await tempDir();
		writeFixtureRoom(dir, 'r-aaaaaaaaaaaa', legacyApp());

		const lobby = await openLobby({ dir });
		expect(lobby.list()).toHaveLength(1);
		expect(lobby.list()[0].game!.clientMode).toBe('builtin');
		expect(lobby.get('r-aaaaaaaaaaaa')?.game!.clientMode).toBe('builtin');
		// Everything else about the old room came back untouched.
		expect(lobby.get('r-aaaaaaaaaaaa')?.name).toBe('Kitchen table');
		expect(lobby.get('r-aaaaaaaaaaaa')?.gameType).toBe('constructed-1v1');
		// The member came back as who they are; their name returns with their next request (R12).
		expect(lobby.get('r-aaaaaaaaaaaa')?.members.map((m) => [m.id, m.name])).toEqual([[ALICE.id, UNNAMED]]);
		// A member blob of `null` is not ready.
		expect(lobby.get('r-aaaaaaaaaaaa')?.members.map((m) => m.ready)).toEqual([false]);
		expect(lobby.get('r-aaaaaaaaaaaa')?.game!.draftStartedAt).toBeNull();
	});

	it('is rewritten at version 2 once anything touches it, and still reads the same', async () => {
		const dir = await tempDir();
		writeFixtureRoom(dir, 'r-bbbbbbbbbbbb', legacyApp());
		const first = await openLobby({ dir });
		const migratedTable = magicView(first.get('r-bbbbbbbbbbbb'))!.tables[0]!.id;
		expect(first.setTableMatch('r-bbbbbbbbbbbb', migratedTable, 'match-1')).toBe(true);
		// The write happened, in this process: the match is live here.
		expect(magicView(first.get('r-bbbbbbbbbbbb'))?.matchId).toBe('match-1');

		const second = await openLobby({ dir });
		expect(second.get('r-bbbbbbbbbbbb')?.game!.clientMode).toBe('builtin');
		// And across the restart: a match outlives the process that started it
		// (play adopts it), so the room's pointer to it does too. Whether that
		// match came back is play's registry's answer, not the lobby's — see
		// `http/routes.ts`'s `releaseGoneMatches`.
		expect(magicView(second.get('r-bbbbbbbbbbbb'))?.matchId).toBe('match-1');
	});

	it('quarantines a record whose clientMode is present and unknown, rather than defaulting it away', async () => {
		const dir = await tempDir();
		writeFixtureRoom(dir, 'r-cccccccccccc', legacyApp({ clientMode: 'telepathy' }));
		const logged: Record<string, unknown>[] = [];
		const lobby = await openLobby({ dir, log: (e) => void logged.push(e) });

		expect(lobby.list()).toEqual([]);
		const quarantined = logged.filter((e) => e.event === 'room-quarantined');
		expect(quarantined).toHaveLength(1);
		expect(String(quarantined[0].reason)).toContain('clientMode');
		// The reason names the FIELD, never the value it found.
		expect(JSON.stringify(quarantined)).not.toContain('telepathy');
	});
});

/* ── nothing else may change it ──────────────────────────────────────── */

describe('clientMode is immutable once a room exists', () => {
	it('is unchanged by every mutating call the Lobby interface has', async () => {
		const dir = await tempDir();
		const lobby: Lobby = await openLobby({ dir });
		const created = lobby.create(ALICE, { name: 'Forge night', gameType: 'constructed-1v1', clientMode: 'streamed' });
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const id = created.room.id;

		// Every mutator on the interface, in turn. `setGameType` is the only one
		// that touches the room's own shape, and it must touch only the game type.
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.setPlayerState(id, BOB.id, { deck: 'mono-red' })).toBe(true);
		expect(lobby.setGameType(id, ALICE.id, 'draft').ok).toBe(true);
		expect(lobby.setFormat(id, ALICE.id, POOLS[0]).ok).toBe(true);
		expect(lobby.setTableMatch(id, magicView(lobby.get(id))!.tables[0]!.id, 'match-7')).toBe(true);

		const after = lobby.get(id);
		expect(after?.game!.clientMode).toBe<ClientMode>('streamed');
		expect(after?.game!.format).toBe(POOLS[0]);
		expect(after?.gameType).toBe('draft');
		expect(after?.matchId).toBe('match-7');

		// And it is still streamed after a restart, so nothing above wrote a
		// snapshot that lost or flipped it.
		const reopened = await openLobby({ dir });
		expect(reopened.get(id)?.game!.clientMode).toBe('streamed');
	});
});

/* ── the room's pool (wave 25 §A) ────────────────────────────────────── */

describe('a room’s format', () => {
	it('newestFormat() is the newest Standard era of the real catalog, not the oldest', () => {
		// Both ends are read off the real pool directory, so a new frozen pool moves
		// this test instead of failing it.
		expect(POOLS.length).toBeGreaterThan(1);
		expect(newestFormat(CATALOG)).toBe(POOLS[POOLS.length - 1]);
		expect(newestFormat(CATALOG)).not.toBe(POOLS[0]);
		// AF41 put Type 2's 1995 summer at the front of the catalog.
		expect(POOLS[0]).toBe('1995-07-01');
	});

	/*
	 * The operator, 2026-10-16: "when the room opens, pick a random format from
	 * (standard/modern/legacy) and pick a random year to open to on default".
	 */
	it('a new room opens on a family drawn uniformly, then an era of it drawn uniformly', async () => {
		const families = [...new Set(CATALOG.map((f) => f.family))];
		expect(families.sort()).toEqual(['legacy', 'modern', 'standard', 'vintage']);
		/** Each room makes two draws, family then era: the ends of [0, 1) reach the first and the last of each. */
		const draws = [0, 0, 0.999999, 0.999999];
		const lobby = await openLobby({ dir: await tempDir(), random: () => draws.shift()!, formats: CATALOG });
		const first = lobby.create(ALICE, { name: 'Low', gameType: 'constructed-1v1', clientMode: 'builtin' });
		const last = lobby.create(ALICE, { name: 'High', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!first.ok || !last.ok) throw new Error('create refused');
		const familyOf = (family: string): string[] => CATALOG.filter((f) => f.family === family).map((f) => f.id);
		const order = [...new Set(CATALOG.map((f) => f.family))];
		expect(first.room.game!.format).toBe(familyOf(order[0]!)[0]);
		expect(last.room.game!.format).toBe(familyOf(order.at(-1)!).at(-1));
		expect(draws).toEqual([]);
		// Every body that carries a room carries it, list as well as get.
		expect(lobby.list().map((r) => r.game!.format)).toEqual([last.room.game!.format, first.room.game!.format]);
		expect(lobby.get(first.room.id)?.game!.format).toBe(first.room.game!.format);
	});

	it('draws the family before the era, so the family with the most eras is no likelier', () => {
		const catalog = [
			{ id: '2012-07-13', family: 'standard' as const },
			{ id: '2013-07-19', family: 'standard' as const },
			{ id: '2014-07-18', family: 'standard' as const },
			{ id: 'modern-2012-07-13', family: 'modern' as const },
			{ id: 'legacy-2016-07-22', family: 'legacy' as const },
		];
		const at = (...draws: number[]) => randomFormat(() => draws.shift()!, catalog);
		// A family is a third of [0, 1) whatever its era count.
		expect(at(0, 0)).toBe('2012-07-13');
		expect(at(0.33, 0.99)).toBe('2014-07-18');
		expect(at(0.34, 0.99)).toBe('modern-2012-07-13');
		expect(at(0.67, 0)).toBe('legacy-2016-07-22');
		// Within a family, an era is a share of [0, 1) by its count.
		expect(at(0, 0.34)).toBe('2013-07-19');
		expect(randomFormat(() => 0, [])).toBe(NO_FORMAT);
	});

	it('a fixed defaultFormat wins over the draw, for every new room', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: POOLS[0], random: () => 0.999999 });
		for (const name of ['One', 'Two']) {
			const made = lobby.create(ALICE, { name, gameType: 'constructed-1v1', clientMode: 'builtin' });
			if (!made.ok) throw new Error(made.reason);
			expect(made.room.game!.format).toBe(POOLS[0]);
		}
	});

	/*
	 * Wave 48 §U: *"can we go backwards another 5yrs for standard decks? and
	 * then also backfill modern & legacy as well?"* Modern and Legacy eras now
	 * sit in the same catalog as Standard's, so `newestFormat` must stay the
	 * newest STANDARD era even when the catalog's last entry, by insertion
	 * order, is a Legacy or Modern one. Built against a FIXTURE
	 * `formats` list, never the real catalog, so this is true regardless of
	 * what order T's `LIBRARY` ends up declaring eras in.
	 */
	it('picks the newest STANDARD era even when a Legacy era sorts after it (w48 §U)', () => {
		const mixed = [
			{ id: '2012-07-13', family: 'standard' as const },
			{ id: '2014-07-18', family: 'standard' as const }, // the newest Standard era here
			{ id: 'modern-2012-07-13', family: 'modern' as const },
			{ id: 'legacy-2016-07-22', family: 'legacy' as const }, // the catalog's LAST entry
		];
		expect(newestFormat(mixed)).toBe('2014-07-18');
		// Pinned directly against "last element": the fixture's last entry is a
		// Legacy era, so a reverted implementation (`formats.at(-1)?.id`) would
		// answer that instead of the newest Standard one.
		expect(newestFormat(mixed)).not.toBe(mixed.at(-1)!.id);
	});

	/*
	 * A pool fixture that will not parse is a `fault` of the server's library, not
	 * one of its `formats` — and the lobby draws from those same `formats`, so no
	 * room ever opens on, or restores onto, an era the tables routes cannot serve.
	 */
	it('never opens a room on an era whose pool fixture failed to parse', async () => {
		const root = await tempDir();
		mkdirSync(join(root, 'decks', 'pools'), { recursive: true });
		const fixture = (date: string) => ({ date, name: `Test (${date})`, effective: date, source: 'test', sets: ['AAA'], banned: [], cards: ['Test Card'], manaCost: {}, colors: {} });
		writeFileSync(join(root, poolFixturePath('2012-07-13', 'standard')), JSON.stringify(fixture('2012-07-13')));
		writeFileSync(join(root, poolFixturePath('2014-07-18', 'standard')), '{ not json');
		const collection = (date: string): LibraryCollection => ({ id: `fx-${date}`, directory: `decks/fx-${date}`, event: date, format: date, date, source: 'test', decks: [], family: 'standard' });
		const library = loadTablesLibrary(root, [collection('2012-07-13'), collection('2014-07-18')]);
		expect(library.faults).toHaveLength(1);
		expect(library.faults[0]).toContain('2014-07-18');

		// The top of [0, 1) is the catalog's last era — the broken one, were it offered.
		const lobby = await openLobby({ dir: await tempDir(), random: () => 0.999999, formats: library.formats });
		const made = lobby.create(ALICE, { name: 'Fresh', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error(made.reason);
		expect(made.room.game!.format).toBe('2012-07-13');
	});

	it('answers NO_FORMAT for a catalog with no Standard era at all', () => {
		expect(newestFormat([{ id: 'modern-2012-07-13', family: 'modern' as const }])).toBe(NO_FORMAT);
		expect(newestFormat([])).toBe(NO_FORMAT);
	});

	it('survives a restart, because the decks it checked survive with it', async () => {
		const dir = await tempDir();
		const first = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		const made = first.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		expect(first.setFormat(made.room.id, ALICE.id, POOLS[0]).ok).toBe(true);
		first.setPlayerState(made.room.id, ALICE.id, { deck: 'held-under-the-old-pool' });

		// A room that came back on a different pool from the one its players loaded
		// their decks against is the bug this field exists to prevent — and the deck
		// hold comes back, so the pool has to.
		const second = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		expect(second.get(made.room.id)?.game!.format).toBe(POOLS[0]);
		expect(second.playerState(made.room.id, ALICE.id)).toEqual({ deck: 'held-under-the-old-pool' });
	});

	it('quarantines a record whose format is present and not a format id', async () => {
		for (const [roomId, format] of [
			['r-badformat0001', 42],
			['r-badformat0002', ''],
			['r-badformat0003', null],
		] as [string, unknown][]) {
			const dir = await tempDir();
			writeFixtureRoom(dir, roomId, legacyApp({ format }));
			const logged: Record<string, unknown>[] = [];
			const lobby = await openLobby({ dir, log: (e) => void logged.push(e), defaultFormat: POOLS[0] });

			expect(lobby.list(), JSON.stringify(format)).toEqual([]);
			const quarantined = logged.filter((e) => e.event === 'room-quarantined');
			expect(quarantined).toHaveLength(1);
			// The reason names the FIELD, as every other reason here does.
			expect(String(quarantined[0].reason)).toContain('format');
		}
	});
});

describe('Lobby.setFormat', () => {
	/** A room with ALICE leading, BOB in it, both seated, both ready and both holding a deck. */
	async function loadedRoom(lobby: Lobby): Promise<string> {
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) throw new Error(made.reason);
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		const tableId = made.room.tables[0]!.id;
		for (const who of [ALICE, BOB]) {
			expect(lobby.setReady(made.room.id, who.id, true)).toBe(true);
			expect(lobby.sit(made.room.id, tableId, who.id) && lobby.setSeatReady(made.room.id, tableId, who.id, true)).toBe(true);
			// The deck's verdict, in the blob `http/routes.ts` owns. Opaque here on
			// purpose: this file drops it, it never reads it.
			expect(lobby.setPlayerState(made.room.id, who.id, { v: 1, verdict: { legal: true } })).toBe(true);
		}
		return made.room.id;
	}
	const seatReadys = (lobby: Lobby, id: string) => lobby.seats(id, magicView(lobby.get(id))!.tables[0]!.id).map((s) => s.ready);

	it('refuses a non-leader with not-leader, and changes nothing', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: POOLS[POOLS.length - 1] });
		const id = await loadedRoom(lobby);

		expect(lobby.setFormat(id, BOB.id, POOLS[0])).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.setFormat(id, CAROL.id, POOLS[0])).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.setFormat('r-000000000000', ALICE.id, POOLS[0])).toEqual({ ok: false, reason: 'no-room' });

		// The refusals cost the table nothing: same pool, same flags, same holds.
		expect(lobby.get(id)?.game!.format).toBe(POOLS[POOLS.length - 1]);
		expect(lobby.get(id)?.members.map((m) => m.ready)).toEqual([true, true]);
		expect(seatReadys(lobby, id)).toEqual([true, true]);
		expect(lobby.playerState(id, BOB.id)).toEqual({ v: 1, verdict: { legal: true } });
	});

	it('keeps every seat but clears every readiness flag and deck hold when the pool changes', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		const id = await loadedRoom(lobby);

		const moved = lobby.setFormat(id, ALICE.id, POOLS[0]);
		expect(moved.ok).toBe(true);
		if (!moved.ok) return;
		expect(moved.room.game!.format).toBe(POOLS[0]);
		// The ROOM's flag, for everybody including the leader who moved it.
		expect(moved.room.members.map((m) => m.ready)).toEqual([false, false]);
		// And the TABLE's, which is the whole hold: the deck choice, the verdict and
		// the checked text were all produced in the pool that just went away.
		expect(lobby.playerState(id, ALICE.id)).toBeUndefined();
		expect(lobby.playerState(id, BOB.id)).toBeUndefined();
		expect(seatReadys(lobby, id)).toEqual([false, false]);
		// On disk as well as in memory.
		const second = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		expect(second.get(id)?.game!.format).toBe(POOLS[0]);
		expect(second.get(id)?.members.map((m) => m.ready)).toEqual([false, false]);
		expect(second.playerState(id, ALICE.id)).toBeUndefined();
		expect(seatReadys(second, id)).toEqual([false, false]);
	});

	it('clears nothing when the pool it is set to is the one the room is on', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: POOLS[POOLS.length - 1] });
		const id = await loadedRoom(lobby);

		const same = lobby.setFormat(id, ALICE.id, POOLS[POOLS.length - 1]);
		expect(same.ok).toBe(true);
		// A leader clicking the option that is already selected must not un-ready
		// the table under everybody.
		expect(lobby.get(id)?.members.map((m) => m.ready)).toEqual([true, true]);
		expect(seatReadys(lobby, id)).toEqual([true, true]);
		expect(lobby.playerState(id, ALICE.id)).toEqual({ v: 1, verdict: { legal: true } });
	});

	it('refuses to move the pool while a draft is running', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: POOLS[POOLS.length - 1] });
		const id = await startedDraft(lobby, [ALICE]);
		expect(lobby.setFormat(id, ALICE.id, POOLS[0])).toEqual({ ok: false, reason: 'draft-started' });
		expect(lobby.get(id)?.game!.format).toBe(POOLS[POOLS.length - 1]);
		expect(lobby.get(id)?.members.map((m) => m.ready)).toEqual([true]);
	});
});

describe('Free play’s pool moves with its mode', () => {
	const NEWEST = POOLS[POOLS.length - 1]!;

	it('a room made as Free play is on the whole library', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: NEWEST });
		const made = lobby.create(ALICE, { name: 'Free table', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'freeplay', modeOptions: {} } });
		if (!made.ok) throw new Error(made.reason);
		expect(made.room.game).toMatchObject({ mode: 'freeplay', modeOptions: {}, format: FREE_PICK });
	});

	it('choosing Free play puts the room on the whole library, and any other mode back on an era', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: NEWEST });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'classic', modeOptions: {} } });
		if (!made.ok) throw new Error(made.reason);
		const id = made.room.id;
		expect(lobby.setFormat(id, ALICE.id, POOLS[0]!).ok).toBe(true);
		const free = lobby.setMode(id, ALICE.id, { mode: 'freeplay', modeOptions: {} });
		expect(free.ok && free.room.game).toMatchObject({ mode: 'freeplay', format: FREE_PICK });
		for (const mode of [{ mode: 'classic', modeOptions: {} }, { mode: 'gauntlet', modeOptions: {} }] as const) {
			expect(lobby.setMode(id, ALICE.id, { mode: 'freeplay', modeOptions: {} }).ok).toBe(true);
			const back = lobby.setMode(id, ALICE.id, mode);
			expect(back.ok && back.room.game).toMatchObject({ mode: mode.mode, format: NEWEST });
		}
	});

	it('refuses to set Free play’s pool by hand, or any pool while the room plays Free play', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: NEWEST });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'classic', modeOptions: {} } });
		if (!made.ok) throw new Error(made.reason);
		const id = made.room.id;
		expect(lobby.setFormat(id, ALICE.id, FREE_PICK)).toEqual({ ok: false, reason: 'free-play' });
		expect(lobby.get(id)?.game).toMatchObject({ mode: 'classic', format: NEWEST });
		expect(lobby.setMode(id, ALICE.id, { mode: 'freeplay', modeOptions: {} }).ok).toBe(true);
		expect(lobby.setFormat(id, ALICE.id, POOLS[0]!)).toEqual({ ok: false, reason: 'free-play' });
		expect(lobby.get(id)?.game).toMatchObject({ mode: 'freeplay', format: FREE_PICK });
	});
});

describe('Lobby.setSettings', () => {
	async function twoReady(lobby: Lobby): Promise<string> {
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error(made.reason);
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		for (const who of [ALICE, BOB]) {
			expect(lobby.setReady(made.room.id, who.id, true)).toBe(true);
			expect(lobby.setPlayerState(made.room.id, who.id, { v: 1, ready: true })).toBe(true);
		}
		return made.room.id;
	}

	it('starts a new room with hand smoothing on, in every body that carries the room', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error(made.reason);
		expect(made.room.settings).toEqual({ handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null });
		expect(lobby.list().map((r) => r.settings)).toEqual([{ handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null }]);
	});

	it('lets only the leader change it, and leaves every readiness flag and deck hold alone', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await twoReady(lobby);
		expect(lobby.setSettings(id, BOB.id, { handSmoothing: false })).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.setSettings('r-000000000000', ALICE.id, { handSmoothing: false })).toEqual({ ok: false, reason: 'no-room' });
		expect(magicView(lobby.get(id))?.settings.handSmoothing).toBe(true);

		const off = lobby.setSettings(id, ALICE.id, { handSmoothing: false });
		expect(off.ok && off.room.settings).toEqual({ handSmoothing: false, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null });
		// A setting is not a deck question: nobody is stood down by it.
		expect(lobby.get(id)?.members.map((m) => m.ready)).toEqual([true, true]);
		expect(lobby.playerState(id, BOB.id)).toEqual({ v: 1, ready: true });
	});

	// The operator, 2026-11-07: "lets make sure the pick timer is optional, even for tournmants. make sure i am able to
	// selectively had pick timer and play timer seperately." Every room kind, every combination, the leader's word.
	it('switches the pick timer and the chess clock apart, in a draft, a draft tournament and a constructed tournament', async () => {
		const kinds = [
			{ gameType: 'draft', tournament: false },
			{ gameType: 'constructed-1v1', tournament: false },
			{ gameType: 'constructed-1v1', tournament: true },
		] as const;
		for (const kind of kinds) {
			for (const clock of ['on', 'off'] as const) {
				for (const on of [true, false]) {
					const lobby = await openLobby({ dir: await tempDir() });
					const made = lobby.create(ALICE, { name: 'Cube night', gameType: kind.gameType, clientMode: 'builtin' });
					if (!made.ok) throw new Error(made.reason);
					if (kind.tournament) expect(lobby.setSettings(made.room.id, ALICE.id, { tournament: true }).ok).toBe(true);
					const set = lobby.setSettings(made.room.id, ALICE.id, { clock, pickTimer: { on, speed: 2 } });
					expect(set.ok, `${kind.gameType} tournament=${kind.tournament} clock=${clock} pick=${on}`).toBe(true);
					const settings = magicView(lobby.get(made.room.id))!.settings;
					expect(settings.pickTimer).toEqual({ on, speed: 2 });
					expect(settings.tournament).toBe(kind.tournament);
					// What the server reads when a game starts (`http/routes.ts`'s clock), whatever the room is.
					expect(clockOn(settings, kind.gameType)).toBe(clock === 'on');
				}
			}
		}
	});

	it('turns the pick timer on mid-draft for the leader or an operator, and nothing else: no member, no other setting', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await startedDraft(lobby, [ALICE, BOB]);
		expect(lobby.setSettings(id, ALICE.id, { pickTimer: { on: true, speed: 2 } }).ok, 'the ordinary setting is locked mid-draft').toBe(false);
		expect(lobby.setPickTimer(id, BOB.id, { on: true, speed: 2 })).toEqual({ ok: false, reason: 'not-leader' });
		const changed: string[] = [];
		lobby.onChange((roomId) => changed.push(roomId));
		expect(lobby.setPickTimer(id, ALICE.id, { on: true, speed: 2 })).toEqual({ ok: true });
		expect(magicView(lobby.get(id))!.settings.pickTimer).toEqual({ on: true, speed: 2 });
		expect(changed, 'the draft socket hears it').toContain(id);
		expect(lobby.setPickTimer(id, CAROL.id, { on: true, speed: 0.5 }, true)).toEqual({ ok: true });
		expect(magicView(lobby.get(id))!.settings.pickTimer).toEqual({ on: true, speed: 0.5 });
		expect(lobby.setPickTimer('no-such', ALICE.id, { on: true, speed: 1 })).toEqual({ ok: false, reason: 'no-room' });
	});

	it('refuses a change while a draft is running', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await startedDraft(lobby, [ALICE]);
		expect(lobby.setSettings(id, ALICE.id, { handSmoothing: false })).toEqual({ ok: false, reason: 'draft-started' });
	});

	it('survives a restart', async () => {
		const dir = await tempDir();
		const first = await openLobby({ dir });
		const made = first.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error(made.reason);
		expect(first.setSettings(made.room.id, ALICE.id, { handSmoothing: false }).ok).toBe(true);
		const second = await openLobby({ dir });
		expect(magicView(second.get(made.room.id))?.settings).toEqual({ handSmoothing: false, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null });
	});

	it('reads each setting a record does not hold back on its default', async () => {
		const dir = await tempDir();
		writeFixtureRoom(dir, 'r-presettings01', legacyApp({ settings: {} }));
		const lobby = await openLobby({ dir });
		expect(magicView(lobby.get('r-presettings01'))?.settings).toEqual({ handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null });
	});

	it('quarantines a record whose settings hold a value this build does not understand', async () => {
		const dir = await tempDir();
		writeFixtureRoom(dir, 'r-dddddddddddd', legacyApp({ settings: { handSmoothing: 'yes' } }));
		writeFixtureRoom(dir, 'r-eeeeeeeeeeee', legacyApp({ settings: { psychic: true } }));
		const logged: Record<string, unknown>[] = [];
		const lobby = await openLobby({ dir, log: (e) => void logged.push(e) });
		expect(lobby.list()).toEqual([]);
		const quarantined = logged.filter((e) => e.event === 'room-quarantined');
		expect(quarantined.map((e) => String(e.reason))).toEqual([expect.stringContaining('settings'), expect.stringContaining('settings')]);
	});
});

/* ── a room is not immortal ──────────────────────────────────────────── */

describe('Lobby.sweep', () => {
	/*
	 * `create` had no opposite for the lobby's whole life — no leave, no close,
	 * no expiry — so every room ever made stayed on the front page. The operator
	 * found a four-day-old test room still listed, still advertising a match
	 * whose JVM had died in the first nightly restart after it.
	 */
	it('forgets a room nobody has touched, from memory AND from disk', async () => {
		const dir = await tempDir();
		const now = 2_000_000_000_000;
		writeFixtureRoom(dir, 'r-stale00000001', legacyApp({ name: 'test 1v1' }), now - ROOM_IDLE_MS - 1);
		writeFixtureRoom(dir, 'r-fresh00000002', legacyApp({ name: 'tonight' }), now - 60_000);

		const lobby = await openLobby({ dir, now: () => now });
		expect(lobby.list().map((r) => r.id).sort()).toEqual(['r-fresh00000002', 'r-stale00000001']);

		expect(lobby.sweep()).toEqual(['r-stale00000001']);
		expect(lobby.list().map((r) => r.id)).toEqual(['r-fresh00000002']);
		expect(lobby.get('r-stale00000001')).toBeUndefined();

		// And it must not come back at the next boot, which is the half that
		// makes this a fix rather than a filter on the list.
		await new Promise((r) => setTimeout(r, 50));
		const rebooted = await openLobby({ dir, now: () => now });
		expect(rebooted.list().map((r) => r.id)).toEqual(['r-fresh00000002']);
	});

	it('keeps a room that was touched inside the window, and a brand new one', async () => {
		const dir = await tempDir();
		let clock = 3_000_000_000_000;
		const lobby = await openLobby({ dir, now: () => clock });
		const made = lobby.create(ALICE, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);

		// A room made this instant must never be swept by the sweep that runs
		// at boot moments later.
		expect(lobby.sweep()).toEqual([]);

		// Still inside the window after most of it has passed.
		clock += CASUAL_ROOM_IDLE_MS - 1;
		expect(lobby.sweep()).toEqual([]);
		expect(lobby.list()).toHaveLength(1);

		// A join is a touch: it resets the clock rather than ageing out under
		// somebody who just arrived.
		if (!made.ok) return;
		lobby.join(made.room.id, BOB);
		clock += CASUAL_ROOM_IDLE_MS - 1;
		expect(lobby.sweep()).toEqual([]);

		clock += 2;
		expect(lobby.sweep()).toEqual([made.room.id]);
		expect(lobby.list()).toEqual([]);
	});
});

/*
 * The operator, 2026-10-29: "non-tournament rooms should close after being idle for 8hrs. do not
 * close rooms that have a game in progress." A tournament room keeps its twelve hours, and a room
 * with a live match on any table is never swept, whatever its idle age.
 */
describe('Lobby.sweep: eight hours for a room that is not a tournament, never while a game is on', () => {
	async function constructed(opts: { tournament?: boolean } = {}) {
		let clock = 5_000_000_000_000;
		const lobby = await openLobby({ dir: await tempDir(), now: () => clock });
		const made = lobby.create(ALICE, { name: 'kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		if (opts.tournament === true) expect(lobby.setSettings(id, ALICE.id, { tournament: true }).ok).toBe(true);
		return { lobby, id, tableId, advance: (ms: number) => void (clock += ms) };
	}

	it('forgets a non-tournament room idle for eight hours', async () => {
		const { lobby, id, advance } = await constructed();
		advance(CASUAL_ROOM_IDLE_MS - 1);
		expect(lobby.sweep()).toEqual([]);
		advance(2);
		expect(lobby.sweep()).toEqual([id]);
		expect(lobby.get(id)).toBeUndefined();
	});

	it('keeps a room idle for eight hours while a match is live on its table — a day, too', async () => {
		const { lobby, id, tableId, advance } = await constructed();
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-long-game')).toBe(true);
		advance(CASUAL_ROOM_IDLE_MS + 1);
		expect(lobby.sweep()).toEqual([]);
		advance(POD_SPARED_MS);
		expect(lobby.sweep()).toEqual([]);
		expect(magicView(lobby.get(id))?.tables[0]?.matchId).toBe('m-long-game');
	});

	it('keeps a tournament room idle for eight hours: its twelve still apply', async () => {
		const { lobby, id, advance } = await constructed({ tournament: true });
		advance(CASUAL_ROOM_IDLE_MS + 1);
		expect(lobby.sweep()).toEqual([]);
		advance(ROOM_IDLE_MS - CASUAL_ROOM_IDLE_MS);
		expect(lobby.sweep()).toEqual([id]);
	});

	it('a forced draw is activity: the idle clock starts again from it', async () => {
		const { lobby, id, tableId, advance } = await constructed();
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-drawn')).toBe(true);
		advance(CASUAL_ROOM_IDLE_MS + 1);
		// The game hit its eight hours and was drawn: the room records it as a drawn game.
		expect(lobby.recordGameResult(id, tableId, { matchId: 'm-drawn', winner: null })).toMatchObject({ ok: true });
		expect(magicView(lobby.get(id))?.tables[0]?.series.games).toEqual([expect.objectContaining({ matchId: 'm-drawn', winner: null })]);
		advance(CASUAL_ROOM_IDLE_MS - 1);
		expect(lobby.sweep()).toEqual([]);
		advance(2);
		expect(lobby.sweep()).toEqual([id]);
	});
});

/*
 * Wave 120 §S2: a classic (non-pod) room's leader's three atomic ops now reach its one table too,
 * no longer the plain `not-draft` every seat op answered before — through the same table
 * `gameSeatsOf`'s non-pod branch already reads, never a second, disconnected lineup.
 * `botReplacesHuman` still refuses it (`'no-bot-seat'`, a truthful, specific reason rather than the
 * generic `not-draft`): a classic table has no AI-occupies-a-seat idea of its own.
 */
describe("a 1v1 room's leader removes a seated opponent, lowers the table's seat count, or is refused the AI replace (wave 120 §S2)", () => {
	async function seatedTable() {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
		// `RoomView.seats` is `gameSeatsOf`'s non-pod branch — the table's own occupants, not a
		// second, disconnected lineup — so this reads the same as `tables[0].players` above.
		expect(magicView(lobby.get(id))?.tables[0]?.players.map((p) => p.memberId)).toEqual([ALICE.id, BOB.id]);
		expect(lobby.get(id)?.seats).toEqual([ALICE.id, BOB.id]);
		return { lobby, id, tableId };
	}

	it("removeFromSeat evicts the opponent from the table, to the spectator row, still a member", async () => {
		const { lobby, id } = await seatedTable();
		expect(lobby.removeFromSeat(id, ALICE.id, BOB.id)).toMatchObject({ ok: true });
		expect(magicView(lobby.get(id))?.tables[0]?.players.map((p) => p.memberId)).toEqual([ALICE.id]);
		expect(lobby.roleOf(id, BOB.id)).toBe('spectator');
		expect(lobby.isMember(id, BOB.id)).toBe(true);
		// Idempotent: Bob already holds no seat.
		expect(lobby.removeFromSeat(id, ALICE.id, BOB.id)).toMatchObject({ ok: true });
		// Only the leader.
		expect(lobby.removeFromSeat(id, BOB.id, ALICE.id)).toEqual({ ok: false, reason: 'not-leader' });
	});

	it("removeFromSeat refuses not-draft once the table plays a live match — nothing here unseats a live opponent", async () => {
		const { lobby, id, tableId } = await seatedTable();
		expect(lobby.setTableMatch(id, tableId, 'm-live')).toBe(true);
		expect(lobby.removeFromSeat(id, ALICE.id, BOB.id)).toEqual({ ok: false, reason: 'not-draft' });
	});

	it('lowerSeatCapacity reaches the table too — a no-op at the floor (a 1v1 table never has more than two), refused below it', async () => {
		const { lobby, id } = await seatedTable();
		expect(lobby.lowerSeatCapacity(id, ALICE.id, 2)).toMatchObject({ ok: true, evicted: [] });
		expect(magicView(lobby.get(id))?.tables[0]?.players.map((p) => p.memberId)).toEqual([ALICE.id, BOB.id]);
		expect(lobby.lowerSeatCapacity(id, ALICE.id, 1)).toEqual({ ok: false, reason: 'too-few' });
	});

	it('botReplacesHuman refuses a classic room truthfully (no-bot-seat) — never the plain not-draft, which would say this room does not seat through game seats at all', async () => {
		const { lobby, id } = await seatedTable();
		expect(lobby.botReplacesHuman(id, ALICE.id, 0)).toEqual({ ok: false, reason: 'no-bot-seat' });
	});

	it("sitSeat/standSeat/aiSeat/closeSeat stay not-draft for a classic room exactly as before — extraSeatTarget never widens them", async () => {
		const { lobby, id } = await seatedTable();
		expect(lobby.sitSeat(id, ALICE.id)).toEqual({ ok: false, reason: 'not-draft' });
		expect(lobby.standSeat(id, ALICE.id)).toEqual({ ok: false, reason: 'not-draft' });
		expect(lobby.aiSeat(id, ALICE.id, 0, true)).toEqual({ ok: false, reason: 'not-draft' });
		expect(lobby.closeSeat(id, ALICE.id, 0, true)).toEqual({ ok: false, reason: 'not-draft' });
	});
});

/* ── a match outlives the process that started it ───────────────────── */

describe("a restored room keeps its match", () => {
	it('restores the matchId written before the restart', async () => {
		const dir = await tempDir();
		// The operator's room at 01:49Z on 2026-10-17: mid-game when the deploy
		// restarted the server, and play adopted the match a moment later.
		writeFixtureRoom(dir, 'r-played0000001', legacyApp({ name: 'test 1v1', matchId: 'm-b2853c882395' }));

		const lobby = await openLobby({ dir });
		expect(magicView(lobby.get('r-played0000001'))?.matchId).toBe('m-b2853c882395');
		expect(lobby.list()[0]?.matchId).toBe('m-b2853c882395');
	});
});

/* ── readiness, which is what a draft starts on ──────────────────────── */

describe('Lobby.setReady', () => {
	it('persists a member’s flag, reads it back, and refuses a non-member', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const id = made.room.id;
		// A new member starts not ready, and says so in the view every client reads.
		expect(made.room.members.map((m) => m.ready)).toEqual([false]);

		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.setReady(id, ALICE.id, true)).toBe(true);
		expect(lobby.get(id)?.members.map((m) => m.ready)).toEqual([true, false]);

		// Nobody who is not a member of this room may set a flag in it, and
		// neither may anyone against a room that does not exist.
		expect(lobby.setReady(id, CAROL.id, true)).toBe(false);
		expect(lobby.setReady('r-000000000000', ALICE.id, true)).toBe(false);
		expect(lobby.get(id)?.members.map((m) => m.ready)).toEqual([true, false]);

		// It is a flag, not a latch.
		expect(lobby.setReady(id, ALICE.id, false)).toBe(true);
		expect(lobby.get(id)?.members.map((m) => m.ready)).toEqual([false, false]);

		// And it survives a restart: a deploy mid-lobby does not make everybody
		// click again.
		expect(lobby.setReady(id, BOB.id, true)).toBe(true);
		const second = await openLobby({ dir });
		expect(second.get(id)?.members.map((m) => [m.id, m.ready])).toEqual([
			[ALICE.id, false],
			[BOB.id, true],
		]);
	});
});

describe('Lobby.startDraft', () => {
	it('refuses all four ways: no room, not a member, not a draft, not everyone ready', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		expect(lobby.startDraft('r-000000000000', ALICE.id)).toEqual({ ok: false, reason: 'no-room' });

		const draft = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		const table = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(draft.ok && table.ok).toBe(true);
		if (!draft.ok || !table.ok) return;

		// Not a member. CAROL never joined.
		expect(lobby.startDraft(draft.room.id, CAROL.id)).toEqual({ ok: false, reason: 'not-member' });
		// Not a draft. A constructed room starts through the tables API.
		expect(lobby.setReady(table.room.id, ALICE.id, true)).toBe(true);
		expect(lobby.startDraft(table.room.id, ALICE.id)).toEqual({ ok: false, reason: 'not-draft' });
		// Nobody ready at all.
		expect(lobby.startDraft(draft.room.id, ALICE.id)).toEqual({ ok: false, reason: 'not-ready' });
		// One of two ready is not "everyone": BOB has not said yes.
		expect(lobby.join(draft.room.id, BOB).ok).toBe(true);
		expect(lobby.setReady(draft.room.id, ALICE.id, true)).toBe(true);
		expect(lobby.startDraft(draft.room.id, ALICE.id)).toEqual({ ok: false, reason: 'not-ready' });
		// None of those refusals started anything.
		expect(lobby.get(draft.room.id)?.game!.draftStartedAt).toBeNull();

		expect(lobby.setReady(draft.room.id, BOB.id, true)).toBe(true);
		// Everyone seated is ready, and six seats are still open: no deal with an open seat.
		expect(lobby.startDraft(draft.room.id, BOB.id)).toEqual({ ok: false, reason: 'not-ready' });
		fillWithAi(lobby, draft.room.id, ALICE.id);
		approvePlan(lobby, draft.room.id);
		const started = lobby.startDraft(draft.room.id, BOB.id);
		expect(started.ok).toBe(true);
		// ANY member may start it, not only the leader: both browsers ask and the
		// server answers one start to both.
		if (!started.ok) return;
		expect(typeof started.room.game!.draftStartedAt).toBe('string');
	});

	/*
	 * Manager, 2026-10-22: "it shouldn't even get to the drafting stage" is a
	 * SERVER rule, not a UI one — B's Start button being disabled on a bad
	 * verdict proves nothing about a direct POST. Everyone seated and ready
	 * is necessary but not sufficient: the room's plan must also have passed
	 * its check.
	 */
	it('refuses to start a pod whose plan has no verdict yet — a check still running, or never run', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await readyToStart(lobby, [ALICE]);
		// No approvePlan: the Settled default's `planVerdict` is still null — no
		// checkPlan is wired on this lobby, so nothing ever set one.
		expect(lobby.get(id)?.game!.pod?.verdict).toBeNull();
		expect(lobby.startDraft(id, ALICE.id)).toEqual({ ok: false, reason: 'plan-not-ready' });
		expect(lobby.get(id)?.game!.draftStartedAt).toBeNull();
	});

	it('refuses to start a pod whose plan verdict is refused', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await readyToStart(lobby, [ALICE]);
		const room = lobby.get(id);
		if (room === undefined) throw new Error('room missing');
		const plan = room.game!.pod!.plan;
		if (plan === null) throw new Error('a draft room pod has a plan');
		const refusal = lobby.setPodPlan(id, room.leader, plan, { ok: false, unplayable: ['Not A Real Card'], missingText: [] });
		// setPodPlan itself refuses a bad verdict (409 { verdict } at the route) —
		// the room's planVerdict is still null, the same as never having checked.
		expect(refusal.ok).toBe(false);
		expect(lobby.startDraft(id, ALICE.id)).toEqual({ ok: false, reason: 'plan-not-ready' });
	});

	it('starts once the plan verdict is ok — approvePlan is the one thing this gate needed', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await readyToStart(lobby, [ALICE]);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
	});

	it('starts for real once a BACKGROUND check (no PUT at all) lands the verdict', async () => {
		const dir = await tempDir();
		const checkPlan = async (): Promise<PoolVerdict> => ({ ok: true, cards: 1 });
		const lobby = await openLobby({ dir, checkPlan });
		const id = await readyToStart(lobby, [ALICE]);
		await vi.waitFor(() => expect(lobby.get(id)?.game!.pod?.verdict).toEqual({ ok: true, cards: 1 }));
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
	});

	it('starts for one member who readied alone, with the AI in every other seat', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await startedDraft(lobby, [ALICE]);
		const room = lobby.get(id);
		expect(room?.members).toHaveLength(1);
		expect(Date.parse(String(room?.game!.draftStartedAt))).not.toBeNaN();
	});

	it('is idempotent: a second call answers ok and does not re-stamp the start', async () => {
		let clock = 1_800_000_000_000;
		const lobby = await openLobby({ dir: await tempDir(), now: () => clock });
		const id = await startedDraft(lobby, [ALICE, BOB]);
		const first = lobby.get(id)?.game!.draftStartedAt;

		clock += 60_000;
		const again = lobby.startDraft(id, BOB.id);
		expect(again.ok).toBe(true);
		if (!again.ok) return;
		expect(again.room.game!.draftStartedAt).toBe(first);

		// Even after somebody stands down mid-draft, which is what makes the
		// idempotence check have to come BEFORE the readiness check.
		expect(lobby.setReady(id, BOB.id, false)).toBe(true);
		const third = lobby.startDraft(id, ALICE.id);
		expect(third.ok).toBe(true);
		if (!third.ok) return;
		expect(third.room.game!.draftStartedAt).toBe(first);
	});
});

describe('Lobby.setGameType and readiness', () => {
	it('clears every ready flag, because readiness is readiness for a particular game', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		expect(lobby.setReady(made.room.id, ALICE.id, true)).toBe(true);
		expect(lobby.setReady(made.room.id, BOB.id, true)).toBe(true);

		const switched = lobby.setGameType(made.room.id, ALICE.id, 'constructed-1v1');
		expect(switched.ok).toBe(true);
		if (!switched.ok) return;
		// Including the leader who made the change.
		expect(switched.room.members.map((m) => m.ready)).toEqual([false, false]);
		expect(lobby.get(made.room.id)?.members.map((m) => m.ready)).toEqual([false, false]);
		// Cleared on disk too, not only in memory.
		const second = await openLobby({ dir });
		expect(second.get(made.room.id)?.members.map((m) => m.ready)).toEqual([false, false]);
	});

	it('refuses to change the game type while a draft is running', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await startedDraft(lobby, [ALICE]);
		expect(lobby.setGameType(id, ALICE.id, 'constructed-1v1')).toEqual({ ok: false, reason: 'draft-started' });
		// The room is untouched: still a draft, still started, still ready.
		expect(lobby.get(id)?.gameType).toBe('draft');
		expect(lobby.get(id)?.game!.draftStartedAt).not.toBeNull();
		expect(lobby.get(id)?.members.map((m) => m.ready)).toEqual([true]);
	});
});

/* ── a live draft is not swept, and survives a restart ──────────────── */

describe('a draft that has started', () => {
	it('is spared by the sweep, however long the lobby has sat untouched', async () => {
		const dir = await tempDir();
		let clock = 4_000_000_000_000;
		const lobby = await openLobby({ dir, now: () => clock });
		const drafting = await startedDraft(lobby, [ALICE]);
		const idle = lobby.create(BOB, { name: 'nobody here', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(idle.ok).toBe(true);
		if (!idle.ok) return;

		// A pod runs for the better part of an hour with nobody touching the
		// lobby; a forty-minute draft is well inside the window, so push the
		// clock past it entirely.
		clock += ROOM_IDLE_MS + 1;
		expect(lobby.sweep()).toEqual([idle.room.id]);
		expect(lobby.list().map((r) => r.id)).toEqual([drafting]);
		expect(lobby.get(drafting)?.game!.draftStartedAt).not.toBeNull();
		// A pod survives restarts, so the spare ends with its age: a day on, it ages out like any room.
		clock += POD_SPARED_MS;
		expect(lobby.sweep()).toEqual([drafting]);
	});

	// The audit of 2026-10-19: every deploy wiped a running pod, though the draft
	// itself has been on disk since P6 (`draftRooms.ts`'s snapshots).
	it('resumes after a restart — the draft, who pressed Play, and the rounds', async () => {
		const dir = await tempDir();
		const checks = fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id]) });
		const first = await openLobby({ dir });
		const made = first.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(first.join(id, BOB).ok).toBe(true);
		expect(first.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(first.sitSeat(id, BOB.id, 1).ok).toBe(true);
		for (const m of [ALICE, BOB]) expect(first.setReady(id, m.id, true)).toBe(true);
		fillWithAi(first, id, ALICE.id);
		approvePlan(first, id);
		expect(first.startDraft(id, ALICE.id).ok).toBe(true);
		wireChecks(first, checks);
		first.podDraftDone(id);
		expect(first.get(id)?.game!.pod?.phase).toBe('rounds');
		expect(first.playPod(id, ALICE.id).ok).toBe(true);

		// Mid-build: the round, its pairing and Alice's Play survive.
		const second = await openLobby({ dir });
		wireChecks(second, checks);
		expect(second.get(id)?.game!.draftStartedAt).not.toBeNull();
		expect(second.get(id)?.game!.pod).toMatchObject({ phase: 'rounds', round: 1 });
		expect(humansBuilt(second, id)).toEqual([ALICE.id]);
		expect(second.get(id)?.game!.pod?.pairings).toEqual(first.get(id)?.game!.pod?.pairings);
		expect(second.playPod(id, BOB.id).ok).toBe(true);

		// Mid-rounds: everyone's Play comes back too.
		const third = await openLobby({ dir });
		wireChecks(third, checks);
		expect(third.get(id)?.game!.pod).toMatchObject({ phase: 'rounds', round: 1 });
		expect(humansBuilt(third, id)).toEqual([ALICE.id, BOB.id]);
		expect(third.get(id)?.game!.pod?.pairings).toEqual(second.get(id)?.game!.pod?.pairings);
		expect(third.releaseLostDrafts(() => true)).toEqual([]);
	});

	it('goes back to its lobby, ready flags intact, when its draft did not come back', async () => {
		const dir = await tempDir();
		const first = await openLobby({ dir });
		const id = await startedDraft(first, [ALICE, BOB]);

		const second = await openLobby({ dir });
		expect(second.releaseLostDrafts(() => false)).toEqual([id]);
		expect(second.get(id)?.game!.draftStartedAt).toBeNull();
		expect(second.get(id)?.members.map((m) => m.ready)).toEqual([true, true]);
		expect(second.get(id)?.gameType).toBe('draft');
		// Released on disk too, and sweepable again, so sparing a live draft cannot make a room immortal.
		const third = await openLobby({ dir, now: () => Date.now() + ROOM_IDLE_MS + 1 });
		expect(third.get(id)?.game!.draftStartedAt).toBeNull();
		expect(third.sweep()).toEqual([id]);
	});
});

/*
 * A room's pool is a frozen era OR a drafted pool, and one string carries both
 * (wave 26 §F).
 *
 * The discrimination is a colon, and it can never be ambiguous: `ROOM_ID_RE`
 * allows no colon, so no pod id and no era date can be read as the other. The
 * validation is the part worth pinning — a stored `draft:` followed by anything
 * a room id is not resolves to NO pod rather than reaching the draft registry as
 * a key.
 */
describe('a drafted pool id', () => {
	it('round-trips a pod id and nothing else', () => {
		expect(draftPoolId('amber-lantern-k7q4')).toBe('draft:amber-lantern-k7q4');
		expect(draftIdOfPool('draft:amber-lantern-k7q4')).toBe('amber-lantern-k7q4');
		// A frozen era is not a drafted pool, and every real era id answers so.
		for (const era of POOLS) expect(draftIdOfPool(era)).toBeNull();
	});

	it('refuses anything a room id is not, rather than handing it on as a key', () => {
		for (const bad of [
			'draft:',
			'draft:../../etc/passwd',
			'draft:Amber-Lantern',
			'draft:has space',
			'draft:draft:x',
			`draft:${'x'.repeat(41)}`,
		]) {
			expect(draftIdOfPool(bad), bad).toBeNull();
		}
		// And a name that merely starts with the word is not a drafted pool either.
		expect(draftIdOfPool('drafted-2011-07-01')).toBeNull();
	});
});

/*
 * The avatar a friend picked in watchparty's room (item 4 of the 2026-09-28 play
 * test: *"i noticed you're still not pulling in the watchparty selected avatars.
 * why not?"*).
 *
 * `@wolffm/rooms-protocol` types the field `avatarId?: string | null`, which is
 * THREE states, and they do not mean the same thing:
 *
 *   absent  the member never set one
 *   null    it was explicitly cleared upstream
 *   string  a real character id
 *
 * The rule this lobby settled on, and the reason it is a test rather than a
 * comment: **three states in, two states out.** `setAvatar` accepts all three —
 * a string sets, `null` clears, and `''`/whitespace/over-long read as a clear —
 * and every view it answers with carries either a non-blank string or NO KEY AT
 * ALL. `null` collapses to absent because to anything drawing a face they are
 * the same instruction, and an EMPTY STRING must never leave here: it survives a
 * `!== undefined` check and then resolves to a sprite URL ending `square_.png`.
 *
 * `toHaveProperty` rather than `toBeUndefined`, throughout. These are in-process
 * `RoomView` objects, and `avatarId: undefined` satisfies `toBeUndefined()` while
 * being precisely the shape that makes an object reader and a JSON reader
 * disagree about whether the member has an avatar.
 */
describe('a member\'s avatar', () => {
	const avatarOf = (room: RoomView | undefined, memberId: string) =>
		room?.members.find((m) => m.id === memberId);

	it('is none on joining: a room hands nobody a character, and the one set is on every view of the room', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		// Their character is their account's (`people.ts`), written once it is read; until then, none.
		expect(made.room.members[0]).not.toHaveProperty('avatarId');
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		expect(lobby.join(made.room.id, CAROL).ok).toBe(true);
		for (const m of lobby.get(made.room.id)?.members ?? []) expect(m, m.id).not.toHaveProperty('avatarId');

		expect(lobby.setAvatar(made.room.id, ALICE.id, 'wanderer')).toBe(true);
		expect(avatarOf(lobby.get(made.room.id), ALICE.id)?.avatarId).toBe('wanderer');
		// `list()` and `get()` are two builders of the same view; the field has to
		// be on both or the front page and the room screen disagree.
		expect(avatarOf(lobby.list()[0], ALICE.id)?.avatarId).toBe('wanderer');
		expect(avatarOf(lobby.get(made.room.id), BOB.id)).not.toHaveProperty('avatarId');
	});

	it('is the account\'s: prefs-api\'s character for each member as they arrive, drawn and kept by prefs-api for one who never picked, the same in every room', async () => {
		const prefs = createPrefsRowsStandIn({ app: 'cardtable', serviceKey: 'k', userOfKey: (k) => (k === 'alice' ? ALICE.userId : null), nameOf: (id) => [ALICE, BOB].find((c) => c.userId === id)?.name ?? null, draw: () => 0.99 });
		prefs.handle('PUT', '/api/v1/_stand-in/avatar', { key: null }, { userKey: 'alice', avatar: { source: 'sprite', sprite: 'wanderer', name: ALICE.name } });
		const people = createPeople({ baseUrl: 'https://prefs.test', serviceKey: 'k', log: () => undefined, fetch: standInFetch(prefs, 'https://prefs.test') });
		const lobby = await openLobby({ dir: await tempDir() });
		const accounts = attachPeople(lobby, people);
		const arrive = async (roomId: string, caller: typeof ALICE) => accounts.arrived(roomId, caller.id, caller.userId);
		try {
			const first = lobby.create(ALICE, { name: 'First', gameType: 'constructed-1v1', clientMode: 'builtin' });
			const second = lobby.create(BOB, { name: 'Second', gameType: 'constructed-1v1', clientMode: 'builtin' });
			if (!first.ok || !second.ok) throw new Error('create failed');
			expect(lobby.join(first.room.id, BOB).ok).toBe(true);
			await arrive(first.room.id, ALICE);
			await arrive(first.room.id, BOB);
			await arrive(second.room.id, BOB);
			// Alice's own pick; Bob never picked, so prefs-api drew him one and keeps it: the same in both rooms.
			expect(avatarOf(lobby.get(first.room.id), ALICE.id)?.avatarId).toBe('wanderer');
			expect(avatarOf(lobby.get(first.room.id), BOB.id)?.avatarId).toBe(AVATAR_POOL.at(-1));
			expect(avatarOf(lobby.get(second.room.id), BOB.id)?.avatarId).toBe(AVATAR_POOL.at(-1));
		} finally {
			accounts.stop();
		}
	});

	it('tells a subscriber when it CHANGES, and stays quiet for a re-assert (Q6)', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Live', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const heard: unknown[] = [];
		const off = lobby.onAvatarChange((c) => heard.push(c));
		lobby.setAvatar(made.room.id, ALICE.id, 'mage');
		lobby.setAvatar(made.room.id, ALICE.id, 'mage');
		lobby.setAvatar(made.room.id, ALICE.id, null);
		expect(heard).toEqual([
			{ roomId: made.room.id, memberId: ALICE.id, avatarId: 'mage' },
			{ roomId: made.room.id, memberId: ALICE.id, avatarId: null },
		]);
		off();
		lobby.setAvatar(made.room.id, ALICE.id, 'rogue');
		expect(heard).toHaveLength(2);
	});

	it('is each member\'s own — setting one leaves everybody else alone', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Two of us', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);

		expect(lobby.setAvatar(made.room.id, ALICE.id, 'sage')).toBe(true);
		expect(lobby.setAvatar(made.room.id, BOB.id, 'rogue')).toBe(true);
		expect(avatarOf(lobby.get(made.room.id), BOB.id)?.avatarId).toBe('rogue');
		expect(avatarOf(lobby.get(made.room.id), ALICE.id)?.avatarId).toBe('sage');
	});

	it('may be the same as another member\'s: one account\'s character never moves another\'s', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Twins', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.setAvatar(id, ALICE.id, 'sage')).toBe(true);
		const heard: unknown[] = [];
		lobby.onAvatarChange((c) => heard.push(c));
		expect(lobby.setAvatar(id, BOB.id, 'sage')).toBe(true);
		expect(lobby.get(id)?.members.map((m) => m.avatarId)).toEqual(['sage', 'sage']);
		expect(heard).toEqual([{ roomId: id, memberId: BOB.id, avatarId: 'sage' }]);
	});

	it('is not saved: after a restart a member wears none until their account is read again (R12)', async () => {
		const dir = await tempDir();
		const first = await openLobby({ dir });
		const made = first.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		expect(first.join(made.room.id, BOB).ok).toBe(true);
		expect(first.setAvatar(made.room.id, ALICE.id, 'knight')).toBe(true);

		const saved = (await new FileRoomStore(dir).load(made.room.id))!;
		expect(JSON.stringify(saved)).not.toContain('knight');
		const second = await openLobby({ dir });
		expect(avatarOf(second.get(made.room.id), ALICE.id)).not.toHaveProperty('avatarId');
		expect(avatarOf(second.get(made.room.id), BOB.id)).not.toHaveProperty('avatarId');
		// Her account is read again (the boot's sweep), and she wears it.
		expect(second.setAvatar(made.room.id, ALICE.id, 'knight')).toBe(true);
		expect(avatarOf(second.get(made.room.id), ALICE.id)?.avatarId).toBe('knight');
	});

	it('a Gauntlet saves no member player’s name; read back, it names them as the room does now (R12)', async () => {
		const dir = await tempDir();
		const first = await openLobby({ dir });
		const made = first.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const g = { ...newGauntlet(), players: [{ memberId: ALICE.id, name: ALICE.name }, { memberId: null, name: 'Ajani' }] as [GauntletPlayer, GauntletPlayer] };
		expect(first.setGauntlet(made.room.id, g)).toBe(true);
		expect(first.gauntlet(made.room.id)?.players?.map((p) => p.name)).toEqual([ALICE.name, 'Ajani']);
		expect(JSON.stringify(await new FileRoomStore(dir).load(made.room.id))).not.toContain(`"${ALICE.name}"`);

		const second = await openLobby({ dir });
		expect(second.gauntlet(made.room.id)?.players?.map((p) => p.name)).toEqual([UNNAMED, 'Ajani']);
		second.rename({ id: ALICE.id, name: 'Alicia' });
		expect(second.gauntlet(made.room.id)?.players?.map((p) => p.name)).toEqual(['Alicia', 'Ajani']);
	});

	it('folds null and every blank spelling to ABSENT, never to an empty string', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const id = made.room.id;

		for (const blank of ['', '   ', '\t', 'x'.repeat(AVATAR_ID_MAX + 1)]) {
			expect(lobby.setAvatar(id, ALICE.id, blank), blank).toBe(true);
			expect(avatarOf(lobby.get(id), ALICE.id), blank).not.toHaveProperty('avatarId');
		}

		// And `null` on a member who HAS one clears it back to absent rather than
		// to a third state — the whole reason this collapse is a decision and not
		// an oversight.
		expect(lobby.setAvatar(id, ALICE.id, 'mage')).toBe(true);
		expect(avatarOf(lobby.get(id), ALICE.id)?.avatarId).toBe('mage');
		expect(lobby.setAvatar(id, ALICE.id, null)).toBe(true);
		expect(avatarOf(lobby.get(id), ALICE.id)).not.toHaveProperty('avatarId');
	});

	it('is trimmed, and is NOT checked against watchparty\'s eight characters', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		expect(lobby.setAvatar(made.room.id, ALICE.id, '  cleric  ')).toBe(true);
		expect(avatarOf(lobby.get(made.room.id), ALICE.id)?.avatarId).toBe('cleric');

		// A ninth character watchparty adds must reach our seats rather than be
		// dropped by a list nobody remembered to update. Their own schema is
		// `z.string().min(1).max(32)`, not an enum, and so is this.
		expect(lobby.setAvatar(made.room.id, ALICE.id, 'necromancer')).toBe(true);
		expect(avatarOf(lobby.get(made.room.id), ALICE.id)?.avatarId).toBe('necromancer');
		expect(lobby.setAvatar(made.room.id, ALICE.id, 'x'.repeat(AVATAR_ID_MAX))).toBe(true);
		expect(avatarOf(lobby.get(made.room.id), ALICE.id)?.avatarId).toBe('x'.repeat(AVATAR_ID_MAX));
	});

	it('refuses a room that does not exist and a caller who is not a member', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		expect(lobby.setAvatar('r-nosuchroom', ALICE.id, 'mage')).toBe(false);
		expect(lobby.setAvatar(made.room.id, CAROL.id, 'mage')).toBe(false);
		// Nothing was invented for the non-member either.
		expect(lobby.get(made.room.id)?.members.map((m) => m.id)).toEqual([ALICE.id]);
	});

	it('a restored member keeps their userId, is UNNAMED and wears no character until their account is read again', async () => {
		const dir = await tempDir();
		// What an older build wrote: a name and a picked avatar beside the id. Neither is read back (R12).
		const snapshot = {
			storeVersion: STORE_VERSION,
			roomId: 'r-restored',
			roomKey: 'r-restored',
			lastEventSeq: 0,
			createdAt: 1_700_000_000_000,
			updatedAt: 1_700_000_000_000,
			members: [
				{ participantId: ALICE.id, accountId: ALICE.userId, joinedAt: 1, lastSeen: 1, name: ALICE.name, avatarId: 'rogue', app: null },
				{ participantId: BOB.id, accountId: BOB.userId, joinedAt: 2, lastSeen: 2, name: BOB.name, avatarId: '', app: null },
			],
			usedAvatars: [],
			seats: createSeatTable(null),
			app: legacyApp(),
			appVersion: 1,
		} as unknown as RoomSnapshot;
		new FileRoomStore(dir).saveSync(snapshot);

		const lobby = await openLobby({ dir });
		const room = lobby.get('r-restored');
		expect(room?.members.map((m) => m.name)).toEqual([UNNAMED, UNNAMED]);
		for (const m of room?.members ?? []) expect(m, m.id).not.toHaveProperty('avatarId');
		// Alice's next request names her; the next save still writes no name, and keeps her userId.
		lobby.rename({ id: ALICE.id, name: ALICE.name });
		expect(lobby.get('r-restored')?.members[0]?.name).toBe(ALICE.name);
		expect(lobby.setReady('r-restored', ALICE.id, false)).toBe(true);
		await lobby.flushed();
		const saved = (await new FileRoomStore(dir).load('r-restored'))!;
		expect(saved.members[0]).toEqual({ participantId: ALICE.id, accountId: ALICE.userId, joinedAt: 1, lastSeen: 1, app: null });
		expect(JSON.stringify(saved)).not.toContain(`"${ALICE.name}"`);
	});
});

describe('a rename or an avatar change', () => {
	it('is told to the room and writes nothing: neither is stored, and the room keeps its age', async () => {
		const dir = await tempDir();
		let now = 1_000;
		const lobby = await openLobby({ dir, now: () => now });
		const made = lobby.create(ALICE, { name: 'Ageing', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('not made');
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		await lobby.flushed();
		const before = (await new FileRoomStore(dir).load(id))!;
		const told: string[] = [];
		lobby.onChange((roomId) => told.push(roomId));

		now = 9_000;
		lobby.rename({ id: ALICE.id, name: 'alice, renamed' });
		expect(lobby.setAvatar(id, BOB.id, 'wanderer')).toBe(true);
		await lobby.flushed();

		expect(told).toEqual([id, id]);
		expect(lobby.get(id)?.members.find((m) => m.id === ALICE.id)?.name).toBe('alice, renamed');
		const after = (await new FileRoomStore(dir).load(id))!;
		expect(after.updatedAt).toBe(before.updatedAt);
		expect(after).toEqual(before);
	});
});

describe('a member\'s look', () => {
	const LOOK = { picture: 'https://cdn.discordapp.com/avatars/1/a.png', cosmetics: { overlay: 'overlay.halo' } };

	it('is on every view of the room, is nobody else\'s, and a change is told to the room and its matches', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Dressed', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.usersOf(id)).toEqual([
			{ memberId: ALICE.id, userId: ALICE.userId },
			{ memberId: BOB.id, userId: BOB.userId },
		]);
		lobby.setAvatar(id, ALICE.id, 'sage');
		const changed: string[] = [];
		const told: unknown[] = [];
		lobby.onChange((roomId) => changed.push(roomId));
		lobby.onAvatarChange((c) => told.push(c));

		expect(lobby.setLook(id, ALICE.id, LOOK)).toBe(true);
		expect(lobby.get(id)?.members.find((m) => m.id === ALICE.id)?.look).toEqual(LOOK);
		expect(lobby.list()[0]?.members.find((m) => m.id === ALICE.id)?.look).toEqual(LOOK);
		expect(lobby.get(id)?.members.find((m) => m.id === BOB.id)).not.toHaveProperty('look');
		expect([changed, told]).toEqual([[id], [{ roomId: id, memberId: ALICE.id, avatarId: 'sage' }]]);

		// The same look again changes nothing and tells nobody.
		lobby.setLook(id, ALICE.id, { cosmetics: { overlay: 'overlay.halo' }, picture: LOOK.picture });
		expect(changed).toHaveLength(1);

		lobby.setLook(id, ALICE.id, undefined);
		expect(lobby.get(id)?.members.find((m) => m.id === ALICE.id)).not.toHaveProperty('look');
		expect(changed).toHaveLength(2);
		expect(lobby.setLook(id, 'fk:nobody', LOOK)).toBe(false);
	});

	it('is the person\'s, not the room\'s: a reopened room has none until it is looked up again', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Kept', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		lobby.setLook(made.room.id, ALICE.id, LOOK);
		lobby.setReady(made.room.id, ALICE.id, true);
		const reopened = await openLobby({ dir });
		expect(reopened.get(made.room.id)?.members[0]).not.toHaveProperty('look');
	});
});

/* ── R16: a table lets go of a finished match, and a member can leave ───── */

describe('Lobby.releaseTableMatch', () => {
	it('clears matchId and un-readies only the table\'s own seated members, keeping their table state (the deck a Rematch plays) — idempotent, false only for no such room or table', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'streamed' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		for (const who of [ALICE, BOB]) {
			expect(lobby.setPlayerState(id, who.id, { v: 1, deck: 'mono-red' })).toBe(true);
			expect(lobby.sit(id, tableId, who.id) && lobby.setSeatReady(id, tableId, who.id, true)).toBe(true);
		}
		expect(lobby.setTableMatch(id, tableId, 'm-finished')).toBe(true);
		expect(lobby.seats(id, tableId).map((s) => s.ready), 'the start spends both Readys').toEqual([false, false]);
		expect(lobby.setSeatReady(id, tableId, ALICE.id, true)).toBe(true);

		expect(lobby.releaseTableMatch('r-000000000000', tableId)).toBe(false);
		expect(lobby.releaseTableMatch(id, 'not-a-table')).toBe(false);
		expect(lobby.releaseTableMatch(id, tableId)).toBe(true);

		expect(magicView(lobby.get(id))?.matchId).toBeNull();
		expect(lobby.seats(id, tableId)).toEqual([
			{ memberId: ALICE.id, ready: false, seat: 0 },
			{ memberId: BOB.id, ready: false, seat: 1 },
		]);
		// The table state is opaque here and kept whole.
		expect(lobby.playerState(id, ALICE.id)).toEqual({ v: 1, deck: 'mono-red' });
		expect(lobby.playerState(id, BOB.id)).toEqual({ v: 1, deck: 'mono-red' });
		// Nothing else about the room moved — not even the field this exists to
		// prove is immutable everywhere else.
		expect(lobby.get(id)?.game!.clientMode).toBe('streamed');

		// Idempotent: a table with no match left to release does nothing and
		// still answers true.
		expect(lobby.releaseTableMatch(id, tableId)).toBe(true);

		// Persisted, so a restart does not resurrect the finished match.
		const second = await openLobby({ dir });
		expect(magicView(second.get(id))?.matchId).toBeNull();
	});

	it('un-readies only the FINISHED table\'s members, not a second table\'s, in the same room', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Big room', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const table1 = made.room.tables[0]!.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.join(id, CAROL).ok).toBe(true);
		const added = lobby.addTable(id, ALICE.id);
		expect(added.ok).toBe(true);
		if (!added.ok) return;
		const table2 = added.table.id;

		expect(lobby.sit(id, table1, ALICE.id) && lobby.sit(id, table1, BOB.id)).toBe(true);
		expect(lobby.sit(id, table2, CAROL.id) && lobby.setSeatReady(id, table2, CAROL.id, true)).toBe(true);
		expect(lobby.setTableMatch(id, table1, 'm-table-1')).toBe(true);
		expect(lobby.setSeatReady(id, table1, ALICE.id, true) && lobby.setSeatReady(id, table1, BOB.id, true)).toBe(true);

		expect(lobby.releaseTableMatch(id, table1)).toBe(true);
		expect(lobby.seats(id, table1).map((s) => s.ready)).toEqual([false, false]);
		expect(lobby.seats(id, table2), 'not at the table that released').toEqual([{ memberId: CAROL.id, ready: true, seat: 0 }]);
	});
});

describe('a Constructed series — Bo1, a Rematch converts it to Bo3, and its result is recorded once', () => {
	/** A room with Alice and Bob seated at the first table and game 1 under way; `ended` collects every series result. */
	async function playingTable(opts: { checks?: GameHooks; dir?: string } = {}) {
		const ended: SeriesEnd[] = [];
		const logged: Record<string, unknown>[] = [];
		const lobby = await openLobby({ dir: opts.dir ?? (await tempDir()), onSeriesEnd: (end) => ended.push(end), log: (e) => void logged.push(e) });
		if (opts.checks !== undefined) wireChecks(lobby, opts.checks);
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-game-1')).toBe(true);
		return { lobby, id, tableId, ended, logged };
	}

	it('starts as Bo1 and is done after one game; the result waits for the room to move on', async () => {
		const { lobby, id, tableId, ended } = await playingTable();
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 1, phase: 'playing' });
		expect(lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 })).toMatchObject({ ok: true, phase: 'done' });
		expect(magicView(lobby.get(id))?.tables[0]).toMatchObject({ matchId: null, series: { length: 1, wins: [1, 0], games: [{ matchId: 'm-game-1', winner: 0 }], phase: 'done' } });
		expect(ended).toEqual([]);
	});

	it('a board-state room never converts: its game is settled, and the next start is a series of its own on the scripted board again', async () => {
		const ended: SeriesEnd[] = [];
		const lobby = await openLobby({ dir: await tempDir(), onSeriesEnd: (end) => ended.push(end) });
		const made = lobby.create(ALICE, { name: 'Board', gameType: 'constructed-1v1', clientMode: 'builtin', scenario: 'turn=1\nactiveplayer=human' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(lobby.sit(id, tableId, ALICE.id)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-board-1')).toBe(true);
		lobby.recordGameResult(id, tableId, { matchId: 'm-board-1', winner: 1 });
		expect(lobby.beginSideboarding(id, tableId), 'no Bo3, no sideboard step').toBe(false);
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 1, phase: 'done' });
		expect(ended, 'settled at once: nothing is held open for a Rematch').toHaveLength(1);
	});

	it('`aiConcedes` is a testing room’s only: kept on one and across a restart, read by its table’s live match, dropped at create on any other room', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const seeded = lobby.create(ALICE, { name: 'Testing: walk', gameType: 'constructed-1v1', clientMode: 'builtin', testing: true, aiConcedes: true });
		const plain = lobby.create(BOB, { name: 'Not a testing room', gameType: 'constructed-1v1', clientMode: 'builtin', aiConcedes: true });
		if (!seeded.ok || !plain.ok) throw new Error('create failed');
		for (const [made, who, matchId] of [[seeded, ALICE, 'm-walk-1'], [plain, BOB, 'm-plain-1']] as const) {
			const tableId = made.room.tables[0]!.id;
			lobby.sit(made.room.id, tableId, who.id);
			expect(lobby.setTableMatch(made.room.id, tableId, matchId)).toBe(true);
		}
		expect(lobby.aiConcedesIn('m-walk-1')).toBe(true);
		expect(lobby.aiConcedesIn('m-plain-1')).toBe(false);
		expect(lobby.aiConcedesIn('m-nobody')).toBe(false);
		const reopened = await openLobby({ dir });
		expect(reopened.aiConcedesIn('m-walk-1'), 'restored with the room').toBe(true);
		expect(reopened.aiConcedesIn('m-plain-1')).toBe(false);
		// Every game of the series, not only the first: the next game's match reads the same.
		const tableId = seeded.room.tables[0]!.id;
		reopened.recordGameResult(seeded.room.id, tableId, { matchId: 'm-walk-1', winner: 0 });
		expect(reopened.aiConcedesIn('m-walk-1'), 'a game that ended is no table’s live match').toBe(false);
	});

	/**
	 * A chess clock is 20 minutes a game, not a series (the operator, 2026-11-07, after rhomancer's Bo3
	 * ended on game 2's clock): running out loses that game, and the series goes on to the next.
	 */
	it('a seat whose clock ran out loses that game only: the series goes on', async () => {
		const { lobby, id, tableId, ended } = await playingTable();
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });
		expect(lobby.beginSideboarding(id, tableId)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-game-2')).toBe(true);
		const flagged = { matchId: 'm-game-2', winner: 1 as const, timedOut: true, clockMs: [0, 700_000] as [number, number] };
		lobby.recordGameResult(id, tableId, flagged);
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 3, wins: [1, 1], phase: 'sideboarding' });
		expect(ended, 'nothing settled: game 3 is still to play').toHaveLength(0);
	});

	it("a game's own players are still playing it until the series is settled: the live game, game 1 between games, and nobody else", async () => {
		const { lobby, id, tableId } = await playingTable();
		expect(lobby.join(id, CAROL).ok).toBe(true);
		expect(lobby.stillPlaying('m-game-1', ALICE.id), 'the live game').toBe(true);
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 1 });
		for (const who of [ALICE, BOB]) expect(lobby.stillPlaying('m-game-1', who.id), `${who.name}: a Bo1 a Rematch may still continue`).toBe(true);
		expect(lobby.beginSideboarding(id, tableId)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-game-2')).toBe(true);
		for (const who of [ALICE, BOB]) expect(lobby.stillPlaying('m-game-1', who.id), `${who.name}: game 1 of a Bo3 still under way`).toBe(true);
		expect(lobby.stillPlaying('m-game-1', CAROL.id), 'a member who did not play it').toBe(false);
		expect(lobby.stillPlaying('m-other', ALICE.id), 'a game of no series of hers').toBe(false);
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-2', winner: 1 });
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ phase: 'done' });
		for (const game of ['m-game-1', 'm-game-2']) expect(lobby.stillPlaying(game, ALICE.id), `${game}: the series is settled`).toBe(false);
	});

	it('Rematch converts it in place: Bo3, game 1 kept, 1-0, sideboarding — and game 2 continues the same series', async () => {
		const { lobby, id, tableId, ended } = await playingTable();
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 1 });
		expect(lobby.beginSideboarding(id, tableId)).toBe(true);
		expect(magicView(lobby.get(id))?.tables[0]?.series).toEqual({ length: 3, wins: [0, 1], games: [{ matchId: 'm-game-1', winner: 1 }], phase: 'sideboarding' });
		expect(lobby.beginSideboarding(id, tableId), 'sideboarding, not done: a second press is a no-op').toBe(false);
		expect(lobby.setTableMatch(id, tableId, 'm-game-2')).toBe(true);
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 3, wins: [0, 1], phase: 'playing' });
		expect(lobby.recordGameResult(id, tableId, { matchId: 'm-game-2', winner: 0 })).toMatchObject({ phase: 'sideboarding' });
		expect(ended).toEqual([]);
		expect(lobby.setTableMatch(id, tableId, 'm-game-3')).toBe(true);
		expect(lobby.recordGameResult(id, tableId, { matchId: 'm-game-3', winner: 1 })).toMatchObject({ phase: 'done' });
		expect(ended).toEqual([
			{
				roomId: id,
				tableId,
				mode: 'classic',
				bestOf: 3,
				seats: [
					{ memberId: ALICE.id, name: ALICE.name },
					{ memberId: BOB.id, name: BOB.name },
				],
				wins: [1, 2],
				games: [
					{ matchId: 'm-game-1', winner: 1 },
					{ matchId: 'm-game-2', winner: 0 },
					{ matchId: 'm-game-3', winner: 1 },
				],
				winner: 1,
			},
		]);
		// Recorded once: nothing the room does afterwards records it again.
		expect(lobby.stand(id, tableId, BOB.id)).toBe(true);
		expect(lobby.close(id, ALICE.id).ok).toBe(true);
		expect(ended).toHaveLength(1);
	});

	it('an All Random room’s Bo1 converts on Rematch exactly as a Classic one does', async () => {
		const { lobby, id, tableId } = await playingTable();
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });
		expect(lobby.setMode(id, ALICE.id, { mode: 'random', modeOptions: { pool: 'modern' } }).ok).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-random-1')).toBe(true);
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 1, phase: 'playing' });
		lobby.recordGameResult(id, tableId, { matchId: 'm-random-1', winner: 1 });
		expect(lobby.beginSideboarding(id, tableId)).toBe(true);
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 3, wins: [0, 1], phase: 'sideboarding' });
	});

	it('a finished Bo3’s Rematch is not converted again: the next series starts as Bo1', async () => {
		const { lobby, id, tableId } = await playingTable();
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });
		expect(lobby.beginSideboarding(id, tableId)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-game-2')).toBe(true);
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-2', winner: 0 });
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 3, wins: [2, 0], phase: 'done' });
		expect(lobby.beginSideboarding(id, tableId)).toBe(false);
		expect(lobby.setTableMatch(id, tableId, 'm-game-3')).toBe(true);
		expect(magicView(lobby.get(id))?.tables[0]?.series).toEqual({ length: 1, wins: [0, 0], games: [], phase: 'playing' });
	});

	it('a Bo1 ends as Bo1 when a seat leaves the table, and can no longer be converted', async () => {
		const { lobby, id, tableId, ended } = await playingTable();
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });
		expect(lobby.stand(id, tableId, BOB.id)).toBe(true);
		expect(ended).toEqual([
			expect.objectContaining({ mode: 'classic', bestOf: 1, wins: [1, 0], winner: 0, games: [{ matchId: 'm-game-1', winner: 0 }] }),
		]);
		expect(lobby.sit(id, tableId, BOB.id)).toBe(true);
		expect(lobby.beginSideboarding(id, tableId), 'Bob sitting back down does not revive a recorded series').toBe(false);
		expect(ended).toHaveLength(1);
	});

	it('a Bo1 ends as Bo1 when a player leaves the room', async () => {
		const { lobby, id, tableId, ended } = await playingTable();
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 1 });
		expect(lobby.leave(id, BOB.id).ok).toBe(true);
		expect(ended).toEqual([expect.objectContaining({ bestOf: 1, winner: 1 })]);
	});

	it('a Bo1 ends as Bo1 when a seat no longer holds the deck it played (a deck or format change)', async () => {
		const checks: GameHooks = { ...fakeChecks(), holdsSeriesDeck: (state) => (state as { same?: boolean } | undefined)?.same !== false };
		const { lobby, id, tableId, ended } = await playingTable({ checks });
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });
		expect(lobby.setPlayerState(id, ALICE.id, { same: true })).toBe(true);
		expect(ended).toEqual([]);
		expect(lobby.setPlayerState(id, BOB.id, { same: false })).toBe(true);
		expect(ended).toEqual([expect.objectContaining({ bestOf: 1, winner: 0 })]);
		expect(lobby.beginSideboarding(id, tableId)).toBe(false);
	});

	it('a Bo1 ends as Bo1, under the mode it was played in, when the leader changes the mode — and a Gauntlet’s next series is Bo3', async () => {
		const { lobby, id, tableId, ended } = await playingTable({ checks: { ...fakeChecks(), holdsSeriesDeck: (state) => state !== undefined } });
		expect(lobby.setPlayerState(id, ALICE.id, { held: true })).toBe(true);
		expect(lobby.setPlayerState(id, BOB.id, { held: true })).toBe(true);
		lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 1 });
		expect(ended).toEqual([]);
		expect(lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }).ok).toBe(true);
		expect(ended).toEqual([expect.objectContaining({ mode: 'classic', bestOf: 1, winner: 1 })]);
		expect(lobby.setTableMatch(id, tableId, 'm-gauntlet-1')).toBe(true);
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 3, phase: 'playing' });
		expect(lobby.recordGameResult(id, tableId, { matchId: 'm-gauntlet-1', winner: 0 })).toMatchObject({ phase: 'between' });
	});

	it('a Bo1 ends as Bo1 when the room closes, or is swept', async () => {
		const closed = await playingTable();
		closed.lobby.recordGameResult(closed.id, closed.tableId, { matchId: 'm-game-1', winner: 0 });
		expect(closed.lobby.close(closed.id, ALICE.id).ok).toBe(true);
		expect(closed.ended).toEqual([expect.objectContaining({ bestOf: 1, winner: 0 })]);

		const swept = await playingTable();
		swept.lobby.recordGameResult(swept.id, swept.tableId, { matchId: 'm-game-1', winner: null });
		expect(swept.lobby.sweep(-1)).toEqual([swept.id]);
		expect(swept.ended).toEqual([expect.objectContaining({ bestOf: 1, winner: null, wins: [0, 0] })]);
	});

	it('against the AI: the AI seat is null, the one player’s Rematch converts it, and a Bo3 the room closes on records its finished game as a Bo1', async () => {
		const ended: SeriesEnd[] = [];
		const lobby = await openLobby({ dir: await tempDir(), onSeriesEnd: (end) => ended.push(end) });
		const made = lobby.create(ALICE, { name: 'Solo', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(lobby.sit(id, tableId, ALICE.id)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-bot-1')).toBe(true);
		lobby.recordGameResult(id, tableId, { matchId: 'm-bot-1', winner: 0 });
		expect(lobby.beginSideboarding(id, tableId)).toBe(true);
		expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 3, wins: [1, 0], phase: 'sideboarding' });
		expect(lobby.close(id, ALICE.id).ok).toBe(true);
		expect(ended).toEqual([
			{
				roomId: id,
				tableId,
				mode: 'classic',
				bestOf: 1,
				seats: [{ memberId: ALICE.id, name: ALICE.name }, null],
				wins: [1, 0],
				games: [{ matchId: 'm-bot-1', winner: 0 }],
				winner: 0,
			},
		]);
	});

	/*
	 * Rulings 10 and 14 (`constructed-modes-plan.md`). A Bo3 that ends undecided
	 * — its players leave it, or the room changes under it — records what was
	 * finished: one game is a Bo1 of that game; two (1-1) are still the Bo3, a
	 * draw. A game still in play counts for nothing.
	 */
	describe('a Bo3 that ends undecided: one finished game is a Bo1, 1-1 is a drawn Bo3', () => {
		/** Alice and Bob in a Bo3 (a Rematch) at 1-1, game 3 under way. */
		async function oneAllAndPlaying() {
			const t = await playingTable();
			t.lobby.recordGameResult(t.id, t.tableId, { matchId: 'm-game-1', winner: 0 });
			expect(t.lobby.beginSideboarding(t.id, t.tableId)).toBe(true);
			expect(t.lobby.setTableMatch(t.id, t.tableId, 'm-game-2')).toBe(true);
			t.lobby.recordGameResult(t.id, t.tableId, { matchId: 'm-game-2', winner: 1 });
			expect(t.lobby.setTableMatch(t.id, t.tableId, 'm-game-3')).toBe(true);
			return t;
		}
		const bo1 = (id: string, tableId: string, matchId: string, winner: 0 | 1) => ({
			roomId: id,
			tableId,
			mode: 'classic',
			bestOf: 1,
			seats: [
				{ memberId: ALICE.id, name: ALICE.name },
				{ memberId: BOB.id, name: BOB.name },
			],
			wins: winner === 0 ? [1, 0] : [0, 1],
			games: [{ matchId, winner }],
			winner,
		});
		const drawnBo3 = (id: string, tableId: string, mode = 'classic') => ({
			...bo1(id, tableId, 'm-game-1', 0),
			mode,
			bestOf: 3,
			wins: [1, 1],
			games: [
				{ matchId: 'm-game-1', winner: 0 },
				{ matchId: 'm-game-2', winner: 1 },
			],
			winner: null,
		});
		/** Alice and Bob at 1-1 in sideboarding for game 3, nothing in play. */
		async function oneAllBetween() {
			const t = await playingTable();
			t.lobby.recordGameResult(t.id, t.tableId, { matchId: 'm-game-1', winner: 0 });
			expect(t.lobby.beginSideboarding(t.id, t.tableId)).toBe(true);
			expect(t.lobby.setTableMatch(t.id, t.tableId, 'm-game-2')).toBe(true);
			expect(t.lobby.recordGameResult(t.id, t.tableId, { matchId: 'm-game-2', winner: 1 })).toMatchObject({ phase: 'sideboarding' });
			return t;
		}

		it('a player leaves the room mid-game at 1-1: the Bo3 is recorded as a draw, game 3 is discarded, and the table moves on', async () => {
			const { lobby, id, tableId, ended } = await oneAllAndPlaying();
			expect(lobby.leave(id, BOB.id).ok).toBe(true);
			expect(ended).toEqual([drawnBo3(id, tableId)]);
			expect(magicView(lobby.get(id))?.tables[0]?.series, 'the abandoned series is over').toMatchObject({ phase: 'done', games: [{ matchId: 'm-game-1' }, { matchId: 'm-game-2' }] });
			// Game 3 ends after the leave: nothing is recorded for it.
			expect(lobby.recordGameResult(id, tableId, { matchId: 'm-game-3', winner: 0 })).toMatchObject({ ok: true, phase: 'done' });
			expect(magicView(lobby.get(id))?.tables[0]).toMatchObject({ matchId: null, series: { wins: [1, 1], games: [{ matchId: 'm-game-1' }, { matchId: 'm-game-2' }] } });
			expect(lobby.beginSideboarding(id, tableId)).toBe(false);
			// The next start is a new Bo1 series, and closing the room records nothing more.
			expect(lobby.setTableMatch(id, tableId, 'm-next')).toBe(true);
			expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 1, wins: [0, 0], games: [], phase: 'playing' });
			expect(lobby.close(id, ALICE.id).ok).toBe(true);
			expect(ended).toHaveLength(1);
		});

		it('a player stands up between games: the same, the way a Bo1 ends when its seat is left', async () => {
			const { lobby, id, tableId, ended } = await playingTable();
			lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 1 });
			expect(lobby.beginSideboarding(id, tableId)).toBe(true);
			expect(lobby.stand(id, tableId, BOB.id)).toBe(true);
			expect(ended).toEqual([bo1(id, tableId, 'm-game-1', 1)]);
			expect(magicView(lobby.get(id))?.tables[0]?.series.phase).toBe('done');
		});

		it('a player leaves the room during sideboarding: game 1 is recorded as a Bo1 and the match is closed', async () => {
			const { lobby, id, tableId, ended } = await playingTable();
			lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });
			expect(lobby.beginSideboarding(id, tableId)).toBe(true);
			expect(lobby.leave(id, BOB.id).ok).toBe(true);
			expect(ended).toEqual([bo1(id, tableId, 'm-game-1', 0)]);
			expect(magicView(lobby.get(id))?.tables[0]?.series.phase).toBe('done');
			expect(lobby.beginSideboarding(id, tableId)).toBe(false);
		});

		it('a Gauntlet left after game 1 records game 1 as a Gauntlet Bo1', async () => {
			const { lobby, id, tableId, ended } = await playingTable();
			lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });
			expect(lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }).ok).toBe(true);
			// A mode change keeps both seated, unready, to play it.
			expect(lobby.seats(id, tableId)).toEqual([
				{ memberId: ALICE.id, ready: false, seat: 0 },
				{ memberId: BOB.id, ready: false, seat: 1 },
			]);
			ended.length = 0;
			expect(lobby.setTableMatch(id, tableId, 'm-gauntlet-1')).toBe(true);
			expect(lobby.recordGameResult(id, tableId, { matchId: 'm-gauntlet-1', winner: 1 })).toMatchObject({ phase: 'between' });
			expect(lobby.leave(id, ALICE.id).ok).toBe(true);
			expect(ended).toEqual([{ ...bo1(id, tableId, 'm-gauntlet-1', 1), mode: 'gauntlet' }]);
		});

		it('a Gauntlet one of its players left no longer holds the table: the one still seated gets their seat back on a disconnect, now and after a restart', async () => {
			const dir = await tempDir();
			const { lobby, id, tableId } = await playingTable({ dir });
			lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });
			expect(lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }).ok).toBe(true);
			const players = [
				{ memberId: ALICE.id, name: '' },
				{ memberId: BOB.id, name: '' },
			] as [GauntletPlayer, GauntletPlayer];
			const choosing = { ...newGauntlet(), phase: 'choose' as const, players };
			expect(lobby.setGauntlet(id, choosing, tableId)).toBe(true);
			expect(lobby.releaseAbandonedSeats(ALICE.id), 'a Gauntlet both still play holds its seats').toEqual([]);

			// What a build before this one saved when Bob left: Bob gone, the Gauntlet still holding the table.
			await lobby.flushed();
			const store = new FileRoomStore(dir);
			const saved = (await store.load(id))!;
			const app = saved.app as { game: { tables: { seats: (string | null)[] }[]; gauntlets: Record<string, unknown> } };
			saved.members = saved.members.filter((m) => m.participantId !== BOB.id);
			app.game.tables[0]!.seats = [ALICE.id, null];
			app.game.gauntlets = { [tableId]: choosing };
			store.saveSync(saved);
			const restored = await openLobby({ dir });
			expect(restored.gauntlet(id, tableId)).toBeNull();
			expect(restored.releaseAbandonedSeats(ALICE.id)).toEqual([{ roomId: id, tableId }]);

			expect(lobby.leave(id, BOB.id).ok).toBe(true);
			expect(lobby.gauntlet(id, tableId)).toBeNull();
			expect(lobby.releaseAbandonedSeats(ALICE.id)).toEqual([{ roomId: id, tableId }]);
		});

		it('the room is swept mid-series at 1-1: a drawn Bo3 — between games, never with one in play', async () => {
			const playing = await oneAllAndPlaying();
			expect(playing.lobby.sweep(-1), 'a game in progress keeps its room').toEqual([]);
			const { lobby, id, tableId, ended } = await oneAllBetween();
			expect(lobby.sweep(-1)).toEqual([id]);
			expect(ended).toEqual([drawnBo3(id, tableId)]);
		});

		describe('a room change the series cannot continue through interrupts it (ruling 14)', () => {
			// The readiness of each seat left after the change: a game type change retires the table's seats.
			const changes: [string, (lobby: Lobby, id: string) => { ok: boolean }, boolean[]][] = [
				['the mode', (lobby, id) => lobby.setMode(id, ALICE.id, { mode: 'random', modeOptions: { pool: 'full' } }), [false, false]],
				['the game type', (lobby, id) => lobby.setGameType(id, ALICE.id, 'draft'), []],
				['the pool', (lobby, id) => lobby.setFormat(id, ALICE.id, lobby.get(id)?.game!.format === POOLS[0] ? POOLS[1]! : POOLS[0]!), [false, false]],
			];

			for (const [what, change, seatsLeft] of changes) {
				it(`changing ${what} in sideboarding at 1-0 records game 1 as a Bo1, logs it interrupted, and leaves the table clean`, async () => {
					const { lobby, id, tableId, ended, logged } = await playingTable();
					lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });
					expect(lobby.beginSideboarding(id, tableId)).toBe(true);
					expect(change(lobby, id).ok).toBe(true);
					expect(ended).toEqual([bo1(id, tableId, 'm-game-1', 0)]);
					expect(logged).toContainEqual(expect.objectContaining({ event: 'table-series-ended', tableId, undecided: 'interrupted' }));
					// Nothing of the old series is left to continue or to rematch.
					expect(lobby.seats(id, tableId).map((seat) => seat.ready)).toEqual(seatsLeft);
					expect(magicView(lobby.get(id))?.tables[0]).toMatchObject({ matchId: null, series: { wins: [0, 0], games: [], phase: 'seating' } });
					expect(lobby.beginSideboarding(id, tableId)).toBe(false);
				});

				it(`changing ${what} at 1-1 between games records the drawn Bo3`, async () => {
					const { lobby, id, tableId, ended } = await oneAllBetween();
					expect(change(lobby, id).ok).toBe(true);
					expect(ended).toEqual([drawnBo3(id, tableId)]);
				});

				it(`changing ${what} is refused while a game is in play, and the series carries on`, async () => {
					const { lobby, id, tableId, ended } = await oneAllAndPlaying();
					expect(change(lobby, id)).toEqual({ ok: false, reason: 'mode-locked' });
					expect(ended).toEqual([]);
					expect(lobby.seats(id, tableId)).toHaveLength(2);
					expect(magicView(lobby.get(id))?.tables[0]).toMatchObject({ matchId: 'm-game-3', series: { length: 3, wins: [1, 1], phase: 'playing' } });
				});
			}

			it('changing the mode options interrupts it too, and the next start is a fresh series in the new options', async () => {
				const { lobby, id, tableId, ended } = await playingTable();
				expect(lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 1 })).toMatchObject({ phase: 'done' });
				expect(lobby.setMode(id, ALICE.id, { mode: 'random', modeOptions: { pool: 'full' } }).ok).toBe(true);
				ended.length = 0;
				expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
				expect(lobby.setTableMatch(id, tableId, 'm-random-1')).toBe(true);
				lobby.recordGameResult(id, tableId, { matchId: 'm-random-1', winner: 0 });
				expect(lobby.beginSideboarding(id, tableId)).toBe(true);
				expect(lobby.setMode(id, ALICE.id, { mode: 'random', modeOptions: { pool: 'modern' } }).ok).toBe(true);
				expect(ended).toEqual([{ ...bo1(id, tableId, 'm-random-1', 0), mode: 'random' }]);
				expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
				expect(lobby.setTableMatch(id, tableId, 'm-random-2')).toBe(true);
				expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 1, wins: [0, 0], games: [], phase: 'playing' });
			});

			it('a decided Bo1 the room moves on from is still its one Bo1, not an interruption', async () => {
				const { lobby, id, tableId, ended, logged } = await playingTable();
				lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 1 });
				expect(lobby.setGameType(id, ALICE.id, 'draft').ok).toBe(true);
				expect(ended).toEqual([bo1(id, tableId, 'm-game-1', 1)]);
				expect(logged.filter((e) => e.event === 'table-series-ended')).toEqual([expect.not.objectContaining({ undecided: expect.anything() })]);
			});
		});

		it('a decided Bo3 is still one Bo3 when a player leaves after it', async () => {
			const { lobby, id, tableId, ended } = await oneAllAndPlaying();
			lobby.recordGameResult(id, tableId, { matchId: 'm-game-3', winner: 1 });
			expect(lobby.leave(id, BOB.id).ok).toBe(true);
			expect(ended).toEqual([expect.objectContaining({ bestOf: 3, wins: [1, 2], winner: 1 })]);
		});
	});

	it('a draft pod table is Bo3 with sideboarding from its first game', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(made.room.tables[0]?.series.length).toBe(3);
		const tableId = made.room.tables[0]!.id;
		expect(lobby.join(made.room.id, BOB).ok && lobby.sit(made.room.id, tableId, ALICE.id) && lobby.sit(made.room.id, tableId, BOB.id)).toBe(true);
		expect(lobby.setTableMatch(made.room.id, tableId, 'm-pod-1')).toBe(true);
		expect(lobby.recordGameResult(made.room.id, tableId, { matchId: 'm-pod-1', winner: 0 })).toMatchObject({ phase: 'sideboarding' });
	});

	it('false only for no such room or table', async () => {
		const { lobby, id, tableId } = await playingTable();
		expect(lobby.recordGameResult('r-000000000000', 'anything', { matchId: 'm-x', winner: 0 })).toEqual({ ok: false, reason: 'no-room' });
		expect(lobby.recordGameResult(id, 'not-a-table', { matchId: 'm-x', winner: 0 })).toEqual({ ok: false, reason: 'no-such-table' });
		expect(lobby.beginSideboarding('r-000000000000', tableId)).toBe(false);
		expect(lobby.beginSideboarding(id, 'not-a-table')).toBe(false);
	});

	it('survives a restart: a pending Bo1 still converts, and a recorded one is not recorded again', async () => {
		const dir = await tempDir();
		const ended: SeriesEnd[] = [];
		const first = await openLobby({ dir, onSeriesEnd: (end) => ended.push(end) });
		const made = first.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(first.join(id, BOB).ok).toBe(true);
		expect(first.sit(id, tableId, ALICE.id) && first.sit(id, tableId, BOB.id)).toBe(true);
		expect(first.setTableMatch(id, tableId, 'm-game-1')).toBe(true);
		first.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 0 });

		const second = await openLobby({ dir, onSeriesEnd: (end) => ended.push(end) });
		expect(second.beginSideboarding(id, tableId)).toBe(true);
		expect(second.setTableMatch(id, tableId, 'm-game-2')).toBe(true);
		second.recordGameResult(id, tableId, { matchId: 'm-game-2', winner: 0 });
		expect(ended).toEqual([expect.objectContaining({ bestOf: 3, wins: [2, 0] })]);

		const third = await openLobby({ dir, onSeriesEnd: (end) => ended.push(end) });
		expect(third.close(id, ALICE.id).ok).toBe(true);
		expect(ended).toHaveLength(1);
	});
});

/**
 * Lane testing-tourney, 2026-10-23: a seeded testing room's series (even one
 * "played" with fabricated `recordGameResult` calls to stand up a
 * tournament's round 1 — `room/testing-rooms.ts`'s round-2 rooms) must never
 * write into the REAL match-stats store. The settlement path a leave()
 * re-triggers (`#settleSeries`) is the one place this is guarded
 * (`room.testing`), proved here directly rather than through the tournament
 * seeding, and contrasted with an ordinary room's — unguarded — right next
 * to it, so the test cannot pass by `onSeriesEnd` simply never firing.
 */
describe('a testing room’s series never reaches match stats', () => {
	it('a decided Bo1 reports through onSeriesEnd for an ordinary room, and not at all for a testing one', async () => {
		const ended: SeriesEnd[] = [];
		const lobby = await openLobby({ dir: await tempDir(), onSeriesEnd: (end) => ended.push(end) });
		const ordinary = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!ordinary.ok) throw new Error('create failed');
		const testing = lobby.create(ALICE, { name: 'Testing: fake', gameType: 'constructed-1v1', clientMode: 'builtin', testing: true });
		if (!testing.ok) throw new Error('create failed');

		for (const made of [ordinary, testing]) {
			const id = made.room.id;
			const tableId = made.room.tables[0]!.id;
			expect(lobby.join(id, BOB).ok).toBe(true);
			expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
			expect(lobby.setTableMatch(id, tableId, `m-${id}`)).toBe(true);
			expect(lobby.recordGameResult(id, tableId, { matchId: `m-${id}`, winner: 0 })).toMatchObject({ ok: true, phase: 'done' });
		}
		// Neither Bo1 is reported yet (open to a Rematch) — leaving the room, like `close`, settles it for good.
		expect(ended).toEqual([]);
		expect(lobby.leave(ordinary.room.id, ALICE.id).ok).toBe(true);
		expect(lobby.leave(testing.room.id, ALICE.id).ok).toBe(true);
		expect(ended).toEqual([expect.objectContaining({ roomId: ordinary.room.id })]);
		expect(ended.some((e) => e.roomId === testing.room.id), 'the testing room’s series never shows up').toBe(false);
	});

	it('a logged series-end still happens for a testing room — only the external report is skipped', async () => {
		const logged: Record<string, unknown>[] = [];
		const lobby = await openLobby({ dir: await tempDir(), log: (e) => void logged.push(e) });
		const testing = lobby.create(ALICE, { name: 'Testing: fake', gameType: 'constructed-1v1', clientMode: 'builtin', testing: true });
		if (!testing.ok) throw new Error('create failed');
		const id = testing.room.id;
		const tableId = testing.room.tables[0]!.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-1')).toBe(true);
		lobby.recordGameResult(id, tableId, { matchId: 'm-1', winner: 0 });
		expect(lobby.leave(id, ALICE.id).ok).toBe(true);
		expect(logged).toContainEqual(expect.objectContaining({ event: 'table-series-ended', roomId: id }));
	});
});

describe('a room stored with the old match-length settings', () => {
	it('still parses, and its settings read as hand smoothing alone', async () => {
		const dir = await tempDir();
		writeFixtureRoom(dir, 'r-oldsettings1', legacyApp({ settings: { handSmoothing: false, matchLength: 'bo3', sideboarding: true } }));
		const lobby = await openLobby({ dir });
		expect(magicView(lobby.get('r-oldsettings1'))?.settings).toEqual({ handSmoothing: false, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null });
		expect(magicView(lobby.get('r-oldsettings1'))?.tables[0]?.series).toMatchObject({ length: 1, phase: 'seating' });
	});
});

describe('Lobby.addTable / removeTable', () => {
	it('leader only; a new table starts seating, empty, sized to the room\'s series format', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Pod', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);

		expect(lobby.addTable(id, BOB.id)).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.addTable('r-000000000000', ALICE.id)).toEqual({ ok: false, reason: 'no-room' });

		const added = lobby.addTable(id, ALICE.id);
		expect(added.ok).toBe(true);
		if (!added.ok) return;
		expect(added.table).toMatchObject({ players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'seating' } });
		expect(magicView(lobby.get(id))?.tables.map((t) => t.id)).toEqual([made.room.tables[0]!.id, added.table.id]);
		// The first table's id never moves, even once a second exists.
		expect(magicView(lobby.get(id))?.tables[0]?.id).toBe(made.room.tables[0]!.id);
	});

	it('removes an empty, idle table other than the first; refuses the first, an occupied one, and a mid-series one', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Pod', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const added = lobby.addTable(id, ALICE.id);
		if (!added.ok) throw new Error('addTable failed');
		const emptyTable = added.table.id;

		expect(lobby.removeTable(id, ALICE.id, made.room.tables[0]!.id)).toEqual({ ok: false, reason: 'first-table' });
		expect(lobby.removeTable(id, ALICE.id, 'not-a-table')).toEqual({ ok: false, reason: 'no-such-table' });

		expect(lobby.sit(id, emptyTable, ALICE.id)).toBe(true);
		expect(lobby.removeTable(id, ALICE.id, emptyTable)).toEqual({ ok: false, reason: 'not-idle' });
		expect(lobby.stand(id, emptyTable, ALICE.id)).toBe(true);

		expect(lobby.setTableMatch(id, emptyTable, 'm-1')).toBe(true);
		expect(lobby.removeTable(id, ALICE.id, emptyTable)).toEqual({ ok: false, reason: 'not-idle' });
		lobby.recordGameResult(id, emptyTable, { matchId: 'm-1', winner: 0 });
		// bo1, so the series is `done` now — idle again.
		expect(magicView(lobby.get(id))?.tables[1]?.series.phase).toBe('done');
		expect(lobby.removeTable(id, ALICE.id, emptyTable)).toMatchObject({ ok: true });
		expect(magicView(lobby.get(id))?.tables).toHaveLength(1);
	});
});

describe('Lobby.sit / stand / setSeatReady', () => {
	it('seats newcomers as they come in, while a seat is open, and never re-seats a returning member', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(made.room.tables[0]?.players.map((p) => p.memberId), 'the creator sits').toEqual([ALICE.id]);
		lobby.join(id, BOB);
		lobby.join(id, CAROL);
		expect(lobby.seats(id, tableId).map((s) => s.memberId), 'a full table leaves the third watching').toEqual([ALICE.id, BOB.id]);
		lobby.stand(id, tableId, BOB.id);
		lobby.join(id, BOB);
		expect(lobby.seats(id, tableId).map((s) => s.memberId), 'a member coming back keeps watching').toEqual([ALICE.id]);
	});

	it('never seats a newcomer ahead of a member already waiting for a seat', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Party', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		lobby.join(id, BOB);
		lobby.join(id, CAROL);
		// Alice leaves (the loser's Main menu) and comes back in: Carol was waiting first.
		lobby.leave(id, ALICE.id);
		lobby.join(id, ALICE);
		expect(lobby.seats(id, tableId).map((s) => s.memberId)).toEqual([BOB.id]);
		expect(lobby.sit(id, tableId, CAROL.id)).toBe(true);
	});

	it('seats nobody at a table a match holds', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(lobby.setTableMatch(id, tableId, 'm-vs-ai')).toBe(true);
		lobby.join(id, BOB);
		expect(lobby.seats(id, tableId).map((s) => s.memberId)).toEqual([ALICE.id]);
	});

	// The operator, 2026-11-02: "please unify all rooms. it's irrelevant what type of room it is".
	it('seats a draft room’s newcomers in its pod, in the order they come, and never ahead of a member waiting', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Pod', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		lobby.join(id, BOB);
		const pod = () => lobby.get(id)!.game!.pod!.seats.map((s) => s?.memberId ?? null);
		expect(pod().slice(0, 3)).toEqual([ALICE.id, BOB.id, null]);
		expect(magicView(lobby.get(id))!.tables[0]!.players, 'the 1v1 table is not a pod room’s').toEqual([]);
		expect(lobby.standSeat(id, BOB.id).ok).toBe(true);
		lobby.join(id, CAROL);
		expect(pod().slice(0, 3), 'Bob watching: Carol does not sit ahead of him').toEqual([ALICE.id, null, null]);
	});

	it('carries the players into the other seats when the room changes between the table and the pod, and leaves its spectators watching', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Switch', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		lobby.join(id, BOB);
		lobby.join(id, CAROL);
		const pod = () => lobby.get(id)!.game!.pod!.seats.filter((s) => s !== null).map((s) => s.memberId);
		const table = () => magicView(lobby.get(id))!.tables[0]!.players.map((p) => p.memberId);
		expect(table()).toEqual([ALICE.id, BOB.id]);
		expect(lobby.setGameType(id, ALICE.id, 'draft').ok).toBe(true);
		expect(pod(), 'into the pod; Carol still watches').toEqual([ALICE.id, BOB.id]);
		expect(lobby.sitSeat(id, CAROL.id).ok).toBe(true);
		expect(lobby.setGameType(id, ALICE.id, 'constructed-1v1').ok).toBe(true);
		expect(table(), 'two seats: the first two who sat').toEqual([ALICE.id, BOB.id]);
		expect(lobby.setSettings(id, ALICE.id, { tournament: true }).ok).toBe(true);
		expect(pod(), 'Tournament on: the pod').toEqual([ALICE.id, BOB.id]);
		expect(lobby.setSettings(id, ALICE.id, { tournament: false }).ok).toBe(true);
		expect(table(), 'and back').toEqual([ALICE.id, BOB.id]);
	});

	it('seats members in the order they sat, two at most, and a stand leaves the seat empty, the other keeping theirs and their Ready', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		lobby.join(id, BOB);
		lobby.join(id, CAROL);
		// Alice and Bob sat as they came in; this test starts from a table they have left.
		lobby.stand(id, tableId, ALICE.id);
		lobby.stand(id, tableId, BOB.id);
		expect(lobby.sit('r-000000000000', tableId, ALICE.id)).toBe(false);
		expect(lobby.sit(id, 'not-a-table', ALICE.id)).toBe(false);
		expect(lobby.sit(id, tableId, 'fk:not-a-member')).toBe(false);
		expect(lobby.setSeatReady(id, tableId, BOB.id, true), 'no seat to ready').toBe(false);
		expect(lobby.sit(id, tableId, BOB.id) && lobby.sit(id, tableId, ALICE.id)).toBe(true);
		expect(lobby.sit(id, tableId, ALICE.id), 'a seat already held').toBe(true);
		expect(lobby.sit(id, tableId, CAROL.id), 'a full table').toBe(false);
		expect(magicView(lobby.get(id))?.tables[0]?.players.map((p) => p.memberId)).toEqual([BOB.id, ALICE.id]);
		expect(lobby.setSeatReady(id, tableId, ALICE.id, true)).toBe(true);
		expect(lobby.stand(id, tableId, BOB.id)).toBe(true);
		expect(lobby.seats(id, tableId)).toEqual([{ memberId: ALICE.id, ready: true, seat: 1 }]);
		expect(lobby.stand(id, tableId, BOB.id), 'standing with no seat is a no-op').toBe(true);
	});

	it('seats a member in the seat they pick, as a pod does: a taken seat is refused, a seated member moves, and an empty first seat stays empty', async () => {
		const ended: SeriesEnd[] = [];
		const lobby = await openLobby({ dir: await tempDir(), onSeriesEnd: (end) => ended.push(end) });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		lobby.join(id, BOB);
		lobby.stand(id, tableId, ALICE.id);
		lobby.stand(id, tableId, BOB.id);
		expect(lobby.sit(id, tableId, ALICE.id, 1)).toBe(true);
		expect(lobby.seats(id, tableId), 'the second seat, with the first left open').toEqual([{ memberId: ALICE.id, ready: false, seat: 1 }]);
		expect(lobby.sit(id, tableId, BOB.id, 1), "alice's seat").toBe(false);
		expect(lobby.sit(id, tableId, ALICE.id, 1), 'a seat already held').toBe(true);
		expect(lobby.setSeatReady(id, tableId, ALICE.id, true)).toBe(true);
		expect(lobby.sit(id, tableId, ALICE.id, 0), 'a move').toBe(true);
		expect(lobby.seats(id, tableId), 'a move leaves the Ready behind').toEqual([{ memberId: ALICE.id, ready: false, seat: 0 }]);
		expect(lobby.sit(id, tableId, BOB.id)).toBe(true);
		expect(lobby.stand(id, tableId, ALICE.id)).toBe(true);
		expect(lobby.seats(id, tableId), 'nobody moves up').toEqual([{ memberId: BOB.id, ready: false, seat: 1 }]);
		// A match and its series still number the seated players from the first: bob alone in the second seat is
		// the match's seat 0 against the AI, so its winner 0 is bob.
		expect(lobby.setTableMatch(id, tableId, 'm-vs-ai')).toBe(true);
		lobby.recordGameResult(id, tableId, { matchId: 'm-vs-ai', winner: 0 });
		expect(lobby.leave(id, BOB.id).ok).toBe(true);
		expect(ended.map((e) => [e.seats[0]?.memberId, e.winner])).toEqual([[BOB.id, 0]]);
	});

	it('moves a member who sits at another table, and leaving the room gives the seat back', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Big room', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		lobby.join(id, BOB);
		const first = made.room.tables[0]!.id;
		const added = lobby.addTable(id, ALICE.id);
		if (!added.ok) throw new Error('addTable failed');
		expect(lobby.sit(id, first, ALICE.id) && lobby.setSeatReady(id, first, ALICE.id, true)).toBe(true);
		expect(lobby.sit(id, first, BOB.id)).toBe(true);
		expect(lobby.sit(id, added.table.id, ALICE.id)).toBe(true);
		expect(lobby.seats(id, first)).toEqual([{ memberId: BOB.id, ready: false, seat: 1 }]);
		expect(lobby.seats(id, added.table.id)).toEqual([{ memberId: ALICE.id, ready: false, seat: 0 }]);
		expect(lobby.leave(id, BOB.id).ok).toBe(true);
		expect(lobby.seats(id, first)).toEqual([]);
		const second = await openLobby({ dir });
		expect(second.seats(id, added.table.id)).toEqual([{ memberId: ALICE.id, ready: false, seat: 0 }]);
	});

	/**
	 * Ruled 2026-10-26: 30 s. `releaseAbandonedSeats` is the action
	 * alone — "whose last connection has been gone for 30 s" and "a reload
	 * inside it keeps the seat" are `room/socket.ts`'s own timer, proved
	 * there (`socket.test.ts`); this is only what the lobby does once that
	 * timer decides to call it, and what stops it from ever touching a live
	 * match, a series between its games, or a Gauntlet in progress (ruling 13: "nobody sits or stands").
	 */
	describe('Lobby.releaseAbandonedSeats', () => {
		async function seatedTable(): Promise<{ lobby: Lobby; id: string; tableId: string }> {
			const lobby = await openLobby({ dir: await tempDir() });
			const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
			if (!made.ok) throw new Error('create failed');
			const id = made.room.id;
			const tableId = made.room.tables[0]!.id;
			expect(lobby.join(id, BOB).ok).toBe(true);
			expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
			return { lobby, id, tableId };
		}

		it('gives the seat back and forgets the held deck, the same as a stand', async () => {
			const { lobby, id, tableId } = await seatedTable();
			expect(lobby.setPlayerState(id, ALICE.id, { held: 'a deck' })).toBe(true);
			expect(lobby.releaseAbandonedSeats(ALICE.id)).toEqual([{ roomId: id, tableId }]);
			expect(lobby.seats(id, tableId)).toEqual([{ memberId: BOB.id, ready: false, seat: 1 }]);
			expect(lobby.playerState(id, ALICE.id)).toBeUndefined();
		});

		// The e2e run of 2026-11-05: a room made (and auto-sat) 4 ms before an earlier window's release fired.
		it('leaves a seat taken after the mark it is given, and releases one held before it', async () => {
			const { lobby, id, tableId } = await seatedTable();
			const mark = lobby.seatMark();
			const made = lobby.create(ALICE, { name: 'Made in the window', gameType: 'constructed-1v1', clientMode: 'builtin' });
			if (!made.ok) throw new Error('create failed');
			const fresh = made.room.tables[0]!.id;
			expect(lobby.seats(made.room.id, fresh).map((s) => s.memberId)).toEqual([ALICE.id]);
			expect(lobby.releaseAbandonedSeats(ALICE.id, mark)).toEqual([{ roomId: id, tableId }]);
			expect(lobby.seats(made.room.id, fresh).map((s) => s.memberId)).toEqual([ALICE.id]);
		});

		it('is a no-op for a member who holds no seat anywhere', async () => {
			const { lobby } = await seatedTable();
			expect(lobby.releaseAbandonedSeats('fk:not-a-member')).toEqual([]);
		});

		it('never releases a seat while its table has a live match', async () => {
			const { lobby, id, tableId } = await seatedTable();
			expect(lobby.setTableMatch(id, tableId, 'm-live')).toBe(true);
			expect(lobby.releaseAbandonedSeats(ALICE.id)).toEqual([]);
			expect(lobby.seats(id, tableId).map((s) => s.memberId)).toContain(ALICE.id);
		});

		// rhomancer, 2026-11-07: closed the tab 15 s after winning game 1 of a pod's Bo3, and the
		// release emptied the table mid-series — no seat, no deck, no way back to game 2.
		it('never releases a seat while its series is under way, and keeps the deck it holds', async () => {
			const { lobby, id, tableId } = await seatedTable();
			expect(lobby.setPlayerState(id, ALICE.id, { held: 'a deck' })).toBe(true);
			expect(lobby.setTableMatch(id, tableId, 'm-game-1')).toBe(true);
			lobby.recordGameResult(id, tableId, { matchId: 'm-game-1', winner: 1 });
			expect(lobby.beginSideboarding(id, tableId)).toBe(true);
			expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ length: 3, phase: 'sideboarding' });
			expect(lobby.releaseAbandonedSeats(ALICE.id), 'sideboarding').toEqual([]);
			expect(lobby.seats(id, tableId).map((s) => s.memberId)).toEqual([ALICE.id, BOB.id]);
			expect(lobby.playerState(id, ALICE.id)).toEqual({ held: 'a deck' });
			// A game whose match went away (`releaseTableMatch`) is still the series' game.
			expect(lobby.setTableMatch(id, tableId, 'm-game-2')).toBe(true);
			expect(lobby.releaseTableMatch(id, tableId)).toBe(true);
			expect(lobby.releaseAbandonedSeats(ALICE.id), 'playing, its match gone').toEqual([]);
			// Settled: the seat is free to give back again.
			expect(lobby.setTableMatch(id, tableId, 'm-game-2b')).toBe(true);
			lobby.recordGameResult(id, tableId, { matchId: 'm-game-2b', winner: 1 });
			expect(magicView(lobby.get(id))?.tables[0]?.series).toMatchObject({ phase: 'done' });
			expect(lobby.releaseAbandonedSeats(ALICE.id)).toEqual([{ roomId: id, tableId }]);
		});

		it('never releases a seat a Gauntlet holds — ruling 13, "nobody sits or stands" while one is under way', async () => {
			const { lobby, id, tableId } = await seatedTable();
			expect(lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }).ok).toBe(true);
			const revealing = { ...newGauntlet(), phase: 'reveal' as const };
			expect(lobby.setGauntlet(id, revealing, tableId)).toBe(true);
			expect(lobby.releaseAbandonedSeats(ALICE.id)).toEqual([]);
			expect(lobby.seats(id, tableId).map((s) => s.memberId)).toContain(ALICE.id);
			// Done, or never drawn: the table is free again.
			expect(lobby.setGauntlet(id, { ...revealing, phase: 'done' as const, winner: 0 }, tableId)).toBe(true);
			expect(lobby.releaseAbandonedSeats(ALICE.id)).toEqual([{ roomId: id, tableId }]);
		});

		it('releases every seat the member holds, across tables and rooms, and only theirs', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const first = lobby.create(ALICE, { name: 'Room one', gameType: 'constructed-1v1', clientMode: 'builtin' });
			const second = lobby.create(ALICE, { name: 'Room two', gameType: 'constructed-1v1', clientMode: 'builtin' });
			if (!first.ok || !second.ok) throw new Error('create failed');
			expect(lobby.join(first.room.id, BOB).ok).toBe(true);
			const t1 = first.room.tables[0]!.id;
			const t2 = second.room.tables[0]!.id;
			expect(lobby.sit(first.room.id, t1, ALICE.id) && lobby.sit(first.room.id, t1, BOB.id)).toBe(true);
			expect(lobby.sit(second.room.id, t2, ALICE.id)).toBe(true);
			const released = lobby.releaseAbandonedSeats(ALICE.id);
			expect(released.sort((a, b) => a.roomId.localeCompare(b.roomId))).toEqual(
				[{ roomId: first.room.id, tableId: t1 }, { roomId: second.room.id, tableId: t2 }].sort((a, b) => a.roomId.localeCompare(b.roomId)),
			);
			expect(lobby.seats(first.room.id, t1)).toEqual([{ memberId: BOB.id, ready: false, seat: 1 }]);
			expect(lobby.seats(second.room.id, t2)).toEqual([]);
		});
	});
});

describe('Lobby.leave', () => {
	it('removes the member and drops their hold with them; refuses a non-member and a missing room', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.setPlayerState(id, BOB.id, { deck: 'mono-red' })).toBe(true);
		expect(lobby.setReady(id, BOB.id, true)).toBe(true);

		expect(lobby.leave(id, CAROL.id)).toEqual({ ok: false, reason: 'not-member' });
		expect(lobby.leave('r-000000000000', ALICE.id)).toEqual({ ok: false, reason: 'no-room' });
		// Neither refusal touched anything.
		expect(lobby.get(id)?.members).toHaveLength(2);

		const left = lobby.leave(id, BOB.id);
		expect(left.ok).toBe(true);
		if (!left.ok) return;
		expect(left.room.members.map((m) => m.id)).toEqual([ALICE.id]);
		expect(lobby.isMember(id, BOB.id)).toBe(false);
		// Bob's hold and readiness left WITH him, not merely hidden behind his
		// missing membership.
		expect(lobby.playerState(id, BOB.id)).toBeUndefined();

		// And it is persisted: a restart does not bring him back.
		expect(lobby.get(id)?.members).toHaveLength(1);
	});

	it('keeps the lead with the leader who leaves: nobody who remains is handed it, earliest or not', async () => {
		let clock = 1_900_000_000_000;
		const lobby = await openLobby({ dir: await tempDir(), now: () => clock });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const id = made.room.id;
		clock += 1000;
		expect(lobby.join(id, CAROL).ok).toBe(true);
		clock += 1000;
		expect(lobby.join(id, BOB).ok).toBe(true);

		const left = lobby.leave(id, ALICE.id);
		expect(left.ok).toBe(true);
		if (!left.ok) return;
		expect(left.room.leader).toBe(ALICE.id);
		expect(lobby.get(id)?.leader).toBe(ALICE.id);

		// A non-leader leaving changes nothing about who leads either.
		const second = lobby.leave(id, BOB.id);
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		expect(second.room.leader).toBe(ALICE.id);
	});

	it('is hidden from offered() the instant the last member leaves — no stale wait, no deletion', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		const id = made.room.id;
		expect(lobby.offered().map((r) => r.id)).toEqual([id]);

		const left = lobby.leave(id, ALICE.id);
		expect(left.ok).toBe(true);
		if (!left.ok) return;
		expect(left.room.members).toEqual([]);

		// Gone from the front page at once — not after ROOM_STALE_MS, not after
		// ROOM_IDLE_MS.
		expect(lobby.offered().map((r) => r.id)).toEqual([]);
		// But not deleted: `get` still finds it, and the ordinary idle sweep
		// still owns reaping it.
		expect(lobby.get(id)).not.toBeUndefined();
		expect(lobby.list().map((r) => r.id)).toEqual([id]);
	});
});

describe('Lobby.offered', () => {
	/*
	 * Wave 31. Rooms restore on boot and live `ROOM_IDLE_MS`, and the list shows a
	 * room's STORED members, so a dead table looked alive. The rule: a room nobody
	 * has touched or polled for `ROOM_STALE_MS` (30 minutes) is not offered.
	 */
	it('drops a restored room untouched for ROOM_STALE_MS and keeps a fresh one', async () => {
		const dir = await tempDir();
		const now = 2_500_000_000_000;
		writeFixtureRoom(dir, 'r-dead000000001', legacyApp({ name: 'hi there' }), now - ROOM_STALE_MS - 1);
		writeFixtureRoom(dir, 'r-live000000002', legacyApp({ name: 'tonight' }), now - ROOM_STALE_MS + 60_000);

		const lobby = await openLobby({ dir, now: () => now });
		expect(lobby.list().map((r) => r.id).sort()).toEqual(['r-dead000000001', 'r-live000000002']);
		expect(lobby.offered().map((r) => r.id)).toEqual(['r-live000000002']);
	});

	it('counts a member\'s poll as a touch, and nobody else\'s', async () => {
		const dir = await tempDir();
		const now = 2_600_000_000_000;
		writeFixtureRoom(dir, 'r-dead000000001', legacyApp({ name: 'hi there' }), now - ROOM_STALE_MS - 1);
		const lobby = await openLobby({ dir, now: () => now });

		lobby.touch('r-dead000000001', BOB.id);
		expect(lobby.offered()).toEqual([]);
		lobby.touch('r-dead000000001', ALICE.id);
		expect(lobby.offered().map((r) => r.id)).toEqual(['r-dead000000001']);
	});

	it('resolves a match id to its room', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(lobby.roomOfMatch('m-1')).toBeUndefined();
		expect(lobby.roomIdOfMatch('m-1')).toBeUndefined();
		lobby.setTableMatch(made.room.id, made.room.tables[0]!.id, 'm-1');
		expect(lobby.roomOfMatch('m-1')?.id).toBe(made.room.id);
		expect(lobby.roomIdOfMatch('m-1')).toBe(made.room.id);
	});

	it('resolves a match id to its room id without building the room\'s view', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		lobby.setTableMatch(made.room.id, made.room.tables[0]!.id, 'm-000000000001');
		const views = vi.spyOn(lobby as unknown as { view: (room: unknown) => unknown }, 'view');
		expect(lobby.roomIdOfMatch('m-000000000001')).toBe(made.room.id);
		expect(lobby.roomIdOfMatch('m-000000000002')).toBeUndefined();
		expect(views, 'the id alone builds no view').not.toHaveBeenCalled();
		lobby.roomOfMatch('m-000000000001');
		expect(views, 'the spy watches the view roomOfMatch builds').toHaveBeenCalledTimes(1);
	});

	it('still resolves a match after the room let go of it, after a rematch, and after a restart', async () => {
		// The operator's rematch (r-cae3103a30ac): one result screen asked which room its match was in
		// after the other screen's read had released it, found none, and greyed Rematch out.
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const tableId = made.room.tables[0]!.id;
		lobby.setTableMatch(made.room.id, tableId, 'm-first0000001');
		lobby.releaseTableMatch(made.room.id, tableId);
		expect(magicView(lobby.get(made.room.id))?.matchId).toBeNull();
		expect(lobby.roomOfMatch('m-first0000001')?.id, 'released').toBe(made.room.id);
		expect(lobby.roomIdOfMatch('m-first0000001'), 'released').toBe(made.room.id);
		lobby.setTableMatch(made.room.id, tableId, 'm-second000001');
		expect(lobby.roomOfMatch('m-first0000001')?.id, 'after the rematch started').toBe(made.room.id);
		expect(lobby.roomIdOfMatch('m-first0000001'), 'after the rematch started').toBe(made.room.id);

		const rebooted = await openLobby({ dir });
		expect(magicView(rebooted.get(made.room.id))?.matchId, 'a restart restores the current match').toBe('m-second000001');
		expect(rebooted.roomOfMatch('m-first0000001')?.id, 'after a restart').toBe(made.room.id);
		expect(rebooted.roomOfMatch('m-second000001')?.id).toBe(made.room.id);
		expect(rebooted.roomIdOfMatch('m-first0000001'), 'after a restart').toBe(made.room.id);
	});

	it(`remembers a room's last ${ROOM_MATCHES_KEPT} matches, and no more`, async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const tableId = made.room.tables[0]!.id;
		for (let i = 0; i <= ROOM_MATCHES_KEPT; i += 1) {
			lobby.releaseTableMatch(made.room.id, tableId);
			lobby.setTableMatch(made.room.id, tableId, `m-${String(i).padStart(12, '0')}`);
		}
		expect(lobby.roomOfMatch(`m-${'0'.repeat(12)}`), 'the oldest is forgotten').toBeUndefined();
		expect(lobby.roomIdOfMatch(`m-${'0'.repeat(12)}`), 'the oldest is forgotten').toBeUndefined();
		expect(lobby.roomOfMatch(`m-${String(1).padStart(12, '0')}`)?.id).toBe(made.room.id);
		expect(lobby.roomIdOfMatch(`m-${String(1).padStart(12, '0')}`)).toBe(made.room.id);
	});
});

/* ── what the room feed pushes from ──────────────────────────────────── */

describe('Lobby.onChange', () => {
	it('names the room on every write — create, join, ready, deck, match, release, leave — and never on a read', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const heard: string[] = [];
		const stop = lobby.onChange((id) => heard.push(id));
		const made = lobby.create(ALICE, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(heard).toEqual([id]);

		lobby.join(id, BOB);
		lobby.setReady(id, BOB.id, true);
		lobby.setPlayerState(id, ALICE.id, { deck: 'x' });
		lobby.setTableMatch(id, tableId, 'm-000000000001');
		lobby.releaseTableMatch(id, tableId);
		lobby.leave(id, BOB.id);
		expect(heard).toHaveLength(7);
		expect(new Set(heard)).toEqual(new Set([id]));

		lobby.get(id);
		lobby.list();
		lobby.offered();
		lobby.touch(id, ALICE.id);
		lobby.roomOfMatch('m-000000000001');
		lobby.roomIdOfMatch('m-000000000001');
		lobby.releaseTableMatch(id, tableId);
		expect(heard, 'reads, and a release with nothing to release, are not changes').toHaveLength(7);

		stop();
		lobby.setReady(id, ALICE.id, true);
		expect(heard, 'unsubscribed').toHaveLength(7);
	});

	it('names a room the sweep forgets', async () => {
		let clock = 4_000_000_000_000;
		const lobby = await openLobby({ dir: await tempDir(), now: () => clock });
		const made = lobby.create(ALICE, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const heard: string[] = [];
		lobby.onChange((id) => heard.push(id));
		clock += ROOM_IDLE_MS + 1;
		expect(lobby.sweep()).toEqual([made.room.id]);
		expect(heard).toEqual([made.room.id]);
	});

	it('poolNamesChanged names every draft room, and only draft rooms — a plan name read before the names warmed is read again', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const draft = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		const duel = lobby.create(BOB, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!draft.ok || !duel.ok) throw new Error('create failed');
		const heard: string[] = [];
		lobby.onChange((id) => heard.push(id));
		lobby.poolNamesChanged();
		expect(heard).toEqual([draft.room.id]);
	});

	it('a listener that throws does not undo the write or stop the next listener', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const heard: string[] = [];
		lobby.onChange(() => {
			throw new Error('broken subscriber');
		});
		lobby.onChange((id) => heard.push(id));
		const made = lobby.create(ALICE, { name: 'tonight', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(heard).toEqual([made.room.id]);
		expect(lobby.get(made.room.id)?.name).toBe('tonight');
	});
});

/* ── wave 72 §P: the pod ──────────────────────────────────────────────────── */

/**
 * A `GameHooks` fake. `built` answers true for every id in `built`;
 * `seatState` answers a marker a test can recognise. `legalSeatDeck` is the
 * tournament lock's Classic "ready" set; `currentDeck` is what a `locked`
 * snapshot captures for an entrant (a marker by default); `onSeatDeck`
 * records every `seatTournamentDeck` call a test wants to assert on.
 */
function fakeChecks(
	opts: {
		draftComplete?: boolean;
		built?: Set<string>;
		legalSeatDeck?: Set<string>;
		currentDeck?: (entrant: string) => unknown;
		onSeatDeck?: (tableId: string, entrant: string, deck: unknown) => void;
	} = {},
): GameHooks {
	const built = opts.built ?? new Set<string>();
	const draftComplete = opts.draftComplete ?? true;
	const legalSeatDeck = opts.legalSeatDeck ?? new Set<string>();
	return {
		draftComplete: () => draftComplete,
		built: (_podId, memberId) => built.has(memberId),
		// The real one answers null for a pool with no legal build saved.
		seatState: (_podId, memberId) => (built.has(memberId) ? { seatedFor: memberId } : null),
		holdsSeriesDeck: () => true,
		roundNamesOf: (plan) => roundNamesOf(plan, (source) => (source.kind === 'cube' ? source.cubeId : source.code)),
		hasLegalSeatDeck: (_roomId, memberId) => legalSeatDeck.has(memberId),
		currentTournamentDeck: (_roomId, entrant) => (opts.currentDeck ? opts.currentDeck(entrant) : { deckOf: entrant }),
		seatTournamentDeck: (_roomId, tableId, entrant, deck) => opts.onSeatDeck?.(tableId, entrant, deck),
	};
}

/** The true unwired defaults (`lobby.ts`'s own `NO_GAME_HOOKS`, restated: not exported, so a test that never wires anything still gets exactly this, not `fakeChecks()`'s different ones — `draftComplete` especially). */
const UNWIRED: GameHooks = {
	draftComplete: () => false,
	built: () => false,
	seatState: () => null,
	holdsSeriesDeck: () => true,
	roundNamesOf: (plan) => roundNamesOf(plan, (source) => (source.kind === 'cube' ? source.cubeId : source.code)),
	hasLegalSeatDeck: () => false,
	currentTournamentDeck: () => null,
	seatTournamentDeck: () => {},
};

/**
 * Wires `GameHooks`/a bot player for both of Magic's own game types on
 * `lobby`, re-composing the two independently so a later `wireBotPlay` never
 * drops an earlier `wireChecks` and vice versa — the checks and the bot
 * player compose as two independent sub-systems, same as before wave 96's
 * two fields became one. Per-`Lobby`-instance state (a `WeakMap`), so two
 * lobbies in one test (a restart) never see each other's wiring, and a
 * lobby never wired at all keeps the true `UNWIRED` defaults.
 */
const wiredChecks = new WeakMap<Lobby, GameHooks>();
const wiredBotPlay = new WeakMap<Lobby, GameHooks['playBotGame']>();
function rewire(lobby: Lobby): void {
	const hooks: GameHooks = { ...(wiredChecks.get(lobby) ?? UNWIRED), ...(wiredBotPlay.has(lobby) ? { playBotGame: wiredBotPlay.get(lobby) } : {}) };
	lobby.useGameType('constructed-1v1', hooks);
	lobby.useGameType('draft', hooks);
}
function wireChecks(lobby: Lobby, checks: GameHooks): void {
	wiredChecks.set(lobby, checks);
	rewire(lobby);
}
function wireBotPlay(lobby: Lobby, player: { play: NonNullable<GameHooks['playBotGame']> }): void {
	wiredBotPlay.set(lobby, player.play);
	rewire(lobby);
}

describe('Lobby.sitPod / standPod', () => {
	it('refuses no room, not a member, not a draft room, a bad seat, a taken seat, and a full pod', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		expect(lobby.sitSeat('r-000000000000', ALICE.id)).toEqual({ ok: false, reason: 'no-room' });

		const draft = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		const table = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(draft.ok && table.ok).toBe(true);
		if (!draft.ok || !table.ok) return;

		expect(lobby.sitSeat(draft.room.id, CAROL.id)).toEqual({ ok: false, reason: 'not-member' });
		expect(lobby.sitSeat(table.room.id, ALICE.id)).toEqual({ ok: false, reason: 'not-draft' });

		expect(lobby.join(draft.room.id, BOB).ok).toBe(true);
		expect(lobby.sitSeat(draft.room.id, ALICE.id, -1)).toEqual({ ok: false, reason: 'bad-seat' });
		// Seat 8 is the one past the last, which grows the room (multi-pod rooms); seat 9 is past it.
		expect(lobby.sitSeat(draft.room.id, ALICE.id, 9)).toEqual({ ok: false, reason: 'bad-seat' });

		const first = lobby.sitSeat(draft.room.id, ALICE.id, 0);
		expect(first.ok).toBe(true);
		if (first.ok) expect(first.room.game!.pod?.seats[0]).toEqual({ memberId: ALICE.id, name: ALICE.name });

		expect(lobby.sitSeat(draft.room.id, BOB.id, 0)).toEqual({ ok: false, reason: 'seat-taken' });
		const second = lobby.sitSeat(draft.room.id, BOB.id, 1);
		expect(second.ok).toBe(true);

		// A member who sits again MOVES: leaves the old seat, takes the new one.
		const moved = lobby.sitSeat(draft.room.id, ALICE.id, 2);
		expect(moved.ok).toBe(true);
		if (moved.ok) {
			expect(moved.room.game!.pod?.seats[0]).toBeNull();
			expect(moved.room.game!.pod?.seats[2]).toEqual({ memberId: ALICE.id, name: ALICE.name });
		}

		// Omitting `seat` takes the first free one.
		const members = Array.from({ length: 7 }, (_, i) => ({ id: `fk:seat-filler-${String(i)}`, name: `filler${String(i)}`, userId: null }));
		for (const m of members.slice(0, 6)) expect(lobby.join(draft.room.id, m).ok).toBe(true);
		for (const m of members.slice(0, 6)) expect(lobby.sitSeat(draft.room.id, m.id).ok).toBe(true);
		// Seats taken so far: 1 (BOB), 2 (ALICE), and the first free one six times — 0,3,4,5,6,7. Every seat is full.
		expect(lobby.get(draft.room.id)?.game!.pod?.seats.filter((s) => s !== null)).toHaveLength(8);
		// Every seat full: the next sit grows the room by one seat and takes it (multi-pod rooms, one list).
		// The seventh comes in watching (Stand), as joining would otherwise seat them in a grown seat itself.
		expect(lobby.join(draft.room.id, members[6]!).ok).toBe(true);
		expect(lobby.standSeat(draft.room.id, members[6]!.id).ok).toBe(true);
		const grown = lobby.sitSeat(draft.room.id, members[6]!.id);
		expect(grown.ok).toBe(true);
		if (grown.ok) expect(grown.room.game!.pod?.seats.map((s) => s?.memberId ?? null).slice(8)).toEqual([members[6]!.id]);

		// A stand in a room grown past eight takes that seat away: whoever sat after it moves up one.
		expect(lobby.standSeat(draft.room.id, BOB.id).ok).toBe(true);
		const afterStand = lobby.get(draft.room.id)?.game!.pod?.seats ?? [];
		expect(afterStand).toHaveLength(8);
		expect(afterStand.map((s) => s?.memberId ?? null)).not.toContain(BOB.id);
		expect(afterStand[1]).toEqual({ memberId: ALICE.id, name: ALICE.name });
		// Idempotent: standing again (or never having sat) is not a failure.
		expect(lobby.standSeat(draft.room.id, BOB.id).ok).toBe(true);
		expect(lobby.standSeat('r-000000000000', ALICE.id)).toEqual({ ok: false, reason: 'no-room' });
		expect(lobby.standSeat(draft.room.id, CAROL.id)).toEqual({ ok: false, reason: 'not-member' });
	});

	it('refuses sit and stand once the draft has started — seats are fixed from there', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await startedDraft(lobby, [ALICE]);
		expect(lobby.sitSeat(id, ALICE.id)).toEqual({ ok: false, reason: 'not-lobby' });
		expect(lobby.standSeat(id, ALICE.id)).toEqual({ ok: false, reason: 'not-lobby' });
	});
});

describe('Lobby.startDraft — no open seat, and only the seated are waited on', () => {
	// The operator, 2026-10-19: "drafts should not immediately start with open
	// seats", "the room should not wait on spectators to be ready".
	async function room(): Promise<{ lobby: Lobby; id: string }> {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		standAll(lobby, made.room.id);
		return { lobby, id: made.room.id };
	}

	it('does not deal while a seat is open, and deals once the AI holds every other one', async () => {
		const { lobby, id } = await room();
		// Each member wears their account's character (`people.ts`).
		expect(lobby.setAvatar(id, ALICE.id, 'sage')).toBe(true);
		expect(lobby.setAvatar(id, BOB.id, 'herald')).toBe(true);
		expect(lobby.setReady(id, ALICE.id, true)).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats[0]).toEqual({ memberId: ALICE.id, name: ALICE.name });
		expect(lobby.startDraft(id, ALICE.id)).toEqual({ ok: false, reason: 'not-ready' });
		expect(lobby.aiSeat(id, BOB.id, 1, true), 'only the leader seats the AI').toEqual({ ok: false, reason: 'not-leader' });
		for (let seat = 1; seat < 7; seat++) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		expect(lobby.startDraft(id, ALICE.id), 'one seat still open').toEqual({ ok: false, reason: 'not-ready' });
		expect(lobby.aiSeat(id, ALICE.id, 7, true).ok).toBe(true);
		// Two members and seven AI seats: nine different characters, the last AI seat's among them.
		const seated = lobby.get(id)!;
		expect(seated.game!.pod?.seats[7]).toMatchObject({ memberId: AI_SEAT });
		expect(new Set([...seated.members.map((m) => m.avatarId), ...seated.game!.pod!.seats.slice(1).map((s) => s!.avatarId)]).size).toBe(9);
		approvePlan(lobby, id);
		// BOB never sat: a spectator, not ready, and not waited on.
		expect(lobby.startDraft(id, ALICE.id)).toMatchObject({ ok: true });
		expect(lobby.get(id)?.game!.pod?.drafters).toEqual([ALICE.id]);
	});

	it('waits on a seated member who is not ready, and takes the AI back out of a seat', async () => {
		const { lobby, id } = await room();
		expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
		expect(lobby.setReady(id, ALICE.id, true)).toBe(true);
		fillWithAi(lobby, id, ALICE.id);
		expect(lobby.startDraft(id, ALICE.id)).toEqual({ ok: false, reason: 'not-ready' });
		expect(lobby.aiSeat(id, ALICE.id, 1, true)).toEqual({ ok: false, reason: 'seat-taken' });
		expect(lobby.aiSeat(id, ALICE.id, 5, false).ok).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats[5]).toBeNull();
		expect(lobby.sitSeat(id, BOB.id, 5).ok).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats[1]).toBeNull();
	});

	it('seats a member who readies in the first open seat, and leaves one who readies in a full pod watching', async () => {
		const { lobby, id } = await room();
		for (let seat = 0; seat < POD_SEATS; seat++) if (seat !== 3) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		expect(lobby.setReady(id, BOB.id, true)).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats[3]).toEqual({ memberId: BOB.id, name: BOB.name });
		expect(lobby.setReady(id, ALICE.id, true)).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats.some((s) => s?.memberId === ALICE.id)).toBe(false);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id)).toMatchObject({ ok: true });
	});

	// Draft Major #1, 22:44Z: nine sat in a room grown to nine seats, the one in the first seat stood up,
	// and the eight left could not start: the empty slot past eight still counted as an open seat.
	it('deals the eight left when one of nine stands up: a seat past eight is never an open seat', async () => {
		const { lobby, id } = await room();
		const fillers = Array.from({ length: 7 }, (_, i) => ({ id: `fk:nine-then-eight-${String(i)}`, name: `filler${String(i)}`, userId: null }));
		const nine = [ALICE, BOB, ...fillers];
		for (const m of fillers) expect(lobby.join(id, m).ok).toBe(true);
		for (const [seat, m] of nine.entries()) expect(lobby.sitSeat(id, m.id, seat).ok, `${m.name} sits at ${String(seat)}`).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats.filter((s) => s !== null)).toHaveLength(9);
		expect(lobby.standSeat(id, ALICE.id).ok).toBe(true);
		const eight = nine.slice(1);
		for (const m of eight) expect(lobby.setReady(id, m.id, true)).toBe(true);
		approvePlan(lobby, id);
		const seats = (lobby.get(id)?.game!.pod?.seats ?? []).map((s) => s?.memberId ?? null);
		expect(lobby.startDraft(id, BOB.id)).toMatchObject({ ok: true });
		expect(seats, 'eight seats, each held, in the order they sat').toEqual(eight.map((m) => m.id));
		expect(lobby.get(id)?.game!.pod?.drafters).toEqual(eight.map((m) => m.id));
	});
});

describe("a draft room's pod — phase, wave 72 §P", () => {
	it('moves lobby → drafting → building → a full Swiss against its seven bots → done for a single drafter', async () => {
		const kept: Tournament[] = [];
		const lobby = await openLobby({ dir: await tempDir(), onTournament: (t) => void kept.push(t) });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.get(id)?.game!.pod?.seats[0], 'the creator sits as they make it').toEqual({ memberId: ALICE.id, name: ALICE.name });
		standAll(lobby, id);
		expect(lobby.get(id)?.game!.pod?.phase).toBe('lobby');
		expect(lobby.get(id)?.game!.pod?.seats[0]).toBeNull();
		expect(lobby.get(id)?.game!.pod?.drafters).toEqual([]);

		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats[0]).toEqual({ memberId: ALICE.id, name: ALICE.name });
		expect(lobby.setReady(id, ALICE.id, true)).toBe(true);
		fillWithAi(lobby, id, ALICE.id);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);

		// Unwired hooks (the default, and the instant before `attachTables`
		// has run): a drafting room can only wait longer, never show the wrong
		// phase the other way.
		expect(lobby.get(id)?.game!.pod?.phase).toBe('drafting');
		// Seats are the lobby's own field (`draft-pods-plan.md`'s "lobby phase:
		// the 8 pod seats"): once drafting starts, who is where is the draft
		// engine's business, not this field's.
		expect(lobby.get(id)?.game!.pod?.seats.every((s) => s === null)).toBe(true);
		// Who is drafting is still the room's to say: the list `built` and the rounds gate are checked against.
		expect(lobby.get(id)?.game!.pod?.drafters).toEqual([ALICE.id]);
		wireChecks(lobby, fakeChecks({ draftComplete: false }));
		expect(lobby.get(id)?.game!.pod?.phase).toBe('drafting');

		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set() }));
		expect(lobby.get(id)?.game!.pod?.phase).toBe('building');
		expect(lobby.get(id)?.game!.pod?.drafters).toEqual([ALICE.id]);
		expect(lobby.get(id)?.game!.pod?.built).toEqual([]);

		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id]) }));
		// A legal saved deck is not "done building": that is the editor's Play.
		expect(lobby.get(id)?.game!.pod?.built).toEqual([]);

		const started = lobby.playPod(id, ALICE.id);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		// One drafter, seven bots: an eight-entrant Swiss, exactly as eight humans would play it (the
		// operator, 2026-11-07: "full swiss with bots, whatever would normally happen with humans").
		const bots = [1, 2, 3, 4, 5, 6, 7].map((seat) => `ai:${seat}`);
		expect(started.room.game!.pod?.built).toEqual([ALICE.id, ...bots]);
		expect(started.room.game!.pod?.drafters).toEqual([ALICE.id, ...bots]);
		expect(started.room.game!.pod?.phase).toBe('rounds');
		expect(started.room.game!.pod).toMatchObject({ round: 1, rounds: 3, bye: null });
		// Round 1 across the table: she plays the bot opposite her; the other three pairings are bot games,
		// settled at once with no bot player wired.
		const pairing = started.room.game!.pod!.pairings[0]!;
		expect(started.room.game!.pod?.pairings.map((p) => p.players)).toEqual([[ALICE.id, 'ai:4']]);
		expect(started.room.game!.pod?.results).toEqual([
			{ round: 1, playerA: 'ai:1', playerB: 'ai:5', gamesA: 2, gamesB: 0 },
			{ round: 1, playerA: 'ai:2', playerB: 'ai:6', gamesA: 2, gamesB: 0 },
			{ round: 1, playerA: 'ai:3', playerB: 'ai:7', gamesA: 2, gamesB: 0 },
		]);
		expect(Object.keys(started.room.game!.pod!.personas).sort()).toEqual(bots);
		expect(lobby.playerState(id, ALICE.id)).toEqual({ seatedFor: ALICE.id });
		expect(lobby.seats(id, pairing.tableId).map((s) => s.memberId)).toEqual([ALICE.id]);

		// She loses every round 0-2 to whichever bot the pairing gives her; each round starts by itself.
		const opponents: string[] = [];
		for (let round = 1; round <= 3; round++) {
			const view = lobby.get(id)!.game!.pod!;
			expect(view.round).toBe(round);
			const mine = view.pairings.find((p) => p.players.includes(ALICE.id))!;
			opponents.push(mine.players.find((p) => p !== ALICE.id)!);
			lobby.recordGameResult(id, mine.tableId, { matchId: `m-${round}-g1`, winner: 1 });
			lobby.recordGameResult(id, mine.tableId, { matchId: `m-${round}-g2`, winner: 1 });
		}
		expect(new Set(opponents).size, 'never the same bot twice').toBe(3);
		const done = lobby.get(id)!;
		expect(done.game!.pod?.phase).toBe('done');
		expect(done.game!.pod?.results).toHaveLength(12);
		expect(done.game!.pod?.standings).toHaveLength(8);
		expect(done.game!.pod?.standings.at(-1)).toMatchObject({ id: ALICE.id, matchPoints: 0, rank: 8 });
		// The pod is kept with every bot's character, and her by userId.
		expect(kept).toHaveLength(1);
		expect(Object.keys(kept[0]!.names).sort()).toEqual(['ai', ...bots]);
	});
});

/** Every drafter presses Play; the last press is what deals round 1. */
/** Who has pressed Play, without the bots (each built its deck as it drafted). */
function humansBuilt(lobby: Lobby, id: string): string[] {
	return (lobby.get(id)?.game!.pod?.built ?? []).filter((m) => !isAiEntrant(m));
}

function playAll(lobby: Lobby, id: string, members: readonly { id: string }[]): ReturnType<Lobby['playPod']> {
	let last: ReturnType<Lobby['playPod']> = { ok: false, reason: 'no-room' };
	for (const m of members) last = lobby.playPod(id, m.id);
	return last;
}

describe('Lobby.playPod', () => {
	async function buildingPod(): Promise<{ lobby: Lobby; id: string }> {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.join(id, CAROL).ok).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
		expect(lobby.sitSeat(id, CAROL.id, 2).ok).toBe(true);
		for (const m of [ALICE, BOB, CAROL]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		fillWithAi(lobby, id, ALICE.id);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
		return { lobby, id };
	}

	it('refuses no room, a non-drafter, still drafting, and an unbuilt deck', async () => {
		const { lobby, id } = await buildingPod();
		expect(lobby.playPod('r-000000000000', ALICE.id)).toEqual({ ok: false, reason: 'no-room' });

		// Still drafting: no hooks have been wired for this game type yet.
		expect(lobby.playPod(id, ALICE.id)).toEqual({ ok: false, reason: 'not-drafter' });

		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id]) }));
		expect(lobby.get(id)?.game!.pod?.phase).toBe('building');
		expect(lobby.playPod(id, 'fk:0000000000000000')).toEqual({ ok: false, reason: 'not-drafter' });
		expect(lobby.playPod(id, CAROL.id)).toEqual({ ok: false, reason: 'not-built' });
	});

	// The operator, 2026-11-20: "you can do match pairing even when people are still building".
	it('deals round 1 the moment the draft is done, every drafter at a table with no deck until their own Play', async () => {
		const { lobby, id } = await buildingPod();
		const built = new Set<string>();
		wireChecks(lobby, fakeChecks({ draftComplete: true, built }));
		lobby.podDraftDone(id);
		const dealt = lobby.get(id)?.game!.pod;
		expect(dealt).toMatchObject({ phase: 'rounds', round: 1 });
		expect(humansBuilt(lobby, id)).toEqual([]);
		expect(dealt?.pairings.length).toBeGreaterThan(0);
		for (const m of [ALICE, BOB, CAROL]) expect(lobby.playerState(id, m.id)).toBeUndefined();
		// A second word of the same finish deals nothing new.
		lobby.podDraftDone(id);
		expect(lobby.get(id)?.game!.pod?.pairings).toEqual(dealt?.pairings);

		expect(lobby.playPod(id, BOB.id)).toEqual({ ok: false, reason: 'not-built' });
		built.add(BOB.id);
		expect(lobby.playPod(id, BOB.id)).toMatchObject({ ok: true, room: { game: { pod: { phase: 'rounds', round: 1 } } } });
		expect(humansBuilt(lobby, id)).toEqual([BOB.id]);
		expect(lobby.playerState(id, BOB.id)).toEqual({ seatedFor: BOB.id });
		expect(lobby.playerState(id, ALICE.id)).toBeUndefined();
		// Pressing twice changes nothing.
		expect(lobby.playPod(id, BOB.id).ok).toBe(true);
		expect(humansBuilt(lobby, id)).toEqual([BOB.id]);
		expect(lobby.get(id)?.game!.pod?.pairings).toEqual(dealt?.pairings);
	});

	// The operator, 2026-11-29 (Lilsuc readied their unbuilt pool, then rebuilt it mid-game): a new build
	// takes the seat, un-readied, until the table's series starts; after that Play says so instead of a 200.
	it('re-seats a new build un-readied before the first game, and refuses once the series is under way', async () => {
		const { lobby, id } = await buildingPod();
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id, CAROL.id]) }));
		lobby.podDraftDone(id);
		const tableId = lobby.get(id)!.game!.pod!.pairings.find((p) => p.players.includes(BOB.id))!.tableId;
		const bobReady = (): boolean | undefined => lobby.seats(id, tableId).find((s) => s.memberId === BOB.id)?.ready;
		expect(lobby.playPod(id, BOB.id).ok).toBe(true);
		expect(lobby.setSeatReady(id, tableId, BOB.id, true)).toBe(true);
		expect(bobReady()).toBe(true);
		expect(lobby.playPod(id, BOB.id).ok).toBe(true);
		expect(bobReady(), 'what he readied is not what he holds').toBe(false);

		expect(lobby.setTableMatch(id, tableId, 'm-000000000001')).toBe(true);
		expect(lobby.playPod(id, BOB.id)).toEqual({ ok: false, reason: 'game-started' });
		expect(lobby.recordGameResult(id, tableId, { matchId: 'm-000000000001', winner: 0 }).ok).toBe(true);
		expect(magicView(lobby.get(id))!.tables.find((t) => t.id === tableId)!.series.phase).not.toBe('done');
		expect(lobby.playPod(id, BOB.id), 'between games too').toEqual({ ok: false, reason: 'game-started' });
	});

	/**
	 * The operator, 2026-11-29: *"between rounds before entering your next match you are able to edit
	 * and resubmit your deck"*, a room setting on by default (`deckEdits`). Bob's builds are numbered, so
	 * which one a table seats is read off his seat.
	 */
	describe('deck edits between matches (deckEdits)', () => {
		async function podOf(deckEdits: boolean): Promise<{ lobby: Lobby; id: string; rebuild: () => void; bobDeck: () => unknown }> {
			const lobby = await openLobby({ dir: await tempDir() });
			const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
			if (!made.ok) throw new Error('create failed');
			const id = made.room.id;
			if (!deckEdits) expect(lobby.setSettings(id, ALICE.id, { deckEdits: false }).ok).toBe(true);
			expect(lobby.join(id, BOB).ok).toBe(true);
			expect(lobby.join(id, CAROL).ok).toBe(true);
			for (const [seat, m] of [ALICE, BOB, CAROL].entries()) expect(lobby.sitSeat(id, m.id, seat).ok).toBe(true);
			for (const m of [ALICE, BOB, CAROL]) expect(lobby.setReady(id, m.id, true)).toBe(true);
			fillWithAi(lobby, id, ALICE.id);
			approvePlan(lobby, id);
			expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
			const builds = new Map<string, number>();
			const humans = new Set([ALICE.id, BOB.id, CAROL.id]);
			wireChecks(lobby, {
				...fakeChecks({ draftComplete: true, built: humans }),
				seatState: (_podId, memberId) => (humans.has(memberId) ? { seatedFor: memberId, build: builds.get(memberId) ?? 1 } : null),
			});
			lobby.podDraftDone(id);
			return {
				lobby,
				id,
				rebuild: () => void builds.set(BOB.id, (builds.get(BOB.id) ?? 1) + 1),
				bobDeck: () => lobby.playerState(id, BOB.id),
			};
		}

		/** Every table of the round in play goes 2-0 to its first seat, so the next round pairs. */
		function finishRound(lobby: Lobby, id: string): void {
			const pod = lobby.get(id)!.game!.pod!;
			for (const [k, p] of pod.pairings.entries()) {
				for (const g of [1, 2]) {
					const matchId = `m-${String(pod.round)}${String(k)}${String(g)}00000000`;
					expect(lobby.setTableMatch(id, p.tableId, matchId)).toBe(true);
					expect(lobby.recordGameResult(id, p.tableId, { matchId, winner: 0 }).ok).toBe(true);
				}
			}
			expect(lobby.get(id)!.game!.pod!.round, 'the next round pairs').toBe(pod.round + 1);
		}

		const bobsTable = (lobby: Lobby, id: string): string => lobby.get(id)!.game!.pod!.pairings.find((p) => p.players.includes(BOB.id))!.tableId;

		it('on (the default): a build made between matches is the deck his next match seats, and a Play before its first game re-seats it un-readied', async () => {
			const { lobby, id, rebuild, bobDeck } = await podOf(true);
			expect(magicView(lobby.get(id))!.settings.deckEdits, 'on by default').toBe(true);
			expect(bobDeck()).toEqual({ seatedFor: BOB.id, build: 1 });
			finishRound(lobby, id);
			// Saved between rounds after the next table was made: Play re-seats it.
			rebuild();
			const table = bobsTable(lobby, id);
			expect(lobby.setSeatReady(id, table, BOB.id, true)).toBe(true);
			expect(lobby.playPod(id, BOB.id).ok).toBe(true);
			expect(bobDeck()).toEqual({ seatedFor: BOB.id, build: 2 });
			expect(lobby.seats(id, table).find((s) => s.memberId === BOB.id)?.ready, 'what he readied is not what he holds').toBe(false);
			expect(lobby.nextDeck(id, BOB.id)).toEqual({ state: { seatedFor: BOB.id, build: 2 } });
			// Saved while a match is under way: the next round's table seats it by itself.
			expect(lobby.setTableMatch(id, table, 'm-2b0000000000')).toBe(true);
			rebuild();
			expect(lobby.playPod(id, BOB.id)).toEqual({ ok: false, reason: 'game-started' });
			expect(lobby.recordGameResult(id, table, { matchId: 'm-2b0000000000', winner: 0 }).ok).toBe(true);
			expect(lobby.deckEditsClosed(id, BOB.id)).toBe(false);
		});

		it('off: his first game fixes his deck for the event, a later build is refused with its reason, and the next round seats the deck he played', async () => {
			const { lobby, id, rebuild, bobDeck } = await podOf(false);
			expect(magicView(lobby.get(id))!.settings.deckEdits).toBe(false);
			// Before his first game the deck he brings is still his to change.
			rebuild();
			expect(lobby.playPod(id, BOB.id).ok).toBe(true);
			expect(bobDeck()).toEqual({ seatedFor: BOB.id, build: 2 });
			expect(lobby.deckEditsClosed(id, BOB.id)).toBe(false);
			finishRound(lobby, id);
			expect(lobby.deckEditsClosed(id, BOB.id), 'he has played').toBe(true);
			rebuild();
			expect(lobby.playPod(id, BOB.id)).toEqual({ ok: false, reason: 'deck-edits-off' });
			expect(bobDeck(), 'round 2 seats the deck he played').toEqual({ seatedFor: BOB.id, build: 2 });
			expect(lobby.nextDeck(id, BOB.id), 'and his deck peek shows it').toEqual({ state: { seatedFor: BOB.id, build: 2 } });
			finishRound(lobby, id);
			expect(bobDeck(), 'round 3 too').toEqual({ seatedFor: BOB.id, build: 2 });
		});
	});

	it('deals nothing while the draft is still on', async () => {
		const { lobby, id } = await buildingPod();
		wireChecks(lobby, fakeChecks({ draftComplete: false }));
		lobby.podDraftDone(id);
		expect(lobby.get(id)?.game!.pod?.phase).toBe('drafting');
	});

	it('a pod restored mid-building is dealt by its first Play', async () => {
		const { lobby, id } = await buildingPod();
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id]) }));
		expect(lobby.get(id)?.game!.pod?.phase).toBe('building');
		expect(lobby.playPod(id, ALICE.id)).toMatchObject({ ok: true, room: { game: { pod: { phase: 'rounds', round: 1 } } } });
		expect(humansBuilt(lobby, id)).toEqual([ALICE.id]);
	});

	/**
	 * `no-players` is still reachable in principle (the check stays, defensive
	 * against `podSeats` somehow ending up empty) — but NOT this way any more.
	 * `startDraft`'s fallback gate auto-seats whoever it gated on the instant
	 * it succeeds (the manager's review catch: without it, a room that never
	 * pressed Sit could draft but could never reach `rounds`), so a room that
	 * reaches `building` through `startedDraft`'s own helper always has at
	 * least one seated human from here on.
	 */
	it('a member who never sat is auto-seated by startDraft, so playPod deals her a table against the bot across from her', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const id = await startedDraft(lobby, [ALICE]);
		expect(lobby.podDraft(id)?.humans.map((h) => h.participantId)).toEqual([ALICE.id]);
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id]) }));
		expect(lobby.get(id)?.game!.pod?.phase).toBe('building');
		const started = lobby.playPod(id, ALICE.id);
		expect(started.ok).toBe(true);
		if (started.ok) expect(started.room.game!.pod?.pairings.map((p) => p.players)).toEqual([[ALICE.id, 'ai:4']]);
	});

	it('two players in a pod of eight, six of them AI: humans first pairs the two of them together, and the six bots play each other out', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 2).ok).toBe(true);
		expect(lobby.sitSeat(id, BOB.id, 3).ok).toBe(true);
		for (const m of [ALICE, BOB]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		fillWithAi(lobby, id, ALICE.id);
		expect(lobby.podDraft(id)?.bots).toHaveLength(6);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id]) }));
		const started = playAll(lobby, id, [ALICE, BOB]);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		expect(started.room.game!.pod).toMatchObject({ phase: 'rounds', round: 1, rounds: 3, bye: null });
		// The operator, 2026-11-16: "in a pod with two or more humans,
		// pair humans with each other … a bot only takes a human who has no
		// human left to play." Seats 2 and 3 are the two humans — ALICE and BOB
		// pair with EACH OTHER now, not each across the table from a bot — and
		// the six bots (seats 0, 1, 4, 5, 6, 7) pair up among themselves and
		// play out headless with no table at all.
		expect(started.room.game!.pod?.pairings.map((p) => p.players)).toEqual([[ALICE.id, BOB.id]]);
		expect(started.room.game!.pod?.results).toEqual([
			{ round: 1, playerA: 'ai:0', playerB: 'ai:5', gamesA: 2, gamesB: 0 },
			{ round: 1, playerA: 'ai:1', playerB: 'ai:6', gamesA: 2, gamesB: 0 },
			{ round: 1, playerA: 'ai:4', playerB: 'ai:7', gamesA: 2, gamesB: 0 },
		]);
	});
});

describe('a 3-human pod with a bye, through two rounds — wave 72 §P', () => {
	async function threeHumanPod(): Promise<{ lobby: Lobby; id: string }> {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.join(id, CAROL).ok).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
		expect(lobby.sitSeat(id, CAROL.id, 2).ok).toBe(true);
		for (const m of [ALICE, BOB, CAROL]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		// No bot seated: three entrants, so a bye every round.
		closeOpenSeats(lobby, id, ALICE.id);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id, CAROL.id]) }));
		return { lobby, id };
	}

	it('pairs round 1 across the table, gives the middle seat the bye, and seats both players with their built deck', async () => {
		const { lobby, id } = await threeHumanPod();
		const started = playAll(lobby, id, [ALICE, BOB, CAROL]);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		expect(started.room.game!.pod?.phase).toBe('rounds');
		expect(started.room.game!.pod?.round).toBe(1);
		expect(started.room.game!.pod?.rounds).toBe(2); // roundsFor(3) === ceil(log2(3)) === 2
		expect(started.room.game!.pod?.bye).toBe(BOB.id);
		expect(started.room.game!.pod?.results).toEqual([{ round: 1, playerA: BOB.id, playerB: null, gamesA: 2, gamesB: 0 }]);
		expect(started.room.game!.pod?.pairings).toHaveLength(1);
		const pairing = started.room.game!.pod!.pairings[0]!;
		expect(pairing.players).toEqual([ALICE.id, CAROL.id]);

		// Seated with their built deck — the exact marker `fakeChecks`'s `seatState` answered.
		expect(lobby.playerState(id, ALICE.id)).toEqual({ seatedFor: ALICE.id });
		expect(lobby.seats(id, pairing.tableId).map((s) => s.memberId)).toContain(ALICE.id);
		expect(lobby.playerState(id, CAROL.id)).toEqual({ seatedFor: CAROL.id });
	});

	it('three humans and two bots are a five-entrant Swiss: humans first pairs two of the three humans together, and a bot — never the third human — takes the bye', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		for (const m of [BOB, CAROL]) expect(lobby.join(id, m).ok).toBe(true);
		for (const [seat, m] of [ALICE, BOB, CAROL].entries()) expect(lobby.sitSeat(id, m.id, seat).ok).toBe(true);
		for (const m of [ALICE, BOB, CAROL]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		for (const seat of [3, 4]) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		closeOpenSeats(lobby, id, ALICE.id);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id, CAROL.id]) }));
		const started = playAll(lobby, id, [ALICE, BOB, CAROL]);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		// Humans first: the human-only round-1 formula leaves BOB as the odd one out
		// among the three humans (ALICE pairs with CAROL); he takes the bot a
		// human's own round would have left free, and the bot that displaces
		// — never a human — takes the bye.
		expect(started.room.game!.pod).toMatchObject({ round: 1, rounds: 3, bye: 'ai:3' });
		expect(started.room.game!.pod?.pairings.map((p) => p.players)).toEqual([
			[ALICE.id, CAROL.id],
			[BOB.id, 'ai:4'],
		]);
		// Each bot's character is its own seat's, the one the lobby showed —
		// 'ai:3' still names one, even on the bye: its `playerB: null` result
		// names it too (`podPersonas`'s own doc).
		const seats = lobby.get(id)!.game!.pod!;
		expect(Object.keys(seats.personas).sort()).toEqual(['ai:3', 'ai:4']);
	});

	it('with Bots play off, the same pod pairs its three humans alone: the bots only drafted, and a human takes the bye', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		for (const m of [BOB, CAROL]) expect(lobby.join(id, m).ok).toBe(true);
		for (const [seat, m] of [ALICE, BOB, CAROL].entries()) expect(lobby.sitSeat(id, m.id, seat).ok).toBe(true);
		for (const m of [ALICE, BOB, CAROL]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		for (const seat of [3, 4]) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		closeOpenSeats(lobby, id, ALICE.id);
		expect(lobby.setSettings(id, ALICE.id, { botsPlay: false }).ok).toBe(true);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
		// The operator, 2026-11-23: "in the real tournament i want bots to be automatically turned into a bye."
		expect(lobby.setSettings(id, ALICE.id, { botsPlay: true }).ok, 'fixed once the draft is under way').toBe(false);
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id, CAROL.id]) }));
		const started = playAll(lobby, id, [ALICE, BOB, CAROL]);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		expect(started.room.game!.pod).toMatchObject({ round: 1, rounds: 2, bye: BOB.id });
		expect(started.room.game!.pod?.drafters).toEqual([ALICE.id, BOB.id, CAROL.id]);
		expect(started.room.game!.pod?.pairings.map((p) => p.players)).toEqual([[ALICE.id, CAROL.id]]);
		expect(started.room.game!.pod?.results).toEqual([{ round: 1, playerA: BOB.id, playerB: null, gamesA: 2, gamesB: 0 }]);
	});

	it('names a bot entrant by its own seat’s character, even with a closed seat before it', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		standAll(lobby, id);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.setReady(id, ALICE.id, true)).toBe(true);
		expect(lobby.closeSeat(id, ALICE.id, 1, true).ok).toBe(true);
		expect(lobby.aiSeat(id, ALICE.id, 2, true).ok).toBe(true);
		closeOpenSeats(lobby, id, ALICE.id);
		const seat2 = lobby.get(id)!.game!.pod!.seats[2]!;
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id]) }));
		const started = lobby.playPod(id, ALICE.id);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		// The table's second place is pod seat 2: entrant `ai:1`, wearing seat 2's character.
		expect(started.room.game!.pod?.pairings.map((p) => p.players)).toEqual([[ALICE.id, 'ai:1']]);
		expect(started.room.game!.pod?.personas['ai:1']).toEqual({ name: seat2.name, avatarId: seat2.avatarId });
	});

	it('two of its bots paired together play a bot game, each with the pool its own seat drafted', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		standAll(lobby, id);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.setReady(id, ALICE.id, true)).toBe(true);
		for (const seat of [1, 2, 3]) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		closeOpenSeats(lobby, id, ALICE.id);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id]) }));
		const asks: BotGameAsk[] = [];
		wireBotPlay(lobby, { play: (ask) => (asks.push(ask), new Promise(() => {})) });
		const started = lobby.playPod(id, ALICE.id);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		// Four entrants: she plays the bot across from her, and the other two play each other.
		expect(started.room.game!.pod).toMatchObject({ rounds: 2, bye: null, botGames: [{ players: ['ai:1', 'ai:3'] }] });
		expect(started.room.game!.pod?.pairings.map((p) => p.players)).toEqual([[ALICE.id, 'ai:2']]);
		expect(asks.map((a) => a.decks)).toEqual([[{ kind: 'drafted', draftId: id, seat: 1 }, { kind: 'drafted', draftId: id, seat: 3 }]]);
	});

	it("plays round 1, advances BY ITSELF to round 2 paired by score with a NEW bye, then finishes done with standings ranked", async () => {
		const { lobby, id } = await threeHumanPod();
		const started = playAll(lobby, id, [ALICE, BOB, CAROL]);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		const table1 = started.room.game!.pod!.pairings[0]!.tableId;

		lobby.recordGameResult(id, table1, { matchId: 'm-r1-g1', winner: 0 });
		// One win of a bo3 (needs 2): round 1 is not over yet.
		let view = lobby.get(id)!;
		expect(view.game!.pod?.round).toBe(1);
		expect(view.game!.pod?.pairings).toHaveLength(1);

		lobby.recordGameResult(id, table1, { matchId: 'm-r1-g2', winner: 0 });
		view = lobby.get(id)!;
		// Advanced itself — no route, no leader action, just the table going done.
		expect(view.game!.pod?.round).toBe(2);
		// BOB had round 1's bye; CAROL has not had one, and ranks below ALICE
		// (round 1 winner) and BOB (bye) on match points — CAROL gets round 2's.
		expect(view.game!.pod?.bye).toBe(CAROL.id);
		expect(view.game!.pod?.pairings).toHaveLength(1);
		expect(view.game!.pod?.pairings[0]?.players).toEqual([ALICE.id, BOB.id]);
		expect(view.game!.pod?.results).toEqual([
			{ round: 1, playerA: BOB.id, playerB: null, gamesA: 2, gamesB: 0 },
			{ round: 1, playerA: ALICE.id, playerB: CAROL.id, gamesA: 2, gamesB: 0 },
			{ round: 2, playerA: CAROL.id, playerB: null, gamesA: 2, gamesB: 0 },
		]);
		// Not a repeat of round 1's pairing: ALICE already played CAROL.
		expect(view.game!.pod?.pairings.some((p) => p.players.includes(CAROL.id))).toBe(false);

		const table2 = view.game!.pod!.pairings[0]!.tableId;
		lobby.recordGameResult(id, table2, { matchId: 'm-r2-g1', winner: 0 });
		const finished = lobby.recordGameResult(id, table2, { matchId: 'm-r2-g2', winner: 0 });
		expect(finished.ok).toBe(true);

		const done = lobby.get(id)!;
		expect(done.game!.pod?.phase).toBe('done');
		// `podPhaseOf`'s own internal sentinel is one past `rounds` (3), but the
		// WIRE view clamps `round` to `rounds` once done — "round 2 of 2", never
		// "round 3 of 2" — so `phase` is the only place "done" shows.
		expect(done.game!.pod?.round).toBe(2);
		expect(done.game!.pod?.pairings).toEqual([]);
		expect(done.game!.pod?.bye).toBeNull();
		expect(done.game!.pod?.results).toHaveLength(4);

		// ALICE won both her rounds (6 match points) and ranks first; BOB and
		// CAROL each took a bye and lost 0-2 to her, in games nobody timed: level
		// on all five keys and never met, so the seeded draw places them.
		expect(done.game!.pod?.standings).toHaveLength(3);
		expect(done.game!.pod?.standings.map((r) => [r.rank, r.decidedBy])).toEqual([[1, null], [2, 'matchPoints'], [3, 'seededDraw']]);
		expect(done.game!.pod?.standings[0]).toMatchObject({ id: ALICE.id, matchPoints: 6, rank: 1 });
		expect(new Set(done.game!.pod?.standings.slice(1).map((r) => r.id))).toEqual(new Set([BOB.id, CAROL.id]));
		expect(done.game!.pod?.standings.slice(1).every((r) => r.matchPoints === 3)).toBe(true);
	});
});

describe('a 3-member draft room that never sits still reaches rounds — wave 72 §P', () => {
	/**
	 * The gap the manager caught in review: the fallback ready gate ("nobody
	 * sat → every member") lets `startDraft` succeed with `podSeats` all
	 * null — and every LATER reader of `podSeats` (`podDraft`, `built`,
	 * `playPod`) would then see nobody seated, so a room that never
	 * pressed Sit could draft but could never reach `rounds`. `startDraft`
	 * now seats the fallback's own members, in join order, at the moment it
	 * sets `draftStartedAt` — this proves the WHOLE chain agrees from
	 * there: `podDraft`, `playPod`'s pairing, AND a REAL `DraftRooms`
	 * wired to `podDraft` exactly as `http/routes.ts`'s `attachTables` wires
	 * it (`setPodLookup`), with the actual shipped cube.
	 */
	it("auto-seats every member at startDraft, so playPod pairs them and a REAL DraftRooms deals to exactly those three", async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.join(id, CAROL).ok).toBe(true);
		// Nobody ever calls sitPod.
		for (const m of [ALICE, BOB, CAROL]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		fillWithAi(lobby, id, ALICE.id);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);

		// The fallback gate's own gap, closed: without the auto-seat this would
		// be `[]`, and the pod could never pair a round.
		expect(lobby.podDraft(id)?.humans.map((h) => h.participantId)).toEqual([ALICE.id, BOB.id, CAROL.id]);

		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id, CAROL.id]) }));
		expect(lobby.get(id)?.game!.pod?.phase).toBe('building');

		const started = playAll(lobby, id, [ALICE, BOB, CAROL]);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		expect(started.room.game!.pod?.phase).toBe('rounds');
		// Seats 0–2 are theirs and 3–7 the bots'. Humans first: two of the three humans
		// (ALICE, CAROL — the human-only round-1 formula) pair with each other;
		// the third (BOB) takes a bot, since no human is left for him. 8 is
		// even, so no bye; the remaining bots play each other out.
		expect(started.room.game!.pod?.bye).toBeNull();
		expect(started.room.game!.pod?.pairings.map((p) => p.players)).toEqual([
			[ALICE.id, CAROL.id],
			[BOB.id, 'ai:5'],
		]);

		// The pod lookup reads `Lobby.podDraft`, exactly as `http/routes.ts`'s
		// `attachTables` wires it — wired here by hand,
		// against the REAL cube and a REAL `DraftRooms`, to prove the data
		// `startDraft`'s auto-seat produced is what the draft engine actually
		// deals to.
		const load = loadPool(CUBE_FILE);
		if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(load.pool), now: () => 1_700_000_000_000 });
		draftRooms.setPodLookup((podId) => lobby.podDraft(podId));
		const room = draftRooms.open(id);
		expect(
			humanSeats(room.seats)
				.map((s) => s.participantId)
				.sort(),
		).toEqual([ALICE.id, BOB.id, CAROL.id].sort());

		// Reverted (comment out the `if (seated.length === 0) { ... }` auto-seat
		// block in `Lobby.startDraft`): `podDraft(id)` above has no humans,
		// `playPod` refuses `not-drafter`, and the `DraftRooms` deals to
		// nobody (every seat a bot). 3 failed (the three assertions after the
		// gap would first bite). Restored: passes, all assertions above hold.
	});
});

describe('Lobby.close, and the tournaments a pod leaves behind', () => {
	async function podInRound1(dir?: string, now: () => number = () => 1_700_000_000_000): Promise<{ lobby: Lobby; id: string; kept: Tournament[] }> {
		const kept: Tournament[] = [];
		const lobby = await openLobby({ dir: dir ?? (await tempDir()), now, onTournament: (t) => void kept.push(t) });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.sitSeat(id, BOB.id, 4).ok).toBe(true);
		for (const m of [ALICE, BOB]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		// Two people and no bot: one round, the two of them.
		closeOpenSeats(lobby, id, ALICE.id);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
		wireChecks(lobby, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id]) }));
		expect(playAll(lobby, id, [ALICE, BOB]).ok).toBe(true);
		return { lobby, id, kept };
	}

	it('only the owner closes the room; it is forgotten and the matches it was playing are handed back', async () => {
		const { lobby, id } = await podInRound1();
		const table = lobby.get(id)!.game!.pod!.pairings[0]!.tableId;
		expect(lobby.setTableMatch(id, table, 'm-live')).toBe(true);

		expect(lobby.close(id, BOB.id)).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.get(id)).toBeDefined();

		expect(lobby.close(id, ALICE.id)).toEqual({ ok: true, matches: ['m-live'] });
		expect(lobby.get(id)).toBeUndefined();
		expect(lobby.list().some((r) => r.id === id)).toBe(false);
		expect(lobby.close(id, ALICE.id)).toEqual({ ok: false, reason: 'no-room' });
	});

	it('a finished pod leaves the room list a day after its last round, and stays gone across a restart', async () => {
		const dir = await tempDir();
		let clock = 1_700_000_000_000;
		const { lobby, id } = await podInRound1(dir, () => clock);
		const table = lobby.get(id)!.game!.pod!.pairings[0]!.tableId;
		clock += 3_600_000;
		lobby.recordGameResult(id, table, { matchId: 'g1', winner: 0 });
		lobby.recordGameResult(id, table, { matchId: 'g2', winner: 0 });
		expect(lobby.get(id)?.game!.pod?.phase).toBe('done');
		const endedAt = clock;

		// Counted from its last round, not its start (an hour earlier).
		clock = endedAt + FINISHED_TOURNAMENT_SHOWN_MS - 1;
		lobby.touch(id, ALICE.id);
		expect(lobby.offered().map((r) => r.id)).toEqual([id]);

		// The end is stored with the pod (every change is saved as it happens), so a restart reads the same clock.
		const reopened = await openLobby({ dir, now: () => clock });
		wireChecks(reopened, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id]) }));
		reopened.touch(id, ALICE.id);
		expect(reopened.offered().map((r) => r.id)).toEqual([id]);
		clock = endedAt + FINISHED_TOURNAMENT_SHOWN_MS;
		expect(reopened.offered()).toEqual([]);
		// Hidden, not forgotten: the room itself is still there for anyone holding its link.
		expect(reopened.get(id)).toBeDefined();
	});

	it('a finished pod is kept once, with names and standings — closing it afterwards keeps nothing twice', async () => {
		const { lobby, id, kept } = await podInRound1();
		const table = lobby.get(id)!.game!.pod!.pairings[0]!.tableId;
		lobby.recordGameResult(id, table, { matchId: 'g1', winner: 0 });
		expect(kept).toEqual([]);
		lobby.recordGameResult(id, table, { matchId: 'g2', winner: 0 });
		expect(lobby.get(id)?.game!.pod?.phase).toBe('done');

		expect(kept).toHaveLength(1);
		expect(kept[0]).toMatchObject({
			id: `${id}-1700000000000`,
			name: 'Cube night',
			closed: false,
			rounds: 1,
			// No person's name (R12; #27): the AI's alone, and its people by userId, looked up when shown.
			names: { ai: expect.any(String) },
			users: { [ALICE.id]: ALICE.userId, [BOB.id]: BOB.userId },
			faces: { ai: { avatarId: expect.any(String) } },
			standings: [expect.objectContaining({ id: ALICE.id, matchPoints: 3, rank: 1 }), expect.objectContaining({ id: BOB.id, matchPoints: 0, rank: 2 })],
		});
		expect(Object.keys(kept[0]!.names), 'the AI is the only name kept').toEqual(['ai']);
		expect(lobby.close(id, ALICE.id).ok).toBe(true);
		expect(kept).toHaveLength(2);
		expect(kept[1]!.id).toBe(kept[0]!.id);
	});

	it('a draft pod of fewer than four people is kept whole but hidden from the pages (the operator, 2026-11-29)', async () => {
		expect(MIN_DRAFT_TOURNAMENT_PEOPLE).toBe(4);
		const { lobby, id, kept } = await podInRound1();
		const table = lobby.get(id)!.game!.pod!.pairings[0]!.tableId;
		lobby.recordGameResult(id, table, { matchId: 'g1', winner: 0 });
		lobby.recordGameResult(id, table, { matchId: 'g2', winner: 0 });
		expect(kept).toHaveLength(1);
		expect(kept[0]).toMatchObject({ hidden: true, results: [expect.objectContaining({ playerA: ALICE.id, playerB: BOB.id })] });
	});

	it('a pod closed before any match finished keeps nothing; one closed mid-way is kept as closed', async () => {
		const early = await podInRound1();
		expect(early.lobby.close(early.id, ALICE.id).ok).toBe(true);
		expect(early.kept).toEqual([]);

		const kept: Tournament[] = [];
		const three = await (async () => {
			const l = await openLobby({ dir: await tempDir(), onTournament: (t) => void kept.push(t) });
			const made = l.create(ALICE, { name: 'Three', gameType: 'draft', clientMode: 'builtin' });
			if (!made.ok) throw new Error('create failed');
			for (const m of [BOB, CAROL]) expect(l.join(made.room.id, m).ok).toBe(true);
			for (const [i, m] of [ALICE, BOB, CAROL].entries()) expect(l.sitSeat(made.room.id, m.id, i).ok).toBe(true);
			for (const m of [ALICE, BOB, CAROL]) expect(l.setReady(made.room.id, m.id, true)).toBe(true);
			closeOpenSeats(l, made.room.id, ALICE.id);
			approvePlan(l, made.room.id);
			expect(l.startDraft(made.room.id, ALICE.id).ok).toBe(true);
			wireChecks(l, fakeChecks({ draftComplete: true, built: new Set([ALICE.id, BOB.id, CAROL.id]) }));
			expect(playAll(l, made.room.id, [ALICE, BOB, CAROL]).ok).toBe(true);
			return { l, id: made.room.id };
		})();
		const table = three.l.get(three.id)!.game!.pod!.pairings[0]!.tableId;
		three.l.recordGameResult(three.id, table, { matchId: 'g1', winner: 0 });
		three.l.recordGameResult(three.id, table, { matchId: 'g2', winner: 0 });
		expect(three.l.get(three.id)?.game!.pod?.round).toBe(2);
		expect(three.l.close(three.id, ALICE.id).ok).toBe(true);
		expect(kept).toHaveLength(1);
		expect(kept[0]).toMatchObject({ closed: true, rounds: 2 });
	});
});

describe('the AI seats play as the room’s characters', () => {
	it('gives each AI seat a character nobody in the room wears, keeps it through a restart, and names the draft’s bots and the opponent after them', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		const worn = lobby.get(id)!.members[0]!.avatarId;
		for (let seat = 1; seat < 8; seat++) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		const names = lobby.get(id)!.game!.pod!.seats.slice(1).map((s) => s!.name);
		expect(new Set(names).size, 'seven different characters').toBe(7);
		expect(names.map((n) => n.toLowerCase()), 'none of them the one Alice wears').not.toContain(worn);
		expect(names.every((n) => /^[A-Z][a-z]+$/.test(n))).toBe(true);
		// Each seat is dealt as a player: the name, and the character drawn for it in the pod.
		const avatars = lobby.get(id)!.game!.pod!.seats.slice(1).map((s) => s!.name.toLowerCase());
		expect(lobby.podDraft(id)).toEqual({
			seats: 8,
			humans: [{ participantId: ALICE.id, displayName: ALICE.name, seat: 0, ...(worn === undefined ? {} : { avatarId: worn }) }],
			bots: names.map((name, i) => ({ name, avatarId: avatars[i] })),
			plan: DEFAULT_PLAN,
		});
		// Across the table from the one human (draft seat 4, the fourth bot): who the AI plays as.
		expect(lobby.get(id)!.game!.ai.name).toBe(names[3]);

		// Taken out and put back, a seat gets a character again; the others keep theirs.
		expect(lobby.aiSeat(id, ALICE.id, 2, false).ok).toBe(true);
		expect(lobby.aiSeat(id, ALICE.id, 2, true).ok).toBe(true);
		const again = lobby.get(id)!.game!.pod!.seats.slice(1).map((s) => s!.name);
		expect(again.filter((n, i) => i !== 1)).toEqual(names.filter((n, i) => i !== 1));

		const reopened = await openLobby({ dir });
		expect(reopened.get(id)!.game!.pod!.seats.slice(1).map((s) => s!.name), 'kept through a restart').toEqual(again);
		expect(reopened.get(id)!.game!.ai).toEqual(lobby.get(id)!.game!.ai);
	});

	it('draws its AI seats from watchparty’s whole character order, all 23, in its order', () => {
		expect(AVATAR_POOL).toEqual([
			'sage', 'herald', 'cleric', 'knight', 'mage', 'brawler', 'wanderer', 'rogue',
			'gunner', 'chief', 'walker', 'operative',
			'idol', 'recluse', 'phantom', 'harlequin', 'doll', 'imp',
			'apprentice', 'prodigy', 'dreamer', 'sunny', 'mentor',
		]);
	});

	it('a 16-seat pod with one human and 15 AI seats wears 16 different characters, drawn at random and kept through a restart', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Two pods', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		// Alice wears her account's character (`people.ts`), one of the pool's: the AI seats steer around it.
		expect(lobby.setAvatar(id, ALICE.id, 'sage')).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		for (let seat = 1; seat < 16; seat++) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		const room = lobby.get(id)!;
		const faces = [room.members[0]!.avatarId, ...room.game!.pod!.seats.slice(1).map((s) => s!.avatarId)];
		expect(faces).toHaveLength(16);
		expect(new Set(faces).size, 'sixteen different characters').toBe(16);
		expect(faces.slice(1), 'not watchparty’s order').not.toEqual(AVATAR_POOL.filter((a) => a !== faces[0]).slice(0, 15));
		const reopened = await openLobby({ dir });
		expect(reopened.get(id)!.game!.pod!.seats.slice(1).map((s) => s!.avatarId), 'a restart keeps every face').toEqual(faces.slice(1));
	});

	it('past all 23 the AI seats cycle the pool: no face more than twice, and no two neighbours alike', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Four pods', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		// Alice wears her account's character (`people.ts`), one of the pool's: the AI seats steer around it.
		expect(lobby.setAvatar(id, ALICE.id, 'sage')).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		for (let seat = 1; seat < 30; seat++) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		const room = lobby.get(id)!;
		const faces = [room.members[0]!.avatarId!, ...room.game!.pod!.seats.slice(1).map((s) => s!.avatarId!)];
		expect(faces).toHaveLength(30);
		const counts = new Map<string, number>();
		for (const f of faces) counts.set(f, (counts.get(f) ?? 0) + 1);
		expect(counts.size, 'every character in use').toBe(AVATAR_POOL.length);
		expect(Math.max(...counts.values())).toBe(2);
		faces.forEach((f, i) => expect(f, `seat ${i} vs seat ${(i + 1) % faces.length}`).not.toBe(faces[(i + 1) % faces.length]));
	});

	it('a 1v1 room’s AI is a character none of its members wears', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const worn = made.room.members[0]!.avatarId;
		expect(made.room.game!.ai.avatarId).not.toBe(worn);
		expect(made.room.game!.ai.name.toLowerCase()).toBe(made.room.game!.ai.avatarId);
	});
});

describe('closed pod seats', () => {
	async function draftRoom(): Promise<{ lobby: Lobby; id: string }> {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		standAll(lobby, made.room.id);
		return { lobby, id: made.room.id };
	}

	it('the owner closes an empty seat and opens it again; nobody else may, and a taken seat cannot be', async () => {
		const { lobby, id } = await draftRoom();
		expect(lobby.closeSeat(id, BOB.id, 5, true)).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.sitSeat(id, BOB.id, 4).ok).toBe(true);
		expect(lobby.closeSeat(id, ALICE.id, 4, true)).toEqual({ ok: false, reason: 'seat-taken' });
		expect(lobby.closeSeat(id, ALICE.id, 5, true).ok).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats[5]).toEqual({ memberId: CLOSED_SEAT, name: '' });
		expect(lobby.sitSeat(id, BOB.id, 5)).toMatchObject({ ok: false });
		expect(lobby.aiSeat(id, ALICE.id, 5, true)).toEqual({ ok: false, reason: 'seat-taken' });
		expect(lobby.closeSeat(id, ALICE.id, 5, false).ok).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats[5]).toBeNull();
	});

	it('leaves at least two seats open', async () => {
		const { lobby, id } = await draftRoom();
		for (let seat = 2; seat < 8; seat++) expect(lobby.closeSeat(id, ALICE.id, seat, true).ok).toBe(true);
		expect(lobby.closeSeat(id, ALICE.id, 1, true)).toEqual({ ok: false, reason: 'too-few' });
	});

	it('a pod of four deals a draft of four — two players and two AI — and is dealt once the four are filled', async () => {
		const { lobby, id } = await draftRoom();
		for (const seat of [4, 5, 6, 7]) expect(lobby.closeSeat(id, ALICE.id, seat, true).ok).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
		for (const m of [ALICE, BOB]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		expect(lobby.startDraft(id, ALICE.id), 'two seats still open').toEqual({ ok: false, reason: 'not-ready' });
		for (const seat of [2, 3]) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		const deal = lobby.podDraft(id)!;
		expect(deal.seats).toBe(4);
		expect(deal.bots).toHaveLength(2);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id)).toMatchObject({ ok: true });
		expect(lobby.podDraft(id)?.humans.map((h) => h.participantId)).toEqual([ALICE.id, BOB.id]);

		const load = loadPool(CUBE_FILE);
		if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(load.pool), now: () => 1_700_000_000_000 });
		draftRooms.setPodLookup((podId) => lobby.podDraft(podId));
		const room = draftRooms.open(id);
		expect(room.seats.capacity ?? room.seats.seats.length).toBe(4);
		expect(humanSeats(room.seats).map((s) => s.participantId).sort()).toEqual([ALICE.id, BOB.id].sort());
	});
});

describe('the pod seat is the draft table', () => {
	/** Every seat takes the first card of the pack in front of it. */
	function everyonePicks(state: DraftState): DraftState {
		let next = state;
		for (let seat = 0; seat < next.seatCount; seat++) {
			const result = pick(next, seat, packOf(next, seat)[0]!.cardId);
			if (!result.ok) throw new Error(`seat ${seat} could not pick: ${result.reason}`);
			next = result.state;
		}
		return next;
	}

	it('players in seats 1, 4 and 6 draft from those seats: pack 1 passes from seat 1 to seat 2, and seat 4 receives from seat 3', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		for (const m of [BOB, CAROL]) expect(lobby.join(id, m).ok).toBe(true);
		// Seats 1, 4 and 6 of the table, 0-based.
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.sitSeat(id, BOB.id, 3).ok).toBe(true);
		expect(lobby.sitSeat(id, CAROL.id, 5).ok).toBe(true);
		for (const seat of [1, 2, 4, 6, 7]) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		for (const m of [ALICE, BOB, CAROL]) expect(lobby.setReady(id, m.id, true)).toBe(true);
		approvePlan(lobby, id);
		expect(lobby.startDraft(id, ALICE.id)).toMatchObject({ ok: true });

		const load = loadPool(CUBE_FILE);
		if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(load.pool), now: () => 1_700_000_000_000 });
		draftRooms.setPodLookup((podId) => lobby.podDraft(podId));
		const room = draftRooms.open(id);
		const dealt = stateOf(room);
		expect([ALICE, BOB, CAROL].map((m) => seatOf(dealt.table, m.id)), 'each player drafts from the seat they sat in').toEqual([0, 3, 5]);

		const opened = dealt.queues.map((_, seat) => packOf(dealt, seat).map((c) => c.cardId));
		const passed = everyonePicks(dealt);
		expect(pickNumberOf(passed, 0)).toBe(2);
		// Pack 1 passes left: seat 1's pack, less its first pick, is now in front of seat 2 ...
		expect(packOf(passed, 1).map((c) => c.cardId)).toEqual(opened[0]!.slice(1));
		// ... and the player in seat 4 holds what seat 3 opened.
		expect(packOf(passed, seatOf(passed.table, BOB.id)!).map((c) => c.cardId)).toEqual(opened[2]!.slice(1));
	});

	it('a player alone at the pod plays the AI that drafted across the table from the seat they chose', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.sitSeat(id, ALICE.id, 3).ok).toBe(true);
		for (const seat of [0, 1, 2, 4, 5, 6, 7]) expect(lobby.aiSeat(id, ALICE.id, seat, true).ok).toBe(true);
		// Seat 4 of eight faces seat 8.
		expect(lobby.get(id)!.game!.ai.name).toBe(lobby.get(id)!.game!.pod!.seats[7]!.name);
	});
});

describe('a constructed room’s mode', () => {
	/** ALICE leading, BOB in it, both holding a deck; `seated` sits them at the first table. */
	async function constructedRoom(lobby: Lobby, seated: boolean): Promise<{ id: string; tableId: string }> {
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(made.ok).toBe(true);
		if (!made.ok) throw new Error(made.reason);
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		const tableId = made.room.tables[0]!.id;
		for (const who of [ALICE, BOB]) {
			expect(lobby.setPlayerState(made.room.id, who.id, { v: 1, verdict: { legal: true } })).toBe(true);
			if (seated) expect(lobby.sit(made.room.id, tableId, who.id)).toBe(true);
		}
		return { id: made.room.id, tableId };
	}

	it('is null until chosen, and a create may choose it with its options', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		const open = lobby.create(ALICE, { name: 'Open', gameType: 'constructed-1v1', clientMode: 'builtin' });
		expect(open.ok && [open.room.game!.mode, open.room.game!.modeOptions]).toEqual([null, null]);

		const chosen = lobby.create(ALICE, {
			name: 'Gauntlet night',
			gameType: 'constructed-1v1',
			clientMode: 'builtin',
			mode: { mode: 'gauntlet', modeOptions: { family: 'modern' } },
		});
		expect(chosen.ok).toBe(true);
		if (!chosen.ok) return;
		expect([chosen.room.game!.mode, chosen.room.game!.modeOptions]).toEqual(['gauntlet', { family: 'modern' }]);
		const second = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		expect([second.get(chosen.room.id)?.game!.mode, second.get(chosen.room.id)?.game!.modeOptions]).toEqual(['gauntlet', { family: 'modern' }]);
	});

	it('is the leader’s to set, and only in a constructed room', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: POOLS[POOLS.length - 1] });
		const { id } = await constructedRoom(lobby, false);
		const random = { mode: 'random', modeOptions: { pool: 'legacy' } } as const;
		expect(lobby.setMode(id, BOB.id, random)).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.setMode('r-000000000000', ALICE.id, random)).toEqual({ ok: false, reason: 'no-room' });
		expect(lobby.get(id)?.game!.mode).toBeNull();

		const draft = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!draft.ok) throw new Error(draft.reason);
		expect(lobby.setMode(draft.room.id, ALICE.id, random)).toEqual({ ok: false, reason: 'not-constructed' });
	});

	it('keeps every seat but clears every readiness flag and deck hold when it changes, and nothing when it does not', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		const { id, tableId } = await constructedRoom(lobby, true);
		expect(lobby.setReady(id, BOB.id, true)).toBe(true);

		const set = lobby.setMode(id, ALICE.id, { mode: 'random', modeOptions: { pool: 'full' } });
		expect(set.ok).toBe(true);
		if (!set.ok) return;
		expect([set.room.game!.mode, set.room.game!.modeOptions]).toEqual(['random', { pool: 'full' }]);
		expect(set.room.members.map((m) => m.ready)).toEqual([false, false]);
		expect(lobby.playerState(id, ALICE.id)).toBeUndefined();
		expect(lobby.playerState(id, BOB.id)).toBeUndefined();
		// The operator, 2026-10-23: "seats get reliquished when changing game mode. can we try to keep players seated?"
		expect(lobby.seats(id, tableId)).toEqual([
			{ memberId: ALICE.id, ready: false, seat: 0 },
			{ memberId: BOB.id, ready: false, seat: 1 },
		]);

		// The same mode with the same options again changes nothing and clears nothing.
		expect(lobby.setPlayerState(id, BOB.id, { v: 1 })).toBe(true);
		expect(lobby.setMode(id, ALICE.id, { mode: 'random', modeOptions: { pool: 'full' } }).ok).toBe(true);
		expect(lobby.playerState(id, BOB.id)).toEqual({ v: 1 });
		// New options for the same mode are a change.
		expect(lobby.setMode(id, ALICE.id, { mode: 'random', modeOptions: { pool: 'modern' } }).ok).toBe(true);
		expect(lobby.playerState(id, BOB.id)).toBeUndefined();

		const second = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		expect([second.get(id)?.game!.mode, second.get(id)?.game!.modeOptions]).toEqual(['random', { pool: 'modern' }]);
	});

	it('is locked once any seated player is ready, and the refusal changes nothing', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: POOLS[POOLS.length - 1] });
		const { id, tableId } = await constructedRoom(lobby, false);
		expect(lobby.setMode(id, ALICE.id, { mode: 'classic', modeOptions: {} }).ok).toBe(true);
		expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
		expect(lobby.setSeatReady(id, tableId, BOB.id, true)).toBe(true);

		expect(lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} })).toEqual({ ok: false, reason: 'mode-locked' });
		expect(lobby.get(id)?.game!.mode).toBe('classic');
		expect(lobby.seats(id, tableId)).toEqual([
			{ memberId: ALICE.id, ready: false, seat: 0 },
			{ memberId: BOB.id, ready: true, seat: 1 },
		]);

		// Standing down unlocks it.
		expect(lobby.setSeatReady(id, tableId, BOB.id, false)).toBe(true);
		expect(lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }).ok).toBe(true);
	});

	it('is locked once a Gauntlet seat readies or its reveal has started, opens again when it is done, and a new mode forgets it', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		const { id, tableId } = await constructedRoom(lobby, false);
		expect(lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }).ok).toBe(true);
		const classic = { mode: 'classic', modeOptions: {} } as const;

		expect(lobby.sit(id, tableId, ALICE.id) && lobby.setSeatReady(id, tableId, ALICE.id, true)).toBe(true);
		expect(lobby.setGauntlet(id, newGauntlet())).toBe(true);
		expect(lobby.setMode(id, ALICE.id, classic)).toEqual({ ok: false, reason: 'mode-locked' });
		expect(lobby.setSeatReady(id, tableId, ALICE.id, false)).toBe(true);

		const revealing = { ...newGauntlet(), phase: 'reveal' as const };
		expect(lobby.setGauntlet(id, revealing)).toBe(true);
		expect(lobby.setMode(id, ALICE.id, classic)).toEqual({ ok: false, reason: 'mode-locked' });
		// A restart keeps the draw and the lock.
		const second = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
		expect(second.gauntlet(id)?.phase).toBe('reveal');
		expect(second.setMode(id, ALICE.id, classic)).toEqual({ ok: false, reason: 'mode-locked' });

		expect(lobby.setGauntlet(id, { ...revealing, phase: 'done', winner: 0 })).toBe(true);
		expect(lobby.setMode(id, ALICE.id, classic).ok).toBe(true);
		expect(lobby.gauntlet(id)).toBeNull();
	});

	it('goes back to unchosen when the room switches game type', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: POOLS[POOLS.length - 1] });
		const { id } = await constructedRoom(lobby, false);
		expect(lobby.setMode(id, ALICE.id, { mode: 'random', modeOptions: { pool: 'standard' } }).ok).toBe(true);
		const drafted = lobby.setGameType(id, ALICE.id, 'draft');
		expect(drafted.ok && [drafted.room.game!.mode, drafted.room.game!.modeOptions]).toEqual([null, null]);
	});

	it('locks the game type exactly when the mode is locked: a ready seat or a Gauntlet under way, freed once it is done', async () => {
		const lobby = await openLobby({ dir: await tempDir(), defaultFormat: POOLS[POOLS.length - 1] });
		const { id, tableId } = await constructedRoom(lobby, false);
		expect(lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }).ok).toBe(true);
		expect(lobby.sit(id, tableId, BOB.id)).toBe(true);

		expect(lobby.setSeatReady(id, tableId, BOB.id, true)).toBe(true);
		expect(lobby.setGameType(id, ALICE.id, 'draft')).toEqual({ ok: false, reason: 'mode-locked' });
		expect(lobby.get(id)?.gameType).toBe('constructed-1v1');
		expect(lobby.setSeatReady(id, tableId, BOB.id, false)).toBe(true);

		const revealing = { ...newGauntlet(), phase: 'reveal' as const };
		expect(lobby.setGauntlet(id, revealing)).toBe(true);
		expect(lobby.setGameType(id, ALICE.id, 'draft')).toEqual({ ok: false, reason: 'mode-locked' });

		expect(lobby.setGauntlet(id, { ...revealing, phase: 'done', winner: 0 })).toBe(true);
		const drafted = lobby.setGameType(id, ALICE.id, 'draft');
		expect(drafted.ok && drafted.room.gameType).toBe('draft');
		const back = lobby.setGameType(id, ALICE.id, 'constructed-1v1');
		expect(back.ok && [back.room.gameType, back.room.game!.mode]).toEqual(['constructed-1v1', null]);
	});

	it('restores a stored unchosen mode as unchosen, and quarantines a mode it does not know', async () => {
		const dir = await tempDir();
		writeFixtureRoom(dir, 'r-mmmmmmmmmmm3', legacyApp({ mode: null, modeOptions: null }));
		writeFixtureRoom(dir, 'r-mmmmmmmmmmm4', legacyApp({ mode: 'sealed', modeOptions: {} }));
		writeFixtureRoom(dir, 'r-mmmmmmmmmmm5', legacyApp({ mode: 'random', modeOptions: { pool: 'pauper' } }));
		const logged: Record<string, unknown>[] = [];
		const lobby = await openLobby({ dir, log: (e) => void logged.push(e) });

		expect(lobby.get('r-mmmmmmmmmmm3')?.game!.mode).toBeNull();
		expect(lobby.get('r-mmmmmmmmmmm4')).toBeUndefined();
		expect(lobby.get('r-mmmmmmmmmmm5')).toBeUndefined();
		const quarantined = logged.filter((e) => e.event === 'room-quarantined');
		expect(quarantined.map((e) => e.roomId).sort()).toEqual(['r-mmmmmmmmmmm4', 'r-mmmmmmmmmmm5']);
		expect(quarantined.every((e) => String(e.reason).includes('app.game.mode'))).toBe(true);
	});
});

/*
 * Tournament mode (docs/planning/tournament-mode-plan.md): a Constructed
 * room with `settings.tournament` on plays the SAME Swiss pod a `draft`
 * room's `podSeats`/`pod` already do — this is the generalisation's own
 * proof, not a second engine.
 */
describe('tournament mode — docs/planning/tournament-mode-plan.md', () => {
	/** A Constructed room, `mode`, with Tournament on and nobody seated yet. */
	async function tournamentRoom(
		lobby: Lobby,
		leader: { id: string; name: string; userId: string | null },
		mode: 'classic' | 'gauntlet' | 'random' = 'classic',
		testing = false,
	): Promise<string> {
		const made = lobby.create(leader, {
			name: 'Tournament night',
			gameType: 'constructed-1v1',
			clientMode: 'builtin',
			mode: mode === 'random' ? { mode: 'random', modeOptions: { pool: 'full' } } : { mode, modeOptions: {} },
			...(testing ? { testing: true } : {}),
		});
		if (!made.ok) throw new Error('create failed');
		// Every test below sits some subset of ALICE/BOB/CAROL; joining both
		// unconditionally keeps the helper the same call for all of them.
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		expect(lobby.join(made.room.id, CAROL).ok).toBe(true);
		expect(lobby.setSettings(made.room.id, leader.id, { tournament: true }).ok).toBe(true);
		standAll(lobby, made.room.id);
		return made.room.id;
	}

	it('turns a Constructed room’s podSeats on: sit/stand/ai/close all refuse "not-draft" until the toggle is on', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 0)).toEqual({ ok: false, reason: 'not-draft' });
		expect(lobby.standSeat(id, ALICE.id)).toEqual({ ok: false, reason: 'not-draft' });
		expect(lobby.aiSeat(id, ALICE.id, 1, true)).toEqual({ ok: false, reason: 'not-draft' });
		expect(lobby.closeSeat(id, ALICE.id, 2, true)).toEqual({ ok: false, reason: 'not-draft' });

		expect(lobby.setSettings(id, ALICE.id, { tournament: true }).ok).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
		expect(lobby.aiSeat(id, ALICE.id, 2, true).ok).toBe(true);
		expect(lobby.closeSeat(id, ALICE.id, 3, true).ok).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats.map((s) => s?.memberId ?? null)).toEqual([ALICE.id, BOB.id, AI_SEAT, CLOSED_SEAT, null, null, null, null]);
	});

	describe('tournament + Gauntlet: a per-TABLE GauntletState (this lane), not the old per-room one', () => {
		it('turns tournament on while the room’s mode is gauntlet, and switches to gauntlet with tournament already on — both now allowed', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const made = lobby.create(ALICE, {
				name: 'Kitchen table',
				gameType: 'constructed-1v1',
				clientMode: 'builtin',
				mode: { mode: 'gauntlet', modeOptions: {} },
			});
			if (!made.ok) throw new Error('create failed');
			const id = made.room.id;
			expect(lobby.setSettings(id, ALICE.id, { tournament: true }).ok).toBe(true);
			expect(magicView(lobby.get(id))?.settings.tournament).toBe(true);

			// The other order: tournament already on, then switching the mode to Gauntlet.
			const classic = lobby.create(ALICE, { name: 'Other table', gameType: 'constructed-1v1', clientMode: 'builtin' });
			if (!classic.ok) throw new Error('create failed');
			expect(lobby.setSettings(classic.room.id, ALICE.id, { tournament: true }).ok).toBe(true);
			expect(lobby.setMode(classic.room.id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }).ok).toBe(true);
			expect(lobby.get(classic.room.id)?.game!.mode).toBe('gauntlet');
		});

		it('keys the Gauntlet by TABLE: two tables of the same room hold independent states, a restart restores both, and clearing one leaves the other', async () => {
			const dir = await tempDir();
			const lobby = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
			const made = lobby.create(ALICE, {
				name: 'Two tables',
				gameType: 'constructed-1v1',
				clientMode: 'builtin',
				mode: { mode: 'gauntlet', modeOptions: {} },
			});
			if (!made.ok) throw new Error('create failed');
			const id = made.room.id;
			const t1 = made.room.tables[0]!.id;
			const t2 = lobby.addTable(id, ALICE.id);
			if (!t2.ok) throw new Error('addTable failed');

			const g1 = { ...newGauntlet(), phase: 'reveal' as const, era: { id: 'e1', family: 'modern', title: 'e1' } };
			const g2 = { ...newGauntlet(), phase: 'banpick' as const, era: { id: 'e2', family: 'modern', title: 'e2' } };
			expect(lobby.setGauntlet(id, g1, t1)).toBe(true);
			expect(lobby.setGauntlet(id, g2, t2.table.id)).toBe(true);
			expect(lobby.gauntlet(id, t1)?.phase).toBe('reveal');
			expect(lobby.gauntlet(id, t2.table.id)?.phase).toBe('banpick');
			// The no-tableId default reads `tables[0]` — unaffected by the second table.
			expect(lobby.gauntlet(id)?.phase).toBe('reveal');

			const second = await openLobby({ dir, defaultFormat: POOLS[POOLS.length - 1] });
			expect(second.gauntlet(id, t1)?.era?.id).toBe('e1');
			expect(second.gauntlet(id, t2.table.id)?.era?.id).toBe('e2');

			expect(lobby.setGauntlet(id, null, t1)).toBe(true);
			expect(lobby.gauntlet(id, t1)).toBeNull();
			expect(lobby.gauntlet(id, t2.table.id)?.phase).toBe('banpick');
		});

		it('tournamentPairingOf: null outside a tournament, the pairing once locked, AI always last', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const made = lobby.create(ALICE, { name: 'Pairing', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'gauntlet', modeOptions: {} } });
			if (!made.ok) throw new Error('create failed');
			const id = made.room.id;
			const tableId = made.room.tables[0]!.id;
			expect(lobby.tournamentPairingOf(id, tableId)).toBeNull();

			expect(lobby.setSettings(id, ALICE.id, { tournament: true, tournamentDecks: 'locked' }).ok).toBe(true);
			expect(lobby.join(id, BOB).ok).toBe(true);
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			expect(lobby.setReady(id, ALICE.id, true)).toBe(true);
			expect(lobby.setReady(id, BOB.id, true)).toBe(true);
			expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
			const dealtTable = lobby.get(id)!.game!.pod!.pairings[0]!.tableId;
			expect(lobby.tournamentPairingOf(id, dealtTable)).toEqual({ entrants: [ALICE.id, BOB.id] });

			// A human vs. an AI entrant: the AI's id is always LAST, whichever
			// order the Swiss pairing itself produced.
			const vsAi = lobby.create(CAROL, { name: 'Pairing vs AI', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'gauntlet', modeOptions: {} } });
			if (!vsAi.ok) throw new Error('create failed');
			expect(lobby.setSettings(vsAi.room.id, CAROL.id, { tournament: true, tournamentDecks: 'per-round' }).ok).toBe(true);
			expect(lobby.sitSeat(vsAi.room.id, CAROL.id, 0).ok).toBe(true);
			expect(lobby.aiSeat(vsAi.room.id, CAROL.id, 1, true).ok).toBe(true);
			expect(lobby.setReady(vsAi.room.id, CAROL.id, true)).toBe(true);
			expect(lobby.startDraft(vsAi.room.id, CAROL.id).ok).toBe(true);
			const aiTable = lobby.get(vsAi.room.id)!.game!.pod!.pairings[0]!.tableId;
			const pairing = lobby.tournamentPairingOf(vsAi.room.id, aiTable);
			expect(pairing?.entrants[0]).toBe(CAROL.id);
			expect(pairing?.entrants[1]).toMatch(/^ai:/);
			// …and plays as its own character, the one the pod's standings and pairings name it by.
			expect(pairing?.ai).toEqual(lobby.get(vsAi.room.id)!.game!.pod!.personas[pairing!.entrants[1]]);
			expect(pairing?.ai?.avatarId).toBeDefined();
			expect(lobby.tournamentPairingOf(id, dealtTable)?.ai).toBeUndefined();
		});

		it('a Gauntlet tournament locks no decks: it reads per-round whatever the setting, and a switch back to Classic keeps the leader’s locked', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const made = lobby.create(ALICE, { name: 'Gauntlet event', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'gauntlet', modeOptions: {} } });
			if (!made.ok) throw new Error('create failed');
			const id = made.room.id;
			expect(lobby.setSettings(id, ALICE.id, { tournament: true, tournamentDecks: 'locked' }).ok).toBe(true);
			expect(magicView(lobby.get(id))!.settings.tournamentDecks).toBe('per-round');
			expect(lobby.setMode(id, ALICE.id, { mode: 'classic', modeOptions: {} }).ok).toBe(true);
			expect(magicView(lobby.get(id))!.settings.tournamentDecks).toBe('locked');
			expect(lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }).ok).toBe(true);
			expect(magicView(lobby.get(id))!.settings.tournamentDecks).toBe('per-round');
		});

		it('leaves Classic and All Random unaffected, in either order', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
			if (!made.ok) throw new Error('create failed');
			const id = made.room.id;
			expect(lobby.setMode(id, ALICE.id, { mode: 'classic', modeOptions: {} }).ok).toBe(true);
			expect(lobby.setSettings(id, ALICE.id, { tournament: true }).ok).toBe(true);
			expect(lobby.setMode(id, ALICE.id, { mode: 'random', modeOptions: { pool: 'full' } }).ok).toBe(true);
			expect(magicView(lobby.get(id))?.settings.tournament).toBe(true);
			expect(lobby.get(id)?.game!.mode).toBe('random');
		});
	});

	describe('Lock seats (startDraft’s tournament branch)', () => {
		it('refuses fewer than 2 entrants, and an all-AI field — ruling 7’s auto-lock never fires for either', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE);
			// No legal deck yet: Alice alone is not ready, so adding the AI (2
			// entrants) does not auto-lock — the field is still short a ready human.
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.aiSeat(id, ALICE.id, 1, true).ok).toBe(true);
			expect(lobby.get(id)?.game!.draftStartedAt).toBeNull();
			expect(lobby.startDraft(id, ALICE.id)).toEqual({ ok: false, reason: 'not-ready' });

			// Alice stands: only the AI seat is left — an all-AI field, which never locks itself.
			expect(lobby.standSeat(id, ALICE.id).ok).toBe(true);
			expect(lobby.get(id)?.game!.draftStartedAt).toBeNull();
			expect(lobby.startDraft(id, ALICE.id)).toEqual({ ok: false, reason: 'not-ready' });
			expect(lobby.get(id)?.game!.draftStartedAt).toBeNull();
		});

		it('ruling 7 (operator, 2026-10-22: "the seats lock when all players are ready"): the lock fires by itself, on whichever action completes the field — no explicit press', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const randomId = await tournamentRoom(lobby, ALICE, 'random');
			expect(lobby.sitSeat(randomId, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(randomId, BOB.id, 1).ok).toBe(true);
			expect(lobby.setReady(randomId, ALICE.id, true)).toBe(true);
			expect(lobby.get(randomId)?.game!.draftStartedAt).toBeNull();
			// Bob's own Ready is the LAST thing the field needed — it locks by itself.
			expect(lobby.setReady(randomId, BOB.id, true)).toBe(true);
			expect(lobby.get(randomId)?.game!.draftStartedAt).not.toBeNull();
			expect(lobby.get(randomId)?.game!.pod?.round).toBe(1);

			// Adding the second entrant (an AI, always ready) can itself complete
			// the field, with no Ready of its own.
			const aiId = await tournamentRoom(lobby, ALICE, 'random');
			expect(lobby.sitSeat(aiId, ALICE.id, 0).ok).toBe(true);
			expect(lobby.setReady(aiId, ALICE.id, true)).toBe(true);
			expect(lobby.get(aiId)?.game!.draftStartedAt).toBeNull();
			expect(lobby.aiSeat(aiId, ALICE.id, 1, true).ok).toBe(true);
			expect(lobby.get(aiId)?.game!.draftStartedAt).not.toBeNull();
		});


		it('a real run, 2026-10-22 (room r-228e5e39987e): the leader sat at the room’s own 1v1 table before turning Tournament on — the lock unseats it, so nothing stale is left to draw', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'classic', modeOptions: {} } });
			if (!made.ok) throw new Error('create failed');
			const id = made.room.id;
			const staleTableId = made.room.tables[0]!.id;
			// Alice sits at the room's ordinary 1v1 table — exactly as she could
			// before ever touching Tournament — and is never asked to stand.
			expect(lobby.sit(id, staleTableId, ALICE.id)).toBe(true);
			expect(lobby.setSettings(id, ALICE.id, { tournament: true, tournamentDecks: 'per-round' }).ok).toBe(true);
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.aiSeat(id, ALICE.id, 1, true).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id]) }));
			expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);

			const locked = magicView(lobby.get(id))!;
			const stale = locked.tables.find((t) => t.id === staleTableId);
			expect(stale, 'the stale table is still THERE (tables are never removed), but unseated').toBeDefined();
			expect(stale!.players).toEqual([]);
			expect(stale!.matchId).toBeNull();
			// Round 1's own, freshly-made table is a DIFFERENT one, and holds Alice.
			const round1 = locked.game!.pod!.pairings[0]!.tableId;
			expect(round1).not.toBe(staleTableId);
			expect(locked.tables.find((t) => t.id === round1)?.players.some((p) => p.memberId === ALICE.id)).toBe(true);
		});

		it('Classic: refuses a human with no legal deck chosen; All Random: refuses a human who has not readied', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const classicId = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(classicId, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(classicId, BOB.id, 1).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id]) })); // BOB has none
			expect(lobby.startDraft(classicId, ALICE.id)).toEqual({ ok: false, reason: 'not-ready' });
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
			expect(lobby.startDraft(classicId, ALICE.id).ok).toBe(true);

			const randomId = await tournamentRoom(lobby, ALICE, 'random');
			expect(lobby.sitSeat(randomId, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(randomId, BOB.id, 1).ok).toBe(true);
			expect(lobby.setReady(randomId, ALICE.id, true)).toBe(true);
			// BOB never readies — Classic's legal-deck check does not apply here.
			expect(lobby.startDraft(randomId, ALICE.id)).toEqual({ ok: false, reason: 'not-ready' });
			expect(lobby.setReady(randomId, BOB.id, true)).toBe(true);
			expect(lobby.startDraft(randomId, ALICE.id).ok).toBe(true);
		});

		it('an AI entrant is always ready, never checked', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.aiSeat(id, ALICE.id, 1, true).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id]) }));
			expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
		});

		it('fixes the field: nothing seats, stands, or adds/removes an AI once locked', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
			expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);

			expect(lobby.sitSeat(id, CAROL.id, 2)).toEqual({ ok: false, reason: 'not-lobby' });
			expect(lobby.standSeat(id, ALICE.id)).toEqual({ ok: false, reason: 'not-lobby' });
			expect(lobby.aiSeat(id, ALICE.id, 2, true)).toEqual({ ok: false, reason: 'not-lobby' });
			expect(lobby.closeSeat(id, ALICE.id, 2, true)).toEqual({ ok: false, reason: 'not-lobby' });
			// Settings are refused once the pod has left its lobby, same as a draft room's.
			expect(lobby.setSettings(id, ALICE.id, { tournamentDecks: 'per-round' })).toEqual({ ok: false, reason: 'draft-started' });
		});

		it('deals round 1 at once, Bo3 with sideboarding (the pod’s own format), and the pod reads back as a tournament, not a draft', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;

			expect(started.room.game!.pod?.phase).toBe('rounds');
			expect(started.room.game!.pod?.round).toBe(1);
			expect(started.room.game!.pod?.rounds).toBe(1); // roundsFor(2) === 1
			expect(started.room.game!.pod?.pairings).toEqual([{ tableId: started.room.game!.pod!.pairings[0]!.tableId, players: [ALICE.id, BOB.id] }]);
			// No draft to report: a constructed tournament pod has no plan.
			expect(started.room.game!.pod?.plan).toBeNull();
			expect(started.room.game!.pod?.verdict).toBeNull();
			expect(started.room.game!.pod?.drafters).toEqual([ALICE.id, BOB.id]);
			expect(started.room.game!.pod?.built).toEqual([ALICE.id, BOB.id]);

			const table = started.room.tables.find((t) => t.id === started.room.game!.pod!.pairings[0]!.tableId)!;
			expect(table.series).toMatchObject({ length: 3, phase: 'seating' });
		});

		it('archives to the stats Tournaments tab exactly as a pod does, with every AI entrant named', async () => {
			const archived: Tournament[] = [];
			const lobby = await openLobby({ dir: await tempDir(), onTournament: (t) => archived.push(t) });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.aiSeat(id, ALICE.id, 1, true).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id]) }));
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			const tableId = started.room.game!.pod!.pairings[0]!.tableId;
			lobby.recordGameResult(id, tableId, { matchId: 'm-1', winner: 0 });
			const finished = lobby.recordGameResult(id, tableId, { matchId: 'm-2', winner: 0 });
			expect(finished.ok).toBe(true);
			expect(lobby.get(id)?.game!.pod?.phase).toBe('done');
			expect(archived).toHaveLength(1);
			expect(archived[0]!.names, 'no person is kept by name').not.toHaveProperty(ALICE.id);
			expect(archived[0]!.users?.[ALICE.id]).toBe(ALICE.userId);
			expect(Object.keys(archived[0]!.names)).toContain('ai:1');
			expect(archived[0]!.faces?.['ai:1']?.avatarId, 'an AI entrant keeps the character its seat was given').toEqual(expect.any(String));
			expect(archived[0]!.standings[0]).toMatchObject({ id: ALICE.id, rank: 1 });
		});
		// The operator, 2026-11-20: *"as soon as a tournament begins, the players are locked in regardless of what happens afterwards"*.
		it('an entrant who leaves is still named: in the room while they are gone, after a restart, and in the archive', async () => {
			const archived: Tournament[] = [];
			const dir = await tempDir();
			const lobby = await openLobby({ dir, onTournament: (t) => archived.push(t) });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.join(id, BOB).ok).toBe(true);
			expect(lobby.setAvatar(id, BOB.id, 'rogue')).toBe(true);
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
			expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);

			expect(lobby.leave(id, BOB.id)).toMatchObject({ ok: true });
			expect(lobby.get(id)!.members.map((m) => m.id)).not.toContain(BOB.id);
			expect(lobby.get(id)!.game!.pod!.personas[BOB.id], 'named in the room after leaving it').toEqual({ name: BOB.name, avatarId: 'rogue' });
			expect(archived).toHaveLength(1);
			expect(archived[0]!.users, 'both entrants kept by userId, the one who left too').toEqual({ [ALICE.id]: ALICE.userId, [BOB.id]: BOB.userId });

			// A restart keeps who entered, never their name (R12), and their account names them again.
			const reopened = await openLobby({ dir });
			wireChecks(reopened, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
			expect(reopened.get(id)!.game!.pod!.personas).not.toHaveProperty(BOB.id);
			expect(reopened.departedOf(id)).toEqual([{ memberId: BOB.id, userId: BOB.userId }]);
			reopened.nameDeparted(id, BOB.id, { name: 'bob-renamed', sprite: 'knight', look: undefined });
			expect(reopened.get(id)!.game!.pod!.personas[BOB.id]).toEqual({ name: 'bob-renamed', avatarId: 'knight' });
			expect(reopened.departedOf(id), 'nobody still in the room').not.toContainEqual(expect.objectContaining({ memberId: ALICE.id }));
		});
	});

	describe('a 3-human tournament with a bye, through two rounds', () => {
		async function threeHumanTournament(): Promise<{ lobby: Lobby; id: string }> {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			expect(lobby.sitSeat(id, CAROL.id, 2).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id, CAROL.id]) }));
			return { lobby, id };
		}

		it('pairs round 1 across the table and gives the middle seat the bye', async () => {
			const { lobby, id } = await threeHumanTournament();
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			expect(started.room.game!.pod?.rounds).toBe(2); // roundsFor(3) === 2
			expect(started.room.game!.pod?.bye).toBe(BOB.id);
			expect(started.room.game!.pod?.results).toEqual([{ round: 1, playerA: BOB.id, playerB: null, gamesA: 2, gamesB: 0 }]);
			expect(started.room.game!.pod?.pairings[0]?.players).toEqual([ALICE.id, CAROL.id]);
		});

		it('advances by itself to round 2, then finishes done, archived, with standings ranked', async () => {
			const archived: Tournament[] = [];
			const { lobby, id } = await threeHumanTournament();
			// threeHumanTournament's lobby has no onTournament wired — reopen with one, same dir is not needed here: record directly.
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			const table1 = started.room.game!.pod!.pairings[0]!.tableId;
			lobby.recordGameResult(id, table1, { matchId: 'm-r1-g1', winner: 0 });
			lobby.recordGameResult(id, table1, { matchId: 'm-r1-g2', winner: 0 });

			const view = lobby.get(id)!;
			expect(view.game!.pod?.round).toBe(2);
			expect(view.game!.pod?.bye).toBe(CAROL.id);
			expect(view.game!.pod?.pairings[0]?.players).toEqual([ALICE.id, BOB.id]);

			const table2 = view.game!.pod!.pairings[0]!.tableId;
			lobby.recordGameResult(id, table2, { matchId: 'm-r2-g1', winner: 0 });
			const finished = lobby.recordGameResult(id, table2, { matchId: 'm-r2-g2', winner: 0 });
			expect(finished.ok).toBe(true);

			const done = lobby.get(id)!;
			expect(done.game!.pod?.phase).toBe('done');
			expect(done.game!.pod?.standings[0]).toMatchObject({ id: ALICE.id, matchPoints: 6, rank: 1 });
			void archived; // onTournament is proven by the 2-player test above; this one proves the round math.
		});

		// r-67759762d971, 2026-11-17: a disconnect freed a player's settled round-1 seat while their
		// round-2 table sat between games, and took the room-wide deck with it — the sideboard step
		// then had no deck to draw and the player had no way to game 2.
		it('a disconnect frees a settled earlier round’s seat and keeps the deck the current round’s series still plays', async () => {
			const { lobby, id } = await threeHumanTournament();
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			const table1 = started.room.game!.pod!.pairings[0]!.tableId;
			lobby.recordGameResult(id, table1, { matchId: 'm-r1-g1', winner: 0 });
			lobby.recordGameResult(id, table1, { matchId: 'm-r1-g2', winner: 0 });
			const table2 = lobby.get(id)!.game!.pod!.pairings[0]!.tableId;
			expect(lobby.setTableMatch(id, table2, 'm-r2-g1')).toBe(true);
			lobby.recordGameResult(id, table2, { matchId: 'm-r2-g1', winner: 1 });
			expect(magicView(lobby.get(id))!.tables.find((t) => t.id === table2)!.series.phase).toBe('sideboarding');
			expect(lobby.setPlayerState(id, ALICE.id, { held: 'the drafted deck' })).toBe(true);

			expect(lobby.releaseAbandonedSeats(ALICE.id)).toEqual([{ roomId: id, tableId: table1 }]);
			expect(lobby.seats(id, table2).map((s) => s.memberId)).toContain(ALICE.id);
			expect(lobby.playerState(id, ALICE.id)).toEqual({ held: 'the drafted deck' });
		});
	});

	describe('the fifth tiebreak: each game timed from its match’s start to its result (the operator, 2026-10-23)', () => {
		it('carries each game’s length into the pod’s result, by the seat each entrant played from, and the standings rank by its median — through a restart', async () => {
			const dir = await tempDir();
			let clock = 1_000_000;
			const lobby = await openLobby({ dir, now: () => clock });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			// The AI in seat 0 and Alice in seat 1: the pairing names the AI first, and its table seats Alice at 0.
			expect(lobby.aiSeat(id, ALICE.id, 0, true).ok).toBe(true);
			expect(lobby.sitSeat(id, ALICE.id, 1).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id]) }));
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			const pairing = started.room.game!.pod!.pairings[0]!;
			expect(pairing.players).toEqual(['ai:0', ALICE.id]);
			const tableId = pairing.tableId;
			expect(started.room.tables.find((t) => t.id === tableId)!.players.map((p) => p.memberId)).toEqual([ALICE.id]);

			// Game 1: ten minutes, Alice (table seat 0) wins. A restart mid-game keeps its clock.
			expect(lobby.setTableMatch(id, tableId, 'm-g1')).toBe(true);
			const reopened = await openLobby({ dir, now: () => clock });
			clock += 600_000;
			expect(reopened.recordGameResult(id, tableId, { matchId: 'm-g1', winner: 0 }).ok).toBe(true);
			// Game 2: four minutes, Alice again.
			expect(reopened.setTableMatch(id, tableId, 'm-g2')).toBe(true);
			clock += 240_000;
			expect(reopened.recordGameResult(id, tableId, { matchId: 'm-g2', winner: 0 }).ok).toBe(true);

			const after = await openLobby({ dir, now: () => clock });
			const pod = after.get(id)!.game!.pod!;
			expect(pod.phase).toBe('done');
			// Each entrant's games are its own seat's: the AI took none of Alice's two.
			expect(pod.results).toEqual([{ round: 1, playerA: 'ai:0', playerB: ALICE.id, gamesA: 0, gamesB: 2, gameMs: [600_000, 240_000] }]);
			expect(pod.standings.map((r) => [r.id, r.rank, r.medianGameMs, r.decidedBy])).toEqual([
				[ALICE.id, 1, 420_000, null],
				['ai:0', 2, 420_000, 'matchPoints'],
			]);
			// The wire's table carries no timing of its own.
			expect(magicView(after.get(id))!.tables.find((t) => t.id === tableId)!.series.games).toEqual([
				{ matchId: 'm-g1', winner: 0 },
				{ matchId: 'm-g2', winner: 0 },
			]);
		});
	});

	describe('AI entrants (operator, 2026-10-22: reversing the plan’s "no AI seats")', () => {
		it('names each AI entrant past the lobby: the character its seat was given, on the pod view (the bracket read "AI" with no avatar, 2026-10-23)', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.aiSeat(id, ALICE.id, 1, true).ok).toBe(true);
			const seat = lobby.get(id)!.game!.pod?.seats[1];
			expect(seat?.avatarId).toBeTruthy();
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id]) }));
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			expect(started.room.game!.pod?.personas).toEqual({ 'ai:1': { name: seat!.name, avatarId: seat!.avatarId } });
		});

		it('an AI entrant seated before the lock plays round 1 against its human, settled by a reported result', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.aiSeat(id, ALICE.id, 1, true).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id]) }));
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			expect(started.room.game!.pod?.pairings[0]?.players).toEqual([ALICE.id, 'ai:1']);
			const table = started.room.tables.find((t) => t.id === started.room.game!.pod!.pairings[0]!.tableId)!;
			// The AI never gets a real seat: `null`, exactly as a vs-bot table already works.
			expect(table.players.map((p) => p.memberId)).toEqual([ALICE.id]);

			const r1 = lobby.recordGameResult(id, table.id, { matchId: 'm-1', winner: 0 });
			expect(r1.ok).toBe(true);
			const r2 = lobby.recordGameResult(id, table.id, { matchId: 'm-2', winner: 0 });
			expect(r2.ok).toBe(true);
			expect(lobby.get(id)?.game!.pod?.phase).toBe('done');
			expect(lobby.get(id)?.game!.pod?.standings[0]).toMatchObject({ id: ALICE.id, rank: 1 });
		});

		it('an AI-vs-AI pairing settles at once, with no table — deterministically, the lower seat winning', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			// seat 0 and 2: AI; seat 1: ALICE; seat 3: BOB — round 1 "across the table" pairs 0v2 (AI vs AI) and 1v3 (human vs human).
			expect(lobby.aiSeat(id, ALICE.id, 0, true).ok).toBe(true);
			expect(lobby.sitSeat(id, ALICE.id, 1).ok).toBe(true);
			expect(lobby.aiSeat(id, ALICE.id, 2, true).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 3).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;

			// Only ONE live pairing — the AI-vs-AI one settled without a table.
			expect(started.room.game!.pod?.pairings).toHaveLength(1);
			expect(started.room.game!.pod?.pairings[0]?.players).toEqual([ALICE.id, BOB.id]);
			expect(started.room.game!.pod?.results).toEqual([{ round: 1, playerA: 'ai:0', playerB: 'ai:2', gamesA: 2, gamesB: 0 }]);
			expect(started.room.tables).toHaveLength(2); // the room's own hidden table[0], plus ALICE vs BOB's — none for the AI pairing.
		});

		describe('bot games: two AI entrants play their pairing out in Forge (the operator, 2026-11-07)', () => {
			/** A bot player whose every game waits on the test: `asks` in the order asked, each settled by hand. */
			function heldBotPlayer(): { botGames: { play: NonNullable<GameHooks['playBotGame']> }; asks: { ask: BotGameAsk; settle: (r: { wins: [number, number]; gameMs: number[] } | null) => void }[] } {
				const asks: { ask: BotGameAsk; settle: (r: { wins: [number, number]; gameMs: number[] } | null) => void }[] = [];
				return { asks, botGames: { play: (ask) => new Promise((settle) => asks.push({ ask, settle })) } };
			}
			const flush = () => new Promise((done) => setTimeout(done, 0));

			/** Seats 0 and 2 AI, Alice 1, Bob 3: round 1 pairs the two AI together and Alice with Bob. */
			async function fourWithTwoAi(dir: string, log?: (e: Record<string, unknown>) => void, testing = false): Promise<{ lobby: Lobby; id: string }> {
				const lobby = await openLobby({ dir, ...(log === undefined ? {} : { log }) });
				const id = await tournamentRoom(lobby, ALICE, 'classic', testing);
				expect(lobby.aiSeat(id, ALICE.id, 0, true).ok).toBe(true);
				expect(lobby.sitSeat(id, ALICE.id, 1).ok).toBe(true);
				expect(lobby.aiSeat(id, ALICE.id, 2, true).ok).toBe(true);
				expect(lobby.sitSeat(id, BOB.id, 3).ok).toBe(true);
				wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
				return { lobby, id };
			}

			it('is played, not settled: no table, the round waits on it like a table, and its real score is the result', async () => {
				const { lobby, id } = await fourWithTwoAi(await tempDir());
				const { botGames, asks } = heldBotPlayer();
				wireBotPlay(lobby, botGames);
				const started = lobby.startDraft(id, ALICE.id);
				expect(started.ok).toBe(true);
				if (!started.ok) return;
				expect(started.room.game!.pod?.pairings.map((p) => p.players)).toEqual([[ALICE.id, BOB.id]]);
				expect(started.room.game!.pod?.botGames).toEqual([{ players: ['ai:0', 'ai:2'] }]);
				expect(started.room.game!.pod?.results).toEqual([]);
				expect(started.room.tables).toHaveLength(2);
				expect(asks.map((a) => [a.ask.round, a.ask.players, a.ask.bestOf, a.ask.decks.map((d) => d.kind)])).toEqual([[1, ['ai:0', 'ai:2'], 3, ['locked', 'locked']]]);
				expect(asks[0]!.ask.names).toEqual(['ai:0', 'ai:2'].map((ai) => started.room.game!.pod!.personas[ai]!.name));

				// Alice beats Bob 2-0: the round is still the bot game's.
				const tableId = started.room.game!.pod!.pairings[0]!.tableId;
				lobby.recordGameResult(id, tableId, { matchId: 'm-1', winner: 0 });
				lobby.recordGameResult(id, tableId, { matchId: 'm-2', winner: 0 });
				expect(lobby.get(id)?.game!.pod).toMatchObject({ round: 1, botGames: [{ players: ['ai:0', 'ai:2'] }] });

				// The higher seat wins 2-1 in Forge: that is the result, and round 2 pairs at once.
				asks[0]!.settle({ wins: [1, 2], gameMs: [41_000, 38_000, 52_000] });
				await flush();
				const pod = lobby.get(id)!.game!.pod!;
				expect(pod.results).toContainEqual({ round: 1, playerA: 'ai:0', playerB: 'ai:2', gamesA: 1, gamesB: 2, gameMs: [41_000, 38_000, 52_000] });
				expect(pod.round).toBe(2);
			});

			it('a bot game with no result settles the old way, the lower seat 2-0, and says so', async () => {
				const logs: Record<string, unknown>[] = [];
				const { lobby, id } = await fourWithTwoAi(await tempDir(), (e) => logs.push(e));
				const { botGames, asks } = heldBotPlayer();
				wireBotPlay(lobby, botGames);
				expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
				asks[0]!.settle(null);
				await flush();
				expect(lobby.get(id)?.game!.pod?.results).toEqual([{ round: 1, playerA: 'ai:0', playerB: 'ai:2', gamesA: 2, gamesB: 0 }]);
				expect(lobby.get(id)?.game!.pod?.botGames).toEqual([]);
				expect(logs.filter((e) => typeof e.event === 'string' && e.event.startsWith('bot-game')).map((e) => e.event)).toEqual(['bot-game-started', 'bot-game-fallback']);
			});

			it('a restart mid-game plays it again from its start, and a result for the lost one is let go', async () => {
				const dir = await tempDir();
				const { lobby, id } = await fourWithTwoAi(dir);
				const first = heldBotPlayer();
				wireBotPlay(lobby, first.botGames);
				expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
				expect(first.asks).toHaveLength(1);

				const reopened = await openLobby({ dir });
				expect(reopened.get(id)?.game!.pod?.botGames).toEqual([{ players: ['ai:0', 'ai:2'] }]);
				const second = heldBotPlayer();
				wireBotPlay(reopened, second.botGames);
				expect(second.asks.map((a) => [a.ask.round, a.ask.players])).toEqual([[1, ['ai:0', 'ai:2']]]);
				second.asks[0]!.settle({ wins: [2, 0], gameMs: [30_000, 31_000] });
				await flush();
				expect(reopened.get(id)?.game!.pod?.results).toEqual([{ round: 1, playerA: 'ai:0', playerB: 'ai:2', gamesA: 2, gamesB: 0, gameMs: [30_000, 31_000] }]);
				// Asking again while it is played asks nothing twice.
				wireBotPlay(reopened, second.botGames);
				expect(second.asks).toHaveLength(1);
			});

			it('a seeded testing room never plays one: its rounds are a fixture', async () => {
				const { lobby, id } = await fourWithTwoAi(await tempDir(), undefined, true);
				const { botGames, asks } = heldBotPlayer();
				wireBotPlay(lobby, botGames);
				const started = lobby.startDraft(id, ALICE.id);
				expect(started.ok).toBe(true);
				expect(asks).toHaveLength(0);
				if (started.ok) expect(started.room.game!.pod?.results).toEqual([{ round: 1, playerA: 'ai:0', playerB: 'ai:2', gamesA: 2, gamesB: 0 }]);
			});
		});

		it('adds no AI once locked, even to an open seat — only the lock-time field ever plays', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
			expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
			expect(lobby.aiSeat(id, ALICE.id, 2, true)).toEqual({ ok: false, reason: 'not-lobby' });
			expect(lobby.get(id)?.game!.pod?.drafters).toEqual([ALICE.id, BOB.id]);
		});
	});

	describe('locked vs per-round deck policy', () => {
		it('locked: snapshots every entrant’s deck once at the lock, and replays it at every round’s table', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.setSettings(id, ALICE.id, { tournamentDecks: 'locked' }).ok).toBe(true);
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			expect(lobby.sitSeat(id, CAROL.id, 2).ok).toBe(true);
			const seated: { tableId: string; entrant: string; deck: unknown }[] = [];
			wireChecks(lobby, 
				fakeChecks({
					legalSeatDeck: new Set([ALICE.id, BOB.id, CAROL.id]),
					onSeatDeck: (tableId, entrant, deck) => seated.push({ tableId, entrant, deck }),
				}),
			);
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			// Every entrant's locked deck is the SAME marker `currentTournamentDeck`'s default gives it, read back from the store.
			expect(lobby.get(id)?.game!.pod?.bye).not.toBeNull();
			// Every LIVE table's seat call carries the entrant's OWN snapshot, never null.
			expect(seated.every((s) => s.deck !== null)).toBe(true);
			expect(seated.find((s) => s.entrant === ALICE.id)?.deck).toEqual({ deckOf: ALICE.id });
		});

		it('per-round: seats every round’s table with no snapshot (null), leaving the deal to the table’s own flow', async () => {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.setSettings(id, ALICE.id, { tournamentDecks: 'per-round' }).ok).toBe(true);
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			const seated: { tableId: string; entrant: string; deck: unknown }[] = [];
			wireChecks(lobby, 
				fakeChecks({
					legalSeatDeck: new Set([ALICE.id, BOB.id]),
					onSeatDeck: (tableId, entrant, deck) => seated.push({ tableId, entrant, deck }),
				}),
			);
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			expect(seated.every((s) => s.deck === null)).toBe(true);
		});

		// A Gauntlet tournament room cannot exist at all right now — see the
		// "tournament + Gauntlet is refused" describe block above — so there is
		// no "Gauntlet never touches the Classic/Random store" case to prove here.
	});

	describe('restart resume', () => {
		it('a tournament mid-round survives a restart: seats, round, pairings, locked decks and all', async () => {
			const dir = await tempDir();
			const lobby = await openLobby({ dir });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.setSettings(id, ALICE.id, { tournamentDecks: 'locked' }).ok).toBe(true);
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			expect(lobby.sitSeat(id, CAROL.id, 2).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id, CAROL.id]) }));
			const started = lobby.startDraft(id, ALICE.id);
			expect(started.ok).toBe(true);
			if (!started.ok) return;
			const tableId = started.room.game!.pod!.pairings[0]!.tableId;

			const second = await openLobby({ dir });
			const restored = second.get(id)!;
			expect(restored.settings).toMatchObject({ tournament: true, tournamentDecks: 'locked' });
			expect(restored.game!.draftStartedAt).not.toBeNull();
			expect(restored.game!.pod?.phase).toBe('rounds');
			expect(restored.game!.pod?.round).toBe(1);
			expect(restored.game!.pod?.bye).toBe(started.room.game!.pod!.bye);
			expect(restored.game!.pod?.pairings).toEqual(started.room.game!.pod!.pairings);

			// The game continues on the restored lobby, exactly where it left off.
			wireChecks(second, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id, CAROL.id]) }));
			second.recordGameResult(id, tableId, { matchId: 'm-1', winner: 0 });
			const finished = second.recordGameResult(id, tableId, { matchId: 'm-2', winner: 0 });
			expect(finished.ok).toBe(true);
		});

		it('a real run, 2026-10-23 (room r-c1eb7fcaa5d7): a restart never releases a tournament as a "lost draft" — it has no draft for the registry to bring back', async () => {
			const dir = await tempDir();
			const lobby = await openLobby({ dir });
			const id = await tournamentRoom(lobby, ALICE, 'classic');
			expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
			expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
			wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
			expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);

			const second = await openLobby({ dir });
			expect(second.releaseLostDrafts(() => false)).toEqual([]);
			expect(second.get(id)?.game!.draftStartedAt).not.toBeNull();
			expect(second.get(id)?.game!.pod).toMatchObject({ phase: 'rounds', round: 1 });
		});
	});
});

/*
 * wave 73 §A follow-up (manager, 2026-10-22): a new room's default plan has
 * `verdict: null` until a PUT runs one — but nothing PUTs on a room nobody
 * has touched yet, so `planVerdict` stayed null forever and B's Start gate
 * (disabled unless `verdict.ok`) could never open. A room whose plan has no
 * verdict — just created, or just restored with one still null — is checked
 * in the BACKGROUND, the result lands via `#persist` (disk + `onChange`,
 * same as any other pod mutation), and concurrent checks of the identical
 * plan are deduped to one call.
 */
describe("a room's plan checks itself — created or restored, not only PUT", () => {
	it('a newly created draft room gets its verdict with no PUT at all, and the change is observable', async () => {
		const dir = await tempDir();
		let calls = 0;
		const checkPlan = async (): Promise<PoolVerdict> => {
			calls++;
			return { ok: true, cards: 42 };
		};
		const lobby = await openLobby({ dir, checkPlan });
		const changed: string[] = [];
		lobby.onChange((id) => changed.push(id));
		const made = lobby.create(ALICE, { name: 'auto-check', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		// Not synchronous: the create answers before the background check lands.
		expect(made.room.game!.pod?.verdict).toBeNull();
		await vi.waitFor(() => expect(lobby.get(made.room.id)?.game!.pod?.verdict).toEqual({ ok: true, cards: 42 }));
		expect(calls).toBe(1);
		expect(changed).toContain(made.room.id);
	});

	it('dedupes concurrent checks of the identical plan across rooms — one call, not two', async () => {
		const dir = await tempDir();
		let calls = 0;
		let resolveCheck: ((v: PoolVerdict) => void) | null = null;
		const checkPlan = (): Promise<PoolVerdict> => {
			calls++;
			return new Promise((resolve) => {
				resolveCheck = resolve;
			});
		};
		const lobby = await openLobby({ dir, checkPlan });
		const a = lobby.create(ALICE, { name: 'a', gameType: 'draft', clientMode: 'builtin' });
		const b = lobby.create(BOB, { name: 'b', gameType: 'draft', clientMode: 'builtin' });
		if (!a.ok || !b.ok) throw new Error('create failed');
		// Both rooms open on the identical DEFAULT_PLAN — one in-flight check, not two.
		expect(calls).toBe(1);
		resolveCheck!({ ok: true, cards: 1 });
		await vi.waitFor(() => {
			expect(lobby.get(a.room.id)?.game!.pod?.verdict).toEqual({ ok: true, cards: 1 });
			expect(lobby.get(b.room.id)?.game!.pod?.verdict).toEqual({ ok: true, cards: 1 });
		});
	});

	it("a constructed room's plan field is never checked — it drafts nothing", async () => {
		const dir = await tempDir();
		const checkPlan = vi.fn();
		const lobby = await openLobby({ dir, checkPlan });
		lobby.create(ALICE, { name: 'c', gameType: 'constructed-1v1', clientMode: 'builtin' });
		await new Promise((r) => setTimeout(r, 20));
		expect(checkPlan).not.toHaveBeenCalled();
	});

	it('a constructed room switched to draft gets its verdict — the picker never sits on Checking…', async () => {
		const dir = await tempDir();
		const checkPlan = vi.fn(async (): Promise<PoolVerdict> => ({ ok: true, cards: 42 }));
		const lobby = await openLobby({ dir, checkPlan });
		const made = lobby.create(ALICE, { name: 'switch', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(lobby.setGameType(made.room.id, ALICE.id, 'draft').ok).toBe(true);
		await vi.waitFor(() => expect(lobby.get(made.room.id)?.game!.pod?.verdict).toEqual({ ok: true, cards: 42 }));
		expect(checkPlan).toHaveBeenCalledTimes(1);
	});

	it('a room restored with a null verdict (the checker never answered before the process died) is checked again at boot', async () => {
		const dir = await tempDir();
		// Never resolves — simulates a process that died mid-check, leaving the
		// snapshot on disk with `planVerdict: null`.
		const first = await openLobby({ dir, checkPlan: () => new Promise<PoolVerdict>(() => {}) });
		const made = first.create(ALICE, { name: 'r', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(made.room.game!.pod?.verdict).toBeNull();

		let resolved = 0;
		const second = await openLobby({
			dir,
			checkPlan: async () => {
				resolved++;
				return { ok: true, cards: 7 };
			},
		});
		await vi.waitFor(() => expect(second.get(made.room.id)?.game!.pod?.verdict).toEqual({ ok: true, cards: 7 }));
		expect(resolved).toBe(1);
	});

	it("a room restored with a verdict is checked again at boot — the saved one was this catalog's and this Forge pin's, not the next process's", async () => {
		const dir = await tempDir();
		const first = await openLobby({ dir, checkPlan: async () => ({ ok: true, cards: 534 }) });
		const made = first.create(ALICE, { name: 'r', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		await vi.waitFor(() => expect(first.get(made.room.id)?.game!.pod?.verdict).toEqual({ ok: true, cards: 534 }));

		// The next process no longer has that cube: a shortlist swap, or an importer's delete.
		const refused: PoolVerdict = { ok: false, unplayable: ['unknown cube: mtgo-vintage-cube-2025-12'], missingText: [] };
		const second = await openLobby({ dir, checkPlan: async () => refused });
		await vi.waitFor(() => expect(second.get(made.room.id)?.game!.pod?.verdict).toEqual(refused));
	});

	it('a failed check logs rather than throwing, and leaves the verdict null for a later check to pick up', async () => {
		const dir = await tempDir();
		const logged: Record<string, unknown>[] = [];
		const checkPlan = async (): Promise<PoolVerdict> => {
			throw new Error('forge pool service unreachable');
		};
		const lobby = await openLobby({ dir, checkPlan, log: (e) => void logged.push(e) });
		const made = lobby.create(ALICE, { name: 'fails', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		await vi.waitFor(() => expect(logged.some((e) => e.event === 'plan-check-failed')).toBe(true));
		expect(lobby.get(made.room.id)?.game!.pod?.verdict).toBeNull();
	});
});

describe('a table resolved from its card: Abandon and Drop match (docs/planning/table-card-plan.md)', () => {
	async function constructedTable() {
		const ended: SeriesEnd[] = [];
		const dir = await tempDir();
		const lobby = await openLobby({ dir, onSeriesEnd: (end) => ended.push(end) });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.join(id, CAROL).ok).toBe(true);
		expect(lobby.sit(id, tableId, ALICE.id) && lobby.sit(id, tableId, BOB.id)).toBe(true);
		return { lobby, dir, id, tableId, ended };
	}

	async function twoPlayerTournament() {
		const ended: SeriesEnd[] = [];
		const dir = await tempDir();
		const lobby = await openLobby({ dir, onSeriesEnd: (end) => ended.push(end) });
		const made = lobby.create(ALICE, { name: 'Tournament night', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'classic', modeOptions: {} } });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.join(id, CAROL).ok).toBe(true);
		expect(lobby.setSettings(id, ALICE.id, { tournament: true }).ok).toBe(true);
		expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
		expect(lobby.sitSeat(id, BOB.id, 1).ok).toBe(true);
		wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id]) }));
		const started = lobby.startDraft(id, ALICE.id);
		if (!started.ok) throw new Error('rounds did not start');
		const tableId = started.room.game!.pod!.pairings[0]!.tableId;
		return { lobby, dir, id, tableId, ended };
	}

	it('Abandon ends a constructed series with no result: its live game is let go, the table is back to seating, its players still seated', async () => {
		const { lobby, dir, id, tableId, ended } = await constructedTable();
		expect(lobby.setTableMatch(id, tableId, 'm-g1')).toBe(true);
		lobby.recordGameResult(id, tableId, { matchId: 'm-g1', winner: 0 });
		expect(lobby.beginSideboarding(id, tableId)).toBe(true);
		expect(lobby.setTableMatch(id, tableId, 'm-g2')).toBe(true);

		expect(lobby.abandonTable(id, BOB.id, tableId)).toEqual({ ok: true, matchId: 'm-g2' });
		const table = magicView(lobby.get(id))!.tables.find((t) => t.id === tableId)!;
		expect(table).toMatchObject({ matchId: null, series: { wins: [0, 0], games: [], phase: 'seating' } });
		expect(table.players.map((p) => p.memberId)).toEqual([ALICE.id, BOB.id]);
		expect(ended, 'an abandoned series records no result').toEqual([]);

		// Nothing comes back after a restart: the old series is gone, not merely hidden.
		const reopened = await openLobby({ dir, onSeriesEnd: (end) => ended.push(end) });
		expect(magicView(reopened.get(id))!.tables.find((t) => t.id === tableId)!.series).toMatchObject({ games: [], phase: 'seating' });
		expect(ended).toEqual([]);
	});

	it('Abandon is a seated player’s, at a constructed table, with something to abandon', async () => {
		const { lobby, id, tableId } = await constructedTable();
		expect(lobby.abandonTable(id, ALICE.id, tableId)).toEqual({ ok: false, reason: 'nothing-to-abandon' });
		expect(lobby.setTableMatch(id, tableId, 'm-g1')).toBe(true);
		expect(lobby.abandonTable(id, CAROL.id, tableId)).toEqual({ ok: false, reason: 'not-seated' });
		expect(lobby.abandonTable(id, ALICE.id, 't-00000000')).toEqual({ ok: false, reason: 'no-such-table' });
		lobby.recordGameResult(id, tableId, { matchId: 'm-g1', winner: 0 });
		expect(lobby.abandonTable(id, ALICE.id, tableId), 'a finished Bo1 is a result, not a series to abandon').toEqual({ ok: false, reason: 'nothing-to-abandon' });
		const pod = await twoPlayerTournament();
		expect(pod.lobby.setTableMatch(pod.id, pod.tableId, 'm-p1')).toBe(true);
		expect(pod.lobby.abandonTable(pod.id, ALICE.id, pod.tableId)).toEqual({ ok: false, reason: 'pod-table' });
	});

	it('Drop match forfeits a tournament series: the other seat wins it, the dropper’s won games stand, and the pod moves on', async () => {
		const { lobby, dir, id, tableId, ended } = await twoPlayerTournament();
		expect(lobby.setTableMatch(id, tableId, 'm-p1')).toBe(true);
		// Alice took game 1, then drops in game 2.
		lobby.recordGameResult(id, tableId, { matchId: 'm-p1', winner: 0 });
		expect(lobby.setTableMatch(id, tableId, 'm-p2')).toBe(true);

		expect(lobby.dropTableMatch(id, ALICE.id, tableId)).toEqual({ ok: true, matchId: 'm-p2' });
		const view = magicView(lobby.get(id))!;
		expect(view.game!.pod?.results).toMatchObject([{ round: 1, playerA: ALICE.id, playerB: BOB.id, gamesA: 1, gamesB: 2 }]);
		expect(view.game!.pod?.phase, 'a one-round pod is over once its one match is').toBe('done');
		expect(view.game!.pod?.standings[0]).toMatchObject({ id: BOB.id, matchPoints: 3, rank: 1 });
		expect(view.tables.find((t) => t.id === tableId)).toMatchObject({ matchId: null, series: { phase: 'done', wins: [1, 2] } });
		expect(ended.map((e) => e.winner)).toEqual([1]);

		// A game of the dropped series that ends afterwards adds nothing, and a restart keeps the result.
		lobby.recordGameResult(id, tableId, { matchId: 'm-p2', winner: 0 });
		const reopened = await openLobby({ dir });
		expect(reopened.get(id)!.game!.pod?.results).toMatchObject([{ round: 1, playerA: ALICE.id, playerB: BOB.id, gamesA: 1, gamesB: 2 }]);
		expect(reopened.get(id)!.game!.pod?.results).toHaveLength(1);
	});

	it('Drop match before a game is played is a 0-2 loss; it is a player’s of that pairing only, and a pod table’s only', async () => {
		const { lobby, id, tableId } = await twoPlayerTournament();
		expect(lobby.dropTableMatch(id, CAROL.id, tableId)).toEqual({ ok: false, reason: 'not-seated' });
		expect(lobby.dropTableMatch(id, BOB.id, tableId)).toEqual({ ok: true, matchId: null });
		expect(lobby.get(id)!.game!.pod?.results).toEqual([{ round: 1, playerA: ALICE.id, playerB: BOB.id, gamesA: 2, gamesB: 0 }]);
		expect(lobby.dropTableMatch(id, BOB.id, tableId), 'the series is over: nothing left to drop').toMatchObject({ ok: false });
		const plain = await constructedTable();
		expect(plain.lobby.dropTableMatch(plain.id, ALICE.id, plain.tableId)).toEqual({ ok: false, reason: 'not-pod-table' });
	});

	it('a dropped table’s late game end records nothing more while another table of the round still plays', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Four', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'classic', modeOptions: {} } });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const DAVE = { id: 'fk:4444444444444444', name: 'user-dave', userId: 'uid-user-dave' };
		for (const m of [BOB, CAROL, DAVE]) expect(lobby.join(id, m).ok).toBe(true);
		expect(lobby.setSettings(id, ALICE.id, { tournament: true }).ok).toBe(true);
		[ALICE, BOB, CAROL, DAVE].forEach((m, seat) => expect(lobby.sitSeat(id, m.id, seat).ok).toBe(true));
		wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id, CAROL.id, DAVE.id]) }));
		const started = lobby.startDraft(id, ALICE.id);
		if (!started.ok) throw new Error('rounds did not start');
		const [first, second] = started.room.game!.pod!.pairings;
		const dropper = first!.players[0]!;
		expect(lobby.setTableMatch(id, first!.tableId, 'm-a')).toBe(true);
		expect(lobby.dropTableMatch(id, dropper, first!.tableId)).toEqual({ ok: true, matchId: 'm-a' });
		lobby.recordGameResult(id, first!.tableId, { matchId: 'm-a', winner: 0 });
		const pod = lobby.get(id)!.game!.pod!;
		expect(pod.round, 'the other table is still playing').toBe(1);
		expect(pod.results.filter((r) => r.round === 1 && r.playerB !== null)).toHaveLength(1);
		expect(pod.pairings.map((p) => p.tableId)).toContain(second!.tableId);
	});
});

describe('Leader tools: DQ a player, reset a game', () => {
	/** Dave — a 4th named entrant, only this describe block's (the file's own ad hoc pattern, `DAVE` at line 4617). */
	const DAVE = { id: 'fk:4444444444444444', name: 'user-dave', userId: 'uid-user-dave' };

	/**
	 * Bob, Carol and Dave — three humans, so humans first pairs two of
	 * them together — against one AI entrant, Alice leading: watching, or seated
	 * at seat 3 in the AI's place (then all four are human, and the humans-first fallback
	 * is the plain single-field Swiss, same as ever).
	 */
	async function fourEntrants(opts: { leaderSeated?: boolean } = {}) {
		const entries: Record<string, unknown>[] = [];
		const ended: SeriesEnd[] = [];
		const dir = await tempDir();
		const lobby = await openLobby({ dir, log: (e) => entries.push(e), onSeriesEnd: (end) => ended.push(end) });
		const made = lobby.create(ALICE, { name: 'DQ night', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'classic', modeOptions: {} } });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		for (const m of [BOB, CAROL, DAVE]) expect(lobby.join(id, m).ok).toBe(true);
		expect(lobby.setSettings(id, ALICE.id, { tournament: true }).ok).toBe(true);
		standAll(lobby, id);
		expect(lobby.sitSeat(id, BOB.id, 0).ok).toBe(true);
		expect(lobby.sitSeat(id, CAROL.id, 1).ok).toBe(true);
		expect(lobby.sitSeat(id, DAVE.id, 2).ok).toBe(true);
		if (opts.leaderSeated === true) expect(lobby.sitSeat(id, ALICE.id, 3).ok).toBe(true);
		else expect(lobby.aiSeat(id, ALICE.id, 3, true).ok).toBe(true);
		wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id, BOB.id, CAROL.id, DAVE.id]) }));
		const started = lobby.startDraft(id, ALICE.id);
		if (!started.ok) throw new Error('rounds did not start');
		const tableOf = (who: string) => lobby.get(id)!.game!.pod!.pairings.find((p) => p.players.includes(who))!.tableId;
		return { lobby, dir, id, entries, ended, tableOf };
	}

	it('the leader, watching, DQs a player mid-round: their match is a loss, their later pairings are byes, and the standings keep them, marked', async () => {
		const { lobby, dir, id, entries, tableOf } = await fourEntrants();
		// Humans first: the three humans' own round-1 formula pairs Bob with Dave
		// (Carol is the odd one out among them and takes the lone bot, seat 3)
		// — two independent live tables, so DQing Bob does not end Carol's round.
		const bobs = tableOf(BOB.id);
		expect(lobby.setTableMatch(id, bobs, 'm-bob1')).toBe(true);

		expect(lobby.dqPlayer(id, ALICE.id, BOB.id)).toEqual({ ok: true, tableId: bobs, matchIds: ['m-bob1'] });
		let view = magicView(lobby.get(id))!;
		const round1 = view.game!.pod!.results.filter((r) => r.round === 1 && (r.playerA === BOB.id || r.playerB === BOB.id));
		expect(round1, 'his match this round is recorded once, as a loss').toHaveLength(1);
		const r1 = round1[0]!;
		expect(r1.playerA === BOB.id ? [r1.gamesA, r1.gamesB] : [r1.gamesB, r1.gamesA]).toEqual([0, 2]);
		expect(view.tables.find((t) => t.id === bobs)).toMatchObject({ matchId: null, series: { phase: 'done' } });
		expect(view.game!.pod!.dropped).toEqual([BOB.id]);
		expect(entries).toContainEqual(expect.objectContaining({ event: 'player-dq', roomId: id, by: ALICE.id, memberId: BOB.id }));

		// Carol's table (against the AI) finishes round 1; round 2 pairs Carol
		// and Dave together (the two humans left) and Bob, dropped,
		// draws the lone AI — which gets a bye instead of a table, exactly as
		// "a bot only takes a human who has no human left to play" leaves it.
		const carols = tableOf(CAROL.id);
		for (const m of ['m-c1', 'm-c2']) {
			expect(lobby.setTableMatch(id, carols, m)).toBe(true);
			lobby.recordGameResult(id, carols, { matchId: m, winner: 0 });
		}
		view = magicView(lobby.get(id))!;
		expect(view.game!.pod!.round).toBe(2);
		expect(view.game!.pod!.pairings.flatMap((p) => p.players), 'no table in round 2 seats him').not.toContain(BOB.id);
		expect(view.game!.pod!.pairings.map((p) => p.players)).toEqual([[CAROL.id, DAVE.id]]);
		const round2 = view.game!.pod!.results.filter((r) => r.round === 2);
		expect(round2.some((r) => r.playerA === BOB.id || r.playerB === BOB.id), 'he plays no further match, so his record is kept').toBe(false);
		expect(round2.filter((r) => r.playerB === null), 'whoever drew him has a bye instead — here the lone AI').toHaveLength(1);
		expect(view.game!.pod!.standings.map((s) => s.id)).toContain(BOB.id);

		// Survives a restart.
		const reopened = await openLobby({ dir });
		expect(reopened.get(id)!.game!.pod!.dropped).toEqual([BOB.id]);
	});

	it('a seated leader may DQ too; nobody else may, and a player is DQ’d once', async () => {
		const { lobby, id } = await fourEntrants({ leaderSeated: true });
		expect(lobby.dqPlayer(id, CAROL.id, BOB.id)).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.dqPlayer(id, ALICE.id, 'fk:9999999999999999')).toEqual({ ok: false, reason: 'not-entrant' });
		expect(lobby.dqPlayer(id, ALICE.id, BOB.id)).toMatchObject({ ok: true, matchIds: [] });
		expect(lobby.dqPlayer(id, ALICE.id, BOB.id)).toEqual({ ok: false, reason: 'already-dropped' });
		expect(lobby.get(id)!.game!.pod!.dropped).toEqual([BOB.id]);
	});

	/*
	 * Every leader op opens the same way: `no-room`, then `not-leader`, then its own refusals. `http/rooms.ts` maps
	 * the first reason to a status and words, so the order is the contract. An operator (`override`) skips only
	 * the lead: the op's own refusals still stand.
	 */
	it('every leader op refuses no-room, then not-leader, then its own; an operator skips only the lead', async () => {
		const { lobby, id } = await fourEntrants();
		const NOBODY = 'fk:9999999999999999';
		const OPERATOR = 'fk:0000000000000099';
		const firstTable = magicView(lobby.get(id))!.tables[0]!.id;
		const random = { mode: 'random', modeOptions: { pool: 'legacy' } } as const;
		const ops = (roomId: string, caller: string, override = false) => ({
			awardMatch: lobby.awardMatch(roomId, caller, 't-nope', 0, override),
			replayMatch: lobby.replayMatch(roomId, caller, 't-nope', override),
			resetGame: lobby.resetGame(roomId, caller, 't-nope', override),
			dqPlayer: lobby.dqPlayer(roomId, caller, NOBODY, override),
			resetRoom: lobby.resetRoom(roomId, caller, override),
		});
		const plain = (roomId: string, caller: string) => ({
			addTable: lobby.addTable(roomId, caller),
			removeTable: lobby.removeTable(roomId, caller, firstTable),
			setGameType: lobby.setGameType(roomId, caller, 'draft'),
			setFormat: lobby.setFormat(roomId, caller, POOLS[0]!),
			setMode: lobby.setMode(roomId, caller, random),
			setPickTimer: lobby.setPickTimer(roomId, caller, { on: true, speed: 2 }),
			endAfterRound: lobby.endAfterRound(roomId, caller),
		});
		const refused = (reason: string) => ({ ok: false, reason });
		const all = (reason: string, names: string[]) => Object.fromEntries(names.map((n) => [n, refused(reason)]));
		const OPS = ['awardMatch', 'replayMatch', 'resetGame', 'dqPlayer', 'resetRoom'];
		const PLAIN = ['addTable', 'removeTable', 'setGameType', 'setFormat', 'setMode', 'setPickTimer', 'endAfterRound'];
		expect(ops('r-000000000000', ALICE.id, true)).toEqual(all('no-room', OPS));
		expect(plain('r-000000000000', ALICE.id)).toEqual(all('no-room', PLAIN));
		expect(ops(id, CAROL.id)).toEqual(all('not-leader', OPS));
		expect(plain(id, CAROL.id)).toEqual(all('not-leader', PLAIN));
		expect(ops(id, OPERATOR, true)).toEqual({
			awardMatch: refused('no-such-table'),
			replayMatch: refused('no-such-table'),
			resetGame: refused('no-such-table'),
			dqPlayer: refused('not-entrant'),
			resetRoom: refused('pod-under-way'),
		});
		expect(ops(id, ALICE.id)).toEqual(ops(id, OPERATOR, true));
	});

	it('awardMatch: an operator (override) gives a live match to a seat, and corrects one already over this round — vs the AI too', async () => {
		const { lobby, id, entries, tableOf } = await fourEntrants();
		const bobs = tableOf(BOB.id);
		const carols = tableOf(CAROL.id);
		expect(lobby.awardMatch(id, DAVE.id, bobs, 0)).toEqual({ ok: false, reason: 'not-leader' });
		// Bob v Dave, game 1 to Bob, then game 2 hangs: Dave (seat 1) is given the match.
		expect(lobby.setTableMatch(id, bobs, 'm-b1')).toBe(true);
		lobby.recordGameResult(id, bobs, { matchId: 'm-b1', winner: 0 });
		expect(lobby.setTableMatch(id, bobs, 'm-b2')).toBe(true);
		const seatOfDave = magicView(lobby.get(id))!.tables.find((t) => t.id === bobs)!.players.findIndex((p) => p.memberId === DAVE.id) as 0 | 1;
		const awarded = lobby.awardMatch(id, 'fk:0000000000000099', bobs, seatOfDave, true);
		expect(awarded).toMatchObject({ ok: true, matchId: 'm-b2' });
		const resultOf = (who: string) => lobby.get(id)!.game!.pod!.results.filter((r) => r.round === 1 && (r.playerA === who || r.playerB === who));
		const games = (who: string) => resultOf(who).map((r) => (r.playerA === who ? [r.gamesA, r.gamesB] : [r.gamesB, r.gamesA]));
		expect(games(DAVE.id), 'Dave by the majority, Bob’s won game standing').toEqual([[2, 1]]);
		// The round is still on (Carol v the AI), so a wrong result is corrected in place, once.
		const seatOfBob = (1 - seatOfDave) as 0 | 1;
		expect(lobby.awardMatch(id, ALICE.id, bobs, seatOfBob)).toMatchObject({ ok: true, matchId: null });
		expect(games(BOB.id)).toEqual([[2, 1]]);
		// Carol (seat 0) v the AI: the AI is given the match, its entrant the winner.
		expect(lobby.awardMatch(id, ALICE.id, carols, 1)).toMatchObject({ ok: true, loser: CAROL.id });
		expect(games(CAROL.id)).toEqual([[0, 2]]);
		expect(lobby.get(id)!.game!.pod!.round, 'the round’s last match decided, the next round pairs').toBe(2);
		expect(lobby.awardMatch(id, ALICE.id, carols, 0)).toEqual({ ok: false, reason: 'round-over' });
		expect(entries).toContainEqual(expect.objectContaining({ event: 'match-awarded', roomId: id, override: true, winner: seatOfDave }));
	});

	it('end after this round: the round in play is the last, and its last match ending crowns the standings; nothing in play is touched', async () => {
		const { lobby, dir, id, entries, tableOf } = await fourEntrants();
		const planned = lobby.get(id)!.game!.pod!.rounds;
		expect(planned, 'a pod with more than one round to cut').toBeGreaterThan(1);
		const bobs = tableOf(BOB.id);
		const carols = tableOf(CAROL.id);
		expect(lobby.setTableMatch(id, bobs, 'm-b1')).toBe(true);
		expect(lobby.endAfterRound(id, CAROL.id)).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.endAfterRound(id, ALICE.id)).toEqual({ ok: true, lastRound: 1 });
		let pod = magicView(lobby.get(id))!.game!.pod!;
		expect([pod.phase, pod.round, pod.rounds]).toEqual(['rounds', 1, 1]);
		expect(magicView(lobby.get(id))!.tables.find((t) => t.id === bobs)!.matchId, 'the game in play goes on').toBe('m-b1');
		expect(lobby.endAfterRound(id, 'fk:0000000000000099', true), 'again, from an operator: nothing more to cut').toEqual({ ok: true, lastRound: 1 });
		expect(entries).toContainEqual(expect.objectContaining({ event: 'pod-ends-early', roomId: id, by: ALICE.id, round: 1, planned }));
		// Survives a restart before the round ends.
		expect((await openLobby({ dir })).get(id)!.game!.pod!.rounds).toBe(1);
		for (const [table, m] of [[bobs, 'm-b1'], [bobs, 'm-b2'], [carols, 'm-c1'], [carols, 'm-c2']] as const) {
			if (m !== 'm-b1') expect(lobby.setTableMatch(id, table, m)).toBe(true);
			lobby.recordGameResult(id, table, { matchId: m, winner: 0 });
		}
		pod = magicView(lobby.get(id))!.game!.pod!;
		expect(pod.phase, 'no round 2: the pod is done').toBe('done');
		expect(pod.pairings).toEqual([]);
		expect(pod.standings.map((r) => r.id)).toHaveLength(4);
		expect(entries).toContainEqual(expect.objectContaining({ event: 'pod-done', roomId: id }));
		expect(lobby.endAfterRound(id, ALICE.id), 'a finished pod has no rounds to end').toEqual({ ok: false, reason: 'no-pod' });
	});

	it('end after this round is a pod’s: a room with no rounds under way refuses it', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(lobby.endAfterRound(made.room.id, ALICE.id)).toEqual({ ok: false, reason: 'no-pod' });
		expect(lobby.endAfterRound('r-000000000000', ALICE.id)).toEqual({ ok: false, reason: 'no-room' });
	});

	it('DQ is a pod’s: a room with no rounds under way refuses it', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		expect(lobby.dqPlayer(made.room.id, ALICE.id, BOB.id)).toEqual({ ok: false, reason: 'no-pod' });
		expect(lobby.dqPlayer('r-000000000000', ALICE.id, BOB.id)).toEqual({ ok: false, reason: 'no-room' });
	});

	it('the leader resets a game: the game in play is let go, the series score stands, and the next start is the same game again', async () => {
		const { lobby, id, entries, ended, tableOf } = await fourEntrants();
		const carols = tableOf(CAROL.id);
		expect(lobby.setTableMatch(id, carols, 'm-c1')).toBe(true);
		lobby.recordGameResult(id, carols, { matchId: 'm-c1', winner: 0 });
		expect(lobby.setTableMatch(id, carols, 'm-c2')).toBe(true);

		expect(lobby.resetGame(id, CAROL.id, carols)).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.resetGame(id, ALICE.id, carols)).toEqual({ ok: true, matchId: 'm-c2' });
		const table = () => magicView(lobby.get(id))!.tables.find((t) => t.id === carols)!;
		expect(table()).toMatchObject({ matchId: null, series: { wins: [1, 0], phase: 'playing' } });
		expect(table().series.games).toHaveLength(1);
		expect(entries).toContainEqual(expect.objectContaining({ event: 'game-reset', roomId: id, tableId: carols, by: ALICE.id, matchId: 'm-c2' }));
		expect(lobby.resetGame(id, ALICE.id, carols), 'nothing in play to reset').toEqual({ ok: false, reason: 'no-game' });

		// The restarted game is game 2 again, of the same series.
		expect(lobby.setTableMatch(id, carols, 'm-c2b')).toBe(true);
		expect(table().series).toMatchObject({ wins: [1, 0], phase: 'playing' });
		lobby.recordGameResult(id, carols, { matchId: 'm-c2b', winner: 0 });
		expect(table().series).toMatchObject({ wins: [2, 0], phase: 'done' });
		expect(table().series.games.map((g) => g.matchId)).toEqual(['m-c1', 'm-c2b']);
		expect(ended.filter((e) => e.tableId === carols)).toHaveLength(1);
	});

	it('an entrant who leaves mid-round is dropped the same way: the match is forfeited, its game handed back to end, and they stay in the standings, marked', async () => {
		const { lobby, id, entries, tableOf } = await fourEntrants();
		const bobs = tableOf(BOB.id);
		expect(lobby.setTableMatch(id, bobs, 'm-bob1')).toBe(true);
		const left = lobby.leave(id, BOB.id);
		expect(left).toMatchObject({ ok: true, forfeited: { tableId: bobs, matchIds: ['m-bob1'] } });
		const pod = lobby.get(id)!.game!.pod!;
		expect(pod.dropped).toEqual([BOB.id]);
		expect(pod.results.filter((r) => r.round === 1 && (r.playerA === BOB.id || r.playerB === BOB.id))).toHaveLength(1);
		expect(entries).toContainEqual(expect.objectContaining({ event: 'pod-entrant-left', memberId: BOB.id, matchIds: ['m-bob1'] }));
		expect(lobby.leave(id, ALICE.id), 'a watching leader leaving drops nobody').not.toHaveProperty('forfeited');
	});

	it('a seated leader resets their own table’s game the same way', async () => {
		const { lobby, id, tableOf } = await fourEntrants({ leaderSeated: true });
		const alices = tableOf(ALICE.id);
		expect(lobby.setTableMatch(id, alices, 'm-a1')).toBe(true);
		expect(lobby.resetGame(id, ALICE.id, alices)).toEqual({ ok: true, matchId: 'm-a1' });
		expect(lobby.resetGame(id, ALICE.id, 't-00000000')).toEqual({ ok: false, reason: 'no-such-table' });
	});
});

/**
 * The operator, 2026-11-02: *"why is the format selector and year selector clickable for an inprogress
 * tournametn? … clicking it produces this error, why was it even possible to click?"* One answer for a
 * room's controls, `roomLocks`: the room view carries it (what the screen offers) and every setter
 * refuses with it (what the server takes). Here they are held to each other in every state.
 */
describe('roomLocks: what the view says is locked is exactly what the setters refuse', () => {
	const tries = (lobby: Lobby, id: string) => ({
		gameType: () => lobby.setGameType(id, ALICE.id, 'draft'),
		mode: () => lobby.setMode(id, ALICE.id, { mode: 'gauntlet', modeOptions: {} }),
		event: () => lobby.setSettings(id, ALICE.id, { tournament: !magicView(lobby.get(id))!.settings.tournament }),
		format: () => lobby.setFormat(id, ALICE.id, lobby.get(id)!.game!.format === 'not-this-one' ? 'nor-this' : 'not-this-one'),
		rules: () => lobby.setSettings(id, ALICE.id, { handSmoothing: !magicView(lobby.get(id))!.settings.handSmoothing }),
	});

	async function each(state: (lobby: Lobby) => Promise<string>, expected: RoomLocks): Promise<void> {
		for (const control of ROOM_CONTROLS) {
			const lobby = await openLobby({ dir: await tempDir() });
			const id = await state(lobby);
			expect(magicView(lobby.get(id))!.locks[control], `${control}: the view`).toBe(expected[control]);
			const result = tries(lobby, id)[control]();
			expect(result.ok ? null : result.reason, `${control}: the setter`).toBe(expected[control]);
		}
	}

	async function classic(lobby: Lobby): Promise<string> {
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'classic', modeOptions: {} } });
		if (!made.ok) throw new Error(made.reason);
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		return made.room.id;
	}

	it('a fresh room: everything open', async () => {
		await each(classic, { gameType: null, mode: null, event: null, format: null, rules: null });
	});

	it('a game in play: what the room plays, its event, pool and rules all wait for it', async () => {
		await each(
			async (lobby) => {
				const id = await classic(lobby);
				expect(lobby.setTableMatch(id, magicView(lobby.get(id))!.tables[0]!.id, 'm-locks')).toBe(true);
				return id;
			},
			{ gameType: 'mode-locked', mode: 'mode-locked', event: 'mode-locked', format: 'mode-locked', rules: 'mode-locked' },
		);
	});

	it('a tournament in its rounds with no game running: nothing changes, the mode included', async () => {
		await each(
			async (lobby) => {
				const id = await classic(lobby);
				expect(lobby.setSettings(id, ALICE.id, { tournament: true }).ok).toBe(true);
				standAll(lobby, id);
				expect(lobby.sitSeat(id, ALICE.id, 0).ok).toBe(true);
				expect(lobby.aiSeat(id, ALICE.id, 1, true).ok).toBe(true);
				wireChecks(lobby, fakeChecks({ legalSeatDeck: new Set([ALICE.id]) }));
				expect(lobby.startDraft(id, ALICE.id).ok).toBe(true);
				expect(magicView(lobby.get(id))!.tables.every((t) => t.matchId === null), 'no game running').toBe(true);
				return id;
			},
			{ gameType: 'draft-started', mode: 'draft-started', event: 'draft-started', format: 'draft-started', rules: 'draft-started' },
		);
	});
});

describe("an event's room seats nobody until 30 minutes before the event", () => {
	const START = 1_900_000_000_000;
	const OPENS = START - SEATS_OPEN_BEFORE_MS;

	it('a pod: open to come into at once, but no seat, Ready seat, AI or deal until the opening; then seats as any room does', async () => {
		let clock = START - 2 * 60 * 60_000;
		const lobby = await openLobby({ dir: await tempDir(), now: () => clock });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin', scheduledFor: START });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.seatsShutUntil(id)).toBe(OPENS);
		expect(made.room.game!.pod?.seats.every((s) => s === null), 'the organizer is not seated on making it').toBe(true);

		expect(lobby.join(id, BOB).ok, 'anyone may come in').toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats.every((s) => s === null), 'nor is a newcomer').toBe(true);
		expect(lobby.sitSeat(id, BOB.id)).toEqual({ ok: false, reason: 'not-open' });
		expect(lobby.sitSeat(id, ALICE.id, 0)).toEqual({ ok: false, reason: 'not-open' });
		expect(lobby.aiSeat(id, ALICE.id, 1, true)).toEqual({ ok: false, reason: 'not-open' });
		expect(lobby.setReady(id, BOB.id, true)).toBe(true);
		expect(lobby.get(id)?.game!.pod?.seats.every((s) => s === null), 'Ready does not take a seat either').toBe(true);
		expect(lobby.startDraft(id, ALICE.id)).toEqual({ ok: false, reason: 'not-open' });

		clock = OPENS - 1;
		expect(lobby.sitSeat(id, BOB.id)).toEqual({ ok: false, reason: 'not-open' });
		clock = OPENS;
		expect(lobby.seatsShutUntil(id)).toBeNull();
		expect(lobby.get(id)?.game!.pod?.seats.every((s) => s === null), 'nobody is seated by the opening itself').toBe(true);
		expect(lobby.sitSeat(id, BOB.id, 0).ok).toBe(true);
		expect(lobby.aiSeat(id, ALICE.id, 1, true).ok).toBe(true);
	});

	it('a 1v1 table: sit refused and nobody auto-seated before the opening; after it, sit works as ever', async () => {
		let clock = START - 60 * 60_000;
		const lobby = await openLobby({ dir: await tempDir(), now: () => clock });
		const made = lobby.create(ALICE, { name: 'Cup', gameType: 'constructed-1v1', clientMode: 'builtin', scheduledFor: START });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		const tableId = made.room.tables[0]!.id;
		expect(lobby.seats(id, tableId)).toEqual([]);
		lobby.join(id, BOB);
		expect(lobby.seats(id, tableId)).toEqual([]);
		expect(lobby.sit(id, tableId, ALICE.id)).toBe(false);

		clock = OPENS;
		expect(lobby.sit(id, tableId, ALICE.id)).toBe(true);
		expect(lobby.sit(id, tableId, BOB.id)).toBe(true);
		lobby.join(id, CAROL);
		expect(lobby.seats(id, tableId).map((s) => s.memberId), 'a full table leaves the newcomer watching').toEqual([ALICE.id, BOB.id]);
	});

	it('rescheduling moves the opening with the event', async () => {
		let clock = START - 60 * 60_000;
		const lobby = await openLobby({ dir: await tempDir(), now: () => clock });
		const made = lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin', scheduledFor: START });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		clock = OPENS + 1;
		expect(lobby.seatsShutUntil(id)).toBeNull();

		const later = START + 24 * 60 * 60_000;
		expect(lobby.reschedule(id, later)).toBe(true);
		expect(lobby.seatsShutUntil(id)).toBe(later - SEATS_OPEN_BEFORE_MS);
		expect(lobby.sitSeat(id, ALICE.id)).toEqual({ ok: false, reason: 'not-open' });

		expect(lobby.reschedule(id, clock + SEATS_OPEN_BEFORE_MS - 1)).toBe(true);
		expect(lobby.seatsShutUntil(id), 'moved sooner, into its last half hour').toBeNull();
		expect(lobby.sitSeat(id, ALICE.id).ok).toBe(true);
	});

	it('a room no event made is unchanged: its seats are never shut and its creator sits', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		expect(lobby.seatsShutUntil(made.room.id)).toBeNull();
		expect(made.room.tables[0]?.players.map((p) => p.memberId)).toEqual([ALICE.id]);
	});
});

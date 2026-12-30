/**
 * The draft record (wave 127): a draft completed through the real socket and engine is written
 * once, with its cube, its seats' picks and its duration; the store counts it; an erase
 * anonymises a seat; and a closed room's unfinished pod is kept as abandoned.
 *
 * `config.ts` reads the environment once, at module load, so the state dir and the edge secret are
 * set in a `vi.hoisted` block, before the static imports.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';
import { DRAFT_CHANNEL, joinDraft, pickCard, safeParseServerMessage, type DraftCard, type DraftPlan, type DraftView, type PoolSource } from '@hadoku/shared';

import { runBots } from '@hadoku/draft';
import * as eraseDrafts from '@hadoku/game-server/erase/drafts';
import * as eraseMod from '@hadoku/game-server/erase/index';
import { TEST_EDGE_SECRET } from '@hadoku/game-server/edge-headers.testing';
import { waitUntil } from '@hadoku/game-server/wait-until.testing';

import * as roomsMod from '../room/draftRooms.ts';
import * as lobbyMod from '../room/lobby.ts';
import { createdRoom } from '../room/lobby.testing.ts';
import * as socketMod from '../room/socket.ts';
import type { DraftRecord } from './drafts.ts';
import * as history from './index.ts';
import { closeListened, listenApp, testSocket } from '@hadoku/game-server/listen.testing';

const { stateDir, saved } = await vi.hoisted(async () => {
	const fsp = await import('node:fs/promises');
	const os = await import('node:os');
	const path = await import('node:path');
	const before = { state: process.env.CARDTABLE_STATE_DIR, secret: process.env.EDGE_AUTH_SECRET, insecure: process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH };
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cardtable-history-test-'));
	process.env.CARDTABLE_STATE_DIR = dir;
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
	return { stateDir: dir, saved: before };
});

const CUBE_ID = 'w127-fixture-cube';
const CUBE_NAME = 'W127 Fixture Cube';
const OWNER_USER = 'user-w127-owner';

const dirs: string[] = [stateDir];

afterAll(async () => {
	for (const [name, value] of [
		['CARDTABLE_STATE_DIR', saved.state],
		['EDGE_AUTH_SECRET', saved.secret],
		['CARDTABLE_INSECURE_NO_EDGE_AUTH', saved.insecure],
	] as const) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A cube of plain cards, more than a pod of eight deals in three rounds. */
function fixtureCube(size: number, setCode = 'W27'): DraftCard[] {
	return Array.from({ length: size }, (_, i) => ({
		cardId: `w${i}`,
		name: `W127 Card ${i}`,
		manaCost: ['1'],
		manaValue: 1,
		colors: [],
		typeLine: 'Artifact',
		oracleText: '',
		setCode,
		collectorNumber: String(i),
		rarity: 'common',
	}));
}

const CUBE: PoolSource = { kind: 'cube', cubeId: CUBE_ID };
const PLAN: DraftPlan = { rounds: [CUBE, CUBE, CUBE] };

function resolver(cards: readonly DraftCard[]) {
	return { cards: () => cards, name: (src: PoolSource) => (src.kind === 'cube' ? CUBE_NAME : src.code) };
}

async function recordLines(dir: string): Promise<DraftRecord[]> {
	const text = await readFile(join(dir, 'drafts.jsonl'), 'utf8').catch(() => '');
	return text
		.split('\n')
		.filter((l) => l !== '')
		.map((l) => JSON.parse(l) as DraftRecord);
}

/* ── A draft completed through the socket ────────────────────────────── */

describe('a draft completed through the socket', () => {
	let http: HttpServer | null = null;
	let io: SocketIOServer | null = null;
	let close: (() => void) | null = null;

	afterEach(async () => {
		await closeListened();
		close?.();
		io?.close();
		if (http !== null) await new Promise<void>((done) => http!.close(() => done()));
	});

	it('writes one record naming its cube, every seat with 15 × 3 picks, and how long it took', { timeout: 60_000 }, async () => {
		const owner = { id: eraseMod.fkOf(OWNER_USER), name: 'w127 owner', userId: OWNER_USER };
		const lobbyDir = await mkdtemp(join(tmpdir(), 'cardtable-history-lobby-'));
		dirs.push(lobbyDir);
		const lobby = await lobbyMod.openLobby({ dir: lobbyDir });
		const { id: roomId } = createdRoom(lobby, owner, { name: 'w127 record', gameType: 'draft', clientMode: 'builtin' });
		for (let seat = 1; seat < 8; seat++) expect(lobby.aiSeat(roomId, owner.id, seat, true).ok).toBe(true);
		expect(lobby.setPodPlan(roomId, owner.id, PLAN, { ok: true, cards: 400 }).ok).toBe(true);
		expect(lobby.setReady(roomId, owner.id, true)).toBe(true);
		const started = lobby.startDraft(roomId, owner.id);
		if (!started.ok) throw new Error(`the lobby refused to start: ${started.reason}`);

		let rooms: ReturnType<typeof roomsMod.createDraftRooms>;
		const presence = socketMod.createSeatPresence({ seatReleaseMs: socketMod.SEAT_RELEASE_MS, draftGraceOf: (id) => rooms.find(id)?.app.disconnectGraceMs ?? 0 });
		rooms = roomsMod.createDraftRooms({ resolver: resolver(fixtureCube(400)), defaultPlan: PLAN, presence });
		rooms.setPodLookup((id) => lobby.podDraft(id));
		http = createServer();
		io = new SocketIOServer(http, { serveClient: false });
		const handle = socketMod.attachDraftSocket(io, { rooms, lobby, minTier: 'friend', log: () => {}, presence, rateLimit: { capacity: 100, refillAmount: 100, refillIntervalMs: 1 } });
		close = () => {
			handle.close();
			presence.dispose();
		};
		const { port } = await listenApp(http);

		const views: DraftView[] = [];
		const peer = testSocket(port, {
			transports: ['polling'],
			headers: { 'x-edge-auth': TEST_EDGE_SECRET, 'x-hadoku-tier': 'friend', 'x-user-id': OWNER_USER, 'x-user-key': 'friend-key-w127' },
		});
		peer.on(DRAFT_CHANNEL.serverToClient, (payload: unknown) => {
			const parsed = safeParseServerMessage(payload);
			if (parsed.ok && (parsed.value.type === 'state' || parsed.value.type === 'update')) views.push(parsed.value.view);
		});
		await new Promise<void>((done, fail) => {
			peer.on('connect', () => done());
			peer.on('connect_error', fail);
		});
		peer.emit(DRAFT_CHANNEL.clientToServer, joinDraft(roomId));
		await waitUntil(() => views.length > 0, 'the owner to be seated', 20_000);

		// The owner picks the first card of every pack; at `botPickMs: 0` the bots catch up within each pick.
		const picked: string[] = [];
		for (let picks = 0; picks < 45; picks++) {
			await waitUntil(() => views.at(-1)?.viewer.kind === 'seat' && (views.at(-1)!.viewer as { pack: DraftCard[] }).pack.length > 0, `pack ${picks + 1}`, 20_000);
			const before = views.length;
			const pack = (views.at(-1)!.viewer as { pack: DraftCard[] }).pack;
			picked.push(pack[0]!.name);
			peer.emit(DRAFT_CHANNEL.clientToServer, pickCard(roomId, pack[0]!.cardId));
			await waitUntil(() => views.length > before, `pick ${picks + 1} to land`, 20_000);
		}

		const dir = join(stateDir, 'history');
		// The store counts a record only after its line is synced, so wait on the count, not the file.
		await waitUntil(() => history.draftRecordStore().countBySource().get(`cube:${CUBE_ID}`) !== undefined, 'the record to be counted', 20_000);
		const records = await recordLines(dir);
		expect(records).toHaveLength(1);
		const [record] = records as [DraftRecord];
		const room = rooms.find(roomId)!;
		expect(record).toMatchObject({ v: 1, draftId: roomId, roomId, pod: null, eventId: `${roomId}-${Date.parse(lobby.get(roomId)!.game!.draftStartedAt!)}`, outcome: 'complete', startedAt: room.createdAt });
		expect(record.rounds).toEqual([0, 1, 2].map(() => ({ kind: 'cube', cubeId: CUBE_ID, name: CUBE_NAME, origin: 'shortlist' })));
		expect(record.seats).toHaveLength(8);
		expect(record.seats.map((s) => s.picks)).toEqual(Array(8).fill(15 * 3));
		const { taken, ...owner0 } = record.seats[0]!;
		expect(owner0).toEqual({ kind: 'user', userId: OWNER_USER, displayName: 'w127 owner', picks: 45 });
		// The owner's every pick, exactly as it was made; no bot's are kept.
		expect(taken?.exact).toBe(true);
		expect(taken?.cards.map((c) => c.name)).toEqual(picked);
		expect(taken?.cards.map((c) => `${c.round}:${c.pick}:${c.packLeft}`)).toEqual(
			Array.from({ length: 45 }, (_, i) => `${Math.floor(i / 15) + 1}:${(i % 15) + 1}:${15 - (i % 15)}`),
		);
		expect(record.seats.slice(1).every((s) => s.kind === 'bot' && s.userId === null && s.taken === undefined)).toBe(true);
		expect(record.eventId).toMatch(/^r-[0-9a-f]+-\d{13}$/);
		expect(roomsMod.stateOf(room).status).toBe('complete');
		expect(record.durationMs).toBe(record.endedAt - record.startedAt);
		expect(record.backfilled).toBeUndefined();
		expect(history.draftRecordStore().countBySource().get(`cube:${CUBE_ID}`)).toEqual({ drafts: 1 });
	});
});

/* ── The store ───────────────────────────────────────────────────────── */

function record(over: Partial<DraftRecord> & Pick<DraftRecord, 'draftId'>): DraftRecord {
	return {
		v: 1,
		roomId: over.draftId,
		pod: null,
		eventId: null,
		rounds: [0, 1, 2].map(() => ({ kind: 'cube', cubeId: CUBE_ID, name: CUBE_NAME, origin: 'shortlist' }) as const),
		seats: [
			{ kind: 'user', userId: 'u-alice', displayName: 'Alice', picks: 45 },
			{ kind: 'user', userId: 'u-bob', displayName: 'Bob', picks: 45 },
			{ kind: 'bot', userId: null, displayName: 'Sunny', picks: 45 },
		],
		startedAt: 1_000,
		endedAt: 2_000,
		durationMs: 1_000,
		outcome: 'complete',
		...over,
	};
}

async function freshDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-history-store-'));
	dirs.push(dir);
	return dir;
}

describe('the draft record store', () => {
	it('counts completed drafts by source, a round once per draft and a set under its code, and reads them back on open', async () => {
		const dir = await freshDir();
		const log: Record<string, unknown>[] = [];
		const store = history.createDraftRecordStore(dir, (e) => log.push(e));
		// A count taken while an append is still writing must not freeze a stale map.
		const writing = store.append(record({ draftId: 'r-a', endedAt: 5_000 }));
		expect(store.countBySource().size).toBe(0);
		await writing;
		expect(store.countBySource().get(`cube:${CUBE_ID}`)).toEqual({ drafts: 1 });
		await store.append(record({ draftId: 'r-b', eventId: 'r-b-9', endedAt: 9_000, rounds: [{ kind: 'set', code: 'BLB', style: 'realistic' }, { kind: 'set', code: 'BLB', style: 'set-cube' }, { kind: 'cube', cubeId: CUBE_ID, name: CUBE_NAME, origin: 'shortlist' }] }));
		await store.append(record({ draftId: 'r-c', endedAt: 20_000, outcome: 'abandoned' }));
		const expected = new Map([
			[`cube:${CUBE_ID}`, { drafts: 2 }],
			['set:BLB', { drafts: 1 }],
		]);
		expect(store.countBySource()).toEqual(expected);
		expect(store.has('r-a')).toBe(true);
		expect(store.has('r-a', 1_000)).toBe(true);
		expect(store.has('r-a', 7)).toBe(false);
		expect(store.roundsOf('r-b-9')?.map((r) => (r.kind === 'set' ? `${r.code} ${r.style}` : r.name))).toEqual(['BLB realistic', 'BLB set-cube', CUBE_NAME]);
		expect(store.roundsOf('nothing-dealt')).toBeNull();

		// A line nothing can read counts nothing, is logged, and survives a rewrite.
		await writeFile(join(dir, 'drafts.jsonl'), `${await readFile(join(dir, 'drafts.jsonl'), 'utf8')}{"v":9}\n`);
		const reopened = history.createDraftRecordStore(dir, (e) => log.push(e));
		expect(reopened.countBySource()).toEqual(expected);
		expect(log.some((e) => e.event === 'draft-record-unreadable' && e.line === 4)).toBe(true);
		expect(await reopened.anonymise(new Set(['u-alice']))).toBe(3);
		expect((await readFile(join(dir, 'drafts.jsonl'), 'utf8')).trimEnd().split('\n').at(-1)).toBe('{"v":9}');
	});

	it("an account erase anonymises the person's seats and keeps the draft; a merge moves them", async () => {
		const dir = await freshDir();
		const store = history.createDraftRecordStore(dir, () => {});
		await store.append(record({ draftId: 'r-a' }));
		await store.append(record({ draftId: 'r-b', seats: [{ kind: 'user', userId: 'u-bob', displayName: 'Bob', picks: 45 }] }));
		const step = eraseDrafts.draftsEraseStep(store);
		expect(step.what).toBe('drafts');

		expect(await step.erase(eraseMod.personOf('u-alice'))).toBe(1);
		const erased = await recordLines(dir);
		expect(erased).toHaveLength(2);
		expect(erased[0]!.seats[0]).toEqual({ kind: 'user', userId: null, displayName: 'friend', picks: 45 });
		expect(erased[0]!.seats[1]).toEqual({ kind: 'user', userId: 'u-bob', displayName: 'Bob', picks: 45 });
		expect(JSON.stringify(erased)).not.toContain('u-alice');
		expect(JSON.stringify(erased)).not.toContain('Alice');
		expect(await step.erase(eraseMod.personOf('u-alice'))).toBe(0);

		expect(await step.merge(eraseMod.mergedAccountsOf('u-bob', 'u-carol'))).toBe(2);
		const merged = await recordLines(dir);
		expect(merged.flatMap((r) => r.seats.map((s) => s.userId))).toEqual([null, 'u-carol', null, 'u-carol']);
		expect(store.countBySource().get(`cube:${CUBE_ID}`)?.drafts).toBe(2);
	});
});

/* ── A closed room's unfinished pod ──────────────────────────────────── */

describe('a room closed mid-draft', () => {
	it('keeps its unfinished pod as abandoned, once, its rounds read from the draft, a realistic round by the set its boosters came from', async () => {
		const presence = socketMod.createSeatPresence({ seatReleaseMs: socketMod.SEAT_RELEASE_MS, draftGraceOf: () => 0 });
		const plan: DraftPlan = { rounds: [CUBE, { kind: 'set', code: 'BLB', style: 'realistic' }, CUBE] };
		const rooms = roomsMod.createDraftRooms({ resolver: resolver(fixtureCube(400)), defaultPlan: plan, presence });
		rooms.setPodLookup(() => ({ seats: 8, humans: [], bots: [], plan }));
		const boosters = Array.from({ length: 8 }, (_, s) => fixtureCube(15, 'BLB').map((c) => ({ ...c, cardId: `blb-${s}-${c.cardId}` })));
		rooms.cacheRealisticRound('r-w127abandon', 1, boosters);
		const room = rooms.open('r-w127abandon');
		const dir = await freshDir();
		const store = history.createDraftRecordStore(dir, () => {});

		history.recordDraftsAbandoned('r-w127abandon', rooms, store, room.createdAt + 50_000);
		history.recordDraftsAbandoned('r-w127abandon', rooms, store, room.createdAt + 60_000);
		await waitUntil(async () => (await recordLines(dir)).length > 0, 'the abandoned record', 20_000);
		presence.dispose();

		const records = await recordLines(dir);
		expect(records).toHaveLength(1);
		expect(records[0]).toMatchObject({ draftId: 'r-w127abandon', outcome: 'abandoned', durationMs: 50_000, pod: null });
		expect(records[0]!.rounds).toEqual([
			{ kind: 'cube', cubeId: CUBE_ID, name: CUBE_NAME, origin: 'shortlist' },
			{ kind: 'set', code: 'BLB', style: 'realistic' },
			{ kind: 'cube', cubeId: CUBE_ID, name: CUBE_NAME, origin: 'shortlist' },
		]);
		expect(records[0]!.seats.every((seat) => seat.kind === 'bot' && seat.picks === 0)).toBe(true);
		// Abandoned is kept, never counted.
		expect(store.countBySource().size).toBe(0);
	});
});

describe("a format's draft, recorded", () => {
	it('names every round it dealt, the plan\'s sources in turn, and each seat by its keeps (burns are nobody\'s)', async () => {
		const presence = socketMod.createSeatPresence({ seatReleaseMs: socketMod.SEAT_RELEASE_MS, draftGraceOf: () => 0 });
		const rooms = roomsMod.createDraftRooms({ resolver: resolver(fixtureCube(400)), defaultPlan: PLAN, presence });
		rooms.setPodLookup(() => ({ seats: 2, humans: [], bots: [], plan: PLAN }));
		const steps = [{ kind: 'pick', n: 1 }, { kind: 'burn', n: 1 }, { kind: 'pass' }, { kind: 'pick', n: 2 }, { kind: 'burn', n: 2 }, { kind: 'pass' }, { kind: 'pick', n: 1 }, { kind: 'burn-random', n: 1 }] as const;
		const draft = { formats: [{ title: 'Two', seats: [2, 2] as [number, number], packs: Array.from({ length: 8 }, () => ({ size: 8, steps: [...steps] })) }], choice: null };
		const room = rooms.open('r-w134bformat', draft);
		room.app.state = runBots(roomsMod.stateOf(room), () => {}).state;
		expect(roomsMod.stateOf(room).status).toBe('complete');
		const dir = await freshDir();
		const store = history.createDraftRecordStore(dir, () => {});
		const lobby = { get: () => undefined, podDraft: () => ({ seats: 2, humans: [], bots: [], plan: PLAN }), usersOf: () => [], departedOf: () => [] };

		history.recordDraftDone(room, { lobby, rooms }, store, room.createdAt + 1_000);
		await waitUntil(async () => (await recordLines(dir)).length > 0, 'the record', 20_000);
		presence.dispose();

		const [record] = await recordLines(dir);
		expect(record!.rounds).toEqual(Array.from({ length: 8 }, () => ({ kind: 'cube', cubeId: CUBE_ID, name: CUBE_NAME, origin: 'shortlist' })));
		expect(record!.seats.map((seat) => seat.picks)).toEqual([32, 32]);
	});
});


describe("a seat's picks, rebuilt from its pool", () => {
	it("a draft saved before the pick log: each card's round off its dealt id, its pick its place in that round, and marked inexact", () => {
		const card = (cardId: string, name: string): DraftCard => ({ cardId, name, manaCost: [], manaValue: 0, colors: [], typeLine: 'Instant', oracleText: '', setCode: 'TST', collectorNumber: '1', rarity: 'common' }) as DraftCard;
		const state = {
			packCount: 2,
			packSize: 3,
			roundSizes: [3, 3],
			pickLog: [[]],
			pools: [[card('a#0:0:0', 'A'), card('b#0:1:2', 'B'), card('c#1:0:1', 'C')]],
			burned: [[]],
		} as unknown as Parameters<typeof history.takenOf>[0];
		expect(history.takenOf(state, 0)).toEqual({
			exact: false,
			cards: [
				{ name: 'A', round: 1, pick: 1, packLeft: 3 },
				{ name: 'B', round: 1, pick: 2, packLeft: 2 },
				{ name: 'C', round: 2, pick: 1, packLeft: 3 },
			],
		});
	});

	it('a pick log that starts partway (a draft saved mid-way before it existed) is not trusted', () => {
		const state = {
			packCount: 1,
			packSize: 3,
			pickLog: [[{ cardId: 'b#0:0:1', round: 1, pick: 2, packLeft: 2 }]],
			pools: [[{ cardId: 'a#0:0:0', name: 'A' }, { cardId: 'b#0:0:1', name: 'B' }]],
			burned: [[]],
		} as unknown as Parameters<typeof history.takenOf>[0];
		expect(history.takenOf(state, 0).exact).toBe(false);
		expect(history.takenOf(state, 0).cards.map((c) => c.pick)).toEqual([1, 2]);
	});
});

/**
 * `/api/decks` against a real express app: a finished draft is the drafter's
 * deck, the pod builder's save is what the list shows, and rename/delete wait
 * for the tournament — mounted the way `index.ts` mounts it, beside
 * `attachDrafts`, whose `PUT …/deck` is the one save path both screens use.
 */

import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { snapshotWriter } from '@hadoku/game-server/persist/snapshot-writer';
import { DraftedDecksResponseSchema, MyDecksSchema, type DraftCard, type DraftPlan, type PodView } from '@hadoku/shared';

import { deckFromPool, dckTextOf } from '../../../ui/src/draft/deckFromPool.ts';

import { loadPool, type CubePool } from '../room/pool.ts';
import { createDraftRooms, joinDraftRoom, leaveDraftRoom, setDeckMeta, stateOf, type DraftRooms, type PoolSourceResolver } from '../room/draftRooms.ts';
import { singlePoolResolver } from '../room/draftRooms.testing.ts';
import { identityFromHeaders } from '@hadoku/game-server/room/identity';
import { fkOf } from '@hadoku/game-server/erase/index';
import { createSeatPresence, SEAT_RELEASE_MS } from '../room/socket.js';
import { createMagicUserStore, type MagicUserStore } from '../users/index.ts';

/** A throwaway presence tracker — this file never exercises a disconnect grace (`disconnectGraceMs` stays 0 everywhere here), so one instance shared by every `createDraftRooms` call in this file is inert, never a second REAL tracker. */
const testPresence = createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 });

const EDGE_SECRET = 'test-edge-auth-secret';
const BUNDLED_POOL_FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json');

let decksMod: typeof import('./decks.ts');
let draftsMod: typeof import('./drafts.ts');
let edgeMod: typeof import('@hadoku/game-server/edge-auth');
let cube: CubePool;

beforeAll(async () => {
	process.env.EDGE_AUTH_SECRET = EDGE_SECRET;
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
	vi.resetModules();
	decksMod = await import('./decks.ts');
	draftsMod = await import('./drafts.ts');
	edgeMod = await import('@hadoku/game-server/edge-auth');
	const load = loadPool(BUNDLED_POOL_FIXTURE);
	if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
	cube = load.pool;
});

const edgeHeaders = (user: string): Record<string, string> => ({
	'x-edge-auth': EDGE_SECRET,
	'x-hadoku-tier': 'friend',
	'x-user-id': `user-${user}`,
	'x-user-key': `friend-key-${user}`,
});

const dirs: string[] = [];
const servers: HttpServer[] = [];

afterAll(async () => {
	for (const server of servers) await new Promise<void>((done) => server.close(() => done()));
	await snapshotWriter().idle();
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

type Lobby = Map<string, { name: string; game: { pod: (PodView & { endedAt?: number }) | null } }>;

type LibraryDeps = Partial<Pick<import('./decks.ts').DecksDeps, 'users' | 'tournaments' | 'record' | 'usersOf' | 'people' | 'now'>>;

/** Who `user-<who>` is now, as prefs-api would answer: their name, capitalised. */
const people: NonNullable<LibraryDeps['people']> = {
	resolve: async (ids) => new Map(ids.map((id) => [id, { name: id.replace(/^user-(.)/, (_, c: string) => c.toUpperCase()), sprite: null, look: undefined }])),
};

async function openApp(draftRooms: DraftRooms, lobby: Lobby, cubeCover?: (cubeId: string) => string | null, library: LibraryDeps = {}): Promise<string> {
	const app = express();
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	draftsMod.attachDrafts(api, { draftRooms, log: () => undefined });
	decksMod.attachDecks(api, { draftRooms, room: (id) => lobby.get(id), ...(cubeCover === undefined ? {} : { cubeCover }), people, ...library, log: () => undefined });
	app.use('/api', api);
	const server = createServer(app);
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	servers.push(server);
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function call(base: string, method: string, path: string, as = 'alice', body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
	const res = await fetch(`${base}${path}`, {
		method,
		headers: { ...edgeHeaders(as), 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	return { status: res.status, json: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>) };
}

/** Seat `who` and hand them a pool, finished or not — no picks played. */
function seatIn(draftRooms: DraftRooms, draftId: string, who: string, complete: boolean): void {
	const room = draftRooms.open(draftId);
	const seat = joinDraftRoom(room, `c-${who}-${draftId}`, identityFromHeaders(edgeHeaders(who), 'x'), 'friend').seat;
	if (seat === null) throw new Error(`${who} was not seated`);
	const state = stateOf(room);
	state.pools[seat] = state.queues.flat(2).slice(0, 45);
	if (complete) state.status = 'complete';
}

const pod = (phase: PodView['phase'], plan: DraftPlan | null = null): PodView => ({ phase, plan }) as PodView;
const decksOf = (json: Record<string, unknown>) => json.decks as { id: string; name: string; deck: string | null; concluded: boolean; pool: unknown[] }[];

describe('/api/decks', () => {
	it('lists only the caller’s finished drafts, named by who drafted them, when and from what, with the build the pod saved', async () => {
		const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-decks-test-'));
		dirs.push(storeDir);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(cube), storeDir });
		const lobby: Lobby = new Map([
			['pod-done', { name: 'Friday cube', game: { pod: pod('rounds') } }],
			['pod-drafting', { name: 'Still picking', game: { pod: null } }],
		]);
		seatIn(draftRooms, 'pod-done', 'alice', true);
		seatIn(draftRooms, 'pod-drafting', 'alice', false);
		seatIn(draftRooms, 'pod-bob', 'bob', true);
		const base = await openApp(draftRooms, lobby);

		const before = await call(base, 'GET', '/api/decks');
		expect(before.status).toBe(200);
		expect(decksOf(before.json).map((d) => [d.id, d.deck, d.concluded])).toEqual([['pod-done', null, false]]);
		expect(decksOf(before.json)[0]?.name).toMatch(new RegExp(`^Alice [A-Z][a-z]{2} \\d{1,2} ${cube.meta.name}$`));
		expect(decksOf(before.json)[0]?.pool).toHaveLength(45);

		const mine = await call(base, 'GET', '/api/drafts/pod-done/mine');
		const dck = dckTextOf(deckFromPool('pod-done', mine.json.pool as DraftCard[]));
		const saved = await call(base, "PUT", "/api/drafts/pod-done/deck", "alice", { dck });
	expect(saved.json).toEqual({ deck: dck });
		expect(decksOf((await call(base, 'GET', '/api/decks')).json)[0]?.deck).toBe(dck);
		expect(decksOf((await call(base, 'GET', '/api/decks', 'bob')).json).map((d) => d.id)).toEqual(['pod-bob']);
	});

	it('lists a finished draft that has left memory, read back from its file', async () => {
		const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-decks-test-'));
		dirs.push(storeDir);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(cube), storeDir });
		seatIn(draftRooms, 'pod-away', 'alice', true);
		const room = draftRooms.find('pod-away')!;
		// Alice is at the deck builder, not the pod: her connection to it is gone, and the pod is on disk.
		leaveDraftRoom(room, 'c-alice-pod-away');
		room.app.persist(room);
		draftRooms.setUnloadable(() => true);
		expect(await draftRooms.unloadIdle()).toBe(1);
		expect(draftRooms.all()).toEqual([]);

		const base = await openApp(draftRooms, new Map([['pod-away', { name: 'Out of memory', game: { pod: pod('done') } }]]));
		const listed = decksOf((await call(base, 'GET', '/api/decks')).json);
		expect(listed.map((d) => [d.id, d.concluded])).toEqual([['pod-away', true]]);
		expect(listed[0]?.name).toMatch(new RegExp(`^Alice [A-Z][a-z]{2} \\d{1,2} ${cube.meta.name}$`));
		expect(listed[0]?.pool).toHaveLength(45);
	});

	it('refuses a rename or a delete while the tournament is on, and allows both once it is done — and they survive a restart', async () => {
		const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-decks-test-'));
		dirs.push(storeDir);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(cube), storeDir });
		const lobby: Lobby = new Map([['pod-a', { name: 'Pod A', game: { pod: pod('rounds') } }]]);
		seatIn(draftRooms, 'pod-a', 'alice', true);
		seatIn(draftRooms, 'pod-gone', 'alice', true);
		draftRooms.find('pod-a')?.app.persist(draftRooms.find('pod-a')!);
		draftRooms.find('pod-gone')?.app.persist(draftRooms.find('pod-gone')!);
		const base = await openApp(draftRooms, lobby);

		expect((await call(base, 'PATCH', '/api/decks/pod-a', 'alice', { name: 'Blue tempo' })).status).toBe(409);
		expect((await call(base, 'DELETE', '/api/decks/pod-a')).status).toBe(409);
		expect((await call(base, 'PATCH', '/api/decks/pod-a', 'bob', { name: 'Mine now' })).status).toBe(404);
		expect((await call(base, 'PATCH', '/api/decks/pod-a', 'alice', { name: '   ' })).status).toBe(400);

		lobby.set('pod-a', { name: 'Pod A', game: { pod: pod('done') } });
		const renamed = await call(base, 'PATCH', '/api/decks/pod-a', 'alice', { name: '  Blue tempo ' });
		expect(renamed.status).toBe(200);
		expect((renamed.json.deck as { name: string }).name).toBe('Blue tempo');
		// A pod whose room is gone has concluded too.
		expect((await call(base, 'DELETE', '/api/decks/pod-gone')).status).toBe(204);

		await snapshotWriter().idle();
		const restarted = createDraftRooms({ presence: testPresence, ...singlePoolResolver(cube), storeDir });
		const again = await openApp(restarted, lobby);
		expect(decksOf((await call(again, 'GET', '/api/decks')).json).map((d) => [d.id, d.name, d.concluded])).toEqual([['pod-a', 'Blue tempo', true]]);
	});

	it('sends the cover of the cube a deck was drafted from, and none for a set or a cube without one', async () => {
		const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-decks-test-'));
		dirs.push(storeDir);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(cube), storeDir });
		const cubeRounds = (cubeId: string): DraftPlan => ({ rounds: [0, 1, 2].map(() => ({ kind: 'cube', cubeId })) as DraftPlan['rounds'] });
		const lobby: Lobby = new Map([
			['pod-cube', { name: 'Covered', game: { pod: pod('done', cubeRounds('vintage')) } }],
			['pod-bare', { name: 'Bare', game: { pod: pod('done', cubeRounds('pasted')) } }],
			['pod-set', { name: 'Set', game: { pod: pod('done', { rounds: [0, 1, 2].map(() => ({ kind: 'set', code: 'HOB', style: 'realistic' })) as DraftPlan['rounds'] }) } }],
		]);
		for (const id of lobby.keys()) seatIn(draftRooms, id, 'alice', true);
		const base = await openApp(draftRooms, lobby, (cubeId) => (cubeId === 'vintage' ? 'cover-of-vintage' : null));

		const listed = await call(base, 'GET', '/api/decks');
		const covers = Object.fromEntries(MyDecksSchema.parse(listed.json).decks.map((d) => [d.id, d.coverArtId]));
		expect(covers).toEqual({ 'pod-cube': 'cover-of-vintage', 'pod-bare': undefined, 'pod-set': undefined });
	});

	it('says whether each deck is yours yet: renamed, starred, or played after its tournament ended, and only once it has', async () => {
		const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-decks-test-'));
		dirs.push(storeDir);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(cube), storeDir });
		const users: MagicUserStore = createMagicUserStore(join(storeDir, 'users'), () => undefined);
		const ended = (endedAt?: number) => ({ ...pod('done'), ...(endedAt === undefined ? {} : { endedAt }) });
		const lobby: Lobby = new Map([
			['pod-live', { name: 'Live', game: { pod: pod('rounds') } }],
			['pod-fresh', { name: 'Fresh', game: { pod: ended(1_000) } }],
			['pod-renamed', { name: 'Renamed', game: { pod: ended(1_000) } }],
			['pod-starred', { name: 'Starred', game: { pod: ended(1_000) } }],
			['pod-after', { name: 'Played after', game: { pod: ended(1_000) } }],
			['pod-during', { name: 'Played during', game: { pod: ended(3_000) } }],
			// Finished before pods kept `endedAt`: its tournament record knows when.
			['pod-old', { name: 'Old', game: { pod: ended() } }],
		]);
		for (const id of [...lobby.keys(), 'pod-gone']) seatIn(draftRooms, id, 'alice', true);
		const createdAt = (id: string) => draftRooms.find(id)!.createdAt;
		const oldEnd = createdAt('pod-old') + 60_000;
		const tournaments = async () => [
			{ id: `pod-old-${createdAt('pod-old')}`, name: 'Old', endedAt: oldEnd },
			// Another pod's record, and one that ended before this pod was dealt (the room's earlier draft).
			{ id: `pod-older-${createdAt('pod-old')}`, name: 'Older', endedAt: 1 },
			{ id: 'pod-old-5', name: 'Old', endedAt: 5 },
		];
		const far = Date.now() + 3_600_000;
		await users.update('user-alice', (d) => {
			d.favourites['draft:pod-starred'] = 1;
			d.decks['draft:pod-live'] = { lastPlayedAt: far };
			d.decks['draft:pod-after'] = { lastPlayedAt: 2_000 };
			d.decks['draft:pod-during'] = { lastPlayedAt: 2_000 };
			d.decks['draft:pod-old'] = { lastPlayedAt: far };
			d.decks['draft:pod-gone'] = { lastPlayedAt: far };
		});
		const base = await openApp(draftRooms, lobby, undefined, { users, tournaments });
		expect((await call(base, 'PATCH', '/api/decks/pod-renamed', 'alice', { name: 'Mine' })).json.deck).toMatchObject({ touched: true });

		const listed = MyDecksSchema.parse((await call(base, 'GET', '/api/decks')).json).decks;
		const facts = Object.fromEntries(listed.map((d) => [d.id, [d.touched, d.inTournament, d.concludedAt]]));
		expect(facts).toEqual({
			'pod-live': [false, true, null],
			'pod-fresh': [false, false, 1_000],
			'pod-renamed': [true, false, 1_000],
			'pod-starred': [true, false, 1_000],
			'pod-after': [true, false, 1_000],
			'pod-during': [false, false, 3_000],
			'pod-old': [true, false, oldEnd],
			// Its room is gone and no record kept the end: no game counts as after it.
			'pod-gone': [false, false, null],
		});
		// Another caller reads their own document, not alice's.
		seatIn(draftRooms, 'pod-starred', 'bob', true);
		expect(MyDecksSchema.parse((await call(base, 'GET', '/api/decks', 'bob')).json).decks.map((d) => [d.id, d.touched])).toEqual([['pod-starred', false]]);
	});

	it('still lists the decks when the caller’s document or the tournament records cannot be read', async () => {
		const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-decks-test-'));
		dirs.push(storeDir);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(cube), storeDir });
		seatIn(draftRooms, 'pod-a', 'alice', true);
		const broken = { get: () => Promise.reject(new Error('disk gone')) } as unknown as MagicUserStore;
		const base = await openApp(draftRooms, new Map([['pod-a', { name: 'A', game: { pod: pod('done') } }]]), undefined, {
			users: broken,
			tournaments: () => Promise.reject(new Error('disk gone')),
		});
		const listed = await call(base, 'GET', '/api/decks');
		expect(listed.status).toBe(200);
		expect(MyDecksSchema.parse(listed.json).decks.map((d) => [d.id, d.touched, d.concludedAt])).toEqual([['pod-a', false, null]]);
	});

	/** A stats row names a drafted deck by its pod: any caller asks, drafter or not (wave 132, #53). */
	describe('GET /api/decks/drafts', () => {
		const setRounds = (code: string): DraftPlan => ({ rounds: [0, 1, 2].map(() => ({ kind: 'set', code, style: 'realistic' })) as DraftPlan['rounds'] });

		const at = (day: number, hour: number) => Date.UTC(2026, 10, day, hour);
		/** A resolver that names sets by their names and every cube "Test Cube". */
		const named = (): { resolver: PoolSourceResolver; defaultPlan: DraftPlan } => ({
			...singlePoolResolver(cube),
			resolver: { cards: () => cube.cards, name: (src) => (src.kind === 'set' ? ({ BLB: 'Bloomburrow', ALA: 'Shards of Alara', ARB: 'Alara Reborn' }[src.code] ?? src.code) : 'Test Cube') },
		});
		const cubeRounds: DraftPlan = { rounds: [0, 1, 2].map(() => ({ kind: 'cube', cubeId: 'default' })) as DraftPlan['rounds'] };

		/**
		 * Alice drafted Bloomburrow and the cube on the 29th and Bloomburrow on the 30th; Bob drafted
		 * Bloomburrow twice on the 29th, the second time from a room that is gone, known by its record.
		 */
		async function week() {
			const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-decks-test-'));
			dirs.push(storeDir);
			const draftRooms = createDraftRooms({ presence: testPresence, ...named(), storeDir });
			const pods: [string, string[], number, DraftPlan | null][] = [
				['pod-blb', ['alice', 'bob'], at(29, 12), setRounds('BLB')],
				['pod-cube', ['alice'], at(29, 13), cubeRounds],
				['pod-mix', ['alice'], at(30, 12), { rounds: [setRounds('ALA').rounds[0], setRounds('ALA').rounds[0], setRounds('ARB').rounds[0]] } as DraftPlan],
				['pod-bob', ['bob'], at(29, 14), null],
			];
			const lobby: Lobby = new Map();
			for (const [id, who, createdAt, plan] of pods) {
				for (const w of who) seatIn(draftRooms, id, w, true);
				(draftRooms.find(id) as { createdAt: number }).createdAt = createdAt;
				if (plan !== null) lobby.set(id, { name: `room ${id}`, game: { pod: pod('done', plan) } });
			}
			seatIn(draftRooms, 'pod-drafting', 'alice', false);
			const record: LibraryDeps['record'] = (draftId, startedAt) =>
				draftId === 'pod-bob' && startedAt === at(29, 14)
					? { rounds: [0, 1, 2].map(() => ({ kind: 'set' as const, code: 'BLB', style: 'set-cube' as const })), seats: [{ kind: 'user', userId: 'user-bob', displayName: '', picks: 45 }] }
					: undefined;
			const usersOf = (roomId: string) => (lobby.has(roomId) ? ['user-alice', 'user-bob', 'user-carol'] : []);
			const base = await openApp(draftRooms, lobby, undefined, { record, usersOf, now: () => at(30, 18) });
			return { draftRooms, base };
		}

		it("names each drafter's deck by them, the day and what it drafted, numbered in draft order within a day; an unknown or unfinished pod is left out", async () => {
			const { base } = await week();
			const res = await call(base, 'GET', '/api/decks/drafts?ids=pod-blb,pod-cube,pod-mix,pod-bob,pod-drafting,pod-nobody,pod-blb', 'carol');
			expect(res.status).toBe(200);
			expect(DraftedDecksResponseSchema.parse(res.json)).toEqual({
				drafts: {
					'pod-blb': { name: 'Nov 29 Bloomburrow', format: { kind: 'set', code: 'BLB', style: 'realistic' }, decks: { Alice: 'Alice Nov 29 Bloomburrow', Bob: 'Bob Nov 29 Bloomburrow' } },
					'pod-cube': { name: 'Nov 29 Test Cube', format: { kind: 'cube', name: 'Test Cube' }, decks: { Alice: 'Alice Nov 29 Test Cube #2' } },
					'pod-mix': { name: 'Nov 30 Shards of Alara / Alara Reborn', format: { kind: 'custom', codes: ['ALA', 'ARB'] }, decks: { Alice: 'Alice Nov 30 Shards of Alara / Alara Reborn' } },
					'pod-bob': { name: 'Nov 29 Bloomburrow', format: { kind: 'set', code: 'BLB', style: 'set-cube' }, decks: { Bob: 'Bob Nov 29 Bloomburrow #2' } },
				},
			});
		});

		it("is the name the drafter's Library shows, and the name they gave it once they rename it", async () => {
			const { draftRooms, base } = await week();
			const library = async (who: string) => Object.fromEntries(MyDecksSchema.parse((await call(base, 'GET', '/api/decks', who)).json).decks.map((d) => [d.id, d.name]));
			const stats = async () => DraftedDecksResponseSchema.parse((await call(base, 'GET', '/api/decks/drafts?ids=pod-blb,pod-cube,pod-mix,pod-bob', 'carol')).json).drafts;
			const shown = async (who: string) => Object.fromEntries(Object.entries(await stats()).flatMap(([id, d]) => (d.decks[who] === undefined ? [] : [[id, d.decks[who]]])));
			expect(await library('alice')).toEqual(await shown('Alice'));
			expect(await library('bob')).toEqual(await shown('Bob'));

			setDeckMeta(draftRooms.find('pod-cube')!, fkOf('user-alice'), { name: 'Blue tempo' });
			expect((await stats())['pod-cube']?.decks).toEqual({ Alice: 'Blue tempo' });
			expect((await library('alice'))['pod-cube']).toBe('Blue tempo');
			// A rename renumbers nothing: the cube deck still holds the 29th's second place.
			expect((await stats())['pod-blb']?.decks.Alice).toBe('Alice Nov 29 Bloomburrow');
		});

		it('names a day as the stats draw one, with its year when it is not this one', () => {
			expect(decksMod.draftDay(at(29, 12), at(30, 18))).toBe('Nov 29');
			expect(decksMod.draftDay(Date.UTC(2025, 10, 29, 12), at(30, 18))).toBe('Nov 29, 2025');
		});

		it('refuses a missing id list, more than 50 ids, and any id that is not a room id', async () => {
			const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-decks-test-'));
			dirs.push(storeDir);
			const base = await openApp(createDraftRooms({ presence: testPresence, ...singlePoolResolver(cube), storeDir }), new Map());
			const fifty = Array.from({ length: 50 }, (_, i) => `pod-${i}`);
			expect((await call(base, 'GET', `/api/decks/drafts?ids=${fifty.join(',')}`)).status).toBe(200);
			for (const query of ['', '?ids=', `?ids=${[...fifty, 'pod-50'].join(',')}`, '?ids=pod-a,..%2Fetc', '?ids=Pod-A', '?ids=pod-a&ids=pod-b']) {
				expect((await call(base, 'GET', `/api/decks/drafts${query}`)).status, query).toBe(400);
			}
		});
	});

	it('answers a malformed JSON body without echoing it', async () => {
		const storeDir = await mkdtemp(join(tmpdir(), 'cardtable-decks-test-'));
		dirs.push(storeDir);
		const base = await openApp(createDraftRooms({ presence: testPresence, ...singlePoolResolver(cube), storeDir }), new Map());
		const res = await fetch(`${base}/api/decks/pod-a`, {
			method: 'PATCH',
			headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
			body: '{"name": "Blue tem',
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'body is not valid JSON' });
	});
});

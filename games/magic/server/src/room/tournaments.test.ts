import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { Tournament } from '@hadoku/shared';

import { formatOf, openTournaments, type Tournaments, withoutBotOnlyMatches, withStandings, writeTournaments } from './tournaments.ts';

const dirs: string[] = [];
afterEach(async () => {
	for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function fileIn(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-tournaments-'));
	dirs.push(dir);
	return join(dir, 'data', 'tournaments.json');
}

const t = (id: string, endedAt: number, over: Partial<Tournament> = {}): Tournament => ({
	id,
	name: id,
	startedAt: endedAt - 1000,
	endedAt,
	closed: false,
	rounds: 1,
	names: {},
	standings: [],
	results: [],
	...over,
});

/** Once the store's queued writes have landed (a `list` takes its turn after them), the file holds `count` records. */
async function written(store: Tournaments, file: string, count: number): Promise<void> {
	await store.list();
	expect(JSON.parse(await readFile(file, 'utf8'))).toHaveLength(count);
}

describe('the tournaments store', () => {
	it('lists newest first, keeps the first record for an id, and reads back after a restart', async () => {
		const file = await fileIn();
		const store = await openTournaments(file, () => {});
		store.record(t('a', 1));
		store.record(t('b', 3));
		store.record(t('a', 5, { closed: true }));
		expect((await store.list()).map((x) => [x.id, x.closed])).toEqual([
			['b', false],
			['a', false],
		]);
		await written(store, file, 2);
		const reopened = await openTournaments(file, () => {});
		expect((await reopened.list()).map((x) => x.id)).toEqual(['b', 'a']);
	});

	it('opens empty with no file, and drops a record it cannot read', async () => {
		const file = await fileIn();
		expect(await (await openTournaments(file, () => {})).list()).toEqual([]);
		const logged: Record<string, unknown>[] = [];
		const store = await openTournaments(file, () => {});
		store.record(t('a', 1));
		await written(store, file, 1);
		await writeFile(file, JSON.stringify([t('a', 1), { id: 'broken' }]));
		const reopened = await openTournaments(file, (e) => void logged.push(e));
		expect((await reopened.list()).map((x) => x.id)).toEqual(['a']);
		expect(logged).toContainEqual({ event: 'tournaments-dropped', dropped: 1 });
	});
});

const won = (round: number, a: string, b: string, gamesA = 2, gamesB = 0) => ({ round, playerA: a, playerB: b, gamesA, gamesB });

describe('an edit made to the file while the server runs', () => {
	it('is what the next list serves, with no reopen', async () => {
		const file = await fileIn();
		const store = await openTournaments(file, () => {});
		store.record(t('pod', 1));
		expect((await store.list())[0]?.name).toBe('pod');
		await writeTournaments(file, [t('pod', 1, { name: 'Renamed' })]);
		expect((await store.list())[0]?.name).toBe('Renamed');
	});

	it('survives the server recording the next tournament, rather than being written over', async () => {
		const file = await fileIn();
		const store = await openTournaments(file, () => {});
		store.record(t('pod', 1));
		await written(store, file, 1);
		await writeTournaments(file, [t('pod', 1, { name: 'Renamed' })]);
		store.record(t('next', 2));
		await written(store, file, 2);
		const saved = JSON.parse(await readFile(file, 'utf8')) as Tournament[];
		expect(saved.map((x) => [x.id, x.name])).toEqual([
			['pod', 'Renamed'],
			['next', 'next'],
		]);
	});

	it('lands two writes made at once by one process, each through its own temp file', async () => {
		const file = await fileIn();
		await Promise.all([writeTournaments(file, [t('a', 1)]), writeTournaments(file, [t('b', 2)])]);
		expect([['a'], ['b']]).toContainEqual((JSON.parse(await readFile(file, 'utf8')) as Tournament[]).map((x) => x.id));
		expect(await readdir(dirname(file))).toEqual(['tournaments.json']);
	});
});

describe('re-ranking a record from its results', () => {
	// Three rounds leave a and b level on 6 points; a has the better tiebreakers.
	const swiss = [won(1, 'a', 'c'), won(1, 'b', 'd'), won(2, 'a', 'd'), won(2, 'c', 'b', 2, 1), won(3, 'd', 'a', 2, 1), won(3, 'b', 'c')];
	const played = withStandings(t('pod', 1, { rounds: 3, results: swiss }));

	it('ranks every entrant the results name', () => {
		expect(played.standings.slice(0, 2).map((s) => [s.id, s.matchPoints, s.rank])).toEqual([
			['a', 6, 1],
			['b', 6, 2],
		]);
		expect(played.standings.slice(2).map((s) => [s.matchPoints, s.rank])).toEqual([
			[3, 3],
			[3, 4],
		]);
		expect(played.standings.slice(2).map((s) => s.id).sort()).toEqual(['c', 'd']);
	});

	it('counts a playoff added after the pod ended: its winner goes first, and the rounds count it', () => {
		const playoff = withStandings({ ...played, results: [...played.results, won(4, 'b', 'a', 2, 1)] });
		expect(playoff.rounds).toBe(4);
		expect(playoff.standings.slice(0, 2).map((s) => [s.id, s.matchPoints, s.rank])).toEqual([
			['b', 9, 1],
			['a', 6, 2],
		]);
	});

	it('keeps an entrant who no longer appears in any result', () => {
		const dropped = withStandings({ ...played, results: played.results.filter((r) => r.playerA !== 'd' && r.playerB !== 'd') });
		expect(dropped.standings.map((s) => s.id).sort()).toEqual(['a', 'b', 'c', 'd']);
	});
});

describe('a record keeps the matches its people played', () => {
	// Hadoku's Dungeon, 2026-11-28: four people and four bots, Bots play on, the bots only ever paired with each other.
	const people = ['p1', 'p2', 'p3', 'p4'];
	const results = [
		won(1, 'ai:3', 'ai:6', 1, 2),
		won(1, 'ai:5', 'ai:7'),
		won(1, 'p1', 'p2'),
		won(1, 'p3', 'p4', 1, 2),
		won(2, 'ai:5', 'ai:6'),
		won(2, 'ai:3', 'ai:7', 0, 2),
		won(2, 'p1', 'p4'),
		won(2, 'p3', 'p2', 2, 1),
		won(3, 'ai:6', 'ai:7'),
		won(3, 'ai:5', 'ai:3'),
		won(3, 'p1', 'p3'),
		won(3, 'p4', 'p2'),
	];
	const names = { ai: 'Operative', 'ai:3': 'Operative', 'ai:5': 'Gunner', 'ai:6': 'Doll', 'ai:7': 'Cleric' };
	const faces = Object.fromEntries(Object.keys(names).map((id) => [id, { avatarId: 'x' }]));
	const dungeon = withStandings(t('dungeon', 1, { rounds: 3, results, names, faces }));

	it('drops the bots who met no person, and their games with each other', () => {
		expect(dungeon.standings).toHaveLength(8);
		const kept = withoutBotOnlyMatches(dungeon);
		expect(kept.standings.map((s) => s.id).sort()).toEqual(people);
		expect(kept.results).toHaveLength(6);
		expect(kept.names).toEqual({});
		expect(kept.faces).toEqual({});
		expect(kept.standings.map((s) => [s.id, s.matchPoints, s.rank])[0]).toEqual(['p1', 9, 1]);
	});

	it('keeps a bot a person played, and a person\'s bye, but not a bot\'s bye', () => {
		const mixed = withStandings(t('mixed', 1, { rounds: 1, results: [won(1, 'p1', 'ai:2'), { round: 1, playerA: 'p2', playerB: null, gamesA: 2, gamesB: 0 }, { round: 1, playerA: 'ai:3', playerB: null, gamesA: 2, gamesB: 0 }], names: { 'ai:2': 'Doll', 'ai:3': 'Gunner' } }));
		const kept = withoutBotOnlyMatches(mixed);
		expect(kept.standings.map((s) => s.id).sort()).toEqual(['ai:2', 'p1', 'p2']);
		expect(kept.names).toEqual({ 'ai:2': 'Doll' });
		expect(kept.results).toHaveLength(2);
	});
});

describe('account erase in the tournaments', () => {
	it('names the placeholder, with no name, wherever a tournament named the person, and saves before answering', async () => {
		const file = await fileIn();
		const store = await openTournaments(file, () => {});
		store.record(
			t('pod', 1, {
				names: { 'fk:alice': 'Alice', 'fk:bob': 'Bob' },
				standings: [
					{ id: 'fk:alice', matchPoints: 3, opponentMatchWinPct: 0, gameWinPct: 1, opponentGameWinPct: 0, medianGameMs: null, rank: 1, decidedBy: null },
					{ id: 'fk:bob', matchPoints: 0, opponentMatchWinPct: 1, gameWinPct: 0, opponentGameWinPct: 1, medianGameMs: null, rank: 2, decidedBy: null },
				],
			}),
		);
		store.record(t('other', 2, { names: { 'fk:bob': 'Bob' } }));

		expect(await store.anonymise(new Set(['fk:alice', 'uid-alice']), 'erased:0a1b2c3d')).toBe(1);
		const saved = await readFile(file, 'utf8');
		expect(saved).not.toContain('fk:alice');
		expect(saved).not.toContain('Alice');
		const pod = (JSON.parse(saved) as Tournament[]).find((x) => x.id === 'pod')!;
		expect(pod.names).toEqual({ 'fk:bob': 'Bob', 'erased:0a1b2c3d': '' });
		expect(pod.standings.map((s) => s.id)).toEqual(['erased:0a1b2c3d', 'fk:bob']);
		expect(await store.anonymise(new Set(['fk:alice', 'uid-alice']), 'erased:ffffffff')).toBe(0);
	});
});

describe('account merge in the tournaments', () => {
	const MERGE = {
		from: { participantId: 'fk:alice', userId: 'uid-alice', ids: new Set(['fk:alice', 'uid-alice']) },
		into: { participantId: 'fk:kept', userId: 'uid-kept', ids: new Set(['fk:kept', 'uid-kept']) },
		renames: new Map([
			['fk:alice', 'fk:kept'],
			['uid-alice', 'uid-kept'],
		]),
	};

	const row = (id: string, rank: number) => ({ id, matchPoints: 0, opponentMatchWinPct: 0, gameWinPct: 0, opponentGameWinPct: 0, medianGameMs: null, rank, decidedBy: null });

	it('names the kept account wherever a tournament named only the merged-away one, under the name they played as, and leaves one naming both', async () => {
		const file = await fileIn();
		const store = await openTournaments(file, () => {});
		store.record(t('pod', 1, { names: { 'fk:alice': 'Alice', 'fk:bob': 'Bob' }, standings: [row('fk:alice', 1), row('fk:bob', 2)] }));
		// Both of her accounts played in this one: the kept account's place wins, and the erase sweep anonymises the other.
		store.record(t('both', 2, { names: { 'fk:alice': 'Alice', 'fk:kept': 'Alice K' }, standings: [row('fk:kept', 1), row('fk:alice', 2)] }));

		expect(await store.merge(MERGE)).toBe(1);
		const saved = JSON.parse(await readFile(file, 'utf8')) as Tournament[];
		const pod = saved.find((x) => x.id === 'pod')!;
		expect(pod.names).toEqual({ 'fk:kept': 'Alice', 'fk:bob': 'Bob' });
		expect(pod.standings.map((s) => s.id)).toEqual(['fk:kept', 'fk:bob']);
		expect(saved.find((x) => x.id === 'both')!.names).toEqual({ 'fk:alice': 'Alice', 'fk:kept': 'Alice K' });
		expect(await store.merge(MERGE)).toBe(0);
	});
});

describe('what a tournament drafted', () => {
	const blb = { kind: 'set', code: 'BLB', style: 'set-cube' } as const;
	const vintage = { kind: 'cube', cubeId: 'c-1', name: 'Vintage', origin: 'shortlist' } as const;
	it('names one set by its code and style, one cube by its name, and a mix as custom by its sets', () => {
		expect(formatOf([blb, blb, blb])).toEqual({ kind: 'set', code: 'BLB', style: 'set-cube' });
		expect(formatOf([{ ...blb, style: 'realistic' }, { ...blb, style: 'realistic' }, { ...blb, style: 'realistic' }])).toEqual({ kind: 'set', code: 'BLB', style: 'realistic' });
		expect(formatOf([vintage, vintage, vintage])).toEqual({ kind: 'cube', name: 'Vintage' });
		expect(formatOf([blb, { kind: 'set', code: 'DSK', style: 'set-cube' }, blb])).toEqual({ kind: 'custom', codes: ['BLB', 'DSK'] });
		// One set in both styles is a mix, not a set: the two styles deal different packs.
		expect(formatOf([blb, { ...blb, style: 'realistic' }, blb])).toEqual({ kind: 'custom', codes: ['BLB'] });
		expect(formatOf([vintage, blb, blb])).toEqual({ kind: 'custom', codes: ['BLB'] });
		expect(formatOf([])).toBeNull();
	});
});

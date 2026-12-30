/**
 * The match card record (`matches.ts`) and the backfill of both card records (`backfill.ts`): a
 * deck kept card by card, a match kept once over a real directory, an erase and a merge, and a
 * recorded game folded into the record a live one would have written.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';

import { matchCardRecordOfRecording, matchCardRecordOfStoredResult, withBackfilledPicks, type ActionsHeader, type StoredResult } from './backfill.ts';
import type { DraftRecord } from './drafts.ts';
import { createMatchCardStore, deckCardsOf, MatchCardRecordSchema, playedOfDeck, type MatchCardRecord } from './matches.ts';

const dirs: string[] = [];
afterAll(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function freshDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-matches-'));
	dirs.push(dir);
	return dir;
}

const DCK = '[metadata]\nName=Cube draft r-1\n[Main]\n2 Forest|M10\n1 Llanowar Elves\n1 Forest\n[Commander]\n1 Ezuri, Renegade Leader\n[Sideboard]\n1 Island\n';

describe("a seat's deck, as the record keeps it", () => {
	it('folds the commander into the main deck, sums a card listed twice, and keeps the sideboard apart', () => {
		expect(deckCardsOf(DCK)).toEqual({
			main: [
				['Forest', 3],
				['Llanowar Elves', 1],
				['Ezuri, Renegade Leader', 1],
			],
			side: [['Island', 1]],
		});
	});

	it("names a played card by the deck's own name for it, and leaves out one the deck has not got", () => {
		const deck = { main: [['Delver of Secrets // Insectile Aberration', 1] as [string, number]], side: [] };
		expect(playedOfDeck(['Insectile Aberration', 'Lightning Bolt', 'Delver of Secrets'], deck)).toEqual(['Delver of Secrets // Insectile Aberration']);
	});
});

const seat = (over: Partial<MatchCardRecord['seats'][number]> = {}): MatchCardRecord['seats'][number] => ({
	seat: 0,
	kind: 'user',
	userId: 'u-alice',
	displayName: 'Alice',
	placement: 1,
	colors: ['G'],
	main: [['Forest', 17]],
	side: [],
	played: ['Forest'],
	...over,
});

const match = (matchId: string, seats = [seat(), seat({ seat: 1, kind: 'bot', userId: null, displayName: 'Sunny', placement: 2 })]): MatchCardRecord => ({
	v: 1,
	matchId,
	roomId: 'r-1',
	startedAt: 1_000,
	endedAt: 2_000,
	pool: 'draft',
	source: 'cube',
	cube: 'cc-test',
	set: null,
	draftId: 'r-1',
	eventId: null,
	turns: 7,
	endReason: 'life',
	seats,
});

describe('the match card store', () => {
	it('keeps a match once, and reads it back on open', async () => {
		const dir = await freshDir();
		const store = createMatchCardStore(dir, () => {});
		await Promise.all([store.append(match('m-aaaaaaaaaaaa')), store.append(match('m-aaaaaaaaaaaa'))]);
		await store.append(match('m-bbbbbbbbbbbb'));
		expect((await readFile(join(dir, 'matches.jsonl'), 'utf8')).trimEnd().split('\n')).toHaveLength(2);
		const again = createMatchCardStore(dir, () => {});
		expect(again.records.map((r) => r.matchId)).toEqual(['m-aaaaaaaaaaaa', 'm-bbbbbbbbbbbb']);
		expect(again.has('m-bbbbbbbbbbbb')).toBe(true);
	});

	it("an account erase anonymises the person's seats and keeps the game; a merge moves them", async () => {
		const dir = await freshDir();
		const store = createMatchCardStore(dir, () => {});
		await store.append(match('m-aaaaaaaaaaaa'));
		await store.append(match('m-bbbbbbbbbbbb', [seat({ userId: 'u-bob', displayName: 'Bob' })]));
		expect(await store.anonymise(new Set(['u-alice']))).toBe(1);
		expect(await store.move(new Map([['u-bob', 'u-robert']]))).toBe(1);
		const back = createMatchCardStore(dir, () => {}).records;
		expect(back[0]!.seats[0]).toMatchObject({ userId: null, displayName: 'friend', played: ['Forest'] });
		expect(back[1]!.seats[0]).toMatchObject({ userId: 'u-robert', displayName: 'Bob' });
	});
});

/* ── The backfill ─────────────────────────────────────────────────── */

const int = (v: number) => ({ t: 'int', v });
const zone = (v: string) => ({ t: 'enum', c: 'forge.game.zone.ZoneType', v });
const card = (id: number, owner: number, z: string, name: string) => ({
	[deltaKey(DELTA_TYPE.card, id)]: { _type: DELTA_TYPE.card, _id: id, Owner: int(owner), Zone: zone(z), Name: { t: 'str', v: name } },
});
const env = (method: string, rest: Record<string, unknown>) => ({ t: 'env', env: { frame: { kind: 'notify', method, ...rest } } });
const delta = (newObjects: Record<string, unknown>, objectDeltas: Record<string, unknown> = {}) => env('applyDelta', { payload: { packet: { newObjects, objectDeltas } } });
const GAME = deltaKey(DELTA_TYPE.game, 3);

const HEADER: ActionsHeader = {
	t: 'header',
	matchId: 'm-cccccccccccc',
	roomId: 'r-1',
	startedAt: '1970-01-01T00:00:05.000Z',
	spec: {
		format: 'draft:r-1',
		seats: [
			{ name: 'Player 1', displayName: 'Alice', ai: false, deck: '[Main]\n1 Llanowar Elves\n16 Forest\n[Sideboard]\n1 Island\n' },
			{ name: 'Player 2', displayName: 'Sunny', ai: true, deck: '[Main]\n1 Lightning Bolt\n16 Mountain\n' },
		],
	},
};

function stream(): Parameters<typeof matchCardRecordOfRecording>[1] {
	return [
		{ t: 'header', game: { decks: [['G'], ['R']] } },
		env('setGameView', {
			payload: { gameView: { [GAME]: { _type: DELTA_TYPE.game, _id: 3, Turn: int(1), PlayerTurn: int(0), Players: { t: 'list', v: [int(0), int(1)] } }, sequenceNumber: 0 } },
		}),
		delta({ ...card(1, 0, 'Battlefield', 'Forest'), ...card(2, 0, 'Library', 'Island'), ...card(3, 1, 'Stack', 'Lightning Bolt') }),
		delta(card(4, 0, 'Battlefield', 'Llanowar Elves'), { [GAME]: { _type: DELTA_TYPE.game, _id: 3, Turn: int(4) } }),
		env('finishGame', { losers: [1], lost: [{ player: 1, reason: 'LifeReachedZero' }] }),
		{ t: 'end', endedAt: '1970-01-01T00:00:09.000Z', winner: 0, seats: [{ seat: 0, playerId: 0, userId: 'u-alice' }, { seat: 1, playerId: null }] },
	];
}

const DRAFT: DraftRecord = {
	v: 1,
	draftId: 'r-1',
	roomId: 'r-1',
	pod: null,
	eventId: 'r-1-1000',
	rounds: [0, 1, 2].map(() => ({ kind: 'cube', cubeId: 'cc-test', name: 'Test', origin: 'cubecobra' }) as const),
	seats: [{ kind: 'user', userId: 'u-alice', displayName: 'Alice', picks: 3 }, { kind: 'bot', userId: null, displayName: 'Sunny', picks: 3 }],
	startedAt: 1_000,
	endedAt: 4_000,
	durationMs: 3_000,
	outcome: 'complete',
};

describe('a recorded game, backfilled', () => {
	it('is the record a live game writes: its draft, every seat, who won, the cards each played, the AI seat by its other player', () => {
		const result = matchCardRecordOfRecording(HEADER, stream(), [DRAFT]);
		if (!('record' in result)) throw new Error(result.skipped);
		expect(result.record).toEqual({
			v: 1,
			matchId: 'm-cccccccccccc',
			roomId: 'r-1',
			startedAt: 5_000,
			endedAt: 9_000,
			pool: 'draft',
			source: 'cube',
			cube: 'cc-test',
			set: null,
			draftId: 'r-1',
			eventId: 'r-1-1000',
			turns: 4,
			endReason: 'life',
			seats: [
				{ seat: 0, kind: 'user', userId: 'u-alice', displayName: 'Alice', placement: 1, colors: ['G'], main: [['Llanowar Elves', 1], ['Forest', 16]], side: [['Island', 1]], played: ['Forest', 'Llanowar Elves'] },
				{ seat: 1, kind: 'bot', userId: null, displayName: 'Sunny', placement: 2, colors: ['R'], main: [['Lightning Bolt', 1], ['Mountain', 16]], side: [], played: ['Lightning Bolt'] },
			],
			backfilled: true,
		});
	});

	it("keeps no scenario's game, no game without its public stream, and no game that never finished", () => {
		expect(matchCardRecordOfRecording({ ...HEADER, spec: { ...HEADER.spec, scenario: 'x' } }, stream(), [])).toEqual({ skipped: 'scenario' });
		expect(matchCardRecordOfRecording(HEADER, [], [])).toEqual({ skipped: 'no public stream' });
		expect(matchCardRecordOfRecording(HEADER, stream().filter((l) => !('env' in l) || (l as { env: { frame: { method: string } } }).env.frame.method !== 'finishGame'), [])).toEqual({ skipped: 'unfinished' });
	});

	it('a game in a room no draft was dealt in is constructed', () => {
		const result = matchCardRecordOfRecording({ ...HEADER, spec: { ...HEADER.spec, format: 'legacy' } }, stream(), []);
		expect('record' in result && result.record).toMatchObject({ pool: 'constructed', source: 'constructed', cube: null, draftId: null, eventId: null });
	});
});

describe("a draft record's picks, backfilled", () => {
	it("gives each person's seat its picks from the draft's saved state, never a bot's, and leaves a record with picks alone", () => {
		const cardOf = (cardId: string, name: string) => ({ cardId, name });
		const state = {
			draftId: 'r-1',
			packCount: 1,
			packSize: 3,
			roundSizes: [3],
			pickLog: [[], []],
			pools: [
				[cardOf('a#0:0:0', 'A'), cardOf('b#0:1:1', 'B')],
				[cardOf('c#0:1:0', 'C')],
			],
			burned: [[], []],
		};
		const { records, filled, missing } = withBackfilledPicks(
			[DRAFT, { ...DRAFT, draftId: 'r-2' }],
			[{ createdAt: 1_000, app: { state: state as never } }],
		);
		expect({ filled, missing }).toEqual({ filled: 1, missing: 1 });
		expect(records[0]!.seats[0]!.taken).toEqual({ exact: false, cards: [{ name: 'A', round: 1, pick: 1, packLeft: 3 }, { name: 'B', round: 1, pick: 2, packLeft: 2 }] });
		expect(records[0]!.seats[1]!.taken).toBeUndefined();
		expect(withBackfilledPicks(records, [{ createdAt: 1_000, app: { state: state as never } }]).filled).toBe(0);
	});
});

describe('a game that stopped short, or was restored, backfilled', () => {
	const unfinished = () => stream().filter((l) => !('env' in l && (l as { env: { frame?: { method?: string } } }).env.frame?.method === 'finishGame'));
	const said: StoredResult = { matchId: HEADER.matchId, endedAt: 9_500, attrs: { endReason: 'concede' }, counters: {}, seats: [{ seat: 0, kind: 'user', placement: 2 }, { seat: 1, kind: 'bot', placement: 1 }] };

	it("takes a stream that stopped before the game finished's winner from the stats store, and keeps the cards it saw played", () => {
		const kept = matchCardRecordOfRecording(HEADER, unfinished(), [DRAFT], said);
		if (!('record' in kept)) throw new Error(`skipped: ${kept.skipped}`);
		expect(kept.record.endReason).toBe('concede');
		expect(kept.record.seats.map((s) => [s.placement, s.played])).toEqual([[2, ['Forest', 'Llanowar Elves']], [1, ['Lightning Bolt']]]);
		expect(kept.record.playedUnknown).toBeUndefined();
	});

	it('keeps a game restored after a restart, which starts from its own scenario; a testing room’s scenario stays out', () => {
		const restored: ActionsHeader = { ...HEADER, spec: { ...HEADER.spec, scenario: 'turn=3', restore: true } };
		expect('record' in matchCardRecordOfRecording(restored, stream(), [DRAFT])).toBe(true);
		expect(matchCardRecordOfRecording({ ...HEADER, spec: { ...HEADER.spec, scenario: 'turn=3' } }, stream(), [DRAFT])).toEqual({ skipped: 'scenario' });
	});
});

describe('a game whose public stream is gone, backfilled from the stats store', () => {
	const result = (over: Partial<StoredResult> = {}): StoredResult => ({
		matchId: HEADER.matchId,
		endedAt: 9_000,
		attrs: { endReason: 'concede' },
		counters: { turns: 7 },
		seats: [
			{ seat: 0, kind: 'user', placement: 2 },
			{ seat: 1, kind: 'bot', placement: 1 },
		],
		...over,
	});

	it("keeps its decks from the action log and who won from the store, its draft, and says nothing of what was played", () => {
		const record = matchCardRecordOfStoredResult(HEADER, result(), new Map([[0, 'u-alice']]), [DRAFT])!;
		expect(MatchCardRecordSchema.parse(record)).toEqual(record);
		expect(record).toMatchObject({ endedAt: 9_000, turns: 7, endReason: 'concede', pool: 'draft', cube: 'cc-test', draftId: 'r-1', backfilled: true, playedUnknown: true });
		expect(record.seats.map((s) => [s.kind, s.userId, s.placement, s.colors, s.main, s.played])).toEqual([
			['user', 'u-alice', 2, ['G'], [['Llanowar Elves', 1], ['Forest', 16]], []],
			['bot', null, 1, ['R'], [['Lightning Bolt', 1], ['Mountain', 16]], []],
		]);
	});

	it('a person the replay index cannot name is a guest', () => {
		expect(matchCardRecordOfStoredResult(HEADER, result(), new Map(), [])!.seats[0]!.kind).toBe('guest');
	});

	it('keeps nothing when the store disagrees on its seats: another match, another count, or a bot in a person’s seat', () => {
		expect(matchCardRecordOfStoredResult(HEADER, result({ matchId: 'm-other' }), new Map(), [])).toBeNull();
		expect(matchCardRecordOfStoredResult(HEADER, result({ seats: [{ seat: 0, kind: 'user', placement: 1 }] }), new Map(), [])).toBeNull();
		const swapped = result({ seats: [{ seat: 0, kind: 'bot', placement: 1 }, { seat: 1, kind: 'user', placement: 2 }] });
		expect(matchCardRecordOfStoredResult(HEADER, swapped, new Map(), [])).toBeNull();
	});
});

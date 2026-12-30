/**
 * A cube's card statistics (`cube-stats.ts`) over hand-made draft and match card records: what is
 * counted, what is never (a bot's picks, a test account, another cube's rounds), and what the bot
 * toggle leaves out.
 */

import express from 'express';
import { describe, expect, it } from 'vitest';
import { CubeStatsSchema, type DraftCard } from '@hadoku/shared';
import { listenApp } from '@hadoku/game-server/listen.testing';

import { attachCubeStats } from '../http/cube-stats.ts';
import type { DraftRecord } from '../history/drafts.ts';
import type { MatchCardRecord, MatchCardSeat } from '../history/matches.ts';
import { comboOf, cubeStats } from './cube-stats.ts';

const CUBE = 'cc-test';
const card = (name: string): DraftCard => ({ cardId: name, name, manaCost: [], manaValue: 0, colors: [], typeLine: 'Instant', oracleText: '', setCode: 'TST', collectorNumber: '1', rarity: 'common' }) as DraftCard;
const picks = (...names: string[]) => ({ exact: true, cards: names.map((name, i) => ({ name, round: 1, pick: i + 1, packLeft: 15 - i })) });

const draft = (over: Partial<DraftRecord> = {}): DraftRecord => ({
	v: 1,
	draftId: 'r-1',
	roomId: 'r-1',
	pod: null,
	eventId: null,
	rounds: [0, 1, 2].map(() => ({ kind: 'cube', cubeId: CUBE, name: 'Test', origin: 'cubecobra' }) as const),
	seats: [
		{ kind: 'user', userId: 'u-a', displayName: 'Alice', picks: 2, taken: picks('Bolt', 'Bear') },
		{ kind: 'user', userId: 'u-b', displayName: 'Bob', picks: 2, taken: picks('Bear', 'Bolt') },
		// A bot's picks are never counted, and a record keeps none for one.
		{ kind: 'bot', userId: null, displayName: 'Sunny', picks: 2 },
		{ kind: 'user', userId: null, displayName: 'wp-tester', picks: 2, taken: picks('Bolt', 'Bear') },
	],
	startedAt: 1,
	endedAt: 2,
	durationMs: 1,
	outcome: 'complete',
	...over,
});

const seat = (over: Partial<MatchCardSeat>): MatchCardSeat => ({
	seat: 0,
	kind: 'user',
	userId: 'u-a',
	displayName: 'Alice',
	placement: 1,
	colors: ['R'],
	main: [['Bolt', 1], ['Mountain', 16]],
	side: [['Bear', 1]],
	played: ['Bolt'],
	...over,
});

const game = (matchId: string, seats: MatchCardSeat[], over: Partial<MatchCardRecord> = {}): MatchCardRecord => ({
	v: 1,
	matchId,
	roomId: 'r-1',
	startedAt: 1,
	endedAt: 2,
	pool: 'draft',
	source: 'cube',
	cube: CUBE,
	set: null,
	draftId: 'r-1',
	eventId: null,
	turns: 5,
	endReason: 'life',
	seats,
	...over,
});

const ALICE_BEATS_BOB = game('m-1', [seat({}), seat({ seat: 1, userId: 'u-b', displayName: 'Bob', placement: 2, colors: ['G'], main: [['Bear', 1]], side: [['Bolt', 1]], played: [] })]);
const ALICE_BEATS_BOB_AGAIN = game('m-2', [seat({}), seat({ seat: 1, userId: 'u-b', displayName: 'Bob', placement: 2, colors: ['G'], main: [['Bear', 1]], side: [['Bolt', 1]], played: ['Bear'] })]);
const BOT_BEATS_ALICE = game('m-3', [seat({ placement: 2, played: [] }), seat({ seat: 1, kind: 'bot', userId: null, displayName: 'Sunny', colors: ['W', 'U'], main: [['Bolt', 1]], side: [], played: ['Bolt'] })]);

const statsOf = (bots: boolean, matches = [ALICE_BEATS_BOB, ALICE_BEATS_BOB_AGAIN, BOT_BEATS_ALICE], drafts = [draft()]) =>
	cubeStats({ cubeId: CUBE, name: 'Test', cards: [card('Bolt'), card('Bear'), card('Never Seen')], drafts, matches, bots });
const row = (s: ReturnType<typeof statsOf>, name: string) => s.cards.find((c) => c.name === name)!;

describe("a cube's draft statistics", () => {
	it("counts each person's picks and their average pick, never a bot's or a test account's", () => {
		const s = statsOf(true);
		expect(s.drafts).toBe(2);
		expect(row(s, 'Bolt')).toMatchObject({ drafted: 2, avgPick: 1.5, firstPicks: 1 });
		expect(row(s, 'Never Seen')).toMatchObject({ drafted: 0, avgPick: null, decks: 0, inDeck: { games: 0 } });
	});

	it("counts only this cube's rounds of a mixed draft, and nothing from an abandoned one or one kept before picks were", () => {
		const mixed = draft({ rounds: [{ kind: 'cube', cubeId: CUBE, name: 'Test', origin: 'cubecobra' }, { kind: 'set', code: 'BLB', style: 'set-cube' }, { kind: 'set', code: 'BLB', style: 'set-cube' }] });
		mixed.seats = [{ kind: 'user', userId: 'u-a', displayName: 'Alice', picks: 2, taken: { exact: true, cards: [{ name: 'Bolt', round: 1, pick: 3, packLeft: 13 }, { name: 'Bear', round: 2, pick: 1, packLeft: 15 }] } }];
		const s = statsOf(true, [], [mixed, draft({ outcome: 'abandoned' }), draft({ seats: [{ kind: 'user', userId: 'u-c', displayName: 'Cy', picks: 45 }] })]);
		expect(s.drafts).toBe(1);
		expect(row(s, 'Bolt')).toMatchObject({ drafted: 1, avgPick: 3 });
		expect(row(s, 'Bear')).toMatchObject({ drafted: 0 });
	});
});

describe("a cube's play statistics", () => {
	it('counts every game in a deck and every game played, a deck once however many games it played, and the colours its decks were', () => {
		const s = statsOf(true);
		expect(s.games).toBe(3);
		// Alice's red deck (2 wins, a loss to the bot) and the bot's white-blue one maindecked Bolt; Bob's sideboarded it.
		expect(row(s, 'Bolt')).toMatchObject({
			decks: 3,
			maindecked: 2,
			combos: [['R', 1], ['WU', 1]],
			inDeck: { games: 4, wins: 3, losses: 1, draws: 0 },
			played: { games: 3, wins: 3, losses: 0, draws: 0 },
		});
		expect(row(s, 'Bear')).toMatchObject({ decks: 2, maindecked: 1, inDeck: { games: 2, wins: 0, losses: 2 }, played: { games: 1, wins: 0 } });
		expect(s.colours).toEqual([
			{ value: 'R', games: 3, wins: 2, losses: 1, draws: 0 },
			{ value: 'G', games: 2, wins: 0, losses: 2, draws: 0 },
			{ value: 'WU', games: 1, wins: 1, losses: 0, draws: 0 },
		]);
		// A basic land is no card of the cube's.
		expect(s.cards.some((c) => c.name === 'Mountain')).toBe(false);
	});

	it('without bots, leaves out every game a bot sat in', () => {
		const s = statsOf(false);
		expect(s).toMatchObject({ bots: false, games: 2 });
		expect(row(s, 'Bolt')).toMatchObject({ decks: 2, maindecked: 1, inDeck: { games: 2, wins: 2 }, played: { games: 2, wins: 2 } });
		expect(s.colours.map((c) => c.value)).toEqual(['G', 'R']);
	});

	it("counts a draw as a draw, and no game from another cube", () => {
		const draw = game('m-4', [seat({ placement: 1 }), seat({ seat: 1, userId: 'u-b', displayName: 'Bob', placement: 1 })]);
		const elsewhere = game('m-5', [seat({})], { cube: 'cc-other' });
		const s = statsOf(true, [draw, elsewhere]);
		expect(s.games).toBe(1);
		expect(row(s, 'Bolt').inDeck).toEqual({ games: 2, wins: 0, losses: 0, draws: 2 });
	});
});

describe('a colour combination', () => {
	it('is in WUBRG order, and colourless is C', () => {
		expect(comboOf(['G', 'W', 'U'])).toBe('WUG');
		expect(comboOf([])).toBe('C');
	});
});

describe('the cube statistics routes', () => {
	it('list every cube a person drafted, mark the caller’s own, answer a cube’s statistics with or without bots, and 404 an unknown cube', async () => {
		const api = express.Router();
		attachCubeStats(api, {
			drafts: { records: [draft()] },
			matches: { records: [ALICE_BEATS_BOB, BOT_BEATS_ALICE] },
			cubes: { list: () => [{ id: CUBE, name: 'Test Cube', artId: null, importedBy: 'fk:someone-else' }], cards: () => [card('Bolt')] },
		});
		const { base } = await listenApp(express().use('/api', api));

		const list = (await (await fetch(`${base}/api/stats/cubes`)).json()) as unknown[];
		expect(list).toEqual([{ cubeId: CUBE, name: 'Test Cube', artId: null, drafts: 2, games: 2, mine: false }]);
		const withBots = CubeStatsSchema.parse(await (await fetch(`${base}/api/stats/cubes/${CUBE}`)).json());
		const without = CubeStatsSchema.parse(await (await fetch(`${base}/api/stats/cubes/${CUBE}?bots=0`)).json());
		expect([withBots.bots, withBots.games, without.bots, without.games]).toEqual([true, 2, false, 1]);
		expect((await fetch(`${base}/api/stats/cubes/cc-nope`)).status).toBe(404);
	});
});

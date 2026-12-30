/*
 * The analysis page's arithmetic (the keep score, the trim plan, asfans, tallies, the link parse), the list, and its one request.
 */
import { describe, expect, it } from 'vitest';
import type { AnalysisCard, CubeDraftRecord, DraftCard } from '@hadoku/shared';
import { apiUrl } from '@hadoku/game-ui/http.ts';

import { asfan, byKeep, mainboardRate, matrix, mean, percentiles, pickRate, scoreCards, tally, trimPlan, MIN_DRAFTED, MIN_SEEN } from './analysis.ts';
import { cubeCobraIdOf, fetchAnalysis, listCardsOf, listColumns } from './CubeAnalysisScreen.tsx';

let n = 0;
function card(name: string, over: Partial<AnalysisCard> = {}): AnalysisCard {
  n += 1;
  return {
    name,
    oracleId: `oracle-${n}`,
    scryfallId: null,
    cmc: 2,
    colors: ['R'],
    bucket: 'R',
    type: 'Creature',
    typeLine: 'Creature — Goblin',
    rarity: 'common',
    keywords: [],
    oracleTags: [],
    tags: [],
    produces: [],
    elo: null,
    cubeCount: null,
    popularity: null,
    priceUsd: null,
    draft: null,
    cutRank: null,
    ...over,
  };
}
const drafted = (over: Partial<CubeDraftRecord>): CubeDraftRecord => ({ picks: 0, passes: 0, elo: 1200, mainboards: 0, sideboards: 0, ...over });

describe('percentiles', () => {
  it('places each value from 0 to 1, ties at their shared mean place, nulls left out', () => {
    expect(percentiles([10, null, 30, 20])).toEqual([0, null, 1, 0.5]);
    expect(percentiles([5, 5, 9])).toEqual([0.25, 0.25, 1]);
    expect(percentiles([7])).toEqual([0.5]);
    expect(percentiles([null])).toEqual([null]);
  });
});

describe('pick and mainboard rates', () => {
  it('count only with enough drafts behind them', () => {
    expect(pickRate(drafted({ picks: 1, passes: MIN_SEEN - 2 }))).toBeNull();
    expect(pickRate(drafted({ picks: 2, passes: 8 }))).toBe(0.2);
    expect(mainboardRate(drafted({ mainboards: 1, sideboards: MIN_DRAFTED - 2 }))).toBeNull();
    expect(mainboardRate(drafted({ mainboards: 3, sideboards: 1 }))).toBe(0.75);
    expect(pickRate(null)).toBeNull();
  });
});

describe('scoreCards', () => {
  it('scores a card low on every signal lowest, and averages only the signals it has', () => {
    const weak = card('Weak', { elo: 1000, cubeCount: 10, cutRank: 0, draft: drafted({ elo: 1000, picks: 1, passes: 9, mainboards: 0, sideboards: 4 }) });
    const strong = card('Strong', { elo: 1800, cubeCount: 9000, cutRank: 2, draft: drafted({ elo: 1700, picks: 9, passes: 1, mainboards: 4, sideboards: 0 }) });
    const middle = card('Middle', { elo: 1400, cubeCount: 500, cutRank: 1 });
    const blank = card('Blank');
    const scored = scoreCards([weak, strong, middle, blank], []);
    expect(scored.map((s) => s.keep)).toEqual([0, 1, 0.5, null]);
    expect([...scored].sort(byKeep).map((s) => s.card.name)).toEqual(['Weak', 'Middle', 'Strong', 'Blank']);
    // Middle has no drafts, so its draft signals are absent rather than zero.
    expect(scored[2]!.signals).toMatchObject({ cubeElo: null, picked: null, played: null });
  });

  it('counts the peers sharing a colour, type and mana value, and the combos a card is in', () => {
    const a = card('A');
    const b = card('B');
    const c = card('C', { cmc: 3 });
    const scored = scoreCards([a, b, c], [{ id: '1', cards: ['A', 'C'], results: [], description: '' }, { id: '2', cards: ['A', 'A'], results: [], description: '' }]);
    expect(scored.map((s) => s.peers)).toEqual([1, 1, 0]);
    expect(scored.map((s) => s.combos)).toEqual([2, 0, 1]);
  });
});

describe('trimPlan', () => {
  it("cuts down to the target, each colour by its share, each colour's lowest first", () => {
    const red = Array.from({ length: 6 }, (_, i) => card(`R${i}`, { elo: 1000 + i }));
    const blue = Array.from({ length: 4 }, (_, i) => card(`U${i}`, { bucket: 'U', colors: ['U'], elo: 2000 + i }));
    const scored = scoreCards([...red, ...blue], []);
    const plan = trimPlan(scored, 5);
    const cut = scored.filter((s) => plan.has(s.index)).map((s) => s.card.name).sort();
    // Five cuts of ten: three of the six red, two of the four blue, though every blue outscores every red.
    expect(cut).toEqual(['R0', 'R1', 'R2', 'U0', 'U1']);
  });

  it('cuts nothing at or over the cube’s size', () => {
    const scored = scoreCards([card('A'), card('B')], []);
    expect(trimPlan(scored, 2).size).toBe(0);
    expect(trimPlan(scored, 9).size).toBe(0);
  });

  it('rounds so the cuts total exactly what the target asks', () => {
    const cards = [...Array.from({ length: 3 }, (_, i) => card(`R${i}`)), ...Array.from({ length: 3 }, (_, i) => card(`U${i}`, { bucket: 'U' })), card('G', { bucket: 'G' })];
    for (let target = 0; target <= cards.length; target++) expect(trimPlan(scoreCards(cards, []), target).size, String(target)).toBe(cards.length - target);
  });
});

describe('the breakdowns', () => {
  it('asfan is the expected count in a pack', () => {
    expect(asfan(45, 540, 15)).toBeCloseTo(1.25);
    expect(asfan(3, 0, 15)).toBe(0);
  });

  it('a tally counts a label once per card, most first', () => {
    const cards = [card('A', { oracleTags: ['removal', 'removal'] }), card('B', { oracleTags: ['ramp', 'removal'] }), card('C', { oracleTags: ['ramp'] })];
    expect(tally(cards, (c) => c.oracleTags).map(([t, of]) => [t, of.length])).toEqual([
      ['ramp', 2],
      ['removal', 2],
    ]);
  });

  it('a matrix files each card under its row and column', () => {
    const cards = [card('A'), card('B', { type: 'Instant' }), card('C', { bucket: 'U' })];
    const m = matrix(cards, (c) => c.bucket, (c) => c.type);
    expect(m.get('R')?.get('Creature')?.map((c) => c.name)).toEqual(['A']);
    expect(m.get('R')?.get('Instant')?.map((c) => c.name)).toEqual(['B']);
    expect(m.get('U')?.get('Creature')?.map((c) => c.name)).toEqual(['C']);
  });

  it('a mean skips what is missing', () => {
    expect(mean([1, null, 3])).toBe(2);
    expect(mean([null])).toBeNull();
  });
});

describe('cubeCobraIdOf', () => {
  it("reads a cube's id out of any of its pages, or a bare id", () => {
    expect(cubeCobraIdOf('https://cubecobra.com/cube/list/LSVCube?view=spoiler')).toBe('LSVCube');
    expect(cubeCobraIdOf('cubecobra.com/cube/analysis/SmallMagic')).toBe('SmallMagic');
    expect(cubeCobraIdOf('  thyeggman ')).toBe('thyeggman');
    expect(cubeCobraIdOf('not a cube')).toBeNull();
    expect(cubeCobraIdOf('')).toBeNull();
  });
});

describe('the list', () => {
  it("files a stored cube's cards by the rules a Cube Cobra cube's are filed by", () => {
    const stored = (name: string, colors: DraftCard['colors'], typeLine: string, manaValue: number): DraftCard => ({ cardId: name, name, colors, typeLine, manaValue, manaCost: [], oracleText: '', setCode: 'x', collectorNumber: '1', rarity: 'common' });
    const listed = listCardsOf([stored('Bolt', ['R'], 'Instant', 1), stored('Lotus', [], 'Artifact', 0), stored('Tundra', [], 'Land — Plains Island', 0), stored('Kolaghan', ['B', 'R'], 'Legendary Creature — Dragon', 6)]);
    expect(listed.map((c) => [c.name, c.bucket, c.type])).toEqual([
      ['Bolt', 'R', 'Instant'],
      ['Lotus', 'C', 'Artifact'],
      ['Tundra', 'L', 'Land'],
      ['Kolaghan', 'M', 'Creature'],
    ]);
  });

  it('draws a column per colour present, each by type, then mana value, then name', () => {
    const columns = listColumns([card('Shock', { type: 'Instant', cmc: 1 }), card('Goblin', { cmc: 1 }), card('Ogre', { cmc: 3 }), card('Bear', { cmc: 1 }), card('Ponder', { bucket: 'U', type: 'Sorcery' })]);
    expect(columns.map(([b, of]) => [b, of.map((c) => c.name)])).toEqual([
      ['U', ['Ponder']],
      ['R', ['Bear', 'Goblin', 'Ogre', 'Shock']],
    ]);
  });
});

describe('fetchAnalysis', () => {
  const answering = (status: number, body: string) => {
    const asked: string[] = [];
    const fetchImpl = async (url: string) => {
      asked.push(url);
      return new Response(body, { status, headers: { 'content-type': status === 200 && body.startsWith('{') ? 'application/json' : 'text/html' } });
    };
    return { asked, fetchImpl };
  };

  it('asks the analysis route under the api, with no doubled slash', async () => {
    const { asked, fetchImpl } = answering(500, '{"error":"no"}');
    await expect(fetchAnalysis('Small Magic', true, fetchImpl)).rejects.toThrow('no');
    expect(asked).toEqual([apiUrl('cubecobra/analysis/Small%20Magic?fresh=1')]);
    expect(asked[0]).not.toMatch(/\/\/cubecobra/);
  });

  it('says plainly when the answer is no analysis (the app page, from a path no route matched)', async () => {
    const { fetchImpl } = answering(200, '<!doctype html><html></html>');
    await expect(fetchAnalysis('LSVCube', false, fetchImpl)).rejects.toThrow('The server sent something that is not a cube analysis.');
  });
});

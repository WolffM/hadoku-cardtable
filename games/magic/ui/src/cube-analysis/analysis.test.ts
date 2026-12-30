/*
 * The analysis page's arithmetic (the keep score, the trim plan, asfans, tallies, the link parse), the list, and its one request.
 */
import { describe, expect, it } from 'vitest';
import type { AnalysisCard, CubeDraftRecord, DraftCard } from '@hadoku/shared';
import { apiUrl } from '@hadoku/game-ui/http.ts';

import { asfan, byKeep, cardNamed, goldGroup, mainboardRate, matrix, mean, percentiles, pickRate, residuals, robustZ, scoreCards, shrunk, tally, trimPlan, MIN_DRAFTED, MIN_SEEN, type ReasonKey, type ScoredCard } from './analysis.ts';
import { cubeCobraIdOf, fetchAnalysis, listCardsOf, listColumns, peekPlace } from './CubeAnalysisScreen.tsx';

let n = 0;
function card(name: string, over: Partial<AnalysisCard> = {}): AnalysisCard {
  n += 1;
  return {
    name,
    oracleId: `oracle-${n}`,
    scryfallId: null,
    cmc: 2,
    colors: ['R'],
    identity: ['R'],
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

describe('the outliers', () => {
  const keys = (s: ScoredCard): ReasonKey[] => s.reasons.map((r) => r.key);
  // Fourteen cards whose pick rates follow their Elo, each seen 40 times, at spread mana values.
  const field = (over: Record<number, Partial<AnalysisCard>> = {}) =>
    Array.from({ length: 14 }, (_, i) =>
      card(`C${i}`, { cmc: i % 7, elo: 1000 + i * 100, cubeCount: 100 + i * 50, draft: drafted({ picks: 8 + i * 2, passes: 32 - i * 2, mainboards: 6, sideboards: 2 }), ...over[i] }),
    );

  it('shrinks a rate toward the prior by how little is behind it', () => {
    expect(shrunk(2, 2, 0.5, 8)).toBe(0.6);
    expect(shrunk(200, 200, 0.5, 8)).toBeCloseTo(0.98, 2);
    expect(shrunk(0, 0, 0.5, 8)).toBeNull();
  });

  it('measures spreads by median, so one outlier does not widen them', () => {
    const z = robustZ([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1000]);
    expect(z[12]!).toBeGreaterThan(100);
    expect(Math.abs(z[6]!)).toBeLessThan(0.01);
    expect(robustZ([1, 2, 3])).toEqual([null, null, null]);
  });

  it('reads what is left after the line through the pairs', () => {
    const xs = Array.from({ length: 12 }, (_, i) => i);
    const r = residuals(xs, xs.map((x, i) => 2 * x + 1 + (i === 5 ? 3 : 0)));
    expect(r[5]!).toBeGreaterThan(2.5);
    expect(Math.abs(r[0]!)).toBeLessThan(0.5);
  });

  it("flags a card this cube's drafters pass for its Elo, and one they take over it", () => {
    const cards = field({ 12: { draft: drafted({ picks: 2, passes: 38, mainboards: 6, sideboards: 2 }) }, 1: { draft: drafted({ picks: 36, passes: 4, mainboards: 6, sideboards: 2 }) } });
    const scored = scoreCards(cards, []);
    expect(keys(scored[12]!)).toContain('passed');
    expect(keys(scored[1]!)).toContain('gem');
    expect(scored.filter((s) => keys(s).includes('passed')).map((s) => s.card.name)).toEqual(['C12']);
    // Its Elo is the cube's second best, and still it ranks below its neighbours.
    expect(scored[12]!.keep!).toBeLessThan(scored[11]!.keep!);
  });

  it('flags a card drafted and left in the sideboard', () => {
    const scored = scoreCards(field({ 9: { draft: drafted({ picks: 26, passes: 14, mainboards: 0, sideboards: 20 }) } }), []);
    expect(keys(scored[9]!)).toContain('unplayed');
    expect(scored.filter((s) => keys(s).includes('unplayed'))).toHaveLength(1);
  });

  it('flags the weakest of a full slot, keeps the only card in one, and counts combos and fixing toward a keep', () => {
    const twos = [card('Bear', { elo: 1000 }), card('Wolf', { elo: 1300 }), card('Cat', { elo: 1600 })];
    const lone = card('Dragon', { cmc: 6, elo: 1100 });
    const signet = card('Signet', { bucket: 'C', colors: [], type: 'Artifact', cmc: 2, elo: 1200, produces: ['B', 'R'] });
    const scored = scoreCards([...twos, lone, signet], [{ id: '1', cards: ['Bear', 'Signet'], results: [], description: '' }]);
    expect(keys(scored[0]!)).toEqual(expect.arrayContaining(['weakest', 'combo']));
    expect(scored[0]!.reasons.find((r) => r.key === 'weakest')!.label).toBe('Weakest of 3 red 2-drop creatures');
    expect(keys(scored[1]!)).not.toContain('weakest');
    expect(keys(scored[3]!)).toContain('only');
    expect(keys(scored[4]!)).toEqual(expect.arrayContaining(['fixer', 'combo']));
    for (const s of scored) for (const r of s.reasons) expect(r.weight < 0, r.key).toBe(['weakest', 'crowded', 'passed', 'unplayed', 'weakColour', 'fringe', 'recommended'].includes(r.key));
  });

  it('finds a card a combo names by both faces, and counts the combo toward it', () => {
    const emeritus = card('Emeritus of Abundance');
    const scored = scoreCards([emeritus, card('Bear')], [{ id: '1', cards: ['Emeritus of Abundance // Regrowth'], results: [], description: '' }]);
    expect(scored[0]!.combos).toBe(1);
    expect(cardNamed([emeritus])('Emeritus of Abundance // Regrowth')).toBe(emeritus);
    expect(cardNamed([emeritus])('Regrowth')).toBeUndefined();
  });

  it("flags the first tenth of Cube Cobra's cuts and the cards few cubes play", () => {
    const scored = scoreCards(field({ 3: { cutRank: 0, cubeCount: 5 } }).map((c, i) => (i === 3 ? c : { ...c, cutRank: i + 1 })), []);
    expect(keys(scored[3]!)).toEqual(expect.arrayContaining(['recommended', 'fringe']));
    expect(scored[3]!.reasons.find((r) => r.key === 'recommended')!.label).toBe('Cube Cobra cut #1');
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

  it('draws a column per colour present, each grouped by type, then by mana value, then name', () => {
    const columns = listColumns([card('Shock', { type: 'Instant', cmc: 1 }), card('Goblin', { cmc: 1 }), card('Ogre', { cmc: 3 }), card('Bear', { cmc: 1 }), card('Ponder', { bucket: 'U', type: 'Sorcery' })]);
    expect(columns.map((c) => [c.bucket, c.count, c.groups.map(([label, of]) => [label, of.map((x) => x.name)])])).toEqual([
      ['U', 1, [['Sorcery', ['Ponder']]]],
      ['R', 4, [['Creature', ['Bear', 'Goblin', 'Ogre']], ['Instant', ['Shock']]]],
    ]);
  });

  it("groups gold cards by their colours' names, as Cube Cobra does, pairs before triples", () => {
    const gold = (name: string, colors: AnalysisCard['colors'], identity = colors) => card(name, { bucket: 'M', colors, identity });
    const columns = listColumns([gold('Jund Charm', ['B', 'R', 'G']), gold('Lightning Helix', ['R', 'W']), gold('Fire // Ice', ['U', 'R']), gold('Absorb', ['W', 'U']), gold('Niv-Mizzet Reborn', ['W', 'U', 'B', 'R', 'G']), gold('Raffine’s Tower', [], ['W', 'U', 'B'])]);
    expect(columns[0]!.groups.map(([label]) => label)).toEqual(['Azorius', 'Izzet', 'Boros', 'Esper', 'Jund', 'Five-Color']);
    expect(goldGroup({ colors: ['G', 'U'], identity: ['G', 'U'] })).toBe('Simic');
    expect(goldGroup({ colors: ['W', 'U', 'B', 'R'], identity: [] })).toBe('Four-Color');
  });

  it('places the card preview beside the pointer, and to its left where the right has no room, inside the window', () => {
    expect(peekPlace(100, 300, 1400, 900)).toEqual({ left: 120, top: 130 });
    const near = peekPlace(1300, 300, 1400, 900);
    expect(near.left).toBe(1300 - 20 - 244);
    expect(peekPlace(1300, 880, 1400, 900).top).toBe(900 - 340 - 8);
    expect(peekPlace(10, 5, 200, 900).left).toBeGreaterThanOrEqual(8);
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

import { describe, expect, it } from 'vitest';
import type { DraftCard, ManaColor } from '@hadoku/shared';
import { draftCard } from '@hadoku/shared/draft-card.testing';

import { buildLimitedDeck, landColours, LIMITED_DECK_SIZE, type LimitedBuild } from './deckbuild.ts';

let next = 0;
/** An unranked card of `colour` at `mv` (one coloured pip, the rest generic). */
function card(colour: ManaColor | null, mv = 2, over: Partial<DraftCard> = {}): DraftCard {
  next += 1;
  const id = `c${String(next).padStart(4, '0')}`;
  const generic = colour === null ? mv : mv - 1;
  const manaCost = [...(generic > 0 ? [String(generic)] : []), ...(colour === null ? [] : [colour])];
  return draftCard({ cardId: id, name: `Test card ${id}`, manaCost, manaValue: mv, colors: colour === null ? [] : [colour], typeLine: 'Creature — Bear', collectorNumber: String(next), ...over });
}

const spell = (colour: ManaColor | null, mv = 2, over: Partial<DraftCard> = {}): DraftCard => card(colour, mv, { typeLine: 'Instant', ...over });
const land = (name: string, oracleText: string, typeLine = 'Land'): DraftCard => card(null, 0, { name, manaCost: [], oracleText, typeLine });

/** `n` creatures of `colour` along an ordinary curve. */
function curveOf(colour: ManaColor, n: number, over: Partial<DraftCard> = {}): DraftCard[] {
  const mvs = [2, 3, 2, 4, 3, 5, 2, 1, 3, 4, 6, 2];
  return Array.from({ length: n }, (_, i) => card(colour, mvs[i % mvs.length], over));
}

const total = (b: LimitedBuild): number => b.spells.length + b.lands.length + Object.values(b.basics).reduce((a, n) => a + n, 0);
const landsOf = (b: LimitedBuild): number => b.lands.length + Object.values(b.basics).reduce((a, n) => a + n, 0);

describe('buildLimitedDeck — a whole deck out of a drafted pool', () => {
  it('builds exactly 40 in the two colours that play best, never a third without a land for it', () => {
    const pool = [...curveOf('R', 16), ...curveOf('G', 14), ...curveOf('U', 6), card(null), card(null)];
    const b = buildLimitedDeck(pool);
    expect(total(b)).toBe(LIMITED_DECK_SIZE);
    expect(b.colours).toEqual(['R', 'G']);
    expect(b.splash).toBeNull();
    expect(b.spells.every((c) => c.colors.every((x) => x === 'R' || x === 'G'))).toBe(true);
    expect(b.basics.U + b.basics.W + b.basics.B).toBe(0);
  });

  it('chooses colours by what they play, not by how much was drafted', () => {
    // Eight blue mythics beside red outplay the twenty-six commons of red and black.
    const pool = [...curveOf('R', 14), ...curveOf('B', 12), ...curveOf('U', 8, { rarity: 'mythic' })];
    expect(buildLimitedDeck(pool).colours).toEqual(['U', 'R']);
  });

  it('plays its best-ranked card, whatever its rarity', () => {
    const bolt = spell('R', 1, { name: 'Lightning Bolt', oracleText: 'Lightning Bolt deals 3 damage to any target.' });
    const b = buildLimitedDeck([...curveOf('R', 20), ...curveOf('G', 20), bolt]);
    expect(b.spells).toContain(bolt);
  });

  it('keeps a curve: of thirty equal six-drops beside two-drops, only a few make it', () => {
    const pool = [...Array.from({ length: 30 }, () => card('W', 6)), ...Array.from({ length: 12 }, () => card('W', 2)), ...Array.from({ length: 12 }, () => card('U', 3))];
    const b = buildLimitedDeck(pool);
    const top = b.spells.filter((c) => c.manaValue >= 6).length;
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThanOrEqual(5);
  });

  it('plays about two thirds creatures when the pool offers both', () => {
    const pool = [...curveOf('W', 20), ...Array.from({ length: 20 }, (_, i) => spell('W', 2 + (i % 3)))];
    const creatures = buildLimitedDeck(pool).spells.filter((c) => /Creature/.test(c.typeLine)).length;
    expect(creatures).toBeGreaterThanOrEqual(13);
    expect(creatures).toBeLessThanOrEqual(17);
  });

  it('plays 16 lands under a low curve and 18 under a high one', () => {
    const low = [...Array.from({ length: 20 }, () => card('R', 1)), ...Array.from({ length: 20 }, () => card('R', 2))];
    const high = [...Array.from({ length: 20 }, () => card('G', 4)), ...Array.from({ length: 20 }, () => card('G', 5))];
    expect(landsOf(buildLimitedDeck(low))).toBe(16);
    expect(landsOf(buildLimitedDeck(high))).toBe(18);
    expect(landsOf(buildLimitedDeck([...curveOf('W', 20), ...curveOf('U', 20)]))).toBe(17);
  });

  it('plays a drafted land that makes its colours, not one that makes neither, and counts it among the lands', () => {
    const dual = land('Test Coastal Ruin', '{T}: Add {W} or {U}.');
    const offColour = land('Test Lava Pit', '{T}: Add {R} or {B}.');
    const b = buildLimitedDeck([...curveOf('W', 16), ...curveOf('U', 16), dual, offColour]);
    expect(b.lands).toEqual([dual]);
    expect(total(b)).toBe(LIMITED_DECK_SIZE);
  });

  it('splits basics by the coloured symbols the spells ask for', () => {
    const pool = [...curveOf('B', 18), ...curveOf('G', 6)];
    const b = buildLimitedDeck(pool);
    expect(b.basics.B).toBeGreaterThan(b.basics.G);
    expect(b.basics.G).toBeGreaterThan(0);
  });

  it('splashes a single-pip bomb with a land that makes its colour, and gives it three sources', () => {
    const bomb = spell('R', 1, { name: 'Lightning Bolt', oracleText: 'Lightning Bolt deals 3 damage to any target.' });
    const fixer = land('Test Mountain Ruin', '{T}: Add {W} or {R}.');
    const base = [...curveOf('W', 14), ...curveOf('U', 14)];
    const b = buildLimitedDeck([...base, bomb, fixer]);
    expect(b.splash).toBe('R');
    expect(b.spells).toContain(bomb);
    expect(b.basics.R + b.lands.filter((l) => landColours(l).has('R')).length).toBeGreaterThanOrEqual(3);
    expect(total(b)).toBe(LIMITED_DECK_SIZE);

    const unfixed = buildLimitedDeck([...base, bomb]);
    expect(unfixed.splash).toBeNull();
    expect(unfixed.spells).not.toContain(bomb);
  });

  it('never splashes a card that asks for the splash colour twice', () => {
    const heavy = card('R', 3, { name: 'Lightning Bolt', manaCost: ['1', 'R', 'R'] });
    const fixer = land('Test Mountain Ruin', '{T}: Add {W} or {R}.');
    const b = buildLimitedDeck([...curveOf('W', 14), ...curveOf('U', 14), heavy, fixer]);
    expect(b.spells).not.toContain(heavy);
  });

  it('casts a hybrid card with either of its colours', () => {
    const hybrid = card('W', 2, { name: 'Test Hybrid', manaCost: ['1', 'W/B'], colors: ['W', 'B'], rarity: 'mythic' });
    const b = buildLimitedDeck([...curveOf('W', 14), ...curveOf('U', 14), hybrid]);
    expect(b.colours).toEqual(['W', 'U']);
    expect(b.spells).toContain(hybrid);
  });

  it('leaves a refused card out, and a drafted basic to the counters', () => {
    const pool = [...curveOf('W', 14), ...curveOf('U', 14)];
    const plains = land('Plains', '({T}: Add {W}.)', 'Basic Land — Plains');
    const banned = pool[0]!;
    const b = buildLimitedDeck([...pool, plains], { refuse: (c) => c === banned });
    expect(b.spells).not.toContain(banned);
    expect(b.lands).not.toContain(plains);
  });

  it('fills a thin pool with basics, and builds to a room-sized deck', () => {
    const thin = Array.from({ length: 5 }, () => card('W'));
    const b = buildLimitedDeck(thin);
    expect(b.spells).toHaveLength(5);
    expect(b.basics.W).toBe(35);
    expect(total(buildLimitedDeck([...curveOf('W', 30), ...curveOf('U', 30)], { size: 60 }))).toBe(60);
  });

  it('between pairs that play alike, takes the deeper one', () => {
    const pool = [...curveOf('R', 16), ...curveOf('G', 14), ...curveOf('U', 10)];
    expect(buildLimitedDeck(pool).colours).toEqual(['R', 'G']);
  });

  it('builds the same deck every time', () => {
    const pool = [...curveOf('R', 16), ...curveOf('G', 14), ...curveOf('U', 10)];
    expect(buildLimitedDeck(pool)).toEqual(buildLimitedDeck([...pool].reverse()));
  });
});

describe('landColours — what a drafted land makes', () => {
  it('reads its mana abilities, its land types, its fetch and any colour', () => {
    expect([...landColours(land('A', '{T}: Add {G} or {U}.'))].sort()).toEqual(['G', 'U']);
    expect([...landColours(land('B', '({T}: Add {R} or {W}.)', 'Land — Mountain Plains'))].sort()).toEqual(['R', 'W']);
    expect(landColours(land('C', '{T}: Add one mana of any color.')).size).toBe(5);
    expect(landColours(land('D', '{T}, Sacrifice: Search your library for a basic land card.')).size).toBe(5);
    expect([...landColours(land('E', 'Pay 1 life, Sacrifice: Search your library for a Swamp or Forest card.'))].sort()).toEqual(['B', 'G']);
    expect(landColours(land('F', '{T}: Add {C}.')).size).toBe(0);
  });
});

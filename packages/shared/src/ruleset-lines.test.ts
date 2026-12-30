import { describe, expect, it } from 'vitest';

import { DEFAULT_RULESET, type DraftFormat, type Ruleset } from './ruleset.ts';

import { rulesetLines } from './ruleset-lines.ts';

const BURN = [
  { kind: 'pick', n: 1 },
  { kind: 'burn', n: 1 },
  { kind: 'pass' },
  { kind: 'pick', n: 2 },
  { kind: 'burn', n: 2 },
  { kind: 'pass' },
  { kind: 'pick', n: 1 },
  { kind: 'burn-random', n: 1 },
] as const;

/** Bolt Cube (DanChan edition) as Cube Cobra's formats map (`mapCubeCobraFormats`), with its primer's life and deck size. */
const BOLT: Ruleset = {
  deck: { minMain: 25 },
  game: { startingLife: 3 },
  draft: {
    formats: [
      { title: 'Bolt Cube: 4-8 Player Draft', seats: [4, 8], packs: [10, 11, 11].map((size) => ({ size, steps: null })) },
      { title: 'Bolt Cube: 2-Player Draft', seats: [2, 2], packs: Array.from({ length: 8 }, () => ({ size: 8, steps: [...BURN] })) },
    ] as DraftFormat[],
    choice: null,
  },
};

describe('rulesetLines', () => {
  it('says nothing for no ruleset, or one that changes nothing', () => {
    expect(rulesetLines(null)).toEqual([]);
    expect(rulesetLines(undefined)).toEqual([]);
    expect(rulesetLines(DEFAULT_RULESET)).toEqual([]);
  });

  it("reads Bolt Cube's life, deck size and both drafts", () => {
    expect(rulesetLines(BOLT)).toEqual([
      'Starting life 3',
      'Decks of at least 25 cards',
      'Bolt Cube: 4-8 Player Draft, 4–8 players: 3 packs of 10, 11, 11; pick 1 and pass',
      'Bolt Cube: 2-Player Draft, 2 players: 8 packs of 8; pick 1, burn 1, pass, pick 2, burn 2, pass, pick 1, burn 1 at random',
    ]);
  });

  it('names the chosen format alone, when the cube always drafts one', () => {
    expect(rulesetLines({ ...BOLT, draft: { ...BOLT.draft, choice: 1 } }).slice(2)).toEqual([
      'Always drafts Bolt Cube: 2-Player Draft, 2 players: 8 packs of 8; pick 1, burn 1, pass, pick 2, burn 2, pass, pick 1, burn 1 at random',
    ]);
  });

  it('reads the deck rules: an exact size, singleton, short lists by name and long ones by count, points', () => {
    const many = Array.from({ length: 9 }, (_, i) => `Card ${i}`);
    expect(
      rulesetLines({
        deck: { minMain: 100, maxMain: 100, maxCopies: 1, maxSideboard: 0, command: 'commander', banned: ['Black Lotus'], restricted: many, points: { 'Sol Ring': 3 }, maxPoints: 7 },
        game: {},
        draft: { formats: [], choice: null },
      }),
    ).toEqual(['Commander decks', 'Every deck needs a commander', 'Decks of exactly 100 cards', 'No sideboard', 'Singleton', 'Banned: Black Lotus', 'Restricted: 9 cards', 'Points: 1 card, at most 7 a deck']);
  });

  it('says nothing of decks with no commander, which sit by default, and says so of a ruleset that seats none', () => {
    expect(rulesetLines({ deck: { command: 'commander', plainDecks: true }, game: {}, draft: { formats: [], choice: null } })).toEqual(['Commander decks']);
    expect(rulesetLines({ deck: { command: 'oathbreaker', plainDecks: true }, game: {}, draft: { formats: [], choice: null } })).toEqual(['Oathbreaker decks']);
    expect(rulesetLines({ deck: { command: 'oathbreaker' }, game: {}, draft: { formats: [], choice: null } })).toEqual(['Oathbreaker decks', 'Every deck needs an oathbreaker']);
  });

  it('names the shared commander under Commander', () => {
    expect(rulesetLines({ deck: { command: 'commander', commander: 'Ezuri, Renegade Leader' }, game: {}, draft: { formats: [], choice: null } })).toEqual(['Commander decks', 'Shared commander: Ezuri, Renegade Leader']);
  });

  it('names the shared commander with no command zone', () => {
    expect(rulesetLines({ deck: {}, game: { sharedCommander: 'Smokestack' }, draft: { formats: [], choice: null } })).toEqual(['Shared commander: Smokestack']);
  });
});

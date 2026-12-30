import { describe, expect, it } from 'vitest';

import { DEFAULT_RULESET, mapCubeCobraFormats, RulesetSchema, seatDeckRule, seatedDecks, type Ruleset } from './ruleset.ts';

const slots = (n: number, filter = ''): { filter: string }[] => Array.from({ length: n }, () => ({ filter }));

describe('RulesetSchema', () => {
  it('accepts the default ruleset, which carries no custom rule', () => {
    expect(RulesetSchema.parse(DEFAULT_RULESET)).toEqual({ deck: {}, game: {}, draft: { formats: [], choice: null } });
  });

  it('accepts a full ruleset, with null as an explicit "no limit"', () => {
    const full: Ruleset = {
      deck: { minMain: 100, maxMain: null, maxSideboard: 0, maxCopies: 1, banned: ['Card A'], restricted: [], points: { 'Card B': 3 }, maxPoints: 10 },
      game: { startingLife: 3 },
      draft: { formats: [{ title: 'Two seats', seats: [2, 2], packs: [{ size: 8, steps: [{ kind: 'pick', n: 1 }, { kind: 'burn', n: 1 }, { kind: 'pass' }] }] }], choice: 0 },
    };
    expect(RulesetSchema.parse(full)).toEqual(full);
  });

  it.each([
    ['an unknown deck field', { ...DEFAULT_RULESET, deck: { copies: 1 } }],
    ['a minimum of 0', { ...DEFAULT_RULESET, deck: { minMain: 0 } }],
    ['a fractional life', { ...DEFAULT_RULESET, game: { startingLife: 2.5 } }],
    ['a life of 1000', { ...DEFAULT_RULESET, game: { startingLife: 1000 } }],
    ['a card worth 0 points', { ...DEFAULT_RULESET, deck: { points: { 'Card B': 0 } } }],
    ['a choice past the formats', { ...DEFAULT_RULESET, draft: { formats: [], choice: 0 } }],
    ['seats [3, 2]', { ...DEFAULT_RULESET, draft: { formats: [{ title: 't', seats: [3, 2], packs: [{ size: 8, steps: null }] }], choice: null } }],
    ['a pass with a count', { ...DEFAULT_RULESET, draft: { formats: [{ title: 't', seats: [2, 2], packs: [{ size: 8, steps: [{ kind: 'pass', n: 1 }] }] }], choice: null } }],
    ['a format with no packs', { ...DEFAULT_RULESET, draft: { formats: [{ title: 't', seats: [2, 2], packs: [] }], choice: null } }],
    ['a missing part', { deck: {}, game: {} }],
    ["a table's commander over two lines", { ...DEFAULT_RULESET, game: { sharedCommander: 'Smokestack\n[Main]' } }],
    ["a table's commander beside the deck's own command zone", { ...DEFAULT_RULESET, deck: { command: 'commander' }, game: { sharedCommander: 'Smokestack' } }],
    ['decks with no command zone beside no command zone format', { ...DEFAULT_RULESET, deck: { plainDecks: true } }],
    ["every deck's commander with no command zone", { ...DEFAULT_RULESET, deck: { commander: 'Ezuri, Renegade Leader' } }],
    ["every deck's commander under Oathbreaker", { ...DEFAULT_RULESET, deck: { command: 'oathbreaker', commander: 'Ezuri, Renegade Leader' } }],
    ["every deck's commander beside decks with none", { ...DEFAULT_RULESET, deck: { command: 'commander', plainDecks: true, commander: 'Ezuri, Renegade Leader' } }],
    ["every deck's commander over two lines", { ...DEFAULT_RULESET, deck: { command: 'commander', commander: 'Ezuri\n[Main]' } }],
  ])('refuses %s', (_, ruleset) => {
    expect(RulesetSchema.safeParse(ruleset).success).toBe(false);
  });

  it("accepts the table's commander, and says which field a deck's own command zone clashes with", () => {
    const shared = { ...DEFAULT_RULESET, game: { startingLife: 20, sharedCommander: 'Smokestack' } };
    expect(RulesetSchema.parse(shared)).toEqual(shared);
    const clash = RulesetSchema.safeParse({ ...shared, deck: { command: 'oathbreaker' } });
    expect(clash.success ? [] : clash.error.issues.map((i) => i.path)).toEqual([['game', 'sharedCommander']]);
  });

  it("accepts every deck's commander under a Commander command zone, with the rest of its rules", () => {
    const given = { ...DEFAULT_RULESET, deck: { command: 'commander', commander: 'Ezuri, Renegade Leader', minMain: 100, maxCopies: 1 } };
    expect(RulesetSchema.parse(given)).toEqual(given);
  });

  it('seats decks with no command zone beside a command zone format', () => {
    const mixed = { ...DEFAULT_RULESET, deck: { command: 'commander', plainDecks: true } };
    expect(RulesetSchema.parse(mixed)).toEqual(mixed);
  });

  it('refuses a points table of more than 2000 cards', () => {
    const points = Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`Card ${i}`, 1]));
    expect(RulesetSchema.safeParse({ ...DEFAULT_RULESET, deck: { points } }).success).toBe(false);
  });
});

describe('mapCubeCobraFormats', () => {
  it('maps trash to burn, trashrandom to burn-random and a pass to pass, a pack to its slot count', () => {
    const { formats, skipped } = mapCubeCobraFormats([
      { title: 'Large table: 4-8 Player Draft', defaultSeats: 8, multiples: false, markdown: 'ours', packs: [{ slots: slots(10), steps: null }, { slots: slots(11), steps: null }] },
      {
        title: 'Two of us',
        defaultSeats: 2,
        packs: [
          {
            slots: slots(8),
            steps: [
              { action: 'pick', amount: 1 },
              { action: 'trash', amount: 1 },
              { action: 'pass', amount: null },
              { action: 'pick', amount: 2 },
              { action: 'trashrandom', amount: 1 },
            ],
          },
        ],
      },
    ]);
    expect(skipped).toEqual([]);
    expect(formats).toEqual([
      { title: 'Large table: 4-8 Player Draft', seats: [4, 8], packs: [{ size: 10, steps: null }, { size: 11, steps: null }] },
      {
        title: 'Two of us',
        seats: [2, 2],
        packs: [{ size: 8, steps: [{ kind: 'pick', n: 1 }, { kind: 'burn', n: 1 }, { kind: 'pass' }, { kind: 'pick', n: 2 }, { kind: 'burn-random', n: 1 }] }],
      },
    ]);
    expect(RulesetSchema.safeParse({ ...DEFAULT_RULESET, draft: { formats, choice: null } }).success).toBe(true);
  });

  it('skips, with its reason, a format with a seeded slot, an unknown step or a count out of range — never guesses', () => {
    const { formats, skipped } = mapCubeCobraFormats([
      { title: 'Seeded', defaultSeats: 8, packs: [{ slots: [...slots(9), { filter: 'name:"Some Card"' }], steps: null }] },
      { title: 'Odd step', defaultSeats: 2, packs: [{ slots: slots(8), steps: [{ action: 'pickrandom', amount: 1 }] }] },
      { title: 'Huge', defaultSeats: 2, packs: [{ slots: slots(40), steps: null }] },
      { title: 'No seats', packs: [{ slots: slots(8), steps: null }] },
      'nonsense',
      { title: 'Fine', defaultSeats: 6, packs: [{ slots: slots(15), steps: null }] },
    ]);
    expect(formats).toEqual([{ title: 'Fine', seats: [6, 6], packs: [{ size: 15, steps: null }] }]);
    expect(skipped.map((s) => s.title)).toEqual(['Seeded', 'Odd step', 'Huge', 'No seats', 'Format 5']);
    expect(skipped[0]!.reason).toMatch(/seeds a slot/);
    expect(skipped[1]!.reason).toMatch(/pickrandom/);
  });

  it('reads no formats from a cube that has none', () => {
    expect(mapCubeCobraFormats(undefined)).toEqual({ formats: [], skipped: [] });
    expect(mapCubeCobraFormats([])).toEqual({ formats: [], skipped: [] });
  });
});

describe('seatDeckRule', () => {
  const commander: Ruleset = { ...DEFAULT_RULESET, deck: { command: 'commander', maxCopies: 1 } };
  const mixed: Ruleset = { ...DEFAULT_RULESET, deck: { command: 'commander', plainDecks: true } };
  const given: Ruleset = { ...DEFAULT_RULESET, deck: { command: 'commander', commander: 'Ezuri, Renegade Leader' } };

  it.each([
    ['no ruleset, a plain deck', null, false, 'ruleset'],
    ['no ruleset, a command zone deck', null, true, null],
    ['a singleton room, a command zone deck', { ...DEFAULT_RULESET, deck: { maxCopies: 1 } }, true, null],
    ['Commander, its own deck', commander, true, 'ruleset'],
    ['Commander, a plain deck', commander, false, null],
    ['Commander with plain decks, its own deck', mixed, true, 'ruleset'],
    ['Commander with plain decks, a plain deck: the pool checks it', mixed, false, 'pool'],
    ["every deck's commander given, a deck with its own", given, true, 'ruleset'],
    ["every deck's commander given, a deck with none: the rules check it with that one", given, false, 'ruleset'],
  ] as const)('%s', (_, ruleset, commanded, rule) => {
    expect(seatDeckRule(ruleset, commanded)).toBe(rule);
  });

  it('says which decks a room seats', () => {
    expect(seatedDecks(null)).toEqual({ command: false, plain: true });
    expect(seatedDecks(commander)).toEqual({ command: true, plain: false });
    expect(seatedDecks(mixed)).toEqual({ command: true, plain: true });
    expect(seatedDecks(given), 'the players\' own decks, whatever their command zone').toEqual({ command: true, plain: false, given: true });
  });
});

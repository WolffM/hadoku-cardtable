import { describe, expect, it } from 'vitest';
import { DEFAULT_ART_INDEX, type CardRequest, type DeckEntry } from '@hadoku/carddata';

import { basicLand, deckFromDeckFile, deckIssues, deckProblems, newDeck, poolIssues, type Deck } from './deck.ts';
import {
  CONSTRUCTED_LIMITS,
  FREE_FORMAT,
  LIMITED_FORMAT,
  deckPoints,
  formatIssues,
  formatPoolFromEntries,
  isLegalIn,
  rulesetPool,
  type FormatPool,
} from './format.ts';

/*
 * Fixtures are built by hand, in `src/`, on purpose. The 183 MB card corpus at
 * `$CARDTABLE_SCRYFALL_DIR/cards.jsonl` lives outside the repo and is absent in CI, so a
 * test that needs it is a test that does not run — `resolve.test.ts:16` says
 * the same thing. Nothing below touches the filesystem: a `FormatPool` is a set
 * of names and a deck is a list of card references.
 */

function card(name: string, set: string | null = 'ISD'): CardRequest {
  return {
    name,
    set,
    artIndex: DEFAULT_ART_INDEX,
    collectorNumber: null,
    foil: false,
    backFace: false,
    flags: null,
  };
}

function entry(count: number, name: string, set?: string | null): DeckEntry {
  return { count, card: card(name, set === undefined ? 'ISD' : set) };
}

/** Standard as it stood on 2011-09-30, in miniature. */
const SPELLS = [
  'Snapcaster Mage',
  'Delver of Secrets',
  'Mana Leak',
  'Ponder',
  'Gitaxian Probe',
  'Vapor Snag',
  'Geist of Saint Traft',
  'Restoration Angel',
];

const STANDARD_ISD: FormatPool = {
  name: 'Standard (ISD)',
  legal: new Set([...SPELLS, 'Island', 'Plains', 'Seachrome Coast']),
};

/** 24 spells + 36 Islands = a legal 60, with room for the copy limit to bite. */
function legalDeck(overrides: Partial<Deck> = {}): Deck {
  return {
    name: 'Delver',
    main: [
      entry(4, 'Snapcaster Mage'),
      entry(4, 'Delver of Secrets'),
      entry(4, 'Mana Leak'),
      entry(4, 'Ponder'),
      entry(4, 'Gitaxian Probe'),
      entry(4, 'Vapor Snag'),
    ],
    sideboard: [],
    basics: [{ count: 36, card: basicLand('Island') }],
    ...overrides,
  };
}

describe('a legal deck raises nothing', () => {
  it('passes a 60-card deck built from the pool', () => {
    expect(formatIssues(legalDeck(), STANDARD_ISD)).toEqual([]);
    expect(isLegalIn(legalDeck(), STANDARD_ISD)).toBe(true);
  });

  it('uses Forge Constructed numbers when the format states none', () => {
    expect(CONSTRUCTED_LIMITS).toEqual({
      minMainDeckSize: 60,
      maxSideboardSize: 15,
      maxCopies: 4,
    });
    // 59 cards: one short of Forge's floor, and the floor is where it comes from.
    const short = legalDeck({ basics: [{ count: 35, card: basicLand('Island') }] });
    expect(formatIssues(short, STANDARD_ISD).map((i) => [i.kind, i.count, i.limit])).toEqual([
      ['under-minimum-size', 59, 60],
    ]);
  });

  it('allows an empty sideboard however tight the range, as Forge does', () => {
    const tight: FormatPool = { ...STANDARD_ISD, maxSideboardSize: 0 };
    expect(formatIssues(legalDeck(), tight)).toEqual([]);
  });
});

describe('it says WHICH card and WHY, not just no', () => {
  it('names a card that is not in the pool, and how many are played', () => {
    const deck = legalDeck({
      main: [...legalDeck().main.slice(1), entry(4, 'Force of Will', 'ALL')],
    });
    const issues = formatIssues(deck, STANDARD_ISD);
    expect(issues).toHaveLength(1);
    expect(issues[0].kind).toBe('not-in-pool');
    expect(issues[0].cardName).toBe('Force of Will');
    expect(issues[0].count).toBe(4);
    expect(issues[0].card?.set).toBe('ALL');
    expect(issues[0].message).toBe('plays 4x Force of Will, which is not in Standard (ISD)');
  });

  it('reports every offending card, where Forge stops at the first', () => {
    const deck = legalDeck({
      main: [
        entry(4, 'Force of Will', 'ALL'),
        entry(4, 'Brainstorm', 'ICE'),
        entry(4, 'Mana Leak'),
        entry(4, 'Ponder'),
        entry(4, 'Gitaxian Probe'),
        entry(4, 'Vapor Snag'),
      ],
    });
    const issues = formatIssues(deck, STANDARD_ISD);
    expect(issues.map((i) => i.cardName)).toEqual(['Force of Will', 'Brainstorm']);
    expect(issues.every((i) => i.kind === 'not-in-pool')).toBe(true);
  });

  it('catches the copy limit across maindeck AND sideboard, as Forge does', () => {
    // 3 main + 2 side = 5 Ponder. Neither pile alone breaks the limit.
    const deck = legalDeck({
      main: [
        entry(4, 'Snapcaster Mage'),
        entry(4, 'Delver of Secrets'),
        entry(4, 'Mana Leak'),
        entry(3, 'Ponder'),
        entry(4, 'Gitaxian Probe'),
        entry(4, 'Vapor Snag'),
        entry(1, 'Geist of Saint Traft'),
      ],
      sideboard: [entry(2, 'Ponder')],
    });
    const issues = formatIssues(deck, STANDARD_ISD);
    expect(issues.map((i) => i.message)).toEqual([
      'plays 5x Ponder, but Standard (ISD) allows 4',
    ]);
    expect(issues[0]).toMatchObject({ kind: 'over-the-copy-limit', count: 5, limit: 4 });
  });

  it('counts printings of one card as one card', () => {
    const deck = legalDeck({
      main: [
        entry(3, 'Ponder', 'LRW'),
        entry(3, 'Ponder', 'M12'),
        entry(4, 'Mana Leak'),
        entry(4, 'Gitaxian Probe'),
        entry(4, 'Vapor Snag'),
        entry(4, 'Snapcaster Mage'),
      ],
      basics: [{ count: 38, card: basicLand('Island') }],
    });
    const issues = formatIssues(deck, STANDARD_ISD);
    expect(issues.map((i) => [i.kind, i.cardName, i.count])).toEqual([
      ['over-the-copy-limit', 'Ponder', 6],
    ]);
  });

  it('flags a banned card at any count, and does not also call it out of pool', () => {
    const format: FormatPool = { ...STANDARD_ISD, banned: new Set(['Ponder']) };
    const issues = formatIssues(legalDeck(), format);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'banned', cardName: 'Ponder', count: 4, limit: 0 });
    expect(issues[0].message).toBe('plays 4x Ponder, which Standard (ISD) bans');
  });

  it('restricts to one copy, and passes at one', () => {
    const format: FormatPool = { ...STANDARD_ISD, restricted: new Set(['Ponder']) };
    expect(formatIssues(legalDeck(), format).map((i) => i.message)).toEqual([
      'plays 4x Ponder, but Standard (ISD) restricts it to 1',
    ]);

    const one = legalDeck({
      main: [...legalDeck().main.slice(0, 3), entry(1, 'Ponder'), entry(4, 'Gitaxian Probe')],
      basics: [{ count: 43, card: basicLand('Island') }],
    });
    expect(formatIssues(one, format)).toEqual([]);
  });

  it('flags an oversized sideboard with the number and the limit', () => {
    const deck = legalDeck({ sideboard: [entry(4, 'Mana Leak'), entry(12, 'Vapor Snag')] });
    const issues = formatIssues(deck, STANDARD_ISD);
    expect(issues.map((i) => [i.kind, i.count, i.limit])).toEqual([
      ['sideboard-out-of-range', 16, 15],
      // 4 main + 4 side Mana Leak, and 4 + 12 Vapor Snag.
      ['over-the-copy-limit', 8, 4],
      ['over-the-copy-limit', 16, 4],
    ]);
  });

  it('raises both faults for a card that is unknown AND over the limit', () => {
    const deck = legalDeck({
      main: [
        entry(5, 'Force of Will', 'ALL'),
        entry(4, 'Mana Leak'),
        entry(4, 'Ponder'),
        entry(4, 'Gitaxian Probe'),
        entry(4, 'Vapor Snag'),
      ],
      basics: [{ count: 39, card: basicLand('Island') }],
    });
    expect(formatIssues(deck, STANDARD_ISD).map((i) => i.kind)).toEqual([
      'not-in-pool',
      'over-the-copy-limit',
    ]);
  });
});

describe("a card's own copy number, from Forge's scripts (`deck-rules.generated.ts`)", () => {
  it('lets basic lands past the copy limit', () => {
    // 36 Islands is nine times the limit and is not an issue.
    expect(formatIssues(legalDeck(), STANDARD_ISD)).toEqual([]);
  });

  it('lets "any number of cards named" past it, and every basic land by type: snow basics and Wastes too', () => {
    const format: FormatPool = { name: 'Standard (ISD)', legal: new Set([...STANDARD_ISD.legal, 'Relentless Rats', 'Wastes', 'Snow-Covered Island']) };
    const deck = legalDeck({ main: [entry(24, 'Relentless Rats'), entry(10, 'Wastes'), entry(10, 'Snow-Covered Island')] });
    expect(formatIssues(deck, format)).toEqual([]);
  });

  it('lets them past a singleton format, which caps every other card at 1', () => {
    const singleton: FormatPool = { name: 'Singleton', legal: new Set(['Relentless Rats', 'Shadowborn Apostle', 'Lightning Bolt']), minMainDeckSize: 0, maxCopies: 1 };
    const deck = legalDeck({ main: [entry(30, 'Relentless Rats'), entry(20, 'Shadowborn Apostle'), entry(2, 'Lightning Bolt')], basics: [] });
    expect(formatIssues(deck, singleton).map((i) => i.message)).toEqual(['plays 2x Lightning Bolt, but Singleton allows 1']);
  });

  it('honours a per-card limit against the MAINDECK only, as Forge does', () => {
    // DeckFormat.java:464-467 checks `deck.getMain().countByName` for a
    // DeckLimit card, so 7 main + 4 side is legal where 8 main is not.
    const format: FormatPool = { name: 'Standard (ISD)', legal: new Set([...STANDARD_ISD.legal, 'Seven Dwarves']) };
    const spread = legalDeck({
      main: [entry(7, 'Seven Dwarves'), entry(4, 'Mana Leak'), entry(4, 'Ponder')],
      sideboard: [entry(4, 'Seven Dwarves')],
      basics: [{ count: 45, card: basicLand('Island') }],
    });
    expect(formatIssues(spread, format)).toEqual([]);

    const stacked = legalDeck({
      main: [entry(8, 'Seven Dwarves'), entry(4, 'Mana Leak'), entry(4, 'Ponder')],
      basics: [{ count: 44, card: basicLand('Island') }],
    });
    expect(formatIssues(stacked, format).map((i) => i.message)).toEqual([
      'maindeck plays 8x Seven Dwarves, but Standard (ISD) allows 7',
    ]);
  });

  it('treats basics as legal by default and as ordinary cards when told not to', () => {
    const noBasics: FormatPool = { name: 'No Basics', legal: STANDARD_ISD.legal };
    expect(formatIssues(legalDeck(), noBasics)).toEqual([]);

    const strict: FormatPool = {
      name: 'No Basics',
      legal: new Set(SPELLS),
      basicsAlwaysLegal: false,
    };
    expect(formatIssues(legalDeck(), strict).map((i) => [i.kind, i.cardName])).toEqual([
      ['not-in-pool', 'Island'],
    ]);
  });
});

describe('a pool is just a set of names, however you got it', () => {
  it('builds one from card entries and ignores their counts', () => {
    const pool = formatPoolFromEntries('Cube', [entry(1, 'Ponder'), entry(9, 'Mana Leak')], {
      maxCopies: 1,
    });
    expect([...pool.legal].sort()).toEqual(['Mana Leak', 'Ponder']);
    expect(pool.maxCopies).toBe(1);
    expect(pool.name).toBe('Cube');
  });

  it('reads a deck out of a parsed .dck and validates it', () => {
    const file = {
      name: 'Two Spells',
      metadata: new Map([['name', 'Two Spells']]),
      sections: new Map<string, readonly DeckEntry[]>([
        ['main', [entry(4, 'Ponder'), entry(1, 'Force of Will', 'ALL')]],
        ['sideboard', [entry(1, 'Ponder')]],
      ]),
    };
    const deck = deckFromDeckFile(file);
    expect(deck.name).toBe('Two Spells');
    expect(deck.basics).toEqual([]);
    expect(formatIssues(deck, STANDARD_ISD).map((i) => i.kind)).toEqual([
      'under-minimum-size',
      'over-the-copy-limit',
      'not-in-pool',
    ]);
  });
});

describe('the drafted-pool issues keep their string face', () => {
  it('deckProblems is exactly deckIssues mapped to messages', () => {
    const pool = [entry(1, 'Ponder'), entry(1, 'Mana Leak')];
    const deck: Deck = {
      ...newDeck('Draft', pool),
      main: [entry(3, 'Ponder')],
      sideboard: [],
      basics: [{ count: 1, card: card('Snapcaster Mage') }],
    };
    const issues = deckIssues(deck, pool);
    expect(deckProblems(deck, pool)).toEqual(issues.map((i) => i.message));
    expect(deckProblems(deck, pool)).toEqual([
      'maindeck has 4 cards, needs at least 40',
      'Snapcaster Mage is in the basics pile but is not a basic land',
      'plays 3x Ponder but drafted 1',
    ]);
    expect(issues.map((i) => i.kind)).toEqual([
      'under-minimum-size',
      'not-a-basic-land',
      'more-copies-than-drafted',
    ]);
  });
});

describe('points and a ruleset laid over a format', () => {
  /** A Canadian Highlander-shaped ruleset, in miniature. */
  const CHL = {
    minMain: 100,
    maxCopies: 1,
    points: { 'Black Lotus': 7, 'Sol Ring': 3, 'Tamiyo, Inquisitive Student': 1 },
    maxPoints: 10,
    banned: ['Shahrazad'],
  };

  /** 100 cards: `pointed` plus singleton fillers and Islands. */
  function highlander(pointed: readonly DeckEntry[], side: readonly DeckEntry[] = []): Deck {
    const spells = pointed.reduce((n, e) => n + e.count, 0);
    const fillers = Array.from({ length: 40 }, (_, i) => entry(1, `Filler ${i}`));
    return {
      name: 'CHL',
      main: [...pointed, ...fillers],
      sideboard: [...side],
      basics: [{ count: 60 - spells, card: basicLand('Island') }],
    };
  }

  it('accepts 10 points and refuses 11 as one over-points issue, with the numbers', () => {
    const rules = rulesetPool(FREE_FORMAT, CHL);
    const ten = highlander([entry(1, 'Black Lotus'), entry(1, 'Sol Ring')]);
    expect(formatIssues(ten, rules)).toEqual([]);
    const eleven = highlander([entry(1, 'Black Lotus'), entry(1, 'Sol Ring'), entry(1, 'Tamiyo, Inquisitive Student // Tamiyo, Seasoned Scholar')]);
    expect(formatIssues(eleven, rules)).toEqual([
      { kind: 'over-points', message: '11 points, the limit is 10', card: null, cardName: null, count: 11, limit: 10 },
    ]);
  });

  it('counts the sideboard and every copy, as Forge does', () => {
    const points = new Map([['Sol Ring', 3]]);
    const deck = highlander([entry(1, 'Sol Ring')], [entry(2, 'Sol Ring')]);
    expect(deckPoints(deck, points)).toBe(9);
  });

  it('has no cap without maxPoints, and no total without points', () => {
    const deck = highlander([entry(1, 'Black Lotus'), entry(1, 'Sol Ring'), entry(1, 'Tamiyo, Inquisitive Student')]);
    expect(formatIssues(deck, rulesetPool(FREE_FORMAT, { ...CHL, maxPoints: null }))).toEqual([]);
    expect(formatIssues(deck, rulesetPool(FREE_FORMAT, { maxPoints: 0 }))).toEqual([]);
  });

  it('applies each stated field and keeps the format\'s own for the rest', () => {
    const rules = rulesetPool(STANDARD_ISD, { maxCopies: 1, banned: ['Ponder'] });
    expect(rules.legal).toBe(STANDARD_ISD.legal);
    expect(rules.minMainDeckSize).toBeUndefined();
    expect(formatIssues(legalDeck(), rules).map((i) => [i.kind, i.cardName])).toEqual([
      ['over-the-copy-limit', 'Snapcaster Mage'],
      ['over-the-copy-limit', 'Delver of Secrets'],
      ['over-the-copy-limit', 'Mana Leak'],
      ['banned', 'Ponder'],
      ['over-the-copy-limit', 'Ponder'],
      ['over-the-copy-limit', 'Gitaxian Probe'],
      ['over-the-copy-limit', 'Vapor Snag'],
    ]);
    expect(rulesetPool(STANDARD_ISD, null)).toBe(STANDARD_ISD);
    expect(rulesetPool(STANDARD_ISD, {})).toEqual(STANDARD_ISD);
  });

  it('enforces singleton, the floor and bans on Free pick, which alone has none', () => {
    const deck = highlander([entry(2, 'Sol Ring'), entry(1, 'Shahrazad')]);
    expect(formatIssues(deck, FREE_FORMAT)).toEqual([]);
    const short: Deck = { ...deck, basics: [{ count: 10, card: basicLand('Island') }] };
    expect(formatIssues(short, rulesetPool(FREE_FORMAT, CHL)).map((i) => [i.kind, i.cardName, i.count, i.limit])).toEqual([
      ['under-minimum-size', null, 53, 100],
      ['over-the-copy-limit', 'Sol Ring', 2, 1],
      ['banned', 'Shahrazad', 1, 0],
    ]);
  });

  it('lays a draft room\'s rules over Limited: a 25-card floor, and no pool accounting of its own', () => {
    const pool = [entry(1, 'Ponder'), entry(1, 'Mana Leak')];
    const deck: Deck = { ...newDeck('Draft', pool), main: [...pool], sideboard: [], basics: [{ count: 23, card: basicLand('Island') }] };
    expect(formatIssues(deck, LIMITED_FORMAT).map((i) => i.message)).toEqual(['maindeck has 25 cards, Limited needs at least 40']);
    expect(formatIssues(deck, rulesetPool(LIMITED_FORMAT, { minMain: 25 }))).toEqual([]);
    expect(poolIssues(deck, pool)).toEqual([]);
    expect(poolIssues({ ...deck, main: [entry(2, 'Ponder')] }, pool).map((i) => i.message)).toEqual(['plays 2x Ponder but drafted 1']);
  });
});

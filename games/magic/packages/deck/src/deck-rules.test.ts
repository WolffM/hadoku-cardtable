/*
 * Every way a card bends how a deck is built, through the one table and the one evaluator
 * (`deck-rules.ts`), over real cards as the catalog has them (`command.fixture.json`). Each rule is
 * shown letting a card in and keeping one out, through the same checks a room's gate and the deck
 * builder run: `formatIssues`, `commandIssues` and the builder's search filter.
 *
 * The first block regenerates the table in memory from a Forge checkout — the repo's own `forge/`,
 * or `$CARDTABLE_FORGE_RES` where a worktree names its pinned tree that way — and fails on any
 * difference, so a pin bump that changes a card's deck rules fails here until the table is
 * regenerated. Without a checkout it is skipped, and its title says so.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ART_INDEX, type DeckEntry } from '@hadoku/carddata/dck';
import { COMMANDER } from '@hadoku/carddata/casual-formats';

import { commandZoneFilter, passesFilter } from './card-order.ts';
import { commandIssues, type CommandCard } from './command.ts';
import type { Deck } from './deck.ts';
import { copyLimit, deckRulesOf, maxDeckSize } from './deck-rules.ts';
import { FORGE_DECK_RULES } from './deck-rules.generated.ts';
import { formatIssues, FREE_FORMAT, rulesetPool } from './format.ts';
import { DEFAULT_RES_DIR, deckRulesText, hasCardScripts } from './cli/gen-deck-rules.ts';
import cardsData from './command.fixture.json' with { type: 'json' };

const CARDS = cardsData as Record<string, CommandCard>;
const facts = (name: string): CommandCard | undefined => CARDS[name.toLowerCase()];
const card = (name: string): CommandCard => {
  const found = facts(name);
  if (found === undefined) throw new Error(`no fixture card ${name}`);
  return found;
};
const entry = (name: string, count = 1): DeckEntry => ({ count, card: { name, set: null, artIndex: DEFAULT_ART_INDEX, collectorNumber: null, foil: false, backFace: false, flags: null } });
const deckOf = (command: string[], main: DeckEntry[]): Deck => ({ name: 'T', main, sideboard: [], basics: [], command: command.map((n) => entry(n)) });
const fillers = (n: number): DeckEntry[] => Array.from({ length: n }, (_, i) => entry(`Filler ${i}`));
const COMMANDER_POOL = rulesetPool(FREE_FORMAT, COMMANDER.deck);
const outside = (command: string[], main: string[]): string[] =>
  commandIssues(deckOf(command, main.map((n) => entry(n))), 'commander', facts)
    .filter((i) => i.kind === 'outside-identity')
    .map((i) => i.cardName!);

const envRes = process.env.CARDTABLE_FORGE_RES;
const resDir = [DEFAULT_RES_DIR, ...(envRes === undefined || envRes === '' ? [] : [envRes])].find(hasCardScripts);

describe.skipIf(resDir === undefined)('the generated table against Forge (skipped: no initialised forge/ and no CARDTABLE_FORGE_RES)', () => {
  it('is exactly what the generator writes from that checkout', () => {
    const committed = readFileSync(join(import.meta.dirname, 'deck-rules.generated.ts'), 'utf8');
    expect(deckRulesText(resDir as string)).toBe(committed);
  });
});

describe('the table, as committed', () => {
  it('holds every kind of rule, keyed by the card and nothing else', () => {
    expect(deckRulesOf('Whtz, the Bibliophile').commander).toEqual([{ kind: 'size', adjustMax: 'unlimited' }]);
    expect(deckRulesOf('Relentless Rats').copies).toBeNull();
    expect(deckRulesOf('Seven Dwarves').copies).toBe(7);
    expect(deckRulesOf('Wastes').copies).toBeNull();
    expect(deckRulesOf('Lightning Bolt')).toEqual({});
    // Every row changes something: a card with no rule has no row.
    for (const [name, rules] of FORGE_DECK_RULES) expect(rules.copies !== undefined || (rules.commander?.length ?? 0) > 0, name).toBe(true);
  });
});

describe('deck size: a commander with no maximum', () => {
  it('lets Whtz lead a deck past 100, and keeps 100 as its floor', () => {
    expect(formatIssues(deckOf(['Whtz, the Bibliophile'], fillers(249)), COMMANDER_POOL)).toEqual([]);
    expect(formatIssues(deckOf(['Whtz, the Bibliophile'], fillers(59)), COMMANDER_POOL).map((i) => i.kind)).toEqual(['under-minimum-size']);
  });

  it('keeps every other commander at 100, and moves nothing outside a command zone', () => {
    expect(formatIssues(deckOf(['Tymna the Weaver'], fillers(149)), COMMANDER_POOL).map((i) => i.message)).toEqual(['maindeck has 150 cards, Free play allows at most 100']);
    expect(maxDeckSize([], 100)).toBe(100);
    expect(maxDeckSize(['Whtz, the Bibliophile'], 100)).toBeNull();
  });
});

describe("copies: a card's own number", () => {
  it('lets any number of Relentless Rats into a singleton deck, Seven Dwarves seven, and every other card one', () => {
    const deck = deckOf(['Tymna the Weaver'], [entry('Relentless Rats', 30), entry('Seven Dwarves', 8), entry('Lightning Bolt', 2), ...fillers(59)]);
    expect(formatIssues(deck, COMMANDER_POOL).map((i) => i.message)).toEqual([
      'maindeck plays 8x Seven Dwarves, but Free play allows 7',
      'plays 2x Lightning Bolt, but Free play allows 1',
    ]);
  });

  it("counts a card's own number in the maindeck and the format's across the sideboard too", () => {
    expect(copyLimit('Seven Dwarves', 4)).toEqual({ limit: 7, counts: 'main' });
    expect(copyLimit('Relentless Rats', 1)).toEqual({ limit: Number.POSITIVE_INFINITY, counts: 'total' });
    expect(copyLimit('Lightning Bolt', 4)).toEqual({ limit: 4, counts: 'total' });
  });
});

describe('colour identity: what a commander lets in from outside its colours', () => {
  it('Arvad: legendary permanents of any colour', () => {
    expect(outside(['Arvad of the Weatherlight'], ['Ragavan, Nimble Pilferer', 'Chain Lightning'])).toEqual(['Chain Lightning']);
  });

  it('Hadran: creatures of power 4 or greater', () => {
    expect(outside(['Hadran, Naya Sunseeder'], ['Serra Angel', 'Isamaru, Hound of Konda'])).toEqual(['Isamaru, Hound of Konda']);
  });

  it('Maular: creatures of mana value 7 or greater', () => {
    expect(outside(['Maular, the Next Evolution'], ['Archon of Cruelty', 'Serra Angel'])).toEqual(['Serra Angel']);
  });

  it('Daxiver: instants and sorceries', () => {
    expect(outside(['Daxiver, Izzet Electromancer'], ['Swords to Plowshares', 'Grizzly Bears'])).toEqual(['Grizzly Bears']);
  });

  it('Seluma: Angels, and a Changeling is every creature type', () => {
    expect(outside(['Seluma, Light of Aysen'], ['Changeling Outcast', 'Archon of Cruelty'])).toEqual(['Archon of Cruelty']);
  });

  it('The Everforger: Equipment, which is no creature type, so a Changeling is not one', () => {
    expect(outside(['The Everforger'], ['Embercleave', 'Changeling Outcast'])).toEqual(['Changeling Outcast']);
  });

  it('Tolabow: instants and sorceries of ONE more colour, the one the deck plays', () => {
    expect(outside(['Tolabow, Loch Rascal'], ['Lightning Bolt', 'Chain Lightning', 'Swords to Plowshares', 'Ragavan, Nimble Pilferer'])).toEqual([
      'Swords to Plowshares',
      'Ragavan, Nimble Pilferer',
    ]);
  });

  it("Faceless One: one more colour for any card, beside its partner's", () => {
    expect(outside(['Faceless One', 'Wilson, Refined Grizzly'], ['Grizzly Bears', 'Ragavan, Nimble Pilferer', 'Lightning Bolt', 'Swords to Plowshares'])).toEqual(['Swords to Plowshares']);
  });

  it('lets nothing in for a commander with no rule', () => {
    expect(outside(['Tymna the Weaver'], ['Ragavan, Nimble Pilferer', 'Serra Angel'])).toEqual(['Ragavan, Nimble Pilferer']);
  });
});

describe("the builder's search, by the same rules", () => {
  it('lists a card the deck may add: an exempt one, or one a spare extra colour covers', () => {
    const passes = (zone: string[], name: string): boolean => passesFilter({ ...card(name), manaValue: card(name).manaValue ?? 0 }, { colors: new Set(), type: null, mv: null, commandZone: commandZoneFilter(zone.map(card)) });
    expect(passes(['Arvad of the Weatherlight'], 'Ragavan, Nimble Pilferer')).toBe(true);
    expect(passes(['Arvad of the Weatherlight'], 'Chain Lightning')).toBe(false);
    expect(passes(['Tolabow, Loch Rascal'], 'Swords to Plowshares')).toBe(true);
    expect(passes(['Tolabow, Loch Rascal'], 'Ragavan, Nimble Pilferer')).toBe(false);
    expect(passes(['Tymna the Weaver'], 'Serra Angel')).toBe(true);
    expect(passes(['Tymna the Weaver'], 'Ragavan, Nimble Pilferer')).toBe(false);
  });
});

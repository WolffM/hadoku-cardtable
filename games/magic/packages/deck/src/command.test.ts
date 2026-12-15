/*
 * The command zone's rules, over real cards as the catalog has them (`command.fixture.json`, copied
 * from it, since a test never reads the host's catalog).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_ART_INDEX, type DeckEntry } from '@hadoku/carddata/dck';

import { canBeCommander, canBeOathbreaker, canPartner, colorIdentity, commandIssues, commandZoneSettled, type CommandCard } from './command.ts';
import type { Deck } from './deck.ts';
import cardsData from './command.fixture.json' with { type: 'json' };

const CARDS = cardsData as Record<string, CommandCard>;
const card = (key: string): CommandCard => {
  const found = CARDS[key];
  if (found === undefined) throw new Error(`no fixture card ${key}`);
  return found;
};
const facts = (name: string): CommandCard | undefined => Object.values(CARDS).find((c) => c.name === name);
const entry = (name: string, count = 1): DeckEntry => ({ count, card: { name, set: null, artIndex: DEFAULT_ART_INDEX, collectorNumber: null, foil: false, backFace: false, flags: null } });
const deckOf = (command: string[], main: string[]): Deck => ({ name: 'T', main: main.map((n) => entry(n)), sideboard: [], basics: [], command: command.map((n) => entry(n)) });
const kinds = (deck: Deck, kind: 'commander' | 'oathbreaker' = 'commander', bannedAsCommander?: ReadonlySet<string>): string[] =>
  commandIssues(deck, kind, facts, bannedAsCommander).map((i) => `${i.kind}${i.cardName === null ? '' : ` ${i.cardName}`}`);

describe('colour identity', () => {
  it('reads the mana cost, rules text without its reminder text, a basic land type and every face', () => {
    expect([...colorIdentity(card("atraxa, praetors' voice"))].sort()).toEqual(['B', 'G', 'U', 'W']);
    expect([...colorIdentity(card('basilica screecher'))]).toEqual(['B']);
    expect([...colorIdentity(card('forest'))]).toEqual(['G']);
    expect([...colorIdentity(card('tundra'))].sort()).toEqual(['U', 'W']);
    expect([...colorIdentity(card('llanowar elves'))]).toEqual(['G']);
    expect([...colorIdentity(card('mox emerald'))]).toEqual(['G']);
    expect([...colorIdentity(card('sol ring'))]).toEqual([]);
    expect([...colorIdentity(card('kozilek, the great distortion'))]).toEqual([]);
  });
});

describe('who may lead', () => {
  it('is a legendary creature, a card a defining ability makes one, or a Background, never a plain planeswalker', () => {
    expect(canBeCommander(card("atraxa, praetors' voice"))).toBe(true);
    expect(canBeCommander(card('grist, the hunger tide'))).toBe(true);
    expect(canBeCommander(card('candlekeep sage'))).toBe(true);
    expect(canBeCommander(card('nissa, who shakes the world'))).toBe(false);
    expect(canBeCommander(card('llanowar elves'))).toBe(false);
    expect(canBeOathbreaker(card('nissa, who shakes the world'))).toBe(true);
    expect(canBeOathbreaker(card("atraxa, praetors' voice"))).toBe(false);
  });

  it('pairs partners, partners-with by name, and a commander that chooses a Background with one', () => {
    expect(canPartner(card("kraum, ludevic's opus"), card('tymna the weaver'))).toBe(true);
    expect(canPartner(card('pir, imaginative rascal'), card('toothy, imaginary friend'))).toBe(true);
    expect(canPartner(card('pir, imaginative rascal'), card('tymna the weaver'))).toBe(false);
    expect(canPartner(card('wilson, refined grizzly'), card('candlekeep sage'))).toBe(true);
    expect(canPartner(card("atraxa, praetors' voice"), card('tymna the weaver'))).toBe(false);
  });
});

describe('a settled command zone, the one that narrows the deck to its colours', () => {
  it('is a commander with no partner ability, a pair, or an Oathbreaker; a partner alone waits for its pair', () => {
    expect(commandZoneSettled('commander', [])).toBe(false);
    expect(commandZoneSettled('commander', [card("atraxa, praetors' voice")])).toBe(true);
    expect(commandZoneSettled('commander', [card("kraum, ludevic's opus")])).toBe(false);
    expect(commandZoneSettled('commander', [card('pir, imaginative rascal')])).toBe(false);
    expect(commandZoneSettled('commander', [card('wilson, refined grizzly')])).toBe(false);
    expect(commandZoneSettled('commander', [card('candlekeep sage')])).toBe(false);
    expect(commandZoneSettled('commander', [card("kraum, ludevic's opus"), card('tymna the weaver')])).toBe(true);
    expect(commandZoneSettled('oathbreaker', [card('lightning bolt')])).toBe(false);
    expect(commandZoneSettled('oathbreaker', [card('nissa, who shakes the world')])).toBe(true);
  });
});

describe('a Commander deck', () => {
  it('is legal with its cards inside its identity, and names each card outside it', () => {
    expect(kinds(deckOf(["Atraxa, Praetors' Voice"], ['Llanowar Elves', 'Tundra', 'Sol Ring', 'Basilica Screecher']))).toEqual([]);
    expect(kinds(deckOf(['Thrasios, Triton Hero'], ['Llanowar Elves', 'Lightning Bolt', 'Basilica Screecher']))).toEqual(['outside-identity Lightning Bolt', 'outside-identity Basilica Screecher']);
  });

  it('takes two partners as one identity, and refuses a pair that are not', () => {
    expect(kinds(deckOf(["Kraum, Ludevic's Opus", 'Tymna the Weaver'], ['Lightning Bolt', 'Basilica Screecher', 'Counterspell']))).toEqual([]);
    expect(kinds(deckOf(["Atraxa, Praetors' Voice", 'Tymna the Weaver'], []))).toEqual(['illegal-partners']);
  });

  it('needs a commander, refuses one that cannot lead or the format bans from leading, and holds at most two', () => {
    expect(kinds(deckOf([], ['Llanowar Elves']))).toEqual(['no-commander']);
    expect(kinds(deckOf(['Nissa, Who Shakes the World'], []))).toEqual(['illegal-commander Nissa, Who Shakes the World']);
    expect(kinds(deckOf(['Thrasios, Triton Hero'], []), 'commander', new Set(['Thrasios, Triton Hero']))).toEqual(['banned-as-commander Thrasios, Triton Hero']);
    expect(kinds(deckOf(["Kraum, Ludevic's Opus", 'Tymna the Weaver', 'Thrasios, Triton Hero'], []))).toEqual(['too-many-commanders']);
    expect(kinds(deckOf(['Nobody Card'], []))).toEqual(['illegal-commander Nobody Card']);
  });

  it('lets a colourless commander play one kind of basic land, as Forge does', () => {
    expect(kinds(deckOf(['Kozilek, the Great Distortion'], ['Forest', 'Sol Ring']))).toEqual([]);
    expect(kinds(deckOf(['Kozilek, the Great Distortion'], ['Forest', 'Tundra']))).toEqual(['outside-identity Tundra']);
  });
});

describe('an Oathbreaker deck', () => {
  it('is a planeswalker and a signature spell inside its colours', () => {
    expect(kinds(deckOf(['Nicol Bolas, Dragon-God', 'Lightning Bolt'], ['Counterspell']), 'oathbreaker')).toEqual([]);
    expect(kinds(deckOf(['Nissa, Who Shakes the World', 'Lightning Bolt'], []), 'oathbreaker')).toEqual(['outside-identity Lightning Bolt']);
    expect(kinds(deckOf(['Nissa, Who Shakes the World'], []), 'oathbreaker')).toEqual(['no-signature-spell Nissa, Who Shakes the World']);
    expect(kinds(deckOf(['Lightning Bolt'], []), 'oathbreaker')).toEqual(['no-commander']);
  });
});

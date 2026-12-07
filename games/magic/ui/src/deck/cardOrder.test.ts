import { describe, expect, it } from 'vitest';

import type { DraftCard } from '../draft/types.ts';
import { draftCard } from '@hadoku/shared/draft-card.testing';
import type { ColorSymbolId } from '../components/ColorSymbol.tsx';
import { arrangePiles, cardTypeOf, DEFAULT_LAYOUT, groupCards, layoutFrom, passesColors, PICK_PILE, placeCard, sortCards, typeCounts, type Layout } from './cardOrder.ts';

const card = (name: string, manaValue: number, colors: DraftCard['colors'], typeLine = 'Creature'): DraftCard => draftCard({ name, manaValue, colors, typeLine });

const CARDS = [
  card('Bolt', 1, ['R'], 'Instant'),
  card('Wrath', 4, ['W'], 'Sorcery'),
  card('Ponder', 1, ['U'], 'Sorcery'),
  card('Tarmogoyf', 2, ['G']),
  card('Expansion', 2, ['U', 'R'], 'Instant'),
  card('Sol Ring', 1, [], 'Artifact'),
  card('Wasteland', 0, [], 'Land'),
  card('Emrakul', 15, []),
];
const id = (c: DraftCard): DraftCard => c;

describe('one grouping for the picks and the deck builder', () => {
  it('by colour: the five, multicolour, colourless, lands; each by mana value then name', () => {
    expect(groupCards(CARDS, 'color', id).map(([g, cs]) => [g, cs.map((c) => c.name)])).toEqual([
      ['W', ['Wrath']],
      ['U', ['Ponder']],
      ['R', ['Bolt']],
      ['G', ['Tarmogoyf']],
      ['M', ['Expansion']],
      ['C', ['Sol Ring', 'Emrakul']],
      ['L', ['Wasteland']],
    ]);
  });

  it('by mana value: 0…6+, lands last; each by colour then name', () => {
    expect(groupCards(CARDS, 'mv', id).map(([g, cs]) => [g, cs.map((c) => c.name)])).toEqual([
      ['1', ['Ponder', 'Bolt', 'Sol Ring']],
      ['2', ['Tarmogoyf', 'Expansion']],
      ['4', ['Wrath']],
      ['6', ['Emrakul']],
      ['L', ['Wasteland']],
    ]);
  });

  it('keeps empty groups when asked (the deck’s piles)', () => {
    expect(groupCards([], 'mv', id, true).map(([g]) => g)).toEqual(['0', '1', '2', '3', '4', '5', '6', 'L']);
  });

  it('sorts by type: creatures, other spells, lands', () => {
    expect(sortCards(CARDS, 'type', id).map((c) => c.name)[0]).toBe('Tarmogoyf');
    expect(sortCards(CARDS, 'type', id).at(-1)!.name).toBe('Wasteland');
  });
});

describe('one type per card, for the type sort and the counts', () => {
  it('a land is a land, a creature a creature, anything else the first type its line names', () => {
    const typed = (typeLine: string) => cardTypeOf(card('x', 1, [], typeLine));
    expect(typed('Artifact Creature — Golem')).toBe('Creature');
    expect(typed('Artifact Land')).toBe('Land');
    expect(typed('Legendary Planeswalker — Jace')).toBe('Planeswalker');
    expect(typed('Kindred Instant — Elf')).toBe('Instant');
    expect(typed('Legendary Enchantment Artifact')).toBe('Artifact');
    expect(typed('Battle — Siege')).toBe('Battle');
    expect(typed('Conspiracy')).toBeNull();
  });

  it('counts each type once, in order, and draws no type it has none of', () => {
    expect(typeCounts(CARDS)).toEqual([
      ['Creature', 2],
      ['Instant', 2],
      ['Sorcery', 2],
      ['Artifact', 1],
      ['Land', 1],
    ]);
  });

  it('by type: one group per type, each by mana value', () => {
    expect(groupCards(CARDS, 'type', id).map(([g, cs]) => [g, cs.map((c) => c.name)])).toEqual([
      ['Creature', ['Tarmogoyf', 'Emrakul']],
      ['Instant', ['Bolt', 'Expansion']],
      ['Sorcery', ['Ponder', 'Wrath']],
      ['Artifact', ['Sol Ring']],
      ['Land', ['Wasteland']],
    ]);
  });

  it('by pick: arrival order, a pack’s worth to a pile', () => {
    const many = Array.from({ length: PICK_PILE + 2 }, (_, i) => card(`c${i}`, 20 - i, ['R']));
    const piles = groupCards(many, 'pick', id);
    expect(piles.map(([g, cs]) => [g, cs.length])).toEqual([
      ['P0', PICK_PILE],
      ['P1', 2],
    ]);
    expect(piles[0]![1].map((c) => c.name).slice(0, 3)).toEqual(['c0', 'c1', 'c2']);
  });
});

describe('the colour filter', () => {
  it('passes a card any chosen colour names, multicolour by M, colourless by C, and every card with none chosen', () => {
    const shown = (...chosen: ColorSymbolId[]) => CARDS.filter((c) => passesColors(c, new Set(chosen))).map((c) => c.name);
    expect(shown()).toHaveLength(CARDS.length);
    expect(shown('U')).toEqual(['Ponder', 'Expansion']);
    expect(shown('M')).toEqual(['Expansion']);
    expect(shown('C')).toEqual(['Sol Ring', 'Wasteland', 'Emrakul']);
    expect(shown('W', 'G')).toEqual(['Wrath', 'Tarmogoyf']);
  });
});

describe('a hand-made arrangement', () => {
  const byMv: Layout = { sort: 'mv', piles: null };
  const names = (piles: Array<[string, DraftCard[]]>) => piles.map(([g, cs]) => [g, cs.map((c) => c.name)]);

  it('choosing a sort lays every card out by it', () => {
    expect(names(arrangePiles(CARDS, { sort: 'color', piles: null }))).toEqual(names(groupCards(CARDS, 'color', id)));
  });

  it('a card dragged anywhere stays there, and the rest where they were', () => {
    const moved = placeCard(CARDS, byMv, 'Wrath', '1', 'Bolt');
    expect(names(arrangePiles(CARDS, moved))).toEqual([
      ['1', ['Ponder', 'Wrath', 'Bolt', 'Sol Ring']],
      ['2', ['Tarmogoyf', 'Expansion']],
      ['6', ['Emrakul']],
      ['L', ['Wasteland']],
    ]);
    // Onto the end of another pile.
    expect(names(arrangePiles(CARDS, placeCard(CARDS, moved, 'Ponder', 'L', null)))[0]).toEqual(['1', ['Wrath', 'Bolt', 'Sol Ring']]);
  });

  it('a new pick goes to its sorted place in the piles as they stand', () => {
    const moved = placeCard(CARDS, byMv, 'Wrath', '1', 'Bolt');
    const shock = card('Shock', 1, ['R'], 'Instant');
    const opt = card('Opt', 1, ['U'], 'Instant');
    const hill = card('Hill Giant', 4, ['R']);
    const piles = names(arrangePiles([...CARDS, shock, opt, hill], moved));
    // Before the first card the mana-value pile's own order puts after it; Wrath stays where it was put.
    expect(piles[0]).toEqual(['1', ['Opt', 'Ponder', 'Wrath', 'Bolt', 'Shock', 'Sol Ring']]);
    // A group with no pile left gets one, in the sort's order.
    expect(piles.map(([g]) => g)).toEqual(['1', '2', '4', '6', 'L']);
    expect(piles[2]).toEqual(['4', ['Hill Giant']]);
  });

  it('reads an old build’s absent arrangement, or anything malformed, as the mana-value piles', () => {
    expect(layoutFrom(undefined)).toEqual(DEFAULT_LAYOUT);
    expect(layoutFrom({ sort: 'size' })).toEqual(DEFAULT_LAYOUT);
    expect(layoutFrom({ sort: 'type', piles: [['Land', [3]]] })).toEqual({ sort: 'type', piles: null });
    expect(layoutFrom({ sort: 'pick', piles: [['P0', ['c1', 'c0']]] })).toEqual({ sort: 'pick', piles: [['P0', ['c1', 'c0']]] });
  });
});

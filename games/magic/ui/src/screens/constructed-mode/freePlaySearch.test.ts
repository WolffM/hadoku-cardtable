import { describe, expect, it } from 'vitest';

import { NO_DECK_FILTER, type DeckFilter } from '../deckFilter.ts';
import type { DeckOption } from '../magic-room-ui.tsx';
import type { TableFormat } from '../tables.ts';
import { FORMAT_TABS } from '../tables.ts';
import { FREE_PLAY_SHELVES, freePlayEntries, freePlayMatches, freePlayYears, type FreePlayQuery } from './freePlaySearch.ts';

const era = (id: string, family: TableFormat['family']): TableFormat => ({ id, name: id, effective: '', sets: [], banned: [], cardCount: 0, source: 'x', family });
const ERAS = { std: era('2010-07-16', 'standard'), mod: era('modern-2014-07-18', 'modern'), leg: era('legacy-2014-07-18', 'legacy') };

const option = (value: string, name: string, pilot: string | undefined, cards: string[], extra: Partial<DeckOption> = {}): DeckOption => ({
  value,
  label: pilot === undefined ? name : `${name} (${pilot})`,
  name,
  ...(pilot === undefined ? {} : { pilot }),
  colors: [],
  list: { main: cards.map((c) => ({ name: c, count: 1 })), sideboard: [] } as unknown as DeckOption['list'],
  ...extra,
});

const OPTIONS = [
  option('jund', 'Jund', 'Emanuele Giusti', ['Bloodbraid Elf', 'Blightning'], { colors: ['B', 'R', 'G'], deckStyle: 'midrange' }),
  option('rock', 'Rock', 'Lena Ortiz', ['Liliana of the Veil', 'Fire // Ice'], { colors: ['B', 'G'], deckStyle: 'midrange' }),
  option('burn', 'Burn', 'Jötun Grunt Fan', ['Lightning Bolt'], { colors: ['R'], deckStyle: 'aggro' }),
  option('mine:pod-a', 'Deck pod-a', undefined, ['Lightning Bolt']),
];
const ERA_OF = new Map([
  ['jund', ERAS.std],
  ['rock', ERAS.mod],
  ['burn', ERAS.leg],
]);
const entries = freePlayEntries(OPTIONS, ERA_OF);

const query = ({ filter, ...over }: Partial<Omit<FreePlayQuery, 'filter'>> & { filter?: Partial<DeckFilter> } = {}): FreePlayQuery => ({
  shelf: 'all',
  year: null,
  ...over,
  filter: { ...NO_DECK_FILTER, ...filter },
});
const values = (q: FreePlayQuery): string[] => freePlayMatches(entries, q).map((o) => o.value);

describe('Free play’s search', () => {
  it('reads a library deck’s family and year from its era, and one of your own as having neither', () => {
    expect(entries.map((e) => [e.option.value, e.family, e.year])).toEqual([
      ['jund', 'standard', 2010],
      ['rock', 'modern', 2014],
      ['burn', 'legacy', 2014],
      ['mine:pod-a', null, null],
    ]);
  });

  it('matches a deck’s name, its player and its cards, folding case and accents, every word somewhere in the deck', () => {
    expect(values(query({ filter: { text: 'JUND' } }))).toEqual(['jund']);
    expect(values(query({ filter: { text: 'giusti' } }))).toEqual(['jund']);
    expect(values(query({ filter: { text: 'jotun' } }))).toEqual(['burn']);
    expect(values(query({ filter: { text: 'bolt' } }))).toEqual(['burn', 'mine:pod-a']);
    expect(values(query({ filter: { text: '  liliana   lena ' } }))).toEqual(['rock']);
    expect(values(query({ filter: { text: 'liliana giusti' } }))).toEqual([]);
  });

  it('reads each face of a split card on its own, so no word matches across the ` // `', () => {
    expect(values(query({ filter: { text: 'ice' } }))).toEqual(['rock']);
    expect(values(query({ filter: { text: 'fire // ice' } }))).toEqual(['rock']);
    expect(values(query({ filter: { text: 'fire//ice' } }))).toEqual([]);
  });

  it('narrows by shelf, year, colour and play style, all together', () => {
    expect(values(query({ shelf: 'modern' }))).toEqual(['rock']);
    expect(values(query({ shelf: 'mine' }))).toEqual(['mine:pod-a']);
    expect(values(query({ year: 2014 }))).toEqual(['rock', 'burn']);
    expect(values(query({ shelf: 'mine', year: 2014 })), 'My decks have no year to narrow by').toEqual(['mine:pod-a']);
    expect(values(query({ filter: { colors: new Set(['B', 'G'] as const) } }))).toEqual(['jund', 'rock']);
    expect(values(query({ filter: { styles: new Set(['aggro'] as const) } }))).toEqual(['burn']);
    expect(values(query({ year: 2014, filter: { colors: new Set(['B'] as const), text: 'veil' } }))).toEqual(['rock']);
  });

  it('offers every year a deck on the shelf was played, oldest first, after All', () => {
    expect(freePlayYears(entries, 'all').map((s) => s.id)).toEqual(['', '2010', '2014']);
    expect(freePlayYears(entries, 'standard').map((s) => s.label)).toEqual(['All', '2010']);
    expect(freePlayYears(entries, 'mine').map((s) => s.id)).toEqual(['']);
  });

  it('shelves every format family the library has a tab for, between All and My decks', () => {
    expect(FREE_PLAY_SHELVES.map((s) => s.id)).toEqual(['all', ...FORMAT_TABS.map((t) => t.id), 'mine']);
  });
});

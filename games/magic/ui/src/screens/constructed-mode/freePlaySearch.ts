/*
 * Free play's search over the whole library and the player's own decks (the operator, 2026-11-30:
 * "a free-play mode to constructed that gives a new UI to easily search through and pick decks").
 *
 * One text box matches a deck's name (its archetype), who played it, and every card in its list;
 * each word typed must be found somewhere in the deck, so "jund liliana" finds the Jund decks that
 * play a Liliana. Beside it: a shelf (every deck, one format family, or My decks), a year, and the
 * room's own colour and play-style chips (`deckFilter.ts`). Each deck's words are folded once
 * (`freePlayEntries`), so a keystroke over ~1,500 decks is one `includes` per word per deck.
 */

import type { YearStop } from '../../components/YearSlider.tsx';
import { formatEraYear } from '../../front/formatLabel.ts';
import { deckPasses, foldForSearch, type DeckFilter } from '../deckFilter.ts';
import type { DeckOption } from '../magic-room-ui.tsx';
import { FORMAT_TABS, type FormatFamily, type TableFormat } from '../tables.ts';
import type { FormatTab } from './FormatTabs.tsx';

/** Tiles the grid draws at a time (`FreePlayPicker.tsx`): a few screens of it on a wide window. */
export const FREE_PLAY_PAGE = 48;

/** What the shelf row narrows to: every deck, one family's library decks, or the player's own. */
export type FreePlayShelf = 'all' | FormatFamily | 'mine';

/** The shelf row: All, then every family the library has a tab for, then My decks. */
export const FREE_PLAY_SHELVES: readonly FormatTab<FreePlayShelf>[] = [{ id: 'all', label: 'All' }, ...FORMAT_TABS, { id: 'mine', label: 'My decks' }];

export interface FreePlayQuery {
  shelf: FreePlayShelf;
  /** One year's decks, or every year's. */
  year: number | null;
  /** The colour and style chips, and the text box. */
  filter: DeckFilter;
}

/** One deck as the search reads it. */
export interface FreePlayEntry {
  option: DeckOption;
  /** Its era's family; null for one of the player's own decks, which has none. */
  family: FormatFamily | null;
  year: number | null;
  /** Its name, player and every card face, folded, one per line. */
  words: string;
}

/**
 * Every deck on offer as the search reads it. A deck whose era the catalogue names is a library
 * deck of that family and year; any other is one of the player's own.
 */
export function freePlayEntries(options: readonly DeckOption[], eraOfDeck: ReadonlyMap<string, TableFormat>): FreePlayEntry[] {
  return options.map((option) => {
    const era = eraOfDeck.get(option.value);
    const year = era === undefined ? NaN : Number(formatEraYear(era.id));
    const cards = option.list === undefined ? [] : [...option.list.main, ...option.list.sideboard].flatMap((line) => line.name.split(' // '));
    return {
      option,
      family: era?.family ?? null,
      year: Number.isInteger(year) ? year : null,
      words: foldForSearch([option.label, option.name ?? '', option.pilot ?? '', ...cards].join('\n')),
    };
  });
}

function onShelf(entry: FreePlayEntry, shelf: FreePlayShelf): boolean {
  if (shelf === 'all') return true;
  if (shelf === 'mine') return entry.family === null;
  return entry.family === shelf;
}

/** The decks the query lets through, in the order they were offered. */
export function freePlayMatches(entries: readonly FreePlayEntry[], query: FreePlayQuery): DeckOption[] {
  // A word is letters or digits: the ` // ` of a split card's name typed whole is no word to find.
  const terms = foldForSearch(query.filter.text)
    .split(/\s+/)
    .filter((t) => /[\p{L}\p{N}]/u.test(t));
  const chips: DeckFilter = { ...query.filter, text: '' };
  return entries
    .filter(
      (e) =>
        onShelf(e, query.shelf) &&
        (query.year === null || query.shelf === 'mine' || e.year === query.year) &&
        deckPasses(e.option, chips) &&
        terms.every((t) => e.words.includes(t)),
    )
    .map((e) => e.option);
}

/** The year slider's stop that is not a year: every year at once, left of the oldest. */
export const ALL_YEARS: YearStop = { id: '', label: 'All', year: null };

/** The year slider's stops for a shelf: All, then every year a deck on it was played, oldest first. */
export function freePlayYears(entries: readonly FreePlayEntry[], shelf: FreePlayShelf): YearStop[] {
  const years = new Set<number>();
  for (const e of entries) if (e.year !== null && onShelf(e, shelf)) years.add(e.year);
  return [ALL_YEARS, ...[...years].sort((a, b) => a - b).map((year) => ({ id: String(year), label: String(year), year }))];
}

/*
 * The deck grids' filter row: sets of toggle chips, then a search box
 * (`ChipFilterBar`). The room's and the Decks page's grid (`DeckFilterBar`)
 * filter on play style, colours the deck must play and a card name
 * (`deckFilter.ts` has what each one means); the stats page's Decks section
 * (`StatsDecks.tsx`) on format, room and deck name. Each style chip is the
 * same tag a deck's tile wears, and each colour is the same Mana-font pip its
 * colours are drawn with, so a filter looks like what it filters on. A grid
 * whose decks have no play style (the Decks page's drafted decks) passes
 * `styles={[]}`: a style chip there could only empty the grid.
 */
import type { ReactNode } from 'react';
import { DECK_COLORS, type DeckColor } from '@hadoku/deck';
import { COLOR_NAMES } from '@hadoku/shared';
import type { DeckStyle } from '@hadoku/deck/library';

import { ManaPip } from '../components/ManaPip.tsx';
import type { DeckFilter } from './deckFilter.ts';
import { DECK_STYLE_ORDER, DeckStyleTag } from './DeckStyleTag.tsx';
import './DeckFilterBar.css';

const COLORS: readonly { color: DeckColor; name: string }[] = DECK_COLORS.map((color) => ({ color, name: COLOR_NAMES[color].replace(/^./, (c) => c.toUpperCase()) }));

export function toggled<T>(set: ReadonlySet<T>, item: T): Set<T> {
  const next = new Set(set);
  if (!next.delete(item)) next.add(item);
  return next;
}

export interface FilterChip {
  testId: string;
  pressed: boolean;
  onToggle: () => void;
  label: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  /** A colour pip's chip, drawn round. */
  color?: boolean;
}

export interface FilterSearch {
  testId: string;
  placeholder: string;
  ariaLabel: string;
  value: string;
  onChange: (text: string) => void;
  /** Drawn inside the box, before the text: a magnifier. */
  icon?: ReactNode;
}

/** Sets of toggle chips (an empty set draws nothing), then a search box. */
export function ChipFilterBar({ testId, sets, search, label = 'Filter decks' }: { testId: string; sets: readonly (readonly FilterChip[])[]; search: FilterSearch; /** The group's accessible name: what the bar filters. */ label?: string }) {
  const input = (
    <input
      type="search"
      className="deckfilter__search"
      placeholder={search.placeholder}
      aria-label={search.ariaLabel}
      data-testid={search.testId}
      value={search.value}
      onChange={(e) => search.onChange(e.target.value)}
    />
  );
  return (
    <div className="deckfilter" role="group" aria-label={label} data-testid={testId}>
      {sets.map(
        (chips, i) =>
          chips.length > 0 && (
            <span key={i} className="deckfilter__set">
              {chips.map((chip) => (
                <button
                  key={chip.testId}
                  type="button"
                  className={chip.color === true ? 'deckfilter__chip deckfilter__color' : 'deckfilter__chip'}
                  aria-pressed={chip.pressed}
                  aria-label={chip.ariaLabel}
                  disabled={chip.disabled}
                  data-testid={chip.testId}
                  onClick={chip.onToggle}
                >
                  {chip.label}
                </button>
              ))}
            </span>
          ),
      )}
      {search.icon === undefined ? (
        input
      ) : (
        <label className="deckfilter__find">
          {search.icon}
          {input}
        </label>
      )}
    </div>
  );
}

export function DeckFilterBar({
  filter,
  onChange,
  styles = DECK_STYLE_ORDER,
  search = { placeholder: 'Card', ariaLabel: 'Card name' },
}: {
  filter: DeckFilter;
  onChange: (next: DeckFilter) => void;
  /** The play styles offered as chips, in order. */
  styles?: readonly DeckStyle[];
  /** What the text box is called: a card's name, unless the screen matches more (the Library). */
  search?: { placeholder: string; ariaLabel: string };
}) {
  return (
    <ChipFilterBar
      testId="deck-filter"
      sets={[
        styles.map((style) => ({
          testId: `deck-filter-style-${style}`,
          pressed: filter.styles.has(style),
          onToggle: () => onChange({ ...filter, styles: toggled(filter.styles, style) }),
          label: <DeckStyleTag style={style} />,
        })),
        COLORS.map(({ color, name }) => ({
          testId: `deck-filter-color-${color}`,
          pressed: filter.colors.has(color),
          onToggle: () => onChange({ ...filter, colors: toggled(filter.colors, color) }),
          label: <ManaPip token={color} />,
          ariaLabel: name,
          color: true,
        })),
      ]}
      search={{ testId: 'deck-filter-text', ...search, value: filter.text, onChange: (text) => onChange({ ...filter, text }) }}
    />
  );
}

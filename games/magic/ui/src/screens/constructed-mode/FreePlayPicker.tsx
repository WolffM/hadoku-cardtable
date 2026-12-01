/*
 * Free play's deck picker: the search (`freePlaySearch.ts`) over every library deck and the
 * player's own, drawn with the room's own pieces — the filter row's chips and text box
 * (`DeckFilterBar`), the format tabs (`FormatTabs`), the year slider (`YearSlider`) and the deck
 * grid with its hover lists (`DeckChooser`). The search moves nothing in the room: it is this
 * screen's view, and a deck it hides stays chosen.
 *
 * The library is ~1,500 decks, so the grid draws them a page at a time: the next page joins as the
 * end of the grid scrolls near (`useNextPage`). Art is chosen over what is drawn, so no two tiles
 * on the screen repeat a card, and a page that joins keeps every tile above it as it was.
 */

import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';

import { YearSlider } from '../../components/YearSlider.tsx';
import { assignDeckArt } from '../deckArt.ts';
import { NO_DECK_FILTER, type DeckFilter } from '../deckFilter.ts';
import { DeckFilterBar } from '../DeckFilterBar.tsx';
import { DeckChooser, type DeckOption } from '../magic-room-ui.tsx';
import { pickRandom, RANDOM_DECK, type TableFormat } from '../tables.ts';
import { FormatTabs } from './FormatTabs.tsx';
import { FREE_PLAY_PAGE, FREE_PLAY_SHELVES, freePlayEntries, freePlayMatches, freePlayYears, type FreePlayShelf } from './freePlaySearch.ts';

/** How far below the screen the grid's end is when the next page joins. */
const NEXT_PAGE_MARGIN = '800px';

const SEARCH = { placeholder: 'Deck, player or card', ariaLabel: 'Deck, player or card' } as const;

/**
 * How many tiles to draw: a page, and another while `end` is near the screen (observed afresh on
 * every render, so a page that leaves it near asks for the next). Back to one page for a new list.
 */
function useNextPage(list: unknown): { limit: number; end: (el: HTMLElement | null) => void } {
  const [limit, setLimit] = useState(FREE_PLAY_PAGE);
  useEffect(() => setLimit(FREE_PLAY_PAGE), [list]);
  const observer = useRef<IntersectionObserver | null>(null);
  useEffect(() => () => observer.current?.disconnect(), []);
  const end = (el: HTMLElement | null): void => {
    observer.current?.disconnect();
    observer.current = null;
    if (el === null || typeof IntersectionObserver === 'undefined') return;
    observer.current = new IntersectionObserver((seen) => {
      if (seen.some((s) => s.isIntersecting)) setLimit((n) => n + FREE_PLAY_PAGE);
    }, { rootMargin: NEXT_PAGE_MARGIN });
    observer.current.observe(el);
  };
  return { limit, end };
}

export function FreePlayPicker({
  options,
  eraOfDeck,
  value,
  disabled,
  onChoose,
  rand,
}: {
  /** Every deck on offer, the player's own among them; null until the room's pool has answered. */
  options: readonly DeckOption[] | null;
  /** Each library deck's era, by deck id: its family and year. */
  eraOfDeck: ReadonlyMap<string, TableFormat>;
  value: string;
  disabled: boolean;
  onChoose: (value: string) => void;
  /** Random's draw, among the decks the search lets through. */
  rand: () => number;
}) {
  const [shelf, setShelf] = useState<FreePlayShelf>('all');
  const [year, setYear] = useState('');
  const [filter, setFilter] = useState<DeckFilter>(NO_DECK_FILTER);
  const entries = useMemo(() => (options === null ? null : freePlayEntries(options, eraOfDeck)), [options, eraOfDeck]);
  const years = useMemo(() => (entries === null ? [] : freePlayYears(entries, shelf)), [entries, shelf]);
  // A year the shelf has none of is no year: every year is shown, as the slider then reads.
  const shownYear = years.some((y) => y.id === year) ? year : '';
  // Typing stays at the keyboard's pace: the grid follows when it can.
  const query = useDeferredValue(useMemo(() => ({ shelf, year: shownYear === '' ? null : Number(shownYear), filter }), [shelf, shownYear, filter]));
  const matched = useMemo(() => (entries === null ? null : freePlayMatches(entries, query)), [entries, query]);
  const { limit, end } = useNextPage(matched);
  const page = useMemo(() => {
    if (matched === null) return null;
    const shown = matched.slice(0, limit);
    const artIds = assignDeckArt(shown.map((o) => o.art ?? []));
    return shown.map((o, i) => ({ ...o, artId: artIds[i] }));
  }, [matched, limit]);

  return (
    <div className="freeplay" data-testid="freeplay">
      <div className="lobby__setsrow">
        <DeckFilterBar filter={filter} onChange={setFilter} search={SEARCH} />
        {/* The room's Random, drawing among what the search lets through. */}
        <button
          type="button"
          className="deckpick__random"
          data-testid="deck-random"
          data-deck-id={RANDOM_DECK}
          disabled={disabled || matched === null || matched.length === 0}
          onClick={() => {
            const chosen = pickRandom(matched ?? [], rand)?.value;
            if (chosen !== undefined) onChoose(chosen);
          }}
        >
          Random
        </button>
      </div>
      <div className="freeplay__shelves">
        <FormatTabs tabs={FREE_PLAY_SHELVES} value={shelf} testId="freeplay-shelf" onChoose={setShelf} />
        {/* My decks have no years. */}
        {shelf !== 'mine' && years.length > 1 && (
          <YearSlider testId="freeplay-year" label={`${FREE_PLAY_SHELVES.find((s) => s.id === shelf)!.label} year`} stops={years} value={shownYear} onChange={setYear} />
        )}
      </div>
      <span className="lobby__field lobby__field--hidden" id="deck-mine-label">
        You play
      </span>
      <DeckChooser
        options={page ?? []}
        empty="No decks"
        value={value}
        disabled={disabled || options === null}
        pending={page === null}
        pendingTiles={12}
        swapKey="freeplay"
        onChoose={onChoose}
      />
      {matched !== null && matched.length > limit && <div ref={end} className="freeplay__more" data-testid="freeplay-more" aria-hidden="true" />}
    </div>
  );
}

/*
 * A card named by searching the catalog (`GET /api/cards/search`, `../deck/builtDecks.ts`'s `cardSearch`)
 * rather than typed letter for letter: the ruleset editor's shared commander and the cards its lists add
 * (`RulesetFields.tsx`). Typing asks for the matches, each drawn with its art and type line; arrows move
 * through them, Enter or a click names the card, which is the catalog's own spelling of it.
 *
 * The keys are the card-name prompt's (`../play/prompts/ChoicePrompts.tsx`'s `NamePickPrompt`), over an
 * answer the server gives rather than a list the client holds.
 */

import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import type { DraftCard } from '@hadoku/shared';

import type { CardSearch } from '../deck/builtDecks.ts';
import { cardImageUrl } from '../draft/cardImage.ts';
import './CardNamePicker.css';

/** How many matches the list shows: a name is found in its first letters, so a short list is enough. */
export const PICKER_MATCHES = 8;
/** How long typing rests before the catalog is asked. */
export const PICKER_DELAY_MS = 150;

export function CardNamePicker({
  search,
  value,
  onPick,
  testId,
  label,
  disabled = false,
  invalid = false,
  keep = false,
  delayMs = PICKER_DELAY_MS,
}: {
  search: CardSearch;
  /** What the box shows while nobody is typing: the card named, or blank. */
  value: string;
  /** A card named; `''` when the box is emptied (the shared commander taken away). */
  onPick: (name: string) => void;
  testId: string;
  label: string;
  disabled?: boolean;
  invalid?: boolean;
  /** Keep what was typed after a pick (false: the box empties, to add the next card). */
  keep?: boolean;
  delayMs?: number;
}) {
  const list = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [matches, setMatches] = useState<readonly DraftCard[]>([]);
  const [active, setActive] = useState(0);
  const text = query ?? value;

  useEffect(() => {
    const q = query?.trim() ?? '';
    if (q === '') {
      setMatches([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      search(q, [], PICKER_MATCHES)
        .then((cards) => {
          if (!live) return;
          setMatches(cards);
          setActive(0);
        })
        .catch((err: unknown) => {
          if (!live) return;
          console.warn('[cardtable] the card search failed; the picker shows no matches', err);
          setMatches([]);
        });
    }, delayMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, search, delayMs]);

  const at = Math.min(active, Math.max(0, matches.length - 1));
  const open = query !== null && matches.length > 0;
  const pick = (card: DraftCard): void => {
    onPick(card.name);
    setQuery(null);
    setMatches([]);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(Math.min(Math.max(at + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(0, matches.length - 1)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const card = matches[at];
      if (card !== undefined) pick(card);
    } else if (e.key === 'Escape' && query !== null) {
      // Escape closes the list and puts back what was named; a second one is the dialog's.
      e.preventDefault();
      e.stopPropagation();
      setQuery(null);
    }
  };

  return (
    <div className="card-picker">
      <input
        type="search"
        role="combobox"
        data-testid={testId}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-expanded={open}
        aria-controls={list}
        aria-activedescendant={open ? `${list}-${at}` : undefined}
        autoComplete="off"
        spellCheck={false}
        value={keep || query !== null ? text : ''}
        disabled={disabled}
        onChange={(e) => {
          const next = e.target.value;
          setQuery(next);
          // Emptying the box is the one edit that names something by itself: nothing.
          if (keep && next === '') onPick('');
        }}
        onBlur={() => setQuery(null)}
        onKeyDown={onKeyDown}
      />
      {open && (
        <ul className="card-picker__list" id={list} role="listbox" data-testid={`${testId}-matches`}>
          {matches.map((card, i) => {
            const art = cardImageUrl(card.scryfallId, 'small');
            return (
              <li
                key={card.cardId}
                id={`${list}-${i}`}
                role="option"
                aria-selected={i === at}
                className="card-picker__option"
                data-testid={`${testId}-option`}
                data-active={i === at || undefined}
                onMouseEnter={() => setActive(i)}
                // Down, not click: the box's blur would close the list before a click landed.
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(card);
                }}
              >
                {art === null ? <span className="card-picker__art" /> : <img className="card-picker__art" src={art} alt="" loading="lazy" />}
                <span className="card-picker__name">{card.name}</span>
                <span className="card-picker__type">{card.typeLine}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

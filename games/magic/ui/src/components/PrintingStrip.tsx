/*
 * A card's printings, to pick one from: each a small image named by its set and year, the server's
 * order kept (`GET /api/cards/printings`, oldest first; a token's default first). The oldest wears
 * an hourglass, the default a dot, the picked one a check and the accent ring. What a pick means is
 * its caller's: the Library's Cards tab writes the player's own art for the card
 * (`screens/LibraryCards.tsx`), the deck builder the deck's (`deck/DeckArtPicker.tsx`).
 *
 * Its own filter, over two printings or more: a typed token matches the set code, the set's name,
 * its year or its artist. It hides printings and never changes which one is picked.
 */

import { useState } from 'react';
import { Icon } from '@wolffm/themes';
import { uiLength } from '@hadoku/ui-shell/settings';

import { cardImageUrl } from '../draft/cardImage.ts';
import { ChipFilterBar } from '../screens/DeckFilterBar.tsx';
import type { CardPrinting } from '../deck/artRules.ts';
import './PrintingStrip.css';

/** One printing as the strip draws it. */
export interface StripPrinting extends CardPrinting {
  oldest: boolean;
  isDefault: boolean;
  picked: boolean;
  year: string | null;
}

/** The strip: the server's order, with the oldest (`oldestOf`), the default and the pick marked. */
export function printingStrip(printings: readonly CardPrinting[], pick: string | undefined, defaultId: string | undefined, oldestId: string | undefined): StripPrinting[] {
  return printings.map((p) => ({ ...p, oldest: p.scryfallId === oldestId, isDefault: p.scryfallId === defaultId, picked: p.scryfallId === pick, year: p.releasedAt?.slice(0, 4) ?? null }));
}

/**
 * The printings a strip shows under a filter. A printing survives when every whitespace token of
 * `text` sits in its haystack of code, set name, year and artist. No text is every printing, so an
 * untouched filter hides none.
 */
export function filterStrip(strip: readonly StripPrinting[], text: string): StripPrinting[] {
  const tokens = text.toLowerCase().split(/\s+/).filter((t) => t !== '');
  return strip.filter((p) => {
    if (tokens.length === 0) return true;
    const hay = [p.set, p.setName, p.year, p.artist]
      .filter((v): v is string => typeof v === 'string')
      .join(' ')
      .toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

export function PrintingStrip({
  strip,
  of,
  disabled = false,
  onPick,
  testId,
}: {
  strip: readonly StripPrinting[];
  /** What the strip is the printings of (a card's name, a token's key): another one starts its filter empty. */
  of: string;
  disabled?: boolean;
  onPick: (printing: StripPrinting) => void;
  /** Names its parts: `<testId>` each printing, `<testId>s-filter` and `<testId>-search` its filter. */
  testId: string;
}) {
  // The filter belongs to the strip it was typed over; another strip's reads empty. Not reset by an
  // effect: a mount effect that ran after the first keystroke would wipe what was typed.
  const [filter, setFilter] = useState({ of, text: '' });
  const text = filter.of === of ? filter.text : '';
  const setText = (next: string): void => setFilter({ of, text: next });
  return (
    <>
      {strip.length > 1 && (
        <ChipFilterBar
          testId={`${testId}s-filter`}
          label="Filter printings"
          sets={[]}
          search={{ testId: `${testId}-search`, placeholder: 'Set, year, artist', ariaLabel: 'Set, year or artist', value: text, onChange: setText }}
        />
      )}
      <div className="printings">
        {filterStrip(strip, text).map((p) => (
          <button
            key={p.scryfallId}
            type="button"
            className="printings__one"
            aria-pressed={p.picked}
            aria-label={`${p.set} ${p.collectorNumber}${p.year === null ? '' : ` ${p.year}`}`}
            data-testid={testId}
            data-scryfall-id={p.scryfallId}
            data-oldest={p.oldest ? '' : undefined}
            data-default={p.isDefault ? '' : undefined}
            disabled={disabled}
            onClick={() => onPick(p)}
          >
            <img src={cardImageUrl(p.scryfallId, 'small') ?? undefined} alt="" loading="lazy" />
            <span className="printings__marks">
              {p.oldest && <Icon name="hourglass" size={uiLength('0.75rem')} />}
              {p.isDefault && <Icon name="circle-dot" size={uiLength('0.75rem')} />}
              {p.picked && <Icon name="check" size={uiLength('0.75rem')} />}
            </span>
            <span className="printings__set">
              <span>{p.set}</span>
              {p.year !== null && <span>{p.year}</span>}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

/*
 * The Library's Cards tab (`#/library/cards`): which printing each of your cards is drawn as.
 *
 * The box searches every card and token (`GET /api/cards/search?tokens=1`); empty, the grid is the
 * cards you have picked art for. A card opens its printings beside the grid, oldest first as the
 * server sends them (`GET /api/cards/printings`), each named by its set and year. The oldest wears an
 * hourglass, the default a dot, your pick a check and the accent ring; the large art above them is
 * the one your card draws (your pick, else the oldest when "Always use oldest art" is on, else the
 * default), credited as a deck tile's art is (`DeckArt`). Reset to default clears the pick.
 *
 * The strip has its own filter: a typed token matches the set code, the set's name (from the
 * committed `set-names.json`), its year or its artist. It hides printings and never changes which
 * printing the card draws, which stays the whole strip's.
 *
 * A token is opened, picked and marked by its key (`artKey`, its `t:<tokenscript>` cardId), never its
 * name: many tokens are called "Zombie". Its printings are undated, so none is the oldest, and its
 * default is the art its search result came with.
 *
 * The rules are the server's (`GET`/`PUT /api/me/art`, `../deck/artRules.ts`), never the browser's.
 * A press draws its change at once and writes it; a refused write draws the rules as they were.
 * "Always use oldest art" itself is a Settings toggle (`../settings/GameSettings.tsx`).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '@wolffm/themes';
import type { DraftCard } from '@hadoku/shared';
import { uiLength } from '@hadoku/ui-shell/settings';
import { messageOf } from '@hadoku/game-ui/load.ts';

import { CardTile } from '../components/CardTile.tsx';
import { cardImageUrl } from '../draft/cardImage.ts';
import { artClient, artKey, changeArt, isTokenKey, pickOf, withPick, type ArtClient, type ArtRules, type CardPrinting } from '../deck/artRules.ts';
import { cardLookup, cardSearch, facesForNames, SEARCH_LIMIT, type CardLookup, type CardSearch } from '../deck/builtDecks.ts';
import { ChipFilterBar } from './DeckFilterBar.tsx';
import { deckCardArtId, useNamedArt } from './libraryPeek.ts';
import { DeckArt } from './deckChooser.tsx';
import setNamesJson from '../set-names.json' with { type: 'json' };
import './LibraryCards.css';

/** How long typing rests before the search is asked. */
const SEARCH_DELAY_MS = 250;

/** One printing as the strip draws it. */
export interface StripPrinting extends CardPrinting {
  oldest: boolean;
  isDefault: boolean;
  picked: boolean;
  year: string | null;
}

/** The strip: the server's order (oldest first), the first marked oldest unless they are undated (a token's), the default and the pick marked. */
export function printingStrip(printings: readonly CardPrinting[], pick: string | undefined, defaultId: string | undefined, dated = true): StripPrinting[] {
  return printings.map((p, i) => ({ ...p, oldest: dated && i === 0, isDefault: p.scryfallId === defaultId, picked: p.scryfallId === pick, year: p.releasedAt?.slice(0, 4) ?? null }));
}

/** The printing a card of yours draws as: your pick, else the oldest when that rule is on, else the default. */
export function drawnPrinting(strip: readonly StripPrinting[], oldest: boolean, defaultId: string | undefined): string | undefined {
  return strip.find((p) => p.picked)?.scryfallId ?? (oldest ? strip.find((p) => p.oldest)?.scryfallId : undefined) ?? defaultId;
}

// Scryfall codes come upper case on printings; the committed set index is keyed lower.
const SET_NAMES = setNamesJson.sets as Readonly<Record<string, string>>;

/** The set's official name for a printing's Scryfall code, or null when the index does not know it. */
export function setNameOf(code: string): string | null {
  return SET_NAMES[code.toLowerCase()] ?? null;
}

/**
 * The printings a strip shows under a filter. A printing survives when every whitespace token of
 * `text` sits in its haystack of code, set name, year and artist. No text is every printing, so an
 * untouched filter hides none.
 */
export function filterStrip(
  strip: readonly StripPrinting[],
  text: string,
  nameOf: (set: string) => string | null = setNameOf,
): StripPrinting[] {
  const tokens = text.toLowerCase().split(/\s+/).filter((t) => t !== '');
  return strip.filter((p) => {
    if (tokens.length === 0) return true;
    const hay = [p.set, nameOf(p.set), p.year, p.artist]
      .filter((v): v is string => typeof v === 'string')
      .join(' ')
      .toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

export function LibraryCards({ art: givenArt, search: givenSearch, lookup: givenLookup }: { art?: ArtClient; search?: CardSearch; lookup?: CardLookup }) {
  const art = useMemo(() => givenArt ?? artClient(), [givenArt]);
  const search = useMemo(() => givenSearch ?? cardSearch(), [givenSearch]);
  const lookup = useMemo(() => givenLookup ?? cardLookup(), [givenLookup]);
  const [rules, setRules] = useState<ArtRules | null>(null);
  const [query, setQuery] = useState('');
  const [cards, setCards] = useState<readonly DraftCard[]>([]);
  const [open, setOpen] = useState<DraftCard | null>(null);
  const [printings, setPrintings] = useState<readonly CardPrinting[] | null>(null);
  const [printingText, setPrintingText] = useState('');
  const [error, setError] = useState<string | null>(null);
  useNamedArt();

  useEffect(() => {
    let live = true;
    art.getArt().then(
      (r) => live && setRules(r),
      (err: unknown) => live && setError(messageOf(err)),
    );
    return () => {
      live = false;
    };
  }, [art]);

  // The box's answer; empty, the first page of the cards you have picked art for.
  const pickedNames = rules === null ? null : Object.keys(rules.picks).sort().slice(0, SEARCH_LIMIT).join('\n');
  useEffect(() => {
    const q = query.trim();
    if (q === '' && pickedNames === null) return;
    let live = true;
    const ask = q === '' ? () => facesForNames(lookup, pickedNames === '' || pickedNames === null ? [] : pickedNames.split('\n'), []) : () => search(q, [], SEARCH_LIMIT, true);
    const timer = setTimeout(
      () =>
        ask().then(
          (found) => live && setCards(found),
          (err: unknown) => live && setError(messageOf(err)),
        ),
      q === '' ? 0 : SEARCH_DELAY_MS,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, pickedNames, search, lookup]);

  const openKey = open === null ? null : artKey(open);
  useEffect(() => {
    if (openKey === null) return;
    let live = true;
    setPrintings(null);
    setPrintingText('');
    art.printings(openKey).then(
      (p) => live && setPrintings(p),
      (err: unknown) => live && setError(messageOf(err)),
    );
    return () => {
      live = false;
    };
  }, [art, openKey]);

  const choose = useCallback((cardId: string) => setOpen(cards.find((c) => c.cardId === cardId) ?? null), [cards]);

  const pick = (key: string, scryfallId: string | null): void => {
    if (rules === null) return;
    const before = rules;
    setRules(withPick(rules, key, scryfallId));
    void changeArt(art, (r) => withPick(r, key, scryfallId)).then((r) => {
      if (r.ok) {
        setRules(r.rules);
        setError(null);
      } else {
        setRules(before);
        setError(r.message);
      }
    });
  };

  const pickFor = (key: string): string | undefined => (rules === null ? undefined : pickOf(rules, key));
  const token = openKey !== null && isTokenKey(openKey);
  const defaultId = open === null ? undefined : token ? open.scryfallId : deckCardArtId(open.name);
  const strip = printings === null || openKey === null ? null : printingStrip(printings, pickFor(openKey), defaultId, !token);
  const visible = strip === null ? [] : filterStrip(strip, printingText);

  return (
    <section className="lobby__card library-cards" data-testid="library-cards">
      {error !== null && (
        <p className="ct-error" role="alert" data-testid="library-cards-error">
          {error}
        </p>
      )}
      <div className="lobby__setsrow library__toolbar">
        <ChipFilterBar testId="library-cards-filter" sets={[]} search={{ testId: 'library-cards-search', placeholder: 'Card', ariaLabel: 'Card name', value: query, onChange: setQuery }} />
      </div>
      <div className="library-cards__body">
        <div className="library-cards__grid" data-testid="library-cards-grid">
          {cards.map((card) => {
            const picked = pickFor(artKey(card));
            return (
              <div key={card.cardId} className="library-cards__result" data-testid="library-card" data-name={card.name} data-open={open?.cardId === card.cardId ? '' : undefined}>
                <CardTile card={picked === undefined ? card : { ...card, scryfallId: picked }} onPick={choose} />
                {picked !== undefined && (
                  <span className="library-cards__mark" data-testid="library-card-picked">
                    <Icon name="check" size={uiLength('0.75rem')} />
                  </span>
                )}
              </div>
            );
          })}
        </div>
        {open !== null && openKey !== null && (
          <aside className="library-cards__picker" aria-label={open.name} data-testid="library-printings">
            <h2 className="library-cards__name">
              {open.name}
              {printings !== null && <span className="library__count">{printings.length}</span>}
            </h2>
            <div className="library-cards__preview">
              <DeckArt artId={strip === null ? undefined : drawnPrinting(strip, rules?.oldest ?? false, defaultId)} />
            </div>
            {strip !== null && strip.length > 1 && (
              <ChipFilterBar
                testId="library-printings-filter"
                label="Filter printings"
                sets={[]}
                search={{ testId: 'library-printing-search', placeholder: 'Set, year, artist', ariaLabel: 'Set, year or artist', value: printingText, onChange: setPrintingText }}
              />
            )}
            <div className="library-cards__strip">
              {visible.map((p) => (
                <button
                  key={p.scryfallId}
                  type="button"
                  className="library-cards__printing"
                  aria-pressed={p.picked}
                  aria-label={`${p.set} ${p.collectorNumber}${p.year === null ? '' : ` ${p.year}`}`}
                  data-testid="library-printing"
                  data-scryfall-id={p.scryfallId}
                  data-oldest={p.oldest ? '' : undefined}
                  data-default={p.isDefault ? '' : undefined}
                  disabled={rules === null}
                  onClick={() => pick(openKey, p.scryfallId)}
                >
                  <img src={cardImageUrl(p.scryfallId, 'small') ?? undefined} alt="" loading="lazy" />
                  <span className="library-cards__marks">
                    {p.oldest && <Icon name="hourglass" size={uiLength('0.75rem')} />}
                    {p.isDefault && <Icon name="circle-dot" size={uiLength('0.75rem')} />}
                    {p.picked && <Icon name="check" size={uiLength('0.75rem')} />}
                  </span>
                  <span className="library-cards__set">
                    <span>{p.set}</span>
                    {p.year !== null && <span>{p.year}</span>}
                  </span>
                </button>
              ))}
            </div>
            {strip !== null && strip.length > 1 && visible.length === 0 && (
              <p className="library-cards__none" data-testid="library-printing-none">No printing matches that filter.</p>
            )}
            <button type="button" className="ct-action library-cards__reset" data-testid="library-art-reset" disabled={rules === null || pickFor(openKey) === undefined} onClick={() => pick(openKey, null)}>
              <span className="ct-action__label">Reset to default</span>
            </button>
          </aside>
        )}
      </div>
    </section>
  );
}

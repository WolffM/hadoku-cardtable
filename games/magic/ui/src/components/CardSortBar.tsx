/**
 * The one sort and filter for a set of cards, the same component over the draft's picks (`PoolView`)
 * and the deck builder's pool (`DeckEditor`), so the two can never drift: sort by type, mana value,
 * colour or pick order; show only some colours (the five, multicolour, colourless, any combination);
 * and a count per type of the cards being played (`counted`: the picks outside the sideboard).
 *
 * The bar holds no state of its own. What a sort does to the piles is the caller's (`cardOrder.ts`'s
 * `arrangePiles`, or the builder's sorted grid).
 */

import type { ReactNode } from 'react';

import type { DraftCard } from '../draft/types.ts';
import { COLOR_FILTERS, MV_SPAN, SORT_KEYS, typeCounts, type CardType, type SortKey } from '../deck/cardOrder.ts';
import { ColorSymbol, type ColorSymbolId } from './ColorSymbol.tsx';
import './CardSortBar.css';

const SORT_GLYPH: Record<SortKey, [glyph: ReactNode, label: string]> = {
  type: [<i key="t" className="ms ms-creature" aria-hidden="true" />, 'by type'],
  mv: [<span key="mv" className="card-sort__glyph">{MV_SPAN}</span>, 'by mana value'],
  color: [<ColorSymbol key="c" symbol="M" />, 'by colour'],
  pick: [<span key="p" className="card-sort__glyph">1·2·3</span>, 'by pick'],
};

const TYPE_ICON: Record<CardType, string> = {
  Creature: 'ms-creature',
  Planeswalker: 'ms-planeswalker',
  Battle: 'ms-battle',
  Instant: 'ms-instant',
  Sorcery: 'ms-sorcery',
  Artifact: 'ms-artifact',
  Enchantment: 'ms-enchantment',
  Land: 'ms-land',
};

/** A type's own symbol, named for a screen reader: the counts' and the type piles' heading. */
export function TypeIcon({ type }: { type: CardType }) {
  return <i className={`ms ${TYPE_ICON[type]}`} role="img" aria-label={type} />;
}

export interface CardSortBarProps {
  sort: SortKey;
  onSort: (sort: SortKey) => void;
  /** The colours shown; none chosen shows every card. */
  colors: ReadonlySet<ColorSymbolId>;
  onColors: (colors: ReadonlySet<ColorSymbolId>) => void;
  /** The cards the type counts are over. */
  counted: readonly DraftCard[];
}

export function CardSortBar({ sort, onSort, colors, onColors, counted }: CardSortBarProps) {
  const toggle = (c: ColorSymbolId): void => {
    const next = new Set(colors);
    if (next.has(c)) next.delete(c);
    else next.add(c);
    onColors(next);
  };
  return (
    <div className="card-sort" data-testid="card-sort">
      <div className="card-sort__chips card-sort__chips--seg" role="group" aria-label="sort">
        {SORT_KEYS.map((k) => (
          <button key={k} type="button" className="card-sort__chip" data-testid={`card-sort-${k}`} aria-pressed={sort === k} title={SORT_GLYPH[k][1]} aria-label={SORT_GLYPH[k][1]} onClick={() => onSort(k)}>
            {SORT_GLYPH[k][0]}
          </button>
        ))}
      </div>
      <div className="card-sort__chips" role="group" aria-label="colour">
        {COLOR_FILTERS.map((c) => (
          <button key={c} type="button" className="card-sort__chip" data-testid={`card-sort-color-${c}`} aria-pressed={colors.has(c)} onClick={() => toggle(c)}>
            <ColorSymbol symbol={c} />
          </button>
        ))}
      </div>
      <span className="card-sort__counts">
        {typeCounts(counted).map(([type, n]) => (
          <span key={type} className="card-sort__count" data-testid={`card-sort-count-${type}`} title={type}>
            <TypeIcon type={type} /> {n}
          </span>
        ))}
      </span>
    </div>
  );
}

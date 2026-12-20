/**
 * A graveyard, an exile or a Command zone, opened: every card of the pile laid out whole, over the board beside the
 * pile it came from. The operator, 2026-10-09: *"i need some solution for when the graveyard and exile
 * get very large. i dont necessarily want to make them scrollable, but i do need a way to reach certain
 * cards which is currently impossible."* — the pile on the board squeezes each buried card's name
 * strip toward nothing once it outgrows its box (`zones.css`, the pile section), so a card in the
 * middle could be neither read nor clicked.
 *
 * What it is and is not:
 *
 *   - **The board's own cards.** `Board.tsx` hands this the pile's `CardOnBoard`s, so a card here
 *     carries the same `data-card-id` the inspector keys on (one expanded view, never a second) and
 *     the same `onClick` a Forge-offered card answers with on the board. While this is open a pile
 *     card's id is on two elements; the pile's own comes first in the document, so every
 *     `querySelector` by id still finds the board's.
 *   - **Never a scroller.** The cards are battlefield size (`card-size.ts`, the one source of a card's
 *     size) and shrink together until every one fits the room beside the pile, down to
 *     `PILE_MIN_CARD_W`; past that the panel clips. It draws inside `[data-board-overlay]`, which is
 *     `overflow: clip`, so it can never widen the board either.
 *   - **Local.** Nothing here is sent: it is this screen's look at a public zone.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { battlefieldCardWidth } from './card-size.ts';
import { clampSpan, useDismiss } from '@hadoku/game-ui/popover.ts';
import './pile-view.css';

/** A card's height over its width — `card.css`'s 488 × 680. */
const CARD_TALL = 680 / 488;
/** Space between cards, and between the panel and anything it stands beside, in px. */
export const PILE_GAP = 6;
/** The narrowest a card in the view is drawn, in px: the inspector reads it at any size, but below this there is no card left to point at. */
export const PILE_MIN_CARD_W = 40;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PileFit {
  cardW: number;
  cols: number;
  rows: number;
}

/**
 * The largest card width, never above `preferredW`, at which `count` cards in rows fit `room` — and
 * the columns that width is laid out in. Below `PILE_MIN_CARD_W` it stays at the minimum, in as many
 * columns as the width takes.
 */
export function fitPile(count: number, preferredW: number, room: { width: number; height: number }, gap = PILE_GAP): PileFit {
  const n = Math.max(1, count);
  let best: PileFit = { cardW: 0, cols: n, rows: 1 };
  for (let rows = 1; rows <= n; rows += 1) {
    const cols = Math.ceil(n / rows);
    const w = Math.min(preferredW, (room.width - (cols - 1) * gap) / cols, (room.height - (rows - 1) * gap) / (rows * CARD_TALL));
    if (w > best.cardW) best = { cardW: w, cols, rows: Math.ceil(n / cols) };
  }
  if (best.cardW >= PILE_MIN_CARD_W) return { ...best, cardW: Math.floor(best.cardW) };
  const cols = Math.max(1, Math.min(n, Math.floor((room.width + gap) / (PILE_MIN_CARD_W + gap))));
  return { cardW: PILE_MIN_CARD_W, cols, rows: Math.ceil(n / cols) };
}

/** The side of its pile a view opens on: the one with more of the board beside it. */
export type PileSide = 'right' | 'left';

/** The room beside `pile` on each side, inside `bounds` and a `gap` from both. */
export function roomBeside(pile: Box, bounds: Box, gap = PILE_GAP): Record<PileSide, number> {
  return { right: bounds.right - Math.min(pile.right + gap, bounds.right) - gap, left: Math.max(pile.left - gap, bounds.left) - bounds.left - gap };
}

/**
 * Where a panel of `size` stands: just past the pile's edge on `side` (a graveyard's right; the
 * Command zone, at the board's right edge, its left), centred on it vertically, and shifted as
 * little as needed to stay a `gap` inside `bounds`. Client coordinates in, client out.
 */
export function placePile(pile: Box, bounds: Box, size: { width: number; height: number }, gap = PILE_GAP, side: PileSide = 'right'): { left: number; top: number } {
  const centre = (pile.top + pile.bottom) / 2 - size.height / 2;
  const left = side === 'right' ? pile.right + gap : pile.left - gap - size.width;
  return { left: clampSpan(left, size.width, bounds.left, bounds.right, gap), top: clampSpan(centre, size.height, bounds.top, bounds.bottom, gap) };
}

type Layout = PileFit & { left: number; top: number };

const closers = new Set<() => void>();

/**
 * Close the open view: a card Forge offers from the pile (flashback) was picked up out of it, and is
 * in the player's hand now, on its way to the table (`live/gestures/install.ts`).
 */
export function closePileView(): void {
  for (const close of closers) close();
}

export function PileView({
  ownerSide,
  zone,
  label,
  count,
  onClose,
  children,
}: {
  ownerSide: 'you' | 'them';
  zone: 'graveyard' | 'exile' | 'command';
  label: string;
  count: number;
  onClose: () => void;
  /** The pile's cards, top of the pile first. */
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  /*
   * What opened it: the seat's own pile on a wider table, or, in portrait, where the seat draws no
   * pile, its chip's zone button in the top band.
   */
  const pileSelector = `.seat [data-zone="${zone}"][data-owner="${ownerSide}"], .seat-chip [data-count="${zone}"][data-owner="${ownerSide}"]`;

  useLayoutEffect(() => {
    const measure = (): void => {
      const el = panel.current;
      const overlay = el?.parentElement;
      const board = el?.closest('.board');
      const pile = board?.querySelector(pileSelector);
      if (el === null || el === undefined || overlay === null || overlay === undefined || board === null || board === undefined || pile === null || pile === undefined) return;
      const bounds = overlay.getBoundingClientRect();
      const from = pile.getBoundingClientRect();
      const css = getComputedStyle(el);
      const head = el.firstElementChild?.getBoundingClientRect().height ?? 0;
      const chromeW = Number.parseFloat(css.paddingLeft) + Number.parseFloat(css.paddingRight) + Number.parseFloat(css.borderLeftWidth) + Number.parseFloat(css.borderRightWidth);
      const chromeH =
        Number.parseFloat(css.paddingTop) + Number.parseFloat(css.paddingBottom) + Number.parseFloat(css.borderTopWidth) + Number.parseFloat(css.borderBottomWidth) + head + PILE_GAP;
      const preferred = battlefieldCardWidth(board, ownerSide) ?? battlefieldCardWidth(board, 'you') ?? PILE_MIN_CARD_W * 2;
      /*
       * A chip's button opens the view as a sheet across the board under the top band and its phase
       * line (Mockup 2), not beside a button a few pixels wide.
       */
      const band = pile.closest('.portrait-hud');
      if (band !== null) {
        const under = Math.max(band.getBoundingClientRect().bottom, board.querySelector('[data-testid="live-phases"]')?.getBoundingClientRect().bottom ?? 0, document.querySelector('[data-testid="live-phases"]')?.getBoundingClientRect().bottom ?? 0);
        const top = under + PILE_GAP;
        const fit = fitPile(count, preferred, { width: bounds.width - 2 * PILE_GAP - chromeW, height: bounds.bottom - top - PILE_GAP - chromeH });
        setLayout({ ...fit, left: PILE_GAP, top: top - bounds.top });
        return;
      }
      const beside = roomBeside(from, bounds);
      const side: PileSide = beside.right >= beside.left ? 'right' : 'left';
      const room = {
        width: beside[side] - chromeW,
        height: bounds.height - 2 * PILE_GAP - chromeH,
      };
      const fit = fitPile(count, preferred, room);
      const size = {
        width: chromeW + fit.cols * fit.cardW + (fit.cols - 1) * PILE_GAP,
        height: chromeH + fit.rows * fit.cardW * CARD_TALL + (fit.rows - 1) * PILE_GAP,
      };
      const at = placePile(from, bounds, size, PILE_GAP, side);
      setLayout({ ...fit, left: at.left - bounds.left, top: at.top - bounds.top });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [count, ownerSide, pileSelector]);

  // A press anywhere but the view — or the pile that opened it, whose own click toggles it — closes it.
  // The card view (`inspect/`) reading one of its cards is part of it: its Cast is pressed with the pile still there.
  useDismiss(onClose, useCallback((target: Node) => panel.current?.contains(target) === true || (target instanceof Element && target.closest(`${pileSelector}, .inspect`) !== null), [pileSelector]));
  useEffect(() => {
    closers.add(onClose);
    return () => {
      closers.delete(onClose);
    };
  }, [onClose]);

  const style =
    layout === null
      ? ({ visibility: 'hidden' } as CSSProperties)
      : ({ left: `${layout.left}px`, top: `${layout.top}px`, '--card-w': `${layout.cardW}px`, '--pile-cols': layout.cols } as CSSProperties);
  return (
    <section ref={panel} className="pile-view ct-panel" data-testid="pile-view" data-zone-view={zone} data-owner={ownerSide} aria-label={label} style={style}>
      <header className="pile-view__head">
        <span>{label}</span>
        <span className="pile-view__count">{count}</span>
      </header>
      {/* The cards wait for the fit: laid out once, at the width they are drawn at. */}
      {layout !== null && <ul className="pile-view__cards">{children}</ul>}
    </section>
  );
}

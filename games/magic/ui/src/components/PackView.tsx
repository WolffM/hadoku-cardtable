/**
 * The pack, fanned for picking.
 *
 * The fan is a short overlapped row scrolled through the pack: seven cards, the
 * open one on top, whole and risen. A pack opens on its first card; the open
 * card sits in the middle of the row once it can, and the row stops at the
 * pack's ends (`fanStart`); the rest are not drawn until the row is scrolled to them (the operator,
 * 2026-10-19: *"let's not display the entire stack all at once and instead hide
 * cards until they are scrolled to"*), but for the next card past either end of the row, whose edge
 * shows there, under the row (`fanEdgeX`; the operator, 2026-11-29: the fan shows the partial edge
 * of the next card on both sides). The arrow keys move the open card one
 * along, and the row slides with it. The wheel does the same off a card (the
 * operator, 2026-11-20: *"make scroll-wheel work the same as arrow keys, but
 * only if a card is not hovered"*): over a card it is still the transforms'
 * (2026-11-05: *"mouse wheel is reserved for seeing transforms"*), turning the
 * card the inspector is open on to its other faces (`play/inspect`). The pointer opens nothing by
 * passing over a card — that was too easy to misclick: a click opens a card, and
 * only a double-click picks one (the operator, Draft Major #1: a click on the
 * open card picked it, and a pick is not undoable). A touch keeps its two taps:
 * a tap opens, and a tap on the open card picks it. Enter picks the open card. The
 * grid has a cursor of its own: the arrow keys move it a card along or a row up
 * and down, the pointer moves it to the card it is over, and Enter picks it.
 *
 * A card is also taken by dragging it onto the picks, or onto their sideboard,
 * and the fan's row is scrolled by dragging it sideways (the operator,
 * 2026-11-19; `packDrag.ts` has both, and how one press is told from the
 * other). A phone's carousel is scrolled by the browser itself and its page
 * scrolls under a finger, so nothing lifts there; a mouse drags it a card at a
 * time, as it drags the fan's row (the operator, 2026-12-30, on Rally's narrow frame).
 *
 * Both layouts are measured, not guessed: `fanGeometry` and `cardFit.ts`'s
 * `fitGrid` size the cards to the box they are drawn in, so neither spills nor
 * scrolls — the grid takes as many rows as gives the largest cards. Below
 * `FAN_MIN_WIDTH` the fan draws the grid. "fan"/"grid" is still a control, the
 * grid is what the tests read, and both render the same `CardTile`s in order.
 * That control and the draft's controls list are not the pack's to draw
 * (`PackTools.tsx`): the pack's box is all cards.
 *
 * ## The shared inspector: the grid, a fan nothing picks from, and the open card
 *
 * The fan's SIDE cards stay uninspectable while picking — an enlarged copy
 * beside the open one would be a near-duplicate for those (the operator,
 * 2026-10-19: *"i dont need the hover expand anymore"*): a picking fan shows
 * the hovered card's back face and tokens in its related row instead. The
 * OPEN card itself is inspectable again (2026-11-16: *"hovering the
 * currently viewed draft card should zoom it to the size cards normally
 * reach on hover"*) — the fan's own size caps at `MAX_CARD_H`, short of the
 * shared inspector's size, so hovering it still reaches the one size every
 * other hover on this app does. A fan nothing picks from (Rally's sample
 * pack, a watcher's view of a drafter) is read, not picked, and every one of
 * its cards opens the shared inspector like the grid's (the operator,
 * 2026-11-01, on the sample pack: *"for fan view it's missing the hover to
 * expand and mousewheel to show transform cards"*). The inspector is then
 * the one expanded view, so the related row is not drawn.
 *
 * Each inspectable slot carries a synthetic `data-card-id="w<n>"` of its own,
 * matching `play/inspect/index.ts`'s `TILE_ID` so hovering opens the same
 * enlarged view the board uses — that module may not be edited to recognise a
 * drafted card's real id (`c0`, `c1`, …), so the wrapper carries the convention
 * and the `CardTile` inside keeps its real one, which `onPick` and every test
 * still read. See `PoolView.tsx`'s header for the fuller version of this; the
 * screen around the pack (`PodScreen`, `RallyEmbed`) mounts the inspector.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

import type { DraftCard } from '../draft/types.ts';
import { playRole } from '@hadoku/game-ui/sound/index.ts';
import { wheelLatch } from '@hadoku/game-ui/input.ts';
import { relatedCards } from '../draft/related.ts';
import { burnMs, fuseFadeKeyframes, fuseKeyframes, ROPE_URGENT_MS, ropeClock, ropeState, type RopeState } from '../draft/rope.ts';
import { animate, everyFrame, fromClock, nextFrame, prefersReducedMotion } from '@hadoku/ui-shell/motion';
import { useArtLoaded } from '../draft/useArtLoaded.ts';
import { uiPx } from '@hadoku/ui-shell/settings';
import { CARD_RATIO, cssPx, fitGrid, useBox, type GridFit } from './cardFit.ts';
import { CardTile } from './CardTile.tsx';
import { RelatedRow, type RelatedPlace } from './RelatedRow.tsx';
import { usePackDrag, type DragRect } from './packDrag.ts';
import type { Area } from '../deck/dragMove.tsx';
import { topLayerOf } from '@hadoku/game-ui/topLayer.tsx';

export type PackLayout = 'fan' | 'grid';

/** The same breakpoint `draft.css`'s own phone layout switches on — the one place both are spelled out. */
export const PHONE_MAX_WIDTH = 700;
const PHONE_QUERY = `(max-width: ${PHONE_MAX_WIDTH}px)`;
/** A phone's grid is always two columns wide (the operator, 2026-11-02: "display two columns of cards instead of one") — kept here only for the Up/Down keyboard cursor's own column count; `draft.css`'s phone rules draw the columns themselves. */
const PHONE_GRID_COLS = 2;
/** How far the wheel travels for the fan to step one card: under one mouse notch (Chrome's 100 px, Firefox's 3 lines). */
const WHEEL_NOTCH_PX = 50;
/** A wheel's line and page deltas, in pixels, so every browser's notch measures alike. */
const WHEEL_LINE_PX = 40;
const WHEEL_PAGE_PX = 800;

function hasMatchMedia(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

function subscribePhone(onStoreChange: () => void): () => void {
  if (!hasMatchMedia()) return () => undefined;
  const mql = window.matchMedia(PHONE_QUERY);
  mql.addEventListener('change', onStoreChange);
  return () => mql.removeEventListener('change', onStoreChange);
}

function phoneSnapshot(): boolean {
  return hasMatchMedia() && window.matchMedia(PHONE_QUERY).matches;
}

/** No DOM, so no phone — the same fallback `play/portrait.ts`'s `usePortraitLayout` makes. */
function phoneServerSnapshot(): boolean {
  return false;
}

/**
 * Below `PHONE_MAX_WIDTH` the pack is sized in plain CSS (`draft.css`'s phone rules), not measured: see
 * that file's header for why. A host with no `matchMedia` (a bare test DOM) reports "not a phone".
 */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(subscribePhone, phoneSnapshot, phoneServerSnapshot);
}

/** A card taken by dragging it: the area it was let go over (`pool` is the sideboard), and where its copy was. */
export interface PackDrop {
  to: Area;
  from: DragRect;
}

export interface PackViewProps {
  cards: readonly DraftCard[];
  layout: PackLayout;
  /** Absent for a spectator watching a drafter: the cards browse, and nothing picks. `drop` for a card dragged onto the picks. */
  onPick?: (cardId: string, drop?: PackDrop) => void;
  /** A card dragged out of the pack is in the air over `over` (null: over nothing that takes it); null once it is let go. */
  onLift?: (lift: { over: Area | null } | null) => void;
  /**
   * The card the drafter would take now, as it changes: the one under the
   * pointer, else the open card or the grid's cursor (hover, a tap, the
   * keyboard, a phone's carousel); null for none. The server takes it when the
   * pick's time runs out.
   */
  onLean?: (cardId: string | null) => void;
  disabled: boolean;
  /** Shown instead of the cards when there is nothing to pick from. */
  emptyNote: string;
  /** The first card of a two-card pick, already chosen and waiting for the second. */
  chosen?: string | null;
  /** The pack is on a burn step: taking a card burns it, and every card wears the burn treatment (`CardTile`'s `burn`). */
  burn?: boolean;
}

/** Room above the row for the open card's rise, and below it. */
const LIFT = 22;
const BOTTOM = 8;
/** The visible share of each card: never less than a name's worth, never so much the cards stop overlapping. */
const MIN_SHOW = 0.17;
const MAX_SHOW = 0.62;
/** How much of the next card past either end of the row shows: its edge, a name's worth. */
const EDGE_SHOW = MIN_SHOW;
/** The largest a card is drawn, however much room there is, at 100%. */
export const MAX_CARD_H = 420;
/** Below this width there is no readable fan: the grid. */
export const FAN_MIN_WIDTH = 480;
/** A related card's size beside the open card's. */
const RELATED_SCALE = 0.8;
/** The gap between related cards, as `.pack__related` draws it. */
const RELATED_GAP = 8;
/** The open card's rise, as `.pack__slot[data-focused]` draws it. */
const RISE = 18;
/** From a card's bottom edge to its related row. */
const RELATED_DROP = 6;
/** How many cards are drawn either side of the open one. */
const FAN_SIDE = 3;
/** The row's places: the open card in the middle of them, `FAN_SIDE` either side, but at the pack's ends. */
const FAN_SLOTS = 2 * FAN_SIDE + 1;
/** The grid's gap until the stylesheet's own (`.pack--grid`, at the UI scale) can be read. */
const GRID_GAP = 10;

/** The pack row's base: the row is the geometric mean of this and the draft's height (`packRowHeight`). */
const PACK_ROW_BASE = 210;
/**
 * The phone carousel's open card, as a share of the box's own width: solving `peek = (1 - f) / (2f)`
 * for the operator's "~15-20% of a card each side" at the middle of that range (2026-11-02, on the
 * rework: "the fan view should display properly one card in the middle and then two partial cards on
 * the left and right side") gives `f ≈ 0.74`, which this is. Paired with `PHONE_FAN_PAD_V` in
 * `phoneFanGeometry`'s "fits whichever is tighter" (box width vs. box height).
 */
const PHONE_FAN_WIDTH_FRAC = 0.74;
/** The carousel's gap between cards (`draft.css`'s and `RallyEmbed.css`'s phone row): a mouse's pan steps a card and a gap. */
const PHONE_FAN_GAP = 6;
/** Room the carousel keeps above and below the open card for its focus shadow — no lift on a phone (`draft.css`'s phone rules), so far less than the desktop fan's `LIFT`/`BOTTOM`. */
const PHONE_FAN_PAD_V = 20;
/** The least the row under the pack keeps, at 100%. More when the pod's column beside the picks needs more at its smallest fit (`fitToWindow`). */
export const POOL_MIN_H = 250;
/**
 * The least the pack's row keeps, at 100%, however tall the pod's column beside the picks wants to be:
 * past it the column scrolls (`draft.css`). A fan card of 180 px, or a grid row of whole cards.
 */
export const PACK_ROW_MIN = PACK_ROW_BASE;

/**
 * The pack row's height in a draft body `height` CSS px tall, `unit` the UI scale: the fan's and the
 * grid's alike, so switching between them moves nothing else on the page.
 *
 * Browser zoom changes how many CSS px the window is, not what a CSS px asks for: a row sized as a
 * share of the window comes out the same on screen at any zoom (the operator, 2026-11-01: *"if
 * someone tries to zoom in or out, we allow the fan row to take more or less space and let the
 * cards get bigger/smaller"*). A row fixed in CSS px follows zoom fully, but is the same row on a
 * laptop and on a wide screen. The geometric mean of the two follows both: zoom in and the row
 * grows on screen by √zoom, and a taller window still gets a taller fan. Never taller than the
 * largest card needs, and never so tall the picks' row has less than `keep`, but never shorter than
 * `least` either (a whole card of a question open over the pack, `fitToWindow`) unless the picks' row
 * would then have less than its own floor.
 */
export function packRowHeight(height: number, unit = 1, keep = POOL_MIN_H * unit, least = PACK_ROW_MIN * unit): number {
  const row = Math.min(Math.sqrt(PACK_ROW_BASE * unit * height), (MAX_CARD_H + LIFT + BOTTOM) * unit, height - keep);
  return Math.max(0, row, Math.min(least, height - POOL_MIN_H * unit));
}

export interface FanGeometry {
  cardW: number;
  cardH: number;
  /** Centre to centre. */
  step: number;
}

/**
 * The row that fits a `width` x `height` box: `FAN_SLOTS` places, the card as
 * tall as the box allows, each a step from the next — the same size for any pack.
 */
export function fanGeometry(width: number, height: number, maxH = MAX_CARD_H): FanGeometry {
  let cardH = Math.min(maxH, height - LIFT - BOTTOM);
  let cardW = cardH * CARD_RATIO;
  // The row's places, and the next card's edge past each end of it (`fanEdgeX`), always kept: the places never move.
  const edges = 2 * EDGE_SHOW;
  let step = Math.min(cardW * MAX_SHOW, (width - cardW * (1 + edges)) / (FAN_SLOTS - 1));
  if (step < cardW * MIN_SHOW) {
    // Not enough width for the tallest card: the card shrinks until it fits.
    cardW = width / (1 + edges + MIN_SHOW * (FAN_SLOTS - 1));
    cardH = cardW / CARD_RATIO;
    step = cardW * MIN_SHOW;
  }
  return { cardW, cardH, step };
}

/** The pack's inline style for a fit: the card's size, the fan's or the fitted grid's. */
function packFitStyle(fan: PhoneFanCardSize | null, grid: GridFit | null): CSSProperties | undefined {
  if (fan !== null) return { '--fan-w': `${fan.cardW.toFixed(1)}px`, '--fan-h': `${fan.cardH.toFixed(1)}px` } as CSSProperties;
  if (grid !== null) return { '--grid-w': `${grid.cardW.toFixed(1)}px`, gridTemplateColumns: `repeat(${grid.cols}, var(--grid-w))` } as CSSProperties;
  return undefined;
}

export interface PhoneFanCardSize {
  cardW: number;
  cardH: number;
}

/**
 * The phone carousel's open card, sized from the SAME real box the desktop fan measures (`useBox`) —
 * no `vw`/`vh` guess at the room's chrome around the pack (the operator's rework brief: "don't
 * hardcode for 390"). "Whichever is tighter": as tall as the box allows (`PHONE_FAN_PAD_V` the only
 * margin a non-lifting carousel needs), or `PHONE_FAN_WIDTH_FRAC` of the box's own width, whichever
 * comes out smaller — a short, wide box caps on height; a tall, narrow one caps on width, and the
 * peek either side (`draft.css`'s padding, `(100% - var(--fan-w)) / 2`) stays in the same ~15-20%
 * band either way.
 */
export function phoneFanGeometry(width: number, height: number, maxH = MAX_CARD_H): PhoneFanCardSize {
  const byHeight = Math.max(0, Math.min(maxH, height - PHONE_FAN_PAD_V)) * CARD_RATIO;
  const byWidth = width * PHONE_FAN_WIDTH_FRAC;
  const cardW = Math.min(byHeight, byWidth);
  return { cardW, cardH: cardW / CARD_RATIO };
}

/**
 * The first of the `FAN_SLOTS` cards drawn with `open` open: the open card in
 * the middle, except near either end of the pack, where the row stops at the
 * pack's first or last card and the open card moves along it instead.
 */
function fanStart(open: number, count: number): number {
  return Math.max(0, Math.min(open - FAN_SIDE, count - FAN_SLOTS));
}

/** Card `i`'s place off the centre line with `open` open, or null for a card not drawn. A pack shorter than the row is centred. */
export function fanX(geo: FanGeometry, i: number, open: number, count: number): number | null {
  const slot = i - fanStart(open, count);
  const drawn = Math.min(count, FAN_SLOTS);
  return slot < 0 || slot >= drawn ? null : (slot - (drawn - 1) / 2) * geo.step;
}

/**
 * The next card past either end of the row with `open` open: its place, an edge's width beyond the
 * row's end card and under it, so that edge alone shows. Null for any other card, and for every card
 * of a pack the row holds whole. Kept apart from `fanX`: these are not the row's cards.
 */
export function fanEdgeX(geo: FanGeometry, i: number, open: number, count: number): number | null {
  if (count <= FAN_SLOTS) return null;
  const start = fanStart(open, count);
  const end = ((FAN_SLOTS - 1) / 2) * geo.step + geo.cardW * EDGE_SHOW;
  return i === start - 1 ? -end : i === start + FAN_SLOTS ? end : null;
}

/** Card `i`'s stacking with `open` on top: the further from the open card, the lower. */
export function fanLayer(i: number, open: number, count: number): number {
  return count - Math.abs(i - open);
}

/** The related row of card `at`, with `open` open, in the pack's coordinates: just under its bottom edge, from its left edge, kept inside the pack's width. */
export function relatedPlace(fan: FanGeometry, at: number, open: number, count: number, width: number, n: number): RelatedPlace {
  const w = fan.cardW * RELATED_SCALE;
  const row = n * w + Math.max(0, n - 1) * RELATED_GAP;
  const cardLeft = width / 2 + (fanX(fan, at, open, count) ?? fanEdgeX(fan, at, open, count) ?? 0) - fan.cardW / 2;
  const left = Math.max(0, Math.min(cardLeft, width - row));
  const top = LIFT + fan.cardH - (at === open ? RISE : 0) + RELATED_DROP;
  return { left, top, width: w };
}

/** A key pressed while typing somewhere is the field's, not the pack's. */
function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

/**
 * The pack's fit in the box it is measured in: the fan or the grid, as `layout` asks and the box allows,
 * and the style that sizes `count` cards to it. The pack and its skeleton (`DraftScreen`'s `PackSkeleton`)
 * both take it, so the draft lands on the skeleton's lines.
 *
 * Unmeasured (the first frame, or a test environment), `mode` is `layout` and nothing is fanned: a
 * layout drawn at a guessed size is the overflow this replaced. A phone's grid draws no fit-to-box math
 * at all — `draft.css`'s phone rules fix it at two columns, the box's own width split evenly (a `fitGrid`
 * box this narrow is fifteen tiny cards). The phone fan's carousel IS measured, through the same box,
 * by `phoneFanGeometry`: one open card and two peeking neighbours, not the desktop's absolute seven-wide
 * row. `desktopFan`/`desktopGrid` stay `null` on a phone, as on an unmeasured desktop frame. `fanned` is
 * the interactive truth (does the fan's open/pick gesture apply now): on a phone exactly `layout`, on a
 * desktop only once real geometry says so.
 */
export function usePackFit(layout: PackLayout, count: number) {
  const [measure, box, root] = useBox<HTMLDivElement>();
  const measured = box.width > 0 && box.height > 0;
  const maxH = uiPx(MAX_CARD_H, root);
  const phone = usePhoneLayout();
  const desktopFan = !phone && layout === 'fan' && measured && box.width >= FAN_MIN_WIDTH ? fanGeometry(box.width, box.height, maxH) : null;
  const desktopGrid = !phone && desktopFan === null && measured ? fitGrid(count, box, cssPx(root, 'column-gap', GRID_GAP), maxH * CARD_RATIO) : null;
  const phoneFan = phone && layout === 'fan' && measured ? phoneFanGeometry(box.width, box.height, maxH) : null;
  const fanned = phone ? layout === 'fan' : desktopFan !== null;
  const mode: PackLayout = phone || !measured ? layout : fanned ? 'fan' : 'grid';
  return { measure, box, root, phone, desktopFan, phoneFan, desktopGrid, fanned, mode, style: packFitStyle(desktopFan ?? phoneFan, desktopGrid) };
}

export function PackView({ cards, layout, onPick, onLift, onLean, disabled: held, emptyNote, chosen = null, burn = false }: PackViewProps) {
  const { measure, box, root, phone, desktopFan, phoneFan, desktopGrid, fanned, mode, style } = usePackFit(layout, cards.length);
  // A new pack is drawn blank, and picks nothing, until all of its art can be drawn at once.
  const artLoaded = useArtLoaded(useMemo(() => cards.map((c) => c.scryfallId), [cards]));
  const disabled = held || !artLoaded;
  /** The open card, or the grid's cursor. `null` is the first in the fan: where a pack opens (the operator, 2026-10-19); in the grid, no cursor yet. */
  const [focus, setFocus] = useState<number | null>(null);
  const shown = !fanned || cards.length === 0 ? null : Math.min(focus ?? 0, cards.length - 1);
  const cursor = fanned || focus === null || cards.length === 0 ? null : Math.min(focus, cards.length - 1);
  const cols = phone ? PHONE_GRID_COLS : desktopGrid?.cols ?? 1;

  // The fan's first placement is drawn where it lands: its slots are laid out
  // once unmeasured, in the same frame, and would otherwise slide out from the
  // middle as the draft replaces its skeleton. Moves after it transition — a
  // phone's carousel has no transform to place, but the flag costs it nothing.
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    if (!fanned) return setPlaced(false);
    return nextFrame(() => setPlaced(true));
  }, [fanned]);

  // A new pack opens on its first card.
  const packKey = cards.map((c) => c.cardId).join(',');
  useEffect(() => setFocus(null), [packKey]);

  // The fan's scroll sound (`ui.draft-scroll`, the operator, 2026-10-19: "need a
  // sound for when scrolling through a pack in 'fan' mode"): each step of the
  // open card along the same pack, however it moved. A new pack, its reset to
  // the middle, or the fan appearing, is not a step: only a card someone opened.
  const lastShown = useRef<{ pack: string; at: number } | null>(null);
  useEffect(() => {
    const was = lastShown.current;
    lastShown.current = shown === null ? null : { pack: packKey, at: shown };
    if (focus !== null && shown !== null && was !== null && was.pack === packKey && was.at !== shown) playRole('ui.draft-scroll');
  }, [focus, shown, packKey]);

  /** The card under the pointer: whose related cards the fan draws. */
  const [hovered, setHovered] = useState<number | null>(null);
  useEffect(() => setHovered(null), [packKey]);

  const count = cards.length;
  /** Nothing picks: the cards are read through the shared inspector, in either layout. */
  const browsing = onPick === undefined;

  // The phone carousel's own open card: not stepped, read off the real scroll position — the slot
  // nearest the row's own centre, wherever a swipe (or a momentum settle) left it. One frame's read
  // (`everyFrame`) coalesces the storm of `scroll` events one swipe fires into one read per paint.
  //
  // `root` is in the dependency list, not just `phoneFanOn`: unlike the desktop fan/grid (whose own
  // "on" flags only ever turn true once `useBox` has already measured a box, which cannot happen before
  // `root` itself is set), `phoneFanOn` is true from the very FIRST render — before the ref callback has
  // run. An effect keyed on `phoneFanOn` alone mounted on that first render with `root` still `null`,
  // bailed out, and never ran again once `root` arrived a render later, because its own value never
  // changed again: the carousel scrolled but nothing ever read it. Caught by `w90c-pack-fan.phone.spec.ts`.
  //
  // A scroll this app starts itself (`steering`, below: a tap on a peeking neighbour, an arrow key) is not
  // a swipe: its first frames still have the old card nearest the centre, and reading them shut the card
  // just opened, so a second tap during the slide opened it again instead of picking it. The read waits
  // for that scroll to arrive or come to rest, or for a moving finger or a wheel to take the row over.
  const phoneFanOn = phone && fanned;
  const steering = useRef<number | null>(null);
  useEffect(() => {
    const el = root;
    if (!phoneFanOn || el === null) return;
    let stop: (() => void) | null = null;
    const takeOver = (): void => {
      steering.current = null;
    };
    const onScroll = (): void => {
      stop ??= everyFrame(() => {
        stop = null;
        const mid = el.getBoundingClientRect().left + el.clientWidth / 2;
        let best = 0;
        let bestDist = Infinity;
        el.querySelectorAll<HTMLElement>('.pack__slot').forEach((slot, i) => {
          const r = slot.getBoundingClientRect();
          const dist = Math.abs((r.left + r.right) / 2 - mid);
          if (dist < bestDist) {
            bestDist = dist;
            best = i;
          }
        });
        if (steering.current !== null && steering.current !== best) return null;
        steering.current = null;
        setFocus(best);
        return null;
      });
    };
    // A finger that moves, or a wheel, has the row now; a tap does not (its own scroll is still the one
    // travelling). Wherever a scroll comes to rest, the card on the centre is the open one.
    const settle = (): void => {
      steering.current = null;
      onScroll();
    };
    const taken = ['touchmove', 'wheel'] as const;
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('scrollend', settle, { passive: true });
    for (const type of taken) el.addEventListener(type, takeOver, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('scrollend', settle);
      for (const type of taken) el.removeEventListener(type, takeOver);
      stop?.();
    };
  }, [phoneFanOn, root]);

  /**
   * A cursor the keys moved, or a phone carousel card opened from off-centre, is brought into view —
   * one the pointer moved (desktop) already is. Set before the `setFocus` that asks for it, read by the
   * effect below once that render lands. The phone carousel has no cursor (`cursor` is always `null`
   * there, fan or grid alike), but it has its own `shown` to bring into view the same way, centred
   * rather than merely scrolled to — a tap on a peeking neighbour moves it exactly as a swipe would,
   * through this app's OWN `scrollIntoView`, not whatever the tap's own auto-scroll left behind (which
   * is what opening a card used to race against here).
   */
  const keyed = useRef(false);

  // A click on a card that is not the open one opens it rather than picking it:
  // after the arrow keys the card under a still pointer need not be the open one, and
  // a pick is not undoable. A mouse's click never picks at all (a double-click does,
  // `confirm`); a tap on the open card does, as a phone always has. Stable, because
  // `CardTile` is memoised on these props.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const phoneFannedRef = useRef(phone && fanned);
  phoneFannedRef.current = phone && fanned;
  /**
   * A click or a tap focuses the button it lands on — the platform's own doing, not this app's — and
   * on this host that `focus` event reaches `onFocus` BEFORE the click's own `onPick`/`pick` does,
   * which (through the unconditional `onFocus` below, there for Tab) opened whatever was tapped a step
   * early: by the time `pick` ran, `shown` already matched the tapped card, so a tap that should have
   * only OPENED a neighbour read as a second tap on an already-open one and picked it outright, after
   * one tap, not two. Set on the pointer's own down (bubbles up from the tile's button), read and
   * cleared by `onFocus`: a `focus` that follows a pointer down within the same gesture is that
   * side-effect, not a Tab key, and is skipped; one with no pointer down before it IS Tab, and still
   * moves `focus` the way it always did. Caught by `w90c-pack-fan.phone.spec.ts`.
   */
  const pointerFocusing = useRef(false);
  /**
   * Whether the press a click came from takes a card by taps: a phone's layout, whatever pointer it
   * has, or a touch anywhere. Otherwise it is a mouse's or a pen's, and a click only opens.
   */
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  const touchPress = useRef(false);
  // The tile stays silent, so opening a card never sounds like taking it.
  const pick = useCallback(
    (cardId: string) => {
      const at = cardsRef.current.findIndex((c) => c.cardId === cardId);
      if (shownRef.current !== null && at !== shownRef.current) {
        if (phoneFannedRef.current) keyed.current = true;
        setFocus(at);
      } else if (!phoneRef.current && !touchPress.current) {
        // The grid's cursor goes to the card clicked; the fan's open card is already it.
        if (shownRef.current === null) setFocus(at);
      } else if (onPick !== undefined) {
        playRole('ui.draft-pick');
        onPick(cardId);
      }
    },
    [onPick],
  );
  // A double-click is a mouse's pick. Two taps have already picked by the time one fires.
  const confirm = useCallback(
    (cardId: string) => {
      if (phoneRef.current || touchPress.current || onPick === undefined) return;
      playRole('ui.draft-pick');
      onPick(cardId);
    },
    [onPick],
  );

  // The pack's drags (`packDrag.ts`): the desktop fan's row pans, and a card someone may take lifts.
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const onLiftRef = useRef(onLift);
  onLiftRef.current = onLift;
  // A phone's carousel pans under a mouse too (Rally's frame is narrow on a desktop): a card per card's width, each
  // step scrolled to as an arrow key's is. A finger there still scrolls the row natively.
  const drag = usePackDrag({
    panStep: desktopFan?.step ?? (phoneFan === null ? null : phoneFan.cardW + PHONE_FAN_GAP),
    panTouch: !phone,
    lifts: !phone && !browsing && !disabled,
    open: () => shownRef.current ?? 0,
    onPan: (to) => {
      if (phoneFannedRef.current) keyed.current = true;
      setFocus(Math.max(0, Math.min(cardsRef.current.length - 1, to)));
    },
    // A drag is not a hover: the related row of the card it started on goes.
    onStart: () => setHovered(null),
    onOver: (over) => onLiftRef.current?.(over === undefined ? null : { over }),
    onDrop: (at, to, from) => {
      const card = cardsRef.current[at];
      if (card === undefined) return;
      playRole('ui.draft-pick');
      onPickRef.current?.(card.cardId, { to, from: { left: from.left, top: from.top, width: from.width, height: from.height } });
    },
  });
  // A card in the air goes back when its pack does, or when picking stops under it.
  const cancelDrag = drag.cancel;
  useEffect(() => cancelDrag, [packKey, disabled, cancelDrag]);
  const lifted = drag.lifted !== null && drag.lifted.at < cards.length ? drag.lifted : null;
  const liftLayer = lifted === null || root === null ? null : topLayerOf(root);

  // Enter picks the open card, or the grid's cursor; the arrows move it.
  const highlighted = fanned ? shown : cursor;
  useEffect(() => {
    const at = cursor ?? (phone && fanned ? shown : null);
    if (!keyed.current || at === null) return;
    keyed.current = false;
    if (phone && fanned) steering.current = at;
    root?.querySelector('.pack__slot[data-focused]')?.scrollIntoView?.({ block: 'nearest', inline: phone && fanned ? 'center' : 'nearest' });
  }, [cursor, shown, phone, fanned]);
  const leaning = cards[hovered ?? highlighted ?? -1]?.cardId ?? null;
  useEffect(() => onLean?.(leaning), [leaning, onLean]);
  const highlightedRef = useRef(highlighted);
  highlightedRef.current = highlighted;
  useEffect(() => {
    if (disabled || count === 0) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || typing(event.target)) return;
      if (event.key === 'Enter') {
        const at = highlightedRef.current;
        const card = at === null ? undefined : cardsRef.current[at];
        if (card === undefined || onPick === undefined) return;
        event.preventDefault();
        playRole('ui.draft-pick');
        onPick(card.cardId);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        keyed.current = true;
        const by = event.key === 'ArrowLeft' ? -1 : 1;
        setFocus((was) => (was === null && !fanned ? 0 : Math.max(0, Math.min(count - 1, (was ?? 0) + by))));
      } else if (!fanned && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        keyed.current = true;
        const by = event.key === 'ArrowUp' ? -cols : cols;
        // Past the top or bottom row the cursor stays put.
        setFocus((was) => (was === null ? 0 : was + by < 0 || was + by >= count ? was : was + by));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [disabled, count, fanned, cols, onPick]);

  // The wheel over the fan's box, off its cards, is the arrow keys: one card along per notch. A
  // trackpad's run of small deltas adds up to the same notch (`WHEEL_NOTCH_PX`), so a swipe steps a
  // card at a time rather than one per event. Over a card (or its related row) the wheel is the
  // inspector's, and the page's: a gesture that began there stays theirs, and one that began off a
  // card stays the fan's as the cards step under the pointer (`wheelLatch`). The phone carousel
  // scrolls itself, so only the desktop fan listens.
  const wheelFan = desktopFan !== null && !disabled && count > 0;
  useEffect(() => {
    if (!wheelFan || root === null) return;
    let travelled = 0;
    const fans = wheelLatch<boolean>();
    const onWheel = (event: WheelEvent): void => {
      if (event.defaultPrevented || event.ctrlKey) return;
      if (!fans(event, () => !(event.target instanceof Element && event.target.closest('.pack__slot, .pack__related') !== null))) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (delta === 0) return;
      event.preventDefault();
      const px = delta * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PX : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? WHEEL_PAGE_PX : 1);
      // A turn back the other way starts its own notch.
      travelled = Math.sign(travelled) === -Math.sign(px) ? px : travelled + px;
      if (Math.abs(travelled) < WHEEL_NOTCH_PX) return;
      const by = travelled > 0 ? 1 : -1;
      travelled = 0;
      setFocus((was) => Math.max(0, Math.min(count - 1, (was ?? 0) + by)));
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, [wheelFan, root, count]);

  if (cards.length === 0) {
    return (
      <div className="pack pack--empty" data-testid="pack" ref={measure}>
        <p className="pack__note">{emptyNote}</p>
      </div>
    );
  }

  const hoveredCard = hovered === null ? undefined : cards[hovered];
  // The related row is the desktop fan's hover feature: there is no hover on a phone, and no room
  // under a carousel card for one either.
  const related = desktopFan === null || browsing || hovered === null || hoveredCard === undefined ? null : { at: hovered, cards: relatedCards(hoveredCard) };

  return (
    <div
      className={`pack pack--${mode}`}
      data-testid="pack"
      data-layout={layout}
      data-card-count={cards.length}
      data-art-pending={artLoaded ? undefined : ''}
      data-step={burn ? 'burn' : undefined}
      data-placed={fanned && placed ? '' : undefined}
      ref={measure}
      style={style}
      {...drag.handlers}
      onPointerLeave={() => {
        setHovered(null);
        // The pointer's cursor goes with it: Enter never picks a card nobody is looking at.
        if (!fanned) setFocus(null);
      }}
    >
      {cards.map((card, i) => {
        // Only the desktop fan's absolute-positioned row windows cards past `FAN_SIDE`; the phone
        // carousel and both grids draw every card, in a row or a scroller.
        const x = desktopFan === null || shown === null ? null : fanX(desktopFan, i, shown, cards.length);
        const off = desktopFan !== null && x === null;
        // Off the row, but the next card past one of its ends: its edge shows, and a click opens it.
        const edge = off && desktopFan !== null && shown !== null ? fanEdgeX(desktopFan, i, shown, cards.length) : null;
        const at = x ?? edge;
        return (
          <div
            key={card.cardId}
            className="pack__slot"
            // Inspectable (the shared hover/long-press preview) in the grid, always — desktop or
            // phone — in a BROWSING fan's on-screen cards, and in a DESKTOP PICKING fan on its OPEN
            // card alone (2026-11-16: "hovering the currently viewed draft card should zoom
            // it to the size cards normally reach on hover" — the fan's own size tops out at
            // `MAX_CARD_H`, short of the shared inspector's hand-card size most of the time; this
            // reaches it for the one card being read, same as the grid already did). A picking fan's
            // OTHER on-screen cards stay uninspectable: the operator, 2026-10-19, on a duplicate
            // enlarged copy beside the open card. `desktopFan !== null` (not `!phone`) is the gate
            // this uses, not `!fanned`: a PHONE picking fan's open card stays uninspectable, same as
            // before this change — a stray MOUSE `pointerover` at mount (`hoverOff()` only ever disables
            // hover on `Board`'s own portrait switch, never on this screen's own narrower
            // `usePhoneLayout`) can still land on it despite `pointerType: 'touch'`'s own guard, which
            // is the exact regression `w90c-pack-fan.phone.spec.ts` caught when `!fanned` alone
            // (`desktopFan === null` for EVERY phone card, fan included) tagged a phone fan's cards
            // even while picking and the panel fired full-screen over the carousel.
            data-card-id={!fanned || (browsing && !off) || (desktopFan !== null && i === shown) ? `w${i}` : undefined}
            data-focused={highlighted === i ? '' : undefined}
            data-chosen={card.cardId === chosen ? '' : undefined}
            data-off={off ? '' : undefined}
            data-edge={edge === null ? undefined : ''}
            data-lifted={lifted?.at === i ? '' : undefined}
            onPointerDown={
              off
                ? undefined
                : (event) => {
                    pointerFocusing.current = true;
                    touchPress.current = event.pointerType === 'touch';
                  }
            }
            onFocus={
              off
                ? undefined
                : () => {
                    // See `pointerFocusing`'s own comment: a pointer-down's own focus is the click's to
                    // handle, through `pick`/`onPick`, not this Tab-key path's.
                    if (pointerFocusing.current) {
                      pointerFocusing.current = false;
                      return;
                    }
                    setFocus(i);
                  }
            }
            onPointerEnter={
              off
                ? undefined
                : () => {
                    if (drag.active()) return;
                    setHovered(i);
                    // A phone's carousel moves `focus` from the scroll position, not the pointer: a
                    // touch drag that passes over a neighbour must not steal the open card from under it.
                    if (!fanned) setFocus(i);
                  }
            }
            onPointerLeave={fanned ? () => setHovered((was) => (was === i ? null : was)) : undefined}
            style={
              at === null || shown === null
                ? undefined
                : // Position goes out as a custom property, not as `transform`, so the
                  // stylesheet keeps ownership of the transform (the open card's rise).
                  ({ '--fan-x': `${at.toFixed(1)}px`, zIndex: fanLayer(i, shown, cards.length) } as CSSProperties)
            }
          >
            <CardTile card={card} onPick={fanned || !browsing ? pick : undefined} onConfirm={browsing ? undefined : confirm} disabled={disabled} pickRole={null} burn={burn} />
          </div>
        );
      })}
      {/* The hovered card's back face, tokens and meld cards, in a row under it. */}
      {desktopFan !== null && shown !== null && related !== null && (
        <RelatedRow cards={related.cards} anchor={root} place={relatedPlace(desktopFan, related.at, shown, cards.length, box.width, related.cards.length)} />
      )}
      {/* The lifted card's copy, following the pointer in the screen's top layer; its slot stays, dimmed. */}
      {lifted !== null &&
        liftLayer !== null &&
        createPortal(
          <div
            className="pack__ghost"
            data-testid="pack-ghost"
            data-over={lifted.over ?? undefined}
            style={
              {
                left: `${(lifted.left - liftLayer.getBoundingClientRect().left).toFixed(1)}px`,
                top: `${(lifted.top - liftLayer.getBoundingClientRect().top).toFixed(1)}px`,
                '--card-w': `${lifted.width.toFixed(1)}px`,
                '--card-h': `${lifted.height.toFixed(1)}px`,
              } as CSSProperties
            }
          >
            <CardTile card={cards[lifted.at]!} burn={burn} />
          </div>,
          liftLayer,
        )}
    </div>
  );
}

/**
 * The draft rope (wave 83 D3): a fuse along the top of the pack that burns down
 * through the last third of the pick, drawn from the server's deadline
 * (`draft/rope.ts`). Each envelope re-anchors the deadline on the page's clock
 * and the burn is one Web Animation seeked to it, so the fuse is empty exactly
 * when the server picks. `waiting` before the burn (drawn as nothing),
 * `burning` through it, `urgent` for its last seconds, `out` at zero.
 */
export function PickRope({ timer, pickKey }: { timer: { totalMs: number; msLeft: number }; pickKey: string }) {
  // Anchored once per envelope: a re-render with the same timer is not news.
  const clock = useMemo(() => ropeClock(timer, performance.now()), [timer]);
  const [state, setState] = useState<RopeState>(() => ropeState(clock, performance.now()));
  useEffect(() => {
    let next: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      const now = performance.now();
      setState(ropeState(clock, now));
      const left = clock.endsAt - now;
      const ahead = [left - burnMs(clock), left - ROPE_URGENT_MS, left].filter((ms) => ms > 0);
      if (ahead.length > 0) next = setTimeout(tick, Math.min(...ahead));
    };
    tick();
    return () => clearTimeout(next);
  }, [clock]);
  const fuse = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = fuse.current;
    if (el === null) return;
    const burn = animate(el, prefersReducedMotion() ? fuseFadeKeyframes() : fuseKeyframes(), { duration: burnMs(clock), fill: 'both', easing: 'linear' });
    // The burn's start, `burnMs` before the deadline, as wall-clock ms.
    fromClock(burn, performance.timeOrigin + clock.endsAt - burnMs(clock));
    return burn.cancel;
  }, [clock, pickKey]);
  return (
    <div className="pick-rope" data-testid="pick-rope" data-state={state} aria-hidden="true">
      <div key={pickKey} ref={fuse} className="pick-rope__fuse" />
    </div>
  );
}


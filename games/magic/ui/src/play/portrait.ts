/**
 * The portrait switch (wave 89, Settled 1): a phone held upright gets the new
 * board; desktop and a phone held sideways keep today's, unchanged.
 *
 * The condition is exactly "viewport ≤ 600 CSS px wide AND taller than wide" —
 * `(orientation: portrait)` already means "taller than wide" (it is computed
 * from the viewport's own aspect ratio, not a sensor), so there is no second
 * check to keep in sync with it. No other breakpoint, and no user-agent
 * sniffing: a desktop window squeezed narrow and tall also gets this layout,
 * which is correct — the condition is the viewport's shape, not the device.
 *
 * `usePortraitLayout` is the one way anything in this tree learns the
 * viewport's shape. Mounting it is also what INSTALLS the switch: its
 * subscription sets `document.documentElement.dataset.layout = 'portrait'`
 * while the media query matches and deletes the attribute while it does not,
 * so `:root[data-layout="portrait"]` is live the moment `Board` mounts, and
 * every lane's CSS keys off that attribute from the first commit — B, C and D
 * never call this hook themselves. A host with no `matchMedia` (a bare test
 * DOM that has not called `ensureMatchMedia`, `../chrome/matchMedia.ts`)
 * reports "not portrait" and installs nothing, the same fallback
 * `@hadoku/ui-shell/motion`'s `prefersReducedMotion` uses.
 *
 * The board's portrait behaviour is here too, the hooks `Board` mounts while it is on: each lane's
 * scroll and fit (`usePortraitLanes`), the hand's peek (`usePortraitHandPeek`) and the zoom
 * (`usePortraitZoom`).
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { measureEdgeCue } from '@hadoku/game-ui/components/edgeCue.ts';
import { eventTarget } from '@hadoku/game-ui/dom.ts';
import { uiPx } from '@hadoku/ui-shell/settings';

import { onCardWidthsChanged } from './card-size.ts';

/** Settled 1's condition, verbatim. */
export const PORTRAIT_MEDIA_QUERY = '(max-width: 600px) and (orientation: portrait)';

function hasMatchMedia(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

/** Sets or clears the switch `data-layout="portrait"` reads, nothing else — never reads it back. */
function applyLayoutAttribute(portrait: boolean): void {
  if (typeof document === 'undefined') return;
  if (portrait) document.documentElement.dataset.layout = 'portrait';
  else delete document.documentElement.dataset.layout;
}

/**
 * How many live subscribers currently want the attribute kept — a reference count, not a boolean,
 * because `useSyncExternalStore` calls `subscribe` once per mounted consumer. Today that is `Board`
 * alone, but the count is what makes a SECOND consumer safe later: the attribute is cleared only once
 * the LAST subscriber unsubscribes, never just because any one of them unmounted first.
 */
let activeSubscribers = 0;

function subscribe(onStoreChange: () => void): () => void {
  if (!hasMatchMedia()) return () => undefined;
  const mql = window.matchMedia(PORTRAIT_MEDIA_QUERY);
  activeSubscribers += 1;
  applyLayoutAttribute(mql.matches);
  const onChange = (): void => {
    applyLayoutAttribute(mql.matches);
    onStoreChange();
  };
  mql.addEventListener('change', onChange);
  return () => {
    mql.removeEventListener('change', onChange);
    activeSubscribers -= 1;
    /*
     * Settled 10: landscape, desktop, draft and the room screens are out of
     * scope and must never carry this attribute. `Board` unmounting (leaving
     * a match) is exactly how a player gets from "in a match, portrait" to
     * "back in the room" without a reload — and without this, the switch's
     * OWN listener going away left `data-layout="portrait"` on `<html>`
     * behind it, so the lobby inherited the match's layout.
     */
    if (activeSubscribers <= 0) applyLayoutAttribute(false);
  };
}

function getSnapshot(): boolean {
  if (!hasMatchMedia()) return false;
  return window.matchMedia(PORTRAIT_MEDIA_QUERY).matches;
}

/** Server/no-DOM snapshot: never portrait. */
function getServerSnapshot(): boolean {
  return false;
}

/**
 * Whether the board is in portrait layout right now, kept live across every
 * viewport change. Mounting this hook anywhere is what installs the switch
 * (see module doc) — `Board` calls it unconditionally, once, near its top.
 */
export function usePortraitLayout(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/**
 * The zoom contract (§A.5): A owns the board's zoom value and dispatches this
 * event on `window` whenever it changes; B's action-bar pill (`zoom-pill`)
 * reads it to draw the live percentage and to ask for it back to 1×. Nobody
 * else writes the board's zoom — a reader that wants to CHANGE it dispatches
 * through the board's own gesture (pinch, double-tap), not this event.
 */
export const ZOOM_EVENT = 'cardtable:zoom';

/** `CustomEvent<ZoomEventDetail>`'s `detail`, carried by every `cardtable:zoom` dispatch. */
export interface ZoomEventDetail {
  /** The board's current zoom factor: 1 is unzoomed, `ZOOM_MAX` is as far in as the board goes. */
  readonly zoom: number;
}

/** Settled 4's bounds: the minimum always shows 3 cards per lane row, the maximum is the prototype's own ceiling. */
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 2.4;

/** `zoom`, kept inside `[ZOOM_MIN, ZOOM_MAX]` — the one place either bound is spelled out. */
export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** Dispatched on `window` every time the board's own zoom value changes (see `ZOOM_EVENT`'s doc). */
export function dispatchZoomEvent(zoom: number): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ZoomEventDetail>(ZOOM_EVENT, { detail: { zoom } }));
}

/**
 * The other half of the zoom contract: B's `zoom-pill` asks the board for 1× by dispatching THIS
 * (no `detail` — there is nothing to say but "go back to 1") on `window`, rather than writing the
 * board's zoom itself. `Board.tsx`'s own pinch/double-tap installer (`usePortraitZoom`) is the one
 * listener for it, and answers by running the same focal-point-preserving `zoomTo` the gestures use,
 * anchored on the board's own centre, then telling `ZOOM_EVENT` the new value back out as usual.
 */
export const ZOOM_RESET_EVENT = 'cardtable:zoom-reset';

/**
 * The other zoom control besides pinch: the ⋯ sheet's − and + ask the board to step its zoom by
 * `detail.by` (a factor added to the current one), on `window` — the board's `usePortraitZoom` is
 * the one listener, and answers through the same centre-anchored `zoomTo` the reset uses.
 */
export const ZOOM_STEP_EVENT = 'cardtable:zoom-step';

/** `CustomEvent<ZoomStepDetail>`'s `detail`, carried by every `cardtable:zoom-step` dispatch. */
export interface ZoomStepDetail {
  readonly by: number;
}

/** Asks the board for 1× (`ZOOM_RESET_EVENT`). */
export function dispatchZoomReset(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(ZOOM_RESET_EVENT));
}

/** Asks the board to step its zoom by `by` (`ZOOM_STEP_EVENT`). */
export function dispatchZoomStep(by: number): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ZoomStepDetail>(ZOOM_STEP_EVENT, { detail: { by } }));
}

/**
 * A count drawn in a chip's zone button: exact below 1000, then whole thousands, rounded down
 * (`1k`, `12k`), so a four-digit count is two glyphs and three buttons fit a 360px phone's chip. The
 * exact number stays in the button's accessible name.
 */
export function compactCount(n: number): string {
  return n < 1000 ? String(n) : `${Math.floor(n / 1000)}k`;
}

/** What `portraitLaneFit` reads off one permanents lane, every length in CSS px. */
export interface LaneGeometry {
  /** The lane's own content box, as `clientWidth`/`clientHeight` read it. */
  readonly width: number;
  readonly height: number;
  /** The lane's end padding, the gap between cards, and the next card's peek (`portrait.css`'s three tokens). */
  readonly pad: number;
  readonly gap: number;
  readonly peek: number;
  /** The room reserved above a resting card for a card that rises (`--portrait-rise`), and the board's zoom. */
  readonly rise: number;
  readonly zoom: number;
  /** How many piles the lane draws. */
  readonly count: number;
}

/** The ceiling a sparse lane's card grows to, as a multiple of the 3-across width. */
export const LANE_GROW_MAX = 1.25;
/** The smallest card two rows may draw, as a multiple of the 3-across width; under it the lane stays one row and scrolls. */
export const LANE_TWO_ROW_MIN = 0.62;
/** A lane wraps to two rows from this many piles. */
export const LANE_TWO_ROW_FROM = 5;

/**
 * How big a permanents lane draws its cards, as `k`, a multiple of the lane's 3-across width (the
 * `--card-w` formula in `portrait.css`, which this mirrors and only ever scales), and in how many
 * rows. A lane of one to three piles grows its cards to fill the lane's width and height, up to
 * `LANE_GROW_MAX`; a lane of four stays at 1 and scrolls; a lane of five or more wraps to two rows
 * when two rows still draw cards at least `LANE_TWO_ROW_MIN` of the 3-across width.
 */
export function portraitLaneFit(g: LaneGeometry): { k: number; rows: 1 | 2 } {
  const cw0 = ((g.width - 2 * g.pad - 2 * g.gap - g.peek) / 3) * g.zoom;
  if (cw0 <= 0 || g.count === 0) return { k: 1, rows: 1 };
  const tall = (h: number): number => (h * 63) / 88;
  const free = g.height - g.rise;
  if (g.count >= LANE_TWO_ROW_FROM) {
    const two = tall((free - g.gap) / 2);
    if (two >= cw0 * LANE_TWO_ROW_MIN) {
      const across = (g.width - 2 * g.pad - 3 * g.gap - g.peek) / 3.4;
      return { k: Math.min(two, across) / cw0, rows: 2 };
    }
  }
  if (g.count > 3) return { k: 1, rows: 1 };
  const byW = (g.width - 2 * g.pad - (g.count - 1) * g.gap) / g.count;
  const k = Math.min(tall(free) / cw0, byW / cw0, LANE_GROW_MAX);
  return { k: Math.max(1, k), rows: 1 };
}

/**
 * Portrait's lanes (Settled 3): a sliver of the next card and an edge cue show there is more. The
 * cue is the edge fade with a chevron in it, `‹` or `›`, pointing the way the lane scrolls (the
 * operator, 2026-11-02: "i would prefer if there was a '>' or '<' for which direction the extra cards
 * are so i know what direction to scroll in"). It is the platform's edge cue (`edgeCue.ts`, which the
 * pod's seats and bracket draw too): a lane has the class `edge-cue` in portrait only, and
 * `measureEdgeCue` toggles its two edges; `portrait.css` gives it the lane's padding and gap.
 */
/** `portrait.css`'s `--portrait-peek`, and the rise a permanents lane reserves (`--portrait-rise`: 6% of the card's height plus 10px). */
const PORTRAIT_PEEK_PX = 22;
const PORTRAIT_RISE = 0.06;
const PORTRAIT_RISE_PX = 10;
/** A raised hand's padding above and below its cards (`portrait.css`'s raised `padding-top` and its foot). */
const PORTRAIT_HAND_UP_PAD_PX = 20;

function measurePortraitLane(lane: HTMLUListElement): void {
  // `portrait.css`'s own `--card-w` reads this directly: the lane's own visible content width,
  // measured here rather than through a CSS size container (see that file's doc for the two
  // container-query attempts this replaced, and why both resolved to the wrong number).
  const laneW = `${lane.clientWidth}px`;
  if (lane.style.getPropertyValue('--portrait-lane-w') !== laneW) lane.style.setProperty('--portrait-lane-w', laneW);
  const piles = lane.querySelectorAll(':scope > li.board-card').length;
  /*
   * A permanents lane scales that card by `--portrait-lane-k` and wraps by `data-rows`
   * (`portraitLaneFit`): bigger while it holds three piles or fewer, two rows from five. The fit reads
   * the lane's own box, which never depends on the scale (`portrait.css` sizes the lane by the
   * unscaled card), so writing it cannot move what it measured. The hand never wraps: it is one row
   * that scrolls (the operator, 2026-11-06, of a hand drawn in two rows: "it seems like it wants to
   * allow scrolling left/right but the hand is being displayed in two rows which is unexpected").
   */
  const style = getComputedStyle(lane);
  const zoom = Number.parseFloat(style.getPropertyValue('--portrait-zoom')) || 1;
  const pad = Number.parseFloat(style.paddingLeft) || 0;
  const gap = Number.parseFloat(style.columnGap) || 0;
  const peek = uiPx(PORTRAIT_PEEK_PX, lane);
  const cw0 = ((lane.clientWidth - 2 * pad - 2 * gap - peek) / 3) * zoom;
  if (lane.dataset.testid?.endsWith('-permanents') === true) {
    const rise = (cw0 * 88 * PORTRAIT_RISE) / 63 + uiPx(PORTRAIT_RISE_PX, lane);
    const fit = portraitLaneFit({ width: lane.clientWidth, height: lane.clientHeight, pad, gap, peek, rise, zoom, count: piles });
    const k = fit.k.toFixed(3);
    if (lane.style.getPropertyValue('--portrait-lane-k') !== k) lane.style.setProperty('--portrait-lane-k', k);
    if (lane.dataset.rows !== String(fit.rows)) lane.dataset.rows = String(fit.rows);
  } else if (lane.dataset.testid === 'lane-my-hand') {
    /*
     * The raised hand's height, `portrait.css`'s and the dock's (a question about the hand stands on it):
     * one card's height and its padding. Measured off the lane, not read back from a CSS length (the UI
     * scale's `calc(…)` parses to NaN).
     */
    const upH = `${Math.round((cw0 * 88) / 63 + uiPx(PORTRAIT_HAND_UP_PAD_PX, lane))}px`;
    if (document.documentElement.style.getPropertyValue('--portrait-hand-up-h') !== upH) document.documentElement.style.setProperty('--portrait-hand-up-h', upH);
  }
  measureEdgeCue(lane);
}

/**
 * Every lane scroller under `root` — the four board lanes AND the hand (the operator: "use a
 * similar scrolling carousel" for the hand too) — found by the SAME `data-testid` the contract
 * table already names, so adding the hand here needed no second query and no second installer.
 */
function portraitLanesIn(root: HTMLElement): HTMLUListElement[] {
  return [...root.querySelectorAll<HTMLUListElement>('[data-testid^="lane-"]')];
}

/** Removes the scroll listener of every lane in `listened` that is not one of `kept`. */
function letGoOfLanes(listened: Map<HTMLUListElement, () => void>, kept: ReadonlySet<HTMLUListElement>): void {
  for (const [lane, onScroll] of listened) {
    if (kept.has(lane)) continue;
    lane.removeEventListener('scroll', onScroll);
    listened.delete(lane);
  }
}

export function usePortraitLanes(root: { readonly current: HTMLElement | null }, enabled: boolean): void {
  /** Each lane listened to, with its scroll listener: a lane that left the board, or every lane once portrait is off, is let go. */
  const attached = useRef(new Map<HTMLUListElement, () => void>());
  // Re-measured after every commit the board makes while portrait is on — a card arriving or
  // leaving changes a lane's own scrollWidth without resizing the lane's own box, so nothing a
  // ResizeObserver watches fires for it on its own.
  useLayoutEffect(() => {
    const el = root.current;
    const lanes = el === null || !enabled ? [] : portraitLanesIn(el);
    letGoOfLanes(attached.current, new Set(lanes));
    for (const lane of lanes) {
      if (!attached.current.has(lane)) {
        const onScroll = (): void => measurePortraitLane(lane);
        attached.current.set(lane, onScroll);
        lane.addEventListener('scroll', onScroll, { passive: true });
      }
      measurePortraitLane(lane);
    }
  });
  useLayoutEffect(() => {
    const listened = attached.current;
    return () => letGoOfLanes(listened, new Set());
  }, []);
  useEffect(() => {
    if (!enabled) return undefined;
    const onResize = (): void => {
      const el = root.current;
      if (el === null) return;
      for (const lane of portraitLanesIn(el)) measurePortraitLane(lane);
    };
    window.addEventListener('resize', onResize);
    // A card width that moved without a commit or a window resize (a zoom, the UI scale).
    const unsubscribe = onCardWidthsChanged(onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      unsubscribe();
    };
  }, [root, enabled]);
}

/**
 * Portrait's hand: a 46px peek of its cards' tops that rises over the board's lower lanes on a touch
 * (the operator, 2026-11-05, Mockup 2). The touch that raises it is the hand's alone — no card reads,
 * plays or lifts from it — so a tap on the peek raises the hand and nothing else; the cards answer
 * the touches after it. A press anywhere else on the board lowers it again and does whatever it does
 * there. A question about the hand (`asked`: the opening Keep/Mulligan, a card in hand to pick) raises
 * it as it opens. Returns whether it is raised; `Board` writes that as `data-hand-raised`.
 */
export function usePortraitHandPeek(root: { readonly current: HTMLElement | null }, enabled: boolean, asked: boolean): boolean {
  const [raised, setRaised] = useState(false);
  const raisedNow = useRef(raised);
  raisedNow.current = raised;
  useEffect(() => {
    if (enabled && asked) setRaised(true);
  }, [enabled, asked]);
  useEffect(() => {
    const board = root.current;
    if (board === null || !enabled) return undefined;
    let swallowClick = false;
    const inHand = (target: EventTarget | null): boolean => target instanceof Element && target.closest('[data-testid="lane-my-hand"]') !== null;
    const onDown = (event: PointerEvent): void => {
      swallowClick = false;
      if (inHand(event.target)) {
        if (raisedNow.current) return;
        event.stopPropagation();
        swallowClick = true;
        setRaised(true);
        return;
      }
      if (raisedNow.current) setRaised(false);
    };
    const onClick = (event: Event): void => {
      if (!swallowClick) return;
      swallowClick = false;
      event.stopPropagation();
      event.preventDefault();
    };
    board.addEventListener('pointerdown', onDown, true);
    board.addEventListener('click', onClick, true);
    return () => {
      board.removeEventListener('pointerdown', onDown, true);
      board.removeEventListener('click', onClick, true);
    };
  }, [root, enabled]);
  return enabled && raised;
}

/**
 * Portrait's zoom (Settled 4, §A.5): pinch and double-tap-on-empty-table, both through the prototype's
 * own `zoomTo` — the pointer's (or the two fingers' midpoint's) fraction along the board's own scroll
 * and each lane's own scroll is held fixed across the zoom, so the card under the gesture stays under
 * it. `--portrait-zoom` lives on the board element itself (an inline style beats the root token for
 * everything under it), and every change is told to `window` via `dispatchZoomEvent` — B's `zoom-pill`
 * listens for `cardtable:zoom` rather than reading the CSS variable, which script cannot observe.
 */
function currentPortraitZoom(board: HTMLElement): number {
  const read = Number.parseFloat(getComputedStyle(board).getPropertyValue('--portrait-zoom'));
  return Number.isFinite(read) && read > 0 ? read : 1;
}

function zoomPortraitTo(board: HTMLElement, lanes: readonly HTMLUListElement[], zoom: number, cx: number, cy: number): void {
  const z = clampZoom(zoom);
  const boardScrollHeight = board.scrollHeight || 1;
  const fy = (board.scrollTop + cy) / boardScrollHeight;
  const laneFx = lanes.map((lane) => ({ lane, fx: (lane.scrollLeft + cx) / (lane.scrollWidth || 1) }));
  board.style.setProperty('--portrait-zoom', z.toFixed(3));
  // Zoomed in, the board is taller than the screen and scrolls up and down (`portrait.css`).
  board.toggleAttribute('data-zoomed', z > 1.001);
  board.scrollTop = fy * board.scrollHeight - cy;
  for (const { lane, fx } of laneFx) lane.scrollLeft = fx * lane.scrollWidth - cx;
  for (const lane of lanes) measurePortraitLane(lane);
  dispatchZoomEvent(z);
}

export function usePortraitZoom(root: { readonly current: HTMLElement | null }, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const board = root.current;
    if (board === null) return undefined;
    let pinch: { d: number; z: number; cx: number; cy: number } | null = null;
    const onTouchStart = (event: TouchEvent): void => {
      if (event.touches.length !== 2) return;
      const [a, b] = event.touches;
      if (a === undefined || b === undefined) return;
      const rect = board.getBoundingClientRect();
      pinch = {
        d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        z: currentPortraitZoom(board),
        cx: (a.clientX + b.clientX) / 2 - rect.left,
        cy: (a.clientY + b.clientY) / 2 - rect.top,
      };
    };
    const onTouchMove = (event: TouchEvent): void => {
      if (pinch === null || event.touches.length !== 2) return;
      const [a, b] = event.touches;
      if (a === undefined || b === undefined) return;
      event.preventDefault();
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      zoomPortraitTo(board, portraitLanesIn(board), (pinch.z * d) / pinch.d, pinch.cx, pinch.cy);
    };
    const onTouchEnd = (event: TouchEvent): void => {
      if (event.touches.length < 2) pinch = null;
    };
    let lastTap = 0;
    const onClick = (event: globalThis.MouseEvent): void => {
      const target = eventTarget(event);
      if (target instanceof Element && target.closest('.board-card, button, .seat-chip, [data-player-face]') !== null) return;
      const now = Date.now();
      if (now - lastTap < 320) {
        const rect = board.getBoundingClientRect();
        const z = currentPortraitZoom(board);
        zoomPortraitTo(board, portraitLanesIn(board), z > 1.2 ? 1 : 1.7, event.clientX - rect.left, event.clientY - rect.top);
        lastTap = 0;
      } else {
        lastTap = now;
      }
    };
    /*
     * B's `zoom-pill` asks for 1× by dispatching `ZOOM_RESET_EVENT` on `window` (`portrait.ts`'s
     * doc) rather than writing the board's zoom itself — answered the same way the pinch/double-tap
     * gestures above are, anchored on the board's own centre so nothing jumps.
     */
    const onZoomReset = (): void => {
      const rect = board.getBoundingClientRect();
      zoomPortraitTo(board, portraitLanesIn(board), 1, rect.width / 2, rect.height / 2);
    };
    // The ⋯ sheet's − and +: the same centre-anchored zoom, by a step.
    const onZoomStep = (event: Event): void => {
      const by = (event as CustomEvent<ZoomStepDetail>).detail?.by;
      if (typeof by !== 'number' || !Number.isFinite(by)) return;
      const rect = board.getBoundingClientRect();
      zoomPortraitTo(board, portraitLanesIn(board), currentPortraitZoom(board) + by, rect.width / 2, rect.height / 2);
    };
    board.addEventListener('touchstart', onTouchStart, { passive: true });
    board.addEventListener('touchmove', onTouchMove, { passive: false });
    board.addEventListener('touchend', onTouchEnd);
    board.addEventListener('click', onClick);
    window.addEventListener(ZOOM_RESET_EVENT, onZoomReset);
    window.addEventListener(ZOOM_STEP_EVENT, onZoomStep);
    return () => {
      board.removeEventListener('touchstart', onTouchStart);
      board.removeEventListener('touchmove', onTouchMove);
      board.removeEventListener('touchend', onTouchEnd);
      board.removeEventListener('click', onClick);
      window.removeEventListener(ZOOM_RESET_EVENT, onZoomReset);
      window.removeEventListener(ZOOM_STEP_EVENT, onZoomStep);
    };
  }, [root, enabled]);
}

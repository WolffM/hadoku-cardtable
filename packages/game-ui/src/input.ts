/*
 * Click, drag and touch on a game's board: when a press becomes a drag (the slops), whether a finger
 * made it and whether the browser may pan it, the click a claimed press leaves behind, what a touch is
 * over as it moves, and where a press may start a text selection. Every board gesture measures in
 * client coordinates.
 */
import type { Point } from '@hadoku/ui-shell/motion';

import { eventTarget, hitAt } from './dom.ts';

/**
 * How far the pointer must travel before a press is a DRAG (or a box-draw) rather than a click: every
 * press-drag on the table and in a prompt, and the drift that cancels a long-press. Below it the
 * element's own button handles the click.
 */
export const DRAG_SLOP_PX = 6;

/** Whether the pointer has travelled from `press` to `at` far enough to be a drag: `px` away or further. */
export function pastSlop(press: Point, at: Point, px = DRAG_SLOP_PX): boolean {
  return Math.hypot(at.x - press.x, at.y - press.y) >= px;
}

/**
 * `pastSlop` for a touch press the browser may pan sideways (`touch-action: pan-x`, a hand carousel): it
 * becomes the board's drag only once it is past the slop AND upward AND more vertical than horizontal.
 * Anything else is the browser's pan to take, with a `pointercancel`.
 */
export function pastSlopUpward(press: Point, at: Point): boolean {
  const up = press.y - at.y;
  return pastSlop(press, at) && up > 0 && up > Math.abs(at.x - press.x);
}

/**
 * The same for a card in a sideways-panning row: past the slop and more vertical than horizontal, up or
 * down — what the browser itself leaves a `pan-x` element, so a card carried toward a target off to its
 * side is still the board's. Only a hand card must go up (it plays).
 */
export function pastSlopAcross(press: Point, at: Point): boolean {
  return pastSlop(press, at) && Math.abs(press.y - at.y) >= Math.abs(at.x - press.x);
}

/** A press by a finger or a pen: the browser may pan it, and no box is ever drawn by one. */
export function byFinger(event: PointerEvent): boolean {
  return event.pointerType === 'touch' || event.pointerType === 'pen';
}

/**
 * Whether the browser may pan a touch press on `node` sideways: the nearest element at or above it that
 * sets a `touch-action` names `pan-x` — a sideways row's card, or the row itself between its cards.
 */
export function pansSideways(node: EventTarget | null): boolean {
  for (let el = node instanceof Element ? node : null; el !== null; el = el.parentElement) {
    const action = getComputedStyle(el).touchAction;
    if (action !== '' && action !== 'auto') return action.includes('pan-x');
  }
  return false;
}

/**
 * The native `click` a resolved press leaves behind, swallowed once: `arm` it
 * when a press is claimed, `reset` it at the top of every fresh press (a press
 * that never produced a click must not eat an unrelated later one), and hang
 * `swallow` as a CAPTURE-phase click listener, so it runs before React's own
 * delegated handler — and the element's `onClick` — ever sees the click.
 *
 * Only a pointer's click is a press's own (`detail` ≥ 1). A drag that ends over
 * another element leaves no click, so the latch can stay armed until the next
 * press; a keyboard press or a programmatic click (`detail` 0) in that gap is
 * never the drag's, and goes through.
 */
export interface ClickLatch {
  /** `by`: the branch that claimed the press, said again when its click is swallowed. */
  arm(by: string): void;
  reset(): void;
  /** The branch whose click this swallowed, or null when it let the click through. */
  swallow(event: Pick<MouseEvent, 'preventDefault' | 'stopPropagation' | 'detail'>): string | null;
}

export function clickLatch(): ClickLatch {
  let armed: string | null = null;
  return {
    arm: (by) => {
      armed = by;
    },
    reset: () => {
      armed = null;
    },
    swallow: (event) => {
      const by = armed;
      if (by === null || event.detail === 0) return null;
      armed = null;
      event.preventDefault();
      event.stopPropagation();
      return by;
    },
  };
}

/** How long a wheel goes quiet before its next event starts a new gesture. */
export const WHEEL_GESTURE_GAP_MS = 250;

/**
 * Whose a wheel gesture is, decided by its first event and kept until the wheel goes quiet
 * (`gapMs`), as a browser latches a scroll to the scroller it began in. A list that scrolls from
 * the space between its cards, while a card's own wheel turns its faces, needs it: a scroll that
 * began between cards slides a card under the still pointer, and without the latch the next event
 * would be that card's and the scroll would stop dead, or worse, turn the card.
 */
export type WheelLatch<T> = (event: Pick<WheelEvent, 'timeStamp'>, decide: () => T) => T;

export function wheelLatch<T>(gapMs = WHEEL_GESTURE_GAP_MS): WheelLatch<T> {
  let last = -Infinity;
  let owner: T;
  return (event, decide) => {
    if (event.timeStamp - last > gapMs) owner = decide();
    last = event.timeStamp;
    return owner;
  };
}

/**
 * What is under a pointer's CURRENT position, for a move or a release listened for on `window` — never a
 * press, whose own target already is where it is.
 *
 * A mouse's events retarget as it moves, so the event's own target is the element under it. A touch's
 * synthesized pointer events do not: every event of one touch names the element it first hit, so a touch's
 * move and release would always read as over the press's own origin. `hitAt` in `scope` is the real hit
 * test a mouse's retargeting gives for free; only touch needs it asked for.
 */
export function retarget(scope: Document | ShadowRoot, event: PointerEvent): EventTarget | null {
  if (event.pointerType !== 'touch') return eventTarget(event);
  return hitAt(scope, event.clientX, event.clientY) ?? eventTarget(event);
}

/*
 * A press on the board selects text only when it lands ON text. A press on the board's empty space is
 * one no gesture claims, so the browser's own default runs: it anchors a selection at the nearest text
 * and a drag extends it across the names and anything else in the way. A `user-select: none` written once
 * a gesture passes the slop is too late, and a static one on the whole board would also take a name's
 * own selection away.
 *
 * So the selection is refused where it begins: `selectstart`, the event the browser fires before it
 * starts one, is cancelled unless the press that began it landed inside a run of text (or in a text
 * field). Every press on the board, claimed by a gesture or not, is held to the same rule.
 */

/** The press point is over a text node's own glyph boxes, not merely nearest to one. */
function pointOnText(doc: Document, x: number, y: number): boolean {
  const node = doc.caretPositionFromPoint?.(x, y)?.offsetNode ?? doc.caretRangeFromPoint?.(x, y)?.startContainer ?? null;
  if (node === null || node.nodeType !== Node.TEXT_NODE) return false;
  const range = doc.createRange();
  range.selectNodeContents(node);
  return Array.from(range.getClientRects()).some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
}

const isTextField = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])') !== null;

/** Install the rule on `canvas`; returns its teardown. */
export function guardTextSelection(canvas: HTMLElement): () => void {
  const view = canvas.ownerDocument.defaultView ?? window;
  /** Whether the press now held may start a selection; `null` while no press is held. */
  let mayselect: boolean | null = null;

  const onDown = (event: PointerEvent): void => {
    mayselect = isTextField(event.target) || pointOnText(canvas.ownerDocument, event.clientX, event.clientY);
  };
  const onUp = (): void => {
    mayselect = null;
  };
  const onSelectStart = (event: Event): void => {
    if (mayselect === false) event.preventDefault();
  };

  canvas.addEventListener('pointerdown', onDown, true);
  canvas.addEventListener('selectstart', onSelectStart);
  view.addEventListener('pointerup', onUp, true);
  view.addEventListener('pointercancel', onUp, true);
  return () => {
    canvas.removeEventListener('pointerdown', onDown, true);
    canvas.removeEventListener('selectstart', onSelectStart);
    view.removeEventListener('pointerup', onUp, true);
    view.removeEventListener('pointercancel', onUp, true);
  };
}

/*
 * The hand reorder. Operator: *"cannot reorder items in hand. and this needs
 * a much smoother animation when it is done. also when cards are picked up
 * and reordered it should be visible to the opponent as well."*
 *
 * Before this, a hand card Forge offered started `install.ts`'s cast gesture
 * on the very first press, so a reorder was reachable only on a card Forge
 * was not offering (`useArrangeDrag.ts`'s `useArrangeDrag`, which now never arranges
 * a hand card at all, so the press always reaches here first). Now EVERY press on
 * the viewer's own hand card, offered or not, is this gesture, and
 * `install.ts` keeps reusing its own existing `drag`/`resolveLift` machinery
 * end to end — this module supplies only what is NEW: the hand's own
 * geometry, the board sizing, the FLIP, and the bridge into `arrangement-store.ts`'s
 * arrangement store and `presence.ts`'s wire.
 *
 * ## Which gesture a press becomes
 *
 * `install.ts` still sets `drag.lifted = true` at the press, exactly as the
 * old cast-from-hand branch did (so a plain click still ARMS the gesture —
 * `DragState.held`'s own doc comment — rather than this module inventing a
 * second click-arm state machine). What is new is WHERE that press is read
 * from: every own-hand card, not only an offered one (`handCardPress`, called
 * from `install.ts`'s `onPointerDown` ahead of the arrangement stand-down).
 *
 * While the pointer stays over the viewer's own hand, `install.ts`'s move
 * handler calls into this module instead of `./cast.ts`'s drop cues
 * (`updateHandIndicator`): the lifted card keeps following the pointer,
 * already board-sized from the press (`./cast.ts`'s `drawCastLift` itself
 * pins `--card-w` to the viewer's own battlefield the moment a card lifts —
 * this module does not read or write that property at all), and the row's
 * own `data-arrange-indicator`/`data-arrange-target` marks (`Board.tsx`'s
 * `zones.css`, already drawn for the battlefield's own rearrange) preview
 * where it would land. The moment the pointer leaves the hand, `install.ts`
 * falls back to the cast gesture's own cues — the handoff is that mode
 * change, nothing more, because the press, the lift and the element being
 * dragged never stop being the same ones.
 *
 * ## Committing
 *
 * A release back inside the hand (`install.ts`'s `resolveLift`, its own
 * `overHome(node, 'hand')` branch) calls
 * `commitHandReorder`: `arrangement-store.ts`'s `commitHandMove` writes the
 * new order into the arrangement store (never Forge — nothing is sent),
 * `presence.ts`'s `queueHandMove` tells the other seat which two INDICES
 * swapped (never an id, never a name), and every hand `<li>` whose box moved
 * — the dragged one included — glides there (`flipHand`, the motion kit's
 * `flip`): from the box it was drawn in to its new one, unless motion is
 * reduced, when it simply takes its place.
 *
 * A release outside the hand is untouched: `install.ts`'s existing cast flow
 * takes it exactly as it always has.
 *
 * ## At the edge
 *
 * A hand wider than its lane (a phone's, one row that scrolls) scrolls on its own under a card held
 * near either edge (`scrollHandToward`, run from `install.ts`'s per-frame indicator), so a card can
 * be carried to any place in the hand without letting go. The card stays under the finger; the hand
 * moves beneath it.
 *
 * ## The slot it leaves
 *
 * A lifted card is `position: fixed`, out of the hand's grid, so without
 * help the cards after it would close up the moment it is picked up: a click
 * put back on the slot it came from would land it one card further on, and
 * every other card would jump under the pointer. `holdLiftedSlot` has `Board`
 * hold that slot open until the card is put down, cast, or floats home.
 */
import type { Point } from './types.ts';
import type { DropTarget } from '../../arrangement.ts';
import { commitHandMove, holdHandSlot } from '../../arrangement-store.ts';
import { queueHandMove } from '../presence.ts';
import { CAST_LIFT_ATTR, clearCastLift } from './cast.ts';
import { HOUSE_CURVE } from '../../lift.ts';
import { GLIDE_MS } from '../../motion.ts';
import { flip, nextFrame, type Box } from '@hadoku/ui-shell/motion';
import './hand.css';

/** Set on a hand card while it FLIPs into its new slot; `./hand.css` reads it to keep the card out of the player's way mid-flight. */
export const HAND_FLIP_ATTR = 'data-hand-flip';

function ownHandList(canvas: ParentNode): HTMLElement | null {
  return canvas.querySelector<HTMLElement>('[data-zone="hand"][data-owner="you"] ul.zone__cards');
}

/**
 * A press on the viewer's own hand card, wherever Forge stands on it — the
 * one thing `install.ts` could not get from `./cast.ts`'s `isHandCard` alone,
 * which only answers "is this id in the hand", not "is this press on the
 * hand's own markup". Returns the id and the pressed `<li>`, or null off the
 * hand entirely.
 */
export function handCardPress(node: EventTarget | null): { id: number; li: HTMLElement } | null {
  if (!(node instanceof Element)) return null;
  const li = node.closest<HTMLElement>('[data-zone="hand"][data-owner="you"] li.board-card');
  if (li === null) return null;
  const raw = li.getAttribute('data-board-card') ?? li.getAttribute('data-card-id');
  const id = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(id) ? { id, li } : null;
}

/** The viewer's own hand, in DOM order — the same order `Board` just drew with `handOrder`, read back rather than recomputed. */
export function handOrderIds(canvas: ParentNode): number[] {
  const list = ownHandList(canvas);
  if (list === null) return [];
  const out: number[] = [];
  for (const li of list.querySelectorAll<HTMLElement>(':scope > li.board-card')) {
    const raw = li.getAttribute('data-board-card') ?? li.getAttribute('data-card-id');
    const id = raw === null ? Number.NaN : Number(raw);
    if (Number.isFinite(id)) out.push(id);
  }
  return out;
}

/**
 * Where `point` would land `cardId` among its OWN hand's siblings (never a
 * stack, never a pile — a hand has none): before the first sibling whose
 * centre is to its right, or `end` past every sibling. `index` is the
 * position in the hand WITHOUT `cardId` that this names — exactly what
 * `queueHandMove`'s own `to` and `withHandMove`'s own splice point need.
 */
function nearestHandSlot(canvas: ParentNode, cardId: number, point: Point): { target: DropTarget; index: number } {
  const list = ownHandList(canvas);
  const siblings =
    list === null
      ? []
      : [...list.querySelectorAll<HTMLElement>(':scope > li.board-card')].filter((li) => {
          const raw = li.getAttribute('data-board-card') ?? li.getAttribute('data-card-id');
          return raw !== null && Number(raw) !== cardId;
        });
  for (let i = 0; i < siblings.length; i += 1) {
    const box = siblings[i]!.getBoundingClientRect();
    if (point.x < box.left + box.width / 2) {
      const raw = siblings[i]!.getAttribute('data-board-card') ?? siblings[i]!.getAttribute('data-card-id');
      return { target: { kind: 'before', id: Number(raw) }, index: i };
    }
  }
  return { target: { kind: 'end' }, index: siblings.length };
}

let liftWatch: MutationObserver | null = null;

/**
 * Let go of the slot `holdLiftedSlot` held open — idempotent. `now`: drawn gone before this returns,
 * for a caller putting the card back into the row in the same frame (never from a React effect).
 */
export function releaseLiftedSlot(now = false): void {
  liftWatch?.disconnect();
  liftWatch = null;
  holdHandSlot(null, now);
}

/**
 * Hold `li`'s slot in the hand open while it is picked up (`arrangement-store.ts`'s `holdHandSlot`) — called at
 * the press, before the lift takes it out of the grid. The slot is let go by itself once the card
 * is neither lifted nor floating home (`./cast.ts`'s own attribute): cast, parked, or let go
 * wherever it was.
 */
export function holdLiftedSlot(li: HTMLElement, cardId: number): void {
  releaseLiftedSlot();
  holdHandSlot({ cardId, height: li.getBoundingClientRect().height });
  liftWatch = new MutationObserver(() => {
    const mode = li.getAttribute(CAST_LIFT_ATTR);
    // The card is back in the row (or gone from it) from this task on: so is its slot, before the next frame.
    if (mode !== 'lifted' && mode !== 'returning') releaseLiftedSlot(true);
  });
  liftWatch.observe(li, { attributes: true, attributeFilter: [CAST_LIFT_ATTR] });
}

let indicator: HTMLElement | null = null;
let marked: Element[] = [];

/** Clear the indicator bar and every `data-arrange-target` mark it left — a release, a cancel, or the pointer leaving the hand for the cast gesture. */
export function clearHandIndicator(): void {
  indicator?.remove();
  indicator = null;
  for (const el of marked) el.removeAttribute('data-arrange-target');
  marked = [];
}

/**
 * The preview: mark the sibling `point` would land in front of (or the slot
 * itself, empty) and draw the SAME indicator bar `Board.tsx`'s own
 * battlefield rearrange already draws (`zones.css`'s `[data-arrange-indicator]`
 * — nothing new to style here, which is the whole point of reusing it).
 */
export function updateHandIndicator(canvas: ParentNode, cardId: number, point: Point): void {
  const board = canvas.querySelector<HTMLElement>('.board');
  const list = ownHandList(canvas);
  if (board === null || list === null) return;
  for (const el of marked) el.removeAttribute('data-arrange-target');
  marked = [];
  // The one bar is moved, never taken out and put back: a child added to or removed from `.board`
  // lays the whole board out again, and this runs every frame of the drag.
  indicator?.setAttribute('hidden', '');
  const { target } = nearestHandSlot(canvas, cardId, point);
  const boardBox = board.getBoundingClientRect();
  let at: DOMRect;
  if (target.kind === 'before') {
    const el = list.querySelector<HTMLElement>(`:scope > li.board-card[data-board-card="${target.id}"], :scope > li.board-card[data-card-id="${target.id}"]`);
    if (el === null) return;
    el.setAttribute('data-arrange-target', 'before');
    marked.push(el);
    at = el.getBoundingClientRect();
  } else {
    const siblings = [...list.querySelectorAll<HTMLElement>(':scope > li.board-card')].filter((li) => {
      const raw = li.getAttribute('data-board-card') ?? li.getAttribute('data-card-id');
      return raw !== null && Number(raw) !== cardId;
    });
    const last = siblings[siblings.length - 1] ?? null;
    if (last === null) {
      at = list.getBoundingClientRect();
    } else {
      last.setAttribute('data-arrange-target', 'end');
      marked.push(last);
      at = last.getBoundingClientRect();
    }
  }
  if (at.width === 0 && at.height === 0 && target.kind === 'end') return;
  if (indicator === null || indicator.parentElement !== board) {
    indicator?.remove();
    indicator = document.createElement('div');
    indicator.setAttribute('data-arrange-indicator', '');
    indicator.setAttribute('data-arrange-slot', 'hand');
    indicator.style.width = '3px';
    board.append(indicator);
  }
  indicator.removeAttribute('hidden');
  indicator.setAttribute('data-arrange-kind', target.kind === 'before' ? 'before' : 'end');
  indicator.style.height = `${at.height}px`;
  const x = target.kind === 'before' ? at.left : at.right;
  indicator.style.left = `${x - boardBox.left}px`;
  indicator.style.top = `${at.top - boardBox.top}px`;
}

/** How near the hand's visible edge a carried card scrolls it, and how fast at the very edge, in px per ms. */
export const HAND_EDGE_PX = 48;
export const HAND_EDGE_SPEED = 0.6;

/**
 * How fast a hand spanning `left`…`right` scrolls under a card carried at `x`, in px per ms: none
 * away from its edges, rising to `HAND_EDGE_SPEED` at (and past) either edge, negative toward the left.
 */
export function edgeScrollSpeed(x: number, left: number, right: number): number {
  const edge = Math.min(HAND_EDGE_PX, (right - left) / 4);
  if (x < left + edge) return -HAND_EDGE_SPEED * Math.min(1, (left + edge - x) / edge);
  if (x > right - edge) return HAND_EDGE_SPEED * Math.min(1, (x - (right - edge)) / edge);
  return 0;
}

/**
 * Scroll the viewer's own hand for `ms` toward a card carried at `point` near one of its edges (the
 * cards past that edge come to the finger, rather than the finger having to let go to swipe). True
 * while it moved: false away from the edges, off the hand, or with no more to scroll that way.
 */
export function scrollHandToward(canvas: ParentNode, point: Point, ms: number): boolean {
  const list = ownHandList(canvas);
  if (list === null) return false;
  const box = list.getBoundingClientRect();
  if (point.y < box.top || point.y > box.bottom) return false;
  const speed = edgeScrollSpeed(point.x, box.left, box.right);
  const room = speed > 0 ? list.scrollWidth - list.clientWidth - list.scrollLeft : list.scrollLeft;
  if (speed === 0 || room < 1) return false;
  list.scrollLeft += Math.sign(speed) * Math.min(room, Math.max(1, Math.abs(speed) * ms));
  return true;
}

/**
 * The slide: every hand `<li>` whose box moved between `before` (captured
 * just ahead of the commit, the dragged card's own last on-screen box included
 * — wherever the pointer let it go, fixed-position and all) and now (after
 * `Board.tsx`'s re-render put the new order on the page) glides there — the
 * motion kit's `flip`, the same slide an ordering prompt gives its rows.
 * Mutation: skip this function and the hand still reorders correctly; only the
 * motion is gone — which is exactly `hand.test`'s own "drop the FLIP" case.
 */
export function flipHand(canvas: ParentNode, before: ReadonlyMap<number, Box>): void {
  const list = ownHandList(canvas);
  if (list === null) return;
  const moved: (readonly [HTMLElement, Box])[] = [];
  for (const li of list.querySelectorAll<HTMLElement>(':scope > li.board-card')) {
    const raw = li.getAttribute('data-board-card') ?? li.getAttribute('data-card-id');
    const prev = before.get(raw === null ? Number.NaN : Number(raw));
    if (prev !== undefined) moved.push([li, prev]);
  }
  flip(moved, { ms: GLIDE_MS, easing: HOUSE_CURVE, flag: HAND_FLIP_ATTR });
}

/**
 * The commit: called once, from `install.ts`'s `resolveLift`, for a release
 * back inside the viewer's own hand. `fromIndex` is the card's own position
 * in the hand at the PRESS that started this gesture (`install.ts` reads
 * `handOrderIds` once, there, before anything moves) — never recomputed here,
 * because by commit time the dragged card is still sitting at that same DOM
 * position (it never physically reordered; only `position: fixed` moved it).
 *
 * Nothing is sent to Forge, whatever `point` lands on — a hand reorder is
 * invisible to the engine by construction, the same guarantee `Board.tsx`'s
 * own battlefield rearrange already makes.
 */
export function commitHandReorder(canvas: ParentNode, cardId: number, fromIndex: number, point: Point): void {
  const list = ownHandList(canvas);
  if (list === null) {
    clearHandIndicator();
    return;
  }
  const before = new Map<number, Box>();
  for (const li of list.querySelectorAll<HTMLElement>(':scope > li.board-card')) {
    const raw = li.getAttribute('data-board-card') ?? li.getAttribute('data-card-id');
    const id = raw === null ? Number.NaN : Number(raw);
    if (Number.isFinite(id)) before.set(id, li.getBoundingClientRect());
  }
  const order = handOrderIds(canvas);
  const withoutDragged = order.filter((id) => id !== cardId);
  const { target, index: toIndex } = nearestHandSlot(canvas, cardId, point);
  clearHandIndicator();
  // The slot stays held through the new order's render, in front of the card where it now goes, so
  // the row is already its final shape while the card is still pinned at the release point.
  commitHandMove(withoutDragged, cardId, target);
  if (toIndex !== fromIndex) queueHandMove(fromIndex, toIndex);
  nextFrame(() => {
    // The dragged card is still pinned at the release point (`position: fixed`,
    // `./cast.ts`'s own attribute). Its slot goes and it takes its place in one
    // frame, so its box now reflects where `Board.tsx`'s re-render actually put
    // it, the same box `flipHand` measures every other hand card's "after" from.
    releaseLiftedSlot(true);
    clearCastLift(canvas, cardId);
    flipHand(canvas, before);
  });
}

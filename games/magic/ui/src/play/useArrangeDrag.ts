/*
 * The arrangement's own drag: a permanent of the viewer's picked up and put down somewhere else on their
 * battlefield. The operator: *"it still has the basic
 * 'html picture drag' ghost. we should have our own proper ghost and target
 * indicator when something wants to snap to a nearby card slot,"* and *"i should
 * have complete freedom about what card slot i can drag cards to."*
 *
 * Pointer events on `window`, no HTML5 drag: so there is no browser ghost to
 * suppress, and touch works because a finger is a pointer. The sequence:
 *
 *   1. `pointerdown` on a card carrying `data-arrange-card`, **after** the gestures
 *      layer has had it. That layer claims a press by cancelling it
 *      (`install.ts: claim`) — in combat declaration and a mana payment, where a
 *      permanent's press is Forge's answer — and a press already claimed is not
 *      ours. Otherwise we cancel it ourselves, so the press selects no text. A
 *      press that never moves stays a plain click.
 *   2. `pointermove` past `DRAG_SLOP_PX`: the drag begins. The card's `<li>` is
 *      dimmed in place (`data-arrange-dragging`), a clone of it — the GHOST,
 *      `data-arrange-ghost`, stripped of every id so card ids stay unique — is
 *      drawn lifted under the pointer, and from then on every move re-snaps.
 *   3. Each move finds the nearest slot of the card's own zone and the nearest
 *      place in it (`snapTo`, which counts empty slots), and draws the INDICATOR
 *      bar there (`data-arrange-indicator`, `data-arrange-kind`) and lights the
 *      slot and card it is on (`data-arrange-target`).
 *   4. `pointerup` commits to the snap; `pointercancel` and Escape do not. The
 *      `click` that follows a real drag is swallowed once (`clickLatch`).
 *
 * A press held still for `LONG_PRESS_MS` on a card of a pile picks up the WHOLE pile (the operator,
 * 2026-10-21: *"when i have cards stacked, allow me to 'long press' to pick up the whole stack and
 * move it"*): the drag begins right there, its ghost is the pile as drawn, and the release puts every
 * card of it down together, in its order (`withMove` takes the pile's ids). A press that moves before
 * then is the one card under it, as before. Not on touch: there a long press is the inspector's and
 * the card menu's (`inspect/index.ts`'s `CARD_LONG_PRESS`).
 *
 * Nothing is sent to Forge. Everything it draws is removed again on every exit.
 */

import { useEffect, useLayoutEffect, useRef } from 'react';
import { eventTarget } from '@hadoku/game-ui/dom.ts';

import type { ArrangeSlot, DropTarget } from './arrangement.ts';
import { LONG_PRESS_MS } from './inspect/index.ts';
import { liftGhost, type Ghost } from './lift.ts';
import { clickLatch, pastSlop } from './live/gestures/types.ts';
import { clearPlacementColumns, drawSnap, showPlacementColumns, viewerGeometry } from './placement.ts';
import { snapTo, type SlotGeometry, type Snap } from './snap.ts';

export function useArrangeDrag(
  root: { readonly current: HTMLElement | null },
  enabled: boolean,
  commit: (cardIds: readonly number[], slot: ArrangeSlot, target: DropTarget) => void,
): void {
  /** Always the latest `commit`: the listeners are installed once and must not go stale. */
  const latest = useRef(commit);
  latest.current = commit;
  /** Counts the board's commits: a drag's slots, measured once, are measured again after the board draws anything new. */
  const drawn = useRef(0);
  useLayoutEffect(() => void (drawn.current += 1));

  useEffect(() => {
    const board = root.current;
    if (board === null || !enabled) return undefined;

    interface Press {
      readonly pointerId: number;
      /** The card pressed; once a long press has taken its pile, the pile's bottom card. */
      li: HTMLElement;
      cardId: number;
      /** Every card of the pile a long press picked up, bottom first; null for one card. */
      pile: readonly number[] | null;
      /** The long press's timer, while it may still fire. */
      hold: ReturnType<typeof setTimeout> | null;
      readonly slot: ArrangeSlot;
      readonly x: number;
      readonly y: number;
      ghost: Ghost | null;
      indicator: HTMLElement | null;
      snap: Snap | null;
      marked: Element[];
      /** The viewer's slots as measured for this drag, at commit `at` (`drawn`): a move reads boxes only when the board has moved. */
      slots: { readonly at: number; readonly all: SlotGeometry[] } | null;
    }
    let press: Press | null = null;
    /** A scroll or a resize under a drag moves every box it measured. */
    const remeasure = (): void => {
      if (press !== null) press.slots = null;
    };
    const clicks = clickLatch();

    const draw = (p: Press, x: number, y: number): void => {
      p.ghost?.move({ x, y });
      if (p.slots?.at !== drawn.current) p.slots = { at: drawn.current, all: viewerGeometry(board) };
      const found = snapTo(p.slots.all, x, y, p.cardId, p.pile !== null);
      /*
       * `p.slot` is never `'hand'` (no hand card is ever arrangeable, so this
       * drag never starts from one) — a permanent dropped over the hand is
       * nowhere, same as it always was: playing a card out of a hand is
       * Forge's, never ours.
       */
      const snap = found !== null && found.slot !== 'hand' ? found : null;
      p.snap = snap;
      if (p.indicator !== null) p.marked = drawSnap(board, p.indicator, snap, p.marked);
    };

    /** The press has moved far enough to be a drag: draw the ghost and the indicator. */
    const begin = (p: Press, x: number, y: number): void => {
      const ghost = liftGhost(p.li, board, { x: p.x, y: p.y }, String(p.cardId));
      if (p.pile === null) {
        // A card lifted out of a pile is one card: neither the pile nor its count travels with it.
        for (const el of ghost.el.querySelectorAll(':scope > .board-card__pile, :scope > .board-card__copies')) el.remove();
      } else {
        // The whole pile travels, drawn as it was: the copy gets back the pile marks `liftGhost` strips.
        ghost.el.setAttribute('data-pile-size', p.li.dataset.pileSize ?? String(p.pile.length));
        const above = (el: Element) => [...el.querySelectorAll<HTMLElement>(':scope > .board-card__pile > li.board-card')];
        const depths = above(p.li).map((li) => li.dataset.pileDepth ?? '');
        above(ghost.el).forEach((li, i) => li.setAttribute('data-pile-depth', depths[i] ?? ''));
      }
      const indicator = document.createElement('div');
      indicator.setAttribute('data-arrange-indicator', '');
      indicator.setAttribute('aria-hidden', 'true');
      indicator.setAttribute('hidden', '');
      board.append(indicator);
      p.ghost = ghost;
      p.indicator = indicator;
      p.li.setAttribute('data-arrange-dragging', '');
      board.setAttribute('data-arrange-active', '');
      showPlacementColumns(board);
      draw(p, x, y);
    };

    const end = (): void => {
      const p = press;
      press = null;
      window.removeEventListener('keydown', onKey, true);
      if (p === null) return;
      if (p.hold !== null) clearTimeout(p.hold);
      for (const el of p.marked) el.removeAttribute('data-arrange-target');
      p.ghost?.remove();
      p.indicator?.remove();
      p.li.removeAttribute('data-arrange-dragging');
      board.removeAttribute('data-arrange-active');
      clearPlacementColumns(board);
    };

    const onDown = (event: PointerEvent): void => {
      clicks.reset();
      if (press !== null || event.button !== 0 || !event.isPrimary) return;
      // Claimed by the gestures layer: combat declaration, a payment. Not ours.
      if (event.defaultPrevented) return;
      const target = eventTarget(event);
      if (!(target instanceof Element) || !board.contains(target)) return;
      const li = target.closest<HTMLElement>('li.board-card');
      const slot = li?.getAttribute('data-arrange-card');
      if (li === null || li === undefined || slot === null || slot === undefined) return;
      /*
       * Mouse: claimed here, the instant the press lands — unchanged (Settled 5: "a mouse keeps
       * today's behaviour exactly"), so a real browser never starts a text selection under a drag
       * that is about to begin.
       *
       * Touch: NOT claimed here. A touch press on a permanent is a tap (the card's own click, as a
       * mouse's is) or a long press (the inspector's read, `inspect/index.ts`) until it moves, and
       * neither is this gesture's. The claim moves to `onMove`, below, once a touch press has
       * actually moved past the drag slop — at that point it is not a tap by definition, and this is
       * the only code that rearranges a battlefield permanent by a drag, touch included.
       */
      if (event.pointerType !== 'touch' && event.cancelable) event.preventDefault();
      const p: Press = {
        pointerId: event.pointerId,
        li,
        cardId: Number(li.dataset.cardId),
        pile: null,
        hold: null,
        slot: slot as ArrangeSlot,
        x: event.clientX,
        y: event.clientY,
        ghost: null,
        indicator: null,
        snap: null,
        marked: [],
        slots: null,
      };
      press = p;
      // The pile this card is in: its bottom card is the row's own `<li>`, the rest are in that card's `.board-card__pile`.
      const base = li.parentElement?.classList.contains('board-card__pile') === true ? li.parentElement.closest<HTMLElement>('li.board-card') : li;
      if (event.pointerType !== 'touch' && base?.dataset.pileSize !== undefined) {
        p.hold = setTimeout(() => {
          p.hold = null;
          if (press !== p || p.ghost !== null) return;
          p.li = base;
          p.cardId = Number(base.dataset.cardId);
          p.pile = [base, ...base.querySelectorAll<HTMLElement>(':scope > .board-card__pile > li.board-card')].map((el) => Number(el.dataset.cardId));
          begin(p, p.x, p.y);
        }, LONG_PRESS_MS);
      }
      window.addEventListener('keydown', onKey, true);
    };

    const onMove = (event: PointerEvent): void => {
      const p = press;
      if (p === null || event.pointerId !== p.pointerId) return;
      if (p.ghost === null) {
        if (!pastSlop(p, { x: event.clientX, y: event.clientY })) return;
        if (p.hold !== null) clearTimeout(p.hold);
        p.hold = null;
        // Touch's own claim (`onDown`'s doc): past the slop is the moment a touch press stops being
        // a tap or a long press, so this is where it is claimed.
        if (event.pointerType === 'touch' && event.cancelable) event.preventDefault();
        begin(p, event.clientX, event.clientY);
        return;
      }
      draw(p, event.clientX, event.clientY);
    };

    const onUp = (event: PointerEvent): void => {
      const p = press;
      if (p === null || event.pointerId !== p.pointerId) return;
      const dragged = p.ghost !== null;
      if (dragged) draw(p, event.clientX, event.clientY);
      const snap = p.snap;
      end();
      if (!dragged) return;
      // The release of a real drag is not a click on what it ended over.
      clicks.arm('arrange-drag');
      if (snap !== null) latest.current(p.pile ?? [p.cardId], snap.slot, snap.target);
    };

    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') end();
    }

    const onCancel = (event: PointerEvent): void => {
      if (press !== null && event.pointerId === press.pointerId) end();
    };

    window.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('click', clicks.swallow, true);
    window.addEventListener('scroll', remeasure, true);
    window.addEventListener('resize', remeasure);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('click', clicks.swallow, true);
      window.removeEventListener('scroll', remeasure, true);
      window.removeEventListener('resize', remeasure);
      end();
    };
  }, [root, enabled]);
}

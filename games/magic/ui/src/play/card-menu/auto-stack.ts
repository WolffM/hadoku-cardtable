/*
 * "Always stack the same cards" (the operator, 2026-12-30: *"there should be an option to always
 * stack new things of the same type in the game play options"*). While it is on, a permanent that
 * arrives on the viewer's battlefield goes onto the pile of its twin (`arrivalGroups`), exactly as if
 * the player had chosen "Stack all of the same cards" for it.
 *
 * Only an arrival nobody placed: a card a drop put somewhere already sits in the arrangement by the
 * time this runs (`Board`'s placement layout effect, which runs first because `Board` is the child),
 * and stays where the player put it. Nothing already on the battlefield moves — not when the setting
 * is switched on, and not on a reload or a resync, which this sees as the battlefield it starts from.
 *
 * It writes the arrangement through `setArranged`, so the other screen is told as for any stack.
 */

import { useLayoutEffect, useRef } from 'react';

import { BOARD_ROWS, SINGLE_ROWS, slotKey, type Arrangement, type BoardLayout } from '../arrangement.ts';
import { arrangedFor, matchKey, setArranged, wakeBoards } from '../arrangement-store.ts';
import { viewerOf, type BoardView } from '../board-view.ts';
import { arrivalGroups, pilesOf, withStacked } from './actions.ts';

/** Every card the arrangement names for this player, in any slot. */
function placedIds(arranged: Arrangement, playerId: number): ReadonlySet<number> {
  return new Set([...BOARD_ROWS, ...SINGLE_ROWS].flatMap((row) => (arranged[slotKey(playerId, row)] ?? []).flat()));
}

/** `on` is the setting and that this window plays the seat: a watcher arranges nothing. */
export function useAutoStack(view: BoardView | null, on: boolean, layout: BoardLayout): void {
  const seen = useRef<{ readonly key: string; readonly ids: ReadonlySet<number> } | null>(null);
  useLayoutEffect(() => {
    const viewer = viewerOf(view);
    if (!on || view === null || viewer === undefined) {
      seen.current = null;
      return;
    }
    const key = matchKey(view);
    const before = seen.current;
    seen.current = { key, ids: new Set(viewer.battlefield.map((c) => c.id)) };
    if (before === null || before.key !== key) return;
    const arranged = arrangedFor(key, viewer.id);
    const placed = placedIds(arranged, viewer.id);
    const arrivals = viewer.battlefield.filter((c) => !before.ids.has(c.id) && !placed.has(c.id));
    if (arrivals.length === 0) return;
    const groups = arrivalGroups(arrivals, viewer.battlefield, pilesOf(viewer.battlefield, viewer.id, arranged, layout));
    if (groups.length === 0) return;
    setArranged(key, viewer.id, withStacked(viewer.battlefield, viewer.id, arranged, groups, layout));
    wakeBoards();
  }, [view, on, layout]);
}

/*
 * The draft's "New pack" sound (`ui.draft-pack`, the operator, 2026-10-19: *"we
 * also need a sound for when a new pack is opened"*): once each time a whole,
 * unpicked booster lands in front of this seat, never for a spectator. A pack
 * passed to it is silent (the operator, 2026-12-17: *"the simpler sound for
 * doing picks and the longer more complex sound when opening a new pack"*): the
 * pick's own sound (`ui.draft-pick`) is all a pick plays.
 */

import { useEffect, useRef } from 'react';

import { playRole } from '@hadoku/game-ui/sound/index.ts';
import { hiddenPackSize } from './table.ts';
import type { DraftView } from './types.ts';

/** The whole booster in front of this seat while it still owes a pick from it, as a key that names it once; null otherwise. */
export function newPackKey(view: DraftView): string | null {
  // A pack the seat may not look at is opened in front of it all the same.
  if (view.viewer.kind !== 'seat' || view.viewer.pack.length + hiddenPackSize(view) < view.packSize || !view.waitingOn.includes(view.viewer.seatId)) return null;
  return `${view.epoch}:${view.packNumber}:${view.pickNumber}`;
}

export function useNewPackSound(view: DraftView): void {
  const played = useRef<string | null>(null);
  const key = newPackKey(view);
  useEffect(() => {
    if (key === null || key === played.current) return;
    played.current = key;
    playRole('ui.draft-pack');
  }, [key]);
}

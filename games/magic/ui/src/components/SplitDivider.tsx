/**
 * The line between two stacked card areas that the player may move: the draft's pack over its picks
 * (`draftFit.tsx`'s `PackDivider`) and the deck editor's pool over its deck (`DeckEditor`). Dragged, or
 * moved with the arrow keys once focused, it gives the upper area the height above it and the lower
 * the rest; a double-click puts it back where the screen would have it. Where it stands is the upper
 * area's share of the height the two share, kept in this browser under the screen's own key (a
 * convenience of the screen in front of the player, not a preference to follow them to another).
 *
 * The screen lays its areas out; this only says where the line is to go (`place`), and reads back
 * where it went (`measure`), so a move past an area's floor does not pile up.
 */

import { useEffect, useRef, useState } from 'react';
import { remember, remembered } from '@hadoku/ui-shell/storage';

import './splitDivider.css';

/** One arrow key's move: a share of the shared height. */
const SHARE_STEP = 0.03;

/** The share this browser kept under `key`, or null for none (or storage refused): the screen's own split. */
export function keptShare(key: string): number | null {
  return remembered(key, (raw) => {
    const n = Number(raw);
    return n > 0 && n < 1 ? n : null;
  });
}

export interface SplitDividerProps {
  /** Where this browser keeps the share. */
  storageKey: string;
  testid: string;
  /** What the line divides, for a screen reader. */
  label: string;
  /** The screen's own class, for where the line lies in its layout. */
  className: string;
  /** The upper area's height and the height the two share, as last laid out from `el` (the line); null before they are. */
  measure: (el: HTMLElement) => { row: number; inner: number } | null;
  /** Lays the areas out with the upper one at `share` (null: the screen's own split); returns the share it stood at inside the floors. */
  place: (el: HTMLElement, share: number | null) => number | null;
  /** Where the line stands, when the screen renders its layout and knows; otherwise it is read back after each move. */
  value?: number | null;
}

export function SplitDivider({ storageKey, testid, label, className, measure, place, value }: SplitDividerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState<number | null>(null);
  const drag = useRef<{ y: number; row: number; inner: number } | null>(null);
  const shareOf = (el: HTMLElement): number | null => {
    const at = measure(el);
    return at === null ? null : at.row / at.inner;
  };
  const move = (share: number | null, keep: boolean): void => {
    const el = ref.current;
    if (el === null) return;
    const stood = place(el, share);
    if (keep) remember(storageKey, stood === null ? null : String(stood));
    setNow(shareOf(el));
  };
  useEffect(() => {
    if (ref.current !== null) setNow(shareOf(ref.current));
  }, []);
  const shown = value === undefined ? now : value;
  return (
    <div
      ref={ref}
      className={`split-divider ${className}`}
      data-testid={testid}
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown === null ? undefined : Math.round(shown * 100)}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const at = measure(e.currentTarget);
        if (at === null) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        drag.current = { y: e.clientY, ...at };
      }}
      onPointerMove={(e) => {
        const from = drag.current;
        if (from === null) return;
        move((from.row + e.clientY - from.y) / from.inner, false);
      }}
      onPointerUp={(e) => {
        if (drag.current === null) return;
        drag.current = null;
        move(shareOf(e.currentTarget), true);
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onDoubleClick={() => move(null, true)}
      onKeyDown={(e) => {
        const by = e.key === 'ArrowUp' ? -SHARE_STEP : e.key === 'ArrowDown' ? SHARE_STEP : 0;
        if (by === 0) return;
        e.preventDefault();
        const at = shareOf(e.currentTarget);
        if (at !== null) move(at + by, true);
      }}
    />
  );
}

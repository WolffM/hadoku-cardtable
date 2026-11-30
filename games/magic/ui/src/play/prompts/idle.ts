/*
 * A decision left alone: after `IDLE_MS` with no press, pointer movement, key or wheel anywhere, the open
 * decision box is marked `data-idle`, and `prompts.css` dims the table around it. Any of those wakes it at
 * once. At the Major, 250 waits ran 15 s or more with no input at all after Forge asked, 86 of them ended
 * by one bare press: the question was there and not seen.
 */

import { useEffect, type RefObject } from 'react';

/** How long a decision waits untouched before the table dims around it. */
export const IDLE_MS = 5_000;

/** What counts as the player being there. */
const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;

/** Mark `ref`'s element `data-idle` while nothing has been touched for `ms`. */
export function useIdleMark(ref: RefObject<HTMLElement | null>, ms = IDLE_MS): void {
  useEffect(() => {
    const el = ref.current;
    if (el === null) return undefined;
    const mark = (): void => el.setAttribute('data-idle', '');
    let timer = setTimeout(mark, ms);
    const wake = (): void => {
      el.removeAttribute('data-idle');
      clearTimeout(timer);
      timer = setTimeout(mark, ms);
    };
    for (const type of ACTIVITY) window.addEventListener(type, wake, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      for (const type of ACTIVITY) window.removeEventListener(type, wake, { capture: true });
    };
  }, [ref, ms]);
}

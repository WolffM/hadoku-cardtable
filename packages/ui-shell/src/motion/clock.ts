/* `fromClock`: animations joined to a clock that started before they did, so a screen that opens late, or a part
 * drawn late, stands where the clock does, never at its own start. */

import { animationsOf, type Running } from './animate.ts';

/**
 * Sets each animation of `target` where a clock started at `startedAt` (wall-clock ms, `Date.now()`'s) stands now. A
 * `Running`'s, just made, is seeked by `currentTime` at its rate (held at its end once past it); a stylesheet's, found
 * running on or in an element (only names starting with `prefix`, when given), is placed by `startTime` on the
 * document's timeline, its delay and rate kept. Without Web Animations, nothing.
 */
export function fromClock(target: Running | Element, startedAt: number, prefix?: string): void {
  if ('endsInMs' in target) {
    const elapsed = performance.timeOrigin + performance.now() - startedAt;
    for (const a of animationsOf(target)) a.currentTime = Math.min(elapsed * (Math.abs(a.playbackRate) || 1), Number(a.effect?.getComputedTiming().endTime ?? Infinity));
    return;
  }
  if (typeof target.getAnimations !== 'function') return;
  const start = startedAt - performance.timeOrigin;
  // `subtree` includes the element's own pseudo-elements.
  for (const a of target.getAnimations({ subtree: true })) {
    const name = (a as Animation & { animationName?: string }).animationName;
    if ((prefix === undefined || name?.startsWith(prefix) === true) && a.startTime !== start) a.startTime = start;
  }
}

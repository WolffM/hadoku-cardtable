/* The slide (FLIP): what a layout change moved glides from the box it was drawn in, as a Web Animation from there to its own. */

import { animate, STILL, together, type AnimateContext, type Running } from './animate.ts';
import { prefersReducedMotion } from './switches.ts';
import type { Box } from './stand-in.ts';

/** `flag`: worn by each element while it slides. `scale`: it also grows or shrinks from the old box's size, about its centre. */
export interface FlipOptions {
  ms: number;
  easing: string;
  flag?: string;
  scale?: boolean;
}

/** Each element's slide under way: a new one starts from where the element is laid out, not where the old has it. */
const sliding = new WeakMap<Element, Running>();

/**
 * Each element in `moved` glides from `was` (viewport coordinates) to the box it is laid out in now; one moved less
 * than half a pixel stays. Reduced motion (`ctx.reduced`, else the player's card-motion switch) plays and writes nothing.
 */
export function flip(moved: Iterable<readonly [HTMLElement, Box]>, o: FlipOptions, ctx: AnimateContext = {}): Running {
  const reduced = ctx.reduced ?? prefersReducedMotion();
  if (reduced) return STILL;
  const pairs = [...moved];
  for (const [el] of pairs) sliding.get(el)?.cancel();
  const starts = pairs.flatMap(([el, was]) => {
    const now = el.getBoundingClientRect();
    const [dx, dy] = [was.left + was.width / 2 - now.left - now.width / 2, was.top + was.height / 2 - now.top - now.height / 2];
    const s = o.scale === true && now.width > 0 ? was.width / now.width : 1;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(s - 1) < 0.01) return [];
    return [[el, `translate(${dx}px, ${dy}px)${s === 1 ? '' : ` scale(${s})`}`] as const];
  });
  const runs = starts.flatMap(([el, from]) => {
    const run = animate(el, [{ transform: from }, { transform: 'none' }], { duration: o.ms, easing: o.easing }, { ...ctx, reduced });
    if (run === STILL) return [];
    sliding.set(el, run);
    if (o.flag !== undefined) el.setAttribute(o.flag, '');
    void run.finished.then(() => {
      if (sliding.get(el) !== run) return;
      sliding.delete(el);
      if (o.flag !== undefined) el.removeAttribute(o.flag);
    });
    return [run];
  });
  return runs.length === 0 ? STILL : together(runs);
}

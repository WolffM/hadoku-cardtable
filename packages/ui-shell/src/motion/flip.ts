/*
 * The slide: elements a layout change moved glide from where they were drawn to where they are drawn now (FLIP:
 * First, Last, Invert, Play). The old box is the first keyframe of a Web Animation, so nothing is written inline
 * and no layout is forced between the two. Under reduced motion nothing slides: each element is simply where it is.
 */

import { animate, STILL, together, type AnimateContext, type Running } from './animate.ts';
import { prefersReducedMotion } from './index.ts';
import type { Box } from './stand-in.ts';

export interface FlipOptions {
  ms: number;
  easing: string;
  /** An attribute each sliding element wears until its slide is over, for a sheet that keeps it out of the pointer's way meanwhile. */
  flag?: string;
  /** The old box's size too, not only its place: the element grows or shrinks into its own, about its centre. */
  scale?: boolean;
}

/** Less than this far, in pixels, is not a move. */
const STILL_PX = 0.5;

/** Each element's slide under way: a new one starts from where the element is laid out, not where the old has it. */
const sliding = new WeakMap<Element, Running>();

/**
 * Each element in `moved` glides from `was`, the box it was drawn in (viewport coordinates), to the box it is laid
 * out in now. Reduced motion (`ctx.reduced`, else the player's card-motion switch) plays nothing and writes nothing.
 */
export function flip(moved: Iterable<readonly [HTMLElement, Box]>, o: FlipOptions, ctx: AnimateContext = {}): Running {
  const reduced = ctx.reduced ?? prefersReducedMotion();
  if (reduced) return STILL;
  const { flag } = o;
  const pairs = [...moved];
  for (const [el] of pairs) sliding.get(el)?.cancel();
  const starts = pairs.map(([el, was]) => {
    const now = el.getBoundingClientRect();
    const dx = was.left + was.width / 2 - (now.left + now.width / 2);
    const dy = was.top + was.height / 2 - (now.top + now.height / 2);
    const s = o.scale === true && now.width > 0 ? was.width / now.width : 1;
    const still = Math.abs(dx) < STILL_PX && Math.abs(dy) < STILL_PX && Math.abs(s - 1) < 0.01;
    return still ? null : ([el, s === 1 ? `translate(${dx}px, ${dy}px)` : `translate(${dx}px, ${dy}px) scale(${s})`] as const);
  });
  const runs: Running[] = [];
  for (const start of starts) {
    if (start === null) continue;
    const [el, from] = start;
    const run = animate(el, [{ transform: from }, { transform: 'none' }], { duration: o.ms, easing: o.easing }, { ...ctx, reduced });
    if (run === STILL) continue;
    sliding.set(el, run);
    if (flag !== undefined) el.setAttribute(flag, '');
    void run.finished.then(() => {
      if (sliding.get(el) !== run) return;
      sliding.delete(el);
      if (flag !== undefined) el.removeAttribute(flag);
    });
    runs.push(run);
  }
  return runs.length === 0 ? STILL : together(runs);
}

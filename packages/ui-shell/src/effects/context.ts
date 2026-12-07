/* What every effect is drawn with: its context on the board's stage, its seeded randomness and its size by weight. */

import { everyFrame, particlePool, prefersReducedMotion, Stage, type MotionContext, type Running } from '../motion/index.ts';

/**
 * A view's context, built once where the view is drawn and handed to every recipe it plays: `overlay`'s particle
 * pool, and the board's stage, of which every blow's Web Animation is a beat (no hold: what a blow is drawn for is
 * held by the view that drew it). `reduced` is the player's Card motion switch unless the caller says.
 */
export function motionContext(overlay: HTMLElement, at: { tempo?: number; reduced?: boolean } = {}): MotionContext {
  const stage = Stage.of(overlay) ?? new Stage();
  // What a blow draws there by stylesheet (`crash.css`, `projectile.css`) is a beat too.
  stage.trackCss(overlay, 'effect-');
  return { stage, overlay, tempo: at.tempo ?? 1, reduced: at.reduced ?? prefersReducedMotion(), frame: everyFrame, particles: particlePool(overlay) };
}

/** `el`, drawn, as a motion `ms` long on the wall's clock: it takes itself off then, or at once when cancelled. */
export function shownFor(el: Element, ms: number): Running {
  let over = (): void => undefined;
  const finished = new Promise<void>((done) => (over = done));
  const timer = setTimeout(() => (el.remove(), over()), ms);
  return { finished, cancel: () => (clearTimeout(timer), el.remove(), over()), endsInMs: ms };
}

/**
 * A small, stable hash of a hit's key: the same key always draws the same arc. FNV-1a alone barely
 * moves when only a key's LAST character differs (measured: `…:pr1`…`:pr8` landed within 0.351–0.398,
 * every seeded visual whose key ends in a counter — a sweeper's balls, a landing's cracks `l${i}`/`w${i}`/
 * `t${i}` — nearly uniform), so the hash is finished with a murmur3 `fmix32`: every bit of the input
 * spreads before the division, deterministic on both screens either way.
 */
export function seedOf(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** A damage effect's size at `power` (0 to 1), a ball and its burst or a crash: four fifths at none, two and a half at the heaviest. */
export function damageSize(power: number): number {
  return 0.8 + 1.7 * power;
}

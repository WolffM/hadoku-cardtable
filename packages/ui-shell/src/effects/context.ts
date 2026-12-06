/* What every effect is drawn with: its context on the board's stage, its seeded randomness and its size by weight. */

import { everyFrame, particlePool, Stage, type MotionContext } from '../motion/index.ts';

/**
 * A blow's context, built where the blow is: `overlay`'s particle pool, and the board's stage, of which every
 * blow's Web Animation is a beat (no hold: what a blow is drawn for is held by the view that drew it). Reduced
 * motion is the caller's: it draws none.
 */
export function motionContext(overlay: HTMLElement, tempo = 1): MotionContext {
  const stage = Stage.of(overlay) ?? new Stage();
  // What a blow draws there by stylesheet (`crash.css`, `projectile.css`) is a beat too.
  stage.trackCss(overlay, 'effect-');
  return { stage, overlay, tempo, reduced: false, frame: everyFrame, particles: particlePool(overlay) };
}

/**
 * A small, stable hash of a hit's key: the same key always draws the same arc. FNV-1a alone barely
 * moves when only a key's LAST character differs (measured: `…:pr1`…`:pr8` landed within 0.351–0.398,
 * every seeded visual whose key ends in a counter — a sweeper's balls, AF413's cracks `l${i}`/`w${i}`/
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

/**
 * A DAMAGE effect's size at `power` (0 to 1): a spell's ball and burst (`./projectile.ts`), a blow's crash
 * (`./crash.ts`), four fifths at none and two and a half at the heaviest. A game's other weights (a
 * creature's landing) keep their own scale: raising this one would grow them with every spell.
 */
export function damageSize(power: number): number {
  return 0.8 + 1.7 * power;
}

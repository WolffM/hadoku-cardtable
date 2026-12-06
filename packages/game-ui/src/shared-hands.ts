/*
 * Hands on one dragged thing, shared across screens: it stands between the hands on it, each eased so
 * it moves smoothly between the points it is told. This screen's own hand is a pointer event at a time;
 * another screen's arrives a relay apart, and between relays it keeps moving along the velocity its last
 * two points measured. The caller owns the hands and their ease lengths; this draws where they put it.
 */

/** A point, in client coordinates. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * A hand on a dragged thing: where it is drawn from (`from`, at `since`), its latest point (`to`), and
 * how long it takes to get there (`ms`). Once there, a relayed hand keeps moving along `vx`/`vy` (px per
 * ms, measured from its last two points) for as long again as the catch-up took, instead of sitting
 * still at a point that is already a relay stale. `vx`/`vy` are 0 for this screen's own hand, which
 * never needs them, and for one with fewer than two points yet.
 *
 * Both halves are short on purpose: projecting a measured velocity for a whole relay interval overshoots
 * whenever one relay arrives later than the last (a jittered network, never a metronome), and the drawn
 * thing turns back on itself.
 */
export interface Hand {
  from: Point;
  to: Point;
  since: number;
  ms: number;
  vx: number;
  vy: number;
}

/** The longest a hand's leg lasts, however long it was since its last point: a hand still for this long has stopped, not slowed. Also the ceiling on a stalled or dropped sender's thing running away. */
export const MAX_LEG_MS = 200;

/**
 * A hand's leg to its new point: `gap`, the time since its last one, held between `floor` and
 * `MAX_LEG_MS`. On a slow host, where points land 100-170ms apart, a hand then moves all the way to its
 * next point instead of bursting there and standing still: two hands pulling opposite ways in bursts
 * take turns, and the thing between them zigzags.
 */
export const legMs = (gap: number, floor: number): number => Math.min(MAX_LEG_MS, Math.max(floor, gap));

export const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** How far through an `ms`-long leg that began at `since` `now` is, from 0 to 1; a leg of no length is done. */
export const progress = (now: number, since: number, ms: number): number => (ms <= 0 ? 1 : Math.min(1, Math.max(0, (now - since) / ms)));

/**
 * Where a hand is drawn at `now`: easing to its latest point over `ms`; once there, extrapolating
 * along `vx`/`vy` for as long again as the catch-up took, so a relayed hand's drawn point keeps
 * tracking the dragging screen's path between relays instead of waiting at the last one it heard.
 * `ease` false (reduced motion): at its latest point.
 */
export function handAt(hand: Hand, now: number, ease: boolean): Point {
  if (!ease) return hand.to;
  const t = progress(now, hand.since, hand.ms);
  if (t < 1) return lerp(hand.from, hand.to, t);
  if (hand.vx === 0 && hand.vy === 0) return hand.to;
  const aheadMs = Math.min(now - (hand.since + hand.ms), hand.ms);
  return { x: hand.to.x + hand.vx * aheadMs, y: hand.to.y + hand.vy * aheadMs };
}

/** Where the hands on a thing put it: between them. Null with no hand on it. */
export function handsPoint(held: ReadonlyMap<string, Hand>, now: number, ease: boolean): Point | null {
  const points = [...held.values()].map((h) => handAt(h, now, ease));
  if (points.length === 0) return null;
  return { x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length };
}

/** Whether `h` is still moving on its own: easing to its latest point, or (a relayed hand) still extrapolating past it. */
export const handMoving = (h: Hand, now: number): boolean => now - h.since < h.ms || ((h.vx !== 0 || h.vy !== 0) && now - (h.since + h.ms) < h.ms);

/*
 * Settling N tiles in a box, the same on every screen: each clear of keep-out boxes, of what can be
 * clicked and of each other, piling where there is no room left (`settleStack`); a tile's seeded nudge
 * off its spot (`scatter`); the near-square width of a text tile (`squareWidth`); and whether a slide
 * between two spots crosses a box (`slideCrosses`). DOM-free: every box is client coordinates, as numbers.
 */

import type { Point, Rect } from '@hadoku/ui-shell/motion';

/** How far inside its bounds a tile stays (`within`). */
export const EDGE_GAP = 6;

/** A stream of numbers in [0, 1) seeded by `id`: the same id draws the same numbers on both screens and on every repaint. */
function seeded(id: number): () => number {
  let h = (Math.abs(id) * 2654435761) >>> 0;
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    h >>>= 0;
    return h / 0x1_0000_0000;
  };
}

/**
 * A tile's own small, stable nudge off its spot, so tiles asked onto one spot do not stack exactly:
 * seeded by its id, so both screens and every repaint agree, at most a fifth of the tile's width and a
 * quarter of its height either way.
 */
export function scatter(id: number, tile: { width: number; height: number }): { dx: number; dy: number } {
  const next = seeded(id);
  return { dx: (next() - 0.5) * 0.4 * tile.width, dy: (next() - 0.5) * 0.5 * tile.height };
}

/** `at`, moved just enough to keep a `tile` centred on it inside `bounds`, `EDGE_GAP` in from its edges. */
export function within(at: Point, tile: { width: number; height: number }, bounds: Rect): Point {
  const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), Math.max(lo, hi));
  return {
    x: clamp(at.x, bounds.left + EDGE_GAP + tile.width / 2, bounds.right - EDGE_GAP - tile.width / 2),
    y: clamp(at.y, bounds.top + EDGE_GAP + tile.height / 2, bounds.bottom - EDGE_GAP - tile.height / 2),
  };
}

/**
 * The width at which a text tile is as near square as its text allows. The tile is `fixed` high
 * before its text (an art band and the text's own padding) plus the text's lines, whose area stays
 * about the same at any width: `h(w) = fixed + area / (w - padX)`. `w = h(w)` is a quadratic; its
 * larger root, held within `[min, max]` — never narrower than a card, never wider than the cap.
 */
export function squareWidth(area: number, fixed: number, padX: number, min: number, max: number): number {
  const s = fixed + padX;
  const w = (s + Math.sqrt(s * s - 4 * (padX * fixed - area))) / 2;
  return Math.min(Math.max(w, min), Math.max(min, max));
}

/**
 * Room for a stack of tiles. Each asks for a spot (`want`) at its own size. The oldest is settled first
 * and keeps its spot; each newer one bumps off the tiles settled before it: only their CORES collide
 * (`STACK_CORE`, the inner half of a tile's area), so neighbours overlap at their edges. A bumped tile
 * moves the shortest way to a free spot, starting from the push straight away from what it hit, turned
 * by up to `STACK_JITTER` either way by its own `seed`, so a spread looks thrown rather than gridded, and
 * the same asks draw the same layout. With no free spot left inside `bounds` it piles on top, where the
 * tiles under it are thinnest: no tile is ever refused a place or shrunk. A `pinned` ask (one being
 * dragged) is settled before all of them, exactly where it is. No tile's whole box enters a `keepOut`
 * box. Deterministic: the same asks always settle the same way, on both screens.
 *
 * An ask that `yields` (a tile nobody put anywhere) keeps its whole box, and the reach of its hover
 * (`HOVER_REACH`), off every `clickable` box: what the viewer can click. That outranks the stack's own
 * crowding, so with no clear room left the yielding tiles pile on each other before one covers
 * something clickable; only a table with no clear room at all lets one, where it covers least. A box
 * nobody can click is no obstacle.
 */
export interface StackAsk {
  readonly want: Point;
  readonly width: number;
  readonly height: number;
  readonly seed: number;
  readonly pinned?: boolean;
  readonly yields?: boolean;
}

/** The share of a stack tile's width and of its height that collides: the inner half of its area. */
export const STACK_CORE = Math.SQRT1_2;
/** How far a bumped tile's direction turns off the straight push, either way, in radians (about 20°). */
export const STACK_JITTER = 0.35;
/** The directions a bumped tile tries, nearest the push first, and how far apart its tries are, as a share of its core. */
const SPREAD_RAYS = 24;
const SPREAD_STEP = 0.2;
/**
 * How far a hovering tile's drawn box reaches past its place: a bob of 5px and a drift of 3px, the
 * turn's corner swing on a tile three cards wide, and a hair. A yielding tile keeps this much further
 * off a clickable box, so its hover never carries it over one.
 */
export const HOVER_REACH = 10;

type Core = { x: number; y: number; hw: number; hh: number };

/**
 * How much of the boxes in `boxes` a `width` × `height` box centred on `p` covers, in px². Once the
 * sum passes `cap` it stops counting and returns what it has, which is past `cap`: a spot that already
 * covers more than the best one found is out, however much more (a crowded board asks for thousands).
 */
function covering(p: Point, width: number, height: number, boxes: readonly Rect[], cap = Infinity): number {
  let sum = 0;
  const left = p.x - width / 2;
  const right = p.x + width / 2;
  const top = p.y - height / 2;
  const bottom = p.y + height / 2;
  for (const b of boxes) {
    const w = Math.min(right, b.right) - Math.max(left, b.left);
    if (!(w > 0.01)) continue;
    const h = Math.min(bottom, b.bottom) - Math.max(top, b.top);
    if (h > 0.01) {
      sum += w * h;
      if (sum > cap) return sum;
    }
  }
  return sum;
}

/** How much of `a`'s core the cores in `done` cover, in px². */
function crowding(a: Core, done: readonly Core[]): number {
  let sum = 0;
  for (const o of done) {
    const w = Math.min(a.x + a.hw, o.x + o.hw) - Math.max(a.x - a.hw, o.x - o.hw);
    const h = Math.min(a.y + a.hh, o.y + o.hh) - Math.max(a.y - a.hh, o.y - o.hh);
    if (w > 0.01 && h > 0.01) sum += w * h;
  }
  return sum;
}

/** `asks` is in stack order, top first — the order `view.stack` is in. */
export function settleStack(asks: readonly StackAsk[], bounds: Rect, keepOut: readonly Rect[] = [], clickable: readonly Rect[] = []): Point[] {
  const order = asks.map((_, i) => i).sort((i, j) => Number(asks[j]!.pinned === true) - Number(asks[i]!.pinned === true) || j - i);
  const at = new Array<Point>(asks.length);
  const done: Core[] = [];
  for (const i of order) {
    const ask = asks[i]!;
    const p = ask.pinned === true ? ask.want : spread(ask, bounds, keepOut, done, clickable);
    at[i] = p;
    done.push({ x: p.x, y: p.y, hw: (ask.width * STACK_CORE) / 2, hh: (ask.height * STACK_CORE) / 2 });
  }
  return at;
}

/**
 * The nearest spot to an ask's own where it is drawn clear of every `clickable` box, ignoring the rest
 * of the stack: a yielding tile is first shown here, so it never appears over something clickable and
 * slides from there only to make room for the other tiles (`settleStack`). Any other ask keeps its own.
 */
export function clearOfClickable(ask: StackAsk, bounds: Rect, keepOut: readonly Rect[], clickable: readonly Rect[]): Point {
  return ask.yields === true && clickable.length > 0 ? spread(ask, bounds, keepOut, [], clickable) : ask.want;
}

/** How far past its room a sliding tile's easing carries it (a `cubic-bezier(0.2, 0.8, 0.25, 1.1)` peaks at 1.018). */
const SLIDE_OVERSHOOT = 0.02;

/**
 * Whether a `width` × `height` tile sliding in a straight line from `from` to `to`, its easing's overshoot
 * and its hover's reach included, passes over any of `boxes`: both ends may be clear of a box and the way
 * between them not (a corner cut on the way to its room). Each box is grown by half the tile and the reach,
 * and the path's centre line is tested against it.
 */
export function slideCrosses(from: Point, to: Point, width: number, height: number, boxes: readonly Rect[]): boolean {
  const dx = (to.x - from.x) * (1 + SLIDE_OVERSHOOT);
  const dy = (to.y - from.y) * (1 + SLIDE_OVERSHOOT);
  const hw = width / 2 + HOVER_REACH;
  const hh = height / 2 + HOVER_REACH;
  return boxes.some((b) => {
    let enter = 0;
    let exit = 1;
    for (const [p, d, lo, hi] of [
      [from.x, dx, b.left - hw, b.right + hw],
      [from.y, dy, b.top - hh, b.bottom + hh],
    ] as const) {
      if (Math.abs(d) < 1e-9) {
        if (p <= lo || p >= hi) return false;
        continue;
      }
      const a = (lo - p) / d;
      const z = (hi - p) / d;
      enter = Math.max(enter, Math.min(a, z));
      exit = Math.min(exit, Math.max(a, z));
      if (enter >= exit) return false;
    }
    return true;
  });
}

function spread(ask: StackAsk, bounds: Rect, keepOut: readonly Rect[], done: readonly Core[], clickable: readonly Rect[]): Point {
  const size = { width: ask.width, height: ask.height };
  const hw = (ask.width * STACK_CORE) / 2;
  const hh = (ask.height * STACK_CORE) / 2;
  const start = within(ask.want, size, bounds);
  // `fits` as plain numbers, worked out once: a crowded board tries thousands of spots a paint.
  const loX = bounds.left + EDGE_GAP + size.width / 2;
  const hiX = Math.max(loX, bounds.right - EDGE_GAP - size.width / 2);
  const loY = bounds.top + EDGE_GAP + size.height / 2;
  const hiY = Math.max(loY, bounds.bottom - EDGE_GAP - size.height / 2);
  const allowed = (p: Point): boolean => {
    if (!(p.x > loX - 0.01 && p.x < hiX + 0.01 && p.y > loY - 0.01 && p.y < hiY + 0.01)) return false;
    for (const k of keepOut) {
      if (!(p.x + size.width / 2 <= k.left || p.x - size.width / 2 >= k.right || p.y + size.height / 2 <= k.top || p.y - size.height / 2 >= k.bottom)) return false;
    }
    return true;
  };
  const crowd = (p: Point): number => crowding({ x: p.x, y: p.y, hw, hh }, done);
  const avoid = ask.yields === true ? clickable : [];
  const reachW = ask.width + 2 * HOVER_REACH;
  const reachH = ask.height + 2 * HOVER_REACH;
  const covers = (p: Point, cap?: number): number => (avoid.length === 0 ? 0 : covering(p, reachW, reachH, avoid, cap));
  if (allowed(start) && covers(start) === 0 && crowd(start) === 0) return start;
  // The push: straight away from what is in the way (the cores it hits and the cards it must not cover, else the box it must stay out of), turned by its seed.
  let ax = 0;
  let ay = 0;
  for (const o of done) {
    const c = crowding({ x: start.x, y: start.y, hw, hh }, [o]);
    ax += (start.x - o.x) * c;
    ay += (start.y - o.y) * c;
  }
  for (const k of avoid) {
    const c = covering(start, reachW, reachH, [k]);
    ax += (start.x - (k.left + k.right) / 2) * c;
    ay += (start.y - (k.top + k.bottom) / 2) * c;
  }
  if (ax === 0 && ay === 0) {
    for (const k of keepOut) {
      ax += start.x - (k.left + k.right) / 2;
      ay += start.y - (k.top + k.bottom) / 2;
    }
  }
  const next = seeded(ask.seed);
  const turn = (next() * 2 - 1) * STACK_JITTER;
  const push = (ax === 0 && ay === 0 ? next() * 2 * Math.PI : Math.atan2(ay, ax)) + turn;
  const step = Math.max(4, Math.min(hw, hh) * SPREAD_STEP);
  const reach = Math.hypot(bounds.right - bounds.left, bounds.bottom - bounds.top);
  // Where it piles with no free spot: covering the least of what can be clicked, then where the stack is thinnest.
  let pile: { p: Point; covers: number; crowd: number } | null = allowed(start) ? { p: start, covers: covers(start), crowd: crowd(start) } : null;
  for (let r = step; r <= reach; r += step) {
    for (let k = 0; k < SPREAD_RAYS; k++) {
      // Nearest the push first: 0, +1, −1, +2, −2 … rays off it.
      const off = k % 2 === 0 ? k / 2 : -(k + 1) / 2;
      const a = push + (off * 2 * Math.PI) / SPREAD_RAYS;
      const p = { x: start.x + r * Math.cos(a), y: start.y + r * Math.sin(a) };
      if (!allowed(p)) continue;
      const v = covers(p, pile === null ? undefined : pile.covers + 0.01);
      if (pile !== null && v > pile.covers + 0.01) continue;
      const c = crowd(p);
      if (v === 0 && c === 0) return p;
      if (pile === null || v < pile.covers - 0.01 || c < pile.crowd - 0.01) pile = { p, covers: v, crowd: c };
    }
  }
  return pile?.p ?? start;
}


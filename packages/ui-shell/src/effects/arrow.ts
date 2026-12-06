/*
 * An arrow on the board: a curved, tapered ribbon and a swept head, its shape, its looks and where it
 * aims. A game draws it for a target being chosen, a target decided, or another player's aim, and
 * tells them apart by a modifier class and the colours its own sheet binds (`arrow.css`).
 *
 * One SVG per arrow, in the overlay's own coordinates:
 *
 *   path.arrow__spine        the curve itself, tail to tip — never painted. It is
 *                            the FIRST path, so every reader that takes an arrow's
 *                            `M x1 y1 Q cx cy x2 y2` off `querySelector('path')`
 *                            keeps reading the curve.
 *   g.arrow__rim             the shaft's outline and the head, in the rim colour,
 *   g.arrow__core            then the same two again in the arrow's own colour on
 *                            top: one ribbon with an outline that stands out on any
 *                            board (`arrow.css`), whatever the colour itself.
 *   g.arrow__mark            the corner brackets on the target, only while it is being chosen (`markArrow`).
 *
 * An arrow that BREATHES (`breathe`) has a blurred copy of itself in a sibling `svg.arrow-glow`, sized
 * to it, whose opacity rises and falls. Only that layer's opacity moves, so the compositor runs the
 * pulse and nothing is drawn again per frame (a breathing `filter` costs a whole core); the arrow itself
 * stays still, at full contrast.
 *
 * A GHOST (`data-ghost`) is an arrow still being aimed: its shaft is square, outlined chunks travelling
 * toward the tip — two dashed strokes along a STEM (the curve, stopped inside the head), the rim's dash
 * `RIM_OVER` longer at each end so every chunk keeps its outline, animated in CSS, not here. Strokes,
 * not masks over the ribbon: a mask is repainted whole on every frame of the travel, which costs more
 * than a core while aiming.
 *
 * A BRITTLE arrow (`data-brittle`, `crack`) is a decided aim that is not enough on its own. The same
 * stems, cut into a fixed uneven pattern (`CRACKS`) that never travels, so it cannot be taken for an
 * aim; faded, its head hollow, and a short shake about its tail every few seconds (`arrow.css`).
 */
import { inside, type Point, type Rect } from '../motion/index.ts';

import './arrow.css';

const SVG = 'http://www.w3.org/2000/svg';

/**
 * How far the shaft bows off its chord: a share of the chord's length, never flatter than `BOW_MIN`
 * and never deeper than `BOW_MAX` (a long drag stays a gentle sweep). A short arrow bows at least
 * `ARC_MIN`, or half its chord when that is less: a share of a short chord is nearly straight.
 */
const BOW = 0.22;
const BOW_MIN = 24;
const BOW_MAX = 110;
export const ARC_MIN = 56;

/**
 * The ribbon's measures, in the overlay's own units: a committed arrow, and the
 * heavier ghost (`weight` 1) a player is still aiming. The head is `HEAD` from tip
 * to barb at `SPREAD` off the curve; the shaft runs `tail` wide at its tail to
 * `neck` wide where it enters the head, and stops inside it.
 */
export const SOLID = { head: 27, tail: 2.5, neck: 6 } as const;
export const GHOST = { head: 32, tail: 3, neck: 8 } as const;
export const SPREAD = 0.4;
/** How far inside the head, as a share of its length, the shaft stops: under the head's fill, never past its base. */
const SHAFT_INTO_HEAD = 0.75;

/** The ghost's chunks and gaps along the stem; `arrow.css`'s dash patterns and travel are these numbers. */
export const DASH = 13;
export const GAP = 11;
/** How much longer than the core's each rim chunk is, half at either end, so every chunk keeps its outline. */
export const RIM_OVER = 4;
/**
 * A brittle arrow's chunks and gaps along the stem, core first: uneven, so it reads as cracked and
 * never as a ghost's even dashes. Every gap is wider than `RIM_OVER`, so the rim breaks there too.
 */
export const CRACKS: readonly number[] = [28, 9, 12, 10, 20, 8, 9, 11, 24, 9, 15, 8, 36, 10];

/** An arrow's shape, in overlay units. */
export interface ArrowShape {
  /** `M x1 y1 Q cx cy x2 y2` — one quadratic curve, tail to tip. */
  d: string;
  /** The head: tip first, then the two barbs. */
  points: string;
  /** The shaft's closed outline, tail to where it stops inside the head. */
  shaft: string;
  /** The curve from the tail to where the shaft stops: one quadratic, what a ghost's dashes run along. */
  stem: string;
}

const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const r1 = (n: number): string => (Math.round(n * 10) / 10).toString();

/**
 * The curved arrow from (x1, y1) to (x2, y2): a straight arrow reads poorly, so every arrow curves.
 *
 * The control point sits off the chord's midpoint along a normal to it. `side` 1 (the default) is
 * always the same rotational side of the travel direction, so the bow turns smoothly as a free
 * drag sweeps around its tail and never flips: a rightward arrow arcs up, an upward one arcs left.
 * `side` -1 is the mirror; an arrow with a target picks one by `bendToward`. The head lies along
 * the curve's own tangent at the tip (control point → tip), so it points the way the shaft arrives,
 * not along the chord. `weight` runs from a committed arrow (0) to a ghost (1); a commit tweens it.
 */
export function arrowShape(x1: number, y1: number, x2: number, y2: number, weight = 0, side: Side = 1): ArrowShape {
  const [cx, cy] = controlOf(x1, y1, x2, y2, side);
  const len = Math.hypot(x2 - x1, y2 - y1);
  const angle = len === 0 ? 0 : Math.atan2(y2 - cy, x2 - cx);
  // A short arrow keeps a head it can carry: never more than half its own chord.
  const head = Math.min(lerp(SOLID.head, GHOST.head, weight), len / 2);
  return {
    d: `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`,
    points: [
      `${x2},${y2}`,
      `${x2 - head * Math.cos(angle - SPREAD)},${y2 - head * Math.sin(angle - SPREAD)}`,
      `${x2 - head * Math.cos(angle + SPREAD)},${y2 - head * Math.sin(angle + SPREAD)}`,
    ].join(' '),
    ...shaftOf([x1, y1, cx, cy, x2, y2], head * Math.cos(SPREAD) * SHAFT_INTO_HEAD, weight),
  };
}

/** Which way an arrow bows off its chord (`arrowShape`). */
export type Side = 1 | -1;

/** The curve's control point: off the chord's midpoint by the bow, on `side`. */
function controlOf(x1: number, y1: number, x2: number, y2: number, side: Side): [number, number] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  const bow = len === 0 ? 0 : (side * Math.min(BOW_MAX, Math.max(BOW_MIN, len * BOW, Math.min(ARC_MIN, len / 2)))) / len;
  return [(x1 + x2) / 2 + dy * bow, (y1 + y2) / 2 - dx * bow];
}

/**
 * The side an arrow from `from` to `tip` bows to, so its head points as nearly as it can at
 * `centre`, its target's middle. The head's direction is the curve's tangent at the tip; it is
 * compared with the line from the head's base (a head's length back along it) to the centre. A tip
 * on the centre itself points there either way, and keeps side 1.
 */
export function bendToward(from: Point, tip: Point, centre: Point): Side {
  const miss = (side: Side): number => {
    const [cx, cy] = controlOf(from.x, from.y, tip.x, tip.y, side);
    const hx = tip.x - cx;
    const hy = tip.y - cy;
    const hl = Math.hypot(hx, hy) || 1;
    const bx = centre.x - (tip.x - (hx / hl) * SOLID.head);
    const by = centre.y - (tip.y - (hy / hl) * SOLID.head);
    return Math.abs(Math.atan2(hx * by - hy * bx, hx * bx + hy * by));
  };
  return miss(-1) < miss(1) - 1e-9 ? -1 : 1;
}

/** Samples along the curve: plenty for a smooth outline at any board size. */
const SAMPLES = 24;

/**
 * The shaft: the curve from the tail to `short` (arc length) before the tip, as an outline offset
 * to either side by a width that eases from `tail` to `neck` and closed with a round tail, and as
 * the bare curve itself (the stem).
 */
function shaftOf(p: readonly number[], short: number, weight: number): { shaft: string; stem: string } {
  const [x0, y0, cx, cy, x2, y2] = p as [number, number, number, number, number, number];
  const at = (t: number): [number, number] => {
    const u = 1 - t;
    return [u * u * x0 + 2 * u * t * cx + t * t * x2, u * u * y0 + 2 * u * t * cy + t * t * y2];
  };
  // Arc lengths, to find where along t the shaft stops.
  const lens = [0];
  let [px, py] = at(0);
  for (let i = 1; i <= SAMPLES; i++) {
    const [x, y] = at(i / SAMPLES);
    lens.push(lens[i - 1]! + Math.hypot(x - px, y - py));
    px = x;
    py = y;
  }
  const total = lens[SAMPLES]!;
  const want = Math.max(0, total - short);
  let i = 1;
  while (i < SAMPLES && lens[i]! < want) i++;
  const span = lens[i]! - lens[i - 1]!;
  const end = (i - 1 + (span === 0 ? 0 : (want - lens[i - 1]!) / span)) / SAMPLES;
  const tail = lerp(SOLID.tail, GHOST.tail, weight) / 2;
  const neck = lerp(SOLID.neck, GHOST.neck, weight) / 2;
  const left: string[] = [];
  const right: string[] = [];
  for (let k = 0; k <= SAMPLES; k++) {
    const t = (end * k) / SAMPLES;
    const [x, y] = at(t);
    // The tangent, then the normal to it.
    let tx = 2 * (1 - t) * (cx - x0) + 2 * t * (x2 - cx);
    let ty = 2 * (1 - t) * (cy - y0) + 2 * t * (y2 - cy);
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    const e = k / SAMPLES;
    const w = tail + (neck - tail) * (1 - (1 - e) * (1 - e));
    left.push(`${r1(x - ty * w)} ${r1(y + tx * w)}`);
    right.push(`${r1(x + ty * w)} ${r1(y - tx * w)}`);
  }
  // The curve up to `end`, exactly: de Casteljau's first half keeps the tail, pulls the control
  // point `end` of the way toward the old one, and ends on the curve's own point at `end`.
  const [ex, ey] = at(end);
  const stem = `M ${r1(x0)} ${r1(y0)} Q ${r1(x0 + (cx - x0) * end)} ${r1(y0 + (cy - y0) * end)} ${r1(ex)} ${r1(ey)}`;
  return { shaft: `M ${left.join(' L ')} L ${right.reverse().join(' L ')} A ${r1(tail)} ${r1(tail)} 0 0 1 ${left[0]} Z`, stem };
}

/**
 * The one arrow element every screen that draws one builds, drawn by the one `.arrow` block
 * (`./arrow.css`). `className` adds the caller's own classes, a modifier and the marker its readers
 * find it by; `testid` is its own marker too. `ghost` draws it as an aim still in progress.
 */
export function newArrow(opts: { className?: string; testid?: string; ghost?: boolean } = {}): SVGSVGElement {
  const svg = el('svg', opts.className === undefined ? 'arrow' : `arrow ${opts.className}`);
  if (opts.testid !== undefined) svg.setAttribute('data-testid', opts.testid);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(el('path', 'arrow__spine'));
  for (const layer of ['rim', 'core'] as const) {
    const g = el('g', `arrow__${layer}`);
    g.append(el('path', 'arrow__shaft'));
    // Only a ghost travels: a committed arrow never carries the dashes.
    if (opts.ghost === true) g.append(el('path', 'arrow__stem'));
    g.append(el('polygon', 'arrow__head'));
    svg.append(g);
  }
  svg.toggleAttribute('data-ghost', opts.ghost === true);
  return svg;
}

/**
 * Crack a decided arrow (`data-brittle`): its shaft becomes the ghost's stems, cut to `CRACKS` and
 * standing still, the rim's chunks `RIM_OVER` longer as a ghost's are. The next `positionArrow` shapes them.
 */
export function crack(svg: SVGSVGElement): void {
  if (svg.hasAttribute('data-brittle')) return;
  for (const g of svg.querySelectorAll('.arrow__rim, .arrow__core')) {
    const stem = el('path', 'arrow__stem');
    const grow = g.classList.contains('arrow__rim') ? RIM_OVER : 0;
    stem.style.strokeDasharray = CRACKS.map((n, i) => (i % 2 === 0 ? n + grow : n - grow)).join(' ');
    stem.style.strokeDashoffset = String(grow / 2);
    g.querySelector('.arrow__head')!.before(stem);
  }
  svg.removeAttribute('data-settle');
  svg.setAttribute('data-brittle', '');
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, className: string): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  if (className !== '') node.setAttribute('class', className);
  return node;
}

/** Where an arrow was last shaped, overlay-relative, and the side it bows to. */
export type ArrowEnds = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly side: Side };

/** Where each arrow was last shaped, so it can be re-shaped at another weight (`arrowEnds`). */
const shaped = new WeakMap<SVGSVGElement, ArrowEnds>();

/**
 * Shape an arrow `newArrow` built, from `from` to `tip`, both in client coordinates, against `box` (the
 * overlay's own). `to`, the target's box when the arrow has one, picks the side it bows to (`bendToward`).
 */
export function positionArrow(svg: SVGSVGElement, from: Point, tip: Point, box: DOMRect, to?: Rect): void {
  const side = to === undefined ? 1 : bendToward(from, tip, { x: (to.left + to.right) / 2, y: (to.top + to.bottom) / 2 });
  const ends = { x1: from.x - box.left, y1: from.y - box.top, x2: tip.x - box.left, y2: tip.y - box.top, side };
  shaped.set(svg, ends);
  writeArrow(svg, arrowShape(ends.x1, ends.y1, ends.x2, ends.y2, svg.hasAttribute('data-ghost') ? 1 : 0, side));
}

/** Where `positionArrow` last put `svg`, or undefined when it never has: what a commit re-shapes at another weight (`writeArrow`). */
export function arrowEnds(svg: SVGSVGElement): ArrowEnds | undefined {
  return shaped.get(svg);
}

/** Write `shape` into `svg`'s paths, and into its glow if it breathes. */
export function writeArrow(svg: SVGSVGElement, { d, points, shaft, stem }: ArrowShape): void {
  // Unchanged is left alone: a write the next box read must lay out, on every paint, for an arrow that stood still.
  if (svg.querySelector('.arrow__spine')?.getAttribute('d') !== d) syncGlow(svg, { d, points, shaft });
  for (const p of svg.querySelectorAll('.arrow__spine')) if (p.getAttribute('d') !== d) p.setAttribute('d', d);
  for (const p of svg.querySelectorAll('.arrow__stem')) if (p.getAttribute('d') !== stem) p.setAttribute('d', stem);
  for (const p of svg.querySelectorAll('.arrow__shaft')) if (p.getAttribute('d') !== shaft) p.setAttribute('d', shaft);
  for (const p of svg.querySelectorAll('.arrow__head')) if (p.getAttribute('points') !== points) p.setAttribute('points', points);
}

/** A brittle arrow shakes about its tail (`arrow.css`), so its source stays put and the head trembles. */
export function shakeFromTail(svg: SVGSVGElement): void {
  const ends = shaped.get(svg);
  if (ends === undefined) return;
  const origin = `${r1(ends.x1)}px ${r1(ends.y1)}px`;
  if (svg.style.transformOrigin !== origin) svg.style.transformOrigin = origin;
}

/** How far outside its target's box the brackets stand, and how long each arm is. */
const MARK_PAD = 6;
const MARK_ARM = 18;

/**
 * The corner brackets on the box `to` (client coordinates, against `box`): the target an aim is
 * snapped to, before it is committed. Brackets, never a ring, and only while the target is being
 * chosen: on every decided target they are noise.
 */
export function markArrow(svg: SVGSVGElement, to: Rect, box: DOMRect): void {
  let mark = svg.querySelector('.arrow__mark');
  if (mark === null) {
    mark = el('g', 'arrow__mark');
    mark.append(el('path', 'arrow__mark-rim'), el('path', 'arrow__mark-core'));
    svg.append(mark);
  }
  const [x0, y0, x1, y1] = [to.left - box.left - MARK_PAD, to.top - box.top - MARK_PAD, to.right - box.left + MARK_PAD, to.bottom - box.top + MARK_PAD].map(r1).map(Number) as [number, number, number, number];
  const a = MARK_ARM;
  const d =
    `M ${x0} ${y0 + a} L ${x0} ${y0} L ${x0 + a} ${y0} M ${x1 - a} ${y0} L ${x1} ${y0} L ${x1} ${y0 + a} ` +
    `M ${x1} ${y1 - a} L ${x1} ${y1} L ${x1 - a} ${y1} M ${x0 + a} ${y1} L ${x0} ${y1} L ${x0} ${y1 - a}`;
  if (mark.querySelector('path')?.getAttribute('d') !== d) for (const p of mark.querySelectorAll('path')) p.setAttribute('d', d);
}
/** Each breathing arrow's glow layer. */
const glows = new WeakMap<SVGSVGElement, SVGSVGElement>();
/** How far the glow's blur reaches past what it copies. */
const GLOW_PAD = 16;

/**
 * Start or stop `svg` breathing: the item it belongs to is, or is no longer, the next to happen.
 * The glow is the arrow's sibling, beneath it (`arrow.css`), so whoever removes the arrow removes
 * it through `removeArrow`.
 */
export function breathe(svg: SVGSVGElement, on: boolean): void {
  const glow = glows.get(svg);
  if (on === (glow !== undefined)) return;
  svg.toggleAttribute('data-next', on);
  if (!on) {
    glow!.remove();
    glows.delete(svg);
    return;
  }
  const layer = el('svg', 'arrow-glow');
  layer.setAttribute('aria-hidden', 'true');
  layer.append(el('path', 'arrow-glow__body'));
  svg.after(layer);
  glows.set(svg, layer);
  syncGlow(svg);
}

/** Take an arrow away, and its glow with it. */
export function removeArrow(svg: Element): void {
  if (svg instanceof SVGSVGElement) {
    glows.get(svg)?.remove();
    glows.delete(svg);
  }
  svg.remove();
}

/** Copy the arrow (or its new shape) into its glow, and fit the glow's box to it. */
function syncGlow(svg: SVGSVGElement, shape?: Pick<ArrowShape, 'd' | 'points' | 'shaft'>): void {
  const glow = glows.get(svg);
  if (glow === undefined) return;
  const shaft = shape?.shaft ?? svg.querySelector('.arrow__shaft')?.getAttribute('d') ?? '';
  const points = shape?.points ?? svg.querySelector('.arrow__head')?.getAttribute('points') ?? '';
  const spine = shape?.d ?? svg.querySelector('.arrow__spine')?.getAttribute('d') ?? '';
  glow.querySelector('.arrow-glow__body')!.setAttribute('d', points === '' ? shaft : `${shaft} M ${points.replaceAll(' ', ' L ').replaceAll(',', ' ')} Z`);
  // The box: the curve's hull (a quadratic lies inside its three points), padded for the blur.
  const n = spine.replace(/[MQ]/g, ' ').trim().split(/\s+/).map(Number);
  const xs = [n[0], n[2], n[4]].filter((v): v is number => Number.isFinite(v));
  const ys = [n[1], n[3], n[5]].filter((v): v is number => Number.isFinite(v));
  // A spine missing either axis has no box: Math.min of nothing is Infinity, an invalid viewBox.
  if (xs.length === 0 || ys.length === 0) return;
  const [left, top] = [Math.min(...xs) - GLOW_PAD, Math.min(...ys) - GLOW_PAD];
  const [width, height] = [Math.max(...xs) - left + GLOW_PAD, Math.max(...ys) - top + GLOW_PAD];
  glow.setAttribute('viewBox', `${r1(left)} ${r1(top)} ${r1(width)} ${r1(height)}`);
  glow.style.left = `${r1(left)}px`;
  glow.style.top = `${r1(top)}px`;
  glow.style.width = `${r1(width)}px`;
  glow.style.height = `${r1(height)}px`;
}

/**
 * How far into its target an edge-aimed tip lands: this share of the way from the edge point to
 * the target's centre, so the head lands a little inside the target rather than on its edge.
 */
export const TIP_INSET = 0.25;

/**
 * Closer than this (the tail to the target's box) and the arrow runs to the target's CENTRE, over
 * the boxes, instead of to its nearest edge. A board card is 60-115px wide with a 6-8px gap, so a
 * neighbour's edge is 36-66px from the source's centre and the next card over is 100px and more:
 * this sits between.
 */
export const ADJACENT_PX = 72;

/**
 * Where an arrow from `from` runs when its target is the box `to`: the tail as given and the tip at
 * the nearest of eight points on the target's edge, carried `TIP_INSET` of the way toward its centre
 * so the head lands ON the target — except that a target touching the source, or the source itself,
 * gets no visible arrow that way. So:
 *
 *  - the tail INSIDE the target (it targets itself): the arrow is an arc over the box, from its
 *    bottom to its top — the bow (`arrowShape`) swings it out to the side;
 *  - the target within `ADJACENT_PX` of the tail, and `neighbours` not false: the tip is the
 *    target's centre, so the shaft crosses the boxes, which the overlay draws over. A caller says
 *    `neighbours: false` for a target it never draws beside the source (across a table): the arrow
 *    there crosses the gap and lands inside the edge, however close.
 *
 * Pure, on boxes: `arrow.test.ts` drives it with numbers.
 */
export function aimAt(from: Point, to: Rect, opts: { neighbours?: boolean } = {}): { from: Point; tip: Point } {
  const centre = { x: (to.left + to.right) / 2, y: (to.top + to.bottom) / 2 };
  if (inside(to, from)) return { from: { x: centre.x, y: to.bottom - 4 }, tip: { x: centre.x, y: to.top + 4 } };
  const dx = Math.max(to.left - from.x, 0, from.x - to.right);
  const dy = Math.max(to.top - from.y, 0, from.y - to.bottom);
  if (opts.neighbours !== false && Math.hypot(dx, dy) < ADJACENT_PX) return { from, tip: centre };
  const edge = edgeNearest(to, from);
  return { from, tip: { x: lerp(edge.x, centre.x, TIP_INSET), y: lerp(edge.y, centre.y, TIP_INSET) } };
}

/**
 * The shortest arrow between two overlapping boxes (`aimBetween`): room for a whole head
 * (`SOLID.head`) and an arc that reads as one.
 */
export const HOP_MIN = 120;

/**
 * How far down its box an arrow between boxes starts, as a share of the box's height: the top
 * centre, pulled halfway in from the edge toward the middle.
 */
export const ORIGIN_DOWN = 0.25;

/**
 * The arrow from the box `own` to the box `to`, both drawn on one layer where boxes may overlap (a
 * stack of cards). It always leaves from `own`'s top centre, `ORIGIN_DOWN` of the way down, whichever
 * way its target lies, and lands just inside the target (`aimAt`). When that would be shorter than
 * `HOP_MIN` — two boxes side by side, or overlapping — it lands on the target's middle instead: boxes
 * overlap at their edges, so an edge of the target may be under a neighbour; its middle never is. A
 * middle nearer than `HOP_MIN` is reached past, along the same line, so the head stays whole.
 */
export function aimBetween(own: Rect, to: Rect): { from: Point; tip: Point } {
  const from = { x: (own.left + own.right) / 2, y: own.top + (own.bottom - own.top) * ORIGIN_DOWN };
  if (!inside(to, from)) {
    const straight = aimAt(from, to, { neighbours: false });
    if (Math.hypot(straight.tip.x - from.x, straight.tip.y - from.y) >= HOP_MIN) return straight;
  }
  const dx = (to.left + to.right) / 2 - from.x;
  const dy = (to.top + to.bottom) / 2 - from.y;
  const d = Math.hypot(dx, dy);
  if (d >= HOP_MIN) return { from, tip: { x: from.x + dx, y: from.y + dy } };
  // Two boxes on top of each other have no line between them: down, across the target.
  const [ux, uy] = d < 1 ? [0, 1] : [dx / d, dy / d];
  return { from, tip: { x: from.x + ux * HOP_MIN, y: from.y + uy * HOP_MIN } };
}

/** The nearest of the box's eight edge points (corners and mid-sides) to `from`. */
export function edgeNearest(r: Rect, from: Point): Point {
  const xs = [r.left, (r.left + r.right) / 2, r.right];
  const ys = [r.top, (r.top + r.bottom) / 2, r.bottom];
  let best: Point = { x: r.left, y: r.top };
  let bestD = Infinity;
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      if (row === 1 && col === 1) continue;
      const p = { x: xs[col]!, y: ys[row]! };
      const d = Math.hypot(p.x - from.x, p.y - from.y);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
  }
  return best;
}

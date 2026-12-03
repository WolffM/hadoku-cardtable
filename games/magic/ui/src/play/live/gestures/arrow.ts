/*
 * The board's one arrow. Ours: a curved, tapered ribbon and a swept head, no card
 * frame, no mana symbol, no tap symbol — nothing of WotC's (`CLAUDE.md`).
 *
 * Re-homed from `../LiveBoard.tsx`'s `Targeter` (wave 20), which drew it with
 * `createPortal`. The curve is one quadratic (`arrowShape`) since 2026-10-05; the
 * ribbon look since 2026-10-28 (the operator: arrows were *"quite ugly and in some
 * cases very difficult to see"* on some themes).
 *
 * One SVG per arrow, in the overlay's own coordinates:
 *
 *   path.arrow__spine        the curve itself, tail to tip — never painted. It is
 *                            the FIRST path, so every reader that takes an arrow's
 *                            `M x1 y1 Q cx cy x2 y2` off `querySelector('path')`
 *                            (`e2e/arrow.spec.ts` and the specs after it) keeps
 *                            reading the curve.
 *   g.arrow__rim             the shaft's outline and the head, in the rim colour,
 *   g.arrow__core            then the same two again in the arrow's own colour on
 *                            top: one ribbon with an outline that clears 3:1 on every
 *                            theme's board (`arrow.css`), whatever the colour itself.
 *   g.arrow__mark            the corner brackets on the target, only while it is being chosen (`markArrow`).
 *
 * The item that resolves next BREATHES (`breathe`): a blurred copy of its arrow in a
 * sibling `svg.arrow-glow`, sized to them, whose opacity rises and falls. Only that layer's
 * opacity moves, so the compositor runs the pulse and nothing is drawn again per frame
 * (`composited-loops.test.ts`: a breathing `filter` once ran a game at 7 fps); the arrow itself
 * stays still, at full contrast.
 *
 * A GHOST (`data-ghost`) is an arrow still being aimed, this seat's targeter or the
 * other seat's: its shaft is square, outlined chunks travelling toward the tip — two
 * dashed strokes along a STEM (the curve, stopped inside the head), the rim's dash 2px
 * longer at each end so every chunk keeps its outline, animated in CSS, not here.
 * Strokes, not masks over the ribbon: a mask is repainted whole on every frame of the
 * travel, and measured (`scripts/fps`, crowded board) that cost more than a core while
 * aiming. Committing it (`commitArrowAt`) closes the gaps and settles it into the ribbon.
 *
 * A BRITTLE arrow (`data-brittle`, `crack`) is a decided block that is not enough on its own: the
 * lone blocker of a menace attacker. The same stems, cut into a fixed uneven pattern (`CRACKS`)
 * that never travels, so it cannot be taken for an aim; faded, its head hollow, and a short shake
 * every few seconds (`arrow.css`). When a second blocker joins, the same close a commit runs knits
 * it into the ribbon (`settle`).
 */
import { centreOf } from '../../lift.ts';
import { everyFrame, prefersReducedMotion } from '@hadoku/ui-shell/motion';
import type { AutoTargetArrow } from './auto-targets.ts';
import type { DropTarget, Point } from './types.ts';
import './arrow.css';

const SVG = 'http://www.w3.org/2000/svg';

export interface ArrowSpec {
  /** The tail, in client coordinates. */
  from: Point;
  /** Where the pointer is, in client coordinates — the tip when nothing snaps. */
  to: Point;
  source: number | null;
  target: DropTarget | null;
  /** The element the tip snaps to, or null. */
  snap: Element | null;
  /**
   * The element the arrow leaves from, or null when it leaves from a bare
   * point. While the pointer is over it there is no arrow: one aimed into its
   * own tail points at nothing.
   */
  tail: Element | null;
  mode: 'drag' | 'click';
  /**
   * Targets already chosen, each with its own arrow standing (`install.ts`'s `aim` arrows). The aim
   * draws nothing over one of these, as it draws nothing over a target it has just committed to.
   */
  chosen?: ReadonlySet<Element>;
}

/**
 * How far the shaft bows off its chord: a share of the chord's length, never
 * flatter than `BOW_MIN` and never deeper than `BOW_MAX` (a hand-to-far-corner
 * drag stays a gentle sweep). A short arrow bows at least `ARC_MIN`, or half its
 * chord when that is less: the operator, 2026-10-30, on a counter war: *"the
 * arrows are too small and they look weird"* — a share of a short chord was
 * nearly straight.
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
const RIM_OVER = 4;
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
 * The curved arrow from (x1, y1) to (x2, y2) — the operator, 2026-10-05: *"the
 * straight arrow looks ugly … show a curved arrow in pretty much all cases"*.
 *
 * The control point sits off the chord's midpoint along a normal to it. `side` 1 (the default) is
 * always the same rotational side of the travel direction, so the bow turns smoothly as a free
 * drag sweeps around its tail and never flips: a rightward arrow arcs up, an upward one arcs left.
 * `side` -1 is the mirror; an arrow with a target card picks one by `bendToward`. The head lies along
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
 * `centre`, its target's middle: the operator, 2026-10-31: *"when choosing whether to arc left or
 * right we should pick the direction that results in the vector of the ending arrow that points
 * closest to the center of the target card."* The head's direction is the curve's tangent at the
 * tip; it is compared with the line from the head's base (a head's length back along it) to the
 * centre. A tip on the centre itself points there either way, and keeps side 1.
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
 * The one arrow element every screen that draws one builds, drawn by the one
 * `.arrow` block (`./arrow.css`): the interactive targeter and the passive
 * combat arrows here, `live/placed.ts`'s stack arrows and `live/presence.ts`'s
 * mirror of the OTHER seat's aim. `className` adds the caller's own classes, a
 * modifier and the marker its readers find it by; `testid` is its own marker too.
 * `ghost` draws it as an aim still in progress.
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
 * standing still, the rim's chunks `RIM_OVER` longer as a ghost's are. The next `write` shapes them.
 */
function crack(svg: SVGSVGElement): void {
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

/** Where each arrow was last shaped, overlay-relative, so a commit can re-shape it at another weight. */
const shaped = new WeakMap<SVGSVGElement, { x1: number; y1: number; x2: number; y2: number; side: Side }>();

/**
 * Shape an arrow `newArrow` built, from `from` to `tip`, both in client coordinates, against `box` (the
 * overlay's own). `to`, the target's box when the arrow has one, picks the side it bows to (`bendToward`).
 */
export function positionArrow(svg: SVGSVGElement, from: Point, tip: Point, box: DOMRect, to?: Box): void {
  const side = to === undefined ? 1 : bendToward(from, tip, { x: (to.left + to.right) / 2, y: (to.top + to.bottom) / 2 });
  const ends = { x1: from.x - box.left, y1: from.y - box.top, x2: tip.x - box.left, y2: tip.y - box.top, side };
  shaped.set(svg, ends);
  write(svg, arrowShape(ends.x1, ends.y1, ends.x2, ends.y2, svg.hasAttribute('data-ghost') ? 1 : 0, side));
}

function write(svg: SVGSVGElement, { d, points, shaft, stem }: ArrowShape): void {
  // Unchanged is left alone: a write the next box read must lay out, on every paint, for an arrow that stood still.
  if (svg.querySelector('.arrow__spine')?.getAttribute('d') !== d) syncGlow(svg, { d, points, shaft });
  for (const p of svg.querySelectorAll('.arrow__spine')) if (p.getAttribute('d') !== d) p.setAttribute('d', d);
  for (const p of svg.querySelectorAll('.arrow__stem')) if (p.getAttribute('d') !== stem) p.setAttribute('d', stem);
  for (const p of svg.querySelectorAll('.arrow__shaft')) if (p.getAttribute('d') !== shaft) p.setAttribute('d', shaft);
  for (const p of svg.querySelectorAll('.arrow__head')) if (p.getAttribute('points') !== points) p.setAttribute('points', points);
}

/** How far outside its target's box the brackets stand, and how long each arm is. */
const MARK_PAD = 6;
const MARK_ARM = 18;

/**
 * The corner brackets on the box `to` (client coordinates, against `box`): the target an aim is
 * snapped to, before it is committed. Brackets, never a ring: the accent outline already means
 * "you can pick this" and the warn glow "this can act". Only while it is being chosen — the
 * operator, 2026-10-30: *"the corner targeter boxes are ugly. i think i only want to keep those for
 * when a target hasn't been committed yet. they are way too noisy."*
 */
function markArrow(svg: SVGSVGElement, to: { left: number; top: number; right: number; bottom: number }, box: DOMRect): void {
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
 * Start or stop `svg` breathing: the item it belongs to is, or is no longer, the next to resolve.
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
 * Draw (or move) the one arrow inside `overlay`.
 *
 * Idempotent: the SVG is created on the first call and updated in place after
 * it, so a pointermove does not churn the DOM. Everything is in the overlay's
 * own coordinates, so it is correct wherever lane A puts the overlay.
 */
export function drawArrow(overlay: HTMLElement, spec: ArrowSpec): void {
  if (spec.tail !== null && within(spec.tail.getBoundingClientRect(), spec.to)) {
    clearArrow(overlay);
    return;
  }
  // A target that already has its arrow gets no second one. And a press that chose one stays under the
  // pointer: a drift of the hand repaints before Forge has answered, over a face no longer offered, so
  // until that answer the aim the press committed is the only arrow from its source.
  if (endsOnChosen(spec) || awaiting(spec.source)) {
    clearArrow(overlay);
    return;
  }
  const aimed = spec.snap === null ? { from: spec.from, tip: spec.to } : aimOn(spec.snap, spec.from, spec.target?.kind === 'player' ? 'player' : 'card');
  let svg = overlay.querySelector<SVGSVGElement>('[data-testid="targeter"]');
  if (svg === null) {
    svg = newArrow({ testid: 'targeter', ghost: true });
    overlay.append(svg);
  }
  snapped.set(svg, spec.snap);
  flag(svg, 'data-source', spec.source === null ? null : String(spec.source));
  flag(svg, 'data-target', spec.target === null ? null : `${spec.target.kind}:${spec.target.id}`);
  flag(svg, 'data-snapped', spec.snap === null ? null : 'true');
  flag(svg, 'data-mode', spec.mode);
  const box = overlay.getBoundingClientRect();
  const to = spec.snap?.getBoundingClientRect();
  positionArrow(svg, aimed.from, aimed.tip, box, to);
  if (to !== undefined) markArrow(svg, to, box);
  else svg.querySelector('.arrow__mark')?.remove();
}

/**
 * The arrow would end on a target already chosen: snapped to it, or, not snapped, with its tip (the
 * pointer) inside it. The aim snaps only to what Forge offers this instant, and a chosen target can stop
 * reading as offered while the pointer is still on it, so the snap alone let a second arrow stand there.
 */
function endsOnChosen(spec: ArrowSpec): boolean {
  if (spec.chosen === undefined || spec.chosen.size === 0) return false;
  if (spec.snap !== null) return spec.chosen.has(spec.snap);
  for (const el of spec.chosen) if (within(el.getBoundingClientRect(), spec.to)) return true;
  return false;
}

/** The element each targeter's tip snapped to when it was last drawn. */
const snapped = new WeakMap<SVGSVGElement, Element | null>();

/** The committed arrows still standing, each with the element it settled on. */
const committed = new Map<SVGSVGElement, { target: Element; aim: string | null; staged: boolean; expiry: ReturnType<typeof setTimeout> }>();

/** How long the gaps take to close, and how long a committed arrow waits for the arrow that replaces it. */
export const CLOSE_MS = 280;
export const COMMITTED_MAX_MS = 4000;

/**
 * A press or a release on `node`: if the targeter's tip is snapped to the element `node` is in,
 * that is the aim committed — whichever sender then answers Forge (a drag's `commitDrag`, a
 * card's own click, a held group's attack). The ghost closes into a solid arrow where it stands,
 * and stays until the arrow Forge's answer draws to the same target arrives (`retireCommitted`),
 * its target leaves the board or the stack item aimed at it has come and gone (`followStack`),
 * the gesture is cancelled (`clearCommitted`), or `COMMITTED_MAX_MS` passes.
 *
 * It leaves the `targeter` testid behind, so it is never the live arrow to anything that reads one.
 */
export function commitArrowAt(overlay: HTMLElement | null, node: EventTarget | null): void {
  const svg = overlay?.querySelector<SVGSVGElement>('[data-testid="targeter"][data-snapped]') ?? null;
  const target = svg === null ? null : (snapped.get(svg) ?? null);
  if (svg === null || target === null || !(node instanceof Node) || !target.contains(node)) return;
  svg.setAttribute('data-testid', 'targeter-committed');
  committed.set(svg, { target, aim: svg.getAttribute('data-target'), staged: false, expiry: setTimeout(() => retire(svg), COMMITTED_MAX_MS) });
  settle(svg);
}

/**
 * The gaps close — a ghost's as its head shrinks to its committed size, a brittle arrow's where it
 * stands — then the ribbon takes over from the dashes and the rim bumps once (`arrow.css`'s
 * `data-settle`). The one close for both: a commit (`commitArrowAt`) and a knit (`drawAutoTargetArrows`).
 */
function settle(svg: SVGSVGElement): void {
  const ends = shaped.get(svg);
  const dashes = [...svg.querySelectorAll<SVGPathElement>('.arrow__stem')];
  const weight = svg.hasAttribute('data-ghost') ? 1 : 0;
  const pattern = svg.hasAttribute('data-brittle') ? CRACKS : [DASH, GAP];
  // Committed: the target is chosen, and its brackets go at once.
  svg.querySelector('.arrow__mark')?.remove();
  const solid = (): void => {
    svg.removeAttribute('data-ghost');
    svg.removeAttribute('data-brittle');
    svg.removeAttribute('data-closing');
    dashes.forEach((p) => p.remove());
    if (ends !== undefined) write(svg, arrowShape(ends.x1, ends.y1, ends.x2, ends.y2, 0, ends.side));
    svg.setAttribute('data-settle', '');
  };
  if (ends === undefined || prefersReducedMotion()) {
    solid();
    return;
  }
  svg.setAttribute('data-closing', '');
  // The travel stops where it is: each dash keeps the offset its animation had reached.
  const offsets = dashes.map((p) => getComputedStyle(p).strokeDashoffset);
  dashes.forEach((p, i) => {
    p.style.strokeDashoffset = offsets[i]!;
    p.style.animation = 'none';
  });
  const start = performance.now();
  const stop = everyFrame((now) => {
    if (!svg.isConnected) return null;
    const k = Math.min(1, (now - start) / CLOSE_MS);
    if (k >= 1) return (stop(), solid);
    const e = 1 - (1 - k) ** 3;
    return () => {
      // Each chunk grows into its gap, so the chunks never jump; the rim's stays `RIM_OVER` longer.
      for (const p of dashes) {
        const grow = p.parentElement?.classList.contains('arrow__rim') === true ? RIM_OVER : 0;
        p.style.strokeDasharray = pattern.map((n, i) => (i % 2 === 0 ? n + grow + pattern[i + 1]! * e : Math.max(0, n - grow - n * e))).join(' ');
      }
      write(svg, arrowShape(ends.x1, ends.y1, ends.x2, ends.y2, weight * (1 - e), ends.side));
    };
  });
}

function retire(svg: SVGSVGElement): void {
  const c = committed.get(svg);
  if (c !== undefined) clearTimeout(c.expiry);
  committed.delete(svg);
  svg.remove();
}

/** A committed arrow from `source` still waits for Forge's answer. */
function awaiting(source: number | null): boolean {
  const from = source === null ? null : String(source);
  for (const svg of committed.keys()) if (svg.isConnected && svg.getAttribute('data-source') === from) return true;
  return false;
}

/** The arrows Forge's answer drew have arrived: a committed arrow to any of their targets has done its job. */
export function retireCommitted(overlay: HTMLElement, targets: Iterable<Element>): void {
  if (committed.size === 0) return;
  const to = [...targets];
  for (const [svg, c] of committed) if (overlay.contains(svg) && to.some((t) => same(c.target, t))) retire(svg);
}

/**
 * Two elements stand for the same target: the same node, or the same player, card or stack item by its
 * board id. React may draw a target anew between a press and Forge's answer (a face that stops being a
 * choice), and the node a committed arrow settled on is then gone from the board while its target is not.
 */
function same(a: Element, b: Element): boolean {
  if (a === b) return true;
  const ra = refOf(a);
  return ra !== null && ra === refOf(b);
}

/** The target is still drawn: its own node, or one React drew anew with the same board id (`same`). */
function onBoard(el: Element): boolean {
  if (el.isConnected) return true;
  const ref = refOf(el);
  if (ref === null) return false;
  const [kind, id] = ref.split(':') as [string, string];
  const attrs = kind === 'player' ? ['data-player-id'] : kind === 'card' ? ['data-board-card'] : ['data-stack-id', 'data-placed-spell'];
  return attrs.some((a) => el.ownerDocument.querySelector(`[${a}="${id}"]`) !== null);
}

function refOf(el: Element): string | null {
  const player = el.getAttribute('data-player-id');
  if (player !== null) return `player:${player}`;
  const card = el.getAttribute('data-board-card');
  if (card !== null) return `card:${card}`;
  const item = el.getAttribute('data-stack-id') ?? el.getAttribute('data-placed-spell');
  return item === null ? null : `stack:${item}`;
}

/**
 * Forge's stack, on every frame: `aimed` holds each `kind:id` a stack item targets now. A committed arrow
 * whose target has left the board goes at once, and so does one whose stack item has been and gone —
 * the ability resolved before the stack drew its own arrow, which is the one `retireCommitted` waits
 * for. The operator, 2026-11-07, on Guul Draz Assassin: "killed the target very quickly, but then the
 * targeting arrow still lingered there for a few seconds afterwards."
 */
export function followStack(overlay: HTMLElement | null, aimed: ReadonlySet<string>): void {
  for (const [svg, c] of [...committed]) {
    if (overlay !== null && !overlay.contains(svg)) continue;
    if (!onBoard(c.target)) retire(svg);
    else if (c.aim !== null && aimed.has(c.aim)) c.staged = true;
    else if (c.staged) retire(svg);
  }
}

/** The gesture was let go or the board is going: every committed arrow goes with it. */
export function clearCommitted(overlay: HTMLElement | null): void {
  for (const svg of [...committed.keys()]) if (overlay === null || overlay.contains(svg)) retire(svg);
}

/**
 * How far into its target an edge-aimed tip lands: this share of the way from the edge point
 * to the target's centre. The operator, 2026-10-28: *"it would probably be better if the arrow
 * went a bit into the card rather than just pointing at the edge"* — 25%, chosen on the preview.
 */
export const TIP_INSET = 0.25;

/**
 * Closer than this (the tail, a card's centre, to the target's box) and the
 * arrow runs to the target's CENTRE, over the cards, instead of to its nearest
 * edge — ledger Z9. A board card is 60-115px wide with a 6-8px gap, so a
 * neighbour's edge is 36-66px from the source's centre and the next card over
 * is 100px and more: this sits between.
 */
export const ADJACENT_PX = 72;

/**
 * Where an arrow from `from` runs when its target is the box `to`: the tail
 * as given and the tip at the nearest of eight points on the target's edge
 * (Q11), carried `TIP_INSET` of the way toward its centre so the head lands ON
 * the target — except that a target touching the source, or the source itself,
 * gets no visible arrow that way. The operator, 2026-10-07: *"if cryptbreaker
 * has two cards right next to them, and it's trying to target itself and the
 * next two cards, then the arrows should be drawn on top of the card so they
 * are actually visible."* So:
 *
 *  - the tail INSIDE the target (the card targets itself): the arrow is an
 *    arc over the card, from its bottom to its top — the bow (`arrowShape`)
 *    swings it out to the side;
 *  - the target within `ADJACENT_PX` of the tail, on the SAME side of the
 *    table (`neighbours`): the tip is the target's centre, so the shaft
 *    crosses the cards, which the overlay draws over. A card across the
 *    table is never a neighbour, however close the two front rows sit: the
 *    arrow there crosses the gap and lands inside the edge, as it always has
 *    (`w46-attack.spec.ts` pins the attack arrow at the planeswalker).
 *
 * Pure, on boxes: `arrow.test.ts` drives it with numbers.
 */
export function aimAt(
  from: Point,
  to: { left: number; top: number; right: number; bottom: number },
  opts: { neighbours?: boolean } = {},
): { from: Point; tip: Point } {
  const centre = { x: (to.left + to.right) / 2, y: (to.top + to.bottom) / 2 };
  if (within(to, from)) return { from: { x: centre.x, y: to.bottom - 4 }, tip: { x: centre.x, y: to.top + 4 } };
  const dx = Math.max(to.left - from.x, 0, from.x - to.right);
  const dy = Math.max(to.top - from.y, 0, from.y - to.bottom);
  if (opts.neighbours !== false && Math.hypot(dx, dy) < ADJACENT_PX) return { from, tip: centre };
  const edge = edgeNearest(to, from);
  return { from, tip: { x: lerp(edge.x, centre.x, TIP_INSET), y: lerp(edge.y, centre.y, TIP_INSET) } };
}

/**
 * The shortest arrow between stack cards (`aimBetween`): room for a whole head (`SOLID.head`) and an
 * arc that reads as one.
 */
export const HOP_MIN = 120;

type Box = { left: number; top: number; right: number; bottom: number };

/**
 * How far down its card a stack arrow starts, as a share of the card's height: the top centre,
 * pulled halfway in from the edge toward the middle. The operator, 2026-10-31, on a counter war: *"why
 * is it on the left side of the card? i feel like it would make more sense to have it be closer to
 * the 12 o-clock position but 50% inward."*
 */
export const ORIGIN_DOWN = 0.25;

/**
 * The arrow from the card `own` to the box `to`, both drawn on the stack's layer. It always leaves
 * from `own`'s top centre, `ORIGIN_DOWN` of the way down, whichever way its target lies, and lands
 * just inside the target (`aimAt`). When that would be shorter than `HOP_MIN` — two stack cards side
 * by side, or overlapping (the operator, 2026-10-30: *"the arrows are too small and they look weird.
 * probably because the cards are too close"*) — it lands on the target's middle instead: stack cards
 * overlap at their edges (`placed.ts`'s `STACK_CORE`), so an edge of the target may be under a
 * neighbour; its middle never is. A middle nearer than `HOP_MIN` is reached past, along the same
 * line, so the head stays whole.
 */
export function aimBetween(own: Box, to: Box): { from: Point; tip: Point } {
  const from = { x: (own.left + own.right) / 2, y: own.top + (own.bottom - own.top) * ORIGIN_DOWN };
  if (!within(to, from)) {
    const straight = aimAt(from, to, { neighbours: false });
    if (Math.hypot(straight.tip.x - from.x, straight.tip.y - from.y) >= HOP_MIN) return straight;
  }
  const dx = (to.left + to.right) / 2 - from.x;
  const dy = (to.top + to.bottom) / 2 - from.y;
  const d = Math.hypot(dx, dy);
  if (d >= HOP_MIN) return { from, tip: { x: from.x + dx, y: from.y + dy } };
  // Two cards on top of each other have no line between them: down, across the target.
  const [ux, uy] = d < 1 ? [0, 1] : [dx / d, dy / d];
  return { from, tip: { x: from.x + ux * HOP_MIN, y: from.y + uy * HOP_MIN } };
}

/** `p` lies on or inside the box. */
function within(r: { left: number; top: number; right: number; bottom: number }, p: Point): boolean {
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}

/** The nearest of the box's eight edge points (corners and mid-sides) to `from`. */
export function edgeNearest(r: { left: number; top: number; right: number; bottom: number }, from: Point): Point {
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

/**
 * A card is aimed at by `aimAt`; a player's face, a round avatar and not a
 * card, keeps its centre. Neighbours are cards of the same seat: a tail
 * outside the target's `.seat` box (the other side of the table, or the
 * stack band, which has no seat) is aimed at the edge whatever the distance.
 */
function aimOn(snap: Element, from: Point, kind: 'player' | 'card'): { from: Point; tip: Point } {
  if (kind === 'player') return { from, tip: centreOf(snap) };
  const seat = snap.closest('.seat')?.getBoundingClientRect();
  const neighbours = seat === undefined || within(seat, from);
  return aimAt(from, snap.getBoundingClientRect(), { neighbours });
}

/** Take the live arrow away. Absent is fine — this is called on every gesture end. A committed one stays (`commitArrowAt`). */
export function clearArrow(overlay: HTMLElement | null): void {
  overlay?.querySelector('[data-testid="targeter"]')?.remove();
}

/** The persistent arrows' own testid — never `targeter`, so the one interactive arrow and these never collide. */
const AUTO_TESTID = 'stack-target-arrow';

/**
 * Reconcile the overlay's passive arrows against `specs` (item 8): one SVG per
 * spec, keyed by `data-key` so an unchanged pair is left alone across paints,
 * and every key not in `specs` any more is removed — the stack item resolved,
 * or its target left the board. Same ribbon as `drawArrow`, committed. A
 * `brittle` spec cracks its arrow (`crack`); one that stops being brittle knits
 * back into the ribbon (`settle`), the same arrow, never a new one.
 */
export function drawAutoTargetArrows(overlay: HTMLElement, specs: readonly AutoTargetArrow[]): void {
  // Every end read before any arrow is written: one layout for the lot, and none with nothing to draw.
  const aims = specs.filter((spec) => !landedAt(overlay, spec)).map((spec) =>
    spec.toward === undefined
      ? { spec, aimed: aimOn(spec.to, spec.from, spec.kind === 'player' ? 'player' : 'card'), to: spec.to.getBoundingClientRect() }
      : { spec, aimed: { from: spec.from, tip: spec.toward }, to: new DOMRect(spec.toward.x, spec.toward.y, 0, 0) },
  );
  const box = aims.length === 0 ? null : overlay.getBoundingClientRect();
  const seen = new Set<string>();
  for (const { spec, aimed, to } of aims) {
    seen.add(spec.key);
    let svg = overlay.querySelector<SVGSVGElement>(`[data-testid="${AUTO_TESTID}"][data-key="${spec.key}"]`);
    if (svg === null) {
      svg = newArrow({ className: 'arrow--auto', testid: AUTO_TESTID });
      svg.setAttribute('data-key', spec.key);
      svg.setAttribute('data-role', spec.role);
      overlay.append(svg);
    }
    const knit = spec.brittle !== true && svg.hasAttribute('data-brittle') && !svg.hasAttribute('data-closing');
    if (spec.brittle === true) crack(svg);
    standing.set(svg, { to: spec.to, source: spec.source ?? null });
    positionArrow(svg, aimed.from, aimed.tip, box!, to);
    if (knit) settle(svg);
    else if (svg.hasAttribute('data-brittle')) shakeFromTail(svg);
  }
  for (const el of [...overlay.querySelectorAll(`[data-testid="${AUTO_TESTID}"]`)]) {
    if (!seen.has(el.getAttribute('data-key') ?? '')) el.remove();
  }
  retireCommitted(overlay, specs.map((s) => s.to));
}

/** A brittle arrow shakes about its tail (`arrow.css`), so the blocker stays put and the head trembles. */
function shakeFromTail(svg: SVGSVGElement): void {
  const ends = shaped.get(svg);
  if (ends === undefined) return;
  const origin = `${r1(ends.x1)}px ${r1(ends.y1)}px`;
  if (svg.style.transformOrigin !== origin) svg.style.transformOrigin = origin;
}

/** What each arrow that stands for a decided target points at, and the card it comes from. */
const standing = new WeakMap<SVGSVGElement, { to: Element; source: number | null }>();

/**
 * `svg` is a stack item's own arrow (`live/placed.ts`): it stands at `to` for the card `source`. From
 * then on the arrow the gesture layer drew there for that card's cast (its `aim`) has been replaced:
 * it goes now, in the same frame, and is not drawn again (`landedAt`).
 */
export function landArrow(overlay: HTMLElement, svg: SVGSVGElement, to: Element, source: number | null): void {
  standing.set(svg, { to, source });
  if (source === null) return;
  for (const el of overlay.querySelectorAll<SVGSVGElement>(`[data-testid="${AUTO_TESTID}"][data-role="aim"]`)) {
    const s = standing.get(el);
    if (s !== undefined && s.to === to && s.source === source) el.remove();
  }
}

/** An `aim` spec whose card's stack item already stands at the same target. */
function landedAt(overlay: HTMLElement, spec: AutoTargetArrow): boolean {
  if (spec.role !== 'aim' || spec.source === undefined || spec.source === null) return false;
  for (const el of overlay.querySelectorAll<SVGSVGElement>('.placed__arrow')) {
    const s = standing.get(el);
    if (s !== undefined && s.to === spec.to && s.source === spec.source) return true;
  }
  return false;
}

/** Take every passive arrow away — on dispose, so a board left behind carries none. */
export function clearAutoTargetArrows(overlay: HTMLElement | null): void {
  overlay?.querySelectorAll(`[data-testid="${AUTO_TESTID}"]`).forEach((el) => el.remove());
}

/** An attribute that is ABSENT when it has no value — `undefined` in JSX, and what the e2e reads. */
function flag(el: Element, name: string, value: string | null): void {
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}

/*
 * The board's arrows, Magic's half: the targeter a player aims with (`drawArrow`), the commit that
 * closes it into a solid arrow where it stands and keeps it until Forge's answer draws its own
 * (`commitArrowAt`), and the lasting arrows a stack item or a combat draws (`drawAutoTargetArrows`).
 * The arrow itself — its ribbon, ghost, brittle crack, glow and where it aims on a box — is
 * `@hadoku/ui-shell/effects`'s; this sheet (`arrow.css`) binds its colours to the theme. Ours: a
 * curved, tapered ribbon and a swept head, nothing of WotC's (`CLAUDE.md`).
 */
import { centreOf } from '../../lift.ts';
import { everyFrame, inside, prefersReducedMotion } from '@hadoku/ui-shell/motion';
import { aimAt, arrowEnds, arrowShape, crack, CRACKS, DASH, GAP, markArrow, newArrow, positionArrow, RIM_OVER, shakeFromTail, writeArrow } from '@hadoku/ui-shell/effects';
import type { AutoTargetArrow } from './auto-targets.ts';
import type { DropTarget, Point } from './types.ts';
import './arrow.css';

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
 * Draw (or move) the one arrow inside `overlay`.
 *
 * Idempotent: the SVG is created on the first call and updated in place after
 * it, so a pointermove does not churn the DOM. Everything is in the overlay's
 * own coordinates, so it is correct wherever the board puts the overlay.
 */
export function drawArrow(overlay: HTMLElement, spec: ArrowSpec): void {
  if (spec.tail !== null && inside(spec.tail.getBoundingClientRect(), spec.to)) {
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
  for (const el of spec.chosen) if (inside(el.getBoundingClientRect(), spec.to)) return true;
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
  const ends = arrowEnds(svg);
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
    if (ends !== undefined) writeArrow(svg, arrowShape(ends.x1, ends.y1, ends.x2, ends.y2, 0, ends.side));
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
      writeArrow(svg, arrowShape(ends.x1, ends.y1, ends.x2, ends.y2, weight * (1 - e), ends.side));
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
 * A card is aimed at by `aimAt`; a player's face, a round avatar and not a
 * card, keeps its centre. Neighbours are cards of the same seat: a tail
 * outside the target's `.seat` box (the other side of the table, or the
 * stack band, which has no seat) is aimed at the edge whatever the distance.
 */
function aimOn(snap: Element, from: Point, kind: 'player' | 'card'): { from: Point; tip: Point } {
  if (kind === 'player') return { from, tip: centreOf(snap) };
  const seat = snap.closest('.seat')?.getBoundingClientRect();
  const neighbours = seat === undefined || inside(seat, from);
  return aimAt(from, snap.getBoundingClientRect(), { neighbours });
}

/** Take the live arrow away. Absent is fine — this is called on every gesture end. A committed one stays (`commitArrowAt`). */
export function clearArrow(overlay: HTMLElement | null): void {
  overlay?.querySelector('[data-testid="targeter"]')?.remove();
}

/** The persistent arrows' own testid — never `targeter`, so the one interactive arrow and these never collide. */
const AUTO_TESTID = 'stack-target-arrow';

/**
 * Reconcile the overlay's passive arrows against `specs`: one SVG per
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

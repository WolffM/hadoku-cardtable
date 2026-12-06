// @vitest-environment jsdom
/*
 * The targeter's life after the aim (`arrow.ts`'s `commitArrowAt`): a ghost while aiming, closed
 * into a solid arrow by a press on the target it is snapped to, then gone once the arrow Forge's
 * answer draws to that target arrives, the gesture is cancelled, or nothing came.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubBox } from '@hadoku/game-ui/fake-layout.testing.ts';
import { resetFrames } from '@hadoku/ui-shell/motion';
import { CRACKS, newArrow } from '@hadoku/ui-shell/effects';
import { CLOSE_MS, COMMITTED_MAX_MS, clearArrow, clearCommitted, commitArrowAt, drawArrow, drawAutoTargetArrows, followStack, retireCommitted } from './arrow.ts';
import type { AutoTargetArrow } from './auto-targets.ts';
import { insufficientBlockers } from '../combat.ts';
import type { BoardView } from '../../board-view.ts';

let overlay: HTMLElement;
let target: HTMLElement;
let inner: HTMLElement;
let reduced = false;
let frames: FrameRequestCallback[] = [];

beforeEach(() => {
  resetFrames();
  reduced = false;
  frames = [];
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query === '(prefers-reduced-motion: reduce)' }));
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  overlay = document.createElement('div');
  target = document.createElement('div');
  inner = document.createElement('span');
  target.append(inner);
  document.body.append(overlay, target);
});

afterEach(() => {
  clearCommitted(null);
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function aim(): SVGSVGElement {
  drawArrow(overlay, { from: { x: 300, y: 300 }, to: { x: 5, y: 5 }, source: 1, target: { kind: 'card', id: 2 }, snap: target, tail: null, mode: 'click' });
  return overlay.querySelector<SVGSVGElement>('[data-testid="targeter"]')!;
}

/**
 * Stop the page's clock, for a frame that must land partway through the close: the close takes its
 * start from `performance.now()` inside `commitArrowAt`, and on a running clock a runner stalled
 * between the commit and {@link runFramesAfter} ran that frame further in than the test said.
 */
function stopPageClock(): void {
  vi.useFakeTimers({ toFake: ['performance'] });
}

/** Run every queued animation frame `ms` from now on the page's clock. */
function runFramesAfter(ms: number): void {
  const at = performance.now() + ms;
  const queued = frames;
  frames = [];
  for (const f of queued) f(at);
}

describe('the targeter while aiming', () => {
  it('is a ghost: a dashed stem in each layer, its head whole, the curve still the first path', () => {
    const svg = aim();
    expect(svg.hasAttribute('data-ghost')).toBe(true);
    expect(svg.querySelector('path')!.getAttribute('class'), 'the spine is the first path, what every reader parses').toBe('arrow__spine');
    expect(svg.querySelector('path')!.getAttribute('d')).toMatch(/^M 300 300 Q /);
    const stems = svg.querySelectorAll('.arrow__stem');
    expect(stems).toHaveLength(2);
    expect([...stems].map((p) => p.parentElement!.getAttribute('class'))).toEqual(['arrow__rim', 'arrow__core']);
    for (const stem of stems) expect(stem.getAttribute('d'), 'the stem starts at the tail too').toMatch(/^M 300 300 Q /);
    expect(svg.querySelector('mask'), 'no masks: they repaint whole on every frame').toBeNull();
  });

  it('the stem stops inside the head, short of the tip', () => {
    const svg = aim();
    const stem = svg.querySelector('.arrow__stem')!.getAttribute('d')!.replace(/[MQ]/g, ' ').trim().split(/\s+/).map(Number);
    const spine = svg.querySelector('.arrow__spine')!.getAttribute('d')!.replace(/[MQ]/g, ' ').trim().split(/\s+/).map(Number);
    const short = Math.hypot(stem[4]! - spine[4]!, stem[5]! - spine[5]!);
    expect(short).toBeGreaterThan(0);
    expect(short).toBeLessThan(32);
  });

  it('a committed arrow never carries the dashes', () => {
    const svg = newArrow();
    expect(svg.querySelector('.arrow__stem')).toBeNull();
    expect(svg.hasAttribute('data-ghost')).toBe(false);
  });
});

describe('committing the aim', () => {
  it('a press inside the snapped target commits it: it leaves the targeter testid and closes solid', () => {
    stopPageClock();
    const svg = aim();
    commitArrowAt(overlay, inner);
    expect(svg.getAttribute('data-testid')).toBe('targeter-committed');
    expect(overlay.querySelector('[data-testid="targeter"]'), 'no live arrow any more').toBeNull();
    expect(svg.hasAttribute('data-ghost'), 'still a ghost while the gaps close').toBe(true);
    runFramesAfter(CLOSE_MS / 2);
    const mid = svg.querySelector<SVGPathElement>('.arrow__core > .arrow__stem')!.style.strokeDasharray;
    expect(mid, 'halfway: the chunks have grown into their gaps').not.toBe('');
    runFramesAfter(CLOSE_MS + 1);
    expect(svg.hasAttribute('data-ghost')).toBe(false);
    expect(svg.querySelector('.arrow__stem'), 'the ribbon has taken over from the dashes').toBeNull();
    expect(svg.hasAttribute('data-settle'), 'the rim bumps once').toBe(true);
  });

  it('with reduced motion it is solid at once', () => {
    reduced = true;
    const svg = aim();
    commitArrowAt(overlay, inner);
    expect(svg.hasAttribute('data-ghost')).toBe(false);
    expect(frames).toHaveLength(0);
  });

  it('a press anywhere else commits nothing', () => {
    const svg = aim();
    commitArrowAt(overlay, document.body);
    expect(svg.getAttribute('data-testid')).toBe('targeter');
  });

  it('an unsnapped arrow is never committed', () => {
    drawArrow(overlay, { from: { x: 300, y: 300 }, to: { x: 5, y: 5 }, source: 1, target: null, snap: null, tail: null, mode: 'click' });
    commitArrowAt(overlay, inner);
    expect(overlay.querySelector('[data-testid="targeter"]')).not.toBeNull();
  });

  it('survives the gesture layer clearing the live arrow', () => {
    const svg = aim();
    commitArrowAt(overlay, inner);
    clearArrow(overlay);
    expect(svg.isConnected).toBe(true);
  });

  it('goes once an arrow to the same target is drawn, and not for one to another', () => {
    const svg = aim();
    commitArrowAt(overlay, inner);
    retireCommitted(overlay, [document.body]);
    expect(svg.isConnected).toBe(true);
    retireCommitted(overlay, [target]);
    expect(svg.isConnected).toBe(false);
  });

  it('goes when the gesture is cancelled', () => {
    const svg = aim();
    commitArrowAt(overlay, inner);
    clearCommitted(overlay);
    expect(svg.isConnected).toBe(false);
  });

  it('goes by itself if no arrow ever replaces it', () => {
    vi.useFakeTimers();
    const svg = aim();
    commitArrowAt(overlay, inner);
    vi.advanceTimersByTime(COMMITTED_MAX_MS - 1);
    expect(svg.isConnected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(svg.isConnected).toBe(false);
  });
});

/*
 * The operator, 2026-11-07, on Guul Draz Assassin: "killed the target very quickly, but then the targeting
 * arrow still lingered there for a few seconds afterwards." The ability resolved before the stack drew its
 * own arrow, so nothing ever retired the committed one but `COMMITTED_MAX_MS`.
 */
describe('a committed arrow follows the stack', () => {
  it('goes once its target has left the board', () => {
    const svg = aim();
    commitArrowAt(overlay, inner);
    followStack(overlay, new Set());
    expect(svg.isConnected, 'still on the board, still waiting').toBe(true);
    target.remove();
    followStack(overlay, new Set());
    expect(svg.isConnected).toBe(false);
  });

  it('stays while React draws its target anew under the same board id', () => {
    target.setAttribute('data-board-card', '2');
    const svg = aim();
    commitArrowAt(overlay, inner);
    const redrawn = document.createElement('div');
    redrawn.setAttribute('data-board-card', '2');
    target.replaceWith(redrawn);
    followStack(overlay, new Set());
    expect(svg.isConnected).toBe(true);
  });

  it('goes once the stack item aimed at its target has come and gone, and not before it came', () => {
    const svg = aim();
    commitArrowAt(overlay, inner);
    followStack(overlay, new Set(['card:7']));
    expect(svg.isConnected, 'the answer is not on the stack yet').toBe(true);
    followStack(overlay, new Set(['card:2']));
    expect(svg.isConnected, 'on the stack, its own arrow not drawn yet').toBe(true);
    followStack(overlay, new Set());
    expect(svg.isConnected, 'resolved').toBe(false);
  });
});

/*
 * The operator, 2026-11-06: "i saw two targeter arrows being displayed briefly when i played inquisition
 * of kozilek." The press that chose the player stays over them, and the next paint (a fingertip's travel,
 * a drifting mouse) aimed a fresh ghost at the target the committed arrow already stood on.
 */
describe('one arrow per target', () => {
  const arrows = () => overlay.querySelectorAll('svg.arrow').length;
  const aimAt = (at: Element, chosen?: ReadonlySet<Element>) =>
    drawArrow(overlay, { from: { x: 300, y: 300 }, to: { x: 5, y: 5 }, source: 1, target: { kind: 'player', id: 2 }, snap: at, tail: null, mode: 'click', ...(chosen === undefined ? {} : { chosen }) });

  it('until Forge answers a committed aim, its source aims at nothing, the target or anywhere the hand drifts', () => {
    aim();
    commitArrowAt(overlay, inner);
    aimAt(target);
    expect(arrows()).toBe(1);
    drawArrow(overlay, { from: { x: 300, y: 300 }, to: { x: 9, y: 9 }, source: 1, target: null, snap: null, tail: null, mode: 'click' });
    expect(overlay.querySelector('[data-testid="targeter"]'), 'nor a free ghost over a face no longer offered').toBeNull();
    retireCommitted(overlay, [target]);
    aimAt(target);
    expect(overlay.querySelector('[data-testid="targeter"]'), 'once answered, it aims again').not.toBeNull();
  });

  it('knows the target by its board id when React draws it anew between the press and the answer', () => {
    target.setAttribute('data-player-id', '2');
    aim();
    commitArrowAt(overlay, inner);
    const redrawn = document.createElement('div');
    redrawn.setAttribute('data-player-id', '2');
    target.replaceWith(redrawn);
    retireCommitted(overlay, [redrawn]);
    expect(arrows(), "Forge's arrow to the redrawn face retires the committed one").toBe(0);
  });

  it("another source's aim still draws while one waits", () => {
    aim();
    commitArrowAt(overlay, inner);
    const other = document.createElement('div');
    document.body.append(other);
    drawArrow(overlay, { from: { x: 300, y: 300 }, to: { x: 5, y: 5 }, source: 9, target: { kind: 'card', id: 3 }, snap: other, tail: null, mode: 'click' });
    expect(arrows()).toBe(2);
  });

  it('draws nothing at a target already chosen, and takes away a ghost that slides onto one', () => {
    aimAt(target);
    expect(arrows()).toBe(1);
    aimAt(target, new Set([target]));
    expect(arrows()).toBe(0);
  });

  /*
   * Run 47029633166, Inquisition of Kozilek cast by drag: the ghost's tip sat on the pointer, not on the
   * face's centre, so it had not snapped, and the chosen target's own arrow stood beside it. Whatever
   * kept it from snapping at that moment, a tip inside a chosen target is a second arrow at it.
   */
  it('nor where the pointer is inside a chosen target the aim could not snap to', () => {
    stubBox(target, { left: 100, top: 100, width: 60, height: 60 });
    const free = (to: { x: number; y: number }, chosen?: ReadonlySet<Element>) =>
      drawArrow(overlay, { from: { x: 300, y: 300 }, to, source: 1, target: null, snap: null, tail: null, mode: 'click', ...(chosen === undefined ? {} : { chosen }) });
    free({ x: 130, y: 130 });
    expect(arrows(), 'nothing chosen: the ghost follows the pointer').toBe(1);
    free({ x: 130, y: 130 }, new Set([target]));
    expect(arrows(), 'its tip would stand beside the arrow already at the target').toBe(0);
    free({ x: 200, y: 200 }, new Set([target]));
    expect(arrows(), 'off the target it follows the pointer again').toBe(1);
  });
});

/*
 * The operator, 2026-10-30: "the corner targeter boxes are ugly. i think i only want to keep those for
 * when a target hasn't been committed yet. they are way too noisy."
 */
describe('the target brackets: only while a target is being chosen', () => {
  it('stand at the four corners of the target the aim is snapped to, outside it', () => {
    overlay.getBoundingClientRect = () => ({ left: 10, top: 20 }) as DOMRect;
    target.getBoundingClientRect = () => ({ left: 110, top: 220, right: 170, bottom: 304, width: 60, height: 84 }) as DOMRect;
    const svg = aim();
    const paths = svg.querySelectorAll('.arrow__mark path');
    expect(paths).toHaveLength(2);
    const d = paths[0]!.getAttribute('d')!;
    expect(d.match(/M /g)).toHaveLength(4);
    // 6px outside the box, in the overlay's own coordinates.
    expect(d).toMatch(/^M 94 /);
    expect(d).toContain('L 166 290');
  });

  it('an aim that is not snapped to anything has none, and loses them when it slides off', () => {
    const svg = aim();
    drawArrow(overlay, { from: { x: 300, y: 300 }, to: { x: 5, y: 5 }, source: 1, target: null, snap: null, tail: null, mode: 'click' });
    expect(svg.querySelector('.arrow__mark')).toBeNull();
  });

  it('a committed target has none: they go the moment it is chosen', () => {
    const svg = aim();
    expect(svg.querySelector('.arrow__mark')).not.toBeNull();
    commitArrowAt(overlay, inner);
    expect(svg.querySelector('.arrow__mark')).toBeNull();
    runFramesAfter(CLOSE_MS + 1);
    expect(svg.querySelector('.arrow__mark'), 'nor once it has closed solid').toBeNull();
  });
});

/*
 * A brittle block (`arrow.ts`'s `crack`): the lone blocker of a menace attacker. Its arrow is the
 * ghost's stems cut uneven and standing still, and a second blocker knits it into the ribbon with
 * the same close a commit runs.
 */
describe('a brittle block arrow', () => {
  const block = (brittle: boolean): AutoTargetArrow => ({ key: 'block:5:9', from: { x: 300, y: 300 }, to: target, kind: 'card', role: 'block', brittle });
  const arrow = (): SVGSVGElement => overlay.querySelector<SVGSVGElement>('[data-key="block:5:9"]')!;

  it('is cracked: the ghost’s stems, cut to a fixed uneven pattern, never travelling, and no ribbon', () => {
    drawAutoTargetArrows(overlay, [block(true)]);
    const svg = arrow();
    expect(svg.hasAttribute('data-brittle')).toBe(true);
    expect(svg.hasAttribute('data-ghost'), 'not an aim in progress').toBe(false);
    const stems = [...svg.querySelectorAll<SVGPathElement>('.arrow__stem')];
    expect(stems.map((p) => p.parentElement!.getAttribute('class'))).toEqual(['arrow__rim', 'arrow__core']);
    const [rim, core] = stems.map((p) => p.style.strokeDasharray.split(/[ ,]+/).map(Number));
    expect(core, 'the core is cut to CRACKS').toEqual([...CRACKS]);
    expect(new Set(core!.filter((_, i) => i % 2 === 0)).size, 'uneven: a ghost’s chunks are all one length').toBeGreaterThan(2);
    expect(rim, 'each rim chunk 4px longer, so it keeps its outline, and every gap still breaks it').toEqual(CRACKS.map((n, i) => (i % 2 === 0 ? n + 4 : n - 4)));
    expect(rim!.filter((_, i) => i % 2 === 1).every((g) => g > 0)).toBe(true);
    for (const stem of stems) expect(stem.getAttribute('d'), 'shaped along the arrow’s own curve').toMatch(/^M 300 300 Q /);
    expect(svg.style.transformOrigin, 'it shakes about its tail').toBe('300px 300px');
  });

  it('stays the same cracked arrow across paints', () => {
    drawAutoTargetArrows(overlay, [block(true)]);
    const svg = arrow();
    drawAutoTargetArrows(overlay, [block(true)]);
    expect(arrow()).toBe(svg);
    expect(svg.querySelectorAll('.arrow__stem'), 'cracked once').toHaveLength(2);
  });

  it('knits: a second blocker closes its cracks into the ribbon, the same arrow, with the commit’s own close', () => {
    stopPageClock();
    drawAutoTargetArrows(overlay, [block(true)]);
    const svg = arrow();
    drawAutoTargetArrows(overlay, [block(false)]);
    expect(arrow(), 'not a new arrow').toBe(svg);
    expect(svg.hasAttribute('data-closing'), 'its shake stops while it closes').toBe(true);
    runFramesAfter(CLOSE_MS / 2);
    const mid = svg.querySelector<SVGPathElement>('.arrow__core > .arrow__stem')!.style.strokeDasharray.split(/[ ,]+/).map(Number);
    expect(mid.filter((_, i) => i % 2 === 1).every((g, i) => g < CRACKS[2 * i + 1]!), 'halfway: every gap is narrower').toBe(true);
    expect(mid.reduce((a, b) => a + b), 'and the chunks grew into them, so none jumps').toBeCloseTo(CRACKS.reduce((a, b) => a + b));
    drawAutoTargetArrows(overlay, [block(false)]);
    runFramesAfter(CLOSE_MS + 1);
    expect(svg.hasAttribute('data-brittle')).toBe(false);
    expect(svg.hasAttribute('data-closing')).toBe(false);
    expect(svg.querySelector('.arrow__stem'), 'the ribbon has taken over').toBeNull();
    expect(svg.hasAttribute('data-settle'), 'the rim bumps once, as a commit’s does').toBe(true);
  });

  it('with reduced motion it knits at once', () => {
    reduced = true;
    drawAutoTargetArrows(overlay, [block(true)]);
    drawAutoTargetArrows(overlay, [block(false)]);
    expect(arrow().hasAttribute('data-brittle')).toBe(false);
    expect(arrow().querySelector('.arrow__stem')).toBeNull();
    expect(frames).toHaveLength(0);
  });

  it('cracks again if the second blocker leaves, and goes with its blocker', () => {
    reduced = true;
    drawAutoTargetArrows(overlay, [block(true)]);
    drawAutoTargetArrows(overlay, [block(false)]);
    drawAutoTargetArrows(overlay, [block(true)]);
    expect(arrow().hasAttribute('data-brittle')).toBe(true);
    expect(arrow().hasAttribute('data-settle')).toBe(false);
    drawAutoTargetArrows(overlay, []);
    expect(overlay.querySelector('[data-key="block:5:9"]'), 'the blocker left: its arrow simply goes').toBeNull();
  });

  it('a decided arrow that is not brittle never carries stems', () => {
    drawAutoTargetArrows(overlay, [block(false)]);
    expect(arrow().hasAttribute('data-brittle')).toBe(false);
    expect(arrow().querySelector('.arrow__stem')).toBeNull();
  });
});

describe('insufficientBlockers', () => {
  const view = (keywords: string[], blockers: number[]): BoardView =>
    ({
      players: [
        { battlefield: [{ id: 9, keywords }] },
        { battlefield: blockers.map((id) => ({ id, keywords: [] })) },
      ],
      combat: [{ attackers: [9], defender: { kind: 'player', id: 1 }, plannedBlockers: blockers }],
    }) as unknown as BoardView;

  it('names a menace attacker with exactly one blocker, and only then', () => {
    expect([...insufficientBlockers(view(['Menace'], [5]))]).toEqual([9]);
    expect(insufficientBlockers(view(['Menace'], [5, 6])).size, 'two blockers is enough').toBe(0);
    expect(insufficientBlockers(view(['Menace'], [])).size, 'unblocked is not under-blocked').toBe(0);
    expect(insufficientBlockers(view(['Flying'], [5])).size, 'one blocker is enough without menace').toBe(0);
  });
});

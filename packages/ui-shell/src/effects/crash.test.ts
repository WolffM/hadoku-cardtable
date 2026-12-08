// @vitest-environment jsdom
/*
 * A ram's crash (`crash.ts`): rocks as heavy as the damage, and a crash that cleans up.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { claimParticles, PARTICLE_BUDGET, setMotionChoices, Stage, type Point } from '../motion/index.ts';
import { motionContext } from './context.ts';
import { crash, CRASH_MS, rocks, shake } from './crash.ts';
import { fly, impact } from './projectile.ts';

/** The board's stage, attached to the page every test draws on: `Stage.of` finds it from anything there. */
const stage = new Stage();
stage.attach(document.documentElement);

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

describe('rocks', () => {
  it('a heavier blow throws more rocks, bigger and further, and they all come down', () => {
    const light = rocks('k', 0);
    const heavy = rocks('k', 1);
    expect(heavy.length).toBeGreaterThan(light.length);
    const furthest = (rs: typeof light): number => Math.max(...rs.map((r) => Math.hypot(r.dx, r.dy)));
    expect(furthest(heavy)).toBeGreaterThan(furthest(light));
    expect(Math.max(...heavy.map((r) => r.size))).toBeGreaterThan(Math.max(...light.map((r) => r.size)));
    expect(rocks('k', 0.5), 'the same blow throws the same rocks').toEqual(rocks('k', 0.5));
  });

  it('a key throws the same rocks on every screen, so the layout is pinned exactly: a change to how a key is hashed moves them', () => {
    const px = (x: number): number => Math.round(x) || 0; // a rock a hair above its start rounds to -0, which toEqual tells from 0
    const layout = rocks('k', 1).map((r) => [px(r.dx), px(r.dy), px(r.size)]);
    expect(layout).toEqual([
      [42, 49, 12], [57, 40, 17], [58, 64, 13], [26, 73, 7], [-7, 64, 10], [-14, 88, 7], [-40, 73, 12], [-49, 59, 8], [-99, 28, 8], [-85, 19, 8],
      [-40, 13, 17], [-54, -20, 10], [-43, -8, 15], [-45, -23, 17], [9, -2, 12], [36, -15, 8], [82, 1, 17], [66, 0, 16], [57, 3, 17], [89, 7, 11],
    ]);
  });

  it('a share of a beat’s budget throws fewer, never none (`particles.ts`)', () => {
    const full = rocks('k', 1).length;
    expect(rocks('k', 1, 0.5).length).toBe(Math.floor(full / 2));
    expect(rocks('k', 1, 0.01).length).toBeGreaterThan(0);
  });
});

describe('crash', () => {
  it('draws a ring, dust and rocks where it lands, and is gone once they have flown', () => {
    vi.useFakeTimers();
    const root = document.createElement('div');
    document.body.append(root);
    crash({ x: 120, y: 80 }, 0.3, 'c', 1, motionContext(root));
    const el = root.querySelector<HTMLElement>('.effect-crash')!;
    expect([el.style.left, el.style.top]).toEqual(['120px', '80px']);
    expect(el.querySelectorAll('.effect-crash__ring')).toHaveLength(1);
    expect(el.querySelectorAll('.effect-crash__rock')).toHaveLength(rocks('c', 0.3).length);
    vi.advanceTimersByTime(CRASH_MS - 1);
    expect(root.querySelector('.effect-crash'), 'drawn until its motion ends').toBe(el);
    vi.advanceTimersByTime(1);
    expect(root.querySelector('.effect-crash')).toBeNull();
  });

  it('a crash and an impact on a board already full of particles throw only their floors (`particles.ts`)', () => {
    vi.useFakeTimers();
    const root = document.createElement('div');
    document.body.append(root);
    claimParticles(root, PARTICLE_BUDGET, 6, Date.now(), Date.now() + 5000);
    crash({ x: 0, y: 0 }, 1, 'c', 1, motionContext(root));
    const el = root.querySelector<HTMLElement>('.effect-crash')!;
    expect([el.querySelectorAll('.effect-crash__rock').length, el.querySelectorAll('.effect-crash__dust').length]).toEqual([4, 2]);
    impact({ x: 0, y: 0 }, 'bolt', 'i', 'R', 1, motionContext(root));
    expect(root.querySelector('.effect-impact')!.querySelectorAll('.effect-blast__spark')).toHaveLength(3);
  });
});

describe('a blow on the board’s stage', () => {
  it('every Web Animation a crash, a shake or a bolt plays is a beat the pacer counts, and none holds it', () => {
    const made: { anim: Animation; el: Element }[] = [];
    HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement) {
      const anim = { id: '', finished: new Promise(() => undefined), cancel: () => undefined } as unknown as Animation;
      made.push({ anim, el: this });
      return anim;
    }) as unknown as typeof HTMLElement.prototype.animate;
    const board = document.createElement('div');
    const root = document.createElement('div');
    board.append(root);
    document.body.append(board);
    const drawing = stage.drawingCount;
    const ctx = motionContext(root, { tempo: 2 });
    crash({ x: 0, y: 0 }, 1, 'stage-c', 1, ctx);
    shake(root, 6, 'stage-s', ctx);
    fly({ x: 0, y: 0 }, { x: 100, y: 100 }, 'stage-f', 'bolt', 400, 'R', 1, ctx);
    const blows = made.length;
    expect(blows, 'rocks, a shake and a ball').toBeGreaterThan(3);
    expect(made.every(({ anim }) => stage.isBeat(anim) && anim.playbackRate === 2), 'each a beat, at its tempo').toBe(true);
    expect(stage.drawingCount, 'a blow adds no hold of its own').toBe(drawing);
  });
});

/* With Card motion off the board never calls a recipe; one that is called anyway draws what it always drew. */
describe('a crash with Card motion off', () => {
  afterEach(() => setMotionChoices({}));
  /** How these cases call the recipe. */
  const drawCrash = (root: HTMLElement, at: Point, power: number, key: string): void => void crash(at, power, key, 1, motionContext(root));

  it('draws its ring and its rocks where it lands, and is gone once they have flown', () => {
    vi.useFakeTimers();
    setMotionChoices({ cardMotion: false });
    const root = document.createElement('div');
    document.body.append(root);
    drawCrash(root, { x: 40, y: 60 }, 0.5, 'off');
    const el = root.querySelector<HTMLElement>('.effect-crash');
    expect(el?.dataset.crash).toBe('off');
    expect([el!.style.left, el!.style.top]).toEqual(['40px', '60px']);
    expect(el!.querySelectorAll('.effect-crash__ring')).toHaveLength(1);
    expect(el!.querySelectorAll('.effect-crash__rock')).toHaveLength(rocks('off', 0.5).length);
    vi.advanceTimersByTime(CRASH_MS);
    expect(root.querySelector('.effect-crash')).toBeNull();
  });
});

// @vitest-environment jsdom
/*
 * `flip`: each moved element glides from the box it was drawn in, as one Web Animation from the old box to its
 * own; reduced motion, the player's switch or the caller's, plays nothing and writes nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { STILL } from './animate.ts';
import { flip } from './flip.ts';
import { setMotionChoices } from './switches.ts';

const MS = 220;
const EASE = 'cubic-bezier(0.3, 0.7, 0.3, 1)';

/** One WAAPI animation the test finishes by hand; `cancel` settles it as the browser's does (`finished` rejects). */
interface FakeAnimation {
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  end: () => void;
  cancelled: boolean;
}

/** An element laid out at `box`, whose `animate` records each animation asked of it. */
function laidOut(box: { left: number; top: number; width: number; height: number }): { el: HTMLElement; anims: FakeAnimation[] } {
  const el = document.createElement('div');
  document.body.append(el);
  el.getBoundingClientRect = () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top, toJSON: () => box });
  const anims: FakeAnimation[] = [];
  el.animate = ((keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const finished = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const fake: FakeAnimation = { keyframes, options, end: resolve, cancelled: false };
    anims.push(fake);
    return {
      finished,
      currentTime: 0,
      playbackRate: 1,
      effect: { getComputedTiming: () => ({ endTime: options.duration }) },
      cancel: () => {
        fake.cancelled = true;
        reject(new Error('cancelled'));
      },
    } as unknown as Animation;
  }) as HTMLElement['animate'];
  return { el, anims };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

afterEach(() => {
  setMotionChoices({});
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('flip', () => {
  it('slides each moved element from the centre of its old box to its own, as one Web Animation, writing no inline style', async () => {
    const a = laidOut({ left: 100, top: 50, width: 40, height: 60 });
    const b = laidOut({ left: 200, top: 50, width: 40, height: 60 });
    const r = flip(
      [
        [a.el, { left: 200, top: 50, width: 40, height: 60 }],
        [b.el, { left: 100, top: 80, width: 40, height: 60 }],
      ],
      { ms: MS, easing: EASE },
    );
    expect(a.anims.map((x) => x.keyframes)).toEqual([[{ transform: 'translate(100px, 0px)' }, { transform: 'none' }]]);
    expect(b.anims.map((x) => x.keyframes)).toEqual([[{ transform: 'translate(-100px, 30px)' }, { transform: 'none' }]]);
    expect(a.anims[0]!.options).toEqual({ duration: MS, easing: EASE });
    expect(a.el.getAttribute('style'), 'nothing inline').toBeNull();
    expect(r.endsInMs).toBe(MS);
    let over = false;
    void r.finished.then(() => (over = true));
    a.anims[0]!.end();
    await flush();
    expect(over, 'one of two still sliding').toBe(false);
    b.anims[0]!.end();
    await flush();
    expect(over).toBe(true);
  });

  it('an element that did not move, by less than half a pixel, is left alone', () => {
    const a = laidOut({ left: 100, top: 50, width: 40, height: 60 });
    const r = flip([[a.el, { left: 100.3, top: 49.8, width: 40, height: 60 }]], { ms: MS, easing: EASE });
    expect(a.anims).toHaveLength(0);
    expect(r).toBe(STILL);
  });

  it('with `scale`, it also grows from the old box’s size, about its centre', () => {
    const a = laidOut({ left: 100, top: 100, width: 40, height: 60 });
    flip([[a.el, { left: 0, top: 0, width: 80, height: 120 }]], { ms: MS, easing: EASE, scale: true });
    expect(a.anims[0]!.keyframes[0]).toEqual({ transform: 'translate(-80px, -70px) scale(2)' });
  });

  it('its flag is worn while it slides and taken off when the slide is over', async () => {
    const a = laidOut({ left: 100, top: 50, width: 40, height: 60 });
    flip([[a.el, { left: 0, top: 50, width: 40, height: 60 }]], { ms: MS, easing: EASE, flag: 'data-sliding' });
    expect(a.el.hasAttribute('data-sliding')).toBe(true);
    await flush();
    expect(a.el.hasAttribute('data-sliding'), 'still sliding').toBe(true);
    a.anims[0]!.end();
    await flush();
    expect(a.el.hasAttribute('data-sliding')).toBe(false);
  });

  it('a new slide of the same element cancels the old one first, and the old one’s end leaves the new one’s flag on', async () => {
    const a = laidOut({ left: 100, top: 50, width: 40, height: 60 });
    flip([[a.el, { left: 0, top: 50, width: 40, height: 60 }]], { ms: MS, easing: EASE, flag: 'data-sliding' });
    flip([[a.el, { left: 50, top: 50, width: 40, height: 60 }]], { ms: MS, easing: EASE, flag: 'data-sliding' });
    expect(a.anims.map((x) => x.cancelled)).toEqual([true, false]);
    await flush();
    expect(a.el.hasAttribute('data-sliding'), 'the newer slide is still under way').toBe(true);
    a.anims[1]!.end();
    await flush();
    expect(a.el.hasAttribute('data-sliding')).toBe(false);
  });

  it('under reduced motion asked by the caller, nothing slides and nothing is written', () => {
    const a = laidOut({ left: 100, top: 50, width: 40, height: 60 });
    const r = flip([[a.el, { left: 0, top: 50, width: 40, height: 60 }]], { ms: MS, easing: EASE, flag: 'data-sliding' }, { reduced: true });
    expect(r).toBe(STILL);
    expect(a.anims).toHaveLength(0);
    expect(a.el.attributes).toHaveLength(0);
  });

  it('with card motion switched off by the player, nothing slides', () => {
    setMotionChoices({ cardMotion: false });
    const a = laidOut({ left: 100, top: 50, width: 40, height: 60 });
    expect(flip([[a.el, { left: 0, top: 50, width: 40, height: 60 }]], { ms: MS, easing: EASE, flag: 'data-sliding' })).toBe(STILL);
    expect(a.anims).toHaveLength(0);
    expect(a.el.hasAttribute('data-sliding')).toBe(false);
  });

  it('with the system asking for less motion and the player silent, nothing slides', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }));
    const a = laidOut({ left: 100, top: 50, width: 40, height: 60 });
    expect(flip([[a.el, { left: 0, top: 50, width: 40, height: 60 }]], { ms: MS, easing: EASE })).toBe(STILL);
    expect(a.anims).toHaveLength(0);
  });

  it('without Web Animations (jsdom), nothing is flagged', () => {
    const el = document.createElement('div');
    el.getBoundingClientRect = () => ({ left: 100, top: 0, width: 10, height: 10 }) as DOMRect;
    expect(flip([[el, { left: 0, top: 0, width: 10, height: 10 }]], { ms: MS, easing: EASE, flag: 'data-sliding' })).toBe(STILL);
    expect(el.hasAttribute('data-sliding')).toBe(false);
  });
});

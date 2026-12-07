// @vitest-environment jsdom
/*
 * `fromClock`: what joins a clock part-way stands where the clock does. A `Running`'s animations are seeked at their
 * rate and held at their end; an element's stylesheet animations start on the document's timeline at the clock's
 * start, only those with the prefix. jsdom runs no animations, so each is stood in for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runningOf, STILL } from './animate.ts';
import { fromClock } from './clock.ts';

/** A Web Animation `endTime` long at `playbackRate`, as `runningOf` reads one. */
const anim = (endTime: number, playbackRate = 1): Animation =>
  ({ currentTime: 0, startTime: null, playbackRate, finished: new Promise(() => undefined), cancel: () => undefined, effect: { getComputedTiming: () => ({ endTime }) } }) as unknown as Animation;

/** The page's clock now, in wall-clock ms. */
const now = (): number => performance.timeOrigin + performance.now();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] });
  vi.advanceTimersByTime(5_000);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('fromClock', () => {
  it('a Running joined part-way stands as far in as the clock is, at its own rate', () => {
    const anims = [anim(1_000), anim(1_000, 2)];
    fromClock(runningOf(anims), now() - 300);
    expect(anims.map((a) => a.currentTime)).toEqual([300, 600]);
  });

  it('joined after its end, it stands at its end; joined before the clock starts, before its own start', () => {
    const late = [anim(1_000), anim(1_000, 2)];
    fromClock(runningOf(late), now() - 4_000);
    expect(late.map((a) => a.currentTime)).toEqual([1_000, 1_000]);
    const early = [anim(1_000)];
    fromClock(runningOf(early), now() + 200);
    expect(early[0]!.currentTime).toBe(-200);
  });

  it('an element’s stylesheet animations start on the document’s timeline at the clock’s start, only those with the prefix', () => {
    const el = document.createElement('div');
    const running = [
      { animationName: 'fly-figure', startTime: 7 },
      { animationName: 'board-number-rise', startTime: 7 },
    ];
    el.getAnimations = (() => running) as unknown as Element['getAnimations'];
    fromClock(el, performance.timeOrigin + 1_234, 'fly-');
    expect(running.map((a) => a.startTime)).toEqual([1_234, 7]);
    fromClock(el, performance.timeOrigin + 40);
    expect(running.map((a) => a.startTime), 'no prefix: every one').toEqual([40, 40]);
  });

  it('without Web Animations, or with nothing running, nothing', () => {
    expect(() => fromClock(document.createElement('div'), now())).not.toThrow();
    expect(() => fromClock(STILL, now())).not.toThrow();
  });
});

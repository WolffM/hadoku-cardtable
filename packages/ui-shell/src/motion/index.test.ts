// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyMotion, clearMotion, motionState, prefersReducedMotion, rememberedMotion, rememberMotion, screenShakeAllowed, setMotionChoices, subscribeMotion } from './switches.ts';

const system = (reduce: boolean): void => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce') }));
};

describe('the motion switches', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setMotionChoices({});
    localStorage.clear();
  });

  it('a switch nobody set follows the system', () => {
    system(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(screenShakeAllowed()).toBe(false);
    expect(motionState()).toEqual({ cardMotion: false, screenShake: false, ambientMotion: false });
    system(false);
    expect(motionState()).toEqual({ cardMotion: true, screenShake: true, ambientMotion: true });
  });

  it('is full motion where there is no matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(prefersReducedMotion()).toBe(false);
  });

  it('each switch is its own, and the player wins over the system either way', () => {
    system(false);
    setMotionChoices({ screenShake: false });
    expect(motionState()).toEqual({ cardMotion: true, screenShake: false, ambientMotion: true });
    system(true);
    setMotionChoices({ cardMotion: true });
    expect(prefersReducedMotion()).toBe(false);
    expect(screenShakeAllowed()).toBe(false);
  });

  it('writes the switches the player set, leaves the system its query, always writes the shake, and takes them off again', () => {
    system(true);
    setMotionChoices({ ambientMotion: false });
    const root = document.createElement('div');
    applyMotion(root);
    expect([root.dataset.motion, root.dataset.shake, root.dataset.ambient]).toEqual([undefined, 'off', 'off']);
    setMotionChoices({ cardMotion: true });
    applyMotion(root);
    expect([root.dataset.motion, root.dataset.shake, root.dataset.ambient]).toEqual(['full', 'off', undefined]);
    clearMotion(root);
    expect(root.attributes.length).toBe(0);
  });

  it('remembers the choices for the next first frame, and reads back only booleans', () => {
    rememberMotion('t:motion', { cardMotion: false, screenShake: undefined });
    expect(rememberedMotion('t:motion')).toEqual({ cardMotion: false });
    localStorage.setItem('t:motion', '{"cardMotion":"no","ambientMotion":true}');
    expect(rememberedMotion('t:motion')).toEqual({ ambientMotion: true });
    localStorage.setItem('t:motion', 'not json');
    expect(rememberedMotion('t:motion')).toBeNull();
    expect(rememberedMotion('none')).toBeNull();
  });

  it('tells a subscriber every time the choices are set and the system changes its mind, and nothing once it unsubscribes', () => {
    let reduce = false;
    let changed: () => void = () => {};
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return reduce;
      },
      addEventListener: (_: string, fn: () => void) => (changed = fn),
    }));
    const seen: boolean[] = [];
    const off = subscribeMotion(() => seen.push(motionState().screenShake));
    setMotionChoices({ screenShake: false });
    reduce = true;
    setMotionChoices({});
    reduce = false;
    changed();
    expect(seen).toEqual([false, false, true]);
    off();
    setMotionChoices({ screenShake: false });
    changed();
    expect(seen).toHaveLength(3);
  });
});

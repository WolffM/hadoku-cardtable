// @vitest-environment jsdom
/*
 * What every effect is drawn with (`context.ts`): `seedOf` draws the same on both screens, now and as it did
 * before it moved here; a view's context is the overlay's stage and pool, reduced as the player's switch says; `damageSize` is the
 * one scale a damage effect grows by.
 */
import { describe, expect, it } from 'vitest';

import { setMotionChoices, Stage } from '../motion/index.ts';
import { damageSize, motionContext, seedOf } from './context.ts';

describe('seedOf', () => {
  it('is pinned: three keys hash to what they did in Magic, so both screens and every replay draw the same', () => {
    expect(seedOf('card:7:1')).toBe(0.37158383894711733);
    expect(seedOf('k:1')).toBe(0.9750125715509057);
    expect(seedOf('hit:3:side')).toBe(0.8807460095267743);
  });
});

describe('motionContext', () => {
  it('is the overlay’s own stage, at its tempo, with reduced motion left to the caller', () => {
    const overlay = document.createElement('div');
    document.body.append(overlay);
    const stage = new Stage();
    const detach = stage.attach(overlay);
    const ctx = motionContext(overlay, { tempo: 2 });
    expect([ctx.stage, ctx.overlay, ctx.tempo, ctx.reduced]).toEqual([stage, overlay, 2, false]);
    expect(motionContext(overlay).tempo).toBe(1);
    detach();
    overlay.remove();
  });

  it('reads reduced motion from the player’s Card motion switch, unless the caller says', () => {
    const overlay = document.createElement('div');
    setMotionChoices({ cardMotion: false });
    try {
      expect(motionContext(overlay).reduced, 'Card motion off').toBe(true);
    } finally {
      setMotionChoices({});
    }
    expect(motionContext(overlay).reduced, 'Card motion on').toBe(false);
    expect(motionContext(overlay, { reduced: true }).reduced, 'the caller’s word').toBe(true);
  });
});

describe('damageSize', () => {
  it('is four fifths at no weight and two and a half at the heaviest, on a straight line between', () => {
    expect(damageSize(0)).toBeCloseTo(0.8, 5);
    expect(damageSize(Math.sqrt(4 / 19))).toBeCloseTo(0.8 + 1.7 * Math.sqrt(4 / 19), 5);
    expect(damageSize(0.5)).toBeCloseTo(1.65, 5);
    expect(damageSize(1)).toBeCloseTo(2.5, 5);
  });
});

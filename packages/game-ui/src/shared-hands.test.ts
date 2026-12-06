/* `./shared-hands.ts`: where the hands on a dragged thing draw it, over time. */
import { describe, expect, it } from 'vitest';

import { handAt, handMoving, handsPoint, legMs, MAX_LEG_MS, type Hand } from './shared-hands.ts';

/** A relayed hand: eases from 0,0 to 100,0 over 100 ms from t=1000, then carries on at 0.5 px/ms. */
const relayed: Hand = { from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, since: 1000, ms: 100, vx: 0.5, vy: 0 };
/** This screen's own hand: eases from 0,200 to 0,100 over the same leg, and stops there. */
const own: Hand = { from: { x: 0, y: 200 }, to: { x: 0, y: 100 }, since: 1000, ms: 100, vx: 0, vy: 0 };

describe('legMs — a hand’s leg to its next point', () => {
  it('lasts the gap since its last point, never under the floor, never over MAX_LEG_MS', () => {
    expect(legMs(50, 100), 'a quick point: the floor').toBe(100);
    expect(legMs(150, 100), 'a slow point: its own gap').toBe(150);
    expect(legMs(900, 100), 'a stalled hand: the cap').toBe(MAX_LEG_MS);
  });
});

describe('handAt — where one hand is drawn', () => {
  it('halfway through its leg: halfway there', () => {
    expect(handAt(relayed, 1050, true)).toEqual({ x: 50, y: 0 });
    expect(handAt(own, 1050, true)).toEqual({ x: 0, y: 150 });
  });

  it('at the end of its leg: at its latest point', () => {
    expect(handAt(relayed, 1100, true)).toEqual({ x: 100, y: 0 });
    expect(handAt(own, 1100, true)).toEqual({ x: 0, y: 100 });
  });

  it('past it: a relayed hand carries on along its velocity for as long again as the leg, then stops; its own hand stays', () => {
    expect(handAt(relayed, 1150, true)).toEqual({ x: 125, y: 0 });
    expect(handAt(relayed, 1400, true)).toEqual({ x: 150, y: 0 });
    expect(handAt(own, 1400, true)).toEqual({ x: 0, y: 100 });
  });

  it('with no easing (reduced motion): at its latest point at once', () => {
    expect(handAt(relayed, 1000, false)).toEqual({ x: 100, y: 0 });
  });
});

describe('handsPoint — two hands put it between them', () => {
  const held = new Map([
    ['you', own],
    ['seat:2', relayed],
  ]);

  it('at three times', () => {
    expect(handsPoint(held, 1050, true)).toEqual({ x: 25, y: 75 });
    expect(handsPoint(held, 1100, true)).toEqual({ x: 50, y: 50 });
    expect(handsPoint(held, 1150, true)).toEqual({ x: 62.5, y: 50 });
  });

  it('no hand on it: nowhere', () => {
    expect(handsPoint(new Map(), 1050, true)).toBeNull();
  });
});

describe('handMoving — whether a hand still moves on its own', () => {
  it('while easing, and a relayed hand while extrapolating; not after', () => {
    expect(handMoving(own, 1050)).toBe(true);
    expect(handMoving(own, 1100)).toBe(false);
    expect(handMoving(relayed, 1150)).toBe(true);
    expect(handMoving(relayed, 1200)).toBe(false);
  });
});

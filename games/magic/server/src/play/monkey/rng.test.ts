/*
 * A seed a run printed must reproduce that run (`docs/MONKEY.md`, "Reproducing a seed"): these are
 * the first 1,000 draws of three seeds as the monkey's generator made them on 2026-12-01, a number,
 * another, and a text seed, so a change to how a seed is hashed or drawn from is caught here.
 */
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { makeRng, seedFrom } from './rng.ts';

const PINNED: { seed: number | string; hashed: number; first: number[]; sha256: string }[] = [
  { seed: 0, hashed: 0, first: [0.26642920868471265, 0.0003297457005828619, 0.2232720274478197], sha256: '08887b1ccb4c75167206ee5f50873d504c107ba5873c260f7bd579cfcb9a7e46' },
  { seed: 42, hashed: 42, first: [0.6011037519201636, 0.44829055899754167, 0.8524657934904099], sha256: '70622ef9d9ff4bc99ba7fa81f318f2e2f847a10bd5ec15bba0fe6849e1012700' },
  { seed: 'friday-cube', hashed: 3900267336, first: [0.7410387047566473, 0.7590775496792048, 0.5941207630094141], sha256: '95c8d818c55d379f8ef7de931e68fadada50bc03c1e620e2a7c4dfd8344e36b0' },
];

describe('the monkey’s seeds', () => {
  it.each(PINNED)('seed $seed draws the same 1,000 numbers it always has', ({ seed, hashed, first, sha256 }) => {
    expect(seedFrom(seed)).toBe(hashed);
    const rng = makeRng(seed);
    const draws = Array.from({ length: 1000 }, () => rng.next());
    expect(draws.slice(0, 3)).toEqual(first);
    expect(createHash('sha256').update(draws.join(',')).digest('hex')).toBe(sha256);
  });

  it('int and sample draw from that same sequence', () => {
    const rng = makeRng(42);
    expect(Array.from({ length: 10 }, () => rng.int(1, 6))).toEqual([4, 3, 6, 5, 2, 4, 2, 4, 6, 3]);
    expect(rng.sample(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], 3)).toEqual(['d', 'c', 'f']);
  });
});

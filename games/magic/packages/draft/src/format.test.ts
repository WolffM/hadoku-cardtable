/*
 * Which format a pod deals, and the rounds it deals from it (wave 134 decisions 2–4).
 */

import { describe, expect, it } from 'vitest';
import type { DraftFormat, DraftPlan, PoolSource, RulesetDraft } from '@hadoku/shared';
import { formatFor, formatRoundsOf } from './format.ts';

const PICK_BURN: DraftFormat['packs'][number]['steps'] = [
  { kind: 'pick', n: 1 },
  { kind: 'burn', n: 1 },
  { kind: 'pass' },
  { kind: 'pick', n: 2 },
  { kind: 'burn', n: 2 },
  { kind: 'pass' },
  { kind: 'pick', n: 1 },
  { kind: 'burn-random', n: 1 },
];

const POD: DraftFormat = { title: '4-8 Player Draft', seats: [4, 8], packs: Array.from({ length: 3 }, () => ({ size: 11, steps: null })) };
const TWO: DraftFormat = { title: '2 Player Draft', seats: [2, 2], packs: Array.from({ length: 8 }, () => ({ size: 8, steps: PICK_BURN })) };
const BOLT: RulesetDraft = { formats: [POD, TWO], choice: null };

const A: PoolSource = { kind: 'cube', cubeId: 'a' };
const B: PoolSource = { kind: 'cube', cubeId: 'b' };
const C: PoolSource = { kind: 'set', code: 'BLB', style: 'set-cube' };

describe('formatFor', () => {
  it('takes the first format whose seat range holds the seat count', () => {
    expect(formatFor(BOLT, 2)).toBe(TWO);
    expect(formatFor(BOLT, 4)).toBe(POD);
    expect(formatFor(BOLT, 8)).toBe(POD);
    expect(formatFor({ formats: [POD, { ...POD, title: 'later' }], choice: null }, 6)).toBe(POD);
  });

  it('a seat count no format holds is the ordinary draft, not an error', () => {
    expect(formatFor(BOLT, 3)).toBeNull();
    expect(formatFor(BOLT, 9)).toBeNull();
    expect(formatFor({ formats: [], choice: null }, 8)).toBeNull();
    expect(formatFor(null, 8)).toBeNull();
    expect(formatFor(undefined, 8)).toBeNull();
  });

  it('a choice overrides the seat count', () => {
    expect(formatFor({ ...BOLT, choice: 1 }, 8)).toBe(TWO);
    expect(formatFor({ ...BOLT, choice: 0 }, 2)).toBe(POD);
    expect(formatFor({ ...BOLT, choice: 0 }, 3)).toBe(POD);
  });

  it('a choice naming no format falls back to the seat count', () => {
    expect(formatFor({ ...BOLT, choice: 5 }, 2)).toBe(TWO);
  });
});

describe('formatRoundsOf', () => {
  const plan: DraftPlan = { rounds: [A, B, C] };

  it('no format: the plan’s three rounds at the default size, pick 1, pass', () => {
    expect(formatRoundsOf(plan, null, 15)).toEqual([
      { source: A, size: 15, steps: null },
      { source: B, size: 15, steps: null },
      { source: C, size: 15, steps: null },
    ]);
  });

  it('a format’s pack i draws from the plan’s round i mod 3, at the pack’s own size and steps', () => {
    const rounds = formatRoundsOf(plan, TWO, 15);
    expect(rounds).toHaveLength(8);
    expect(rounds.map((r) => r.source)).toEqual([A, B, C, A, B, C, A, B]);
    for (const round of rounds) {
      expect(round.size).toBe(8);
      expect(round.steps).toEqual(PICK_BURN);
    }
    expect(formatRoundsOf(plan, POD, 15)).toEqual([
      { source: A, size: 11, steps: null },
      { source: B, size: 11, steps: null },
      { source: C, size: 11, steps: null },
    ]);
  });

  it('a plan with a realistic round ignores formats', () => {
    const realistic: DraftPlan = { rounds: [A, { kind: 'set', code: 'BLB', style: 'realistic' }, A] };
    expect(formatRoundsOf(realistic, TWO, 15)).toEqual(realistic.rounds.map((source) => ({ source, size: 15, steps: null })));
  });
});

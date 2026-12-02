import { describe, expect, it } from 'vitest';

import { BUDGET, MAX_SHARDS, SHARD_SECONDS, e2eSeconds, specFiles } from './e2e-shards.ts';
import { assign, shardCount } from './shards.ts';

const seconds = e2eSeconds();
const tracked = specFiles([]);
const sum = (fs: string[]) => fs.reduce((a, f) => a + seconds[f], 0);

describe('e2e-shards', () => {
  it('puts every Forge-gated spec in exactly one shard of the full run', () => {
    const split = assign(tracked, seconds, shardCount(tracked, seconds, BUDGET));
    expect(split.flat().sort()).toEqual([...tracked].sort());
    expect(new Set(split.flat()).size).toBe(tracked.length);
    expect(split.every((s) => s.length > 0)).toBe(true);
  });

  it('keeps each shard of the measured full run within its budget and within 2% of the mean', () => {
    const files = Object.keys(seconds);
    const n = shardCount(files, seconds, BUDGET);
    expect(n).toBeLessThanOrEqual(MAX_SHARDS);
    const totals = assign(files, seconds, n).map(sum);
    const mean = totals.reduce((a, b) => a + b, 0) / n;
    for (const t of totals) expect(t).toBeLessThanOrEqual(SHARD_SECONDS);
    expect(Math.max(...totals) / mean).toBeLessThan(1.02);
  });

  it('weighs a spec missing from the table at the median', () => {
    const s = { 'a.spec.ts': 10, 'b.spec.ts': 20, 'c.spec.ts': 30 };
    expect(assign(['new.spec.ts', 'a.spec.ts', 'c.spec.ts'], s, 2)).toEqual([['c.spec.ts'], ['a.spec.ts', 'new.spec.ts']]);
    expect(assign([...tracked, 'brand-new.spec.ts'], seconds, 3).flat()).toContain('brand-new.spec.ts');
  });

  it('runs a short selection as one shard, and one past the one-shard budget as two', () => {
    const budget = { seconds: 100, one: 40, max: 12 };
    const s = { 'a.spec.ts': 20, 'b.spec.ts': 20, 'c.spec.ts': 5 };
    expect(shardCount(['a.spec.ts', 'b.spec.ts'], s, budget)).toBe(1);
    expect(shardCount(['a.spec.ts', 'b.spec.ts', 'c.spec.ts'], s, budget)).toBe(2);
    expect(shardCount(['a.spec.ts'], { 'a.spec.ts': 500 }, budget)).toBe(1);
  });

  it('splits the same files the same way whatever order they arrive in', () => {
    const n = shardCount(tracked, seconds, BUDGET);
    expect(assign([...tracked].reverse(), seconds, n)).toEqual(assign(tracked, seconds, n));
  });

  it('takes a named spec by its exact path under e2e/, and refuses one that is not there', () => {
    expect(specFiles(['play.spec.ts', 'perf/draft.spec.ts'])).toEqual(['play.spec.ts', 'perf/draft.spec.ts']);
    expect(() => specFiles(['no-such.spec.ts'])).toThrow(/no-such\.spec\.ts/);
  });
});

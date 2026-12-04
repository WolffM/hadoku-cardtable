import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { UNIT_SHARD_WALL, UnitSequencer, W_MIN, makespan, unitShard, unitShardCount, unitWeights } from './unit-shards.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const JAR_SUITE = /\.jvm\.test\.ts$/;
/** The tracked unit files ci.yml's `unit` collects: every test outside e2e/ and forge/ but the jar suites. */
const tracked = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter((f) => f !== '' && !/^(e2e|forge)\//.test(f) && !JAR_SUITE.test(f));
const seconds = (files: string[]) => Object.values(unitWeights(files)).reduce((a, b) => a + b, 0);
const LIVE_BOARD = 'games/magic/ui/src/play/live/LiveBoard.test.ts';
const GESTURES = 'games/magic/ui/src/play/live/gestures/gestures.test.ts';
const CI = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
/** ci.yml's `unit` matrix, e.g. `[1, 2]`. */
const matrix = (): number[] => JSON.parse(/^ {2}unit:\n(?: {4}.*\n|\n)*? {8}shard: (\[[\d, ]*\])$/m.exec(CI)![1]) as number[];

/** What `vitest run --shard=<index>/2` keeps of every tracked unit file, through the configured sequencer. */
async function shardOf(index: number): Promise<string[]> {
  const sequencer = new UnitSequencer({ config: { root: ROOT, shard: { index, count: 2 } } } as never);
  const specs = tracked.map((f) => ({ moduleId: join(ROOT, f) }));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const kept = await sequencer.shard(specs as never);
  expect(log).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^unit shard ${index}/2: \\d+ files, \\d+ s planned$`)));
  log.mockRestore();
  return kept.map((s) => (s as unknown as { moduleId: string }).moduleId.slice(ROOT.length + 1));
}

describe('unit-shards', () => {
  it('splits the tracked unit files into two disjoint shards that cover them all', async () => {
    const [one, two] = [await shardOf(1), await shardOf(2)];
    expect(one.filter((f) => two.includes(f))).toEqual([]);
    expect([...one, ...two].sort()).toEqual([...tracked].sort());
  });

  it("keeps on each shard exactly the packer's pick for this tree", async () => {
    expect((await shardOf(1)).sort()).toEqual(unitShard(tracked, 1, 2));
    expect((await shardOf(2)).sort()).toEqual(unitShard(tracked, 2, 2));
  });

  it('puts LiveBoard.test.ts and gestures.test.ts on different shards', () => {
    expect(tracked).toEqual(expect.arrayContaining([LIVE_BOARD, GESTURES]));
    const one = unitShard(tracked, 1, 2);
    expect(one.includes(LIVE_BOARD)).not.toBe(one.includes(GESTURES));
  });

  it("holds the two shards' measured seconds within 10 % of each other", () => {
    const [one, two] = [seconds(unitShard(tracked, 1, 2)), seconds(unitShard(tracked, 2, 2))];
    expect(Math.abs(one - two) / Math.max(one, two)).toBeLessThanOrEqual(0.1);
  });

  it('no shard plans a *.jvm.test.ts: pick lists every other unit file, since jar suites run only in forge.yml', () => {
    const pick = (index: number) =>
      execFileSync(process.execPath, [join(import.meta.dirname, 'unit-shards.ts'), 'pick', String(index), '2'], { cwd: ROOT, encoding: 'utf8' })
        .split('\n')
        .filter((f) => f !== '');
    const picked = [...pick(1), ...pick(2)];
    expect(picked.filter((f) => JAR_SUITE.test(f))).toEqual([]);
    expect(picked.sort()).toEqual([...tracked].sort());
  });

  it(`ci.yml's unit matrix is the fewest shards that each take at most ${UNIT_SHARD_WALL} s on ${W_MIN} workers`, () => {
    const n = unitShardCount(tracked);
    expect(matrix()).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    for (let i = 1; i <= n; i++) expect(makespan(unitShard(tracked, i, n), W_MIN)).toBeLessThanOrEqual(UNIT_SHARD_WALL);
  });

  it("ci.yml's unit step does not collect a *.jvm.test.ts", () => {
    const step = CI.split('\n').filter((l) => /^\s*run: pnpm exec vitest run .*--shard=/.test(l));
    expect(step).toHaveLength(1);
    expect(step[0]).toContain("--exclude '**/*.jvm.test.ts'");
  });
});

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { UNIT_SHARDS_HELD, UNIT_SHARD_WALL, UnitSequencer, W_MIN, makespan, unitShard, unitShardCount, unitWeights } from './unit-shards.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const JAR_SUITE = /\.jvm\.test\.ts$/;
/** The tracked unit files ci.yml's `unit` collects: every test outside e2e/ and forge/ but the jar suites. */
const tracked = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter((f) => f !== '' && !/^(e2e|forge)\//.test(f) && !JAR_SUITE.test(f));
const seconds = (files: string[]) => Object.values(unitWeights(files)).reduce((a, b) => a + b, 0);
const CI = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
/** ci.yml's `unit` matrix, e.g. `[1, 2, 3, 4]`. */
const MATRIX = JSON.parse(/^ {2}unit:\n(?: {4}.*\n|\n)*? {8}shard: (\[[\d, ]*\])$/m.exec(CI)![1]) as number[];
const COUNT = MATRIX.length;

/** What `vitest run --shard=<index>/<COUNT>` keeps of every tracked unit file, through the configured sequencer. */
async function shardOf(index: number): Promise<string[]> {
  const sequencer = new UnitSequencer({ config: { root: ROOT, shard: { index, count: COUNT } } } as never);
  const specs = tracked.map((f) => ({ moduleId: join(ROOT, f) }));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const kept = await sequencer.shard(specs as never);
  expect(log).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^unit shard ${index}/${COUNT}: \\d+ files, \\d+ s planned$`)));
  log.mockRestore();
  return kept.map((s) => (s as unknown as { moduleId: string }).moduleId.slice(ROOT.length + 1));
}

describe('unit-shards', () => {
  it("splits the tracked unit files into ci.yml's count of disjoint shards that cover them all", async () => {
    const all: string[] = [];
    for (const i of MATRIX) all.push(...(await shardOf(i)));
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual([...tracked].sort());
  });

  it("keeps on each shard exactly the packer's pick for this tree", async () => {
    for (const i of MATRIX) expect((await shardOf(i)).sort()).toEqual(unitShard(tracked, i, COUNT));
  });

  it('puts the two heaviest files by the table on different shards', () => {
    const weights = unitWeights(tracked);
    const [heaviest, next] = [...tracked].sort((a, b) => weights[b] - weights[a]);
    const shardWith = (file: string) => MATRIX.find((i) => unitShard(tracked, i, COUNT).includes(file));
    expect(shardWith(heaviest)).not.toBe(shardWith(next));
  });

  it('keeps every file on its shard when a test file is added or one is removed', () => {
    const before = MATRIX.map((i) => unitShard(tracked, i, COUNT));
    const added = [...tracked, 'packages/zz-new/src/added.test.ts'];
    const removed = tracked.filter((f) => f !== tracked[tracked.length >> 1]);
    for (const tree of [added, removed]) {
      MATRIX.forEach((i, n) => expect(unitShard(tree, i, COUNT).filter((f) => tracked.includes(f))).toEqual(before[n].filter((f) => tree.includes(f))));
    }
  });

  it("holds every shard's measured seconds within 10 % of the heaviest", () => {
    const planned = MATRIX.map((i) => seconds(unitShard(tracked, i, COUNT)));
    expect((Math.max(...planned) - Math.min(...planned)) / Math.max(...planned)).toBeLessThanOrEqual(0.1);
  });

  it('no shard plans a *.jvm.test.ts: pick lists every other unit file, since jar suites run only in forge.yml', () => {
    const pick = (index: number) =>
      execFileSync(process.execPath, [join(import.meta.dirname, 'unit-shards.ts'), 'pick', String(index), String(COUNT)], { cwd: ROOT, encoding: 'utf8' })
        .split('\n')
        .filter((f) => f !== '');
    const picked = MATRIX.flatMap((i) => pick(i));
    expect(picked.filter((f) => JAR_SUITE.test(f))).toEqual([]);
    expect(picked.sort()).toEqual([...tracked].sort());
  });

  it(`ci.yml's unit matrix is the held count, each shard at most ${UNIT_SHARD_WALL} s on ${W_MIN} workers`, () => {
    const n = unitShardCount(tracked);
    expect(MATRIX).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    expect(n).toBe(UNIT_SHARDS_HELD);
    for (let i = 1; i <= n; i++) expect(makespan(unitShard(tracked, i, n), W_MIN)).toBeLessThanOrEqual(UNIT_SHARD_WALL);
  });

  it("ci.yml's unit step does not collect a *.jvm.test.ts", () => {
    const step = CI.split('\n').filter((l) => /^\s*run: pnpm exec vitest run .*--shard=/.test(l));
    expect(step).toHaveLength(1);
    expect(step[0]).toContain("--exclude '**/*.jvm.test.ts'");
  });
});

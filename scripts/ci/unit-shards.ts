/**
 * Splits ci.yml's `unit` job (`vitest run --shard=<i>/2`) by how long each file takes, measured,
 * rather than by vitest's own split, which deals files out by count: that left one shard 272 s
 * against the other's 178 s on four workers each. The packing is `shards.ts`'s `assign`, over
 * `unit-seconds.json` (rebuilt by `unit-seconds.ts`). `vitest.config.ts` installs the sequencer;
 * a run without `--shard` never calls it.
 *
 *   node scripts/ci/unit-shards.ts pick <i> <n>    shard i of n of this tree's unit files, one per line
 *
 * The jar suites (`*.jvm.test.ts`) are not unit files: ci.yml's `unit` excludes them, since without
 * Forge they only skip, and forge.yml runs them.
 */

import { execFileSync } from 'node:child_process';
import { join, relative } from 'node:path';

import { BaseSequencer, type TestSpecification } from 'vitest/node';

import { type Seconds, assign, loadSeconds } from './shards.ts';

/**
 * What a file the table has not measured weighs: about one shard's per-file overhead, since most unit
 * files run in under a second. The table's median would be much the same; its mean, led by files of
 * 100 s and more, would not.
 */
export const UNKNOWN_SECONDS = 1;

/** Each file's measured seconds, {@link UNKNOWN_SECONDS} for one the table lacks. */
export function unitWeights(files: string[]): Seconds {
  const table = loadSeconds(join(import.meta.dirname, 'unit-seconds.json'));
  return Object.fromEntries(files.map((f) => [f, table[f] ?? UNKNOWN_SECONDS]));
}

/** Shard `index` of `count` of these files, in path order, packed by measured seconds. */
export function unitShard(files: string[], index: number, count: number): string[] {
  return assign(files, unitWeights(files), count)[index - 1];
}

/**
 * The fewest workers `vitest.config.ts`'s `ciWorkers` gives a claw: one per 4 GB and one per two
 * cores, so a 4-core or an 8 GB claw runs a shard on two. The gate waits on the slowest shard, so the
 * shards are counted for that runner.
 */
export const W_MIN = 2;

/**
 * The most one shard may take on a {@link W_MIN}-worker claw, in the table's claw-4 seconds. The
 * deploy gate is the slowest unit shard or `static`, whichever is longer, and `static` runs
 * 173–305 s: past this a unit shard is what every land and deploy waits on.
 */
export const UNIT_SHARD_WALL = 360;

/** Never more unit shards than this: each costs a runner's checkout and install, about 10 s of a claw. */
export const UNIT_SHARDS_MAX = 4;

/**
 * How long these files take on `workers` workers: each file onto the least loaded worker so far,
 * longest first, as vitest's pool takes the next file when a worker frees up.
 */
export function makespan(files: string[], workers: number): number {
  const lanes: number[] = Array.from({ length: workers }, () => 0);
  for (const sec of Object.values(unitWeights(files)).sort((a, b) => b - a)) lanes[lanes.indexOf(Math.min(...lanes))] += sec;
  return Math.max(...lanes);
}

/**
 * How many shards ci.yml's `unit` needs: the fewest whose every shard takes at most
 * {@link UNIT_SHARD_WALL} on {@link W_MIN} workers. Throws when no count up to
 * {@link UNIT_SHARDS_MAX} does, since then one file is past the wall on its own and only splitting it helps.
 */
export function unitShardCount(files: string[]): number {
  for (let n = 1; n <= UNIT_SHARDS_MAX; n++) {
    if (assign(files, unitWeights(files), n).every((shard) => makespan(shard, W_MIN) <= UNIT_SHARD_WALL)) return n;
  }
  throw new Error(`no ${UNIT_SHARDS_MAX} unit shards take at most ${UNIT_SHARD_WALL} s on ${W_MIN} workers: split the longest file`);
}

export class UnitSequencer extends BaseSequencer {
  override async shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    const path = (s: TestSpecification) => relative(root, s.moduleId);
    const picked = unitShard(specs.map(path), shard!.index, shard!.count);
    const keep = new Set(picked);
    const seconds = Object.values(unitWeights(picked)).reduce((a, b) => a + b, 0);
    console.log(`unit shard ${shard!.index}/${shard!.count}: ${picked.length} files, ${Math.round(seconds)} s planned`);
    console.log(picked.map((f) => `  unit-shard ${f}`).join('\n'));
    return specs.filter((s) => keep.has(path(s)));
  }
}

if (import.meta.filename === process.argv[1]) {
  const [cmd, i, n] = process.argv.slice(2);
  if (cmd !== 'pick') throw new Error('usage: unit-shards.ts pick <i> <n>');
  const files = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx'], { cwd: join(import.meta.dirname, '..', '..'), encoding: 'utf8' });
  console.log(unitShard(files.split('\n').filter((f) => f !== '' && !/^(e2e|forge)\//.test(f) && !f.endsWith('.jvm.test.ts')), Number(i), Number(n)).join('\n'));
}

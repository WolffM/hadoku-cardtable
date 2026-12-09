/**
 * Splits ci.yml's `unit` job (`vitest run --shard=<i>/<n>`, n from {@link unitShardCount}) by how
 * long each file takes, measured, rather than by vitest's own split, which deals files out by count
 * and left shards a third apart. The packing is `shards.ts`'s `assign`, over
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
const UNKNOWN_SECONDS = 1;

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
 * Every unit shard takes at most `UNIT_SHARD_WALL` claw-4 s on `W_MIN` workers, at most four shards (each
 * is a runner's install): `W_MIN` is the fewest `ciWorkers` gives a claw (4 cores or 8 GB).
 */
export const W_MIN = 2;
export const UNIT_SHARD_WALL = 360;

/**
 * ci.yml's `unit` runs four shards even where fewer pass the wall, since `check` waits on the slower of
 * `static` and `unit`. On main's runs `static` takes 262–264 s and the unit suites 520–743 s of vitest
 * in all: two shards take 275–387 s each, 11–124 s past `static`, and four balanced shards 145–202 s.
 */
export const UNIT_SHARDS_HELD = 4;

/** How long these files take on `workers` workers: longest first, each onto the least loaded, as vitest's pool hands them out. */
export function makespan(files: string[], workers: number): number {
  const w = unitWeights(files);
  return Math.max(...assign(files, w, Math.min(workers, files.length)).map((lane) => lane.reduce((a, f) => a + w[f], 0)));
}

/** The fewest shards that each pass the wall, or `UNIT_SHARDS_HELD` where that is more. */
export function unitShardCount(files: string[]): number {
  const n = [1, 2, 3, 4].find((k) => assign(files, unitWeights(files), k).every((shard) => makespan(shard, W_MIN) <= UNIT_SHARD_WALL));
  if (n === undefined) throw new Error(`no four unit shards each take at most ${UNIT_SHARD_WALL} s on ${W_MIN} workers: split the longest file`);
  return Math.max(n, UNIT_SHARDS_HELD);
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

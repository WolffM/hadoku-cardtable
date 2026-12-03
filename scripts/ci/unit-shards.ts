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

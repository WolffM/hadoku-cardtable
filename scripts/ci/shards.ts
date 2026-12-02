/**
 * Splits test files across a CI job's matrix shards by how long each file takes, measured, rather
 * than by file count. `jvm-shards.ts` (forge-jvm's suites) and `e2e-shards.ts` (forge-e2e's specs)
 * each hold their own table of seconds and their own budget; the packing is this one.
 *
 * Every shard job recomputes the split from the same file list on its own, so the split is
 * deterministic for a given set of files, whatever order they arrive in.
 */

import { readFileSync } from 'node:fs';

export type Seconds = Readonly<Record<string, number>>;

/** A shard's budget, in the table's own seconds. */
export interface Budget {
  /** The most one shard of a run of several shards may hold. */
  seconds: number;
  /** The most a run that is one shard on its own may hold; past it a run takes at least two. */
  one: number;
  /** Never more shards than this, however much the files weigh. */
  max: number;
}

export function loadSeconds(path: string): Seconds {
  return JSON.parse(readFileSync(path, 'utf8')) as Seconds;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) throw new Error('the seconds table is empty');
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Each file's seconds, a file missing from the table at the table's median; a repeated path counts once. */
export function weigh(files: string[], seconds: Seconds): Map<string, number> {
  const fallback = median(Object.values(seconds));
  return new Map([...new Set(files)].map((f) => [f, seconds[f] ?? fallback]));
}

/** How many shards these files need: one per `budget.seconds`, never more than `budget.max` or than there are files. */
export function shardCount(files: string[], seconds: Seconds, budget: Budget): number {
  const w = weigh(files, seconds);
  if (w.size === 0) throw new Error('no files to shard');
  const total = [...w.values()].reduce((a, b) => a + b, 0);
  const n = total <= budget.one ? 1 : Math.max(2, Math.ceil(total / budget.seconds));
  return Math.max(1, Math.min(budget.max, w.size, n));
}

/**
 * Longest file first, each onto the lightest shard so far (ties: path, then the lower shard).
 * Each shard's files come back in path order.
 */
export function assign(files: string[], seconds: Seconds, n: number): string[][] {
  const w = weigh(files, seconds);
  if (!Number.isInteger(n) || n < 1 || n > w.size) throw new Error(`cannot split ${w.size} files into ${n} shards`);
  const shards = Array.from({ length: n }, () => ({ files: [] as string[], total: 0 }));
  const order = [...w].sort(([a, wa], [b, wb]) => wb - wa || a.localeCompare(b));
  for (const [file, sec] of order) {
    const lightest = shards.reduce((best, s) => (s.total < best.total ? s : best));
    lightest.files.push(file);
    lightest.total += sec;
  }
  return shards.map((s) => s.files.sort());
}

/**
 * The two commands both scripts take:
 *   count <files...>        the matrix, e.g. `[1, 2, 3, 4]`
 *   pick <i> <n> <files...> shard i of n's files, one per line
 */
export function shardCli([cmd, ...rest]: string[], seconds: Seconds, budget: Budget, usage: string): string {
  if (cmd === 'count') {
    const n = shardCount(rest, seconds, budget);
    return JSON.stringify(Array.from({ length: n }, (_, i) => i + 1)).replaceAll(',', ', ');
  }
  if (cmd === 'pick') {
    const [shard, of, ...files] = rest;
    const i = Number(shard);
    const split = assign(files, seconds, Number(of));
    if (!Number.isInteger(i) || i < 1 || i > split.length) throw new Error(`shard ${shard} of ${of}`);
    return split[i - 1].join('\n');
  }
  throw new Error(usage);
}

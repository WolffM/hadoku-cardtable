/**
 * Splits forge-e2e's spec files across its matrix shards (`.github/workflows/forge.yml`), balanced
 * by how long each file takes.
 *
 *   node scripts/ci/e2e-shards.ts count [specs...]        the matrix, e.g. `[1, 2, 3]`
 *   node scripts/ci/e2e-shards.ts pick <i> <n> [specs...] shard i of n's files, one per line
 *
 * `specs` are paths under `e2e/` (`play.spec.ts`, `perf/draft.spec.ts`), as `changes` selects them;
 * none means every Forge-gated spec (`universe` in `select-forge-tests.ts`). `pick` prints exact
 * paths, which the job hands Playwright as a `--test-list`: a positional argument is a regex over
 * the whole path, so `play.spec.ts` also ran `free-play`, `fp-replay` and `w81-replay`, and
 * `draft.spec.ts` ran `perf/draft.spec.ts`, which `e2e-nightly` runs anyway.
 *
 * WHY BY MEASURED SECONDS, NOT `--shard`. Playwright's `--shard` splits the file list by count, and
 * the files differ by ~20×: `un-unfinished-game` is ~690 s (it runs in `chromium` and `phone-core`,
 * and a list keeps a file's projects together), `w34` ~390, most files 20–60. Over the full runs
 * 46768587288, 46792679466, 46807174126, 46830255704 and 46859686540 (nine count shards) the
 * shards held 37–58 min of claw-4 time each, so shard 8 ran 51–64 min on a healthy claw and any
 * load pushed a heavy shard past the run's deadline with nothing red.
 *
 * `e2e-seconds.json` is each file's seconds on claw-4, summed over its projects, from those runs'
 * per-test `(N.Ns)` times (`e2e-seconds.ts` rebuilds it). Each file ran on the same shard every
 * run, so a shard's slowdown cannot be read against the other shards' files: claw-8 at 0.73×
 * claw-4 and claw-9 at 1.07× are fitted first, then each shard is divided by its median slowdown
 * against that, as `jvm-shards.ts` does. A file missing from it weighs the table's median, and
 * every file still lands in exactly one shard either way. Refresh it when the split drifts.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { Repo, universe } from './select-forge-tests.ts';
import { type Budget, type Seconds, loadSeconds, shardCli } from './shards.ts';

const ROOT = join(import.meta.dirname, '..', '..');

/**
 * A shard of a full run, in claw-4 seconds. The run's own deadline (`--global-timeout`) leaves the
 * tests 63–64 of the job's 75 min. The slowest measured shard ran at 1.46× claw-4 (claw-9 beside
 * three other forge jobs, run 46859686540 shard 1; its shard 4 was cut off at 1.43×). 2250 s is
 * 37.5 min, so 37.5 × 1.46 = 55 min: 8 min inside the deadline at the worst rate measured.
 */
export const SHARD_SECONDS = 2250;

/**
 * A run of one shard (a dispatch's short selection) gets 45 min, so 34 of tests: 1200 s is 20 min,
 * 29 at 1.46×. A heavier selection takes two shards of the full run's budget instead.
 */
export const ONE_SHARD_SECONDS = 1200;

/**
 * The 386 files measure 22 212 s: ten shards of ~2221 s. Twelve leaves room for the suite to grow
 * by two shards before this cap, not the budget, decides; past it the table's test fails.
 */
export const MAX_SHARDS = 12;

export const BUDGET: Budget = { seconds: SHARD_SECONDS, one: ONE_SHARD_SECONDS, max: MAX_SHARDS };

export function e2eSeconds(path = join(import.meta.dirname, 'e2e-seconds.json')): Seconds {
  return loadSeconds(path);
}

/** The specs a run shards: these, each a file under `e2e/`, or every Forge-gated spec. */
export function specFiles(named: string[], root = ROOT): string[] {
  if (named.length === 0) return universe(new Repo(root)).specs;
  const missing = named.filter((f) => !existsSync(join(root, 'e2e', f)));
  if (missing.length) throw new Error(`no such spec under e2e/: ${missing.join(' ')}`);
  return named;
}

const USAGE = 'usage: e2e-shards.ts count [specs...] | e2e-shards.ts pick <shard> <of> [specs...]';

if (import.meta.filename === process.argv[1]) {
  const [cmd, ...rest] = process.argv.slice(2);
  const head = cmd === 'pick' ? rest.slice(0, 2) : [];
  const specs = specFiles(rest.slice(head.length));
  console.log(shardCli([cmd, ...head, ...specs], e2eSeconds(), BUDGET, USAGE));
}

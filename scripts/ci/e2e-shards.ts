/**
 * Splits forge-e2e's spec files across its matrix shards (`.github/workflows/forge.yml`), balanced
 * by how long each file takes.
 *
 *   node scripts/ci/e2e-shards.ts count [specs...]        the matrix, e.g. `[1, 2, 3]`
 *   node scripts/ci/e2e-shards.ts pick <i> <n> [specs...] shard i of n's files, one per line
 *
 * `specs` are paths under `e2e/` (`play.spec.ts`, `perf/draft.spec.ts`), as `changes` selects them;
 * none means every Forge-gated spec (`universe` in `selector/reach.ts`). `pick` prints exact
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
 * `e2e-seconds.json` is each file's seconds on claw-4, summed over its projects, each test read off
 * the job log's clock, its fixtures included (`e2e-seconds.ts` rebuilds it; last from the full runs
 * 47136824110, 47683469369–47857128558, 48199124066, 48221856610 and 48239698554). Each file ran
 * on the same shard every run, so a shard's slowdown cannot be read against the other shards'
 * files: claw-8 at 0.52× claw-4 and claw-9 at 1.01× are fitted first, then each shard is divided
 * by its median slowdown against that, as `jvm-shards.ts` does. A file missing from it weighs the table's median, and
 * every file still lands in exactly one shard either way. Refresh it when the split drifts.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { Repo } from './selector/graph.ts';
import { universe } from './selector/reach.ts';
import { type Budget, type Seconds, loadSeconds, shardCli } from './shards.ts';

const ROOT = join(import.meta.dirname, '..', '..');

/**
 * A shard of a full run, in claw-4 seconds. The run's own deadline (`--global-timeout`) leaves the
 * tests 63–64 of the job's 75 min. The slowest shard measured ran at 1.5× claw-4: 47136824110's
 * shard 3 on claw-9, 40 claw-4 min of files in 58.5 min, cut off with 5 tests left, as was its
 * shard 9 (39 min in 59.9). Those two were packed at 37.5 min by a table that had drifted, and
 * could not be refreshed while it read only the printed test times. 2200 s is 36.7 min, so
 * 36.7 × 1.5 = 55 min: 8 min inside the deadline at the worst rate measured.
 */
export const SHARD_SECONDS = 2200;

/**
 * A run of one shard (a dispatch's short selection) gets 45 min, so 34 of tests: 1200 s is 20 min,
 * 30 at 1.5×. A heavier selection takes two shards of the full run's budget instead.
 */
export const ONE_SHARD_SECONDS = 1200;

/**
 * The 392 files measure 23 450 s: eleven shards of ~2132 s. Twelve leaves room for the suite to grow
 * by a shard before this cap, not the budget, decides; past it the table's test fails.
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

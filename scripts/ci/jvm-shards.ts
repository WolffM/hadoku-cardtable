/**
 * Splits the `*.jvm.test.ts` suites across `forge-jvm`'s matrix shards
 * (`.github/workflows/forge.yml`), balanced by how long each suite takes.
 *
 *   node scripts/ci/jvm-shards.ts count <files...>        the matrix, e.g. `[1, 2, 3, 4]`
 *   node scripts/ci/jvm-shards.ts pick <i> <n> <files...> shard i of n's files, one per line
 *
 * WHY SHARDS. The suites run one file at a time (`--fileParallelism=false`:
 * every test starts its own Forge JVM), so a run's wall time is the sum of its
 * files and scales with ONE core's speed — a box's core count buys nothing. The
 * claws differ most on exactly that: claw-9's i7-5930K is locked at 3.0 GHz
 * with turbo off (hadoku-fleet-manager docs/planning/wave3l-2026-09-21.md),
 * claw-8 is an i7-9700F. The same full set took 1808 s on claw-8 alone (run
 * 39006155634) and timed out at the job's 50 min on claw-9 beside one
 * forge-e2e shard (run 39010330727): every suite 1.3–2.4× slower, 1.78× in
 * sum. Alone, claw-9 had already taken 1945–2575 s for the full set
 * (job-history, 2026-10-16/17). One serial job is one node's single-core
 * speed times everything, so a slow node or a busy one pushed it past any
 * fixed ceiling; split three ways, each shard is a third of that.
 *
 * WHY BY MEASURED SECONDS, NOT `vitest --shard`. vitest shards by file count;
 * `library-match` alone is 386 s of 1774, `prompts` 201, `scenario-start` 129,
 * and most files are 5–15 s, so a count split leaves one shard holding most
 * of the time. `jvm-seconds.json` is each file's duration in claw-8 seconds,
 * refreshed 2026-11-30 from full runs 46447528209 and 46461377122 (158 suites; shards on claw-4,
 * claw-9 and hokon): each shard's seconds are divided by its median slowdown against the previous
 * table (1.15–2.63×), so every machine reads in one unit, and a suite measured in both runs takes
 * the mean of the two. A file missing
 * from it weighs the table's median, a stale entry makes the split uneven,
 * and every file still lands in exactly one shard either way. Refresh it from
 * a full run's `✓ <file> (N tests) <ms>ms` lines when the split drifts.
 */

import { join } from 'node:path';

import { type Seconds, assign, loadSeconds as load, shardCli, shardCount as count } from './shards.ts';

/**
 * A shard's budget in claw-8 seconds. claw-9 alone runs these suites ~1.8×
 * slower and a co-located forge-e2e shard adds to that, so 600 s here is
 * about 18–25 min there: inside the job's timeout with room, which one
 * serial job holding all 1774 s never was. 620 since 2026-10-22: the measured
 * suites had grown to 1796 s, so no further suite of more than ~4 s fit three
 * shards of 600; 620 × 2.4 (the worst slowdown measured) is ~25 min, plus a
 * cold bundle build, still inside forge-jvm's 35-minute timeout. 740 since
 * 2026-10-27: 113 suites measure 2153 s, three shards of ~720 s; 740 × 2.4 is
 * ~30 min, plus the build, so forge-jvm's timeout went to 45 minutes with it. 800 since
 * 2026-10-29: 124 suites measure 2377 s, three shards of ~790 s; claw-9 ran shard 1 past 45
 * minutes (run 40829932240, `library-match` alone 18 min there), so 800 × 2.8 is ~37 min plus
 * the build, and forge-jvm's timeout went to 60 minutes with it. 900 since 2026-11-30: 158 suites
 * measure 3343 s, so even four shards are ~836 s; 900 × 2.63 (claw-9 busy, run 46461377122) is
 * ~40 min plus the build, inside the same 60 minutes.
 */
export const SHARD_SECONDS = 900;

/**
 * Four since 2026-11-30: three shards of ~1110 s ran past forge-jvm's 60 minutes on a busy claw-9
 * (run 46461377122, shard 3 cancelled with 48 of its 53 suites passed, 58.8 min of them) and took
 * 45.5 min on claw-4. Four is ~40 min at the worst slowdown measured, without a longer timeout.
 */
export const MAX_SHARDS = 4;

const BUDGET = { seconds: SHARD_SECONDS, one: SHARD_SECONDS, max: MAX_SHARDS };

export { assign };
export type { Seconds };

export function loadSeconds(path = join(import.meta.dirname, 'jvm-seconds.json')): Seconds {
  return load(path);
}

/** How many shards these suites need: one per {@link SHARD_SECONDS}, never more than {@link MAX_SHARDS} or than there are suites. */
export function shardCount(files: string[], seconds: Seconds): number {
  return count(files, seconds, BUDGET);
}

const USAGE = 'usage: jvm-shards.ts count <files...> | jvm-shards.ts pick <shard> <of> <files...>';

if (import.meta.filename === process.argv[1]) {
  console.log(shardCli(process.argv.slice(2), loadSeconds(), BUDGET, USAGE));
}

/**
 * Rebuilds `unit-seconds.json`, the seconds `unit-shards.ts` packs ci.yml's `unit` shards by, from
 * green ci.yml runs' unit job logs:
 *
 *   node scripts/ci/unit-seconds.ts <run-id>...    writes the table, prints each shard's rate
 *
 * A file weighs its `✓ <file> (N tests) <ms>ms` time plus its shard's per-file overhead (every field
 * of the `Duration` line but `tests`, over the shard's files: vitest 4 names transform, setup, import
 * and environment). A jar suite (`*.jvm.test.ts`) in an older run's log gets no row: the `unit` job
 * no longer collects one. The claws are fitted and the unit is claw-4 seconds, as in `e2e-seconds.ts`,
 * so at least one run needs a claw-4 shard.
 */

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { type Observation, fit } from './e2e-seconds.ts';

const FILE = /^ *([✓↓×]) (\S+\.test\.tsx?) \((\d+) tests?[^)]*\)(?: (\d+)ms)?$/;
const DURATION = /Duration .*\((.*)\)/;

/** One unit job's log: each file's seconds, its share of the shard's overhead included. */
export function parseLog(job: string, host: string, log: string): Observation[] {
  const lines = stripVTControlCharacters(log).split('\n').map((l) => l.replace(/^\S+Z /, ''));
  const files = lines.map((l) => FILE.exec(l)).filter((m) => m !== null);
  const d = lines.map((l) => DURATION.exec(l)).find((m) => m !== null);
  if (!d || files.length === 0) throw new Error(`job ${job}: no Duration line or no file lines`);
  const fields = [...d[1].matchAll(/(\w+) ([\d.]+)s/g)].filter(([, field]) => field !== 'tests');
  const overhead = fields.reduce((a, [, , s]) => a + Number(s), 0) / files.length;
  return files.filter(([, , file]) => !file.endsWith('.jvm.test.ts')).map(([, mark, file, n, ms]) => {
    const tests = Number(n);
    return { job, host, key: `${file}|unit`, seconds: Number(ms ?? 0) / 1000 + overhead, tests, passed: mark === '×' ? 0 : tests, truncated: false };
  });
}

const gh = (path: string): string => execFileSync('gh', ['api', '--allow-escape-sequences', path], { encoding: 'utf8', maxBuffer: 1 << 28 });

if (import.meta.filename === process.argv[1]) {
  const runs = process.argv.slice(2);
  if (runs.length === 0) throw new Error('usage: unit-seconds.ts <run-id>...');
  const observations: Observation[] = [];
  for (const run of runs) {
    const { jobs } = JSON.parse(gh(`repos/WolffM/hadoku-cardtable/actions/runs/${run}/jobs?per_page=100`)) as { jobs: { id: number; name: string; runner_name: string }[] };
    for (const j of jobs.filter((x) => x.name.startsWith('unit ('))) {
      const host = /claw-\d+/.exec(j.runner_name)?.[0] ?? j.runner_name;
      observations.push(...parseLog(`${run} ${j.name} ${host}`, host, gh(`repos/WolffM/hadoku-cardtable/actions/jobs/${j.id}/logs`)));
    }
  }
  const { table, rates } = fit(observations);
  writeFileSync(join(import.meta.dirname, 'unit-seconds.json'), `${JSON.stringify(table, null, 2)}\n`);
  console.log(`${Object.keys(table).length} files, ${Math.round(Object.values(table).reduce((a, b) => a + b, 0))} claw-4 s`);
  for (const [job, rate] of rates) console.log(`${job}: ${rate.toFixed(2)}× claw-4`);
}

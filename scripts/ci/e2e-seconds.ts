/**
 * Rebuilds `e2e-seconds.json`, the seconds `e2e-shards.ts` packs forge-e2e's shards by, from full
 * runs' job logs.
 *
 *   node scripts/ci/e2e-seconds.ts <run-id>...    writes the table, prints each shard's rate
 *
 * Only a run's first pass counts (the re-run of a failed test is cut off), only a file whose every
 * test passed, and not the file a shard was cut off inside. A file that has grown a test since an
 * older run reads that run scaled to its newest count.
 *
 * A test's seconds are the log's clock between its result and the one before (the first: from
 * `Running N tests`), not the `(N.Ns)` Playwright prints. A shard runs one worker, so that gap is
 * everything the test cost the shard, its fixtures included. The printed time leaves fixtures out,
 * and since `forgeTest` (cce609de3, f806ba118) starts and stops every test's play stack in one, it
 * missed 12–15 s a test, half a shard: 978 of 1902 s in 47818720862's shard 5, where 46859686540's
 * (before) printed 2951 of 2958. The first result with no `Running` line before it reads its printed time.
 *
 * The unit is claw-4 seconds. A file runs on the same shard every run, so a shard's slowdown cannot
 * be read against other shards' files: the claws are fitted first (each file ran on more than one
 * of them across the runs, so file and claw separate), then each shard is divided by its median
 * slowdown against that, as `jvm-shards.ts` does, and a file takes the median over its runs.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = 'WolffM/hadoku-cardtable';
const UNIT = 'claw-4';
const onDisk = (file: string): boolean => existsSync(join(import.meta.dirname, '..', '..', 'e2e', file));

export interface Observation {
  job: string;
  host: string;
  /** `<file>|<project>`. */
  key: string;
  seconds: number;
  tests: number;
  passed: number;
  /** The shard was cut off inside this file. */
  truncated: boolean;
}

const RESULT = /^(\S+) +([✓✘-]) +\d+ \[([a-z-]+)\] › ([^:]+):\d+:\d+ › .*\((\d+(?:\.\d+)?)(ms|s|m)\)\s*$/;
const RUNNING = /^(\S+) +Running \d+ tests? using/;
const UNIT_SECONDS: Record<string, number> = { ms: 0.001, s: 1, m: 60 };

/** A job log line's timestamp in seconds, or null for a line without one. */
function stamp(token: string): number | null {
  const ms = Date.parse(token);
  return Number.isNaN(ms) ? null : ms / 1000;
}

/** One forge-e2e job's log: each file and project's first-pass seconds. */
export function parseLog(job: string, host: string, log: string): Observation[] {
  const rerun = log.search(/re-running \d+ failed test/);
  const text = rerun < 0 ? log : log.slice(0, rerun);
  const per = new Map<string, Observation>();
  let last: string | null = null;
  /** The log's clock at the previous result, or at `Running N tests`; null before either. */
  let since: number | null = null;
  for (const line of text.split('\n')) {
    const start = RUNNING.exec(line);
    if (start) since = stamp(start[1]);
    const m = RESULT.exec(line);
    if (!m) continue;
    const [, at, mark, project, file, value, unit] = m;
    const now = stamp(at);
    const key = `${file}|${project}`;
    const o = per.get(key) ?? { job, host, key, seconds: 0, tests: 0, passed: 0, truncated: false };
    o.tests++;
    if (mark === '✓') o.passed++;
    o.seconds += now !== null && since !== null ? Math.max(0, now - since) : Number(value) * UNIT_SECONDS[unit];
    since = now;
    per.set(key, o);
    last = key;
  }
  const finished = /\d+ passed \([\d.]+m\)/.test(text) && !/\d+ did not run/.test(text);
  if (!finished && last) per.get(last)!.truncated = true;
  return [...per.values()];
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of xs) out.set(key(x), [...(out.get(key(x)) ?? []), x]);
  return out;
}

export interface Fit {
  /** Seconds per file, its projects summed. */
  table: Record<string, number>;
  /** Each claw's speed against {@link UNIT}. */
  hosts: Map<string, number>;
  /** Each job's time-weighted rate against the table: what its wall time shows. */
  rates: Map<string, number>;
}

/** `observations` oldest job first, so a file's newest test count is its last. A file no longer under `e2e/` still fits the claws but gets no row. */
export function fit(observations: Observation[], exists = onDisk): Fit {
  const latest = new Map(observations.map((o) => [o.key, o.tests]));
  const good = observations
    .filter((o) => o.passed === o.tests && !o.truncated && o.seconds > 0)
    .map((o) => ({ ...o, seconds: (o.seconds * latest.get(o.key)!) / o.tests }));
  const byKey = groupBy(good, (o) => o.key);
  const byHost = groupBy(good, (o) => o.host);
  const byJob = groupBy(good, (o) => o.job);
  if (!byHost.has(UNIT)) throw new Error(`no ${UNIT} shard among these runs: nothing to measure in its seconds`);
  let hosts = new Map([...byHost.keys()].map((h) => [h, 1]));
  let ref = new Map<string, number>();
  for (let i = 0; i < 50; i++) {
    ref = new Map([...byKey].map(([k, os]) => [k, median(os.map((o) => o.seconds / hosts.get(o.host)!))]));
    const raw = new Map([...byHost].map(([h, os]) => [h, median(os.map((o) => o.seconds / ref.get(o.key)!))]));
    hosts = new Map([...raw].map(([h, v]) => [h, v / raw.get(UNIT)!]));
  }
  const slowdown = new Map([...byJob].map(([j, os]) => [j, median(os.map((o) => o.seconds / ref.get(o.key)!))]));
  const each = new Map([...byKey].map(([k, os]) => [k, median(os.map((o) => o.seconds / slowdown.get(o.job)!))]));
  const sums: Record<string, number> = {};
  for (const [k, v] of each) sums[k.split('|')[0]] = (sums[k.split('|')[0]] ?? 0) + v;
  const table = Object.fromEntries(
    Object.entries(sums)
      .filter(([f]) => exists(f))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([f, s]) => [f, Math.round(s * 10) / 10]),
  );
  const rates = new Map(
    [...byJob].map(([j, os]) => [j, os.reduce((a, o) => a + o.seconds, 0) / os.reduce((a, o) => a + each.get(o.key)!, 0)]),
  );
  return { table, hosts, rates };
}

interface Job {
  id: number;
  name: string;
  runner_name: string;
  started_at: string;
  conclusion: string | null;
}

const TOKEN = (): string => execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();

/** The REST API with `gh`'s token; a job's log comes back whole (`gh api` refuses its escape sequences). */
async function api(path: string, token: string): Promise<string> {
  const res = await fetch(`https://api.github.com/${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${res.statusText}`);
  return res.text();
}

async function main(runs: string[]): Promise<void> {
  if (runs.length === 0) throw new Error('usage: e2e-seconds.ts <run-id>...');
  const token = TOKEN();
  const observations: Observation[] = [];
  const labels = new Map<string, string>();
  for (const run of runs) {
    const { jobs } = JSON.parse(await api(`repos/${REPO}/actions/runs/${run}/jobs?filter=all&per_page=100`, token)) as { jobs: Job[] };
    // A re-run attempt lists the jobs it did not re-run again, under new ids and the same log.
    const once = new Map(jobs.filter((j) => j.name.startsWith('forge-e2e (')).map((j) => [`${j.name}|${j.started_at}`, j]));
    const e2e = [...once.values()].sort((a, b) => a.started_at.localeCompare(b.started_at));
    for (const j of e2e) {
      const host = /claw-\d+/.exec(j.runner_name)?.[0] ?? j.runner_name;
      labels.set(String(j.id), `${run} ${j.name} ${host} ${j.conclusion}`);
      observations.push(...parseLog(String(j.id), host, await api(`repos/${REPO}/actions/jobs/${j.id}/logs`, token)));
    }
  }
  const { table, hosts, rates } = fit(observations);
  writeFileSync(join(import.meta.dirname, 'e2e-seconds.json'), `${JSON.stringify(table, null, 2)}\n`);
  const total = Object.values(table).reduce((a, b) => a + b, 0);
  console.log(`${Object.keys(table).length} files, ${Math.round(total)} s in ${UNIT} seconds`);
  console.log(`claws against ${UNIT}: ${[...hosts].map(([h, v]) => `${h} ${v.toFixed(2)}`).join(', ')}`);
  for (const [job, rate] of rates) console.log(`${labels.get(job)}: ${rate.toFixed(2)}× ${UNIT}`);
}

if (import.meta.filename === process.argv[1]) await main(process.argv.slice(2));

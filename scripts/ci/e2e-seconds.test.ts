import { describe, expect, it } from 'vitest';

import { type Observation, fit, parseLog } from './e2e-seconds.ts';

/** A result line whose log clock reads `at` seconds past 11:58:00. */
const line = (at: number, mark: string, project: string, file: string, time: string) =>
  `2026-12-02T11:58:${String(at).padStart(2, '0')}.0000000Z   ${mark}   1 [${project}] › ${file}:107:1 › a title (with parens) (${time})`;
const running = (at: number) => `2026-12-02T11:58:${String(at).padStart(2, '0')}.0000000Z Running 4 tests using 1 worker`;

describe('e2e-seconds', () => {
  it("reads a job's first pass per file and project by the log's clock, and marks the file a cut-off shard stopped in", () => {
    const log = [
      running(0),
      line(20, '✓', 'chromium', 'a.spec.ts', '7.3s'),
      line(30, '✓', 'phone-core', 'a.spec.ts', '1.5s'),
      line(31, '✘', 'chromium', 'b.spec.ts', '500ms'),
      line(45, '✓', 'chromium', 'c.spec.ts', '2.0s'),
      're-running 1 failed test(s) and 0 serial file(s) whole, once, chromium:',
      line(59, '✓', 'chromium', 'b.spec.ts', '9.0s'),
    ].join('\n');
    const obs = parseLog('j', 'claw-4', log);
    // The gap, not the printed time: a test's fixtures (its play stack's start and stop) are in it.
    expect(obs.map((o) => [o.key, o.tests, o.passed, o.seconds, o.truncated])).toEqual([
      ['a.spec.ts|chromium', 1, 1, 20, false],
      ['a.spec.ts|phone-core', 1, 1, 10, false],
      ['b.spec.ts|chromium', 1, 0, 1, false],
      ['c.spec.ts|chromium', 1, 1, 14, true],
    ]);
    expect(parseLog('j', 'claw-4', `${running(0)}\n${line(2, '✓', 'chromium', 'c.spec.ts', '2.0s')}\n  1 passed (1.0m)`)[0].truncated).toBe(false);
  });

  it("reads the first result's printed time when no `Running` line starts the clock", () => {
    const log = [line(20, '✓', 'chromium', 'a.spec.ts', '17.3s'), line(50, '✓', 'phone-core', 'a.spec.ts', '1.5s')].join('\n');
    expect(parseLog('j', 'claw-4', log).map((o) => [o.key, o.seconds])).toEqual([
      ['a.spec.ts|chromium', 17.3],
      ['a.spec.ts|phone-core', 30],
    ]);
  });

  it("separates a claw's speed from its files' weight, in claw-4 seconds, and sums a file's projects", () => {
    const o = (job: string, host: string, key: string, seconds: number): Observation => ({ job, host, key, seconds, tests: 1, passed: 1, truncated: false });
    // Shard A's files on claw-4, then on claw-9 at 1.5×; shard B's on claw-9 at 1.5×, then claw-4.
    const { table, hosts } = fit([
      o('1', 'claw-4', 'a.spec.ts|chromium', 100),
      o('1', 'claw-4', 'a.spec.ts|phone-core', 50),
      o('1', 'claw-4', 'b.spec.ts|chromium', 10),
      o('2', 'claw-9', 'c.spec.ts|chromium', 30),
      o('2', 'claw-9', 'd.spec.ts|chromium', 15),
      o('3', 'claw-9', 'a.spec.ts|chromium', 150),
      o('3', 'claw-9', 'a.spec.ts|phone-core', 75),
      o('3', 'claw-9', 'b.spec.ts|chromium', 15),
      o('4', 'claw-4', 'c.spec.ts|chromium', 20),
      o('4', 'claw-4', 'd.spec.ts|chromium', 10),
    ], () => true);
    expect(hosts.get('claw-9')).toBeCloseTo(1.5);
    expect(table).toEqual({ 'a.spec.ts': 150, 'b.spec.ts': 10, 'c.spec.ts': 20, 'd.spec.ts': 10 });
  });

  it('keeps no row for a spec that is no longer under e2e/', () => {
    const o = (key: string, seconds: number): Observation => ({ job: '1', host: 'claw-4', key, seconds, tests: 1, passed: 1, truncated: false });
    const { table } = fit([o('w32.spec.ts|chromium', 80), o('tr-tourney-round2.spec.ts|chromium', 25)]);
    expect(table).toEqual({ 'w32.spec.ts': 80 });
  });
});

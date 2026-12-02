import { describe, expect, it } from 'vitest';

import { type Observation, fit, parseLog } from './e2e-seconds.ts';

const line = (mark: string, project: string, file: string, time: string) =>
  `2026-12-02T11:58:36.4078922Z   ${mark}   1 [${project}] › ${file}:107:1 › a title (with parens) (${time})`;

describe('e2e-seconds', () => {
  it("reads a job's first pass per file and project, and marks the file a cut-off shard stopped in", () => {
    const log = [
      line('✓', 'chromium', 'a.spec.ts', '17.3s'),
      line('✓', 'phone-core', 'a.spec.ts', '1.5m'),
      line('✘', 'chromium', 'b.spec.ts', '500ms'),
      line('✓', 'chromium', 'c.spec.ts', '2.0s'),
      're-running 1 failed test(s) and 0 serial file(s) whole, once, chromium:',
      line('✓', 'chromium', 'b.spec.ts', '9.0s'),
    ].join('\n');
    const obs = parseLog('j', 'claw-4', log);
    expect(obs.map((o) => [o.key, o.tests, o.passed, o.seconds, o.truncated])).toEqual([
      ['a.spec.ts|chromium', 1, 1, 17.3, false],
      ['a.spec.ts|phone-core', 1, 1, 90, false],
      ['b.spec.ts|chromium', 1, 0, 0.5, false],
      ['c.spec.ts|chromium', 1, 1, 2, true],
    ]);
    expect(parseLog('j', 'claw-4', `${line('✓', 'chromium', 'c.spec.ts', '2.0s')}\n  1 passed (1.0m)`)[0].truncated).toBe(false);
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
    ]);
    expect(hosts.get('claw-9')).toBeCloseTo(1.5);
    expect(table).toEqual({ 'a.spec.ts': 150, 'b.spec.ts': 10, 'c.spec.ts': 20, 'd.spec.ts': 10 });
  });
});

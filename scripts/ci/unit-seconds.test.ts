/*
 * `unit-seconds.ts` reads ci.yml's unit job logs as vitest prints them: each file's line, and the
 * shard's Duration line, whose every field but `tests` is overhead shared out over the shard's files.
 */
import { describe, expect, it } from 'vitest';

import { parseLog } from './unit-seconds.ts';

/** Four lines of a green unit shard's log on vitest 4.1.12, as the job log API returns them. */
const LOG = [
  '2026-12-09T00:30:34.4800628Z  \u001b[32m✓\u001b[39m games/magic/ui/src/play/live/presence.test.ts \u001b[2m(\u001b[22m\u001b[2m77 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[33m 1671\u001b[2mms\u001b[22m\u001b[39m',
  '2026-12-09T00:30:36.9761540Z  \u001b[32m✓\u001b[39m games/magic/ui/src/play/live/numbers.test.ts \u001b[2m(\u001b[22m\u001b[2m72 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[33m 923\u001b[2mms\u001b[22m\u001b[39m',
  '2026-12-09T00:31:35.9323199Z  \u001b[32m✓\u001b[39m games/magic/server/src/room/draftbot.test.ts \u001b[2m(\u001b[22m\u001b[2m10 tests\u001b[22m\u001b[2m | \u001b[22m\u001b[33m1 skipped\u001b[39m\u001b[2m)\u001b[22m\u001b[32m 93\u001b[2mms\u001b[22m\u001b[39m',
  '2026-12-09T00:32:29.8411822Z \u001b[2m   Duration \u001b[22m 120.29s\u001b[2m (transform 15.35s, setup 14.41s, import 47.86s, tests 117.82s, environment 34.69s)\u001b[22m',
].join('\n');

describe('unit-seconds', () => {
  it("weighs each file of a vitest 4 log as its own time plus its share of the Duration line's overhead", () => {
    const overhead = (15.35 + 14.41 + 47.86 + 34.69) / 3;
    const seen = parseLog('run unit (1/4) claw-4', 'claw-4', LOG);
    expect(seen.map((o) => [o.key, o.tests, o.passed])).toEqual([
      ['games/magic/ui/src/play/live/presence.test.ts|unit', 77, 77],
      ['games/magic/ui/src/play/live/numbers.test.ts|unit', 72, 72],
      ['games/magic/server/src/room/draftbot.test.ts|unit', 10, 10],
    ]);
    expect(seen.map((o) => o.seconds)).toEqual([1.671 + overhead, 0.923 + overhead, 0.093 + overhead].map((s) => expect.closeTo(s, 6)));
  });

  it('refuses a log with no Duration line', () => {
    expect(() => parseLog('job', 'claw-4', LOG.split('\n').slice(0, 3).join('\n'))).toThrow('job job: no Duration line or no file lines');
  });
});

import { describe, expect, it } from 'vitest';

import { buildReport, emptyByKind, stopReason, summaryText, type Flag, type MatchResult } from './report.ts';

const result = (over: Partial<MatchResult>): MatchResult => ({
  matchId: 'm1',
  deck: { seat0: 'A', seat1: 'B' },
  seed: 1,
  started: '2026-11-06T00:00:00Z',
  ended: '2026-11-06T00:01:00Z',
  turns: 5,
  outcome: 'won',
  decisions: 10,
  flags: [],
  ...over,
});

describe('stopReason', () => {
  it('stops the run on a 503: the server will refuse every later start the same way', () => {
    const refused = result({ matchId: 'unstarted', outcome: 'refused', refused: { status: 503, error: 'the server is already running 50 matches' } });
    expect(stopReason(refused)).toMatch(/HTTP 503: the server is already running 50 matches/);
  });

  it('plays on past a played match, and past a refusal about this deck (400)', () => {
    expect(stopReason(result({}))).toBeNull();
    expect(stopReason(result({ outcome: 'crashed', refused: { status: 400, error: 'seat 1: not legal' } }))).toBeNull();
  });

  it("prints the server rows under no-finish, click-refused and server-unclassified flags, and no other flag's context", () => {
    const flag = (kind: 'no-finish' | 'click-refused' | 'stuck', context: string[]) => ({ kind, matchId: 'm1', seed: 1, deck: { seat0: 'A', seat1: 'B' }, seat: 0, turn: 61, phase: 'CLEANUP', detail: 'd', context, at: '' });
    const report = buildReport(1, ['a'], [result({ flags: [flag('no-finish', ['{"evt":"ask"}']), flag('click-refused', ['{"evt":"c2s-refused"}']), flag('stuck', ['frame'])] })], '', null);
    const text = summaryText(report);
    expect(text).toContain('      {"evt":"ask"}');
    expect(text).toContain('      {"evt":"c2s-refused"}');
    expect(text).not.toContain('      frame');
  });

  it('says it stopped, first, in the summary', () => {
    const report = buildReport(1, ['a'], [result({})], '2026-11-06T00:00:00Z', 'the server refused to start a match');
    expect(report.stopped).toBe('the server refused to start a match');
    expect(summaryText(report).split('\n')[1]).toBe('STOPPED EARLY: the server refused to start a match');
  });
});

/**
 * A nightly's report, trimmed to its shapes: two matches on one JVM ended by the server's notice at the same
 * instant, the start that JVM's exit refused, and a refused click in a match played out. Ids, deck names and
 * paths are placeholders.
 */
describe('a night with a JVM that exited', () => {
  const NOTICE = 'Forge stopped, and this match cannot continue: the JVM exited (code 3, signal null).';
  const REFUSED = 'the JVM exited (code 3, signal null); see /work/play-work/stack-x/h-000000000001/bridge.stderr.txt';
  const flag = (kind: Flag['kind'], matchId: string, detail: string): Flag => ({ kind, matchId, seed: 1, deck: { seat0: 'deck 0', seat1: 'deck 1' }, seat: 0, turn: null, phase: null, detail, context: [], at: '' });
  const matches = [
    result({ matchId: 'm-a', seed: 2548798574, turns: 58, outcome: 'crashed', serverEnded: { reason: NOTICE, afterGameOver: false }, decisions: 1147 }),
    result({ matchId: 'm-b', seed: 915196326, turns: 7, outcome: 'crashed', serverEnded: { reason: NOTICE, afterGameOver: false }, decisions: 37 }),
    result({ matchId: 'unstarted', seed: 2849010714, turns: null, outcome: 'crashed', refused: { status: 500, error: REFUSED }, decisions: 0, flags: [flag('no-finish', 'unstarted', `POST /api/play/matches refused: ${REFUSED} (HTTP 500)`)] }),
    result({ matchId: 'm-c', seed: 1829669661, turns: 14, outcome: 'lost', decisions: 73, flags: [flag('click-refused', 'm-c', 'the server (or this client) refused 1 answer(s) since the last tick')] }),
  ];

  it('flags what it flagged, and no crash the server ended', () => {
    const report = buildReport(1462431410, ['a', 'b', 'c', 'd'], matches, '', null);
    expect(report.summary.byKind).toEqual({ ...emptyByKind(), 'click-refused': 1, 'no-finish': 1 });
    expect(report.flagged.map((f) => f.matchId)).toEqual(['unstarted', 'm-c']);
  });

  it('counts the crashes by reason, the server path cut off', () => {
    const lines = summaryText(buildReport(1462431410, ['a', 'b', 'c', 'd'], matches, '', null)).split('\n');
    const at = lines.indexOf('crashed: 3');
    expect(lines.slice(at, at + 3)).toEqual(['crashed: 3', `  2x ${NOTICE}`, '  1x start refused: the JVM exited (code 3, signal null)']);
    expect(lines.at(-1)).toBe('outcomes: crashed=3, lost=1');
  });

  it('carries each exited JVM once, and each crash names the JVM it was on', () => {
    const jvm = { hostId: 'h-000000000001', code: 3, signal: null, at: '2026-01-01T00:00:00.000Z', stderr: ['java.lang.OutOfMemoryError: Java heap space'] };
    const report = buildReport(1, [], matches.map((m) => (m.outcome === 'crashed' ? { ...m, exitedJvm: jvm } : m)), '', null);
    expect(report.exitedJvms).toEqual([jvm]);
    expect(report.matches.map((m) => [m.jvm, m.exitedJvm])).toEqual([...Array(3).fill(['h-000000000001', undefined]), [undefined, undefined]]);
  });
});

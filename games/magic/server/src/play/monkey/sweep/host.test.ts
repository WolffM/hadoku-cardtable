/*
 * The host's share of a sweep flag, on the shapes of the three red nightlies behind #120: a
 * 150 s wall spent on a claw whose CPU or memory was starved (claw-9 11-30 and 12-01 at cpu
 * PSI 32–65 %, claw-8 12-01 at memory PSI 82–87 %), against the green 11-29 sweep (claw-10, cpu
 * 1–10 %).
 */
import { describe, expect, it } from 'vitest';

import type { Flag } from '../report.ts';

import { hostExplains, pressureMark, pressureSince, psiTotalUs, starved, type HostPressure } from './host.ts';
import type { CardResult } from './run-cards.ts';

const CPU = 'some avg10=2.63 avg60=5.88 avg300=11.19 total=5301592681\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n';
const MEMORY = 'some avg10=0.04 avg60=0.40 avg300=1.00 total=258940997\nfull avg10=0.03 avg60=0.26 avg300=0.62 total=221020186\n';

function flag(kind: Flag['kind']): Flag {
  return { kind, matchId: 'm-2bb33b0a8d7b', seed: 1170498622, deck: { seat0: 'Hugs, Grisly Guardian (accept)', seat1: 'Forge AI' }, seat: 0, turn: 4, phase: 'DRAW', detail: '', context: [], at: '' };
}

function result(over: Partial<CardResult>): CardResult {
  return { card: 'Hugs, Grisly Guardian', rarity: 'M', variant: 'accept', matchId: 'm-2bb33b0a8d7b', with: [], seed: 1170498622, cast: 'resolved', endedIn: 'battlefield', board: null, asks: [], uses: 0, attacked: false, server: [], turns: 4, decisions: 10, ended: 'timed-out', ms: 150_196, flags: [flag('no-finish')], host: null, ...over };
}

const STARVED_CPU: HostPressure = { cpuSome: 55, memorySome: 0 };
const STARVED_MEMORY: HostPressure = { cpuSome: 8, memorySome: 85 };
const CALM: HostPressure = { cpuSome: 6, memorySome: 0 };

describe('psiTotalUs', () => {
  it("reads the `some` line's total, in microseconds", () => {
    expect(psiTotalUs(CPU)).toBe(5_301_592_681);
    expect(psiTotalUs(MEMORY)).toBe(258_940_997);
  });

  it('is null for a file that is not PSI', () => {
    expect(psiTotalUs('')).toBeNull();
    expect(psiTotalUs('full avg10=0.00 avg60=0.00 avg300=0.00 total=0\n')).toBeNull();
  });
});

describe('pressureSince', () => {
  it('is the share of the wall each resource kept a task waiting', () => {
    const start = { at: 1_000, cpuUs: 5_000_000, memoryUs: 1_000_000 };
    // 150 s of wall, 82.5 s of it with a task waiting on a CPU, 1.5 s on memory.
    const end = { at: 151_000, cpuUs: 87_500_000, memoryUs: 2_500_000 };
    expect(pressureSince(start, end)).toEqual({ cpuSome: 55, memorySome: 1 });
  });

  it('is null when either end could not be read, or no wall passed', () => {
    const mark = { at: 1_000, cpuUs: 0, memoryUs: 0 };
    expect(pressureSince(null, mark)).toBeNull();
    expect(pressureSince(mark, null)).toBeNull();
    expect(pressureSince(mark, mark)).toBeNull();
  });
});

describe('pressureMark', () => {
  it('reads both files', () => {
    const files: Record<string, string> = { '/proc/pressure/cpu': CPU, '/proc/pressure/memory': MEMORY };
    expect(pressureMark((path) => files[path]!, () => 7)).toEqual({ at: 7, cpuUs: 5_301_592_681, memoryUs: 258_940_997 });
  });

  it('is null on a kernel without PSI', () => {
    const missing = (): string => {
      throw new Error('ENOENT');
    };
    expect(pressureMark(missing)).toBeNull();
  });
});

describe('starved', () => {
  it("is the red nightlies' hosts, not the green one's", () => {
    expect(starved(STARVED_CPU)).toBe(true);
    expect(starved(STARVED_MEMORY)).toBe(true);
    expect(starved(CALM)).toBe(false);
  });

  it('is false when the host was not measured', () => {
    expect(starved(null)).toBe(false);
  });
});

describe('hostExplains', () => {
  it('a match that ran out of its wall on a starved host', () => {
    expect(hostExplains(result({ host: STARVED_CPU }))).toBe(true);
    expect(hostExplains(result({ host: STARVED_MEMORY }))).toBe(true);
    expect(hostExplains(result({ ended: 'done', flags: [flag('stuck')], host: STARVED_CPU }))).toBe(true);
  });

  it('not the same wall on a calm or unmeasured host: that is the card', () => {
    expect(hostExplains(result({ host: CALM }))).toBe(false);
    expect(hostExplains(result({ host: null }))).toBe(false);
  });

  it('not a crash, which no wall clock explains', () => {
    expect(hostExplains(result({ ended: 'crashed', host: STARVED_CPU }))).toBe(false);
  });

  it('not a match the server ended, however starved the host: it is a crash, with no flag of its own', () => {
    const serverEnded = { reason: 'Forge stopped, and this match cannot continue: the JVM exited (code 3, signal null).', afterGameOver: false };
    expect(hostExplains(result({ ended: 'crashed', serverEnded, flags: [flag('stuck')], host: STARVED_CPU }))).toBe(false);
  });

  it('not a match that also flagged something a clock cannot cause', () => {
    expect(hostExplains(result({ flags: [flag('no-finish'), flag('click-refused')], host: STARVED_CPU }))).toBe(false);
    expect(hostExplains(result({ ended: 'done', flags: [flag('loop')], host: STARVED_CPU }))).toBe(false);
  });

  it('not a play with nothing to explain', () => {
    expect(hostExplains(result({ ended: 'done', flags: [], host: STARVED_CPU }))).toBe(false);
  });
});

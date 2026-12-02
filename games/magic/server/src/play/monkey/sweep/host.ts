/*
 * How starved the host was while one swept match ran, and when that, not the card, explains the
 * match's flag.
 *
 * A sweep match has a 150 s wall (`cli.ts`'s `--timeout-ms`) and the monkey's `stuck` a 20 s one,
 * both on the clock. On a claw whose CPU or memory is starved, the same card's same two turns take
 * far longer. Three red nightlies (#120) were that: twelve different cards `no-finish`, none twice.
 * Fleet-manager's perf samples put them at cpu PSI 32–65 % (claw-9, 11-30 and 12-01) and memory PSI
 * 82–87 % (claw-8, 12-01, where the whole process went 27.6 minutes without a tick). The green 11-29
 * sweep ran at cpu 1–10 %. So a match measures the host's pressure stall over its own wall, from
 * the kernel's PSI totals, and `cli.ts` plays such a flag again alone before it counts.
 */
import { readFileSync } from 'node:fs';

import type { CardResult } from './run-cards.ts';

/** The share of a match's wall, in percent, during which some task on the host waited for a CPU, or for memory. */
export interface HostPressure {
  cpuSome: number;
  memorySome: number;
}

/** One reading of the kernel's cumulative stall totals. */
export interface PressureMark {
  at: number;
  cpuUs: number;
  memoryUs: number;
}

/**
 * Starved, per resource. The red nightlies' hosts read 32 % CPU and 82 % memory at their least;
 * the green one's read 10 % CPU at most and no memory stall. A host past either line is one whose
 * clock a card's own play cannot be measured on.
 */
const STARVED: HostPressure = { cpuSome: 25, memorySome: 10 };

/** The kinds a wall clock measures. Every other flag is what the server or Forge did, on any host. */
const WALL_CLOCK = new Set<string>(['no-finish', 'stuck']);

/** The `total=` of a PSI file's `some` line, in microseconds. */
export function psiTotalUs(text: string): number | null {
  const m = /^some .*\btotal=(\d+)/m.exec(text);
  return m === null ? null : Number(m[1]);
}

/** The host's stall totals now. Null where the kernel keeps none (no `/proc/pressure`). */
export function pressureMark(read: (path: string) => string = (path) => readFileSync(path, 'utf8'), now: () => number = Date.now): PressureMark | null {
  let cpuUs: number | null;
  let memoryUs: number | null;
  try {
    cpuUs = psiTotalUs(read('/proc/pressure/cpu'));
    memoryUs = psiTotalUs(read('/proc/pressure/memory'));
  } catch {
    // No PSI on this kernel: the match is unmeasured, and an unmeasured host explains nothing.
    return null;
  }
  return cpuUs === null || memoryUs === null ? null : { at: now(), cpuUs, memoryUs };
}

/** The stall share between two marks, rounded to a percent. */
export function pressureSince(start: PressureMark | null, end: PressureMark | null): HostPressure | null {
  if (start === null || end === null) return null;
  const wallUs = (end.at - start.at) * 1000;
  if (wallUs <= 0) return null;
  const share = (us: number): number => Math.round((us / wallUs) * 100);
  return { cpuSome: share(end.cpuUs - start.cpuUs), memorySome: share(end.memoryUs - start.memoryUs) };
}

export function starved(host: HostPressure | null): boolean {
  return host !== null && (host.cpuSome >= STARVED.cpuSome || host.memorySome >= STARVED.memorySome);
}

/**
 * A flagged play the host can account for: every flag is one a wall clock measures, the match ran
 * out of its wall rather than crashing, and the host was starved while it ran. `cli.ts` plays it
 * again alone; it fails the run only if it flags there too.
 */
export function hostExplains(r: CardResult): boolean {
  return r.flags.length > 0 && r.ended !== 'crashed' && r.flags.every((f) => WALL_CLOCK.has(f.kind)) && starved(r.host);
}

export function hostText(host: HostPressure | null): string {
  return host === null ? 'host pressure unmeasured' : `host stalled ${host.cpuSome}% on CPU, ${host.memorySome}% on memory over the match`;
}

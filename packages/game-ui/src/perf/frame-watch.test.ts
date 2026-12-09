// @vitest-environment jsdom
/*
 * `frame-watch.ts`: the frame rate in the match's log. A fake `requestAnimationFrame` and clock drive
 * it frame by frame; a fake document says whether the tab is visible; a stub `PerformanceObserver`
 * hands it Chrome's long animation frames.
 */
import { describe, expect, it } from 'vitest';
import { clientEventSchema } from '@hadoku/platform-wire/telemetry';

import {
  MAX_REPORTS,
  QUIET_MS,
  RECOVER_MS,
  REPORT_EVERY_MS,
  SUMMARY_EVERY_MS,
  SUMMARY_EVERY_TURNS,
  animationTop,
  envFacts,
  gpuRenderer,
  loafFields,
  pageActivity,
  phaseField,
  scriptField,
  watchFrames,
  type FrameWatchHost,
  type LongFrame,
  type ObserverClass,
} from './frame-watch.ts';

/** The schema a game's perf event is checked against: every report fits the telemetry's limits. */
const PerfEventSchema = clientEventSchema(['perf']);

type Data = Record<string, string | number | boolean>;

/** A tab: its clock, its rAF queue, its visibility, and every report the watch sent. */
function tab(options: { hidden?: boolean; types?: readonly string[] } = {}) {
  let clock = 1_000;
  let pending: ((t: number) => void) | null = null;
  let nextHandle = 1;
  let visibility: DocumentVisibilityState = options.hidden === true ? 'hidden' : 'visible';
  const listeners = new Set<() => void>();
  const pageHide = new Set<() => void>();
  const sent: Data[] = [];
  let reads = 0;
  let pageReads = 0;
  let wake: (() => void) | null = null;
  let timers: { at: number; cb: () => void; handle: number }[] = [];
  const observers: { callback: (list: { getEntries(): readonly unknown[] }) => void; type: string; disconnected: boolean }[] = [];
  const Observer = class {
    static supportedEntryTypes = options.types ?? [];
    readonly record: (typeof observers)[number];
    constructor(callback: (list: { getEntries(): readonly unknown[] }) => void) {
      this.record = { callback, type: '', disconnected: false };
      observers.push(this.record);
    }
    observe(o: { type: string }): void {
      this.record.type = o.type;
    }
    disconnect(): void {
      this.record.disconnected = true;
    }
  } as unknown as ObserverClass;
  const host: FrameWatchHost = {
    report: (data) => {
      expect(PerfEventSchema.safeParse({ matchId: 'm', kind: 'perf', data }).success, JSON.stringify(data)).toBe(true);
      sent.push(data);
    },
    board: () => {
      reads += 1;
      return { phase: 'COMBAT_DECLARE_ATTACKERS', turn: 5, whose: 'yours', mine: 10, theirs: 6, hand: 3, stack: 0, paceQueue: 2, beats: 1, ui: '0.0.0' };
    },
    page: () => {
      pageReads += 1;
      return { anims: 12, animTop: 'board-ram×10,t:left×2', dom: 4000 };
    },
    raf: (cb) => {
      pending = cb;
      return nextHandle++;
    },
    caf: () => {
      pending = null;
    },
    now: () => clock,
    doc: {
      get visibilityState() {
        return visibility;
      },
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    } as unknown as FrameWatchHost['doc'],
    win: {
      innerWidth: 2080,
      innerHeight: 1324,
      addEventListener: (_: string, l: () => void) => pageHide.add(l),
      removeEventListener: (_: string, l: () => void) => pageHide.delete(l),
    } as unknown as FrameWatchHost['win'],
    observer: Observer,
    wakeOn: (w) => {
      wake = w;
      return () => {
        wake = null;
      };
    },
    timer: {
      set: (cb, ms) => {
        timers.push({ at: clock + ms, cb, handle: nextHandle });
        return nextHandle++;
      },
      clear: (h) => {
        timers = timers.filter((x) => x.handle !== h);
      },
    },
  };
  /** Runs every timer due by now, in order: the main thread free again. */
  const runTimers = (): void => {
    for (;;) {
      const due = timers.filter((x) => x.at <= clock).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) return;
      timers = timers.filter((x) => x !== due);
      due.cb();
    }
  };
  return {
    host,
    sent,
    observers,
    get scheduled() {
      return pending !== null;
    },
    /** One frame of the page drawing something, `gap` ms after the last. */
    frame(gap: number): void {
      clock += gap;
      wake?.();
      const run = pending;
      pending = null;
      run?.(clock);
    },
    /** A frame in which nothing new was drawn: only the watch asked for it. */
    idleFrame(gap: number): void {
      clock += gap;
      const run = pending;
      pending = null;
      run?.(clock);
    },
    /** `ms` pass with nothing new drawn: a frame every 16 ms while the watch asks for one, the timers on time. */
    idle(ms: number): void {
      const end = clock + ms;
      while (clock < end) {
        const next = Math.min(end, pending === null ? Infinity : clock + 16, ...timers.map((x) => x.at));
        clock = next;
        if (pending !== null && next === clock) {
          const run = pending;
          pending = null;
          run(clock);
        }
        runTimers();
      }
    },
    /** The main thread held for `ms`: nothing runs, then the timers that came due run, late. */
    hold(ms: number): void {
      clock += ms;
      runTimers();
    },
    /** The page draws something new, with no frame yet. */
    change(): void {
      wake?.();
    },
    get timers() {
      return timers.length;
    },
    get waking() {
      return wake !== null;
    },
    frames(count: number, gap: number): void {
      for (let i = 0; i < count; i += 1) this.frame(gap);
    },
    hidePage(): void {
      for (const l of pageHide) l();
    },
    get pageHideListeners() {
      return pageHide.size;
    },
    setVisibility(v: DocumentVisibilityState): void {
      visibility = v;
      for (const l of listeners) l();
    },
    get reads() {
      return reads;
    },
    get pageReads() {
      return pageReads;
    },
    get clock() {
      return clock;
    },
    of(what: string): Data[] {
      return sent.filter((d) => d.what === what);
    },
  };
}

describe('watchFrames', () => {
  it('reports a run of long frames once, with its numbers and what the board was doing', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(120, 16); // two smooth seconds, the first frame only starting the clock
    t.frames(10, 80); // 800 ms at 12.5 fps
    t.frames(2, 16);
    t.frame(150);
    t.frames(80, 16); // recovered
    expect(t.of('stretch')).toHaveLength(1);
    const [stretch] = t.of('stretch');
    expect(stretch).toMatchObject({ n: 1, frames: 13, worstMs: 150, over50: 11, over100: 1, freeze: false, suppressed: 0, attribution: 'none', longs: 0, why: 'recovered', window: '2080x1324' });
    // From the first slow gap's start to the last one's end: 10×80 + 2×16 + 150.
    expect(stretch!.ms).toBe(982);
    expect(stretch!.fps).toBe(13.2);
    // Read as it opened and at its worst frame, its last.
    expect(t.reads).toBe(2);
    expect(t.of('board')).toEqual([{ what: 'board', n: 1, atMs: 982, phase: 'COMBAT_DECLARE_ATTACKERS', turn: 5, whose: 'yours', mine: 10, theirs: 6, hand: 3, stack: 0, paceQueue: 2, beats: 1, ui: '0.0.0', anims: 12, animTop: 'board-ram×10,t:left×2', dom: 4000 }]);
    expect(t.of('loaf'), 'no attribution offered').toEqual([]);
    watch.dispose();
  });

  it('reads the board as a stretch opens and at each new worst frame in it, never on a smooth frame', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(500, 16);
    expect(t.reads).toBe(0);
    t.frame(300); // opens
    t.frames(3, 80); // slower than nothing so far: no new worst
    t.frame(350); // a new worst
    t.frames(5, 60);
    t.frames(200, 16);
    expect(t.reads).toBe(2);
    expect(t.of('board')[0]).toMatchObject({ atMs: 300 + 3 * 80 + 350 });
    watch.dispose();
  });

  it('reads the page’s own facts — every running animation, the DOM’s size — at most once a second in a stretch: the monitor must not add the lag it reports', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(500, 16);
    t.frame(300); // opens: board and page
    t.frame(320); // a new worst, inside the second: the board only
    t.frame(340); // and again
    expect([t.reads, t.pageReads]).toEqual([3, 1]);
    t.frame(400); // a second on: the page again
    expect([t.reads, t.pageReads]).toEqual([4, 2]);
    t.frames(200, 16);
    expect(t.of('board')[0]).toMatchObject({ anims: 12, dom: 4000 });
    watch.dispose();
  });

  it('opens on a single freeze, and ends the stretch only once the frames have recovered for a while', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(30, 16);
    t.frame(400);
    t.frames(Math.floor((RECOVER_MS - 50) / 16), 16);
    expect(t.of('stretch'), 'not recovered yet').toEqual([]);
    t.frame(60); // a slow gap inside the stretch keeps it open
    t.frames(Math.ceil(RECOVER_MS / 16) + 1, 16);
    expect(t.of('stretch')).toHaveLength(1);
    expect(t.of('stretch')[0]).toMatchObject({ freeze: true, worstMs: 400, over50: 2, over100: 1 });
    watch.dispose();
  });

  it('reports motion that drops to 30 fps: a 33 ms frame never reached the old 50 ms tier', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(60, 16);
    t.frames(30, 33); // the operator's combat, 2026-10-22: a second at 30 fps
    t.frames(80, 16);
    expect(t.of('stretch')).toHaveLength(1);
    expect(t.of('stretch')[0]).toMatchObject({ worstMs: 33, over50: 0, over100: 0, freeze: false });
    watch.dispose();
  });

  it('ignores two slow frames in a second: a hiccup, not a bad moment', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(10, 16);
    t.frame(90);
    t.frames(20, 16);
    t.frame(90);
    t.frames(60, 16);
    t.frame(90); // over a second after the first
    t.frames(100, 16);
    expect(t.of('stretch')).toEqual([]);
    watch.dispose();
  });

  it('reports nothing while the tab is hidden, and drops the first frame after it is visible again', () => {
    const t = tab({ hidden: true });
    const watch = watchFrames(t.host);
    expect(t.scheduled, 'a hidden tab runs no loop').toBe(false);
    t.setVisibility('visible');
    t.frames(30, 16);
    t.setVisibility('hidden');
    expect(t.scheduled).toBe(false);
    t.setVisibility('visible');
    t.frame(5_000); // the first frame back: the whole hidden time, not a freeze
    t.frames(100, 16);
    expect(t.of('stretch')).toEqual([]);
    watch.dispose();
    expect(t.of('summary')[0]).toMatchObject({ frames: 29 + 100, worstMs: 16 });
  });

  it('closes a stretch the tab hides in, as hidden', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(10, 16);
    t.frames(5, 120);
    t.setVisibility('hidden');
    expect(t.of('stretch')).toHaveLength(1);
    expect(t.of('stretch')[0]).toMatchObject({ why: 'hidden', frames: 5, over100: 5 });
    watch.dispose();
  });

  it('sends at most one stretch report per interval, and counts the ones it held back in the next', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    const stutter = (): void => {
      t.frames(4, 70);
      t.frames(Math.ceil(RECOVER_MS / 16) + 1, 16);
    };
    t.frames(5, 16);
    stutter();
    stutter(); // ~1.3 s after the first: held back
    stutter();
    expect(t.of('stretch')).toHaveLength(1);
    t.frames(Math.ceil(REPORT_EVERY_MS / 16), 16);
    stutter();
    expect(t.of('stretch')).toHaveLength(2);
    expect(t.of('stretch')[1]).toMatchObject({ n: 4, suppressed: 2 });
    expect(t.of('board').map((b) => b.n)).toEqual([1, 4]);
    watch.dispose();
    expect(t.of('summary')[0]).toMatchObject({ why: 'end', stretches: 4, reports: 2, suppressed: 2 });
  });

  it('stops reporting at the per-match cap', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    watch.noteTurn(1); // a match: its summaries go by turns, so the whole match is one summary here
    t.frames(5, 16);
    for (let i = 0; i < MAX_REPORTS + 5; i += 1) {
      t.frame(300);
      t.frames(Math.ceil(REPORT_EVERY_MS / 16) + 1, 16);
    }
    expect(t.of('stretch')).toHaveLength(MAX_REPORTS);
    watch.dispose();
    expect(t.of('summary')[0]).toMatchObject({ stretches: MAX_REPORTS + 5, reports: MAX_REPORTS, suppressed: 5 });
  });

  it('attaches the stretch’s longest animation frames, largest first, where Chrome offers them', () => {
    const t = tab({ types: ['long-animation-frame', 'longtask'] });
    const watch = watchFrames(t.host);
    expect(t.observers.map((o) => o.type)).toEqual(['long-animation-frame']);
    t.frames(10, 16);
    const from = t.clock;
    t.frames(6, 90);
    const entry = (startTime: number, duration: number, script: number): LongFrame => ({
      startTime,
      duration,
      renderStart: startTime + script,
      styleAndLayoutStart: startTime + script + 5,
      blockingDuration: duration - 50,
      scripts: [
        { invoker: 'TimerHandler:setTimeout', sourceFunctionName: 'tick', sourceURL: 'https://hadoku.me/cardtable/assets/index-abc123.js?v=1', sourceCharPosition: 4321, duration: script - 10, forcedStyleAndLayoutDuration: 12 },
        { invoker: 'https://hadoku.me/cardtable/assets/index-abc123.js', sourceFunctionName: '', sourceURL: '', sourceCharPosition: -1, duration: 10, forcedStyleAndLayoutDuration: 0 },
      ],
    });
    // One from before the stretch, four inside it.
    t.observers[0]!.callback({ getEntries: () => [entry(from - 500, 70, 30), entry(from, 90, 60), entry(from + 90, 88, 40), entry(from + 180, 120, 70), entry(from + 270, 60, 20)] });
    t.frames(Math.ceil(RECOVER_MS / 16) + 1, 16);
    expect(t.of('stretch')[0]).toMatchObject({ attribution: 'loaf', longs: 4, longMaxMs: 120 });
    const loafs = t.of('loaf');
    expect(loafs.map((l) => [l.rank, l.ms])).toEqual([
      [1, 120],
      [2, 90],
      [3, 88],
    ]);
    expect(loafs[0]).toEqual({
      what: 'loaf',
      n: 1,
      rank: 1,
      atMs: 180,
      ms: 120,
      blockMs: 70,
      workMs: 70,
      renderMs: 5,
      layoutMs: 45,
      scripts: 2,
      forcedMs: 12,
      s1: 'TimerHandler:setTimeout|tick|index-abc123.js:4321|60|f12',
      s2: 'index-abc123.js|||10|f0',
    });
    watch.dispose();
    expect(t.observers[0]!.disconnected).toBe(true);
  });

  it('counts long tasks where only those are offered, and attaches no frames', () => {
    const t = tab({ types: ['longtask'] });
    const watch = watchFrames(t.host);
    expect(t.observers.map((o) => o.type)).toEqual(['longtask']);
    t.frames(10, 16);
    const from = t.clock;
    t.frame(250);
    t.observers[0]!.callback({ getEntries: () => [{ startTime: from + 10, duration: 230 }] });
    t.frames(Math.ceil(RECOVER_MS / 16) + 1, 16);
    expect(t.of('stretch')[0]).toMatchObject({ attribution: 'longtask', longs: 1, longMaxMs: 230 });
    expect(t.of('loaf')).toEqual([]);
    watch.dispose();
  });

  it('summarises every frame every few turns and at the end', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    watch.noteTurn(1);
    t.frames(1, 16);
    t.frames(98, 16);
    t.frame(40);
    watch.noteTurn(2);
    expect(t.of('summary')).toEqual([]);
    watch.noteTurn(1 + SUMMARY_EVERY_TURNS);
    expect(t.of('summary')).toHaveLength(1);
    expect(t.of('summary')[0]).toMatchObject({ why: 'turns', fromTurn: 1, turn: 1 + SUMMARY_EVERY_TURNS, frames: 99, p50: 17, p95: 17, p99: 41, worstMs: 40, stretches: 0 });
    t.frames(10, 33);
    watch.dispose();
    expect(t.of('summary')[1]).toMatchObject({ why: 'end', fromTurn: 1 + SUMMARY_EVERY_TURNS, frames: 10, p50: 34, worstMs: 33 });
    expect(t.scheduled, 'disposed: the loop stops').toBe(false);
  });

  it('summarises a page with no turns every few minutes of watched time: one tab left open is never one summary of the whole day', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames((4 * SUMMARY_EVERY_MS) / 16, 16); // a front page drawn for 20 minutes, no turn ever noted
    watch.dispose();
    const summaries = t.of('summary');
    expect(summaries.length, 'a summary every five minutes of watched time, not one at close').toBeGreaterThanOrEqual(4);
    for (const s of summaries) expect(s.watchedMs).toBeLessThanOrEqual(SUMMARY_EVERY_MS + 16);
    expect(summaries[0]).toMatchObject({ why: 'time', fromTurn: -1, turn: -1 });
  });

  it('keeps a match’s summaries by its turns, however long a turn is watched', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    watch.noteTurn(1);
    t.frames((4 * SUMMARY_EVERY_MS) / 16, 16);
    watch.dispose();
    expect(t.of('summary')).toEqual([expect.objectContaining({ why: 'end', fromTurn: 1, frames: (4 * SUMMARY_EVERY_MS) / 16 - 1 })]); // the first frame has no gap of its own
  });

  it('sends the machine and the browser once, beside the first summary — never again, even across several', () => {
    const t = tab();
    const watch = watchFrames({ ...t.host, env: () => ({ dpr: 2, cores: 8, gpu: 'Apple M-Series GPU', scale: 1.1 }) });
    watch.noteTurn(1);
    t.frames(60, 16); // the display's own rate, read from these calm frames: a steady 16 ms gap buckets to p50 17 (the bucket's own upper edge) → 1000/17 ≈ 58.8 → 59 Hz
    watch.noteTurn(1 + SUMMARY_EVERY_TURNS);
    expect(t.of('env')).toEqual([{ what: 'env', hz: 59, dpr: 2, cores: 8, gpu: 'Apple M-Series GPU', scale: 1.1 }]);
    watch.noteTurn(1 + 2 * SUMMARY_EVERY_TURNS);
    watch.dispose();
    expect(t.of('env'), 'once a match, not once a summary').toHaveLength(1);
  });

  it('splits every summary’s frames by the phase they were drawn in — combat against a main phase, bad or not', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    watch.noteTurn(1);
    watch.notePhase('MAIN1');
    t.frames(61, 16);
    watch.notePhase('COMBAT_DAMAGE');
    t.frames(10, 40);
    t.frame(120);
    watch.notePhase('MAIN1');
    t.frames(10, 16);
    watch.dispose();
    const [phases] = t.of('phases');
    // MAIN1's first frame only starts the clock: 60 + 10 frames of 16 ms.
    expect(phases).toEqual({ what: 'phases', MAIN1: phaseField({ frames: 70, ms: 1120, drops: 0, slow: 0, worst: 16 }), COMBAT_DAMAGE: phaseField({ frames: 11, ms: 520, drops: 11, slow: 1, worst: 120 }) });
    expect(phases!.COMBAT_DAMAGE).toBe('f11 21fps d11 s1 w120');
  });

  it('says where a stretch’s time went in any browser: our own work by label, and how much of the stretch it was', () => {
    const spent = new Map<string, number>([['forge', 5]]);
    const t = tab();
    const watch = watchFrames({ ...t.host, work: () => spent });
    t.frames(60, 16);
    t.frames(4, 80);
    spent.set('forge', 45).set('effects', 120);
    t.frames(4, 80);
    t.frames(80, 16);
    const [stretch] = t.of('stretch');
    // What each label spent while the stretch was open, the work before it left out.
    expect(t.of('work')).toEqual([{ what: 'work', n: 1, ms: stretch!.ms, ours: 160, oursPct: Math.round((160 * 100) / (stretch!.ms as number)), forge: 40, effects: 120 }]);
    watch.dispose();
  });

  it('names no work of its own where the game brings no meter: the whole stretch was the browser’s', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(60, 16);
    t.frames(8, 80);
    t.frames(80, 16);
    const [stretch] = t.of('stretch');
    expect(t.of('work')).toEqual([{ what: 'work', n: 1, ms: stretch!.ms, ours: 0, oursPct: 0 }]);
    watch.dispose();
  });

  it('asks for no frame once the page has drawn nothing new for a while, and asks again at the next change', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(60, 16);
    t.idleFrame(16);
    expect(t.scheduled, 'still inside the quiet time').toBe(true);
    let quiet = 1;
    for (; quiet < 2 * QUIET_MS && t.scheduled; quiet += 1) t.idleFrame(16);
    expect(quiet * 16, 'asleep once the quiet time is up').toBeGreaterThanOrEqual(QUIET_MS);
    expect(t.scheduled, 'every running animation is sampled on each frame the page is made to draw').toBe(false);
    expect(t.timers, 'the heartbeat stands in').toBe(1);
    t.idle(30_000);
    expect(t.scheduled).toBe(false);
    t.change();
    expect(t.scheduled, 'woken by the change').toBe(true);
    expect(t.timers).toBe(0);
    t.frames(120, 16);
    watch.noteGameOver();
    // The first frame starts the clock; the one after the change is timed from it.
    expect(t.of('summary')[0], 'a summary counts the frames drawn, not the quiet').toMatchObject({ frames: 59 + quiet + 120, worstMs: 16 });
    watch.dispose();
  });

  it('times a freeze while it sleeps: a heartbeat that ran late is a frame from when it was due', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(30, 16);
    t.idle(QUIET_MS + 100);
    expect(t.scheduled).toBe(false);
    t.idle(1_000);
    t.hold(600);
    expect(t.scheduled, 'the late heartbeat wakes the loop').toBe(true);
    t.frame(16);
    t.frames(Math.ceil(RECOVER_MS / 16) + 1, 16);
    expect(t.of('stretch')).toHaveLength(1);
    expect(t.of('stretch')[0], 'from the heartbeat due inside the hold to the frame after it').toMatchObject({ freeze: true });
    expect(t.of('stretch')[0]!.worstMs).toBeGreaterThan(500);
    watch.dispose();
  });

  it('times a change made in a hold from when the heartbeat was due, not from the change', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(30, 16);
    t.idle(QUIET_MS + 500);
    t.hold(450);
    expect(t.of('stretch')).toEqual([]);
    expect(t.scheduled).toBe(true);
    t.frame(20);
    t.frames(Math.ceil(RECOVER_MS / 16) + 1, 16);
    expect(t.of('stretch')[0]!.worstMs, 'the hold, not 20 ms').toBeGreaterThan(400);
    watch.dispose();
  });

  it('keeps asking while a stretch is open, however quiet the page', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(30, 16);
    t.frame(400);
    for (let i = 0; i < 3 * QUIET_MS / 80 && t.scheduled; i += 1) t.idleFrame(i % 4 === 0 ? 80 : 16);
    expect(t.scheduled).toBe(true);
    watch.dispose();
  });

  it('lets go of the heartbeat and what wakes it when it stops', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(10, 16);
    t.idle(QUIET_MS + 100);
    expect([t.timers, t.waking]).toEqual([1, true]);
    watch.dispose();
    expect([t.timers, t.waking, t.scheduled]).toEqual([0, false, false]);
  });

  it('wakes on the page’s own activity: input, a DOM change, an animation starting', () => {
    const calls: string[] = [];
    const stop = pageActivity(() => calls.push('wake'));
    document.body.append(document.createElement('div'));
    return Promise.resolve().then(() => {
      expect(calls.length, 'a DOM change').toBeGreaterThan(0);
      const before = calls.length;
      window.dispatchEvent(new Event('pointermove'));
      window.dispatchEvent(new Event('animationstart'));
      expect(calls.length).toBe(before + 2);
      stop();
      window.dispatchEvent(new Event('pointermove'));
      expect(calls.length).toBe(before + 2);
    });
  });

  it('a node the host calls quiet — a clock ticking — is not the page drawing anything new', async () => {
    const clock = document.createElement('span');
    clock.className = 'clock';
    clock.textContent = '5:00';
    document.body.append(clock);
    await Promise.resolve();
    let wakes = 0;
    const stop = pageActivity(() => (wakes += 1), (node) => (node instanceof Element ? node : node.parentElement)?.closest('.clock') != null);
    for (let s = 59; s > 49; s -= 1) {
      clock.textContent = `4:${String(s)}`;
      clock.toggleAttribute('data-low', s < 52);
      await Promise.resolve();
    }
    expect(wakes, 'wakes from ten ticks of the clock').toBe(0);
    document.body.append(document.createElement('div'));
    await Promise.resolve();
    expect(wakes, 'anything else still wakes it').toBe(1);
    stop();
    clock.remove();
  });

  it('hands the host’s quiet nodes to what wakes it: a clock ticking never starts a sleeping loop, anything else does', async () => {
    const clock = document.createElement('span');
    clock.className = 'clock';
    document.body.append(clock);
    await Promise.resolve();
    const t = tab();
    const watch = watchFrames({ ...t.host, wakeOn: undefined, quiet: (node) => (node instanceof Element ? node : node.parentElement)?.closest('.clock') != null });
    t.frames(10, 16);
    t.idle(QUIET_MS + 100);
    expect(t.scheduled, 'asleep').toBe(false);
    for (let s = 59; s > 49; s -= 1) {
      clock.textContent = `4:${String(s)}`;
      await Promise.resolve();
    }
    expect(t.scheduled, 'ten ticks of the clock').toBe(false);
    document.body.append(document.createElement('div'));
    await Promise.resolve();
    expect(t.scheduled, 'anything else wakes it').toBe(true);
    watch.dispose();
    clock.remove();
  });

  it('summarises as the game ends, and sends what it saw as the tab closes', () => {
    const t = tab();
    const watch = watchFrames(t.host);
    t.frames(51, 16);
    watch.noteGameOver();
    expect(t.of('summary')).toEqual([expect.objectContaining({ why: 'over', frames: 50 })]);
    t.frames(5, 16);
    t.frame(300); // a freeze, still open as the tab goes
    t.hidePage();
    expect(t.of('stretch')).toEqual([expect.objectContaining({ why: 'end', worstMs: 300 })]);
    expect(t.of('summary')[1]).toMatchObject({ why: 'end', frames: 6 });
    watch.dispose();
    expect(t.pageHideListeners).toBe(0);
  });
});

describe('the attribution fields', () => {
  it('fit the telemetry’s text limit however long the names', () => {
    const long = 'x'.repeat(300);
    const field = scriptField({ invoker: long, sourceFunctionName: long, sourceURL: `https://a/${long}.js`, sourceCharPosition: 123456, duration: 1, forcedStyleAndLayoutDuration: 0 });
    expect(field.length).toBeLessThanOrEqual(80);
  });

  it('read a frame with no render phase as all script', () => {
    expect(loafFields({ startTime: 100, duration: 80, renderStart: 0, styleAndLayoutStart: 0, blockingDuration: 30, scripts: [] }, 90)).toEqual({ atMs: 10, ms: 80, blockMs: 30, workMs: 80, renderMs: 0, layoutMs: 0, scripts: 0, forcedMs: 0 });
  });

  it('reads the machine with no throw where the browser offers nothing — jsdom has no WebGL and no `--ui-scale`', () => {
    expect(gpuRenderer()).toBe('');
    const facts = envFacts();
    expect(facts.gpu).toBe('');
    expect(facts.scale, 'no --ui-scale in this document: the default, never NaN').toBe(1);
    expect(typeof facts.dpr).toBe('number');
    expect(typeof facts.cores).toBe('number');
  });

  it('name the running animations by what they move, most first', () => {
    const el = (cls: string) => ({ classList: [cls] });
    const anims = [
      ...Array.from({ length: 3 }, () => ({ playState: 'running', effect: { target: el('board-ram') } })),
      { playState: 'running', transitionProperty: 'left', effect: null },
      { playState: 'running', animationName: 'pulse', effect: null },
      { playState: 'finished', effect: { target: el('effect-hit') } },
    ] as unknown as Animation[];
    expect(animationTop(anims)).toBe('board-ram×3,t:left×1,pulse×1');
  });
});

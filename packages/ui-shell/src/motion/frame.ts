/**
 * Every per-frame loop on one `requestAnimationFrame`: every loop's read, then every loop's write, so N loops
 * cost one layout a frame, not N (a board wipe's eleven trails and stand-ins forced 30–60 ms a frame,
 * 2026-11-01). `step` is the read, given the frame's start time, and returns the write, or null once over. A
 * loop added mid-frame runs next frame; one that throws ends alone, rethrown once the frame is through.
 */
export type FrameStep = (now: number) => (() => void) | null;

const loops = new Set<FrameStep>();
let frame: number | null = null;
/** From a frame's writes until the microtasks they queued (an observer told of them) have run. */
let settling = false;

/** Run `step` every frame, its read with every other loop's reads and its write after them. Returns the stop. */
export function everyFrame(step: FrameStep): () => void {
  loops.add(step);
  frame ??= requestAnimationFrame(run);
  return () => {
    loops.delete(step);
  };
}

/** `write` once, with the next frame's writes. Returns the cancel. */
export function nextFrame(write: () => void): () => void {
  const stop = everyFrame(() => (stop(), write));
  return stop;
}

/** `step` on the next frame after `soon()`, read and write in their phases: one frame owed however often asked; asked during the step, the next. */
export function perFrame(step: FrameStep): { soon: () => void; cancel: () => void } {
  let owed: (() => void) | null = null;
  const cancel = (): void => void (owed?.(), (owed = null));
  return { soon: () => void (owed ??= everyFrame((now) => (cancel(), step(now)))), cancel };
}

/** Resolves once the frame already owed has run, every write in it done; at once when none is owed. Asks for no frame of its own. */
export function frameDrawn(): Promise<void> {
  return frame === null ? Promise.resolve() : new Promise((resolve) => void nextFrame(() => resolve()));
}

/**
 * True while this frame's writes settle: an observer told of them reads now what the next frame would read a
 * frame late. Anywhere else a read that can wait for the next frame's read phase shares its one layout.
 */
export function settlingFrame(): boolean {
  return settling;
}

/** Test-only: forgets every loop and the frame owed, as when a test leaves fake timers with one still due. */
export function resetFrames(): void {
  loops.clear();
  frame = null;
  settling = false;
}

function run(now: number): void {
  frame = null;
  let failed: { error: unknown } | null = null;
  const writes: [FrameStep, () => void][] = [];
  for (const step of [...loops]) {
    try {
      const write = step(now);
      if (write === null) loops.delete(step);
      else writes.push([step, write]);
    } catch (error) {
      loops.delete(step);
      failed ??= { error };
    }
  }
  settling = true;
  for (const [step, write] of writes) {
    try {
      write();
    } catch (error) {
      loops.delete(step);
      failed ??= { error };
    }
  }
  // After every microtask the writes queued, which were queued first.
  queueMicrotask(() => (settling = false));
  if (loops.size > 0) frame ??= requestAnimationFrame(run);
  if (failed !== null) throw failed.error;
}

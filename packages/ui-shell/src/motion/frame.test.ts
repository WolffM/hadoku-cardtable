// @vitest-environment jsdom
/*
 * `everyFrame`: every loop's read before any loop's write, on one requestAnimationFrame — the guard on
 * the cut 3 capture's per-frame forced layouts (eleven trails and stand-ins each reading after the one
 * before it wrote).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { everyFrame, frameDrawn, perFrame, resetFrames, settlingFrame } from './frame.ts';

/** A requestAnimationFrame the test steps by hand: `tick()` runs the frame's callbacks. */
function frames(): { tick: (at?: number) => void; queued: () => number } {
  let queue: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => queue.push(cb));
  return {
    tick: (at = performance.now()) => {
      const run = queue;
      queue = [];
      for (const cb of run) cb(at);
    },
    queued: () => queue.length,
  };
}

afterEach(() => {
  resetFrames();
  vi.unstubAllGlobals();
});

describe('everyFrame', () => {
  it('runs every loop’s read, then every loop’s write, on one frame request', () => {
    const f = frames();
    const log: string[] = [];
    const loop = (name: string) => () => {
      log.push(`read ${name}`);
      return () => log.push(`write ${name}`);
    };
    const stops = ['a', 'b', 'c'].map((n) => everyFrame(loop(n)));
    expect(f.queued(), 'one request for every loop').toBe(1);
    f.tick();
    expect(log).toEqual(['read a', 'read b', 'read c', 'write a', 'write b', 'write c']);
    log.length = 0;
    f.tick();
    expect(log, 'and again the next frame').toEqual(['read a', 'read b', 'read c', 'write a', 'write b', 'write c']);
    for (const stop of stops) stop();
    f.tick();
    expect(f.queued(), 'nothing asks for a frame once every loop is over').toBe(0);
  });

  it('a read returning null ends that loop alone', () => {
    const f = frames();
    let n = 0;
    const log: string[] = [];
    everyFrame(() => (++n > 2 ? null : () => log.push(`short ${n}`)));
    const stop = everyFrame(() => () => log.push('long'));
    f.tick();
    f.tick();
    f.tick();
    expect(log).toEqual(['short 1', 'long', 'short 2', 'long', 'long']);
    stop();
    f.tick();
    expect(f.queued()).toBe(0);
  });

  it('a loop that throws ends itself and is rethrown once the others have run', () => {
    const f = frames();
    const log: string[] = [];
    everyFrame(() => {
      throw new Error('boom');
    });
    const stop = everyFrame(() => () => log.push('still drawn'));
    expect(() => f.tick()).toThrow('boom');
    expect(log).toEqual(['still drawn']);
    f.tick();
    expect(log).toEqual(['still drawn', 'still drawn']);
    stop();
    f.tick();
  });

  it('a loop added from inside a write leaves one frame request, so every loop still runs once a frame', () => {
    const f = frames();
    let reads = 0;
    const stopLong = everyFrame(() => {
      reads++;
      return () => {
        const stop = everyFrame(() => () => stop());
      };
    });
    f.tick();
    expect(f.queued(), 'one request after a write added a loop').toBe(1);
    reads = 0;
    for (let i = 0; i < 4; i++) {
      f.tick();
      expect(f.queued(), `one request after frame ${i + 1}`).toBe(1);
    }
    expect(reads, 'the long loop read once a frame').toBe(4);
    stopLong();
    f.tick();
    f.tick();
    expect(f.queued()).toBe(0);
  });

  it('hands every step the frame’s start time', () => {
    const f = frames();
    const seen: number[] = [];
    const stop = everyFrame((now) => (seen.push(now), () => undefined));
    f.tick(1000);
    f.tick(1016.5);
    expect(seen).toEqual([1000, 1016.5]);
    stop();
  });

  it('resetFrames forgets a frame owed to a clock that is gone, so the next loop asks again', () => {
    let owed = 0;
    vi.stubGlobal('requestAnimationFrame', () => ++owed);
    everyFrame(() => () => undefined);
    expect(owed).toBe(1);
    // The frame never comes (fake timers restored): without the reset, no loop would ask for one again.
    resetFrames();
    const f = frames();
    const log: string[] = [];
    everyFrame(() => () => log.push('drawn'));
    f.tick();
    expect(log).toEqual(['drawn']);
  });
});

describe('perFrame', () => {
  it('soon() asked twice before the frame is one frame and one step', () => {
    const f = frames();
    const log: string[] = [];
    const latch = perFrame(() => (log.push('read'), () => log.push('write')));
    latch.soon();
    latch.soon();
    expect(f.queued(), 'one frame request').toBe(1);
    f.tick();
    expect(log).toEqual(['read', 'write']);
    f.tick();
    expect(log, 'nothing more until asked again').toEqual(['read', 'write']);
    expect(f.queued()).toBe(0);
    latch.soon();
    f.tick();
    expect(log).toEqual(['read', 'write', 'read', 'write']);
  });

  it('its read runs with the frame’s reads and its write with the frame’s writes', () => {
    const f = frames();
    const log: string[] = [];
    const stop = everyFrame(() => (log.push('read loop'), () => log.push('write loop')));
    const latch = perFrame(() => (log.push('read latch'), () => log.push('write latch')));
    latch.soon();
    f.tick();
    expect(log).toEqual(['read loop', 'read latch', 'write loop', 'write latch']);
    stop();
  });

  it('cancel() before the frame runs nothing, and soon() after it asks again', () => {
    const f = frames();
    const step = vi.fn(() => null);
    const latch = perFrame(step);
    latch.soon();
    latch.cancel();
    f.tick();
    expect(step).not.toHaveBeenCalled();
    latch.soon();
    f.tick();
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('soon() asked from inside its own step is the next frame', () => {
    const f = frames();
    let n = 0;
    const latch = perFrame(() => {
      n++;
      return () => {
        if (n < 3) latch.soon();
      };
    });
    latch.soon();
    f.tick();
    f.tick();
    f.tick();
    f.tick();
    expect(n).toBe(3);
    expect(f.queued()).toBe(0);
  });
});

describe('frameDrawn', () => {
  it('resolves after the owed frame’s writes, and asks for no frame when none is owed', async () => {
    const f = frames();
    await frameDrawn();
    expect(f.queued(), 'nothing owed: no frame asked for').toBe(0);

    const log: string[] = [];
    const paint = perFrame(() => () => log.push('paint'));
    paint.soon();
    const drawn = frameDrawn().then(() => log.push('drawn'));
    expect(f.queued(), 'it joins the owed frame').toBe(1);
    await Promise.resolve();
    expect(log, 'not before the frame').toEqual([]);
    f.tick();
    await drawn;
    expect(log).toEqual(['paint', 'drawn']);
    expect(f.queued(), 'and leaves nothing owed').toBe(0);
  });
});

describe('settlingFrame', () => {
  it('is true for an observer told of a frame’s writes, and false again after them and outside a frame', async () => {
    const f = frames();
    const el = document.createElement('div');
    document.body.append(el);
    const seen: boolean[] = [];
    const observer = new MutationObserver(() => seen.push(settlingFrame()));
    observer.observe(el, { attributes: true });
    expect(settlingFrame(), 'outside a frame').toBe(false);
    everyFrame(() => () => el.setAttribute('data-x', '1'));
    f.tick();
    await Promise.resolve();
    await Promise.resolve();
    expect(seen, 'the observer ran while the frame’s writes settled').toEqual([true]);
    expect(settlingFrame(), 'and nothing settles once they have').toBe(false);
    el.setAttribute('data-x', '2');
    await Promise.resolve();
    expect(seen, 'a write in a task is not a frame’s').toEqual([true, false]);
    observer.disconnect();
    el.remove();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { throttle } from './throttle.ts';

const MS = 100;

describe('throttle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the first send after a quiet spell goes at once; a burst inside the window goes as one send at its end', () => {
    const fire = vi.fn();
    const t = throttle(MS, fire);
    t.soon();
    expect(fire, 'at once').toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30);
    t.soon();
    t.soon();
    vi.advanceTimersByTime(MS - 30 - 1);
    expect(fire, 'held until 100 ms after the last send').toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fire, 'then one send for the burst').toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(MS * 3);
    expect(fire, 'nothing more without a call').toHaveBeenCalledTimes(2);
  });

  it('deferred, even the first send waits for the timer', () => {
    const fire = vi.fn();
    const t = throttle(MS, fire, { deferred: true });
    t.soon();
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(fire).toHaveBeenCalledTimes(1);
    t.soon();
    vi.advanceTimersByTime(MS - 1);
    expect(fire, 'the window still counts from the last send').toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(2);
  });

  it('flush sends now and drops the one due; cancel drops it without sending', () => {
    const fire = vi.fn();
    const t = throttle(MS, fire);
    t.soon();
    t.soon();
    t.flush();
    expect(fire, 'the flush').toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(MS * 2);
    expect(fire, 'the one due went with the flush').toHaveBeenCalledTimes(2);
    t.soon();
    expect(fire, 'a quiet spell: at once').toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(MS - 1);
    t.soon();
    t.cancel();
    vi.advanceTimersByTime(MS * 2);
    expect(fire, 'cancelled').toHaveBeenCalledTimes(3);
  });

  it('a send another way restarts the window; a fire that sent nothing does not', () => {
    let sends = true;
    const fire = vi.fn(() => sends);
    const t = throttle(MS, fire);
    t.sent();
    t.soon();
    expect(fire, 'inside the window of the other send').not.toHaveBeenCalled();
    vi.advanceTimersByTime(MS);
    expect(fire).toHaveBeenCalledTimes(1);
    sends = false;
    vi.advanceTimersByTime(MS);
    t.soon();
    expect(fire, 'a quiet spell: at once').toHaveBeenCalledTimes(2);
    t.soon();
    expect(fire, 'it sent nothing, so the window never started').toHaveBeenCalledTimes(3);
  });
});

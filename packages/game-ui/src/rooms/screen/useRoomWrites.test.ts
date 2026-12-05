// @vitest-environment jsdom
/*
 * A room screen's writes go out one at a time: a press while one is in flight waits for its answer,
 * the waiting presses go out in order, and each one's `settled` runs once it has answered. The writes
 * are promises the test answers by hand.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { useRoomWrites } from './useRoomWrites.ts';

/** A write that records its start and waits for the test to answer it. */
function writes() {
  const started: string[] = [];
  const answers = new Map<string, () => void>();
  const write = (name: string) => () => {
    started.push(name);
    return new Promise<void>((resolve) => answers.set(name, resolve));
  };
  const answer = async (name: string): Promise<void> => {
    await act(async () => {
      answers.get(name)!();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
  };
  return { started, write, answer };
}

afterEach(() => cleanup());

describe('useRoomWrites', () => {
  it('sends one write at a time: a press while one is in flight goes out once it has answered, in order', async () => {
    const w = writes();
    const { result } = renderHook(() => useRoomWrites());
    result.current.send(w.write('sit'));
    result.current.send(w.write('deck'));
    result.current.send(w.write('ready'));
    expect(w.started, 'the second and third wait for the first').toEqual(['sit']);
    await w.answer('sit');
    expect(w.started).toEqual(['sit', 'deck']);
    await w.answer('deck');
    expect(w.started).toEqual(['sit', 'deck', 'ready']);
    await w.answer('ready');
    result.current.send(w.write('stand'));
    expect(w.started, 'nothing in flight: the next press goes out at once').toEqual(['sit', 'deck', 'ready', 'stand']);
  });

  it('runs a write’s settled once it has answered, after the next waiting write has gone out', async () => {
    const w = writes();
    const settled: string[] = [];
    const { result } = renderHook(() => useRoomWrites());
    result.current.send(w.write('pool'), () => settled.push(`pool, with ${w.started.join(' ')} sent`));
    result.current.send(w.write('mode'), () => settled.push('mode'));
    expect(settled).toEqual([]);
    await w.answer('pool');
    expect(settled).toEqual(['pool, with pool mode sent']);
    await w.answer('mode');
    expect(settled).toEqual(['pool, with pool mode sent', 'mode']);
  });
});

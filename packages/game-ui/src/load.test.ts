// @vitest-environment jsdom
// jsdom, for React's hooks.
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { messageOf, useLoad } from './load.ts';

/** A read the test answers by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('messageOf', () => {
  it('is an Error’s message, and anything else as text', () => {
    expect(messageOf(new Error('the server said no'))).toBe('the server said no');
    expect(messageOf('plain words')).toBe('plain words');
    expect(messageOf(404)).toBe('404');
    expect(messageOf(null)).toBe('null');
  });
});

describe('useLoad', () => {
  it('reads nothing until the load answers, then its value', async () => {
    const read = deferred<string[]>();
    const { result } = renderHook(() => useLoad(() => read.promise, []));
    expect(result.current).toEqual({ value: null, error: null });
    await act(async () => read.resolve(['a', 'b']));
    expect(result.current).toEqual({ value: ['a', 'b'], error: null });
  });

  it('a rejection is the error, in the Error’s own words', async () => {
    const read = deferred<string>();
    const { result } = renderHook(() => useLoad(() => read.promise, []));
    await act(async () => read.reject(new Error('Could not reach the server.')));
    expect(result.current).toEqual({ value: null, error: 'Could not reach the server.' });
  });

  it('a null load starts nothing and reads as nothing', async () => {
    const load = vi.fn(() => Promise.resolve(1));
    const { result, rerender } = renderHook(({ on }) => useLoad(on ? load : null, [on]), { initialProps: { on: false } });
    await act(async () => undefined);
    expect(load).not.toHaveBeenCalled();
    expect(result.current).toEqual({ value: null, error: null });
    rerender({ on: true });
    await act(async () => undefined);
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual({ value: 1, error: null });
  });

  it('a change of deps clears the last answer in the render that sees it, then reads again', async () => {
    const reads = new Map([
      ['a', deferred<string>()],
      ['b', deferred<string>()],
    ]);
    const seen: (string | null)[] = [];
    const { result, rerender } = renderHook(
      ({ id }) => {
        const got = useLoad(() => reads.get(id)!.promise, [id]);
        seen.push(got.value);
        return got;
      },
      { initialProps: { id: 'a' } },
    );
    await act(async () => reads.get('a')!.resolve('answer for a'));
    expect(result.current.value).toBe('answer for a');
    seen.length = 0;
    rerender({ id: 'b' });
    expect(seen[0], 'the first render for b never shows a’s answer').toBeNull();
    expect(result.current).toEqual({ value: null, error: null });
    await act(async () => reads.get('b')!.resolve('answer for b'));
    expect(result.current.value).toBe('answer for b');
  });

  it('an error clears on a change of deps too', async () => {
    const reads = new Map([
      ['a', deferred<string>()],
      ['b', deferred<string>()],
    ]);
    const { result, rerender } = renderHook(({ id }) => useLoad(() => reads.get(id)!.promise, [id]), { initialProps: { id: 'a' } });
    await act(async () => reads.get('a')!.reject(new Error('a failed')));
    expect(result.current.error).toBe('a failed');
    rerender({ id: 'b' });
    expect(result.current).toEqual({ value: null, error: null });
  });

  it('coming back to earlier deps reads again rather than showing the old answer', async () => {
    let n = 0;
    const pending: ReturnType<typeof deferred<string>>[] = [];
    const { result, rerender } = renderHook(
      ({ id }) =>
        useLoad(() => {
          n += 1;
          const read = deferred<string>();
          pending.push(read);
          return read.promise;
        }, [id]),
      { initialProps: { id: 'a' } },
    );
    await act(async () => pending[0]!.resolve('first a'));
    rerender({ id: 'b' });
    await act(async () => pending[1]!.resolve('b'));
    rerender({ id: 'a' });
    await act(async () => undefined);
    expect(n).toBe(3);
    expect(result.current).toEqual({ value: null, error: null });
    await act(async () => pending[2]!.resolve('second a'));
    expect(result.current.value).toBe('second a');
  });

  it('an older read that answers after a newer one started is dropped', async () => {
    const reads = new Map([
      ['old', deferred<string>()],
      ['new', deferred<string>()],
    ]);
    const { result, rerender } = renderHook(({ id }) => useLoad(() => reads.get(id)!.promise, [id]), { initialProps: { id: 'old' } });
    rerender({ id: 'new' });
    await act(async () => reads.get('new')!.resolve('the newer answer'));
    await act(async () => reads.get('old')!.resolve('the older answer'));
    expect(result.current.value).toBe('the newer answer');
  });

  it('an older read that fails after a newer one answered is dropped too', async () => {
    const reads = new Map([
      ['old', deferred<string>()],
      ['new', deferred<string>()],
    ]);
    const { result, rerender } = renderHook(({ id }) => useLoad(() => reads.get(id)!.promise, [id]), { initialProps: { id: 'old' } });
    rerender({ id: 'new' });
    await act(async () => reads.get('new')!.resolve('the newer answer'));
    await act(async () => reads.get('old')!.reject(new Error('stale failure')));
    expect(result.current).toEqual({ value: 'the newer answer', error: null });
  });

  it('a read that answers after unmount changes nothing', async () => {
    const read = deferred<string>();
    const renders = vi.fn();
    const { result, unmount } = renderHook(() => {
      const got = useLoad(() => read.promise, []);
      renders(got.value);
      return got;
    });
    const before = renders.mock.calls.length;
    unmount();
    await act(async () => read.resolve('too late'));
    expect(renders).toHaveBeenCalledTimes(before);
    expect(result.current.value).toBeNull();
  });
});

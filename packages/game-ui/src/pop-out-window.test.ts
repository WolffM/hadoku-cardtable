// @vitest-environment jsdom
// jsdom, for React's hooks.
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';

import { usePopOutWindow } from './pop-out-window.ts';

/** A window the browser would hand back: its own events, and its focus and close counted. */
function fakeWindow(): Window & { focus: Mock; close: Mock } {
  return Object.assign(new EventTarget(), { focus: vi.fn(), close: vi.fn() }) as unknown as Window & { focus: Mock; close: Mock };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('usePopOutWindow', () => {
  it('opens one window by its name and features, and brings it forward', () => {
    const win = fakeWindow();
    const open = vi.spyOn(window, 'open').mockReturnValue(win);
    const { result } = renderHook(() => usePopOutWindow('log-m1', 'popup,width=440'));
    expect(result.current.win).toBeNull();
    let opened: Window | null = null;
    act(() => {
      opened = result.current.open();
    });
    expect(open).toHaveBeenCalledWith('', 'log-m1', 'popup,width=440');
    expect(opened).toBe(win);
    expect(result.current.win).toBe(win);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it('a second press focuses the open window and opens no other', () => {
    const win = fakeWindow();
    const open = vi.spyOn(window, 'open').mockReturnValue(win);
    const { result } = renderHook(() => usePopOutWindow('log-m1', 'popup'));
    act(() => void result.current.open());
    act(() => void result.current.open());
    expect(open).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(2);
  });

  it('a window the browser refused is no window', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { result } = renderHook(() => usePopOutWindow('log-m1', 'popup'));
    let opened: Window | null = fakeWindow();
    act(() => {
      opened = result.current.open();
    });
    expect(opened).toBeNull();
    expect(result.current.win).toBeNull();
  });

  it('closes the window when the screen that opened it unmounts', () => {
    const win = fakeWindow();
    vi.spyOn(window, 'open').mockReturnValue(win);
    const { result, unmount } = renderHook(() => usePopOutWindow('log-m1', 'popup'));
    act(() => void result.current.open());
    expect(win.close).not.toHaveBeenCalled();
    unmount();
    expect(win.close).toHaveBeenCalledTimes(1);
  });

  it('forgets a window its player closed (pagehide), and the next press opens a new one', () => {
    const first = fakeWindow();
    const second = fakeWindow();
    const open = vi.spyOn(window, 'open').mockReturnValueOnce(first).mockReturnValueOnce(second);
    const { result } = renderHook(() => usePopOutWindow('log-m1', 'popup'));
    act(() => void result.current.open());
    act(() => void first.dispatchEvent(new Event('pagehide')));
    expect(result.current.win).toBeNull();
    act(() => void result.current.open());
    expect(open).toHaveBeenCalledTimes(2);
    expect(result.current.win).toBe(second);
  });
});

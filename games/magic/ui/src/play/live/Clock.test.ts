// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

import { mmss } from '@hadoku/game-ui/time.ts';

import { clockLeft, MatchClock } from './Clock.tsx';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the chess clock', () => {
  it('reads m:ss, rounded up, so it says 0:00 only once the time is gone', () => {
    expect(mmss(20 * 60_000, 'up')).toBe('20:00');
    expect(mmss(59_001, 'up')).toBe('1:00');
    expect(mmss(9_000, 'up')).toBe('0:09');
    expect(mmss(1, 'up')).toBe('0:01');
    expect(mmss(0, 'up')).toBe('0:00');
    expect(mmss(-5, 'up')).toBe('0:00');
  });

  it("counts a running clock down from when the server's reading arrived, and holds a stopped one", () => {
    expect(clockLeft({ ms: 30_000, running: true, at: 1_000 }, 6_000)).toBe(25_000);
    expect(clockLeft({ ms: 30_000, running: false, at: 1_000 }, 60_000)).toBe(30_000);
    expect(clockLeft({ ms: 3_000, running: true, at: 0 }, 9_000)).toBe(0);
  });

  it('ticks while running and colours the last minute and the last ten seconds', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const { getByTestId } = render(createElement(MatchClock, { clock: { ms: 61_000, running: true, at: 100_000 } }));
    const clock = getByTestId('match-clock');
    // The clock's own text stays exactly the time — the icon beside it (`clock.css`'s
    // `.match-clock__art`) is a separate element, so it draws nothing into `textContent`.
    expect(clock.textContent).toBe('1:01');
    expect(clock.hasAttribute('data-running')).toBe(true);
    expect(clock.hasAttribute('data-low')).toBe(false);
    act(() => vi.advanceTimersByTime(2_000));
    expect(clock.textContent).toBe('0:59');
    expect(clock.hasAttribute('data-low')).toBe(true);
    act(() => vi.advanceTimersByTime(50_000));
    expect(clock.textContent).toBe('0:09');
    expect(clock.hasAttribute('data-low')).toBe(false);
    expect(clock.hasAttribute('data-out')).toBe(true);
  });

  it('AF633: carries its own drawn icon, so it reads as a clock rather than the life pill', () => {
    const { getByTestId } = render(createElement(MatchClock, { clock: { ms: 61_000, running: false, at: 0 } }));
    const clock = getByTestId('match-clock');
    expect(clock.querySelector('.match-clock__art'), 'a clock-face icon is drawn inside the badge').not.toBeNull();
    expect(clock.textContent, 'and the icon contributes no text of its own').toBe('1:01');
  });

  it('a paused clock draws pause bars for hands and its own attribute; a stopped one keeps its hands', () => {
    const paused = render(createElement(MatchClock, { clock: { ms: 60_000, running: false, at: 0, paused: true } }));
    const face = paused.getByTestId('match-clock');
    expect(face.hasAttribute('data-paused')).toBe(true);
    expect(face.querySelector('path')?.getAttribute('d')).toBe('M6.4 5.4v5.2M9.6 5.4v5.2');
    paused.unmount();
    const stopped = render(createElement(MatchClock, { clock: { ms: 60_000, running: false, at: 0 } }));
    expect(stopped.getByTestId('match-clock').hasAttribute('data-paused')).toBe(false);
    expect(stopped.getByTestId('match-clock').querySelector('path')?.getAttribute('d')).toBe('M8 4.6V8.3l2.6 1.6');
  });

  describe('the new-game grace', () => {
    it('is drawn, by its own attribute, for a stopped clock the caller says is inside the grace', () => {
      const { getByTestId } = render(createElement(MatchClock, { clock: { ms: 60_000, running: false, at: 0 }, grace: true }));
      const clock = getByTestId('match-clock');
      expect(clock.hasAttribute('data-grace')).toBe(true);
      expect(clock.hasAttribute('data-running')).toBe(false);
    });

    it('is absent without the prop: an ordinary stopped clock (waiting on the other seat) is not mistaken for one', () => {
      const { getByTestId } = render(createElement(MatchClock, { clock: { ms: 60_000, running: false, at: 0 } }));
      expect(getByTestId('match-clock').hasAttribute('data-grace')).toBe(false);
    });

    it('never draws once the clock itself is running, even if the caller still passes it (the grace and a running clock cannot both be true, but the attribute follows the real state anyway)', () => {
      const { getByTestId } = render(createElement(MatchClock, { clock: { ms: 60_000, running: true, at: 0 }, grace: true }));
      expect(getByTestId('match-clock').hasAttribute('data-grace')).toBe(false);
    });
  });
});

// @vitest-environment jsdom
/*
 * The board's frame watch runs while its window tells the match's log, and stops when the board goes: a
 * watch left running would keep timing frames and reporting into a match nobody is looking at. The real
 * watch is counted through a wrapper.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { boardStage } from '../motion.ts';
import { closeMatch, startMatch, type LiveMatch } from './match.ts';
import { stubMatchTransport } from './transport.testing.ts';
import { useFrameWatch } from './useFrameWatch.ts';

const watches = vi.hoisted(() => ({ started: 0, disposed: 0 }));
vi.mock('@hadoku/game-ui/perf/frame-watch.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('@hadoku/game-ui/perf/frame-watch.ts')>();
  return {
    ...real,
    watchFrames: (...args: Parameters<typeof real.watchFrames>) => {
      watches.started += 1;
      const watch = real.watchFrames(...args);
      return {
        ...watch,
        dispose: () => {
          watches.disposed += 1;
          watch.dispose();
        },
      };
    },
  };
});

let match: LiveMatch | null = null;
afterEach(() => {
  if (match !== null) closeMatch(match);
  match = null;
  watches.started = 0;
  watches.disposed = 0;
});

describe('useFrameWatch', () => {
  it('watches while the window tells the log, and stops the watch when the board unmounts', () => {
    const m = (match = startMatch({ matchId: 'm', transport: stubMatchTransport() }));
    const stage = boardStage();
    const { unmount } = renderHook(() => useFrameWatch(m, true, stage));
    expect(watches.started).toBe(1);
    expect(watches.disposed).toBe(0);
    unmount();
    expect(watches.disposed).toBe(1);
  });

  it('a window that tells nobody watches nothing', () => {
    const m = (match = startMatch({ matchId: 'm', transport: stubMatchTransport() }));
    const stage = boardStage();
    const { rerender, unmount } = renderHook(({ tells }) => useFrameWatch(m, tells, stage), { initialProps: { tells: false } });
    expect(watches.started).toBe(0);
    rerender({ tells: true });
    expect(watches.started).toBe(1);
    rerender({ tells: false });
    expect(watches.disposed, 'stopped when the window stops telling').toBe(1);
    unmount();
    expect(watches.disposed).toBe(1);
  });
});

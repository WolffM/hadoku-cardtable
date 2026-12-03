// @vitest-environment jsdom
/*
 * The operator, 2026-10-14: *"'your turn' pop up on the screen"*. The cue is for a turn this screen
 * saw begin, and only for the viewer's own.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BoardView } from '../board-view.ts';
import { TURN_CUE_MS, useYourTurnCue } from './TurnCue.tsx';

const view = (turn: number, active: number): BoardView =>
  ({
    turn,
    activePlayerId: active,
    players: [
      { id: 0, isViewer: true },
      { id: 1, isViewer: false },
    ],
  }) as unknown as BoardView;

describe('useYourTurnCue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const mount = (first: BoardView | null, enabled = true) =>
    renderHook(({ v, on, m }: { v: BoardView | null; on: boolean; m?: string }) => useYourTurnCue(v, on, m ?? 'm-1'), { initialProps: { v: first, on: enabled } as { v: BoardView | null; on: boolean; m?: string } });

  it('cues your turn as it begins, then clears by itself', () => {
    const hook = mount(view(1, 1));
    expect(hook.result.current).toBeNull();
    hook.rerender({ v: view(2, 0), on: true });
    expect(hook.result.current).toBe(2);
    act(() => {
      vi.advanceTimersByTime(TURN_CUE_MS);
    });
    expect(hook.result.current).toBeNull();
  });

  it('the pregame to turn 1 is a start', () => {
    const hook = mount(view(0, 0));
    hook.rerender({ v: view(1, 0), on: true });
    expect(hook.result.current).toBe(1);
  });

  it('never the first turn the screen sees — a reload mid-turn announces nothing', () => {
    expect(mount(view(5, 0)).result.current).toBeNull();
  });

  it('never the opponent’s turn', () => {
    const hook = mount(view(1, 0));
    hook.rerender({ v: view(2, 1), on: true });
    expect(hook.result.current).toBeNull();
  });

  it('the turn number and the active player arriving apart still cue once', () => {
    // Forge hands the turn over at the last turn's cleanup (PhaseHandler, CLEANUP), a delta before the number moves.
    const hook = mount(view(1, 1));
    hook.rerender({ v: view(1, 0), on: true });
    expect(hook.result.current, 'not the turn just ended').toBeNull();
    hook.rerender({ v: view(2, 0), on: true });
    expect(hook.result.current).toBe(2);
    act(() => {
      vi.advanceTimersByTime(TURN_CUE_MS);
    });
    hook.rerender({ v: { ...view(2, 0) }, on: true });
    expect(hook.result.current, 'and not again for the same turn').toBeNull();
  });

  it('after an extra turn of theirs, the turn handed over is cued by its own number', () => {
    const hook = mount(view(1, 1));
    hook.rerender({ v: view(2, 1), on: true });
    hook.rerender({ v: view(2, 0), on: true });
    expect(hook.result.current, 'their extra turn 2 is not yours').toBeNull();
    hook.rerender({ v: view(3, 0), on: true });
    expect(hook.result.current).toBe(3);
  });

  it('the next game of the match starts over: its turn 1 is cued, even after game one’s', () => {
    const hook = mount(view(0, 0));
    hook.rerender({ v: view(1, 0), on: true });
    expect(hook.result.current).toBe(1);
    act(() => {
      vi.advanceTimersByTime(TURN_CUE_MS);
    });
    hook.rerender({ v: view(9, 1), on: true });
    hook.rerender({ v: view(0, 0), on: true });
    hook.rerender({ v: view(1, 0), on: true });
    expect(hook.result.current).toBe(1);
  });

  it('another match is a screen seen fresh: its first turn is not cued', () => {
    const hook = mount(view(1, 1));
    hook.rerender({ v: view(7, 0), on: true, m: 'm-2' });
    expect(hook.result.current).toBeNull();
  });

  it('a watcher’s screen is never cued', () => {
    const hook = mount(view(1, 1), false);
    hook.rerender({ v: view(2, 0), on: false });
    expect(hook.result.current).toBeNull();
  });
});

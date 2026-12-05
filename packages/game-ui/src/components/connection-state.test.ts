/*
 * The connection phases over hand-built facts: every phase, including the two that differ only by
 * whether a payload has landed since the re-join. The same rules over a real driver's facts, through a
 * drop and a reconnect, are each driver's own test.
 */

import { describe, expect, it } from 'vitest';

import { connectionState, isWorthShowing, type ConnectionFacts } from './connection-state.ts';

/** Healthy and boring: connected, seated, nothing outstanding. */
function healthy(over: Partial<ConnectionFacts> = {}): ConnectionFacts {
  return {
    connected: true,
    everConnected: true,
    serverUpdating: false,
    joins: 1,
    applied: 3,
    appliedAtLastJoin: 0,
    resyncPending: false,
    seatId: 3,
    lastVerdict: 'ok',
    ...over,
  };
}

describe('the phases', () => {
  it('connecting — before anything has ever connected', () => {
    const state = connectionState(healthy({ connected: false, everConnected: false, applied: 0 }));
    expect(state.phase).toBe('connecting');
    expect(state.stalled).toBe(true);
    expect(state.seatHeld).toBe(false);
  });

  it('live — connected and in sync says nothing at all', () => {
    const state = connectionState(healthy());
    expect(state.phase).toBe('live');
    expect(state.stalled).toBe(false);
    expect(isWorthShowing(state)).toBe(false);
  });

  // ── the done-when: a disconnect shows a HELD seat ────────────────────
  it('offline with a seat — the seat is HELD, and it says so in the label', () => {
    const state = connectionState(healthy({ connected: false }));
    expect(state.phase).toBe('offline');
    expect(state.seatHeld).toBe(true);
    expect(state.stalled).toBe(true);
    expect(state.label).toContain('Seat 3');
    expect(state.label).toContain('held');
    expect(state.detail).toContain('seat held');
    expect(isWorthShowing(state)).toBe(true);
  });

  it('updating — a drop the server announced holds the seat and the cards, and outranks offline', () => {
    const state = connectionState(healthy({ connected: false, serverUpdating: true }));
    expect(state).toMatchObject({ phase: 'updating', seatHeld: true, stalled: true, label: 'Updating…' });
    expect(isWorthShowing(state)).toBe(true);
    expect(connectionState(healthy({ connected: false, serverUpdating: true, seatId: null })).seatHeld).toBe(false);
  });

  it('offline as a spectator — nothing is held, because there is no seat', () => {
    const state = connectionState(healthy({ connected: false, seatId: null }));
    expect(state.phase).toBe('offline');
    expect(state.seatHeld).toBe(false);
    expect(state.label).toBe('Disconnected');
  });

  it('resyncing — an outstanding request outranks everything else', () => {
    const state = connectionState(healthy({ resyncPending: true, joins: 2 }));
    expect(state.phase).toBe('resyncing');
    expect(state.stalled).toBe(true);
  });

  // ── the done-when: recovery is a state of its own ────────────────────
  it('reconnecting — back on the socket, nothing has arrived yet', () => {
    const state = connectionState(healthy({ joins: 2, applied: 7, appliedAtLastJoin: 7 }));
    expect(state.phase).toBe('reconnecting');
    expect(state.stalled).toBe(true);
    expect(state.detail).toContain('resyncing');
  });

  it('recovered — the first payload after the re-join', () => {
    const state = connectionState(healthy({ joins: 2, applied: 8, appliedAtLastJoin: 7 }));
    expect(state.phase).toBe('recovered');
    expect(state.stalled).toBe(false);
    expect(isWorthShowing(state)).toBe(true);
  });

  it('recovered is BOUNDED — it does not linger for the rest of the draft', () => {
    const state = connectionState(healthy({ joins: 2, applied: 30, appliedAtLastJoin: 7 }));
    expect(state.phase).toBe('live');
    expect(isWorthShowing(state)).toBe(false);
  });
});

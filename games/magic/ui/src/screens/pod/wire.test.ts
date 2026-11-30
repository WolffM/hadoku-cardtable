// @vitest-environment node
/*
 * `podPlayers`, against fixtures in `@hadoku/shared`'s real `PodView` shape
 * (`wire.ts` re-exports it).
 */
import { describe, expect, it } from 'vitest';

import { podPlayers, POD_SEATS, type PodView } from './wire.ts';

const seats = (): PodView['seats'] => Array.from({ length: POD_SEATS }, () => null);

const fixture = (over: Partial<PodView> = {}): PodView => ({
  phase: 'lobby',
  seats: seats(),
  round: 0,
  rounds: 0,
  results: [],
  standings: [],
  pairings: [],
  bye: null,
  drafters: [],
  built: [],
  personas: {},
  plan: { rounds: [{ kind: 'cube', cubeId: 'default' }, { kind: 'cube', cubeId: 'default' }, { kind: 'cube', cubeId: 'default' }] },
  roundNames: ['Test Cube', 'Test Cube', 'Test Cube'],
  verdict: null,
  ...over,
});

describe('podPlayers', () => {
  it('a lobby pod: every seated human, never the AI button or a closed seat', () => {
    const v = fixture({
      seats: seats().map((_, i) => {
        if (i === 0) return { memberId: 'u-alice', name: 'Alice' };
        if (i === 1) return { memberId: 'ai', name: 'Knight' };
        if (i === 2) return { memberId: 'closed', name: '' };
        return null;
      }),
    });
    expect(podPlayers(v)).toEqual(new Set(['u-alice']));
  });

  it('a rounds pod: every drafter, never a tournament AI entrant (`ai:<seat>`) — the leak a real tournament hit', () => {
    // A tournament pod's `drafters` includes its AI entrants directly
    // (`room/lobby.ts`'s `podEntrants`), unlike a draft pod's (whose shared
    // bot is never listed there at all).
    const v = fixture({ phase: 'rounds', round: 1, rounds: 1, drafters: ['u-alice', 'u-bob', 'ai:1'] });
    expect(podPlayers(v)).toEqual(new Set(['u-alice', 'u-bob']));
  });
});

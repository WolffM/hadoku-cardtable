// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RoomView } from '../rooms/api.ts';

const walked = vi.hoisted(() => ({ entered: [] as unknown[], navigated: [] as unknown[], room: null as unknown, read: Promise.resolve(null as unknown), reread: (): void => undefined }));
vi.mock('../play/live/matchStart.ts', () => ({ enterMatch: (...args: unknown[]) => walked.entered.push(args) }));
vi.mock('@hadoku/game-ui/screens/route.ts', () => ({ navigate: (...args: unknown[]) => walked.navigated.push(args) }));
vi.mock('../rooms/api.ts', () => ({
  roomsClient: () => ({
    get: () => {
      walked.read = Promise.resolve(walked.room);
      return walked.read;
    },
  }),
}));
vi.mock('@hadoku/game-ui/rooms/feed.ts', () => ({
  roomFeed: () => ({
    follow: (_target: unknown, read: () => void) => {
      walked.reread = read;
      read();
      return () => undefined;
    },
  }),
}));

const { replacedGameRoute, useFollowReplacedGame } = await import('./matchFollow.ts');

/** A plain room's one table, or with `pod` a pod's table in its rounds. */
const room = (table: { matchId: string | null; phase: string; games: string[] }, pod = false): RoomView =>
  ({
    id: 'r-000000000001',
    gameType: 'constructed-1v1',
    game: { pod: pod ? { phase: 'rounds', pairings: [{ tableId: 't-1', players: ['u-1', 'u-2'] }] } : null },
    tables: [{ id: 't-1', matchId: table.matchId, players: [], series: { length: 3, wins: [1, 0], games: table.games.map((matchId) => ({ matchId, winner: 0 })), phase: table.phase } }],
  }) as unknown as RoomView;

describe('replacedGameRoute', () => {
  it('stays while the table still holds this game', () => {
    expect(replacedGameRoute(room({ matchId: 'm-2', phase: 'playing', games: ['m-1'] }), 'm-2', 't-1')).toBeNull();
  });

  it('a plain room’s game let go of with no result, the series still playing: to the room’s lobby, where both Ready again', () => {
    expect(replacedGameRoute(room({ matchId: null, phase: 'playing', games: ['m-1'] }), 'm-2', 't-1')).toEqual({ kind: 'room', roomId: 'r-000000000001' });
  });

  it('a pod’s game let go of with no result: to its table page, which starts it again', () => {
    expect(replacedGameRoute(room({ matchId: null, phase: 'playing', games: ['m-1'] }, true), 'm-2', 't-1')).toEqual({ kind: 'room', roomId: 'r-000000000001', tableId: 't-1' });
  });

  it('once its replacement has started: straight to it', () => {
    expect(replacedGameRoute(room({ matchId: 'm-3', phase: 'playing', games: ['m-1'] }), 'm-2', 't-1')).toEqual({ kind: 'match', matchId: 'm-3' });
  });

  it('a game that ended, or a series over or set aside, stays on its result', () => {
    expect(replacedGameRoute(room({ matchId: null, phase: 'sideboarding', games: ['m-1', 'm-2'] }), 'm-2', 't-1')).toBeNull();
    expect(replacedGameRoute(room({ matchId: 'm-3', phase: 'playing', games: ['m-1', 'm-2'] }), 'm-2', 't-1')).toBeNull();
    expect(replacedGameRoute(room({ matchId: null, phase: 'done', games: ['m-1'] }), 'm-2', 't-1')).toBeNull();
    expect(replacedGameRoute(room({ matchId: null, phase: 'seating', games: [] }), 'm-2', 't-1')).toBeNull();
  });
});

describe('useFollowReplacedGame', () => {
  afterEach(() => {
    cleanup();
    walked.entered.length = 0;
    walked.navigated.length = 0;
  });

  /** The board on `m-2`, at `t-1`: the first read finds it there, the room's next change finds `next`. */
  async function follow(next: { matchId: string | null; phase: string; games: string[] }): Promise<void> {
    walked.room = room({ matchId: 'm-2', phase: 'playing', games: ['m-1'] });
    renderHook(() => useFollowReplacedGame('m-2', 'r-000000000001', false));
    // Awaited after the hook's own handler of the same answer, which runs first.
    await walked.read;
    expect(walked.entered.length + walked.navigated.length, 'its own game still on the table: it stays').toBe(0);
    walked.room = room(next);
    walked.reread();
  }

  it('walks into the game that replaced its own the way every new game is entered: its start sound, in the board’s place', async () => {
    await follow({ matchId: 'm-3', phase: 'playing', games: ['m-1'] });
    await vi.waitFor(() => expect(walked.entered).toEqual([['m-3', { sound: true, replace: true, via: 'replaced' }]]));
    expect(walked.navigated).toEqual([]);
  });

  it('goes to the room’s lobby, in the board’s place, while the replacement has not started', async () => {
    await follow({ matchId: null, phase: 'playing', games: ['m-1'] });
    await vi.waitFor(() => expect(walked.navigated).toEqual([[{ kind: 'room', roomId: 'r-000000000001' }, { replace: true }]]));
    expect(walked.entered).toEqual([]);
  });
});

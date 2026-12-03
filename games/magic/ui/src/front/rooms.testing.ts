/**
 * A test's hand-built room list entry: a 1v1 table, a pod and a room view, each with every field the
 * front page reads and the room's default settings. A test passes only the fields it is about.
 */
import { CONSTRUCTED_GAME_TYPE, DEFAULT_ROOM_SETTINGS, OPEN_ROOM_LOCKS, type MagicRoomGame, type PodView, type RoomTable } from '@hadoku/shared';

import type { RoomView } from '../rooms/api.ts';

export const table = (over: Partial<RoomTable> = {}): RoomTable => ({
  id: 't-1',
  players: [],
  matchId: null,
  series: { length: 1, wins: [0, 0], games: [], phase: 'seating' },
  ...over,
});

export const pod = (over: Partial<PodView> & { phase: PodView['phase'] }): PodView => ({
  seats: new Array(8).fill(null) as PodView['seats'],
  round: 0,
  rounds: 0,
  results: [],
  standings: [],
  pairings: [],
  bye: null,
  drafters: [],
  built: [],
  personas: {},
  plan: null,
  roundNames: null,
  verdict: null,
  ...over,
});

/** Alice's open Classic room, one empty table; Magic's own fields (`game`) are passed beside the room's. */
export const room = ({ format = '2026-01-01', mode = 'classic', modeOptions = {}, clientMode = 'builtin', draftStartedAt = null, pod = null, ai, ...over }: Partial<RoomView> & Partial<MagicRoomGame> = {}): RoomView => {
  const game = { format, mode, modeOptions, clientMode, draftStartedAt, pod, ...(ai === undefined ? {} : { ai }) };
  return {
    id: 'r-1',
    name: 'Table',
    creator: '',
    leader: '',
    gameType: CONSTRUCTED_GAME_TYPE,
    settings: { ...DEFAULT_ROOM_SETTINGS },
    locks: { ...OPEN_ROOM_LOCKS },
    locked: false,
    members: [{ id: 'm1', name: 'alice', joinedAt: '', ready: false }],
    seats: [],
    tables: [table()],
    matchId: null,
    createdAt: '',
    testing: false,
    scheduledFor: null,
    you: { id: 'm1', leader: true, ready: false },
    game,
    ...over,
  };
};

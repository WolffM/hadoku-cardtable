/*
 * The wildcard gallery's pure choices (`./wildcardItems.ts`).
 */
import { describe, expect, it } from 'vitest';
import type { CubeSummary, PodView, RoomTable, Tournament } from '@hadoku/shared';
import type { MagicRoomGame } from '@hadoku/shared';
import { OPEN_ROOM_LOCKS } from '@hadoku/shared';

import type { RoomView } from '../rooms/api.ts';
import { openSeats, pickWildcard, podiumOf, spotlightCube, wildcardPages, WILDCARD_PRIORITY } from './wildcardItems.ts';

const table = (over: Partial<RoomTable> = {}): RoomTable => ({
  id: 't-1',
  players: [],
  matchId: null,
  series: { length: 1, wins: [0, 0], games: [], phase: 'seating' },
  ...over,
});

const pod = (over: Partial<PodView> & { phase: PodView['phase'] }): PodView => ({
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

const room = ({ format = '2026-01-01', mode = 'classic', modeOptions = {}, clientMode = 'builtin', draftStartedAt = null, pod = null, ...over }: Partial<RoomView> & Partial<MagicRoomGame> = {}): RoomView => {
  const game = { format, mode, modeOptions, clientMode, draftStartedAt, pod };
  return {
    id: 'r-1',
    name: 'Table',
    creator: '',
    leader: '',
    gameType: 'constructed-1v1',
    settings: { handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto' as const, clockStart: 'seated' as const, pickTimer: { on: false, speed: 1 }, draftBots: 'model' as const, botsPlay: true, deckEdits: true },
    locks: { ...OPEN_ROOM_LOCKS },
    locked: false,
    members: [{ id: 'm1', name: 'alice', joinedAt: '', ready: false }],
    seats: [],
    tables: [table({ players: [{ memberId: 'm1', name: 'alice' }] })],
    matchId: null,
    createdAt: '',
    testing: false,
    scheduledFor: null,
    you: { id: 'm1', leader: true, ready: false },
    game,
    ...over,
  };
};

const notMine = (over: Partial<RoomView> & Partial<MagicRoomGame> = {}): RoomView =>
  room({ leader: 'm1', you: { id: 'viewer', leader: false, ready: false }, ...over });

describe('openSeats', () => {
  it('names the leader, the game type and how many seats are open', () => {
    expect(openSeats([notMine()])).toMatchObject({ roomId: 'r-1', title: "alice's Constructed needs 1", missing: 1, room: { id: 'r-1' }, view: { seatJoinable: true } });
  });

  it('skips testing rooms, rooms the viewer is in, full rooms, rooms already playing and rooms waiting for their event', () => {
    const full = notMine({ id: 'r-2', members: [{ id: 'm1', name: 'alice', joinedAt: '', ready: false }, { id: 'm2', name: 'bob', joinedAt: '', ready: false }], tables: [table({ players: [{ memberId: 'm1', name: 'alice' }, { memberId: 'm2', name: 'bob' }] })] });
    const playing = notMine({ id: 'r-3', tables: [table({ series: { length: 1, wins: [0, 0], games: [], phase: 'playing' } })] });
    expect(openSeats([notMine({ testing: true }), room(), full, playing])).toBeNull();
    const now = Date.parse('2026-10-28T12:00:00Z');
    expect(openSeats([notMine({ scheduledFor: '2026-10-30T20:00:00.000Z' })], now)).toBeNull();
    expect(openSeats([notMine({ scheduledFor: '2026-10-28T11:00:00.000Z' })], now)).not.toBeNull();
  });

  it('picks the room closest to starting', () => {
    const pod8 = notMine({ id: 'r-pod', gameType: 'draft', pod: pod({ phase: 'lobby', seats: [{ memberId: 'm1', name: 'alice' }, ...(new Array(7).fill(null) as PodView['seats'])] }) });
    const duel = notMine({ id: 'r-duel' });
    expect(openSeats([pod8, duel])?.roomId).toBe('r-duel');
    expect(openSeats([pod8])?.title).toBe("alice's Draft needs 7");
  });

  it('falls back to the room name when the leader has left', () => {
    expect(openSeats([notMine({ leader: 'gone' })])?.title).toBe("Table's Constructed needs 1");
  });
});

const cube = (over: Partial<CubeSummary>): CubeSummary => ({
  id: 'c', name: 'Cube', size: 360, origin: 'shortlist', cubeCobraId: null, importedBy: null, importedAt: null, refreshedAt: null, verdict: null, artId: null, ...over,
});

describe('spotlightCube', () => {
  it('never picks an empty cube or one Forge refused', () => {
    const refused = cube({ id: 'bad', verdict: { ok: false, unplayable: ['x'], missingText: [] } });
    const empty = cube({ id: 'empty', size: 0 });
    const good = cube({ id: 'good', verdict: { ok: true, cards: 360 } });
    expect(spotlightCube([refused, empty, good], () => 0.99)?.id).toBe('good');
    expect(spotlightCube([refused, empty])).toBeNull();
  });
});

describe('wildcardPages', () => {
  it('opens on the weighted pick, then every other kind there is, highest priority first', () => {
    expect(wildcardPages(['lfg', 'cube', 'open-seats'], 'cube')).toEqual(['cube', 'open-seats', 'lfg']);
    expect(wildcardPages(['chat', 'cube'], 'chat')).toEqual(['chat', 'cube']);
  });
  it('is every kind by priority before anything is picked, and nothing when there is nothing', () => {
    expect(wildcardPages(['lfg', 'open-seats'], null)).toEqual(['open-seats', 'lfg']);
    expect(wildcardPages([], null)).toEqual([]);
  });
});

describe('pickWildcard', () => {
  it('draws each kind in proportion to its weight, from whatever is there', () => {
    const all = ['open-seats', 'cube', 'chat', 'lfg'] as const;
    const total = all.reduce((n, k) => n + WILDCARD_PRIORITY[k], 0);
    // A roll just inside each kind's own share of the total lands on that kind.
    let edge = 0;
    for (const kind of all) {
      expect(pickWildcard(all, () => (edge + 0.5) / total)).toBe(kind);
      edge += WILDCARD_PRIORITY[kind];
    }
  });

  it('always opens on a featured tournament, with no draw', () => {
    for (const roll of [0, 0.5, 0.99]) expect(pickWildcard(['open-seats', 'cube', 'tournament', 'lfg'], () => roll)).toBe('tournament');
    expect(wildcardPages(['lfg', 'open-seats', 'tournament'], 'tournament')).toEqual(['tournament', 'open-seats', 'lfg']);
  });

  it('only ever picks what is available, and nothing from nothing', () => {
    expect(pickWildcard(['lfg'], () => 0.99)).toBe('lfg');
    expect(pickWildcard(['cube', 'lfg'], () => 0)).toBe('cube');
    expect(pickWildcard([], () => 0.5)).toBeNull();
  });
});

describe('podiumOf', () => {
  const row = (id: string, rank: number, matchPoints: number) => ({ id, matchPoints, opponentMatchWinPct: 0, gameWinPct: 0, opponentGameWinPct: 0, medianGameMs: null, rank, decidedBy: null });
  const t: Tournament = {
    id: 'r-1',
    name: 'Cube night',
    startedAt: 0,
    endedAt: Date.UTC(2026, 10, 7, 20),
    closed: false,
    rounds: 2,
    names: { a: 'Ari', b: 'Bo', c: 'Cy', d: 'Di' },
    faces: { a: { avatarId: 'mage' } },
    standings: [row('c', 3, 3), row('a', 1, 6), row('d', 4, 0), row('b', 2, 3)],
    results: [
      { round: 1, playerA: 'a', playerB: 'd', gamesA: 2, gamesB: 0 },
      { round: 1, playerA: 'b', playerB: 'c', gamesA: 2, gamesB: 1 },
      { round: 2, playerA: 'a', playerB: 'b', gamesA: 2, gamesB: 1 },
      { round: 2, playerA: 'c', playerB: 'd', gamesA: 2, gamesB: 0 },
    ],
  };

  it('is the top three by the ranks the server gave, each with their record', () => {
    expect(podiumOf(t).map((p) => [p.place, p.name, p.record])).toEqual([
      [1, 'Ari', '2–0'],
      [2, 'Bo', '1–1'],
      [3, 'Cy', '1–1'],
    ]);
    expect(podiumOf(t)[0]?.face).toEqual({ id: 'mage' });
  });
});

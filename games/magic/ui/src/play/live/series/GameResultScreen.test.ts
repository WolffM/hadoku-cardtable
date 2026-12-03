// @vitest-environment jsdom
/*
 * Main menu off a match that is over (`useMatchExits`, drawn here through the ended notice, the plainest
 * screen that carries it). Mid-event, leaving drops a player from the event: the Major, 2026-11-29, three
 * players pressed Main menu between rounds and were refused "leaving now drops you from the tournament".
 * There Main menu goes home and sends no leave; anywhere else it leaves the room, then goes home.
 *
 * And the result screen of a board that holds no seat (a watcher, a replay, the front page's card): it
 * says who won, and offers only the ways off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

import { currentRoute, navigate } from '@hadoku/game-ui/screens/route.ts';
import type { BoardPlayer, BoardView } from '../../board-view.ts';
import type { PodView } from '../../../screens/pod/wire.ts';
import type { LiveMatch } from '../match.ts';
import { GameResultScreen, MatchEndedNotice } from './GameResultScreen.tsx';

const rooms = vi.hoisted(() => ({
  leave: vi.fn(async (_roomId: string) => ({ ok: true as const, room: {} as never })),
  room: null as unknown,
}));
vi.mock('../../../rooms/api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../rooms/api.ts')>()),
  roomsClient: () => ({ leave: rooms.leave, get: async () => rooms.room }),
}));

const feed = vi.hoisted(() => ({ follow: vi.fn((_target: unknown, _refresh: () => void) => () => undefined) }));
vi.mock('@hadoku/game-ui/rooms/feed.ts', () => ({ roomFeed: () => ({ follow: feed.follow }) }));

const ME = 'me';
const pod = (over: Partial<PodView> & { phase: PodView['phase'] }): PodView => ({
  seats: new Array(8).fill(null) as PodView['seats'],
  round: 1,
  rounds: 3,
  results: [],
  standings: [],
  pairings: [],
  bye: null,
  drafters: [ME, 'them'],
  built: [],
  personas: {},
  plan: null,
  roundNames: null,
  verdict: null,
  ...over,
});
/** The fields `stepOut` reads off a room body: whose it is, and its pod. */
const roomWith = (p: PodView | null) => ({ id: 'r-1', gameType: 'draft', you: { id: ME, leader: false, ready: false }, game: { pod: p } });

function pressMainMenu() {
  const { getByTestId } = render(createElement(MatchEndedNotice, { ended: { title: 'The match ended', message: 'x' }, roomId: 'r-1' }));
  fireEvent.click(getByTestId('game-result-menu'));
}

beforeEach(() => {
  navigate({ kind: 'room', roomId: 'r-1' });
  rooms.leave.mockClear();
});
afterEach(cleanup);

describe('Main menu', () => {
  it.each(['drafting', 'building', 'rounds'] as const)('mid-event (%s) goes home and stays in the room and the event: no leave is sent', async (phase) => {
    rooms.room = roomWith(pod({ phase }));
    pressMainMenu();
    await waitFor(() => expect(currentRoute()).toEqual({ kind: 'lobby' }));
    expect(rooms.leave).not.toHaveBeenCalled();
  });

  it.each([
    ['a room with no event', roomWith(null)],
    ['an event in its lobby', roomWith(pod({ phase: 'lobby', drafters: [] }))],
    ['an event that is over', roomWith(pod({ phase: 'done' }))],
    ['an event I was dropped from', roomWith(pod({ phase: 'rounds', dropped: [ME] }))],
    ['an event I am only watching', roomWith(pod({ phase: 'rounds', drafters: ['a', 'b'] }))],
    ['a room that cannot be read', null],
  ])('in %s leaves the room, then goes home', async (_, room) => {
    rooms.room = room;
    pressMainMenu();
    await waitFor(() => expect(rooms.leave).toHaveBeenCalledWith('r-1'));
    await waitFor(() => expect(currentRoute()).toEqual({ kind: 'lobby' }));
  });
});

describe('a watcher’s result screen', () => {
  const player = (id: number, name: string, over: Partial<BoardPlayer> = {}): BoardPlayer => ({
    id,
    name,
    isViewer: false,
    isActive: false,
    hasPriority: false,
    hasLost: false,
    life: 20,
    hand: null,
    handCount: 0,
    libraryCount: 40,
    battlefield: [],
    graveyard: [],
    exile: [],
    ...over,
  });
  /** A finished game watched from the side of `bottom`, the player drawn at the bottom. */
  const watched = (bottom: BoardPlayer, top: BoardPlayer): LiveMatch => {
    const view: BoardView = { seq: 1, title: 't', turn: 5, phase: null, phaseLabel: '', activePlayerId: null, players: [bottom, top], stack: [], gameOver: true, missingCardIds: [] };
    return { matchId: 'm-watched', view, role: 'watcher', source: 'socket', finished: true, losers: null, lost: null, endedBy: null, clockByPlayerId: null } as unknown as LiveMatch;
  };

  it('names the winner when the bottom player lost, offers only the ways off, and follows no table', async () => {
    feed.follow.mockClear();
    const match = watched(player(0, 'Ash', { isViewer: true, hasLost: true, life: 0 }), player(1, 'Birch'));
    const { getByTestId, queryByTestId } = render(createElement(GameResultScreen, { match, roomId: 'r-1' }));
    await waitFor(() => expect(getByTestId('game-result').getAttribute('data-result')).toBe('won'));
    expect(getByTestId('game-result').querySelector('h2')?.textContent).toBe('Birch wins');
    expect(queryByTestId('game-result-rematch'), 'a watcher has no Rematch').toBeNull();
    expect(queryByTestId('game-result-next')).toBeNull();
    expect(getByTestId('game-result-room')).toBeTruthy();
    expect(getByTestId('game-result-menu')).toBeTruthy();
    expect(feed.follow, 'no table to follow').not.toHaveBeenCalled();
  });

  it('reads Draw when both players lost', async () => {
    const match = watched(player(0, 'Ash', { isViewer: true, hasLost: true, life: 0 }), player(1, 'Birch', { hasLost: true, life: 0 }));
    const { getByTestId } = render(createElement(GameResultScreen, { match, roomId: 'r-1' }));
    await waitFor(() => expect(getByTestId('game-result').getAttribute('data-result')).toBe('draw'));
    expect(getByTestId('game-result').querySelector('h2')?.textContent).toBe('Draw');
  });
});

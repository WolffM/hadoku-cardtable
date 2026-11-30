// @vitest-environment jsdom
/*
 * Main menu off a match that is over (`useMatchExits`, drawn here through the ended notice, the plainest
 * screen that carries it). Mid-event, leaving drops a player from the event: the Major, 2026-11-29, three
 * players pressed Main menu between rounds and were refused "leaving now drops you from the tournament".
 * There Main menu goes home and sends no leave; anywhere else it leaves the room, then goes home.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

import { currentRoute, navigate } from '@hadoku/game-ui/screens/route.ts';
import type { PodView } from '../../../screens/pod/wire.ts';
import { MatchEndedNotice } from './GameResultScreen.tsx';

const rooms = vi.hoisted(() => ({
  leave: vi.fn(async (_roomId: string) => ({ ok: true as const, room: {} as never })),
  room: null as unknown,
}));
vi.mock('../../../rooms/api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../rooms/api.ts')>()),
  roomsClient: () => ({ leave: rooms.leave, get: async () => rooms.room }),
}));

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

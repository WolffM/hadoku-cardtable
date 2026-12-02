// @vitest-environment jsdom
/**
 * A draft room opened cold from its invite link draws its lobby once the room names me, not before.
 *
 * The room's record answers any caller, member or not, and can answer before the table read's
 * refusal has sent my join. A lobby drawn on that first answer offers seats to someone the room
 * does not have yet. Measured on the claws (2026-12-02): the record answered 130 ms before the
 * join went out, and every draft e2e that read the room's members on the lobby found the newcomer
 * missing.
 *
 * No JSX: the root vitest config collects `*.test.ts` only.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { RoomBodySchema } from '@hadoku/shared';
import { GameClientsProvider } from '@hadoku/game-ui/rooms/game-clients.tsx';

import type { RoomsClient } from '../rooms/api.ts';
import { RoomTableScreen, type MagicRoomClients } from './magic-room-ui.tsx';
import type { TablesClient } from './tables.ts';

afterEach(cleanup);

const ROOM_ID = 'r-0123456789ab';

type RoomView = NonNullable<Awaited<ReturnType<RoomsClient['get']>>>;

/** A promise that never settles: a call this test does not answer. */
const pending = (): Promise<never> => new Promise<never>(() => {});

/** Every method answers `pending()` except the ones the test names. */
function stub<T extends object>(given: Partial<T>): T {
  return new Proxy(given, { get: (target, key) => (key in target ? target[key as keyof T] : pending) }) as T;
}

function draftRoom(memberIds: string[]): RoomView {
  return RoomBodySchema.parse({
    id: ROOM_ID,
    name: 'cube night',
    creator: 'alice',
    leader: 'alice',
    gameType: 'draft',
    locked: false,
    members: memberIds.map((id) => ({ id, name: id })),
    seats: memberIds,
    you: { id: 'bob' },
  });
}

describe('a draft room opened from its link', () => {
  it('draws its lobby only once the room names me', async () => {
    let joined = false;
    let answerJoin: () => void = () => {};
    const refreshes: (() => void)[] = [];
    const client = stub<TablesClient>({
      // A non-member's table read is refused; once joined, the re-read is left unanswered.
      table: () => (joined ? pending() : Promise.resolve({ ok: false, error: 'No such room.', status: 404 })),
    });
    const rooms = stub<RoomsClient>({
      get: () => Promise.resolve(draftRoom(joined ? ['alice', 'bob'] : ['alice'])),
      join: () =>
        new Promise((resolve) => {
          answerJoin = () => {
            joined = true;
            resolve({ ok: true, room: draftRoom(['alice', 'bob']) });
          };
        }),
    });
    const clients: MagicRoomClients = {
      client,
      rooms,
      feed: { follow: (_target, refresh) => (refreshes.push(refresh), refresh(), () => {}) },
      rand: () => 0.5,
      deckRecords: pending,
    };

    render(createElement(GameClientsProvider<MagicRoomClients>, { value: clients, children: createElement(RoomTableScreen, { roomId: ROOM_ID, tableId: undefined }) }));
    await act(async () => {});
    expect(screen.queryByTestId('draft-lobby'), 'the record has answered without me, and my join is still in flight').toBeNull();

    await act(async () => answerJoin());
    // The server's ping after a join re-reads the room on every follower.
    await act(async () => refreshes.forEach((refresh) => refresh()));
    expect(screen.queryByTestId('draft-lobby')).not.toBeNull();
  });
});

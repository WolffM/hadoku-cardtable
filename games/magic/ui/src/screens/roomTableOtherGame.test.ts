// @vitest-environment jsdom
/**
 * A room of a game Magic does not play, opened cold from its invite link, never says "no such room".
 *
 * Magic's table route 404s every such room, and the room screen asks it anyway until the room's
 * own read has said what the room plays. When the table read, the join it triggers and the
 * re-read after it have all answered before the room's type has, the re-read's 404 was kept as
 * the room's error, and nothing cleared it once the type said there is no table to wait for —
 * so `room-missing` stayed up over a game panel that was already playing.
 *
 * No JSX: the root vitest config collects `*.test.ts` only.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomBodySchema } from '@hadoku/shared';
import { GameClientsProvider } from '@hadoku/game-ui/rooms/game-clients.tsx';
import { registerGameRoomUi } from '@hadoku/game-ui/rooms/game-setup.ts';
import { RoomHomeProvider } from '@hadoku/game-ui/rooms/screen/room-exit.tsx';

import type { RoomsClient } from '../rooms/api.ts';
import { RoomTableScreen, type MagicRoomClients } from './magic-room-ui.tsx';
import type { TablesClient } from './tables.ts';

afterEach(cleanup);

const ROOM_ID = 'r-0123456789ab';

/** What `rooms.get` answers for a room that is there. */
type RoomView = NonNullable<Awaited<ReturnType<RoomsClient['get']>>>;

/** A promise that never settles: a call this test does not answer. */
const pending = (): Promise<never> => new Promise<never>(() => {});

/** Every method answers `pending()` except the ones the test names. */
function stub<T extends object>(given: Partial<T>): T {
  return new Proxy(given, { get: (target, key) => (key in target ? target[key as keyof T] : pending) }) as T;
}

function otherGameRoom(gameType = 'some-other-game'): RoomView {
  return RoomBodySchema.parse({
    id: ROOM_ID,
    name: 'another game',
    creator: 'alice',
    leader: 'alice',
    gameType,
    locked: false,
    members: [
      { id: 'alice', name: 'alice' },
      { id: 'bob', name: 'bob' },
    ],
    seats: ['alice', 'bob'],
    you: { id: 'bob' },
  });
}

describe('a room of a game Magic does not play', () => {
  it('never shows "no such room" when its type is known only after the table read, its join and its re-read all 404', async () => {
    let answerRoom: (room: RoomView) => void = () => {};
    const roomRead = new Promise<RoomView>((resolve) => (answerRoom = resolve));
    let tableReads = 0;
    let joins = 0;
    const client = stub<TablesClient>({
      table: () => {
        tableReads += 1;
        return Promise.resolve({ ok: false, error: 'No such room.', status: 404 });
      },
    });
    const rooms = stub<RoomsClient>({
      get: () => roomRead,
      join: () => {
        joins += 1;
        return Promise.resolve({ ok: true, room: otherGameRoom() });
      },
    });
    const clients: MagicRoomClients = {
      client,
      rooms,
      feed: { follow: (_target, refresh) => (refresh(), () => {}) },
      rand: () => 0.5,
      deckRecords: pending,
    };

    render(createElement(GameClientsProvider<MagicRoomClients>, { value: clients, children: createElement(RoomTableScreen, { roomId: ROOM_ID, tableId: undefined }) }));
    await act(async () => {});
    expect(tableReads, 'the table was read, joined and read again before the room answered').toBe(2);
    expect(joins).toBe(1);

    await act(async () => answerRoom(otherGameRoom()));
    expect(screen.queryByTestId('room-missing')).toBeNull();
  });
});

/**
 * A game that says it is live (`GameSetupProps.onLive`, an external game's bundle through
 * `BundleSlot`) has the room to itself: the head row — the room's name, Leave and the tools — steps
 * aside until it says otherwise, and the game's own way out (`GameSetupProps.leave`) leaves the
 * room and goes home, as the hidden Leave would have.
 */
const LIVE_GAME = 'live-test-game';
registerGameRoomUi(LIVE_GAME, {
  game: (p) =>
    createElement(
      'div',
      { 'data-testid': 'live-game' },
      createElement('button', { type: 'button', 'data-testid': 'go-live', onClick: () => p.onLive?.(true) }, 'start'),
      createElement('button', { type: 'button', 'data-testid': 'end-live', onClick: () => p.onLive?.(false) }, 'end'),
      createElement('button', { type: 'button', 'data-testid': 'game-leave', disabled: p.leave === undefined, onClick: () => p.leave?.() }, 'leave'),
    ),
});

describe('a room whose game says a match is live', () => {
  async function open(): Promise<{ leaves: ReturnType<typeof vi.fn>; home: ReturnType<typeof vi.fn> }> {
    const leaves = vi.fn(() => Promise.resolve({ ok: true }));
    const home = vi.fn();
    const clients: MagicRoomClients = {
      client: stub<TablesClient>({ table: () => Promise.resolve({ ok: false, error: 'No such room.', status: 404 }) }),
      rooms: stub<RoomsClient>({
        get: () => Promise.resolve(otherGameRoom(LIVE_GAME)),
        join: () => Promise.resolve({ ok: true, room: otherGameRoom(LIVE_GAME) }),
        leave: leaves as unknown as RoomsClient['leave'],
      }),
      feed: { follow: (_target, refresh) => (refresh(), () => {}) },
      rand: () => 0.5,
      deckRecords: pending,
    };
    render(
      createElement(RoomHomeProvider, {
        value: home,
        children: createElement(GameClientsProvider<MagicRoomClients>, { value: clients, children: createElement(RoomTableScreen, { roomId: ROOM_ID, tableId: undefined }) }),
      }),
    );
    await act(async () => {});
    return { leaves, home };
  }

  it('hides the head row while live, keeps the game, and shows the row again when it ends', async () => {
    await open();
    expect(screen.getByTestId('room-name').textContent).toBe('another game');
    expect(screen.getByTestId('room-leave')).toBeTruthy();

    fireEvent.click(screen.getByTestId('go-live'));
    expect(screen.queryByTestId('room-name')).toBeNull();
    expect(screen.queryByTestId('room-leave')).toBeNull();
    expect(screen.getByTestId('constructed').querySelector('header')).toBeNull();
    expect(screen.getByTestId('live-game')).toBeTruthy();

    fireEvent.click(screen.getByTestId('end-live'));
    expect(screen.getByTestId('room-name').textContent).toBe('another game');
    expect(screen.getByTestId('room-leave')).toBeTruthy();
  });

  it("offers the game the room's own leave: it leaves the room, then goes home", async () => {
    const { leaves, home } = await open();
    fireEvent.click(screen.getByTestId('go-live'));

    await act(async () => fireEvent.click(screen.getByTestId('game-leave')));
    expect(leaves).toHaveBeenCalledTimes(1);
    expect(leaves.mock.calls[0]![0]).toBe(ROOM_ID);
    expect(home).toHaveBeenCalledTimes(1);
  });
});

/**
 * The platform's room screen draws such a room, from the room screen's own read: the game's own
 * setup and game, the leader's Close and the settings beside Leave, and nothing of Magic's — no
 * match rules, no deck chooser, no table skeleton waiting on a table the room will never have.
 */
const SETUP_GAME = 'setup-test-game';
registerGameRoomUi(SETUP_GAME, {
  setup: (p) => createElement('div', { 'data-testid': 'other-setup', 'data-leader': String(p.me.isLeader) }),
  game: () => createElement('div', { 'data-testid': 'other-game' }),
});

describe('a room of a game Magic does not play, on the platform room screen', () => {
  async function open(you: { id: string; leader: boolean }): Promise<void> {
    const room = { ...otherGameRoom(SETUP_GAME), you: { ...otherGameRoom(SETUP_GAME).you, ...you } };
    const clients: MagicRoomClients = {
      client: stub<TablesClient>({ table: () => Promise.resolve({ ok: false, error: 'No such room.', status: 404 }) }),
      rooms: stub<RoomsClient>({ get: () => Promise.resolve(room), join: () => Promise.resolve({ ok: true, room }) }),
      feed: { follow: (_target, refresh) => (refresh(), () => {}) },
      rand: () => 0.5,
      deckRecords: pending,
    };
    render(createElement(GameClientsProvider<MagicRoomClients>, { value: clients, children: createElement(RoomTableScreen, { roomId: ROOM_ID, tableId: undefined }) }));
    await act(async () => {});
  }

  it('gives its leader Close and the settings beside the game’s own setup and game', async () => {
    await open({ id: 'alice', leader: true });
    expect(screen.getByTestId('other-setup').dataset['leader']).toBe('true');
    expect(screen.getByTestId('other-game')).toBeTruthy();
    expect(screen.getByTestId('room-close')).toBeTruthy();
    expect(screen.getByTestId('room-name').textContent).toBe('another game');
  });

  it('gives anyone else no Close', async () => {
    await open({ id: 'bob', leader: false });
    expect(screen.getByTestId('other-setup').dataset['leader']).toBe('false');
    expect(screen.queryByTestId('room-close')).toBeNull();
  });

  it('mounts nothing of Magic’s: no match rules, no deck chooser, no table skeleton', async () => {
    await open({ id: 'alice', leader: true });
    expect(screen.getByTestId('other-game')).toBeTruthy();
    for (const id of ['match-rules', 'deck-mine', 'deck-skeleton', 'room-skeleton', 'constructed-mode', 'room-missing']) expect(screen.queryByTestId(id), id).toBeNull();
  });
});

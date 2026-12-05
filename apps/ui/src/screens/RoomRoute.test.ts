// @vitest-environment jsdom
/**
 * `#/room/<id>` reads the room's type once and hands it to the screen that draws it: a room of a game
 * Magic does not play to the platform's room screen, never loading Magic's; a Magic room, a missing
 * one and one that could not be read to Magic's, which reads for itself after that.
 *
 * Magic's room screen is a module mock that counts its loads: the hosted rooms come first in this
 * file, so a load is one of theirs until the Magic rooms below.
 *
 * No JSX: the root vitest config collects `*.test.ts` only.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomBodySchema } from '@hadoku/shared';
import { registerGameRoomUi } from '@hadoku/game-ui/rooms/game-setup.ts';
import type { RoomFeed } from '@hadoku/game-ui/rooms/feed.ts';
import { RoomHomeProvider } from '@hadoku/game-ui/rooms/screen/room-exit.tsx';
import type { RoomsClient } from '@hadoku/magic-ui/rooms/api.ts';

const magic = vi.hoisted(() => ({ loads: 0, props: [] as Record<string, unknown>[] }));
vi.mock('@hadoku/magic-ui/screens/ConstructedScreen.tsx', async () => {
  magic.loads += 1;
  const { createElement: h } = await import('react');
  return {
    ConstructedScreen: (props: Record<string, unknown>) => {
      magic.props.push(props);
      return h('div', { 'data-testid': 'magic-room-screen' });
    },
  };
});

import { RoomRoute } from './RoomRoute.tsx';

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

/** A feed that reads at once, and again on every `ping`. */
function pingFeed(): RoomFeed & { follows: number; ping: () => void } {
  const refreshes: (() => void)[] = [];
  const feed = {
    follows: 0,
    follow: (_target: unknown, refresh: () => void) => {
      feed.follows += 1;
      refreshes.push(refresh);
      refresh();
      return () => {};
    },
    ping: () => refreshes.forEach((r) => r()),
  };
  return feed;
}

function roomOf(gameType: string, you: { id: string; leader?: boolean } = { id: 'bob' }): RoomView {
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
    you,
  });
}

function open(rooms: RoomsClient, feed: RoomFeed = pingFeed(), home?: () => void) {
  const route = createElement(Suspense, { fallback: null }, createElement(RoomRoute, { roomId: ROOM_ID, rooms, feed }));
  return render(home === undefined ? route : createElement(RoomHomeProvider, { value: home, children: route }));
}

/** Let every answered promise's handlers run, and React render what they set. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

const SETUP_GAME = 'setup-test-game';
registerGameRoomUi(SETUP_GAME, {
  setup: (p) => createElement('div', { 'data-testid': 'other-setup', 'data-leader': String(p.me.isLeader) }),
  game: () => createElement('div', { 'data-testid': 'other-game' }),
});

describe('a hosted room', () => {
  it('never loads Magic’s room screen', async () => {
    open(stub<RoomsClient>({ get: () => Promise.resolve(roomOf(SETUP_GAME)) }));
    await settle();
    expect(screen.getByTestId('other-game')).toBeTruthy();
    expect(screen.queryByTestId('magic-room-screen')).toBeNull();
    expect(magic.loads).toBe(0);
  });
});

describe('a room of a game Magic does not play', () => {
  it('never shows "no such room" when its type is known only after the table read, its join and its re-read all 404', async () => {
    // Nothing reads a table for it now: the route waits for the room's own read, then draws the
    // platform's screen, which has no table to wait on.
    let answerRoom: (room: RoomView) => void = () => {};
    const roomRead = new Promise<RoomView>((resolve) => (answerRoom = resolve));
    const join = vi.fn(() => Promise.resolve({ ok: true as const, room: roomOf('some-other-game') }));
    open(stub<RoomsClient>({ get: () => roomRead, join }));
    await settle();
    expect(screen.queryByTestId('room-missing')).toBeNull();
    expect(screen.queryByTestId('magic-room-screen')).toBeNull();

    await act(async () => answerRoom(roomOf('some-other-game')));
    await settle();
    expect(screen.getByTestId('room-name').textContent).toBe('another game');
    expect(screen.queryByTestId('room-missing')).toBeNull();
    expect(join, 'a member is not joined again').not.toHaveBeenCalled();
    expect(magic.loads).toBe(0);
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
  async function openLive(): Promise<{ leaves: ReturnType<typeof vi.fn>; home: ReturnType<typeof vi.fn> }> {
    const leaves = vi.fn(() => Promise.resolve({ ok: true }));
    const home = vi.fn();
    open(
      stub<RoomsClient>({
        get: () => Promise.resolve(roomOf(LIVE_GAME)),
        join: () => Promise.resolve({ ok: true, room: roomOf(LIVE_GAME) }),
        leave: leaves as unknown as RoomsClient['leave'],
      }),
      pingFeed(),
      home,
    );
    await settle();
    return { leaves, home };
  }

  it('hides the head row while live, keeps the game, and shows the row again when it ends', async () => {
    await openLive();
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
    const { leaves, home } = await openLive();
    fireEvent.click(screen.getByTestId('go-live'));

    await act(async () => fireEvent.click(screen.getByTestId('game-leave')));
    expect(leaves).toHaveBeenCalledTimes(1);
    expect(leaves.mock.calls[0]![0]).toBe(ROOM_ID);
    expect(home).toHaveBeenCalledTimes(1);
  });
});

/**
 * The platform's room screen draws such a room, from the route's own read: the game's own setup and
 * game, the leader's Close and the settings beside Leave, and nothing of Magic's — no match rules, no
 * deck chooser, no table skeleton waiting on a table the room will never have.
 */
describe('a room of a game Magic does not play, on the platform room screen', () => {
  async function openSetup(you: { id: string; leader: boolean }): Promise<void> {
    const room = roomOf(SETUP_GAME, you);
    open(stub<RoomsClient>({ get: () => Promise.resolve(room), join: () => Promise.resolve({ ok: true, room }) }));
    await settle();
  }

  it('gives its leader Close and the settings beside the game’s own setup and game', async () => {
    await openSetup({ id: 'alice', leader: true });
    expect(screen.getByTestId('other-setup').dataset['leader']).toBe('true');
    expect(screen.getByTestId('other-game')).toBeTruthy();
    expect(screen.getByTestId('room-close')).toBeTruthy();
    expect(screen.getByTestId('settings-gear')).toBeTruthy();
    expect(screen.getByTestId('room-name').textContent).toBe('another game');
  });

  it('gives anyone else no Close', async () => {
    await openSetup({ id: 'bob', leader: false });
    expect(screen.getByTestId('other-setup').dataset['leader']).toBe('false');
    expect(screen.queryByTestId('room-close')).toBeNull();
  });

  it('mounts nothing of Magic’s: no match rules, no deck chooser, no table skeleton', async () => {
    await openSetup({ id: 'alice', leader: true });
    expect(screen.getByTestId('other-game')).toBeTruthy();
    for (const id of ['match-rules', 'deck-mine', 'deck-skeleton', 'room-skeleton', 'constructed-mode', 'room-missing', 'magic-room-screen']) expect(screen.queryByTestId(id), id).toBeNull();
    expect(magic.loads).toBe(0);
  });
});

describe('a room Magic plays, or one the route cannot name', () => {
  it('is read once by the route and then only by its own screen: no read per ping from the route', async () => {
    const view = roomOf('constructed-1v1');
    const get = vi.fn(() => Promise.resolve(view));
    const feed = pingFeed();
    const rooms = stub<RoomsClient>({ get });
    open(rooms, feed);
    await settle();
    expect(screen.getByTestId('magic-room-screen')).toBeTruthy();
    const handed = magic.props.at(-1)!;
    expect(handed['roomId']).toBe(ROOM_ID);
    expect(handed['initial'], 'the record the route read is its first paint').toBe(view);
    expect(handed['rooms']).toBe(rooms);
    expect(handed['feed']).toBe(feed);

    feed.ping();
    feed.ping();
    await settle();
    expect(get).toHaveBeenCalledTimes(1);
    expect(feed.follows, 'the route follows nothing').toBe(0);
  });

  it('lands on Magic’s screen when the room is not there, with no record to hand it', async () => {
    open(stub<RoomsClient>({ get: () => Promise.resolve(null) }));
    await settle();
    expect(screen.getByTestId('magic-room-screen')).toBeTruthy();
    expect(magic.props.at(-1)?.['initial']).toBeUndefined();
  });

  it('lands on Magic’s screen when the read fails, which says why with its own reads', async () => {
    open(stub<RoomsClient>({ get: () => Promise.reject(new Error('Could not reach the server.')) }));
    await settle();
    expect(screen.getByTestId('magic-room-screen')).toBeTruthy();
    expect(magic.props.at(-1)?.['initial']).toBeUndefined();
    expect(screen.queryByTestId('room-name')).toBeNull();
  });
});

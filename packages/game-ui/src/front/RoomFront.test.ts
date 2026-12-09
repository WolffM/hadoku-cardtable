// @vitest-environment jsdom
/*
 * The front-page module's own contract: the list is its one element (no nav, nothing before its
 * section), and the create dialog is `Modal` with this module's panel class.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

// RoomFront's own `playRole('ui.select')` on Create-room-open/submit/deny needs a registered
// `Sound` instance (`../composition.tsx`'s own job in a real app); this file tests RoomFront in
// isolation, so it stubs the one function RoomFront.tsx actually imports from it rather than
// wiring a whole role registry and sound client just to open the dialog in a test.
vi.mock('../sound/index.ts', () => ({ playRole: () => undefined }));

import { RoomFront, type RoomFrontClient, type RoomFrontFeed, type RoomFrontGameType, type RoomFrontRoom } from './RoomFront.tsx';
import { FALLBACK_MS } from '../rooms/feed.ts';

/** The pings `RoomFront` reads the list on, in place of the page's feed socket: a test pings by hand. */
function pings(): RoomFrontFeed & { targets: unknown[]; ping: () => void } {
  const following = new Set<() => void>();
  const targets: unknown[] = [];
  return {
    targets,
    subscribe(target, onPing) {
      targets.push(target);
      const heard = (): void => onPing('changed');
      following.add(heard);
      return () => following.delete(heard);
    },
    ping: () => {
      for (const heard of [...following]) heard();
    },
  };
}

afterEach(cleanup);

interface ToyRoom extends RoomFrontRoom {
  view: RoomFrontRoom['view'];
}

function toyClient(rooms: ToyRoom[] = []): RoomFrontClient<ToyRoom> {
  return {
    list: () => Promise.resolve({ rooms }),
    create: () => Promise.reject(new Error('not used in this test')),
    join: () => Promise.reject(new Error('not used in this test')),
  };
}

describe('RoomFront', () => {
  it('draws no nav and nothing before its section: the list is its one element', async () => {
    const { container } = render(
      createElement(RoomFront<ToyRoom>, {
        rooms: toyClient(),
        gameTypes: [{ id: 'toy', label: 'Toy' }],
        onOpenRoom: () => undefined,
        feed: pings(),
      }),
    );
    await waitFor(() => expect(screen.getByTestId('rooms-empty')).toBeTruthy());

    expect(container.querySelector('nav')).toBeNull();
    expect(container.children).toHaveLength(1);
    expect(screen.getByTestId('rooms')).toBe(container.firstElementChild);
  });
});

describe('createPanelClassName', () => {
  it("is this module's own styled block, and a caller's own classes are added to it, never in its place", async () => {
    const { unmount } = render(
      createElement(RoomFront<ToyRoom>, {
        rooms: toyClient(),
        gameTypes: [{ id: 'toy', label: 'Toy' }],
        onOpenRoom: () => undefined,
        feed: pings(),
      }),
    );
    await waitFor(() => expect(screen.getByTestId('rooms-empty')).toBeTruthy());
    screen.getByTestId('room-create-open').click();
    await waitFor(() => expect(screen.getByTestId('room-create')).toBeTruthy());
    expect(screen.getByTestId('room-create').className).toBe('ct-modal__panel room-front-create');
    unmount();

    render(
      createElement(RoomFront<ToyRoom>, {
        rooms: toyClient(),
        gameTypes: [{ id: 'toy', label: 'Toy' }],
        onOpenRoom: () => undefined,
        createPanelClassName: 'ct-surface ct-panel',
        feed: pings(),
      }),
    );
    await waitFor(() => expect(screen.getByTestId('rooms-empty')).toBeTruthy());
    screen.getByTestId('room-create-open').click();
    await waitFor(() => expect(screen.getByTestId('room-create')).toBeTruthy());
    expect(screen.getByTestId('room-create').className).toBe('ct-modal__panel room-front-create ct-surface ct-panel');
  });
});

describe('the create form’s game type', () => {
  async function openCreate(gameTypes: { id: string; label: string }[]): Promise<void> {
    render(createElement(RoomFront<ToyRoom>, { rooms: toyClient(), gameTypes, onOpenRoom: () => undefined, feed: pings() }));
    await waitFor(() => expect(screen.getByTestId('rooms-empty')).toBeTruthy());
    screen.getByTestId('room-create-open').click();
    await waitFor(() => expect(screen.getByTestId('room-create')).toBeTruthy());
  }

  it('is not asked when the game has one room type', async () => {
    await openCreate([{ id: 'toy', label: 'Toy' }]);
    expect(screen.queryByText('Game type')).toBeNull();
    expect(screen.queryByTestId('room-create-type-toy')).toBeNull();
  });

  it('is a radio when there is a choice', async () => {
    await openCreate([
      { id: 'toy', label: 'Toy' },
      { id: 'other', label: 'Other' },
    ]);
    expect(screen.getByTestId('room-create-type-toy')).toBeTruthy();
    expect(screen.getByTestId('room-create-type-other')).toBeTruthy();
  });
});

describe('the site’s hosted games', () => {
  const KINDS = [
    { id: 'toy', label: 'Toy' },
    { id: 'other', label: 'Other' },
  ];
  const HOSTED: readonly RoomFrontGameType[] = [{ id: 'relay-toy', label: 'Relay Toy' }];
  const hostedRoom: ToyRoom = {
    id: 'r-h',
    name: 'Hosted',
    gameType: 'relay-toy',
    locked: false,
    members: [],
    you: { id: 'me' },
    view: { seatsFilled: 0, seatsCapacity: 2, state: { key: 'lobby', label: 'Lobby', detail: null }, primaryAction: 'Join', extraWatch: false },
  };
  /** A read the test answers by hand; a card is named from what it answered, as a game's own cards are. */
  function heldRead() {
    const named = new Map<string, string>();
    const read = { calls: 0, land: (): void => undefined };
    const load = (): Promise<readonly RoomFrontGameType[]> => {
      read.calls += 1;
      return new Promise((resolve) => {
        read.land = () => {
          for (const g of HOSTED) named.set(g.id, g.label);
          resolve(HOSTED);
        };
      });
    };
    const rowExtras = (room: ToyRoom) => ({ modeChip: createElement('span', { 'data-testid': 'mode' }, named.get(room.gameType) ?? room.gameType) });
    return { read, load, rowExtras };
  }
  const kindsOffered = (): (string | null)[] => [...document.querySelectorAll('[data-testid^="room-create-type-"]')].map((el) => el.getAttribute('data-testid'));
  async function openCreate(): Promise<void> {
    screen.getByTestId('room-create-open').click();
    await waitFor(() => expect(screen.getByTestId('room-create')).toBeTruthy());
  }

  it('with `offer`: the radio lists the caller’s kinds and then the list’s, and a hosted room’s card is named once the list lands', async () => {
    const { read, load, rowExtras } = heldRead();
    render(createElement(RoomFront<ToyRoom>, { rooms: toyClient([hostedRoom]), gameTypes: KINDS, onOpenRoom: () => undefined, rowExtras, hostedGames: { offer: true, load }, feed: pings() }));
    expect((await screen.findByTestId('mode')).textContent).toBe('relay-toy');
    await act(async () => read.land());
    expect(screen.getByTestId('mode').textContent).toBe('Relay Toy');
    await openCreate();
    expect(kindsOffered()).toEqual(['room-create-type-toy', 'room-create-type-other', 'room-create-type-relay-toy']);
  });

  it('without `offer`, none: the list is read for the cards alone', async () => {
    const { read, load, rowExtras } = heldRead();
    render(createElement(RoomFront<ToyRoom>, { rooms: toyClient([hostedRoom]), gameTypes: KINDS, onOpenRoom: () => undefined, rowExtras, hostedGames: { offer: false, load }, feed: pings() }));
    await screen.findByTestId('mode');
    await act(async () => read.land());
    expect(screen.getByTestId('mode').textContent).toBe('Relay Toy');
    await openCreate();
    expect(kindsOffered()).toEqual(['room-create-type-toy', 'room-create-type-other']);
    expect(read.calls).toBe(1);
  });

  it('absent, nothing is read', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in this test'));
    render(createElement(RoomFront<ToyRoom>, { rooms: toyClient(), gameTypes: KINDS, onOpenRoom: () => undefined, feed: pings() }));
    await waitFor(() => expect(screen.getByTestId('rooms-empty')).toBeTruthy());
    await openCreate();
    expect(kindsOffered()).toEqual(['room-create-type-toy', 'room-create-type-other']);
    expect(fetched.mock.calls.filter(([url]) => String(url).includes('external-games'))).toEqual([]);
    fetched.mockRestore();
  });
});

describe('the list follows the page’s room feed', () => {
  it('by default: it reads the list again on every ping, with no timer of its own', async () => {
    const feed = pings();
    let reads = 0;
    const rooms: RoomFrontClient<ToyRoom> = { ...toyClient(), list: () => ((reads += 1), Promise.resolve({ rooms: [] })) };
    render(createElement(RoomFront<ToyRoom>, { rooms, gameTypes: [{ id: 'toy', label: 'Toy' }], onOpenRoom: () => undefined, feed }));
    await waitFor(() => expect(screen.getByTestId('rooms-empty')).toBeTruthy());
    expect(feed.targets).toEqual(['list']);
    expect(reads).toBe(1);
    feed.ping();
    await waitFor(() => expect(reads).toBe(2));
  });

  it('a visible list reads again after `FALLBACK_MS`, not sooner', async () => {
    vi.useFakeTimers();
    try {
      let reads = 0;
      const rooms: RoomFrontClient<ToyRoom> = { ...toyClient(), list: () => ((reads += 1), Promise.resolve({ rooms: [] })) };
      render(createElement(RoomFront<ToyRoom>, { rooms, gameTypes: [{ id: 'toy', label: 'Toy' }], onOpenRoom: () => undefined, feed: pings() }));
      expect(reads).toBe(1);
      await act(async () => vi.advanceTimersByTime(FALLBACK_MS - 1));
      expect(reads).toBe(1);
      await act(async () => vi.advanceTimersByTime(1));
      expect(reads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a read answered after a newer one changes nothing: the newer list stays, never marked stale', async () => {
    const held: ((answer: { rooms: ToyRoom[] } | Error) => void)[] = [];
    const rooms: RoomFrontClient<ToyRoom> = {
      ...toyClient(),
      list: () => new Promise((resolve, reject) => held.push((answer) => (answer instanceof Error ? reject(answer) : resolve(answer)))),
    };
    const feed = pings();
    const row = (id: string): ToyRoom => ({
      id,
      name: id,
      gameType: 'toy',
      locked: false,
      members: [],
      you: { id: 'me' },
      view: { seatsFilled: 0, seatsCapacity: 2, state: { key: 'lobby', label: 'Lobby', detail: null }, primaryAction: 'Join', extraWatch: false },
    });
    render(createElement(RoomFront<ToyRoom>, { rooms, gameTypes: [{ id: 'toy', label: 'Toy' }], onOpenRoom: () => undefined, feed }));
    expect(held).toHaveLength(1);
    act(() => feed.ping());
    expect(held).toHaveLength(2);
    await act(async () => held[1]!({ rooms: [row('r-new-1'), row('r-new-2')] }));
    await waitFor(() => expect(screen.getAllByTestId('room-row')).toHaveLength(2));
    await act(async () => held[0]!({ rooms: [row('r-old')] }));
    expect(screen.getAllByTestId('room-row')).toHaveLength(2);
    expect(screen.queryByTestId('rooms-stale')).toBeNull();
  });
});

describe('a row’s own colours', () => {
  it('are the game’s custom properties, set on the row itself', async () => {
    const vars = { '--room-front-tint': 'var(--c-green)', '--room-front-dot': 'var(--color-primary)' } as const;
    const room: ToyRoom = {
      id: 'r-1',
      name: 'One',
      gameType: 'toy',
      locked: false,
      members: [],
      you: { id: 'me' },
      view: { seatsFilled: 0, seatsCapacity: 2, state: { key: 'drafting', label: 'Drafting', detail: null }, primaryAction: 'Join', extraWatch: false },
    };
    render(
      createElement(RoomFront<ToyRoom>, {
        rooms: toyClient([room]),
        gameTypes: [{ id: 'toy', label: 'Toy' }],
        onOpenRoom: () => undefined,
        rowExtras: () => ({ vars }),
        feed: pings(),
      }),
    );
    const row = await screen.findByTestId('room-row');
    expect(row.style.getPropertyValue('--room-front-tint')).toBe(vars['--room-front-tint']);
    expect(row.style.getPropertyValue('--room-front-dot')).toBe(vars['--room-front-dot']);
  });
});

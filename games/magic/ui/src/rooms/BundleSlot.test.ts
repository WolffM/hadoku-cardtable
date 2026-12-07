// @vitest-environment jsdom
/*
 * BundleSlot's own proof: a stub bundle module mounts and receives the context, an update
 * reaches it on a seat change (never a remount), it unmounts on leave, and a bundle that throws
 * is reported through the error UI rather than crashing the render.
 *
 * `.test.ts`, not `.test.tsx` — the root vitest config globs `apps/*\/src/**\/*.test.ts`, so
 * `createElement` stands in for JSX here (see `chrome/theme-agreement.test.ts`, which explains
 * the same constraint).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HadokuThemeProvider, type HadokuThemeValue } from '@wolffm/themes';
import { setMotionChoices } from '@hadoku/ui-shell/motion';
import { getLevel, setMuted } from '@hadoku/ui-shell/sound';

import type { Who } from '@hadoku/game-ui/room/whoami.ts';

let who: Who | null | 'pending' = { userId: 'u1', tier: 'friend', edgeTier: 'friend', name: 'Ann' };
vi.mock('@hadoku/game-ui/room/whoami.ts', () => ({ useWhoami: () => who }));

/** `relayChannelCalls`: every `openRelayChannel`/`close()` call, so a test can assert on the
 *  room this file opened a channel for and that unmounting disposed it — a real socket is
 *  `relay-channel.test.ts`'s own job, not this component's. */
type WinnersHandler = (winners: readonly number[] | null) => void;
type FactsHandler = (facts: unknown) => void;
type RoleHandler = (role: 'elsewhere') => void;
const relayChannelCalls: { matchId: string; closed: boolean; ended: Set<WinnersHandler>; result: Set<WinnersHandler>; connection: Set<FactsHandler>; role: Set<RoleHandler>; playedHere: number; seated: (number | null)[] }[] = [];
vi.mock('@hadoku/game-ui/rooms/relay-channel.ts', () => ({
  openRelayChannel: (matchId: string) => {
    const entry = { matchId, closed: false, ended: new Set<WinnersHandler>(), result: new Set<WinnersHandler>(), connection: new Set<FactsHandler>(), role: new Set<RoleHandler>(), playedHere: 0, seated: [] as (number | null)[] };
    relayChannelCalls.push(entry);
    return {
      send: vi.fn(),
      on: () => () => {},
      onEnded: (handler: (winners: readonly number[] | null) => void) => {
        entry.ended.add(handler);
        return () => entry.ended.delete(handler);
      },
      onResult: (handler: WinnersHandler) => {
        entry.result.add(handler);
        return () => entry.result.delete(handler);
      },
      onConnection: (handler: FactsHandler) => {
        entry.connection.add(handler);
        return () => entry.connection.delete(handler);
      },
      onRole: (handler: RoleHandler) => {
        entry.role.add(handler);
        return () => entry.role.delete(handler);
      },
      playHere: () => {
        entry.playedHere += 1;
      },
      seated: (seat: number | null) => entry.seated.push(seat),
      close: () => {
        entry.closed = true;
      },
    };
  },
}));

// Hoisted above the mocked imports above it resolves, so both mocks are in place before
// BundleSlot (and its imports of `../room/whoami.ts` and `./relay-channel.ts`) load.
import { BundleSlot } from '@hadoku/game-ui/rooms/BundleSlot.tsx';
import type { RoomViewBase } from '@hadoku/game-ui/rooms/game-setup.ts';
import { calls as fixtureCalls } from '@hadoku/game-ui/rooms/bundle-slot.fixture.ts';
import type { GameBundleContext } from '@wolffm/rooms-protocol';


// `BundleSlot` resolves `src` by dynamic `import()` relative to ITS OWN file, the directory its
// fixture lives in (`@hadoku/game-ui/rooms/`) — so a bare relative specifier is what `BundleSlot` receives:
// no `import.meta.url`/URL wrapping, which this vitest config's module runner does not accept on
// a dynamic `import()` (it is served over an internal http: origin, and Node's loader accepts
// only file:/data: URLs there).
const BUNDLE_SRC = './bundle-slot.fixture.ts';
const fixture = { calls: fixtureCalls };

function themeValue(theme: string): HadokuThemeValue {
  return {
    theme,
    setTheme: () => undefined,
    themeFamilies: [],
    getThemeIcon: () => null,
    isDarkTheme: false,
    isThemeReady: true,
    isInitialThemeLoad: false,
  };
}

/** Every member seated, in join order, unless `overrides.seats` says otherwise. */
function aView(members: RoomViewBase['members'], overrides: Partial<RoomViewBase> = {}): RoomViewBase {
  return { id: 'room-a', name: 'Test room', gameType: 'plain-bundle-test', members, seats: members.map((m) => m.id), you: { id: 'u1', leader: false }, ...overrides };
}

function renderSlot(props: { view: RoomViewBase | null; me: { userId: string; isLeader: boolean }; relay?: boolean; onLive?: (live: boolean) => void; onClose?: () => void }) {
  return render(
    createElement(HadokuThemeProvider, {
      value: themeValue('dark'),
      children: createElement(BundleSlot, { src: BUNDLE_SRC, ...props }),
    }),
  );
}

beforeEach(() => {
  fixture.calls.length = 0;
  relayChannelCalls.length = 0;
  who = { userId: 'u1', tier: 'friend', edgeTier: 'friend', name: 'Ann' };
});

afterEach(() => {
  cleanup();
  setMotionChoices({});
  setMuted(false);
});

describe('BundleSlot', () => {
  it('mounts the bundle with roomKey, identity, theme, isLeader and match', async () => {
    const members = [{ id: 'u1', name: 'u1' }, { id: 'u2', name: 'u2' }];
    renderSlot({ view: aView(members), me: { userId: 'u1', isLeader: true } });

    await waitFor(() => expect(fixture.calls.length).toBeGreaterThan(0));
    const first = fixture.calls[0] as ['mount', GameBundleContext];
    expect(first[0]).toBe('mount');
    const ctx = first[1];
    expect(ctx.roomKey).toBe('room-a');
    expect(ctx.identity).toEqual({ userId: 'u1', userType: 'friend', name: 'Ann' });
    expect(ctx.theme).toBe('dark');
    expect(ctx.isLeader).toBe(true);
    expect(ctx.match).toEqual({
      id: 'room-a',
      seat: 0,
      seats: [
        { seat: 0, userId: 'u1', name: 'u1' },
        { seat: 1, userId: 'u2', name: 'u2' },
      ],
    });
  });

  it("carries a seated member's own character to the bundle's match roster, and leaves the key off a member with none (bm1-BR's regression)", async () => {
    const members = [{ id: 'u1', name: 'Ann', avatarId: 'mage' }, { id: 'u2', name: 'Bob' }];
    renderSlot({ view: aView(members), me: { userId: 'u1', isLeader: true } });

    await waitFor(() => expect(fixture.calls.length).toBeGreaterThan(0));
    const ctx = (fixture.calls[0] as ['mount', GameBundleContext])[1];
    expect(ctx.match).toEqual({
      id: 'room-a',
      seat: 0,
      seats: [
        { seat: 0, userId: 'u1', name: 'Ann', sprite: 'mage' },
        { seat: 1, userId: 'u2', name: 'Bob' },
      ],
    });
  });

  it("tells a member the room seats nowhere that they watch: a third member of a two-seat room is no seat, and the seats are the room's", async () => {
    who = { userId: 'u3', tier: 'friend', edgeTier: 'friend', name: 'Cat' };
    const members = [{ id: 'u1', name: 'Ann' }, { id: 'u2', name: 'Bob' }, { id: 'u3', name: 'Cat' }];
    renderSlot({ view: aView(members, { seats: ['u1', 'u2'], you: { id: 'u3', leader: false } }), me: { userId: 'u3', isLeader: false } });

    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'mount')).toBe(true));
    const mounted = fixture.calls.find((c) => c[0] === 'mount') as ['mount', GameBundleContext];
    expect(mounted[1].match).toEqual({
      id: 'room-a',
      seat: null,
      seats: [
        { seat: 0, userId: 'u1', name: 'Ann' },
        { seat: 1, userId: 'u2', name: 'Bob' },
      ],
    });
  });

  it('numbers seats by the room, not by join order: a member keeps the seat they hold, and an open seat is left out', async () => {
    const members = [{ id: 'u1', name: 'Ann' }, { id: 'u2', name: 'Bob' }];
    renderSlot({ view: aView(members, { seats: [null, 'u1'] }), me: { userId: 'u1', isLeader: false } });

    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'mount')).toBe(true));
    const mounted = fixture.calls.find((c) => c[0] === 'mount') as ['mount', GameBundleContext];
    expect(mounted[1].match).toEqual({
      id: 'room-a',
      seat: 1,
      seats: [{ seat: 1, userId: 'u1', name: 'Ann' }],
    });
  });

  it('sends an update (not a remount) when the member list changes', async () => {
    const { rerender } = renderSlot({ view: aView([{ id: 'u1', name: 'u1' }]), me: { userId: 'u1', isLeader: false } });
    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'mount')).toBe(true));

    rerender(
      createElement(HadokuThemeProvider, {
        value: themeValue('dark'),
        children: createElement(BundleSlot, {
          src: BUNDLE_SRC,
          view: aView([{ id: 'u1', name: 'u1' }, { id: 'u2', name: 'u2' }]),
          me: { userId: 'u1', isLeader: false },
        }),
      }),
    );

    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'update')).toBe(true));
    const update = fixture.calls.find((c) => c[0] === 'update') as ['update', GameBundleContext];
    expect(update[1].match).toEqual({
      id: 'room-a',
      seat: 0,
      seats: [
        { seat: 0, userId: 'u1', name: 'u1' },
        { seat: 1, userId: 'u2', name: 'u2' },
      ],
    });
    expect(fixture.calls.filter((c) => c[0] === 'mount')).toHaveLength(1);
  });

  it('unmounts the bundle when the component unmounts', async () => {
    const { unmount } = renderSlot({ view: aView([{ id: 'u1', name: 'u1' }]), me: { userId: 'u1', isLeader: false } });
    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'mount')).toBe(true));

    unmount();

    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'unmount')).toBe(true));
  });

  it('reports a bundle that throws through its own error UI, without crashing the render', async () => {
    renderSlot({ view: aView([{ id: 'u1', name: 'u1' }], { id: 'throw' }), me: { userId: 'u1', isLeader: false } });

    await waitFor(() => expect(screen.getByTestId('room-bundle-slot-error')).toBeTruthy());
    expect(screen.getByTestId('room-bundle-slot-error').textContent).toBe('the game failed to start: mount exploded');
  });

  it('renders an empty slot and mounts nothing while the view has not resolved', () => {
    // No wait: with `view: null` nothing is ever scheduled to load the bundle (the mount effect
    // sees a null context and no-ops), so there is no later state for a `waitFor` to wait on —
    // `render` itself (wrapped in `act` by testing-library) already flushes that effect.
    renderSlot({ view: null, me: { userId: '', isLeader: false } });

    expect(fixture.calls).toEqual([]);
    expect(screen.getByTestId('room-bundle-slot')).toBeTruthy();
  });
});

/** `ctx.setLive`, read structurally: the pinned rooms-protocol has no such field yet (`BundleSlot.tsx`'s `GameBundleContextWithLive`). */
function setLiveOf(ctx: GameBundleContext): (live: boolean) => void {
  const setLive = (ctx as GameBundleContext & { setLive?: (live: boolean) => void }).setLive;
  if (setLive === undefined) throw new Error('ctx has no setLive');
  return setLive;
}

describe("BundleSlot's ctx.setLive and ctx.close (the room steps aside while a match is live)", () => {
  async function mounted(): Promise<GameBundleContext> {
    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'mount')).toBe(true));
    return (fixture.calls.find((c) => c[0] === 'mount') as ['mount', GameBundleContext])[1];
  }

  it("passes the bundle's setLive up as onLive, both ways", async () => {
    const onLive = vi.fn();
    renderSlot({ view: aView([{ id: 'u1', name: 'u1' }]), me: { userId: 'u1', isLeader: false }, onLive });
    const ctx = await mounted();

    act(() => setLiveOf(ctx)(true));
    expect(onLive).toHaveBeenLastCalledWith(true);
    act(() => setLiveOf(ctx)(false));
    expect(onLive).toHaveBeenLastCalledWith(false);
  });

  it('says not live when the bundle unmounts, and ignores a setLive(true) that arrives after', async () => {
    const onLive = vi.fn();
    const { unmount } = renderSlot({ view: aView([{ id: 'u1', name: 'u1' }]), me: { userId: 'u1', isLeader: false }, onLive });
    const ctx = await mounted();
    act(() => setLiveOf(ctx)(true));
    onLive.mockClear();

    unmount();
    expect(onLive.mock.calls).toEqual([[false]]);
    // A bundle on its way out that still says live must not hide the room's chrome for good.
    setLiveOf(ctx)(true);
    expect(onLive.mock.calls).toEqual([[false]]);
  });

  it("says not live when the next relay match mounts the bundle afresh", async () => {
    const onLive = vi.fn();
    renderSlot({ view: aView([{ id: 'u1', name: 'u1' }], { id: 'room-relay', gameType: 'relay-room-test' }), me: { userId: 'u1', isLeader: true }, relay: true, onLive });
    await waitFor(() => expect(relayChannelCalls[0]?.ended.size).toBe(1));
    const ctx = await mounted();
    act(() => setLiveOf(ctx)(true));
    onLive.mockClear();

    act(() => {
      for (const handler of relayChannelCalls[0]!.ended) handler([0]);
    });
    await waitFor(() => expect(fixture.calls.filter((c) => c[0] === 'mount')).toHaveLength(2));
    expect(onLive.mock.calls).toEqual([[false]]);
  });

  it('closes through the latest onClose, and a fresh onClose or onLive is no context change for the bundle', async () => {
    const first = vi.fn();
    const view = aView([{ id: 'u1', name: 'u1' }]);
    const me = { userId: 'u1', isLeader: false };
    const { rerender } = renderSlot({ view, me, onClose: first, onLive: () => {} });
    const ctx = await mounted();

    const second = vi.fn();
    rerender(
      createElement(HadokuThemeProvider, {
        value: themeValue('dark'),
        children: createElement(BundleSlot, { src: BUNDLE_SRC, view, me, onClose: second, onLive: () => {} }),
      }),
    );
    expect(fixture.calls.filter((c) => c[0] === 'update')).toEqual([]);

    ctx.close();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe("BundleSlot's ctx.channel (a runtime: 'relay' room)", () => {
  it("opens a relay channel for the room and hands it to the bundle as ctx.channel, once attached", async () => {
    const members = [{ id: 'u1', name: 'u1' }, { id: 'u2', name: 'u2' }];
    renderSlot({ view: aView(members, { id: 'room-relay', gameType: 'relay-room-test' }), me: { userId: 'u1', isLeader: true }, relay: true });

    await waitFor(() => expect(relayChannelCalls).toMatchObject([{ matchId: 'room-relay', closed: false }]));
    // Whichever call carries it first: `mountGameBundle` applies any `update()` that lands while
    // its dynamic `import()` is still in flight to the mount itself (`@hadoku/rooms-client`'s own
    // `mountedCtx`/`latest`), so the channel — attached moments after the first render — often
    // reaches the bundle's own `mount()` rather than a separate `update()`.
    await waitFor(() => expect(fixture.calls.some((c) => (c[1] as GameBundleContext | undefined)?.channel !== undefined)).toBe(true));
    const withChannel = fixture.calls.find((c) => (c[1] as GameBundleContext | undefined)?.channel !== undefined) as [string, GameBundleContext];
    expect(withChannel[1].channel).toBeDefined();
  });

  it("shows the host's result under the game, naming the winners by the bundle's own seat numbers", async () => {
    const members = [{ id: 'u1', name: 'Ann' }, { id: 'u2', name: 'Bob' }];
    renderSlot({ view: aView(members, { id: 'room-relay', gameType: 'relay-room-test' }), me: { userId: 'u1', isLeader: true }, relay: true });
    await waitFor(() => expect(relayChannelCalls[0]?.result.size).toBe(1));
    expect(screen.queryByTestId('room-bundle-result')).toBeNull();

    act(() => {
      for (const handler of relayChannelCalls[0]!.result) handler([1]);
    });
    const result = await screen.findByTestId('room-bundle-result');
    expect(result.textContent).toBe('Bob won');
    expect(result.getAttribute('data-winners')).toBe('1');

    // The next match under way: the channel clears the result, and the slot drops it.
    act(() => {
      for (const handler of relayChannelCalls[0]!.result) handler(null);
    });
    expect(screen.queryByTestId('room-bundle-result')).toBeNull();
  });

  it('mounts the bundle afresh, on the same channel, for the next match once one ends', async () => {
    const members = [{ id: 'u1', name: 'Ann' }, { id: 'u2', name: 'Bob' }];
    renderSlot({ view: aView(members, { id: 'room-relay', gameType: 'relay-room-test' }), me: { userId: 'u1', isLeader: true }, relay: true });
    await waitFor(() => expect(relayChannelCalls[0]?.ended.size).toBe(1));
    await waitFor(() => expect(fixture.calls.filter((c) => c[0] === 'mount')).toHaveLength(1));

    act(() => {
      for (const handler of relayChannelCalls[0]!.ended) handler([0]);
      for (const handler of relayChannelCalls[0]!.result) handler([0]);
    });
    await waitFor(() => expect(fixture.calls.filter((c) => c[0] === 'mount')).toHaveLength(2));
    expect(fixture.calls.filter((c) => c[0] === 'unmount')).toHaveLength(1);
    const mounts = fixture.calls.filter((c): c is ['mount', GameBundleContext] => c[0] === 'mount');
    expect(mounts[1]![1].channel).toBeDefined();
    expect(relayChannelCalls).toHaveLength(1);
    expect(relayChannelCalls[0]!.closed).toBe(false);
    expect(screen.getByTestId('room-bundle-result').textContent).toBe('Ann won');
  });

  it("tells the channel the viewer's seat, and again once the room seats a viewer it had not", async () => {
    who = { userId: 'u2', tier: 'friend', edgeTier: 'friend', name: 'Bob' };
    const me = { userId: 'u2', isLeader: false };
    const members = [{ id: 'u1', name: 'Ann' }, { id: 'u2', name: 'Bob' }];
    const before = aView(members, { id: 'room-relay', gameType: 'relay-room-test', seats: ['u1'], you: { id: 'u2', leader: false } });
    const { rerender } = renderSlot({ view: before, me, relay: true });
    await waitFor(() => expect(relayChannelCalls[0]?.seated).toEqual([null]));

    rerender(
      createElement(HadokuThemeProvider, {
        value: themeValue('dark'),
        children: createElement(BundleSlot, { src: BUNDLE_SRC, view: { ...before, seats: ['u1', 'u2'] }, me, relay: true }),
      }),
    );
    await waitFor(() => expect(relayChannelCalls[0]?.seated).toEqual([null, 1]));
    expect(relayChannelCalls).toHaveLength(1);
  });

  it('closes the channel on unmount', async () => {
    const { unmount } = renderSlot({ view: aView([{ id: 'u1', name: 'u1' }], { id: 'room-relay', gameType: 'relay-room-test' }), me: { userId: 'u1', isLeader: false }, relay: true });
    await waitFor(() => expect(relayChannelCalls).toHaveLength(1));

    unmount();

    expect(relayChannelCalls[0]).toMatchObject({ matchId: 'room-relay', closed: true });
  });

  it("says when a relay game's connection drops, over the game, and an own-server game's connection is its own", async () => {
    const members = [{ id: 'u1', name: 'Ann' }, { id: 'u2', name: 'Bob' }];
    const relayView = aView(members, { id: 'room-relay', gameType: 'relay-room-test' });
    const me = { userId: 'u1', isLeader: true };
    const { rerender } = renderSlot({ view: relayView, me, relay: true });
    await waitFor(() => expect(relayChannelCalls[0]?.connection.size).toBe(1));
    expect(screen.queryByTestId('connection')).toBeNull();

    const dropped = { connected: false, everConnected: true, serverUpdating: false, joins: 1, applied: 0, appliedAtLastJoin: 0, resyncPending: false, seatId: null, lastVerdict: null };
    act(() => {
      for (const handler of relayChannelCalls[0]!.connection) handler(dropped);
    });
    expect(screen.getByTestId('connection').dataset.phase).toBe('offline');

    // The same slot, its game turning out to bring its own server: the relay's word goes with the relay.
    rerender(
      createElement(HadokuThemeProvider, {
        value: themeValue('dark'),
        children: createElement(BundleSlot, { src: BUNDLE_SRC, view: relayView, me, relay: false }),
      }),
    );
    expect(relayChannelCalls[0]!.closed).toBe(true);
    expect(screen.queryByTestId('connection')).toBeNull();
  });

  it("covers the game with the session's taken question when a newer tab takes the seat, with no connection banner, and Play here takes it back", async () => {
    const members = [{ id: 'u1', name: 'Ann' }, { id: 'u2', name: 'Bob' }];
    renderSlot({ view: aView(members, { id: 'room-relay', gameType: 'relay-room-test' }), me: { userId: 'u1', isLeader: true }, relay: true });
    await waitFor(() => expect(relayChannelCalls[0]?.role.size).toBe(1));
    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'mount')).toBe(true));
    expect(screen.queryByTestId('session-taken')).toBeNull();

    const dropped = { connected: false, everConnected: true, serverUpdating: false, joins: 1, applied: 0, appliedAtLastJoin: 0, resyncPending: false, seatId: null, lastVerdict: null };
    act(() => {
      for (const handler of relayChannelCalls[0]!.role) handler('elsewhere');
      for (const handler of relayChannelCalls[0]!.connection) handler(dropped);
    });
    expect(screen.getByTestId('session-taken').textContent).toContain('Open in another tab');
    expect(screen.queryByTestId('connection')).toBeNull();

    fireEvent.click(screen.getByTestId('session-take-back'));
    expect(relayChannelCalls[0]!.playedHere).toBe(1);
    expect(screen.queryByTestId('session-taken')).toBeNull();
    expect(fixture.calls.filter((c) => c[0] === 'mount')).toHaveLength(1);
  });

  it('never opens a channel for an ordinary (non-relay) game type', async () => {
    renderSlot({ view: aView([{ id: 'u1', name: 'u1' }]), me: { userId: 'u1', isLeader: false } });
    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'mount')).toBe(true));

    expect(relayChannelCalls).toEqual([]);
    const mounted = fixture.calls.find((c) => c[0] === 'mount') as ['mount', GameBundleContext];
    expect(mounted[1].channel).toBeUndefined();
  });

  it("at most one channel is ever live: moving to a different relay room closes the first BEFORE the second opens, never both at once", async () => {
    const { rerender } = renderSlot({ view: aView([{ id: 'u1', name: 'u1' }], { id: 'room-relay-1', gameType: 'relay-room-test' }), me: { userId: 'u1', isLeader: false }, relay: true });
    await waitFor(() => expect(relayChannelCalls).toHaveLength(1));
    expect(relayChannelCalls[0]).toMatchObject({ matchId: 'room-relay-1', closed: false });

    rerender(
      createElement(HadokuThemeProvider, {
        value: themeValue('dark'),
        children: createElement(BundleSlot, {
          src: BUNDLE_SRC,
          view: aView([{ id: 'u1', name: 'u1' }], { id: 'room-relay-2', gameType: 'relay-room-test' }),
          me: { userId: 'u1', isLeader: false },
          relay: true,
        }),
      }),
    );

    await waitFor(() => expect(relayChannelCalls).toHaveLength(2));
    // The FIRST room's channel is closed; never two live channels for one slot at once.
    expect(relayChannelCalls[0]).toMatchObject({ matchId: 'room-relay-1', closed: true });
    expect(relayChannelCalls[1]).toMatchObject({ matchId: 'room-relay-2', closed: false });
  });
});

describe("BundleSlot's ctx.prefs (the player's motion and sound switches)", () => {
  const prefsOf = (ctx: GameBundleContext): unknown => (ctx as GameBundleContext & { prefs?: unknown }).prefs;

  it('tells the bundle the switches at mount, and each change through update(), never a remount', async () => {
    renderSlot({ view: aView([{ id: 'u1', name: 'u1' }]), me: { userId: 'u1', isLeader: false } });
    await waitFor(() => expect(fixture.calls.some((c) => c[0] === 'mount')).toBe(true));
    const mounted = (fixture.calls.find((c) => c[0] === 'mount') as ['mount', GameBundleContext])[1];
    const level = getLevel('volume');
    expect(prefsOf(mounted)).toEqual({ motion: { cardMotion: true, screenShake: true, ambientMotion: true }, muted: false, level });

    act(() => setMotionChoices({ screenShake: false }));
    await waitFor(() => expect(fixture.calls.filter((c) => c[0] === 'update').map((c) => prefsOf(c[1] as GameBundleContext))).toContainEqual({ motion: { cardMotion: true, screenShake: false, ambientMotion: true }, muted: false, level }));

    act(() => setMuted(true));
    await waitFor(() => expect(fixture.calls.filter((c) => c[0] === 'update').map((c) => prefsOf(c[1] as GameBundleContext))).toContainEqual({ motion: { cardMotion: true, screenShake: false, ambientMotion: true }, muted: true, level }));
    expect(fixture.calls.filter((c) => c[0] === 'mount')).toHaveLength(1);
  });
});

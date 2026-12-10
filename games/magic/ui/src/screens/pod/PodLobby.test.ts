// @vitest-environment jsdom
/*
 * A pod's lobby: the seat strip (AI included — the operator, 2026-10-22), and
 * the Ready toggle under the room's own readiness condition. No Lock seats:
 * ruling 7 (2026-10-22), "the seats lock when all players are ready and the
 * games start" — server-side (`room/lobby.ts`'s `#maybeLockTournament`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

import { WhoProvider, type Who } from '@hadoku/game-ui/room/whoami.ts';
import { PodLobby } from './PodLobby.tsx';
import { POD_SEATS, type PodView } from './wire.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const emptySeats = (): PodView['seats'] => Array.from({ length: POD_SEATS }, () => null);

function pod(over: Partial<PodView> = {}): PodView {
  return {
    phase: 'lobby',
    seats: emptySeats(),
    round: 0,
    rounds: 0,
    results: [],
    standings: [],
    pairings: [],
    bye: null,
    drafters: [],
    built: [],
    personas: {},
    plan: { rounds: [{ kind: 'cube', cubeId: 'default' }, { kind: 'cube', cubeId: 'default' }, { kind: 'cube', cubeId: 'default' }] },
    roundNames: ['Test Cube', 'Test Cube', 'Test Cube'],
    verdict: null,
    ...over,
  };
}

const MEMBERS = [
  { id: 'u-alice', name: 'Alice', ready: true, joinedAt: '' },
  { id: 'u-bob', name: 'Bob', ready: false, joinedAt: '' },
];

function renderLobby(over: Partial<Parameters<typeof PodLobby>[0]> = {}) {
  const seats = emptySeats();
  seats[0] = { memberId: 'u-alice', name: 'Alice' };
  seats[1] = { memberId: 'u-bob', name: 'Bob' };
  return render(
    createElement(PodLobby, {
      testId: 'tournament-lobby',
      roomId: 'r-1',
      pod: pod({ seats }),
      members: MEMBERS,
      leaderId: 'u-alice',
      myMemberId: 'u-alice',
      iAmReady: true,
      readyDisabled: false,
      onReady: vi.fn(),
      ...over,
    }),
  );
}

describe('PodLobby', () => {
  it('draws the reused pod seat strip, AI button included on an open seat', () => {
    renderLobby();
    expect(screen.getByTestId('pod-seats')).not.toBeNull();
    expect(screen.getAllByTestId('pod-seat-ai').length).toBeGreaterThan(0);
  });

  it('draws no Lock seats button — ruling 7, the server locks by itself', () => {
    renderLobby();
    expect(screen.queryByTestId('pod-lock-seats')).toBeNull();
  });

  it('disables Ready under the room’s own condition, not its seat count', () => {
    renderLobby({ readyDisabled: true });
    expect((screen.getByTestId('ready-toggle') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a refused seat change in the server’s own words', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ error: 'this seat is taken' }), { status: 409 })));
    renderLobby();
    screen.getAllByTestId('pod-seat-ai')[0]!.click();
    expect((await screen.findByTestId('pod-seat-error')).textContent).toBe('this seat is taken');
    expect(screen.queryByTestId('pod-lock-error')).toBeNull();
  });

  it('sends one seat change at a time, the next once the first has answered', async () => {
    let answer: (r: Response) => void = () => undefined;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise((r) => (answer = r)));
    renderLobby();
    const [first, second] = screen.getAllByTestId('pod-seat-ai');
    first!.click();
    second!.click();
    expect(fetch).toHaveBeenCalledTimes(1);
    answer(new Response('{}', { status: 200 }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it('draws only Ready before the room has said what the pod is', () => {
    renderLobby({ pod: null });
    expect(screen.getByTestId('ready-toggle')).not.toBeNull();
    expect(screen.queryByTestId('pod-seats')).toBeNull();
  });

  it('once the room is split, the pods take the seats’ place, Ready is locked on, and the leader gets Start draft', () => {
    const people = Array.from({ length: 9 }, (_, i) => `u-${i}`);
    const members = people.map((id) => ({ id, name: id, ready: true, joinedAt: '' }));
    const split = pod({ seats: people.map((memberId) => ({ memberId, name: memberId })), pods: [people.slice(0, 5), people.slice(5)] });
    const { rerender } = renderLobby({ pod: split, members, leaderId: 'u-0', myMemberId: 'u-3' });
    expect(screen.queryByTestId('pod-seats')).toBeNull();
    expect(screen.getByTestId('pod-split-pods')).not.toBeNull();
    expect((screen.getByTestId('ready-toggle') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('pod-split-start')).toBeNull();
    rerender(
      createElement(PodLobby, { testId: 'draft-lobby', roomId: 'r-1', pod: split, members, leaderId: 'u-0', myMemberId: 'u-0', iAmReady: true, readyDisabled: false, onReady: vi.fn() }),
    );
    expect((screen.getByTestId('ready-toggle') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('pod-split-start')).not.toBeNull();
  });

  it('draws the Classic deck chooser slot under the strip when the caller gives one', () => {
    renderLobby({ children: createElement('div', { 'data-testid': 'stand-in-deck-picker' }) });
    expect(screen.getByTestId('stand-in-deck-picker')).not.toBeNull();
  });

  describe('the ask to sign in', () => {
    const viewer = (edgeTier: Who['edgeTier']): Who => ({ userId: 'u-alice', tier: edgeTier === 'guest' ? 'guest' : 'friend', edgeTier, name: 'Alice' });
    /** The lobby as `edgeTier` sees it, on the room's own address. */
    function lobbyAs(edgeTier: Who['edgeTier'], over: Partial<Parameters<typeof PodLobby>[0]> = {}) {
      window.history.replaceState(null, '', '/cardtable/#/room/r-1');
      const seats = emptySeats();
      seats[0] = { memberId: 'u-alice', name: 'Alice' };
      return render(
        createElement(
          WhoProvider,
          { who: viewer(edgeTier) },
          createElement(PodLobby, { testId: 'tournament-lobby', roomId: 'r-1', pod: pod({ seats }), members: MEMBERS, leaderId: 'u-alice', myMemberId: 'u-alice', iAmReady: false, readyDisabled: false, onReady: vi.fn(), tournament: true, ...over }),
        ),
      );
    }

    it('asks a guest in a tournament’s lobby, through the edge’s sign-in and back to this room', () => {
      lobbyAs('guest');
      const ask = screen.getByTestId('guest-sign-in');
      expect(ask.getAttribute('href')).toBe('/auth?switch=1&return=%2Fcardtable%2F#/room/r-1');
      expect((screen.getByTestId('ready-toggle') as HTMLButtonElement).disabled, 'the ask blocks nothing').toBe(false);
    });

    it('asks a member nothing', () => {
      lobbyAs('member');
      expect(screen.queryByTestId('guest-sign-in')).toBeNull();
    });

    it('asks a guest nothing outside a tournament', () => {
      lobbyAs('guest', { tournament: false, testId: 'draft-lobby' });
      expect(screen.queryByTestId('guest-sign-in')).toBeNull();
    });

    it('asks nothing once the rounds have begun: a new account then would leave the guest’s seat behind', () => {
      lobbyAs('guest', { pod: pod({ phase: 'rounds', round: 1, rounds: 2 }) });
      expect(screen.queryByTestId('guest-sign-in')).toBeNull();
    });
  });

  // Wave 120 §S2: the leader's Remove and Bot — the generic `seats/*` routes, never Magic's own `pod/*`.
  describe('the leader’s seat ops (wave 120 §S2)', () => {
    it('presses a member’s Remove to the generic seats/remove route with their member id', async () => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
      renderLobby({ myMemberId: 'u-alice' });
      screen.getByTestId('pod-seat-remove').click();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      const [url, init] = fetch.mock.calls[0]!;
      expect(String(url)).toMatch(/\/rooms\/r-1\/seats\/remove$/);
      expect(JSON.parse((init as RequestInit).body as string)).toEqual({ memberId: 'u-bob' });
    });

    it('presses a member’s Bot to the generic seats/bot route with their seat', async () => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
      renderLobby({ myMemberId: 'u-alice' });
      screen.getByTestId('pod-seat-bot-replace').click();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      const [url, init] = fetch.mock.calls[0]!;
      expect(String(url)).toMatch(/\/rooms\/r-1\/seats\/bot$/);
      expect(JSON.parse((init as RequestInit).body as string)).toEqual({ seat: 1 });
    });

    it('offers neither Remove nor Bot to a member who does not lead the room', () => {
      renderLobby({ myMemberId: 'u-bob' });
      expect(screen.queryByTestId('pod-seat-remove')).toBeNull();
      expect(screen.queryByTestId('pod-seat-bot-replace')).toBeNull();
    });
  });
});

// @vitest-environment jsdom
/**
 * The client half of the games the site hosts — the wiring only. What `<BundleSlot>` itself does
 * with what it is handed is `BundleSlot.test.ts`'s own proof; this file proves `rooms/external-games.tsx`
 * draws a room of a type the server lists as that game's bundle, forwarding the right props, with
 * no `setup` and no client spec (the server reads the seats), and draws nothing for a type the
 * server does not list.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { createElement, Fragment } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { gameTypeSpec } from '@hadoku/platform-wire/game-type-spec';

import { gameRoomUiFor, type GameSetupProps } from './game-setup.ts';
import './external-games.tsx';

/** What each drawn slot was handed. */
const handed = vi.hoisted(() => [] as Record<string, unknown>[]);

// The slot itself is `BundleSlot.test.ts`'s: here it only says which bundle it was handed.
vi.mock('./BundleSlot.tsx', () => ({
  BundleSlot: (p: { src: string; relay: boolean }) => {
    handed.push(p);
    return createElement('div', { 'data-testid': 'bundle-slot', 'data-src': p.src, 'data-relay': String(p.relay) });
  },
}));

/** What the server's `GET /api/external-games` answers for the whole file: the page reads it once. */
const OWN_SERVER = { id: 'own-server-game', label: 'Own Server Game', embedSrc: '/own-server/embed/own-server-embed.js', relay: false, friendsOnly: false };
const RELAY = { id: 'relay-game', label: 'Relay Game', embedSrc: '/games/relay-game/embed.js', relay: true, friendsOnly: true };

beforeAll(() => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ games: [OWN_SERVER, RELAY] }), { status: 200, headers: { 'content-type': 'application/json' } }));
});

afterEach(() => {
  cleanup();
  handed.length = 0;
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const propsFor = (gameType: string): GameSetupProps => ({
  view: { id: `r-${gameType}`, name: 'Boom room', gameType, members: [{ id: 'm1', name: 'alice' }], seats: ['m1'], you: { id: 'm1', leader: true } },
  me: { userId: 'm1', seat: null, isLeader: true },
  underway: true,
  onLive: () => {},
  leave: () => {},
});

describe('a hosted room draws the game the server lists, and nothing else', () => {
  it('draws nothing for the e2e toy when the server lists only real games', async () => {
    render(createElement(Fragment, null, gameRoomUiFor('e2e-toy-relay')?.game(propsFor('e2e-toy-relay')), gameRoomUiFor(OWN_SERVER.id)?.game(propsFor(OWN_SERVER.id))));
    await screen.findAllByTestId('bundle-slot');
    expect(screen.getAllByTestId('bundle-slot').map((slot) => slot.dataset.src)).toEqual([OWN_SERVER.embedSrc]);
  });

  it('draws a listed game as its bundle, on the relay only when the list says so, with the room and its way out', async () => {
    const props = propsFor(RELAY.id);
    render(createElement(Fragment, null, gameRoomUiFor(RELAY.id)?.game(props), gameRoomUiFor(OWN_SERVER.id)?.game(propsFor(OWN_SERVER.id))));
    await screen.findAllByTestId('bundle-slot');
    expect(screen.getAllByTestId('bundle-slot').map((slot) => [slot.dataset.src, slot.dataset.relay])).toEqual([
      [RELAY.embedSrc, 'true'],
      [OWN_SERVER.embedSrc, 'false'],
    ]);
    expect(handed.find((p) => p.src === RELAY.embedSrc)).toEqual({ src: RELAY.embedSrc, view: props.view, me: props.me, relay: true, onLive: props.onLive, onClose: props.leave });
  });

  it('has no setup (nothing above the seats) and registers no spec on the client: its seat range is the server\'s, from the game\'s own manifest', () => {
    expect(gameRoomUiFor(RELAY.id)?.setup).toBeUndefined();
    expect(gameTypeSpec(RELAY.id)).toBeUndefined();
  });

  it('draws nothing while the room has not been read', async () => {
    const { container } = render(createElement(Fragment, null, gameRoomUiFor(RELAY.id)?.game({ ...propsFor(RELAY.id), view: null })));
    // The list has landed by the time the other slot shows.
    render(createElement(Fragment, null, gameRoomUiFor(OWN_SERVER.id)?.game(propsFor(OWN_SERVER.id))));
    await screen.findByTestId('bundle-slot');
    expect(container.innerHTML).toBe('');
  });
});

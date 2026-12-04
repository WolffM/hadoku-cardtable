// @vitest-environment jsdom
/**
 * The client half of cardtable's external-game room types — the wiring only. What `<BundleSlot>`
 * itself does with what it is handed is `BundleSlot.test.ts`'s own proof; this file proves
 * `rooms/external-games.tsx` registers each `EXTERNAL_GAMES` entry's room UI under its own id,
 * forwarding the right props, with no `setup`, and no client spec (the server reads the seats). Ported from the old
 * `bomberman.test.ts`, proved generically (wave 119 §U) rather than by bomberman's name alone.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { createElement, Fragment, isValidElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gameTypeSpec } from '@hadoku/platform-wire/game-type-spec';

import { BundleSlot } from './BundleSlot.tsx';
import { gameRoomUiFor } from './game-setup.ts';
import type { GameSetupProps } from './game-setup.ts';
import { EXTERNAL_GAMES } from './external-games.tsx';

// The slot itself is `BundleSlot.test.ts`'s: here it only says which bundle it was handed.
vi.mock('./BundleSlot.tsx', () => ({
  BundleSlot: (p: { src: string; relay: boolean }) => createElement('div', { 'data-testid': 'bundle-slot', 'data-src': p.src, 'data-relay': String(p.relay) }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The server's `GET /api/external-games`, answering `games`. */
function serverLists(games: readonly Record<string, unknown>[]): void {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ games }), { status: 200, headers: { 'content-type': 'application/json' } }));
}

const propsFor = (gameType: string): GameSetupProps => ({
  view: { id: `r-${gameType}`, name: 'Boom room', gameType, members: [{ id: 'm1', name: 'alice' }], seats: ['m1'], you: { id: 'm1', leader: true } },
  me: { userId: 'm1', seat: null, isLeader: true },
  underway: true,
  onLive: () => {},
  leave: () => {},
});

describe('a hosted room draws the game the server lists, and nothing else', () => {
  it('draws nothing for the e2e toy when the server lists only a real game', async () => {
    serverLists([{ id: 'bomberman', label: 'Bomberman', embedSrc: '/bomberman/embed/bomberman-embed.js', relay: false, friendsOnly: false }]);
    render(createElement(Fragment, null, gameRoomUiFor('e2e-toy-relay')?.game(propsFor('e2e-toy-relay')), gameRoomUiFor('bomberman')?.game(propsFor('bomberman'))));
    await screen.findAllByTestId('bundle-slot');
    expect(screen.getAllByTestId('bundle-slot').map((slot) => slot.dataset.src)).toEqual(['/bomberman/embed/bomberman-embed.js']);
  });
});

describe('rooms/external-games.tsx', () => {
  it('EXTERNAL_GAMES names at least bomberman, so deleting its one entry is what removes it', () => {
    expect(EXTERNAL_GAMES.some((g) => g.id === 'bomberman')).toBe(true);
  });

  it('runs bomberman on its own server, not the relay: its bundle binds a room of its own from ctx.roomKey', () => {
    expect(EXTERNAL_GAMES.find((g) => g.id === 'bomberman')?.runtime).toBeUndefined();
    expect(EXTERNAL_GAMES.find((g) => g.e2eOnly === true)?.runtime).toBe('relay');
  });

  for (const game of EXTERNAL_GAMES) {
    describe(`"${game.id}"`, () => {
      it('registers no spec on the client: its seat range is the server\'s, from the game\'s own manifest', () => {
        expect(gameTypeSpec(game.id)).toBeUndefined();
      });

      it('registers with no setup (nothing above the seats) and a game that is a BundleSlot at the embed path', () => {
        const ui = gameRoomUiFor(game.id);
        expect(ui).not.toBeNull();
        expect(ui?.setup).toBeUndefined();

        const props: GameSetupProps = {
          view: { id: 'r-1', name: 'Boom room', gameType: game.id, members: [{ id: 'm1', name: 'alice' }], seats: ['m1'], you: { id: 'm1', leader: true } },
          me: { userId: 'm1', seat: null, isLeader: true },
          underway: true,
          onLive: () => {},
          leave: () => {},
        };
        const node = ui?.game(props);
        expect(isValidElement(node)).toBe(true);
        if (!isValidElement(node)) throw new Error('not an element');
        expect(node.type).toBe(BundleSlot);
        // On the relay only when the entry says so; the bundle's live and close are the room's.
        expect(node.props).toEqual({ src: game.embedSrc, view: props.view, me: props.me, relay: game.runtime === 'relay', onLive: props.onLive, onClose: props.leave });
      });
    });
  }
});

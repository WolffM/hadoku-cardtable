// @vitest-environment jsdom
/*
 * The room screen's head row steps aside while the game in its body says a match is live
 * (`RoomShellProps.live`, fed by `GameSetupProps.onLive`), and comes back when it is not. The
 * body — the game itself — stays mounted throughout.
 *
 * `.test.ts` with `createElement`, not `.test.tsx`: the root vitest config collects `.test.ts` only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

import { RoomHomeProvider } from './room-exit.tsx';
import { RoomShell, type RoomShellProps } from './RoomShell.tsx';

afterEach(() => cleanup());

function shell(live: boolean | undefined) {
  const props: RoomShellProps = {
    shellRef: () => {},
    dataMembers: 2,
    roomTitle: "Hadoku's Pub",
    settled: true,
    leave: () => Promise.resolve(),
    headerTools: createElement('button', { type: 'button', 'data-testid': 'room-tool' }, 'Close'),
    streamed: false,
    streamedSubLine: null,
    resolved: true,
    pending: false,
    pendingBody: null,
    streamedBody: null,
    locked: null,
    password: '',
    onPasswordChange: () => {},
    onPasswordSubmit: () => {},
    roomMissingMessage: null,
    ...(live === undefined ? {} : { live }),
    children: createElement('div', { 'data-testid': 'the-game' }),
  };
  return createElement(RoomHomeProvider, { value: () => {}, children: createElement(RoomShell, props) });
}

const head = () => ({
  title: screen.queryByTestId('room-name'),
  leave: screen.queryByTestId('room-leave'),
  tools: screen.queryByTestId('room-tool'),
});

describe('RoomShell while the game is live', () => {
  it('draws the head row (title, Leave, tools) when nothing says live', () => {
    render(shell(undefined));
    const { title, leave, tools } = head();
    expect(title?.textContent).toBe("Hadoku's Pub");
    expect(leave).not.toBeNull();
    expect(tools).not.toBeNull();
  });

  it('hides the whole head row while live, keeps the game mounted, and brings the row back after', () => {
    const { rerender } = render(shell(false));
    const game = screen.getByTestId('the-game');
    expect(head().title).not.toBeNull();

    rerender(shell(true));
    expect(head()).toEqual({ title: null, leave: null, tools: null });
    expect(screen.getByTestId('constructed').querySelector('header')).toBeNull();
    expect(screen.getByTestId('constructed').getAttribute('data-live')).toBe('true');
    // The same element: going live is not a remount of the game.
    expect(screen.getByTestId('the-game')).toBe(game);

    rerender(shell(false));
    expect(head().title?.textContent).toBe("Hadoku's Pub");
    expect(head().leave).not.toBeNull();
    expect(head().tools).not.toBeNull();
    expect(screen.getByTestId('constructed').hasAttribute('data-live')).toBe(false);
    expect(screen.getByTestId('the-game')).toBe(game);
  });
});

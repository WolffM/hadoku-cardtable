// @vitest-environment jsdom
/*
 * The room screen's head row steps aside while the game in its body says a match is live
 * (`RoomShellProps.live`, fed by `GameSetupProps.onLive`), and comes back when it is not. The
 * body — the game itself — stays mounted throughout. Given only what every room has (the title,
 * the member count, `resolved`, the body), everything else is off.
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

describe('RoomShell given only what every room has', () => {
  it('draws the title and the game, with no gate, no missing-room line, no loading state and no streamed body', () => {
    render(
      createElement(RoomShell, {
        dataMembers: 1,
        roomTitle: 'Another game',
        resolved: true,
        children: createElement('div', { 'data-testid': 'the-game' }),
      }),
    );
    expect(screen.getByTestId('room-name').textContent).toBe('Another game');
    expect(screen.getByTestId('the-game')).not.toBeNull();
    expect(screen.queryByTestId('room-locked')).toBeNull();
    expect(screen.queryByTestId('room-missing')).toBeNull();
    expect(screen.queryByTestId('room-client-mode')).toBeNull();
    expect(screen.getByTestId('constructed').querySelector('main')?.hasAttribute('aria-busy')).toBe(false);
    // No home to leave to and no tools given: the tool row is empty.
    expect(screen.getByTestId('constructed').querySelector('.shell__tools')?.childElementCount).toBe(0);
  });

  it('draws a skeleton title until the room answers, and "Room" once it has refused', () => {
    const props = { dataMembers: undefined, roomTitle: undefined, resolved: false, children: null };
    const { rerender } = render(createElement(RoomShell, props));
    expect(screen.getByTestId('constructed').querySelector('.skeleton--title')).not.toBeNull();
    rerender(createElement(RoomShell, { ...props, resolved: true, settled: true }));
    expect(screen.getByTestId('constructed').querySelector('h1')?.textContent).toBe('Room');
  });
});

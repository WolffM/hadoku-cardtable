// @vitest-environment jsdom
/*
 * Leaving a room and going home are different acts. The room's own Leave calls the game's `/leave`,
 * then goes where the HOST says home is — never a route of its own. The page's way home (the top
 * bar's title, the chat toolbar's Home) only goes home: the operator, 2026-12-07, ruled that going
 * home keeps you in the room (it had sent the `/leave` since 2026-11-24).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement, Fragment, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { RoomShell, type RoomShellProps } from './RoomShell.tsx';
import { leaveThenHome, RoomHomeLink, RoomHomeProvider, type RoomHome } from './room-exit.tsx';
import { PAGE_TOOLBAR } from '../../chrome/pageToolbar.tsx';
import * as route from '../../screens/route.ts';

afterEach(cleanup);

function shell(leave: RoomShellProps['leave'], leaveAsks?: string): ReactNode {
  return createElement(RoomShell, {
    shellRef: () => undefined,
    dataMembers: 2,
    roomTitle: 'Friday cube',
    settled: true,
    leave,
    ...(leaveAsks === undefined ? {} : { leaveAsks }),
    headerTools: createElement('button', { type: 'button', 'data-testid': 'room-settings' }, 'Room settings'),
    streamed: false,
    streamedSubLine: null,
    resolved: true,
    pending: false,
    pendingBody: null,
    streamedBody: null,
    locked: null,
    password: '',
    onPasswordChange: () => undefined,
    onPasswordSubmit: () => undefined,
    roomMissingMessage: null,
    children: createElement('p', { 'data-testid': 'room-body' }, 'the table'),
  });
}

/** A host page: its way home around a top bar's link and the room. */
function page(home: RoomHome, room: ReactNode): ReactNode {
  return createElement(
    RoomHomeProvider,
    { value: home },
    createElement(RoomHomeLink, { href: '#/', 'data-testid': 'chrome-home' } as Parameters<typeof RoomHomeLink>[0], 'Card Table'),
    room,
  );
}

/** A `/leave` that answers when the test says so, so "home only after the leave" is observable. */
function pendingLeave() {
  let answer: () => void = () => undefined;
  const leave = vi.fn(() => new Promise<unknown>((resolve) => (answer = () => resolve({ ok: true }))));
  return { leave, answer: () => answer() };
}

describe('the room page leaves', () => {
  it("draws Leave in the room's head row, beside the room's own tools", () => {
    render(page(() => undefined, shell(() => Promise.resolve())));
    const tools = screen.getByTestId('room-leave').parentElement!;
    expect(tools.className).toBe('shell__tools');
    expect(tools.contains(screen.getByTestId('room-settings'))).toBe(true);
    expect(screen.getByTestId('room-leave').textContent).toBe('Leave');
  });

  it("Leave calls the room's /leave, then goes home once it has answered", async () => {
    const home = vi.fn();
    const { leave, answer } = pendingLeave();
    render(page(home, shell(leave)));
    fireEvent.click(screen.getByTestId('room-leave'));
    expect(leave).toHaveBeenCalledTimes(1);
    expect(home).not.toHaveBeenCalled();
    expect(screen.getByTestId<HTMLButtonElement>('room-leave').disabled).toBe(true);
    answer();
    await waitFor(() => expect(home).toHaveBeenCalledTimes(1));
  });

  it("Leave still goes home when the server refuses the leave", async () => {
    const home = vi.fn();
    render(page(home, shell(() => Promise.resolve({ ok: false, message: 'Could not leave the room: no such room.' }))));
    fireEvent.click(screen.getByTestId('room-leave'));
    await waitFor(() => expect(home).toHaveBeenCalledTimes(1));
  });

  it('the latest leave is the one called', async () => {
    const home = vi.fn();
    const first = vi.fn(() => Promise.resolve());
    const second = vi.fn(() => Promise.resolve());
    const { rerender } = render(page(home, shell(first)));
    rerender(page(home, shell(second)));
    fireEvent.click(screen.getByTestId('room-leave'));
    await waitFor(() => expect(home).toHaveBeenCalledTimes(1));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('going home keeps you in the room (the operator, 2026-12-07)', () => {
  it("the page's way home goes home at once and never calls the room's /leave", () => {
    const home = vi.fn();
    const leave = vi.fn(() => Promise.resolve());
    render(page(home, shell(leave)));
    const link = screen.getByTestId('chrome-home');
    expect(link.getAttribute('href')).toBe('#/');
    expect(fireEvent.click(link)).toBe(false); // the press is the link's own, never the browser's
    expect(home).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
  });

  it('with no room drawn, the way home goes home just the same', () => {
    const home = vi.fn();
    const leave = vi.fn(() => Promise.resolve());
    const { rerender } = render(page(home, shell(leave)));
    rerender(page(home, createElement(Fragment)));
    fireEvent.click(screen.getByTestId('chrome-home'));
    expect(home).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
  });

  it("the chat toolbar's Home (a page with no top bar) only goes home too", () => {
    const go = vi.spyOn(route, 'navigate').mockImplementation(() => undefined);
    try {
      const leave = vi.fn(() => Promise.resolve());
      render(page(() => undefined, shell(leave)));
      PAGE_TOOLBAR.onHome?.();
      expect(go).toHaveBeenCalledWith({ kind: 'lobby' });
      expect(leave).not.toHaveBeenCalled();
    } finally {
      go.mockRestore();
    }
  });

  it('under no RoomHomeProvider the title is an ordinary link', () => {
    const leave = vi.fn(() => Promise.resolve());
    render(createElement(Fragment, null, createElement(RoomHomeLink, { href: '#/', 'data-testid': 'chrome-home' } as Parameters<typeof RoomHomeLink>[0], 'Card Table'), shell(leave)));
    expect(fireEvent.click(screen.getByTestId('chrome-home'))).toBe(true);
    expect(leave).not.toHaveBeenCalled();
  });
});

describe('a tournament under way: only an asked-for Leave ever drops anyone (the operator, 2026-11-28)', () => {
  it('Leave reads as leaving the tournament and asks once more; Cancel leaves nothing', async () => {
    const home = vi.fn();
    const leave = vi.fn(() => Promise.resolve());
    render(page(home, shell(leave, 'Leave tournament')));
    expect(screen.getByTestId('room-leave').textContent).toBe('Leave tournament');
    fireEvent.click(screen.getByTestId('room-leave'));
    expect(leave).not.toHaveBeenCalled();
    expect(screen.getByTestId('room-leave-yes').textContent).toBe('Leave tournament');
    fireEvent.click(screen.getByTestId('room-leave-no'));
    expect(screen.queryByTestId('room-leave-ask')).toBeNull();
    expect(leave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('room-leave'));
    fireEvent.click(screen.getByTestId('room-leave-yes'));
    expect(leave).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(home).toHaveBeenCalledTimes(1));
  });

  it('the top bar and the page toolbar only go home: they never leave the tournament', async () => {
    const home = vi.fn();
    const leave = vi.fn(() => Promise.resolve());
    render(page(home, shell(leave, 'Leave tournament')));
    fireEvent.click(screen.getByTestId('chrome-home'));
    PAGE_TOOLBAR.onHome?.();
    await waitFor(() => expect(home).toHaveBeenCalled());
    expect(leave).not.toHaveBeenCalled();
  });
});

describe('an embedding host decides what home is', () => {
  it("uses the host's own way home, never the app's route", async () => {
    const go = vi.spyOn(route, 'navigate');
    try {
      const hostHome = vi.fn();
      const leave = vi.fn(() => Promise.resolve());
      render(page(hostHome, shell(leave)));
      fireEvent.click(screen.getByTestId('room-leave'));
      await waitFor(() => expect(hostHome).toHaveBeenCalledTimes(1));
      expect(leave).toHaveBeenCalledTimes(1);
      expect(go).not.toHaveBeenCalled();
    } finally {
      go.mockRestore();
    }
  });

  it('a host with no way home (no top bar either) gets the room without a Leave', () => {
    const leave = vi.fn(() => Promise.resolve());
    render(shell(leave));
    expect(screen.getByTestId('room-body')).toBeTruthy();
    expect(screen.queryByTestId('room-leave')).toBeNull();
  });

  it('leaveThenHome with no leave goes home', async () => {
    const home = vi.fn();
    await leaveThenHome(undefined, home);
    expect(home).toHaveBeenCalledTimes(1);
  });

  it('leaveThenHome still goes home when the leave throws, and the throw reaches the caller', async () => {
    const home = vi.fn();
    await expect(leaveThenHome(() => Promise.reject(new Error('offline')), home)).rejects.toThrow('offline');
    expect(home).toHaveBeenCalledTimes(1);
  });
});

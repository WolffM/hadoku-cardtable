// @vitest-environment jsdom
/*
 * The platform room screen draws a registered game type's room: its `setup` and its `game`, handed
 * the room and the viewer; the head row steps aside while the game says a match is live; the
 * password gate stands while the join is refused, and its submit is the hook's next join.
 *
 * `.test.ts` with `createElement`, not `.test.tsx`: the root vitest config collects `.test.ts` only.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerGameRoomUi, type GameSetupProps, type RoomViewBase } from '../game-setup.ts';
import type { RoomJoinOutcome } from '../room-core-client.ts';
import { PlatformRoomScreen } from './PlatformRoomScreen.tsx';
import { RoomHomeProvider } from './room-exit.tsx';
import { useRoomJoin, type RoomJoinOptions } from './useRoomJoin.ts';

const ROOM_ID = 'r-0123456789ab';
const STUB_GAME = 'platform-screen-stub-game';

/** What the stub game was last handed, by part. */
const handed: { setup?: GameSetupProps; game?: GameSetupProps } = {};
registerGameRoomUi(STUB_GAME, {
  setup: (p) => {
    handed.setup = p;
    return createElement('div', { 'data-testid': 'stub-setup' }, `seats for ${p.me.userId}`);
  },
  game: (p) => {
    handed.game = p;
    return createElement(
      'div',
      { 'data-testid': 'stub-game' },
      createElement('button', { type: 'button', 'data-testid': 'go-live', onClick: () => p.onLive?.(true) }, 'start'),
      createElement('button', { type: 'button', 'data-testid': 'end-live', onClick: () => p.onLive?.(false) }, 'end'),
    );
  },
});

function room(members: string[], gameType = STUB_GAME): RoomViewBase {
  return { id: ROOM_ID, name: 'The stub room', gameType, members: members.map((id) => ({ id, name: id })), seats: [null, null], you: { id: 'me', leader: true } };
}

/** The host: one read of the room through the hook, handed to the screen. */
function Host({ options, onLive }: { options: RoomJoinOptions<RoomViewBase>; onLive?: (live: boolean) => void }) {
  const join = useRoomJoin(ROOM_ID, options);
  return createElement(PlatformRoomScreen<RoomViewBase>, {
    join,
    headerTools: createElement('button', { type: 'button', 'data-testid': 'host-tool' }, 'Close'),
    leave: () => Promise.resolve(),
    onLive,
  });
}

const feed: RoomJoinOptions<RoomViewBase>['feed'] = { follow: (_target, refresh) => (refresh(), () => {}) };

function open(core: RoomJoinOptions<RoomViewBase>['core'], onLive?: (live: boolean) => void) {
  return render(createElement(RoomHomeProvider, { value: () => {}, children: createElement(Host, { options: { core, feed }, onLive }) }));
}

/** Let every answered promise's handlers run, and React render what they set. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete handed.setup;
  delete handed.game;
});

describe('PlatformRoomScreen', () => {
  it("draws the room's name, the host's tools, Leave, and the registered setup and game, handed the room and the viewer", async () => {
    const member = room(['alice', 'me']);
    open({ get: () => Promise.resolve(member), join: () => Promise.reject(new Error('a member never joins')) });
    await settle();
    expect(screen.getByTestId('room-name').textContent).toBe('The stub room');
    expect(screen.getByTestId('host-tool')).not.toBeNull();
    expect(screen.getByTestId('room-leave')).not.toBeNull();
    expect(screen.getByTestId('constructed').getAttribute('data-members')).toBe('2');
    expect(screen.getByTestId('stub-setup').textContent).toBe('seats for me');
    expect(screen.getByTestId('stub-game')).not.toBeNull();
    expect(handed.setup?.view).toBe(member);
    expect(handed.setup?.me).toEqual({ userId: 'me', seat: null, isLeader: true });
    expect(handed.game?.underway).toBe(false);
    expect(typeof handed.game?.leave).toBe('function');
    expect(screen.queryByTestId('room-locked')).toBeNull();
    expect(screen.queryByTestId('room-missing')).toBeNull();
  });

  it('hides the head row while the game says it is live, tells the host, and brings the row back after', async () => {
    const onLive = vi.fn();
    open({ get: () => Promise.resolve(room(['me'])), join: () => Promise.reject(new Error('a member never joins')) }, onLive);
    await settle();
    const game = screen.getByTestId('stub-game');

    fireEvent.click(screen.getByTestId('go-live'));
    expect(screen.queryByTestId('room-name')).toBeNull();
    expect(screen.queryByTestId('room-leave')).toBeNull();
    expect(screen.queryByTestId('host-tool')).toBeNull();
    expect(screen.getByTestId('stub-game')).toBe(game);
    expect(onLive).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByTestId('end-live'));
    expect(screen.getByTestId('room-name').textContent).toBe('The stub room');
    expect(onLive).toHaveBeenLastCalledWith(false);
  });

  it('stands the password gate on a refused join, and its submit joins again with the password typed', async () => {
    const passwords: (string | undefined)[] = [];
    let joined = false;
    const answers: RoomJoinOutcome<RoomViewBase>[] = [{ ok: false, reason: 'refused' }, { ok: true, room: room(['me']) }];
    open({
      get: () => Promise.resolve(room(joined ? ['me'] : ['alice'])),
      join: (_roomId, password) => {
        passwords.push(password);
        const answer = answers.shift()!;
        joined = answer.ok;
        return Promise.resolve(answer);
      },
    });
    await settle();
    expect(screen.getByTestId('room-locked').textContent).toContain('This room needs a password.');
    expect(passwords).toEqual([undefined]);

    fireEvent.change(screen.getByTestId('room-password'), { target: { value: 'hunter2' } });
    fireEvent.click(screen.getByTestId('room-password-submit'));
    await settle();
    expect(passwords).toEqual([undefined, 'hunter2']);
    expect(screen.queryByTestId('room-locked')).toBeNull();
    expect(screen.getByTestId('stub-game')).not.toBeNull();
  });

  it("says a refused join in the server's words", async () => {
    open({ get: () => Promise.resolve(room(['alice'])), join: () => Promise.resolve({ ok: false, reason: 'error', message: 'Could not join: the room is full.' }) });
    await settle();
    expect(screen.getByTestId('room-missing').textContent).toBe('Could not join: the room is full.');
  });

  it('draws only the shell for a game type nothing registered', async () => {
    open({ get: () => Promise.resolve(room(['me'], 'nothing-registered-this')), join: () => Promise.reject(new Error('a member never joins')) });
    await settle();
    expect(screen.getByTestId('room-name').textContent).toBe('The stub room');
    expect(screen.queryByTestId('stub-setup')).toBeNull();
    expect(screen.queryByTestId('stub-game')).toBeNull();
  });
});

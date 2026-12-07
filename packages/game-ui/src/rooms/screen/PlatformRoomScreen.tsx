/*
 * The room screen for a game type the platform hosts: the shell every room has (`RoomShell`), drawn
 * from the host's one read of the room (`useRoomJoin`), with the game type's own parts from the
 * registry (`../game-setup.ts`) in its body.
 *
 * What it draws: the room's name, Leave (where the host has a way home), the leader's Close (where the
 * host passes one), the host's tools, the password gate while the join is refused, the join's refusal
 * in words, and the registered `setup` and `game` for the room's `gameType`. It plays the room's
 * comings and goings (`./roomSounds.ts`) as its reads report them. Seats, spectators and options
 * are the game's own, drawn in its `setup`. The host calls `useRoomJoin` itself and passes the
 * result, so it can decide which screen to draw from the same read.
 *
 * While the game says a match is live (`GameSetupProps.onLive`), the head row steps aside; the game
 * offers the way out itself (`GameSetupProps.leave`).
 */
import { useState, type ReactNode } from 'react';
import { useChromeShell } from '@hadoku/ui-shell/chrome/shell';

import { gameRoomUiFor, type GameSetupProps, type RoomViewBase } from '../game-setup.ts';
import { CloseRoom, type CloseRoomCall } from './CloseRoom.tsx';
import { leaveThenHome, useRoomHome, type LeaveRoom } from './room-exit.tsx';
import { useRoomSounds } from './roomSounds.ts';
import { RoomShell } from './RoomShell.tsx';
import type { RoomJoin } from './useRoomJoin.ts';

export interface PlatformRoomScreenProps<R extends RoomViewBase> {
  /** The host's read of the room. */
  join: RoomJoin<R>;
  /** What the host draws in the head row beside Leave and Close: Settings. */
  headerTools?: ReactNode;
  /** The game's close for a room; given, the room's leader gets Close. */
  close?: CloseRoomCall;
  /** The game's `/leave` for this room; absent, the head row draws no Leave. */
  leave?: LeaveRoom;
  /** Told each time the game says a match is, or is no longer, live. */
  onLive?: (live: boolean) => void;
}

export function PlatformRoomScreen<R extends RoomViewBase>({ join, headerTools, close, leave, onLive }: PlatformRoomScreenProps<R>) {
  const shellRef = useChromeShell('fit');
  const home = useRoomHome();
  const [live, setLive] = useState(false);
  const { view } = join;
  const ui = view === null ? null : gameRoomUiFor(view.gameType);
  // The room's own record says who is in it, not who is ready: readiness is the game's.
  useRoomSounds(view === null ? null : { others: view.members.filter((m) => m.id !== view.you.id).map((m) => m.id).sort(), ready: [], readySource: view.gameType });
  const gameProps: GameSetupProps = {
    view,
    me: { userId: view?.you.id ?? '', seat: null, isLeader: view?.you.leader === true },
    // The room record says nothing of a match: a game that plays one knows it itself, and says so through `onLive`.
    underway: false,
    onLive: (next) => {
      setLive(next);
      onLive?.(next);
    },
    ...(home === null ? {} : { leave: () => void leaveThenHome(leave, home) }),
  };
  return (
    <RoomShell
      shellRef={shellRef}
      dataMembers={view?.members.length}
      roomTitle={view?.name}
      settled={join.settled}
      leave={leave}
      headerTools={
        <>
          {close !== undefined && view?.you.leader === true && <CloseRoom roomId={view.id} close={close} />}
          {headerTools}
        </>
      }
      resolved={join.resolved}
      pending={!join.resolved && !join.settled}
      locked={join.locked}
      password={join.password}
      onPasswordChange={join.setPassword}
      onPasswordSubmit={join.submitPassword}
      roomMissingMessage={join.joinError}
      live={live}
    >
      {ui?.setup?.(gameProps)}
      {ui?.game(gameProps)}
    </RoomShell>
  );
}

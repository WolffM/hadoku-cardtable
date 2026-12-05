/*
 * The room leader's Close (game-ui's), with Magic's Reset beside it (the operator, 2026-11-11:
 * *"leader needs a way to clean up a room"*), asked once more the same way: the room stays, with its
 * people, seats, settings and link, and every table starts over (`Lobby.resetRoom`). A pod under way
 * has no Reset (`resettable={false}`): its rounds end with Close. One question at a time: while
 * either asks, the other steps aside.
 */

import { useState } from 'react';

import { AskButton } from '@hadoku/game-ui/rooms/screen/AskButton.tsx';
import { CloseRoom as Close } from '@hadoku/game-ui/rooms/screen/CloseRoom.tsx';
import { resetRoom } from '../screens/tableActions.ts';
import type { RoomsClient } from './api.ts';
import './CloseRoom.css';

export function CloseRoom({
  roomId,
  rooms,
  resettable = true,
  reset = resetRoom,
}: {
  roomId: string;
  rooms: Pick<RoomsClient, 'close'>;
  resettable?: boolean;
  /** The server's reset: null once it has it, else its sentence. */
  reset?: (roomId: string) => Promise<string | null>;
}) {
  const [asking, setAsking] = useState<'close' | 'reset' | null>(null);
  const onAsking = (verb: 'close' | 'reset') => (on: boolean) => setAsking(on ? verb : null);
  return (
    <>
      {resettable && asking !== 'close' && <AskButton className="room-close" testId="room-reset" label="Reset" confirm="Reset room" act={() => reset(roomId)} onAsking={onAsking('reset')} />}
      {asking !== 'reset' && <Close roomId={roomId} close={(id) => rooms.close(id)} onAsking={onAsking('close')} />}
    </>
  );
}

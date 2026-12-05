/*
 * The room leader's Close (the operator, 2026-10-19: *"lobby owner needs to be able to 'close' a
 * tournament"*): asked once more, then the room ends for everyone and this screen goes to the lobby.
 * A refusal stays asked, in the server's words. Its size is `.room-close`, in the app's one stylesheet.
 */
import { navigate } from '../../screens/route.ts';
import type { RoomEndOutcome } from '../room-core-client.ts';
import { AskButton } from './AskButton.tsx';

/** The game's close for a room. */
export type CloseRoomCall = (roomId: string) => Promise<RoomEndOutcome>;

function closed(r: RoomEndOutcome): string | null {
  if (!r.ok) return r.message;
  navigate({ kind: 'lobby' });
  return null;
}

export function CloseRoom({ roomId, close, onAsking }: { roomId: string; close: CloseRoomCall; onAsking?: (asking: boolean) => void }) {
  return <AskButton className="room-close" testId="room-close" label="Close" confirm="Close room" act={() => close(roomId).then(closed)} onAsking={onAsking} />;
}

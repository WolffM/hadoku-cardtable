/*
 * `#/room/<id>`: which screen draws the room. Its type is read once, from the room list's warm
 * (`peekWarmRoom`) or one read of the record, and never followed: a room never turns from Magic's
 * into another game's (`Lobby.setGameType` takes Magic's types only). A Magic room, a missing one
 * and a failed read go to Magic's screen, which does all it did before (its reads, the join on the
 * table read, the password gate, "no such room"); any other type to the platform's room screen,
 * which marks this tab's membership (`rooms/joined.ts`) itself and never loads Magic's chunk.
 */

import { lazyComponent } from '@hadoku/game-ui/lazy.ts';
// First of this file's imports, so Magic's room sheets keep their place in the one stylesheet (`apps/ui/stylesheet.ts`).
export const ConstructedScreen = lazyComponent(() => import('@hadoku/magic-ui/screens/ConstructedScreen.tsx').then((m) => m.ConstructedScreen));
import { useEffect, useMemo, useState } from 'react';
import { isMagicGameType, roomLiveFeedKey } from '@hadoku/shared';
import { roomFeed, type RoomFeed } from '@hadoku/game-ui/rooms/feed.ts';
import { PlatformRoomScreen } from '@hadoku/game-ui/rooms/screen/PlatformRoomScreen.tsx';
import { useRoomJoin } from '@hadoku/game-ui/rooms/screen/useRoomJoin.ts';
import { navigate } from '@hadoku/game-ui/screens/route.ts';
import { SettingsGear } from '@hadoku/game-ui/settings/Settings.tsx';
import type { DraftTransport } from '@hadoku/magic-ui/draft/socket.ts';
import { roomsClient, type RoomsClient, type RoomView } from '@hadoku/magic-ui/rooms/api.ts';
import { clearJoined, markJoined } from '@hadoku/magic-ui/rooms/joined.ts';
import { peekWarmRoom } from '@hadoku/magic-ui/rooms/warm.ts';

/** `rooms` and `feed` are tests' stubs; production passes neither. */
type RoomRouteProps = { roomId: string; tableId?: string; step?: string; makeTransport?: () => DraftTransport; rooms?: RoomsClient; feed?: RoomFeed };

export function RoomRoute({ roomId, tableId, step, makeTransport, rooms: givenRooms, feed = roomFeed() }: RoomRouteProps) {
  const rooms = useMemo(() => givenRooms ?? roomsClient(), [givenRooms]);
  const warm = useMemo(() => peekWarmRoom(roomId)?.view, [roomId]);
  /** The read's record, null for no room or a failed read: Magic's screen says why, with its own reads. */
  const [read, setRead] = useState<{ roomId: string; view: RoomView | null } | null>(null);
  useEffect(() => {
    if (warm !== undefined) return;
    let live = true;
    const land = (view: RoomView | null): void => {
      if (live) setRead({ roomId, view });
    };
    void rooms.get(roomId).then(land, () => land(null));
    return () => {
      live = false;
    };
  }, [rooms, roomId, warm]);

  const view = warm ?? (read?.roomId === roomId ? read.view : undefined);
  if (view === undefined) return null;
  if (view !== null && !isMagicGameType(view.gameType)) return <HostedRoom key={roomId} roomId={roomId} view={view} rooms={rooms} feed={feed} />;
  return <ConstructedScreen roomId={roomId} tableId={tableId} step={step} makeTransport={makeTransport} feed={feed} rooms={rooms} {...(view === null ? {} : { initial: view })} />;
}

/** A room of a game the platform hosts: its own read and join, and the platform's room screen. */
function HostedRoom({ roomId, view, rooms, feed }: { roomId: string; view: RoomView; rooms: RoomsClient; feed: RoomFeed }) {
  const join = useRoomJoin<RoomView>(roomId, {
    core: rooms,
    feed,
    feedKey: roomLiveFeedKey(roomId),
    initial: view,
    // The record names me among its members: proof enough of membership for the room's chat.
    onRead: (room) => {
      if (room.members.some((m) => m.id === room.you.id)) markJoined(roomId);
    },
    // Its leader closed the room: so is this tab's membership.
    onGone: () => {
      clearJoined(roomId);
      navigate({ kind: 'lobby' }, { replace: true });
    },
  });
  return <PlatformRoomScreen join={join} leave={() => rooms.leave(roomId)} close={(id) => rooms.close(id)} headerTools={<SettingsGear />} />;
}

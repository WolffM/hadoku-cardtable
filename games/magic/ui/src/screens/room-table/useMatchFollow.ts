/*
 * The match the server started, followed into by whoever pressed nothing, too: a room carries its
 * players into a game ONCE, as it starts (`followMatchOnce`). Only one this screen saw begin is new: a
 * table that already had a match when it first loaded is a match under way, and opens without the
 * start sound.
 *
 * A plain room plays its first table (`matchId`). A pod's rounds (a draft's, a Constructed
 * tournament's) never do (the lobby unseats it when the tournament locks): there it is my table of
 * the CURRENT round, whose every game carries both its players in from any of the room's own screens
 * (the hub, the standings, the table page, the round's deck step) while they have not been at it
 * (`gameToFollow`: never a watcher, never a player who left it).
 */
import { useEffect, useRef } from 'react';

import type { RoomTable as SharedRoomTable } from '@hadoku/shared';

import { followMatchOnce } from '../../play/live/matchStart.ts';
import type { RoomView } from '../../rooms/api.ts';
import { gameToFollow, seatAt } from '../tableDoor.ts';

export interface MatchFollowInput {
  /** A draft room or a tournament: its games are its rounds' tables'. */
  podRoom: boolean;
  myTournamentTable: SharedRoomTable | undefined;
  view: RoomView | null;
  /** The room's first table has been read. */
  tableRead: boolean;
  /** The match on the room's first table, if any. */
  matchId: string | null;
  /** My own table: the room's first, or my current round's in a tournament. */
  myTable: SharedRoomTable | null;
}

export function useMatchFollow({ podRoom, myTournamentTable, view, tableRead, matchId, myTable }: MatchFollowInput): void {
  const roundTable = podRoom ? (myTournamentTable ?? null) : null;
  const roundFollow = roundTable === null ? null : gameToFollow(roundTable, view?.tableGames?.[roundTable.id], seatAt(roundTable, view?.you.id));
  const sawNoMatch = useRef(false);
  if (tableRead && matchId === null) sawNoMatch.current = true;
  /** The round tables this screen saw with no game on them: a game that then starts at one is new. */
  const sawRoundBare = useRef(new Set<string>());
  if (roundTable !== null && roundTable.matchId === null) sawRoundBare.current.add(roundTable.id);
  /**
   * In a plain room, every game of my table: each one started on its players' own Ready (the room's,
   * a Rematch's, the sideboard step's, a Gauntlet's), so whoever waits in the room for the other's
   * Ready is carried in as it starts. A game this page has entered by any way (`enterMatch`: a door,
   * the list, a start's own answer) is never followed into again.
   */
  const follow = podRoom ? roundFollow : myTable !== null && myTable.matchId === matchId ? matchId : null;
  const followNew = podRoom ? roundTable !== null && sawRoundBare.current.has(roundTable.id) : sawNoMatch.current;
  useEffect(() => {
    if (follow !== null) followMatchOnce(follow, followNew);
  }, [follow, followNew]);
}

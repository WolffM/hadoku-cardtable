/*
 * A Constructed tournament's "Each round" decks: my CURRENT round's own table, read fresh whenever a
 * new round's table replaces the last one, through the same per-table read and deck write the room's
 * own table uses, named at the tournament table (`tableId`) instead of the room's first. A fresh
 * round's table has played no game of its series yet (`matchId === null`, no games), which is when
 * the picker is shown; once a game exists, the deck already held is the one being played.
 */
import { useEffect, useState } from 'react';

import { picksOwnDeck, type ConstructedMode, type RoomTable as SharedRoomTable, type TournamentDecks } from '@hadoku/shared';

import { heldFor, type HeldAt } from '../pod/client.ts';
import type { DeckRef, TableOutcome, TablesClient } from '../tables.ts';

export interface TournamentTableInput {
  client: TablesClient;
  roomId: string;
  /** My table in the tournament's current round, if I have one. */
  myTournamentTable: SharedRoomTable | undefined;
  mode: ConstructedMode | null;
  tournamentDecks: TournamentDecks;
  /** A pick from the deck card, as the deck reference the write sends (`useRoomDeckOptions`). */
  chosenRef: (value: string) => { chosen: string; ref: DeckRef } | null;
}

export function useTournamentTable({ client, roomId, myTournamentTable, mode, tournamentDecks, chosenRef }: TournamentTableInput) {
  const [tHeld, setTHeld] = useState<HeldAt<TableOutcome> | null>(null);
  const tTableId = myTournamentTable?.id;
  // Only ever this table's own read: the last round's is still held for a moment when the next replaces it.
  const tTable = heldFor(tHeld, tTableId);
  useEffect(() => {
    if (tTableId === undefined) {
      setTHeld(null);
      return;
    }
    let live = true;
    client.table(roomId, tTableId).then((outcome) => {
      if (live) setTHeld({ tableId: tTableId, value: outcome });
    });
    return () => {
      live = false;
    };
  }, [client, roomId, tTableId]);
  const tFreshRound = myTournamentTable !== undefined && myTournamentTable.matchId === null && myTournamentTable.series.games.length === 0;
  const tDeckPicking = picksOwnDeck(mode) && tournamentDecks === 'per-round' && tFreshRound;
  const tMine = tTable?.ok === true ? tTable.table.players.find((p) => p.you) : undefined;
  /** Whether THIS round still needs a deck chosen before its table may start — "Each round" Classic only. */
  const tNeedsDeck = tDeckPicking && tMine?.deck?.legal !== true;
  const [tDeckId, setTDeckId] = useState('');
  const chooseTournamentTableDeck = (value: string): void => {
    if (tTableId === undefined) return;
    const pick = chosenRef(value);
    if (pick === null) return;
    setTDeckId(pick.chosen);
    client.loadDeck(roomId, pick.ref, tTableId).then((outcome) => {
      setTHeld({ tableId: tTableId, value: outcome });
    });
  };

  return { tDeckPicking, tNeedsDeck, tDeckId, chooseTournamentTableDeck };
}

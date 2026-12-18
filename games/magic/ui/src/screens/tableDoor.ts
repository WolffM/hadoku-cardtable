/*
 * A table's one way in, for whoever is looking at it: the same answer on the table's page, the
 * room's lobby and the bracket, on every load.
 *
 * It is read off the room's own record and nothing else — the table's game, its series, and
 * whether this player has been at that game (`TableGame.entered`, the server's) — so a reload, a
 * second tab or a different road to the page cannot change it. A game that starts carries its
 * players in once (`gameToFollow`): a round's first game (the 2026-10-19 ruling) and every later one,
 * which both players' Ready on the sideboard step agreed to (the operator, 2026-12-17: *"when i
 * click ready, it should take me into the game immediately if my opponent is also ready"*). Enter
 * game is the way in for a player the carry missed: one who was elsewhere as it started.
 */
import type { RoomTable, TableGame } from '@hadoku/shared';

import { enterMatch } from '../play/live/matchStart.ts';
import { routeHash } from '@hadoku/game-ui/screens/route.ts';
import type { TableCardGo } from './TableCard.tsx';

export type TableDoor =
  /** A game is up and this player has not been at it. */
  | { kind: 'enter'; matchId: string }
  /** A game is up and this player left it. */
  | { kind: 'return'; matchId: string }
  /** Between two games of this player's series. */
  | { kind: 'sideboard' }
  /** Somebody else's game. */
  | { kind: 'watch'; matchId: string };

/**
 * `memberId`'s seat at `table`, or null for anyone who does not sit at it: their place among the
 * people seated, in seat order, which is the seat a game (`TableGame.entered`) and a series count
 * by. Never their place in a round's pairing: that names an AI, which holds no seat, on either
 * side, and an entrant whose seat somebody else may have taken.
 */
export function seatAt(table: Pick<RoomTable, 'players'>, memberId: string | null | undefined): number | null {
  const seat = table.players.findIndex((p) => p.memberId === memberId);
  return seat === -1 ? null : seat;
}

/** `mySeat`: this player's seat at the table (`seatAt`), or null for anyone else. */
export function tableDoor(table: Pick<RoomTable, 'matchId' | 'series'>, game: TableGame | undefined, mySeat: number | null): TableDoor | null {
  const { matchId } = table;
  if (mySeat === null) return matchId === null ? null : { kind: 'watch', matchId };
  if (matchId !== null) return { kind: game?.entered[mySeat] === true ? 'return' : 'enter', matchId };
  return table.series.phase === 'sideboarding' ? { kind: 'sideboard' } : null;
}

/**
 * The game a room carries `mySeat`'s player into, once (`followMatchOnce`; the operator, 2026-10-19:
 * *"the initial force into the game should only happen once when the game starts"*): the game up at
 * their table, while they have not been at it. Never a watcher's, never one they left: those are
 * its door's `watch` and `return`.
 */
export function gameToFollow(table: Pick<RoomTable, 'matchId' | 'series'>, game: TableGame | undefined, mySeat: number | null): string | null {
  const door = tableDoor(table, game, mySeat);
  return door?.kind === 'enter' ? door.matchId : null;
}

const LABEL = { enter: 'Enter game', return: 'Return to game', sideboard: 'Sideboard', watch: 'Watch' } as const;

/** The door as a table card's one action. */
export function doorGo(door: TableDoor | null, roomId: string, tableId: string, testId: string): TableCardGo | null {
  if (door === null) return null;
  const label = LABEL[door.kind];
  if (door.kind === 'sideboard') return { label, href: routeHash({ kind: 'room', roomId, tableId, step: 'sideboard' }), testId, door: door.kind };
  const { matchId } = door;
  const href = routeHash({ kind: 'match', matchId });
  // Every door walks in the one way, its board ready before the page turns; a game entered for the first time with its start sound.
  return { label, href, testId, door: door.kind, onPress: () => enterMatch(matchId, { sound: door.kind === 'enter', via: `door-${door.kind}` }) };
}

/**
 * GameTypeSpec — what a room needs to know about the game it plays, as data
 * rather than a closed enum. A game that registers a spec can open a room
 * and seat players through the same lobby mechanics Magic already uses,
 * with no change to the lobby itself.
 *
 * Holds what something reads of a game type on its own, with no server
 * instance or runtime service standing behind it: its seat range, the table
 * it plays a match at, whether its match runs on the relay, how long a
 * relay seat that drops is held, and its tier floor. A game's DEEPER rules
 * (deck legality, a draft's own completion, a tournament's locked decks,
 * who may seat a bot mid-round, when it may start, …) stay that game's own
 * business: Magic's are `GameHooks` (`games/magic/server/src/room/pods.ts`,
 * wired in for every Magic room through `Lobby.useGameHooks`), because they
 * need a running server's `draftRooms`/gate to answer — this file never
 * reaches for them.
 *
 * Imports nothing from any game, and registers nothing itself. Magic
 * registers its own two game types from `@hadoku/shared`'s `room-modes.ts`;
 * the site registers each hosted external game (`external-game-spec.ts`);
 * a test registers its own (`game-type-spec.test.ts`).
 */

import type { RoomFloorTier } from './tiers.ts';

export interface SeatRange {
  /** Fewest seats this game ever plays with. */
  min: number;
  /** Most seats a ROOM of this type ever grows to — one meaning across every registered type. */
  max: number;
}

export interface GameTypeSpec {
  id: string;
  seats: SeatRange;
  /**
   * A room plays in tables of this many seats; absent means the whole room
   * is one table of `seats.max` (Magic's own two types each name 2 here,
   * win or lose, however many sit in the room — a `draft` pod of 30 still
   * plays its rounds two at a table).
   */
  table?: { seats: number };
  /**
   * This game type's match runs on the relay runtime — the host has no engine of its own for it,
   * only seats, watchers and a channel each seat's bundle speaks over
   * (`packages/game-server/src/play/runtimes/relay.ts`'s `RelaySession`, `packages/game-ui/src/rooms/relay-channel.ts`
   * on the client). Absent is a game with an engine or server of its own: no channel.
   */
  runtime?: 'relay';
  /**
   * A relay match's seat that drops is held this long for its player to come back; past it the
   * seat leaves the match (`runtimes/relay-match.ts`'s `seatRejoinGraceMs`). Absent or 0: a seat
   * that drops is held for as long as the match lasts. Read only for `runtime: 'relay'`.
   */
  seatRejoinGraceMs?: number;
  /**
   * Every room of this type is restricted to this tier and above, whatever its creator chose
   * (`packages/game-server/src/room/tier-floor.ts`): the server hides and refuses it below that, and
   * Create room offers the type only to a viewer who holds it. Absent: the app's own floor.
   */
  minTier?: RoomFloorTier;
}

const registry = new Map<string, GameTypeSpec>();

/** Registers (or replaces) a game type's spec. Idempotent: the same id registered twice keeps the latest registration. */
export function registerGameType(spec: GameTypeSpec): void {
  registry.set(spec.id, spec);
}

/** The registered spec for `id`, or `undefined` for a game type this process does not know. */
export function gameTypeSpec(id: string): GameTypeSpec | undefined {
  return registry.get(id);
}

/** Whether `id` is a game type this process knows how to play at all — the open replacement for the old closed `GAME_TYPES` union. */
export function isRegisteredGameType(id: string): boolean {
  return registry.has(id);
}

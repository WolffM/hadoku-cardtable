/*
 * The seam between the platform room screen and a game type's own UI.
 *
 * The platform room screen (`screen/PlatformRoomScreen.tsx`) owns what every room has: the read of
 * the room record and the join, the password gate, the title, Leave and the host's tools. What a
 * game type draws INSIDE that room is registered here, by its `gameType` string, so the screen
 * never imports a game's own file to find out what to render. The screen is the registry's reader.
 * Its registrants are any second game, calling `registerGameRoomUi` from ITS OWN module, once, at
 * import, and the hosted games (`external-games.tsx`), one UI for every type nothing registered by
 * name (`registerHostedGameRoomUi`). Each reads the room's injected clients from `game-clients.tsx`
 * rather than closing over the screen's props.
 *
 * `view` is nullable: a room whose record could not be read still draws its game's parts once the
 * screen has stopped waiting, so a game's `setup`/`game` handles `view === null` (optional
 * chaining, never a crash) rather than assume the record is there.
 *
 * This file is `platform`: it imports no game's own code.
 */

import type { ReactNode } from 'react';

/**
 * The room's own fields a game type reads: the platform half of the room view. `@hadoku/shared`'s
 * `RoomBody`, which is Magic's composition and what the screen already holds, satisfies it as it is.
 */
export interface RoomViewBase {
  id: string;
  name: string;
  gameType: string;
  members: readonly { id: string; name: string; avatarId?: string }[];
  /** Who holds each of the room's game seats, by seat number (a member id, or null when open); a member not in it watches. */
  seats: readonly (string | null)[];
  you: { id: string; leader: boolean };
}

export interface GameSetupProps {
  /** The parsed public view, or null while it has not resolved. */
  view: RoomViewBase | null;
  me: {
    /** The caller's own member id (`view.you.id`), or `''` while `view` is null. */
    userId: string;
    /**
     * The caller's seat number where the host keeps a table of its own, or null. The platform
     * screen keeps none and passes null: a game reads its seats off `view.seats`.
     */
    seat: number | null;
    isLeader: boolean;
  };
  /** The room's game has started: a match is running, or (for a pod game type) the deal happened. */
  underway: boolean;
  /**
   * The game says a match is (`true`) or is no longer (`false`) being played in it: while it is,
   * the room screen hides its own head row (the title, Leave, the leader's tools), and shows it
   * again on `false`. A game that draws its own full screen calls it; one that does not, never
   * does. Absent: the screen has no chrome to step aside.
   */
  onLive?: (live: boolean) => void;
  /**
   * Leave the room and go home, as the head row's Leave does: the way out a game offers itself
   * while the head row is hidden. Absent where the host has no home to leave to.
   */
  leave?: () => void;
}

/**
 * What a game type renders inside the platform room screen: its setup before the start, its game
 * after.
 *
 * `setup` is what a player sees before the room is underway: the game's own options, seats and
 * ready. A game type with nothing to set up leaves it absent, and the room screen draws nothing in
 * its place.
 *
 * `game` is what the game type draws for "the game": an external game's `<BundleSlot>`, which
 * plays the match in the room itself. Required: every registered game type draws SOMETHING, even
 * if it is nothing more than a status line.
 */
export interface GameRoomUi {
  setup?: (p: GameSetupProps) => ReactNode;
  game: (p: GameSetupProps) => ReactNode;
}

const registry = new Map<string, GameRoomUi>();

/**
 * Registers (or replaces) the UI a `gameType` renders inside the room screen. Called once, at
 * module scope, from the game type's own module.
 */
export function registerGameRoomUi(gameType: string, ui: GameRoomUi): void {
  registry.set(gameType, ui);
}

/** What draws a room of any type nothing registered: a game the site hosts from its list. */
let hosted: GameRoomUi | null = null;

/** Registers (or replaces) the UI for every room type nothing registered by name. Called once, at module scope. */
export function registerHostedGameRoomUi(ui: GameRoomUi): void {
  hosted = ui;
}

/** The UI registered for a `gameType`, else the hosted games' UI, else null. */
export function gameRoomUiFor(gameType: string): GameRoomUi | null {
  return registry.get(gameType) ?? hosted;
}

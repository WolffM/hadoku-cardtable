/**
 * Magic's part of the room view every game shares (`@hadoku/platform-wire/room-view`, whose member
 * and caller names this file re-exports): why each of a room's controls cannot change now, a
 * Challenge's seat decks, the game's own blob and the first table's match, spread with the
 * platform's base as {@link roomBaseFields} for `magic-room.ts` to compose.
 */

import { z } from 'zod';
import { roomBaseFields as platformRoomFields } from '@hadoku/platform-wire/room-view';

export { RoomMemberSchema, RoomYouSchema, type RoomMember, type RoomYou } from '@hadoku/platform-wire/room-view';
export { SEATS_OPEN_BEFORE_MS, seatsOpenAt } from '@hadoku/platform-wire/events';

/**
 * Why each of a room's controls cannot change now, or `null` where it can — the server's own answer
 * (`room/lobby.ts`'s `roomLocks`), the same one its setters refuse with. A screen offers a control
 * only where this says `null` (and the caller leads), so nothing it offers is refused.
 *
 * - `gameType`, `mode`: what the room plays (a constructed room's mode and its options);
 * - `event`: Tournament and its decks;
 * - `format`: the pool;
 * - `rules`: the match rules (hand smoothing, the clock, the pick timer).
 */
export const ROOM_LOCK_REASONS = ['draft-started', 'mode-locked', 'historical'] as const;
export const RoomLockSchema = z.enum(ROOM_LOCK_REASONS).nullable();
export const ROOM_CONTROLS = ['gameType', 'mode', 'event', 'format', 'rules'] as const;
export type RoomControl = (typeof ROOM_CONTROLS)[number];
export type RoomLocks = Record<RoomControl, z.infer<typeof RoomLockSchema>>;
export const OPEN_ROOM_LOCKS: Readonly<RoomLocks> = Object.freeze({ gameType: null, mode: null, event: null, format: null, rules: null });
const RoomLocksSchema = z
  .object({ gameType: RoomLockSchema.catch(null), mode: RoomLockSchema.catch(null), event: RoomLockSchema.catch(null), format: RoomLockSchema.catch(null), rules: RoomLockSchema.catch(null) })
  .catch(() => ({ ...OPEN_ROOM_LOCKS }));

/**
 * Every field a Magic room's view has: the platform's base, and Magic's own part — `format`, `mode`,
 * a pod, a table's seats and the rest — as the `game` blob `magic-room.ts` reads.
 */
export const roomBaseFields = {
  ...platformRoomFields,
  /**
   * The game's own part of the room, which the game validates: Magic's is
   * `MagicRoomGameSchema` (`magic-room.ts`), which `magicGame` reads. Absent
   * from a server that predates it.
   */
  game: z.unknown().optional(),
  /** What cannot change now, and why (`RoomLocks`). A server that sends none: everything open, and its refusals still answer. */
  locks: RoomLocksSchema,
  /** The first table's live match, restated for readers that only know one table. */
  matchId: z.string().nullable().catch(null),
  /** A Challenge's open seat → the list its real player played, which whoever sits there plays. Absent elsewhere. */
  seatDecks: z.record(z.string(), z.string()).optional().catch(undefined),
};

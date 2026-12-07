/**
 * The room-list projection and the idle-sweep rule — generic to every room,
 * whatever it plays: creation-order sorting, the front page's "worth
 * advertising" rule, and "has this room sat idle long enough to forget."
 *
 * Each rule has exactly one Magic-specific exception (a draft room stays
 * offered while dealing; a pod room's default idle window and its post-deal
 * grace are a tournament's own), reached through `RoomBusyHook` rather than
 * this file importing pods or drafts itself — the same hook pattern
 * `onRelayRoomOpened` already uses. A non-Magic room (bomberman's)
 * that wires no hook gets `NO_BUSY_HOOK`'s plain rule: no extra reason to stay
 * offered past staleness, the casual idle window, never spared.
 *
 * Split out of `room/lobby.ts`'s `list`/`offered`/`sweep` (wave 110 §L, phase 3).
 * Every function here is pure; the caller still owns persisting anything and
 * iterating its own room map.
 */

import { EMPTY_ROOM_LISTED_MS } from './constants.ts';

/** The minimal shape a room needs to be listed, offered or swept. */
export interface ListableRoom {
	id: string;
	createdAt: number;
	updatedAt: number;
	scheduledFor?: number;
	testing: boolean;
	members: { length: number };
}

/**
 * The one seam `isOfferedRoom`/`isSweepableRoom` read a game's own busy-ness
 * through, rather than naming a game type's fields directly. `lobby.ts`
 * wires Magic's own (`usesPod`, `draftStartedAt`, `POD_SPARED_MS`,
 * `ROOM_IDLE_MS`, `CASUAL_ROOM_IDLE_MS`).
 */
export interface RoomBusyHook<R> {
	/** Whether a match is live in `room` (Magic: any of its tables plays one). A room with one is offered and never swept. */
	liveMatch(room: R): boolean;
	/** An extra reason — beyond a live match — `room` counts as busy enough to stay offered past `staleMs` (Magic: a draft under way). */
	extraOffered(room: R): boolean;
	/** Whether `room`'s business is over and it leaves the front page, whatever its staleness says (Magic: a tournament that finished a day ago). A live match still keeps it. */
	retired(room: R, now: number): boolean;
	/** The idle window `isSweepableRoom` uses when the caller gives none (Magic: a tournament's `ROOM_IDLE_MS`, else the casual one). */
	defaultIdleMs(room: R): number;
	/** Whether `room` is spared this sweep despite sitting past its idle window (Magic: a pod dealt within `POD_SPARED_MS`). */
	sparedFromSweep(room: R, now: number): boolean;
}

/** The plain rule: no live match it can see, no extra reason to stay offered, an 8-hour idle window, never spared. What a room wires if its game has nothing extra to say. */
export const NO_BUSY_HOOK: RoomBusyHook<unknown> = {
	liveMatch: () => false,
	extraOffered: () => false,
	retired: () => false,
	defaultIdleMs: () => 8 * 60 * 60_000,
	sparedFromSweep: () => false,
};

/** Newest room first, with the (random) room id as a tie-break for two rooms made in the same millisecond — `list()`'s and `offered()`'s shared sort. */
export function sortRoomsByCreation<R extends { id: string; createdAt: number }>(rooms: readonly R[]): R[] {
	return [...rooms].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
}

/**
 * Whether `room` belongs on the front page right now: a seeded testing room
 * always; an empty room only for `EMPTY_ROOM_LISTED_MS` after its last member
 * left (`emptiedAt`; R16 hid it the instant it emptied, which read as the room
 * being destroyed), and never once that has passed or when nobody knows when it
 * emptied (a restart forgets); otherwise a live match; never one the hook
 * calls retired; otherwise the hook's own extra reason, or simply not yet stale since `touchedAt` (`updatedAt`, the last
 * poll, or the event's own start, whichever is latest).
 */
export function isOfferedRoom<R extends ListableRoom>(room: R, hook: RoomBusyHook<R>, now: number, staleMs: number, touchedAt: number | undefined, emptiedAt: number | undefined): boolean {
	if (room.testing) return true;
	if (room.members.length === 0 && (emptiedAt === undefined || now - emptiedAt >= EMPTY_ROOM_LISTED_MS)) return false;
	if (hook.liveMatch(room)) return true;
	if (hook.retired(room, now)) return false;
	if (hook.extraOffered(room)) return true;
	const cutoff = now - staleMs;
	return Math.max(room.updatedAt, touchedAt ?? 0, room.scheduledFor ?? 0) > cutoff;
}

/**
 * Whether the idle sweep should forget `room` now: never a seeded testing
 * room, never one with a live match (its own end is a different clock's
 * job), never one the hook says is spared, and otherwise only once it has
 * sat untouched — from its event's start if it has one — for longer than
 * `idleMs` (or the hook's own default, absent an override).
 */
export function isSweepableRoom<R extends ListableRoom>(room: R, hook: RoomBusyHook<R>, now: number, idleMs: number | undefined): boolean {
	if (room.testing) return false;
	if (hook.liveMatch(room)) return false;
	const idle = idleMs ?? hook.defaultIdleMs(room);
	if (Math.max(room.updatedAt, room.scheduledFor ?? 0) > now - idle) return false;
	if (hook.sparedFromSweep(room, now)) return false;
	return true;
}

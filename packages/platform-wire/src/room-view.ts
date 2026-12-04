/**
 * A room as `/api/rooms` answers with it, the part every game's room has; a game spreads its own
 * fields over {@link roomBaseFields}. The server builds its views as the output types and the
 * browser parses them with these schemas, so the two cannot drift. A body is a room only with an
 * id, a name, a game type, a lock flag and a member list; every other field it lacks, or carries in
 * a shape this build does not read, falls back to its default: a control nobody was given costs
 * less than one handed to the wrong person.
 */

import { z } from 'zod';

import { AVATAR_ID_MAX, LookSchema } from './look.ts';
import { ROOM_ID_RE } from './room-feed.ts';

const memberFields = z.object({
	/** A ParticipantId from `identityFromHeaders`. */
	id: z.string(),
	/** `userIdOf(req)`, the same string `/api/whoami` returns as `userId`. */
	name: z.string(),
	joinedAt: z.string().catch(''),
	/**
	 * The ROOM's readiness, which is what a room's start waits on. Not a table seat's Ready, which
	 * means "my deck is loaded and legal"; this one needs no deck.
	 */
	ready: z.boolean().catch(false),
	/**
	 * Watchparty's `sprite` id for the character this member wears: absent or a non-blank string,
	 * never `null` and never `''`. Deliberately not checked against watchparty's list, so a character
	 * they add still reaches the UI.
	 */
	avatarId: z.string().trim().min(1).max(AVATAR_ID_MAX).optional().catch(undefined),
	/** Their avatar picture and cosmetics (`look.ts`). Absent when they have neither. */
	look: LookSchema.optional().catch(undefined),
});
export type RoomMember = z.infer<typeof memberFields>;

/** A member with no character has no `avatarId` key at all, so a reader's fallback is one `=== undefined`. */
export const RoomMemberSchema = memberFields.transform(({ avatarId, look, ...member }): RoomMember => ({
	...member,
	...(avatarId === undefined ? {} : { avatarId }),
	...(look === undefined ? {} : { look }),
}));

/**
 * What the caller is in this room. `leader` is the only way a browser learns it owns the room's
 * settings, because the leader is a hashed participant id no client can derive. `id` is the
 * caller's member id as the room names them, which can differ from whoami's (an admin session).
 */
export const RoomYouSchema = z
	.object({ id: z.string().catch(''), leader: z.boolean().catch(false), ready: z.boolean().catch(false) })
	.catch(() => ({ id: '', leader: false, ready: false }));
export type RoomYou = z.infer<typeof RoomYouSchema>;

/** Every field a room has whatever game it plays. */
export const roomBaseFields = {
	id: z.string().regex(ROOM_ID_RE),
	name: z.string(),
	creator: z.string().catch(''),
	leader: z.string().catch(''),
	/**
	 * What the room plays: any id a `GameTypeSpec` registers (`game-type-spec.ts`), or a game this
	 * build does not know, kept as the string it is rather than refused.
	 */
	gameType: z.string(),
	/** Whether a password is set: never the password, never any hash of it. */
	locked: z.boolean(),
	members: z.array(RoomMemberSchema.nullable().catch(null)).transform((members) => members.filter((m): m is RoomMember => m !== null)),
	/** Who holds each game seat, by seat number: a member id, or null for an open one; a member in none is watching. Empty from a server that sends none, so nobody is seated by guesswork. */
	seats: z.array(z.string().nullable()).catch(() => []),
	createdAt: z.string().catch(''),
	/**
	 * A seeded testing room (admin-only, never swept, never stale). Absent from a room written before
	 * the flag existed, which reads back `false`: every such room is an ordinary one. A room list
	 * omits these entirely for a non-admin, so a screen's Testing section is "any room this list
	 * carries with `testing: true`", never a client-side tier check.
	 */
	testing: z.boolean().catch(false),
	/** When the event this room was made for starts; null for a room no event made. */
	scheduledFor: z.string().nullable().catch(null),
	/** The room's own tier floor: `'friend'` for a friends-only room, absent for none. */
	minTier: z.string().optional().catch(undefined),
};

/** The room every game's room is, before the game's own fields. */
export const PlatformRoomViewSchema = z.object(roomBaseFields);

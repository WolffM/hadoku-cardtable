/**
 * What `/api/rooms` accepts from any game: one strict schema per route, with the limits every room
 * form enforces before it sends. Each refusal's text lives on the schema that raises it; the server
 * answers the first. A field nobody named is refused, never dropped. A game's own create fields
 * extend {@link roomCreateFields}.
 */

import { z } from 'zod';

export const ROOM_NAME_MAX = 60;
export const ROOM_PASSWORD_MAX = 200;
/** Watchparty's room id is opaque to us; this only bounds what is hashed. */
export const WATCHPARTY_ROOM_MAX = 200;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A request body: a JSON object naming only the fields its route reads. */
export function roomBody<S extends z.ZodRawShape>(shape: S) {
	return z.strictObject(shape, {
		error: (iss) => (iss.code === 'unrecognized_keys' ? `unknown field(s): ${iss.keys.join(', ')}` : 'body must be a JSON object'),
	});
}

/**
 * `undefined`, `null` and `""` all mean "no password": a blank form field is an open room, not an
 * error. The messages never echo the value.
 */
const passwordField = z
	.string({ error: 'password must be a string' })
	.max(ROOM_PASSWORD_MAX, { error: `password must be at most ${ROOM_PASSWORD_MAX} characters` })
	.nullish()
	.transform((v) => (v === null || v === '' ? undefined : v));

/** The fields every room is created with, whatever it plays. */
export const roomCreateFields = {
	name: z
		.string({ error: 'name must be a string' })
		.trim()
		.min(1, { error: `name must be 1–${ROOM_NAME_MAX} characters` })
		.max(ROOM_NAME_MAX, { error: `name must be 1–${ROOM_NAME_MAX} characters` })
		.refine((name) => !CONTROL.test(name), { error: 'name must not contain control characters' }),
	password: passwordField,
};

/** `POST /api/rooms` for a game with one room type and nothing of its own to choose at create. */
export function createRoomBodyFor(gameType: string) {
	return roomBody({ ...roomCreateFields, gameType: z.literal(gameType, { error: `gameType must be ${gameType}` }) });
}

/** `POST /api/rooms/:id/join`. No body at all is a join with no password. */
export const JoinRoomBodySchema = roomBody({ password: passwordField }).prefault({});

/** `POST /api/rooms/watchparty`: the watchparty room whose game slot this is. */
export const WatchpartyBindBodySchema = roomBody({
	room: z
		.string({ error: `room must be 1–${WATCHPARTY_ROOM_MAX} characters` })
		.min(1, { error: `room must be 1–${WATCHPARTY_ROOM_MAX} characters` })
		.max(WATCHPARTY_ROOM_MAX, { error: `room must be 1–${WATCHPARTY_ROOM_MAX} characters` })
		.refine((room) => !CONTROL.test(room), { error: 'room must not contain control characters' }),
});

/** `POST /api/rooms/:id/ready`: the caller's own readiness in the room. */
export const ReadyBodySchema = roomBody({ ready: z.boolean({ error: 'ready must be a boolean' }) });

/** A request that carries nothing: leave, close, start, stand, play. No body at all is the same as `{}`. */
export const EmptyBodySchema = roomBody({}).prefault({});

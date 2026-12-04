import { describe, expect, it } from 'vitest';

import { createRoomBodyFor, EmptyBodySchema, JoinRoomBodySchema, ReadyBodySchema, ROOM_NAME_MAX, ROOM_PASSWORD_MAX, WATCHPARTY_ROOM_MAX, WatchpartyBindBodySchema } from './room-requests.ts';

/** The refusal a route answers with: the first issue's message. */
const refusal = (parsed: { success: boolean; error?: { issues: { message: string }[] } }): string | undefined => parsed.error?.issues[0]?.message;

describe('the room bodies every game takes', () => {
	const create = createRoomBodyFor('toy');

	it('a create names the room, trimmed, in 1–60 characters with no control character, and may set a password up to 200', () => {
		expect(create.parse({ name: '  Toy night ', gameType: 'toy' })).toEqual({ name: 'Toy night', gameType: 'toy' });
		expect(create.parse({ name: 'n'.repeat(ROOM_NAME_MAX), gameType: 'toy', password: 'p'.repeat(ROOM_PASSWORD_MAX) }).password).toHaveLength(ROOM_PASSWORD_MAX);
		expect(refusal(create.safeParse({ name: '   ', gameType: 'toy' }))).toBe('name must be 1–60 characters');
		expect(refusal(create.safeParse({ name: 'n'.repeat(ROOM_NAME_MAX + 1), gameType: 'toy' }))).toBe('name must be 1–60 characters');
		expect(refusal(create.safeParse({ name: 'Bell\u0007', gameType: 'toy' }))).toBe('name must not contain control characters');
		expect(refusal(create.safeParse({ name: 'Toy', gameType: 'toy', password: 'p'.repeat(ROOM_PASSWORD_MAX + 1) }))).toBe('password must be at most 200 characters');
	});

	it('a create is for the game’s own type, and names no field the route does not read', () => {
		expect(refusal(create.safeParse({ name: 'Toy', gameType: 'other' }))).toBe('gameType must be toy');
		expect(refusal(create.safeParse({ name: 'Toy', gameType: 'toy', mode: 'classic' }))).toBe('unknown field(s): mode');
		expect(refusal(create.safeParse([]))).toBe('body must be a JSON object');
	});

	it('a blank, null or absent password is an open room, and a join with no body at all is a join with none', () => {
		for (const password of ['', null, undefined]) expect(JoinRoomBodySchema.parse({ password })).toEqual({ password: undefined });
		expect(JoinRoomBodySchema.parse(undefined)).toEqual({ password: undefined });
		expect(refusal(JoinRoomBodySchema.safeParse({ password: 7 }))).toBe('password must be a string');
	});

	it('a watchparty bind names its room in 1–200 characters with no control character', () => {
		expect(WatchpartyBindBodySchema.parse({ room: 'r'.repeat(WATCHPARTY_ROOM_MAX) }).room).toHaveLength(WATCHPARTY_ROOM_MAX);
		for (const room of ['', 'r'.repeat(WATCHPARTY_ROOM_MAX + 1)]) expect(refusal(WatchpartyBindBodySchema.safeParse({ room }))).toBe('room must be 1–200 characters');
		expect(refusal(WatchpartyBindBodySchema.safeParse({ room: 'a\nb' }))).toBe('room must not contain control characters');
	});

	it('ready is a boolean, and an empty body is `{}` or nothing', () => {
		expect(ReadyBodySchema.parse({ ready: true })).toEqual({ ready: true });
		expect(refusal(ReadyBodySchema.safeParse({ ready: 'yes' }))).toBe('ready must be a boolean');
		expect(EmptyBodySchema.parse(undefined)).toEqual({});
		expect(refusal(EmptyBodySchema.safeParse({ gameType: 'toy' }))).toBe('unknown field(s): gameType');
	});
});

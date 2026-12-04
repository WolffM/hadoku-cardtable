import { describe, expect, it } from 'vitest';

import { PlatformRoomViewSchema, RoomMemberSchema, roomBaseFields, RoomYouSchema } from './room-view.ts';

const ROOM = {
	id: 'r-abc123',
	name: 'Toy night',
	creator: 'alice-id',
	leader: 'alice-id',
	gameType: 'toy',
	locked: false,
	members: [
		{ id: 'alice-id', name: 'alice', joinedAt: '2026-11-01T00:00:00.000Z', ready: true, avatarId: 'pepper', look: { picture: 'https://cdn.discordapp.com/x.png' } },
		{ id: 'bob-id', name: 'bob', joinedAt: '2026-11-01T00:05:00.000Z', ready: false },
	],
	seats: ['alice-id', null],
	createdAt: '2026-11-01T00:00:00.000Z',
	testing: false,
	scheduledFor: null,
	minTier: 'friend',
};

describe('the room view every game shares', () => {
	it('names exactly the fields every room has, whatever it plays', () => {
		expect(Object.keys(roomBaseFields).sort()).toStrictEqual(Object.keys(ROOM).sort());
	});

	it('reads a room as it was sent', () => {
		expect(PlatformRoomViewSchema.parse(ROOM)).toStrictEqual(ROOM);
	});

	it('is a room only with an id, a name, a game type, a lock flag and a member list; every other field falls back', () => {
		for (const key of ['id', 'name', 'gameType', 'locked', 'members'] as const) {
			const { [key]: _gone, ...rest } = ROOM;
			expect(PlatformRoomViewSchema.safeParse(rest).success, key).toBe(false);
		}
		expect(PlatformRoomViewSchema.safeParse({ ...ROOM, id: 'R_1' }).success).toBe(false);
		const { id, name, gameType, locked, members } = ROOM;
		expect(PlatformRoomViewSchema.parse({ id, name, gameType, locked, members, seats: 'two', testing: 'yes', scheduledFor: 5 })).toEqual({
			id,
			name,
			creator: '',
			leader: '',
			gameType,
			locked,
			members,
			seats: [],
			createdAt: '',
			testing: false,
			scheduledFor: null,
		});
	});

	it('leaves out a member it cannot read, not the room, and a member with no character has no avatarId key', () => {
		const parsed = PlatformRoomViewSchema.parse({ ...ROOM, members: [ROOM.members[1], { name: 'no id' }, { ...ROOM.members[1], id: 'carol-id', avatarId: '', ready: 'yes' }] });
		expect(parsed.members).toStrictEqual([ROOM.members[1], { ...ROOM.members[1], id: 'carol-id', ready: false }]);
		expect(Object.keys(RoomMemberSchema.parse({ id: 'a', name: 'a', joinedAt: '', ready: true, avatarId: null }))).not.toContain('avatarId');
	});

	it('the caller’s own row: a leader or ready flag that is not a boolean is false, and no row at all is nobody', () => {
		expect(RoomYouSchema.parse({ id: 'alice-id', leader: true, ready: 'yes' })).toStrictEqual({ id: 'alice-id', leader: true, ready: false });
		expect(RoomYouSchema.parse(undefined)).toStrictEqual({ id: '', leader: false, ready: false });
	});
});

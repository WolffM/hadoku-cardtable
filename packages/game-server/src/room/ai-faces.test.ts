import { describe, expect, it } from 'vitest';

import { drawAvatar, seatPersonas, type PersonaRoom } from './ai-faces.ts';

/*
 * A bot's face is seeded by its room and seat and stored nowhere, so every page and every restart
 * must draw the same one. These rooms pin the faces drawn today: a change to the hash or the
 * shuffle under them re-deals every existing room's bots.
 */

const AI = 'ai';
const room = (id: string, seats: (string | null)[], faces: string[] = []): PersonaRoom => ({
	id,
	seats,
	members: faces.map((avatarId, i) => ({ id: `m${i}`, avatarId })),
});
const faces = (r: PersonaRoom) => seatPersonas(r, AI).map((p) => p?.avatarId ?? null);

describe('seatPersonas', () => {
	it('draws the same faces for the same rooms', () => {
		expect(faces(room('friday-pod', ['m0', AI, AI, null], ['knight']))).toEqual([null, 'brawler', 'gunner', null]);
		expect(faces(room('room-2', [AI, AI, AI, AI]))).toEqual(['brawler', 'cleric', 'chief', 'gunner']);
		expect(faces(room('room-3', [null, AI]))).toEqual([null, 'brawler']);
	});
});

describe('drawAvatar', () => {
	it('draws the same face for a seed, from the faces nobody wears', () => {
		expect(drawAvatar('room-1:0')).toBe('sunny');
		expect(drawAvatar('room-1:0', ['knight'])).toBe('sage');
	});
});

import { describe, expect, it } from 'vitest';

import { effectiveTier, ROOM_FLOOR_TIERS, TIER_ORDER, rankOf } from './tiers.ts';

describe('effectiveTier', () => {
	it('reads a member (a guest the operator verified) as a friend', () => {
		expect(effectiveTier('member')).toBe('friend');
	});

	it('promotes nobody but a member: guest, friend, admin and every other tier stay as they are', () => {
		for (const tier of TIER_ORDER) expect(effectiveTier(tier), tier).toBe(tier === 'member' ? 'friend' : tier);
	});

	it('leaves a tier it has never heard of as it is', () => {
		expect(effectiveTier('moderator')).toBe('moderator');
		expect(effectiveTier('')).toBe('');
	});
});

describe('ROOM_FLOOR_TIERS', () => {
	it('is friends only, and every floor is a tier on the ladder above member', () => {
		expect(ROOM_FLOOR_TIERS).toEqual(['friend']);
		for (const tier of ROOM_FLOOR_TIERS) expect(rankOf(tier), tier).toBeGreaterThan(rankOf('member'));
	});
});

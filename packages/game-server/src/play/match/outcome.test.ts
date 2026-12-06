import { describe, expect, it } from 'vitest';

import { winnerSeatFromLosers } from './outcome.ts';

describe('winnerSeatFromLosers', () => {
	const three = [
		{ seat: 0, playerId: 10 },
		{ seat: 1, playerId: 11 },
		{ seat: 2, playerId: 12 },
	];

	it('names the one seat of three that every loser leaves standing', () => {
		expect(winnerSeatFromLosers(three, [10, 12])).toBe(1);
	});

	it('names nobody while more than one seat still stands, or none does', () => {
		expect(winnerSeatFromLosers(three, [10])).toBeNull();
		expect(winnerSeatFromLosers(three, [10, 11, 12])).toBeNull();
	});
});

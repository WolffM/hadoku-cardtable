import { describe, expect, it } from 'vitest';

import { createSeatControl } from './seat-control.ts';

describe('createSeatControl', () => {
	it('the newest socket takes the seat, and is told who it took it from', () => {
		const seats = createSeatControl();
		expect(seats.take('m1', 0, 's1', 'alice\ntab-a')).toEqual({ replaced: null, sameTab: false });
		expect(seats.take('m1', 0, 's2', 'alice\ntab-b')).toEqual({ replaced: 's1', sameTab: false });
		expect(seats.holds('m1', 0, 's2')).toBe(true);
		expect(seats.holds('m1', 0, 's1')).toBe(false);
		expect(seats.driver('m1', 0)).toBe('s2');
	});

	it('the same tab coming back is sameTab, and an unnamed tab never is', () => {
		const seats = createSeatControl();
		seats.take('m1', 0, 's1', 'alice\ntab-a');
		expect(seats.take('m1', 0, 's2', 'alice\ntab-a')).toEqual({ replaced: 's1', sameTab: true });
		expect(seats.take('m1', 0, 's3', null)).toEqual({ replaced: 's2', sameTab: false });
		expect(seats.take('m1', 0, 's4', null)).toEqual({ replaced: 's3', sameTab: false });
	});

	it('a socket joining again takes nothing from anyone', () => {
		const seats = createSeatControl();
		seats.take('m1', 0, 's1', 'alice\ntab-a');
		expect(seats.take('m1', 0, 's1', 'alice\ntab-a')).toEqual({ replaced: null, sameTab: false });
		expect(seats.holds('m1', 0, 's1')).toBe(true);
	});

	it("a replaced socket's release is false and leaves the driver; the driver's own release empties the seat", () => {
		const seats = createSeatControl();
		seats.take('m1', 0, 's1', null);
		seats.take('m1', 0, 's2', null);
		expect(seats.release('m1', 0, 's1')).toBe(false);
		expect(seats.driver('m1', 0)).toBe('s2');
		expect(seats.release('m1', 0, 's2')).toBe(true);
		expect(seats.driver('m1', 0)).toBeNull();
		expect(seats.release('m1', 0, 's2')).toBe(false);
	});

	it('seats are kept apart: another seat or another match is never taken', () => {
		const seats = createSeatControl();
		seats.take('m1', 0, 's1', 'tab');
		expect(seats.take('m1', 1, 's2', 'tab')).toEqual({ replaced: null, sameTab: false });
		expect(seats.take('m2', 0, 's3', 'tab')).toEqual({ replaced: null, sameTab: false });
		expect([seats.driver('m1', 0), seats.driver('m1', 1), seats.driver('m2', 0)]).toEqual(['s1', 's2', 's3']);
	});

	it('forget clears one match only', () => {
		const seats = createSeatControl();
		seats.take('m1', 0, 's1', null);
		seats.take('m2', 0, 's2', null);
		seats.forget('m1');
		expect(seats.driver('m1', 0)).toBeNull();
		expect(seats.holds('m1', 0, 's1')).toBe(false);
		expect(seats.driver('m2', 0)).toBe('s2');
		expect(seats.take('m1', 0, 's3', null)).toEqual({ replaced: null, sameTab: false });
	});
});

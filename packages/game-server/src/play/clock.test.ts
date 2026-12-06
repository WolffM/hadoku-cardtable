import { describe, expect, it } from 'vitest';

import { ChessClock } from './clock.ts';

const MIN = 60_000;

describe('ChessClock', () => {
	it('spends only the time a seat is waited on', () => {
		const clock = new ChessClock([20 * MIN, 20 * MIN]);
		expect(clock.left(5_000)).toEqual([20 * MIN, 20 * MIN]);
		clock.set([true, false], 10_000);
		expect(clock.left(40_000)).toEqual([20 * MIN - 30_000, 20 * MIN]);
		expect(clock.reading(40_000)).toEqual([
			{ ms: 20 * MIN - 30_000, running: true },
			{ ms: 20 * MIN, running: false },
		]);
	});

	it('pauses on a hand-over and resumes where it stopped', () => {
		const clock = new ChessClock([MIN, MIN]);
		clock.set([true, false], 0);
		expect(clock.set([false, true], 10_000)).toBe(true);
		// Seat 0 is not charged while seat 1 decides.
		expect(clock.left(25_000)).toEqual([50_000, 45_000]);
		clock.set([true, false], 25_000);
		expect(clock.left(30_000)).toEqual([45_000, 45_000]);
	});

	it('says nothing moved when the same seats are still waited on', () => {
		const clock = new ChessClock([MIN, MIN]);
		expect(clock.set([true, false], 0)).toBe(true);
		expect(clock.set([true, false], 1_000)).toBe(false);
		expect(clock.left(2_000)).toEqual([58_000, MIN]);
	});

	it('runs both seats at once when both decide (a mulligan)', () => {
		const clock = new ChessClock([MIN, MIN]);
		clock.set([true, true], 0);
		expect(clock.left(7_000)).toEqual([53_000, 53_000]);
	});

	it('keeps running for a seat that is waited on while disconnected: being away is not a pause', () => {
		// The clock has no idea of a connection; only `set` stops it.
		const clock = new ChessClock([MIN, MIN]);
		clock.set([false, true], 0);
		expect(clock.left(45_000)).toEqual([MIN, 15_000]);
	});

	it('flags the running seat at zero and never goes below it', () => {
		const clock = new ChessClock([20_000, MIN]);
		clock.set([true, false], 0);
		expect(clock.nextFlag(5_000)).toEqual({ seat: 0, inMs: 15_000 });
		expect(clock.flagged(19_999)).toBeNull();
		expect(clock.flagged(20_000)).toBe(0);
		expect(clock.left(90_000)).toEqual([0, MIN]);
	});

	it('keeps a seat with nothing left running while it is waited on, so it is always flagged', () => {
		const clock = new ChessClock([20_000, MIN]);
		clock.set([true, false], 0);
		expect(clock.flagged(19_999)).toBeNull();
		// The clock settles at zero while the seat is still waited on: it keeps running.
		expect(clock.set([true, false], 20_000)).toBe(false);
		expect(clock.flagged(20_000)).toBe(0);
		expect(clock.nextFlag(20_000)).toEqual({ seat: 0, inMs: 0 });
		// A seat that answered with its last millisecond is flagged the next time it is waited on.
		const last = new ChessClock([20_000, MIN]);
		last.set([true, false], 0);
		last.set([false, true], 20_000);
		expect(last.flagged(20_000)).toBeNull();
		expect(last.set([true, false], 30_000)).toBe(true);
		expect(last.flagged(30_000)).toBe(0);
	});

	it('has no flag to wait for while nobody runs', () => {
		const clock = new ChessClock([MIN, MIN]);
		expect(clock.nextFlag(0)).toBeNull();
		clock.set([true, true], 0);
		clock.stop(1_000);
		expect(clock.nextFlag(50_000)).toBeNull();
	});

	it('excludes sideboarding: the next game starts from what the last one left, however long the break', () => {
		const game1 = new ChessClock([20 * MIN, 20 * MIN]);
		game1.set([true, false], 0);
		game1.set([false, true], 3 * MIN);
		game1.stop(5 * MIN);
		const carried = game1.left(5 * MIN);
		expect(carried).toEqual([17 * MIN, 18 * MIN]);
		// Ten minutes of sideboarding later, game 2 starts with exactly what was carried.
		const game2 = new ChessClock(carried);
		expect(game2.left(15 * MIN)).toEqual([17 * MIN, 18 * MIN]);
	});

	it('adds time to one seat, a running one included, from the moment it is added', () => {
		const clock = new ChessClock([MIN, MIN]);
		clock.set([true, false], 0);
		clock.add(0, 3 * MIN, 10_000);
		expect(clock.left(10_000)).toEqual([50_000 + 3 * MIN, MIN]);
		expect(clock.left(20_000)).toEqual([40_000 + 3 * MIN, MIN]);
		expect(clock.nextFlag(20_000)).toEqual({ seat: 0, inMs: 40_000 + 3 * MIN });
	});

	it('gives a seat at zero its time back', () => {
		const clock = new ChessClock([1_000, MIN]);
		clock.set([true, false], 0);
		expect(clock.flagged(5_000)).toBe(0);
		clock.add(0, 3 * MIN, 5_000);
		expect(clock.flagged(5_000)).toBeNull();
		expect(clock.left(6_000)).toEqual([3 * MIN - 1_000, MIN]);
	});

	it('counts every seat it is handed: of three, only the running one is charged, and it flags at zero', () => {
		const clock = new ChessClock([MIN, MIN, 20_000]);
		clock.set([false, false, true], 0);
		expect(clock.nextFlag(5_000)).toEqual({ seat: 2, inMs: 15_000 });
		expect(clock.flagged(19_999)).toBeNull();
		expect(clock.left(20_000)).toEqual([MIN, MIN, 0]);
		expect(clock.flagged(20_000)).toBe(2);
		expect(clock.reading(20_000)).toEqual([
			{ ms: MIN, running: false },
			{ ms: MIN, running: false },
			{ ms: 0, running: true },
		]);
	});

	it('holds both seats still while paused, whatever is waited on, and says so on every reading', () => {
		const clock = new ChessClock([MIN, MIN]);
		clock.set([true, false], 0);
		clock.pause(true, 10_000);
		expect(clock.paused).toBe(true);
		clock.set([true, true], 15_000);
		expect(clock.left(40_000)).toEqual([50_000, MIN]);
		expect(clock.nextFlag(40_000)).toBeNull();
		expect(clock.reading(40_000)).toEqual([
			{ ms: 50_000, running: false, paused: true },
			{ ms: MIN, running: false, paused: true },
		]);
		clock.pause(false, 40_000);
		expect(clock.reading(40_000)).toEqual([
			{ ms: 50_000, running: false },
			{ ms: MIN, running: false },
		]);
		clock.set([true, false], 40_000);
		expect(clock.left(45_000)).toEqual([45_000, MIN]);
	});
});

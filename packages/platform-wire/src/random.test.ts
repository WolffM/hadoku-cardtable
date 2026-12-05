import { describe, expect, it } from 'vitest';

import { hashSeed, mulberry32, pickNotLast, shuffle } from './random.ts';

/*
 * Every seeded output a player can meet (a draft's packs and bots, a bot's face, a match's music,
 * the sound queue's order) is these functions' output, so each one is pinned to the number it
 * gives today: a change to any of them re-deals what a replay or a reload must find the same.
 */

describe('hashSeed', () => {
	it('is FNV-1a over the string', () => {
		expect(hashSeed('friday-cube')).toBe(3900267336);
		expect(hashSeed('a')).toBe(3826002220);
		expect(hashSeed('')).toBe(2166136261);
	});
});

describe('mulberry32', () => {
	it('draws the same five numbers from seed 1 every time', () => {
		const next = mulberry32(1);
		expect(Array.from({ length: 5 }, next)).toEqual([
			0.6270739405881613, 0.002735721180215478, 0.5274470399599522, 0.9810509674716741, 0.9683778982143849,
		]);
	});
});

describe('shuffle', () => {
	it('deals 0..9 on seed 7 in one order, into a new array', () => {
		const items = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
		expect(shuffle(items, mulberry32(7))).toEqual([6, 5, 8, 1, 2, 3, 4, 7, 9, 0]);
		expect(items).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
	});
});

describe('pickNotLast', () => {
	it('is null for an empty list', () => {
		expect(pickNotLast([], null)).toBeNull();
	});

	it('picks by rand, leaving out the last pick', () => {
		expect(pickNotLast(['a', 'b', 'c'], null, () => 0)).toBe('a');
		expect(pickNotLast(['a', 'b', 'c'], null, () => 0.999)).toBe('c');
		expect(pickNotLast(['a', 'b', 'c'], 'a', () => 0)).toBe('b');
	});

	it('repeats only what is alone', () => {
		expect(pickNotLast(['a'], 'a')).toBe('a');
		let last: string | null = null;
		for (let i = 0; i < 200; i++) {
			const next: string | null = pickNotLast(['a', 'b'], last);
			expect(next).not.toBe(last);
			last = next;
		}
	});
});

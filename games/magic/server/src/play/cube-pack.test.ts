import { describe, expect, it } from 'vitest';
import type { DraftPlan } from '@hadoku/shared';

import { cubePackOf, DEFAULT_PACK_SIZE } from './cube-pack.js';

const CUBES: Record<string, { name: string }[]> = {
	vintage: [{ name: 'Black Lotus' }, { name: 'Lightning Bolt' }, { name: 'Counterspell' }],
	pauper: [{ name: 'Lightning Bolt' }, { name: 'Pestilence' }],
};
const cubeCards = (id: string) => CUBES[id] ?? null;
const cube = (cubeId: string) => ({ kind: 'cube' as const, cubeId });
const set = { kind: 'set' as const, code: 'BLB', style: 'realistic' as const };

describe('cubePackOf', () => {
	it("a cube draft's pack is its cube's cards, at the draft's own pack size", () => {
		const plan: DraftPlan = { rounds: [cube('vintage'), cube('vintage'), cube('vintage')] };
		expect(cubePackOf(plan, cubeCards, [12, 12, 12])).toEqual({ cards: ['Black Lotus', 'Lightning Bolt', 'Counterspell'], size: 12 });
		expect(cubePackOf(plan, cubeCards)?.size).toBe(DEFAULT_PACK_SIZE);
	});

	it("leaves out the plan's without, takes each cube once, and sizes by the first cube round", () => {
		const plan: DraftPlan = { rounds: [set, cube('vintage'), cube('pauper')], without: ['Black Lotus'] };
		expect(cubePackOf(plan, cubeCards, [14, 15, 9])).toEqual({ cards: ['Lightning Bolt', 'Counterspell', 'Lightning Bolt', 'Pestilence'], size: 15 });
	});

	it("a set draft, or a cube the store no longer has, opens Forge's own booster", () => {
		expect(cubePackOf({ rounds: [set, set, set] }, cubeCards)).toBeNull();
		expect(cubePackOf({ rounds: [cube('gone'), cube('gone'), cube('gone')] }, cubeCards)).toBeNull();
	});
});

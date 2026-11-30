/**
 * A draft deals its room's format by seat count (`docs/planning/wave134-2026-11-30.md`, decisions 1–4):
 * the format `choice` names, else the first stored format whose seat range holds the pod's dealt seats,
 * else the ordinary draft (the plan's three rounds of 15). A plan with a realistic-set round ignores
 * formats. Against the real shipped cube, through `createDraftRooms`' own `open`.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DraftCard, DraftPlan, PoolSource, RulesetDraft } from '@hadoku/shared';

import { createSeatPresence, SEAT_RELEASE_MS } from './socket.js';
import { createDraftRooms, stateOf, type DraftRooms, type PoolSourceResolver } from './draftRooms.js';
import { singlePoolResolver } from './draftRooms.testing.ts';
import { loadPool, type CubePool } from './pool.js';

const BUNDLED_POOL_FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json');

let pool: CubePool;

beforeAll(() => {
	const load = loadPool(BUNDLED_POOL_FIXTURE);
	if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
	pool = load.pool;
});

/** Bolt Cube's two formats, as a Cube Cobra import stores them (synthetic: the shape, not the cube). */
const BOLT_STEPS = [
	{ kind: 'pick', n: 1 },
	{ kind: 'burn', n: 1 },
	{ kind: 'pass' },
	{ kind: 'pick', n: 2 },
	{ kind: 'burn', n: 2 },
	{ kind: 'pass' },
	{ kind: 'pick', n: 1 },
	{ kind: 'burn-random', n: 1 },
] as const;

const BOLT: RulesetDraft = {
	formats: [
		{ title: '4-8 Player Draft', seats: [4, 8], packs: Array.from({ length: 3 }, () => ({ size: 11, steps: null })) },
		{ title: '2 Player Draft', seats: [2, 2], packs: Array.from({ length: 8 }, () => ({ size: 8, steps: [...BOLT_STEPS] })) },
	],
	choice: null,
};

function rooms(resolver: PoolSourceResolver = singlePoolResolver(pool).resolver): DraftRooms {
	return createDraftRooms({
		resolver,
		defaultPlan: singlePoolResolver(pool).defaultPlan,
		now: () => 1_700_000_000_000,
		storeDir: null,
		presence: createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 }),
	});
}

/** Each round's pack sizes, one per seat. */
function shape(rounds: readonly (readonly (readonly DraftCard[])[])[]): number[][] {
	return rounds.map((round) => round.map((pack) => pack.length));
}

function dealt(seats: number, draft: RulesetDraft | null, plan?: DraftPlan): ReturnType<typeof stateOf> {
	const r = rooms();
	r.setPodLookup(() => ({ seats, humans: [], bots: [], plan: plan ?? singlePoolResolver(pool).defaultPlan }));
	return stateOf(r.open(`pod-${seats}`, draft));
}

describe("a draft deals its room's format by seat count", () => {
	it('two seats on the Bolt formats: 8 rounds of 8, each round carrying the stepped pass', () => {
		const state = dealt(2, BOLT);
		expect(state.packCount).toBe(8);
		expect(shape(state.rounds)).toEqual(Array.from({ length: 8 }, () => [8, 8]));
		expect(state.queues.map((q) => q.map((p) => p.length))).toEqual([[8], [8]]);
		expect(state.roundSizes).toEqual(Array.from({ length: 8 }, () => 8));
		expect(state.roundSteps).toEqual(Array.from({ length: 8 }, () => BOLT_STEPS));
	});

	it('six seats on the Bolt formats: 3 rounds of 11, pick 1 pass', () => {
		const state = dealt(6, BOLT);
		expect(state.packCount).toBe(3);
		expect(shape(state.rounds)).toEqual(Array.from({ length: 3 }, () => [11, 11, 11, 11, 11, 11]));
		expect(state.roundSizes).toEqual([11, 11, 11]);
		expect(state.roundSteps).toEqual([null, null, null]);
	});

	it('three seats, which no Bolt format holds: the ordinary 3 rounds of 15', () => {
		const state = dealt(3, BOLT);
		expect(state.packCount).toBe(3);
		expect(state.packSize).toBe(15);
		expect(shape(state.rounds)).toEqual(Array.from({ length: 3 }, () => [15, 15, 15]));
	});

	it("the room's choice overrides the seat count", () => {
		const state = dealt(6, { ...BOLT, choice: 1 });
		expect(state.packCount).toBe(8);
		expect(shape(state.rounds)).toEqual(Array.from({ length: 8 }, () => [8, 8, 8, 8, 8, 8]));
	});

	it('no ruleset draft at all is the ordinary draft, as before', () => {
		const r = rooms();
		r.setPodLookup(() => ({ seats: 2, humans: [], bots: [], plan: singlePoolResolver(pool).defaultPlan }));
		const state = stateOf(r.open('pod-plain'));
		expect(state.packCount).toBe(3);
		expect(shape(state.rounds)).toEqual([[15, 15], [15, 15], [15, 15]]);
	});

	it('a plan with a realistic-set round ignores the formats', () => {
		const REALISTIC: PoolSource = { kind: 'set', code: 'ISD', style: 'realistic' };
		const cube: PoolSource = { kind: 'cube', cubeId: 'default' };
		const resolver: PoolSourceResolver = {
			cards: (src) => {
				if (src.kind === 'set' && src.style === 'realistic') throw new Error('a realistic round must never ask the resolver for a pool');
				return pool.cards;
			},
			name: (src) => (src.kind === 'set' ? src.code : src.cubeId),
		};
		const r = rooms(resolver);
		r.setPodLookup(() => ({ seats: 2, humans: [], bots: [], plan: { rounds: [REALISTIC, cube, cube] } }));
		r.cacheRealisticRound('pod-realistic', 0, [pool.cards.slice(0, 15), pool.cards.slice(15, 30)]);
		const state = stateOf(r.open('pod-realistic', BOLT));
		expect(state.packCount).toBe(3);
		expect(shape(state.rounds)).toEqual([[15, 15], [15, 15], [15, 15]]);
	});
});

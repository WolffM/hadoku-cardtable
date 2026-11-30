/**
 * A resolver (and the matching default plan) for a server with exactly one cube, under one id: the
 * shape every draft room used before per-room plans existed. For tests.
 */

import type { DraftCard, DraftPlan, PoolSource } from '@hadoku/shared';

import type { PoolSourceResolver } from './draftRooms.ts';

export function singlePoolResolver(cube: { meta: { name: string }; cards: readonly DraftCard[] }): {
	resolver: PoolSourceResolver;
	defaultPlan: DraftPlan;
} {
	const source: PoolSource = { kind: 'cube', cubeId: 'default' };
	return {
		resolver: { cards: () => cube.cards, name: () => cube.meta.name },
		defaultPlan: { rounds: [source, source, source] },
	};
}

/**
 * The pack Booster Tutor opens in a drafted match: a pack of the cube the decks came from (operator,
 * 2026-12-30: *"in cube, it should open a cube pack, not a random magic pack"*). Forge opens a random
 * booster of a random edition (`MakeCardEffect`'s `Booster$`); the bridge hands Forge this list instead
 * (`bridge/CubePack.java`), and each cast draws `size` of its cards at random.
 *
 * The cube is the plan's: every cube round's cards, each cube once, less the plan's `without` (the cards
 * the leader chose to draft without). A plan with no cube round (a set draft) opens Forge's own booster.
 */
import type { DraftPlan } from '@hadoku/shared';

import type { CubePack } from './forge-spec.js';

/** A paper booster's size, for a cube round whose own size the draft does not say. */
export const DEFAULT_PACK_SIZE = 15;

/**
 * The cube pack of `plan`, or null when no round of it is a cube. `cubeCards` is the cube store's lookup;
 * `roundSizes` the draft's own pack size per round, when its draft is known.
 */
export function cubePackOf(plan: DraftPlan, cubeCards: (cubeId: string) => readonly { name: string }[] | null, roundSizes?: readonly number[]): CubePack | null {
	const cubeRounds = plan.rounds.flatMap((round, r) => (round.kind === 'cube' ? [{ cubeId: round.cubeId, r }] : []));
	if (cubeRounds.length === 0) return null;
	const without = new Set(plan.without ?? []);
	const seen = new Set<string>();
	const cards: string[] = [];
	for (const { cubeId } of cubeRounds) {
		if (seen.has(cubeId)) continue;
		seen.add(cubeId);
		for (const card of cubeCards(cubeId) ?? []) if (!without.has(card.name)) cards.push(card.name);
	}
	if (cards.length === 0) return null;
	return { cards, size: roundSizes?.[cubeRounds[0]!.r] ?? DEFAULT_PACK_SIZE };
}

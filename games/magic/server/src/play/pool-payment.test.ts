/**
 * A payment the floating pool can finish is the player's, never cancelled for them.
 *
 * Reported from prod: a {2}{W/P} creature cast with {W}{W} floating and no untapped land. Life paid
 * the {W/P} ("{2} (2 life paid for phyrexian mana)"), and the server pressed Cancel at once
 * (`ask-unanswerable` "nothing can pay {2} …"): the unpayable check counted highlighted cards and
 * Forge's Auto, and neither sees the pool. Forge's Auto plan is worked out once per payment, so the
 * life payment left it as dead as the whole {2}{W/P} had made it.
 *
 * So the check counts every floating mana of a colour the bridge says pays part of the cost
 * (`poolPays`): a pool that can finish the payment keeps it open, a pool that cannot still does
 * not (Mana Leak's {3} with one mana floating is still declined for the player).
 */
import { describe, expect, it } from 'vitest';
import { DELTA_TYPE, deltaKey, manaPoolOf, parseServerFrame, type ServerFrame } from '@hadoku/forge-wire';

import { answerability } from './auto.js';
import { readPromptFacts, type SeatNotes } from './prompt-facts.js';
import { createProjector, type StateFrame } from './visibility.js';

type Pool = NonNullable<SeatNotes['floating']>;

/** Forge's `PlayerView.Mana` as it crosses: every `ManaAtom` byte (W 1, U 2, B 4, R 8, G 16, C 32) and its count. */
function manaMap(counts: Partial<Record<1 | 2 | 4 | 8 | 16 | 32, number>>) {
	return { t: 'map', v: [16, 32, 1, 2, 4, 8].map((b) => [{ t: 'byte', v: b }, { t: 'int', v: counts[b as 1] ?? 0 }]) };
}

function paymentPrompt(message: string, poolPays?: readonly string[]): ServerFrame {
	return parseServerFrame({
		kind: 'notify',
		method: 'showPromptMessage',
		player: { kind: 'player', id: 1 },
		message,
		card: { kind: 'card', id: 17 },
		...(poolPays === undefined ? {} : { poolPays }),
	});
}

/** Forge's payment bar with its Auto dead (`ensureAutoPayManaSources` found nothing) and Cancel live. */
const deadAuto = parseServerFrame({
	kind: 'notify',
	method: 'updateButtons',
	owner: { kind: 'player', id: 1 },
	label1: 'Auto',
	label2: 'Cancel',
	enable1: false,
	enable2: true,
	focus1: false,
});

function notes(message: string, actionable: readonly number[], floating: Pool | null, poolPays?: readonly string[]): SeatNotes {
	return { playerId: 1, prompt: paymentPrompt(message, poolPays), buttons: deadAuto, actionable, openAsks: 0, floating };
}

const verdict = (n: SeatNotes) => answerability({ kind: 'payment', facts: readPromptFacts(n) }).verdict;

describe('the floating pool, in the unpayable check', () => {
	it('keeps a Phyrexian payment open once life paid its shard and the pool pays the rest', () => {
		const paid = notes('Porcelain Legionnaire - Creature 3 / 1\n\nPay Mana Cost: {2} (2 life paid for phyrexian mana)', [], [{ color: 'W', count: 2 }], ['W']);
		expect(readPromptFacts(paid).noWayToPay).toBe(false);
		expect(verdict(paid)).toBe('answerable');
		// The same window, highlighting the land that made the mana (prod's shape): still the player's.
		expect(verdict({ ...paid, actionable: [31] })).toBe('answerable');
	});

	it('holds for every Phyrexian symbol and for a cost with no Phyrexian mana at all', () => {
		for (const [message, pool, pays, cards] of [
			['Pay Mana Cost: {1} (2 life paid for phyrexian mana)', [{ color: 'B', count: 1 }], ['B'], []],
			['Pay Mana Cost: {G} (2 life paid for phyrexian mana)', [{ color: 'G', count: 1 }], ['G'], []],
			['Pay Mana Cost: {3}{R} (4 life paid for phyrexian mana)', [{ color: 'R', count: 2 }], ['R'], [40, 41]],
			['Pay Mana Cost: {1}{U}', [{ color: 'U', count: 1 }], ['U'], [61]],
			['Pay Mana Cost: {2}', [{ color: 'C', count: 2 }], ['C'], []],
		] as const) {
			expect(verdict(notes(message, cards, pool as unknown as Pool, pays)), message).toBe('answerable');
		}
	});

	it('still declines a cost the pool and the highlighted cards together cannot finish', () => {
		// Mana Leak's {3} with one mana floating and nothing to tap.
		expect(verdict(notes('Pay Mana Cost: {3}', [], [{ color: 'U', count: 1 }], ['U']))).toBe('unanswerable');
		// Floating mana of a colour that pays none of it is not counted: {R} floats, {W}{W} is asked.
		expect(verdict(notes('Pay Mana Cost: {W}{W}', [], [{ color: 'R', count: 2 }, { color: 'W', count: 1 }], ['W']))).toBe('unanswerable');
		// A pool the bridge names no colour of pays nothing.
		expect(verdict(notes('Pay Mana Cost: {2}', [], [{ color: 'W', count: 2 }]))).toBe('unanswerable');
		// Nothing known about the pool counts none of it, as before.
		expect(verdict(notes('Pay Mana Cost: {2}', [], null, ['W']))).toBe('unanswerable');
	});
});

describe('the pool as Forge sends it', () => {
	it('reads PlayerView.Mana by ManaAtom byte, colourless at 32, zeros dropped, WUBRG then C', () => {
		expect(manaPoolOf({ Mana: manaMap({ 1: 2, 32: 1, 8: 0 }) }, 'Mana')).toEqual([
			{ color: 'W', count: 2 },
			{ color: 'C', count: 1 },
		]);
		expect(manaPoolOf({ Mana: { t: 'map', v: [] } }, 'Mana')).toEqual([]);
		expect(manaPoolOf({ Mana: { t: 'map', v: [[{ t: 'byte', v: 64 }, { t: 'int', v: 3 }]] } }, 'Mana')).toEqual([]);
		expect(manaPoolOf(undefined, 'Mana')).toEqual([]);
	});

	it('is the seat’s own pool on its projector, null before the seat has a player', () => {
		const projector = createProjector();
		expect(projector.floatingMana()).toBeNull();
		projector.setViewer(0);
		projector.project({
			kind: 'notify',
			method: 'applyDelta',
			payload: {
				packet: {
					seq: 1,
					checksum: 0,
					checksumProperties: [],
					newObjects: {
						[deltaKey(DELTA_TYPE.player, 0)]: { _type: DELTA_TYPE.player, _id: 0, Mana: manaMap({ 1: 2 }) },
						[deltaKey(DELTA_TYPE.player, 1)]: { _type: DELTA_TYPE.player, _id: 1, Mana: manaMap({ 4: 3 }) },
					},
					objectDeltas: {},
					events: [],
				},
			},
		} as StateFrame);
		expect(projector.floatingMana()).toEqual([{ color: 'W', count: 2 }]);
	});
});

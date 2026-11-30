/**
 * Auto-pay keeps as many cards in hand castable as it can, against real Forge.
 *
 * Draft Major #1, R2 game 2: casting Valley Rotcaller ({1}{B}), Forge's Auto (which the server
 * presses for the seat's own cast, `unambiguousPayment: 'forgeAuto'`) tapped a Swamp and a Plains
 * and kept Mudflat Village, whose {B} is spendable only on a creature spell. That stranded
 * Consumed by Greed ({1}{B}{B}, an instant) in hand: one Swamp and a Village that cannot pay for it.
 * The operator, 2026-11-29: auto-pay quietly does its best to keep as many cards in hand castable as
 * possible. The Village's {B} and a Plains pay for the Rotcaller and leave both Swamps.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/w129-b \
 *   pnpm exec vitest run games/magic/server/src/play/w129-autopay-hand.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { describe, expect, it } from 'vitest';

import { available, castNamed, deck, finishMulligan, forgeFrames, inOwnMain, startScenario, scenarioText, timeline, waitUntil, type Scenario } from './scenario.js';

const title = available.ok
	? 'auto-pay that keeps the hand castable, against real Forge'
	: `auto-pay that keeps the hand castable, against real Forge — SKIPPED: ${available.reason}`;

const DECKS: [string, string] = [deck('Swamps', ['40 Swamp']), deck('Forests', ['40 Forest'])];

/** The card ids of the last offer Forge itself sent seat 0 from line `from` on. */
function lastOffer(s: Scenario, from: number): number[] {
	const offer = forgeFrames(s, 0, from).findLast((f) => f.method === 'setWeaklySelectable');
	return (offer?.cards ?? []).map((c) => c.id);
}

/** {@link lastOffer} once it holds `card` (or, with none, once it is not empty), or after 5 s: a window's offer can follow its prompt. */
async function offerOf(s: Scenario, from: number, card?: number): Promise<number[]> {
	const by = Date.now() + 5_000;
	const done = (ids: number[]): boolean => (card === undefined ? ids.length > 0 : ids.includes(card));
	while (!done(lastOffer(s, from)) && Date.now() < by) await new Promise((r) => setTimeout(r, 50));
	return lastOffer(s, from);
}

/** Seat 0's own main phase on the scripted board. */
async function atOwnMain(seed: number, scenario: string): Promise<Scenario> {
	if (!available.ok) throw new Error(available.reason);
	const s = await startScenario(available.config, { seed, decks: DECKS, scenario: scenarioText(scenario) });
	await finishMulligan(s);
	await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, "seat 0's main phase with the scripted board", 60_000, s);
	return s;
}

const tapped = (s: Scenario, name: string): boolean[] => s.zone(0, 'Battlefield').filter((c) => c.name === name).map((c) => c.tapped);

describe.skipIf(!available.ok)(title, () => {
	it('the Major: Valley Rotcaller is paid with the Village’s {B} and a Plains, and Consumed by Greed stays castable', async () => {
		const s = await atOwnMain(1294, 'w129-autopay-village');
		try {
			const lineFrom = s.lines.length;
			const sentFrom = s.sent.length;
			await castNamed(s, 0, 'Valley Rotcaller');
			const board = JSON.stringify(s.zone(0, 'Battlefield').map((c) => `${c.name}${c.tapped ? ' (tapped)' : ''}`));
			expect(tapped(s, 'Mudflat Village'), `the Village paid: ${board}\n${timeline(s, 0, lineFrom, sentFrom)}`).toEqual([true]);
			expect(tapped(s, 'Swamp'), `both Swamps are left: ${board}`).toEqual([false, false]);
			expect(tapped(s, 'Plains').filter(Boolean), `one Plains paid the {1}: ${board}`).toHaveLength(1);
			const greed = s.zone(0, 'Hand').find((c) => c.name === 'Consumed by Greed')!;
			await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, "seat 0's main phase after the Rotcaller", 20_000, s);
			expect(await offerOf(s, lineFrom, greed.id), 'Consumed by Greed is offered after the Rotcaller').toContain(greed.id);
		} finally {
			await s.stop();
		}
	}, 180_000);

	it('nothing in hand to keep castable: Auto pays as it always has, a Swamp and a Plains', async () => {
		const s = await atOwnMain(1295, 'w129-autopay-plain');
		try {
			await castNamed(s, 0, 'Valley Rotcaller');
			const board = JSON.stringify(s.zone(0, 'Battlefield').map((c) => `${c.name}${c.tapped ? ' (tapped)' : ''}`));
			expect(tapped(s, 'Mudflat Village'), board).toEqual([false]);
			expect(tapped(s, 'Swamp').filter(Boolean), board).toHaveLength(1);
			expect(tapped(s, 'Plains').filter(Boolean), board).toHaveLength(1);
		} finally {
			await s.stop();
		}
	}, 180_000);
});

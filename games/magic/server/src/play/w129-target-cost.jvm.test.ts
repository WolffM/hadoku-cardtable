/**
 * A spell whose cost falls with its target is offered at the lower cost when a legal target earns
 * it, against real Forge.
 *
 * Draft Major #1, R3 game 3: Dire Downdraft ({3}{U}, "costs {1} less to cast if it targets an
 * attacking or tapped creature") was never offered with three mana open and an attacker in play,
 * and every click on it was refused as not offered. The fork's `AvailableActions` priced the spell
 * with no target chosen, so `CostAdjustment`'s `ValidTarget` reduction never applied; by CR 601.2c
 * the targets are chosen before the total cost is determined (601.2f), so the reduction a legal
 * target earns is part of what the spell can cost.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/w129-a \
 *   pnpm exec vitest run games/magic/server/src/play/w129-target-cost.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { describe, expect, it } from 'vitest';

import {
	available,
	deck,
	finishMulligan,
	forgeFrames,
	inOwnMain,
	landPayer,
	scenarioText,
	startScenario,
	timeline,
	waitUntil,
	type Scenario,
} from './scenario.js';

const title = available.ok
	? 'a cost reduction that depends on the target, against real Forge'
	: `a cost reduction that depends on the target, against real Forge — SKIPPED: ${available.reason}`;

const DECKS: [string, string] = [deck('Islands', ['40 Island']), deck('Forests', ['40 Forest'])];

const DOWNDRAFT = 'Dire Downdraft';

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

/** Seat 0 is the one Forge asks at its own priority in `phase`, the window kept or passed. */
const reached = (s: Scenario, phase: string): boolean =>
	(s.prompt(0).startsWith('Priority: A') && s.prompt(0).includes(`\nPhase: ${phase}\n`)) ||
	s.logs.some((l) => l.evt === 'auto-passed' && l.seat === 0 && l.phase === phase);

/** Cast Dire Downdraft on the other seat's Grizzly Bears, paying by Auto or by the lands, and wait for it to resolve. */
async function castOnBears(s: Scenario): Promise<void> {
	const downdraft = s.zone(0, 'Hand').find((c) => c.name === DOWNDRAFT)!;
	const bears = s.zone(0, 'Battlefield', 1).find((c) => c.name === 'Grizzly Bears')!;
	const pay = landPayer(s, 0);
	let targeted = false;
	let placed = false;
	s.select(0, downdraft.id);
	await waitUntil(
		() => {
			s.answerAsks();
			if (!targeted && /Select target creature/.test(s.prompt(0))) {
				targeted = true;
				s.select(0, bears.id);
			}
			pay();
			// The Bears' owner puts it on the top or bottom of their library: Top.
			if (!placed && /Choose a library position/.test(s.prompt(1)) && s.buttons(1)?.enable1 === true) {
				placed = true;
				s.ok(1);
			}
			return s.zone(0, 'Graveyard').some((c) => c.name === DOWNDRAFT) && !s.zone(0, 'Battlefield', 1).some((c) => c.id === bears.id);
		},
		'Dire Downdraft to resolve on the Grizzly Bears',
		30_000,
		s,
	);
}

describe.skipIf(!available.ok)(title, () => {
	it('the Major: an attacker in play and three Islands, Dire Downdraft is offered and cast on it for {2}{U}', async () => {
		if (!available.ok) return;
		const s = await startScenario(available.config, { seed: 1291, decks: DECKS, scenario: scenarioText('w129-downdraft-attacker') });
		try {
			const lineFrom = s.lines.length;
			const sentFrom = s.sent.length;
			await finishMulligan(s);
			// The attacker holds the step's first priority (the server passes it: B has nothing to
			// do, or B passes it here once), and then the window is seat 0's.
			let passed = false;
			await waitUntil(
				() => {
					s.answerAsks();
					if (!passed && /^Priority: B/.test(s.prompt(1)) && /Declare Attackers Step/.test(s.prompt(1)) && s.buttons(1)?.enable1 === true) {
						passed = true;
						s.ok(1);
					}
					return reached(s, 'Declare Attackers Step');
				},
				"seat 0's priority in the other seat's Declare Attackers Step",
				60_000,
				s,
			);
			const downdraft = s.zone(0, 'Hand').find((c) => c.name === DOWNDRAFT)!;
			const passedOver = s.logs.filter((l) => l.evt === 'auto-passed' && l.seat === 0 && l.phase === 'Declare Attackers Step');
			expect(passedOver, `the server passed seat 0's window with Dire Downdraft in hand\n${timeline(s, 0, lineFrom, sentFrom)}`).toEqual([]);
			expect(await offerOf(s, lineFrom, downdraft.id), `Dire Downdraft is in the set Forge offers\n${timeline(s, 0, lineFrom, sentFrom)}`).toContain(downdraft.id);

			await castOnBears(s);
			expect(s.zone(0, 'Battlefield').filter((c) => c.name === 'Island').every((c) => c.tapped), 'all three Islands paid {2}{U}').toBe(true);
		} finally {
			await s.stop();
		}
	}, 180_000);

	it('a tapped creature earns it too: offered in the main phase and cast for {2}{U}', async () => {
		if (!available.ok) return;
		const s = await startScenario(available.config, { seed: 1292, decks: DECKS, scenario: scenarioText('w129-downdraft-tapped') });
		try {
			const lineFrom = s.lines.length;
			await finishMulligan(s);
			await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, "seat 0's main phase with the scripted board", 60_000, s);
			const downdraft = s.zone(0, 'Hand').find((c) => c.name === DOWNDRAFT)!;
			expect(await offerOf(s, lineFrom, downdraft.id), `Dire Downdraft is in the set Forge offers\n${timeline(s, 0, lineFrom)}`).toContain(downdraft.id);
			await castOnBears(s);
			expect(s.zone(0, 'Battlefield').filter((c) => c.name === 'Island').every((c) => c.tapped)).toBe(true);
		} finally {
			await s.stop();
		}
	}, 180_000);

	it('the control: no attacking or tapped creature, and three Islands do not offer it at {3}{U}', async () => {
		if (!available.ok) return;
		const s = await startScenario(available.config, { seed: 1293, decks: DECKS, scenario: scenarioText('w129-downdraft-untapped') });
		try {
			const lineFrom = s.lines.length;
			await finishMulligan(s);
			await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, "seat 0's main phase with the scripted board", 60_000, s);
			const downdraft = s.zone(0, 'Hand').find((c) => c.name === DOWNDRAFT)!;
			const offer = await offerOf(s, lineFrom);
			// The Islands are offered for their mana: the read is of a real offer, not an empty one.
			expect(offer.length, `Forge sent seat 0 an offer\n${timeline(s, 0, lineFrom)}`).toBeGreaterThan(0);
			expect(offer).not.toContain(downdraft.id);
		} finally {
			await s.stop();
		}
	}, 180_000);
});

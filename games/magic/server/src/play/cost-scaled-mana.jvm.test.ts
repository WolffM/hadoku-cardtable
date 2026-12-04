/**
 * A mana ability whose amount is read off its own cost pays for a spell from the hand, against real Forge.
 *
 * Food Chain ("Exile a creature you control: Add X mana of any one color, where X is 1 plus the exiled
 * creature's mana value. Spend this mana only to cast creature spells.") makes as much mana as the card its
 * cost exiles is worth; Priest of Yawgmoth, as much as the artifact its cost sacrifices. Forge prices a spell
 * in hand (`AvailableActions.canAfford`) with its AI payer, which reads that amount before any cost is paid,
 * when there is no exiled or sacrificed card to read it from, and so skips the source as making nothing. A
 * creature only Food Chain could pay for was then never offered, a click on it was refused, and a player had
 * to make the mana first.
 *
 * `scenarios/cost-scaled-food-chain.state` and `scenarios/cost-scaled-priest.state`: each board holds the
 * source and the card its cost takes, and no land.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/cost-scaled \
 *   pnpm exec vitest run games/magic/server/src/play/cost-scaled-mana.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, forgeFrames, inOwnMain, scenarioText, startScenario, timeline, waitUntil, type Card, type Scenario } from './scenario.js';

const DECKS: [string, string] = [deck('Forests', ['40 Forest']), deck('Plains', ['40 Plains'])];

const MAIN1 = 'Main phase, precombat';

/** The card ids of the last offer Forge itself sent seat 0 from line `from` on. */
function lastOffer(s: Scenario, from: number): number[] {
	const offer = forgeFrames(s, 0, from).findLast((f) => f.method === 'setWeaklySelectable');
	return (offer?.cards ?? []).map((c) => c.id);
}

/** {@link lastOffer} once it holds `card`, or after 5 s: a window's offer can follow its prompt. */
async function offerOf(s: Scenario, from: number, card: number): Promise<number[]> {
	const by = Date.now() + 5_000;
	while (!lastOffer(s, from).includes(card) && Date.now() < by) await new Promise((r) => setTimeout(r, 50));
	return lastOffer(s, from);
}

/** The server's passes of seat 0's first main phase. */
const mainPasses = (s: Scenario): Record<string, unknown>[] => s.logs.filter((l) => l.evt === 'auto-passed' && l.seat === 0 && l.phase === MAIN1);

/** Seat 0 holds the scripted hand, and Forge asks it in its main phase or the server passed that window. */
async function scriptedMain(s: Scenario, hand: readonly string[]): Promise<void> {
	await waitUntil(
		() => {
			s.answerAsks();
			const held = s.zone(0, 'Hand').map((c) => c.name);
			return hand.every((name) => held.includes(name)) && (inOwnMain(s, 0, 1) || mainPasses(s).length > 0);
		},
		"seat 0's main phase with the scripted board",
		60_000,
		s,
	);
}

const named = (cards: Card[], name: string): Card => {
	const card = cards.find((c) => c.name === name);
	if (card === undefined) throw new Error(`no ${name} in ${cards.map((c) => c.name).join(', ')}`);
	return card;
};

/**
 * Click `spell` in seat 0's hand: Forge opens its payment rather than refusing the click. Then pay with
 * `source`, giving its cost `fodder` when Forge asks for a card matching `costPrompt`, until the spell is on
 * the battlefield.
 */
async function castWith(s: Scenario, spell: Card, source: Card, fodder: Card, costPrompt: RegExp): Promise<void> {
	const clickFrom = s.lines.length;
	const sentFrom = s.sent.length;
	const refusals = (): unknown[] => forgeFrames(s, 0, clickFrom).filter((f) => f.method === 'flashIncorrectAction');
	s.select(0, spell.id);
	await waitUntil(() => (s.answerAsks(), /Pay Mana Cost/.test(s.prompt(0)) || refusals().length > 0), `${spell.name}'s payment, or Forge's refusal of the click`, 20_000, s);
	expect(refusals(), `Forge refused the click on ${spell.name}\n${timeline(s, 0, clickFrom, sentFrom)}`).toEqual([]);

	let activated = false;
	let given = false;
	await waitUntil(
		() => {
			s.answerAsks();
			const prompt = s.prompt(0);
			if (!activated && /Pay Mana Cost/.test(prompt)) {
				activated = true;
				s.select(0, source.id);
			} else if (activated && !given && costPrompt.test(prompt) && !/Pay Mana Cost/.test(prompt)) {
				given = true;
				s.select(0, fodder.id);
			}
			return s.zone(0, 'Battlefield').some((c) => c.name === spell.name);
		},
		`${spell.name} paid for with ${source.name}'s mana and on the battlefield`,
		45_000,
		s,
	);
}

forgeDescribe('a mana ability whose amount is read off its own cost pays for a spell from the hand, against real Forge', (config) => {
	it('Food Chain and a Grizzly Bears: the Elves and the Courser are offered, the Giant Growth is not, and the Courser is cast with Food Chain', async () => {
		const s = await startScenario(config, { seed: 1581, decks: DECKS, scenario: scenarioText('cost-scaled-food-chain'), skipOpening: true });
		try {
			const lineFrom = s.lines.length;
			const sentFrom = s.sent.length;
			await scriptedMain(s, ['Llanowar Elves', 'Centaur Courser', 'Giant Growth']);
			const hand = s.zone(0, 'Hand');
			const elves = named(hand, 'Llanowar Elves');
			const courser = named(hand, 'Centaur Courser');
			const growth = named(hand, 'Giant Growth');
			expect(mainPasses(s), `the server passed seat 0's main with creatures in hand Food Chain pays for\n${timeline(s, 0, lineFrom, sentFrom)}`).toEqual([]);

			const offer = await offerOf(s, lineFrom, courser.id);
			expect(offer, `the Llanowar Elves is in the set Forge offers\n${timeline(s, 0, lineFrom, sentFrom)}`).toContain(elves.id);
			expect(offer, 'the Centaur Courser is in the set Forge offers').toContain(courser.id);
			// Food Chain's mana is for creature spells only, and no other source is on the board.
			expect(offer, 'the Giant Growth is not in the set Forge offers').not.toContain(growth.id);

			const battlefield = s.zone(0, 'Battlefield');
			const bears = named(battlefield, 'Grizzly Bears');
			await castWith(s, courser, named(battlefield, 'Food Chain'), bears, /exile/i);
			expect(s.zone(0, 'Exile').map((c) => c.name), "the Bears went to Food Chain's cost").toContain('Grizzly Bears');
		} finally {
			await s.stop();
		}
	}, 180_000);

	it('Priest of Yawgmoth and a Millstone: the Ravenous Rats are offered and cast, the Millstone sacrificed', async () => {
		const s = await startScenario(config, { seed: 1582, decks: [deck('Swamps', ['40 Swamp']), deck('Plains', ['40 Plains'])], scenario: scenarioText('cost-scaled-priest'), skipOpening: true });
		try {
			const lineFrom = s.lines.length;
			const sentFrom = s.sent.length;
			await scriptedMain(s, ['Ravenous Rats']);
			const rats = named(s.zone(0, 'Hand'), 'Ravenous Rats');
			expect(mainPasses(s), `the server passed seat 0's main with a creature in hand the Priest pays for\n${timeline(s, 0, lineFrom, sentFrom)}`).toEqual([]);
			expect(await offerOf(s, lineFrom, rats.id), `the Ravenous Rats is in the set Forge offers\n${timeline(s, 0, lineFrom, sentFrom)}`).toContain(rats.id);

			const battlefield = s.zone(0, 'Battlefield');
			await castWith(s, rats, named(battlefield, 'Priest of Yawgmoth'), named(battlefield, 'Millstone'), /sacrific/i);
			expect(s.zone(0, 'Graveyard').map((c) => c.name), "the Millstone went to the Priest's cost").toContain('Millstone');
		} finally {
			await s.stop();
		}
	}, 180_000);
});

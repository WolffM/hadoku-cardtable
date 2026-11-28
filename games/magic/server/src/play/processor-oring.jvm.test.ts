/**
 * A processor takes an Oblivion Ring'd card, and the Ring then returns nothing — the rules answer
 * a film of this board shows (`processor-oring.state`). Read off real Forge so the film cannot teach
 * a wrong answer: after Blight Herder's cast trigger the Angel is in its owner's graveyard and three
 * Scions are on the battlefield; after Scavenging Ooze exiles it again and Disenchant destroys the
 * Ring, it stays in exile, because the card the Ring would return is a new object.
 */

import { describe, expect, it } from 'vitest';

import { available, deck, finishMulligan, inOwnMain, landPayer, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';

const title = available.ok
	? 'Blight Herder processes an Oblivion Ring’d card; the Ring then returns nothing'
	: `Blight Herder processes an Oblivion Ring’d card; the Ring then returns nothing — SKIPPED: ${available.reason}`;

const names = (s: Scenario, zone: 'Battlefield' | 'Graveyard' | 'Exile', of: number) => s.zone(0, zone, of).map((c) => c.name).sort();
const stackEmpty = (s: Scenario) => /^Stack: Empty$/m.test(s.prompt(0)) && s.buttons(0)?.enable1 === true;

describe.skipIf(!available.ok)(title, () => {
	it('the Angel goes to Bob’s graveyard, three Scions arrive, and no Ring leaving brings it back', async () => {
		if (!available.ok) return;
		const s = await startScenario(available.config, {
			seed: 2811,
			decks: [deck('Plains', ['40 Plains']), deck('Mountains', ['40 Mountain'])],
			scenario: scenarioText('processor-oring'),
		});
		const pay = landPayer(s, 0);
		const step = async (label: string, done: () => boolean, ms = 30_000) =>
			waitUntil(() => {
				s.answerAsks();
				pay();
				return done();
			}, label, ms, s);
		const target = (name: string, of: number) => () => {
			if (!/target/i.test(s.prompt(0))) return;
			const c = s.zone(0, 'Battlefield', of).find((x) => x.name === name) ?? s.zone(0, 'Graveyard', of).find((x) => x.name === name);
			if (c !== undefined) s.select(0, c.id);
		};
		try {
			await finishMulligan(s);
			await step("alice's main phase", () => inOwnMain(s, 0, 3) || inOwnMain(s, 0, 1), 60_000);
			const hand = (n: string) => s.zone(0, 'Hand').find((c) => c.name === n)!;

			// 1. Oblivion Ring takes the Angel.
			s.select(0, hand('Oblivion Ring').id);
			const aimAngel = target('Serra Angel', 1);
			await step('Oblivion Ring exiles Serra Angel', () => (aimAngel(), names(s, 'Exile', 1).includes('Serra Angel') && stackEmpty(s)));
			expect(names(s, 'Exile', 1), 'Bob’s exile: the Angel and the Bolt').toEqual(['Lightning Bolt', 'Serra Angel']);

			// 2. Blight Herder's cast trigger processes both: its "you may" says yes and its pick of Bob's exiled
			// cards (an `order` ask, "Not chosen" / "To graveyard") takes both, as `answerAsks` answers plainly.
			s.select(0, hand('Blight Herder').id);
			await step('Blight Herder resolves', () => s.zone(0, 'Battlefield').some((c) => c.name === 'Blight Herder') && stackEmpty(s));
			expect(names(s, 'Graveyard', 1), 'both processed cards in Bob’s graveyard').toEqual(['Lightning Bolt', 'Serra Angel']);
			expect(names(s, 'Exile', 1), 'Bob’s exile empty').toEqual([]);
			expect(s.zone(0, 'Battlefield').filter((c) => /Scion/.test(c.name)), 'three Eldrazi Scions').toHaveLength(3);
			expect(names(s, 'Battlefield', 0).includes('Oblivion Ring'), 'the Ring still on the battlefield').toBe(true);

			// 3. Scavenging Ooze exiles the Angel from the graveyard again.
			const ooze = s.zone(0, 'Battlefield').find((c) => c.name === 'Scavenging Ooze')!;
			s.select(0, ooze.id);
			const aimGy = () => {
				if (!/target/i.test(s.prompt(0))) return;
				const c = s.zone(0, 'Graveyard', 1).find((x) => x.name === 'Serra Angel');
				if (c !== undefined) s.select(0, c.id);
			};
			await step('Ooze exiles the Angel again', () => (aimGy(), names(s, 'Exile', 1).includes('Serra Angel') && stackEmpty(s)));
			expect(names(s, 'Graveyard', 1), 'the Bolt alone in Bob’s graveyard').toEqual(['Lightning Bolt']);

			// 4. Disenchant the Ring: its leave trigger returns nothing.
			s.select(0, hand('Disenchant').id);
			const aimRing = target('Oblivion Ring', 0);
			await step('Disenchant destroys the Ring', () => (aimRing(), names(s, 'Graveyard', 0).includes('Oblivion Ring') && stackEmpty(s)));
			await new Promise((r) => setTimeout(r, 3_000));
			s.answerAsks();
			expect(names(s, 'Battlefield', 1), 'no Angel back on Bob’s battlefield').toEqual(['Mountain']);
			expect(names(s, 'Exile', 1), 'the Angel stays in exile').toEqual(['Serra Angel']);
			console.log(`[po] final bob bf ${names(s, 'Battlefield', 1)} gy ${names(s, 'Graveyard', 1)} ex ${names(s, 'Exile', 1)}`);
		} finally {
			await s.stop();
		}
	}, 240_000);
});

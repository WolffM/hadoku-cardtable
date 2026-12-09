/**
 * Inside a payment, a source's colours are the ones the payment still owes, against real Forge.
 *
 * Forge fills a chosen any-colour ability from what the cost still needs and asks only between
 * those (`InputPayMana.activateManaAbility`'s `colorNeeded`). The bridge mirrors that on the offer:
 * `SeatGuiOffers.java`'s `owedInPayment` reads the letters the open cost still needs, and
 * `SeatGuiOffers.java`'s `manaFactsOf` hands them to `PromptFacts.java`'s `manaOf`, which narrows
 * an any-colour source's `choose` to them, and to `PromptFacts.java`'s `paysAny`, which marks an
 * ability whose mana pays nothing owed `paysNothing`. The seat's mana ring draws exactly those facts,
 * so a ring of five colours for a payment that takes two would offer three that Forge never asks.
 *
 * `scenarios/mana-ring-pay.state`, in full control (the default lets Forge pay by itself):
 * - Azorius Guildmage's {W/U}{W/U}: City of Brass's ring offers W and U, not five, and Forge's own
 *   question is the two-colour yes/no of the same two; Tundra's two abilities both pay the hybrid.
 * - Holy Day's {W} from the second Tundra: its {U} ability pays nothing owed, its {W} pays.
 * - Neither payment asks a colour the seat did not need: one two-colour question in all, no list.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=~/.cache/… \
 *   pnpm exec vitest run games/magic/server/src/play/owed-colours.jvm.test.ts
 */

import { expect, it } from 'vitest';
import type { OfferedAbility, ServerFrame } from '@hadoku/forge-wire';

import { deck, forgeDescribe, forgeFrames, inOwnMain, offeredTo, promptBar, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';

type Offered = OfferedAbility;
type Ring = { card: { id: number }; abilities: Offered[] };
type Frame = { at: number; method: string; message?: string; manaRings?: Ring[]; manaColors?: string[]; abilities?: Offered[] };

/** The abilities of `card`'s ring on the last offer the bridge sent seat 0 at or after line `from`. */
function ringOf(s: Scenario, card: number, from: number): Offered[] | null {
	const offer = forgeFrames(s, 0, from).findLast((f) => f.method === 'setWeaklySelectable') as Frame | undefined;
	return offer?.manaRings?.find((r) => r.card.id === card)?.abilities ?? null;
}

const paying = (s: Scenario): boolean => /Pay Mana Cost/.test(s.prompt(0));
const isColourList = (f: ServerFrame & Record<string, unknown>): boolean => f.method === 'getChoices' && /Mana to Produce|colou?r/i.test(String(f.message));

forgeDescribe('a payment offers only the colours it still owes, against real Forge', (config) => {
	it('City of Brass offers the two owed colours, a Tundra’s {U} pays nothing of a {W}, and no colour the seat did not need is asked', async () => {
		const picked: { host: number; abilities: Offered[] }[] = [];
		/** A dual's two abilities: the one making {W}, which pays both costs here. */
		const reply = (f: ServerFrame & Record<string, unknown>): unknown => {
			if (f.method !== 'getAbilityToPlay') return undefined;
			const abilities = f.abilities as Offered[];
			picked.push({ host: (f.hostCard as { id: number }).id, abilities });
			return abilities.find((a) => a.mana?.makes === 'W') ?? abilities[0];
		};
		const s = await startScenario(config, {
			seed: 1801,
			decks: [deck('owed-a', ['40 Island']), deck('owed-b', ['40 Island'])],
			aiOpponent: true,
			skipOpening: true,
			scenario: scenarioText('mana-ring-pay'),
			reply,
		});
		try {
			await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 1)), 'alice to hold priority in her main', 60_000, s);
			expect(s.match.session.setFullControl(0, true)).toEqual({ ok: true });
			const brass = s.card(0, 'Battlefield', 'City of Brass').id;
			const [tundra, tundra2] = s.zone(0, 'Battlefield').filter((c) => c.name === 'Tundra').map((c) => c.id);
			if (tundra === undefined || tundra2 === undefined) throw new Error('two Tundras are on the board');
			const asksFrom = s.asks.length;
			const linesFrom = s.lines.length;

			// Azorius Guildmage, {W/U}{W/U}.
			const guildmage = s.card(0, 'Hand', 'Azorius Guildmage').id;
			s.select(0, guildmage);
			await waitUntil(() => (s.answerAsks(), paying(s) && ringOf(s, brass, linesFrom) !== null), "the Guildmage's payment offers City of Brass", 30_000, s);
			const brassRing = ringOf(s, brass, linesFrom)!;
			console.log(`[owed] City of Brass, paying {W/U}{W/U}: ${JSON.stringify(brassRing)}`);
			expect(brassRing.map((a) => a.mana?.choose), 'its colours are the two owed').toEqual(['WU']);
			expect(brassRing.some((a) => a.mana?.paysNothing), 'and it pays').toBe(false);

			const brassFrom = s.lines.length;
			s.select(0, brass);
			let colours: Frame | undefined;
			await waitUntil(
				() => {
					s.answerAsks();
					colours = forgeFrames(s, 0, brassFrom).find((f) => f.method === 'showPromptMessage' && (f as Frame).manaColors !== undefined) as Frame | undefined;
					// Forge sends this question's bar before its prompt, so the bar is the seat's latest.
					return colours !== undefined && s.buttons(0)?.enable1 === true;
				},
				"Forge's colour question for City of Brass",
				30_000,
				s,
			);
			console.log(`[owed] City of Brass's question: ${JSON.stringify({ message: colours!.message, manaColors: colours!.manaColors })}`);
			expect([...colours!.manaColors!].sort(), 'Forge asks between the same two').toEqual(['U', 'W']);
			expect(picked.find((p) => p.host === brass)?.abilities.map((a) => a.mana?.choose), 'the click carries the same two').toEqual(['WU']);
			s.ok(0);
			await waitUntil(() => (s.answerAsks(), s.zone(0, 'Battlefield').some((c) => c.id === brass && c.tapped) && paying(s)), 'City of Brass paid one', 30_000, s);

			const tundraFrom = s.lines.length;
			// The payment's re-offer can land before the tap does on the seat's board: read it from the click on.
			await waitUntil(() => (s.answerAsks(), ringOf(s, tundra, brassFrom) !== null), 'the payment re-offers Tundra', 30_000, s);
			const tundraRing = ringOf(s, tundra, brassFrom)!;
			console.log(`[owed] Tundra, paying {W/U}: ${JSON.stringify(tundraRing)}`);
			expect(tundraRing.map((a) => a.mana?.makes).sort(), 'its two abilities').toEqual(['U', 'W']);
			expect(tundraRing.filter((a) => a.mana?.paysNothing), 'both pay the hybrid left').toEqual([]);
			s.select(0, tundra);
			await waitUntil(() => (s.answerAsks(), !s.zone(0, 'Hand').some((c) => c.id === guildmage) && !paying(s)), 'the Guildmage paid for', 30_000, s);

			// Holy Day, {W}, from the second Tundra.
			const holyDay = s.card(0, 'Hand', 'Holy Day').id;
			await waitUntil(() => (s.answerAsks(), offeredTo(s, 0).includes(holyDay) && promptBar(s, 0)?.enable1 === true), 'Holy Day offered with the Guildmage on the stack', 30_000, s);
			const holyFrom = s.lines.length;
			s.select(0, holyDay);
			await waitUntil(() => (s.answerAsks(), paying(s) && ringOf(s, tundra2, holyFrom) !== null), "Holy Day's payment offers the second Tundra", 30_000, s);
			const tundra2Ring = ringOf(s, tundra2, holyFrom)!;
			console.log(`[owed] Tundra, paying {W}: ${JSON.stringify(tundra2Ring)}`);
			const byColour = Object.fromEntries(tundra2Ring.map((a) => [a.mana?.makes, a.mana?.paysNothing === true]));
			expect(byColour, 'its {U} pays nothing owed, its {W} pays').toEqual({ U: true, W: false });
			s.select(0, tundra2);
			await waitUntil(() => (s.answerAsks(), !s.zone(0, 'Hand').some((c) => c.id === holyDay) && !paying(s)), 'Holy Day paid for', 30_000, s);

			const click = picked.find((p) => p.host === tundra2);
			console.log(`[owed] the asks: ${JSON.stringify(picked)}`);
			expect(click, "the second Tundra's click asks which ability").toBeDefined();
			expect(Object.fromEntries(click!.abilities.map((a) => [a.mana?.makes, a.mana?.paysNothing === true])), 'the click carries the same facts').toEqual({ U: true, W: false });
			const asked = forgeFrames(s, 0, linesFrom).filter((f) => (f as Frame).manaColors !== undefined);
			expect(asked.filter((f) => f.at >= tundraFrom), 'no colour question after City of Brass’s').toEqual([]);
			expect(new Set(asked.map((f) => [...(f as Frame).manaColors!].sort().join(''))), 'and that one of the two owed').toEqual(new Set(['UW']));
			expect((s.asks.slice(asksFrom) as (ServerFrame & Record<string, unknown>)[]).filter(isColourList), 'and no list of colours').toEqual([]);
		} finally {
			await s.stop();
		}
	}, 180_000);
});

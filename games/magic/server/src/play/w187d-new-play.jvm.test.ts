/**
 * The operator, 2026-12-17 (m-790382ea648a): *"i should be able to respond to the question 'Use
 * triggered ability of Summoning Station?' by activating my summoning station to make a new token.
 * however, it's not clickable."*
 *
 * Nothing can be activated under that question: Forge is resolving the trigger while it is up. What
 * the seat lost is the priority window BETWEEN its two untap triggers. Yes to the first untaps the
 * Station, Forge hands the seat priority with the second trigger still on the stack, and the server
 * passed that window as the seat's own (`own-spell`) without looking at what the first trigger had
 * just made playable.
 *
 * `w187d-station`: alice's own Main 1, Pyroclasm in hand, a tapped Summoning Station and two
 * Memnites. Pyroclasm kills both Memnites at once: two untap triggers, both hers.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/w187d-new-play.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, finishMulligan, forgeDescribe, forgeFrames, inOwnMain, landPayer, offeredTo, scenarioText, startScenario, waitUntil, type Card, type Scenario } from './scenario.js';

const DECKS: [string, string] = [deck('Station A', ['40 Mountain']), deck('Station B', ['40 Mountain'])];

const UNTAP_ASK = /Use triggered ability of Summoning Station/;

/** Seat 0's priority judgements from log line `from` on, as `evt rule [plays]`. */
function judged(s: Scenario, from: number): string[] {
	return s.logs
		.slice(from)
		.filter((l) => l.seat === 0 && ((l.evt === 'prompt-forwarded' && l.kind === 'priority') || l.evt === 'auto-passed'))
		.map((l) => [l.evt, l.rule, ...(Array.isArray(l.plays) ? [JSON.stringify((l.plays as { id: number }[]).map((p) => p.id))] : [])].join(' '));
}

/** The untap question is up for seat 0 with a live Yes. */
const untapAsked = (s: Scenario): boolean => UNTAP_ASK.test(s.prompt(0)) && s.buttons(0)?.enable1 === true;

/** Alice casts Pyroclasm and both Memnites die: returns the Station once its first untap trigger asks. */
async function toFirstUntap(s: Scenario): Promise<Card> {
	await finishMulligan(s);
	await waitUntil(
		() => {
			s.answerAsks();
			return inOwnMain(s, 0, 1) && s.zone(0, 'Hand').some((c) => c.name === 'Pyroclasm') && s.zone(0, 'Battlefield').some((c) => c.name === 'Summoning Station');
		},
		'alice’s own Main 1 with the scenario’s Pyroclasm and Summoning Station',
		30_000,
		s,
	);
	const pyroclasm = s.card(0, 'Hand', 'Pyroclasm');
	await waitUntil(() => offeredTo(s, 0).includes(pyroclasm.id), 'Pyroclasm to be offered to alice', 20_000, s);
	s.select(0, pyroclasm.id);
	const payLand = landPayer(s, 0);
	await waitUntil(
		() => {
			s.answerAsks();
			payLand();
			return untapAsked(s);
		},
		'the first untap trigger to ask alice',
		45_000,
		s,
	);
	expect(s.zone(0, 'Graveyard').filter((c) => c.name === 'Memnite'), 'both Memnites died at once').toHaveLength(2);
	return s.card(0, 'Battlefield', 'Summoning Station');
}

/** Forge's priority prompt to seat 0 with one item left on the stack, from line `from` on. */
const betweenTriggers = (s: Scenario, from: number) =>
	forgeFrames(s, 0, from).find((f) => f.method === 'showPromptMessage' && /^Priority: A\n/.test(f.message ?? '') && /Stack: 1 to Resolve/.test(f.message ?? ''));

forgeDescribe('a play that appears between a seat’s own triggers, against real Forge', (config) => {
	it(
		'Yes to the first untap: alice holds priority with the Station offered, makes a Pincher, and the second untap asks',
		async () => {
			const s = await startScenario(config, { seed: 187, decks: DECKS, scenario: scenarioText('w187d-station') });
			try {
				const station = await toFirstUntap(s);
				expect(station.tapped, 'the Station is tapped while its first trigger asks').toBe(true);
				const lines = s.lines.length;
				const logs = s.logs.length;
				s.ok(0);

				// What Forge offers in the window between the two triggers, read off Forge's own frames.
				await waitUntil(
					() => {
						s.answerAsks();
						return betweenTriggers(s, lines) !== undefined;
					},
					'Forge to give alice priority with her second trigger still on the stack',
					30_000,
					s,
				);
				const window = betweenTriggers(s, lines)!;
				const offer = forgeFrames(s, 0, lines).findLast((f) => f.at < window.at && f.method === 'setWeaklySelectable') as
					| { cards?: { id: number }[]; manaOnly?: { id: number }[] }
					| undefined;
				const offered = (offer?.cards ?? []).map((c) => c.id);
				const manaOnly = (offer?.manaOnly ?? []).map((c) => c.id);
				console.log(`[w187d] between the two triggers Forge offers ${JSON.stringify(offered)} (mana only ${JSON.stringify(manaOnly)}); the Station is ${station.id}`);
				expect(offered, 'Forge offers the Station, untapped by the first trigger').toContain(station.id);
				expect(manaOnly, 'and the Station’s offer is a play, not mana').not.toContain(station.id);

				await waitUntil(() => judged(s, logs).length > 0, 'alice’s window between her two triggers to be judged', 20_000, s);
				expect(
					judged(s, logs)[0],
					'after Yes to the first untap, with the second untap trigger still on the stack, alice holds priority with the Station offered',
				).toBe(`prompt-forwarded new-play [${station.id}]`);
				await waitUntil(
					() => /Stack: 1 to Resolve/.test(s.prompt(0)) && s.buttons(0)?.enable1 === true && offeredTo(s, 0).includes(station.id),
					'that window on alice’s own wire',
					20_000,
					s,
				);
				expect(UNTAP_ASK.test(s.prompt(0)), 'the second untap has not asked yet').toBe(false);

				// She makes a Pincher in it; her own ability, then the trigger still waiting, pass as her own.
				const kept = s.logs.length;
				s.select(0, station.id);
				await waitUntil(
					() => {
						s.answerAsks();
						return untapAsked(s) && s.zone(0, 'Battlefield').some((c) => c.name === 'Pincher Token');
					},
					'a Pincher on the battlefield and the second untap trigger asking',
					45_000,
					s,
				);
				expect(s.card(0, 'Battlefield', 'Summoning Station').tapped, 'the Station tapped for the Pincher').toBe(true);
				const after = judged(s, kept);
				expect(after.length, `alice’s windows after the Pincher: ${after.join(' | ')}`).toBeGreaterThan(0);
				expect(after.filter((r) => r !== 'auto-passed own-spell'), 'a token that only just entered holds no window of her own stack').toEqual([]);

				s.ok(0);
				await waitUntil(
					() => {
						s.answerAsks();
						return inOwnMain(s, 0, 1) && !s.card(0, 'Battlefield', 'Summoning Station').tapped;
					},
					'the second untap to resolve: the Station untapped, alice back in her Main 1',
					30_000,
					s,
				);
			} finally {
				await s.stop();
			}
		},
		180_000,
	);

	it(
		'a Station that was untapped all along is no new play: both of alice’s windows over her own triggers pass',
		async () => {
			const s = await startScenario(config, { seed: 188, decks: DECKS, scenario: scenarioText('w187d-station').replace('Summoning Station|Tapped', 'Summoning Station') });
			try {
				const station = await toFirstUntap(s);
				expect(station.tapped, 'the Station was never tapped').toBe(false);
				const logs = s.logs.length;
				s.ok(0);
				await waitUntil(
					() => {
						s.answerAsks();
						return judged(s, logs).length > 0 && untapAsked(s);
					},
					'the second untap trigger to ask with no stop between',
					30_000,
					s,
				);
				expect(judged(s, logs), 'a play alice already had when she last held priority still passes').toEqual(['auto-passed own-spell']);
			} finally {
				await s.stop();
			}
		},
		180_000,
	);
});

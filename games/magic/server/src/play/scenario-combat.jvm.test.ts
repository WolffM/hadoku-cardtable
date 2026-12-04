/**
 * Wave 33 §S, item 3 — Q14, against a REAL Forge match: "clicking a declared
 * attacker, and a box, pull attackers back." The scenario lands at seat 0's
 * own Main Phase 1 with one untapped, non-sick creature on the battlefield
 * (no `|Attacking` marker — see `scenarios/attackers-declared.state`'s own
 * header for why a GameState-declared attack skips Forge's live
 * `InputAttack` entirely, which is the bug E found in this file's first
 * design). The test presses priority forward through the ordinary main loop
 * so Forge's own phase transition opens the REAL declare-attackers window.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=/tmp/claude-1000/w33-S \
 *   pnpm exec vitest run games/magic/server/src/play/scenario-combat.jvm.test.ts \
 *     --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, finishMulligan, forgeDescribe, forgeFrames, promptBar, scenarioText, startScenario, timeline, toDeclareAttackers, waitUntil, type Scenario } from './scenario.js';

const DECKS: [string, string] = [deck('Any A', ['40 Mountain']), deck('Any B', ['40 Mountain'])];

/** Whether seat 0's wire state marks the card attacking. */
function attackingOnWire(s: Scenario, id: number): boolean {
	const view = [...s.state(0).values()].find((o) => o._type === 0 && o._id === id);
	return (view?.Attacking as { v?: boolean } | undefined)?.v === true;
}

forgeDescribe('the live declare-attackers window, set up by a scenario, against real Forge', (config) => {
	it(
		'Q14: clicking a creature declares it as an attacker (Call Back); clicking it again pulls it back',
		async () => {
			const s = await startScenario(config, { seed: 14, decks: DECKS, scenario: scenarioText('attackers-declared') });
			try {
				await finishMulligan(s);
				const memnite = await waitUntil(
					() => {
						s.answerAsks();
						return s.zone(0, 'Battlefield').some((c) => c.creature && !c.tapped && !c.sick);
					},
					"seat 0's board to reflect the scripted, attack-ready creature",
					20_000,
				).then(() => s.zone(0, 'Battlefield').find((c) => c.creature));
				if (memnite === undefined) throw new Error('no attack-ready creature on seat 0’s battlefield');

				await toDeclareAttackers(s, 0);

				// The precondition: this is the LIVE input, not a GameState shortcut —
				// nothing is declared yet, so "Call Back" cannot be showing already.
				expect(promptBar(s, 0)?.label2, 'the window opened with an attacker already declared — not the claim under test').not.toBe('Call Back');

				// Click the creature: declares it as an attacker.
				s.select(0, memnite.id);
				await waitUntil(
					() => {
						s.answerAsks();
						return s.buttons(0)?.label2 === 'Call Back';
					},
					'the creature to be declared, showing "Call Back"',
					10_000,
				);
				expect(s.prompt(0), 'declaring an attacker left the live window entirely').toMatch(/^Select creatures to attack/);
				// The bar and the state delta are separate frames: wait for the delta, never read it off the bar's arrival.
				await waitUntil(() => attackingOnWire(s, memnite.id), 'the wire to mark the creature as attacking', 10_000, s);

				// Click the SAME creature again: pulls it back (undeclares it).
				s.select(0, memnite.id);
				await waitUntil(
					() => {
						s.answerAsks();
						return s.buttons(0)?.label2 !== 'Call Back';
					},
					'"Call Back" to go away once the attacker is pulled back',
					10_000,
				);
				await waitUntil(() => !attackingOnWire(s, memnite.id), 'the wire to unmark the creature once it is pulled back', 10_000, s);
			} finally {
				await s.stop();
			}
		},
		120_000,
	);

	it(
		'T3: once the attacker is declared and the window closed with one OK, the priority window in the same step passes on its own — no second OK',
		async () => {
			const s = await startScenario(config, { seed: 14, decks: DECKS, scenario: scenarioText('attackers-declared') });
			try {
				await finishMulligan(s);
				const memnite = await waitUntil(
					() => {
						s.answerAsks();
						return s.zone(0, 'Battlefield').some((c) => c.creature && !c.tapped && !c.sick);
					},
					"seat 0's board to reflect the scripted, attack-ready creature",
					20_000,
				).then(() => s.zone(0, 'Battlefield').find((c) => c.creature));
				if (memnite === undefined) throw new Error('no attack-ready creature on seat 0’s battlefield');
				await toDeclareAttackers(s, 0);
				s.select(0, memnite.id);
				await waitUntil(
					() => {
						s.answerAsks();
						return s.buttons(0)?.label2 === 'Call Back';
					},
					'the creature to be declared, showing "Call Back"',
					10_000,
				);
				// The ONE press the declaration needs. From here the test presses nothing.
				s.ok(0);
				let emptyStopSeen = false;
				await waitUntil(
					() => {
						s.answerAsks();
						const msg = s.prompt(0);
						if (/^Priority:/.test(msg) && /Declare Attackers Step/.test(msg) && s.buttons(0)?.enable1 === true) emptyStopSeen = true;
						return /^Priority:/.test(msg) && !/Declare Attackers Step/.test(msg);
					},
					'the Declare Attackers step to end with no further press',
					20_000,
				);
				expect(
					s.logs.some((l) => l.evt === 'auto-passed' && l.phase === 'Declare Attackers Step'),
					`the server passed the post-declaration window (the empty stop was ${emptyStopSeen ? '' : 'never '}offered to the seat)`,
				).toBe(true);
			} finally {
				await s.stop();
			}
		},
		120_000,
	);

	it(
		"Juggernaut must attack: the attacker's OK carries Forge's refusal and its rule until Juggernaut is declared, a press before says the rule, and Forge takes it then",
		async () => {
			const s = await startScenario(config, { seed: 31, decks: DECKS, scenario: scenarioText('must-attack') });
			const refusal = (): string | undefined => s.buttons(0)?.refusal1;
			const cause = (): string | undefined => (s.buttons(0) as { refusalCause1?: string } | undefined)?.refusalCause1;
			const say = (step: string): void => console.log(`[must-attack] ${step} | ${JSON.stringify(s.buttons(0))}`);
			try {
				await finishMulligan(s);
				await waitUntil(
					() => {
						s.answerAsks();
						return s.zone(0, 'Battlefield').filter((c) => c.creature && !c.sick).length === 2;
					},
					"alice's Juggernaut and Bears on the board",
					20_000,
					s,
				);
				const juggernaut = s.zone(0, 'Battlefield').find((c) => c.name === 'Juggernaut')!;
				const bears = s.zone(0, 'Battlefield').find((c) => c.name === 'Grizzly Bears')!;
				await toDeclareAttackers(s, 0);
				say('opened');
				expect(promptBar(s, 0)?.enable1, 'Forge enables its OK').toBe(true);

				// What Forge does with the press: InputAttack refuses it itself (#12053) with a warning dialog. The
				// bridge answers that dialog for the seat, which gets no question, only the flash naming the rule.
				const sentBeforeRefusedOk = s.sent.length;
				s.ok(0);
				const flashes = (): { cause?: string }[] =>
					s.sent
						.slice(sentBeforeRefusedOk)
						.filter((x) => x.seat === 0 && x.envelope.frame.kind === 'notify' && x.envelope.frame.method === 'flashIncorrectAction')
						.map((x) => x.envelope.frame as { cause?: string });
				await waitUntil(() => flashes().length > 0, "Forge's refusal of OK with Juggernaut not attacking", 10_000, s);
				console.log(`[must-attack] OK with nothing declared: ${JSON.stringify(flashes())} | prompt ${JSON.stringify(s.prompt(0))}`);
				expect(flashes()[0]?.cause, 'the flash names the rule').toBe('must-attack');
				const asked = s.sent.slice(sentBeforeRefusedOk).filter((x) => x.seat === 0 && x.envelope.frame.kind === 'ask');
				expect(asked.map((x) => (x.envelope.frame as { method: string }).method), "Forge's warning dialog never reaches the seat").toEqual([]);
				expect(s.prompt(0), "the prompt carries none of Forge's explanation").toMatch(/^Select creatures to attack[^\n]*$/);

				await waitUntil(() => refusal() !== undefined, 'nothing declared to be refused', 10_000, s);
				say('nothing declared');
				expect(refusal()).toBe('Attack declaration invalid');
				expect(cause(), 'the bar names the rule').toBe('must-attack');

				s.select(0, bears.id);
				await waitUntil(() => attackingOnWire(s, bears.id) && refusal() !== undefined, 'the Bears alone to be refused', 10_000, s);
				say('bears only');
				expect(cause(), 'Juggernaut still home').toBe('must-attack');

				s.select(0, juggernaut.id);
				await waitUntil(() => attackingOnWire(s, juggernaut.id) && refusal() === undefined, 'Juggernaut attacking to make the declaration valid', 10_000, s);
				say('juggernaut declared');
				expect(cause(), 'no rule once the declaration is valid').toBeUndefined();

				const linesBeforeOk = s.lines.length;
				s.ok(0);
				await waitUntil(
					() => {
						s.answerAsks();
						return forgeFrames(s, 0, linesBeforeOk).some((f) => f.method === 'showPromptMessage' && /^Priority:[\s\S]*Declare Attackers Step/.test(f.message ?? ''));
					},
					'Forge to take the declaration and move on to priority',
					10_000,
					s,
				);
				expect(attackingOnWire(s, juggernaut.id) && attackingOnWire(s, bears.id), 'both attack').toBe(true);
			} catch (err) {
				console.log(`[must-attack-timeline]\n${timeline(s, 0)}`);
				throw err;
			} finally {
				await s.stop();
			}
		},
		180_000,
	);
});

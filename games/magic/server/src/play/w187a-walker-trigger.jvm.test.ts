/**
 * A planeswalker's own trigger is never an ability picker, against real Forge.
 *
 * The operator, 2026-12-17: "passive planeswalker abilities should not open the planeswalker menu when
 * they trigger, they should behave like normal triggered effects." In the match it was reported from,
 * every noncreature spell cast beside Saheeli, Sublime Artificer stopped on a picker nobody had
 * clicked open: six triggers, six pickers, each answered by hand.
 *
 * Forge asks `getAbilityToPlay` for every trigger it puts on the stack, the trigger its one option
 * (`PlaySpellAbility.chooseOptionalAdditionalCosts`), and the server answers a one-ability ask the seat
 * did not open by clicking. What a planeswalker cannot pay now (`withheld`) is a fact about a click on
 * it: the 2026-11-27 ruling, "show all abilities every time but only make the ones that are payable
 * clickable", is about the menu a click opens.
 *
 * Scenario `w187a-walker-trigger`, seat 0's turn-1 main:
 *   - She casts Lotus Petal. Saheeli's trigger goes on the stack and her Servo arrives, and no ask
 *     about Saheeli ever reaches the seat; the bridge's own ask for the trigger names nothing withheld.
 *   - She clicks Professor Onyx at 1 loyalty: the menu asks, +1 offered, −3 and −8 named as withheld,
 *     in card order.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/w187a \
 *   pnpm exec vitest run games/magic/server/src/play/w187a-walker-trigger.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import type { ServerFrame } from '@hadoku/forge-wire';
import { oneAbility } from '@hadoku/shared';

import { deck, forgeDescribe, inOwnMain, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';

type AbilityAsk = Extract<ServerFrame, { method: 'getAbilityToPlay' }>;

/** Every `getAbilityToPlay` the bridge sent seat 0 about `host`, as the bridge said it (before the server answered any). */
function bridgeAsks(s: Scenario, host: number): AbilityAsk[] {
	const out: AbilityAsk[] = [];
	for (const l of s.lines) {
		const f = (l as { frame?: { kind?: string; method?: string; hostCard?: { id: number } } }).frame;
		if (l.t === 'frame' && (l as { seat?: number }).seat === 0 && f?.kind === 'ask' && f.method === 'getAbilityToPlay' && f.hostCard?.id === host) out.push(f as AbilityAsk);
	}
	return out;
}

const brief = (ask: AbilityAsk): unknown => ({ abilities: ask.abilities.map((a) => a.label ?? ''), withheld: (ask.withheld ?? []).map((w) => w.label) });

forgeDescribe('a planeswalker’s own trigger is never an ability picker; a click on one still lists every loyalty ability, against real Forge', (config) => {
	it(
		'Saheeli’s cast trigger reaches no seat as a question, and a click on Professor Onyx at 1 loyalty names what she cannot pay',
		async () => {
			const reached = new Map<number, AbilityAsk[]>();
			let onyxId = -1;
			const s = await startScenario(config, {
				seed: 1217,
				decks: [deck('Islands', ['40 Island']), deck('Plains', ['40 Plains'])],
				scenario: scenarioText('w187a-walker-trigger'),
				skipOpening: true,
				reply: (f) => {
					if (f.method !== 'getAbilityToPlay') return undefined;
					const host = (f.hostCard as { id: number }).id;
					reached.set(host, [...(reached.get(host) ?? []), f as AbilityAsk]);
					// The menu a click on Onyx opens is backed out of; anything else is answered as offered.
					return host === onyxId ? null : undefined;
				},
			});
			try {
				await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 1) && s.zone(0, 'Hand').some((c) => c.name === 'Lotus Petal')), 'seat 0 in its main with the Petal in hand', 60_000, s);
				const saheeli = s.card(0, 'Battlefield', 'Saheeli, Sublime Artificer').id;
				const servos = (): number => s.zone(0, 'Battlefield').filter((c) => /^Servo/.test(c.name)).length;
				expect(servos(), 'no Servo yet').toBe(0);

				s.select(0, s.card(0, 'Hand', 'Lotus Petal').id);
				await waitUntil(() => (s.answerAsks(), servos() === 1), 'Saheeli’s trigger to resolve: her Servo arrives', 30_000, s);

				const asked = bridgeAsks(s, saheeli);
				console.log(`[w187a] the bridge's asks about Saheeli: ${JSON.stringify(asked.map(brief))}; reached the seat: ${JSON.stringify((reached.get(saheeli) ?? []).map(brief))}`);
				expect(asked.map((ask) => ask.abilities.length), 'Forge asked which ability to play for her trigger, the trigger its one option').toEqual([1]);
				expect((reached.get(saheeli) ?? []).map(brief), 'a planeswalker’s own trigger opened the ability picker: the ask reached the seat').toEqual([]);
				expect(asked[0]!.withheld, 'what she cannot pay is a fact about a click: the trigger’s ask names nothing withheld').toBeUndefined();
				expect(oneAbility(asked[0]!), 'so the server answers it').not.toBeNull();

				await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 1) && s.zone(0, 'Battlefield').some((c) => c.name === 'Lotus Petal')), 'the Petal to resolve and seat 0 to hold priority again', 30_000, s);
				onyxId = s.card(0, 'Battlefield', 'Professor Onyx').id;
				s.select(0, onyxId);
				await waitUntil(() => (s.answerAsks(), (reached.get(onyxId) ?? []).length > 0), 'a click on Professor Onyx asks which ability', 20_000, s);
				const menu = reached.get(onyxId)![0]!;
				console.log(`[w187a] a click on Onyx at 1 loyalty: ${JSON.stringify(brief(menu))}`);
				expect(menu.abilities.map((a) => a.label ?? ''), 'Forge offers +1 alone at 1 loyalty').toEqual([expect.stringMatching(/^\+1/)]);
				expect((menu.withheld ?? []).map((w) => [w.label.slice(0, 2), w.at]), 'the −3 and −8 she cannot pay are named, in card order').toEqual([
					[expect.stringMatching(/^-3/), 1],
					[expect.stringMatching(/^-8/), 2],
				]);
				expect(oneAbility(menu), 'and the click is a question, so the menu opens').toBeNull();
			} finally {
				await s.stop();
			}
		},
		180_000,
	);
});

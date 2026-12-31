/**
 * The Forge AI stacks its own triggers so that one hurting it by a count of counters resolves before
 * the one adding to that count. The operator, 2026-12-30: *"my opponent was stacking smokestack's add a
 * soot counter trigger before the sacrifice trigger, causing them to have to sacrifice one extra than
 * necessary"* (match `m-0042031c8839`, the AI in seat 1).
 *
 * `AiController.orderPlaySa` moved every `PutCounter` ability to resolve before the rest, for the
 * draw a counter can trigger; Smokestack's sacrifice then counted the new counter too.
 * `smokestack-ai-upkeep.state`: one soot counter, five permanents of the AI's, the AI's upkeep next.
 * Sacrifice first leaves four; counter first leaves three.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   CI=1 node_modules/.bin/vitest run games/magic/server/src/play/ai-smokestack.jvm.test.ts
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, forgeFrames, scenarioText, startScenario, timeline, waitUntil, type Scenario } from './scenario.js';

const DECKS: [string, string] = [deck('Mountains', ['40 Mountain']), deck('Swamps', ['40 Swamp'])];

/** Seat 0 was told the AI's End step of turn 2: its upkeep and its main phases are behind it. */
function aiTurnDone(s: Scenario): boolean {
	return forgeFrames(s, 0).some((f) => f.method === 'showPromptMessage' && /^Turn: 2 \(/m.test(f.message ?? '') && /^Phase: End/m.test(f.message ?? ''));
}

forgeDescribe('the AI stacks its Smokestack, against real Forge', (config) => {
	it(
		'its sacrifice resolves before its soot counter: one permanent goes, not two',
		async () => {
			const s = await startScenario(config, { seed: 31, decks: DECKS, scenario: scenarioText('smokestack-ai-upkeep'), skipOpening: true, aiOpponent: true });
			try {
				await waitUntil(
					() => {
						s.answerAsks();
						if (aiTurnDone(s)) return true;
						if (s.buttons(0)?.enable1 === true) s.ok(0);
						return false;
					},
					"the AI's turn 2, to its End step",
					90_000,
					s,
				);
				const kept = s.zone(0, 'Battlefield', 1).map((c) => c.name);
				const lost = s.zone(0, 'Graveyard', 1).map((c) => c.name);
				expect(lost, `the AI sacrificed ${lost.join(', ')}; kept ${kept.join(', ')}`).toHaveLength(1);
				expect(kept).toHaveLength(4);
			} catch (err) {
				console.log(`[ai-smokestack-timeline]\n${timeline(s, 0)}`);
				throw err;
			} finally {
				await s.stop();
			}
		},
		120_000,
	);
});

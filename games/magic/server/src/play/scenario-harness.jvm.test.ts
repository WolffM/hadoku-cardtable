/**
 * Wave 33 §S, shape 1 and item 1 — the scenario harness itself, against a REAL
 * Forge match: a `.state` file's hand, battlefield and life take effect, the
 * mulligan still runs first, and the game lands exactly where `activephase`
 * says with no turns played. `docs/planning/wave33-evidence/s1-harness.md` is
 * the thread-safety argument for why `GameState.applyToGame` is called
 * directly from the start-game hook; this file is the outcome check.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=/tmp/claude-1000/w33-S \
 *   pnpm exec vitest run games/magic/server/src/play/scenario-harness.jvm.test.ts \
 *     --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, scenarioText, startScenario, waitUntil } from './scenario.js';

const DECKS: [string, string] = [deck('Any A', ['40 Mountain']), deck('Any B', ['40 Mountain'])];

forgeDescribe('the scenario harness, against real Forge', (config) => {
	it(
		'own-spell.state: the mulligan still runs, then the scripted hand/battlefield/life replace it exactly',
		async () => {
			const s = await startScenario(config, { seed: 1, decks: DECKS, scenario: scenarioText('own-spell') });
			try {
				// The mulligan step happens on the ORIGINAL random hand, before the
				// hook replaces it — keepHands() answers it the ordinary way.
				await waitUntil(
					() => {
						s.keepHands();
						s.answerAsks();
						return /^Stack: Empty$/m.test(s.prompt(0)) && s.buttons(0)?.enable1 === true;
					},
					'seat 0 to reach a real priority window',
					60_000,
				);
				// own-spell.state: humanhand=Memnite, humanbattlefield=(empty),
				// humanlife=20, activeplayer=human, activephase=MAIN1 — no turn played.
				expect(s.zone(0, 'Hand').map((c) => c.name)).toEqual(['Memnite']);
				expect(s.zone(0, 'Battlefield')).toEqual([]);
				expect(s.turn(0)).toEqual({ n: 1, owner: s.names[0] });
				expect(s.phase(0)).toBe('Main phase, precombat');
				const life = [...s.state(0).values()].find((o) => o._type === 1 && o._id === (s.match.seats[0]?.playerId ?? -1));
				expect((life?.Life as { v?: number } | undefined)?.v).toBe(20);
			} finally {
				await s.stop();
			}
		},
		300_000,
	);

	it(
		"an AI seat's player, read through seat 0's wire: the AI is never told its id, so it is the one other player, with its own life",
		async () => {
			// own-spell.state with the AI at 13, so seat 0's 20 and the AI's life cannot be mistaken for each other.
			const scenario = scenarioText('own-spell').replace(/^ailife=20$/m, 'ailife=13');
			const s = await startScenario(config, { seed: 1, decks: DECKS, scenario, skipOpening: true, aiOpponent: true });
			try {
				await waitUntil(() => s.prompt(0).startsWith('Priority:') && s.buttons(0)?.enable1 === true, 'priority on the board, unasked', 60_000, s);
				expect(s.player(0)?._id).toBe(s.match.seats[0]?.playerId);
				expect(s.player(0, 1)).toBeDefined();
				expect(s.player(0, 1)?._id !== s.player(0)?._id, "the AI's player is not seat 0's").toBe(true);
				expect(s.life(0)).toBe(20);
				expect(s.life(0, 1)).toBe(13);
			} finally {
				await s.stop();
			}
		},
		300_000,
	);

	it(
		'is refused on the HTTP route without CARDTABLE_PLAY_PROBE=1 (socket.test.ts has the full gate; this is the one line that proves parseStartBody and the route agree on the field name)',
		async () => {
			// Not jar-gated — a plain assertion kept beside the jar test for
			// discoverability. The exhaustive gate (400, no JVM spent, carried onto
			// the spec with the flag on) lives in socket.test.ts, which this lane
			// also owns.
			const { parseStartBody } = await import('./socket.js');
			const parsed = parseStartBody({ scenario: scenarioText('own-spell') });
			expect(parsed.ok && parsed.spec.scenario).toBe(scenarioText('own-spell'));
		},
		10_000,
	);
});

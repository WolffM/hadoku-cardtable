/**
 * Auto stacks a seat's own triggers as Forge's AI would. The operator, 2026-12-31: *"make auto use the
 * ai's ordering"*, after the AI's own Smokestack learned to sacrifice before it adds its soot counter
 * (`ai-smokestack.jvm.test.ts`).
 *
 * The bridge puts the AI's order on the seat's order ask (`SeatGui.java`'s `aiOrder`, the first key
 * resolving first); the Auto button answers with it (`TriggerStackPrompt.tsx`), and so does the server
 * under `orderSimultaneous: 'forge'` (`auto.ts`). `smokestack-upkeep.state`: seat 0's Smokestack with
 * one soot counter, five permanents of its own, its upkeep next. Sacrifice first leaves four; the
 * counter first leaves three.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   CI=1 node_modules/.bin/vitest run games/magic/server/src/play/smokestack-order.jvm.test.ts
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, forgeFrames, scenarioText, startScenario, timeline, waitUntil, type Scenario } from './scenario.js';
import { DEFAULT_STOP_POLICY, type StopPolicy } from './stop-policy.js';

const DECKS: [string, string] = [deck('Mountains', ['40 Mountain']), deck('Swamps', ['40 Swamp'])];

interface OrderAsk {
	method: 'order';
	sourceChoices: { key: string; label: string }[];
	aiOrder?: string[];
}

interface Prompt {
	message?: string;
	selection?: unknown;
}

/** Seat 0 reached its own precombat main phase of turn 2: its upkeep is behind it. */
function upkeepDone(s: Scenario): boolean {
	return forgeFrames(s, 0).some((f) => f.method === 'showPromptMessage' && new RegExp(`^Turn: 2 \\(${s.names[0]}\\)$`, 'm').test(f.message ?? '') && /^Phase: Main/m.test(f.message ?? ''));
}

/** Plays seat 0's upkeep through: passes its priority, and sacrifices a Mountain at each sacrifice Forge asks it to pick. */
async function playUpkeep(s: Scenario): Promise<void> {
	const picked = new Set<number>();
	await waitUntil(
		() => {
			s.answerAsks();
			if (upkeepDone(s)) return true;
			const at = s.sent.map((x, i) => (x.seat === 0 && x.envelope.frame.method === 'showPromptMessage' ? i : -1)).filter((i) => i >= 0).pop();
			const prompt = at === undefined ? undefined : (s.sent[at]!.envelope.frame as Prompt);
			if (at !== undefined && prompt?.selection !== undefined && /sacrifice/i.test(prompt.message ?? '') && !picked.has(at)) {
				const mountain = s.zone(0, 'Battlefield', 0).find((c) => c.name === 'Mountain');
				if (mountain !== undefined) {
					picked.add(at);
					s.select(0, mountain.id);
					return false;
				}
			}
			if (s.buttons(0)?.enable1 === true) s.ok(0);
			return false;
		},
		"seat 0's upkeep of turn 2, played through to its main phase",
		90_000,
		s,
	);
}

/** The ability an order ask's key names, by its words. */
function wordsOf(ask: OrderAsk, key: string | undefined): string {
	return ask.sourceChoices.find((c) => c.key === key)?.label ?? '';
}

forgeDescribe("Auto stacks a seat's Smokestack as Forge's AI would, against real Forge", (config) => {
	it(
		'the order ask carries the AI order, sacrifice first; answered with it, one permanent goes, not two',
		async () => {
			const seen: OrderAsk[] = [];
			const s = await startScenario(config, {
				seed: 31,
				decks: DECKS,
				scenario: scenarioText('smokestack-upkeep'),
				skipOpening: true,
				aiOpponent: true,
				reply: (f) => {
					if (f.method !== 'order') return undefined;
					const ask = f as unknown as OrderAsk;
					seen.push(ask);
					return { ordered: ask.aiOrder ?? ask.sourceChoices.map((c) => c.key), rememberDecision: false };
				},
			});
			try {
				await playUpkeep(s);
				const ask = seen[0];
				expect(ask, 'the order reached the seat').toBeDefined();
				expect(ask!.aiOrder, 'the bridge sent the AI order').toHaveLength(2);
				expect(wordsOf(ask!, ask!.aiOrder?.[0]), 'the sacrifice resolves first').toMatch(/sacrifices a permanent for each soot counter/);
				expect(wordsOf(ask!, ask!.aiOrder?.[1])).toMatch(/you may put a soot counter/);
				const kept = s.zone(0, 'Battlefield', 0).map((c) => c.name);
				const lost = s.zone(0, 'Graveyard', 0).map((c) => c.name);
				expect(lost, `seat 0 sacrificed ${lost.join(', ')}; kept ${kept.join(', ')}`).toHaveLength(1);
				expect(kept).toHaveLength(4);
			} catch (err) {
				console.log(`[smokestack-order-timeline]\n${timeline(s, 0)}`);
				throw err;
			} finally {
				await s.stop();
			}
		},
		120_000,
	);

	it("`orderSimultaneous: 'forge'`: the server answers with the AI order, and one permanent goes", async () => {
		const policy: StopPolicy = { ...DEFAULT_STOP_POLICY, orderSimultaneous: 'forge' };
		const s = await startScenario(config, { seed: 31, decks: DECKS, scenario: scenarioText('smokestack-upkeep'), skipOpening: true, aiOpponent: true, policy });
		try {
			await playUpkeep(s);
			expect(s.asks.filter((a) => a.method === 'order'), 'the seat was never asked').toEqual([]);
			expect(s.logs.some((l) => l.evt === 'ask-auto-answered' && l.seat === 0 && l.method === 'order' && l.why === "Forge's AI's order"), "answered with the AI's order").toBe(true);
			expect(s.zone(0, 'Graveyard', 0)).toHaveLength(1);
			expect(s.zone(0, 'Battlefield', 0)).toHaveLength(4);
		} catch (err) {
			console.log(`[smokestack-order-timeline]\n${timeline(s, 0)}`);
			throw err;
		} finally {
			await s.stop();
		}
	}, 120_000);
});

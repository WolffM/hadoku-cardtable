/**
 * AE27 — a spell countered by ANOTHER spell (Counterspell on Memnite), as distinct from one that
 * fizzles on its own (`scenario-countered-fizzle.jvm.test.ts`) and from `scenario-w46-b-counterspell.
 * jvm.test.ts`, which stops the moment Counterspell reaches the stack and never lets it resolve.
 *
 * `CounterEffect.resolve` (`forge-game/.../ability/effects/CounterEffect.java`) removes its TARGET
 * from the stack directly (`game.getStack().remove(si)`), mid-resolution of the countering spell —
 * the target's own `SpellAbility.resolve()` never runs, so Forge never fires a
 * `GameEventSpellResolved` for it at all, only `GameEventSpellRemovedFromStack`.
 * `BridgeGui.java`'s `EffectJournal.removed` journals exactly that case onto
 * `counteredStackItems`; `EffectJournal.resolved` marks Counterspell's OWN id as having resolved
 * cleanly first, so Counterspell's own later `GameEventSpellRemovedFromStack` (once IT finishes
 * resolving) is never mistaken for a second counter.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/scenario-countered-counterspell.jvm.test.ts \
 *     --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { DELTA_TYPE } from '@hadoku/forge-wire';

import { counterMemnite, deck, forgeDescribe, scenarioText, startScenario, waitUntil } from './scenario.js';

const DECKS: [string, string] = [deck('Any A', ['40 Mountain']), deck('Any B', ['40 Mountain'])];

forgeDescribe('Counterspell on Memnite: once it resolves, counteredStackItems names Memnite, never Counterspell — against real Forge', (config) => {
	it(
		'counteredStackItems names the countered spell (Memnite), never the countering one (Counterspell)',
		async () => {

			const s = await startScenario(config, {
				seed: 7,
				decks: DECKS,
				scenario: scenarioText('w46-b-counterspell'),
				// The stack-target ask (`TargetSelection.chooseCardFromStack`) offers stack-item refs, which
				// `answerAsks`'s plain fallback does not know how to pick for — same `reply` as
				// `scenario-w46-b-counterspell.jvm.test.ts`, which this scenario is shared with.
				reply: (f) => {
					if (f.method !== 'getChoices') return undefined;
					const choices = f.choices as { key: string; label?: string; ref?: unknown }[];
					return /target/i.test(String(f.message)) && choices[0] !== undefined ? [choices[0].key] : undefined;
				},
			});
			try {
				const { memnite, counterspell } = await counterMemnite(s);

				const items = [...s.state(0).values()].filter((o) => o._type === DELTA_TYPE.stackItem);
				const counterItem = items.find((o) => ((o['Description'] as { v?: string } | undefined)?.v ?? '').includes('Counterspell'));
				const memniteItem = items.find((o) => o !== counterItem);
				expect(counterItem, 'Counterspell’s own stack item').toBeDefined();
				expect(memniteItem, 'Memnite’s own stack item').toBeDefined();

				// Let the stack resolve: Counterspell counters Memnite (removed with no resolved event of
				// its own) partway through its own resolution, and reaches its own graveyard only once that
				// resolution ends — a later frame, which a loaded claw delivers well after Memnite's. Wait for both.
				await waitUntil(
					() => {
						s.answerAsks();
						if (s.buttons(0)?.enable1 === true) s.ok(0);
						return s.zone(1, 'Graveyard').some((c) => c.id === memnite.id) && s.zone(0, 'Graveyard').some((c) => c.id === counterspell.id);
					},
					'Memnite countered into seat 1’s graveyard and Counterspell resolved into seat 0’s',
					30_000,
					s,
				);

				const allCountered = s.sent
					.filter((x) => x.seat === 0 && x.envelope.frame.kind === 'notify')
					.map((x) => x.envelope.frame as unknown as { payload?: { counteredStackItems?: unknown } })
					.flatMap((f) => (Array.isArray(f.payload?.counteredStackItems) ? (f.payload!.counteredStackItems as number[]) : []));
				expect(allCountered, `counteredStackItems names Memnite (${memniteItem!._id}), never Counterspell (${counterItem!._id})`).toContain(memniteItem!._id);
				expect(allCountered).not.toContain(counterItem!._id);
			} finally {
				await s.stop();
			}
		},
		120_000,
	);
});

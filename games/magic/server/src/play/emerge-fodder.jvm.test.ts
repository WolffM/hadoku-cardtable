/**
 * A spell in hand that sacrifices a permanent as part of its cost (emerge, offering) leaves that
 * permanent usable, against real Forge. thyeggman, playtest 2026-11-28 (`m-51986d4a2662`):
 * *"Talisman of Resilience: can't tap it for mana for some reason."*
 *
 * Their hand held Crabomination (emerge from artifact). At every priority Forge's actionable scan
 * prices each spell in hand (`AvailableActions` → `ComputerUtilMana.calculateManaCost`, a test), and
 * pricing the emerge picks the artifact it would sacrifice and marked it used to pay
 * (`CostAdjustment.adjustCostByEmerge`). Only a real cast's payment unmarks it, and a marked card can
 * activate nothing (`SpellAbilityRestriction.canPlay`), so the Talisman was never offered and its
 * click was refused, for as long as Crabomination stayed in hand. The fork marks it on a real cast
 * only (`CostAdjustment.markUsedToPay`).
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/emerge-fodder.jvm.test.ts
 */

import { describe, expect, it } from 'vitest';

import { available, deck, finishMulligan, inOwnMain, startScenario, waitUntil, type Scenario } from './scenario.js';

const title = available.ok
	? 'a permanent an emerge in hand would sacrifice stays usable, against real Forge'
	: `a permanent an emerge in hand would sacrifice stays usable, against real Forge — SKIPPED: ${available.reason}`;

const DECKS: [string, string] = [deck('Swamps', ['40 Swamp']), deck('Islands', ['40 Island'])];

function state(hand0: string, field0: string): string {
	return [
		'turn=3',
		'activeplayer=human',
		'activephase=MAIN1',
		'humanlife=20',
		'ailife=20',
		`humanhand=${hand0}`,
		`humanbattlefield=${field0}`,
		'humanlibrary=Swamp;Swamp;Swamp;Swamp;Swamp;Swamp',
		'humangraveyard=',
		'aihand=',
		'aibattlefield=Island',
		'ailibrary=Island;Island;Island;Island;Island;Island',
		'aigraveyard=',
	].join('\n');
}

function offeredTo(s: Scenario, seat: number): number[] {
	const last = [...s.lines]
		.reverse()
		.find((l) => l.t === 'frame' && l.seat === seat && /^(set|clear)WeaklySelectable$/.test(String((l.frame as { method?: unknown } | null)?.method)));
	const frame = (last as { frame?: unknown } | undefined)?.frame as { method: string; cards?: { id: number }[] } | undefined;
	return frame?.method === 'setWeaklySelectable' ? (frame.cards ?? []).map((c) => c.id) : [];
}

const ROWS = [
	{ kind: 'emerge from artifact (Crabomination), a Talisman', hand: 'Crabomination', source: 'Talisman of Resilience' },
	{ kind: 'emerge (Elder Deep-Fiend), a mana creature', hand: 'Elder Deep-Fiend', source: 'Llanowar Elves' },
] as const;

describe.skipIf(!available.ok)(title, () => {
	for (const row of ROWS) {
		it(`${row.kind}: the source is offered at priority and a click taps it`, async () => {
			if (!available.ok) return;
			const s = await startScenario(available.config, { seed: 1128, decks: DECKS, scenario: state(row.hand, `Swamp;Swamp;Swamp;${row.source}`) });
			try {
				await finishMulligan(s);
				await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 3) && offeredTo(s, 0).length > 0; }, 'seat 0 main, its offer sent', 60_000, s);
				const source = s.zone(0, 'Battlefield').find((c) => c.name === row.source)!;
				const names = new Map(s.zone(0, 'Battlefield').concat(s.zone(0, 'Hand')).map((c) => [c.id, c.name]));
				console.log(`[emerge-fodder] ${row.kind}: offered ${JSON.stringify(offeredTo(s, 0).map((id) => names.get(id)))}`);
				expect(offeredTo(s, 0), `${row.source} is offered with ${row.hand} in hand`).toContain(source.id);
				s.select(0, source.id);
				await waitUntil(() => { s.answerAsks(); return s.zone(0, 'Battlefield').some((c) => c.id === source.id && c.tapped); }, `${row.source} tapped by the click`, 20_000, s);
			} finally {
				await s.stop();
			}
		}, 150_000);
	}
});

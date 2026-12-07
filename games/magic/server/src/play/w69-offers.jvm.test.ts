/**
 * What Forge offers is what Forge takes, against real Forge: the highlight (`setWeaklySelectable`)
 * and a click's "which ability?" (`getAbilityToPlay`) leave out a play Forge would refuse once
 * picked.
 *
 * The operator, 2026-10-11 (match m-70cba9014f79): Serra Avenger highlighted on turns it cannot be
 * cast ("it went back to my hand"), and Rishadan Port's "{1},{T}: Tap target land" offered with
 * nothing to pay its {1} ("had no way to pay it and then it untapped"). And the other way: Searing
 * Blaze, whose second target depends on its first, was never offered (2026-10-14). `e2e/w69-offers.spec.ts`
 * plays the same scenarios on two screens.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/w69-offers \
 *   pnpm exec vitest run games/magic/server/src/play/w69-offers.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, finishMulligan, forgeDescribe, forgeFrames, inOwnMain, offeredTo, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';

const DECKS: [string, string] = [deck('Plains', ['40 Plains']), deck('Mountains', ['40 Mountain'])];
const TAP_TARGET_LAND = /tap target land/i;

/** The ability labels of every `getAbilityToPlay` Forge asked `seat` from line `from` on. */
function abilityAsks(s: Scenario, seat: number, from: number): string[][] {
	return forgeFrames(s, seat, from)
		.filter((f) => f.method === 'getAbilityToPlay')
		.map((f) => ((f as { abilities?: { label?: string }[] }).abilities ?? []).map((a) => a.label ?? ''));
}

async function landed(s: Scenario, name: string): Promise<void> {
	await finishMulligan(s);
	await waitUntil(() => { s.answerAsks(); return [...s.zone(0, 'Battlefield'), ...s.zone(0, 'Hand')].some((c) => c.name === name); }, `seat 0's scripted ${name}`, 20_000, s);
	await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1) && offeredTo(s, 0).length > 0; }, "seat 0's own first main with Forge's offer", 30_000, s);
}

forgeDescribe('w69 offers: the highlight and the ability choice leave out what Forge would refuse, against real Forge', (config) => {
	it(
		'Rishadan Port with no other mana: a click asks no "Tap target land", and taps the Port for mana',
		async () => {
			const s = await startScenario(config, { seed: 69, decks: DECKS, scenario: scenarioText('w69-port-alone') });
			try {
				await landed(s, 'Rishadan Port');
				const port = s.card(0, 'Battlefield', 'Rishadan Port');
				expect(offeredTo(s, 0), 'the Port is offered for its own {C}').toContain(port.id);
				const from = s.lines.length;
				s.select(0, port.id);
				await waitUntil(() => { s.answerAsks(); return s.zone(0, 'Battlefield').find((c) => c.id === port.id)?.tapped === true; }, 'the Port to tap', 20_000, s);
				const asks = abilityAsks(s, 0, from);
				console.log(`[w69-offers.jvm] port alone: getAbilityToPlay asked [${asks.map((a) => a.join(' | ')).join(' ; ')}]`);
				expect(asks.flat().filter((l) => TAP_TARGET_LAND.test(l))).toEqual([]);
				expect(s.logs.filter((l) => l.evt === 'auto-cancelled')).toEqual([]);
			} finally {
				await s.stop();
			}
		},
		120_000,
	);

	it(
		'Rishadan Port beside a Forest: a click asks "Tap target land" too',
		async () => {
			const s = await startScenario(config, { seed: 69, decks: DECKS, scenario: scenarioText('w69-port-forest') });
			try {
				await landed(s, 'Rishadan Port');
				const port = s.card(0, 'Battlefield', 'Rishadan Port');
				const from = s.lines.length;
				s.select(0, port.id);
				await waitUntil(() => abilityAsks(s, 0, from).length > 0, 'the ability question', 20_000, s);
				const asks = abilityAsks(s, 0, from);
				console.log(`[w69-offers.jvm] port + forest: getAbilityToPlay asked [${asks.map((a) => a.join(' | ')).join(' ; ')}]`);
				expect(asks[0]?.some((l) => TAP_TARGET_LAND.test(l))).toBe(true);
				expect(asks[0]).toHaveLength(2);
			} finally {
				await s.stop();
			}
		},
		120_000,
	);

	it(
		"Serra Avenger is offered from its caster's fourth turn, never before",
		async () => {
			const s = await startScenario(config, { seed: 69, decks: DECKS, scenario: scenarioText('w69-serra') });
			try {
				await landed(s, 'Serra Avenger');
				const serra = s.card(0, 'Hand', 'Serra Avenger');
				const toss = s.logs.find((l) => l.evt === 'coin-toss');
				const before = toss?.winner === 0 ? 1 : 0;
				const rows: { turn: number; own: number; offered: boolean }[] = [];
				const ended = new Set<string>();
				await waitUntil(
					() => {
						s.answerAsks();
						for (const seat of [0, 1]) {
							const t = s.turn(seat);
							if (t === null || t.owner !== s.names[seat] || !inOwnMain(s, seat, t.n)) continue;
							const key = `${seat}:${t.n}`;
							if (ended.has(key)) continue;
							if (seat === 0) {
								if (offeredTo(s, 0).length === 0) continue;
								rows.push({ turn: t.n, own: before + rows.length, offered: offeredTo(s, 0).includes(serra.id) });
								if (rows.at(-1)!.own >= 4) return true;
							}
							ended.add(key);
							s.cancel(seat);
						}
						return false;
					},
					"seat 0's fourth own turn",
					180_000,
					s,
				);
				for (const r of rows) console.log(`[w69-offers.jvm] serra: game turn ${r.turn}, seat 0's own turn ${r.own}: ${r.offered ? 'offered' : 'not offered'}`);
				expect(rows.filter((r) => r.own < 4 && r.offered).map((r) => r.own)).toEqual([]);
				expect(rows.at(-1)).toMatchObject({ own: 4, offered: true });
			} finally {
				await s.stop();
			}
		},
		240_000,
	);

	// Searing Blaze's second target is "target creature that player controls"
	// (Creature.ControlledBy ParentTargetedController): its candidates exist only once the first
	// target is picked. The operator, 2026-10-14: "searing blaze appeared to never be playable".
	for (const row of [
		{ field1: 'Grizzly Bears', offered: true, what: 'with a creature to hit' },
		{ field1: 'Plains', offered: false, what: 'with no creature to hit' },
	]) {
		it(
			`Searing Blaze ${row.what} is ${row.offered ? '' : 'not '}offered at its caster's own main phase`,
			async () => {
				const state = [
					'turn=1',
					'activeplayer=human',
					'activephase=MAIN1',
					'humanlife=20',
					'ailife=20',
					'humanhand=Searing Blaze;Plains',
					'humanbattlefield=Mountain;Mountain',
					'humanlibrary=Mountain;Mountain;Mountain;Mountain;Mountain;Mountain',
					'humangraveyard=',
					'aihand=',
					`aibattlefield=${row.field1}`,
					'ailibrary=Plains;Plains;Plains;Plains;Plains;Plains',
					'aigraveyard=',
				].join('\n');
				const s = await startScenario(config, { seed: 69, decks: DECKS, scenario: state });
				try {
					await landed(s, 'Searing Blaze');
					const blaze = s.card(0, 'Hand', 'Searing Blaze');
					console.log(`[w69-offers.jvm] searing blaze ${row.what}: offered ${JSON.stringify(offeredTo(s, 0))}, blaze ${blaze.id}`);
					expect(offeredTo(s, 0).includes(blaze.id), `Searing Blaze ${row.what}`).toBe(row.offered);
				} finally {
					await s.stop();
				}
			},
			120_000,
		);
	}

	it(
		"the offer is gone once seat 0's input closes: its last word is a clear, not a set",
		async () => {
			const state = [
				'turn=1', 'activeplayer=human', 'activephase=MAIN1', 'humanlife=20', 'ailife=20', 'humanhand=Mountain', 'humanbattlefield=Mountain',
				'humanlibrary=Mountain;Mountain;Mountain;Mountain;Mountain;Mountain', 'humangraveyard=', 'aihand=', 'aibattlefield=Plains', 'ailibrary=Plains;Plains;Plains;Plains;Plains;Plains', 'aigraveyard=',
			].join('\n');
			const s = await startScenario(config, { seed: 69, decks: DECKS, scenario: state });
			try {
				await landed(s, 'Mountain');
				const before = offeredTo(s, 0);
				s.cancel(0);
				const seat1Acts = (): boolean => s.turn(1)?.owner === s.names[1] && s.prompt(1).startsWith(`Priority: ${s.names[1]}`) && s.buttons(1)?.enable1 === true;
				await waitUntil(() => { s.answerAsks(); return seat1Acts() && /^Waiting for /.test(s.prompt(0)); }, 'seat 1 to act in its own turn while seat 0 waits', 60_000, s);
				// Seat 0's own windows in seat 1's upkeep and draw each set an offer and clear it; its wait brings the last clear.
				const marks = forgeFrames(s, 0).filter((f) => f.method === 'setWeaklySelectable' || f.method === 'clearWeaklySelectable');
				console.log(`[w69-offers.jvm] input closed: seat 0's offer frames ${marks.map((f) => `${f.method}[${(f.cards ?? []).map((c) => c.id).join(',')}]`).join(' ')}`);
				expect(before, "Forge's offer at seat 0's own main").not.toEqual([]);
				expect(offeredTo(s, 0), "seat 0's offer once its input closed").toEqual([]);
			} finally {
				await s.stop();
			}
		},
		120_000,
	);
});

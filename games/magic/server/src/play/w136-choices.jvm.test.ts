/**
 * Choices a permanent or a spell gives, on the wire, against real Forge.
 *
 * A land with a non-mana ability shows every choice it has. A click on a land offered for its mana
 * alone (its other ability unpayable now) was a question with one answer, so the seat tapped it with no
 * prompt, and the press ring drew its mana alone: a player never saw the land's other ability. The
 * offer now names what Forge left off (`withheld`), and the press's `manaRings` lists the other ability,
 * so the seat opens no ring for the land and asks the click in the list of abilities.
 *
 * A Season shows its pawprint budget and lets a mode be picked again. Season of Loss (`CharmNum$ 5`,
 * `MinCharmNum$ 0`, `CanRepeatModes$ True`, modes of 1, 2 and 3 pawprints) was asked one mode at a
 * time, three separate "Choose a mode" questions with no budget, and stopping early meant pressing OK
 * with nothing ticked. Its first question now carries the count, `repeat` and each mode's pawprints, and
 * the seat is asked once; a reply of fewer pawprints than five is one Forge takes.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/w136-choices.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { describe, expect, it } from 'vitest';

import type { ServerFrame } from '@hadoku/forge-wire';
import { oneAbility } from '@hadoku/shared';

import { available, deck, inOwnMain, landPayer, startScenario, waitUntil, type Scenario } from './scenario.js';

const title = (t: string): string => (available.ok ? t : `${t} — SKIPPED: ${available.reason}`);

type Ask = ServerFrame & Record<string, unknown>;
type AbilityAsk = Extract<ServerFrame, { method: 'getAbilityToPlay' }>;
type Ring = { card: { id: number }; abilities: { id: number; label?: string; mana?: unknown }[] };
type Offer = { method?: string; cards?: { id: number }[]; manaRings?: Ring[] };

const state = (battlefield: string[], hand: string[] = [], ai: string[] = []): string =>
	[
		'turn=1',
		'activeplayer=human',
		'activephase=MAIN1',
		'humanlife=20',
		'ailife=20',
		`humanhand=${hand.join(';')}`,
		`humanbattlefield=${battlefield.join(';')}`,
		'humanlibrary=Swamp;Swamp;Swamp;Swamp;Swamp;Swamp',
		'humangraveyard=',
		'aihand=',
		`aibattlefield=${ai.join(';')}`,
		'ailibrary=Plains;Plains;Plains;Plains;Plains;Plains',
		'aigraveyard=',
	].join('\n');

/** The last `setWeaklySelectable` seat 0 was sent at priority (it carries the bridge's offer facts). */
function lastOffer(s: Scenario): Offer | null {
	for (let i = s.lines.length - 1; i >= 0; i -= 1) {
		const l = s.lines[i]!;
		const f = (l as { frame?: Offer & { manaOnly?: unknown } }).frame;
		if (l.t === 'frame' && (l as { seat?: number }).seat === 0 && f?.method === 'setWeaklySelectable' && f.manaOnly !== undefined) return f;
	}
	return null;
}

const nonMana = (r: Ring | undefined) => (r?.abilities ?? []).filter((a) => a.mana === undefined);

describe.skipIf(!available.ok)(title('lands show every choice and a Season its pawprints, against real Forge'), () => {
	it(
		'Raging Ravine and Castle Locthwain with two lands out: the press offer and the click both name the ability they cannot take',
		async () => {
			if (!available.ok) return;
			const asks = new Map<number, AbilityAsk>();
			let hold = true;
			const s = await startScenario(available.config, {
				seed: 1361,
				decks: [deck('Swamps', ['40 Swamp']), deck('Plains', ['40 Plains'])],
				aiOpponent: true,
				skipOpening: true,
				scenario: state(['Raging Ravine', 'Castle Locthwain']),
				reply: (f) => {
					if (f.method !== 'getAbilityToPlay') return undefined;
					const ask = f as unknown as AbilityAsk;
					asks.set(ask.hostCard.id, ask);
					// The first look backs out; the last one taps the castle for its mana.
					return hold ? null : ask.abilities[0];
				},
			});
			try {
				const id = (name: string): number => s.zone(0, 'Battlefield').find((c) => c.name === name)?.id ?? -1;
				await waitUntil(
					() => {
						s.answerAsks();
						const offered = (lastOffer(s)?.cards ?? []).map((c) => c.id);
						return inOwnMain(s, 0, 1) && offered.includes(id('Raging Ravine')) && offered.includes(id('Castle Locthwain'));
					},
					'seat 0 in its main with both lands offered',
					60_000,
					s,
				);
				const ravine = id('Raging Ravine');
				const castle = id('Castle Locthwain');
				const rings = lastOffer(s)?.manaRings ?? [];
				const ringOf = (card: number) => rings.find((r) => r.card.id === card);
				console.log(`[w136a] manaRings ${JSON.stringify(rings)}`);
				expect(nonMana(ringOf(ravine)).map((a) => a.label?.slice(0, 11)), 'the ravine’s entry names its animation').toEqual(['{2}{R}{G}: ']);
				expect(ringOf(castle), 'the castle has an entry: its mana, and its draw').toBeDefined();
				expect(nonMana(ringOf(castle)).map((a) => a.label?.slice(0, 11)), 'its draw').toEqual(['{1}{B}{B}, ']);
				expect(ringOf(castle)!.abilities.filter((a) => a.mana !== undefined), 'and its mana, live').toHaveLength(1);

				for (const card of [castle, ravine]) {
					s.select(0, card);
					await waitUntil(() => (s.answerAsks(), asks.has(card)), `a click on card ${card} asks which ability`, 20_000, s);
					const ask = asks.get(card)!;
					console.log(`[w136a] click ${card}: ${JSON.stringify({ abilities: ask.abilities, withheld: ask.withheld })}`);
					expect(ask.abilities.every((a) => a.mana !== undefined), 'Forge offers its mana alone').toBe(true);
					expect((ask.withheld ?? []).map((w) => w.label.slice(0, 3)), 'and names the ability it cannot take').toEqual([expect.stringMatching(/^\{[12]\}/)]);
					expect(ask.withheld![0]!.at, 'after its mana, in card order').toBeGreaterThanOrEqual(1);
					expect(oneAbility(ask), 'so the click is a question, never an answer the seat did not see').toBeNull();
					await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 1)), 'the look backed out to priority', 20_000, s);
				}

				hold = false;
				asks.clear();
				s.select(0, castle);
				await waitUntil(() => (s.answerAsks(), s.zone(0, 'Battlefield').find((c) => c.id === castle)?.tapped === true), 'picking its mana taps the castle', 20_000, s);
			} finally {
				await s.stop();
			}
		},
		180_000,
	);

	it(
		'Season of Loss: one question with five pawprints and repeats, and one sacrifice alone is a reply Forge takes',
		async () => {
			if (!available.ok) return;
			const seen: Ask[] = [];
			const s = await startScenario(available.config, {
				seed: 1362,
				decks: [deck('Swamps', ['40 Swamp']), deck('Plains', ['40 Plains'])],
				aiOpponent: true,
				skipOpening: true,
				scenario: state(['Swamp', 'Swamp', 'Swamp', 'Swamp', 'Swamp', 'Grizzly Bears', 'Savannah Lions'], ['Season of Loss'], ['Hill Giant', 'Craw Wurm']),
				reply: (f) => {
					if (f.method !== 'getChoices' || !/Choose a mode/.test(String(f.message))) return undefined;
					seen.push(f);
					// One sacrifice and no more: a later mode question, if the seat is asked one, is a stop.
					const sacrifice = (f.choices as { key: string; label: string }[]).find((c) => /sacrifices a creature/.test(c.label));
					return seen.length > 1 || sacrifice === undefined ? [] : [sacrifice.key];
				},
			});
			try {
				const creatures = (seat: number) => s.zone(0, 'Battlefield', seat).filter((c) => c.creature);
				await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 1) && s.zone(0, 'Hand').some((c) => c.name === 'Season of Loss')), 'seat 0 in its main holding the Season', 60_000, s);
				const season = s.zone(0, 'Hand').find((c) => c.name === 'Season of Loss')!.id;
				const pay = landPayer(s, 0);
				let sacrificed = false;
				s.select(0, season);
				await waitUntil(
					() => {
						s.answerAsks();
						const msg = s.prompt(0);
						if (/Pay Mana Cost/.test(msg)) pay();
						else if (!sacrificed && /sacrifice/i.test(msg) && creatures(0).length === 2) {
							sacrificed = true;
							s.select(0, creatures(0)[0]!.id);
						}
						return !s.zone(0, 'Hand').some((c) => c.id === season) && creatures(0).length === 1 && creatures(1).length === 1 && /^Stack: Empty$/m.test(msg) && s.buttons(0)?.enable1 === true;
					},
					'the Season to resolve with one sacrifice each',
					60_000,
					s,
				);
				const raw = s.lines.find((l) => l.t === 'frame' && (l as { frame?: { message?: string } }).frame?.message?.includes('Choose a mode') === true) as
					| { frame: { modes?: unknown; choices: { label: string }[] } }
					| undefined;
				console.log(`[w136a] first mode question from the bridge: ${JSON.stringify(raw?.frame)}`);
				expect(raw?.frame.modes, 'the bridge counts the Season: five pawprints, repeats, each mode’s cost').toMatchObject({ min: 0, max: 5, repeat: true, costs: [1, 2, 3] });
				expect(seen, 'the seat is asked once').toHaveLength(1);
				expect(seen[0], 'for every mode, up to five pawprints').toMatchObject({ min: 0, max: 5, modes: { repeat: true, costs: [1, 2, 3] } });
				expect(creatures(0), 'one sacrifice: seat 0 keeps one creature').toHaveLength(1);
				expect(creatures(1), 'and the AI keeps one').toHaveLength(1);
			} finally {
				await s.stop();
			}
		},
		180_000,
	);
});

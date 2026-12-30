/**
 * A convoke spell the board lights is a spell a click casts, and one its creatures and lands can pay is lit, against
 * real Forge. The forge-monkey found the other (run 52590166386, m-73f4c6d7c1e6, release v0.97.0): after combat, with
 * {G} floating from Wall of Roots, Chord of Calling was lit and every click on it refused (`flashIncorrectAction`, the
 * `click` record's `refused`), though the untapped Wall and Strangleroot Geist convoke the rest of its {G}{G}{G}.
 *
 * A player's price ran the AI's own convoke choice: no creature with a mana ability, and in its own turn no likely
 * blocker, a choice that reads a random trade-block roll, so the highlight and the click priced one board apart.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/convoke \
 *   pnpm exec vitest run games/magic/server/src/play/convoke-cast.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, offeredTo, startScenario, stackEmpty, timeline, waitUntil, type Scenario } from './scenario.js';
import type { JvmHostConfig } from '@hadoku/game-server/play/local-jvm';

const DECKS: [string, string] = [deck('Forests', ['40 Forest']), deck('Plains', ['40 Plains'])];

interface Board {
	phase: 'MAIN1' | 'MAIN2';
	field: string[];
	aiField: string[];
	hand: string[];
	/** A creature clicked for its mana before the spell is clicked, its mana left floating. */
	tap?: string;
	cast: string;
	/** Whether the board pays for the spell: lit and cast, or dark and refused. */
	pays: boolean;
}

const state = (b: Board): string =>
	[
		'turn=1',
		'activeplayer=human',
		`activephase=${b.phase}`,
		'humanlife=20',
		'ailife=20',
		`humanhand=${b.hand.join(';')}`,
		`humanbattlefield=${b.field.join(';')}`,
		'humanlibrary=' + Array.from({ length: 10 }, () => 'Forest').join(';'),
		'aihand=',
		`aibattlefield=${b.aiField.join(';')}`,
		'ailibrary=' + Array.from({ length: 10 }, () => 'Plains').join(';'),
	].join('\n');

const PHASE = { MAIN1: /^Phase: Main phase, precombat$/m, MAIN2: /^Phase: Main phase, postcombat$/m } as const;

/** Seat 0's priority in the board's main phase, the stack empty and OK live. */
function priority(s: Scenario, b: Board): boolean {
	const prompt = s.prompt(0);
	return prompt.startsWith(`Priority: ${s.names[0]}`) && PHASE[b.phase].test(prompt) && stackEmpty(prompt) && s.buttons(0)?.enable1 === true;
}

/** What came of the next click on `card`: answered, refused, … */
async function clickOutcome(s: Scenario, card: number): Promise<string> {
	const from = s.logs.length;
	s.select(0, card);
	let outcome: string | undefined;
	await waitUntil(() => {
		s.answerAsks();
		outcome = s.logs.slice(from).find((l) => l.evt === 'click' && l.card === card)?.outcome as string | undefined;
		return outcome !== undefined;
	}, `the click on #${card} decided`, 20_000, s);
	return outcome!;
}

async function convokeCast(config: JvmHostConfig, seed: number, b: Board): Promise<{ lit: boolean; outcome: string }> {
	const s = await startScenario(config, { seed, decks: DECKS, scenario: state(b), skipOpening: true });
	try {
		await waitUntil(() => { s.answerAsks(); return priority(s, b) && s.zone(0, 'Hand').some((c) => c.name === b.cast); }, "seat 0's main phase with the scripted board", 60_000, s);
		const spell = s.card(0, 'Hand', b.cast).id;
		if (b.tap !== undefined) {
			const source = s.zone(0, 'Battlefield').find((c) => c.name === b.tap)!.id;
			const from = s.logs.length;
			s.select(0, source);
			await waitUntil(
				() => { s.answerAsks(); return s.logs.slice(from).some((l) => l.evt === 'prompt-forwarded' && l.rule === 'mana-floating') && priority(s, b); },
				`${b.tap}'s mana floating, priority back`,
				20_000,
				s,
			);
		}
		const lit = offeredTo(s, 0).includes(spell);
		const outcome = await clickOutcome(s, spell);
		console.log(`[convoke-cast] ${b.cast}: ${JSON.stringify({ lit, outcome })}`);
		return { lit, outcome };
	} catch (err) {
		console.log(`[convoke-cast-timeline]\n${timeline(s, 0)}`);
		throw err;
	} finally {
		await s.stop();
	}
}

const MONKEY: Board = {
	phase: 'MAIN2',
	field: ['Wall of Roots', 'Strangleroot Geist|Counters:P1P1=1', 'Birds of Paradise|Tapped', 'Ignoble Hierarch|Tapped', 'Forest|Tapped'],
	aiField: ['Western Paladin'],
	hand: ['Chord of Calling'],
	tap: 'Wall of Roots',
	cast: 'Chord of Calling',
	pays: true,
};

/** Each seed rolls the AI's trade-block chance afresh, which is what lit the monkey's Chord and refused its clicks. */
const BOARDS: [string, number, Board][] = [
	...[1901, 1902, 1903, 1904].map((seed): [string, number, Board] => [`the monkey's board, {G} floating from Wall of Roots: Chord of Calling lit and cast (seed ${seed})`, seed, MONKEY]),
	['three Grizzly Bears before combat convoke Chord of Calling: lit and cast', 1905,
		{ phase: 'MAIN1', field: ['Grizzly Bears', 'Grizzly Bears', 'Grizzly Bears'], aiField: ['Western Paladin'], hand: ['Chord of Calling'], cast: 'Chord of Calling', pays: true }],
	['after combat, beside an opponent who can attack back: lit and cast', 1906,
		{ phase: 'MAIN2', field: ['Grizzly Bears', 'Grizzly Bears', 'Grizzly Bears'], aiField: ['Western Paladin'], hand: ['Chord of Calling'], cast: 'Chord of Calling', pays: true }],
	['Birds of Paradise and a Forest are two mana, not three: Chord of Calling dark and refused', 1907,
		{ phase: 'MAIN1', field: ['Birds of Paradise', 'Forest'], aiField: [], hand: ['Chord of Calling'], cast: 'Chord of Calling', pays: false }],
];

forgeDescribe('a convoke spell is lit exactly when a click casts it, against real Forge', (config) => {
	it.each(BOARDS)('%s', async (_title, seed, b) => {
		const seen = await convokeCast(config, seed, b);
		expect(seen.lit, `${b.cast} ${b.pays ? 'lit' : 'dark'}`).toBe(b.pays);
		expect(seen.outcome, b.pays ? 'lit means castable' : 'dark means refused').toBe(b.pays ? 'answered' : 'refused');
	}, 120_000);
});

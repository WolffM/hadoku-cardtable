/**
 * A spell the board lights after a land tapped for mana is untapped by a click is a spell a click casts, against real
 * Forge. The forge-monkey found the other: seat 0 tapped a land for mana, clicked it again (the undo: it untapped, the
 * pool emptied, `Undo` became `End Turn`), clicked a spell the highlight sent after the undo lit, and Forge refused the
 * click (`flashIncorrectAction`, the `click` record's `refused`). Lit means castable: the click is answered.
 *
 * Each case also records the highlight before the tap (a fresh scan of the untapped board) and with the mana floating,
 * and whether the spell can be cast from the same lands tapped by hand after a refused click, so a red names which is
 * wrong: the highlight after the undo (the spell cannot be cast) or the price the scan and the click share (it can).
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/undo-cast \
 *   pnpm exec vitest run games/magic/server/src/play/undo-then-cast.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';
import { cardName } from '@hadoku/forge-wire';

import { deck, forgeDescribe, inOwnMain, offeredTo, startScenario, timeline, waitUntil, type Scenario } from './scenario.js';
import type { JvmHostConfig } from '@hadoku/game-server/play/local-jvm';

const DECKS: [string, string] = [deck('Wastes', ['40 Wastes']), deck('Islands', ['40 Island'])];

interface Board {
	life: number;
	field: string[];
	hand: string[];
	/** The land tapped for mana, then clicked again to untap it. */
	tap: string;
	/** A land played from hand while the tapped land's mana floats. */
	play?: string;
	/** How the tap is undone: a click on the tapped land (the default) or the `Undo (n)` button. */
	undoBy?: 'click' | 'button';
	/** A hand card clicked after the undo whose spell is then declined at the ability choice, before `cast` is clicked. */
	decline?: string;
	cast: string;
}

const state = (b: Board): string =>
	[
		'turn=1',
		'activeplayer=human',
		'activephase=MAIN1',
		`humanlife=${b.life}`,
		'ailife=20',
		`humanhand=${b.hand.join(';')}`,
		`humanbattlefield=${b.field.join(';')}`,
		'humanlibrary=' + Array.from({ length: 10 }, () => 'Wastes').join(';'),
		'aihand=',
		'aibattlefield=Island',
		'ailibrary=' + Array.from({ length: 10 }, () => 'Island').join(';'),
	].join('\n');

/** The card whose ability choice is being declined, while a {@link Board.decline} click is out. */
let declining: number | null = null;

/** A land's mana ability when a click asks which ability (none for the card being declined), else the plain answer. */
function manaFirst(f: Record<string, unknown>): unknown {
	if (f.method !== 'getAbilityToPlay') return undefined;
	if ((f.hostCard as { id?: number } | undefined)?.id === declining) return null;
	return (f.abilities as { label?: string }[]).find((a) => /^\{T\}: Add /.test(a.label ?? ''));
}

/** Seat 0's floating mana, `ManaAtom` byte → count, off its own projected `PlayerView.Mana`. */
function pool(s: Scenario): Record<number, number> {
	const mana = s.player(0)?.Mana as { t?: string; v?: unknown } | undefined;
	const out: Record<number, number> = {};
	if (mana?.t !== 'map' || !Array.isArray(mana.v)) return out;
	for (const [k, v] of mana.v as [{ v: number }, { v: number }][]) if (v.v > 0) out[k.v] = v.v;
	return out;
}

const tappedOn = (s: Scenario, id: number): boolean => s.zone(0, 'Battlefield').some((c) => c.id === id && c.tapped);
const inHand = (s: Scenario, id: number): boolean => s.zone(0, 'Hand').some((c) => c.id === id);
const names = (s: Scenario, ids: number[]): string[] => ids.map((id) => cardName(s.state(0), id) ?? `#${id}`).sort();
const priority = (s: Scenario): boolean => inOwnMain(s, 0, 1);

/** What came of the next click on `card` after the `click` records counted in `from`: answered, refused, … */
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

/** Click `name` on seat 0's battlefield (untapped) for its mana, and wait for it tapped with priority back. */
async function tapFor(s: Scenario, name: string): Promise<number> {
	const land = s.zone(0, 'Battlefield').find((c) => c.name === name && !c.tapped);
	if (land === undefined) throw new Error(`no untapped ${name}`);
	s.select(0, land.id);
	await waitUntil(() => { s.answerAsks(); return tappedOn(s, land.id) && priority(s); }, `${name} tapped, priority back`, 20_000, s);
	return land.id;
}

interface Seen {
	before: string[];
	floating: string[];
	afterUndo: string[];
	lit: boolean;
	outcome: string;
	/** The spell cast from the same lands tapped by hand once the click was refused; null when the click was answered. */
	byHand: boolean | null;
}

async function undoThenCast(config: JvmHostConfig, seed: number, b: Board): Promise<Seen> {
	const s = await startScenario(config, { seed, decks: DECKS, scenario: state(b), skipOpening: true, reply: manaFirst });
	try {
		await waitUntil(() => { s.answerAsks(); return priority(s) && s.zone(0, 'Hand').some((c) => c.name === b.cast); }, "seat 0's main phase with the scripted board", 60_000, s);
		const spell = s.card(0, 'Hand', b.cast).id;
		const before = names(s, offeredTo(s, 0));

		const tapped = await tapFor(s, b.tap);
		if (b.play !== undefined) {
			const land = s.card(0, 'Hand', b.play).id;
			s.select(0, land);
			await waitUntil(() => { s.answerAsks(); return !inHand(s, land) && priority(s); }, `${b.play} played`, 20_000, s);
		}
		await waitUntil(() => { s.answerAsks(); return offeredTo(s, 0).includes(tapped); }, `the tapped ${b.tap} offered`, 10_000, s);
		const floating = names(s, offeredTo(s, 0));

		if (b.undoBy === 'button') s.cancel(0);
		else s.select(0, tapped);
		await waitUntil(
			() => { s.answerAsks(); return !tappedOn(s, tapped) && priority(s) && Object.keys(pool(s)).length === 0 && !/^Undo/.test(s.buttons(0)?.label2 ?? ''); },
			`${b.tap} untapped by the ${b.undoBy ?? 'click'}, the pool empty, Undo gone`,
			20_000,
			s,
		);
		const afterUndo = names(s, offeredTo(s, 0));
		if (b.decline !== undefined) {
			const card = s.card(0, 'Hand', b.decline).id;
			declining = card;
			try {
				const from = s.logs.length;
				s.select(0, card);
				await waitUntil(
					() => { s.answerAsks(); return s.logs.slice(from).some((l) => l.evt === 'ask-answered' && l.method === 'getAbilityToPlay') && priority(s); },
					`${b.decline}'s ability choice declined`,
					20_000,
					s,
				);
			} finally {
				declining = null;
			}
		}
		const lit = offeredTo(s, 0).includes(spell);
		const outcome = await clickOutcome(s, spell);

		let byHand: boolean | null = null;
		if (outcome !== 'answered') {
			await waitUntil(() => { s.answerAsks(); return priority(s); }, 'priority back after the refused click', 20_000, s);
			for (const land of s.zone(0, 'Battlefield').filter((c) => c.land && !c.tapped).map((c) => c.name)) await tapFor(s, land);
			const cast = await clickOutcome(s, spell);
			if (cast === 'answered') await waitUntil(() => { s.answerAsks(); return !inHand(s, spell); }, `${b.cast} left the hand`, 20_000, s);
			byHand = !inHand(s, spell);
		}
		const seen = { before, floating, afterUndo, lit, outcome, byHand };
		console.log(`[undo-then-cast] ${b.cast}: ${JSON.stringify(seen)}`);
		return seen;
	} catch (err) {
		console.log(`[undo-then-cast-timeline]\n${timeline(s, 0)}`);
		throw err;
	} finally {
		await s.stop();
	}
}

/**
 * Each board's spell is castable from its untapped lands (by hand, in Forge's payment input), so a fresh scan of the
 * untapped board lights it whenever those lands alone pay for it (`litBefore`), whatever the AI would tap at that life:
 * an Ancient Tomb or a painland's coloured mana at low life, a land whose second mana ability costs {5}.
 */
const BOARDS: [string, number, Board & { litBefore: boolean }][] = [
	['two lands and a two-mana artifact: a Wastes tapped and untapped, Mind Stone lit and cast', 1821,
		{ life: 20, field: ['Wastes', 'Wastes'], hand: ['Mind Stone'], tap: 'Wastes', cast: 'Mind Stone', litBefore: true }],
	['a two-mana land tapped, a land played, the tap undone: Trinisphere lit and cast', 1822,
		{ life: 20, field: ['Ancient Tomb'], hand: ["Mishra's Factory", 'Trinisphere'], tap: 'Ancient Tomb', play: "Mishra's Factory", cast: 'Trinisphere', litBefore: false }],
	['the same at 3 life: Trinisphere lit after the undo is cast', 1823,
		{ life: 3, field: ['Ancient Tomb'], hand: ["Mishra's Factory", 'Trinisphere'], tap: 'Ancient Tomb', play: "Mishra's Factory", cast: 'Trinisphere', litBefore: false }],
	['Urborg tapped and untapped beside Cascading Cataracts: Sorcerous Spyglass lit after the undo is cast', 1824,
		{ life: 20, field: ['Urborg, Tomb of Yawgmoth', 'Cascading Cataracts', 'Grim Monolith|Tapped'], hand: ['Sorcerous Spyglass'], tap: 'Urborg, Tomb of Yawgmoth', cast: 'Sorcerous Spyglass', litBefore: true }],
	['a painland at 2 life pays the blue of Coral Merfolk beside a Wastes: lit before the tap and after the undo, cast', 1825,
		{ life: 2, field: ['Adarkar Wastes', 'Wastes'], hand: ['Coral Merfolk'], tap: 'Wastes', cast: 'Coral Merfolk', litBefore: true }],
	// forge-monkey 48737542923 (m-37c3d211daa2): Graven Cairns tapped for {C}, a Mountain played, Undo pressed, Incinerate refused
	['Graven Cairns tapped, a Mountain played, Undo pressed: Incinerate lit after the undo is cast', 1826,
		{ life: 20, field: ['Graven Cairns'], hand: ['Mountain', 'Incinerate'], tap: 'Graven Cairns', play: 'Mountain', undoBy: 'button', cast: 'Incinerate', litBefore: false }],
	// the hand the monkey held: a black card only Cairns' filter pays made the payer keep the Mountain and lead with the filter
	['the same with Shock and Shadow Guildmage in hand, Shock clicked and declined: Incinerate lit after the undo is cast', 1829,
		{ life: 20, field: ['Graven Cairns'], hand: ['Mountain', 'Shock', 'Shadow Guildmage', 'Incinerate'], tap: 'Graven Cairns', play: 'Mountain', undoBy: 'button', decline: 'Shock', cast: 'Incinerate', litBefore: false }],
	['untapped Graven Cairns and a Mountain beside Dauthi Slayer in hand: Incinerate lit before the tap and after the undo, cast', 1830,
		{ life: 20, field: ['Graven Cairns', 'Mountain'], hand: ['Dauthi Slayer', 'Incinerate'], tap: 'Mountain', cast: 'Incinerate', litBefore: true }],
	['Graven Cairns beside a Mountain pays {1}{R}: Incinerate lit before the tap and after the undo, cast', 1827,
		{ life: 20, field: ['Graven Cairns', 'Mountain'], hand: ['Incinerate'], tap: 'Mountain', cast: 'Incinerate', litBefore: true }],
	// forge-monkey 47372959111 (m-d14aee64a693): Gemstone Caverns and a Mountain tapped, Undo, a green spell refused
	['Gemstone Caverns with a luck counter pays the green of Grizzly Bears beside a Mountain: lit before and after the undo, cast', 1828,
		{ life: 20, field: ['Gemstone Caverns|Counters:LUCK=1', 'Mountain'], hand: ['Grizzly Bears'], tap: 'Mountain', cast: 'Grizzly Bears', litBefore: true }],
];

forgeDescribe('a spell lit after a mana tap is undone is cast on a click, against real Forge', (config) => {
	it.each(BOARDS)('%s', async (_title, seed, b) => {
		const seen = await undoThenCast(config, seed, b);
		expect(seen.before.includes(b.cast), `a fresh scan of the untapped board ${b.litBefore ? 'lights' : 'leaves dark'} ${b.cast}`).toBe(b.litBefore);
		expect(seen.lit, `${b.cast} lit after the undo`).toBe(true);
		expect(seen.outcome, 'lit means castable').toBe('answered');
		// with no land played the undo leaves the board as it was before the tap, so the set lit after it is that fresh scan's
		if (b.play === undefined) expect(seen.afterUndo, 'lit after the undo = the fresh scan of the same board').toEqual(seen.before);
	}, 120_000);
});

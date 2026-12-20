/**
 * A drafted two-faced card is played, against real Forge.
 *
 * The cube holds a transform card, a modal double-faced card and an adventure
 * under Scryfall's combined name (`Fable of the Mirror-Breaker // Reflection of
 * Kiki-Jiki`), and that is the name a drafted deck's `.dck` carries. Forge's card
 * database files only a split card under such a name, so a deck line naming any
 * other two-faced card that way was dropped at match start ("Removed from your
 * Deck") and the drafted card never reached the game.
 *
 * Alice plays a drafted deck of Fables and Mountains: Forge keeps every card, and
 * the Fable she draws is cast and resolves.
 *
 * A Universes Within card is named by its flavor names on both faces, which Forge
 * knows as a variant of another card: Alice's Laboratories stay in her deck and are
 * played, front and back, under the names the deck asked for.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/drafted-faces \
 *   pnpm exec vitest run games/magic/server/src/play/drafted-faces.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { basicLand, cardRequestOf, moveToMain, newDeck, setBasicLand, toDeckFile, writeDck } from '@hadoku/deck';
import { expect, it } from 'vitest';

import { idsOf } from '@hadoku/forge-wire';

import { loadPool } from '../room/pool.js';
import { deck, finishMulligan, forgeDescribe, inOwnMain, landPayer, passUntil, stackEmpty, startScenario, waitUntil, type Card, type Scenario } from './scenario.js';

const cube = loadPool(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json'));
if (!cube.ok) throw new Error(`cube pool did not load: ${cube.detail}`);
const FABLE = cube.pool.cards.find((c) => c.name === 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki');
if (FABLE === undefined) throw new Error('the cube no longer holds Fable of the Mirror-Breaker');

/** The deck the browser writes for a pool of 23 Fables, with 17 Mountains from the basics buttons. */
function fableDeck(): string {
	const card = cardRequestOf(FABLE!);
	let d = newDeck('Drafted Fables', [{ count: 23, card }]);
	d = moveToMain(d, card, 23);
	d = setBasicLand(d, basicLand('Mountain'), 17);
	return writeDck(toDeckFile(d));
}

/** The card ids this seat was last offered to click (`setWeaklySelectable`). */
function offered(s: Scenario, seat: number): number[] {
	const last = [...s.sent].reverse().find((e) => e.seat === seat && e.envelope.frame.method === 'setWeaklySelectable');
	return last === undefined ? [] : (last.envelope.frame as unknown as { cards: { id: number }[] }).cards.map((c) => c.id);
}

/** Alice's library and hand together, off her own projection of her player. */
function cardsHeld(s: Scenario): number {
	const self = s.player(0);
	return idsOf(self, 'Library').length + idsOf(self, 'Hand').length;
}

const FABLE_NAME = 'Fable of the Mirror-Breaker';

/** Scryfall's name for `Hawkins National Laboratory // The Upside Down`: its Universes Within flavor names, the only ones Scryfall has. */
const LAB = 'Havengul Laboratory // Havengul Mystery';
const LAB_FRONT = 'Havengul Laboratory';
const LAB_BACK = 'Havengul Mystery';

/** Alice's Laboratory is in play transformed, with the creature its back face returned. */
const LAB_TRANSFORMED = [
	'turn=1',
	'activeplayer=human',
	'activephase=MAIN1',
	'humanlife=20',
	'ailife=20',
	'humanhand=',
	`humanbattlefield=${LAB_FRONT}|Transformed;Swamp`,
	'humanlibrary=Swamp;Swamp;Swamp;Swamp;Swamp;Swamp',
	'humangraveyard=',
	'aihand=',
	'aibattlefield=Island',
	'ailibrary=Island;Island;Island;Island;Island;Island',
	'aigraveyard=',
].join('\n');

forgeDescribe('a drafted two-faced card is in the deck Forge plays, and is cast, against real Forge', (config) => {
	it(
		'every drafted Fable reaches the library, and one is cast and resolves',
		async () => {
			const s = await startScenario(config, { seed: 11, decks: [fableDeck(), deck('Islands', ['40 Island'])] });
			try {
				await finishMulligan(s);
				const removed = s.lines.filter((l) => l.t === 'frame' && /Removed/.test(String((l.frame as { message?: unknown }).message ?? '')));
				console.log(`[drafted-faces.jvm] removal reveals: ${removed.length}; alice holds ${cardsHeld(s)} in hand and library`);
				expect(removed, 'Forge removed cards from the drafted deck').toEqual([]);
				await waitUntil(() => cardsHeld(s) === 40, 'alice’s library and hand to be the whole deck, 40 cards', 20_000, s);

				let after = 0;
				const onField = (): boolean => s.zone(0, 'Battlefield').some((c) => c.name === FABLE_NAME);
				for (let turns = 0; turns < 8 && !onField(); turns++) {
					await passUntil(s, () => { const t = s.turn(0); return t !== null && t.n > after && inOwnMain(s, 0, t.n); }, 'alice’s next main phase', 120_000);
					const n = s.turn(0)!.n;
					after = n;
					const land = s.zone(0, 'Hand').find((c) => c.land);
					if (land !== undefined) {
						await waitUntil(() => { s.answerAsks(); return offered(s, 0).includes(land.id); }, 'Forge offers alice her land', 20_000, s);
						s.select(0, land.id);
						await waitUntil(() => { s.answerAsks(); return s.zone(0, 'Battlefield').some((c) => c.id === land.id) && inOwnMain(s, 0, n); }, 'the land in play and priority back', 20_000, s);
					}
					const fable = s.zone(0, 'Hand').find((c) => c.name === FABLE_NAME);
					const untapped = s.zone(0, 'Battlefield').filter((c) => c.land && !c.tapped).length;
					console.log(`[drafted-faces.jvm] turn ${n}: ${untapped} untapped lands, Fable in hand: ${fable !== undefined}`);
					if (fable === undefined || untapped < 3) continue;
					await waitUntil(() => { s.answerAsks(); return offered(s, 0).includes(fable.id); }, 'Forge offers alice the Fable', 20_000, s);
					s.select(0, fable.id);
					const pay = landPayer(s, 0);
					await waitUntil(
						() => {
							s.answerAsks();
							pay();
							return onField() && stackEmpty(s.prompt(0));
						},
						'the Fable to resolve onto the battlefield',
						60_000,
						s,
					);
				}
				console.log(`[drafted-faces.jvm] battlefield: ${JSON.stringify(s.zone(0, 'Battlefield').map((c) => c.name))}`);
				expect(onField(), 'a drafted Fable was cast and resolved').toBe(true);
			} finally {
				await s.stop();
			}
		},
		420_000,
	);

	it(
		'a two-faced card named by its flavor names stays in the deck, and is played under the name it was asked by',
		async () => {
			const s = await startScenario(config, { seed: 11, decks: [deck('Laboratories', [`20 ${LAB}`, '20 Swamp']), deck('Islands', ['40 Island'])] });
			try {
				await finishMulligan(s);
				const removed = s.lines.filter((l) => l.t === 'frame' && /Removed/.test(String((l.frame as { message?: unknown }).message ?? '')));
				expect(removed, 'Forge removed cards from the deck').toEqual([]);
				await waitUntil(() => cardsHeld(s) === 40, 'alice’s library and hand to be the whole deck, 40 cards', 20_000, s);

				let after = 0;
				const inHand = (): Card | undefined => s.zone(0, 'Hand').find((c) => c.name === LAB_FRONT);
				for (let turns = 0; turns < 8 && inHand() === undefined; turns++) {
					await passUntil(s, () => { const t = s.turn(0); return t !== null && t.n > after && inOwnMain(s, 0, t.n); }, 'alice’s next main phase', 120_000);
					after = s.turn(0)!.n;
				}
				console.log(`[drafted-faces.jvm] alice's hand: ${JSON.stringify(s.zone(0, 'Hand').map((c) => c.name))}`);
				const lab = inHand();
				expect(lab, `a ${LAB_FRONT} in hand under that name`).toBeDefined();
				expect(lab!.land, 'and it is a land').toBe(true);
				await passUntil(s, () => { const t = s.turn(0); return t !== null && inOwnMain(s, 0, t.n); }, 'a main phase of alice’s own', 120_000);
				await waitUntil(() => { s.answerAsks(); return offered(s, 0).includes(lab!.id); }, 'Forge offers alice the Laboratory', 20_000, s);
				s.select(0, lab!.id);
				await waitUntil(() => { s.answerAsks(); return s.zone(0, 'Battlefield').some((c) => c.id === lab!.id); }, 'the Laboratory in play', 20_000, s);
				expect(s.card(0, 'Battlefield', LAB_FRONT).id, 'in play under the name it was asked by').toBe(lab!.id);
			} finally {
				await s.stop();
			}
		},
		420_000,
	);

	it(
		'its back face is drawn under its flavor name too',
		async () => {
			const s = await startScenario(config, { seed: 11, decks: [deck('Swamps', ['40 Swamp']), deck('Islands', ['40 Island'])], scenario: LAB_TRANSFORMED });
			try {
				await finishMulligan(s);
				await waitUntil(() => { s.answerAsks(); return s.zone(0, 'Battlefield').length === 2; }, 'the scenario’s battlefield', 30_000, s);
				console.log(`[drafted-faces.jvm] battlefield: ${JSON.stringify(s.zone(0, 'Battlefield').map((c) => c.name))}`);
				expect(s.zone(0, 'Battlefield').map((c) => c.name).sort()).toEqual([LAB_BACK, 'Swamp']);
			} finally {
				await s.stop();
			}
		},
		150_000,
	);
});

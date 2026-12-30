/**
 * A drafted conspiracy, against real Forge.
 *
 * A cube with Unexpected Potential was refused on 2026-12-30 ("Forge can't play 1 card"): the pool
 * check looked the card up in Forge's common card database only, and a conspiracy is in the variant
 * one (`PoolService.isPlayable`). A drafted deck plays it as Conspiracy's rules say: Forge's deck
 * reader moves a conspiracy out of the main deck into the deck's Conspiracy section
 * (`Deck.normalizeDeferredSections`), whose cards start the game in the command zone
 * (`RegisteredPlayer.java:131`), and a hidden agenda asks its card's name before the opening hands
 * (`CardFactoryUtil.handleHiddenAgenda`) and lies face down until its owner reveals it.
 *
 * Seat 0's deck is 40 Forests with Unexpected Potential in its main deck; seat 1's has it in its
 * sideboard, where the deck builder starts every drafted card: Forge moves a conspiracy out of either
 * (neither section's validator takes one, `DeckSection.java:92-98`). Each names Grizzly Bears and
 * keeps its hand. Seat 0 reveals its agenda at its first main phase by clicking it: Forge's own
 * "Reveal this Hidden Agenda" ability, free, from the command zone. Its library is the 40 Forests
 * alone: a conspiracy is no card of the deck.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/conspiracy \
 *   pnpm exec vitest run games/magic/server/src/play/conspiracy.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { boolOf, cardName, cardStateKey, deltaKey, DELTA_TYPE, idsOf, strOf, type ServerFrame } from '@hadoku/forge-wire';

import { deck, finishMulligan, forgeDescribe, inOwnMain, passUntil, startScenario, waitUntil, type Scenario } from './scenario.js';

type Ask = ServerFrame & Record<string, unknown>;

const isNameAsk = (f: Ask): boolean => f.method === 'getChoices' && Array.isArray(f.names);

/**
 * Seat `seat`'s view of card `id`: the name it can read, and whether the card is face down. A
 * face-down card's own face carries no name; its Original face (ordinal 0) is the card, sent only to
 * a seat Forge lets look, and the board reads a face-down card off the battlefield from it
 * (`adapter.ts`'s `shownFace`).
 */
function seen(s: Scenario, id: number, seat = 0): { name: string | null; faceDown: boolean } {
	const state = s.state(seat);
	const faceDown = boolOf(state.get(deltaKey(DELTA_TYPE.card, id)), 'Facedown');
	return { name: faceDown ? strOf(state.get(cardStateKey(id, 0)), 'Name') : cardName(state, id), faceDown };
}

forgeDescribe('a drafted conspiracy starts in the command zone, its agenda named and revealed, against real Forge', (config) => {
	it('Unexpected Potential in a main deck or a sideboard: named before the opening hands, face down in the command zone, out of the library, and revealed by a click', async () => {
		const names: Ask[] = [];
		const s = await startScenario(config, {
			seed: 1230,
			decks: [deck('Agenda', ['1 Unexpected Potential', '40 Forest']), `${deck('Sideboarded', ['40 Forest'])}[sideboard]\n1 Unexpected Potential\n`],
			reply: (f) => {
				if (!isNameAsk(f)) return undefined;
				names.push(f);
				return ['Grizzly Bears'];
			},
		});
		try {
			await finishMulligan(s);
			// Whoever won the coin toss: seat 0's first main phase is turn 1 or turn 2.
			const ownMain = (): boolean => inOwnMain(s, 0, 1) || inOwnMain(s, 0, 2);
			await passUntil(s, ownMain, 'seat 0 in its first main phase');

			expect(names.length, 'each seat’s hidden agenda asked its name once').toBe(2);
			expect(names[0]!.names as string[], 'Grizzly Bears is among the names it offers').toContain('Grizzly Bears');

			const command = s.zone(0, 'Command');
			expect(command.length, 'one card in seat 0’s command zone').toBe(1);
			const agenda = command[0]!.id;
			expect(seen(s, agenda), 'its owner sees the agenda, face down').toEqual({ name: 'Unexpected Potential', faceDown: true });
			expect(seen(s, agenda, 1), 'the other seat sees it face down, with no name').toEqual({ name: null, faceDown: true });
			const sideboarded = s.zone(1, 'Command');
			expect(sideboarded.length, 'seat 1’s sideboarded conspiracy is in its command zone too').toBe(1);

			expect(s.zone(0, 'Hand').length + idsOf(s.player(0)!, 'Library').length, 'the library and hand hold the 40 Forests and nothing else').toBe(40);

			s.select(0, agenda);
			await waitUntil(() => (s.answerAsks(), !seen(s, agenda).faceDown && ownMain()), 'a click on the agenda reveals it', 30_000, s);
			expect(seen(s, agenda).name).toBe('Unexpected Potential');
			expect(s.zone(0, 'Command').map((c) => c.id), 'it stays in the command zone').toEqual([agenda]);
		} finally {
			await s.stop();
		}
	}, 180_000);
});

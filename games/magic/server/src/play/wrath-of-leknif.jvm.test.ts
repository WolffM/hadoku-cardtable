/**
 * Wrath of Leknif, against real Forge: "Destroy all creatures. They can't be regenerated. Untap up to
 * four lands you control." A Mystery Booster 2 playtest card (F605) Forge listed in the set and had no
 * script for, so a cube holding it was refused ("Forge can't play 1 card", 2026-12-30); the fork's
 * script is Wrath of God's destroy-all followed by the "untap up to N lands you control" of Azusa's
 * Many Journeys.
 *
 * Seat 0, in its own main phase, has three Plains and an Island untapped, a tapped Island and Grizzly
 * Bears; the AI has Hill Giant and a tapped Plains. Seat 0 casts the Wrath off the four untapped lands.
 * Both creatures die, and the untap choice offers seat 0's five tapped lands and nothing of the AI's.
 * Seat 0 picks four of them, the Island that paid left out; four picks fill "up to four", so the choice
 * closes by itself.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/leknif \
 *   pnpm exec vitest run games/magic/server/src/play/wrath-of-leknif.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, forgeFrames, inOwnMain, landPayer, startScenario, waitUntil } from './scenario.js';

const BOARD = [
	'turn=3',
	'activeplayer=human',
	'activephase=MAIN1',
	'humanlife=20',
	'ailife=20',
	'humanhand=Wrath of Leknif',
	'humanbattlefield=Plains;Plains;Plains;Island;Island|Tapped;Grizzly Bears',
	'humangraveyard=',
	`humanlibrary=${Array.from({ length: 10 }, () => 'Plains').join(';')}`,
	'aihand=',
	'aibattlefield=Hill Giant;Plains|Tapped',
	'aigraveyard=',
	`ailibrary=${Array.from({ length: 10 }, () => 'Plains').join(';')}`,
].join('\n');

forgeDescribe('Wrath of Leknif destroys every creature and untaps up to four of its caster’s lands, against real Forge', (config) => {
	it('the Wrath kills both creatures, offers only seat 0’s tapped lands, and untaps the four it picks', async () => {
		const s = await startScenario(config, {
			seed: 605,
			decks: [deck('Plains', ['40 Plains']), deck('Plains', ['40 Plains'])],
			scenario: BOARD,
			skipOpening: true,
			aiOpponent: true,
		});
		try {
			await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 3) && s.zone(0, 'Hand').some((c) => c.name === 'Wrath of Leknif')), 'seat 0 in its main with the Wrath in hand', 60_000, s);
			const lands = s.zone(0, 'Battlefield').filter((c) => c.land);
			const paidIsland = lands.find((c) => c.name === 'Island' && !c.tapped)!;
			const aiPlains = s.zone(0, 'Battlefield', 1).find((c) => c.name === 'Plains')!;

			s.select(0, s.card(0, 'Hand', 'Wrath of Leknif').id);
			const pay = landPayer(s, 0);
			await waitUntil(() => (s.answerAsks(), pay(), /to untap/i.test(s.prompt(0))), 'the Wrath resolves to its untap choice', 60_000, s);

			expect(s.zone(0, 'Graveyard').map((c) => c.name), 'Grizzly Bears died').toContain('Grizzly Bears');
			expect(s.zone(0, 'Graveyard', 1).map((c) => c.name), 'Hill Giant died').toContain('Hill Giant');
			const tapped = s.zone(0, 'Battlefield').filter((c) => c.land && c.tapped).map((c) => c.id);
			expect(tapped, 'all five of seat 0’s lands are tapped').toHaveLength(5);
			// The choice is Forge's `setSelectables`: the cards it may pick, from none up to four.
			const choice = forgeFrames(s, 0).findLast((f) => f.method === 'setSelectables') as { cards?: { id: number }[]; min?: number; max?: number } | undefined;
			expect({ cards: (choice?.cards ?? []).map((c) => c.id).sort(), min: choice?.min, max: choice?.max }, 'the choice offers seat 0’s tapped lands, none of the AI’s, up to four').toEqual({
				cards: [...tapped].sort(),
				min: 0,
				max: 4,
			});

			const picks = tapped.filter((id) => id !== paidIsland.id);
			// A pick re-sends the same prompt (with the pick highlighted): one pick per new prompt frame.
			const prompts = (): number => forgeFrames(s, 0).filter((f) => f.method === 'showPromptMessage').length;
			for (const id of picks) {
				const before = prompts();
				s.select(0, id);
				await waitUntil(() => (s.answerAsks(), prompts() > before), `the pick of land ${id} taken`, 15_000, s);
			}
			await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 3)), 'four picks close the choice and seat 0 holds priority again', 20_000, s);

			const now = new Map(s.zone(0, 'Battlefield').map((c) => [c.id, c.tapped]));
			expect(picks.map((id) => now.get(id)), 'the four picked lands are untapped').toEqual([false, false, false, false]);
			expect(now.get(paidIsland.id), 'the Island left out stays tapped').toBe(true);
			expect(s.zone(0, 'Battlefield', 1).find((c) => c.id === aiPlains.id)?.tapped, 'the AI’s Plains stays tapped').toBe(true);
			expect(s.zone(0, 'Battlefield').filter((c) => c.creature), 'no creature is left').toEqual([]);
		} finally {
			await s.stop();
		}
	}, 180_000);
});

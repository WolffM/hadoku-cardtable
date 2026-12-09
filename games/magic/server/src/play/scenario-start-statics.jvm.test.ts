/**
 * A scenario start puts each seat's board out as written, whatever the other seat's board would replace,
 * against real Forge.
 *
 * Forge's `GameState.applyToGame` turns triggers off for every application of a `.state`, but replacement
 * effects only for a restore, and puts the players' cards out in seat order. So seat 0's Containment Priest
 * ("if a nontoken creature would enter the battlefield and it wasn't cast, exile it instead") is already on
 * the battlefield when seat 1's Grizzly Bears are put there. Each case starts a board with a Priest on one
 * side and the Bears on the other, both ways round, and reads both battlefields on both wires at the first
 * priority: the Bears must be where the board put them.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/scenario-start-statics \
 *   pnpm exec vitest run games/magic/server/src/play/scenario-start-statics.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, inOwnMain, startScenario, waitUntil } from './scenario.js';

const SEATS = [0, 1] as const;
const library = (card: string): string => Array.from({ length: 20 }, () => card).join(';');

/** Seat 0's first main of turn 3, with `priest` holding Containment Priest and the other seat Grizzly Bears. */
const board = (priest: 0 | 1): string => {
	const [own, other] = priest === 0 ? ['human', 'ai'] : ['ai', 'human'];
	return [
		'turn=3',
		'activeplayer=human',
		'activephase=MAIN1',
		'humanlife=20',
		'ailife=20',
		`${own}battlefield=Plains;Containment Priest`,
		`${other}battlefield=Forest;Grizzly Bears`,
		`humanlibrary=${library('Plains')}`,
		`ailibrary=${library('Forest')}`,
	].join('\n');
};

forgeDescribe("a scenario start puts each seat's board out as written, whatever the other seat's board replaces, against real Forge", (config) => {
	for (const priest of [0, 1] as const) {
		const bears = 1 - priest;
		it(`seat ${priest}'s Containment Priest, seat ${bears}'s Grizzly Bears: both stay on the battlefield, on both wires`, async () => {
			const s = await startScenario(config, {
				seed: 5 + priest,
				decks: [deck('Statics A', ['40 Plains']), deck('Statics B', ['40 Forest'])],
				scenario: board(priest),
				skipOpening: true,
			});
			try {
				const names = (seat: number, zone: 'Battlefield' | 'Exile', of: number): string[] => s.zone(seat, zone, of).map((c) => c.name);
				const placed = (seat: number): boolean => names(seat, 'Battlefield', priest).includes('Containment Priest') && [...names(seat, 'Battlefield', bears), ...names(seat, 'Exile', bears)].includes('Grizzly Bears');
				await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 3) && SEATS.every(placed)), "seat 0's first main of turn 3, both boards on both wires", 60_000, s);
				for (const seat of SEATS) {
					expect(names(seat, 'Battlefield', bears), `seat ${seat}: seat ${bears}'s Bears on the battlefield`).toContain('Grizzly Bears');
					expect(names(seat, 'Exile', bears), `seat ${seat}: nothing exiled from seat ${bears}`).toEqual([]);
					expect(names(seat, 'Battlefield', priest), `seat ${seat}: seat ${priest}'s Priest on the battlefield`).toContain('Containment Priest');
				}
			} finally {
				await s.stop();
			}
		}, 180_000);
	}
});

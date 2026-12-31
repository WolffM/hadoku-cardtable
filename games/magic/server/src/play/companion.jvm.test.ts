/**
 * A companion, against real Forge: chosen while the deck is built, never asked at the table.
 *
 * The operator, 2026-12-30: *"companion at game start? that doesnt make sense, it should happen during
 * deck construction."* The deck editor's command zone names the companion and saves it as the `.dck`'s
 * `companion=` line, which the server's gate checks. Forge's `Player.assignCompanion` (Player.java:3245)
 * still asks at the start of every game, offering each legal companion in the sideboard; the bridge
 * (`SeatGui.java`'s `deckCompanion`) answers for the seat with the one the deck names, or none.
 *
 * Seat 0's deck is forty Plains with Jegantha, the Wellspring and Lurrus of the Dream-Den in its
 * sideboard. Both qualify, since the deck has no mana symbols and no permanent costs over two, so Forge
 * offers both: the choice can only come from the deck. Named Lurrus, Lurrus must wait in the command
 * zone and Jegantha must not. Naming none, neither may. In both, no companion question may reach the
 * seat, and the game must go on to the opening hand. Before the fix the seat was asked to choose
 * between the two, which the first assertion catches.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/companion \
 *   pnpm exec vitest run games/magic/server/src/play/companion.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, startScenario, waitUntil } from './scenario.js';

const withCompanions = (named: string | null): string =>
	`[metadata]\nName=Plains and two companions\n${named === null ? '' : `companion=${named}\n`}[main]\n40 Plains\n[sideboard]\n1 Jegantha, the Wellspring\n1 Lurrus of the Dream-Den\n`;

const CASES: { named: string | null; command: string[] }[] = [
	{ named: 'Lurrus of the Dream-Den', command: ['Lurrus of the Dream-Den'] },
	{ named: null, command: [] },
];

const COMPANIONS = ['Jegantha, the Wellspring', 'Lurrus of the Dream-Den'];

forgeDescribe('companion: the deck names its companion, and the seat is never asked, against real Forge', (config) => {
	for (const c of CASES) {
		it(
			c.named === null ? 'a deck that names no companion starts with none' : `a deck that names ${c.named} starts with it, and only it`,
			async () => {
				const asked: string[] = [];
				const s = await startScenario(config, {
					seed: 91,
					decks: [withCompanions(c.named), deck('Forests', ['40 Forest'])],
					reply: (f) => {
						const title = (f.message ?? f.title) as string | undefined;
						if (title === 'Choose a companion') asked.push(f.method as string);
						return undefined;
					},
				});
				try {
					await waitUntil(
						() => {
							s.answerAsks();
							return /keep your hand|play or draw|mulligan/i.test(s.prompt(0) + ' ' + s.prompt(1));
						},
						'the game on to the opening hand',
						60_000,
						s,
					);
					const command = s.zone(0, 'Command').map((card) => card.name);
					console.log(`[companion.jvm] named ${c.named ?? 'none'}; asked ${JSON.stringify(asked)}; command zone ${JSON.stringify(command)}`);
					expect(asked, 'the seat is never asked for a companion').toEqual([]);
					expect(
						command.filter((name) => COMPANIONS.includes(name)),
						'the command zone holds the companion the deck names, and no other',
					).toEqual(c.command);
				} finally {
					await s.stop();
				}
			},
			120_000,
		);
	}
});

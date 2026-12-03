/**
 * Which exiled cards the wire says a permanent holds, against real Forge.
 *
 * A player, 2026-12-03: "Cards that exile other cards and stay on the battlefield but don't care about what
 * they exiled don't need to have the overlay (e.g. Food Chain)". Forge names the card that exiled it on every
 * exiled card (`ExiledWith`), whether or not that card ever reads it again, and the board draws each face-up
 * one as a chip on the permanent named.
 *
 * `scenarios/af744-exile-chips.state`: alice's Food Chain, Lion Sash, Banisher Priest, Portable Hole,
 * Oblivion Ring, Agatha's Soul Cauldron, Mosswort Bridge and Gonti, Lord of Luxury, each with a card exiled
 * with it, the last two face down. On both seats' wires:
 *   - the cards Food Chain (a cost) and Lion Sash (from a graveyard) exiled name no keeper;
 *   - the cards Banisher Priest and Portable Hole hold until they leave, Oblivion Ring's and the Cauldron's
 *     name their keeper;
 *   - a face-down card names its keeper, whatever the keeper reads: Hideaway's and Gonti's.
 * Then Food Chain pays its cost with alice's Grizzly Bears, and the Bears in exile names no keeper either.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/exile-keepers \
 *   pnpm exec vitest run games/magic/server/src/play/exile-keepers.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { afterAll, beforeAll, expect, it } from 'vitest';

import { boolOf, DELTA_TYPE, deltaKey, intOf } from '@hadoku/forge-wire';

import { deck, forgeDescribe, inOwnMain, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';

const SEATS = [0, 1] as const;

forgeDescribe('a permanent holds the exiled cards it reads, and no other, on both seats’ wires, against real Forge', (config) => {
	let s: Scenario;
	const keeper = (name: string): number => s.zone(0, 'Battlefield').find((c) => c.name === name)!.id;
	const exiled = (name: string, owner: number): number => s.zone(0, 'Exile', owner).find((c) => c.name === name)!.id;
	const heldBy = (seat: number, id: number): number | null => intOf(s.state(seat).get(deltaKey(DELTA_TYPE.card, id)), 'ExiledWith');
	const faceDown = (owner: number): number[] => s.zone(0, 'Exile', owner).filter((c) => boolOf(s.state(0).get(deltaKey(DELTA_TYPE.card, c.id)), 'Facedown')).map((c) => c.id);

	beforeAll(async () => {
		s = await startScenario(config, {
			seed: 744,
			decks: [deck('Forests', ['40 Forest']), deck('Plains', ['40 Plains'])],
			scenario: scenarioText('af744-exile-chips'),
			skipOpening: true,
		});
		await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 1) && s.zone(1, 'Exile', 0).length === 3 && s.zone(1, 'Exile', 1).length === 5), 'alice in her main, both exiles on both wires', 60_000, s);
	}, 180_000);

	afterAll(async () => {
		await s?.stop();
	});

	it('Food Chain’s cost and Lion Sash’s graveyard exile: neither card names a keeper', () => {
		for (const seat of SEATS) {
			expect(heldBy(seat, exiled('Hill Giant', 0)), `seat ${seat}: exiled by Food Chain`).toBeNull();
			expect(heldBy(seat, exiled('Llanowar Elves', 0)), `seat ${seat}: exiled by Lion Sash`).toBeNull();
		}
	});

	it('Banisher Priest, Portable Hole, Oblivion Ring and Agatha’s Soul Cauldron: each card names its keeper', () => {
		for (const seat of SEATS) {
			expect(heldBy(seat, exiled('Serra Angel', 1)), `seat ${seat}: Banisher Priest's`).toBe(keeper('Banisher Priest'));
			expect(heldBy(seat, exiled('Ornithopter', 1)), `seat ${seat}: Portable Hole's`).toBe(keeper('Portable Hole'));
			expect(heldBy(seat, exiled('Sol Ring', 1)), `seat ${seat}: Oblivion Ring's`).toBe(keeper('Oblivion Ring'));
			expect(heldBy(seat, exiled('Craw Wurm', 1)), `seat ${seat}: the Cauldron's`).toBe(keeper("Agatha's Soul Cauldron"));
		}
	});

	it('a face-down card names its keeper: Hideaway’s under Mosswort Bridge, and Gonti’s', () => {
		const [hidden] = faceDown(0);
		const [gonti] = faceDown(1);
		expect([hidden, gonti], 'one face-down card in each exile').toEqual([expect.any(Number), expect.any(Number)]);
		for (const seat of SEATS) {
			expect(heldBy(seat, hidden!), `seat ${seat}: Mosswort Bridge's`).toBe(keeper('Mosswort Bridge'));
			expect(heldBy(seat, gonti!), `seat ${seat}: Gonti's`).toBe(keeper('Gonti, Lord of Luxury'));
		}
	});

	it('Food Chain pays its cost mid-game: the creature it exiled names no keeper on either wire', async () => {
		const bears = keeper('Grizzly Bears');
		let picked = false;
		s.select(0, keeper('Food Chain'));
		await waitUntil(
			() => {
				s.answerAsks();
				if (!picked && /exile/i.test(s.prompt(0))) {
					picked = true;
					s.select(0, bears);
				}
				return SEATS.every((seat) => s.zone(seat, 'Exile', 0).some((c) => c.name === 'Grizzly Bears'));
			},
			'the Bears exiled to pay for Food Chain, on both wires',
			45_000,
			s,
		);
		for (const seat of SEATS) expect(heldBy(seat, exiled('Grizzly Bears', 0)), `seat ${seat}: exiled by Food Chain's cost`).toBeNull();
	}, 60_000);
});

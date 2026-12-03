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
 * Then alice pays for her Llanowar Elves with Food Chain, exiling her Grizzly Bears, and the card it exiled
 * names no keeper either.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/exile-keepers \
 *   pnpm exec vitest run games/magic/server/src/play/exile-keepers.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { afterAll, beforeAll, expect, it } from 'vitest';

import { boolOf, DELTA_TYPE, deltaKey, intOf } from '@hadoku/forge-wire';

import type { JvmHostConfig } from '@hadoku/game-server/play/local-jvm';

import { deck, forgeDescribe, inOwnMain, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';

const SEATS = [0, 1] as const;

/** The board of `scenarios/af744-exile-chips.state`, once alice holds priority in her main and both exiles are on both wires. */
async function opened(config: JvmHostConfig, seed: number): Promise<Scenario> {
	const s = await startScenario(config, {
		seed,
		decks: [deck('Forests', ['40 Forest']), deck('Plains', ['40 Plains'])],
		scenario: scenarioText('af744-exile-chips'),
		skipOpening: true,
	});
	await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 1) && s.zone(1, 'Exile', 0).length === 3 && s.zone(1, 'Exile', 1).length === 5), 'alice in her main, both exiles on both wires', 60_000, s);
	return s;
}

const keeperIn = (s: Scenario, name: string): number => s.zone(0, 'Battlefield').find((c) => c.name === name)!.id;
const heldIn = (s: Scenario, seat: number, id: number): number | null => intOf(s.state(seat).get(deltaKey(DELTA_TYPE.card, id)), 'ExiledWith');

forgeDescribe('a permanent holds the exiled cards it reads, and no other, on both seats’ wires, against real Forge', (config) => {
	let s: Scenario;
	const keeper = (name: string): number => keeperIn(s, name);
	const exiled = (name: string, owner: number): number => s.zone(0, 'Exile', owner).find((c) => c.name === name)!.id;
	const heldBy = (seat: number, id: number): number | null => heldIn(s, seat, id);
	const faceDown = (owner: number): number[] => s.zone(0, 'Exile', owner).filter((c) => boolOf(s.state(0).get(deltaKey(DELTA_TYPE.card, c.id)), 'Facedown')).map((c) => c.id);

	beforeAll(async () => {
		s = await opened(config, 744);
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
		const live = await opened(config, 7441);
		try {
			const before = new Set(live.zone(0, 'Exile', 0).map((c) => c.id));
			const added = (seat: number): number[] => live.zone(seat, 'Exile', 0).filter((c) => !before.has(c.id)).map((c) => c.id);
			const deltasFrom = live.sent.length;
			let paying = false;
			let picked = false;
			live.select(0, live.zone(0, 'Hand').find((c) => c.name === 'Llanowar Elves')!.id);
			await waitUntil(
				() => {
					live.answerAsks();
					const said = live.prompt(0);
					if (!paying && /Pay Mana Cost/.test(said)) {
						paying = true;
						live.select(0, keeperIn(live, 'Food Chain'));
					} else if (paying && !picked && said !== '' && !/Pay Mana Cost|^Priority:|^Waiting for/.test(said)) {
						// Food Chain's cost, whatever Forge words it: the one prompt between the payment and priority.
						picked = true;
						live.select(0, keeperIn(live, 'Grizzly Bears'));
					}
					return SEATS.every((seat) => added(seat).length > 0);
				},
				'alice pays for Llanowar Elves with Food Chain, and the creature it exiled is in exile on both wires',
				45_000,
				live,
			);
			for (const seat of SEATS) {
				expect(
					live.sent.slice(deltasFrom).some((x) => x.seat === seat && x.envelope.frame.method === 'applyDelta'),
					`seat ${seat}: the exile reached its wire as a delta`,
				).toBe(true);
				for (const id of added(seat)) expect(heldIn(live, seat, id), `seat ${seat}: card ${id}, exiled by Food Chain's cost`).toBeNull();
			}
		} finally {
			await live.stop();
		}
	}, 180_000);
});

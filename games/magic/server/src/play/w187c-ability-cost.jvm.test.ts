/**
 * What each permanent's activated abilities cost now, on the wire, against real Forge.
 *
 * The operator, 2026-12-17: "for artifacts with conditional costs, it should show the updated cost on
 * the card (similar to how updated mana costs are shown on cards in hand) eg: Tamiyo's logbook." The
 * view carries a card's printed mana cost and nothing about an ability's; the bridge's `abilityCosts`
 * names every battlefield permanent with an activated ability Forge would charge differently now,
 * with each such ability's cost, its printed cost and the cards that changed it.
 *
 * Seat 0 controls Tamiyo's Logbook ({5}{U}, {T}: Draw a card; {1} less for each other artifact it
 * controls) and two Ornithopters. Seat 1 controls a Logbook of its own beside Heartstone (activated
 * abilities of creatures cost {1} less), Azorius Guildmage ({2}{W} and {2}{U}) and Grizzly Bears.
 * Both seats must be told seat 0's Logbook costs {3}{U}, seat 1's {4}{U} (Heartstone is its one other
 * artifact), and the Guildmage's two abilities {1}{W} and {1}{U} by Heartstone; no Ornithopter, Bears,
 * Heartstone or land is named.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/w187c \
 *   pnpm exec vitest run games/magic/server/src/play/w187c-ability-cost.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { deck, finishMulligan, forgeDescribe, inOwnMain, startScenario, waitUntil, type Scenario } from './scenario.js';

const DECKS: [string, string] = [deck('Islands', ['40 Island']), deck('Plains', ['40 Plains'])];

const STATE = [
	'turn=1',
	'activeplayer=human',
	'activephase=MAIN1',
	'humanlife=20',
	'ailife=20',
	'humanhand=',
	"humanbattlefield=Tamiyo's Logbook;Ornithopter;Ornithopter;Island;Island;Island;Island",
	'humanlibrary=Island;Island;Island;Island;Island;Island',
	'humangraveyard=',
	'aihand=',
	"aibattlefield=Tamiyo's Logbook;Heartstone;Azorius Guildmage;Grizzly Bears;Plains;Plains",
	'ailibrary=Plains;Plains;Plains;Plains;Plains;Plains',
	'aigraveyard=',
].join('\n');

interface AbilityCost {
	cost: string;
	printed: string;
	by: string[];
}

/** A `ManaCost.serialize`d cost as its parts read, the generic amount then each shard by Forge's name: `3 BLUE`. */
const read = (serialized: string): string => serialized.split('\u0006').filter((p) => p !== '').join(' ');

/** The latest `abilityCosts` snapshot `seat` was sent, by card id, or null when none has been. */
function latestAbilityCosts(s: Scenario, seat: number): Map<number, AbilityCost[]> | null {
	const snapshots = s.sent
		.filter((x) => x.seat === seat && x.envelope.frame.kind === 'notify')
		.map((x) => (x.envelope.frame as unknown as { payload?: { abilityCosts?: { card: number; costs: AbilityCost[] }[] } }).payload?.abilityCosts)
		.filter((p): p is { card: number; costs: AbilityCost[] }[] => Array.isArray(p));
	const last = snapshots.at(-1);
	return last === undefined ? null : new Map(last.map((row) => [row.card, row.costs]));
}

forgeDescribe('w187c ability-cost: the frame names what each permanent’s activated abilities cost now, against real Forge', (config) => {
	it(
		'Tamiyo’s Logbook costs {3}{U} with two other artifacts and {4}{U} with one, a Guildmage’s two abilities are each named under Heartstone, on both sides; nothing unchanged is named',
		async () => {
			const s = await startScenario(config, { seed: 87, decks: DECKS, scenario: STATE });
			try {
				await finishMulligan(s);
				await waitUntil(() => {
					s.answerAsks();
					return inOwnMain(s, 0, 1) && s.zone(1, 'Battlefield').some((c) => c.name === 'Azorius Guildmage');
				}, 'seat 0 to hold priority in its own main with the scenario applied', 30_000, s);
				const logbook = s.card(0, 'Battlefield', "Tamiyo's Logbook");
				const theirs = s.card(1, 'Battlefield', "Tamiyo's Logbook");
				const guildmage = s.card(1, 'Battlefield', 'Azorius Guildmage');
				const unchanged = [
					...s.zone(0, 'Battlefield').filter((c) => c.name === 'Ornithopter' || c.name === 'Island'),
					...s.zone(1, 'Battlefield').filter((c) => c.name === 'Heartstone' || c.name === 'Grizzly Bears' || c.name === 'Plains'),
				];
				await waitUntil(() => {
					s.answerAsks();
					return [0, 1].every((seat) => latestAbilityCosts(s, seat)?.has(logbook.id) === true);
				}, 'both seats to be sent an abilityCosts snapshot naming seat 0’s Logbook', 10_000, s).catch(() => undefined);
				for (const seat of [0, 1]) {
					const costs = latestAbilityCosts(s, seat);
					console.log(`[w187c-ability-cost.jvm] seat ${seat}: abilityCosts ${JSON.stringify([...(costs ?? [])])}; logbook #${logbook.id}, theirs #${theirs.id}, guildmage #${guildmage.id}`);
					expect(costs, `seat ${seat} was sent an abilityCosts snapshot`).not.toBeNull();
					const told = (id: number) => (costs!.get(id) ?? []).map((c) => ({ cost: read(c.cost), printed: read(c.printed), by: c.by }));
					expect(told(logbook.id), `seat ${seat}: Tamiyo's Logbook with two other artifacts costs {3}{U}, printed {5}{U}`).toEqual([
						{ cost: '3 BLUE', printed: '5 BLUE', by: ["Tamiyo's Logbook"] },
					]);
					expect(told(theirs.id), `seat ${seat}: seat 1's Logbook with one other artifact costs {4}{U}`).toEqual([{ cost: '4 BLUE', printed: '5 BLUE', by: ["Tamiyo's Logbook"] }]);
					expect(told(guildmage.id), `seat ${seat}: both of the Guildmage's abilities cost {1} less under Heartstone`).toEqual([
						{ cost: '1 WHITE', printed: '2 WHITE', by: ['Heartstone'] },
						{ cost: '1 BLUE', printed: '2 BLUE', by: ['Heartstone'] },
					]);
					expect(unchanged.filter((c) => costs!.has(c.id)).map((c) => c.name), `seat ${seat}: a permanent whose abilities cost what is printed is not named`).toEqual([]);
				}
			} finally {
				await s.stop();
			}
		},
		120_000,
	);
});

/**
 * The table's commander (a room ruleset's `game.sharedCommander`), against a real Forge.
 *
 * A room that names one starts its match as `http/routes.ts`'s `gameRulesOf` says: `command: 'commander'`,
 * `sharedCommander` the card, and the room's own life sent by name, since Forge's Commander adds 20.
 * `PlayBridge.shareCommander` puts the card in each parsed deck's command zone. The card here is
 * Smokestack, which no deck could lead (an artifact, not legendary), and which Forge's deck reader
 * would move out of a `[Commander]` section into the main deck: the reason it travels by name.
 *
 * And the two rules the room asks Commander for, played: a commander that is destroyed may go back to
 * its command zone (CR 903.9a, a state-based action Forge asks its owner about,
 * `GameAction.stateBasedAction_Commander`, which reads the graveyard and exile alike), and it costs {2}
 * more for each time it was cast from there.
 *
 * And the cards that ask whether you control a commander (Fierce Guardianship, Deflecting Swat: Forge's
 * `IsPresent$ Card.IsCommander+YouCtrl`) count the table's commander once it is on the battlefield: a
 * cube that names Smokestack plays them free while its Smokestack is out (operator, 2026-12-22).
 *
 * SKIPS without a Forge build, like every `*.jvm.test.ts`. A skip is not a pass. To run it:
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/shared-commander.jvm.test.ts \
 *     --pool=forks --maxWorkers=1
 */

import { expect, it } from 'vitest';

import { jvmHostConfig } from '@hadoku/game-server/play/local-jvm';
import { idsOf, intMapOf } from '@hadoku/forge-wire';
import { BRIDGE_SOURCE } from '../root.js';
import { deck, finishMulligan, forgeDescribe, inOwnMain, landPayer, passUntil, startScenario, waitUntil, type Scenario } from './scenario.js';

const available = jvmHostConfig(BRIDGE_SOURCE);

const SMOKESTACK = 'Smokestack';
/** What a room with the rule sends beside its decks, which have no command zone of their own. */
const SHARED = { command: 'commander', sharedCommander: SMOKESTACK } as const;

/** The cube's two cards that are free while their caster controls a commander. */
const FREE = ['Fierce Guardianship', 'Deflecting Swat'];

const lands = (s: Scenario): { tapped: boolean }[] => s.zone(0, 'Battlefield').filter((c) => c.land);

/** Pass to seat 0's next own first main phase after turn `after`, and play a Plains there when it holds one. Returns the turn. */
async function nextLand(s: Scenario, after: number): Promise<number> {
	await passUntil(s, () => (s.turn(0)?.n ?? 0) > after && inOwnMain(s, 0, s.turn(0)!.n), `seat 0's own main phase after turn ${after}`, 90_000);
	const n = s.turn(0)!.n;
	const plains = s.zone(0, 'Hand').find((c) => c.name === 'Plains');
	if (plains === undefined) return n;
	const before = lands(s).length;
	s.select(0, plains.id);
	await waitUntil(() => {
		s.answerAsks();
		return lands(s).length === before + 1 && inOwnMain(s, 0, n);
	}, `a Plains played on turn ${n}`, 20_000, s);
	return n;
}

/** Cast seat 0's Smokestack from its command zone, paying with its lands, and wait for it on the battlefield. */
async function castFromCommand(s: Scenario, n: number): Promise<void> {
	s.select(0, s.card(0, 'Command', SMOKESTACK).id);
	const pay = landPayer(s, 0);
	await waitUntil(() => {
		s.answerAsks();
		pay();
		return s.zone(0, 'Battlefield').some((c) => c.name === SMOKESTACK) && inOwnMain(s, 0, n);
	}, `${SMOKESTACK} to resolve from the command zone on turn ${n}`, 30_000, s);
}

forgeDescribe("the table's commander, against real Forge", (config) => {
	it('deals Smokestack into both command zones, at the life the room sends, with every deck card still in the deck', async () => {
		const s = await startScenario(config, { seed: 20261217, decks: [deck('One', ['40 Plains']), deck('Two', ['40 Island'])], ...SHARED, startingLife: 20 });
		try {
			await waitUntil(() => [0, 1].every((seat) => s.life(0, seat) !== null && s.zone(0, 'Command', seat).length > 0), "both players' life and command zones", 60_000, s);
			expect([0, 1].map((seat) => s.life(0, seat))).toEqual([20, 20]);
			expect([0, 1].map((seat) => s.zone(0, 'Command', seat).map((c) => c.name))).toEqual([[SMOKESTACK], [SMOKESTACK]]);
			await finishMulligan(s);
			// Forty in the deck beside the commander: seven in hand, thirty-three to draw (the first draw may have happened).
			expect(s.zone(0, 'Hand').length + idsOf(s.player(0)!, 'Library').length).toBe(40);
		} finally {
			await s.stop();
		}
	}, 240_000);

	it('a destroyed Smokestack may go back to its command zone, and costs {2} more to cast from there again', async () => {
		const s = await startScenario(config, {
			seed: 20261218,
			decks: [deck('Stax', ['28 Plains', '12 Disenchant']), deck('Other', ['40 Plains'])],
			...SHARED,
		});
		try {
			await finishMulligan(s);
			// Six lands: {4} for Smokestack and {1}{W} for the Disenchant that destroys it, in one turn.
			let n = 0;
			do n = await nextLand(s, n);
			while (lands(s).length < 6 || !s.zone(0, 'Hand').some((c) => c.name === 'Disenchant'));

			const smokestack = s.card(0, 'Command', SMOKESTACK).id;
			await castFromCommand(s, n);
			expect(lands(s).filter((c) => c.tapped)).toHaveLength(4);
			expect(intMapOf(s.player(0), 'CommanderCast').get(smokestack)).toBe(1);

			s.select(0, s.card(0, 'Hand', 'Disenchant').id);
			const pay = landPayer(s, 0);
			let targeted = false;
			let asked = false;
			await waitUntil(() => {
				s.answerAsks();
				if (!targeted && /target/i.test(s.prompt(0))) {
					targeted = true;
					s.select(0, smokestack);
				}
				pay();
				// Forge's own question, on the seat's bar as Yes and No (the bar first, then the words): Yes puts it back.
				if (!asked && /its owner may put it into the command zone/.test(s.prompt(0)) && s.buttons(0)?.label1 === 'Yes' && s.buttons(0)?.enable1 === true) {
					asked = true;
					s.ok(0);
				}
				return s.zone(0, 'Command').some((c) => c.name === SMOKESTACK);
			}, `the destroyed ${SMOKESTACK} back in its command zone`, 30_000, s);
			expect(asked).toBe(true);
			expect(s.zone(0, 'Graveyard').map((c) => c.name)).toEqual(['Disenchant']);

			// The next turn, every land untapped: the second cast from the command zone is {4} and {2}.
			n = await nextLand(s, n);
			expect(lands(s).filter((c) => c.tapped)).toHaveLength(0);
			await castFromCommand(s, n);
			expect(lands(s).filter((c) => c.tapped)).toHaveLength(6);
			expect(intMapOf(s.player(0), 'CommanderCast').get(smokestack)).toBe(2);
		} finally {
			await s.stop();
		}
	}, 420_000);

	it("with Smokestack out, Fierce Guardianship and Deflecting Swat are cast free: it is a commander its controller controls", async () => {
		// The offer each free card opened, as Forge made it.
		const offers: { card: string; abilities: { label?: string; cost?: string }[] }[] = [];
		// The free card just selected: the offer it opens is answered with the ability that costs nothing.
		let casting: string | undefined;
		const s = await startScenario(config, {
			seed: 20261222,
			decks: [deck('Free', ['22 Plains', '6 Disenchant', '6 Fierce Guardianship', '6 Deflecting Swat']), deck('Other', ['40 Plains'])],
			...SHARED,
			reply: (f) => {
				// The spell a free card targets: Forge asks it as a choice it may cancel, which the plain answer would.
				if (f.method === 'getChoices' && casting !== undefined) {
					const first = (f.choices as { key: string }[])[0];
					return first === undefined ? [] : [first.key];
				}
				if (f.method !== 'getAbilityToPlay') return undefined;
				const abilities = f.abilities as { label?: string; cost?: string }[];
				if (casting === undefined) return undefined;
				offers.push({ card: casting, abilities });
				return abilities.find((a) => a.cost === '{0}') ?? null;
			},
		});
		try {
			await finishMulligan(s);
			// Six Plains: {4} for Smokestack and {1}{W} for the Disenchant; no Island, so neither blue card is payable but free.
			let n = 0;
			do n = await nextLand(s, n);
			while (lands(s).length < 6 || !['Disenchant', ...FREE].every((name) => s.zone(0, 'Hand').some((c) => c.name === name)));

			await castFromCommand(s, n);
			expect(s.match.session.setFullControl(0, true)).toEqual({ ok: true });

			// Disenchant at the Smokestack, held on the stack with seat 0's priority.
			s.select(0, s.card(0, 'Hand', 'Disenchant').id);
			const smokestack = s.card(0, 'Battlefield', SMOKESTACK).id;
			const pay = landPayer(s, 0);
			let targeted = false;
			await waitUntil(() => {
				s.answerAsks();
				if (!targeted && /target/i.test(s.prompt(0))) {
					targeted = true;
					s.select(0, smokestack);
				}
				pay();
				return /Stack: 1 to Resolve/.test(s.prompt(0)) && s.buttons(0)?.enable1 === true;
			}, 'Disenchant on the stack with seat 0 holding priority', 30_000, s);
			expect(lands(s).filter((c) => c.tapped)).toHaveLength(6);

			// Each free spell at the spell below it; neither taps a land.
			for (const [i, name] of FREE.entries()) {
				casting = name;
				s.select(0, s.card(0, 'Hand', name).id);
				await waitUntil(() => {
					s.answerAsks();
					return new RegExp(`Stack: ${i + 2} to Resolve`).test(s.prompt(0)) && s.buttons(0)?.enable1 === true;
				}, `${name} on the stack (${i + 2} to resolve)`, 30_000, s);
			}
			console.log(`[shared-commander.jvm] offers: ${JSON.stringify(offers)}`);
			expect(offers.map((o) => o.card)).toEqual(FREE);
			// Forge offers only the ability it can pay for: the free one, there being no blue mana.
			expect(offers.map((o) => o.abilities.map((a) => a.cost))).toEqual([['{0}'], ['{0}']]);
			expect(lands(s).filter((c) => c.tapped)).toHaveLength(6);

			// Pass until the stack is empty, keeping the Guardianship's target when the Swat asks (No):
			// Guardianship counters the Disenchant, and the Smokestack stays.
			let kept = false;
			await waitUntil(() => {
				s.answerAsks();
				if (!kept && /change targets/.test(s.prompt(0)) && s.buttons(0)?.label2 === 'No' && s.buttons(0)?.enable2 === true) {
					kept = true;
					s.cancel(0);
				} else if (/to Resolve/.test(s.prompt(0)) && s.buttons(0)?.enable1 === true) s.ok(0);
				return s.zone(0, 'Graveyard').length === 3;
			}, 'all three spells in the graveyard', 60_000, () => `prompt ${JSON.stringify(s.prompt(0))}, buttons ${JSON.stringify(s.buttons(0))}, graveyard ${JSON.stringify(s.zone(0, 'Graveyard').map((c) => c.name))}, hand ${JSON.stringify(s.zone(0, 'Hand').map((c) => c.name))}, battlefield ${JSON.stringify(s.zone(0, 'Battlefield').filter((c) => !c.land).map((c) => c.name))}, asks ${JSON.stringify(s.asks.slice(-4)).slice(0, 1500)}`);
			expect(s.zone(0, 'Graveyard').map((c) => c.name).sort()).toEqual(['Deflecting Swat', 'Disenchant', 'Fierce Guardianship']);
			expect(kept).toBe(true);
			expect(s.zone(0, 'Battlefield').some((c) => c.name === SMOKESTACK)).toBe(true);
		} finally {
			await s.stop();
		}
	}, 420_000);
}, { jvm: available });

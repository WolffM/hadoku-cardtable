/**
 * A ward the caster cannot pay, against real Forge.
 *
 * Alice casts Lightning Bolt at Aboleth Spawn (Ward {2}) with her one Mountain spent, so nothing can pay
 * the ward. Forge opens its payment input anyway (`InputPayMana`, Auto dead), the server cancels it for her
 * (`match/autopilot.ts`'s `maybeCancelUnpayable`: never a question she chose to answer) and the Bolt is
 * countered. The log shows "B triggered Aboleth Spawn", then "Send countered spell to Graveyard", then the
 * ward's reminder text: without this, no line says she could not pay, which is the one fact that explains the
 * next. Each seat is told `A cannot pay {2} for Aboleth Spawn.`, and no refusal is shown — she tried nothing.
 *
 * With two Mountains still untapped, the ward's {2} is hers to pay: Forge's question reaches her, nothing
 * is said for her, and paid, the Bolt resolves.
 */

import { expect, it } from 'vitest';

import { deck, finishMulligan, forgeDescribe, inOwnMain, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';

/** The lines a seat was told (`message` frames), since `from`. */
function told(s: Scenario, seat: number, from: number): string[] {
	return s.sent
		.slice(from)
		.filter((x) => x.seat === seat && x.envelope.frame.kind === 'notify' && x.envelope.frame.method === 'message')
		.map((x) => (x.envelope.frame as { message: string }).message);
}

function refusals(s: Scenario, seat: number, from: number): number {
	return s.sent.slice(from).filter((x) => x.seat === seat && x.envelope.frame.kind === 'notify' && x.envelope.frame.method === 'flashIncorrectAction').length;
}

/** Seat 0 casts its Lightning Bolt at the Spawn: the card pressed, the Spawn chosen as the target, OK and Auto pressed as they light, until `done`. */
async function boltTheSpawn(s: Scenario, done: () => boolean, label: string): Promise<{ from: number; boltId: number; spawnId: number }> {
	const bolt = s.zone(0, 'Hand').find((c) => c.name === 'Lightning Bolt');
	const spawn = s.zone(1, 'Battlefield').find((c) => c.name === 'Aboleth Spawn');
	if (bolt === undefined || spawn === undefined) throw new Error('the scenario did not deal the Bolt and the Spawn');
	const from = s.sent.length;
	let targeted = false;
	s.select(0, bolt.id);
	await waitUntil(
		() => {
			s.answerAsks();
			if (!targeted && /Select any target/.test(s.prompt(0))) {
				targeted = true;
				s.command({ t: 'act', seat: 0, frame: { kind: 'act', method: 'selectCard', card: { kind: 'card', id: spawn.id }, otherCardViewsToSelect: [], triggerEvent: null } });
			}
			const b = s.buttons(0);
			if (b?.enable1 === true && (b.label1 === 'OK' || b.label1 === 'Auto')) s.ok(0);
			return done();
		},
		label,
		90_000,
		s,
	);
	return { from, boltId: bolt.id, spawnId: spawn.id };
}

forgeDescribe('a ward the caster cannot pay, against real Forge', (config) => {
	it('Bolt at Aboleth Spawn with nothing left: each seat is told she cannot pay {2} for it, and the Bolt is countered with no refusal', async () => {
		const s = await startScenario(config, { seed: 3091, decks: [deck('Bolt', ['40 Forest']), deck('Spawn', ['40 Forest'])], scenario: scenarioText('ward-unpaid') });
		try {
			await finishMulligan(s);
			await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, "alice's main phase with the scripted board", 60_000, s);
			const bolt = s.card(0, 'Hand', 'Lightning Bolt');
			const spawn = s.card(1, 'Battlefield', 'Aboleth Spawn');
			const { from } = await boltTheSpawn(s, () => s.zone(0, 'Graveyard').some((c) => c.id === bolt.id), 'the Bolt countered, in the graveyard');
			const spawnId = spawn.id;
			expect(s.zone(1, 'Battlefield').some((c) => c.id === spawnId), 'the Spawn untouched: the Bolt never resolved').toBe(true);
			const line = 'A cannot pay {2} for Aboleth Spawn.';
			expect(told(s, 0, from)).toContain(line);
			expect(told(s, 1, from), 'the other seat reads the same line: a ward is public').toContain(line);
			expect(told(s, 0, from).filter((m) => m === line)).toHaveLength(1);
			// Said where it reads as the cause: after the ward's trigger, before the countered spell goes to the graveyard.
			const lines = told(s, 0, from);
			const at = (re: RegExp) => lines.findIndex((m) => re.test(m));
			expect(at(/triggered Aboleth Spawn/), lines.join('\n')).toBeGreaterThanOrEqual(0);
			expect(at(/triggered Aboleth Spawn/), lines.join('\n')).toBeLessThan(lines.indexOf(line));
			expect(lines.indexOf(line), lines.join('\n')).toBeLessThan(at(/countered spell/));
			expect(refusals(s, 0, from), 'she tried nothing, so nothing of hers was turned away').toBe(0);
			expect(s.sent.slice(from).filter((x) => x.seat === 0 && x.envelope.frame.kind === 'notify' && x.envelope.frame.method === 'showPromptMessage' && /Pay Mana Cost: \{2\}/.test((x.envelope.frame as { message: string }).message)), 'the question she could not answer never reached her').toEqual([]);
		} finally {
			await s.stop();
		}
	}, 240_000);

	it('Bolt at Aboleth Spawn with two Mountains left: Forge’s question for {2} reaches her, nothing is said, and paid the Bolt resolves', async () => {
		const s = await startScenario(config, { seed: 3092, decks: [deck('Bolt', ['40 Forest']), deck('Spawn', ['40 Forest'])], scenario: scenarioText('ward-payable') });
		try {
			await finishMulligan(s);
			await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, "alice's main phase with the scripted board", 60_000, s);
			const spawn = s.card(1, 'Battlefield', 'Aboleth Spawn');
			const { from } = await boltTheSpawn(s, () => !s.zone(1, 'Battlefield').some((c) => c.id === spawn.id), 'the Spawn dead to the Bolt that resolved');
			const asked = s.sent.slice(from).filter((x) => x.seat === 0 && x.envelope.frame.kind === 'notify' && x.envelope.frame.method === 'showPromptMessage' && /Pay Mana Cost: \{2\}/.test((x.envelope.frame as { message: string }).message));
			expect(asked.length, 'Forge’s own question for the ward was forwarded to her').toBeGreaterThan(0);
			expect(told(s, 0, from).filter((m) => /cannot pay/.test(m))).toEqual([]);
			expect(refusals(s, 0, from)).toBe(0);
		} finally {
			await s.stop();
		}
	}, 240_000);
});

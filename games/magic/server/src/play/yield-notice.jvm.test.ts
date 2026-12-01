/**
 * The operator, 2026-11-29, after a tournament where Auto Yield passed five block windows with no
 * blocks: *auto-yield never passes declare blockers* — neither a yield already on for the turn nor
 * Auto Yield pressed while the block window is open. Every other notice the yield answers is still
 * answered (2026-11-17's *"clicking auto-yield should pass through the active decision"*).
 *
 * Against a REAL Forge match: seat 0 attacks with Memnite into seat 1's untapped Memnite
 * (`w46-c-blocker-idle.state`), so Forge's own `InputBlock` opens for seat 1 — OK live (no blocks),
 * Cancel dead, the shape of a notice. With seat 1's Auto Yield on, that window stays seat 1's: its
 * live bar reaches seat 1's wire, nothing is pressed for it, and seat 1 blocks — the Memnites trade
 * and seat 1 takes no damage.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/yield-notice.jvm.test.ts \
 *     --pool=forks --poolOptions.forks.singleFork=true
 */

import { describe, expect, it } from 'vitest';

import { deltaKey, DELTA_TYPE } from '@hadoku/forge-wire';

import { available, deck, finishMulligan, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';

const title = available.ok
	? 'Auto Yield never passes the Declare Blockers window, against real Forge'
	: `Auto Yield never passes the Declare Blockers window, against real Forge — SKIPPED: ${available.reason}`;

const DECKS: [string, string] = [deck('YN A', ['40 Mountain']), deck('YN B', ['40 Mountain'])];
const ATTACKER = 0;
const DEFENDER = 1;
const BLOCKS = /^Select creatures to block|declare blockers/i;

function lifeOf(s: Scenario, seat: number): number {
	const player = s.state(seat).get(deltaKey(DELTA_TYPE.player, s.match.seats[seat]?.playerId ?? -1));
	return ((player?.Life as { v?: number } | undefined)?.v) ?? -1;
}

async function creatureOf(s: Scenario, seat: number): Promise<number> {
	await waitUntil(
		() => {
			s.answerAsks();
			return s.zone(seat, 'Battlefield').some((c) => c.creature);
		},
		`seat ${seat}'s scripted creature`,
		20_000,
		s,
	);
	const card = s.zone(seat, 'Battlefield').find((c) => c.creature);
	if (card === undefined) throw new Error(`no creature on seat ${seat}'s battlefield`);
	return card.id;
}

/** Seat 1's block window is open on its own wire: the last prompt it was sent is the block's, and the last bar has OK live. */
const blockWindowOpen = (s: Scenario) => BLOCKS.test(s.prompt(DEFENDER)) && s.buttons(DEFENDER)?.enable1 === true;

const notices = (s: Scenario) => s.logs.filter((l) => l.evt === 'auto-passed' && l.seat === DEFENDER && l.phase === 'notice');

/**
 * Seat 0 attacks with its Memnite: its own priority stops pressed, `InputAttack` answered, until seat 1's
 * block window is open, or was answered for seat 1 (which the caller's own expectations then name).
 */
async function attack(s: Scenario, creature: number): Promise<void> {
	let declared = false;
	let confirmed = false;
	await waitUntil(
		() => {
			s.answerAsks();
			if (blockWindowOpen(s) || notices(s).length > 0) return true;
			const msg = s.prompt(ATTACKER);
			const b = s.buttons(ATTACKER);
			if (/^Select creatures to attack/.test(msg) && b?.enable1 === true) {
				if (!declared) {
					declared = true;
					s.select(ATTACKER, creature);
				} else if (!confirmed && b.label2 === 'Call Back') {
					confirmed = true;
					s.ok(ATTACKER);
				}
				return false;
			}
			if (/^Priority:/.test(msg) && b?.enable1 === true) s.ok(ATTACKER);
			return false;
		},
		'the block window to open for seat 1',
		60_000,
		s,
	);
}

/** Seat 1 blocks with `blocker` and presses OK itself; both Memnites die, and seat 1's life is untouched. */
async function blockAndTrade(s: Scenario, blocker: number, life: number): Promise<void> {
	s.select(DEFENDER, blocker);
	await waitUntil(
		() => {
			const view = [...s.state(DEFENDER).values()].find((o) => o._type === DELTA_TYPE.card && o._id === blocker);
			return (view?.Blocking as { v?: boolean } | undefined)?.v === true;
		},
		'seat 1’s Memnite to be declared blocking',
		10_000,
		s,
	);
	s.ok(DEFENDER);
	await waitUntil(
		() => {
			s.answerAsks();
			for (const seat of [ATTACKER, DEFENDER]) if (/^Priority:/.test(s.prompt(seat)) && s.buttons(seat)?.enable1 === true) s.ok(seat);
			return [ATTACKER, DEFENDER].every((seat) => !s.zone(seat, 'Battlefield').some((c) => c.creature));
		},
		'the blocked Memnites to trade',
		30_000,
		s,
	);
	expect(lifeOf(s, DEFENDER), 'the block stopped the damage').toBe(life);
}

/** Whatever Forge and the server send right behind a decision has arrived. */
const settle = () => new Promise((r) => setTimeout(r, 600));

describe.skipIf(!available.ok)(title, () => {
	it(
		'pressed while the block window is open: the window stays open, and the seat blocks',
		async () => {
			if (!available.ok) return;
			const s = await startScenario(available.config, { seed: 4611, decks: DECKS, scenario: scenarioText('w46-c-blocker-idle') });
			try {
				await finishMulligan(s);
				const attacker = await creatureOf(s, ATTACKER);
				const blocker = await creatureOf(s, DEFENDER);
				const life = lifeOf(s, DEFENDER);
				await attack(s, attacker);
				expect(s.buttons(DEFENDER)?.enable2, 'the block window is a notice: Cancel dead').toBe(false);

				expect(s.match.session.setAutoYield(DEFENDER, true)).toEqual({ ok: true });
				await settle();
				expect(notices(s), 'nothing pressed for the block window').toEqual([]);
				expect(blockWindowOpen(s), `the block window is still open: ${JSON.stringify(s.prompt(DEFENDER))}`).toBe(true);
				await blockAndTrade(s, blocker, life);
				expect(notices(s)).toEqual([]);
			} finally {
				await s.stop();
			}
		},
		180_000,
	);

	it(
		'on before the attack: the block window reaches the seat with its OK live, and the seat blocks',
		async () => {
			if (!available.ok) return;
			const s = await startScenario(available.config, { seed: 4612, decks: DECKS, scenario: scenarioText('w46-c-blocker-idle') });
			try {
				await finishMulligan(s);
				const attacker = await creatureOf(s, ATTACKER);
				const blocker = await creatureOf(s, DEFENDER);
				const life = lifeOf(s, DEFENDER);
				expect(s.match.session.setAutoYield(DEFENDER, true)).toEqual({ ok: true });
				await attack(s, attacker);
				await settle();
				expect(notices(s), 'the block window was not passed as a notice').toEqual([]);
				expect(blockWindowOpen(s), `the block window is still open: ${JSON.stringify(s.prompt(DEFENDER))}`).toBe(true);
				await blockAndTrade(s, blocker, life);
				expect(notices(s)).toEqual([]);
			} finally {
				await s.stop();
			}
		},
		180_000,
	);
});

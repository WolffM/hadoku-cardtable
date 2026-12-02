/**
 * What a seat set for itself comes back with its game, against real Forge, whichever way the game
 * is started again: a server restart (`Scenario.restart`: the next server adopts the match by
 * replaying its stream), a parked game picked up again (`registry.create(spec, from)` with what its
 * parked record holds, as `http/parked.ts` resumes one) and a Restart turn (`Scenario.restore`).
 * Seat 0 turns on full control and auto-yield and sets a phase stop at its own turn-1 main phase.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=~/.cache/… \
 *   pnpm exec vitest run games/magic/server/src/play/carry.jvm.test.ts \
 *     --pool=forks --poolOptions.forks.singleFork=true
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { StopPhase } from '@hadoku/shared';

import { jvmHostFactory } from '@hadoku/game-server/play/host';
import { liveJvmCount } from '@hadoku/game-server/play/local-jvm';
import type { BridgeCommand, BridgeLine } from './bridge-protocol.js';
import { createMatchRegistry, type Match } from './match.js';
import { openParkedStore, type ParkedStoreDeps } from './parked.js';
import { available, deck, inOwnMain, passUntil, startScenario, waitUntil, type Scenario } from './scenario.js';

const title = available.ok
	? "a seat's own settings come back with its game, against real Forge"
	: `a seat's own settings come back with its game, against real Forge — SKIPPED: ${available.reason}`;

const DECKS: [string, string] = [deck('Carry A', ['40 Forest']), deck('Carry B', ['40 Mountain'])];
const TRIGGER = { key: 'carry-trigger', name: 'Carry Trigger', decision: 'ACCEPT' as const };

/** Turn 1's first main for whichever seat goes first, its turn-start snapshot taken. */
async function toTurnOne(s: Scenario): Promise<void> {
	await passUntil(s, () => (inOwnMain(s, 0, 1) || inOwnMain(s, 1, 1)) && s.match.latestSnapshot !== null, 'turn 1, its first main', 120_000);
}

/** Seat 0's settings: full control, auto-yield and a stop at `stop`. */
function settle(match: Match, stop: StopPhase): void {
	expect(match.session.setFullControl(0, true)).toEqual({ ok: true });
	expect(match.session.setAutoYield(0, true)).toEqual({ ok: true });
	expect(match.session.setPhaseStop(0, stop)).toEqual({ ok: true });
}

/** What seat 0 has set, as the server reads it. */
function settings(match: Match): { fullControl: boolean; autoYield: boolean; phaseStop: StopPhase | null } {
	return { fullControl: match.session.fullControl(0), autoYield: match.seats[0]?.autoYield?.on === true, phaseStop: match.session.phaseStop(0) };
}

describe.skipIf(!available.ok)(title, () => {
	it(
		'a server restart: the adopted match has full control, auto-yield, the stop and the remembered trigger answer',
		async () => {
			if (!available.ok) return;
			const s = await startScenario(available.config, { seed: 4401, decks: DECKS });
			try {
				await toTurnOne(s);
				// The upkeep is behind this turn: a stop there is for turn 2, and the replay goes through turn 1's.
				settle(s.match, 'UPKEEP');
				s.match.seats[0]!.triggerDecisions.set(TRIGGER.key, TRIGGER);
				const epoch = s.match.epoch;
				const adopted = await s.restart();
				console.log(`[carry] restart: ${JSON.stringify({ settings: settings(adopted), triggers: adopted.session.triggerDecisions(0) })}`);
				expect(adopted.epoch, 'the same game, adopted').toBe(epoch);
				expect(settings(adopted)).toEqual({ fullControl: true, autoYield: true, phaseStop: 'UPKEEP' });
				expect(adopted.session.triggerDecisions(0), 'the answer Forge still holds is still listed').toEqual([TRIGGER]);
			} finally {
				await s.stop();
			}
		},
		180_000,
	);

	it(
		'a parked game picked up again from its record keeps full control and the stop',
		async () => {
			if (!available.ok) return;
			const s = await startScenario(available.config, { seed: 4402, decks: DECKS });
			const dir = mkdtempSync(join(tmpdir(), 'cardtable-carry-parked-'));
			let resumed: Match | null = null;
			let pool: ReturnType<typeof jvmHostFactory<BridgeLine, BridgeCommand>> | null = null;
			try {
				await toTurnOne(s);
				expect(s.match.claim('fk:aaaaaaaaaaaaaaaa')).toMatchObject({ ok: true, seat: 0 });
				settle(s.match, 'END_OF_TURN');
				const room = { id: 'r-carry', name: 'Carry', gameType: 'constructed-1v1', testing: false, settings: {}, members: [], game: { clientMode: 'web', format: 'free', mode: null, modeOptions: null } };
				const store = openParkedStore({ dir, log: () => {}, roomOf: () => room as unknown as ReturnType<ParkedStoreDeps['roomOf']>, formatName: () => 'Free', pin: null });
				const record = store.park(s.match);
				expect(record, 'the game is parked').not.toBeNull();
				await s.stop();
				// Only now: a pool takes over every JVM it finds in its work directory when it is made.
				pool = jvmHostFactory<BridgeLine, BridgeCommand>(available.config, { warm: false, log: () => {} });
				const registry = createMatchRegistry({ host: pool, emit: () => {}, log: () => {}, overGraceMs: 60_000 });
				resumed = registry.create(record!.spec, { owners: record!.seats.map((seat) => seat.owner), snapshot: record!.snapshot, ...(record!.carry === undefined ? {} : { carry: record!.carry }) });
				console.log(`[carry] parked resume: ${JSON.stringify({ carry: record!.carry ?? null, settings: settings(resumed) })}`);
				expect(settings(resumed)).toMatchObject({ fullControl: true, phaseStop: 'END_OF_TURN' });
				expect((await resumed.whenRunning(120_000)).ok, 'the resumed game runs').toBe(true);
				expect(settings(resumed)).toMatchObject({ fullControl: true, phaseStop: 'END_OF_TURN' });
			} finally {
				resumed?.stop();
				pool?.reapOnExit();
				await s.stop();
				await waitUntil(() => liveJvmCount() === 0, 'every JVM to exit', 30_000);
				rmSync(dir, { recursive: true, force: true });
			}
		},
		240_000,
	);

	it(
		'a Restart turn keeps full control, auto-yield and the stop, and not the trigger answers Forge no longer has',
		async () => {
			if (!available.ok) return;
			const s = await startScenario(available.config, { seed: 4403, decks: DECKS });
			try {
				await toTurnOne(s);
				settle(s.match, 'END_OF_TURN');
				s.match.seats[0]!.triggerDecisions.set(TRIGGER.key, TRIGGER);
				const restored = s.restore();
				expect(restored.from, 'back to the start of turn 1').toBe('snapshot');
				expect(settings(restored.match)).toEqual({ fullControl: true, autoYield: true, phaseStop: 'END_OF_TURN' });
				expect(restored.match.session.triggerDecisions(0)).toEqual([]);
			} finally {
				await s.stop();
			}
		},
		180_000,
	);
});

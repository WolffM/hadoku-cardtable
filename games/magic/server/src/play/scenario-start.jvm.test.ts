/**
 * Wave 37 §A — a scenario starts the same way every time. Against a REAL Forge jar,
 * start `lone-spell` (Memnite, seat 1) and `bolt-player` (Lightning Bolt, seat 0) over
 * and over, and require that every actionable set the seat is sent — from the scenario's
 * own push in the start-game hook through its first priority window — names the scripted
 * card.
 *
 * The race this guards (cause and file:line in `docs/planning/wave37-evidence/A-repro.md`):
 * the in-JVM Forge client resolves a frame's card references on its netty thread at
 * DECODE time, while the delta that creates the scenario's new cards is applied later on
 * the seat's `seat-N-ui` thread. A `setWeaklySelectable` decoded before that delta is
 * applied arrives with its cards dropped — the empty first window CI kept failing on. Forge's fork
 * now resolves a host message's cards only once the deltas before it are applied
 * (`GameClientHandler.decodeArgs`), and the starts that still lost a push lost it elsewhere: a
 * seat's composed wait read the seat's next input before that input was shown, and sent its
 * actionable set empty. The `slow-scan` case below makes that order every time.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/scenario-start.jvm.test.ts \
 *     --pool=forks --poolOptions.forks.singleFork=true
 *
 * `CARDTABLE_SCENARIO_START_RUNS` is the starts per scenario: 3 by default, 10 on a
 * nightly run. With the fix reverted a start lost a push 39 times in 40 (A-repro.md §5),
 * so three starts miss a regression about once in eight thousand runs; the mutation
 * proof itself ran 50 per scenario. Starts run one at a time: `Scenario.stop()`
 * waits for the PROCESS's live-JVM count to reach zero, so two matches in one process
 * would each wait on the other. Load comes from running several processes at once.
 */

import { expect, it } from 'vitest';

import { deck, dumpOnTimeout, finishMulligan, forgeDescribe, inOwnMain, nightly, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';
import { liveJvmCount, type JvmHostConfig } from '@hadoku/game-server/play/local-jvm';

const DECKS: [string, string] = [deck('Any A', ['40 Mountain']), deck('Any B', ['40 Mountain'])];

const RUNS = Number(process.env.CARDTABLE_SCENARIO_START_RUNS ?? (nightly ? '10' : '3'));

interface Case {
	readonly scenario: string;
	readonly seat: 0 | 1;
	readonly card: string;
}

const CASES: readonly Case[] = [
	{ scenario: 'lone-spell', seat: 1, card: 'Memnite' },
	{ scenario: 'bolt-player', seat: 0, card: 'Lightning Bolt' },
];

interface Outcome {
	readonly label: string;
	/** Every `setWeaklySelectable` the seat was sent up to its first priority window, as card-id lists. */
	readonly pushes: number[][];
	/** Whether the push the first priority window shows (the last one) names the card. */
	readonly windowOk: boolean;
	/** Whether EVERY push up to that window names it. */
	readonly allOk: boolean;
	readonly error?: string;
}

async function startOnce(base: JvmHostConfig, c: Case, seed: number, fault?: string): Promise<Outcome> {
	const label = `${c.scenario} seed ${seed}${fault === undefined ? '' : ` (${fault})`}`;
	const config = fault === undefined ? base : { ...base, jvmOpts: [...base.jvmOpts, `-Dcardtable.fault=${fault}`] };
	const s: Scenario = await startScenario(config, { seed, decks: DECKS, scenario: scenarioText(c.scenario) });
	try {
		await finishMulligan(s);
		try {
			await waitUntil(
				() => {
					s.answerAsks();
					return inOwnMain(s, c.seat, 1);
				},
				`seat ${c.seat}'s first priority window`,
				90_000,
				s,
			);
		} catch (err) {
			const where = [0, 1].map((seat) => `seat ${seat}: ${JSON.stringify(s.prompt(seat))} ${JSON.stringify(s.buttons(seat))}`).join('; ');
			return { label, pushes: [], windowOk: false, allOk: false, error: `${err instanceof Error ? err.message : String(err)} — ${where}` };
		}
		const card = s.zone(c.seat, 'Hand').find((x) => x.name === c.card);
		if (card === undefined) {
			return { label, pushes: [], windowOk: false, allOk: false, error: `no ${c.card} in seat ${c.seat}'s hand at its first priority window` };
		}
		const pushes = s.sent
			.filter((x) => x.seat === c.seat && x.envelope.frame.method === 'setWeaklySelectable')
			.map((x) => (x.envelope.frame as unknown as { cards: { id: number }[] }).cards.map((r) => r.id));
		const names = (ids: number[]): boolean => ids.includes(card.id);
		const allOk = pushes.length > 0 && pushes.every(names);
		// A lost push leaves only its card lists in the log; the JVM's stderr (Forge's decode and
		// apply lines) is reaped with the match, so it is kept here, before `stop()`.
		const error = allOk ? undefined : dumpOnTimeout(s, label);
		return {
			label,
			pushes,
			windowOk: pushes.length > 0 && names(pushes[pushes.length - 1] ?? []),
			allOk,
			...(error === undefined ? {} : { error: `${pushes.map((p) => `[${p.join(',')}]`).join(' ')} ${error}` }),
		};
	} finally {
		await s.stop();
	}
}

async function runAll(config: JvmHostConfig, c: Case): Promise<Outcome[]> {
	const out: Outcome[] = [];
	for (let i = 0; i < RUNS; i++) out.push(await startOnce(config, c, 1000 + i));
	return out;
}

forgeDescribe('a scenario start, against real Forge', (config) => {
	for (const c of CASES) {
		it(
			`${c.scenario}: every actionable set seat ${c.seat} is sent through its first priority window names ${c.card}, ${RUNS} starts`,
			async () => {
				const results = await runAll(config, c);
				const windowLost = results.filter((r) => !r.windowOk);
				const pushLost = results.filter((r) => !r.allOk);
				console.log(
					`[scenario-start] ${c.scenario}: ${results.length} starts, first window lost ${windowLost.length}, any push lost ${pushLost.length}` +
						pushLost.map((r) => `\n  ${r.label}: ${r.error ?? r.pushes.map((p) => `[${p.join(',')}]`).join(' ')}`).join(''),
				);
				expect(results).toHaveLength(RUNS);
				expect(windowLost.map((r) => r.label)).toEqual([]);
				expect(pushLost.map((r) => r.label)).toEqual([]);
			},
			RUNS * 120_000,
		);
	}

	// The race those starts lose about once in 30 (CI runs 43185575454, 43103204289, 43224527540), every time:
	// seat 1's wait comes due ("Waiting for A...", 250 ms after its keep) while its first window is open in Forge
	// but not yet shown — `slow-scan` holds that window's scan 1 s. A wait is no input's prompt, so it sends no
	// actionable set; read for the live input, whose scan was not made yet, it sent `[]`.
	it('lone-spell: a wait composed while the first window is open but not yet shown sends no actionable set', async () => {
		const c = CASES[0]!;
		const r = await startOnce(config, c, 1016, 'slow-scan');
		console.log(`[scenario-start] ${r.label}: ${r.error ?? r.pushes.map((p) => `[${p.join(',')}]`).join(' ')}`);
		expect(r.windowOk, r.error).toBe(true);
		expect(r.allOk, r.error).toBe(true);
	}, 120_000);
});

forgeDescribe('one JVM per file, against real Forge', (config) => {
	it('two scenarios in one file boot one JVM', async () => {
		const spawned = new Set<unknown>();
		for (const seed of [1101, 1102]) {
			const s = await startScenario(config, { seed, decks: DECKS });
			await s.stop();
			for (const l of s.logs) if (l.evt === 'jvm-spawned') spawned.add(l.id);
		}
		expect([...spawned], 'the JVMs the two scenarios booted').toHaveLength(1);
	}, 240_000);
});

// After every suite above: each one's JVM was reaped when it ended, so none is left for this file's next.
forgeDescribe('the suites before it, against real Forge', () => {
	it('left no JVM running', () => {
		expect(liveJvmCount()).toBe(0);
	});
});

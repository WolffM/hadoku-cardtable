/**
 * A match on a JVM that already runs another, against real Forge: its history is compacted at each
 * turn and its stats carry the turns.
 *
 * Forge numbers its games per JVM, and since 2026-10-27 one JVM hosts many matches, so the second
 * match's game is not game 1 (prod recordings: games 4, 7, 16, 17). Everything that read the game
 * object at game 1's key missed it: the history's per-turn compaction never ran (every seat and the
 * watcher kept every state frame of the game), and the stats lost the turns, the draws and the lands.
 *
 * Match A holds its human seat's Main 1 and keeps the JVM. Match B, placed beside it, is a human seat
 * that passes every window against the AI, on two libraries of basic lands and empty hands, so the
 * turns go by with nothing asked. At turn {@link TURNS} the human concedes.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   CI=1 node_modules/.bin/vitest run games/magic/server/src/play/history.jvm.test.ts
 */

import { afterAll, describe, expect, it } from 'vitest';

import { gameOf, intOf, type ServerFrame } from '@hadoku/forge-wire';
import { jvmHostFactory, type JvmHostFactory } from '@hadoku/game-server/play/host';
import { liveJvmCount } from '@hadoku/game-server/play/local-jvm';

import { matchFacts } from '../stats/facts.js';
import { DEFAULT_STOP_POLICY, type StopPolicy } from './auto.js';
import type { BridgeCommand, BridgeLine } from './bridge-protocol.js';
import type { ForgeMatchSpec } from './forge-spec.js';
import { createMatchRegistry, type Match } from './match.js';
import { available, deck, waitUntil } from './scenario.js';

const title = available.ok
	? 'a match on a JVM that already runs another compacts its history and counts its turns, against real Forge'
	: `a match on a JVM that already runs another compacts its history and counts its turns, against real Forge — SKIPPED: ${available.reason}`;

/** The turn match B is conceded at. */
const TURNS = 8;

/** Pass every window: no stop on either turn, nothing held for a play. */
const PASS_ALL: StopPolicy = {
	...DEFAULT_STOP_POLICY,
	stopOnMyTurn: [],
	stopOnTheirTurn: [],
	stopWithPlayOnTheirTurn: [],
	stopWithPlayOnMyTurn: [],
	skipNonStopPhases: 'always',
	passWhenNothingToDo: true,
	passStackWindows: true,
};

function board(turn: number, active: 'human' | 'ai'): string {
	const swamps = Array.from({ length: 20 }, () => 'Swamp').join(';');
	return [
		`turn=${turn}`,
		`activeplayer=${active}`,
		'activephase=MAIN1',
		'humanlife=20',
		'ailife=20',
		'humanhand=',
		'humanbattlefield=',
		`humanlibrary=${swamps}`,
		'humangraveyard=',
		'aihand=',
		'aibattlefield=',
		`ailibrary=${swamps}`,
		'aigraveyard=',
	].join('\n');
}

const spec = (turn: number, active: 'human' | 'ai'): ForgeMatchSpec => ({
	seed: 20261130,
	skipOpening: true,
	scenario: board(turn, active),
	seats: [
		{ name: 'Seat 1', ai: false, deck: deck('Seat one', ['60 Swamp']) },
		{ name: 'Seat 2', ai: true, deck: deck('Seat two', ['60 Swamp']) },
	],
});

/** The frames a snapshot carries, and their size on the wire. */
function size(frames: readonly ServerFrame[]): { frames: number; bytes: number } {
	return { frames: frames.length, bytes: JSON.stringify(frames).length };
}

describe.skipIf(!available.ok)(title, () => {
	const logs: Record<string, unknown>[] = [];
	const matches: Match[] = [];
	let pool: JvmHostFactory<BridgeLine, BridgeCommand> | null = null;

	afterAll(async () => {
		for (const m of matches) m.stop();
		pool?.close();
		await waitUntil(() => liveJvmCount() === 0, 'every JVM to exit', 60_000);
	}, 90_000);

	it(`the second match's game is not game 1, and by turn ${TURNS} its histories hold one turn and its facts every turn`, async () => {
		if (!available.ok) throw new Error('unreachable');
		pool = jvmHostFactory<BridgeLine, BridgeCommand>({ ...available.config, perJvm: 2 }, { warm: false, sweep: false, log: (e) => logs.push(e) });
		const registry = createMatchRegistry({
			host: (id, s, events) => pool!(id, s, events),
			log: (e) => logs.push(e),
			overGraceMs: 60_000,
			emit: () => undefined,
		});

		const a = registry.create(spec(1, 'human'));
		matches.push(a);
		const ranA = await a.whenRunning(120_000);
		expect(ranA, JSON.stringify(logs.slice(-10))).toEqual({ ok: true });

		const b = registry.create(spec(1, 'ai'));
		matches.push(b);
		b.seats[0]!.policy = PASS_ALL;
		const ranB = await b.whenRunning(120_000);
		expect(ranB, JSON.stringify(logs.slice(-10))).toEqual({ ok: true });
		const jvms = pool.jvms();
		expect(jvms.map((j) => j.matches.length)).toEqual([2]);

		const seat = b.seats[0]!;
		const turn = (): number => intOf(gameOf(seat.history.board), 'Turn') ?? 0;
		await waitUntil(() => turn() >= TURNS, `match B to reach turn ${TURNS}`, 240_000);
		const gameId = gameOf(seat.history.board)!._id;
		console.log(`[jvm] history: match B's game is game ${gameId}`);
		expect(gameId).not.toBe(1);

		const watched = b.session.watcherSnapshot();
		if ('error' in watched) throw new Error(watched.error);
		const seen = { seat: size(seat.history.frames()), watcher: size(watched.frames) };
		console.log(`[jvm] history: at turn ${turn()} the seat's snapshot is ${JSON.stringify(seen.seat)}, the watcher's ${JSON.stringify(seen.watcher)}`);
		// One turn's frames on a compacted base: the base `setGameView` leads, and no other one follows it.
		for (const frames of [seat.history.frames(), watched.frames]) expect(frames.filter((f) => f.method === 'setGameView')).toHaveLength(1);

		expect(b.session.fromClient(0, { kind: 'act', method: 'concede' })).toEqual({ ok: true });
		await waitUntil(() => matchFacts(b) !== null, 'match B to be over', 60_000);
		const facts = matchFacts(b)!;
		console.log(`[jvm] history: facts ${JSON.stringify({ turns: facts.turns, seats: facts.seats.map((s) => ({ onPlay: s.onPlay, play: s.play })) })}`);
		expect(facts.turns).toBeGreaterThanOrEqual(TURNS);
		expect(facts.seats.map((s) => s.onPlay)).toEqual([false, true]);
		for (const s of facts.seats) expect(s.play?.cardsDrawn).toBeGreaterThanOrEqual(TURNS / 2 - 1);
		// The AI plays a land each of its turns.
		expect(facts.seats[1]!.play?.landsPlayed).toBeGreaterThanOrEqual(TURNS / 2 - 1);
	}, 420_000);
});

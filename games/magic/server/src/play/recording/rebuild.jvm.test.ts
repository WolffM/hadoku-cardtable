/**
 * Can a match whose public stream has expired be rebuilt from its action log alone
 * (`docs/planning/wave77-2026-10-27.md` §D, `docs/planning/wave78-2026-10-27.md` §A)? Proven here,
 * cheapest first:
 *
 * - `canRebuild` is a pure gate (every seat human, this server's own pin/bridge, a seed) — fast,
 *   always run.
 * - `rebuild` runs one at a time per server, and how it sends a log's rewind and its trailing
 *   concede — fast, a stub host, always run. A refused rebuild writes nothing.
 * - Forge's concede is in the log whichever seat makes it, the one holding priority or the one
 *   waiting on it — one short real game a case.
 * - A real two-human match, driven by a crude scripted player, is recorded through the REAL
 *   `createRecorder` (never a hand-rolled copy of its logging), stopped (as a room stops it, with
 *   whatever ask is open), its public stream deleted (as if it had expired), and `rebuild()` is asked
 *   to recover it on a second JVM. Its seed and decks are fixed, so it must reach both seats' live
 *   final boards and the live watcher state. `[nightly]`: a played match plus its rebuild is minutes
 *   of JVM.
 *   `CARDTABLE_REBUILD_DUMP=<dir>` writes the action log to `cmds.jsonl` there, for inspecting a
 *   divergence without re-running the JVM.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ClientFrameSchema, deltaKey, DELTA_TYPE, type ServerFrame } from '@hadoku/forge-wire';
import { LIBRARY_CARD_COSTS } from '@hadoku/deck/library';
import type { ServerEnvelope } from '@hadoku/shared';

import type { DeckCosts } from '../deck-colors.js';
import { jvmHostFactory as jvmHostFactoryGeneric } from '@hadoku/game-server/play/host';
import type { MatchSpec } from '@hadoku/game-server/play/match-host';
import { jvmHostConfig, liveJvmCount } from '@hadoku/game-server/play/local-jvm';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
import type { ForgeMatchSpec } from '../forge-spec.js';
const jvmHostFactory = (config: Parameters<typeof jvmHostFactoryGeneric>[0], options?: Parameters<typeof jvmHostFactoryGeneric>[1]) => jvmHostFactoryGeneric<BridgeLine, BridgeCommand>(config, options);
import { createMatchRegistry } from '../match.js';
import { WATCHER_SEAT } from '../match/forge-session.js';
import { boardDiff, boardDigest, normalisedBoard } from './position.js';
import { available as scenarioJvm, deck, finishMulligan, inOwnMain, nightly, startScenario, waitUntil } from '../scenario.js';
import { COLD_STARTS, queueColdStarts } from '@hadoku/game-server/play/start-queue';
import { foldFrames, type StateFrame, type WireObj } from '../visibility.js';
import { createRecorder, forgePin } from './recorder.js';
import { createMatchRecordingWriter, readLines, type PublicEnvLine } from '@hadoku/game-server/play/recording/writer';
import {
	actionLogPath,
	canRebuild,
	currentForge,
	publicStreamPath,
	readActionLog,
	rebuild,
	type ActionCmdLine,
} from './rebuild.js';
import { BRIDGE_SOURCE } from '../../root.js';

const available = jvmHostConfig(BRIDGE_SOURCE);
const title = !available.ok
	? `rebuild from the action log [nightly] — SKIPPED: ${available.reason}`
	: !nightly
		? 'rebuild from the action log [nightly] — SKIPPED: CARDTABLE_JVM_NIGHTLY is not 1'
		: 'rebuild from the action log [nightly]';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function precon(name: string): string {
	if (!available.ok) throw new Error('unreachable');
	return readFileSync(join(available.config.res, 'quest', 'precons', `${name}.dck`), 'utf8');
}

const recordingsDir = process.env.CARDTABLE_RECORDINGS_DIR ?? join(tmpdir(), 'cardtable-rebuild-test');
mkdirSync(recordingsDir, { recursive: true });

/** The same cost map `deck-colors.ts`'s own `roomDeckCosts` falls back to when no format is given. */
const deckCosts: DeckCosts = () => LIBRARY_CARD_COSTS;

/** A seat's board, from the watcher channel's own frames: tag each as a fake seat-0 bridge line and fold it the same way `position.ts`'s `normalisedBoard` folds a real one. No format-specific copy needed — `isStateLine` already filters to the three state methods. */
const boardOfEnvelopeFrames = (frames: readonly ServerFrame[]): string => normalisedBoard(frames.map((frame) => ({ t: 'frame', seat: 0, frame })) as BridgeLine[], 0);

/** The game log lines a stream's frames carry, as their text, in order. */
const logTexts = (frames: readonly ServerFrame[]): string[] => frames.filter((f) => f.method === 'message' && (f as { log?: unknown }).log !== undefined).map((f) => (f as { message: string }).message);

/* ── canRebuild: fast, no JVM ─────────────────────────────────────────────────────────────── */

describe('canRebuild', () => {
	const specWith = (seed: number | undefined, seat1Ai: boolean): ForgeMatchSpec => ({
		seed,
		seats: [
			{ name: 'A', ai: false, deck: null },
			{ name: 'B', ai: seat1Ai, deck: null },
		],
	});
	const running = { pin: 'pin-1', bridge: 'bridge-1' };

	it('refuses an AI seat: the AI never decides in a replay', () => {
		const r = canRebuild({ pin: 'pin-1', bridge: 'bridge-1', spec: specWith(1, true) }, running);
		expect(r).toEqual({ ok: false, reason: expect.stringContaining('AI') as unknown as string });
	});

	it('refuses when this server cannot resolve its own Forge', () => {
		const r = canRebuild({ pin: 'pin-1', bridge: 'bridge-1', spec: specWith(1, false) }, null);
		expect(r).toEqual({ ok: false, reason: expect.stringContaining('not available') as unknown as string });
	});

	it('refuses an unpinned jar on either side', () => {
		expect(canRebuild({ pin: null, bridge: 'bridge-1', spec: specWith(1, false) }, running).ok).toBe(false);
		expect(canRebuild({ pin: 'pin-1', bridge: 'bridge-1', spec: specWith(1, false) }, { pin: null, bridge: 'bridge-1' }).ok).toBe(false);
	});

	it('refuses a different jar (pin)', () => {
		const r = canRebuild({ pin: 'other-pin', bridge: 'bridge-1', spec: specWith(1, false) }, running);
		expect(r.ok).toBe(false);
	});

	it('refuses a different bridge', () => {
		const r = canRebuild({ pin: 'pin-1', bridge: 'other-bridge', spec: specWith(1, false) }, running);
		expect(r.ok).toBe(false);
	});

	it('refuses a spec with no seed', () => {
		const r = canRebuild({ pin: 'pin-1', bridge: 'bridge-1', spec: specWith(undefined, false) }, running);
		expect(r.ok).toBe(false);
	});

	it('allows two humans, this server\'s own pin and bridge, and a seed', () => {
		const r = canRebuild({ pin: 'pin-1', bridge: 'bridge-1', spec: specWith(1, false) }, running);
		expect(r).toEqual({ ok: true });
	});

	it('currentForge resolves the live jar\'s pin, from its name or its bundle directory', () => {
		if (!available.ok) return;
		const forge = currentForge();
		expect(forge).not.toBeNull();
		// Production names the jar `<pin>.jar`; CI's bundle names it `<pin>/forge.jar` (`forgePin`).
		expect(forge!.pin).toBe(forgePin(available.config.jar));
		expect(forge!.pin).toMatch(/^[0-9a-f]{40}$/);
		expect(forge!.bridge).toMatch(/^[0-9a-f]{64}$/);
	});
});

/* ── one rebuild at a time per server: fast, a stub host, no JVM ───────────────────────────── */

describe('rebuild: one at a time per server', () => {
	it('never starts the second while the first is still running', async () => {
		const dir = join(recordingsDir, 'mutex');
		mkdirSync(dir, { recursive: true });
		const writerFor = (matchId: string) =>
			createMatchRecordingWriter({
				dir,
				matchId,
				actionsHeader: { matchId, roomId: 'r', pin: 'p', bridge: 'b', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] } },
				publicHeader: { matchId, roomId: 'r', players: ['A', 'B'], ai: [false, false], decks: [null, null], art: [], startedAt: new Date().toISOString() },
				log: () => {},
			});
		// A reply, not an act: a reply waits for its ask, which this stub host (silent) never
		// produces, so the drive loop is still blocked on command 0 when the second `rebuild` call
		// starts — exactly what this test needs to prove they never overlap.
		const cmd: Omit<ActionCmdLine, 't'> = { seat: 0, cmd: { t: 'reply', seat: 0, callId: 'never-mapped', result: null } };
		for (const matchId of ['mutex-1', 'mutex-2']) {
			const writer = writerFor(matchId);
			writer.actionCmd(cmd);
			await writer.finish({ endedAt: new Date().toISOString(), reason: 'test' }, { endedAt: new Date().toISOString(), winner: null });
			rmSync(publicStreamPath(dir, matchId)); // simulate "expired" — only the action log is used
		}

		const order: string[] = [];
		const stubHostFor = (label: string) => (_id: string, _spec: MatchSpec, _events: unknown) => {
			order.push(`start:${label}`);
			return { send: () => {}, stop: () => {} };
		};
		const depsFor = (label: string) => ({ recordingsDir: dir, host: stubHostFor(label), log: () => {}, deckCosts, positionBudgetMs: 60, running: { pin: 'p', bridge: 'b' } });

		const [r1, r2] = await Promise.all([
			rebuild('mutex-1', depsFor('mutex-1')).then((r) => {
				order.push('end:mutex-1');
				return r;
			}),
			rebuild('mutex-2', depsFor('mutex-2')).then((r) => {
				order.push('end:mutex-2');
				return r;
			}),
		]);

		expect(order.indexOf('start:mutex-2')).toBeGreaterThan(order.indexOf('end:mutex-1'));
		expect(r1.ok).toBe(false);
		expect(r2.ok).toBe(false);
		// A refused rebuild writes nothing: a different game is never served.
		for (const matchId of ['mutex-1', 'mutex-2']) expect(existsSync(publicStreamPath(dir, matchId))).toBe(false);
	});
});

describe('rebuild: a rewind in the log', () => {
	it('is sent at the rebuilt run\'s own history once the seat can take an action back, and waits for Forge to do it', async () => {
		const dir = join(recordingsDir, 'rewind');
		mkdirSync(dir, { recursive: true });
		const matchId = 'rewind-1';
		const writer = createMatchRecordingWriter({
			dir,
			matchId,
			actionsHeader: { matchId, roomId: 'r', pin: 'p', bridge: 'b', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] } },
			publicHeader: { matchId, roomId: 'r', players: ['A', 'B'], ai: [false, false], decks: [null, null], art: [], startedAt: new Date().toISOString() },
			log: () => {},
		});
		// The live run's history was at 3; the rebuilt run's is its own.
		writer.actionCmd({ seat: 0, cmd: { t: 'rewind', seat: 0, version: 3 } });
		await writer.finish({ endedAt: new Date().toISOString(), reason: 'test' }, { endedAt: new Date().toISOString(), winner: null });
		rmSync(publicStreamPath(dir, matchId));

		const sent: BridgeCommand[] = [];
		const host = (_id: string, _spec: MatchSpec, events: { line(l: BridgeLine): void }) => {
			setTimeout(() => events.line({ t: 'undo', seat: 0, can: false, version: 6 }), 5);
			setTimeout(() => events.line({ t: 'undo', seat: 0, can: true, version: 7 }), 20);
			return {
				send: (c: BridgeCommand) => {
					sent.push(c);
					if (c.t === 'rewind') setTimeout(() => events.line({ t: 'rewind', seat: c.seat, ok: c.version === 7, version: c.version }), 5);
				},
				stop: () => {},
			};
		};
		const r = await rebuild(matchId, { recordingsDir: dir, host, log: () => {}, deckCosts, positionBudgetMs: 2_000, running: { pin: 'p', bridge: 'b' } });
		expect(sent.filter((c) => c.t === 'rewind')).toEqual([{ t: 'rewind', seat: 0, version: 7 }]);
		// The stub plays no game, so its boards are not the recording's: refused, never a different game.
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.reason).not.toMatch(/rewind/);
		expect(existsSync(publicStreamPath(dir, matchId))).toBe(false);
	});
});

describe('rebuild: where it settles', () => {
	/** A seat's whole board as one `setGameView`: a card, and the game over or not. */
	const view = (seat: number, gameOver: boolean): BridgeLine => ({
		t: 'frame',
		seat,
		frame: { kind: 'notify', method: 'setGameView', payload: { gameView: { 'card:1': { _type: 1, _id: 1, Name: 'Lightning Bolt' }, ...(gameOver ? { 'game:1': { _type: 3, _id: 1, GameOver: { t: 'bool', v: true } } } : {}) }, sequenceNumber: 0 } },
	});
	/** A seat shown its player, which is when its game controller is wired (`rebuild.ts`'s `wired`): a concede waits for it. */
	const opened = (seat: number): BridgeLine => ({ t: 'frame', seat, frame: { kind: 'notify', method: 'openView', payload: { myPlayers: [seat] } } });

	it('a log with no commands waits for the rebuilt game to draw its first board, however long the JVM takes to boot, before it settles', async () => {
		const dir = join(recordingsDir, 'no-commands');
		mkdirSync(dir, { recursive: true });
		const matchId = 'no-commands-1';
		// The match ended before anyone acted: its board is the one Forge drew at the start.
		const board = (seat: number): BridgeLine => ({ t: 'frame', seat, frame: { kind: 'notify', method: 'setGameView', payload: { gameView: { 'card:1': { _type: 1, _id: 1, Name: 'Lightning Bolt' } }, sequenceNumber: 0 } } });
		const writer = createMatchRecordingWriter({
			dir,
			matchId,
			actionsHeader: { matchId, roomId: 'r', pin: 'p', bridge: 'b', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] } },
			publicHeader: { matchId, roomId: 'r', players: ['A', 'B'], ai: [false, false], decks: [null, null], art: [], startedAt: new Date().toISOString() },
			log: () => {},
		});
		const boards: [string, string] = [boardDigest([board(0)], 0), boardDigest([board(1)], 1)];
		await writer.finish({ endedAt: new Date().toISOString(), reason: 'test', boards }, { endedAt: new Date().toISOString(), winner: null });
		rmSync(publicStreamPath(dir, matchId));

		// A cold JVM: nothing for longer than the quiet window the rebuild settles on (1.5 s).
		const host = (_id: string, _spec: MatchSpec, events: { line(l: BridgeLine): void }) => {
			setTimeout(() => {
				events.line(board(0));
				events.line(board(1));
			}, 2_000);
			return { send: () => {}, stop: () => {} };
		};
		const r = await rebuild(matchId, { recordingsDir: dir, host, log: () => {}, deckCosts, positionBudgetMs: 10_000, running: { pin: 'p', bridge: 'b' } });
		expect(r.ok, r.ok ? '' : r.reason).toBe(true);
	}, 20_000);

	it.each([
		{ live: 'never showed', liveGameOver: [false, false], sends: 0 },
		{ live: 'showed', liveGameOver: [true, true], sends: 1 },
		// The JVM ended between the two seats' screens: one got the concede's board, the other never did.
		{ live: "showed on seat 0's screen alone", liveGameOver: [true, false], sends: 1 },
	])('a trailing concede the live board $live is sent $sends time(s): stopping a match concedes, then ends the JVM', async ({ liveGameOver, sends }) => {
		const matchId = `teardown-concede-${liveGameOver.join('-')}`;
		const dir = join(recordingsDir, matchId);
		mkdirSync(dir, { recursive: true });
		const writer = createMatchRecordingWriter({
			dir,
			matchId,
			actionsHeader: { matchId, roomId: 'r', pin: 'p', bridge: 'b', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] } },
			publicHeader: { matchId, roomId: 'r', players: ['A', 'B'], ai: [false, false], decks: [null, null], art: [], startedAt: new Date().toISOString() },
			log: () => {},
		});
		// Forge applied the stop's concede, and the log kept it; the board it led to reached the live run, or the JVM ended first.
		writer.actionCmd({ seat: 0, cmd: { t: 'act', seat: 0, frame: { kind: 'act', method: 'concede' } } });
		const boards: [string, string] = [boardDigest([opened(0), view(0, liveGameOver[0]!)], 0), boardDigest([opened(1), view(1, liveGameOver[1]!)], 1)];
		await writer.finish({ endedAt: new Date().toISOString(), reason: 'stopped', boards }, { endedAt: new Date().toISOString(), winner: null });
		rmSync(publicStreamPath(dir, matchId));

		const sent: BridgeCommand[] = [];
		const host = (_id: string, _spec: MatchSpec, events: { line(l: BridgeLine): void }) => {
			setTimeout(() => {
				events.line(opened(0));
				events.line(opened(1));
				events.line(view(0, false));
				events.line(view(1, false));
				events.line({ t: 'input', seat: 0, open: true, input: 'i1' });
			}, 5);
			return {
				send: (c: BridgeCommand) => {
					sent.push(c);
					if (c.t !== 'act') return;
					setTimeout(() => {
						events.line({ t: 'applied', seat: 0, seq: 0, input: 'i1', act: c.frame as never });
						events.line(view(0, true));
						events.line(view(1, true));
					}, 5);
				},
				stop: () => {},
			};
		};
		const r = await rebuild(matchId, { recordingsDir: dir, host, log: () => {}, deckCosts, positionBudgetMs: 10_000, running: { pin: 'p', bridge: 'b' } });
		expect(r.ok, r.ok ? '' : r.reason).toBe(true);
		expect(sent).toHaveLength(sends);
		if (r.ok) expect(r.perSeatBoard, 'each seat ends on the board the live run ended on').toEqual(boards);
	}, 20_000);

	// A stopped match is freed at the stop (`match.ts`'s registry), so its watchers are told nothing Forge writes
	// after it, and the game over its concede leads to is ignored: the replay ends where they were left, winnerless.
	// A match that ended on its own game over told its watchers that end, its log lines and its winner.
	it.each([
		{ reason: 'stopped', endTold: false },
		{ reason: 'game-over', endTold: true },
	])('the rebuilt watchers are told a trailing concede\'s log lines, game over and winner only as the live ones were: a match that ended $reason', async ({ reason, endTold }) => {
		const matchId = `teardown-end-${reason}`;
		const dir = join(recordingsDir, matchId);
		mkdirSync(dir, { recursive: true });
		const writer = createMatchRecordingWriter({
			dir,
			matchId,
			actionsHeader: { matchId, roomId: 'r', pin: 'p', bridge: 'b', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] } },
			publicHeader: { matchId, roomId: 'r', players: ['A', 'B'], ai: [false, false], decks: [null, null], art: [], startedAt: new Date().toISOString() },
			log: () => {},
		});
		writer.actionCmd({ seat: 0, cmd: { t: 'act', seat: 0, frame: { kind: 'act', method: 'concede' } } });
		const boards: [string, string] = [boardDigest([opened(0), view(0, true)], 0), boardDigest([opened(1), view(1, true)], 1)];
		await writer.finish({ endedAt: new Date().toISOString(), reason, boards }, { endedAt: new Date().toISOString(), winner: endTold ? 1 : null });
		rmSync(publicStreamPath(dir, matchId));

		const said = (text: string): BridgeLine => ({ t: 'log', type: 'GAME_OUTCOME', players: [0, 1].map((player) => ({ player, text, cards: [] })) });
		const host = (_id: string, _spec: MatchSpec, events: { line(l: BridgeLine): void }) => {
			setTimeout(() => {
				events.line(opened(0));
				events.line(opened(1));
				events.line(view(0, false));
				events.line(view(1, false));
				events.line(said('Turn 1 (A)'));
				events.line({ t: 'input', seat: 0, open: true, input: 'i1' });
			}, 5);
			return {
				send: (c: BridgeCommand) => {
					if (c.t !== 'act') return;
					setTimeout(() => {
						events.line({ t: 'applied', seat: 0, seq: 0, input: 'i1', act: c.frame as never });
						events.line(said('A has conceded'));
						events.line(said('B has won because all opponents have lost'));
						events.line(view(0, true));
						events.line(view(1, true));
						events.line({ t: 'gameover', winner: 'B', losers: [0] });
					}, 5);
				},
				stop: () => {},
			};
		};
		const r = await rebuild(matchId, { recordingsDir: dir, host, log: () => {}, deckCosts, positionBudgetMs: 10_000, running: { pin: 'p', bridge: 'b' } });
		expect(r.ok, r.ok ? '' : r.reason).toBe(true);
		if (!r.ok) return;
		const frames = r.lines.flatMap((l) => (l.t === 'env' ? [(l.env as ServerEnvelope).frame] : []));
		expect(logTexts(frames)).toEqual(endTold ? ['Turn 1 (A)', 'A has conceded', 'B has won because all opponents have lost'] : ['Turn 1 (A)']);
		expect(frames.some((f) => f.method === 'finishGame')).toBe(endTold);
		expect(r.lines.find((l) => l.t === 'end')).toMatchObject({ winner: endTold ? 1 : null });
	}, 20_000);

	// Stopping a match concedes every seat, then lets go of every ask a seat is parked on, unlogged
	// (`PlayBridge.java`'s `endGame`). Whichever seat's concede Forge ran first is the log's, and here
	// seat 0 is parked on the ask its own click opened, so neither seat has an open input.
	it.each([
		{ conceder: 0, who: 'the seat parked on its own ask' },
		{ conceder: 1, who: 'the seat waiting on its opponent' },
	])('a stop\'s concede from $who is sent with no open input, and the ask the log never answers is let go after it', async ({ conceder }) => {
		const matchId = `stop-open-ask-${conceder}`;
		const dir = join(recordingsDir, matchId);
		mkdirSync(dir, { recursive: true });
		const writer = createMatchRecordingWriter({
			dir,
			matchId,
			actionsHeader: { matchId, roomId: 'r', pin: 'p', bridge: 'b', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] } },
			publicHeader: { matchId, roomId: 'r', players: ['A', 'B'], ai: [false, false], decks: [null, null], art: [], startedAt: new Date().toISOString() },
			log: () => {},
		});
		const click = { kind: 'act', method: 'selectCard', card: { kind: 'card', id: 1 }, otherCardViewsToSelect: [], triggerEvent: null } as const;
		writer.actionCmd({ seat: 0, cmd: { t: 'act', seat: 0, frame: click } });
		writer.actionCmd({ seat: conceder, cmd: { t: 'act', seat: conceder, frame: { kind: 'act', method: 'concede' } } });
		await writer.finish({ endedAt: new Date().toISOString(), reason: 'stopped', boards: [boardDigest([opened(0), view(0, true)], 0), boardDigest([opened(1), view(1, true)], 1)] }, { endedAt: new Date().toISOString(), winner: null });
		rmSync(publicStreamPath(dir, matchId));

		const sent: BridgeCommand[] = [];
		const host = (_id: string, _spec: MatchSpec, events: { line(l: BridgeLine): void }) => {
			let held: number | null = null;
			setTimeout(() => {
				events.line(opened(0));
				events.line(opened(1));
				events.line(view(0, false));
				events.line(view(1, false));
				// Seat 0 holds priority; seat 1 waits on it, and has never had an input of its own.
				events.line({ t: 'input', seat: 0, open: true, input: 'priority' });
			}, 5);
			return {
				send: (c: BridgeCommand) => {
					sent.push(c);
					setTimeout(() => {
						if (c.t === 'act' && c.frame.method === 'selectCard') {
							events.line({ t: 'applied', seat: 0, seq: 1, input: 'priority', act: c.frame as never });
							events.line({ t: 'input', seat: 0, open: false });
							events.line({ t: 'frame', seat: 0, frame: { kind: 'ask', callId: 'live-1', method: 'getAbilityToPlay' } as never });
						} else if (c.t === 'act' && c.frame.method === 'concede') {
							// Forge takes it behind the act that holds the game: seat 0's click, parked on its ask.
							held = c.seat;
						} else if (c.t === 'abort' && held !== null) {
							events.line({ t: 'applied', seat: held, seq: 2, input: 'none', act: { kind: 'act', method: 'concede' } as never });
							events.line(view(0, true));
							events.line(view(1, true));
						}
					}, 5);
				},
				stop: () => {},
			};
		};
		const r = await rebuild(matchId, { recordingsDir: dir, host, log: () => {}, deckCosts, positionBudgetMs: 10_000, running: { pin: 'p', bridge: 'b' } });
		expect(r.ok, r.ok ? '' : r.reason).toBe(true);
		expect(sent.map((c) => (c.t === 'act' ? `act ${c.seat} ${c.frame.method}` : c.t === 'abort' ? `abort ${c.seat} ${c.callId}` : c.t))).toEqual(['act 0 selectCard', `act ${conceder} concede`, 'abort 0 live-1']);
	}, 20_000);
});

/* ── a concede is in the log, whoever's input is open: real Forge, one short game a case ────── */

describe.skipIf(!scenarioJvm.ok)(scenarioJvm.ok ? 'a concede Forge runs is echoed as applied, against real Forge' : `a concede Forge runs is echoed as applied — SKIPPED: ${scenarioJvm.reason}`, () => {
	// The seat holding priority has an input open; its opponent waits on it with none. Forge runs a
	// concede from either, so the log (every act Forge echoed applied) must hold either: one it lacked
	// left its game's rebuild on the board before the concede.
	it.each([
		{ who: 'holding priority', holding: true, input: 'InputPassPriority' },
		{ who: 'waiting on its opponent', holding: false, input: 'none' },
	])('the seat $who concedes: one applied concede, and it lost', async ({ holding, input }) => {
		if (!scenarioJvm.ok) return;
		const s = await startScenario(scenarioJvm.config, { seed: 20261201, decks: [deck('Mountains', ['40 Mountain']), deck('Islands', ['40 Island'])] });
		try {
			await finishMulligan(s);
			await waitUntil(() => {
				s.answerAsks();
				return inOwnMain(s, 0, 1) || inOwnMain(s, 1, 1);
			}, 'the first turn\'s main phase, its seat holding priority', 90_000);
			const active = inOwnMain(s, 0, 1) ? 0 : 1;
			const conceder = holding ? active : 1 - active;
			s.match.session.fromClient(conceder, ClientFrameSchema.parse({ kind: 'act', method: 'concede' }));
			await waitUntil(() => s.lines.some((l) => l.t === 'gameover'), 'Forge to end the game', 30_000);
			const echoed = s.lines
				.filter((l) => l.t === 'applied' && (l as { act?: { method?: string } }).act?.method === 'concede')
				.map((l) => ({ seat: (l as { seat?: number }).seat, input: (l as { input?: string }).input }));
			console.log(`[concede-echo] seat ${conceder} (${holding ? 'holding priority' : 'waiting'}) conceded: ${JSON.stringify(echoed)}`);
			expect(echoed).toEqual([{ seat: conceder, input }]);
			expect((s.lines.find((l) => l.t === 'gameover') as { losers?: number[] }).losers).toEqual([conceder]);
		} finally {
			await s.stop();
		}
	}, 180_000);
});

/* ── a real match, rebuilt on a second JVM ──────────────────────────────────────────────────── */

describe.skipIf(!available.ok || !nightly)(title, () => {
	afterAll(async () => {
		await waitUntil(() => liveJvmCount() === 0, 'every JVM to exit', 20_000);
	});

	it('rebuilds the same game, and the same watcher stream, from the action log alone', async () => {
		if (!available.ok) return;
		const spec: ForgeMatchSpec = {
			seed: Number(process.env.CARDTABLE_PLAY_SEED ?? 20261027),
			seats: [
				// Names no card's text has as a word: the rebuild reads each wherever Forge writes it (`position.ts`).
				{ name: 'Alba', ai: false, deck: precon(process.env.CARDTABLE_REBUILD_DECK_A ?? 'Spirit Flames') },
				{ name: 'Brio', ai: false, deck: precon(process.env.CARDTABLE_REBUILD_DECK_B ?? 'Decay') },
			],
		};

		// ---- Play a real match, recorded through the REAL recorder (never a hand-rolled copy). ----
		const raw: BridgeLine[] = [];
		let hostSpec: MatchSpec | null = null;
		let lastLineAt = Date.now();
		const sent: { seat: number; envelope: ServerEnvelope }[] = [];
		const liveWatcherFrames: ServerFrame[] = [];
		const notes = [0, 1].map(() => ({ prompt: '', ok: false, actionable: null as number[] | null }));
		const forge = currentForge();
		expect(forge).not.toBeNull();
		const recorder = createRecorder({
			dir: recordingsDir,
			identity: { pin: forge!.pin, bridge: forge!.bridge, server: 'rebuild.jvm.test' },
			roomOf: () => 'rebuild-test-room',
			deckCosts,
			log: () => {},
		});
		const jvmA = queueColdStarts(jvmHostFactory({ ...available.config, workDir: join(available.config.workDir, 'a') }, { warm: false, log: () => {} }), COLD_STARTS, () => {});
		const hostedA = recorder.host(jvmA);
		const registry = createMatchRegistry({
			host: (id, s, events) => {
				hostSpec = s;
				return hostedA(id, s, {
					...events,
					line: (l) => {
						raw.push(l);
						lastLineAt = Date.now();
						events.line(l);
					},
				});
			},
			log: () => {},
			overGraceMs: 60_000,
			emit: (m, seat, envelope) => {
				recorder.onEnvelope(m.id, seat, envelope);
				if (seat === WATCHER_SEAT) {
					liveWatcherFrames.push(envelope.frame);
					return;
				}
				sent.push({ seat, envelope });
				const f = envelope.frame;
				if (f.method === 'setWeaklySelectable') notes[seat]!.actionable = f.cards.map((c) => c.id);
				else if (f.method === 'clearWeaklySelectable') notes[seat]!.actionable = null;
				else if (f.method === 'showPromptMessage') notes[seat]!.prompt = f.message;
				else if (f.method === 'updateButtons') notes[seat]!.ok = f.enable1;
			},
		});
		const t0 = Date.now();
		const match = registry.create(spec);
		expect(await match.whenRunning(120_000)).toEqual({ ok: true });

		const answered = new Set<string>();
		const tried = new Set<string>();
		const handOf = (seat: number): number[] => {
			const state = foldFrames(
				sent
					.filter((x) => x.seat === seat && x.envelope.frame.kind === 'notify')
					.map((x) => x.envelope.frame as unknown as StateFrame)
					.filter((f) => f.method === 'setGameView' || f.method === 'applyDelta' || f.method === 'openView'),
			);
			const player = state.get(deltaKey(DELTA_TYPE.player, match.seats[seat]!.playerId ?? -1)) as WireObj | undefined;
			const hand = player?.Hand as { v?: unknown[] } | undefined;
			return (hand?.v ?? []).map((x) => (typeof x === 'object' && x !== null ? (x as { v: number }).v : (x as number)));
		};
		const answerAsks = (): void => {
			for (const { seat, envelope } of sent) {
				const f = envelope.frame as ServerFrame & Record<string, unknown>;
				if (f.kind !== 'ask' || answered.has(f.callId as string)) continue;
				answered.add(f.callId as string);
				let result: unknown = null;
				switch (f.method) {
					case 'confirm':
					case 'showConfirmDialog':
						result = true;
						break;
					case 'showOptionDialog':
						result = 0;
						break;
					case 'showInputDialog':
						result = '0';
						break;
					case 'getChoices': {
						const keys = (f.choices as { key: string }[]).map((c) => c.key);
						result = (f.min as number) > 0 && keys[0] !== undefined ? [keys[0]] : [];
						break;
					}
					case 'getAbilityToPlay':
						result = (f.abilities as unknown[])[0] ?? null;
						break;
					case 'chooseSingleEntityForEffect':
						result = (f.optionList as unknown[])[0] ?? null;
						break;
					case 'chooseEntitiesForEffect':
						result = (f.min as number) > 0 ? [(f.optionList as unknown[])[0]] : [];
						break;
					case 'manipulateCardList':
						result = f.cards;
						break;
					case 'order':
						result = { ordered: (f.destChoices as { key: string }[]).map((c) => c.key), rememberDecision: false };
						break;
					case 'assignCombatDamage':
					case 'assignGenericAmount':
						result = [];
						break;
				}
				match.session.fromClient(seat, ClientFrameSchema.parse({ kind: 'reply', callId: f.callId, method: f.method, result }));
			}
		};
		const act = (seat: number, frame: Record<string, unknown>) => match.session.fromClient(seat, ClientFrameSchema.parse({ kind: 'act', ...frame }));
		const select = (id: number) => ({ method: 'selectCard', card: { kind: 'card', id }, otherCardViewsToSelect: [], triggerEvent: null });

		const maxTurn = Number(process.env.CARDTABLE_REBUILD_TURNS ?? 10);
		const deadline = Date.now() + Number(process.env.CARDTABLE_REBUILD_PLAY_MS ?? 200_000);
		let turn = 0;
		let samePrompt = { text: '', since: Date.now() };
		while (Date.now() < deadline && turn < maxTurn && match.status === 'running') {
			if (Date.now() - lastLineAt < 150) {
				await sleep(50);
				continue;
			}
			answerAsks();
			for (const seat of [0, 1]) {
				const n = notes[seat]!;
				const me = spec.seats[seat]!.name;
				const t = /Turn: (\d+) \(([^)]*)\)/.exec(n.prompt);
				if (t !== null) turn = Math.max(turn, Number(t[1]));
				const key = `${seat}:${n.prompt}`;
				if (n.prompt !== samePrompt.text) samePrompt = { text: n.prompt, since: Date.now() };
				const offered = n.actionable ?? [];
				const myPriority = n.prompt.startsWith(`Priority: ${me}`);
				const myMain = myPriority && /Stack: Empty/.test(n.prompt) && /Phase: Main/.test(n.prompt) && t?.[2] === me;
				if (myMain) {
					const card = handOf(seat).find((id) => offered.includes(id) && !tried.has(`${key}:${id}`));
					if (card !== undefined) {
						tried.add(`${key}:${card}`);
						act(seat, select(card));
						continue;
					}
				}
				if (!myMain && offered.length > 0 && !n.prompt.startsWith('Priority:')) {
					const pick = offered.find((id) => !tried.has(`${key}:${id}`));
					if (pick !== undefined) {
						tried.add(`${key}:${pick}`);
						act(seat, select(pick));
						continue;
					}
				}
				if (/^Cleanup|discard/i.test(n.prompt) && !n.ok) {
					const card = handOf(seat).find((id) => !tried.has(`${key}:${id}`));
					if (card !== undefined) {
						tried.add(`${key}:${card}`);
						act(seat, select(card));
						continue;
					}
				}
				if (n.ok) act(seat, { method: 'selectButtonOk' });
				else if (n.prompt !== '' && Date.now() - samePrompt.since > 800) act(seat, { method: 'selectButtonCancel' });
			}
			await sleep(100);
		}
		await waitUntil(() => Date.now() - lastLineAt > 1500, 'the played match to settle', 30_000);
		const playedMs = Date.now() - t0;
		const matchId = match.id;
		match.stop();
		await waitUntil(() => liveJvmCount() === 0, 'the played match\'s JVM to exit', 20_000);
		jvmA.close?.();
		// The live game's final boards are where its JVM left them, not where they stood before the stop:
		// stopping concedes, and when Forge applies that concede before it exits, its board reaches the
		// live run and the recording's end line, and the log keeps the concede for the rebuild to replay.
		const liveBoard: [string, string] = [boardDigest(raw, 0), boardDigest(raw, 1)];
		console.log(`[rebuild] played: turn ${turn}, ${raw.length} lines, ${playedMs} ms`);

		// ---- The real recorder flushes on the host's own exit: wait for its action log on disk. ----
		const actionsPath = actionLogPath(recordingsDir, matchId);
		await waitUntil(() => existsSync(actionsPath), 'the action log to flush to disk', 10_000);
		const liveLines = (await readLines(publicStreamPath(recordingsDir, matchId))).map((l) => JSON.parse(l) as { t: string; env?: ServerEnvelope; winner?: number | null });
		const livePublic = liveLines.flatMap((l) => (l.t === 'env' ? [l.env!.frame] : []));
		rmSync(publicStreamPath(recordingsDir, matchId)); // simulate "expired" — only the action log is used below
		expect(existsSync(publicStreamPath(recordingsDir, matchId))).toBe(false);

		const written = await readActionLog(recordingsDir, matchId);
		const header = written[0];
		if (header === undefined || header.t !== 'header') throw new Error('no header in what was just written');
		expect(header.v).toBe(2);
		expect(canRebuild(header)).toEqual({ ok: true });
		const end = written.find((l): l is Extract<(typeof written)[number], { t: 'end' }> => l.t === 'end');
		expect(end?.boards, 'the recording ends on the boards the live run ended on').toEqual(liveBoard);
		const cmdCount = written.filter((l) => l.t === 'cmd').length;
		expect(cmdCount).toBeGreaterThan(10);
		const dump = process.env.CARDTABLE_REBUILD_DUMP;
		if (dump !== undefined) {
			mkdirSync(dump, { recursive: true });
			writeFileSync(join(dump, 'cmds.jsonl'), written.map((c) => JSON.stringify(c)).join('\n'));
		}
		void hostSpec; // read above only to satisfy the `host` factory's own signature

		// ---- Rebuild it on a second JVM, through the same kind of queued factory a real server uses. ----
		// A pool of its own directory, as the server's rebuild pool has: one sharing jvmA's would take its JVMs back.
		const jvmR = queueColdStarts(jvmHostFactory({ ...available.config, workDir: join(available.config.workDir, 'rebuild') }, { warm: false, log: () => {} }), COLD_STARTS, () => {});
		const tR = Date.now();
		const result = await rebuild(matchId, { recordingsDir, host: jvmR, log: (e) => console.log('[rebuild-log]', JSON.stringify(e)), deckCosts });
		const rebuildMs = Date.now() - tR;
		await waitUntil(() => liveJvmCount() === 0, 'the rebuild\'s JVM to exit', 20_000);
		jvmR.close?.();
		const conceded = written.filter((l): l is ActionCmdLine => l.t === 'cmd' && l.cmd.t === 'act' && (l.cmd.frame as { method?: string }).method === 'concede');
		console.log(`[rebuild] rebuilt: ${result.ok ? 'ok' : `REFUSED: ${result.reason}`}, ${rebuildMs} ms; the stop's concede logged for seat ${conceded.map((l) => l.seat).join(', ') || 'none'}`);
		// The seed and decks are fixed and the log is every act Forge applied: the game rebuilds, whichever
		// seat's concede the stop got in first and whatever ask it found open.
		const refusal = result.ok ? '' : [result.reason, ...(result.rebuiltBoards ?? []).map((board, seat) => `seat ${seat}: ${boardDiff(normalisedBoard(raw, seat), board)}`)].join('\n');
		expect(result.ok, refusal).toBe(true);
		if (!result.ok) return;

		expect(result.perSeatBoard).toEqual(liveBoard);
		expect(existsSync(publicStreamPath(recordingsDir, matchId))).toBe(true);

		const rebuiltEnvs = result.lines.filter((l): l is PublicEnvLine => l.t === 'env');
		expect(rebuiltEnvs.length).toBeGreaterThan(0);
		const liveLog = logTexts(livePublic);
		expect(liveLog.length, 'the live public stream carries the game log').toBeGreaterThan(0);
		// The action log keeps each human seat as `Player N` (`recorder.ts`'s `anonymousSpec`), so the rebuilt game's text names them so.
		const anonymous = (text: string) => spec.seats.reduce((t, s, i) => t.replaceAll(s.name, `Player ${i + 1}`), text);
		expect(logTexts(rebuiltEnvs.map((e) => (e.env as ServerEnvelope).frame)), 'the rebuilt stream carries the live one\'s game log, in order').toEqual(liveLog.map(anonymous));
		expect(result.lines.find((l) => l.t === 'end'), 'the rebuilt stream names the live one\'s winner, or none').toMatchObject({ winner: liveLines.find((l) => l.t === 'end')?.winner ?? null });
		const liveWatcherBoard = boardOfEnvelopeFrames(liveWatcherFrames);
		const rebuiltWatcherBoard = boardOfEnvelopeFrames(rebuiltEnvs.map((e) => (e.env as ServerEnvelope).frame));
		expect(boardDiff(liveWatcherBoard, rebuiltWatcherBoard), 'the rebuilt watcher stream ends on the live one\'s board').toBe('same');
	}, 900_000);
});

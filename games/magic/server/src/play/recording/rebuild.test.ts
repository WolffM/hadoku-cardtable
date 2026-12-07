/**
 * What `rebuild` does without a JVM: `canRebuild`'s gate (every seat human, this server's own
 * pin and bridge, a seed), one rebuild at a time per server, how a log's rewind is sent, and where
 * a rebuild settles, each against a stub host. A refused rebuild writes nothing.
 * `rebuild.jvm.test.ts` rebuilds real games against real Forge.
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { ServerFrame } from '@hadoku/forge-wire';
import { LIBRARY_CARD_COSTS } from '@hadoku/deck/library';
import type { ServerEnvelope } from '@hadoku/shared';

import type { DeckCosts } from '../deck-colors.js';
import type { MatchSpec } from '@hadoku/game-server/play/match-host';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
import type { ForgeMatchSpec } from '../forge-spec.js';
import { boardDigest } from './position.js';
import { createMatchRecordingWriter } from '@hadoku/game-server/play/recording/writer';
import { actionLogPath, canRebuild, canRebuildBoolean, publicStreamPath, readActionLog, rebuild, type ActionCmdLine } from './rebuild.js';

const recordingsDir = process.env.CARDTABLE_RECORDINGS_DIR ?? join(tmpdir(), 'cardtable-rebuild-test');
mkdirSync(recordingsDir, { recursive: true });

/** The same cost map `deck-colors.ts`'s own `roomDeckCosts` falls back to when no format is given. */
const deckCosts: DeckCosts = () => LIBRARY_CARD_COSTS;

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
		const r = canRebuild({ game: { pin: 'pin-1', bridge: 'bridge-1' }, spec: specWith(1, true) }, running);
		expect(r).toEqual({ ok: false, reason: expect.stringContaining('AI') as unknown as string });
	});

	it('refuses when this server cannot resolve its own Forge', () => {
		const r = canRebuild({ game: { pin: 'pin-1', bridge: 'bridge-1' }, spec: specWith(1, false) }, null);
		expect(r).toEqual({ ok: false, reason: expect.stringContaining('not available') as unknown as string });
	});

	it('refuses an unpinned jar on either side', () => {
		expect(canRebuild({ game: { pin: null, bridge: 'bridge-1' }, spec: specWith(1, false) }, running).ok).toBe(false);
		expect(canRebuild({ game: { pin: 'pin-1', bridge: 'bridge-1' }, spec: specWith(1, false) }, { pin: null, bridge: 'bridge-1' }).ok).toBe(false);
	});

	it('refuses a different jar (pin)', () => {
		const r = canRebuild({ game: { pin: 'other-pin', bridge: 'bridge-1' }, spec: specWith(1, false) }, running);
		expect(r.ok).toBe(false);
	});

	it('refuses a different bridge', () => {
		const r = canRebuild({ game: { pin: 'pin-1', bridge: 'other-bridge' }, spec: specWith(1, false) }, running);
		expect(r.ok).toBe(false);
	});

	it('refuses a spec with no seed', () => {
		const r = canRebuild({ game: { pin: 'pin-1', bridge: 'bridge-1' }, spec: specWith(undefined, false) }, running);
		expect(r.ok).toBe(false);
	});

	it('allows two humans, this server\'s own pin and bridge, and a seed', () => {
		const r = canRebuild({ game: { pin: 'pin-1', bridge: 'bridge-1' }, spec: specWith(1, false) }, running);
		expect(r).toEqual({ ok: true });
	});
});

describe('an action log written before its header kept the game apart', () => {
	// A `v:2` header, as the recorder wrote it then: the jar's pin and the bridge at the top. Such logs are kept a year.
	const V2_HEADER = '{"t":"header","v":2,"matchId":"m-v2header01","roomId":null,"pin":"p","bridge":"b","server":"s","startedAt":"2026-11-01T00:00:00.000Z","spec":{"seed":7,"seats":[{"name":"Player 1","ai":false,"deck":null},{"name":"Player 2","ai":false,"deck":null}]}}';

	it('is offered for rebuild on the pin and bridge it was played on, and refused on another pin', async () => {
		const dir = join(recordingsDir, 'v2-header');
		mkdirSync(dir, { recursive: true });
		writeFileSync(actionLogPath(dir, 'm-v2header01'), gzipSync(Buffer.from(`${V2_HEADER}\n{"t":"end","endedAt":"2026-11-01T00:10:00.000Z","reason":"game-over"}\n`, 'utf8')));
		const [header] = await readActionLog(dir, 'm-v2header01');
		if (header?.t !== 'header') throw new Error('no header line');
		expect(canRebuildBoolean(header, { pin: 'p', bridge: 'b' })).toBe(true);
		expect(canRebuildBoolean(header, { pin: 'q', bridge: 'b' })).toBe(false);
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
				actionsHeader: { matchId, roomId: 'r', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] }, game: { pin: 'p', bridge: 'b' } },
				publicHeader: { matchId, roomId: 'r', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: { decks: [null, null], art: [] }, startedAt: new Date().toISOString() },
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
			actionsHeader: { matchId, roomId: 'r', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] }, game: { pin: 'p', bridge: 'b' } },
			publicHeader: { matchId, roomId: 'r', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: { decks: [null, null], art: [] }, startedAt: new Date().toISOString() },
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
			actionsHeader: { matchId, roomId: 'r', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] }, game: { pin: 'p', bridge: 'b' } },
			publicHeader: { matchId, roomId: 'r', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: { decks: [null, null], art: [] }, startedAt: new Date().toISOString() },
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
			actionsHeader: { matchId, roomId: 'r', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] }, game: { pin: 'p', bridge: 'b' } },
			publicHeader: { matchId, roomId: 'r', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: { decks: [null, null], art: [] }, startedAt: new Date().toISOString() },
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
			actionsHeader: { matchId, roomId: 'r', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] }, game: { pin: 'p', bridge: 'b' } },
			publicHeader: { matchId, roomId: 'r', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: { decks: [null, null], art: [] }, startedAt: new Date().toISOString() },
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
			actionsHeader: { matchId, roomId: 'r', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] }, game: { pin: 'p', bridge: 'b' } },
			publicHeader: { matchId, roomId: 'r', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: { decks: [null, null], art: [] }, startedAt: new Date().toISOString() },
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

	// The bridge echoes an act before Forge runs it, so the asks a stopped match's last act opened can reach a
	// seat after both boards already show the live run's end. The end line counts the asks each seat was sent live.
	it('a stopped match\'s last act whose asks come after the boards match keeps them: its reveal is shown and closed', async () => {
		const matchId = 'stop-late-ask';
		const dir = join(recordingsDir, matchId);
		mkdirSync(dir, { recursive: true });
		const writer = createMatchRecordingWriter({
			dir,
			matchId,
			actionsHeader: { matchId, roomId: 'r', server: 'test', startedAt: new Date().toISOString(), spec: { seed: 1, seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] }, game: { pin: 'p', bridge: 'b' } },
			publicHeader: { matchId, roomId: 'r', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: { decks: [null, null], art: [] }, startedAt: new Date().toISOString() },
			log: () => {},
		});
		const click = { kind: 'act', method: 'selectCard', card: { kind: 'card', id: 1 }, otherCardViewsToSelect: [], triggerEvent: null } as const;
		writer.actionCmd({ seat: 0, cmd: { t: 'act', seat: 0, frame: click } });
		writer.actionCmd({ seat: 1, cmd: { t: 'act', seat: 1, frame: { kind: 'act', method: 'concede' } } });
		const boards: [string, string] = [boardDigest([opened(0), view(0, false)], 0), boardDigest([opened(1), view(1, false)], 1)];
		await writer.finish({ endedAt: new Date().toISOString(), reason: 'stopped', boards, asks: [2, 0] }, { endedAt: new Date().toISOString(), winner: null });
		rmSync(publicStreamPath(dir, matchId));

		const revealed = { kind: 'ask', callId: 'live-reveal', method: 'getChoices', message: 'Revealed', min: -1, max: -1, choices: [{ key: 'c0', label: 'Lightning Bolt', ref: { kind: 'card', id: 1 } }], selected: [] };
		const next = { kind: 'ask', callId: 'live-next', method: 'showConfirmDialog', message: 'Keep going?', title: '', yesButtonText: 'Yes', noButtonText: 'No', defaultYes: true };
		const host = (_id: string, _spec: MatchSpec, events: { line(l: BridgeLine): void }) => {
			setTimeout(() => {
				events.line(opened(0));
				events.line(opened(1));
				events.line(view(0, false));
				events.line(view(1, false));
				events.line({ t: 'input', seat: 0, open: true, input: 'priority' });
			}, 5);
			return {
				send: (c: BridgeCommand) => {
					if (c.t !== 'act' || c.frame.method !== 'selectCard') return;
					setTimeout(() => {
						events.line({ t: 'applied', seat: 0, seq: 1, input: 'priority', act: c.frame as never });
						events.line({ t: 'input', seat: 0, open: false });
					}, 5);
					// Forge runs the click after its echo: the reveal it opens, and the input after it, come later.
					setTimeout(() => {
						events.line({ t: 'frame', seat: 0, frame: revealed as never });
						events.line({ t: 'frame', seat: 0, frame: next as never });
					}, 200);
				},
				stop: () => {},
			};
		};
		const r = await rebuild(matchId, { recordingsDir: dir, host, log: () => {}, deckCosts, positionBudgetMs: 10_000, running: { pin: 'p', bridge: 'b' } });
		expect(r.ok, r.ok ? '' : r.reason).toBe(true);
		if (!r.ok) return;
		const envs = r.lines.flatMap((l) => (l.t === 'env' ? [l.env as ServerEnvelope] : []));
		expect(envs.filter((e) => e.displayOnly === true).map((e) => (e.frame as { callId?: string }).callId), 'the reveal is shown').toEqual(['live-reveal']);
		expect(envs.filter((e) => e.revealOver !== undefined).map((e) => e.revealOver), 'and closed').toEqual(['live-reveal']);
	}, 20_000);
});

/**
 * Can a match whose public stream has expired be rebuilt from its action log alone
 * (`docs/planning/wave77-2026-10-27.md` §D, `docs/planning/wave78-2026-10-27.md` §A)? Proven here
 * against real Forge, cheapest first; what needs no JVM is in `rebuild.test.ts`:
 *
 * - `currentForge` reads the pin off the jar this server runs.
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
 * - A second such match on scenario `af29-goblin-guide`, whose Goblin Guide makes its defender reveal
 *   the top of his library: the rebuilt watcher stream shows the watchers the same reveals, ends them
 *   at the same frames and says the same messages as the live one did.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { ClientFrameSchema, deltaKey, DELTA_TYPE, type ServerFrame } from '@hadoku/forge-wire';
import { LIBRARY_CARD_COSTS } from '@hadoku/deck/library';
import type { ServerEnvelope } from '@hadoku/shared';

import type { DeckCosts } from '../deck-colors.js';
import type { MatchSpec } from '@hadoku/game-server/play/match-host';
import { jvmHostConfig, liveJvmCount, type JvmHostConfig } from '@hadoku/game-server/play/local-jvm';
import type { BridgeLine } from '../bridge-protocol.js';
import type { ForgeMatchSpec } from '../forge-spec.js';
import { createMatchRegistry } from '../match.js';
import { WATCHER_SEAT } from '../match/forge-session.js';
import { boardDiff, boardDigest, normalisedBoard } from './position.js';
import { deck, finishMulligan, forgeDescribe, forgeJvmHostFactory, inOwnMain, scenarioText, startScenario, waitUntil } from '../scenario.js';
import { COLD_STARTS, queueColdStarts } from '@hadoku/game-server/play/start-queue';
import { foldFrames, type StateFrame, type WireObj } from '../visibility.js';
import { createRecorder, forgePin } from './recorder.js';
import { readLines, type PublicEnvLine } from '@hadoku/game-server/play/recording/writer';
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

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function precon(config: JvmHostConfig, name: string): string {
	return readFileSync(join(config.res, 'quest', 'precons', `${name}.dck`), 'utf8');
}

const recordingsDir = process.env.CARDTABLE_RECORDINGS_DIR ?? join(tmpdir(), 'cardtable-rebuild-test');
mkdirSync(recordingsDir, { recursive: true });

/** The same cost map `deck-colors.ts`'s own `roomDeckCosts` falls back to when no format is given. */
const deckCosts: DeckCosts = () => LIBRARY_CARD_COSTS;

/** A seat's board, from the watcher channel's own frames: tag each as a fake seat-0 bridge line and fold it the same way `position.ts`'s `normalisedBoard` folds a real one. No format-specific copy needed — `isStateLine` already filters to the three state methods. */
const boardOfEnvelopeFrames = (frames: readonly ServerFrame[]): string => normalisedBoard(frames.map((frame) => ({ t: 'frame', seat: 0, frame })) as BridgeLine[], 0);

/** The game log lines a stream's frames carry, as their text, in order. */
const logTexts = (frames: readonly ServerFrame[]): string[] => frames.filter((f) => f.method === 'message' && (f as { log?: unknown }).log !== undefined).map((f) => (f as { message: string }).message);

/**
 * What a watcher stream showed beside the board, each in its own order: its reveals, the reveals it ended, and its
 * messages. A call id reads as the order it was first seen in, because the rebuild's JVM mints its own.
 */
function revealsAndMessages(envelopes: readonly ServerEnvelope[]): Record<'reveals' | 'revealOver' | 'messages', unknown[]> {
	const ids = new Map<string, string>();
	const id = (callId: string): string => {
		if (!ids.has(callId)) ids.set(callId, `call ${ids.size}`);
		return ids.get(callId)!;
	};
	const bare = ({ cursor: _cursor, matchId: _matchId, ...rest }: ServerEnvelope) => ({
		...rest,
		frame: 'callId' in rest.frame ? { ...rest.frame, callId: id(rest.frame.callId as string) } : rest.frame,
		...(rest.revealOver === undefined ? {} : { revealOver: id(rest.revealOver) }),
	});
	return {
		reveals: envelopes.filter((e) => e.displayOnly === true && e.revealOver === undefined).map(bare),
		revealOver: envelopes.filter((e) => e.revealOver !== undefined).map(bare),
		messages: envelopes.filter((e) => e.frame.method === 'message').map(bare),
	};
}

forgeDescribe('canRebuild', (config) => {
	it('currentForge resolves the live jar\'s pin, from its name or its bundle directory', () => {
		const forge = currentForge();
		expect(forge).not.toBeNull();
		// Production names the jar `<pin>.jar`; CI's bundle names it `<pin>/forge.jar` (`forgePin`).
		expect(forge!.pin).toBe(forgePin(config.jar));
		expect(forge!.pin).toMatch(/^[0-9a-f]{40}$/);
		expect(forge!.bridge).toMatch(/^[0-9a-f]{64}$/);
	});
}, { jvm: available });

/* ── a concede is in the log, whoever's input is open: real Forge, one short game a case ────── */

forgeDescribe('a concede Forge runs is echoed as applied, against real Forge', (config) => {
	// The seat holding priority has an input open; its opponent waits on it with none. Forge runs a
	// concede from either, so the log (every act Forge echoed applied) must hold either: one it lacked
	// left its game's rebuild on the board before the concede.
	it.each([
		{ who: 'holding priority', holding: true, input: 'InputPassPriority' },
		{ who: 'waiting on its opponent', holding: false, input: 'none' },
	])('the seat $who concedes: one applied concede, and it lost', async ({ holding, input }) => {
		const s = await startScenario(config, { seed: 20261201, decks: [deck('Mountains', ['40 Mountain']), deck('Islands', ['40 Island'])] });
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

/** The two human seats' names, which no card's text has as a word: the rebuild reads each wherever Forge writes it (`position.ts`). */
const NAMES = ['Alba', 'Brio'] as const;

/**
 * Play `spec` to its `maxTurn`th turn with a crude scripted player, recorded through the REAL recorder, stop it, delete its
 * public stream and rebuild it on a second JVM; then hold the rebuild to the live game's boards, game log, winner and
 * watcher board. Both watcher streams come back, the live one with its seats renamed as the action log names them.
 */
async function playAndRebuild(config: JvmHostConfig, spec: ForgeMatchSpec, maxTurn: number): Promise<{ live: ServerEnvelope[]; rebuilt: ServerEnvelope[] }> {
	// ---- Play a real match, recorded through the REAL recorder (never a hand-rolled copy). ----
	const raw: BridgeLine[] = [];
	let hostSpec: MatchSpec | null = null;
	let lastLineAt = Date.now();
	const sent: { seat: number; envelope: ServerEnvelope }[] = [];
	const liveWatcher: ServerEnvelope[] = [];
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
	const jvmA = queueColdStarts(forgeJvmHostFactory({ ...config, workDir: join(config.workDir, 'a') }, { warm: false, log: () => {} }), COLD_STARTS, () => {});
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
				liveWatcher.push(envelope);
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
	const jvmR = queueColdStarts(forgeJvmHostFactory({ ...config, workDir: join(config.workDir, 'rebuild') }, { warm: false, log: () => {} }), COLD_STARTS, () => {});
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
	if (!result.ok) throw new Error(refusal);

	expect(result.perSeatBoard).toEqual(liveBoard);
	expect(existsSync(publicStreamPath(recordingsDir, matchId))).toBe(true);

	const rebuiltEnvs = result.lines.filter((l): l is PublicEnvLine => l.t === 'env');
	expect(rebuiltEnvs.length).toBeGreaterThan(0);
	const liveLog = logTexts(livePublic);
	expect(liveLog.length, 'the live public stream carries the game log').toBeGreaterThan(0);
	// The action log keeps each human seat as `Player N` (`recorder.ts`'s `anonymousSpec`), so the rebuilt game's text names them so.
	const anonymous = (text: string) => spec.seats.reduce((t, s, i) => t.replaceAll(s.name, `Player ${i + 1}`), text);
	const rebuilt = rebuiltEnvs.map((e) => e.env as ServerEnvelope);
	expect(logTexts(rebuilt.map((e) => e.frame)), 'the rebuilt stream carries the live one\'s game log, in order').toEqual(liveLog.map(anonymous));
	expect(result.lines.find((l) => l.t === 'end'), 'the rebuilt stream names the live one\'s winner, or none').toMatchObject({ winner: liveLines.find((l) => l.t === 'end')?.winner ?? null });
	const liveWatcherBoard = boardOfEnvelopeFrames(liveWatcher.map((e) => e.frame));
	const rebuiltWatcherBoard = boardOfEnvelopeFrames(rebuilt.map((e) => e.frame));
	expect(boardDiff(liveWatcherBoard, rebuiltWatcherBoard), 'the rebuilt watcher stream ends on the live one\'s board').toBe('same');
	return { live: JSON.parse(anonymous(JSON.stringify(liveWatcher))) as ServerEnvelope[], rebuilt };
}

forgeDescribe('rebuild from the action log [nightly]', (config) => {
	afterAll(async () => {
		await waitUntil(() => liveJvmCount() === 0, 'every JVM to exit', 20_000);
	});

	it('rebuilds the same game, and the same watcher stream, from the action log alone', async () => {
		await playAndRebuild(
			config,
			{
				seed: Number(process.env.CARDTABLE_PLAY_SEED ?? 20261027),
				seats: [
					{ name: NAMES[0], ai: false, deck: precon(config, process.env.CARDTABLE_REBUILD_DECK_A ?? 'Spirit Flames') },
					{ name: NAMES[1], ai: false, deck: precon(config, process.env.CARDTABLE_REBUILD_DECK_B ?? 'Decay') },
				],
			},
			Number(process.env.CARDTABLE_REBUILD_TURNS ?? 10),
		);
	}, 900_000);

	it('rebuilds a game that reveals: the watchers are shown the same reveals, ended at the same frames, and the same messages', async () => {
		// Seat 0's Goblin Guide attacks on its turn 1, and its trigger has seat 1 reveal Lightning Bolt off the top of its library.
		const { live, rebuilt } = await playAndRebuild(
			config,
			{
				seed: 20261203,
				scenario: scenarioText('af29-goblin-guide'),
				seats: [
					{ name: NAMES[0], ai: false, deck: deck('Reveals A', ['40 Mountain']) },
					{ name: NAMES[1], ai: false, deck: deck('Reveals B', ['40 Mountain']) },
				],
			},
			3,
		);
		const shown = revealsAndMessages(live);
		console.log(`[rebuild] live watcher stream: ${shown.reveals.length} reveal(s), ${shown.revealOver.length} ended, ${shown.messages.length} message(s)`);
		expect(shown.reveals.length, 'not vacuous: the live watcher stream shows a reveal').toBeGreaterThan(0);
		expect(revealsAndMessages(rebuilt), 'the rebuilt watcher stream shows, ends and says what the live one did').toEqual(shown);
	}, 900_000);
}, { jvm: available, nightly: true });

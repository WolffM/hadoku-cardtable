/**
 * Turn an action log back into a public stream, for a match whose public stream has expired. The
 * action log (`writer.ts`, `v:2`) is every act Forge's bridge echoed as applied, in applied order,
 * plus every reply/abort sent (`recorder.ts` says why an act is logged from its echo, never its
 * send). This file replays it onto a fresh JVM, started through a host factory the CALLER controls
 * (in production the server's queued factory, so a rebuild queues behind real matches:
 * `start-queue.ts`), and after each act waits for ITS OWN `applied` echo before the next.
 *
 * **Why the echo, not a board position, is enough.** Forge can drop a sent act (no input was open)
 * or apply two sent in order in either order (`SeatGuiOffers.java`'s `setPhaseDelayOff` doc,
 * `ActGate`'s doc), so only what was applied is a log of the game. `ActGate` takes a game's acts one
 * at a time, in arrival order, holding one that arrives between two inputs for the next
 * (`BETWEEN_INPUTS_MS`), so an act in this log WAS applied against whatever input was open then.
 * Resending the same acts one at a time, each after the fresh JVM's echo of the last, drives that
 * same gate; a position poll was only ever a proxy for it. The k-th act a seat logged is the k-th
 * `applied` line it gets back, as the k-th reply maps to the k-th ask: a human seat's acts are
 * decoded off one ordered channel (its connection), so neither run reorders them.
 *
 * **The drive talks to a BARE `MatchHost`, never to `createMatchRegistry`/`Match`.** Every command `Match`'s own
 * automation (`auto.ts`'s auto-pass, `onlyAnswer`, `chosenCostConfirm`, in every mode) sent live is already in the
 * action log, logged from the bridge's echo underneath `Match`: a second `Match` on the rebuild's host would send them
 * again, racing the log's own copy. So this file feeds the rebuilt run's raw lines to the watcher channel live play
 * feeds (`../match/watcher-channel.ts`), a channel of its own.
 *
 * **Two mutations never reach this log, and this file cannot replay them**: the bridge's
 * `setTriggerDecision` writes a remembered trigger answer straight into the live `YieldController`,
 * and `setPhaseDelayOff` writes the phase-pacing pref the same way, both past every `IGameController`
 * act the echo covers. No browser act and none of `match.ts`'s automation sends either today; a
 * driver that does needs an echo of its own for it.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { cardName, isBlocking, safeParseServerFrame, type ServerFrame } from '@hadoku/forge-wire';

import { artOf } from '../art.js';
import { seatDeckColors, type DeckCosts } from '../deck-colors.js';
import { winnerSeatFromLosers } from '@hadoku/game-server/play/match/outcome';
import type { MatchHost, MatchHostFactory } from '@hadoku/game-server/play/match-host';
import { jvmHostConfig } from '@hadoku/game-server/play/local-jvm';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
import type { ForgeMatchSpec } from '../forge-spec.js';
import type { StateFrame } from '../visibility.js';
import { createWatcherChannel } from '../match/watcher-channel.js';
import { asReveal, opensAnInput, shownCards } from '../match/forge-frames.js';
import { createArtIds, type ArtCatalog, type ArtIds } from '../art-ids.js';
import { bridgeDigest, forgePin } from './recorder.js';
import { recordingChanged } from '@hadoku/game-server/play/recording/changes';
import { ACTIONS_SUFFIX, PUBLIC_SUFFIX } from '@hadoku/game-server/play/recording/retention';
import { boardDigest, createSeatPosition, normalisedBoard } from './position.js';
import { PUBLIC_VERSION, readActionsHeader, readLines, writeLines, type ActionsCmdLine, type ActionsEndLine, type ActionsHeader, type PublicEndLine, type PublicEnvLine, type PublicHeader } from '@hadoku/game-server/play/recording/writer';
import { BRIDGE_SOURCE } from '../../root.js';

/* ── Contract 1: the two files on disk, narrowed to this file's own needs ──────────────────────
 *
 * `writer.ts` types `ActionsHeader.spec`/`game` and `ActionsCmdLine.cmd` as `unknown` (it does not
 * depend on `host.ts`'s types); this file needs them as the real `MatchSpec`/`RunningForge`/`BridgeCommand`
 * they always are once parsed back — `readActionLog` below is where that trust is taken, same as
 * `http/replays.ts` already takes it reading the very same files.
 */

export type ActionHeaderLine = Omit<ActionsHeader, 'spec' | 'game'> & { spec: ForgeMatchSpec; game: RunningForge };
export type ActionCmdLine = Omit<ActionsCmdLine, 'cmd'> & { cmd: BridgeCommand };
export type ActionEndLine = ActionsEndLine;
export type ActionLogLine = ActionHeaderLine | ActionCmdLine | ActionEndLine;
export type PublicStreamLine = PublicHeader | PublicEnvLine | PublicEndLine;

export function actionLogPath(dir: string, matchId: string): string {
	return join(dir, `${matchId}${ACTIONS_SUFFIX}`);
}

export function publicStreamPath(dir: string, matchId: string): string {
	return join(dir, `${matchId}${PUBLIC_SUFFIX}`);
}

/** An action log's lines, its header decoded (`readActionsHeader`); a first line that is no header it reads is left out. */
export async function readActionLog(dir: string, matchId: string): Promise<ActionLogLine[]> {
	const [first, ...rest] = (await readLines(actionLogPath(dir, matchId))).map((l) => JSON.parse(l) as unknown);
	const header = readActionsHeader(first) as ActionHeaderLine | null;
	return [...(header === null ? [] : [header]), ...(rest as ActionLogLine[])];
}

/**
 * Only the PUBLIC half: the action log already exists (this is what `rebuild` reads it FROM) and
 * must never be touched — `writer.ts`'s `createMatchRecordingWriter` writes both files together as
 * one match's whole recording, which is right for the recorder but wrong here: it would overwrite
 * the real action log with an empty one, since a rebuild never calls its `actionCmd`. Whole or not
 * at all, as every recording is written: a reader never meets half a stream. Its lines are written as
 * given, a header of any version the replay route reads among them.
 */
export async function writePublicStream(dir: string, matchId: string, lines: readonly unknown[]): Promise<void> {
	await writeLines(publicStreamPath(dir, matchId), lines);
	void recordingChanged(dir, matchId);
}

/* ── canRebuild ──────────────────────────────────────────────────────────────────────────────── */

export interface RunningForge {
	pin: string | null;
	bridge: string;
}

/** This server's own Forge identity, via `recorder.ts`'s `forgePin`/`bridgeDigest` — the same two facts the header line records, computed the same way the recorder computes them for its own identity. */
export function currentForge(env: NodeJS.ProcessEnv = process.env): RunningForge | null {
	const available = jvmHostConfig(BRIDGE_SOURCE, env);
	if (!available.ok) return null;
	return { pin: forgePin(available.config.jar), bridge: bridgeDigest(available.config.bridgeSource) };
}

export type CanRebuildResult = { ok: true } | { ok: false; reason: string };

/**
 * True only when: every seat is human (the AI never decides in a replay, and an AI seat's
 * decisions are not commands, so they are not in the log); the header's game's `pin` and `bridge` match
 * this server's own (never when either is unknown — an unpinned jar proves nothing); and the spec
 * carries a seed. Otherwise false, with the reason.
 */
export function canRebuild(header: Pick<ActionHeaderLine, 'game' | 'spec'>, running: RunningForge | null = currentForge()): CanRebuildResult {
	if (header.spec.seats.some((s) => s.ai)) {
		return { ok: false, reason: 'a seat is AI: the AI never decides in a replay, and an AI seat has no commands in the log to rebuild from' };
	}
	if (running === null) return { ok: false, reason: 'Forge is not available on this server (CARDTABLE_FORGE_JAR/CARDTABLE_FORGE_RES)' };
	const { pin, bridge } = header.game;
	if (pin === null || running.pin === null) return { ok: false, reason: 'the jar is not pinned (an unpinned jar proves nothing about identity)' };
	if (pin !== running.pin) return { ok: false, reason: `played on a different Forge jar (log ${pin}, running ${running.pin})` };
	if (bridge !== running.bridge) return { ok: false, reason: `played on a different bridge (log ${bridge}, running ${running.bridge})` };
	if (header.spec.seed === undefined) return { ok: false, reason: 'the spec has no seed' };
	return { ok: true };
}

/* ── rebuild ─────────────────────────────────────────────────────────────────────────────────── */

export interface RebuildDeps {
	recordingsDir: string;
	/** The match host factory to start the rebuild's JVM through — in production, the server's own queued factory (`start-queue.ts`), so a rebuild queues behind real matches and never ahead of them. */
	host: MatchHostFactory<BridgeLine, BridgeCommand>;
	log: (entry: Record<string, unknown>) => void;
	/** Folds a seat's deck into its colours for the public header's `decks` — same dep, same shape, as `recorder.ts`'s own `RecorderDeps.deckCosts`. */
	deckCosts: DeckCosts;
	/** What each face's art id is decided from (`../art-ids.ts`), as the live match does. */
	catalog?: ArtCatalog | null;
	/** Default 30 s: how long an act may go un-applied, or a reply's ask unavailable, before the rebuild gives up. */
	positionBudgetMs?: number;
	/** Override for a test; defaults to `currentForge()`. */
	running?: RunningForge | null;
}

export type RebuildOutcome =
	| { ok: true; header: PublicHeader; lines: PublicStreamLine[]; perSeatBoard: [string, string] }
	| { ok: false; reason: string; rebuiltBoards?: [string, string] };

export const commandSeat = (c: BridgeCommand): number | null => ('seat' in c ? c.seat : null);

/** This seat's own player id, from its `openView` line — null until it has one. */
function playerIdOf(lines: readonly BridgeLine[], seat: number): number | null {
	for (const l of lines) {
		if (l.t === 'frame' && l.seat === seat && (l.frame as { method?: string }).method === 'openView') {
			return (l.frame as { payload: { myPlayers: number[] } }).payload.myPlayers[0] ?? null;
		}
	}
	return null;
}

/**
 * The watcher channel's stream from a RAW bridge-line timeline (this file's header says why no `Match`): every seat's
 * lines, fed to the channel as `forge-session.ts` feeds it live, each envelope at its line's time. A reveal is shown to
 * the watchers, as live, unless a choice is flagged to follow it, and is over at its seat's next input.
 */
export function watcherStreamOf(matchId: string, spec: ForgeMatchSpec, timeline: readonly { line: BridgeLine; at: number }[], art: ArtIds): PublicEnvLine[] {
	const envs: PublicEnvLine[] = [];
	let at = 0;
	const seats = spec.seats.map((s) => ({ ai: s.ai, playerId: null as number | null }));
	const reveals = new Map<number, string>();
	// A rebuild has no live epoch to resync against, so it mints its own, scoped to this matchId: the
	// cursor only has to be internally consistent for a stream nothing resumes.
	const channel = createWatcherChannel({ matchId, epoch: `rebuild:${matchId}`, art, seats: () => seats, emit: (env) => envs.push({ t: 'env', at, env }) });
	const nameOf = (ref: { kind: string; id: number }) => (ref.kind === 'card' ? cardName(channel.board, ref.id) : null) ?? `${ref.kind} #${ref.id}`;
	for (const { line: l, at: lineAt } of timeline) {
		at = lineAt;
		if (l.t === 'log') channel.log(l);
		if (l.t === 'log-truncated') channel.cut(l.keep);
		const finish = l.t === 'gameover' ? ({ kind: 'notify', method: 'finishGame', ...(l.losers === undefined ? {} : { losers: l.losers }), ...(l.lost === undefined ? {} : { lost: l.lost }) } as ServerFrame) : null;
		if (finish !== null) seats.forEach((_, seat) => channel.tell(seat, finish));
		const parsed = l.t === 'frame' ? safeParseServerFrame(l.frame) : null;
		if (l.t !== 'frame' || parsed?.ok !== true) continue;
		const frame = parsed.value;
		if (frame.method === 'openView') seats[l.seat]!.playerId = (frame as unknown as Extract<StateFrame, { method: 'openView' }>).payload.myPlayers[0] ?? null;
		if (frame.kind === 'ask' && isBlocking(frame.method)) channel.shown(l.seat, shownCards(frame));
		const reveal = frame.kind !== 'ask' || !isBlocking(frame.method) || (frame.method === 'getChoices' && frame.choiceFollows === true) ? null : asReveal(frame, nameOf);
		if (reveal !== null) {
			channel.tell(l.seat, reveal, reveal.staysVisible === false ? { displayOnly: true, forceNotice: true } : { displayOnly: true });
			reveals.set(l.seat, reveal.callId);
			continue;
		}
		const open = reveals.get(l.seat);
		if (open !== undefined && opensAnInput(frame)) {
			reveals.delete(l.seat);
			channel.revealOver(open);
		}
		channel.tell(l.seat, frame);
	}
	channel.release();
	return envs;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** One rebuild at a time per server: later callers queue behind the one in flight. */
let serial: Promise<unknown> = Promise.resolve();

export function rebuild(matchId: string, deps: RebuildDeps): Promise<RebuildOutcome> {
	const turn = serial.then(() => doRebuild(matchId, deps));
	serial = turn.catch(() => undefined);
	return turn;
}

async function doRebuild(matchId: string, deps: RebuildDeps): Promise<RebuildOutcome> {
	const path = actionLogPath(deps.recordingsDir, matchId);
	if (!existsSync(path)) return { ok: false, reason: `no action log for ${matchId}` };
	const lines = await readActionLog(deps.recordingsDir, matchId);
	const header = lines[0];
	if (header === undefined || header.t !== 'header') return { ok: false, reason: 'action log has no header line' };

	const check = canRebuild(header, deps.running ?? currentForge());
	if (!check.ok) {
		deps.log({ evt: 'rebuild-refused', matchId, reason: check.reason });
		return check;
	}

	const cmds = lines.filter((l): l is ActionCmdLine => l.t === 'cmd');
	// Each reply/abort's ordinal among that seat's replies, and each act's ordinal among that
	// seat's acts — both computed from the log alone: the k-th of either this seat ever sent in
	// the ORIGINAL run is the k-th the rebuild's OWN run gets back (the k-th ask it opens, the
	// k-th act it applies), even though the new JVM mints its own callIds and this JVM's `applied`
	// lines start their own `seq` from scratch. See this file's own header for why that ordinal
	// correspondence holds.
	const replyOrdinal: number[] = [];
	const actOrdinal: number[] = [];
	// How many of each seat's asks the log answers: the rebuilt run's asks past these, it lets go itself.
	const answered: [number, number] = [0, 0];
	{
		const seenReply = new Map<number, number>();
		const seenAct = new Map<number, number>();
		for (const c of cmds) {
			const seat = commandSeat(c.cmd);
			if (seat !== null && (c.cmd.t === 'reply' || c.cmd.t === 'abort')) {
				const k = seenReply.get(seat) ?? 0;
				replyOrdinal.push(k);
				actOrdinal.push(-1);
				seenReply.set(seat, k + 1);
			} else if (seat !== null && c.cmd.t === 'act') {
				const k = seenAct.get(seat) ?? 0;
				actOrdinal.push(k);
				replyOrdinal.push(-1);
				seenAct.set(seat, k + 1);
			} else {
				replyOrdinal.push(-1);
				actOrdinal.push(-1);
			}
		}
		answered[0] = seenReply.get(0) ?? 0;
		answered[1] = seenReply.get(1) ?? 0;
	}

	const raw: BridgeLine[] = [];
	const timeline: { line: BridgeLine; at: number }[] = [];
	// How many `applied` lines this seat's rebuilt run has seen so far — incremental, not a rescan
	// of `raw` per poll, for the same O(lines) reason `position.ts`'s own doc gives for folding a
	// board incrementally rather than from scratch every time.
	const appliedCount: [number, number] = [0, 0];
	// The ask callIds each seat has been sent, in order, counted the same way.
	const asks: [string[], string[]] = [[], []];
	// Does this seat HAVE an open input right now (`SeatController.java`'s `SeatController
	// .emitInputState`, a second `InputQueue` observer)? Gates every send, acts and the first one
	// alike: a seat's `IGameController` is wired only once Forge's match-start runnable has
	// actually run, which races this host's own `ready` line by milliseconds — sending the first
	// command before that hit "no game controller yet" server-side, found live — and `ActGate`'s
	// own hold for an act sent between two inputs (`ActGate`'s `BETWEEN_INPUTS_MS`, 5 s)
	// is a wall-clock decision whose outcome (apply to whatever opens next vs. silently drop) a
	// resend-on-timeout cannot safely undo: a held act applied right as the resend lands is a
	// silent double-act — found live, on a claw, a real board divergence with no "diverged" note
	// at all. Waiting for this instead of sending into the gap means `ActGate` never has anything
	// to hold or drop for an act this file sends.
	const seatOpen: [boolean, boolean] = [false, false];
	// Is this seat's game controller wired: Forge's client wires it on `openView` before the bridge's seat is shown it
	// (`GameClientHandler.beforeCall`). A concede needs no input of its own (`SeatGui.java`'s `actOnUi` sends it at
	// once, and Forge runs it whatever the seat is waiting on, even with no input of the seat's ever open), only that.
	const wired: [boolean, boolean] = [false, false];
	// Each seat's last `undo` line and how many rewinds Forge has done for it: a logged rewind is sent at the
	// rebuilt run's own history (its `version` is the live run's), once the seat can take an action back.
	const undoAt: [{ can: boolean; version: number } | null, { can: boolean; version: number } | null] = [null, null];
	const rewound: [number, number] = [0, 0];
	// A `rewind` line answers the request; Forge restores later, on its game thread, and says so with `rewound`.
	// A rewind sent before the last one restored, or read off an `undo` line from before that restore, finds the
	// history mid-change: so each waits for every restore owed and an `undo` line after the latest
	// (`undoAfter`, the restore count when the seat's last `undo` line came).
	let restores = 0;
	let rewindsSent = 0;
	const undoAfter: [number, number] = [-1, -1];
	// Each seat's rebuilt board as it goes, the same fold the recorder kept of the live one (`createSeatPosition`).
	const positions = [createSeatPosition(0), createSeatPosition(1)] as const;
	let exited: string | null = null;
	const t0 = Date.now();

	let host: MatchHost<BridgeCommand>;
	try {
		host = deps.host(`${matchId}-rebuild-${Date.now()}`, header.spec, {
			line: (l) => {
				raw.push(l);
				timeline.push({ line: l, at: Date.now() - t0 });
				if (l.t === 'applied') appliedCount[l.seat]!++;
				const ask = l.t === 'frame' ? (l.frame as { kind?: string; callId?: string }) : null;
				if (l.t === 'frame' && ask?.kind === 'ask' && ask.callId !== undefined) asks[l.seat]!.push(ask.callId);
				if (l.t === 'input') seatOpen[l.seat] = l.open;
				if (l.t === 'frame' && (l.frame as { method?: string }).method === 'openView') wired[l.seat] = true;
				if (l.t === 'undo') {
					undoAt[l.seat] = { can: l.can, version: l.version };
					undoAfter[l.seat] = restores;
				}
				if (l.t === 'rewind' && l.ok) rewound[l.seat]!++;
				if (l.t === 'rewound') restores++;
				positions[0].push(l);
				positions[1].push(l);
			},
			exit: (reason) => {
				exited = reason;
			},
			log: deps.log,
		});
	} catch (err) {
		return { ok: false, reason: `the host factory threw: ${(err as Error).message}` };
	}

	const budget = deps.positionBudgetMs ?? 30_000;
	const end = lines.find((l): l is Extract<typeof l, { t: 'end' }> => l.t === 'end');
	// The live run's own final boards (the end line's), which the rebuild must arrive at.
	const recorded = end?.boards;
	// A match that ended on its own game over told its watchers everything to its JVM's exit. One stopped was told
	// nothing from the stop on: the registry lets go of it at once (`match.ts`'s `ended`), and the game over the
	// stop's concede leads to is ignored, so its seats, its watchers and its recording are left winnerless.
	const stopped = end?.reason !== 'game-over';
	// Stopping a match concedes for its seats (`match.ts`'s `concedeCommand`) and then ends the JVM: Forge can
	// apply that concede, and the log keep it, while the board it led to never reached the live run before the
	// end — for every seat, or for some (`PlayBridge.java`'s `startMatch` closes each seat's client once the game
	// is over, whatever that seat's screen has yet to receive). Such a trailing concede is the live run's teardown,
	// not its game: a seat the rebuild already shows on its live final board before it is settled there, and once
	// every seat is, it is not sent. Every command before it is, and a concede some live board shows is too.
	// A held seat's board is the one it was held on: whatever the concede does to it after is not the live game's, nor
	// what the stopped live match told its watchers of that seat from then (`at`), nor anything from the stop on (`teardownAt`).
	const heldBeforeTeardown: [{ board: string; at: number } | null, { board: string; at: number } | null] = [null, null];
	let teardownAt = Infinity;
	const atRecorded = (seat: 0 | 1) => recorded !== undefined && positions[seat].digest() === recorded[seat];
	const seatSettled = (seat: 0 | 1) => heldBeforeTeardown[seat] !== null || atRecorded(seat);
	const reachedRecorded = () => recorded !== undefined && seatSettled(0) && seatSettled(1);
	// Forge runs an act after the bridge echoes it, so the asks a stopped match's last act opened can come after the
	// boards already match: each seat waits for as many asks as the live run sent it (an older log counts none).
	const askedLive = end?.asks;
	const askedAsLive = () => askedLive === undefined || (asks[0].length >= askedLive[0] && asks[1].length >= askedLive[1]);
	const trailingConcede = (from: number) => cmds.slice(from).every(({ cmd: x }) => x.t === 'act' && (x.frame as { method?: string }).method === 'concede');
	let diverged: string | null = null;
	let i = 0;
	while (i < cmds.length) {
		const c = cmds[i]!;
		const cmd = c.cmd;
		const seat = commandSeat(cmd);

		if (cmd.t === 'act' && seat !== null) {
			const k = actOrdinal[i]!;
			const deadline = Date.now() + budget;
			// Never send into the gap: wait for this seat's own open input first, so `ActGate` has
			// nothing to hold or drop for this act at all. A concede waits for none: one from a seat
			// waiting on its opponent, or parked on an ask, is the live run's too.
			const concede = (cmd.frame as { method?: string }).method === 'concede';
			const ready = () => (concede ? wired : seatOpen)[seat]!;
			while (exited === null && Date.now() < deadline && !ready()) await sleep(10);
			if (exited !== null || !ready()) {
				diverged = exited !== null
					? `the rebuild's JVM exited before seat ${seat} ever had an open input for act #${k} (command ${i}): ${exited}`
					: `command ${i}: seat ${seat} never had an open input within the budget (its game controller never wired, or nothing ever opened for it)`;
				break;
			}
			if (trailingConcede(i)) {
				const boardDeadline = Date.now() + Math.min(budget, 5_000);
				while (exited === null && Date.now() < boardDeadline && !(reachedRecorded() && askedAsLive())) await sleep(10);
				for (const s of [0, 1] as const) if (heldBeforeTeardown[s] === null && atRecorded(s)) heldBeforeTeardown[s] = { board: positions[s].digest(), at: timeline.length };
				if (reachedRecorded()) break;
			}
			host.send(cmd);
			// Stopping a match concedes, then lets go of every ask a seat is parked on, inside the JVM and
			// unlogged (`PlayBridge.java`'s `endGame`): an ask the log never answers is let go here too, in
			// that order, or the concede waits for good behind the seat's own act that opened it.
			if (concede && trailingConcede(i)) {
				if (stopped) teardownAt = Math.min(teardownAt, timeline.length);
				for (const s of [0, 1] as const) {
					for (const callId of asks[s].slice(answered[s])) host.send({ t: 'abort', seat: s, callId, reason: 'cancelled' });
					answered[s] = Math.max(answered[s], asks[s].length);
				}
			}
			// Then wait for THIS act's own applied echo — never the next command blind. An act
			// Forge drops is never echoed, so a missing echo now (the input WAS open the instant
			// this was sent) is a genuine divergence, not a slow Forge.
			while (exited === null && Date.now() < deadline && appliedCount[seat]! <= k) await sleep(10);
			if (exited !== null || appliedCount[seat]! <= k) {
				diverged = exited !== null
					? `the rebuild's JVM exited before seat ${seat}'s act #${k} (command ${i}) was ever applied: ${exited}`
					: `command ${i} (act, seat ${seat}) was sent with an open input but never applied within the budget`;
				break;
			}
			i++;
			continue;
		}

		if (cmd.t === 'rewind') {
			const deadline = Date.now() + budget;
			const done = rewound[cmd.seat]!;
			const ready = (): boolean => restores >= rewindsSent && undoAfter[cmd.seat] === restores && undoAt[cmd.seat]?.can === true;
			while (exited === null && Date.now() < deadline && !ready()) await sleep(10);
			const at = undoAt[cmd.seat];
			if (exited !== null || !ready() || at === null) {
				diverged = `command ${i}: seat ${cmd.seat} never had an action to take back for its rewind`;
				break;
			}
			host.send({ t: 'rewind', seat: cmd.seat, version: at.version });
			rewindsSent++;
			while (exited === null && Date.now() < deadline && rewound[cmd.seat]! <= done) await sleep(10);
			if (exited !== null || rewound[cmd.seat]! <= done) {
				diverged = `command ${i}: seat ${cmd.seat}'s rewind was never done`;
				break;
			}
			i++;
			continue;
		}

		let out: BridgeCommand = cmd;
		if ((cmd.t === 'reply' || cmd.t === 'abort') && seat !== null) {
			// A reply answers a SPECIFIC already-open ask, so that ask (by ordinal) is what it waits
			// for: a reply has no `applied` echo of its own (it answers Forge's ask/reply plumbing,
			// never an `IGameController` act).
			const k = replyOrdinal[i]!;
			const deadline = Date.now() + budget;
			while (exited === null && Date.now() < deadline && asks[seat]![k] === undefined) await sleep(20);
			const mapped = asks[seat]![k];
			if (mapped === undefined) {
				diverged = exited !== null
					? `the rebuild's JVM exited before seat ${seat} got ask #${k} for command ${i}: ${exited}`
					: `command ${i}: the rebuild has no ask #${k} for seat ${seat} to answer`;
				break;
			}
			out = { ...cmd, callId: mapped } as BridgeCommand;
		}
		host.send(out);
		i++;
	}

	// Every command is in: Forge still has to play out the last of them. Settle on the live run's own final
	// boards, not on a quiet spell: a quiet spell is a wall-clock guess that a cold or loaded JVM breaks (a log
	// with no commands at all settled inside the JVM's boot and was refused as an empty board, found on a claw).
	// A rebuild that never reaches them within the budget is refused below with what it did reach.
	if (diverged === null && recorded !== undefined) {
		const settleDeadline = Date.now() + budget;
		while (exited === null && Date.now() < settleDeadline && !reachedRecorded()) await sleep(50);
	}
	// The run as it stood when it settled: anything Forge sends while it is stopped is not the live game's.
	const settledLines = raw.length;
	const settledTimeline = timeline.length;

	const endedAt = new Date().toISOString();
	host.stop();

	if (diverged !== null) {
		deps.log({ evt: 'rebuild-diverged', matchId, reason: diverged });
		return { ok: false, reason: diverged };
	}

	// What the live watchers were told: nothing from the stop on, and nothing of a held seat's board from its hold.
	const told = timeline.slice(0, Math.min(settledTimeline, teardownAt)).filter(({ line: l }, i) => l.t !== 'frame' || i < (heldBeforeTeardown[l.seat as 0 | 1]?.at ?? Infinity));
	const allSeats = header.spec.seats.map((_, seat) => ({ seat, playerId: playerIdOf(raw, seat) }));
	const gameoverLine = told.map(({ line }) => line).find((l): l is Extract<BridgeLine, { t: 'gameover' }> => l.t === 'gameover');
	const winnerSeat = gameoverLine === undefined ? null : winnerSeatFromLosers(allSeats, gameoverLine.losers);

	// The pins the match drew with, from its header (`ForgeSeatSpec.artPins`): the replay draws what the match drew.
	const art = createArtIds(deps.catalog ?? null, header.spec.seats.map((seat) => seat.deck), header.spec.seats);
	const envs = watcherStreamOf(matchId, header.spec, told, art);

	const publicHeader: PublicHeader = {
		t: 'header',
		v: PUBLIC_VERSION,
		matchId: header.matchId,
		roomId: header.roomId,
		seats: header.spec.seats.map(({ name, ai }) => ({ name, ai })),
		game: { decks: [0, 1].map((seat) => seatDeckColors(header.spec, seat, deps.deckCosts)), art: artOf(header.spec, art) },
		startedAt: header.startedAt,
	};
	// Its roster, so a replay knows which Forge player each seat is and names them (`GET /replays/:id/people`).
	const publicEnd: PublicEndLine = { t: 'end', endedAt, winner: winnerSeat, seats: allSeats.map(({ seat, playerId }) => ({ seat, claimed: !header.spec.seats[seat]!.ai, playerId })) };
	const outLines: PublicStreamLine[] = [publicHeader, ...envs, publicEnd];
	// Once, over the finished rebuild's own raw lines — never per command polled, unlike `v:1`'s
	// gating use of the same fold (see `position.ts`'s own doc on why that distinction matters).
	const settled = raw.slice(0, settledLines);
	const perSeatBoard: [string, string] = [heldBeforeTeardown[0]?.board ?? boardDigest(settled, 0), heldBeforeTeardown[1]?.board ?? boardDigest(settled, 1)];
	// The log does not reproduce every game (a rebuild can finish clean and still differ). One that
	// misses the live run's own final boards is refused, never written or served; a log without them
	// cannot be checked, so it is refused too.
	const matches = (seat: 0 | 1) => recorded?.[seat] === perSeatBoard[seat];
	if (recorded === undefined || !matches(0) || !matches(1)) {
		const differing = ([0, 1] as const).filter((seat) => !matches(seat));
		const reason =
			recorded === undefined
				? 'the log records no final boards to check a rebuild against'
				: `the rebuilt game ended on a different board than the live one (seat ${differing.join(' and ')}: recorded ${differing.map((s) => recorded[s]!.slice(0, 12)).join('/')}, rebuilt ${differing.map((s) => perSeatBoard[s]!.slice(0, 12)).join('/')})`;
		deps.log({ evt: 'rebuild-mismatch', matchId, recorded: recorded ?? null, rebuilt: perSeatBoard });
		// The boards themselves, not their digests, so a caller holding the live run's lines can say what differed (`normalisedBoard`).
		return { ok: false, reason, rebuiltBoards: [normalisedBoard(settled, 0), normalisedBoard(settled, 1)] };
	}
	await writePublicStream(deps.recordingsDir, matchId, outLines);
	deps.log({ evt: 'rebuild-ok', matchId, commands: cmds.length, envelopes: envs.length, perSeatBoard });
	return { ok: true, header: publicHeader, lines: outLines, perSeatBoard };
}

/* ── index.ts's own wiring shape ─────────────────────────────────────────────────────────────
 *
 * `http/replays.ts`'s `ReplaysDeps.canRebuild`/`rebuild` are a plain boolean and a narrower
 * result (`{header,envs,end}|null`) than this file's own richer `CanRebuildResult`/
 * `RebuildOutcome` — these two adapt one to the other, so `index.ts`'s own wiring is just passing
 * them through, with every cast and shape change kept here rather than there.
 */

/** `ReplaysDeps.canRebuild`'s exact shape. Its decoded header's `game` and `spec` are `unknown` there (it depends on nothing above the wire); this file's own `readActionLog` already takes the same trust that they are really a `RunningForge` and a `ForgeMatchSpec`. */
export function canRebuildBoolean(header: Pick<ActionsHeader, 'game' | 'spec'>, running: RunningForge | null = currentForge()): boolean {
	return canRebuild({ game: header.game as RunningForge, spec: header.spec as ForgeMatchSpec }, running).ok;
}

/** `ReplaysDeps.rebuild`'s exact shape. */
export async function rebuildForReplays(matchId: string, deps: RebuildDeps): Promise<{ header: PublicHeader; envs: { at: number; env: unknown }[]; end: PublicEndLine } | null> {
	const result = await rebuild(matchId, deps);
	if (!result.ok) return null;
	const envs = result.lines.filter((l): l is PublicEnvLine => l.t === 'env').map((l) => ({ at: l.at, env: l.env }));
	const end = result.lines.find((l): l is PublicEndLine => l.t === 'end')!;
	return { header: result.header, envs, end };
}

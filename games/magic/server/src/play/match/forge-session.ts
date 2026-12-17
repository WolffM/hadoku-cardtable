/**
 * Forge's half of a match (`play/match.ts`'s `Match` is this under a {@link MatchShell}): one game's
 * stream in, one projected stream per seat out — the frame and act loops and the game's lifecycle.
 * Each seat's state and the roster are `seat-state.ts`'s, the server's own answers `autopilot.ts`'s,
 * a window's two halves `window-pairing.ts`'s, the game log `game-log.ts`'s and the watchers'
 * stream `watcher-channel.ts`'s. What this reads and moves of the shell is {@link ShellView}.
 */

import { randomBytes } from 'node:crypto';
import {
	CHECKED_ACTS,
	isBlocking,
	isPriorityPrompt,
	isTierC,
	safeParseServerEnvelope,
	safeParseServerFrame,
	STALE_ACT,
	WINDOW_FRAMES,
	type ChoiceOption,
	type ClientFrame,
	type ParseOutcome,
	type ServerFrame,
	type TriggerDecision,
	cardName,
	deltaKey,
	DELTA_TYPE,
	idsOf,
} from '@hadoku/forge-wire';
import { type RememberedTrigger, type StopPhase, type MatchSnapshot, type SeatIdentity, type TableGameLive, type WireCursor } from '@hadoku/shared';
import { answerability, forcedSet, owing } from '../auto.js';
import type { StopWindow } from '../prompt-facts.js';
import { DEFAULT_STOP_POLICY, type StopPolicy } from '../stop-policy.js';
import { answerPending, digAnswer, pendingOrders, restOrder } from '../arrange.js';
import { firstEachType, nextEachType } from '../each-type.js';
import { firstMode, nextMode } from '../modes.js';
import { sameTargetAct } from '../trigger-targets.js';
import { createArtIds, type ArtIds } from '../art-ids.js';
import { fallbackFor } from '../unparsed.js';
import type { MatchHost } from '@hadoku/game-server/play/match-host';
import type { ForgeMatchSpec } from '../forge-spec.js';
import { type BridgeCommand, type BridgeLine } from '../bridge-protocol.js';
import type { GameSession } from '@hadoku/game-server/play/game-adapter';
import type { MatchDeps, SeatSpecWithIdentity } from '../match.js';
import { type ClientOutcome, type MatchShell } from '@hadoku/game-server/play/match/shell';
import {
	ANSWER_SILENCE_MS,
	answersAnInput,
	askGist,
	asReveal,
	barForgeKept,
	type ButtonsFrame,
	choiceCardIds,
	forgeAct,
	frameGist,
	type FrameLogEntry,
	FRAMES_RING_SIZE,
	INPUT_ACTS,
	isCardSubset,
	isRefusal,
	LOOK_HOLD_FLUSH_MS,
	MATCH_ENDED_TITLE,
	opensAnInput,
	PENDING_REVEAL_CHOICE_MS,
	type ProbeResult,
	type PromptFrame,
	type RevealFrame,
	sameCardSet,
	showsAWindow,
	shownCards,
	TRACE_FRAMES,
	type WireSend,
} from './forge-frames.js';
import { createWatcherChannel, type RevealMark, type WatcherChannel } from './watcher-channel.js';
import { newSeat, Roster, waitingOnFor, type RosterSession, type SeatState } from './seat-state.js';
import { Autopilot, type AutopilotSession } from './autopilot.js';
import { WindowPairing, type WindowPairingSession } from './window-pairing.js';
import { GameLog, type GameLogSession } from './game-log.js';

import { createPlayTally, type PlayTally } from '../../stats/facts.js';
import { faceUpOnBattlefield, type ObjTable, type StateFrame, type WireObj } from '../visibility.js';

/**
 * How long an input act may go with nothing at all back for its seat before
 * the server asks the bridge to re-send that seat's pending asks
 * ({@link armActWatch}). Forge's act gate holds a click made between two
 * inputs for 5 s before it lets it go, so a held-then-delivered click answers
 * well inside this; a click that gets nothing in twice that long is a click
 * queued behind a game thread parked on a question.
 */
export const ACT_SILENCE_MS = 10_000;


/**
 * The asks an abort may close: for these the bridge answers Forge with the
 * ask's own default, never a null (`SeatGui.java`'s `showConfirmDialog`
 * :1407, `showOptionDialog` :1421, `confirm` :1448). Every other ask returns
 * null on an abort, and a null is an answer many Forge effects do not check.
 */
const ABORT_SAFE: ReadonlySet<string> = new Set(['showConfirmDialog', 'showOptionDialog', 'confirm']);

/**
 * The "seat" the watcher channel is emitted on (the party request in
 * `docs/requests/WATCHPARTY_SEATS_AND_SPECTATORS.md`). Not a seat: nobody
 * holds it, nothing is read from it, and `fromClient` and every other
 * seat-taking method refuse it as `no-such-seat`. It exists so the one
 * `emit(seat, envelope)` dependency can carry the shared watcher projection to
 * every socket that joined with no seat of its own, and `SKIP` the rest.
 */
export const WATCHER_SEAT = -1;

/**
 * The shell's members a Forge game reads or moves: its status, its clock, the replay gag, the host
 * its acts go out on.
 *
 * `clockGrace` is OPTIONAL and intersected in, rather than picked from `MatchShell`: the new-game
 * clock grace is Magic's own rule (`match.ts`'s `Match.clockGrace`), not a generic match concept —
 * `MatchShell` (`packages/game-server`, platform) carries no such method, and it should not, so
 * this stays the seam where a Magic-only fact reaches a Magic-only reader without widening the
 * platform base class for one game's rule.
 */
type ShellView = Pick<
	MatchShell<BridgeLine, BridgeCommand>,
	'status' | 'failure' | 'replaying' | 'host' | 'concededBy' | 'clock' | 'runningWaiters' | 'syncClock' | 'watchConcede' | 'noteActivity' | 'tellRestart' | 'undoMoved' | 'armRejoinGrace' | 'fail'
> & { clockGrace?(seat: number): boolean };

export class ForgeSession implements GameSession<BridgeLine, BridgeCommand>, RosterSession, AutopilotSession, WindowPairingSession, GameLogSession {
	readonly id: string;
	readonly epoch: string;
	readonly seats: SeatState[];
	/** The game's per-player counts (`stats/facts.ts`), off the watcher source's board, kept through the history's compactions. */
	readonly tally: PlayTally = createPlayTally();
	/** Each seat's last `undo` line from the bridge: whether it can take an action back, and the history it would rewind. */
	private readonly undo = new Map<number, { can: boolean; version: number }>();
	/** The heap the game's undo history pinned at its last `undo` line, in bytes. */
	private undoHeld = 0;
	/**
	 * Seats whose undo is under way: from the `rewind` the opponent allowed until the seat is shown a prompt or acts.
	 * Every priority the server would pass for such a seat is a checkpoint it never saw ({@link rewindPast}).
	 */
	private readonly rewinding = new Set<number>();
	/** Seats with a `deeper` step sent and unanswered: a refusal is the pass that step stood in for. */
	private readonly deeperSent = new Set<number>();
	readonly deps: MatchDeps;
	readonly now: () => number;
	readonly spec: ForgeMatchSpec;
	/** What this game reads and moves of the match it runs in. */
	readonly shell: ShellView;
	/** What each seat is waiting on, and what every seat is told of the others (`seat-state.ts`). */
	private readonly roster = new Roster(this);
	/** The server's own answers for a seat (`autopilot.ts`). */
	private readonly autopilot = new Autopilot(this);
	/** A Forge window's two halves, decided as one before the seat sees either (`window-pairing.ts`). */
	private readonly pairing = new WindowPairing(this, this.autopilot);
	/** Forge's game log, to every seat in its own words (`game-log.ts`). */
	private readonly gameLog = new GameLog(this);

	constructor(id: string, epoch: string, spec: ForgeMatchSpec, deps: MatchDeps, shell: ShellView) {
		this.id = id;
		this.epoch = epoch;
		this.deps = deps;
		this.now = deps.now ?? Date.now;
		this.spec = spec;
		this.shell = shell;
		this.art = createArtIds(deps.catalog ?? null, spec.seats.map((s) => s.deck), spec.seats);
		this.watcher = createWatcherChannel({ matchId: id, epoch, art: this.art, seats: () => this.seats, emit: (envelope) => deps.emit(WATCHER_SEAT, envelope), hold: this.gameLog.logLimit });
		this.seats = spec.seats.map((s, seat) => newSeat(seat, s as SeatSpecWithIdentity, this.art, deps.stopPolicy ?? DEFAULT_STOP_POLICY));
	}

	/**
	 * Frames Forge sent that forge-wire refused, dropped and logged: every prompt, ask and small frame it refuses,
	 * and a live state frame only when its envelope is refused or it falls on a sample ({@link parseFrame}).
	 */
	invalidFrames = 0;
	/** Each seat's live state frames so far, by `seat method`: what {@link parseFrame} samples on. */
	private readonly stateFramesSeen = new Map<string, number>();
	/**
	 * The id of the input each window frame was shown for (the bridge's `frame` line `input`), keyed on
	 * the line's raw frame and on the frame parsed from it: the envelope carries it to the seat
	 * ({@link emit}), and the seat's act names it back for the bridge to check (#40).
	 */
	private readonly inputOfRaw = new WeakMap<object, number>();
	private readonly inputOfFrame = new WeakMap<object, number>();
	/** What every socket with no seat of its own is sent (`watcher-channel.ts`), fed from what the seats are told. */
	readonly watcher: WatcherChannel;
	/** Which Scryfall id each card of this match is: stamped on every face a seat may see, and preloaded (`art.ts`). */
	readonly art: ArtIds;
	readonly probes = new Map<string, (r: ProbeResult) => void>();
	/** Per seat, who waits on the bridge's next `resent` line (`resendPending`). */
	private readonly resentWaiters = new Map<number, ((callIds: string[]) => void)[]>();
	/**
	 * The last {@link FRAMES_RING_SIZE} decided prompt windows, every seat,
	 * forwarded and withheld alike, logged once as `match-frames` by
	 * {@link logFrames} when the match ends. It goes to the structured log
	 * rather than a file in the run directory because `host.ts` removes that
	 * directory whole on a clean end, and the log is what outlives a match.
	 */
	private readonly framesRing: FrameLogEntry[] = [];
	private framesLogged = false;

	waitedOn(seat: number): boolean {
		const s = this.seats[seat];
		return s !== undefined && !s.ai && waitingOnFor(s, this.seats) !== null;
	}

	command(command: Parameters<MatchHost<BridgeCommand>['send']>[0]): void {
		// Before the null check, not after: during a replay the answer is already in
		// Forge AND `this.host` does not exist yet, because `attach` replays the
		// stream before it returns the host. A replayed line that provokes an
		// auto-answer used to throw here.
		if (this.shell.replaying) return;
		if (this.shell.host === null) throw new Error(`match ${this.id} was never started`);
		if (TRACE_FRAMES) {
			const { t, seat } = command as { t: string; seat?: number };
			const detail = command as { frame?: unknown; callId?: unknown; result?: unknown };
			this.deps.log({
				evt: 'forge-command',
				matchId: this.id,
				cmd: t,
				seat,
				...(detail.frame !== undefined ? frameGist(detail.frame) : {}),
				...(typeof detail.callId === 'string' ? { callId: detail.callId } : {}),
				...(detail.result !== undefined ? { result: JSON.stringify(detail.result).slice(0, 160) } : {}),
			});
		}
		this.shell.host.send(command);
		if (command.t === 'act' && INPUT_ACTS.has(command.frame.method)) {
			const s = this.seats[command.seat];
			if (s !== undefined) {
				this.endClick(s, 'next-act');
				this.armActWatch(s, 'act');
				if (command.frame.method === 'selectCard') s.click = { card: command.frame.card.id, at: this.now() };
			}
		}
	}

	/**
	 * The lost-ask safety net. An input act went to a live JVM; if nothing at
	 * all comes back for its seat within {@link ACT_SILENCE_MS}, the bridge is
	 * asked to re-send every ask the seat is still parked on, each with its
	 * original callId (`SeatGui.resendPending`). An ask frame lost
	 * between the bridge and this server leaves Forge's game thread waiting on
	 * a question nobody was shown, and every later click queues behind it on
	 * the fork's act gate — silent, which is exactly what this watches for.
	 *
	 * A frame that shows the seat its next window disarms it ({@link answersAnInput}),
	 * so a click that Forge answered — a priority pass that moves the game on, a
	 * payment that shows a bar — never fires it, and nothing is armed while the
	 * seat is only waiting on the other player. A state delta does not: the
	 * click on a card applies one BEFORE Forge asks which ability (measured on
	 * pin 09aeb164), and the ask after it is the frame that can be lost. A false fire costs one bridge line: a seat
	 * with nothing pending is re-sent nothing, and a callId already seen is
	 * dropped in {@link onFrame}.
	 */
	private armActWatch(s: SeatState, after: 'act' | 'answer' | 'refused'): void {
		if (s.actWatch !== null) clearTimeout(s.actWatch);
		s.actWatch = setTimeout(
			() => {
				s.actWatch = null;
				if (this.shell.status !== 'running') return;
				if (s.staleBar !== null && s.asks.size === 0) this.resendWindow(s, after);
				if (after !== 'act') return;
				this.endClick(s, 'silence');
				this.deps.log({ evt: 'act-unanswered', matchId: this.id, seat: s.seat, openAsks: s.asks.size });
				this.command({ t: 'resend-pending', seat: s.seat });
			},
			after === 'act' ? (this.deps.actSilenceMs ?? ACT_SILENCE_MS) : ANSWER_SILENCE_MS,
		);
		s.actWatch.unref();
	}

	/**
	 * Forge kept the input it last showed this seat and said nothing after the seat's act or
	 * answer ({@link SeatState.staleBar}): that input's prompt and live bar go back on the
	 * seat's screen, as they were. Idempotent — the bar is taken once, and Forge's own next
	 * frame replaces whatever this sent.
	 */
	private resendWindow(s: SeatState, after: 'act' | 'answer' | 'refused'): void {
		const bar = s.staleBar;
		if (bar === null) return;
		s.staleBar = null;
		s.buttons = bar;
		if (s.prompt !== null) this.send(s, s.prompt);
		this.send(s, bar);
		this.deps.log({ evt: 'window-resent', matchId: this.id, seat: s.seat, after, label1: bar.label1, label2: bar.label2 });
		this.checkWaitingOn();
	}

	/**
	 * The `click` record: a `selectCard` this seat sent, and what came of it — `answered` when Forge
	 * showed the seat a window or an ask for it (`ms` after the click, `by` the frame's method),
	 * `refused` when Forge turned it away (`flashIncorrectAction`), `stale` when the bridge kept it from
	 * Forge because it was made on an input Forge had moved past, `silence` when the act watch ran out first, `next-act` when the seat acted again before either.
	 * So "I clicked X and nothing happened" reads straight off the match log.
	 */
	private endClick(s: SeatState, outcome: 'answered' | 'refused' | 'stale' | 'silence' | 'next-act', frame?: unknown): void {
		const click = s.click;
		if (click === null) return;
		s.click = null;
		const by = (frame as { method?: unknown } | undefined)?.method;
		this.deps.log({
			evt: 'click',
			matchId: this.id,
			seat: s.seat,
			card: click.card,
			outcome,
			ms: this.now() - click.at,
			...(typeof by === 'string' ? { by } : {}),
		});
	}

	/**
	 * Forge turned the seat's act away (`flashIncorrectAction`, `InputBase.selectCard` refusing a
	 * click): its input is the one it already showed, and it shows nothing more for it. The bar the
	 * act took off the seat's screen ({@link SeatState.staleBar}) goes back {@link ANSWER_SILENCE_MS}
	 * later unless Forge shows a window first; left to the act watch, the seat's OK and End Turn sat
	 * dead for {@link ACT_SILENCE_MS} after every refused click, each press under them refused too
	 * (monkey run 42393623986, Tezzeret Control: two such waits and 28 refusals in one match).
	 */
	private onRefused(s: SeatState, outcome: 'refused' | 'stale' = 'refused'): void {
		this.endClick(s, outcome);
		if (s.staleBar !== null && s.asks.size === 0) this.armActWatch(s, 'refused');
	}

	/** `bar` with both buttons off: the same input's bar, so it carries that input ({@link inputOfFrame}). */
	disabledBar(bar: ButtonsFrame): ButtonsFrame {
		const off = { ...bar, enable1: false, enable2: false, focus1: false };
		const input = this.inputOfFrame.get(bar);
		if (input !== undefined) this.inputOfFrame.set(off, input);
		return off;
	}

	private disarmActWatch(seat: number): void {
		const s = this.seats[seat];
		if (s === undefined || s.actWatch === null) return;
		clearTimeout(s.actWatch);
		s.actWatch = null;
	}

	/** The snapshot for one seat. See `transport.ts` for why `cursor` is the latest of any kind. */
	snapshot(seat: number): MatchSnapshot | { error: string } {
		const s = this.seats[seat];
		if (s === undefined || s.ai) return { error: 'no-such-seat' };
		if (s.playerId === null) return { error: this.shell.status === 'failed' ? (this.shell.failure ?? 'failed') : 'match-starting' };
		// The snapshot's cursor counts only what went on the wire, and its history already holds what is held.
		this.releaseLookHold(s);
		return {
			matchId: this.id,
			seat,
			playerId: s.playerId,
			cursor: s.seq === 0 ? null : { epoch: this.epoch, seq: s.seq },
			// The seat's kept says go with it, after the state: the log in the one envelope, as a watcher's goes.
			frames: [...s.history.frames(), ...s.says],
		};
	}

	/** Every seat's identity, as {@link Roster.seatIdentities} tells it. */
	seatIdentities(waitingOnTold = false): SeatIdentity[] {
		return this.roster.seatIdentities(waitingOnTold);
	}

	/** The roster for any other change (a clock, a face, a coin toss, an absence). */
	tellRoster(): void {
		this.roster.tellRoster();
	}

	/** Re-broadcast the roster when somebody's wait moved ({@link Roster.checkWaitingOn}). */
	checkWaitingOn(): void {
		this.roster.checkWaitingOn();
	}

	/** Whatever window half a seat has held, forwarded undecided ({@link WindowPairing.flushPendingWindow}). */
	flushPendingWindow(s: SeatState): void {
		this.pairing.flushPendingWindow(s);
	}


	/**
	 * Of the cards `seat`'s board draws clickable, those its message may carry to the other screens
	 * (`@hadoku/shared`'s `offered.ts`): every other seat sees them face up on a battlefield.
	 */
	offeredToOthers(seat: number, cardIds: readonly number[]): number[] {
		return faceUpOnBattlefield(
			this.seats.filter((s) => s.seat !== seat).map((s) => s.projector),
			cardIds,
		);
	}

	/**
	 * The holder of `seat` changed their avatar — the server half of
	 * *"watchparty chat and the game are desynced when i change avatars"*. The
	 * avatar lives with its holder ({@link MatchDeps.seatAvatar}), so all there is
	 * to do is re-send the roster: to EVERY socket in the match through
	 * `deps.seatsChanged` (both seats' avatars, always — a face is not hidden
	 * information), not just the changed seat's, since the opponent is watching
	 * the same board. `routes.ts` calls this from the room's identity route.
	 */
	seatAvatarChanged(seat: number): void {
		const identity = this.seatIdentities()[seat];
		if (identity === undefined) return;
		this.deps.log({ evt: 'seat-avatar', matchId: this.id, seat, avatarId: identity.avatarId ?? null });
		this.tellRoster();
	}

	/**
	 * The state this seat should hold right now — its own projected history,
	 * folded. Diagnostic: it is how a live check compares a browser's board with
	 * the server's, and it is only reachable behind the probe flag.
	 */
	seatState(seat: number): { cursor: WireCursor | null; objects: ObjTable } | { error: string } {
		const s = this.seats[seat];
		if (s === undefined || s.ai) return { error: 'no-such-seat' };
		this.releaseLookHold(s);
		return { cursor: s.seq === 0 ? null : { epoch: this.epoch, seq: s.seq }, objects: Object.fromEntries(s.history.board) };
	}

	/**
	 * After a snapshot: what the seat needs that the state channel does not
	 * carry — the prompt and buttons its wire last carried, and the open ask, if any.
	 * Each is a normal frame with the next cursor.
	 *
	 * One member of that set is NOT a frame and so is not sent here: the seat's
	 * `fullControl`, which `socket.ts` emits on `forge:full-control` right after
	 * this runs (see `transport.ts`'s header). It is a preference rather than
	 * anything Forge said, it has no cursor, and it must not enter this seat's
	 * history — but it is needed after a snapshot for exactly the same reason
	 * the prompt is.
	 */
	resendAfterSnapshot(seat: number): void {
		const s = this.seats[seat];
		if (s === undefined) return;
		if (s.endNotices.length > 0) {
			// A game that is over has nothing left to answer: whatever was open when it ended is not shown again.
			this.resendEndNotices(s);
			return;
		}
		// The window the seat's wire carries, a dead bar the server sent included: never one it withheld or still holds.
		if (s.wirePrompt !== null && s.wireButtons !== null) this.sendWindow(s, s.wirePrompt, s.wireButtons);
		else if (s.wirePrompt !== null) this.send(s, s.wirePrompt);
		else if (s.wireButtons !== null) this.send(s, s.wireButtons);
		for (const ask of s.asks.values()) this.send(s, ask.frame);
		/*
		 * The open SELECTION, in the order Forge publishes it: the offer, then the
		 * marks, then the actionable set. Each is the frame Forge sent (the marks
		 * re-folded into one `on: true` frame), so a client that already holds
		 * them simply replaces them with the same values. Only a selection the wire
		 * carried: never one still held for its prompt, nor one the server took.
		 */
		const selectionShown = s.heldSelection.length === 0 && !s.selectionUnseen;
		if (selectionShown && s.selection !== null) this.send(s, s.selection);
		if (selectionShown && s.highlighted.size > 0) {
			this.send(s, { kind: 'notify', method: 'setHighlighted', entities: [...s.highlighted.values()], on: true } as unknown as ServerFrame);
		}
		// Only an offer the seat was shown: a held one goes out with its window, an answered one never.
		if (s.weakly !== null && s.heldOffer === null && s.offerInput === 'shown') this.send(s, s.weakly);
		this.resendEndNotices(s);
	}

	/**
	 * `'finished'` before `'ended'` when both are present — the one order the
	 * two separate fields this replaced were always sent in.
	 */
	private resendEndNotices(s: SeatState): void {
		for (const kind of ['finished', 'ended'] as const) {
			const notice = s.endNotices.find((n) => n.kind === kind);
			if (notice !== undefined) this.send(s, notice.frame);
		}
	}

	/* ── Browser → Forge ────────────────────────────────────────────── */

	/** `input`: the input the seat made an act on (its window's envelope `input`), which the bridge checks is still the open one. */
	fromClient(seat: number, frame: ClientFrame, input?: number): ClientOutcome {
		const s = this.seats[seat];
		if (s === undefined || s.ai) return { ok: false, error: 'no-such-seat' };
		this.rewindLanded(seat);
		// Refused in words of its own, and before the general status check: the
		// game having ended is the one reason a concede can arrive late (the
		// board still shows the button for a moment), and a log that says only
		// "match is over" does not say a player tried to give up a finished game.
		if (frame.kind === 'act' && frame.method === 'concede' && this.shell.status !== 'running') {
			this.deps.log({ evt: 'concede-refused', matchId: this.id, seat, status: this.shell.status, reason: 'the game has already ended' });
			return { ok: false, error: `concede-after-game-over (match is ${this.shell.status})` };
		}
		if (this.shell.status !== 'running') return { ok: false, error: `match is ${this.shell.status}` };
		switch (frame.kind) {
			case 'act':
				// A press under a bar this seat's own last act disabled is refused until Forge shows the seat its next
				// window. Forge ignores bar state (`InputBase.selectButtonOK` checks only `isFinished()`), and ActGate
				// hands an act that arrives between inputs to the next one: an OK sent a round trip after a card click
				// would land on the target prompt that click opened, and the spell is lost.
				if ((frame.method === 'selectButtonOk' || frame.method === 'selectButtonCancel') && s.staleBar !== null) {
					this.deps.log({ evt: 'press-refused', matchId: this.id, seat, method: frame.method, label: frame.method === 'selectButtonOk' ? s.staleBar.label1 : s.staleBar.label2 });
					return { ok: false, error: `press-refused: ${frame.method} under a bar Forge has not re-armed since this seat's last act` };
				}
				// A card click made on a window that is gone waits for the seat's next one (`windowGone`).
				if (frame.method === 'selectCard' && s.windowGone && s.selection === null) {
					s.heldClick = { frame, at: this.now(), passed: s.passedAt };
					this.deps.log({ evt: 'click-held', matchId: this.id, seat, card: frame.card.id });
					return { ok: true };
				}
				// A click inside an open selection (a sacrifice, a target) picks a card; it opens no offer of its own.
				if (frame.method === 'selectCard') s.clicked = s.selection === null ? frame.card.id : null;
				if (frame.method === 'selectCard' && s.payment !== null) s.paidInto ??= s.payment.card;
				if (frame.method === 'concede') this.shell.concededBy = seat;
				if (frame.method === 'selectButtonCancel' && s.buttons?.method === 'updateButtons' && s.buttons.label2 === 'Mulligan') s.mulligans += 1;
				// The seat's own button press, with the label it pressed: a card click has its `click` record, and
				// without this one a pick that closed with no click in the log could not say who closed it.
				if (frame.method === 'selectButtonOk' || frame.method === 'selectButtonCancel') {
					const label = s.buttons?.method === 'updateButtons' ? (frame.method === 'selectButtonOk' ? s.buttons.label1 : s.buttons.label2) : undefined;
					this.deps.log({ evt: 'button', matchId: this.id, seat, method: frame.method, ...(label !== undefined ? { label } : {}) });
					s.pressedInput = input ?? s.shownInput;
					if (frame.method === 'selectButtonOk' && s.payment !== null) s.payment.autoPressed = true;
				}
				this.autopilot.noteTargetPick(s, frame);
				this.autopilot.disableStaleButtons(s);
				this.command({ t: 'act', seat, frame: forgeAct(frame), ...(input === undefined || !CHECKED_ACTS.has(frame.method) ? {} : { input }) });
				if (frame.method === 'concede') this.shell.watchConcede(seat);
				return { ok: true };
			case 'reply': {
				const ask = s.asks.get(frame.callId);
				if (ask === undefined) return { ok: false, error: 'stale-reply' };
				if (ask.method !== frame.method) {
					return { ok: false, error: `reply is for ${frame.method}, the open ask is ${ask.method}` };
				}
				const named = ask.frame.method === 'getChoices' ? ask.frame.names : undefined;
				if (named !== undefined && !(frame.result as string[]).every((name) => named.includes(name))) {
					return { ok: false, error: 'reply names a card that was not offered' };
				}
				const fold = s.folds.get(frame.callId);
				const dig = fold?.method === 'chooseEntitiesForEffect' ? fold : undefined;
				const typeFold = fold?.method === 'getChoices' ? fold : undefined;
				// A per-type pick's one sheet: Forge is sent the first type, and its later type and
				// card questions wait for the same reply (`firstEachType`, `nextEachType`).
				const eachType =
					typeFold === undefined || ask.frame.method !== 'order' ? null : firstEachType(typeFold, ask.frame, (frame.result as { ordered: string[] }).ordered);
				if (typeFold !== undefined && eachType === null) return { ok: false, error: 'reply puts in two cards for one type' };
				this.closeAsk(s, ask.callId);
				const about = askGist(ask.frame);
				const fallback = s.unparsed.get(frame.callId);
				if (fallback !== undefined) {
					s.unparsed.delete(frame.callId);
					const result = fallback.answer(frame.result as string[]);
					this.deps.log({ evt: 'ask-answered', matchId: this.id, seat, callId: frame.callId, method: 'getChoices (fallback for an unparsed ask)', ms: this.now() - ask.sentAt, ...about });
					this.command({ t: 'reply', seat, callId: frame.callId, result });
					return { ok: true };
				}
				// The browser answered a SYNTHETIC ask standing in
				// for the real discard choice (the reveal half was already answered
				// `[]` the moment it arrived — Forge's game thread was parked inside
				// it and would not even construct this choice until it was). Route
				// the ref the browser picked back to the real `getChoices` key.
				const merge = s.mergedChoice.get(frame.callId);
				if (merge !== undefined) {
					s.mergedChoice.delete(frame.callId);
					const ref = frame.result as { kind: string; id: number } | null;
					const key = ref === null ? undefined : merge.keyByRef.get(`${ref.kind}:${ref.id}`);
					this.deps.log({
						evt: 'ask-answered',
						matchId: this.id,
						seat,
						callId: frame.callId,
						method: 'chooseSingleEntityForEffect (R4 fold of a getChoices discard choice)',
						ms: this.now() - ask.sentAt,
						...about,
					});
					const chosenKeys = key === undefined ? [] : [key];
					this.command({ t: 'reply', seat, callId: merge.chooseCallId, result: chosenKeys });
					if (ref !== null && ref.kind === 'card') this.autopilot.noteJustDiscarded(new Set([ref.id]));
					return { ok: true };
				}
				// Remember what THIS seat actually chose for a
				// `getAbilityToPlay`, so a repeat of Forge's own asking (see
				// `auto.ts`'s `repeatedAbilityToPlay`) does not need a second click.
				if (frame.method === 'getAbilityToPlay' && frame.result !== null && typeof frame.result === 'object') {
					const hostCard = (ask.frame as unknown as { hostCard: { id: number } }).hostCard.id;
					const abilityId = (frame.result as { id: number }).id;
					s.lastAbilityToPlay = { hostCard, abilityId };
					this.autopilot.chooseUnlessPaying(s, s.lastAbilityToPlay);
				}
				if (eachType !== null) {
					s.owed = owing('the cards the one per-type prompt already picked', eachType.left, nextEachType);
					this.deps.log({ evt: 'ask-answered', matchId: this.id, seat, callId: frame.callId, method: 'getChoices (one order for every card type)', ms: this.now() - ask.sentAt, ...about, picked: (frame.result as { ordered: string[] }).ordered });
					this.command({ t: 'reply', seat, callId: frame.callId, result: eachType.result });
					return { ok: true };
				}
				// A scry's, surveil's or dig's one prompt: Forge is sent its first
				// question's answer, and the groups' orders wait for its later ones (`pendingOrders`, `answerPending`).
				if (frame.method === 'order' && ask.frame.kind === 'ask' && ask.frame.method === 'order' && ask.frame.rest !== undefined) {
					const reply = frame.result as { ordered: string[]; rememberDecision: boolean; rest?: string[] };
					const rest = restOrder(ask.frame, reply);
					s.owed = owing('the order the one scry, surveil or dig prompt already gave', pendingOrders(ask.frame, reply, dig !== undefined), answerPending);
					this.deps.log({ evt: 'ask-answered', matchId: this.id, seat, callId: frame.callId, method: dig === undefined ? frame.method : 'chooseEntitiesForEffect (one order with the dig\'s rest)', ms: this.now() - ask.sentAt, ...about, rest });
					const result = dig === undefined ? { ordered: reply.ordered, rememberDecision: reply.rememberDecision } : digAnswer(dig, reply);
					this.command({ t: 'reply', seat, callId: frame.callId, result });
					return { ok: true };
				}
				// A modal spell's one prompt: Forge is sent the first mode, and the rest
				// wait for its later mode questions (`firstMode`, `nextMode`).
				if (frame.method === 'getChoices' && ask.frame.kind === 'ask' && ask.frame.method === 'getChoices' && ask.frame.modes !== undefined) {
					const first = firstMode(ask.frame, frame.result as string[]);
					s.owed = owing('the modes the modal spell prompt already picked', first.left, nextMode);
					this.deps.log({ evt: 'ask-answered', matchId: this.id, seat, callId: frame.callId, method: frame.method, ms: this.now() - ask.sentAt, ...about, modes: frame.result });
					this.command({ t: 'reply', seat, callId: frame.callId, result: first.result });
					return { ok: true };
				}
				// A real (unmerged) discard choice answered plainly:
				// its own later echo to the discarder still needs no confirmation.
				if (frame.method === 'getChoices' && ask.frame.kind === 'ask' && ask.frame.method === 'getChoices' && ask.frame.min > 0) {
					this.autopilot.noteDiscardChoice(ask.frame.choices, frame.result as string[]);
				}
				this.deps.log({
					evt: 'ask-answered',
					matchId: this.id,
					seat,
					callId: frame.callId,
					method: frame.method,
					ms: this.now() - ask.sentAt,
					...about,
				});
				this.command({ t: 'reply', seat, callId: frame.callId, result: frame.result });
				if (s.staleBar !== null) this.armActWatch(s, 'answer');
				return { ok: true };
			}
			case 'abort': {
				const ask = s.asks.get(frame.callId);
				if (ask === undefined) return { ok: false, error: 'stale-abort' };
				// Kept open: the seat's next snapshot shows it again.
				if (!ABORT_SAFE.has(ask.method)) {
					this.deps.log({ evt: 'ask-abort-refused', matchId: this.id, seat, callId: ask.callId, method: ask.method, reason: frame.reason });
					return { ok: false, error: `abort-refused (${ask.method} has no answer but the player's)` };
				}
				this.closeAsk(s, ask.callId);
				this.deps.log({ evt: 'ask-aborted', matchId: this.id, seat, callId: ask.callId, method: ask.method, reason: frame.reason });
				this.command({ t: 'abort', seat, callId: ask.callId, reason: frame.reason });
				return { ok: true };
			}
		}
	}

	/**
	 * An admin's unstick (`Match.unstick`): Forge re-sends every ask it waits on for this seat
	 * (`resend-pending`, `SeatGui.resendPending`), an ask this server never forwarded reaching the seat
	 * through `onFrame` as any; then the seat is sent again everything this server holds for it
	 * (`resendAfterSnapshot`), for a screen that lost what it was shown. Resolves with what Forge waits
	 * on (its methods) beside what the seat had been shown, `forge` null when the bridge did not say.
	 */
	resendPending(seat: number, timeoutMs: number): Promise<{ seat: number; forge: string[] | null; shown: string[] }> {
		const s = this.seats[seat];
		const shown = s === undefined ? [] : [...s.asks.values()].map((a) => a.method);
		if (s !== undefined) s.unsticking += 1;
		const settled = (): void => {
			if (s !== undefined) s.unsticking = Math.max(0, s.unsticking - 1);
		};
		return new Promise((done) => {
			const timer = setTimeout(() => {
				settled();
				const left = (this.resentWaiters.get(seat) ?? []).filter((w) => w !== answer);
				if (left.length === 0) this.resentWaiters.delete(seat);
				else this.resentWaiters.set(seat, left);
				done({ seat, forge: null, shown });
			}, timeoutMs);
			timer.unref();
			const answer = (callIds: string[]): void => {
				clearTimeout(timer);
				settled();
				this.resendAfterSnapshot(seat);
				const held = this.seats[seat]?.asks;
				done({ seat, forge: callIds.map((id) => held?.get(id)?.method ?? id), shown });
			};
			this.resentWaiters.set(seat, [...(this.resentWaiters.get(seat) ?? []), answer]);
			this.command({ t: 'resend-pending', seat });
		});
	}

	/** A real server-side `showConfirmDialog` to one seat — see `PlayBridge.probe`. */
	probe(seat: number, message: string, timeoutMs: number): Promise<ProbeResult> {
		const probeId = `p-${randomBytes(4).toString('hex')}`;
		return new Promise((done) => {
			const timer = setTimeout(() => {
				this.probes.delete(probeId);
				done({ error: 'probe timed out' });
			}, timeoutMs);
			this.probes.set(probeId, (r) => {
				clearTimeout(timer);
				done(r);
			});
			this.command({ t: 'probe', seat, probeId, message });
		});
	}

	/**
	 * The game under way as the table card draws it (`table-game.ts`), by table seat — off the
	 * watcher's projector, and only what is on the table for everyone: the turn, the life totals, the hand sizes. Null before Forge has dealt and
	 * once the game is over.
	 */
	live(): TableGameLive | null {
		if (this.shell.status !== 'running') return null;
		const projector = this.watcher.projector;
		const turn = projector.turnNumber();
		if (turn === null) return null;
		const counts = projector.playerCounts();
		const active = projector.activePlayer();
		const seat = (i: 0 | 1) => {
			const id = this.seats[i]?.playerId ?? null;
			return id === null ? undefined : counts.get(id);
		};
		const at = this.seats.findIndex((s) => s.playerId !== null && s.playerId === active);
		return {
			turn,
			active: at === 0 || at === 1 ? at : null,
			life: [seat(0)?.life ?? null, seat(1)?.life ?? null],
			hand: [seat(0)?.hand ?? 0, seat(1)?.hand ?? 0],
		};
	}

	/**
	 * The AI's player id: the one player of the game no seat opened a view as (an AI seat never opens
	 * one, so its `SeatState.playerId` stays null). Null with no AI seat, and before Forge has dealt.
	 */
	aiPlayerId(): number | null {
		if (!this.seats.some((s) => s.ai)) return null;
		const seated = new Set(this.seats.map((s) => s.playerId));
		const rest = [...this.watcher.projector.playerCounts().keys()].filter((id) => !seated.has(id));
		return rest.length === 1 ? rest[0]! : null;
	}

	/**
	 * Which of its own turns the AI is taking, 1-based: two players alternate, so the game's turn N is
	 * its player's ⌈N/2⌉th. Null on a human's turn, with no AI seat, and while no game runs.
	 */
	aiTurn(): number | null {
		if (this.shell.status !== 'running') return null;
		const turn = this.watcher.projector.turnNumber();
		const active = this.watcher.projector.activePlayer();
		if (turn === null || active === null || active !== this.aiPlayerId()) return null;
		return Math.ceil(turn / 2);
	}

	/** What {@link MatchDeps.liveChanged} is told on: the turn, whose it is, the life totals. */
	private liveKey = '';

	private noteLive(): void {
		const live = this.live();
		const key = live === null ? '' : `${live.turn}|${live.active}|${live.life.join(',')}`;
		this.shell.tellRestart();
		if (key === this.liveKey) return;
		this.liveKey = key;
		this.deps.liveChanged?.();
	}

	/* ── Forge → browser ────────────────────────────────────────────── */

	/** The autopilot's one line to a seat ({@link Autopilot.maybeCancelUnpayable}): a synthesised Forge frame, as {@link GameLog.say}. */
	say(s: SeatState, message: string): void {
		this.gameLog.say(s, message);
	}

	send(s: SeatState, frame: ServerFrame, mark: 'displayOnly' | 'pairsWithNext' | null = null, extra?: { forceNotice: true }): void {
		if (frame.method === 'updateButtons') {
			s.wireButtonsLive = frame.enable1 === true || frame.enable2 === true;
			s.wireButtons = frame;
			this.roster.noteCoinToss(s, frame);
		} else if (frame.method === 'showPromptMessage') s.wirePrompt = frame;
		const hold = s.lookHold;
		if (hold === null) {
			this.emit(s, { frame, mark, ...(extra === undefined ? {} : { extra }) });
			return;
		}
		hold.frames.push({ frame, mark, ...(extra === undefined ? {} : { extra }) });
		// Only an input's own prompt is the decision: Forge's await prompt ("Waiting for Bob...",
		// `AbstractGuiGame.updatePromptForAwait`) runs on a timer, belongs to no input, and can land
		// between the look and the question.
		if (frame.kind === 'ask' || (frame.method === 'showPromptMessage' && this.inputOfFrame.has(frame))) this.releaseLookHold(s);
	}

	private emit(s: SeatState, { frame, mark, extra }: WireSend, chained = false): void {
		s.seq += 1;
		if (TRACE_FRAMES) this.deps.log({ evt: 'wire-frame', matchId: this.id, seat: s.seat, seq: s.seq, ...frameGist(frame) });
		const cursor: WireCursor = { epoch: this.epoch, seq: s.seq };
		const input = this.inputOfFrame.get(frame);
		if (input !== undefined) s.shownInput = input;
		const revealOver = this.revealEndedBy(s, frame, mark);
		this.deps.emit(s.seat, {
			matchId: this.id,
			cursor,
			frame,
			...(input === undefined ? {} : { input }),
			...(revealOver === null ? {} : { revealOver }),
			...(mark === null ? {} : { [mark]: true }),
			...(chained ? { pairsWithNext: true } : {}),
			...(extra ?? {}),
		});
		if (frame.method === 'updateButtons') this.shell.syncClock();
	}

	/**
	 * The reveal `frame` ends on seat `s`'s wire, if any. A reveal is shown until the seat's next
	 * decision (an ask or a selection) takes its place; the server, which sends both in order, says so
	 * on that decision's envelope, and tells the watchers the same of the reveal they were shown. So
	 * a seat, a watcher and a replay all close a reveal on the one signal.
	 */
	private revealEndedBy(s: SeatState, frame: ServerFrame, mark: WireSend['mark']): string | null {
		if (mark === 'displayOnly' && frame.kind === 'ask') {
			s.openReveal = frame.callId;
			return null;
		}
		const open = s.openReveal;
		if (open === null || !opensAnInput(frame)) return null;
		s.openReveal = null;
		this.watcher.revealOver(open);
		return open;
	}

	/**
	 * Hold what seat `s` is sent from `frame` on ({@link SeatState.lookHold}) when `frame` newly lets
	 * the seat look at a card in a library: by its decision, or by {@link LOOK_HOLD_FLUSH_MS}. Read
	 * before `frame` joins the seat's history, which still says what the seat could look at before.
	 */
	private holdForLook(s: SeatState, frame: ServerFrame): void {
		if (s.lookHold !== null || s.playerId === null || frame.method !== 'applyDelta') return;
		const { newObjects, objectDeltas } = (frame as Extract<StateFrame, { method: 'applyDelta' }>).payload.packet;
		const seat = s.playerId;
		const mayLook = (obj: WireObj | undefined): boolean => idsOf(obj, 'PlayerMayLook').includes(seat);
		const looks = [...Object.values(newObjects), ...Object.values(objectDeltas)].some(
			(obj) =>
				obj._type === DELTA_TYPE.card &&
				mayLook(obj) &&
				!mayLook(s.history.board.get(deltaKey(DELTA_TYPE.card, obj._id))) &&
				s.projector.cardAt(obj._id).zone === 'Library',
		);
		if (!looks) return;
		const timer = setTimeout(() => this.releaseLookHold(s), LOOK_HOLD_FLUSH_MS);
		timer.unref();
		s.lookHold = { frames: [], timer };
	}

	/** Everything {@link SeatState.lookHold} kept, in order, chained so the browser applies it as one. */
	private releaseLookHold(s: SeatState): void {
		const hold = s.lookHold;
		if (hold === null) return;
		s.lookHold = null;
		clearTimeout(hold.timer);
		hold.frames.forEach((send, i) => this.emit(s, send, i < hold.frames.length - 1));
	}

	/**
	 * Both halves of one Forge window, back to back, the first marked `pairsWithNext` so the
	 * browser applies them together: drawn as each arrived, a confirm's Yes/No (sent before its
	 * question) showed for a frame under the previous input's line.
	 */
	sendWindow(s: SeatState, first: ServerFrame, second: ServerFrame): void {
		this.send(s, first, 'pairsWithNext');
		this.send(s, second);
	}


	/** A state frame seat `s` is being sent: into its snapshot's history, and the watcher source's into the game's tally. */
	private keep(s: SeatState, frame: ServerFrame): void {
		s.history.push(frame);
		if (s === this.watcherSource()) this.tally.note(s.history.board);
	}

	private sendState(s: SeatState, raw: StateFrame): void {
		const projected = s.projector.project(raw) as unknown as ServerFrame;
		this.holdForLook(s, projected);
		this.keep(s, projected);
		this.send(s, projected);
		this.gameLog.releaseLog(s, false);
	}

	/** What the watchers are told of a frame seat `s` was just told ({@link WatcherChannel.tell}): new state is the game moving on. */
	tellWatchers(s: SeatState, frame: ServerFrame, mark: RevealMark | null = null): void {
		if (!this.watcher.tell(s.seat, frame, mark)) return;
		this.shell.noteActivity();
		this.noteLive();
	}

	/**
	 * Tell every seat's projector that `s` was shown the cards `ask` shows it — `s`'s own, so it keeps
	 * holding them, and each other seat's, so the owner of a card `s` now knows is told so
	 * (`visibility.ts`, "What the other seats were shown") — and send each seat whatever that changes for it.
	 */
	private learnShown(s: SeatState, ask: Extract<ServerFrame, { kind: 'ask' }>): void {
		const cardIds = shownCards(ask);
		if (cardIds.length === 0) return;
		const learner = s.playerId;
		this.watcher.shown(s.seat, cardIds);
		for (const x of this.seats) {
			if (x !== s && (x.playerId === null || learner === null)) continue;
			const frame = (x === s || learner === null ? x.projector.learn(cardIds) : x.projector.learn(cardIds, learner)) as unknown as ServerFrame | null;
			if (frame === null) continue;
			this.keep(x, frame);
			this.send(x, frame);
			this.gameLog.releaseLog(x, false);
		}
	}

	/** The seat whose raw stream feeds the watcher channel's state: the first human one. */
	private watcherSource(): SeatState | undefined {
		return this.seats.find((s) => !s.ai);
	}

	/** The seat whose turn it is, with its Forge player; null before Forge has said, or on an AI's turn (it has no pointer). */
	activeSeat(): { seat: number; playerId: number } | null {
		const active = this.watcher.projector.activePlayer();
		const s = this.seats.find((x) => !x.ai && x.playerId !== null && x.playerId === active);
		return s === undefined || s.playerId === null ? null : { seat: s.seat, playerId: s.playerId };
	}

	/**
	 * The snapshot for a socket with no seat: the watcher channel so far, named
	 * as the source seat (`seat`/`playerId` are that seat's, as the `openView` it
	 * carries is; the client draws that seat at the bottom until the watcher switches sides).
	 * `match-starting` until that seat's `openView` has arrived, exactly as
	 * {@link snapshot} says it.
	 */
	watcherSnapshot(): MatchSnapshot | { error: string } {
		const source = this.watcherSource();
		if (source === undefined) return { error: 'no-such-seat' };
		if (source.playerId === null) return { error: this.shell.status === 'failed' ? (this.shell.failure ?? 'failed') : 'match-starting' };
		return {
			matchId: this.id,
			seat: source.seat,
			playerId: source.playerId,
			...this.watcher.snapshot(),
		};
	}

	/**
	 * Every frame parsed whole, but a seat's live `applyDelta` and `setGameView`: checked by their envelope, all a fold needs
	 * (a big packet's whole parse holds the event loop), and parsed whole on its 16th, 32nd, … of each. A replay parses all.
	 */
	private parseFrame(seat: number, raw: unknown, method: unknown): ParseOutcome<ServerFrame> {
		if (this.shell.replaying || (method !== 'applyDelta' && method !== 'setGameView')) return safeParseServerFrame(raw);
		const key = `${seat} ${method}`;
		const n = this.stateFramesSeen.get(key) ?? 0;
		this.stateFramesSeen.set(key, n + 1);
		return n % 16 === 15 ? safeParseServerFrame(raw) : safeParseServerEnvelope(raw);
	}

	private onFrame(seat: number, raw: unknown): void {
		const s = this.seats[seat];
		if (s === undefined || s.ai) {
			this.deps.log({ evt: 'frame-for-unknown-seat', matchId: this.id, seat });
			return;
		}
		const head = raw as { kind?: unknown; method?: unknown; callId?: unknown } | null;
		const askId = head?.kind === 'ask' && typeof head.callId === 'string' ? head.callId : null;
		if (askId === null && s.pendingReveal !== null) {
			s.behindReveal.push(raw);
			return;
		}
		if (askId !== null) {
			if (this.shell.replaying) {
				// Learned as it was live: an ask the earlier server answered is closed by `replayed`, never shown again.
				const replayed = safeParseServerFrame(raw);
				if (replayed.ok && replayed.value.kind === 'ask') this.learnShown(s, replayed.value);
				s.replayAsks.set(askId, raw);
				return;
			}
			// Seen but no longer open here while an unstick asks Forge what it waits on: Forge never took the answer.
			if (s.unsticking > 0 && s.seenAsks.has(askId) && !s.asks.has(askId)) {
				this.deps.log({ evt: 'ask-reopened', matchId: this.id, seat, callId: askId, method: head?.method });
				s.seenAsks.delete(askId);
			}
			if (s.seenAsks.has(askId)) {
				this.deps.log({ evt: 'ask-duplicate', matchId: this.id, seat, callId: askId, method: head?.method });
				return;
			}
			s.seenAsks.add(askId);
		}
		const parsed = this.parseFrame(seat, raw, head?.method);
		if (!parsed.ok) {
			this.invalidFrames += 1;
			const errors = parsed.errors.slice(0, 5);
			if (askId === null) {
				this.deps.log({ evt: 'frame-invalid', matchId: this.id, seat, method: head?.method, errors });
				return;
			}
			// Never dropped, never aborted: shown as a pick of its whole answers, or
			// left open (`unparsed.ts`).
			const fallback = fallbackFor(raw, askId, (ref) => (ref.kind === 'card' ? cardName(s.history.board, ref.id) : null) ?? `${ref.kind} #${ref.id}`);
			this.deps.log({ evt: 'ask-unparsed', matchId: this.id, seat, callId: askId, method: head?.method, errors, fallback: fallback !== null });
			if (fallback === null) {
				this.autopilot.logUnclassified(s, String(head?.method), null, askId);
				return;
			}
			this.pairing.flushPendingWindow(s);
			// The one rule, over the pick it is shown as: one it cannot finish is answered with every option.
			const verdict = answerability({ kind: 'ask', frame: fallback.frame });
			if (verdict.verdict === 'unanswerable' && verdict.answer.t === 'reply') {
				this.deps.log({ evt: 'ask-unanswerable', matchId: this.id, seat, card: null, method: String(head?.method), why: verdict.why });
				this.autopilot.autoReply(s, askId, String(head?.method), verdict.why, fallback.answer(verdict.answer.result as string[]));
				return;
			}
			s.unparsed.set(askId, fallback);
			this.autopilot.openAskFrame(s, askId, 'getChoices', fallback.frame);
			return;
		}
		const frame = parsed.value;
		const shownFor = typeof raw === 'object' && raw !== null ? (this.inputOfRaw.get(raw) ?? this.inputOfFrame.get(raw)) : undefined;
		if (shownFor !== undefined && WINDOW_FRAMES.has(frame.method)) this.inputOfFrame.set(frame, shownFor);
		if (s.endNotices.length > 0 && (answersAnInput(frame) || frame.method === 'setWeaklySelectable')) {
			// The seat has been told the game is over, so nothing it could answer is shown any more: a concede
			// before the opening coin toss still has Forge's thread go on to ask the toss (#19), and a reload
			// drew it under the result.
			this.deps.log({ evt: 'input-after-game-over', matchId: this.id, seat, method: frame.method });
			return;
		}

		// An ask is a different window altogether, so whatever is held was not
		// going to pair. State and actionable-set frames do not flush: a payment
		// always sends `setWeaklySelectable` between its bar and its prompt.
		if (frame.kind === 'ask') this.pairing.flushPendingWindow(s);
		// The offered set is part of the window: Forge re-shows a payment as its set, bar and prompt.
		// Its clear is the input stopping, and ends the window.
		if (!['showPromptMessage', 'updateButtons', 'setWeaklySelectable'].includes(frame.method)) s.answeredWindow = null;
		// An ask is Forge past whatever window was withheld: it asks only once that input is done.
		if (frame.kind === 'ask') this.pairing.disarmStuckWindow(s);

		if (isTierC(frame.method)) {
			const state = frame as unknown as StateFrame;
			if (state.method === 'openView') {
				this.openView(s, state);
				return;
			}
			if (s.playerId === null) s.early.push(state);
			else this.sendState(s, state);
			this.tellWatchers(s, frame);
			return;
		}

		if (frame.kind === 'ask' && isBlocking(frame.method)) {
			// "Thoughtseize is one step". Full header above
			// `newMatchId`. A REVEAL ({@link asReveal}) is either the discarder's
			// redundant echo of a choice just answered (dropped, unconditionally),
			// or — same as every OTHER reveal — gets Forge's one legal answer,
			// `[]`, AT ONCE: `DiscardEffect`'s own `reveal()` call PARKS Forge's
			// single game thread right here, and it will not even construct
			// whatever comes next until this is answered, so "hold it and see
			// what follows" is not an option the way it is for an ordinary ask.
			// Only a reveal the bridge FLAGS (`choiceFollows`, read off Forge's
			// live, resolving ability — `SeatGui.java`'s `revealChoiceFollows`,
			// never a guess at Forge's speed) is held, for that choice. Every
			// other reveal has nothing coming and is shown at once (#39: a fixed
			// 250 ms wait on every one of those, `PENDING_REVEAL_FOLD_MS`, is gone —
			// a measured fold answers in 10-30 ms, so the wait was never a target,
			// only delay on cards that never fold).
			const reveal = asReveal(frame, (ref) => (ref.kind === 'card' ? cardName(s.history.board, ref.id) : null) ?? `${ref.kind} #${ref.id}`);
			// What Forge shows this seat it keeps knowing (`visibility.ts`, "What a seat was shown").
			this.learnShown(s, frame);
			if (reveal !== null) {
				const ids = choiceCardIds(reveal.choices);
				if (ids.length > 0 && this.autopilot.justDiscarded !== null && sameCardSet(ids, this.autopilot.justDiscarded.ids)) {
					clearTimeout(this.autopilot.justDiscarded.timer);
					this.autopilot.justDiscarded = null;
					this.autopilot.autoReply(s, frame.callId, frame.method, 'reveals exactly what a discard choice just took — no confirmation needed (R4)', []);
					return;
				}
				if (s.pendingReveal !== null) {
					// A second reveal arrived before anything claimed the first: it
					// was never going to merge with this one either. Show it rather
					// than drop it — same rule as every other unmerged reveal.
					clearTimeout(s.pendingReveal.timer);
					const orphaned = s.pendingReveal;
					s.pendingReveal = null;
					this.showReveal(s, orphaned.frame);
					this.releaseReveal(s);
				}
				const choiceFollows = frame.method === 'getChoices' && frame.choiceFollows === true;
				if (!choiceFollows) {
					// Nothing flags a choice coming: Forge's one legal answer goes
					// back at once, and the seat sees the reveal the same instant —
					// no timer, no hold.
					this.autopilot.autoReply(s, frame.callId, frame.method, 'a reveal — its one legal answer, shown at once (no choice flagged to follow)', []);
					this.showReveal(s, reveal);
					this.releaseReveal(s);
					return;
				}
				const timer = setTimeout(() => {
					if (s.pendingReveal?.frame !== reveal) return;
					s.pendingReveal = null;
					this.deps.log({ evt: 'reveal-choice-missing', matchId: this.id, seat: s.seat, callId: reveal.callId, ms: PENDING_REVEAL_CHOICE_MS });
					this.showReveal(s, reveal);
					this.releaseReveal(s);
				}, PENDING_REVEAL_CHOICE_MS);
				timer.unref();
				s.pendingReveal = { frame: reveal, timer };
				this.autopilot.autoReply(s, frame.callId, frame.method, 'a reveal — its one legal answer, held for its flagged choice', []);
				return;
			}
			const pending = s.pendingReveal;
			if (pending !== null) {
				clearTimeout(pending.timer);
				s.pendingReveal = null;
				const chooseIds = frame.method === 'getChoices' ? choiceCardIds(frame.choices) : [];
				if (frame.method === 'getChoices' && frame.max === 1 && chooseIds.length > 0 && isCardSubset(chooseIds, choiceCardIds(pending.frame.choices))) {
					// What Forge sent between the reveal and its choice came before the choice.
					this.releaseReveal(s);
					this.openMergedChoice(s, pending.frame, frame);
					return;
				}
				// Not a match: this ask was never the discard choice the held reveal
				// belongs to. Forge already has the reveal's answer (`[]`, sent the
				// instant it arrived); show it to the seat now, unchanged, rather
				// than let it vanish — then `frame` still needs its own ordinary
				// handling below.
				this.showReveal(s, pending.frame);
				this.releaseReveal(s);
			}
			this.autopilot.openAsk(s, frame);
			return;
		} else if (frame.method === 'showPromptMessage') {
			s.prompt = frame;
			// A taken sacrifice's bar comes straight after its prompt, never after a later one.
			s.pickedSacrifice = false;
			if (isPriorityPrompt(frame.message)) {
				this.autopilot.choose(s, null);
				s.sameTarget = null;
			}
			// The payment this prompt opens or closes is on record before anything
			// decides on it (Z4: `maybeCancelUnpayable` must see the payment it is
			// cancelling) — independent of whether this half is held or sent.
			this.autopilot.trackPayment(s, frame.message, frame.card?.id ?? null);
			if (s.heldSelection.length > 0) {
				if (this.autopilot.maybeOnlySacrifice(s, frame)) return;
				// The prompt says whether the server answers this pick: `maybeSameTarget` reads
				// exactly this prompt, this selection and the seat's "same target for all".
				if (sameTargetAct(frame, s.selection, s.sameTarget) !== null) this.autopilot.dropHeldSelection(s);
				else this.autopilot.releaseHeldSelection(s);
			}
			this.pairing.holdPromptWindow(s, frame);
			return;
		} else if (frame.method === 'updateButtons') {
			s.buttons = frame;
			if (s.pickedSacrifice) {
				// The bar of the pick the server just answered: dead on the seat's screen, never live.
				s.pickedSacrifice = false;
				if (s.wireButtonsLive) this.send(s, this.disabledBar(frame));
				this.checkWaitingOn();
				return;
			}
			this.autopilot.maybeDeclineYieldSuggestion(s);
			this.pairing.holdPromptWindow(s, frame);
			// An answer bar (the coin toss, the opening Keep/Mulligan, any other
			// card-scripted binary question) carries no ask, no selection and no
			// payment — this is the only place its own open/close is ever seen.
			this.checkWaitingOn();
			return;
		} else if (frame.method === 'setWeaklySelectable') {
			// A set — even an empty one — is Forge's answer to "what can this seat
			// do". `clearWeaklySelectable` is the absence of one; see `prompt-facts.ts`.
			s.actionable = frame.cards.map((c) => c.id);
		} else if (frame.method === 'clearWeaklySelectable') {
			s.actionable = null;
		}
		if (frame.method === 'setSelectables' || frame.method === 'clearSelectables') s.heldSelection = [];
		if (frame.method === 'setSelectables') s.selectionUnseen = false;
		if (frame.method === 'setSelectables' && !s.ai && this.shell.status === 'running' && (forcedSet(frame) || s.sameTarget !== null)) {
			// Its prompt decides whether the seat ever sees it. Forge is waiting on the seat all the
			// same, so the other seat is told; a reload is not, until it goes out (`resendAfterSnapshot`).
			s.heldSelection = [frame];
			s.selection = frame;
			this.checkWaitingOn();
			return;
		}
		if (frame.method === 'setHighlighted' && (s.heldSelection.length > 0 || s.selectionUnseen)) {
			this.autopilot.foldHighlighted(s, frame);
			if (s.heldSelection.length > 0) s.heldSelection.push(frame);
			return;
		}
		if (frame.method === 'clearSelectables' && s.selectionUnseen) {
			s.selectionUnseen = false;
			s.selection = null;
			s.highlighted.clear();
			this.checkWaitingOn();
			return;
		}
		// Kept for a reload (see `SeatState.selection`). Independent of the
		// actionable bookkeeping above, which has its own reader.
		if (frame.method === 'setSelectables') {
			s.selection = frame;
		} else if (frame.method === 'clearSelectables') {
			s.selection = null;
			s.highlighted.clear();
		} else if (frame.method === 'setHighlighted') {
			this.autopilot.foldHighlighted(s, frame);
		} else if (frame.method === 'setWeaklySelectable') {
			s.weakly = frame;
			if (this.pairing.holdOffer(s, frame)) return;
		} else if (frame.method === 'clearWeaklySelectable') {
			s.weakly = null;
			// The input that offered stopped: what it offered is not the next one's.
			s.heldOffer = null;
			s.offerInput = 'fresh';
		} else if (frame.method === 'finishGame') {
			this.finishSeat(s, frame);
			return;
		}
		this.send(s, frame);
		this.tellWatchers(s, frame);
		// `setSelectables`/`clearSelectables` can open or close the
		// other seat's `waitingOn` fact too — a selection is a live decision
		// (`myMoveNow`'s own client-side rule, `games/magic/ui/src/play/live/
		// LiveBoard.tsx`) but never an `OpenAsk`, so nowhere else in this
		// method's tail would catch it.
		if (frame.method === 'setSelectables' || frame.method === 'clearSelectables') this.checkWaitingOn();
	}

	/** The input the bridge tagged `frame` with (`inputOfFrame`), null for a frame of none. */
	inputOf(frame: object): number | null {
		return this.inputOfFrame.get(frame) ?? null;
	}
	/** One row of the ring — see {@link FrameLogEntry}. */
	recordWindow(
		s: SeatState,
		decision: 'forwarded' | 'withheld',
		kind: StopWindow,
		why: string,
		prompt: PromptFrame | null,
		buttons: ButtonsFrame | null,
	): void {
		const message = prompt?.message ?? null;
		const bar = buttons === null ? null : { label1: buttons.label1, enable1: buttons.enable1, label2: buttons.label2, enable2: buttons.enable2 };
		this.framesRing.push({ t: this.now(), seat: s.seat, kind, decision, why, message, buttons: bar });
		if (this.framesRing.length > FRAMES_RING_SIZE) this.framesRing.shift();
	}

	/**
	 * The telemetry ring, once, on match end. `deps.log` already carries every
	 * decision as it happens; this is the same record with the message and the
	 * bar, kept for the whole match (bounded by {@link FRAMES_RING_SIZE}) so a
	 * report can be replayed without having watched the log at the right second.
	 */
	logFrames(): void {
		if (this.framesLogged) return;
		this.framesLogged = true;
		if (this.framesRing.length === 0) return;
		this.deps.log({ evt: 'match-frames', matchId: this.id, frames: this.framesRing });
	}

	/* ── A seat's stop preferences ──────────────────────────────────── */

	/**
	 * The escape hatch. Off by default; while it is on this seat passes no stop
	 * for itself, pays nothing for itself, and orders its own simultaneous
	 * triggers. A question with one answer is still answered for it.
	 */
	setFullControl(seat: number, on: boolean): ClientOutcome {
		const s = this.seats[seat];
		if (s === undefined || s.ai) return { ok: false, error: 'no-such-seat' };
		if (s.fullControl === on) return { ok: true };
		s.fullControl = on;
		this.deps.log({ evt: 'full-control', matchId: this.id, seat, on });
		this.gameLog.say(s, on ? 'full control on' : 'full control off');
		return { ok: true };
	}

	fullControl(seat: number): boolean {
		return this.seats[seat]?.fullControl ?? false;
	}

	setTriggerDecision(seat: number, key: string, decision: TriggerDecision): ClientOutcome {
		return this.autopilot.setTriggerDecision(seat, key, decision);
	}


	triggerDecisions(seat: number): RememberedTrigger[] {
		return [...(this.seats[seat]?.triggerDecisions.values() ?? [])];
	}

	setAutoYield(seat: number, on: boolean): ClientOutcome {
		return this.autopilot.setAutoYield(seat, on);
	}


	setPhaseStop(seat: number, phase: StopPhase | null): ClientOutcome {
		return this.autopilot.setPhaseStop(seat, phase);
	}


	phaseStop(seat: number): StopPhase | null {
		return this.seats[seat]?.phaseStop?.phase ?? null;
	}

	setStopPolicy(seat: number, policy: StopPolicy): ClientOutcome {
		return this.autopilot.setStopPolicy(seat, policy);
	}


	/**
	 * A restore's new game takes what every seat and the watchers were shown in the game it replaces
	 * (`visibility.ts`, "What a restore goes back to, it keeps"), before its first frame.
	 */
	inheritKnowledge(from: ForgeSession): void {
		for (const s of from.seats) this.seats[s.seat]?.projector.inherit(s.projector.carried());
		this.watcher.projector.inherit(from.watcher.projector.carried());
	}

	/** This seat's stop preferences, as the shortcut decisions read them. */
	stopPolicy(seat: number): StopPolicy {
		return this.seats[seat]?.policy ?? DEFAULT_STOP_POLICY;
	}

	/** The heap this game's undo history pins, as the bridge last said (capacity's `undoMb`). */
	undoBytes(): number {
		return this.undoHeld;
	}

	/** What this seat could take back now: its last `undo` line. */
	takeBack(seat: number): { can: boolean; version: number } | null {
		return this.undo.get(seat) ?? null;
	}

	/** Take back this seat's last action, at the history the other seat allowed (`SeatGui.java`'s `rewind`). */
	rewind(seat: number, version: number): void {
		this.rewinding.add(seat);
		this.command({ t: 'rewind', seat, version });
	}

	/**
	 * A priority the server is about to pass for `seat`. Forge keeps a checkpoint at every priority prompt, the ones
	 * the server passes for the seat included (`passOwnSpell`), so one step back from "the Bears resolved" is "the
	 * Bears on the stack, priority passed for you", and passing that again resolves the Bears again: an undo nobody
	 * could see. While the seat's undo is under way, such a prompt is rewound past instead, one more step of the
	 * same allowed undo, and true says the pass was not made. A refused step makes the pass ({@link onRewind}).
	 */
	rewindPast(seat: number): boolean {
		if (!this.rewinding.has(seat)) return false;
		this.deeperSent.add(seat);
		this.deps.log({ evt: 'undo-deeper', matchId: this.id, seat });
		this.command({ t: 'rewind', seat, version: this.undo.get(seat)?.version ?? 0, deeper: true });
		return true;
	}

	/** The seat was shown a prompt, or acted: its undo, if one was under way, has landed. */
	rewindLanded(seat: number): void {
		this.rewinding.delete(seat);
	}

	private onRewind(line: Extract<BridgeLine, { t: 'rewind' }>): void {
		const deeper = line.deeper === true && this.deeperSent.delete(line.seat);
		this.deps.log({ evt: 'undo-done', matchId: this.id, seat: line.seat, ok: line.ok, ...(deeper ? { deeper: true } : {}) });
		if (line.ok) return;
		this.rewindLanded(line.seat);
		if (deeper) {
			// Nothing older to go back to: the prompt it stood in for is passed after all, as the server meant to.
			this.command({ t: 'act', seat: line.seat, frame: { kind: 'act', method: 'selectButtonOk' } });
			return;
		}
		this.shell.undoMoved(line.seat);
	}

	/**
	 * `openView(myPlayers)` names the viewer. It is sent first, then any state
	 * that arrived before it, projected now that there is someone to project for.
	 */
	private openView(s: SeatState, frame: Extract<StateFrame, { method: 'openView' }>): void {
		const [playerId] = frame.payload.myPlayers;
		if (playerId === undefined) return;
		if (s.playerId !== null && s.playerId !== playerId) {
			// A seat's player cannot change mid-match; if it did, every projection
			// so far was for the wrong person.
			this.shell.fail(`seat ${s.seat} was reopened as player ${playerId}, was ${s.playerId}`);
			return;
		}
		s.playerId = playerId;
		s.projector.setViewer(playerId);
		this.keep(s, frame as unknown as ServerFrame);
		this.send(s, frame as unknown as ServerFrame);
		for (const early of s.early.splice(0)) this.sendState(s, early);
		this.tellWatchers(s, frame as unknown as ServerFrame);
		this.deps.log({ evt: 'seat-opened', matchId: this.id, seat: s.seat, playerId });

		if (this.shell.status === 'starting' && this.seats.every((x) => x.ai || x.playerId !== null)) {
			this.shell.status = 'running';
			for (const done of this.shell.runningWaiters.splice(0)) done({ ok: true });
			this.shell.armRejoinGrace();
		}
	}

	closeAsk(s: SeatState, callId: string): void {
		s.asks.delete(callId);
		s.folds.delete(callId);
		this.checkWaitingOn();
	}

	/**
	 * Fold the just-answered `getChoices` reveal (`reveal`, held in
	 * `s.pendingReveal` — already replied to `[]`, since Forge's game thread
	 * would not construct the real choice until it was; see `onFrame`'s own
	 * header) and the real discard choice right behind it (`choose`, still a
	 * live, unanswered ask) into ONE ask the browser actually answers —
	 * `chooseSingleEntityForEffect`, reusing its existing `delayedReveal`
	 * (already drawn by `games/magic/ui/src/play/prompts/ChoicePrompts.tsx`'s
	 * `DelayedRevealNote`, the "Rampant Growth shape"): the whole revealed hand
	 * stays visible, only the valid cards are clickable. See the module header
	 * above {@link newMatchId} for the ruling and the structural match that
	 * gets here.
	 *
	 * `owner` is the match's OTHER seat — correct for the 2-seat games this
	 * engine plays; a `DelayedReveal` naming the wrong of several opponents
	 * would need more than this to pick the right one, and nothing here claims
	 * to.
	 */
	private openMergedChoice(
		s: SeatState,
		reveal: Extract<ServerFrame, { kind: 'ask'; method: 'getChoices' }>,
		choose: Extract<ServerFrame, { kind: 'ask'; method: 'getChoices' }>,
	): void {
		const other = this.seats.find((o) => o !== s);
		const optionRefs = choose.choices.filter((c): c is ChoiceOption & { ref: NonNullable<ChoiceOption['ref']> } => c.ref !== null);
		const revealCards = reveal.choices
			.map((c) => c.ref)
			.filter((r): r is Extract<NonNullable<ChoiceOption['ref']>, { kind: 'card' }> => r !== null && r.kind === 'card');
		const merged = {
			kind: 'ask',
			callId: choose.callId,
			method: 'chooseSingleEntityForEffect',
			...(choose.source === undefined ? {} : { source: choose.source }),
			title: choose.message,
			optionList: optionRefs.map((c) => c.ref),
			delayedReveal: {
				cards: revealCards,
				zones: ['Hand'],
				owner: { kind: 'player', id: other?.playerId ?? -1 },
				messagePrefix: reveal.message,
			},
			isOptional: choose.min === 0,
		} as unknown as Extract<ServerFrame, { kind: 'ask'; method: 'chooseSingleEntityForEffect' }>;
		s.mergedChoice.set(choose.callId, {
			chooseCallId: choose.callId,
			keyByRef: new Map(optionRefs.map((c) => [`${c.ref.kind}:${c.ref.id}`, c.key])),
		});
		this.autopilot.openAskFrame(s, choose.callId, 'chooseSingleEntityForEffect', merged);
	}

	/** The frames held behind a reveal ({@link SeatState.behindReveal}), handled in Forge's order now that it is out. */
	private releaseReveal(s: SeatState): void {
		const held = s.behindReveal;
		s.behindReveal = [];
		for (const raw of held) this.onFrame(s.seat, raw);
		this.gameLog.releaseLog(s, false);
	}

	/**
	 * Show a reveal Forge has ALREADY been answered for (its `[]`, sent the instant it arrived:
	 * see `onFrame`'s header). Every reveal not claimed as the front half of a discard choice (Dark
	 * Confidant's top card, an opponent's hand shown by a tutor, …) still reaches the seat, because
	 * answering it must not take the information away. It goes as a `getChoices` reveal
	 * ({@link asReveal}) marked `displayOnly`, never registered as an ask: nothing waits on it, and
	 * the browser draws it as a notice the seat closes with its own OK, which sends nothing.
	 */
	private showReveal(s: SeatState, frame: RevealFrame): void {
		const named = frame.choices.filter((c) => c.ref === null).map((c) => c.label);
		const forceNotice = this.revealMustForceNotice(s, frame);
		this.deps.log({ evt: 'reveal-shown', matchId: this.id, seat: s.seat, callId: frame.callId, cards: choiceCardIds(frame.choices), ...(named.length > 0 ? { named } : {}), ...(forceNotice ? { forceNotice: true } : {}) });
		this.send(s, frame, 'displayOnly', forceNotice ? { forceNotice: true } : undefined);
		this.tellWatchers(s, frame, forceNotice ? { displayOnly: true, forceNotice: true } : { displayOnly: true });
	}

	/**
	 * Whether `frame`'s revealed cards must be SHOWN to the seat even though `games/magic/ui/src/play/board-view.ts`'s
	 * `drawsFaceUp` or `adapter.ts`'s `knownTop` might read them as already on the board: `frame.staysVisible === false`,
	 * which `SeatGui.java`'s `revealStaysAtLibraryTop` computes off Forge's live state (the resolving ability's own
	 * destination) on the same call that builds the reveal, before either seat's reply unblocks Forge. What the seat's wire
	 * already holds cannot say it: only one of the two seats is re-synced right behind a reveal. `staysVisible` is absent
	 * for a reveal with nothing in a library (a hand, Fact or Fiction's five), and a lasting look grant (Courser of
	 * Kruphix) reads "stays on top", so this is `false` only where a card is about to move.
	 */
	private revealMustForceNotice(s: SeatState, frame: RevealFrame): boolean {
		return frame.staysVisible === false;
	}

	closeAllAsks(): void {
		this.roster.cancelTell();
		for (const s of this.seats) {
			for (const callId of [...s.asks.keys()]) this.closeAsk(s, callId);
			this.disarmActWatch(s.seat);
			s.click = null;
			if (s.departure !== null) clearTimeout(s.departure);
			s.departure = null;
		}
	}

	/**
	 * {@link GameSession.replayed}: a command the EARLIER server had already sent, met again during
	 * a replay. Only the two that close an ask matter — without them a seat would be re-shown a
	 * modal it has already answered, because nothing the bridge SAYS records that an ask was
	 * answered. Moved here, unchanged, from `Match.onReplayedCommand`.
	 */
	replayed(command: BridgeCommand): void {
		if (command.t !== 'reply' && command.t !== 'abort') return;
		const s = this.seats[command.seat];
		if (s === undefined) return;
		s.replayAsks.delete(command.callId);
		this.closeAsk(s, command.callId);
	}

	/**
	 * {@link GameSession.resumed}: the replay is over and the host is ours. Every ask the earlier server
	 * left unanswered is one Forge is parked on, so each goes through `onFrame` now, live, in the order
	 * Forge asked them: put to the seat, or answered for real.
	 */
	resumed(): void {
		for (const s of this.seats) {
			const kept = [...s.replayAsks.values()];
			s.replayAsks.clear();
			for (const raw of kept) this.onFrame(s.seat, raw);
		}
	}

	/**
	 * {@link GameSession.notice}: the shell's own hook for words with no game state behind them —
	 * today only `'server-stopping'` (`Match.serverStopping`). Unchanged from before the hook
	 * existed: {@link endNotice} is what said it, directly, before `Match.serverStopping` moved
	 * behind this.
	 */
	notice(_kind: 'server-stopping', message: string): void {
		this.endNotice(message);
	}

	/**
	 * {@link GameSession.ended}: the match's one sweep at stop, fail or exit. `reason` is
	 * null for a stop, which has nothing to tell a seat — `tellSeatsItEnded` only runs for a real
	 * failure or exit. Idempotent in every piece (`logFrames`'s own guard, `endNotice`'s per-seat
	 * `endNotices` check, an empty `probes`/`asks` map), so `HostedMatch` calling this more than once
	 * for the same ending (`onExit` falling through to `fail`) is harmless.
	 */
	ended(reason: string | null): void {
		this.logFrames();
		this.closeAllAsks();
		if (reason !== null) this.tellSeatsItEnded(reason);
		for (const [, done] of this.probes) done({ error: 'the match ended' });
		this.probes.clear();
	}

	/**
	 * Every seat with a board is told, on its own stream, that this match is
	 * over and why — so a dead JVM reads as an ending, not as a game that went
	 * quiet. The reason's server path (`see …/bridge.stderr.txt`) stays in the
	 * log and the status route; the seat gets the cause.
	 */
	tellSeatsItEnded(reason: string): void {
		const cause = reason.split('; see ')[0] ?? reason;
		this.endNotice(`Forge stopped, and this match cannot continue: ${cause}.`);
	}

	/**
	 * The game is over for this seat: told once, and kept for every snapshot after it.
	 *
	 * The bridge's `gameover` line tells every seat with a board at once, with who lost. Forge's own
	 * `finishGame()` and the view's `GameOver` property are not enough on their own: both travel only
	 * if Forge happens to flush to that seat after the end, and a game that ends before Forge has
	 * started it (a concede during the deal) gets no `finishGame` at all and a final delta to one seat
	 * only — the other screen kept a live board with nothing to say the game was over. Forge's own
	 * call arrives after the line (`SeatGui.finishGame` emits the line first), so it is
	 * the same news and is not sent twice.
	 */
	finishSeat(s: SeatState, frame: ServerFrame): void {
		if (s.endNotices.some((n) => n.kind === 'finished')) return;
		s.endNotices.push({ kind: 'finished', frame });
		this.send(s, frame);
		this.tellWatchers(s, frame);
	}

	/** One ending, told once per seat and kept for every snapshot after it. */
	endNotice(message: string): void {
		for (const s of this.seats) {
			if (s.ai || s.playerId === null || s.endNotices.some((n) => n.kind === 'ended')) continue;
			const frame = {
				kind: 'notify',
				method: 'showErrorDialog',
				title: MATCH_ENDED_TITLE,
				message,
				matchEnded: true,
			} as ServerFrame;
			s.endNotices.push({ kind: 'ended', frame });
			this.send(s, frame);
			this.tellWatchers(s, frame);
		}
	}

	onLine(line: BridgeLine): void {
		switch (line.t) {
			case 'ready':
				for (const info of line.seats) {
					const s = this.seats[info.seat];
					if (s !== undefined) s.deck = info.deck;
					if (info.removed !== undefined && info.removed.length > 0) {
						this.deps.log({ evt: 'deck-cards-removed', error: 'Forge has no card for these and removes them from the deck', matchId: this.id, seat: info.seat, cards: info.removed });
					}
				}
				// `startMs` is this match's own start; the bridge's `bootMs` is the JVM's age, which on a warm
				// spare is however long it sat idle: about an hour, for a match ready in 0.4 s.
				this.deps.log({ evt: 'forge-ready', matchId: this.id, ...(line.startMs === undefined ? {} : { startMs: line.startMs }), jvmAgeMs: line.bootMs });
				return;
			case 'frame':
				if (line.input !== undefined && typeof line.frame === 'object' && line.frame !== null) this.inputOfRaw.set(line.frame, line.input);
				if (TRACE_FRAMES) this.deps.log({ evt: 'forge-frame', matchId: this.id, seat: line.seat, ...frameGist(line.frame), ...(line.input === undefined ? {} : { input: line.input }) });
				if (answersAnInput(line.frame)) {
					const answered = this.seats[line.seat];
					if (answered !== undefined) this.endClick(answered, 'answered', line.frame);
					this.disarmActWatch(line.seat);
				}
				if (showsAWindow(line.frame)) {
					const shown = this.seats[line.seat];
					const kept = shown === undefined ? null : barForgeKept(shown, line.frame);
					if (shown !== undefined) shown.staleBar = null;
					if (kept !== null) {
						// Forge's bar for this input is still the one the seat's act took off its screen: it goes back with the prompt.
						this.deps.log({ evt: 'bar-kept', matchId: this.id, seat: line.seat, label1: kept.label1, label2: kept.label2 });
						this.onFrame(line.seat, kept);
					}
				}
				// An ask or a selection is an input the seat is shown: a click held from before it is not for it.
				if (opensAnInput(line.frame)) {
					const shown = this.seats[line.seat];
					if (shown !== undefined) this.pairing.releaseHeldClick(shown, 'ask', null);
				}
				if (isRefusal(line.frame)) {
					const refused = this.seats[line.seat];
					if (refused !== undefined) this.onRefused(refused);
				}
				this.onFrame(line.seat, line.frame);
				return;
			case 'resent': {
				this.deps.log({ evt: 'asks-resent', matchId: this.id, seat: line.seat, callIds: line.callIds });
				const waiting = this.resentWaiters.get(line.seat) ?? [];
				this.resentWaiters.delete(line.seat);
				for (const done of waiting) done(line.callIds);
				return;
			}
			case 'input': {
				// Forge's input queue moved: whatever window was withheld is no longer what it waits on.
				const moved = this.seats[line.seat];
				if (moved !== undefined) {
					moved.inputMoves++;
					this.pairing.disarmStuckWindow(moved);
				}
				return;
			}
			case 'probe': {
				const done = this.probes.get(line.probeId);
				this.probes.delete(line.probeId);
				const { t: _t, ...result } = line;
				this.deps.log({ evt: 'probe', matchId: this.id, ...result });
				done?.({ answer: line.answer, ms: line.ms, error: line.error });
				return;
			}
			case 'log':
				this.gameLog.onGameLog(line);
				return;
			case 'log-truncated':
				this.gameLog.cutLog(line.keep);
				return;
			case 'undo': {
				const was = this.undo.get(line.seat);
				this.undo.set(line.seat, { can: line.can, version: line.version });
				if (line.bytes !== undefined) this.undoHeld = line.bytes;
				if (was?.can !== line.can || was.version !== line.version) this.shell.undoMoved(line.seat);
				return;
			}
			case 'rewind':
				this.onRewind(line);
				return;
			case 'rewound':
				this.deps.log({ evt: 'rewound', matchId: this.id });
				return;
			case 'dropped':
				// An act made on an input Forge had moved past: never applied, and the seat's bar is its again.
				if (line.why === STALE_ACT) {
					const stale = this.seats[line.seat];
					if (stale !== undefined) this.onRefused(stale, 'stale');
				}
				this.deps.log({ evt: 'bridge-dropped', matchId: this.id, seat: line.seat, method: line.method, card: line.card, why: line.why });
				return;
			case 'scan-overtaken':
				this.deps.log({ evt: 'scan-overtaken', matchId: this.id, seat: line.seat, input: line.input });
				return;
			case 'impersonated':
				// The AI made a play for a seat: never expected, so named loudly.
				this.deps.log({ evt: 'ai-acted-for-seat', matchId: this.id, seat: line.seat, card: line.card, ability: line.ability, controller: line.controller, thread: line.thread });
				return;
			case 'rejected':
			case 'stale':
			case 'pace':
			case 'pace-read':
			case 'unsupported': {
				const { t, ...detail } = line;
				this.deps.log({ evt: `bridge-${t}`, matchId: this.id, ...detail });
				return;
			}
		}
	}
	turn(): number | null {
		return this.watcher.projector.turnNumber();
	}

	openAsks(seat: number): number {
		return this.seats[seat]?.asks.size ?? 0;
	}
}


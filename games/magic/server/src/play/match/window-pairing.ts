/**
 * A Forge window's two halves, decided as one before the seat sees either: `showPromptMessage` and
 * `updateButtons` held until their partner arrives, the autopilot asked once on the pair
 * (`autopilot.ts`), and both halves sent or neither. With them the offer Forge sends around a window,
 * a click held while the seat's window is gone, and the safety net under every window withheld.
 */

import { cardName, type ClientFrame, type ServerFrame } from '@hadoku/forge-wire';
import type { ClientOutcome, MatchShell } from '@hadoku/game-server/play/match/shell';

import { readPromptFacts, type StopWindow } from '../prompt-facts.js';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
import type { MatchDeps } from '../match.js';
import type { Autopilot } from './autopilot.js';
import { ANSWER_SILENCE_MS, type ButtonsFrame, buttonsShape, type PromptFrame, PROMPT_HOLD_FLUSH_MS, promptShape, STUCK_WINDOW_MS, type StuckWindow, windowKey, windowMark } from './forge-frames.js';
import type { SeatState } from './seat-state.js';

/** What window pairing reads and moves of its game: the log, the clock, the frames it sends a seat, and the seat's own act. */
export interface WindowPairingSession {
	readonly id: string;
	readonly deps: Pick<MatchDeps, 'log'>;
	readonly shell: Pick<MatchShell<BridgeLine, BridgeCommand>, 'status'>;
	now(): number;
	send(s: SeatState, frame: ServerFrame): void;
	sendWindow(s: SeatState, first: ServerFrame, second: ServerFrame): void;
	disabledBar(bar: ButtonsFrame): ButtonsFrame;
	tellWatchers(s: SeatState, frame: ServerFrame): void;
	checkWaitingOn(): void;
	inputOf(frame: object): number | null;
	recordWindow(s: SeatState, decision: 'forwarded' | 'withheld', kind: StopWindow, why: string, prompt: PromptFrame | null, buttons: ButtonsFrame | null): void;
	fromClient(seat: number, frame: ClientFrame, input?: number): ClientOutcome;
}

export class WindowPairing {
	constructor(
		private readonly session: WindowPairingSession,
		private readonly autopilot: Autopilot,
	) {}

	/**
	 * Decide a window before the seat sees it.
	 *
	 * `showPromptMessage` and `updateButtons` are two halves of one Forge
	 * window. Forwarding each as it arrived and deciding afterwards put every
	 * auto-answered window on the wire for the milliseconds between them: a
	 * "Pay Mana Cost" and a "Stack: 1 to Resolve" pop-up drawn and withdrawn on
	 * every Bitterblossom cast. Now the half a decider can read is held until
	 * its partner arrives, the deciders run once on the pair, and both halves
	 * go out or neither does.
	 *
	 * Pairing follows each input's own order (see {@link WindowShape}): a
	 * `Priority:` prompt pairs with the bar that follows it, a payment or
	 * confirm prompt with the bar that preceded it. A newer bar replaces a held
	 * one, because a bar is state and only the latest is ever shown; a newer
	 * prompt never replaces a held one, it pushes the held one out first,
	 * because a prompt is a question. A held half nothing pairs with goes out
	 * undecided after {@link PROMPT_HOLD_FLUSH_MS}, or when an ask arrives.
	 * Whenever both halves go out, they go out as one ({@link sendWindow}).
	 */
	holdPromptWindow(s: SeatState, frame: PromptFrame | ButtonsFrame): void {
		// A frame of an input is Forge opening one since the last answer; a frame of none may be that answer's window again.
		if (this.session.inputOf(frame) !== null) s.answeredPrompt = null;
		else if (this.echoes(s, frame)) {
			this.withholdEcho(s, frame);
			return;
		}
		if (frame.method === 'showPromptMessage') {
			const shape = promptShape(frame);
			this.flushPendingPrompt(s);
			if (shape === 'priority' || shape === 'target') {
				// Any held bar belonged to the input before this one; this prompt's own bar is next.
				s.pendingButtons = null;
				s.pendingPrompt = frame;
				this.armPendingTimer(s);
				return;
			}
			if (shape !== null) {
				const buttons = s.pendingButtons !== null && buttonsShape(s.pendingButtons) === shape ? s.pendingButtons : null;
				s.pendingButtons = null;
				this.clearPendingTimer(s);
				this.decideWindow(s, frame, buttons, 'buttons-first');
				return;
			}
			// No decider reads this prompt, but a held bar is still its own: only a buttons-first input
			// (a confirm, a payment) leaves one parked, and its prompt is what comes next.
			const held = s.pendingButtons;
			s.pendingButtons = null;
			this.clearPendingTimer(s);
			if (held === null) {
				// A notice whose bar came first (`updateButtons`, then `showMessage`): the yield answers it
				// as its prompt lands, and the live bar already on the seat's screen goes dead.
				const wasLive = s.wireButtonsLive;
				const read = this.autopilot.readWindow(s);
				if (this.autopilot.yieldsNotice(s, read.facts) && this.autopilot.maybeAutoPass(s, read)) {
					if (wasLive && s.buttons !== null && s.buttons.method === 'updateButtons') this.session.send(s, this.session.disabledBar(s.buttons));
					return;
				}
				this.disarmStuckWindow(s);
				this.releaseOffer(s, this.session.inputOf(frame));
				this.session.send(s, frame);
				this.releaseHeldClick(s, 'other', frame);
			} else this.forwardUnpaired(s, frame, held, 'buttons-first');
			return;
		}
		if (s.pendingPrompt !== null) {
			if (buttonsShape(frame) === null) {
				const prompt = s.pendingPrompt;
				s.pendingPrompt = null;
				this.clearPendingTimer(s);
				this.decideWindow(s, prompt, frame, 'prompt-first');
				return;
			}
			this.flushPendingPrompt(s);
		}
		if (buttonsShape(frame) !== null) {
			s.pendingButtons = frame;
			this.armPendingTimer(s);
			return;
		}
		s.pendingButtons = null;
		this.clearPendingTimer(s);
		// A notice's bar: its prompt went out as it came, and the yield answers it here, before its
		// live OK reaches the seat.
		const read = this.autopilot.readWindow(s);
		if (this.autopilot.yieldsNotice(s, read.facts) && this.autopilot.maybeAutoPass(s, read)) return;
		this.releaseOffer(s, this.session.inputOf(frame));
		this.session.send(s, frame);
	}

	/**
	 * A prompt with no input that asks what the server last answered for this seat, or the bar after
	 * it, is that answered window shown again (a storm copy's target, after "Same target for all"):
	 * Forge has no input open for it, so a press on it lands on whatever input opens next. A wait, a
	 * yield or an empty notice asks something else, and also comes with no input open, so what the
	 * prompt asks decides it, not the bridge's `input` line.
	 */
	private echoes(s: SeatState, frame: PromptFrame | ButtonsFrame): boolean {
		const answered = s.answeredPrompt;
		const prompt = frame.method === 'showPromptMessage' ? frame : s.prompt;
		if (answered === null || prompt?.method !== 'showPromptMessage' || this.session.inputOf(prompt) !== null || promptShape(prompt) !== null) return false;
		return prompt.message === answered.message && prompt.card?.id === answered.card?.id;
	}

	/** An answered window shown again ({@link echoes}) is withheld; a live bar on the seat's screen goes dead. */
	private withholdEcho(s: SeatState, frame: PromptFrame | ButtonsFrame): void {
		const bar = frame.method === 'updateButtons' ? frame : null;
		if (bar !== null && s.wireButtonsLive) this.session.send(s, this.session.disabledBar(bar));
		const kind = readPromptFacts(this.autopilot.notesOf(s)).window;
		this.session.deps.log({ evt: 'prompt-withheld', matchId: this.session.id, seat: s.seat, kind, why: 'echo', method: frame.method });
		this.session.recordWindow(s, 'withheld', kind, 'echo', frame.method === 'showPromptMessage' ? frame : null, bar);
	}

	private armPendingTimer(s: SeatState): void {
		this.clearPendingTimer(s);
		const timer = setTimeout(() => this.flushPendingWindow(s), PROMPT_HOLD_FLUSH_MS);
		timer.unref();
		s.pendingTimer = timer;
	}

	private clearPendingTimer(s: SeatState): void {
		if (s.pendingTimer === null) return;
		clearTimeout(s.pendingTimer);
		s.pendingTimer = null;
	}

	/**
	 * Run the deciders once on a whole window and send both halves, or neither.
	 *
	 * An answered window is never shown. Its bar is sent only as a disabled
	 * correction, and only when the seat's screen still shows a live bar
	 * ({@link SeatState.wireButtonsLive}): priority coming back to a seat that
	 * never pressed anything leaves the previous window's OK live, and an old
	 * click must not answer whatever Forge has open by the time it lands. When
	 * the bar is already dead (the seat's own press disabled it), nothing is
	 * sent, because a disabled `updateButtons` still marks the browser's input
	 * live and would light the declare-attackers targets for an instant.
	 *
	 * A window left to the seat goes out in the order Forge sent it.
	 */
	private decideWindow(s: SeatState, prompt: PromptFrame, buttons: ButtonsFrame | null, order: 'prompt-first' | 'buttons-first'): void {
		this.disarmStuckWindow(s);
		// A window is a repeat of the one just answered only when the bridge says both are the same Forge
		// input. What they ask is no proof: one ability's two cost confirms ask the same of the same card.
		const input = this.session.inputOf(prompt) ?? (buttons === null ? null : this.session.inputOf(buttons));
		const key = windowKey(prompt, buttons);
		const last = s.answeredWindow;
		const repeat = input !== null && last !== null && last.input === input;
		// The seat already answered this input with a press of its bar: no decider presses on top of it.
		const pressed = input !== null && input === s.pressedInput;
		if (!repeat && last !== null && last.key === key) {
			this.session.deps.log({ evt: 'repeat-unproven', matchId: this.session.id, seat: s.seat, input, answered: last.input });
		}
		const offer = s.heldOffer;
		// Every decider reads the window as it stands now, once.
		const read = this.autopilot.readWindow(s);
		// At most one decider answers a window: each one that acts sends Forge a press.
		const why = repeat
			? 'repeat'
			: pressed
				? 'pressed'
				: this.autopilot.maybeSameTarget(s)
					? 'same-target'
					: this.autopilot.maybeAutoPass(s, read)
						? 'auto-pass'
						: this.autopilot.maybeConfirmChosenCost(s, read) || this.autopilot.maybeConfirmFreeSearch(s, read)
							? 'auto-confirm'
							: this.autopilot.maybeConfirmChosenTarget(s, read)
								? 'target-chosen'
								: this.autopilot.maybeAutoPay(s, read)
									? 'auto-pay'
									: this.autopilot.maybeCancelUnpayable(s, read)
										? 'auto-cancel'
										: 'kept';
		// A pressed window goes to the seat as it came: its screen keeps the window it answered until Forge moves on.
		const answered = why !== 'kept' && why !== 'pressed';
		s.answeredWindow = answered ? { input, key } : null;
		s.answeredPrompt = answered ? prompt : null;
		const kind = read.facts.window;
		if (answered) {
			// The seat is never offered cards for a window it is not shown: a click on them would be
			// held by Forge and taken by whatever input comes next, which then turns it away.
			s.heldOffer = null;
			// Held across two passes, a click would land on a game it was never made in.
			if (s.heldClick !== null) this.dropHeldClick(s, kind, 'passed-again');
			s.windowGone = true;
			s.passedAt = windowMark(prompt);
			s.offerInput = 'answered';
			const bar = buttons ?? (s.buttons?.method === 'updateButtons' ? s.buttons : null);
			if (s.wireButtonsLive && bar !== null) this.session.send(s, this.session.disabledBar(bar));
		} else {
			this.releaseOffer(s, input);
			if (buttons === null) this.session.send(s, prompt);
			else if (order === 'buttons-first') this.session.sendWindow(s, buttons, prompt);
			else this.session.sendWindow(s, prompt, buttons);
		}
		// A kept window names the rule that kept it (`maybeAutoPass` ran on it: every decider did),
		// and for `has-play` the cards, by the names this seat sees, so the log answers "why here?".
		const plays = answered || s.lastStop === null || !('plays' in s.lastStop) ? undefined : s.lastStop.plays;
		const kept =
			answered || pressed || s.lastStop === null
				? {}
				: { rule: s.lastStop.rule, ...(plays === undefined ? {} : { plays: plays.map((id) => ({ id, name: cardName(s.history.board, id) })) }) };
		this.session.deps.log({ evt: answered ? 'prompt-withheld' : 'prompt-forwarded', matchId: this.session.id, seat: s.seat, kind, why, ...(input === null ? {} : { input }), ...kept });
		if (answered) this.armStuckWindow(s, { prompt, buttons, offer, order, why, input });
		else {
			this.logOffered(s, kind);
			this.releaseHeldClick(s, kind, prompt);
		}
		this.session.recordWindow(s, answered ? 'withheld' : 'forwarded', kind, why, prompt, buttons);
		// The one place a HELD buttons-first or prompt-first pair is finally
		// sent (or disabled) — `wireButtonsLive` only reaches its real, final
		// value once this runs, so this is where the other seat's own fact
		// has to be re-checked too.
		this.session.checkWaitingOn();
	}

	/**
	 * The safety net under every withheld window: the seat is never left with nothing to answer while
	 * Forge waits on it. A window is withheld because the server's answer is on its way to Forge (or
	 * already took it); either way Forge's input queue moves (the bridge's `input` line) within
	 * milliseconds. If it has not moved in {@link STUCK_WINDOW_MS} and no other window or ask came,
	 * Forge is still blocked on this one, and it is shown to the seat as Forge sent it (`stuck-window`).
	 */
	private armStuckWindow(s: SeatState, w: Omit<StuckWindow, 'timer' | 'inputMoves'>): void {
		const timer = setTimeout(() => this.showStuckWindow(s), STUCK_WINDOW_MS);
		timer.unref();
		s.stuckWindow = { ...w, timer, inputMoves: s.inputMoves };
	}

	disarmStuckWindow(s: SeatState): void {
		if (s.stuckWindow === null) return;
		clearTimeout(s.stuckWindow.timer);
		s.stuckWindow = null;
	}

	private showStuckWindow(s: SeatState): void {
		const w = s.stuckWindow;
		s.stuckWindow = null;
		if (w === null || this.session.shell.status !== 'running' || s.inputMoves !== w.inputMoves || s.endNotices.length > 0) return;
		s.answeredWindow = null;
		const kind = readPromptFacts(this.autopilot.notesOf(s)).window;
		this.session.deps.log({ evt: 'stuck-window', matchId: this.session.id, seat: s.seat, kind, withheld: w.why, ...(w.input === null ? {} : { input: w.input }), ms: STUCK_WINDOW_MS });
		if (w.offer !== null) s.heldOffer = w.offer;
		this.releaseOffer(s, w.input);
		if (w.buttons === null) this.session.send(s, w.prompt);
		else if (w.order === 'buttons-first') this.session.sendWindow(s, w.buttons, w.prompt);
		else this.session.sendWindow(s, w.prompt, w.buttons);
		this.logOffered(s, kind);
		this.releaseHeldClick(s, kind, w.prompt);
		this.session.recordWindow(s, 'forwarded', kind, 'stuck-window', w.prompt, w.buttons);
		this.session.checkWaitingOn();
	}

	/**
	 * The seat is shown its very next window after a click held since its last one went
	 * ({@link SeatState.heldClick}). The click goes to Forge only where it means what the seat meant:
	 * a priority window, within {@link ANSWER_SILENCE_MS} of the click, in the same turn and phase,
	 * with the stack shorter by just the item the server passed for it, and the card still offered.
	 * Anything else and it is dropped (`click-stale`, with why): never cast across a game the seat
	 * did not see, nor handed to an input that would turn it away.
	 */
	releaseHeldClick(s: SeatState, kind: string, prompt: PromptFrame | null): void {
		s.windowGone = false;
		const held = s.heldClick;
		if (held === null) return;
		const card = held.frame.card.id;
		const now = windowMark(prompt);
		const why =
			kind !== 'priority'
				? 'not-priority'
				: this.session.now() - held.at > ANSWER_SILENCE_MS
					? 'too-late'
					: held.passed === null || held.passed.turn === null || held.passed.stack === null || now.turn !== held.passed.turn || now.phase !== held.passed.phase || now.stack !== held.passed.stack - 1
						? 'game-moved'
						: s.actionable?.includes(card) !== true
							? 'not-offered'
							: null;
		if (why !== null) {
			this.dropHeldClick(s, kind, why);
			return;
		}
		s.heldClick = null;
		this.session.deps.log({ evt: 'click-released', matchId: this.session.id, seat: s.seat, card, kind });
		// Decided here to mean the same on this window: it is made on this window's input.
		this.session.fromClient(s.seat, held.frame, s.shownInput ?? undefined);
	}

	private dropHeldClick(s: SeatState, kind: string, why: string): void {
		const held = s.heldClick;
		if (held === null) return;
		s.heldClick = null;
		this.session.deps.log({ evt: 'click-stale', matchId: this.session.id, seat: s.seat, card: held.frame.card.id, kind, why });
	}

	/**
	 * The `offered` record: the cards Forge offers a seat (its last `setWeaklySelectable`, [] after a
	 * clear) at a priority or payment window the seat is shown — logged only when the set differs
	 * from the one last logged for that seat, so a quiet turn costs nothing.
	 */
	private logOffered(s: SeatState, kind: string): void {
		if (kind !== 'priority' && kind !== 'payment') return;
		const cards = [...(s.actionable ?? [])].sort((x, y) => x - y);
		const key = cards.join(',');
		if (key === s.offeredLogged) return;
		s.offeredLogged = key;
		this.session.deps.log({ evt: 'offered', matchId: this.session.id, seat: s.seat, kind, cards });
	}

	/** A held prompt pushed out by a newer frame before its bar came: forwarded undecided, never lost. */
	private flushPendingPrompt(s: SeatState): void {
		const prompt = s.pendingPrompt;
		if (prompt === null) return;
		s.pendingPrompt = null;
		this.clearPendingTimer(s);
		this.forwardUnpaired(s, prompt, null);
	}

	/** Whatever is held, forwarded undecided: the safety flush, an ask, or a prompt no decider reads. */
	flushPendingWindow(s: SeatState): void {
		const prompt = s.pendingPrompt;
		const buttons = s.pendingButtons;
		s.pendingPrompt = null;
		s.pendingButtons = null;
		this.clearPendingTimer(s);
		if (prompt === null && buttons === null) {
			// Only an offer that waited: an ask between two inputs shows the next one nothing.
			if (s.heldOffer !== null) this.releaseOffer(s, this.session.inputOf(s.heldOffer));
			return;
		}
		this.forwardUnpaired(s, prompt, buttons);
	}

	/**
	 * Hold an offer (`setWeaklySelectable`) with the window it belongs to, or say it goes out now.
	 *
	 * Forge sends a window's offer around its two halves, in each input's own order: a priority
	 * window's before its prompt (`InputPassPriority.showNormalPrompt`), a payment's between its
	 * bar and its prompt (`InputPayMana.updateMessage`). Forwarded at once, the offer of a window
	 * the server then answers for the seat reached it live: the seat's click on it was held by
	 * Forge (`ActGate`) for the next input, which turned it away (monkey run 42337878389, Takenuma
	 * clicked at an auto-passed upkeep and refused at the draw step). So an offer that arrives
	 * before its input has shown a window, or while a window half is held, is held with that
	 * window ({@link decideWindow}). One of the very input whose window went out is a refresh of
	 * what the seat already sees (`InputAttack`'s re-push after every toggle), and goes out at
	 * once. One of any other input is the next window's, whatever came between: a seat shown a
	 * window and then a wait gets the next input's offer before its prompt, and that window may be
	 * the server's to pass (ei-end-turn-interrupt: bob's auto-passed Main 1 lit his Bolt for 9 ms,
	 * and his click on it was refused). Nothing held is lost: the window's own flush sends it.
	 */
	holdOffer(s: SeatState, frame: ServerFrame): boolean {
		const windowHeld = s.pendingPrompt !== null || s.pendingButtons !== null;
		if (!windowHeld && s.offerInput === 'shown' && this.session.inputOf(frame) === s.offerFor) return false;
		s.heldOffer = frame;
		if (!windowHeld) this.armPendingTimer(s);
		return true;
	}

	/** The held offer, sent ahead of the window it belongs to: that window, of `input`, is going to the seat. */
	private releaseOffer(s: SeatState, input: number | null): void {
		s.offerInput = 'shown';
		s.offerFor = input;
		const offer = s.heldOffer;
		if (offer === null) return;
		s.heldOffer = null;
		this.session.send(s, offer);
		this.session.tellWatchers(s, offer);
	}

	private forwardUnpaired(s: SeatState, prompt: PromptFrame | null, buttons: ButtonsFrame | null, order: 'prompt-first' | 'buttons-first' = 'prompt-first'): void {
		this.disarmStuckWindow(s);
		this.releaseOffer(s, (prompt === null ? null : this.session.inputOf(prompt)) ?? (buttons === null ? null : this.session.inputOf(buttons)));
		if (prompt !== null && buttons !== null) {
			if (order === 'buttons-first') this.session.sendWindow(s, buttons, prompt);
			else this.session.sendWindow(s, prompt, buttons);
		} else if (prompt !== null) this.session.send(s, prompt);
		else if (buttons !== null) this.session.send(s, buttons);
		const kind = readPromptFacts(this.autopilot.notesOf(s)).window;
		this.session.deps.log({ evt: 'prompt-forwarded', matchId: this.session.id, seat: s.seat, kind, why: 'unpaired' });
		this.logOffered(s, kind);
		this.releaseHeldClick(s, kind, prompt);
		this.session.recordWindow(s, 'forwarded', kind, 'unpaired', prompt, buttons);
		this.session.checkWaitingOn();
	}
}

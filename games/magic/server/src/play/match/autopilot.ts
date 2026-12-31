/**
 * The server's own answers for a seat of a Forge game: every stop it passes, every payment it
 * makes or cancels, every confirm and ask it answers because the seat has nothing to choose, and
 * the stop preferences each of those reads ({@link SeatState.policy}, full control, Auto Yield,
 * a phase stop). A window reaches these once, whole (`window-pairing.ts`); an ask reaches
 * {@link Autopilot.openAsk} before the seat is shown it.
 */

import { cardName, DELTA_TYPE, deltaKey, idsOf, type ChoiceOption, type ClientFrame, type ServerFrame, strOf, type TriggerDecision } from '@hadoku/forge-wire';
import { stopAt, stopCovers, type StopPhase } from '@hadoku/shared';
import type { ClientOutcome, MatchShell } from '@hadoku/game-server/play/match/shell';

import {
	answerability,
	chosenCostConfirm,
	decidePay,
	freeSearchConfirm,
	judgeStop,
	ONLY_SACRIFICE,
	onlyAnswer,
	onlySacrifice,
	passEmptiesPool,
	paymentCost,
	repeatedAbilityToPlay,
} from '../auto.js';
import {
	PAY_MANA,
	readPromptFacts,
	rememberWindow,
	type PromptFacts,
	type SeatNotes,
	type StopWindow,
	type WindowBefore,
} from '../prompt-facts.js';
import { FULL_CONTROL_POLICY, type StopPolicy } from '../stop-policy.js';
import { arrangeAsk, digAsk, exileOrder, sameCardsOrder } from '../arrange.js';
import { matchCards } from '../art.js';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
import { eachTypeAsk } from '../each-type.js';
import type { ForgeMatchSpec } from '../forge-spec.js';
import type { MatchDeps } from '../match.js';
import { modesAsk } from '../modes.js';
import { faceNames, namesForFormat } from '../names.js';
import type { ArtIds } from '../art-ids.js';
import { withNameFaces } from '../name-faces.js';
import type { SpellCopy } from '../spell-copiers.js';
import { chosenTargetConfirm, pickedBy, sameTargetAct, targetAbilityOf } from '../trigger-targets.js';
import { askGist, type ButtonsFrame, JUST_DISCARDED_TTL_MS, type PromptFrame, promptShape, TRACE_STOPS, YIELD_ACCEPT_LABEL, YIELD_DECLINE_LABEL } from './forge-frames.js';
import type { SeatState } from './seat-state.js';

/** What the autopilot reads and moves of its game: the seats, the log, the acts it sends Forge, the frames it sends a seat. */
export interface AutopilotSession {
	readonly id: string;
	readonly seats: readonly SeatState[];
	readonly spec: ForgeMatchSpec;
	/** Which Scryfall id each card of this match is (`art-ids.ts`): what a short card-name ask's cards are drawn by. */
	readonly art: ArtIds;
	readonly deps: Pick<MatchDeps, 'log' | 'phaseStopChanged' | 'spellCopiers' | 'formatNames'>;
	readonly shell: Pick<MatchShell<BridgeLine, BridgeCommand>, 'status'>;
	now(): number;
	command(command: BridgeCommand): void;
	send(s: SeatState, frame: ServerFrame): void;
	/** One line in this seat's game log, as Forge's own lines reach it ({@link GameLog.say}). */
	say(s: SeatState, message: string): void;
	disabledBar(bar: ButtonsFrame): ButtonsFrame;
	tellWatchers(s: SeatState, frame: ServerFrame): void;
	checkWaitingOn(): void;
	inputOf(frame: object): number | null;
	/** One more step of the seat's undo under way, in place of a pass the server is about to make ({@link ForgeSession.rewindPast}). */
	rewindPast(seat: number): boolean;
	/** The seat is shown this prompt: its undo, if one was under way, has landed. */
	rewindLanded(seat: number): void;
	flushPendingWindow(s: SeatState): void;
	recordWindow(s: SeatState, decision: 'forwarded' | 'withheld', kind: StopWindow, why: string, prompt: PromptFrame | null, buttons: ButtonsFrame | null): void;
}

/** What the seat was last told, and the `PromptFacts` read from it: {@link Autopilot.readWindow}. */
export type WindowRead = { notes: SeatNotes; facts: PromptFacts };

export class Autopilot {
	constructor(private readonly session: AutopilotSession) {}

	/**
	 * The card ids a discard choice JUST sent to Forge. The
	 * next `getChoices` REVEAL (`min === max === -1`) whose `choices` are
	 * exactly this set, for EITHER seat, is the discarder's own redundant
	 * "you have been shown what was taken" confirmation (`DiscardEffect.java`'s
	 * second `reveal()` call) — the operator's ruling is that nobody needs it,
	 * because the log and the graveyard already say what went. Cleared on use
	 * and by its own short timer, so a stale set can never survive to answer an
	 * UNRELATED later reveal that happens to name the same cards.
	 */
	justDiscarded: { ids: ReadonlySet<number>; timer: NodeJS.Timeout } | null = null;
	/** Every name either seat's deck (or a test scenario) plays — offered by a card-name ask whatever the format. */
	private deckNames: ReadonlySet<string> | null = null;
	/**
	 * Each seat's last two priority windows, by seat: the one whose prompt it was last judged on and
	 * the one before it. A window judged again (its bar re-sent, a yield pressed on it) is still
	 * measured against the one before it, never against itself.
	 */
	private readonly windows = new Map<number, { prompt: ServerFrame; latest: WindowBefore; before: WindowBefore | null }>();

	/**
	 * Remember (`ACCEPT`/`DECLINE`) or forget (`ASK`) this seat's answer to one
	 * optional trigger, in Forge: the bridge writes it into the seat's
	 * `YieldController`, and `confirmTrigger` answers from it instead of asking.
	 * The key must be one this seat was asked about — the open confirm's own
	 * trigger — or one it already remembers, so a seat cannot plant a key it
	 * was never shown.
	 */
	setTriggerDecision(seat: number, key: string, decision: TriggerDecision): ClientOutcome {
		const s = this.session.seats[seat];
		if (s === undefined || s.ai) return { ok: false, error: 'no-such-seat' };
		if (this.session.shell.status !== 'running') return { ok: false, error: `match is ${this.session.shell.status}` };
		const asked = s.prompt?.method === 'showPromptMessage' ? s.prompt.confirmAbility?.trigger : undefined;
		const name = asked?.key === key ? asked.name : s.triggerDecisions.get(key)?.name;
		if (name === undefined) return { ok: false, error: 'not a trigger this seat was asked about' };
		if (decision === 'ASK') s.triggerDecisions.delete(key);
		else s.triggerDecisions.set(key, { key, name, decision });
		this.session.deps.log({ evt: 'trigger-decision', matchId: this.session.id, seat, name, decision });
		this.session.command({ t: 'act', seat, frame: { kind: 'act', method: 'sendYieldUpdate', update: { update: 'triggerDecision', storageKey: key, decision } } });
		return { ok: true };
	}

	/**
	 * Sets {@link SeatState.autoYield} to the seat's CURRENT turn number —
	 * `s.projector.turnNumber()`, never this seat's own last prompt text,
	 * which can still be last turn's if the seat has not been prompted yet
	 * this turn. If a window is already open when this turns on, re-judge it
	 * at once rather than waiting for the next one.
	 */
	setAutoYield(seat: number, on: boolean): ClientOutcome {
		const s = this.session.seats[seat];
		if (s === undefined || s.ai) return { ok: false, error: 'no-such-seat' };
		s.autoYield = { turn: s.projector.turnNumber() ?? 0, on };
		this.session.deps.log({ evt: 'auto-yield', matchId: this.session.id, seat, on, turn: s.autoYield.turn });
		const wasLive = s.wireButtonsLive;
		if (on && this.maybeAutoPass(s, this.readWindow(s)) && wasLive && s.buttons !== null && s.buttons.method === 'updateButtons') {
			// The seat's own browser still shows the bar this just passed for it —
			// the same disabled correction `decideWindow` sends an answered window.
			this.session.send(s, this.session.disabledBar(s.buttons));
		}
		return { ok: true };
	}

	/**
	 * Hold this seat's priority at the next occurrence of `phase`, on either
	 * player's turn, once — or, with null, drop the stop it has. Set while the game
	 * is in `phase` (any combat step, for `COMBAT`), it is for the next occurrence.
	 * Untap and Cleanup are not stops (`StopPhaseSchema`): Forge opens no window
	 * there to hold.
	 */
	setPhaseStop(seat: number, phase: StopPhase | null): ClientOutcome {
		const s = this.session.seats[seat];
		if (s === undefined || s.ai) return { ok: false, error: 'no-such-seat' };
		const was = s.phaseStop?.phase ?? null;
		if (phase === was) return { ok: true };
		const turn = s.projector.turnNumber();
		if (phase === null) {
			s.phaseStop = null;
			this.session.deps.log({ evt: 'stop-cleared', matchId: this.session.id, seat, phase: was, why: 'player' });
		} else {
			const now = s.projector.phase();
			s.phaseStop = { phase, skipTurn: now !== null && stopCovers(phase, now) ? turn : null };
			this.session.deps.log({ evt: 'stop-set', matchId: this.session.id, seat, phase, turn, now, ...(was === null ? {} : { replaced: was }) });
		}
		this.session.deps.phaseStopChanged?.(seat, phase);
		return { ok: true };
	}

	/**
	 * Give ONE seat its own stop preferences.
	 *
	 * A policy is a value (`stop-policy.ts`), so this is an assignment and nothing more —
	 * the decisions read {@link SeatState.policy} at the moment the window opens,
	 * so a policy set mid-match applies to the next window and never retracts a
	 * press already made. Nothing is `say`-ed: a preference is not something Forge
	 * told the seat, and the log is where a shortcut nobody expected is diagnosed.
	 *
	 * There is no wire message that carries one yet, so the callers today are
	 * tests. `setFullControl` stays the escape hatch and is deliberately NOT
	 * expressed through this: it short-circuits before the policy is read.
	 */
	setStopPolicy(seat: number, policy: StopPolicy): ClientOutcome {
		const s = this.session.seats[seat];
		if (s === undefined || s.ai) return { ok: false, error: 'no-such-seat' };
		s.policy = policy;
		this.session.deps.log({
			evt: 'stop-policy',
			matchId: this.session.id,
			seat,
			unambiguousPayment: policy.unambiguousPayment,
			unpayableCost: policy.unpayableCost,
			skipNonStopPhases: policy.skipNonStopPhases,
		});
		return { ok: true };
	}

	/** `noteDiscardChoice`'s common tail: see the module header above {@link newMatchId}. */
	noteJustDiscarded(ids: ReadonlySet<number>): void {
		if (ids.size === 0) return;
		if (this.justDiscarded !== null) clearTimeout(this.justDiscarded.timer);
		const timer = setTimeout(() => {
			this.justDiscarded = null;
		}, JUST_DISCARDED_TTL_MS);
		timer.unref();
		this.justDiscarded = { ids, timer };
	}

	/** {@link noteJustDiscarded}, from a `getChoices` reply's chosen KEYS. */
	noteDiscardChoice(choices: readonly ChoiceOption[], keys: readonly string[]): void {
		const ids = new Set<number>();
		for (const k of keys) {
			const c = choices.find((c) => c.key === k);
			if (c !== undefined && c.ref !== null && c.ref.kind === 'card') ids.add(c.ref.id);
		}
		this.noteJustDiscarded(ids);
	}

	/**
	 * The five-line tail every ask-opening path ends in (folded
	 * from three copies that had drifted into "the same lines", not three
	 * genuinely different endings): register the open ask,
	 * send the frame, and let `checkWaitingOn` re-read what this seat is
	 * waiting on. `callId` and `method` travel separately from `frame` because
	 * {@link openMergedChoice}'s frame is a SYNTHESIZED one — its own
	 * `callId`/`method` are `choose`'s, not Forge's merged ask's.
	 *
	 * `checkWaitingOn`'s own doc used to keep a hand-written list of every
	 * caller "cheap to over-call" from; now there is exactly one call site for
	 * the ask-opening half of that list, and this comment is it.
	 */
	openAskFrame(s: SeatState, callId: string, method: string, frame: ServerFrame): void {
		s.asks.set(callId, { callId, method, frame, sentAt: this.session.now() });
		this.session.deps.log({ evt: 'ask-forwarded', matchId: this.session.id, seat: s.seat, callId, method, ...askGist(frame) });
		this.session.send(s, frame);
		this.session.checkWaitingOn();
	}

	/** Answer an ask the seat is never shown, and log why. */
	autoReply(s: SeatState, callId: string, method: string, why: string, result: unknown): void {
		this.session.deps.log({ evt: 'ask-auto-answered', matchId: this.session.id, seat: s.seat, callId, method, why });
		this.session.command({ t: 'reply', seat: s.seat, callId, result });
	}

	/**
	 * Whether this seat's stop keeps the priority window in `facts`: the first one
	 * at the stop's step (`stopAt`) spends the stop, and every later one in that
	 * same occurrence of the step is kept too, as full control would keep it. A
	 * window later in the stop's occurrence than its step — a combat nobody
	 * attacked in, on the opponent's turn — spends it unheld.
	 */
	private stopHolds(s: SeatState, facts: PromptFacts): boolean {
		if (facts.window !== 'priority' || !facts.mine || !facts.confirmLive || facts.phase === null) return false;
		const turn = s.projector.turnNumber();
		if (s.stopHeld !== null) {
			if (s.stopHeld.turn === turn && s.stopHeld.phase === facts.phase) return true;
			s.stopHeld = null;
		}
		const stop = s.phaseStop;
		if (stop === null || (stop.skipTurn !== null && stop.skipTurn === turn)) return false;
		const at = stopAt(stop.phase, facts.myTurn, facts.phase);
		if (at === 'wait') return false;
		s.phaseStop = null;
		this.session.deps.phaseStopChanged?.(s.seat, null);
		if (at === 'missed') {
			this.session.deps.log({ evt: 'stop-cleared', matchId: this.session.id, seat: s.seat, phase: stop.phase, why: 'missed', at: facts.phase, turn, myTurn: facts.myTurn });
			return false;
		}
		s.stopHeld = { turn, phase: facts.phase };
		this.session.deps.log({ evt: 'stop-fired', matchId: this.session.id, seat: s.seat, phase: stop.phase, at: facts.phase, turn, myTurn: facts.myTurn });
		return true;
	}

	/** What this seat was last told, as the stop decisions read it (`prompt-facts.ts`). */
	notesOf(s: SeatState): SeatNotes {
		const stackTopActivator = s.projector.stackTopActivator();
		const ownSpell = s.playerId !== null && stackTopActivator === s.playerId;
		return {
			playerId: s.playerId,
			prompt: s.prompt,
			buttons: s.buttons,
			actionable: s.actionable,
			openAsks: s.asks.size,
			creatures: s.projector.creatureCount(),
			floating: s.projector.floatingMana(),
			permanents: s.playerId === null ? null : idsOf(s.history.board.get(deltaKey(DELTA_TYPE.player, s.playerId)), 'Battlefield'),
			before: this.windowBefore(s),
			stackTopActivator,
			// Read only for the seat's own spell (`StopPolicy.holdForSpellCopy`).
			...(ownSpell ? { stackTopTypes: s.projector.stackTopSpellTypes(), spellCopiers: this.spellCopiersOffered(s) } : {}),
			// The bridge's facts about the set `actionable` holds.
			...(s.actionable !== null && s.weakly?.method === 'setWeaklySelectable'
				? {
						manaOnlyIds: s.weakly.manaOnly === undefined ? undefined : new Set(s.weakly.manaOnly.map((c) => c.id)),
						phaseRestrictedIds: s.weakly.phaseRestricted?.map((c) => c.id),
						animatesIds: s.weakly.animates?.map((c) => c.id),
						tappersIds: s.weakly.tappers?.map((c) => c.id),
						...(s.weakly.attackers === undefined ? {} : { attackers: s.weakly.attackers }),
					}
				: {}),
		};
	}

	/** The seat's priority window before the one its prompt in hand opens, or null when it has had none. */
	private windowBefore(s: SeatState): WindowBefore | null {
		const kept = this.windows.get(s.seat);
		if (kept === undefined) return null;
		return kept.prompt === s.prompt ? kept.before : kept.latest;
	}

	/**
	 * Keep the priority window in hand for the seat's next one to be measured against
	 * (`prompt-facts.ts`'s `rememberWindow`). A second read of one prompt refreshes it only while
	 * Forge's offer is still known: a pass drops the offer, and the window's plays are what it had.
	 */
	private rememberWindow(s: SeatState, { notes, facts }: WindowRead): void {
		const seen = rememberWindow(notes, facts);
		if (seen === null || s.prompt === null) return;
		const kept = this.windows.get(s.seat);
		if (kept === undefined || kept.prompt !== s.prompt) this.windows.set(s.seat, { prompt: s.prompt, latest: seen, before: kept?.latest ?? null });
		else if (seen.plays !== null) kept.latest = seen;
	}

	/**
	 * The seat's offered cards that copy spells from where each sits: a copy made by
	 * casting counts off the battlefield, one made by activating counts on it, and a
	 * card whose zone is unknown keeps both (a doubt keeps the stop).
	 */
	private spellCopiersOffered(s: SeatState): ReadonlyMap<number, readonly SpellCopy[]> {
		const out = new Map<number, readonly SpellCopy[]>();
		const index = this.session.deps.spellCopiers;
		if (index === undefined || s.actionable === null) return out;
		for (const id of new Set(s.actionable)) {
			const { name, zone } = s.projector.cardAt(id);
			const copies = name === null ? undefined : index(name)?.filter((c) => zone === null || (c.via === 'activate') === (zone === 'Battlefield'));
			if (copies !== undefined && copies.length > 0) out.set(id, copies);
		}
		return out;
	}

	/**
	 * What the seat was last told ({@link notesOf}) and the `PromptFacts` read from it. A window is
	 * read exactly once: {@link decideWindow} hands this one read to every decider, and each gate below
	 * asks ONE of `judgeStop`, `decidePay` or `decideCancel` of it.
	 */
	readWindow(s: SeatState): WindowRead {
		const notes = this.notesOf(s);
		return { notes, facts: readPromptFacts(notes) };
	}

	/**
	 * The ONE guard every auto-decision gate shares, over the window's read. Null means "not this
	 * gate's seat to decide for" — full control is on, the seat is an AI, or the match is not
	 * running — and every caller's own no-op is that null.
	 */
	private autoGateFacts(s: SeatState, read: WindowRead): WindowRead | null {
		return s.fullControl ? null : this.answerGateFacts(s, read);
	}

	/**
	 * {@link autoGateFacts} for the confirms that ask nothing the seat has not
	 * already answered — the cost of the ability it chose, its own target's "may",
	 * a search of its own hand — which full control leaves to the server too:
	 * full control is every stop and every real choice, never a question with one
	 * answer (the operator, 2026-10-19). `notes` rides along because those
	 * deciders read it directly rather than through `PromptFacts`.
	 */
	private answerGateFacts(s: SeatState, read: WindowRead): WindowRead | null {
		return s.ai || this.session.shell.status !== 'running' ? null : read;
	}

	/**
	 * Decline Forge's YIELD SUGGESTION the instant it appears, before a human or a script sees it.
	 *
	 * With no available action, `InputPassPriority.showMessage` can show "You have no available
	 * actions. Yield until your turn?" (or "… until stack clears?") instead of its priority prompt,
	 * with **"Accept"/"Decline"** (`lblAccept`, `lblDecline`) on the same buttons. Button 1 is still the
	 * `selectButtonOk` act, but while a suggestion is pending `InputPassPriority.onOk()` only records
	 * it and re-shows the priority prompt, never `stop()`: a seat's OK meant as "pass" is spent on a
	 * question it never saw, and the window looks unchanged (`scenario-ability-repeat.jvm.test.ts`'s
	 * Ponder case). `readPromptFacts` reads the suggestion as `'other'`, so no other decider presses it.
	 *
	 * **Not gated on `s.fullControl`**: this is no shortcut but Forge reinterpreting the next ordinary
	 * press. Declining is policy-neutral: `onCancel()` for a pending suggestion declines it and shows
	 * the same priority prompt `onOk()`'s accept would, so the real decision is unchanged.
	 */
	maybeDeclineYieldSuggestion(s: SeatState): void {
		if (s.ai || this.session.shell.status !== 'running') return;
		const buttons = s.buttons;
		if (buttons === null || buttons.method !== 'updateButtons') return;
		if (buttons.label1 !== YIELD_ACCEPT_LABEL || buttons.label2 !== YIELD_DECLINE_LABEL) return;
		if (!buttons.enable2) return;
		this.session.deps.log({ evt: 'yield-suggestion-declined', matchId: this.session.id, seat: s.seat });
		this.session.command({ t: 'act', seat: s.seat, frame: { kind: 'act', method: 'selectButtonCancel' } });
	}

	/**
	 * The seat's own act makes the bar it was shown stale: Forge tells the client the STACK changed
	 * (an `applyDelta`) before anything about the next priority window's buttons, which come only when
	 * `InputPassPriority` runs again. Until then the board can show the card on the stack under a live
	 * OK (an `own main phase` stop's), so the instant the act is forwarded the bar is disabled here,
	 * before the act reaches the bridge. Forge's own next `updateButtons` replaces it.
	 */
	disableStaleButtons(s: SeatState): void {
		const buttons = s.buttons;
		if (buttons === null || buttons.method !== 'updateButtons') return;
		if (!buttons.enable1 && !buttons.enable2) return;
		const disabled = this.session.disabledBar(buttons);
		if (buttons === s.pendingButtons) {
			// Held for its prompt, so never shown: the press was made on the bar before it, and this one
			// is still Forge's word on the window it opens. Recording the dead copy in its place had that
			// window judged on Auto and Cancel both dead (the monkey's `ask-unclassified` payment, runs
			// 45060204308 and 45131821243). The seat's screen goes dead all the same.
			this.session.send(s, disabled);
			this.session.checkWaitingOn();
			return;
		}
		s.staleBar = buttons;
		s.buttons = disabled;
		this.session.send(s, disabled);
		// An answer bar (the coin toss, the opening Keep/Mulligan, …) is
		// disabled here the instant the seat presses it — the one path that
		// changes `s.buttons` outside `onFrame`'s own tail.
		this.session.checkWaitingOn();
	}

	/** The seat's Auto Yield is on for this turn, and the window in hand is its own, live and asking nothing else. */
	private yieldOn(s: SeatState, facts: PromptFacts): boolean {
		return (
			s.autoYield !== null &&
			s.autoYield.on &&
			s.autoYield.turn === s.projector.turnNumber() &&
			facts.mine &&
			facts.confirmLive &&
			facts.openAsks === 0
		);
	}

	/**
	 * A notice the yield answers: on the other seat's turn, a prompt of no window shape (`promptShape`)
	 * whose bar's one live button is OK, with no selection and no payment open — see `maybeAutoPass`.
	 * The turn is the projector's active player: `facts.myTurn` reads the `Priority:` line, which a
	 * notice has none of.
	 *
	 * Never in the Declare Blockers step: there the notice is the block declaration (`InputBlock`, OK
	 * live, Cancel dead), and its OK declares no blocks. The operator, 2026-11-29: auto-yield never
	 * passes declare blockers, neither a yield already on nor one pressed on the open window. The step
	 * is the projector's phase, as the active player is, the same fact the board reads to offer blocks.
	 *
	 * The prompt and the bar are one input's (the bridge's tag, {@link inputOfFrame}): Forge
	 * sends "Waiting for A..." the instant the block's OK lands and its dead bar after it, so for a
	 * moment that prompt sat beside the block's live bar, and the yield pressed OK on a wait. That
	 * stray press reaches whatever Forge opens next (run 45174848553: two notices for one block).
	 */
	yieldsNotice(s: SeatState, facts: PromptFacts): boolean {
		const active = s.projector.activePlayer();
		return (
			this.yieldOn(s, facts) &&
			facts.window === 'other' &&
			!facts.cancelLive &&
			s.prompt !== null &&
			s.prompt.method === 'showPromptMessage' &&
			promptShape(s.prompt) === null &&
			s.buttons !== null &&
			this.session.inputOf(s.prompt) === this.session.inputOf(s.buttons) &&
			s.selection === null &&
			s.payment === null &&
			s.playerId !== null &&
			active !== null &&
			active !== s.playerId &&
			s.projector.phase() !== 'COMBAT_DECLARE_BLOCKERS'
		);
	}

	/**
	 * Pass a stop the seat cannot act in, **silently**: the phase is on the turn bar and the phase
	 * rail already, so the seat is told nothing (the operator, 2026-09-27, of the line it once said:
	 * *"i mostly hate all the text in the bottom right it's totally useless"*). The `auto-passed`
	 * log entry is where a pass nobody expected gets diagnosed.
	 *
	 * Returns whether it passed, so the caller withholds the `updateButtons` frame of a stop the
	 * seat was never given.
	 */
	maybeAutoPass(s: SeatState, read: WindowRead): boolean {
		const { facts } = read;
		// The prompt in hand was already passed on, so these buttons belong to the input
		// AFTER it (see `SeatState.passedOn`): not ours to press for.
		s.lastStop = null;
		if (s.prompt !== null && s.prompt === s.passedOn) {
			s.lastStop = { rule: 'passed-on' };
			return false;
		}
		this.rememberWindow(s, read);
		if (s.ai || this.session.shell.status !== 'running') {
			s.lastStop = { rule: 'gated' };
			return false;
		}
		const passed = this.judgeAutoPass(s, facts);
		if (!passed) this.session.rewindLanded(s.seat);
		return passed;
	}

	/** {@link maybeAutoPass} past its two guards: pass the stop, or keep it (false). */
	private judgeAutoPass(s: SeatState, facts: PromptFacts): boolean {
		/*
		 * The auto-yield override: every priority window on the OTHER seat's turn
		 * is passed — a stack with their spell on it included, the window already
		 * open when it was pressed included — on `judgeStop`'s own entry guards.
		 *
		 * And so is a notice: a window whose one live button is OK, asking nothing
		 * to be picked. The operator, 2026-11-17: *"clicking auto-yield should pass
		 * through the active decision."* A Yes/No confirm has two live buttons, and a
		 * pick is a selection, a payment or an ask: none is a notice. The block
		 * declaration has a notice's shape and is never one (`yieldsNotice`).
		 *
		 * It outranks full control: pressing Auto Yield is the seat saying so for
		 * this turn, and full control is a standing "ask me". The operator,
		 * 2026-10-14, in full control with a stack item held: *"auto-yield should
		 * work even for things already on the stack."*
		 */
		const notice = this.yieldsNotice(s, facts);
		// Every window but the one whose pass would end the step with floating mana (`passEmptiesPool`).
		const yieldsNow = notice || (this.yieldOn(s, facts) && facts.window === 'priority' && !facts.myTurn && !passEmptiesPool(facts));
		if (s.fullControl && !yieldsNow) {
			s.lastStop = { rule: 'gated' };
			return false;
		}
		// The seat's own stop outranks every shortcut below, the yield included.
		if (this.stopHolds(s, facts)) {
			s.lastStop = { rule: 'stop-at' };
			return false;
		}
		const judged = yieldsNow ? null : judgeStop(facts, s.policy);
		const phase = judged === null ? (notice ? 'notice' : (facts.phaseLabel ?? 'priority')) : judged.pass;
		s.lastStop = judged === null ? { rule: 'auto-yield' } : { rule: judged.rule, ...(judged.plays === undefined ? {} : { plays: judged.plays }) };
		/*
		 * Behind `CARDTABLE_PLAY_PROBE=1` (the e2e harness's servers): every
		 * decision, kept or passed, with the facts it was made on. 2026-10-03's
		 * three CI-only reds each ended on a first priority prompt the server
		 * never answered, and the log had only the passes — a stop that was
		 * KEPT left no line, so which fact kept it could not be read.
		 */
		if (TRACE_STOPS) {
			this.session.deps.log({
				evt: 'stop-decided',
				matchId: this.session.id,
				seat: s.seat,
				decision: phase ?? 'kept',
				rule: s.lastStop.rule,
				window: facts.window,
				phase: facts.phase,
				myTurn: facts.myTurn,
				stackEmpty: facts.stackEmpty,
				mine: facts.mine,
				sources: facts.sources?.length ?? null,
				nonManaSources: facts.nonManaSources?.length ?? null,
				newPlays: facts.newPlays.length,
				phaseRestricted: facts.phaseRestricted.length,
				animates: facts.animates.length,
				tappers: facts.tappers.length,
				attackers: facts.attackers,
				openAsks: facts.openAsks,
				buttons: s.buttons !== null && s.buttons.method === 'updateButtons' ? [s.buttons.enable1, s.buttons.enable2] : null,
			});
		}
		if (phase === null) return false;
		s.passedOn = s.prompt;
		// Forge clears the set as the input stops; drop ours with it so the next
		// stop is judged on the next answer rather than on this one.
		s.actionable = null;
		// Mid-undo, a priority the seat would never have seen is a checkpoint to go back past, not to pass again.
		if (facts.window === 'priority' && this.session.rewindPast(s.seat)) return true;
		const input = s.prompt === null ? null : this.session.inputOf(s.prompt);
		this.session.deps.log({
			evt: 'auto-passed',
			matchId: this.session.id,
			seat: s.seat,
			phase,
			rule: s.lastStop.rule,
			...(yieldsNow ? { why: 'auto-yield' } : {}),
			...(input === null ? {} : { input }),
			// The frames ring keeps no notice (it has no `promptShape`): what was answered for the seat is here.
			...(notice && s.prompt !== null && s.prompt.method === 'showPromptMessage' ? { message: s.prompt.message } : {}),
		});
		this.session.command({ t: 'act', seat: s.seat, frame: { kind: 'act', method: 'selectButtonOk' } });
		return true;
	}

	/**
	 * Press Forge's own Auto for a payment with one source — and say nothing
	 * extra: `trackPayment` already says what was paid and what tapped, which is
	 * the whole record either way (#8).
	 *
	 * Only for a payment that follows this seat's own cast or activation
	 * (`Payment.own`): an "unless pays" cost another player's spell puts on it, a
	 * trigger's "you may pay" or a ward cost is shown to the seat with Forge's own
	 * pay and Cancel, never paid for it (`auto.ts`'s `decidePay`).
	 *
	 * Returns whether it pressed Auto for this cost just now, so the caller can
	 * withhold the prompt.
	 */
	maybeAutoPay(s: SeatState, read: WindowRead): boolean {
		const gate = this.autoGateFacts(s, read);
		if (gate === null) return false;
		const cost = s.payment?.own === true ? decidePay(gate.facts, s.policy) : null;
		if (cost === null || s.autoPaid === cost) return false;
		s.autoPaid = cost;
		s.payment!.autoPressed = true;
		this.session.deps.log({ evt: 'auto-paid', matchId: this.session.id, seat: s.seat, cost });
		this.session.command({ t: 'act', seat: s.seat, frame: { kind: 'act', method: 'selectButtonOk' } });
		return true;
	}

	/**
	 * Take the only legal sacrifice for the seat ({@link onlySacrifice}): the held set and its
	 * prompt never reach the seat's screen, and the bar Forge sends with them goes out dead.
	 * Under full control too: full control is every real choice, never a question with one answer.
	 * Returns whether it picked.
	 */
	maybeOnlySacrifice(s: SeatState, prompt: PromptFrame): boolean {
		const gate = this.answerGateFacts(s, this.readWindow(s));
		const others = s.asks.size;
		const act = gate === null ? null : onlySacrifice({ ...gate.notes, openAsks: others }, s.heldSelection[0] ?? null);
		if (act === null || act.method !== 'selectCard') return false;
		this.dropHeldSelection(s);
		s.pickedSacrifice = true;
		// A held half from the input before this one is not this pick's.
		this.session.flushPendingWindow(s);
		const cards = [act.card, ...act.otherCardViewsToSelect].map((c) => ({ id: c.id, name: cardName(s.history.board, c.id) }));
		this.session.deps.log({ evt: 'auto-picked', matchId: this.session.id, seat: s.seat, why: ONLY_SACRIFICE, cards });
		this.session.recordWindow(s, 'withheld', 'other', 'only-sacrifice', prompt, null);
		this.session.command({ t: 'act', seat: s.seat, frame: act });
		return true;
	}

	/** The held selection, on the seat's wire after all: its prompt left the pick to the seat. */
	releaseHeldSelection(s: SeatState): void {
		for (const held of s.heldSelection.splice(0)) {
			this.session.send(s, held);
			this.session.tellWatchers(s, held);
		}
		this.session.checkWaitingOn();
	}

	/** The held selection is the server's to make: the seat never sees it open, or close. */
	dropHeldSelection(s: SeatState): void {
		s.heldSelection = [];
		s.selectionUnseen = true;
	}

	/** `setHighlighted` is incremental and signed: folded into the seat's open selection (`SeatState.highlighted`). */
	foldHighlighted(s: SeatState, frame: Extract<ServerFrame, { method: 'setHighlighted' }>): void {
		for (const entity of frame.entities) {
			const key = `${entity.kind}:${entity.id}`;
			if (frame.on) s.highlighted.set(key, entity);
			else s.highlighted.delete(key);
		}
	}

	/**
	 * A seat's pick on a trigger's target selection: the ability's target is chosen (its "may" is
	 * answered by that), and with `sameTarget` the identical triggers still waiting take it too.
	 */
	noteTargetPick(s: SeatState, frame: ClientFrame): void {
		const picked = pickedBy(frame);
		const asked = targetAbilityOf(s.prompt);
		if (picked === null || asked === null) return;
		s.chosenTargets.add(asked.abilityId);
		const same = frame.kind === 'act' && (frame.method === 'selectPlayer' || frame.method === 'selectCard') && frame.sameTarget === true;
		s.sameTarget = same && asked.more > 0 ? { trigger: asked.trigger, target: picked } : null;
	}

	/**
	 * The next identical trigger's target, answered from the seat's "same target for all" — under
	 * Full Control too: the seat said so for exactly these. Returns whether it answered.
	 */
	maybeSameTarget(s: SeatState): boolean {
		if (s.ai || this.session.shell.status !== 'running') return false;
		const act = sameTargetAct(s.prompt, s.selection, s.sameTarget);
		const asked = targetAbilityOf(s.prompt);
		if (act === null || asked === null) return false;
		s.chosenTargets.add(asked.abilityId);
		this.session.deps.log({ evt: 'same-target', matchId: this.session.id, seat: s.seat, trigger: asked.trigger, target: s.sameTarget?.target, more: asked.more });
		// The last of the group: nothing Forge asks after it is the chain's.
		if (asked.more === 0) s.sameTarget = null;
		this.session.command({ t: 'act', seat: s.seat, frame: act });
		return true;
	}

	/** The ability the seat chose (or none), with no cost confirm of it answered yet. */
	choose(s: SeatState, ability: { hostCard: number; abilityId: number } | null): void {
		s.chosenAbility = ability;
		s.confirmedCosts = new Set();
	}

	/**
	 * The seat's own pick from `getAbilityToPlay`, unless a payment is open: then it is a mana
	 * ability paying that cost (an Island clicked for Chromatic Star's {1}), and the ability being
	 * paid for stays the chosen one, so its sacrifice confirm is still answered for the seat.
	 */
	chooseUnlessPaying(s: SeatState, ability: { hostCard: number; abilityId: number }): void {
		if (s.payment !== null) return;
		this.choose(s, ability);
	}

	/** Yes to "Do you want to …?" for an ability whose target this seat chose. Returns whether it answered. */
	maybeConfirmChosenTarget(s: SeatState, read: WindowRead): boolean {
		const gate = this.answerGateFacts(s, read);
		if (gate === null) return false;
		const abilityId = chosenTargetConfirm(gate.notes, s.chosenTargets);
		if (abilityId === null) return false;
		s.chosenTargets.delete(abilityId);
		return this.pressOk(s, 'the seat chose its target');
	}

	/**
	 * Answer Yes to a cost confirm for the ability this seat just
	 * chose (*"it AGAIN asks me if i want to sacrifice the augur of skulls. thats a
	 * redundant ask."*). Once per question of that choice ({@link SeatState.confirmedCosts}).
	 * Returns whether it answered, so the caller withholds the prompt.
	 */
	maybeConfirmChosenCost(s: SeatState, read: WindowRead): boolean {
		const gate = this.answerGateFacts(s, read);
		if (gate === null) return false;
		const why = chosenCostConfirm(gate.notes, s.chosenAbility);
		const question = gate.notes.prompt?.method === 'showPromptMessage' ? gate.notes.prompt.message : null;
		if (why === null || question === null || s.confirmedCosts.has(question)) return false;
		s.confirmedCosts.add(question);
		return this.pressOk(s, why);
	}

	/**
	 * Yes to an optional search of the seat's own hand ({@link freeSearchConfirm}): the card
	 * choice that follows is where the seat says yes or no. Returns whether it answered, so the
	 * caller withholds the prompt.
	 */
	maybeConfirmFreeSearch(s: SeatState, read: WindowRead): boolean {
		const gate = this.answerGateFacts(s, read);
		if (gate === null) return false;
		const why = freeSearchConfirm(gate.notes);
		if (why === null) return false;
		return this.pressOk(s, why);
	}

	/** OK for the seat, to a confirm it is never shown, logged with why (`auto-confirmed`). True, for the decider to return. */
	private pressOk(s: SeatState, why: string): true {
		this.session.deps.log({ evt: 'auto-confirmed', matchId: this.session.id, seat: s.seat, why });
		this.session.command({ t: 'act', seat: s.seat, frame: { kind: 'act', method: 'selectButtonOk' } });
		return true;
	}

	/**
	 * Press Forge's own Cancel for a payment nothing can pay — {@link answerability}
	 * on the payment window. Item 7, *"it's confusing i have to click 'cancel' to not
	 * pay manaleak when i dont even have enough mana"*, and the operator, 2026-10-26,
	 * of Punishing Fire's {R}: *"i can't pay the cost for punishing fire, why did it
	 * even ask me?"*
	 *
	 * Commanded exactly as the Auto press above is, on the act
	 * `games/magic/packages/forge-wire` carries (`tier-a.ts:51`, `:196`) and
	 * the browser already sends (`games/magic/ui/src/play/live/match.ts`). Nothing is
	 * said: the cast never happened, so there is no cost to account for, and the
	 * board returning to priority IS the answer. The window itself is answered,
	 * so it is never shown — the operator, 2026-10-14: *"chain lightning should
	 * not ask me to play red red if i cannot pay."*
	 *
	 * Never inside a payment Auto was pressed for (by the server or the seat):
	 * Forge re-sends the prompt between the taps it makes, with the cost not yet
	 * paid and Auto dead, and that window is Forge paying, not Forge stuck.
	 * Returns whether it pressed, so the caller withholds the window.
	 *
	 * A cost another player's spell or a trigger put on the seat is answered the
	 * same way and then said once, to every seat ({@link sayUnpaid}). The seat is
	 * never shown the question, and the lines around its answer — the trigger, then
	 * "Send countered spell to Graveyard" — say neither that the seat was asked to
	 * pay nor that it could not, which is the one fact that explains them. No
	 * refusal is shown either way: the seat tried nothing.
	 */
	maybeCancelUnpayable(s: SeatState, read: WindowRead): boolean {
		const gate = this.autoGateFacts(s, read);
		if (gate === null || s.payment === null || s.payment.autoPressed) return false;
		if (s.payment.card !== null && s.payment.card === s.paidInto) return false;
		const { facts } = gate;
		if (facts.openAsks > 0 || !facts.mine || facts.window !== 'payment') return false;
		const message = gate.notes.prompt?.method === 'showPromptMessage' ? gate.notes.prompt.message : null;
		if (message === null || s.autoCancelled === message) return false;
		const verdict = answerability({ kind: 'payment', facts });
		if (verdict.verdict !== 'unanswerable') {
			if (verdict.verdict === 'unclassified') this.logUnclassified(s, 'payment', s.payment.card, message);
			return false;
		}
		if (s.policy.unpayableCost !== 'cancel') return false;
		s.autoCancelled = message;
		const own = s.payment.own;
		this.session.deps.log({ evt: 'ask-unanswerable', matchId: this.session.id, seat: s.seat, card: s.payment.card, method: 'payment', why: verdict.why });
		this.session.deps.log({ evt: 'auto-cancelled', matchId: this.session.id, seat: s.seat, cost: facts.cost, own });
		// Scoped to the payment: Forge may finish it (Auto already paying) before a plain Cancel
		// lands, which then ends the turn at the next priority window (af57, run 39163377412).
		this.session.command({ t: 'cancel-payment', seat: s.seat });
		// The seat did not cancel it: a refusal it sees, as Forge's own turned-away click is. Only of
		// its own play (`Payment.own`): a cost another player's spell or a trigger puts on the seat
		// (Mana Tithe's {1}) was never something it tried, and its answer is what happens next (the
		// operator, 2026-11-19: *"it shouldn't show that error text unless i was trying to do something"*).
		if (own) this.session.send(s, { kind: 'notify', method: 'flashIncorrectAction', cause: 'unpayable' });
		else if (facts.cost !== null) this.sayUnpaid(s, facts.cost);
		return true;
	}

	/**
	 * `<player> cannot pay <cost>.`, with the card the payment was for when the prompt named
	 * one, to every human seat in the words of the game's own log (the player's name as Forge
	 * has it, which each client renames as it renames every line's). The payer's own seat is
	 * told in the same words: "you cannot pay" would read as the board scolding, and this is
	 * the game's account of what happened, like the lines around it.
	 */
	private sayUnpaid(s: SeatState, cost: string): void {
		const board = s.history.board;
		const payer = s.playerId === null ? null : strOf(board.get(deltaKey(DELTA_TYPE.player, s.playerId)), 'Name');
		const card = s.payment?.card ?? null;
		const name = card === null ? null : cardName(board, card);
		const text = `${payer ?? 'A player'} cannot pay ${cost}${name === null ? '' : ` for ${name}`}.`;
		for (const seat of this.session.seats) if (!seat.ai && seat.playerId !== null) this.session.say(seat, text);
	}

	/** A question {@link answerability} cannot classify: forwarded as today, never dropped, and said once. */
	logUnclassified(s: SeatState, method: string, card: number | null, question: string): void {
		const key = `${method}\n${question}`;
		if (s.unclassifiedLogged === key) return;
		s.unclassifiedLogged = key;
		this.session.deps.log({ evt: 'ask-unclassified', matchId: this.session.id, seat: s.seat, card, method });
	}

	/**
	 * The payment prompt this seat is shown, opened and closed: what the auto-pay and
	 * auto-cancel decisions read. What a cast paid is in Forge's own game log (its
	 * `MANA` entries, one per mana ability), which {@link onGameLog} forwards.
	 */
	trackPayment(s: SeatState, message: string, card: number | null): void {
		const cost = paymentCost(message);
		// What the prompt says besides its cost names the payment: an attack tax per attacker, a
		// trigger per card. Forge asks them back to back with no other prompt between.
		const head = cost === null ? null : message.replace(PAY_MANA, '');
		if (s.payment !== null && s.payment.head !== head) {
			// The payment closed: the next one earns its own press of either button.
			s.payment = null;
			s.autoPaid = null;
			s.autoCancelled = null;
			if (cost === null) {
				s.paidInto = null;
				this.session.checkWaitingOn();
			}
		}
		if (cost === null || head === null) return;
		if (s.payment === null || s.payment.cost !== cost) {
			// Whose decision the payment is, settled once as it opens: the seat's own when it pays
			// for the card whose ability this seat chose (`Payment.own`).
			const own = s.payment?.own ?? (s.chosenAbility !== null && s.chosenAbility.hostCard === card);
			s.payment = { cost, own, head, card: s.payment?.card ?? card, autoPressed: s.payment?.autoPressed ?? false };
			this.session.checkWaitingOn();
		}
	}

	/**
	 * Register and show one ask, after Forge's own re-ask shortcut and "one
	 * legal reply is not a question" have each had a chance to answer it first
	 * — the ask-opening half of `onFrame`'s generic tail, factored out so a
	 * reveal buffered for R4's fold (see the module header above
	 * {@link newMatchId}) can be released exactly as if it had arrived on its
	 * own. Nothing else in that tail applies to an ask frame (every other
	 * branch there gates on a notify method an ask never carries), so sending
	 * it here is complete, not a partial duplicate.
	 */
	openAsk(s: SeatState, offered: Extract<ServerFrame, { kind: 'ask' }>): void {
		const owed = s.owed;
		s.owed = null;
		const paid = owed?.answer(offered) ?? null;
		if (paid !== null) {
			s.owed = paid.owed;
			this.autoReply(s, offered.callId, offered.method, owed!.why, paid.result);
			return;
		}
		const sheet = eachTypeAsk(offered);
		if (sheet !== null && offered.method === 'getChoices') {
			s.folds.set(offered.callId, offered);
			this.openAskFrame(s, offered.callId, sheet.method, sheet);
			return;
		}
		const frame = arrangeAsk(offered) ?? modesAsk(offered) ?? this.narrowNames(s, offered);
		const clicked = frame.method === 'getAbilityToPlay' && frame.hostCard.id === s.clicked;
		if (frame.method === 'getAbilityToPlay') s.clicked = null;
		// A question the seat cannot answer is never put to it, in any mode (`auto.ts`'s `answerability`).
		const verdict = clicked ? null : answerability({ kind: 'ask', frame });
		if (verdict?.verdict === 'unanswerable' && verdict.answer.t === 'reply') {
			const card = frame.source?.card.id ?? null;
			this.session.deps.log({ evt: 'ask-unanswerable', matchId: this.session.id, seat: s.seat, card, method: frame.method, why: verdict.why });
			this.autoReply(s, frame.callId, frame.method, verdict.why, verdict.answer.result);
			return;
		}
		if (verdict?.verdict === 'unclassified') this.logUnclassified(s, frame.method, frame.source?.card.id ?? null, frame.callId);
		// One legal reply is no question in any mode; full control keeps only the order of simultaneous triggers.
		const policy = s.fullControl ? FULL_CONTROL_POLICY : s.policy;
		const auto = repeatedAbilityToPlay(frame, s.lastAbilityToPlay) ?? (clicked ? null : (onlyAnswer(frame, policy) ?? sameCardsOrder(frame) ?? exileOrder(frame)));
		if (auto !== null) {
			// `chosenAbility` only for an offer the seat's own click opened (the same ability it chose
			// on its last click of this card): an ability the server played (a trigger, an effect's
			// cast) is not one the seat chose, and Forge's re-ask inside one activation is that choice already.
			if (frame.method === 'getAbilityToPlay') {
				s.lastAbilityToPlay = { hostCard: frame.hostCard.id, abilityId: (auto.result as { id: number }).id };
				if (clicked) this.chooseUnlessPaying(s, s.lastAbilityToPlay);
			}
			// A discard choice Forge left only one legal reply for
			// (`onlyAnswer`'s own "one option") still owes its later echo nothing.
			if (frame.method === 'getChoices' && frame.min > 0) this.noteDiscardChoice(frame.choices, auto.result as string[]);
			this.autoReply(s, auto.callId, auto.method, auto.why, auto.result);
			return;
		}
		const folded = digAsk(frame);
		if (folded !== null && frame.method === 'chooseEntitiesForEffect') {
			s.folds.set(frame.callId, frame);
			this.openAskFrame(s, frame.callId, folded.method, folded);
			return;
		}
		this.openAskFrame(s, frame.callId, frame.method, frame);
	}

	/**
	 * A card-name ask offers what the match's format allows and the decks play (`names.ts`). A pack's names
	 * (`faces`: Booster Tutor's, a spellbook's) are cards to pick from, not a name to say: offered whole, as
	 * its cards (`name-faces.ts`).
	 */
	private narrowNames(s: SeatState, frame: Extract<ServerFrame, { kind: 'ask' }>): Extract<ServerFrame, { kind: 'ask' }> {
		if (frame.method !== 'getChoices' || frame.names === undefined) return frame;
		if (frame.faces !== undefined) {
			this.session.deps.log({ evt: 'name-ask', matchId: this.session.id, seat: s.seat, callId: frame.callId, offered: frame.names.length, shown: frame.names.length, faces: true });
			return withNameFaces(frame, this.session.art) as typeof frame;
		}
		const format = this.session.spec.format ?? null;
		const legal = format === null ? null : (this.session.deps.formatNames?.(format) ?? null);
		this.deckNames ??= faceNames(matchCards(this.session.spec).map((card) => card.name));
		const names = namesForFormat(frame.names, legal, this.deckNames);
		this.session.deps.log({ evt: 'name-ask', matchId: this.session.id, seat: s.seat, callId: frame.callId, format, offered: frame.names.length, shown: names.length });
		return names === frame.names ? frame : { ...frame, names: [...names] };
	}
}

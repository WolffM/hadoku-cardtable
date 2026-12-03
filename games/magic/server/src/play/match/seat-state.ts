/**
 * What the server keeps for each seat of a Forge game ({@link SeatState}), made fresh for each
 * seat as the game starts ({@link newSeat}), and what every seat is told of the others: what a seat
 * is waiting on ({@link waitingOnFor}) and the roster that carries it ({@link Roster}).
 */

import { cardName, isPriorityPrompt, type ClientFrame, type PhaseType, type ServerFrame, YIELDING } from '@hadoku/forge-wire';
import { selfAnswer, type RememberedTrigger, type SeatIdentity, type StopPhase } from '@hadoku/shared';
import type { MatchShell, ShellSeat } from '@hadoku/game-server/play/match/shell';

import type { Owed, Payment, StopJudgement, StopPolicy } from '../auto.js';
import type { ArtIds } from '../art-ids.js';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
import type { ForgeMatchSpec } from '../forge-spec.js';
import { createStateHistory, type StateHistory } from '../history.js';
import type { MatchDeps, SeatSpecWithIdentity } from '../match.js';
import { targetAbilityOf, type SameTarget } from '../trigger-targets.js';
import type { Fallback } from '../unparsed.js';
import { createProjector, type SeatProjector, type StateFrame } from '../visibility.js';
import {
	type ButtonsFrame,
	type PromptFrame,
	type RevealFrame,
	stackTopHostCardId,
	type StuckWindow,
	TARGET_QUESTION,
	WAITING_ON_GRACE_MS,
	type WindowMark,
	type WireSend,
} from './forge-frames.js';
import { AI_SEAT_OWNER } from './forge-session.js';
import type { LogHold } from './watcher-channel.js';

export interface OpenAsk {
	callId: string;
	method: string;
	frame: ServerFrame;
	sentAt: number;
}

export interface SeatState extends ShellSeat {
	/** See {@link SeatSpecWithIdentity.displayName}. */
	displayName?: string;
	/** See {@link SeatSpecWithIdentity.avatarId}. */
	avatarId?: string;
	readonly projector: SeatProjector;
	/** The last `forge:s2c` seq this seat was sent. 0 = none yet. */
	seq: number;
	/** The state frames this seat was sent, projected, compacted each turn (`history.ts`) — the snapshot — and the board they fold to. */
	readonly history: StateHistory;
	/** State frames that arrived before `openView` named the viewer. */
	early: StateFrame[];
	/** Open asks by callId, in the order they were sent. */
	asks: Map<string, OpenAsk>;
	/** The latest prompt and buttons, re-sent after a snapshot. */
	prompt: ServerFrame | null;
	buttons: ServerFrame | null;
	/**
	 * The prompt frame this seat's stop was last PASSED on — a prompt earns one press.
	 *
	 * Wave 32, Q12. Forge's inputs do not agree on the order they say things in: a
	 * priority window sends the prompt and then its buttons, but `InputBlock` (and
	 * the payment input, which `maybeAutoPay` already knew) sends its BUTTONS first
	 * and its prompt after. A pass decided on the buttons alone therefore read the
	 * PREVIOUS window's prompt — the seat's last `Priority: … Declare Attackers
	 * Step`, which had already been passed — found a phase nobody asked to stop in,
	 * and pressed OK a second time, on the block input that had just opened. The
	 * block input ended in under 10 ms, the seat was never offered its creatures, and
	 * the log said `auto-passed` for a phase it was not in. That is the operator's
	 * *"i was not able to assign blockers at all"*, reproduced against a real Forge in
	 * `blockers.jvm.test.ts`.
	 *
	 * So a prompt that has been passed on is not passed on again: the second press
	 * would answer whatever Forge asks NEXT. Compared by frame identity — Forge
	 * re-sending the same words is a new frame and a new window, and is decided afresh.
	 */
	passedOn: ServerFrame | null;
	deck: string | null;
	/**
	 * Every end-of-game notice this seat has been told, in resend order — the
	 * ONE latch for both kinds: each is sent at most once per seat and resent
	 * after every later snapshot.
	 *
	 *  - `'finished'` is the game being over (`finishGame`, with who lost), told
	 *    to every seat the moment the bridge's `gameover` line arrives
	 *    ({@link finishSeat}). Neither the view's `GameOver` property nor
	 *    Forge's own `finishGame()` call is certain to reach a seat: both need
	 *    Forge to flush to it after the end (2026-10-08, runs 37818461156; and
	 *    2026-10-13, a concede during the deal that sent neither to the winner).
	 *  - `'ended'` is the notice fabricated when the MATCH failed (`endNotice`),
	 *    sent and recorded at most once per seat.
	 *
	 * `resendAfterSnapshot` sends `'finished'` before `'ended'` when both are
	 * present, same order the two separate fields were always sent in.
	 */
	endNotices: { kind: 'finished' | 'ended'; frame: ServerFrame }[];

	/* ── Wave 19 lane C: questions with one answer, stops with nothing to do ── */

	/**
	 * The escape hatch, off by default. While it is on, this seat stops at every
	 * window and makes every real choice itself — because the one thing worse
	 * than a stop you did not want is a stop you did not get. A question with one
	 * answer is not a choice, and is answered as it is without it.
	 */
	fullControl: boolean;
	/**
	 * The other seat's-turn twin of {@link fullControl}: while `on` and `turn`
	 * still equals `s.projector.turnNumber()`, `maybeAutoPass` passes every
	 * priority window that is NOT this seat's own turn. Null is "never
	 * toggled"; `setAutoYield(seat, false)` leaves `{ turn, on: false }`
	 * rather than null, which reads the same way. It outranks
	 * {@link fullControl}: pressed, it is the seat's own word for this turn.
	 */
	autoYield: { turn: number; on: boolean } | null;
	/**
	 * The seat's one-shot stop ({@link setPhaseStop}): its priority is held
	 * at the next occurrence of `phase`, on either player's turn, in the step
	 * `stopStep` names for that turn. `skipTurn` is the turn whose occurrence does
	 * not count — the stop was set while the game was already in it, so it is for
	 * the next one. Null is no stop.
	 */
	phaseStop: { phase: StopPhase; skipTurn: number | null } | null;
	/**
	 * The step occurrence a stop fired in: every priority window of the seat in
	 * it is kept, as full control would keep it, until the game leaves it.
	 */
	stopHeld: { turn: number | null; phase: PhaseType } | null;
	/**
	 * The optional triggers this seat told Forge to answer itself ("Always" on
	 * the trigger's confirm), by Forge's storage key, oldest first. Forge holds
	 * the decision; this is the list the seat's settings draw and clear.
	 */
	triggerDecisions: Map<string, RememberedTrigger>;
	/**
	 * This seat's stop preferences — **one policy per seat, not one per server**
	 * (wave 26 §E).
	 *
	 * Every shortcut decision for this seat is asked of THIS value: `onlyAnswer`,
	 * `judgeStop`, `decidePay` and `decideCancel` each take a `StopPolicy` and
	 * each got `auto.ts`'s module default until now. It starts as
	 * `DEFAULT_STOP_POLICY` and {@link setStopPolicy} moves it, so one seat
	 * can be strict about payments while the other takes Forge's Auto — which is
	 * what `board-play.jvm.test.ts` needs to prove that clicking a land pays for a
	 * spell, and what a player's own preference screen will set later.
	 *
	 * {@link SeatState.fullControl} is NOT this: it short-circuits ahead of the
	 * policy, so the escape hatch cannot be lost to a policy value.
	 */
	policy: StopPolicy;
	/** Forge's latest actionable set for this seat; null when it has not said (`auto.ts`). */
	actionable: number[] | null;
	/**
	 * The input Forge currently has open for this seat, as Forge last said it —
	 * kept so a reload can be told again (wave 31 §S, P10). The state channel
	 * carries none of these and a reload's snapshot starts from nothing, so a
	 * decision that IS a selection (the London bottom pick, a target, a payment)
	 * was dead after a refresh with Forge still waiting.
	 *
	 *  - `selection`: the last `setSelectables`, until `clearSelectables`.
	 *  - `highlighted`: the folded `setHighlighted` marks (incremental and
	 *    signed on the wire), until `clearSelectables`.
	 *  - `weakly`: the last `setWeaklySelectable`, until `clearWeaklySelectable`.
	 */
	selection: ServerFrame | null;
	highlighted: Map<string, unknown>;
	weakly: ServerFrame | null;
	/**
	 * A selection the server may make itself, held off the seat's wire until the prompt after it
	 * says whether it does: a set with no choice in it (`auto.ts`'s `forcedSet`, taken by
	 * {@link maybeOnlySacrifice}), or any set while a "same target for all" is armed (the
	 * next trigger's target, {@link maybeSameTarget}). The set and the highlights Forge
	 * sends with it, in order; sent on ahead of the prompt when the pick is the seat's, never when
	 * the server makes it. Empty when none is held.
	 */
	heldSelection: ServerFrame[];
	/**
	 * The open selection is one the server made and the seat never saw: what Forge sends to
	 * close it (its highlights going off, `clearSelectables`) stays off the wire too.
	 */
	selectionUnseen: boolean;
	/** The server just took a sacrifice for this seat: the bar Forge sends with that pick's prompt is not the seat's. */
	pickedSacrifice: boolean;
	/** The payment being made, while its prompt is up. */
	payment: Payment | null;
	/**
	 * The cost this seat's Auto was already pressed for. Forge re-sends the
	 * payment prompt after every tap, and a second press would answer whatever
	 * it asks next; one press per cost is all `maybeAutoPay` ever earns. Cleared
	 * when the payment closes.
	 */
	autoPaid: string | null;
	/**
	 * The payment prompt this seat's Cancel was already pressed for (item 7). One
	 * press per payment, for the same reason {@link SeatState.autoPaid} exists:
	 * Forge answers the press by ending the input, and a second one would answer
	 * the next. Keyed on the whole prompt, which names the card, and cleared when
	 * the payment closes: two Punishing Fires each asking {R} are two payments.
	 */
	autoCancelled: string | null;
	/**
	 * The card of the payment this seat has clicked a source in, outermost first, until a
	 * prompt that is no payment closes it. A source that needs mana of its own opens a
	 * payment inside the payment (Izzet Signet's {1} inside Divination's {2}{U}), and when
	 * that closes Forge re-sends the outer prompt once with its cost not yet lowered:
	 * `{2}{U}` with one source left, then `{1}` (run 40545910222). A payment the seat is
	 * paying is never the server's to cancel.
	 */
	paidInto: number | null;
	/** The last question `ask-unclassified` was logged for, so a re-sent window says it once. */
	unclassifiedLogged: string | null;
	/**
	 * Why {@link maybeAutoPass} last kept or passed this seat's window: a
	 * `judgeStop` rule, or the gate in front of it (`stop-at` — the seat's own
	 * one-shot stop; `auto-yield`; `passed-on`; `gated` — full control, an AI, a
	 * match not running). The `rule` on the `prompt-forwarded` log line.
	 */
	lastStop: Pick<StopJudgement, 'rule' | 'plays'> | { rule: 'stop-at' | 'auto-yield' | 'passed-on' | 'gated' } | null;
	/** Times this seat pressed Mulligan on the opening Keep/Mulligan bar — read by the match stats. */
	mulligans: number;
	/**
	 * The `message` lines this seat was sent — Forge's game log as this seat may
	 * read it ({@link onGameLog}), and whether full control is on. Re-sent
	 * after a snapshot so a refresh does not lose the game's record.
	 */
	says: ServerFrame[];
	/** Lines of Forge's game log waiting for this seat's board to show the cards they name ({@link onGameLog}). */
	logHold: LogHold;
	/**
	 * Wave 34 §S4 — the host card + ability id of the last `getAbilityToPlay`
	 * this seat was actually given an answer for, whether the browser answered
	 * it or {@link onFrame}'s own repeat-collapse did.
	 *
	 * Forge's own engine asks `getAbilityToPlay` TWICE (sometimes more) for one
	 * real decision: once from whatever `Input` read the click
	 * (`InputPassPriority.onCardSelected`, or `InputPayMana`'s mana-ability
	 * path), and again, unconditionally, from forge-game's `PlaySpellAbility.
	 * chooseOptionalAdditionalCosts` — which calls `getAbilityToPlay` a SECOND
	 * time with a singleton list holding the exact ability already chosen, to
	 * cover an "alternate additional cost" keyword almost no card has. Measured
	 * against a real jar for a spell cast, an AI's own cast, and a land's mana
	 * ability alike — never fewer than two rounds, sometimes three, always with
	 * NO client act in between the rounds. See
	 * `docs/planning/wave34-evidence/s4-repeated-ask.md`.
	 *
	 * Tracked here so a repeat round that offers the SAME single ability this
	 * seat was just given an answer for can be answered the same way without a
	 * second click — regardless of full control, because it is not a second
	 * decision, it is Forge re-asking the first one. `null` until the first
	 * `getAbilityToPlay` of the match is answered, and overwritten by every one
	 * after — a stale match is harmless: the ability id only ever repeats for
	 * the SAME physical card object while it is still being cast, and a
	 * genuinely new ask for that id, later, having survived every other ask and
	 * act in between, offers no different an answer than the one already given.
	 */
	lastAbilityToPlay: { hostCard: number; abilityId: number } | null;
	/**
	 * The ability this seat chose from `getAbilityToPlay` since its last
	 * `Priority:` prompt, or null — the seat's own answer (its browser's), never
	 * one the server gave for it. A cost confirm for exactly this ability is
	 * answered Yes (`auto.ts`'s `chosenCostConfirm`), once per confirm, and a payment for its
	 * card is the seat's own (`Payment.own`) and may be auto-paid; a priority
	 * prompt means the activation is over, so it is cleared there.
	 */
	chosenAbility: { hostCard: number; abilityId: number } | null;
	/**
	 * The cost confirms already answered Yes for {@link chosenAbility}, by their question: a cost
	 * with two parts asks twice (Lion's Eye Diamond: discard your hand, then sacrifice it), and
	 * the same question shown again before Forge took the Yes is that one window, never pressed twice.
	 */
	confirmedCosts: Set<string>;
	/**
	 * The seat's "same target for all" (`./trigger-targets.ts`): the following target
	 * selections of the same trigger are answered with it, until the next `Priority:` prompt.
	 */
	sameTarget: SameTarget | null;
	/** The abilities whose targets this seat chose, so their "Do you want to …?" on resolution is answered Yes, once. */
	chosenTargets: Set<number>;
	/**
	 * The card this seat last clicked (`selectCard`), until the next
	 * `getAbilityToPlay` it receives. A one-ability offer for exactly this card
	 * is the click's own and goes to the browser, which says what was played; any
	 * other (a trigger, an effect casting a card) is answered here
	 * ({@link openAsk}). A click that picks from an open selection is not
	 * kept: Thopter Foundry's sacrifice of Sword of the Meek is a click on the
	 * Sword, and the Sword's own trigger that follows went to the browser, where
	 * it waited behind the pacer's beats, 2.5 s a loop (match m-22c72c4dd6cd).
	 */
	clicked: number | null;
	/**
	 * Wave 35 §S, R4 — a REVEAL ({@link asReveal}) the bridge flagged
	 * (`choiceFollows`) held back for the real discard choice it belongs to
	 * (Thoughtseize's "look at hand" step). See {@link onFrame}'s own
	 * header on the fold. An unflagged reveal never sets this — it is shown
	 * at once, with no hold (#39). Shown as a notice ({@link showReveal})
	 * if nothing claims a flagged one within {@link PENDING_REVEAL_CHOICE_MS}.
	 */
	pendingReveal: { frame: RevealFrame; timer: NodeJS.Timeout } | null;
	/**
	 * Every frame but an ask Forge sent while {@link pendingReveal} was held, raw and in order: what
	 * the reveal's resolution did — its state, its log lines, the next bar — comes AFTER the reveal on
	 * the seat's screen, as it did in Forge. Handled the moment the reveal is shown or folded
	 * ({@link releaseReveal}) — at most {@link PENDING_REVEAL_CHOICE_MS} late, for a flagged
	 * reveal. An unflagged reveal is shown the instant it arrives, so nothing is ever held behind it;
	 * this mechanism is why holding one safely cannot reorder Sorin, Grim Nemesis's +1 drawing bob's
	 * life loss before the card that caused it.
	 */
	behindReveal: unknown[];
	/**
	 * The callId of the reveal last put on this seat's wire, until the frame that opens the seat's next
	 * decision goes out after it and says it is over ({@link emit}, the envelope's `revealOver`).
	 */
	openReveal: string | null;
	/**
	 * Synthetic asks this seat currently holds, keyed by the SYNTHETIC callId
	 * (`chooseSingleEntityForEffect`'s own) — each maps back to the TWO real
	 * Forge `getChoices` asks (the reveal, always answered `[]`, and the real
	 * choice) a single browser reply must resolve. See {@link onFrame}.
	 */
	mergedChoice: Map<string, { chooseCallId: string; keyByRef: Map<string, string> }>;
	/**
	 * What a one-prompt reply still owes Forge's later questions — a scry's, surveil's or dig's
	 * groups (`./arrange.ts`), a modal spell's modes (`./modes.ts`), a per-type pick's cards (`./each-type.ts`). Cleared by the first ask it does not answer.
	 */
	owed: Owed | null;
	/**
	 * Forge's question behind an ask shown as one `order`, by callId: a `Dig`'s (`./arrange.ts`'s
	 * `digAsk`) or a per-type pick's first type question (`./each-type.ts`'s `eachTypeAsk`).
	 */
	folds: Map<string, Extract<ServerFrame, { kind: 'ask'; method: 'chooseEntitiesForEffect' | 'getChoices' }>>;
	/**
	 * Half of a window a decider can answer, held until the other half
	 * arrives so the window is decided before either reaches the wire. A
	 * `Priority:` prompt waits here for the bar after it; a payment's `Auto`
	 * bar or a confirm's Yes/No bar waits for the prompt after it. See
	 * {@link holdPromptWindow}.
	 */
	pendingPrompt: PromptFrame | null;
	pendingButtons: ButtonsFrame | null;
	pendingTimer: NodeJS.Timeout | null;
	/**
	 * The cards a window offers (`setWeaklySelectable`), held with that window: they go out just
	 * ahead of it when the seat is shown it, and never when the server answers it. See
	 * {@link holdOffer}.
	 */
	heldOffer: ServerFrame | null;
	/**
	 * Where the input Forge is showing this seat stands: `fresh` from its start (Forge clears the
	 * last input's offer as it stops) until a window of it goes out, `shown` once one has, and
	 * `answered` once the server answered its window for the seat.
	 */
	offerInput: 'fresh' | 'shown' | 'answered';
	/**
	 * The input whose window this seat was last shown, as the bridge tags it (null for a window of
	 * none). An offer refreshes what the seat sees only when it is of that same input.
	 */
	offerFor: number | null;
	/**
	 * What this seat is sent from a state delta that newly lets it look at a library card until the
	 * decision that shows that card: Forge grants the look (`tempShowCard`, as in
	 * `PlayerControllerHuman.willPutCardOnTop`) a packet before it asks, and the browser draws a
	 * known library top on the table until an open decision names the card (`adapter.ts`'s
	 * `knownTop`). Sent as it arrived, the scried card sat on the board for the render between the
	 * two. The decision is an ask or an input's own prompt, never Forge's await prompt. See
	 * {@link send}.
	 */
	lookHold: { frames: WireSend[]; timer: NodeJS.Timeout } | null;
	/**
	 * Whether the LAST `updateButtons` actually sent to this seat's wire left
	 * either button enabled — see {@link send}. Read by
	 * {@link decideWindow}: a withheld window whose predecessor
	 * left a live button on the seat's screen gets a disabled correction (the
	 * design the Settled text asked for); one that didn't gets nothing, which
	 * is what the declare-attackers fix needs (a disabled `updateButtons`
	 * still flips the browser's `inputLive` and lights `attackDefenders` for
	 * an instant).
	 */
	wireButtonsLive: boolean;
	/**
	 * The window the server last answered for this seat, until Forge sends
	 * anything but a window's prompt, bar or offered set: the Forge input it
	 * answered (the id the bridge tags its frames with, {@link inputOfFrame};
	 * null when they carried none) and what it asked ({@link windowKey}). Forge can
	 * show the same input twice in a row before the answer reaches it (measured:
	 * "Sacrifice Augur of Skulls?" and its Yes/No bar, twice, 1 ms apart; a
	 * payment's set, Auto bar and prompt 14 ms after its Auto); the second copy
	 * is that same input, withheld without a second press. Only the input proves
	 * it: a second Lion's Eye Diamond asks "discard your hand?" and "sacrifice it?"
	 * as two confirms of one ability with nothing between them, and the second,
	 * taken for a copy of the first, was never answered (m-474ce1ddd243).
	 */
	answeredWindow: { input: number | null; key: string } | null;
	/** How many times this seat's Forge input queue has opened or closed one (the bridge's `input` lines). */
	inputMoves: number;
	/** A window the server withheld, until Forge moves past it; see {@link armStuckWindow}. */
	stuckWindow: StuckWindow | null;
	/** Unparsed asks shown as a pick of their whole answers, by callId (`unparsed.ts`). */
	unparsed: Map<string, Fallback>;
	/** Every ask callId Forge has sent this seat, so a re-sent ask ({@link armActWatch}) is handled once. */
	seenAsks: Set<string>;
	/**
	 * Asks met in a replay, kept as they came and decided by nobody until {@link ForgeSession.resumed}:
	 * a replayed `reply`/`abort` takes out the ones the earlier server answered, and what is left is
	 * what Forge still waits on. Deciding one during the replay decides it without the seat's live state
	 * (its click, its policy), and its answer goes nowhere (`command` sends nothing while replaying).
	 */
	replayAsks: Map<string, unknown>;
	/**
	 * An operator's unstick is waiting on the bridge's `resent` (`resendPending`): an ask Forge re-sends that
	 * was seen here but is no longer open (answered here, never taken in Forge) is shown again, not dropped.
	 */
	unsticking: number;
	/** Armed by an input act or an ask answered under a disabled bar, disarmed by any frame for this seat; see {@link armActWatch}. */
	actWatch: NodeJS.Timeout | null;
	/** The card of a `selectCard` the act watch is still out on, and when it went to Forge; logged as `click` when the watch ends ({@link endClick}). */
	click: { card: number; at: number } | null;
	/** The offered set last logged for a forwarded window (`offered`), so an unchanged set is not logged again. */
	offeredLogged: string | null;
	/**
	 * The live bar {@link disableStaleButtons} took off this seat's screen, until Forge
	 * shows the seat anything (`showPromptMessage`, `updateButtons`, `setSelectables`). Forge
	 * does not always answer an act: a "which ability?" picker answered None, or with an ability
	 * Forge then declines to play, leaves the same `InputPassPriority` standing and sends
	 * nothing (`InputPassPriority.onCardSelected` returns without `stop()`). This is that
	 * input's own bar, and {@link resendWindow} puts it back.
	 */
	staleBar: ButtonsFrame | null;
	/**
	 * The window this seat was last shown is gone: a decider answered the one Forge showed after
	 * it (`answered`), so the seat never saw it. A card click made on the old window would reach
	 * whatever input Forge shows next and be turned away there (#40: Leaden Myr clicked as the
	 * server auto-passed the priority over its own Phyrexian Revoker). Until the seat is shown its
	 * next window, such a click is held ({@link SeatState.heldClick}).
	 */
	windowGone: boolean;
	/** The input of the last window frame sent to this seat (its envelope's `input`), or null before one. */
	shownInput: number | null;
	/**
	 * The input whose bar this seat last pressed (OK or Cancel), by the input the press was made on.
	 * A window of that input that reaches the server after the press is the seat's own answered one:
	 * a buttons-first input sends its bar, then works before its prompt (`InputPayMana.showMessage`
	 * runs the AI payer search between them), and a bar that waited past {@link PROMPT_HOLD_FLUSH_MS}
	 * went out alone and was pressed. Judged on the dead copy that press made, a payment read as Auto
	 * dead and Cancel dead, which no rule answers (#114, monkey run 46238414422).
	 */
	pressedInput: number | null;
	/** Where the game stood at the window a decider last answered for this seat unseen. */
	passedAt: WindowMark | null;
	/**
	 * A card click held while {@link SeatState.windowGone}, with when it came and the window passed
	 * under it: {@link releaseHeldClick} sends it or drops it at the seat's very next window.
	 */
	heldClick: { frame: Extract<ClientFrame, { kind: 'act'; method: 'selectCard' }>; at: number; passed: WindowMark | null } | null;
}

/** A seat as its game starts: nothing told, nothing open, `policy` its stop preferences until {@link ForgeSession.setStopPolicy} moves them. */
export function newSeat(seat: number, s: SeatSpecWithIdentity, art: ArtIds, policy: StopPolicy): SeatState {
	return {
		seat,
		ai: s.ai,
		owner: null,
		playerId: null,
		displayName: s.displayName,
		...(s.avatarId === undefined ? {} : { avatarId: s.avatarId }),
		projector: createProjector(null, art),
		seq: 0,
		history: createStateHistory(),
		early: [],
		asks: new Map(),
		prompt: null,
		buttons: null,
		passedOn: null,
		deck: null,
		endNotices: [],
		departure: null,
		here: false,
		away: false,
		entered: false,
		fullControl: false,
		autoYield: null,
		phaseStop: null,
		stopHeld: null,
		triggerDecisions: new Map(),
		// The starting value only — `setStopPolicy` still moves one seat at a
		// time. Absent is production (`MatchDeps.stopPolicy`).
		policy,
		actionable: null,
		selection: null,
		highlighted: new Map(),
		weakly: null,
		heldSelection: [],
		selectionUnseen: false,
		pickedSacrifice: false,
		payment: null,
		autoPaid: null,
		autoCancelled: null,
		paidInto: null,
		unclassifiedLogged: null,
		lastStop: null,
		mulligans: 0,
		says: [],
		logHold: { lines: [], timer: null },
		lastAbilityToPlay: null,
		chosenAbility: null,
		confirmedCosts: new Set(),
		sameTarget: null,
		chosenTargets: new Set(),
		clicked: null,
		pendingReveal: null,
		behindReveal: [],
		openReveal: null,
		mergedChoice: new Map(),
		owed: null,
		folds: new Map(),
		pendingPrompt: null,
		pendingButtons: null,
		pendingTimer: null,
		heldOffer: null,
		windowGone: false,
		shownInput: null,
		pressedInput: null,
		passedAt: null,
		heldClick: null,
		offerInput: 'fresh',
		offerFor: null,
		lookHold: null,
		wireButtonsLive: false,
		answeredWindow: null,
		inputMoves: 0,
		stuckWindow: null,
		unparsed: new Map(),
		seenAsks: new Set(),
		replayAsks: new Map(),
		unsticking: 0,
		actWatch: null,
		click: null,
		offeredLogged: null,
		staleBar: null,
	};
}

/**
 * This seat's own live input, as the fact it is — a
 * method and (when Forge named one, and the OTHER seat may see it) a
 * card's name. `null` whenever this seat has nothing open.
 *
 * **Payment first, asks second, never both**: `InputPayMana` is not one of
 * the 13 blocking methods (`payingMana`'s own note, `games/magic/ui/src/play/live/match.ts`) —
 * it runs on the ordinary prompt/buttons channel, so `s.payment` and
 * `s.asks` never hold at once for the same seat.
 *
 * **A selection counts too, and comes before a plain ask.** `setSelectables`
 * is never an {@link OpenAsk} (it carries no `callId`; `InputSelectManyBase`
 * is not one of the 13 blocking methods) but it is this seat's own live
 * decision exactly as much as one is — the client's own rule, before this
 * wave's fix replaced it (`games/magic/ui/src/play/live/LiveBoard.tsx`'s deleted
 * `myMoveNow`). Measured against the real jar for Thirst for Knowledge's
 * discard (`docs/planning/wave60-evidence/B/waiting.md`): the two-of-five
 * choice reaches the wire as `setSelectables(min:2, max:2, …)`, not a
 * `getChoices` ask, so a selection is checked FIRST and wins. `min === max
 * === 1` reuses `chooseSingleEntityForEffect`'s own verb ("choose");
 * anything else reuses `getChoices`'s ("choose cards") — both real wire
 * methods already in the client's table, not a label invented for this.
 *
 * **Last, {@link SeatState.wireButtonsLive} — ordinary priority included.**
 * The coin toss's Play/Draw and the opening Keep/Mulligan answer through
 * `updateButtons` alone, with an `act`, never a `reply`: no ask, no
 * selection, no payment. So does an ORDINARY priority window with
 * something castable — `getAbilityToPlay`'s own ask is the thing a seat
 * answers there, but this server auto-passes it the instant nothing
 * interesting is on offer, which is the common case and leaves no
 * `OpenAsk` behind at all. `wireButtonsLive` is the one fact that already
 * tracks "the browser's current bar has a live button" correctly through
 * every auto-pass correction (`Match.send`'s own note), which raw
 * `s.buttons.enable1` does not: `decideWindow` sends a DISABLED bar to the
 * browser when it auto-answers a window, but never corrects `s.buttons`
 * itself, so reading that field directly would read the stale, still-
 * enabled original. Checked last because it is the broadest signal —
 * true for the two pregame bars above AND for ordinary mid-game priority
 * — and every more specific branch above already returned first when it
 * applies.
 *
 * The host card comes off `s.prompt`'s own `card` — `showPromptMessage`'s
 * third argument, which Forge sends fresh with an ask or a payment prompt
 * alike (`InputPayMana.updateMessage`, `InputConfirm.showMessage`,
 * `InputPassPriority`'s own prompt ahead of `getAbilityToPlay`) — then the
 * seat's own {@link SeatState.chosenAbility} while it is still casting, and
 * {@link stackTopHostCardId} when the prompt is stale or card-less,
 * which is exactly `setSelectables`' own case: measured against the real
 * jar, the one-shot "Priority: … Stack: 1 to Resolve." prompt Forge sends
 * the caster right before Thirst for Knowledge resolves carries `card:
 * null` (an ordinary priority prompt, not an announcement), and
 * {@link SeatState.chosenAbility} is already cleared by then — that exact
 * prompt (an `isPriorityPrompt` one) is what clears it, a few lines
 * below. The spell is still ON the stack while its own discard resolves
 * (nothing passes priority to remove it mid-resolution), so the stack's
 * top is the one fact that survives to read. Resolved through the OTHER
 * seat's folded history, never this seat's: a card only this seat can see
 * (its own hand) is absent from that fold and resolves to `null`; the
 * stack and a battlefield are public either way and resolve to a name.
 *
 * **An ask the browser answers on its own is nobody's decision** —
 * `@hadoku/shared`'s `selfAnswer`, the one rule both sides read.
 */
export function waitingOnFor(s: SeatState, seats: readonly SeatState[]): { method: string; hostCard: string | null } | null {
	// An ask the seat's browser answers by itself (`selfAnswer`, the browser's own rule) is nobody's
	// decision, however long a loaded browser takes to reply — no grace is long enough.
	const decision = [...s.asks.values()].find((ask) => selfAnswer(ask.frame) === null);
	// A live bar on an ORDINARY priority window (Forge's "Priority: …" prompt) is not a decision
	// either: the seat merely holds priority. The operator, 2026-10-08 (AE13), after a bounceland
	// returned itself with no choice to make: *"it still shows 'Waiting for Bella to decide…' as if
	// i needed to make a choice there"* — the bar fallback below read as `confirm` ("decide"). Only
	// the pregame bars (coin toss, keep/mulligan: no "Priority:" prompt) are a decision made through
	// the bar alone.
	const promptMessage = s.prompt !== null && s.prompt.method === 'showPromptMessage' ? s.prompt.message : '';
	const ordinaryPriority = isPriorityPrompt(promptMessage);
	// Nor is a seat's own yield after End Turn (its Cancel live, `YIELDING`): it passed priority and
	// decides nothing. The operator, 2026-10-11, under full control on the other seat: *"i see
	// 'Waiting for Hadoku to decide…' but on Hadoku's side, there is nothing since they clicked end
	// turn"* — while that full-control seat held priority itself.
	const barLive = s.wireButtonsLive && !YIELDING.test(promptMessage);
	// A target is its own verb, whichever shape Forge asks it in: a selection under a "… target"
	// prompt (a trigger's, `targetAbility`), or a pick list of stack items for a counterspell.
	const targeting =
		s.selection !== null
			? targetAbilityOf(s.prompt) !== null || TARGET_QUESTION.test(promptMessage)
			: decision !== undefined && decision.frame.method === 'getChoices' && TARGET_QUESTION.test(decision.frame.message);
	const method =
		s.payment !== null
			? 'pay'
			: targeting
				? 'target'
				: s.selection !== null
					? s.selection.method === 'setSelectables' && s.selection.min === 1 && s.selection.max === 1
						? 'chooseSingleEntityForEffect'
						: 'getChoices'
					: decision !== undefined
						? decision.method
						: barLive
							? ordinaryPriority
								? 'priority'
								: 'confirm'
							: null;
	if (method === null) return null;
	if (method === 'priority') return { method, hostCard: null };
	const other = seats.find((o) => o.seat !== s.seat);
	const otherState = other === undefined ? null : other.history.board;
	const prompt = s.prompt;
	const promptCardId = prompt !== null && prompt.method === 'showPromptMessage' ? prompt.card?.id ?? null : null;
	// Then the spell or ability the seat is in the middle of casting: Forge asks its targets and costs
	// before it is on the stack, so the stack's top is someone else's (trailer cut 2: "… for Force of
	// Will…" while Spell Pierce was being aimed at it).
	const cardId = promptCardId ?? s.chosenAbility?.hostCard ?? (otherState === null ? null : stackTopHostCardId(otherState));
	if (cardId === null || otherState === null) return { method, hostCard: null };
	return { method, hostCard: cardName(otherState, cardId) };
}

/** What the roster reads of the game it tells: its seats, the holders' faces, the clock, the log. */
export interface RosterSession {
	readonly id: string;
	readonly seats: readonly SeatState[];
	readonly spec: Pick<ForgeMatchSpec, 'chooser'>;
	readonly deps: Pick<MatchDeps, 'log' | 'seatAvatar' | 'seatLook' | 'seatsChanged'>;
	readonly shell: Pick<MatchShell<BridgeLine, BridgeCommand>, 'clock' | 'syncClock'> & { clockGrace?(seat: number): boolean };
	now(): number;
}

/** The seats' identities as every screen is told them, re-told when what one seat waits on moves. */
export class Roster {
	constructor(private readonly session: RosterSession) {}

	/**
	 * The last `waitingOn` fact (as JSON, seat by seat) `deps.seatsChanged` was
	 * told, so {@link checkWaitingOn} — called from every place
	 * {@link SeatState.asks} or {@link SeatState.payment} can change — sends a
	 * fresh roster only when the fact it carries actually moved, the same
	 * "a change that changes nothing is not re-sent" rule the lobby's
	 * `setAvatar` already follows for {@link seatAvatarChanged}.
	 */
	private lastWaitingOnKey = '';
	/** Which seats {@link SeatIdentity.holds} as last told, seat by seat — told at once, never graced. */
	private lastHoldsKey = '';
	/**
	 * A wait that APPEARS is told after {@link WAITING_ON_GRACE_MS}; one that clears
	 * is told at once — see {@link checkWaitingOn}. The pending tell, if any.
	 */
	private waitingOnTimer: ReturnType<typeof setTimeout> | null = null;
	/** The fact set `waitingOnTimer` will tell when it fires — a repeat of it leaves the timer running. */
	private pendingWaitingOnKey: string | null = null;
	/** See {@link SeatIdentity.coinToss}: set and cleared in {@link send}. */
	private coinToss: { winner: number; at: number } | null = null;

	/**
	 * Every seat's identity — item 4 (wave 29 §B), the server half of *"i
	 * noticed you're still not pulling in the watchparty selected avatars"*.
	 *
	 * **Deliberately NOT folded into {@link snapshot}.** `MatchSnapshot`
	 * is `.strict()` (`transport.ts`'s `MatchSnapshotSchema`, mirrored byte for
	 * byte in `games/magic/ui/src/play/live/transport.ts`), and neither file is this
	 * lane's to widen this wave — `match.test.ts` and `socket.test.ts` both
	 * validate a live snapshot against that schema, so an extra key there
	 * reds them for a reason that has nothing to do with this feature. This is
	 * sent instead as its own event, `forge:seats` (`socket.ts`'s `answer`), on
	 * the same "a fresh page needs this" list `resendAfterSnapshot`'s header
	 * names for the prompt and the full-control echo.
	 *
	 * Both seats, always — not caller-scoped, the same reasoning `routes.ts`'s
	 * `tableView` gives for `avatarId`: a face is not hidden information. A
	 * seat with none has the key ABSENT rather than `avatarId: undefined`, so
	 * an in-process reader and a JSON reader agree (`D-avatar-field.md` §3).
	 */
	seatIdentities(waitingOnTold = false): SeatIdentity[] {
		const told = waitingOnTold && this.lastWaitingOnKey !== '' ? (JSON.parse(this.lastWaitingOnKey) as ({ method: string; hostCard: string | null } | null)[]) : null;
		return this.session.seats.map((s) => ({
			seat: s.seat,
			claimed: s.owner !== null,
			playerId: s.playerId,
			...(() => {
				const owner = s.ai ? AI_SEAT_OWNER : s.owner;
				const avatarId = owner === null ? undefined : (this.session.deps.seatAvatar?.(this.session.id, owner) ?? s.avatarId);
				return avatarId === undefined ? {} : { avatarId };
			})(),
			...(() => {
				const look = s.owner === null || s.ai ? undefined : this.session.deps.seatLook?.(this.session.id, s.owner);
				return look === undefined ? {} : { look };
			})(),
			...(s.displayName === undefined ? {} : { name: s.displayName }),
			...(() => {
				const waitingOn = told === null ? (waitingOnTold ? null : waitingOnFor(s, this.session.seats)) : (told[s.seat] ?? null);
				return waitingOn === null ? {} : { waitingOn };
			})(),
			...(this.holdsFor(s) ? { holds: true as const } : {}),
			...(this.coinToss === null ? {} : { coinToss: this.coinToss }),
			...(s.away ? { away: true } : {}),
			...(() => {
				const reading = this.session.shell.clock?.reading(this.session.now())[s.seat];
				if (reading === undefined) return {};
				// The new-game grace (`Match.clockGrace`, Magic's own concept — not every `ShellView`
				// has it, hence the optional chain): a seat's clock reading carries its own on EVERY
				// `seatIdentities()` call, `tellRoster`'s realtime roster push included, not only the
				// resend `socket.ts` sends a freshly (re)joined client — a screen already connected
				// before the grace started must see it the same way.
				return this.session.shell.clockGrace?.(s.seat) === true ? { clock: { ...reading, grace: true } } : { clock: reading };
			})(),
		}));
	}

	/** The roster for any other change (a clock, a face, a coin toss, an absence): it carries the halt as it stands, so that is told too. */
	tellRoster(): void {
		const seats = this.seatIdentities();
		this.lastHoldsKey = JSON.stringify(seats.map((x) => x.holds === true));
		this.session.deps.seatsChanged?.(seats);
	}

	/** A seat holds a window Forge forwarded it — {@link SeatIdentity.holds}. A computer seat halts nothing on screen. */
	private holdsFor(s: SeatState): boolean {
		return !s.ai && waitingOnFor(s, this.session.seats) !== null;
	}

	/**
	 * The roster, with what each seat was told of the waits logged (`seats-told`), so a screen that
	 * drew a chain halt or a wait sentence, or did not, can be read against when it was told.
	 * `waitingOnTold`: the halt's own tell carries the wait sentence as last told, not one still in its grace.
	 */
	private tellSeats(why: 'halt' | 'waiting', waitingOnTold: boolean): void {
		const seats = this.seatIdentities(waitingOnTold);
		this.lastHoldsKey = JSON.stringify(seats.map((x) => x.holds === true));
		this.session.deps.log({
			evt: 'seats-told',
			matchId: this.session.id,
			why,
			waitingOn: seats.map((x) => x.waitingOn?.method ?? null),
			holds: seats.map((x) => x.holds === true),
		});
		this.session.deps.seatsChanged?.(seats);
	}

	/**
	 * Re-broadcast the seat roster when, and only when, somebody's {@link waitingOnFor} moved:
	 * called wherever {@link SeatState.asks} or {@link SeatState.payment} changes ({@link openAskFrame},
	 * `closeAsk`, `trackPayment`). Cheap to over-call: the key comparison is the guard.
	 */
	checkWaitingOn(): void {
		this.session.shell.syncClock();
		const facts = this.session.seats.map((s) => waitingOnFor(s, this.session.seats));
		const key = JSON.stringify(facts);
		// Each seat's `holdsFor`, off the same facts.
		const holdsKey = JSON.stringify(this.session.seats.map((s, i) => !s.ai && facts[i] !== null));
		const tell = (): void => {
			this.waitingOnTimer = null;
			this.lastWaitingOnKey = JSON.stringify(this.session.seats.map((s) => waitingOnFor(s, this.session.seats)));
			this.tellSeats('waiting', false);
		};
		// The halt is told at once, whatever the grace below does with the sentence: a pass inside the
		// grace still halted the chain, and the other screen draws its chip. Every path below that does
		// not tell the roster at once tells the halt instead, when it moved.
		const tellHalt = (): void => {
			if (holdsKey === this.lastHoldsKey) return;
			this.lastHoldsKey = holdsKey;
			this.tellSeats('halt', true);
		};
		// The same not-yet-told fact as the timer already pending: let that timer run. Resetting it
		// on every call turned the 150 ms grace into a debounce — an End Turn crawl re-checks on
		// almost every frame, so a wait that appeared mid-crawl was told only when the crawl stopped,
		// ~5 s late (AE16: lags 451, 5045, 837 ms on the CI runners).
		if (this.waitingOnTimer !== null && key === this.pendingWaitingOnKey) {
			tellHalt();
			return;
		}
		if (this.waitingOnTimer !== null) {
			clearTimeout(this.waitingOnTimer);
			this.waitingOnTimer = null;
		}
		this.pendingWaitingOnKey = null;
		// Back to what was last told — an ask that opened and closed inside the grace: no sentence to say.
		if (key === this.lastWaitingOnKey) {
			tellHalt();
			return;
		}
		// A wait that CLEARS is told at once (the other seat must not sit on a stale sentence — AD5).
		// A wait that APPEARS is told after a short grace, so a fact that is gone again a few frames
		// later never flashes on the other screen. Nobody reads a 150 ms delay on a real wait. An ask
		// the browser answers on its own is not a wait at all (`selfAnswer`): no grace is long
		// enough for a loaded browser's reply.
		const told = this.lastWaitingOnKey === '' ? [] : (JSON.parse(this.lastWaitingOnKey) as (unknown | null)[]);
		const appears = facts.some((f, i) => f !== null && JSON.stringify(f) !== JSON.stringify(told[i] ?? null));
		if (!appears) {
			tell();
			return;
		}
		tellHalt();
		this.pendingWaitingOnKey = key;
		this.waitingOnTimer = setTimeout(() => {
			this.pendingWaitingOnKey = null;
			tell();
		}, WAITING_ON_GRACE_MS);
		this.waitingOnTimer.unref();
	}

	/**
	 * {@link SeatIdentity.coinToss}'s one writer: the Play/Draw bar going live
	 * for a seat is Forge's own "you have won the coin toss" (the labels are
	 * Forge's `lblPlay`/`lblDraw`, the same pair `ConfirmPrompt.tsx`'s
	 * `isPlayOrDrawPrompt` reads); that seat's next different bar is the
	 * answer. Both seats are told at once, on `forge:seats`, outside
	 * `checkWaitingOn`'s grace — a coin toss is never a flash.
	 */
	noteCoinToss(s: SeatState, frame: ServerFrame): void {
		if (frame.method !== 'updateButtons') return;
		const playOrDraw = frame.label1 === 'Play' && frame.label2 === 'Draw' && frame.enable1 === true && frame.enable2 === true;
		if (playOrDraw) {
			// A series' next game asks the previous game's loser (`MatchSpec.chooser`):
			// nothing was tossed, so no coin is shown — the operator, 2026-10-19: "it
			// should ask the opponent if they want to go first not flip a coin".
			if (this.coinToss !== null || this.session.spec.chooser !== undefined) return;
			this.coinToss = { winner: s.seat, at: Date.now() };
			this.session.deps.log({ evt: 'coin-toss', matchId: this.session.id, winner: s.seat });
			this.tellRoster();
			return;
		}
		if (this.coinToss === null || this.coinToss.winner !== s.seat) return;
		this.coinToss = null;
		this.tellRoster();
	}

	/** The match is closing: a wait still in its grace is never told. */
	cancelTell(): void {
		if (this.waitingOnTimer === null) return;
		clearTimeout(this.waitingOnTimer);
		this.waitingOnTimer = null;
	}
}

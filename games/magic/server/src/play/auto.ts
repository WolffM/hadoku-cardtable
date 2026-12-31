/**
 * Whether the player is interrupted — as a POLICY, not as a pile of branches. A new shortcut is
 * a new policy value, never a regex over Forge's prose and a branch beside it: hand-rolled
 * special cases stack up until nobody can say why a window passed.
 *
 * ## The model, in four parts
 *
 * 1. **A stop preference** is a named field of {@link StopPolicy}. The policy
 *    is ours: the server judges every window by it, and Forge never sees it.
 *    Each field's doc, on the interface in `stop-policy.ts`, names the Forge
 *    mechanism it mirrors (an `FPref.YIELD_*` value or a `skipPhases` set). The
 *    one yield fact on the wire is a remembered trigger answer,
 *    `sendYieldUpdate`'s `triggerDecision`.
 * 2. **{@link PromptFacts} are structured facts** about one window: a
 *    `PhaseType`, whose turn it is, whether the stack is empty, Forge's
 *    actionable multiset, the cost being paid. No prose.
 * 3. **{@link readPromptFacts} is the ONE named adapter** (`prompt-facts.ts`).
 *    It is the only place above the wire that reads Forge's human-readable
 *    prompt. It exists because the bridge does not send these
 *    facts structurally. **Nothing above it matches a string.**
 * 4. **{@link judgeStop} and {@link decidePay} are pure over facts and the
 *    policy.** They contain no pattern, no card name and no phase spelling.
 *
 * The autopilot (`match/autopilot.ts`) computes {@link readPromptFacts} once per gate and calls
 * {@link judgeStop}, {@link decidePay} and {@link answerability} on the one result.
 *
 * ## A stop is a PHASE the player picked, not a card they happen to hold
 *
 * A stop conditioned on what the seat could do is a stop conditioned on what the
 * seat HOLDS: every extra window the table watches you sit in narrows what your
 * hand can be (a stop on your own upkeep because Tragic Slip is castable tells the
 * table you hold it). A stop at a FIXED phase tells the table nothing, because it
 * happens whether your hand is Tragic Slip or seven lands. The shortcut model
 * cannot know what a card is — that is the whole point of {@link PromptFacts} — but
 * it can stop asking a question whose *timing* is the answer.
 *
 * So {@link DEFAULT_STOP_POLICY} takes Arena's stop set **wholesale**, not just its
 * `skipNonStopPhases`, and the reason is arithmetic rather than taste: `'always'`
 * over smaller stop sets leaves the seat **no window at all on the opponent's
 * turn**, so a held instant could never be cast. Arena's set is the conventional
 * answer to that trade: your own main phases and your declare-attackers step
 * (where the attack is declared), the opponent's declare-blockers step. The
 * stop-for-a-play fields ({@link StopPolicy.stopWithPlayOnTheirTurn} and its
 * siblings) are the deliberate exceptions, each documented with what it may leak.
 *
 * The old every-window behaviour is still reachable and tested as
 * {@link EVERY_PRIORITY_POLICY}, so a suite can pin the difference.
 *
 * ## Full control is a POLICY, not a bypass
 *
 * {@link FULL_CONTROL_POLICY} makes every phase a stop phase, refuses to pass a
 * stack window, refuses to pass for want of actions, asks every payment, leaves
 * a cost Forge cannot pay for the player to cancel, and asks the order of
 * simultaneous triggers. It never asks a question with one answer: an ask
 * {@link onlyAnswer} answers, and the cost confirm of the ability the seat just
 * chose ({@link chosenCostConfirm}), are answered in every mode.
 * The autopilot also gates on `SeatState.fullControl` (`match/seat-state.ts`), so
 * the escape hatch holds at both levels: the flag short-circuits before the seat's
 * policy is read at all, and setting the policy to {@link FULL_CONTROL_POLICY}
 * reaches the same place the long way round.
 *
 * ## The rule the whole file obeys
 *
 * **We implement no rules.** Every decision is either a case where *Forge
 * itself* left exactly one possibility, or a case Forge's own client decides the
 * same way, cited. Nothing here decides what is legal. And where an ask is not a
 * question at all but a REVEAL, it stays: a shortcut may remove a question,
 * never information.
 *
 * **When in doubt the player is asked.** A stop they did not want is an
 * annoyance; a stop they did not get is a lost game. Every unclassified window
 * is a stop.
 */

import { aiOrderOf, REPLY_SCHEMAS, type ClientFrame, type PhaseType, type ServerFrame, type ZoneType } from '@hadoku/forge-wire';
import { oneAbility, onlyCombatDamage } from '@hadoku/shared';
import { copyTargets } from './spell-copiers.js';
import { DEFAULT_STOP_POLICY, type StopPolicy } from './stop-policy.js';
import { PAY_MANA, type PromptFacts, type SeatNotes } from './prompt-facts.js';

/** An ask that admits exactly one answer, and why. */
export interface AutoAnswer {
	callId: string;
	method: string;
	result: unknown;
	/** A short, logged reason — never shown as prose in the UI. */
	why: string;
}

/**
 * What one prompt's reply still owes Forge's later questions (a scry's groups, a modal spell's
 * modes): `answer` replies to the next of them, or is null when `frame` is none of them.
 */
export interface Owed {
	why: string;
	answer(frame: Extract<ServerFrame, { kind: 'ask' }>): { result: unknown; owed: Owed | null } | null;
}

/** An {@link Owed} from what is `left` of a reply and how one later question is answered from it; null when nothing is left. */
export function owing<L>(why: string, left: L | null, next: (frame: Extract<ServerFrame, { kind: 'ask' }>, left: L) => { result: unknown; left: L | null } | null): Owed | null {
	if (left === null) return null;
	return {
		why,
		answer: (frame) => {
			const paid = next(frame, left);
			return paid === null ? null : { result: paid.result, owed: owing(why, paid.left, next) };
		},
	};
}

/**
 * An order whose items are one ability more than once: the same words once each item's own card id
 * (`Valakut, the Molten Pinnacle (41): …`) is set aside. Forge asks it anyway when the ability
 * targets (`PlayerControllerHuman.orderSimultaneousSa`), but the targets are picked after the order,
 * so every order of it is the same one.
 */
function oneAbilityAgain(items: readonly { label: string }[]): boolean {
	const words = (label: string): string => label.replace(/ \(\d+\)/g, '');
	const first = words(items[0]!.label);
	return items.every((c) => words(c.label) === first);
}

function ok(callId: string, method: string, result: unknown, why: string): AutoAnswer | null {
	// A malformed auto-answer must never reach the bridge: it would be refused a
	// hop later with no player to blame. Fall through to asking instead.
	const schema = (REPLY_SCHEMAS as Record<string, { safeParse(v: unknown): { success: boolean } }>)[method];
	if (schema === undefined || !schema.safeParse(result).success) return null;
	return { callId, method, result, why };
}

/* ── Asks Forge left one legal reply to ──────────────────────────────── */

/**
 * The single answer this ask admits, or null when the choice is real.
 *
 * Read each case as "Forge left one possibility", never as "this is the good
 * play". `confirm`, `showConfirmDialog`, `showInputDialog`, `assignGenericAmount`
 * and `sideboard` are never auto-answered: each is a real question. Combat damage
 * is answered only when Forge's own facts in the ask leave one division
 * (`@hadoku/shared`'s `onlyCombatDamage`): a trampler blocked by a creature
 * that needs every point of it. There is no
 * prose in here and there never was — the rules are bounds arithmetic.
 *
 * A one-ability `getAbilityToPlay` is answered with that ability, by `@hadoku/shared`'s
 * `oneAbility` (a land card's offer off the battlefield is the seat's own). Forge asks it
 * for every trigger it puts on the stack (`PlaySpellAbility.
 * chooseOptionalAdditionalCosts`, reached from `orderAndPlaySimultaneousSa`),
 * with the trigger as the only option, and a trigger nobody clicked is not the
 * player's question. The one offer the autopilot keeps from this rule
 * (`match/autopilot.ts`'s `openAsk`) is the one the seat's own click opened: the
 * browser answers that one (`@hadoku/shared`'s `selfAnswer`) so it can SAY what
 * was played. Payment never produces a one-ability offer:
 * `InputPayMana.activateCard` plays a single mana ability without asking
 * (`InputPayMana.java:101-106`) and only calls `getAbilityToPlay` for two or more, which
 * {@link decidePay} removes by pressing Auto before the land is ever clicked.
 *
 * An ask in which nothing may be chosen (`max <= 0`) never reaches this: it is
 * a reveal, answered and shown by `match/forge-session.ts`'s `ForgeSession` before any ask is opened.
 */
export function onlyAnswer(frame: ServerFrame, policy: StopPolicy = DEFAULT_STOP_POLICY): AutoAnswer | null {
	if (frame.kind !== 'ask') return null;
	const callId = frame.callId;
	switch (frame.method) {

		case 'getChoices': {
			const keys = frame.names ?? frame.choices.map((c) => c.key);
			if (frame.min === keys.length && frame.max >= keys.length) {
				return ok(callId, frame.method, keys, 'every option had to be chosen');
			}
			if (keys.length === 1 && frame.min === 1) return ok(callId, frame.method, keys, 'one option');
			return null;
		}

		case 'chooseSingleEntityForEffect':
			return frame.optionList.length === 1 && !frame.isOptional
				? ok(callId, frame.method, frame.optionList[0], 'one option, not optional')
				: null;

		case 'chooseEntitiesForEffect':
			return frame.min === frame.optionList.length && frame.max >= frame.optionList.length
				? ok(callId, frame.method, frame.optionList, 'every option had to be chosen')
				: null;

		case 'showOptionDialog':
			return frame.options.length === 1 ? ok(callId, frame.method, 0, 'one button') : null;

		case 'getAbilityToPlay': {
			const only = oneAbility(frame);
			return only === null ? null : ok(callId, frame.method, only, 'one ability');
		}

		case 'assignCombatDamage': {
			const only = onlyCombatDamage(frame);
			return only === null ? null : ok(callId, frame.method, only, 'one legal division: the blockers need all of it');
		}

		case 'order': {
			// One item that must be placed has exactly one arrangement. With any
			// slack (`remainingObjectsMax > 0`) leaving it unplaced is a second
			// answer, so that stays a question.
			const all = [...frame.sourceChoices, ...frame.destChoices];
			if (all.length === 1 && frame.remainingObjectsMax === 0 && all[0] !== undefined) {
				return ok(callId, frame.method, { ordered: [all[0].key], rememberDecision: false }, 'one item, no slack');
			}
			// "Select order for simultaneous abilities" (and for replacement
			// effects) is the only `order` Forge asks WITH the remember checkbox
			// (`PlayerControllerHuman.java:2309-2313`, `:2136`; the library, damage
			// and cost orderings pass none). The list it hands over is already in
			// FORGE's own order (`activePlayerSAs`), and answering with it unchanged is
			// what Forge itself does when it gets no choice (`chosen == null` → the
			// same list), so this takes the order Forge offered and asks about no more.
			// Exactly one side holds the items: the first-time ask carries them all in
			// `sourceChoices`, the re-order ask in `destChoices`.
			//
			// Under `'distinct'` (the default) an order of abilities is the seat's to make as soon as two of
			// them say different things (Smokestack's soot counter and its sacrifice): only a pile of one
			// ability many times (six Valakut triggers) is answered, because every order of it is the same
			// one. Any other remembered order (replacement effects) keeps Forge's own unless the seat asks.
			if (policy.orderSimultaneous !== 'ask' && frame.showRememberCheckbox && frame.remainingObjectsMin === 0) {
				const side =
					frame.destChoices.length === 0 ? frame.sourceChoices : frame.sourceChoices.length === 0 ? frame.destChoices : null;
				if (side !== null && side.length > 0) {
					const abilities = side.every((c) => c.ref?.kind === 'spellAbility');
					const ai = abilities ? aiOrderOf(frame.aiOrder, side) : null;
					if (policy.orderSimultaneous === 'forge' && ai !== null) {
						return ok(callId, frame.method, { ordered: ai, rememberDecision: false }, "Forge's AI's order");
					}
					if (policy.orderSimultaneous === 'forge' || !abilities) {
						return ok(callId, frame.method, { ordered: side.map((c) => c.key), rememberDecision: false }, "Forge's own order");
					}
					if (oneAbilityAgain(side)) {
						return ok(callId, frame.method, { ordered: side.map((c) => c.key), rememberDecision: false }, 'every ability the same');
					}
				}
			}
			return null;
		}

		default:
			return null;
	}
}

/**
 * Forge's own answer to a `getAbilityToPlay` it is re-asking itself, not the player.
 *
 * The offer a seat's own click opened is answered by the browser, not by
 * {@link onlyAnswer} (its own comment says why). Behind it sits a Forge quirk,
 * confirmed against a real jar: casting ANY single ability — a spell, an activated
 * ability, even tapping a land for mana — sends `getAbilityToPlay` TWICE, with the
 * SAME host card and the SAME one ability both times: once from whichever `Input`
 * read the click (`InputPassPriority.onCardSelected`, `InputPayManaOfCostPayment`'s
 * mana-ability path), and a second time, unconditionally, from forge-game's own
 * `PlaySpellAbility.chooseOptionalAdditionalCosts` — called in the gap BETWEEN two
 * Inputs (the seat's active Input is already `null` by the second round), to offer
 * an alternate additional cost almost no card has. No act, no reply, no retry of
 * ours sits between the two rounds.
 *
 * That second round is Forge re-asking a decision it already has. Pure over
 * `last` (`SeatState.lastAbilityToPlay`, the host card and ability this seat was
 * just answered for): a `getAbilityToPlay` offering exactly that one ability again
 * is answered with it, in every mode, since it removes no decision. A different
 * host card never matches.
 */
export function repeatedAbilityToPlay(
	frame: ServerFrame,
	last: { hostCard: number; abilityId: number } | null,
): AutoAnswer | null {
	if (frame.kind !== 'ask' || frame.method !== 'getAbilityToPlay' || last === null) return null;
	if (frame.abilities.length !== 1) return null;
	const only = frame.abilities[0];
	if (only === undefined || frame.hostCard.id !== last.hostCard || only.id !== last.abilityId) return null;
	return ok(frame.callId, frame.method, only, 'forge re-asked its own already-answered getAbilityToPlay');
}

/* ── The decisions: pure over facts and the policy ───────────────────── */

/** Whether the player asked to hold priority in this phase on this turn. */
export function isStopPhase(policy: StopPolicy, facts: PromptFacts): boolean {
	if (facts.phase === null) return false;
	const stops = facts.myTurn ? policy.stopOnMyTurn : policy.stopOnTheirTurn;
	return stops.includes(facts.phase);
}

/**
 * Whether a phase outside the stop sets is skipped outright on this turn.
 *
 * **A phase we could not IDENTIFY is never skipped**: under the default
 * `skipNonStopPhases: 'always'` a
 * label the adapter cannot map would otherwise pass every window it appears in.
 * `PHASE_BY_UI_NAME` covers all thirteen of Forge's spellings (`auto.test.ts`
 * pins that), so `phase === null` means Forge is saying something we have never
 * seen — which is the file's "when in doubt the player is asked", not a phase
 * the player asked to skip. The window still reaches
 * {@link StopPolicy.passWhenNothingToDo} below, so Forge's own "nothing here"
 * still passes it.
 */
function skipsThisTurn(policy: StopPolicy, facts: PromptFacts): boolean {
	if (facts.phase === null) return false;
	if (policy.skipNonStopPhases === 'always') return true;
	if (policy.skipNonStopPhases === 'theirTurn') return !facts.myTurn;
	return false;
}

/**
 * Declare Blockers, and this seat has no creature to block with ({@link StopPolicy.skipEmptyBlockStop}).
 *
 * Only a COUNT of zero qualifies. Unknown (null) is a stop, as every doubt is.
 */
function blockStopIsEmpty(policy: StopPolicy, facts: PromptFacts): boolean {
	return policy.skipEmptyBlockStop && facts.phase === 'COMBAT_DECLARE_BLOCKERS' && facts.creatures === 0;
}

/** The seat's own Declare Attackers step after the attack input: the stop was the declaration ({@link StopPolicy.attackStopIsTheDeclaration}). */
function attackStopIsDone(policy: StopPolicy, facts: PromptFacts): boolean {
	return policy.attackStopIsTheDeclaration && facts.myTurn && facts.phase === 'COMBAT_DECLARE_ATTACKERS';
}

/**
 * The non-active seat's own Declare Blockers step after the block input: the
 * stop was the declaration ({@link StopPolicy.blockStopIsTheDeclaration}) —
 * the mirror of {@link attackStopIsDone}.
 *
 * Requires a KNOWN, non-zero creature count: a seat with no creature never saw
 * a block-select input at all (there was nothing to declare), and that shape
 * is {@link blockStopIsEmpty}'s alone to answer — unconditionally, never a
 * function of what else the seat holds. Unknown (null)
 * is left to the ordinary stop-phase check below, same as every other doubt.
 */
function blockStopIsDone(policy: StopPolicy, facts: PromptFacts): boolean {
	return (
		policy.blockStopIsTheDeclaration && !facts.myTurn && facts.phase === 'COMBAT_DECLARE_BLOCKERS' && (facts.creatures ?? 0) > 0
	);
}

const COMBAT_STEPS: ReadonlySet<PhaseType> = new Set<PhaseType>([
	'COMBAT_DECLARE_ATTACKERS',
	'COMBAT_DECLARE_BLOCKERS',
	'COMBAT_FIRST_STRIKE_DAMAGE',
	'COMBAT_DAMAGE',
	'COMBAT_END',
]);

/**
 * An empty-stack window in a phase that stops for a real play on this turn
 * ({@link StopPolicy.stopWithPlayOnMyTurn}, {@link StopPolicy.stopWithPlayOnTheirTurn}) — a
 * combat step only in a combat somebody attacked in.
 */
function playStopPhase(policy: StopPolicy, facts: PromptFacts): boolean {
	if (!facts.stackEmpty || facts.phase === null) return false;
	if (!(facts.myTurn ? policy.stopWithPlayOnMyTurn : policy.stopWithPlayOnTheirTurn).includes(facts.phase)) return false;
	return !(COMBAT_STEPS.has(facts.phase) && facts.attackers === 0);
}

/** The seat's own Beginning of Combat, with a permanent it can make into an attacker ({@link StopPolicy.stopToAnimate}). */
function animateNow(policy: StopPolicy, facts: PromptFacts): boolean {
	return policy.stopToAnimate && facts.myTurn && facts.phase === 'COMBAT_BEGIN' && facts.animates.length > 0;
}

/** Another player's Beginning of Combat, with a permanent that can tap one of their would-be attackers ({@link StopPolicy.stopToTap}). */
function tapNow(policy: StopPolicy, facts: PromptFacts): boolean {
	return policy.stopToTap && !facts.myTurn && facts.phase === 'COMBAT_BEGIN' && facts.tappers.length > 0;
}

/** A permanent the seat controls can be used now and only in this phase ({@link StopPolicy.stopForPhaseAbility}). */
function phaseAbilityNow(policy: StopPolicy, facts: PromptFacts): boolean {
	return policy.stopForPhaseAbility && facts.phaseRestricted.length > 0;
}

/**
 * Which rule decided a priority window — the `rule` on the server's
 * `prompt-forwarded`/`auto-passed` log lines, so "why was I stopped here?" is
 * read off the log rather than reconstructed from the facts.
 *
 * Kept: `open-ask`, `not-mine`, `dead-bar`, `not-priority` (the entry guards);
 * `stop-phase` (a phase the policy stops in); `stack-held` (`passStackWindows`
 * off); `every-window` (`passWhenNothingToDo` off); `no-answer` (Forge has not
 * said what the seat can do); `has-play` (it can do something —
 * {@link StopJudgement.plays} names the cards); `play-stop` (the same, in a
 * phase that stops only for a play — {@link StopPolicy.stopWithPlayOnTheirTurn});
 * `copy-available` (the seat's own spell, held for a copier — {@link StopPolicy.holdForSpellCopy});
 * `new-play` (the seat's own item, held for a play one of its permanents did not have at its last window — {@link StopPolicy.holdForNewPlay});
 * `mana-floating` (a pass that would end the step with mana it takes — {@link passEmptiesPool}).
 * Passed: `skip-phase`, `own-spell`, `nothing-to-do`.
 */
export type StopRule =
	| 'open-ask'
	| 'not-mine'
	| 'dead-bar'
	| 'not-priority'
	| 'stop-phase'
	| 'stack-held'
	| 'every-window'
	| 'no-answer'
	| 'has-play'
	| 'play-stop'
	| 'copy-available'
	| 'new-play'
	| 'mana-floating'
	| 'skip-phase'
	| 'own-spell'
	| 'nothing-to-do';

export interface StopJudgement {
	/** The phase label to pass, or null when the player must be asked. */
	readonly pass: string | null;
	readonly rule: StopRule;
	/**
	 * For `has-play`, `play-stop`, `copy-available` (the copiers alone) and `new-play` (the new plays
	 * alone): the offered cards that are a play ({@link PromptFacts.nonManaSources}).
	 */
	readonly plays?: readonly number[];
}

/**
 * The cards Forge says the seat can play now ({@link PromptFacts.nonManaSources}) with a
 * copy that can target the spell on top of the stack ({@link StopPolicy.holdForSpellCopy}).
 */
function copiersFor(facts: PromptFacts): number[] {
	const types = facts.stackTopTypes;
	if (types === null || facts.nonManaSources === null) return [];
	const spell = { types, mine: facts.stackTopMine };
	return facts.nonManaSources.filter((id) => facts.spellCopiers.get(id)?.some((copy) => copyTargets(copy, spell)) ?? false);
}

const keep = (rule: StopRule): StopJudgement => ({ pass: null, rule });
const pass = (facts: PromptFacts, rule: StopRule): StopJudgement => ({ pass: facts.phaseLabel ?? 'priority', rule });

/**
 * Whether to pass a priority window, and the rule that decided it.
 *
 * Pure. There is no pattern in here and no phase spelling: every branch reads a
 * {@link PromptFacts} field or a {@link StopPolicy} field. Keeping is the safe
 * answer and every doubt keeps.
 */
export function judgeStop(facts: PromptFacts, policy: StopPolicy): StopJudgement {
	// A seat with a question open is not idle, and a window that is not this
	// seat's, or whose button is dead, is not ours to press.
	if (facts.openAsks > 0) return keep('open-ask');
	if (!facts.mine) return keep('not-mine');
	if (!facts.confirmLive) return keep('dead-bar');
	// Anything we could not classify — a mulligan, a confirm, a declare step — is
	// a stop. This is where "when in doubt, ask" lives.
	if (facts.window !== 'priority') return keep('not-priority');
	if (passEmptiesPool(facts)) return keep('mana-floating');

	if (facts.stackEmpty) {
		// The post-declaration priority window of the seat's own attack step, and
		// the non-active seat's own priority window right after a block is
		// assigned, are not "think" stops like Main 1: both fall through to
		// the nothing-to-do rule below, so each passes only when the seat has a play.
		if (!attackStopIsDone(policy, facts) && !blockStopIsDone(policy, facts)) {
			// The phase the player asked to hold priority in. Nothing below overrides it —
			// except the one stop that exists only so a creature can block.
			if (isStopPhase(policy, facts) && !blockStopIsEmpty(policy, facts)) return keep('stop-phase');
			// Forge's `skipPhases`: a phase outside the stop set goes past whatever the
			// seat could have done there — unless a permanent on the table can be used in
			// this phase and no other, can animate or tap an attacker now, or the phase stops
			// for a play, each of which falls through to the nothing-to-do rule.
			if (skipsThisTurn(policy, facts) && !phaseAbilityNow(policy, facts) && !animateNow(policy, facts) && !tapNow(policy, facts) && !playStopPhase(policy, facts)) return pass(facts, 'skip-phase');
		}
	} else if (!policy.passStackWindows) {
		return keep('stack-held');
	} else if (policy.passOwnSpell && facts.stackTopMine) {
		// The seat's own spell, back at the caster. Forge hands the caster
		// priority and this hands it on — unless a playable card copies it, or something of the
		// seat's that resolved since its last window gave a permanent of its own a play (see the fields).
		const copiers = policy.holdForSpellCopy ? copiersFor(facts) : [];
		if (copiers.length > 0) return { pass: null, rule: 'copy-available', plays: copiers };
		if (policy.holdForNewPlay && facts.newPlays.length > 0) return { pass: null, rule: 'new-play', plays: facts.newPlays };
		// Its own upkeep cost on the stack with a fetchland in hand's reach: this window is the only one
		// the fetch can pay it from (the bridge's `phaseRestricted`), so it falls to the play check below.
		if (!phaseAbilityNow(policy, facts)) return pass(facts, 'own-spell');
	}

	if (!policy.passWhenNothingToDo) return keep('every-window');
	// Forge has not answered "what can this seat do" — never pass on silence. An
	// EMPTY set is Forge saying "nothing"; `clearWeaklySelectable` is "no answer".
	if (facts.nonManaSources === null) return keep('no-answer');
	// `nonManaSources`, not `sources`: Forge offers every untapped land and mana
	// rock in the SAME actionable set at ordinary priority, and a card offered
	// with no play beside its mana is never, by itself, a reason to hold priority —
	// see the field.
	if (facts.nonManaSources.length > 0) return { pass: null, rule: playStopPhase(policy, facts) ? 'play-stop' : 'has-play', plays: facts.nonManaSources };
	return pass(facts, 'nothing-to-do');
}

/**
 * A pass here ends the step and the step's end takes floating mana ({@link PromptFacts.manaLost}):
 * that pass is the seat's own, through the board's ask, on either turn and in every step, so
 * no shortcut makes it for them. A stack to resolve does not end the step.
 */
export function passEmptiesPool(facts: PromptFacts): boolean {
	return facts.window === 'priority' && facts.stackEmpty && facts.manaLost > 0;
}

/**
 * The cost to settle by pressing Forge's own Auto, or null when the player must
 * choose. Pure, as above.
 *
 * Two shapes count as "no choice left", and both are Forge's own arithmetic:
 *
 *  - **One source.** One source is one payment.
 *  - **Every source Forge offered is one Forge's auto-tap plan would tap**
 *    (`{1}{W}` off two lands is two sources and one assignment). A source left
 *    OUT of the plan means the plan had a choice to make, and that choice is the
 *    player's.
 *
 * Both shapes are `'auto'`'s, and both read {@link PromptFacts.sources} — which
 * is Forge's actionable HIGHLIGHT set, not the cards that can pay this cost.
 * `'forgeAuto'` is the value that stops asking about the rest;
 * {@link StopPolicy.unambiguousPayment} carries the evidence.
 *
 * **Asked only of a payment for the seat's own cast or activation**
 * ({@link Payment.own}): choosing the spell was choosing to pay for it. Every
 * other payment is a decision in itself and is the player's whatever the
 * policy says — a cost another player's spell puts on theirs (Izzet Charm,
 * Mana Leak, Daze: pay, or let it be countered), a trigger's "you may pay", a
 * ward cost: a server that pays an opponent's Izzet Charm tax has taken the
 * player's decision. Such a payment is still cancelled for them when Forge says
 * it cannot be paid at all ({@link answerability}): that leaves no decision.
 */
export function decidePay(facts: PromptFacts, policy: StopPolicy): string | null {
	if (facts.openAsks > 0) return null;
	if (!facts.mine) return null;
	if (facts.window !== 'payment') return null;
	if (!facts.confirmLive) return null;
	if (facts.cost === null) return null;
	if (facts.alternativePayment) return null;
	if (facts.poolChoice) return null;
	if (policy.unambiguousPayment === 'ask') return null;
	// A live Auto is Forge saying it found a payment for what is left. That alone
	// is what `'forgeAuto'` presses on; the two shapes below are the narrower
	// `'auto'`, which presses only where the wire proves nothing was left out.
	if (policy.unambiguousPayment === 'forgeAuto') return facts.cost;
	if (facts.sources === null || facts.sources.length === 0) return null;
	if (facts.sources.length === 1) return facts.cost;
	if (facts.plannedSources.length === 0) return null;
	const planned = new Set(facts.plannedSources);
	return facts.sources.every((id) => planned.has(id)) ? facts.cost : null;
}

/**
 * The one rule: **no question reaches a seat that it cannot answer**, so no seat
 * is soft-locked behind one.
 *
 * Every question Forge puts to a seat goes through here before the seat sees it —
 * an ask frame and a payment window (`match/autopilot.ts`'s `openAsk` and
 * `maybeCancelUnpayable`).
 * What "answerable" means for each, and what Forge's own legal answer is when it
 * is not:
 *
 * | question | answerable when | not answerable → Forge's own answer |
 * | --- | --- | --- |
 * | payment (`InputPayMana`) | Auto is live (`ensureAutoPayManaSources` found a payment, `InputPayMana.java:402-407`), or life can pay (Phyrexian), or the floating pool chooses, or the highlighted cards and the floating pool could pay it by hand (not {@link PromptFacts.noWayToPay}: a Signet fed by a land, a man-land's own mana toward its own animation, a Signet fed by another Signet: what Forge's AI payer does not chain) | optional (Cancel live, `!mandatory`, `:389-395`): Cancel — the unpaid branch ("you may pay", "unless pays", an attack tax: that attacker does not attack, `PhaseHandler.java:578-583`) |
 * | `getChoices`, `chooseEntitiesForEffect` | as many options as its minimum | fewer: every option, which is Forge's own clamp of the minimum (`InputSelectEntitiesFromList.java:46`) |
 * | `chooseSingleEntityForEffect` | one option, or optional | none and optional: no pick (null), Forge's own answer to an empty list (`PlayerControllerHuman.chooseSingleEntityForEffect`) |
 * | `getAbilityToPlay` | one ability | none: no pick (null), Forge's "play nothing" |
 * | `showOptionDialog` | one option | none: not classified (no index is legal) |
 * | `confirm`, `showConfirmDialog` | always: both answers are live | — |
 * | `order` | some count of unplaced items is within its bounds; a negative bound is Forge's "no limit" (`AbstractGuiGame.many`, measured live: Watchers of the Dead over a one-card graveyard arrives as -1/-1, and our picker takes it unbounded) | not classified |
 * | `assignCombatDamage`, `assignGenericAmount`, `showInputDialog`, `sideboard`, `manipulateCardList` | always: their prompt accepts any answer within Forge's own bounds | — |
 * | any other method | not classified: forwarded as today, logged `ask-unclassified` | |
 *
 * A payment nothing highlighted can pay, with Cancel dead, is not classified either: Forge
 * left no press, and that is Forge's to answer, not ours to drop.
 *
 * Nothing here computes a payment: {@link PromptFacts.noWayToPay} is a dead Auto
 * AND fewer highlighted cards and floating mana than the fewest mana that pays it, which no
 * clicking can finish. A dead Auto alone is Forge's AI payer finding no route, not proof there
 * is none (a Signet fed by another Signet is paid by hand).
 *
 * Pure. Policy is the caller's: whether the server presses a payment's Cancel is
 * {@link StopPolicy.unpayableCost}, and full control keeps the question.
 */
export type Answerability =
	| { readonly verdict: 'answerable' }
	| { readonly verdict: 'unclassified' }
	| {
			readonly verdict: 'unanswerable';
			/** The question had a decline (a payment's Cancel, an optional pick) rather than a forced answer. */
			readonly optional: boolean;
			/** The ask's reply, for an ask; a payment is answered by Forge's own Cancel instead. */
			readonly answer: { readonly t: 'reply'; readonly result: unknown } | { readonly t: 'cancel-payment' };
			/** A short, logged reason. */
			readonly why: string;
	  };

/** One question a seat is about to be put. */
export type Question =
	| { readonly kind: 'ask'; readonly frame: Extract<ServerFrame, { kind: 'ask' }> }
	| { readonly kind: 'payment'; readonly facts: PromptFacts };

const ANSWERABLE: Answerability = { verdict: 'answerable' };
const UNCLASSIFIED: Answerability = { verdict: 'unclassified' };

function forced(method: string, result: unknown, optional: boolean, why: string): Answerability {
	const schema = (REPLY_SCHEMAS as Record<string, { safeParse(v: unknown): { success: boolean } }>)[method];
	// A reply the bridge would refuse is no answer: the question goes to the seat as today.
	if (schema === undefined || !schema.safeParse(result).success) return UNCLASSIFIED;
	return { verdict: 'unanswerable', optional, answer: { t: 'reply', result }, why };
}

export function answerability(q: Question): Answerability {
	if (q.kind === 'payment') {
		const f = q.facts;
		if (f.window !== 'payment' || f.cost === null) return UNCLASSIFIED;
		if (f.confirmLive || f.alternativePayment || f.poolChoice || !f.noWayToPay) return ANSWERABLE;
		return f.cancelLive ? { verdict: 'unanswerable', optional: true, answer: { t: 'cancel-payment' }, why: `nothing can pay ${f.cost}` } : UNCLASSIFIED;
	}
	const frame = q.frame;
	switch (frame.method) {
		case 'getChoices': {
			const keys = frame.names ?? frame.choices.map((c) => c.key);
			return frame.min > keys.length ? forced(frame.method, keys, false, `${keys.length} option(s) for a minimum of ${frame.min}`) : ANSWERABLE;
		}
		case 'chooseEntitiesForEffect':
			return frame.min > frame.optionList.length
				? forced(frame.method, frame.optionList, false, `${frame.optionList.length} option(s) for a minimum of ${frame.min}`)
				: ANSWERABLE;
		case 'chooseSingleEntityForEffect':
			if (frame.optionList.length > 0) return ANSWERABLE;
			return frame.isOptional ? forced(frame.method, null, true, 'no option') : UNCLASSIFIED;
		case 'getAbilityToPlay':
			return frame.abilities.length > 0 ? ANSWERABLE : forced(frame.method, null, true, 'no ability');
		case 'showOptionDialog':
			return frame.options.length > 0 ? ANSWERABLE : UNCLASSIFIED;
		case 'confirm':
		case 'showConfirmDialog':
		case 'assignCombatDamage':
		case 'assignGenericAmount':
		case 'showInputDialog':
		case 'sideboard':
		case 'manipulateCardList':
			return ANSWERABLE;
		case 'order': {
			const n = frame.sourceChoices.length + frame.destChoices.length;
			const least = Math.max(frame.remainingObjectsMin, 0);
			const most = frame.remainingObjectsMax < 0 ? n : Math.min(frame.remainingObjectsMax, n);
			return least <= most ? ANSWERABLE : UNCLASSIFIED;
		}
		default:
			return UNCLASSIFIED;
	}
}

/**
 * Yes to a cost confirm for the ability the seat just chose, or
 * null when the confirm is the player's. In every mode, full control included:
 * a seat that chose Augur of Skulls' sacrifice ability, or tapped Black Lotus, has
 * already said yes to sacrificing it, and asking again is a redundant question.
 * Forge asks through `InputConfirm`
 * (`HumanCostDecision.java:1295-1310` → `PlayerControllerHuman.confirmPayment`
 * → `InputConfirm.confirm`), which reaches us as a `showPromptMessage` with
 * `card: null` plus a Yes/No `updateButtons`; the bridge names the ability the
 * confirm belongs to (`confirmAbility`, `SeatGuiOffers.java`'s `confirmAbility`),
 * and says when the confirm is that ability's own cost (`confirmAbility.cost`).
 *
 * `chosen` is the ability this seat picked from `getAbilityToPlay` since its
 * last priority window (`SeatState.chosenAbility`, `match/seat-state.ts`, cleared at every
 * `Priority:` prompt). They must be the same host card and the same ability: the
 * player already said "this one" and Forge is asking again whether to pay for
 * it. An optional trigger's "may" is the same shape and is a real game choice:
 * it names its trigger, never the chosen activation, so it is still asked; so
 * is a confirm with no ability on it.
 *
 * Only a confirm the bridge marks as a cost is answered: one Forge raises while
 * it decides a part of the cost the ability already has, whichever way it asks
 * ("Remove all counters?" does not go through `confirmPayment`). Forge asks an
 * optional additional cost of the spell the seat chose with that same spell on
 * it (`GameActionUtil.addExtraKeywordCost`: Offspring, Casualty, Conspire,
 * Harmonize's tap), and choosing the spell said nothing about it: "Pay for
 * Offspring? {B}" is always the player's to answer.
 */
export function chosenCostConfirm(notes: SeatNotes, chosen: { hostCard: number; abilityId: number } | null): string | null {
	if (chosen === null || notes.openAsks > 0) return null;
	const prompt = notes.prompt;
	const buttons = notes.buttons;
	if (prompt === null || prompt.method !== 'showPromptMessage' || prompt.confirmAbility === undefined) return null;
	if (buttons === null || buttons.method !== 'updateButtons' || buttons.enable1 !== true) return null;
	if (notes.playerId === null || prompt.player.id !== notes.playerId || buttons.owner.id !== notes.playerId) return null;
	const { hostCard, abilityId, cost } = prompt.confirmAbility;
	if (cost !== true || hostCard.id !== chosen.hostCard || abilityId !== chosen.abilityId) return null;
	return 'the seat chose this ability just before';
}

/** Why {@link onlySacrifice} picked, as the `auto-picked` log line names it. */
export const ONLY_SACRIFICE = 'the only legal sacrifice';

/**
 * Whether a `setSelectables` leaves no choice: every card it offers must be taken (`min` = `max` =
 * the number of cards) and no player is offered. Forge sends the set before its input is open, so
 * the set cannot say what the pick is for; the server holds such a set until the prompt after it
 * says ({@link onlySacrifice}), and sends it on ahead of that prompt when the pick is the seat's.
 */
export function forcedSet(selectables: ServerFrame): boolean {
	if (selectables.method !== 'setSelectables') return false;
	const { cards, min, max } = selectables;
	return min > 0 && min === max && cards.length === min && (selectables.players ?? []).length === 0;
}

/**
 * The pick of what to sacrifice when there is only one way to make it, or null when the pick is
 * the seat's: Tinker asking "Select artifact to sacrifice (1 left)" with Mishra's Bauble the only
 * artifact is a question with one answer.
 *
 * Its scope: a sacrifice COST of a spell the seat casts or an ability it
 * activates (Tinker, Bone Shards), and a sacrifice EFFECT it must obey (an edict, "each player
 * sacrifices a creature") — whenever the choice is forced. The bridge names both from the open
 * input itself (`PromptFacts.java`'s `sacrificeAsked`: Forge's cost-payment stack for a cost, the
 * input's ability for an effect), never from the prompt's words. A target, a discard, an "unless"
 * cost, a trigger's cost and a "you may sacrifice" (its `min` is 0) are never forced picks of
 * this kind, so they are still asked. For a cost, the seat already chose to cast or activate;
 * Forge's Cancel there only takes that back, as with the cost confirm {@link chosenCostConfirm}
 * answers.
 *
 * It answers only when the set it must take is all there is: `min` = `max` = the number of cards
 * offered, read from the open input, and the same cards the held `setSelectables` offered. The act
 * selects them all at once; Forge's own `InputSelectManyBase.refresh` presses OK once the last is
 * selected (`hasAllTargets`).
 */
export function onlySacrifice(notes: SeatNotes, selectables: ServerFrame | null): Extract<ClientFrame, { kind: 'act' }> | null {
	if (notes.openAsks > 0 || selectables === null || !forcedSet(selectables) || selectables.method !== 'setSelectables') return null;
	const prompt = notes.prompt;
	if (prompt === null || prompt.method !== 'showPromptMessage' || notes.playerId === null || prompt.player.id !== notes.playerId) return null;
	const sacrifice = prompt.selection?.sacrifice;
	if (prompt.selection?.targets !== false || sacrifice === undefined) return null;
	if (sacrifice.min !== sacrifice.max || sacrifice.cards.length !== sacrifice.min) return null;
	const ids = sacrifice.cards.map((c) => c.id);
	const offered = new Set(selectables.cards.map((c) => c.id));
	if (ids.length !== offered.size || !ids.every((id) => offered.has(id))) return null;
	const [first, ...others] = sacrifice.cards;
	if (first === undefined) return null;
	return { kind: 'act', method: 'selectCard', card: first, otherCardViewsToSelect: others, triggerEvent: null };
}

/**
 * The zones a seat can search with no consequence beyond the card it takes: its own hand.
 * Searching a library is not one — it shuffles, and "searched a library" triggers fire — so a
 * No there is a real choice. Only zones proven against the real engine belong here.
 */
const FREE_TO_SEARCH: ReadonlySet<ZoneType> = new Set<ZoneType>(['Hand']);

/**
 * Yes to Forge's "Search your hand?" before an optional search's card choice, or null when
 * that question is the seat's: a seat that tapped Aether Vial wants to search its hand.
 *
 * Forge asks it before every optional hidden-zone ChangeZone
 * (`ChangeZoneEffect.changeHiddenOriginResolve`); the bridge names it (`confirmAbility.search`).
 * A No gains the seat nothing exactly when the card choice after a Yes lets it pick nothing
 * (`mayChooseNothing`) and searching has no effect of its own: every zone is one of
 * {@link FREE_TO_SEARCH} and it is the seat's own. With nothing that matches, Forge's choice
 * after the Yes is empty and asks nothing at all.
 */
export function freeSearchConfirm(notes: SeatNotes): string | null {
	if (notes.openAsks > 0) return null;
	const { prompt, buttons } = notes;
	if (prompt === null || prompt.method !== 'showPromptMessage') return null;
	const search = prompt.confirmAbility?.search;
	if (search === undefined || !search.mayChooseNothing) return null;
	if (buttons === null || buttons.method !== 'updateButtons' || buttons.enable1 !== true) return null;
	if (notes.playerId === null || prompt.player.id !== notes.playerId || buttons.owner.id !== notes.playerId) return null;
	if (search.player.id !== notes.playerId || !search.origin.every((z) => FREE_TO_SEARCH.has(z))) return null;
	return `searching its own ${search.origin.join(', ').toLowerCase()} costs nothing, and the choice after may be none`;
}

/* ── What a cast paid ────────────────────────────────────────────────── */

/**
 * The cost this prompt is asking for, or null when it is not a payment prompt.
 *
 * The autopilot (`match/autopilot.ts`) uses this to track a payment's lifetime, which is a record of
 * what happened rather than a decision about whether to interrupt — so it reads
 * the same line the adapter does, through the adapter's own pattern.
 */
export function paymentCost(message: string): string | null {
	return PAY_MANA.exec(message)?.[1]?.trim() ?? null;
}

/** One payment, while it is being made. */
export interface Payment {
	cost: string;
	/**
	 * The payment follows this seat's own cast or activation: the seat chose the
	 * ability it pays for, so it already chose to pay, and Forge's Auto may be
	 * pressed for it ({@link decidePay}). Fixed when the payment opens — a land
	 * the seat taps by hand inside it is a choice of its own and changes nothing.
	 */
	own: boolean;
	/** The prompt without its cost line: which payment this is, as the cost goes down with each tap. */
	head: string;
	/** The card the payment is for, off the prompt; null when it names none. */
	card: number | null;
	/** Auto was pressed in this payment, by the server or the seat: Forge is paying it. */
	autoPressed: boolean;
}


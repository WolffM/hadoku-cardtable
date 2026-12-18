/**
 * What the stop decisions are made on: {@link SeatNotes}, what a seat was last told, and
 * {@link PromptFacts}, the structured facts about one window. {@link readPromptFacts} turns the one
 * into the other, and it is the only reader of Forge's human-readable prompt above the wire.
 * The decisions themselves are `auto.ts`'s, pure over these facts and the seat's policy.
 */

import { PRIORITY_PROMPT, type manaPoolOf, type PhaseType, type ServerFrame } from '@hadoku/forge-wire';
import { LIFE_PAYMENT } from '@hadoku/shared';
import type { SpellCopy } from './spell-copiers.js';

/* ── What a seat was last told ───────────────────────────────────────── */

/** What a seat was last told, as far as the stop decisions are concerned. */
export interface SeatNotes {
	/** This seat's Forge `PlayerView` id, once `openView` has named it. */
	playerId: number | null;
	/** The latest `showPromptMessage` for this seat. */
	prompt: ServerFrame | null;
	/** The latest `updateButtons` for this seat. */
	buttons: ServerFrame | null;
	/**
	 * Forge's actionable MULTISET from `setWeaklySelectable`: a set (possibly
	 * empty) is an answer, `null` is "Forge has not said" (never said, or
	 * cleared). Duplicates are Forge's own weighting and are load-bearing — see
	 * {@link PromptFacts.plannedSources}.
	 */
	actionable: readonly number[] | null;
	/** Asks this seat has open. A seat with a question is not idle. */
	openAsks: number;
	/**
	 * How many creatures this seat's own battlefield holds; null when not known
	 * (`SeatProjector.creatureCount`). Optional so a caller with no board — the
	 * unit suites — says nothing, which reads as "ask".
	 */
	creatures?: number | null;
	/** The player id that activated the top stack item, or null (`SeatProjector.stackTopActivator`). */
	stackTopActivator?: number | null;
	/** The top stack item's core types when it is a SPELL, else null (`SeatProjector.stackTopSpellTypes`). */
	stackTopTypes?: readonly string[] | null;
	/**
	 * For each `actionable` id that copies spells from where it sits, the copies it
	 * offers (`spell-copiers.ts`, off Forge's own scripts). Ids that copy nothing are absent.
	 */
	spellCopiers?: ReadonlyMap<number, readonly SpellCopy[]>;
	/**
	 * The ids among `actionable` that are no play — the bridge's
	 * `setWeaklySelectable.manaOnly`: offered for their mana (or a mana tap's
	 * undo) with no non-mana ability the seat can take now, read off Forge's own
	 * abilities and Forge's own affordability test, never the card's type. A
	 * Forest, a Signet, a Celestial Colonnade whose animation the seat cannot pay
	 * for are in it; a Ghost Quarter or a fetchland is not (its sacrifice ability
	 * is a real play). The ONE fact
	 * {@link PromptFacts.nonManaSources} filters by. Undefined (an older frame,
	 * or the bridge could not read it) filters nothing, which keeps the stop.
	 */
	manaOnlyIds?: ReadonlySet<number>;
	/**
	 * The bridge's `setWeaklySelectable.phaseRestricted`: this
	 * seat's offered permanents with an ability restricted to the current phase.
	 */
	phaseRestrictedIds?: readonly number[];
	/** The bridge's `setWeaklySelectable.animates`: this seat's offered permanents that can make themselves a creature that could attack. */
	animatesIds?: readonly number[];
	/** The bridge's `setWeaklySelectable.tappers`: this seat's offered permanents and castable cards in hand that can tap one of the turn player's would-be attackers. */
	tappersIds?: readonly number[];
	/** The bridge's `setWeaklySelectable.attackers`: creatures attacking in the current combat, 0 outside one. */
	attackers?: number;
	/**
	 * The mana floating in this seat's own pool, by colour (`SeatProjector.floatingMana`); absent or
	 * null when not known, which counts none of it.
	 */
	floating?: ReturnType<typeof manaPoolOf> | null;
	/** The permanents this seat controls now, by card id; absent or null when the board does not say. */
	permanents?: readonly number[] | null;
	/** The seat's priority window before this one ({@link rememberWindow}); absent or null when it has had none. */
	before?: WindowBefore | null;
}

/**
 * One priority window of a seat, as the next one is measured against it ({@link PromptFacts.newPlays}).
 */
export interface WindowBefore {
	/** Forge's turn counter and phase as that window's prompt named them: a window of another step measures nothing in this one. */
	readonly turn: number | null;
	readonly phase: PhaseType | null;
	/** That window's stack was empty: the seat was not yet holding priority over a stack. */
	readonly stackEmpty: boolean;
	/** What the seat could play in it ({@link PromptFacts.nonManaSources}); null when Forge had not said. */
	readonly plays: readonly number[] | null;
	/** The permanents the seat controlled in it. */
	readonly permanents: readonly number[];
}

/* ── The structured facts the decisions are made on ──────────────────── */

/** Which of Forge's inputs this seat is sitting in, as far as we can tell. */
export type StopWindow = 'priority' | 'payment' | 'other';

/**
 * One window, as facts. **No prose, no spellings, no card names.**
 *
 * This is what {@link judgeStop} and {@link decidePay} see, and it is what a
 * bridge that sent structured frames would send directly.
 */
export interface PromptFacts {
	/** Forge's input, classified. `'other'` is always a stop. */
	readonly window: StopWindow;
	/** Forge's own `PhaseType`, never its display spelling. Null when unknown. */
	readonly phase: PhaseType | null;
	/**
	 * The phase as Forge's UI spells it. **For the line the seat is shown, never
	 * for a decision** — `judgeStop` returns it, it does not read it.
	 */
	readonly phaseLabel: string | null;
	/** The priority player and the turn player are the same: it is this seat's turn. */
	readonly myTurn: boolean;
	readonly stackEmpty: boolean;
	/** Both the prompt and the buttons are addressed to this seat's own player. */
	readonly mine: boolean;
	/** Forge's button 1 is live — the button a pass or a payment would press. */
	readonly confirmLive: boolean;
	/** The mana cost this payment is for, verbatim in Forge's braces. */
	readonly cost: string | null;
	/** This payment offers a NON-mana alternative (life), so it has two answers. */
	readonly alternativePayment: boolean;
	/**
	 * The floating pool pays this cost more than one way (`SeatGuiOffers.java`'s `poolChoice`): which
	 * mana to spend is the player's, so Forge's Auto, which would pick
	 * for them, is never pressed over it.
	 */
	readonly poolChoice: boolean;
	/**
	 * **This cost cannot be paid.**
	 *
	 * Forge's payment input enables its own `Auto` button ONLY once
	 * `ensureAutoPayManaSources` has found a payment for the cost that is left
	 * (`InputPayMana.updateMessage`, `InputPayMana.java:402-407`, over
	 * `ComputerUtilMana.getManaSourcesToPayCost` at `:438-452`). That is the AI's
	 * payer. It feeds one source that needs mana of its own (a Signet whose {1} a
	 * land pays), but never two in a row: an Island and two Izzet Signets pay
	 * {2}{U} by hand (the Island into one Signet's {1}, that Signet's mana into the
	 * other's), with Auto dead. So a dead Auto alone is not enough.
	 *
	 * Nor is the highlight alone: it is every card that pays SOME part of the cost
	 * (`InputPayMana.paysWith`), so one Mountain is in it for {2}. Every card in
	 * it pays at least one mana, and a source that needs mana put in (a Signet, a
	 * filter land) takes a highlighted card to feed it, so the count of distinct
	 * highlighted cards never understates what they can pay. Fewer of them than
	 * the fewest mana that pays the cost is a payment nobody can finish; as many or more is a
	 * payment the player may finish by hand, and it is theirs to make.
	 *
	 * A highlighted source whose mana is read off the card its own cost exiles or sacrifices (Food Chain,
	 * Priest of Yawgmoth; the prompt's `costScaled`) is not one mana: the payer prices it at 0 before that
	 * cost is paid, which is why Auto is dead, and it alone may pay the whole cost. A payment it is in is
	 * never "no way to pay".
	 *
	 * Mana already floating counts as well: every mana in the pool of a colour the bridge says pays
	 * part of the cost (`poolPays`) is one more. A human's payment does not spend the pool by
	 * itself (`InputPayMana.useManaFromPool` is a press), and Forge's Auto is no witness for it
	 * either: its plan is worked out once per payment (`ensureAutoPayManaSources`, cached until a
	 * mana ability with a cost of its own invalidates it), so a Phyrexian shard paid with life
	 * (`InputPayManaOfCostPayment.onPlayerSelected`) leaves Auto as dead as the whole cost made it.
	 * {2}{W/P} with {W}{W} floating and no untapped land: life pays {W/P}, Auto stays dead, no card
	 * is highlighted, and the pool pays the {2}.
	 */
	readonly noWayToPay: boolean;
	/** Forge's button 2 is live — in a payment, its Cancel, live for exactly an optional payment (`InputPayMana.java:389-395`). */
	readonly cancelLive: boolean;
	/**
	 * The distinct cards Forge said this seat could click. Null is "has not said".
	 *
	 * **Not "the cards that can pay this cost".** In a payment window this is
	 * `pushActionableCards`' payment branch: every card in Hand, Battlefield,
	 * Graveyard, Exile or Command with ANY playable mana ability
	 * (`PlayerControllerHuman.java:1533-1535`, `:1565-1573`, `:1594-1599`). An
	 * Island is in it while `{R}` is being paid: one Mountain and one Island for
	 * `{R}` arrives as two sources, measured against a real Forge, which is why
	 * {@link StopPolicy.unambiguousPayment}'s strict values cannot settle every
	 * forced payment from this set alone.
	 */
	readonly sources: readonly number[] | null;
	/**
	 * {@link sources}, minus every card that is no play (`SeatNotes.manaOnlyIds`):
	 * what is left is what the seat could actually do. Decided per ABILITY, never
	 * per card type: a land with a non-mana ability the seat can take (Ghost
	 * Quarter, Rishadan Port, a fetchland, a man-land it can pay for) stays in,
	 * exactly as an affordable instant in hand would.
	 * `judgeStop`'s "nothing left to do, pass" check reads THIS, never `sources`:
	 * Forge offers every untapped land and mana rock through the SAME actionable
	 * set at ordinary priority, so "the set is non-empty" does not mean "there is a
	 * real decision" — on a normal turn with any land untapped, `sources` is almost
	 * never empty. Tapping for mana is never, by itself, a reason to hold priority.
	 * `sources` itself and `plannedSources` stay on the RAW set:
	 * a land IS a legitimate payment source, and a payment decision must still see it.
	 */
	readonly nonManaSources: readonly number[] | null;
	/**
	 * The plays among {@link nonManaSources} that the seat did not have when it last held priority
	 * over a stack in this same step, each on a permanent it already controlled then
	 * (`SeatNotes.before`): a Summoning Station its own first trigger untapped while the second
	 * waits. A play it already had is not in it, nor is one on a card that has only just entered
	 * or sits in its hand, nor anything when the window before was another step's, had an empty
	 * stack, or left Forge's answer unknown. Read only by {@link StopPolicy.holdForNewPlay}.
	 */
	readonly newPlays: readonly number[];
	/**
	 * This seat's permanents with an ability activatable now that is restricted
	 * to this phase (`SeatNotes.phaseRestrictedIds`), and, while a cost the seat
	 * must pay is ahead in this step (an attack tax at its Beginning of Combat, its
	 * own upkeep cost on the stack), the ones that fetch a land — the window before
	 * the payment is the only one a fetchland can pay it from. Empty when none or
	 * unknown. Read only by {@link StopPolicy.stopForPhaseAbility}.
	 */
	readonly phaseRestricted: readonly number[];
	/**
	 * This seat's permanents that are not a creature now and can make themselves
	 * one that could attack — a man-land, a Vehicle's Crew (`SeatNotes.animatesIds`);
	 * empty when none or unknown. Read only by {@link StopPolicy.stopToAnimate}.
	 */
	readonly animates: readonly number[];
	/**
	 * At another player's Beginning of Combat, this seat's permanents and castable cards in hand
	 * that can tap one of that player's would-be attackers now (`SeatNotes.tappersIds`); empty when none, elsewhere, or
	 * unknown. Read only by {@link StopPolicy.stopToTap}.
	 */
	readonly tappers: readonly number[];
	/**
	 * The subset Forge's OWN auto-tap plan names.
	 *
	 * `pushActionableCards` raises a planned card to strength 2 by sending it
	 * twice (`PlayerControllerHuman.java:1580-1589`), gated on
	 * `FPref.UI_SHOW_AUTOTAP_PREVIEW`. So a repeat in the multiset is Forge
	 * saying "Auto would tap this one" — which is what makes a two-source
	 * payment provably unambiguous. With the pref off nothing repeats and
	 * this is empty, which costs only the wider case.
	 */
	readonly plannedSources: readonly number[];
	/** Asks this seat has open. */
	readonly openAsks: number;
	/**
	 * Creatures on this seat's own battlefield, or null when unknown. A fact off the
	 * board and not off the prompt; {@link StopPolicy.skipEmptyBlockStop} reads it.
	 */
	readonly creatures: number | null;
	/**
	 * The item on top of the stack was activated by THIS seat. False when the stack is
	 * empty, when the state does not say, and when it is somebody else's — a doubt is
	 * "not mine", which keeps the stop. Off the board, not the prompt.
	 */
	readonly stackTopMine: boolean;
	/** The top of the stack's core types when it is a spell; null when it is empty, an ability, or unknown. */
	readonly stackTopTypes: readonly string[] | null;
	/**
	 * The offered cards that copy spells, with the copies each offers — Forge's own
	 * `CopySpellAbility` scripts, never a list of ours. Read only by
	 * {@link StopPolicy.holdForSpellCopy}, which also requires the card to be in
	 * {@link nonManaSources}, Forge's own "this can be played now".
	 */
	readonly spellCopiers: ReadonlyMap<number, readonly SpellCopy[]>;
	/**
	 * Creatures attacking in the game's current combat, 0 outside one; null when the bridge has
	 * not said, which a combat play-stop reads as an attack (a doubt keeps).
	 */
	readonly attackers: number | null;
	/**
	 * How much floating mana the end of this step would take: the bar's `manaLost`
	 * (`PromptFacts.java`'s `manaLostAtStepEnd`, Forge's own rules for emptying the pool,
	 * so mana a card keeps is not counted); 0 when the bar says none.
	 */
	readonly manaLost: number;
}

/* ── THE ONE ADAPTER ─────────────────────────────────────────────────── */

/*
 * Everything from here to the end of `readPromptFacts` reads Forge's
 * human-readable prompt, and it is the ONLY code in this file that does.
 *
 * `Priority: …`, `Turn: N (…)`, `Phase: …`, `Stack: Empty` are
 * `InputBase.getTurnPhasePriorityMessage` (`InputBase.java:130-152`), with the
 * bridge's language pinned to `en-US` (its `bootModel` sets Forge's
 * `UI_LANGUAGE` pref). A locale change stops the shortcuts rather than
 * mis-firing them: no match, no facts, every window a stop.
 *
 * `Turn:` may carry a day/night marker after the bracket (`  [Day]`), so the
 * owner is read out of the brackets rather than to end of line. `Priority:` is
 * forge-wire's `PRIORITY_PROMPT`, which the browser reads too.
 *
 * It reads prose, not the projector's phase, turn and stack, because the prompt
 * names the window Forge's input was opened for, and a state delta can carry
 * the board past that window before the next prompt arrives. Nothing new
 * belongs here: a new shortcut is a field of {@link StopPolicy}.
 */

/** Forge's priority block, read: null for a line the message does not carry. */
export interface PriorityStatus {
	turn: number | null;
	/** Whose turn it is, as Forge names the player. */
	owner: string | null;
	/** The phase's UI name, `PhaseType.nameForUi`. */
	phase: string | null;
	/** How many items wait on the stack: 0 for `Stack: Empty`, N for `Stack: N to Resolve.` */
	stack: number | null;
}

/**
 * The `Turn:`, `Phase:` and `Stack:` lines of a priority prompt. The owner is greedy to the line's
 * last `)` before Forge's optional `  [Day]` marker: a player name may hold parentheses of its own.
 */
export function priorityStatus(message: string): PriorityStatus {
	const turn = /^Turn: (\d+)(?: \((.*)\)(?: {2}\[[^\]\n]*\])?$)?/m.exec(message);
	const stack = /^Stack: (?:(Empty)$|(\d+))/m.exec(message);
	return {
		turn: turn === null ? null : Number(turn[1]),
		owner: turn?.[2] ?? null,
		phase: /^Phase: (.+)$/m.exec(message)?.[1] ?? null,
		stack: stack === null ? null : stack[1] === undefined ? Number(stack[2]) : 0,
	};
}

/** `Pay Mana Cost: {U}` — Forge's own payment line (`en-US.properties:1797`). */
export const PAY_MANA = /^Pay Mana Cost: (.+)$/m;

/**
 * Forge's own word for button 1 of the payment input
 * (`InputPayMana.updateButtons` → `lblAuto`, `en-US.properties:518`). Enabled
 * only once `ensureAutoPayManaSources` has found a payment
 * (`InputPayMana.java:402-407`), so the label and the enabled flag together are
 * Forge saying "this cost can be paid automatically".
 */
const AUTO_BUTTON = 'Auto';

/**
 * `PhaseType.nameForUi` → the constant, for all thirteen phases.
 *
 * `PhaseType.java:16-28` names each constant's localizer key and
 * `en-US.properties:2480-2492` gives each key's English. This table is the exact
 * inverse of those two, and it is what turns the one place that reads a phase
 * SPELLING into a place that produces a Forge enum — so no decision below ever
 * compares a string.
 */
export const PHASE_BY_UI_NAME: Readonly<Record<string, PhaseType>> = {
	'Untap step': 'UNTAP',
	'Upkeep step': 'UPKEEP',
	'Draw step': 'DRAW',
	'Main phase, precombat': 'MAIN1',
	'Beginning of Combat Step': 'COMBAT_BEGIN',
	'Declare Attackers Step': 'COMBAT_DECLARE_ATTACKERS',
	'Declare Blockers Step': 'COMBAT_DECLARE_BLOCKERS',
	'First Strike Damage Step': 'COMBAT_FIRST_STRIKE_DAMAGE',
	'Combat Damage Step': 'COMBAT_DAMAGE',
	'End of Combat Step': 'COMBAT_END',
	'Main phase, postcombat': 'MAIN2',
	'End step': 'END_OF_TURN',
	'Cleanup step': 'CLEANUP',
};

/** What a window with nothing known about it looks like: every field says "ask". */
const UNKNOWN_WINDOW: PromptFacts = {
	window: 'other',
	phase: null,
	phaseLabel: null,
	myTurn: false,
	stackEmpty: false,
	mine: false,
	confirmLive: false,
	cost: null,
	alternativePayment: false,
	poolChoice: false,
	noWayToPay: false,
	cancelLive: false,
	sources: null,
	nonManaSources: null,
	newPlays: [],
	phaseRestricted: [],
	animates: [],
	tappers: [],
	plannedSources: [],
	openAsks: 0,
	creatures: null,
	stackTopMine: false,
	stackTopTypes: null,
	spellCopiers: new Map(),
	attackers: null,
	manaLost: 0,
};

/**
 * The fewest mana that pays a cost line as Forge prints it (`{2}{U}`, `{X}{R}`,
 * `{2/W}`): a number counts itself, X counts nothing, and every other symbol is
 * one mana, a twobrid `{2/W}` included, since one W pays it. Not
 * `@hadoku/deck`'s `manaValueOf`, which counts that twobrid as 2 (its mana
 * value), and would call a payable cost unpayable. 0 for a cost with no symbols.
 */
export function fewestManaToPay(cost: string | null): number {
	let total = 0;
	for (const [, symbol] of (cost ?? '').matchAll(/\{([^}]*)\}/g)) {
		if (/^\d+$/.test(symbol!)) total += Number(symbol);
		else if (symbol !== 'X') total += 1;
	}
	return total;
}

/** Ids that appear more than once in Forge's weighted multiset, deduplicated. */
function repeated(ids: readonly number[]): number[] {
	const seen = new Set<number>();
	const twice = new Set<number>();
	for (const id of ids) {
		if (seen.has(id)) twice.add(id);
		seen.add(id);
	}
	return [...twice];
}

/** {@link PromptFacts.newPlays}: `plays` measured against the seat's window `before`, in the step the prompt names. */
function playsNewSince(before: WindowBefore | null, turn: number | null, phase: PhaseType | null, plays: readonly number[] | null): number[] {
	if (before === null || before.plays === null || plays === null || before.stackEmpty) return [];
	if (turn === null || phase === null || before.turn !== turn || before.phase !== phase) return [];
	const had = new Set(before.plays);
	const controlled = new Set(before.permanents);
	return plays.filter((id) => controlled.has(id) && !had.has(id));
}

/**
 * This priority window as the seat's next one will remember it ({@link WindowBefore}), or null for
 * a window that is not the seat's own priority. Reads the prompt's `Turn:` line, so it lives here.
 */
export function rememberWindow(notes: SeatNotes, facts: PromptFacts): WindowBefore | null {
	if (facts.window !== 'priority' || !facts.mine || notes.prompt === null || notes.prompt.method !== 'showPromptMessage') return null;
	return {
		turn: priorityStatus(notes.prompt.message).turn,
		phase: facts.phase,
		stackEmpty: facts.stackEmpty,
		plays: facts.nonManaSources,
		permanents: notes.permanents ?? [],
	};
}

/**
 * Forge's frames for this seat, as {@link PromptFacts}. **The only prose reader.**
 *
 * Returns {@link UNKNOWN_WINDOW}'s shape whenever it cannot tell — which reads
 * as "ask the player" at every decision below.
 */
export function readPromptFacts(notes: SeatNotes): PromptFacts {
	const prompt = notes.prompt;
	const buttons = notes.buttons;
	if (prompt === null || prompt.method !== 'showPromptMessage') return { ...UNKNOWN_WINDOW, openAsks: notes.openAsks };
	if (buttons === null || buttons.method !== 'updateButtons') return { ...UNKNOWN_WINDOW, openAsks: notes.openAsks };

	const message = prompt.message;
	const mine =
		notes.playerId !== null && prompt.player.id === notes.playerId && buttons.owner.id === notes.playerId;

	const priority = PRIORITY_PROMPT.exec(message)?.[1];
	const { turn, owner, phase: phaseLabel, stack } = priorityStatus(message);
	const cost = PAY_MANA.exec(message)?.[1]?.trim() ?? null;

	// A payment window is Forge's payment input: it names a mana cost AND its
	// button 1 is Forge's own Auto. A priority window's button 1 is "OK".
	const window: StopWindow =
		cost !== null && buttons.label1 === AUTO_BUTTON ? 'payment' : priority !== undefined ? 'priority' : 'other';

	const all = notes.actionable;
	const manaOnly = notes.manaOnlyIds;
	const phase = phaseLabel === null ? null : (PHASE_BY_UI_NAME[phaseLabel] ?? null);
	const nonManaSources = all === null ? null : [...new Set(all)].filter((id) => !(manaOnly?.has(id) ?? false));
	const poolPays = new Set<string>(prompt.poolPays ?? []);
	const floating = (notes.floating ?? []).reduce((n, m) => n + (poolPays.has(m.color) ? m.count : 0), 0);
	return {
		window,
		phase,
		phaseLabel,
		myTurn: priority !== undefined && owner !== null && priority === owner,
		stackEmpty: stack === 0,
		mine,
		confirmLive: buttons.enable1 === true,
		cost,
		// Life is a second way to pay, and not a mana source: a prompt offering it has more than one payment however few lands are out.
		alternativePayment: LIFE_PAYMENT.test(message),
		poolChoice: prompt.poolChoice !== undefined,
		noWayToPay:
			window === 'payment' &&
			buttons.enable1 !== true &&
			!(all ?? []).some((id) => prompt.costScaled?.includes(id)) &&
			new Set(all ?? []).size + floating < fewestManaToPay(cost),
		cancelLive: buttons.enable2 === true,
		sources: all === null ? null : [...new Set(all)],
		nonManaSources,
		newPlays: window === 'priority' ? playsNewSince(notes.before ?? null, turn, phase, nonManaSources) : [],
		phaseRestricted: notes.phaseRestrictedIds ?? [],
		animates: notes.animatesIds ?? [],
		tappers: notes.tappersIds ?? [],
		plannedSources: all === null ? [] : repeated(all),
		openAsks: notes.openAsks,
		creatures: notes.creatures ?? null,
		stackTopMine: notes.playerId !== null && notes.stackTopActivator === notes.playerId,
		stackTopTypes: notes.stackTopTypes ?? null,
		spellCopiers: notes.spellCopiers ?? new Map(),
		attackers: notes.attackers ?? null,
		manaLost: buttons.manaLost ?? 0,
	};
}

/**
 * A seat's stop preferences as one value: {@link StopPolicy}, the four policies a seat starts
 * from or is moved to, and {@link withEndStepStop}, the settings' End step checkboxes applied to
 * one. The decisions that read a policy are `auto.ts`'s, and its header says why the default is
 * Arena's stop set and why full control is a policy rather than a bypass.
 */

import { PHASE_TYPES, type PhaseType } from '@hadoku/forge-wire';

/* ── The policy: every stop preference, in one place ──────────────────── */

/**
 * How much of a mana payment Forge settles for the player.
 *
 * Every value presses Forge's own Auto button and nothing else, so
 * `ComputerUtilMana.payManaCost` — Forge's payer, not ours — decides how the
 * sources are tapped (`InputPayMana.java:377-386`). What the values differ on is
 * WHEN that press is allowed:
 *
 *  - `'ask'` — never. Every payment is the player's to click.
 *  - `'auto'` — only where the wire PROVES nothing was left out: one offered
 *    source, or Forge's own auto-tap plan accounting for every offered source.
 *    See {@link decidePay}.
 *  - `'forgeAuto'` — whenever Forge's own Auto button is live, which is Forge
 *    saying `getManaSourcesToPayCost` found a payment
 *    (`InputPayMana.java:402-407`, `:438-452`). The default;
 *    {@link StopPolicy.unambiguousPayment} records why.
 */
export type PaymentPreference = 'ask' | 'auto' | 'forgeAuto';

/** Where {@link StopPolicy.skipNonStopPhases} applies. */
export type SkipScope = 'never' | 'theirTurn' | 'always';

/**
 * The player's stop preferences. **This is the model.**
 *
 * Each field names the Forge concept it mirrors:
 *
 * | field | Forge |
 * | --- | --- |
 * | `stopOnMyTurn` / `stopOnTheirTurn` | the COMPLEMENT of `YieldController.skipPhases` (`YieldController.java:105-113`) |
 * | `skipNonStopPhases` | whether a `skipPhases` set is sent at all |
 * | `passWhenNothingToDo` | `FPref.YIELD_AUTO_PASS_NO_ACTIONS` — APINA, `YieldController.isAutoPassingNoActions` (`:569-573`) |
 * | `interruptsRestoreStops` | `FPref.YIELD_AUTO_PASS_RESPECTS_INTERRUPTS` (`:507-518`) |
 * | `passStackWindows` | `YieldController.setAutoPassUntilStackEmpty` as a standing preference |
 * | `unambiguousPayment` | `FPref.UI_SHOW_AUTOTAP_PREVIEW` — the pref that puts Forge's own auto-tap PLAN on our wire, which is what makes "unambiguous" provable |
 * | `unpayableCost` | Forge's own `Auto` button being DEAD, which is `ensureAutoPayManaSources` finding no payment (`InputPayMana.java:402-407`) |
 */
export interface StopPolicy {
	/** Phases the player wants priority in on their OWN turn, with an empty stack. */
	readonly stopOnMyTurn: readonly PhaseType[];
	/** Phases the player wants priority in on any OTHER player's turn. */
	readonly stopOnTheirTurn: readonly PhaseType[];
	/**
	 * Phases on any OTHER player's turn that hold priority **only when the seat has a
	 * real play there** — the {@link PromptFacts.nonManaSources} test the attack and
	 * block windows use: an affordable instant or non-mana ability, never a land or
	 * rock offered for its mana. With nothing to do the phase is skipped like any
	 * other outside {@link stopOnTheirTurn}. Kept windows log `play-stop`.
	 *
	 * The opponent's End step is the classic window for a held instant. This is a stop
	 * conditioned on what the seat holds, the leak the file header explains, chosen
	 * here for the window: an unconditional End step stop holds a seat with nothing to
	 * do, and a seat that would rather not leak takes `END_OF_TURN` out of this set with
	 * the settings checkbox (`socket.ts`'s `forge:stop-preference`).
	 */
	readonly stopWithPlayOnTheirTurn: readonly PhaseType[];
	/**
	 * {@link stopWithPlayOnTheirTurn} for the seat's OWN turn: phases that hold its priority
	 * with an empty stack only when it has a real play there. Kept windows log `play-stop`.
	 *
	 * A combat step in either set holds only in a combat somebody attacked in
	 * ({@link PromptFacts.attackers}): Forge opens Declare Attackers whether or not anything
	 * attacks, and an instant held for a combat has nothing to answer in an empty one.
	 *
	 * Without it a seat holding Swords to Plowshares or a Quirion Ranger is never given
	 * priority in combat: the defender's Declare Attackers is outside every stop set, its
	 * Declare Blockers stop is dropped for a seat with no creature ({@link skipEmptyBlockStop}),
	 * and the attacker's own Declare Blockers is outside {@link stopOnMyTurn} — each would be
	 * skipped as `skip-phase` before the play test is read.
	 */
	readonly stopWithPlayOnMyTurn: readonly PhaseType[];
	/**
	 * Whether a phase outside the stop sets is passed **regardless of what the
	 * seat could do there** — Forge's `skipPhases`.
	 *
	 * `'never'` passes only a window Forge itself said is empty. `'theirTurn'` and
	 * `'always'` are Arena's model.
	 */
	readonly skipNonStopPhases: SkipScope;
	/** Pass a window where Forge named nothing actionable (APINA). */
	readonly passWhenNothingToDo: boolean;
	/** An interrupt (an opponent's spell, an attack, a reveal) restores the stops. */
	readonly interruptsRestoreStops: boolean;
	/** Pass a priority window with something ON the stack and nothing to do. */
	readonly passStackWindows: boolean;
	/**
	 * How a payment Forge can settle with no choice left is handled.
	 *
	 * **`'forgeAuto'` is the default**, because the strict values cannot tell an
	 * ambiguous payment from a forced one on this wire:
	 *
	 * Forge's payment-mode actionable set is *every card in five zones with a
	 * playable mana ability* (`PlayerControllerHuman.pushActionableCards`, the
	 * payment branch at `:1565-1573`; `cardHasPlayableManaAbility` `:1594-1599`;
	 * the zones at `:1533-1535`) — **not** the cards that can pay THIS cost. So
	 * one Mountain and one Island for `{R}` (ONE payment) and two Mountains for
	 * `{R}` (TWO) reach us as the same facts: two sources, and a one-card plan
	 * that leaves one of them out. Nothing on this wire tells them apart, and
	 * deciding that an Island cannot pay red is a rule — which this file
	 * implements none of.
	 *
	 * So the choice is not "be cleverer"; it is whose auto-tap decides, and it is
	 * Forge's: a player with one red source should not be asked how to pay Galvanic
	 * Blast. `'forgeAuto'` presses Forge's own Auto whenever Forge has it live, which is
	 * Forge saying it found a payment — so an ambiguous cost is settled by Forge's
	 * plan rather than asked. `FULL_CONTROL_POLICY` keeps `'ask'`, which is the
	 * escape, and `'auto'` remains for a policy that wants provable-only.
	 *
	 * **Pre-tapping is unaffected**: mana floated before a cast is in Forge's pool
	 * when the payment input opens, and Auto's plan spends the pool first
	 * (`ComputerUtilMana.payManaCost`'s `payManaCostFromPool`). A press by the
	 * player spends it one mana at a time (`poolPays`, `InputPayMana.useManaFromPool`):
	 * the payment input itself never does.
	 */
	readonly unambiguousPayment: PaymentPreference;
	/**
	 * What becomes of a cost **Forge itself says cannot be paid**.
	 *
	 * `'cancel'` presses Forge's own Cancel, the only live answer such a window
	 * has; `'ask'` leaves the player to press it. See {@link answerability} and
	 * {@link PromptFacts.noWayToPay}.
	 */
	readonly unpayableCost: 'ask' | 'cancel';
	/**
	 * Skip the Declare Blockers stop when this seat controls no creature: no creatures, no block.
	 *
	 * A stop at the opponent's Declare Blockers step is there so the seat can block, and a
	 * seat with no creature cannot. Unlike a stop that fires only when something is
	 * castable, which leaks a HAND, this condition leaks only *"I have no creatures"*, which
	 * is on the battlefield for everyone to read ({@link PromptFacts.creatures}). Summoning
	 * sickness does not enter into it: a summoning-sick creature can block, so it counts.
	 */
	readonly skipEmptyBlockStop: boolean;
	/**
	 * A phase outside the stop sets is NOT skipped when a permanent the seat
	 * controls has an ability activatable now that is restricted to this phase
	 * (an Augur of Skulls' "Play this ability only during your upkeep").
	 *
	 * `skipNonStopPhases: 'always'` would pass that upkeep every turn, and the ability can
	 * be used nowhere else. This keeps the header's rule: the fact
	 * ({@link PromptFacts.phaseRestricted}) names battlefield permanents only, so
	 * the stop tells the table nothing it cannot read off the board. A held
	 * instant still never stops a phase, and neither does an ability that works in
	 * every phase (Augur's own regenerate), or every phase would stop again —
	 * except a fetchland while a cost the seat must pay is ahead in this step: an
	 * attack tax (Elephant Grass, Ghostly Prison) or its own upkeep cost. It cannot be
	 * cracked inside the payment (CR 605.1a), so this window is its one use for it.
	 */
	readonly stopForPhaseAbility: boolean;
	/**
	 * The seat's own Beginning of Combat is NOT skipped when it controls a
	 * permanent that can make itself a creature now and attack ({@link PromptFacts.animates}).
	 *
	 * Otherwise the game moves through Beginning of Combat with no chance to animate. A man-land
	 * animated in Main 1 meets the opponent's sorcery-speed answers; Beginning of
	 * Combat is where it is animated. Like {@link StopPolicy.stopForPhaseAbility}, the fact
	 * names battlefield permanents only, and a held instant still stops nothing.
	 */
	readonly stopToAnimate: boolean;
	/**
	 * Another player's Beginning of Combat is NOT skipped when this seat controls a permanent, or
	 * holds a spell it can cast (Ice), that can tap one of that player's would-be attackers now
	 * ({@link PromptFacts.tappers}).
	 *
	 * A Nomad Decoy's seat otherwise goes `skip-phase` through that step every turn. By
	 * Declare Attackers the attack is declared and tapping an attacker no longer
	 * removes it, so this step is the tapper's only window. Like {@link StopPolicy.stopToAnimate},
	 * the fact names battlefield permanents only, so the stop tells the table nothing it cannot
	 * read off the board; a tap spell in hand still stops nothing.
	 */
	readonly stopToTap: boolean;
	/**
	 * The Declare Attackers stop IS the declaration.
	 *
	 * `stopOnMyTurn` names COMBAT_DECLARE_ATTACKERS so the seat gets Forge's attack input.
	 * Once that input closes, Forge gives the same seat priority in the same step, and
	 * stopping that window AGAIN as "a stop phase" with nothing offered is a second OK with
	 * nothing in it. With this on, the post-declaration priority window is judged by
	 * {@link passWhenNothingToDo} like any other window: it passes when nothing but mana
	 * sources is actionable, and still stops when a spell could be cast — a pump after
	 * attackers are declared is real play. A land offered for its mana with an unaffordable
	 * animation beside it (Celestial Colonnade) is no play, by Forge's own affordability
	 * test ({@link SeatNotes.manaOnlyIds}).
	 * The attack input itself is not a priority window, so it is never pressed for.
	 */
	readonly attackStopIsTheDeclaration: boolean;
	/**
	 * The Declare Blockers stop IS the declaration — the non-active seat's own
	 * mirror of {@link attackStopIsTheDeclaration}.
	 *
	 * Forge gives the defender ordinary priority in the SAME `COMBAT_DECLARE_BLOCKERS`
	 * step right after the block is assigned. `isStopPhase` names the phase, so without
	 * this nothing but {@link skipEmptyBlockStop} (a DIFFERENT seat shape: no creature at
	 * all) lets that window go, and a defender with nothing castable presses OK a second
	 * time for no reason.
	 *
	 * The DECLARATION ITSELF is never passed: it is an `other` window, not a
	 * `Priority:` one, which `judgeStop` keeps before this field is read. Only the
	 * priority window that follows is judged by {@link passWhenNothingToDo}, as in
	 * the attack step, so a held instant is still cast the moment after blocks are
	 * locked in.
	 */
	readonly blockStopIsTheDeclaration: boolean;
	/**
	 * Pass priority after casting: a window whose top-of-stack item the seat itself
	 * activated is passed whatever the seat could do.
	 *
	 * Forge gives priority back to the caster, and passing a stack window only when
	 * Forge names nothing castable (`passWhenNothingToDo`) leaves a caster with a second
	 * instant in hand and an untapped land sitting at its own spell until it clicks OK.
	 * That is the header's leak on the stack: a stop conditioned on what the seat could
	 * do is conditioned on what it HOLDS, and every cast would tell the table whether
	 * the hand holds another response. Arena passes the caster's priority on, and a held
	 * response is what full control is for.
	 *
	 * An item the OPPONENT put on the stack is untouched: responding to it is the
	 * point of a held instant, and that window is still a stop when the seat has one.
	 */
	readonly passOwnSpell: boolean;
	/**
	 * {@link passOwnSpell}'s one exception: the seat's own spell is kept when Forge
	 * offers it a card that copies spells and the spell is a target for it
	 * (`copy-available`, {@link PromptFacts.spellCopiers}).
	 *
	 * Passing the caster's priority on its own spell skips the only moment Twincast, Lutri
	 * or Dualcaster Mage can be played. It is {@link passOwnSpell}'s leak, accepted for
	 * this one shape so a copier can be used.
	 */
	readonly holdForSpellCopy: boolean;
	/**
	 * {@link passOwnSpell}'s other exception: the seat's own item on top of the stack is kept
	 * when a permanent it already controlled has a play it did not have when it last held
	 * priority over this stack (`new-play`, {@link PromptFacts.newPlays}).
	 *
	 * With two triggers of its own on the stack, what the first does as it resolves can hand the
	 * seat a play for the window before the second: "you may untap Summoning Station" untaps it,
	 * and its token ability can be used again before the next untap asks. Passing that window as
	 * the seat's own skips the only moment for it. A play the seat had all along is still passed
	 * on, and so is a card that has only just entered. Unlike a stop for a card in hand this one
	 * tells the table nothing: the permanent and what changed on it are on the table to read.
	 */
	readonly holdForNewPlay: boolean;
	/**
	 * How the order of simultaneous abilities and replacement effects is settled.
	 * *"Select order for simultaneous abilities"* is Forge's
	 * `getGui().order(...)` (`PlayerControllerHuman.java:2309-2313`, `:2136`), and
	 * it is the only `order` ask Forge sends with the remember-this checkbox.
	 *
	 *  - `'distinct'` puts an order of abilities to the player whenever two of them
	 *    say different things (the operator, 2026-12-30: *"when multiple triggers happen
	 *    at the same time, the active player should be able to stack them"*, after an
	 *    AI's Smokestack put its soot counter on before its own sacrifice). A pile of one
	 *    ability many times (Scapeshift's Valakuts) has one order and is answered, and
	 *    so is any other remembered order (replacement effects), with Forge's own.
	 *  - `'forge'` answers every one with the order Forge itself offered (its own
	 *    `activePlayerSAs` order), unremembered.
	 *  - `'ask'` puts every one to the player, which is what full control is for.
	 */
	readonly orderSimultaneous: 'ask' | 'distinct' | 'forge';
}

/**
 * What a seat gets **unless something set it another one** — a seat carries its
 * own policy (`SeatState.policy`, `match/seat-state.ts`), and this is the
 * value it starts from.
 *
 * Its stop set is Arena's, for the reason the file header gives: **a stop
 * conditioned on what the seat could do is a stop conditioned on what the seat
 * holds.** The suites that assert a payment is the PLAYER's to click name
 * {@link STRICT_PAYMENT_POLICY} on their seats instead of riding on this default;
 * the ones that want a stop in every priority window name {@link EVERY_PRIORITY_POLICY}.
 */
export const DEFAULT_STOP_POLICY: StopPolicy = {
	// The entry to your own main phase is where the player is entitled to look at the
	// board, and with `skipNonStopPhases: 'always'` below declare-attackers is the ONLY
	// window an attack can be declared in.
	stopOnMyTurn: ['MAIN1', 'MAIN2', 'COMBAT_DECLARE_ATTACKERS'],
	// Not empty: with `'always'` and an empty set the seat gets no window on the
	// opponent's turn at all, so a held instant could never be cast. Blocking IS a
	// decision a seat must make, and the DECLARATION is never passed, whatever it holds
	// (it is not a `Priority:` window); the ordinary priority window Forge opens right
	// after the block is `blockStopIsTheDeclaration`'s. The End step is not here: an
	// unconditional wait there holds a seat with nothing to do, so it stops only for a
	// play (`stopWithPlayOnTheirTurn`). `FULL_CONTROL_POLICY` still keeps every stop.
	stopOnTheirTurn: ['COMBAT_DECLARE_BLOCKERS'],
	// The End step for a held instant; the settings checkbox moves it (`socket.ts`'s `forge:stop-preference`).
	stopWithPlayOnTheirTurn: ['COMBAT_DECLARE_ATTACKERS', 'COMBAT_DECLARE_BLOCKERS', 'END_OF_TURN'],
	// The attacker's window after blocks, for a pump or an untap (Quirion Ranger).
	stopWithPlayOnMyTurn: ['COMBAT_DECLARE_BLOCKERS'],
	// The leak argument in the file header: an upkeep stop belongs to full control.
	skipNonStopPhases: 'always',
	passWhenNothingToDo: true,
	interruptsRestoreStops: true,
	passStackWindows: true,
	// Forge's own plan settles a payment it found; the field's doc says why the strict values cannot.
	unambiguousPayment: 'forgeAuto',
	// A cost nobody can pay has one live answer, Cancel: the player is not made to press it.
	unpayableCost: 'cancel',
	skipEmptyBlockStop: true,
	stopForPhaseAbility: true,
	stopToAnimate: true,
	stopToTap: true,
	attackStopIsTheDeclaration: true,
	blockStopIsTheDeclaration: true,
	passOwnSpell: true,
	holdForSpellCopy: true,
	holdForNewPlay: true,
	// Two different abilities at once are the seat's to stack; the prompt's Auto hands it back to Forge.
	orderSimultaneous: 'distinct',
};

/**
 * The default, with payments handed back to the player wherever the WIRE does
 * not prove the choice was made for them — `'auto'`.
 *
 * It is a named value rather than a spelled-out object because two callers need
 * exactly it and for the same reason: a seat that wants to CLICK its own lands.
 * `auto.test.ts` keeps every strict case of {@link decidePay} under it, and
 * `games/magic/ui/src/play/live/board-play.jvm.test.ts` runs its seats under it so
 * that step 3 — two Mountains untapped, one `{R}` to pay — is still a real
 * choice and is still paid by a click on a land. Under
 * {@link DEFAULT_STOP_POLICY} Forge's Auto settles that before a click can
 * happen, which is the whole point of the default and is why the strict value
 * has to stay reachable PER SEAT ({@link StopPolicy.unambiguousPayment}).
 */
export const STRICT_PAYMENT_POLICY: StopPolicy = {
	...DEFAULT_STOP_POLICY,
	unambiguousPayment: 'auto',
};

/**
 * A stop in **every** priority window Forge did not itself call empty: the
 * main phases alone as stop phases, and `skipNonStopPhases: 'never'`, which
 * makes "could the seat do something here" decide a stop again. That reading is
 * exactly the leak the header describes, so this is a value to pin a difference
 * against ("revert the default and watch the test go red"), not one to run a
 * table on.
 */
export const EVERY_PRIORITY_POLICY: StopPolicy = {
	...DEFAULT_STOP_POLICY,
	stopOnMyTurn: ['MAIN1', 'MAIN2'],
	stopOnTheirTurn: [],
	skipNonStopPhases: 'never',
};

/**
 * The escape hatch, exact: every stop comes back.
 *
 * Every phase on every turn is a stop phase, a stack window is not passed, a
 * window with nothing to do is not passed, a payment is not pressed, a cost
 * Forge cannot pay is not cancelled for the player, and simultaneous triggers
 * are the player's to order. An ask with one legal reply is still answered:
 * one possible answer is no question in any mode.
 */
export const FULL_CONTROL_POLICY: StopPolicy = {
	stopOnMyTurn: PHASE_TYPES,
	stopOnTheirTurn: PHASE_TYPES,
	stopWithPlayOnTheirTurn: [],
	stopWithPlayOnMyTurn: [],
	skipNonStopPhases: 'never',
	passWhenNothingToDo: false,
	interruptsRestoreStops: true,
	passStackWindows: false,
	unambiguousPayment: 'ask',
	unpayableCost: 'ask',
	skipEmptyBlockStop: false,
	stopForPhaseAbility: true,
	stopToAnimate: true,
	stopToTap: true,
	attackStopIsTheDeclaration: false,
	blockStopIsTheDeclaration: false,
	passOwnSpell: false,
	holdForSpellCopy: true,
	holdForNewPlay: true,
	orderSimultaneous: 'ask',
};

/**
 * `policy` with the settings' two End step checkboxes applied, every other field untouched —
 * `forge:stop-preference`. `on` is the stop for a play ({@link StopPolicy.stopWithPlayOnTheirTurn});
 * `always` puts the
 * opponent's End step in {@link StopPolicy.stopOnTheirTurn}, held whatever the seat has to play.
 * The same object back when it already agrees, so a caller can skip a no-op.
 */
export function withEndStepStop(policy: StopPolicy, on: boolean, always = false): StopPolicy {
	const withPlay = toggled(policy.stopWithPlayOnTheirTurn, 'END_OF_TURN', on);
	const held = toggled(policy.stopOnTheirTurn, 'END_OF_TURN', always);
	if (withPlay === policy.stopWithPlayOnTheirTurn && held === policy.stopOnTheirTurn) return policy;
	return { ...policy, stopWithPlayOnTheirTurn: withPlay, stopOnTheirTurn: held };
}

/** `phases` with `phase` in or out, or the same array when it already agrees. */
function toggled(phases: readonly PhaseType[], phase: PhaseType, on: boolean): readonly PhaseType[] {
	if (phases.includes(phase) === on) return phases;
	const rest = phases.filter((p) => p !== phase);
	return on ? [...rest, phase] : rest;
}

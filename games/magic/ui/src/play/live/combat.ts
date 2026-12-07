/* Combat, read off Forge's own state: which combat input runs on this seat, what it takes a click on, who attacks
 * and blocks what, and what this seat pointed at. Readers only: the clicks that declare go out through `./match.ts`. */

import { onOwnBattlefield, viewerOf, type BoardView } from '../board-view.ts';
import { hasKeyword } from '../card-words.ts';
import { pressableBar } from './bar-hold.ts';
import { holdNow } from './timed-hold.ts';
import type { LiveMatch } from './match-types.ts';

/**
 * Forge's label on button 2 at the live declare-attackers window BEFORE
 * anything has been declared (`InputAttack.updatePrompt` → `lblAlphaStrike`,
 * `en-US.properties`) — {@link CALL_BACK_LABEL} is the same button once at
 * least one attacker is. A button LABEL, not a regex over prompt prose — the
 * same practice as `payment.ts`'s `AUTO_PAY_LABEL` and {@link CALL_BACK_LABEL}.
 */
const ALPHA_STRIKE_LABEL = 'Alpha Strike';

/**
 * Whether Forge's own bar, exactly as it stands on this seat's screen right
 * now, is specifically the LIVE declare-attackers window — not merely A live
 * bar while the phase happens to read `COMBAT_DECLARE_ATTACKERS`.
 *
 * `declaringAttackers` is read off the state channel ONLY — the phase and
 * whose turn it is — on purpose (its own note says why: never off Forge's
 * prompt text). But the phase can read `COMBAT_DECLARE_ATTACKERS` for the
 * active seat while nothing about attacking is open: after End Turn, Forge's
 * own yield skips the step without ever running `InputAttack` for this seat,
 * yet the state update and a `setWeaklySelectable` for the seat's OWN
 * creatures still arrive — and those alone would light every opponent.
 *
 * A bare "some button is enabled" is not enough either, confirmed against a
 * real jar: Forge's own yield-suggestion prompt (`InputPassPriority
 * .showYieldSuggestionPrompt`, `maybeDeclineYieldSuggestion`'s own window) is
 * a genuinely live, forwarded bar that can land on this seat's screen DURING
 * the very `COMBAT_DECLARE_ATTACKERS` phase End Turn is skipping — a real
 * question, just not this one. `InputAttack`'s own button 2 is Forge's own
 * sign of which input is actually running ({@link CALL_BACK_LABEL}'s own
 * note draws the same conclusion for the viewer's own card offer), so
 * checking it is reading Forge's fixed UI vocabulary, not its prose.
 */
function attackWindowLive(match: LiveMatch): boolean {
  const bar = pressableBar(match.buttons, match.barHold, holdNow());
  if (bar === null || !(bar.enable1 || bar.enable2)) return false;
  return bar.label2 === CALL_BACK_LABEL || bar.label2 === ALPHA_STRIKE_LABEL;
}

/**
 * `InputAttack` is the input running on this seat: its phase, and its own bar. Every click this
 * module offers on Forge's behalf while attacks are declared — a defender, an opponent, an attacker
 * to call back — is a click only that input takes; the same step's priority stop
 * (`InputPassPriority`, OK / End Turn) refuses every one of them.
 */
export function attackInputLive(match: LiveMatch): boolean {
  return declaringAttackers(match) && attackWindowLive(match);
}

/** `InputBlock` is the input running on this seat: the block step, and its current attacker marked (`blockFocusOf`). */
export function blockInputLive(match: LiveMatch): boolean {
  return blockFocusOf(match) !== null;
}

/**
 * `PhaseType.COMBAT_DECLARE_ATTACKERS` and this seat is the one declaring.
 *
 * Read off the state channel (`GameView.Phase`, `PlayerTurn` — `adapter.ts`
 * surfaces them as `view.phase` / `view.activePlayerId`), never off Forge's
 * prompt text: a regex over prose breaks with Forge's wording, and a phase is
 * a structured fact on the wire.
 */
export function declaringAttackers(match: LiveMatch): boolean {
  const view = match.view;
  return view !== null && view.phase === 'COMBAT_DECLARE_ATTACKERS' && view.activePlayerId === (viewerOf(view)?.id ?? null);
}

/** `COMBAT_DECLARE_BLOCKERS`, and this seat is NOT the attacker — so it blocks. */
export function declaringBlockers(match: LiveMatch): boolean {
  const view = match.view;
  return view !== null && view.phase === 'COMBAT_DECLARE_BLOCKERS' && view.activePlayerId !== (viewerOf(view)?.id ?? null);
}

const NO_PICKS: ReadonlySet<number> = new Set();

/**
 * `InputBlock` may be what Forge's highlight speaks for: this seat blocks and no selection is open. A
 * spell cast in the same step opens `InputSelectTargets` (`setSelectables`, which `InputBlock` never
 * sends), and the highlight is then that selection's picks.
 */
function blockStepMarks(match: LiveMatch): boolean {
  return declaringBlockers(match) && match.selectables === null;
}

/**
 * While this seat blocks, Forge's one highlighted card is `InputBlock`'s current attacker — the one
 * the next blocker click is assigned to (`InputBlock.java:192`, `setCurrentAttacker`) — not a choice
 * this seat made. It is the block focus; null outside `InputBlock` ({@link blockStepMarks}).
 */
export function blockFocusOf(match: LiveMatch): number | null {
  if (!blockStepMarks(match)) return null;
  const [first] = match.highlighted ?? NO_PICKS;
  return first ?? null;
}

/**
 * The viewer's creatures Forge says can attack or block right now — `InputAttack`'s
 * `pushAttackerCandidates` and `InputBlock`'s `pushBlockerCandidates`
 * (`PlayerControllerHuman.java:1605-1647`), which arrive as the actionable set — only while
 * that input is live: the attack window's own button 2 (`attackWindowLive`), the block
 * window's current attacker (`blockFocusOf`). The same step's later priority stop pushes an
 * ordinary actionable set (abilities), which is not this. Empty otherwise.
 */
export function combatCandidates(match: LiveMatch): ReadonlySet<number> {
  const live = attackInputLive(match) || blockInputLive(match);
  return live && match.weaklySelectable !== null ? match.weaklySelectable : NO_PICKS;
}

/** Forge's highlighted cards drawn as PICKED: every one, except the block step's current attacker (`blockFocusOf`). */
export function pickedOf(match: LiveMatch): ReadonlySet<number> {
  return blockStepMarks(match) ? NO_PICKS : (match.highlighted ?? NO_PICKS);
}

/** The steps of the viewer's own turn in which attackers are still to come. */
const BEFORE_ATTACKERS: ReadonlySet<string> = new Set(['UNTAP', 'UPKEEP', 'DRAW', 'MAIN1', 'COMBAT_BEGIN']);

/**
 * It is the viewer's turn, combat has not reached attackers yet, and the viewer
 * controls a creature that could attack: untapped, not summoning sick (the
 * adapter already lets haste through), no Defender. Forge never offers an
 * attacker at a priority window — attacking is declared later, in its own
 * step — so the actionable set alone would call this "nothing to decide", and
 * End Turn there would skip combat.
 *
 * Approximation: an effect that stops a creature attacking without the
 * Defender keyword (a Pacifism, say) still counts it as able.
 */
export function attackersLeft(view: BoardView): boolean {
  const me = viewerOf(view);
  if (me === undefined || !me.isActive) return false;
  if (view.phase === null || !BEFORE_ATTACKERS.has(view.phase)) return false;
  return me.battlefield.some(
    (c) =>
      c.card.typeLine.includes('Creature') &&
      !c.tapped &&
      !c.summoningSick &&
      !(c.keywords ?? []).includes('Defender'),
  );
}

/**
 * This seat is declaring attackers or blockers — the two moments when a press on
 * one of its OWN battlefield cards is an answer to Forge rather than a tidy-up.
 *
 * This is the predicate that partitions the press with the arrange gesture,
 * and it is deliberately NOT `selectionOpen`: **Forge publishes no
 * selection during combat declaration.** `setSelectables` has exactly two
 * game-side call sites — `InputSelectTargets.java:68` and
 * `InputSelectEntitiesFromList.java:57` — and `InputAttack`
 * (`InputAttack.java:52`, `extends InputSyncronizedBase`) is neither: it
 * publishes `pushAttackerCandidates` → `setWeaklySelectable` and
 * `setHighlighted` and nothing more (`:99`, `:292-328`, `:356`). `InputBlock` is
 * the same (`InputBlock.java:73`). So `match.selectables` is null throughout
 * both, and a rule that only stood arranging down for an open selection would
 * leave the attacker and the blocker to the arrange gesture — see
 * `gestures/install.ts`'s `arrangeable`.
 */
export function declaringCombat(match: LiveMatch): boolean {
  return declaringAttackers(match) || declaringBlockers(match);
}

/**
 * The attackers `InputBlock` will take a click on, or null when nothing is
 * being blocked right now.
 *
 * ## Why this is Forge's condition and not a rule of ours
 *
 * `InputBlock.onCardSelected` accepts any card with `combat.isAttacking(card)`
 * and makes it the *current attacker* — the one the next blocker click is
 * assigned to (`InputBlock.java:112-115`). But `pushBlockerCandidates`
 * (`PlayerControllerHuman.java:1621-1647`) puts only the DEFENDER's own
 * creatures in `setWeaklySelectable`, so an attacker never reaches
 * `boardInteraction` through the offered set (`./combat-drag.jvm.test.ts`).
 *
 * So this transcribes `isAttacking`, which rides the state channel as the
 * card's own `Attacking` property (`adapter.ts`'s `buildBoardCard`), and gates it on the two
 * facts that say `InputBlock` is the input running:
 *
 *  - the phase is declare-blockers and this seat is not the attacker, and
 *  - Forge has HIGHLIGHTED something — `setCurrentAttacker` is the only thing
 *    that highlights in this phase (`InputBlock.java:190-197`), so a non-empty
 *    mark is that input's signature. At the defender's ordinary priority in the
 *    same step nothing is highlighted, and nothing here is offered.
 *
 * Hidden information is untouched: an attacking creature is on a battlefield
 * this seat was already sent, and `boardInteraction` still intersects with
 * `drawnCardIds`.
 */
export function blockTargets(match: LiveMatch, view: BoardView): ReadonlySet<number> | null {
  if (!blockInputLive(match)) return null;
  const attackers = new Set<number>();
  for (const p of view.players) {
    if (p.isViewer) continue;
    for (const c of p.battlefield) if (c.attacking) attackers.add(c.id);
  }
  return attackers;
}

/**
 * The one creature attacking while `InputBlock` runs, when there is exactly one — so a blocker has
 * nothing to choose and its click blocks it — or null.
 */
export function soleAttacker(match: LiveMatch): number | null {
  const view = match.view;
  const targets = view === null ? null : blockTargets(match, view);
  if (targets === null || targets.size !== 1) return null;
  const [only] = targets;
  return only ?? null;
}

/**
 * This seat's own creatures already assigned to block, offered while
 * `InputBlock` is running — or null when it is not.
 *
 * ## Why this is Forge's condition and not a rule of ours
 *
 * `InputBlock.onCardSelected` UNDOES a block when the click lands on a
 * creature `combat.isBlocking(card, currentAttacker)` — the current
 * attacker, not merely "blocking something" — and calls
 * `combat.removeBlockAssignment` (`InputBlock.java:132-146`,
 * "lblRemoveFromCombat"). But `pushBlockerCandidates`
 * (`PlayerControllerHuman.java:1621-1647`) names only LEGAL blocks for the
 * current attacker and drops a creature the moment it is already assigned to
 * one — the same shape as {@link declaredAttackers}' undo on an attacker.
 *
 * So this offers every creature the viewer's own that the wire already says
 * is blocking SOMETHING, read off `view.combat`'s planned map
 * (`board-view.ts`'s `CombatBand.plannedBlockers`, which rides
 * `AttackersWithPlannedBlockers` the whole time `InputBlock` runs). A
 * click Forge actually refuses (it is blocking a different attacker than the
 * current one) costs nothing: `selectCard` only ever offers the click, Forge
 * still decides what it means.
 *
 * Hidden information is untouched: the cards are on this seat's own
 * battlefield, and `boardInteraction` still intersects with `drawnCardIds`.
 */
export function declaredBlockers(match: LiveMatch, view: BoardView): ReadonlySet<number> | null {
  if (!blockInputLive(match)) return null;
  const me = viewerOf(view);
  if (me === undefined) return null;
  const mine = new Set(me.battlefield.map((c) => c.id));
  const out = new Set<number>();
  for (const band of view.combat ?? []) {
    for (const id of band.plannedBlockers ?? []) if (mine.has(id)) out.add(id);
  }
  return out;
}

/**
 * Forge's own word for button 2 of `InputAttack` once an attacker has been
 * declared (`InputAttack.updatePrompt` → `lblCallBack`, `en-US.properties`).
 * Before one is, the same button reads `lblAlphaStrike`. A button LABEL, not a
 * regex over prompt prose — the same practice as `payment.ts`'s `AUTO_PAY_LABEL`.
 */
export const CALL_BACK_LABEL = 'Call Back';

/**
 * The viewer's own already-declared attackers, offered while `InputAttack` is
 * running — or null when it is not.
 *
 * ## Why this exists
 *
 * `InputAttack.onCardSelected` UNDECLARES an attacker the seat clicks again
 * (`InputAttack.java:208-218`: `combat.isAttacking(card, currentDefender)` →
 * `undeclareAttacker`), but `pushAttackerCandidates` drops every declared attacker
 * from the actionable set (`PlayerControllerHuman.java:1613-1614`), so without this
 * such a click never reaches Forge. The same shape as
 * {@link blockTargets}: Forge accepts a click its own offer does not name, and the
 * condition it accepts it under is on the wire.
 *
 * ## Two facts say `InputAttack` is the input running
 *
 *  - the phase is declare-attackers and this seat is the active player
 *    ({@link declaringAttackers}); and
 *  - button 2 reads `Call Back` ({@link CALL_BACK_LABEL}) — Forge's own sign that
 *    at least one attacker is declared. The declare-attackers PRIORITY window that
 *    follows reads `End Turn`, and offering an attacker there would send a click to
 *    an input that has no such meaning.
 *
 * Hidden information is untouched: the cards are on this seat's own battlefield,
 * and `boardInteraction` still intersects with `drawnCardIds`.
 */
export function declaredAttackers(match: LiveMatch, view: BoardView): ReadonlySet<number> | null {
  if (!attackInputLive(match) || match.buttons?.label2 !== CALL_BACK_LABEL) return null;
  const me = viewerOf(view);
  if (me === undefined) return null;
  return new Set(me.battlefield.filter((c) => c.attacking).map((c) => c.id));
}

/**
 * The planeswalkers and battles this seat could attack, offered while
 * `InputAttack` is running — or null when it is not.
 *
 * Forge publishes no actionable set for them, yet a click on one is how its own
 * UI picks what the next attacker attacks: `InputAttack.onCardSelected` makes a
 * card in `combat.getDefenders()` the current defender (`InputAttack.java:230-235`)
 * and highlights it. Without the offer, a drag onto a planeswalker finds no
 * target and falls back to attacking the player.
 * Opponents' planeswalkers and every battle: a battle sits on its CASTER's
 * battlefield and is attacked by them, and Forge refuses a click on one this
 * seat protects (`:237-258` returns false), so the over-offer costs nothing.
 */
export function attackDefenders(match: LiveMatch, view: BoardView): ReadonlySet<number> | null {
  if (!attackInputLive(match)) return null;
  const me = viewerOf(view);
  return me === undefined ? new Set() : attackableCards(view, me.id);
}

/**
 * The cards a creature controlled by `attacking` could attack: every planeswalker of another player and
 * every battle (see `attackDefenders` for why a battle is offered wherever it sits).
 */
export function attackableCards(view: BoardView, attacking: number): Set<number> {
  const out = new Set<number>();
  for (const p of view.players) {
    for (const c of p.battlefield) {
      const type = c.card.typeLine;
      if (type.includes('Battle') || (p.id !== attacking && type.includes('Planeswalker'))) out.add(c.id);
    }
  }
  return out;
}

/**
 * How many defenders a creature controlled by `attacking` had to choose from: each player still in the
 * game but them, and each card `attackableCards` names. One means the attack could only go one way.
 */
export function defenderChoices(view: BoardView, attacking: number): number {
  const players = view.players.filter((p) => p.id !== attacking && !p.hasLost).length;
  return players + attackableCards(view, attacking).size;
}

/** What a drop of `attacker` on `target` sends while attacks are declared. */
export type AttackAssignment = 'assign' | 'already' | null;

/**
 * Whether dropping `attacker` on `target` assigns it to that defender — and so
 * whether the frames go out DEFENDER FIRST.
 *
 * `InputAttack` has no "attack that" click: a click on a defender sets
 * `currentDefender`, and the next click on a creature declares it against
 * whichever defender is current (`InputAttack.java:237-252`). `already` is the
 * drop that would TOGGLE: re-clicking an attacker already attacking the current
 * defender undeclares it (`:192-224`), so a drop on the defender it is already
 * attacking sends nothing. Read off Forge's own `CombatView`.
 */
export function attackAssignment(match: LiveMatch, attacker: number, target: { kind: 'card' | 'player'; id: number }): AttackAssignment {
  const view = match.view;
  if (view === null || !declaringAttackers(match)) return null;
  if (!onOwnBattlefield(view, attacker)) return null;
  const isDefender =
    target.kind === 'player'
      ? view.players.some((p) => p.id === target.id && !p.isViewer)
      : (attackDefenders(match, view)?.has(target.id) ?? false);
  if (!isDefender) return null;
  const band = (view.combat ?? []).find((b) => b.attackers.includes(attacker));
  if (band !== undefined && band.defender.kind === target.kind && band.defender.id === target.id) return 'already';
  return 'assign';
}

/** Forge has marked `target` (a card or a player) as its input's current one. */
export function isMarked(match: LiveMatch, target: { kind: 'card' | 'player'; id: number }): boolean {
  const set = target.kind === 'card' ? match.highlighted : match.highlightedPlayers;
  return set?.has(target.id) === true;
}

/**
 * Whether `attacker` is one this seat can drag a blocker onto while `InputBlock` runs, `blocker` is
 * its own, and Forge's pair rule lets it block that attacker (`canBlock`, `BoardFacts.java`'s
 * `canBlockJson`: protection, flying, "can't be blocked by …"). `InputBlock` refuses an illegal pair
 * without a word (`CombatUtil.canBlock(currentAttacker, card, combat)`), so an arrow that snapped
 * to one would draw a block that then vanished. An attacker the snapshot does not name yet is left to
 * Forge.
 */
export function isBlockAssignment(match: LiveMatch, blocker: number, attacker: number): boolean {
  const view = match.view;
  if (view === null) return false;
  const targets = blockTargets(match, view);
  if (targets === null || !targets.has(attacker)) return false;
  if (!ownBlocker(match, blocker)) return false;
  const legal = match.canBlock.get(attacker);
  return legal === undefined || legal.has(blocker);
}

/**
 * The menace attackers that have exactly one planned blocker right now — until a second joins it
 * or the one leaves. `gestures/install.ts`'s `blockArrows` draws that blocker's arrow brittle.
 * Both screens share the same `view.combat` (nothing secret about a declared block), so this
 * needs no `InputBlock` state of its own and reads the same on alice's screen and bob's.
 *
 * Forge already refuses Done Blocking the same way this would be wrong (`buttonOneRefusal`'s
 * `CombatUtil.validateBlocks`, read out as `refusal1`) — but that is one string for the WHOLE
 * declaration, built for a tooltip, not a card id. This reads the band's own planned blockers
 * against the attacker's live `menace` keyword instead of parsing that prose, so it names the
 * right attacker rather than guessing one out of it, and it keeps working for anything that GRANTS
 * menace (an aura, an anthem) the same as a card printed with it, because `keywords` is Forge's
 * current list either way (`card-words.ts`'s `hasKeyword`, not the printed-only one).
 *
 * Once Done Blocking actually applies, Forge's own refusal has already ruled out exactly this
 * shape (one blocker on a menace attacker) — so it only ever holds while the window is still
 * open, with no extra gate needed to turn it off.
 */
export function insufficientBlockers(view: BoardView): ReadonlySet<number> {
  const cards = view.players.flatMap((p) => p.battlefield);
  const out = new Set<number>();
  for (const band of view.combat ?? []) {
    if ((band.plannedBlockers ?? []).length !== 1) continue;
    const attacker = band.attackers[0];
    const card = attacker === undefined ? undefined : cards.find((c) => c.id === attacker);
    if (card !== undefined && hasKeyword(card.keywords, 'menace')) out.add(card.id);
  }
  return out;
}

/**
 * `card` is on this seat's own battlefield while `InputBlock` runs for it (a
 * current attacker is marked). Such a card blocks by being dragged or aimed onto
 * an attacker (`assignBlock`); its own click takes it out of whatever it blocks
 * (`removeBlock`), or, facing one attacker and blocking nothing, blocks that one
 * (`clickCard`).
 */
export function ownBlocker(match: LiveMatch, card: number): boolean {
  if (blockFocusOf(match) === null) return false;
  return onOwnBattlefield(match.view, card);
}

/** The attackers `blocker` is assigned to right now — the first attacker of each band whose planned blockers name it. */
export function attackersBlockedBy(match: LiveMatch, blocker: number): number[] {
  const out: number[] = [];
  for (const band of match.view?.combat ?? []) {
    const attacker = band.attackers[0];
    if (attacker !== undefined && (band.plannedBlockers ?? []).includes(blocker)) out.push(attacker);
  }
  return out;
}

/** What `attackIntents` can say about a card this seat pointed at. */
export type AttackIntent = 'sent' | 'declared' | 'refused';

/**
 * Remember that this seat pointed at a card as an attacker. Called from
 * `selectCard`, so a CLICK marks exactly as a box-draw does.
 */
export function noteAttackIntent(match: LiveMatch, cardId: number): void {
  if (!declaringAttackers(match)) return;
  // A click on a defender picks what to attack; only the seat's own cards attack.
  if (!onOwnBattlefield(match.view, cardId)) return;
  const turn = match.view!.turn;
  if (match.attackIntent === null || match.attackIntent.turn !== turn) match.attackIntent = { turn, ids: new Set() };
  match.attackIntent.ids.add(cardId);
}

/**
 * The intent marks to draw, keyed by card id — the place the disagreement
 * is kept visible rather than papered over.
 *
 * Three answers, and the third is the point:
 *
 *  - `declared` — Forge's own `Attacking` says so. Its truth, and it has caught
 *    up with the intent.
 *  - `sent` — the click is out and Forge has not answered yet (`spent` still
 *    holds the id; every input frame clears it).
 *  - `refused` — Forge answered and the card is still NOT attacking. That is a
 *    disagreement between what the player pointed at and what the engine did,
 *    and it is SHOWN. `pushAttackerCandidates` drops already-declared attackers
 *    (`PlayerControllerHuman.java:1613-1614`), so an id Forge re-offers after
 *    taking our click is an id it did not declare.
 *
 * **Nothing here is Forge's tapped state.** `BoardCard.tapped` stays the only
 * source for that, and an intent mark on an untapped card leaves it untapped.
 * Forge taps an attacker when the declaration lands; until then the mark says
 * "you pointed at this", which is a different claim.
 */
export function attackIntents(match: LiveMatch): ReadonlyMap<number, AttackIntent> {
  const out = new Map<number, AttackIntent>();
  const view = match.view;
  if (view === null || !declaringAttackers(match)) return out;
  const held = match.attackIntent;
  if (held === null || held.turn !== view.turn) return out;
  const me = viewerOf(view);
  if (me === undefined) return out;
  for (const card of me.battlefield) {
    if (!held.ids.has(card.id)) continue;
    out.set(card.id, card.attacking ? 'declared' : match.spent.cards.has(card.id) ? 'sent' : 'refused');
  }
  return out;
}

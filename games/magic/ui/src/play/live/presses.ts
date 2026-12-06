/* The board's presses that wait on Forge's word or aim before they send: a card's own click, combat's aim, a block
 * and its undo, and a mana colour given back. They press through `./match.ts`, which never imports this module. */

import { battlefieldEntry, viewerOf } from '../board-view.ts';
import { attackersBlockedBy, blockInputLive, combatCandidates, declaredAttackers, declaredBlockers, defenderChoices, isBlockAssignment, isMarked, ownBlocker, soleAttacker } from './combat.ts';
import { answerAsk, boardInteraction, selectCard, subscribe } from './match.ts';
import type { LiveAsk, LiveMatch } from './match-types.ts';

/**
 * A click on a board card's own face. `selectCard`, except on the seat's own
 * creature while it blocks: against one attacker, a creature blocking nothing
 * blocks it (`assignBlock`); otherwise a block is aimed (a drag, or a click and a
 * click on the attacker), and this click takes the creature out of any block it
 * is in (`removeBlock`).
 */
export function clickCard(match: LiveMatch, cardId: number): void {
  if (!ownBlocker(match, cardId)) {
    selectCard(match, cardId);
    return;
  }
  const only = soleAttacker(match);
  if (only !== null && attackersBlockedBy(match, cardId).length === 0) {
    if (isBlockAssignment(match, cardId, only)) assignBlock(match, cardId, only);
  } else removeBlock(match, cardId);
}

/**
 * `card` is a creature of this seat's that `InputAttack` or `InputBlock` would take a click on
 * right now — a candidate ({@link combatCandidates}), or one already declared that a click calls
 * back or unblocks — and the click would have more than one place to send it. A click on it AIMS
 * rather than sends (`gestures/install.ts`'s `aim`).
 *
 * With one place, the card's own click is the whole act, as Forge takes it: `InputAttack` declares
 * against its current defender, which is the only one (`defenderChoices`), and `InputBlock` blocks
 * its current attacker, which it set to the only attacker itself (`InputBlock`'s constructor). A second
 * click takes either back.
 */
export function combatAimer(match: LiveMatch, card: number): boolean {
  const view = match.view;
  if (view === null || !boardInteraction(match).selectable.has(card)) return false;
  if (!combatCandidates(match).has(card) && declaredAttackers(match, view)?.has(card) !== true && declaredBlockers(match, view)?.has(card) !== true) return false;
  if (blockInputLive(match)) return soleAttacker(match) === null;
  const me = viewerOf(view);
  return me !== undefined && defenderChoices(view, me.id) > 1;
}

/**
 * Run `then` once Forge has marked `target` — the proof it APPLIED the click that
 * made it current — and not before.
 *
 * Two clicks sent back to back can be applied in either order: Forge's server
 * runs every incoming client message on a thread of its own
 * (`GameProtocolHandler.channelRead` → `FThreads.invokeInBackgroundThread`, a
 * `new Thread` per message). A planeswalker drag is defender-then-attacker and a
 * block is attacker-then-blocker; when the second thread wins, the attack goes to
 * the player or the block to the wrong attacker (one drag in five against real
 * Forge). Forge marks the new current defender or attacker
 * (`InputAttack.setCurrentDefender`, `InputBlock.getSelection`), so the
 * second click waits for that mark. If the mark never comes, Forge refused the
 * first click, and the second is not sent: sending it would act on whatever was
 * current before.
 */
export function afterMarked(match: LiveMatch, target: { kind: 'card' | 'player'; id: number }, then: () => void): void {
  afterState(match, () => isMarked(match, target), then);
}

/** How long a second click waits for Forge to show it applied the first (`afterMarked`, `removeBlock`). */
export const MARK_WAIT_MS = 2000;

/** Run `then` once `ready()` holds — at once if it already does — and never if it has not within `MARK_WAIT_MS`. */
function afterState(match: LiveMatch, ready: () => boolean, then: () => void): void {
  if (ready()) { then(); return; }
  let done = false;
  const finish = (go: boolean): void => {
    if (done) return;
    done = true;
    unsubscribe();
    clearTimeout(timer);
    if (go) then();
  };
  const unsubscribe = subscribe(match, () => { if (ready()) finish(true); });
  const timer = setTimeout(() => finish(false), MARK_WAIT_MS);
}

/**
 * Give up a mana ability's colour question ({@link undoableManaSource}): Forge's one pick goes out as
 * the first colour, then the source is clicked once Forge offers it tapped with nothing asking, and
 * Forge's undo untaps it and takes that mana back.
 */
export function undoManaChoice(match: LiveMatch, ask: Extract<LiveAsk, { method: 'getChoices' }>, source: number): void {
  const first = ask.choices[0];
  // The window the source was tapped in is still drawn (the held offer), source and all: a click on it
  // would name the input Forge leaves once the colour is in, and be refused as stale. Its next one counts.
  const tappedIn = match.inputId;
  if (first === undefined || !answerAsk(match, ask.callId, 'getChoices', [first.key])) return;
  const tapped = (): boolean => {
    const entry = battlefieldEntry(match.view, source);
    return entry?.player.isViewer === true && entry.card.tapped;
  };
  afterState(
    match,
    () => match.asks.length === 0 && (tappedIn === null || match.inputId !== tappedIn) && tapped() && boardInteraction(match).selectable.has(source),
    () => selectCard(match, source),
  );
}

/**
 * One `InputBlock` click on `blocker` against `attacker`: the attacker first,
 * unless Forge has already marked it current, then the blocker once it has.
 *
 * `InputBlock` takes the attacker first — a click on an attacking card sets
 * `currentAttacker`, and the click AFTER it is applied to that attacker
 * (`InputBlock.onCardSelected`): it adds the blocker, or removes it when it
 * already blocks that attacker. Its constructor auto-selects the first
 * blockable attacker and marks it (`InputBlock.getSelection`), so when that
 * is the one meant the blocker's click is all it takes. The blocker's click
 * waits for the mark: Forge may apply two quick clicks in either order
 * (`afterMarked`).
 */
function clickBlock(match: LiveMatch, attacker: number, blocker: number, then?: () => void): void {
  const target = { kind: 'card' as const, id: attacker };
  const blockerClick = (): void => {
    if (selectCard(match, blocker)) then?.();
  };
  if (isMarked(match, target)) { blockerClick(); return; }
  if (!selectCard(match, attacker)) return;
  afterMarked(match, target, blockerClick);
}

/**
 * Take `blocker` out of every block it is in, then run `then`: Forge's own
 * undo (`InputBlock.onCardSelected`, the blocker clicked with the attacker it
 * blocks current), one attacker at a time. Each next step waits until Forge's
 * combat no longer names the pair AND Forge offers the blocker again
 * (`PlayerControllerHuman.getBlockerCandidates` after the undo), so a following click on it is
 * not refused as stale.
 */
export function removeBlock(match: LiveMatch, blocker: number, then: () => void = () => {}): void {
  const [attacker] = attackersBlockedBy(match, blocker);
  if (attacker === undefined) { then(); return; }
  clickBlock(match, attacker, blocker, () =>
    afterState(
      match,
      () => !attackersBlockedBy(match, blocker).includes(attacker) && boardInteraction(match).selectable.has(blocker),
      () => removeBlock(match, blocker, then),
    ),
  );
}

/**
 * Block `attacker` with `blocker` — the drag. A creature already blocking
 * something else is MOVED: Forge refuses a second block for a creature that
 * cannot block more (`CombatUtil.canBlock` → `canBlockMoreCreatures`), so it
 * is taken off first (`removeBlock`). One that can block another attacker is
 * still offered by Forge as a candidate
 * (`PlayerControllerHuman.getBlockerCandidates`) and keeps its first block. A drop on
 * the attacker it already blocks changes nothing.
 */
export function assignBlock(match: LiveMatch, blocker: number, attacker: number): void {
  const current = attackersBlockedBy(match, blocker);
  if (current.includes(attacker)) return;
  if (current.length === 0 || match.weaklySelectable?.has(blocker) === true) {
    clickBlock(match, attacker, blocker);
    return;
  }
  removeBlock(match, blocker, () => clickBlock(match, attacker, blocker));
}

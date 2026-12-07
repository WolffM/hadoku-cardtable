/* A mana payment, read off Forge's own words: whether one is open, what the floating pool and life may pay of it, and
 * which mana source a colour question can still give back. Readers only: the presses that pay go out through `./match.ts`. */

import { LIFE_PAYMENT, LIFE_PER_CLICK } from '@hadoku/shared';
import { battlefieldEntry, viewerOf, type PoolColor } from '../board-view.ts';
import type { LiveAsk, LiveMatch } from './match-types.ts';

/**
 * `InputPayMana`'s label for button 1 (`lblAuto`). The server's `auto.ts` keys
 * `autoPayReason` on the same string. It is a BUTTON LABEL, not a regex over
 * prompt prose.
 */
export const AUTO_PAY_LABEL = 'Auto';

/**
 * Forge is parked on a MANA PAYMENT — so a press on one of this seat's own
 * battlefield cards is "tap this to pay", not "tidy the battlefield".
 *
 * `e2e/play.spec.ts`'s live game pays for a spell it just cast by dragging a land
 * that is ALREADY on the battlefield, and `e2e/table-fit.spec.ts` drags an
 * equally-offered land between rows to ARRANGE it. Both cards are in Forge's
 * actionable set, so "is it offered" cannot separate them. What separates them is
 * which input Forge is parked on — the same axis `declaringCombat` uses.
 *
 * ## Four facts, and why each one is here
 *
 *  - **`promptCard !== null`** is the load-bearing one, and it is the FRESH one.
 *    `InputPayMana.updateMessage` announces itself with the ability being paid
 *    for — `showMessage(getMessage(), saPaidFor.getView())`, `InputPayMana.java:410`
 *    — while `InputPassPriority` passes no card at all. Measured against the jar,
 *    Forge's button bar is emitted BEFORE the prompt and therefore LAGS it
 *    (`InputConfirm.java:107-121`), so a lingering `Auto` bar can outlive its
 *    input; the prompt cannot, because the next input overwrites `promptCard`
 *    with its own value in the same frame that carries its message. **This is the
 *    guard against the stale bar**, and its test says so.
 *  - **`buttons.label1 === AUTO_PAY_LABEL`** identifies the input. Both of
 *    `InputPayMana`'s bars carry it — `:391` at the start and `:405` once a
 *    payment exists — and no other input puts it in label 1
 *    (`InputLondonMulligan.java:65` puts `lblAuto` in label TWO).
 *  - **`selectables === null`.** `InputPayMana` is not one of `setSelectables`'
 *    two call sites, so a payment never opens a selection. This is what excludes
 *    the other inputs that announce themselves WITH a card —
 *    `InputSelectTargets.java:129`, `InputSelectManyBase.java:92-94` — and
 *    `InputSelectManyBase` matters because its `updateButtons`
 *    (`InputSelectManyBase.java:98`) is the enablement-only overload and leaves
 *    whatever labels were there before.
 *  - **an input is live and nothing is queued in front of it**, the same gate
 *    `boardInteraction` uses, so this can never contradict what is clickable.
 *
 * `enable1` is deliberately NOT required. It means *"auto-pay is possible"*
 * (`:405` fires only when `autoPayManaSources != null`), not *"the payment input
 * is running"* — and a cost that CANNOT be auto-paid is exactly the case where
 * the player must tap sources by hand, which is the gesture this predicate
 * exists to allow. Freshness is carried by `promptCard`, not by enablement.
 */
export function payingMana(match: LiveMatch): boolean {
  if (!match.inputLive || match.asks.length > 0) return false;
  if (match.selectables !== null) return false;
  if (match.promptCard === null) return false;
  return match.buttons !== null && match.buttons.label1 === AUTO_PAY_LABEL;
}

/**
 * Life one press of `match.ts`'s `payWithLife` pays: what Forge names for a life-paid mana ability, else
 * its fixed 2 per Phyrexian shard (`InputPayManaOfCostPayment.onPlayerSelected`, `phyLifeToLose += 2`).
 */
export function lifePerPress(match: LiveMatch): number {
  const named = LIFE_PER_CLICK.exec(match.prompt ?? '')?.[1];
  return named === undefined ? 2 : Number(named);
}

/** A payment is open that the viewer may pay with life. */
export function lifePayable(match: LiveMatch): boolean {
  return payingMana(match) && LIFE_PAYMENT.test(match.prompt ?? '');
}

/**
 * The colours of the viewer's floating pool a press pays the open payment with, while a payment is
 * open, else empty: mana already floating pays by a press on its symbol, not only through Auto.
 */
export function poolPays(match: LiveMatch): readonly PoolColor[] {
  return payingMana(match) ? (match.promptPoolPays ?? []) : [];
}

/**
 * The pool pays the open payment more than one way, so it is highlighted: the player picks which
 * of its mana to spend by pressing its symbols.
 */
export function poolChoice(match: LiveMatch): boolean {
  return match.promptPoolChoice && poolPays(match).length > 0;
}

/** The viewer's player while a press of `match.ts`'s `payWithLife` would be taken, else null. */
export function lifePayer(match: LiveMatch): number | null {
  if (!lifePayable(match)) return null;
  const me = viewerOf(match.view);
  return me === undefined || match.spent.players.has(me.id) ? null : me.id;
}

/**
 * Forge's own words for the colour a mana ability asks once its cost is paid (`lblSelectManaProduce`:
 * `ManaEffect.java`'s `chooseColor` → `PlayerControllerHuman.chooseColorCommon`). A label matched
 * whole, the way {@link AUTO_PAY_LABEL} is, never prose.
 */
const MANA_CHOICE_TITLE = 'Select Mana to Produce';

/**
 * The seat's own permanent whose mana ability asks `ask`'s colour, when giving the question up can
 * untap it — or null.
 *
 * Giving up the colour question is how a seat takes back a mana source it tapped by mistake.
 * Forge has tapped the source before it asks and takes no cancel; but while the mana floats a click
 * on the source untaps it and takes the mana back (`InputPassPriority.onCardSelected` → `tryUndo`).
 * So only at priority: under a payment (Forge's `Auto` bar) the mana pays the cost the moment it is
 * made, and nothing floats to take back.
 */
export function undoableManaSource(match: LiveMatch, ask: LiveAsk): number | null {
  if (ask.method !== 'getChoices' || ask.message !== MANA_CHOICE_TITLE || ask.colors === undefined) return null;
  if (match.buttons?.label1 === AUTO_PAY_LABEL) return null;
  // A mana ability never uses the stack, so the bridge names no source for its question; the
  // seat's own click that began this act at priority does ({@link LiveMatch.actCard}).
  const card = ask.source?.card.id ?? match.actCard;
  if (card === null) return null;
  const entry = battlefieldEntry(match.view, card);
  return entry?.player.isViewer === true && entry.card.tapped ? card : null;
}

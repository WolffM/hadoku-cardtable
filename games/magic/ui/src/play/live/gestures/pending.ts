/*
 * What a gesture draws before Forge has answered it. Forge takes one `selectCard` at a time and answers
 * each over the bridge (about 150 ms apiece), so a gesture that sends several — a box over lands, "All"
 * or a box aimed at a defender — would otherwise draw its cards turning one after another for as long as
 * Forge takes over the lot. Each card it sent is marked at once instead, and the board draws the mark the
 * same as the state it asks for. The mark is the DRAWN state only, never Forge's: nothing that reads
 * `data-tapped` or `data-attacking` as what Forge decided is fooled by it.
 *
 * A mark goes as React draws Forge's own attribute for that card (a mutation's callback runs before the
 * frame is drawn, so the card is never drawn in its old state between the two), or when the gesture gives up
 * on it.
 */
import { cardBox } from '../board-dom.ts';
import { HOLD_MAX_MS } from '../timed-hold.ts';

/**
 * The lands a box taps are all drawn tapped at once (`./tap-sweep.ts` sends them): `card.css`'s tapped
 * selector draws `data-tapped-pending` as tapped and `data-untapped-pending` as upright, whatever
 * `data-tapped` says.
 */
export const TAPPED_PENDING_ATTR = 'data-tapped-pending';
export const UNTAPPED_PENDING_ATTR = 'data-untapped-pending';

/**
 * The attackers a gesture declared are all drawn attacking at once: every sheet rule that draws
 * `data-attacking` (the turn, the outline, a flyer's ring) draws `data-attacking-pending` the same.
 */
export const ATTACKING_PENDING_ATTR = 'data-attacking-pending';

/** A kind of mark: its attributes, and the attribute of Forge's that takes over from it. */
interface Kind {
  readonly marks: readonly string[];
  readonly real: string;
}
const TAP: Kind = { marks: [TAPPED_PENDING_ATTR, UNTAPPED_PENDING_ATTR], real: 'data-tapped' };
const ATTACK: Kind = { marks: [ATTACKING_PENDING_ATTR], real: 'data-attacking' };

/** A mark that waits for React to draw Forge's own attribute: what drops it then. */
const waiting = new WeakMap<Element, Map<Kind, MutationObserver>>();

function unmark(el: Element, kind: Kind): void {
  waiting.get(el)?.get(kind)?.disconnect();
  waiting.get(el)?.delete(kind);
  for (const name of kind.marks) el.removeAttribute(name);
}

/** Drop `el`'s `kind` mark once its `real` attribute is `present`: now, or as React draws it. `then` runs once it has gone. */
function unmarkWhenDrawn(el: Element, kind: Kind, present: boolean, then?: () => void): void {
  const drawn = (): boolean => el.hasAttribute(kind.real) === present;
  waiting.get(el)?.get(kind)?.disconnect();
  if (drawn()) {
    unmark(el, kind);
    then?.();
    return;
  }
  const observer = new MutationObserver(() => {
    if (!drawn()) return;
    unmark(el, kind);
    then?.();
  });
  observer.observe(el, { attributes: true, attributeFilter: [kind.real] });
  let kinds = waiting.get(el);
  if (kinds === undefined) waiting.set(el, (kinds = new Map()));
  kinds.set(kind, observer);
}

/** Mark every id's own board element pending-tapped (or pending-untapped), all at once — the box's release, before Forge confirms any of them. */
export function markTapPending(root: ParentNode, ids: readonly number[], tap: boolean): void {
  for (const id of ids) {
    const el = cardBox(root, id);
    if (el === null) continue;
    unmark(el, TAP);
    el.setAttribute(tap ? TAPPED_PENDING_ATTR : UNTAPPED_PENDING_ATTR, '');
  }
}

/** Drop the pending mark off one id: the sweep gave up on it. */
export function clearTapPending(root: ParentNode, id: number): void {
  const el = cardBox(root, id);
  if (el !== null) unmark(el, TAP);
}

/** Drop the pending mark off a land Forge has confirmed `tapped`, once its own `data-tapped` draws it. */
export function clearTapPendingWhenDrawn(root: ParentNode, id: number, tapped: boolean): void {
  const el = cardBox(root, id);
  if (el !== null) unmarkWhenDrawn(el, TAP, tapped);
}

/** The attackers still drawn pending on one page, and the lapse that gives up on them. */
interface Declaring {
  readonly marked: Set<Element>;
  lapse: ReturnType<typeof setTimeout> | null;
}
const declaring = new WeakMap<Document, Declaring>();

/**
 * Forge has gone quiet on the attackers still marked: none confirmed for this long, and they go. Each
 * confirmation starts it again, so a board of thirty that Forge takes four seconds over is drawn whole.
 */
const ATTACK_LAPSE_MS = HOLD_MAX_MS;

function restartLapse(doc: Document, d: Declaring): void {
  if (d.lapse !== null) clearTimeout(d.lapse);
  d.lapse = d.marked.size === 0 ? null : setTimeout(() => clearAttackPending(doc), ATTACK_LAPSE_MS);
}

/**
 * Every attacker in `ids` is drawn attacking now, before Forge has declared any of them. Each mark goes as
 * React draws that creature's `data-attacking`; any Forge never declares goes when declaring ends
 * (`clearAttackPending`) or Forge has confirmed none for `ATTACK_LAPSE_MS`.
 */
export function markAttackPending(root: ParentNode, ids: readonly number[]): void {
  for (const id of ids) {
    const el = cardBox(root, id);
    if (el === null || el.hasAttribute(ATTACK.real)) continue;
    const doc = el.ownerDocument;
    let d = declaring.get(doc);
    if (d === undefined) declaring.set(doc, (d = { marked: new Set(), lapse: null }));
    const mine = d;
    el.setAttribute(ATTACKING_PENDING_ATTR, '');
    mine.marked.add(el);
    unmarkWhenDrawn(el, ATTACK, true, () => {
      mine.marked.delete(el);
      restartLapse(doc, mine);
    });
    restartLapse(doc, mine);
  }
}

/** Declaring is over (or Forge went quiet): every attacker still marked is drawn as Forge has it again. */
export function clearAttackPending(doc: Document): void {
  const d = declaring.get(doc);
  if (d === undefined) return;
  for (const el of d.marked) unmark(el, ATTACK);
  d.marked.clear();
  restartLapse(doc, d);
}

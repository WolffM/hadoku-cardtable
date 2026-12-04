/*
 * (2026-10-26, the operator: "you can ship it" — preview
 * `~/.cache/cardtable-manager/af409-preview/src/`, `notes.md`): the seat's own
 * character says what it got wrong. A CLASSIFIER, never a card list — the four
 * shapes below are the only ones Forge's own state already answers FOR
 * CERTAIN. Every other refusal says nothing: the existing card shake
 * (`./match.ts`'s `refused`, driven by Forge's own `flashIncorrectAction`)
 * still marks it, alone — "a guess is worse than silence" (`notes.md`).
 *
 * Two call sites, by the signal `match.ts` reads it off:
 *
 *  - {@link mistakeOfClick} — a board click `boardInteraction` turned away
 *    before it ever reached Forge (`match.ts`'s `refusal()`, called from
 *    `reportRefusedClick`): the second land, a press with no priority, an
 *    attack aim at a creature the board already marks summoning sick (haste
 *    included — `BoardCard.summoningSick` is already haste-aware).
 *  - "mana" — the server's own `maybeCancelUnpayable`
 *    (`games/magic/server/src/play/match.ts`) pressing Cancel for a cost it can see
 *    nothing pays. It withholds that payment window, so this seat never sees
 *    the payment; the server says why on the `flashIncorrectAction` it sends
 *    instead (`cause: 'unpayable'`), and `match.ts` reads that. Forge's own
 *    two sources of the frame (`InputPassPriority.java:350`, a click with
 *    nothing left to offer, and `InputAttack.java:173`, an illegal attack
 *    target) carry no cause and say nothing.
 *  - a combat refusal — an attack or block declaration Forge's rules refuse
 *    (2026-12-04, the operator, with Forge's #12053). The bridge reads which
 *    rule off Forge's own `AttackConstraints` / `validateBlocks`
 *    (`games/magic/server/src/play/bridge/CombatRefusal.java`), never off its
 *    text, and sends it twice: as `refusalCause1` beside `refusal1` on the bar,
 *    which a press on the refused OK says (`match.ts`'s `pressButton`), and as
 *    the `cause` of the `flashIncorrectAction` it sends in place of Forge's own
 *    refusal dialog or message. `attack` and `block` are the classes nothing
 *    finer names.
 *
 * `not-offered` on a plain spell (not a land, not a sick creature) is a
 * "mana" mistake only when the bridge names the card `unaffordable` for this
 * window: nothing on it can be taken and one of its playable spells fails only
 * Forge's affordability test. Forge's own actionable set also drops a card for
 * timing (sorcery speed on the opponent's turn), for `CantBeCast` (sent
 * separately as `castForbidden`), or for having no legal target, and none of
 * those is mana: a card the bridge does not name still says nothing.
 */

import type { CombatRefusal } from '@hadoku/forge-wire';
import { battlefieldEntry, type BoardView } from '../board-view.ts';

export type MistakeKey = 'land' | 'priority' | 'sick' | 'mana' | CombatRefusal;

/** How long a line stays up, then how long its exit takes (the preview's own timing): the bubble's fade and `match.ts`'s clear of `match.mistake` both read them, and `mistake.css`'s `mistake-out` is the exit's length. */
export const MISTAKE_SAY_MS = 3200;
export const MISTAKE_EXIT_MS = 260;

/** The operator's own words (2026-10-26) — "sick" replaces the preview's with the operator's wording; the combat lines are the operator's of 2026-12-04. */
export const MISTAKE_LINES: Readonly<Record<MistakeKey, string>> = {
  land: 'I already played a land this turn.',
  priority: 'I have to wait for priority.',
  sick: 'Give that creature a turn to get ready.',
  mana: "I don't have enough mana for that.",
  'must-attack': 'That creature has to attack.',
  'attack-not-alone': "That one can't attack alone.",
  'attack-only-alone': 'That one has to attack alone.',
  attack: "That attack isn't allowed.",
  'must-block': 'That creature has to block.',
  'block-not-alone': "That one can't block alone.",
  'block-too-few': 'That attacker needs more blockers.',
  'block-too-many': "That attacker can't take that many blockers.",
  block: "That block isn't allowed.",
};

const LAND = /\bLand\b/;
const CREATURE = /\bCreature\b/;

/**
 * A board click `match.ts`'s `refusal()` turned away. `reason` is `refusal()`'s own return value —
 * this function reads it, never recomputes it, so the two stay one rule. Null for everything this
 * classifier cannot say for certain.
 *
 * **Every shape below is about this seat trying to ACT with its own card**, in its own hand or on
 * its own battlefield. A click on anything else (a graveyard or exile card, either seat's; the
 * opponent's battlefield) was never an attempt to act, whatever `reason` reads as: Board.tsx sends
 * every unselectable card's click here, including a plain click to look at an opponent's permanent
 * while this seat waits, which reads `nothing-offered` and is no mistake of this seat's. `card` is
 * looked up once, first, so neither check below can fire for it.
 */
export function mistakeOfClick(view: BoardView | null, reason: string, cardId: number, unaffordable: ReadonlySet<number> | null = null): MistakeKey | null {
  if (view === null) return null;
  const me = view.players.find((p) => p.isViewer);
  if (me === undefined) return null;
  const field = battlefieldEntry(view, cardId);
  const card = (me.hand ?? []).find((c) => c.id === cardId) ?? (field?.player === me ? field.card : undefined);
  if (card === undefined) return null;
  // `InputPassPriority` and the gap between one input ending and the next starting read
  // `nothing-offered`/`no-input`/`offer-of-another-input` — either way, a press with no priority on
  // this seat's own card is this seat's own mistake.
  if ((reason === 'no-input' || reason === 'nothing-offered' || reason === 'offer-of-another-input') && !me.hasPriority) return 'priority';
  if (reason !== 'not-offered') return null;
  if (
    LAND.test(card.card.typeLine) &&
    me.numLandThisTurn !== undefined &&
    me.maxLandPlay !== undefined &&
    me.numLandThisTurn >= me.maxLandPlay
  ) {
    return 'land';
  }
  if (CREATURE.test(card.card.typeLine) && card.summoningSick) return 'sick';
  // On the other seat's turn Forge keeps this seat on a live "Waiting for …" input with its own
  // offered set, so a press there reads `not-offered`, not `no-input` (claw run 41170793426).
  if (!me.isActive && !me.hasPriority) return 'priority';
  // The bridge's own reading, for this window: the card's cost is what holds it back (`unaffordable`).
  if (unaffordable?.has(cardId) === true) return 'mana';
  return null;
}

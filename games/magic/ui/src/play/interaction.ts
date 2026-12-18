/*
 * What Forge lets the viewer click, and where a click goes: the contract `LiveBoard` hands `Board`.
 *
 * A card whose id is in `selectable` (Forge's last `setSelectables`) is a real `<button>`, focusable,
 * Enter and Space work, and calls `onSelectCard`; any other card is inert markup with no handler at
 * all, so there is nothing to call. Players are the same, from `selectablePlayers`: a selectable
 * seat's name and its face are both buttons, and an unselectable one is neither. The board never
 * decides what may be selected: we implement no rules. With no interaction every card is inert.
 */
import type { BoardCard, PoolColor } from './board-view.ts';

/** One held card's tags (`BoardInteraction.held`): its changed cost as cost tokens (the shape a permanent's changed ability cost has), and the keywords it is given (a flash, a storm once cast), each with its tooltip. */
export interface HeldTags {
  readonly cost?: NonNullable<BoardCard['abilityCosts']>[number];
  readonly grants?: readonly { readonly word: string; readonly tip: string }[];
}

/** What Forge currently lets the viewer click, and where a click goes. */
export interface BoardInteraction {
  /** Card ids Forge currently says are selectable (from setSelectables). */
  selectable: ReadonlySet<number>;
  /** Player ids Forge currently says are selectable. */
  selectablePlayers: ReadonlySet<number>;
  /**
   * Forge has an OPEN SELECTION: a question on the table that a click is an
   * ANSWER to.
   *
   * This is not the same claim as `selectable`, and the difference is the whole
   * reason the field exists. `selectable` carries two states Forge keeps apart
   * and the wire used to flatten here:
   *
   *   - **an offer** — `setSelectables(cards, min, max)`, published by exactly
   *     two inputs in all of Forge, both of them selection inputs
   *     (`InputSelectEntitiesFromList.java:57`, `InputSelectTargets.java:68`).
   *     *"I am asking, and a click on one of these is the answer."*
   *   - **actionable** — `setWeaklySelectable`, published at priority, during a
   *     mana payment, and while declaring attackers or blockers
   *     (`PlayerControllerHuman.pushActionableCards`). *"You COULD do something
   *     with this."* On your own turn that is most of your own permanents.
   *
   * The board must not reason about Forge's inputs, so it is told which of the
   * two is live rather than inferring it from set membership. **Absent means no
   * selection is open** — the safe default, and the state every fixture and
   * `live/parity.test.ts` render in.
   *
   * What it is FOR: a card Forge is asking about is Forge's, so the arrangement
   * stands down on it (`CardOnBoard`). Merely actionable is not asking, and
   * gating the arrangement on that killed free placement for most of a game —
   * which is what `e2e/table-fit.spec.ts` red on, correctly.
   */
  selectionOpen?: boolean;
  /**
   * This seat is declaring attackers, so its own CREATURES belong to the
   * interaction lane's attack gesture and the arrangement stands down on them.
   *
   * This exists because `selectionOpen` does NOT cover it and cannot be made to.
   * Forge publishes an open selection from exactly two inputs, both of them
   * selection inputs; `InputAttack` publishes none — it calls `updateButtons`
   * and, on stop, `clearActionableCards` (`InputAttack.java:87-101`), so its
   * creatures arrive as Forge's ACTIONABLE set with no selection open. Without
   * this field they would be `data-arrange-card`, and the interaction lane's
   * pointer layer stands down on every one of those — so arranging would
   * shadow attacking for the whole step.
   *
   * Only the viewer's own creatures stand down (by the card's own type line, not
   * by which lane the player has dragged it into): lands and everything else
   * stay arrangeable, because no gesture of the other lane starts on them here.
   *
   * **Absent means not declaring attackers** — the safe default, and the state
   * every fixture renders in. The fact itself is structured state, not prose:
   * phase `COMBAT_DECLARE_ATTACKERS` and this seat is the active player.
   */
  declaringAttackers?: boolean;
  /**
   * A QUESTION is on screen — one of Forge's fifteen asks, or the mana-payment
   * window. Items 7 and 13: *"the stack should allow to be bigger unless there is
   * a decision waiting"*.
   *
   * It is not `selectionOpen`, and the difference is why this field exists.
   * `selectionOpen` is about the CARDS Forge offered; this is about a PANEL
   * standing in front of the board, in the column the stack takes the top of
   * (`--live-col-x`, `live/live.css`). The stack is roomy when nothing is in
   * front of it and compact when something is, because the alternative is a
   * bigger stack overlapping the question that displaced it.
   *
   * **Absent means no question** — the safe default, the state every fixture and
   * `live/parity.test.ts` render in, and the one that gives the stack its room.
   * `LiveBoard` is the one place both facts are readable off the same handle, so
   * it is where this is filled in, exactly as `declaringAttackers` is.
   */
  questionOpen?: boolean;
  /**
   * Item 16 — *"things like morbid should be visible when they are active…
   * the orange glow from Hearthstone."* The one half of that request the wire
   * actually supports: Forge's ACTIONABLE set (`setWeaklySelectable`), and
   * ONLY while no real selection is open — `LiveBoard.tsx` clears this the
   * moment `selectionOpen` is true, so it never claims the same cards
   * `selectable` already rings when Forge is asking a specific question.
   * *"You could do something with this"* is a different, weaker claim than
   * *"answer with one of these"*, and `card-badges.css` draws the two as different
   * channels (a ring, and a blur) so a card carrying both is read as both.
   *
   * **Absent means no glow anywhere** — the safe default, and the state every
   * fixture and `live/parity.test.ts` render in.
   */
  actionable?: ReadonlySet<number>;
  /**
   * The card Forge just turned away (`LiveMatch.refused`): drawn with a brief
   * refusal mark, `seq` restarting it for a second refusal of the same card.
   * **Absent means nothing refused.**
   */
  refused?: { card: number; seq: number };
  /**
   * The held cards an effect forbids this seat to cast (Reflector Mage's,
   * Silence's — the bridge's `castForbidden`), each with the words its tooltip
   * says. Not mana, not timing: only a `CantBeCast` static puts a card here.
   * **Absent means none.**
   */
  castForbidden?: ReadonlyMap<number, string>;
  /**
   * What continuous effects change about this seat's held cards (the bridge's
   * `heldChanges`): a cost Forge would charge differently now, and the keywords
   * an effect gives (a flash, a storm once cast), each with the words its tooltip says. Drawn as tags on the
   * hand card, beside any keyword an effect gave it. **Absent means none.**
   */
  held?: ReadonlyMap<number, HeldTags>;
  /**
   * Item 17.2 — *"when playing a card, it should get put in the 'decision
   * area' and the arrow should draw from there."* The id of the hand card
   * this seat clicked to cast, while Forge is asking for its target
   * (`LiveMatch.lastSelectedCard`, scoped to a real open selection and to the
   * viewer's own hand — an activated ability from a permanent already on the
   * battlefield stays put, because it was never "played").
   *
   * `Board` draws that ONE card in `.staging` instead of its hand slot — never
   * both, so `data-card-id` stays unique across the board — and
   * `gestures/install.ts`'s `clickOrigin` finds it there without either file
   * knowing the other exists: it already walks the whole canvas for
   * `[data-board-card="<id>"]`.
   *
   * **Absent means nothing is staged** — the safe default, and the state every
   * fixture renders in.
   */
  stagedCardId?: number;
  /**
   * The operator, on the mulligan bottom-pick: *"hard to tell when i have a
   * card selected because the background for all cards is green."* Forge's
   * own `setHighlighted` — the ids THIS seat has already chosen inside an
   * open, multi-pick selection (a mulligan's bottom seven, a discard, a
   * sacrifice) — kept apart from `selectable` so a card already picked can be
   * drawn as PICKED rather than merely offered. `selectable` still includes
   * every id in here too (`live/match.ts`'s own fold), because Forge's input
   * answers a second click on a picked card the same way it answers the
   * first one; this field only adds the drawing `selectable` alone cannot
   * carry.
   *
   * **Absent means nothing is picked** — the safe default, and the state
   * every fixture and `live/parity.test.ts` render in.
   */
  highlighted?: ReadonlySet<number>;
  /**
   * While this seat blocks: the attacker the next blocker click goes to (`live/combat.ts`'s
   * `blockFocusOf`) — drawn as the block focus, never as picked. Absent outside the block step.
   */
  blockFocus?: number;
  /**
   * The combat damage the viewer's open damage window assigns, by card id
   * (`live/match.ts`'s `damagePreviewOf`): each card shows the number it is
   * about to take, in the floating combat numbers' own look (`numbers.css`),
   * held still for as long as the window is open. Absent with no window open.
   */
  damagePreview?: ReadonlyMap<number, number>;
  /**
   * While this seat declares attackers or blockers: its creatures Forge says
   * can attack or block right now (`pushAttackerCandidates` /
   * `pushBlockerCandidates`), drawn larger and lifted so the step's own cards
   * stand apart from the everyday can-act glow. Absent outside those windows.
   */
  combatReady?: ReadonlySet<number>;
  /**
   * Doomed cards: what the open choice in front of this seat would send off the
   * battlefield if answered as it now stands (`live/match.ts`'s `doomAskOf`) — `keep-one`, the
   * legend rule, every candidate but the one the seat points at goes; `chosen-goes`, a sacrifice or
   * a destroy/exile target, the one it points at goes. Absent: no such choice is open. This board
   * owns the POINTING (`doomHover`/`onDoomHover`, below) — the wire has no concept of a mouse.
   */
  doomAsk?: { readonly candidates: ReadonlySet<number>; readonly fate: 'keep-one' | 'chosen-goes' };
  /** Which `doomAsk` candidate the seat points at right now. Local to the board; nothing on the wire. */
  doomHover?: number | null;
  /** A `doomAsk` candidate was pointed at, or left (`null`). Only ever called for an id in `doomAsk.candidates`. */
  onDoomHover?(cardId: number | null): void;
  /**
   * The colours of the viewer's floating pool that pay the open payment: pressable
   * (`live/payment.ts`'s `poolPays`). Absent otherwise.
   */
  poolPays?: readonly PoolColor[];
  /** The pool pays the open payment more than one way, so it is highlighted (`live/payment.ts`'s `poolChoice`). */
  poolChoice?: boolean;
  /** A colour of the viewer's pool was pressed. Only ever called for one in `poolPays`. */
  onPayFromPool?(color: PoolColor): void;
  /** A card was clicked. Only ever called for an id in `selectable`. */
  onSelectCard(cardId: number): void;
  /** A card Forge does not offer was clicked: never sent, only logged and, when it is a mistake, said. */
  onRefusedCard?(cardId: number): void;
  onSelectPlayer(playerId: number): void;
}

/**
 * What `data-doomed` this card gets right now, from the open choice and where the seat
 * points — `card-badges.css`'s own contract (`[data-doomed='sure'|'maybe']`), never a third value.
 * `keep-one` (the legend rule): every candidate is `maybe` until a hover names one to keep, then
 * every OTHER candidate turns `sure` and the pointed-at one clears (it is the one staying).
 * `chosen-goes` (a sacrifice, a destroy/exile target): nothing is marked until a hover names the
 * one that would go, which alone turns `sure`.
 */
export function doomedMark(id: number, ask: BoardInteraction['doomAsk'], hover: number | null): 'sure' | 'maybe' | undefined {
  if (ask === undefined || !ask.candidates.has(id)) return undefined;
  if (ask.fate === 'keep-one') return hover === null ? 'maybe' : hover === id ? undefined : 'sure';
  return hover === id ? 'sure' : undefined;
}

/*
 * One card on the board, and when it is the bottom of a pile everything stacked on it (`CardOnBoard`), with
 * the state a printed card does not have drawn on it: its badges, marks, counters and tags (`CardBadges.tsx`)
 * and a Room's doors. `Board.tsx` lays the cards out; this draws one.
 *
 * ## Cards are `CardTile`
 *
 * Every card on the board is the draft's own `CardTile`, unchanged — our layout, our pips, and art through
 * the art resolver (`draft/cardImage.ts` → `@hadoku/carddata/art`) from the Scryfall id the adapter looked
 * up. No host is named here. A card with no id is the text tile, which is a whole card on its own. The
 * board adds only the state a printed card doesn't have (damage, counters, tapped, attacking, blocking,
 * summoning sickness), and it DRAWS that state rather than writing it: see "a card's state is drawn" below.
 *
 * ## Tapped is turned sideways, and so is an attacker
 *
 * A tapped card is rotated a quarter turn inside a landscape box of the same width (`card-badges.css`), so it
 * reads as tapped at a glance and still takes no more room than its column. That is the WHOLE of "tapped"
 * here, and an ATTACKING creature is drawn the same way (the operator: *"creatures should tap when they
 * are attacking"*). `data-tapped` and `data-attacking` stay two attributes, because they are two facts;
 * only the drawing is shared — and not for a creature with vigilance (`data-vigilant`), which attacks
 * without tapping.
 */

import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { restartMark } from '@hadoku/ui-shell/motion';

import { CardTile } from '../components/CardTile.tsx';
import type { TileCard } from '../components/faceCrop.ts';
import type { BoardCard, BoardDoor } from './board-view.ts';
import { CardTags, CostNow, Counters, HeldCards, PowerToughness, StateMarks, TypePill } from './CardBadges.tsx';
import { hasKeyword } from './card-words.ts';
import { copiesIn, permanentType, type ArrangeSlot, type Pile } from './arrangement.ts';
import { HiddenCard } from './HiddenCard.tsx';
import { doomedMark, type BoardInteraction } from './interaction.ts';
import { CheckMark } from './marks.tsx';
import { loopPhase, UNLOCK_BEAT_MS } from './motion.ts';
import { Relations } from './Relations.tsx';

/**
 * One card, and — when it is the bottom of a pile — everything stacked on it.
 *
 * The pile's own `<li>` IS the bottom card, and the cards above it are a nested
 * list inside it. That shape is load-bearing in two directions:
 *
 *   - a battlefield row still answers `:scope > ul.zone__cards > li.board-card`
 *     with one element per VISUAL column, which is what `e2e/table-fit.spec.ts`
 *     measures a card's width from and what `e2e/play.spec.ts` walks;
 *   - every card keeps its own `data-card-id` at its own depth, unique across
 *     the board, which is what the other three lanes read.
 *
 * A lone card renders exactly the markup it rendered before piles existed: no
 * wrapper, no nested list, no extra attribute. Only a pile of two or more is
 * different, and only inside its own box (`card.css` fans and offsets within
 * one card's width — nothing about a pile changes the slot it is in).
 *
 * **Every card in the pile gets the SAME `--pile-fan`, set inline, from the
 * pile's own size.** `card.css`'s own comment next to
 * `.board-card[data-pile-size]` says every card in a pile is narrowed by the
 * whole fan, but its `:has()` selectors only ever reach the BASE card: the
 * default rule `.board-card { --pile-fan: 0px }` matches every nested pile
 * member too and wins there — custom properties are per-element, and a
 * selector matching the element itself always beats an ancestor's inherited
 * value. Left to that cascade, a fanned member draws at its full,
 * un-narrowed width and runs past the pile's own box. Computing the fan once
 * here and setting it as an inline style on every `<li>` of the pile sidesteps
 * the cascade entirely — inline always wins over a class rule for the same
 * element — so `card.css` needs no change for this.
 */
interface CardOnBoardProps {
  entry: BoardCard;
  interaction: BoardInteraction | undefined;
  /**
   * On the viewer's own side, where a card may be picked up and moved (`useArrangeDrag.ts`). Nothing here runs the
   * drag: the markup only says which cards are pick-up-able (`data-arrange-card`, never a hand card — see
   * `arrangeable`).
   */
  arranging?: boolean;
  /**
   * Which arrangeable slot this card is in: a battlefield row, or `hand`. Absent
   * in a graveyard, in an exile pile and on the opponent's hidden hand — the
   * zones no gesture of this lane starts in.
   */
  slot?: ArrangeSlot;
  /** The whole pile, on its bottom card. Absent for a lone card and for members. */
  pile?: Pile;
  /** How many cards the whole pile holds, base included. Absent for a lone card. */
  pileSize?: number;
  /** 0 for the bottom of a pile, 1 for the card on it, and so on. */
  depth?: number;
  /**
   * This card sits in an exile pile. The operator: *"ancestral visions is a
   * card placed into exile with suspend counters. we need a way to visualize
   * cards in exile with counters on them."* Exile is not a battlefield, so
   * none of the other state marks (summoning sick, attacking, blocking) mean
   * anything there — only the counters do, because a suspended card's time
   * counters are the one fact about it a player needs to see without opening
   * the inspector.
   */
  inExile?: boolean;
  /** The library's top card, drawn under its owner's avatar while the seat may see it — not a permanent. */
  libraryTop?: boolean;
  /**
   * A commander in the command zone that has been cast before: how much more its next cast costs (`seat.tsx`'s
   * `commanderTaxes`), drawn on the card as the command glyph and `+n`. Absent before its first cast.
   */
  commanderTax?: number;
}

/**
 * Everything `CardOnBoard` draws of the interaction for one card: its own facts, and the callbacks it hands on.
 * A board-wide interaction object is new on every commit, and most of what it says is about other cards, so a
 * card compares only this. Anything `CardOnBoard` reads off `interaction` must be in this list, or the card
 * would keep drawing what it said before.
 */
function cardFacts(interaction: BoardInteraction | undefined, id: number): readonly unknown[] {
  if (interaction === undefined) return [];
  return [
    interaction.selectable.has(id),
    interaction.highlighted?.has(id) ?? false,
    interaction.doomAsk?.candidates.has(id) ?? false,
    doomedMark(id, interaction.doomAsk, interaction.doomHover ?? null),
    interaction.damagePreview?.get(id) ?? 0,
    interaction.selectionOpen === true,
    interaction.declaringAttackers === true,
    interaction.castForbidden?.get(id),
    interaction.blockFocus === id,
    interaction.combatReady?.has(id) ?? false,
    interaction.actionable?.has(id) ?? false,
    interaction.refused?.card === id ? interaction.refused.seq : -1,
    JSON.stringify(interaction.held?.get(id) ?? null),
    interaction.onSelectCard,
    interaction.onRefusedCard,
    interaction.onDoomHover,
  ];
}

const sameFacts = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/**
 * `CardOnBoard`'s memo: a card draws again only when something it draws changed. Its card objects are kept across
 * views when unchanged (`adapter.ts`'s `keepUnchangedCards`), so the cards compare by identity; a pile is a new array
 * every render, so it compares card by card. The interaction is the live board's same object while it says the same
 * (`LiveBoard.tsx`'s `useSame`), and then no card reads its facts at all.
 */
function sameCardProps(a: CardOnBoardProps, b: CardOnBoardProps): boolean {
  const pa = a.pile ?? [a.entry];
  const pb = b.pile ?? [b.entry];
  return (
    a.entry === b.entry &&
    a.arranging === b.arranging &&
    a.slot === b.slot &&
    a.pileSize === b.pileSize &&
    a.depth === b.depth &&
    a.inExile === b.inExile &&
    a.libraryTop === b.libraryTop &&
    a.commanderTax === b.commanderTax &&
    (a.pile === undefined) === (b.pile === undefined) &&
    pa.length === pb.length &&
    pa.every((c, i) => c === pb[i]) &&
    (a.interaction === b.interaction || pa.every((c) => sameFacts(cardFacts(a.interaction, c.id), cardFacts(b.interaction, c.id))))
  );
}

/** `card.css`'s `--stack-step` on `.board-card[data-pile-size]`. Keep the two in sync. */
const STACK_STEP = 8;
/** Forge's `UI_MAX_STACK_DEPTH` (4 cards total), less the base card itself. */
const MAX_FAN_DEPTH = 3;


export const CardOnBoard = memo(function CardOnBoard({
  entry,
  interaction,
  arranging,
  slot,
  pile,
  /** How many cards the WHOLE pile holds, base included. Absent for a lone card. */
  pileSize,
  depth = 0,
  inExile = false,
  libraryTop = false,
  commanderTax,
}: CardOnBoardProps) {
  const selectable = interaction !== undefined && interaction.selectable.has(entry.id);
  /** This card is one Forge already marked picked, not merely offered — see `BoardInteraction.highlighted`. */
  const picked = interaction !== undefined && (interaction.highlighted?.has(entry.id) ?? false);
  /** This card is one the open choice could take — see `BoardInteraction.doomAsk`. */
  const doomCandidate = interaction?.doomAsk?.candidates.has(entry.id) ?? false;
  const doomed = doomedMark(entry.id, interaction?.doomAsk, interaction?.doomHover ?? null);
  const previewed = interaction?.damagePreview?.get(entry.id) ?? 0;
  /*
   * A card Forge is ASKING ABOUT belongs to Forge, and that — not "actionable" —
   * is what the arrangement stands down on.
   *
   * Why it has to stand down at all: the two gestures on this board are not
   * exclusive on their own. The interaction lane starts its targeter drag on
   * `pointerdown` over a card in `interaction.selectable`
   * (`live/gestures/install.ts`), and `useArrangeDrag` ALSO starts from the
   * same press on a `data-arrange-card` — so one press would both rearrange
   * the board and send a `selectCard` on release.
   *
   * Why the condition is `selectionOpen && selectable` and not `selectable`:
   * `selectable` also carries Forge's ACTIONABLE set (`setWeaklySelectable`),
   * which on your own turn is most of your own lands and creatures. Gating on
   * that made the board unarrangeable for most of a game — the opposite of
   * *"i dont want these snapping zones… put cards wherever they want"*, and
   * `e2e/table-fit.spec.ts` red on it: a permanent it dragged between rows was
   * not arrangeable, so the drag never started and the card did not move. An
   * actionable highlight is Forge saying "you could", not "I am asking".
   *
   * So: arranging is what you do with a card Forge is not asking about. Both
   * gestures keep working, and neither has to guess what the other is doing —
   * the attribute the browser reads is the same fact the pointer lane tests.
   */
  const inOpenSelection = selectable && interaction?.selectionOpen === true;
  /*
   * The other lane's gesture that starts on a card of your own: the attack
   * declaration. Forge publishes no open selection for it, so `selectionOpen`
   * cannot cover this and the fact is carried separately — see the field.
   */
  /** A card drawn under its keeper (`withTucked`) is in exile, not a permanent: no battlefield marks. */
  const onBattlefield = slot !== undefined && slot !== 'hand' && entry.tuckedUnder === undefined;
  /** What continuous effects change about this card while it is held (`BoardInteraction.held`). */
  const held = slot === 'hand' ? interaction?.held?.get(entry.id) : undefined;
  /** The one piece of the state layer that also reads off the battlefield — see `inExile`. */
  const showCounters = onBattlefield || inExile;
  const itsAttackToDeclare =
    interaction?.declaringAttackers === true && onBattlefield && permanentType(entry) === 'creatures';
  /**
   * Whether this card may be PICKED UP. Whether a card may be DROPPED ON is a
   * different question and needs no markup: the snap reads every pile's box in the
   * slot, pinned cards included, so a card the player cannot pick up is still a
   * place they can put one.
   *
   * Never a hand card: dragging one out of hand onto the battlefield is how a
   * land or a spell is played, and a press on it — Forge-offered or not — is
   * `live/gestures/install.ts`'s own gesture now, never this component's. A
   * hand card still arranges (the header's "The hand is arranged too" has the
   * argument), just not through this attribute.
   */
  const arrangeable = arranging === true && slot !== undefined && slot !== 'hand' && !inOpenSelection && !itsAttackToDeclare;
  const above = pile === undefined ? [] : pile.slice(1);
  /*
   * The fan every card in the pile is narrowed by, computed ONCE from the
   * pile's own size and set inline on every card of it — base and fanned
   * alike — so `card.css`'s `--pile-fan` cascade (which only ever reached the
   * base card; see this function's own header) cannot leave a member at its
   * full, un-narrowed width. `STACK_STEP`/`MAX_FAN_DEPTH` mirror `card.css`'s
   * `--stack-step: 8px` and Forge's `UI_MAX_STACK_DEPTH` (4 cards: the base
   * plus 3 fanned) exactly — if either changes there, it must change here too.
   */
  const pileFan = pileSize === undefined || pileSize <= 1 ? 0 : Math.min(pileSize - 1, MAX_FAN_DEPTH) * STACK_STEP;
  const copies = pile === undefined ? null : copiesIn(pile);
  const flying = onBattlefield && hasKeyword(entry.keywords, 'flying');
  /** Where in its loop a flyer is (`card-badges.css`'s `--fly-phase`). */
  const flyPhase = flying ? loopPhase(entry.id) : undefined;
  const protection = onBattlefield && entry.hidden !== true ? protectionOf(entry.keywords) : undefined;
  /** An effect forbids casting this held card (`BoardInteraction.castForbidden`): drawn greyed, and its tip says why. */
  const forbidden = onBattlefield ? undefined : interaction?.castForbidden?.get(entry.id);
  /** A Room on the battlefield is drawn as its doors — see `RoomDoors`. */
  const doors = onBattlefield && entry.hidden !== true ? roomDoors(entry) : null;
  const refusal = interaction?.refused?.card === entry.id ? interaction.refused.seq : undefined;
  const card = useRef<HTMLLIElement>(null);
  // Each refusal shakes the card from the start. The mark is never ended here: its ring lasts while the card is refused.
  useLayoutEffect(() => {
    if (refusal !== undefined && card.current !== null) restartMark(card.current, 'data-refused', { ms: 0, after: () => undefined });
  }, [refusal]);

  return (
    <li
      ref={card}
      className="board-card"
      style={
        pileFan > 0 || flyPhase !== undefined || protection !== undefined
          ? ({
              ...(pileFan > 0 && { '--pile-fan': `${pileFan}px` }),
              ...(flyPhase !== undefined && { '--fly-phase': flyPhase.toFixed(4) }),
              ...(protection !== undefined && { '--protection-phase': loopPhase(entry.id).toFixed(4) }),
            } as CSSProperties)
          : undefined
      }
      /*
       * Forge's own `Tapped`, unchanged and still its alone. `data-attacking` is
       * beside it rather than folded into it (item 6: *"creatures should tap when
       * they are attacking"*) because the two are different facts and only the
       * DRAWING is shared — `card-badges.css` turns a card on either, and the gestures
       * lane's `data-attack-intent` still means the third thing, "you pointed at
       * this", which is neither.
       */
      data-tapped={entry.tapped || undefined}
      data-attacking={entry.attacking || undefined}
      /* Attacking does not tap it, so `card-badges.css` does not turn it for attacking. */
      data-vigilant={hasKeyword(entry.keywords, 'vigilance') || undefined}
      /* Loops on the wing (`card-badges.css`): a flyer, by Forge's current keywords. */
      data-flying={flying || undefined}
      data-protection={protection}
      data-blocking={entry.blocking || undefined}
      data-board-card={entry.id}
      data-card-id={entry.id}
      data-selectable={selectable || undefined}
      /* A picked card keeps `data-selectable` too — see `BoardInteraction.highlighted`'s own note. */
      data-picked={picked || undefined}
      data-block-focus={(interaction?.blockFocus === entry.id) || undefined}
      data-combat-ready={(onBattlefield && (interaction?.combatReady?.has(entry.id) ?? false)) || undefined}
      /* Item 16 — see `BoardInteraction.actionable`'s own note. */
      data-can-act={(interaction?.actionable?.has(entry.id) ?? false) || undefined}
      data-library-top={libraryTop || undefined}
      data-only-viewer={(libraryTop && entry.onlyViewer === true) || undefined}
      data-cast-forbidden={forbidden === undefined ? undefined : ''}
      data-tip={forbidden}
      data-refused={refusal === undefined ? undefined : ''}
      /* Forge says this card is attached to something: not the player's doing. */
      data-attached={(entry.attachedToId ?? null) !== null || undefined}
      data-tucked={entry.tuckedUnder}
      data-pile-size={above.length > 0 ? pile!.length : undefined}
      data-pile-depth={depth > 0 ? depth : undefined}
      /*
       * The slot the card is in, on exactly the presses `useArrangeDrag` owns;
       * the gestures layer stands down on it (`live/gestures/install.ts`'s
       * `arrangeable`).
       */
      data-arrange-card={arrangeable ? slot : undefined}
      data-room={doors !== null || undefined}
      data-doomed={doomed}
      /* A candidate's own board draws `doom.css`'s look from where the seat points — nothing on the wire. */
      onPointerEnter={doomCandidate ? () => interaction?.onDoomHover?.(entry.id) : undefined}
      onPointerLeave={doomCandidate ? () => interaction?.onDoomHover?.(null) : undefined}
    >
      {/*
       * Always a `<button>`, never a `<div>` when unselectable. `selectable` folds in `declaredAttackers`
       * (`live/match.ts`), which only counts a just-declared attacker once
       * Forge's `buttons` update shows "Call Back" — a SEPARATE signal from the
       * view's own `Attacking` flag, so there is a real window, between the two
       * arriving, where a creature is `attacking` but not yet (again) selectable.
       * Switching DOM element type (`button` → `div` → `button`) across that
       * window unmounts this whole subtree each time — a fresh `<img>` with
       * nothing painted over the text underneath it for a frame, which is
       * exactly "a flicker of 'Creature' and rules text when a creature taps to
       * attack." One element always, so the window in the data cannot cause a
       * window in the DOM; the selectable-only styling is
       * `.board-card[data-selectable] > .board-card__face` (`card-badges.css`).
       *
       * NOT `disabled`: a real browser never
       * dispatches pointer events to, or bubbles them past, a `disabled` form
       * control — the HTML spec's own behaviour, which jsdom does not
       * reproduce (every unit test here fired `pointerdown` directly on the
       * element and jsdom delivered it regardless), so this shipped a second
       * regression the first one's own tests could not see: a disabled card's
       * arrange-drag could never START on a real mouse, because
       * `useArrangeDrag`'s board-level listener never saw the press at all.
       * `tabIndex={-1}` keeps the same accessibility outcome (out of the tab
       * order) without touching whether the browser delivers pointer events.
       * An unoffered card's click sends nothing either way: it reaches only
       * `onRefusedCard`, which logs it and says a summoning-sick creature's line.
       */}
      <button
        type="button"
        className="board-card__face"
        tabIndex={selectable ? undefined : -1}
        aria-label={
          selectable
            ? `${picked ? 'Picked, ' : 'Select '}${entry.card.name}${entry.tapped ? ', tapped' : ''}`
            : undefined
        }
        /* The same fact the drawing says, for anything that cannot see the mark. */
        aria-pressed={selectable ? picked : undefined}
        onClick={
          selectable
            ? () => interaction.onSelectCard(entry.id)
            : interaction?.onRefusedCard === undefined
              ? undefined
              : () => interaction.onRefusedCard!(entry.id)
        }
      >
        {/*
         * `liveText`: Forge's live `AbilityText` (`adapter.ts`), shown in
         * place of the printed oracle text when it says something the
         * printed text does not (a Haunt-granted keyword). The inspector
         * clones this exact tile, so this is also the inspector's own text
         * source — nothing else to change there.
         */}
        {entry.hidden === true ? (
          <HiddenCard card={entry.card} />
        ) : doors !== null ? (
          <RoomDoors doors={doors} state={entry.doors!} />
        ) : (
          <CardTile card={entry.card} liveText={entry.abilityText} conditionMet={entry.conditionMet === true} />
        )}
        {/* Over the art, inside the face so it turns with a tapped card (`card-badges.css`). */}
        {protection !== undefined && <span className="board-card__protection" aria-hidden="true" />}
        {onBattlefield && <HeldCards entry={entry} />}
      </button>
      {picked && (
        <span className="board-card__picked" aria-hidden="true" data-tip="Picked">
          <CheckMark className="board-card__picked-art" />
        </span>
      )}
      {onBattlefield && <PowerToughness entry={entry} />}
      {onBattlefield && previewed > 0 && (
        <span className="board-card__damage-preview" data-damage-preview={previewed} aria-label={`${previewed} damage to be dealt`}>
          {previewed}
        </span>
      )}
      {onBattlefield && <StateMarks entry={entry} />}
      {showCounters && <Counters entry={entry} timeFirst={inExile} />}
      {commanderTax !== undefined && (
        <ul className="board-card__counters" aria-label={`${entry.card.name} costs ${commanderTax} more`}>
          <li className="board-card__counter" data-counter="commander-tax" data-tip={`${entry.card.name} costs ${commanderTax} more`}>
            <i className="ms ms-commander" aria-hidden="true" />+{commanderTax}
          </li>
        </ul>
      )}
      {(onBattlefield || slot === 'hand' || (libraryTop && entry.seenByOpponent === true)) && (
        <CardTags
          entry={entry}
          choices={onBattlefield ? (entry.choices ?? []) : []}
          states={onBattlefield ? (entry.states ?? []) : []}
          waiting={onBattlefield ? (entry.waiting ?? []) : []}
          costs={onBattlefield ? entry.abilityCosts : undefined}
          grants={held?.grants}
          seen={(slot === 'hand' || libraryTop) && entry.seenByOpponent === true}
        />
      )}
      {held?.cost !== undefined && <CostNow entry={entry} cost={held.cost} />}
      {onBattlefield && <TypePill entry={entry} />}
      {/*
       * NOT gated on `onBattlefield`: the haunting card's own pill reads on
       * the card itself while it sits in EXILE (Haunt's own zone after it
       * resolves), not on the creature it haunts. `Relations` draws nothing
       * for the common case (no relation at all).
       */}
      <Relations entry={entry} />
      {copies !== null && (
        <span className="board-card__copies" data-tip={`${copies} copies of ${entry.card.name}`}>
          ×{copies}
        </span>
      )}
      {above.length > 0 && (
        <ul className="board-card__pile" aria-label={`Stacked on ${entry.card.name}`}>
          {above.map((c, i) => (
            <CardOnBoard
              key={c.id}
              entry={c}
              interaction={interaction}
              arranging={arranging}
              slot={slot}
              pileSize={pileSize}
              depth={i + 1}
            />
          ))}
        </ul>
      )}
    </li>
  );
}, sameCardProps);

/**
 * The protection effect a permanent wears (`card-badges.css`'s `[data-protection]`), by Forge's current
 * keywords: one a card, the widest it has — shroud covers hexproof, hexproof covers ward.
 */
function protectionOf(keywords: readonly string[] | undefined): 'shroud' | 'hexproof' | 'ward' | undefined {
  return (['shroud', 'hexproof', 'ward'] as const).find((k) => hasKeyword(keywords, k));
}

/**
 * A Room's two doors as the tiles to draw, left then right — its faces, each cropped to its half of
 * the card and marked with its state (`board-view.ts`'s `BoardCard.doors`). Null for any other card.
 */
function roomDoors(entry: BoardCard): readonly [TileCard, TileCard] | null {
  if (entry.doors === undefined) return null;
  const faces = entry.card.faces ?? [];
  // Each door is a tile of its own, and the other door is the face its wheel turns to.
  const tile = (door: BoardDoor): TileCard | undefined => {
    const face = faces.find((f) => f.name === door.name && f.door !== undefined);
    return face === undefined ? undefined : { ...face, cardId: entry.card.cardId, faces: faces.filter((f) => f !== face) };
  };
  const left = tile(entry.doors[0]);
  const right = tile(entry.doors[1]);
  return left === undefined || right === undefined ? null : [left, right];
}

/**
 * The operator, 2026-10-19: *"cards like 'Walk-In Closet' it's hard to tell whats actually going on.
 * which room was played, which room is active? has the door been unlocked?"* A Room on the battlefield
 * is drawn turned, as its printed card reads: its two doors upright side by side, each its own half of
 * the card's image. A locked door is dimmed under a padlock, an unlocked one full strength under an
 * open door (`CardTile`'s `DoorMark`, so the inspector's enlargement shows the same). A press on the
 * Room is Forge's offer of the card, its unlocks among it, and a choice between two is drawn as these
 * same doors (`prompts/ChoicePrompts.tsx`'s `facedAbilities`).
 *
 * A door that unlocks while drawn plays a beat (`data-unlocking`, `card.css`) for
 * {@link UNLOCK_BEAT_MS}, which the sheet reads as `--unlock-ms`. A door already open when the Room arrives does not: the cast is its own beat.
 */
function RoomDoors({ doors, state }: { doors: readonly [TileCard, TileCard]; state: readonly [BoardDoor, BoardDoor] }) {
  const opening = useUnlockBeat(state);
  return (
    <span className="board-card__doors" style={{ '--unlock-ms': `${UNLOCK_BEAT_MS}ms` } as CSSProperties}>
      {doors.map((door, i) => (
        <span key={door.name} className="board-card__door" data-door-side={i === 0 ? 'left' : 'right'} data-unlocking={opening.has(door.name) || undefined}>
          <CardTile card={door} />
        </span>
      ))}
    </span>
  );
}

/** The doors of `doors` that unlocked since the last draw, for {@link UNLOCK_BEAT_MS}. */
function useUnlockBeat(doors: readonly BoardDoor[]): ReadonlySet<string> {
  const shown = useRef<string | null>(null);
  const [opening, setOpening] = useState<ReadonlySet<string>>(NO_DOORS);
  const key = doors.map((d) => `${d.name}:${d.unlocked ? 1 : 0}`).join('|');
  useEffect(() => {
    const before = shown.current;
    shown.current = key;
    if (before === null) return undefined;
    const was = new Set(before.split('|'));
    const opened = key
      .split('|')
      .filter((door) => door.endsWith(':1') && was.has(`${door.slice(0, -2)}:0`))
      .map((door) => door.slice(0, -2));
    if (opened.length === 0) return undefined;
    setOpening(new Set(opened));
    const timer = window.setTimeout(() => setOpening(NO_DOORS), UNLOCK_BEAT_MS);
    return () => window.clearTimeout(timer);
  }, [key]);
  return opening;
}

const NO_DOORS: ReadonlySet<string> = new Set();

/*
 * Wire state → the board's view model.
 *
 * `fold.ts` produces Forge's object graph as the client holds it: id-keyed
 * property bags. This module is the only place that knows which of those
 * properties mean "battlefield" or "life", and it is the seam the fixture
 * discipline buys: the components under `./Board.tsx` render a `BoardView` and
 * cannot tell whether it came from a committed fixture (`./fixtures.ts`) or a
 * live match over a socket (`./live/match.ts`). Both call `toBoardView` the
 * same way, and `./live/parity.test.ts` holds them to identical markup.
 *
 * ## Where each zone comes from
 *
 * | board              | wire                                                    |
 * | ------------------ | ------------------------------------------------------- |
 * | turn, phase        | GameView `Turn`, `Phase` (`PhaseType` enum name)        |
 * | active player      | GameView `PlayerTurn` (player id)                       |
 * | stack              | GameView `Stack` — StackItemView ids, **top first**     |
 * | life               | PlayerView `Life`                                       |
 * | hand / library     | PlayerView `Hand` / `Library` — card ids                |
 * | battlefield, etc.  | PlayerView `Battlefield` / `Graveyard` / `Exile`        |
 * | a card's face      | the CardStateView at `cardId*16 + CurrentState`         |
 *
 * **Zone membership is the PlayerView's list, never the card's own `Zone`.**
 * Forge's client does the same — it re-stamps each card's `Zone` from the list
 * that holds it (`NetworkGuiGame.applyPropertyMap`), because the per-card field
 * can lag the lists.
 *
 * **A spell is on the stack only while no zone list holds its card.** GameView
 * `Stack` and the PlayerView lists are separate objects, and Forge may send
 * them in separate deltas: a resolving creature arrives on the battlefield one
 * frame before the stack lets go of it (st-stack-resolve, the other seat's
 * screen, ~40 ms apart on a busy runner). Every layer reads one view, so the
 * view puts the card in one place — the list that holds it.
 *
 * "Stack is top first" is read from the data, not assumed: in the committed
 * game the stack is `[49, 48]`, where 48 is the spell and 49 the trigger it
 * caused, so the newer item leads.
 *
 * ## Hidden information
 *
 * An opponent's hand is a **count**. The adapter does not map those cards at
 * all, so no component can render one by accident. That matters more than it
 * sounds: in the captured stream the opponent's hand cards arrive WITH their
 * names — the wire does not hide them in this harness — so the renderer is the
 * last line, and it holds.
 *
 * ## What the wire does not carry
 *
 * - **No Scryfall id from Forge.** A card's print is Forge's `ImageKey`
 *   (`c:Mountain|MRD|1` — name, set, art index), not a Scryfall id. The server
 *   decides which id each face is (`games/magic/server/src/play/art-ids.ts`) and lays
 *   it on every face this seat may see whole as `ScryfallId`; the adapter puts
 *   it on the `DraftCard`, and `CardTile` resolves the art exactly as the draft
 *   screen does. The browser looks nothing up by name: a face the server sent
 *   no id draws the text tile.
 * - **No collector number.** Left empty.
 * - **Which player is "me".** That is `openView(myPlayers)`, not a delta, so
 *   the caller passes `viewerPlayerId`. The fixture records it beside the
 *   capture; a live match takes it from the server's `MatchSnapshot.playerId`
 *   and never infers it from the state.
 *
 * An id that names no player in the game makes NO seat the viewer, so every
 * hand is a count. That is the safe failure: a wrong or missing viewer hides a
 * hand rather than showing one.
 *
 * ## Attachment: `AttachedCards` is the authority, `EntityAttachedTo` is not
 *
 * Both arrive (`TrackableProperty.java:16, 90`; mapped by
 * `games/magic/packages/forge-wire/src/tier-c.ts` and let through by
 * `games/magic/server/src/play/visibility.ts`'s `FACE_ONLY_KEEP`), and they say the
 * same thing from opposite ends — which of them the board may BUILD a stack
 * from is not a matter of taste:
 *
 *   - `AttachedCards` is a `CardViewCollectionType`, so it is a list of CARD
 *     ids and nothing else. Unambiguous.
 *   - `EntityAttachedTo` is a `GameEntityViewType`, which the server flattens
 *     to a bare int (`DeltaSyncManager.toNetworkValue`). A `GameEntity` is a
 *     card OR A PLAYER, and the two id spaces overlap — player 1 and card 1
 *     are both `1` on the wire. An aura on a player would therefore stack onto
 *     whichever card happens to share the number.
 *
 * So `attachedCardIds` (from the host) is what `Board.tsx` draws a stack from;
 * `attachedToId` is carried because it is the attachment's own view of the
 * world and a component may want to mark itself as attached, and it never
 * creates a stack by itself.
 *
 * ## P/T: what the wire has, and the one thing it has not
 *
 * `Power` / `Toughness` (`TrackableProperty.java:132-133`) are the CURRENT
 * values, `Damage` (:61) is damage marked, and all three arrive. So "damaged"
 * is fully derivable here.
 *
 * "Buffed" is not: there is **no `BasePower`/`BaseToughness` and no printed or
 * original card state in `TrackableProperty`** — the states are
 * `CurrentState` / `AlternateState` / `LeftSplitState` / `RightSplitState`
 * (:109-112), `OriginalColors` (:121) and `OriginalManaCost` (:125) exist with
 * no P/T counterpart, and `HasPrintedPT` (:139) is a boolean Forge sets only
 * for vehicles and spacecraft (`CardView.java:1102`). Verified by census of the
 * committed capture: every `Power`/`Toughness` on the wire is a `CardStateView`
 * property and no `Base*` key appears at all.
 *
 * The printed base therefore comes from OUR card data — `../draft/pool.json`,
 * which carries `power`/`toughness` per card — keyed by name
 * (`POOL_PRINTED_PT`). Coverage is the cube and nothing else, and a card it has
 * never heard of has NO printed base: `boardPT` then reports `plain`, never
 * "buffed". A `*` or `1+*` printed value is not a number and is treated the
 * same way. Guessing a base would paint a plain creature blue, which is worse
 * than drawing it plain.
 *
 * `LethalDamage` (:63) arrives too and is not read: it is `getLethal() - getDamage() - getTotalAssignedDamage()` and
 * returns **0** outright when any assigned damage has deathtouch
 * (`Card.java:5978-5986`), so it is not "remaining toughness".
 *
 * ## Haste is not summoning sickness
 *
 * Forge's `Sickness` (:54) is true for anything that arrived this turn, haste
 * or not. `Keywords` (:146, `KeywordCollectionViewType`) is on the wire as each
 * keyword's `original()` text — verified in the committed capture, where Oxidda
 * Golem's face carries `["Affinity:Mountain", "Haste"]` — so `summoningSick` is
 * `Sickness` AND no `Haste`, and `arrivedThisTurn` keeps Forge's raw answer for
 * anyone who wants it.
 *
 * ## The mana pool: `Mana`, and the one byte that is not the colour you expect
 *
 * A seat's FLOATING mana is `PlayerView.Mana` — set to an empty map in the
 * constructor (`PlayerView.java:54`) and refilled by `updateMana`
 * (`PlayerView.java:501-507`) — and until wave 26 nothing here read it, so a
 * player could not see mana they had already tapped for. Forge applies the pool
 * to a cost before it asks for the rest, so the mana works; it was simply
 * invisible, which is the bug.
 *
 * It crosses as `ManaMapType` → `{ t: 'map', v: [[byte, int], …] }`
 * (`games/magic/packages/forge-wire/src/tier-c.ts`), and the keys are **`ManaAtom`'s**, not
 * `MagicColor`'s. That distinction is the whole of the mapping and it is easy to
 * get wrong in exactly one place: `updateMana` iterates `ManaAtom.MANATYPES`
 * (`ManaAtom.java:15`), whose colourless is `1 << 5` = **32**, while
 * `MagicColor.COLORLESS` is **0** (`MagicColor.java:22`). W/U/B/R/G agree at
 * 1/2/4/8/16 because `ManaAtom` copies them (`ManaAtom.java:7-11`).
 *
 * Read off the committed capture rather than the constant: every `Mana` value in
 * `fixtures/tierc-game1-seq1-27.json` is a six-entry map over the bytes
 * `{16, 32, 1, 2, 4, 8}`, all of them `0` — a real pool at a moment with nothing
 * floating, which is also why the fixture draws no pool at all.
 *
 * Only NON-ZERO colours reach the view: Forge sends all six every time, and six
 * zeroes are not a pool. A player with nothing floating has an empty list.
 */

import { DECK_COLORS, POOL_COLORS } from '@hadoku/deck';
import type { DraftCard, Look, ManaColor, Rarity } from '@hadoku/shared';
import type { FacePart, TileCard } from '../components/faceCrop.ts';

import poolData from '../draft/pool.json' with { type: 'json' };
import {
  boolOf,
  cardStateKey,
  currentFace,
  DELTA_TYPE,
  deltaKey,
  enumOf,
  gameOf,
  idsOf,
  strOf,
  type KeywordSources,
  type PendingTriggers,
  type WaitingEffects,
} from '@hadoku/forge-wire';
import type { PrintedCard, WireState } from './fold.ts';
import { prop, readInt, type Tagged, type WireObject } from './wire.ts';

/** One effect a permanent's resolved ability left waiting — {@link BoardCard.waiting}. */
export interface BoardCardWaiting {
  kind: 'trigger' | 'effect';
  text: string;
}

export interface BoardCard {
  id: number;
  /** What `CardTile` draws. */
  card: TileCard;
  /**
   * This seat's wire carries no name for the card — it may not see it — so the
   * board draws its back, and `card.name` is `HIDDEN_CARD_NAME`.
   */
  hidden?: boolean;
  tapped: boolean;
  /** It arrived this turn AND cannot act: Forge's `Sickness` and no `Haste`. */
  summoningSick: boolean;
  damage: number;
  /*
   * Everything below is OPTIONAL, and that is a deliberate boundary rather than
   * laziness: `toBoardCard` always sets all of it, and a `BoardCard` typed out
   * by hand in a suite that is testing something else entirely (the inspector's,
   * say) does not have to restate the whole wire to name a card. Readers take
   * the absent case as "nothing known", which is the same answer the wire gives
   * for a card with no attachments and no keywords.
   */
  /** Forge's raw `Sickness` — true for anything that arrived this turn, haste or not. */
  arrivedThisTurn?: boolean;
  /**
   * A card the viewer holds — in its hand, or its library's revealed top — that another player was
   * shown and still knows: the server's projection names that player in the card's `PlayerMayLook`
   * for the card's holder only (`games/magic/server/src/play/visibility.ts`, "What the other seats were
   * shown"), and stops the moment that player forgets it. Absent otherwise.
   */
  seenByOpponent?: boolean;
  /**
   * A library's known top card that no player but the viewer may see — a fate seal's, a scry's, one
   * put back from the hand — as against one the table saw (Goblin Guide's reveal, Courser of
   * Kruphix): its `PlayerMayLook` names the viewer and nobody else. Absent otherwise.
   */
  onlyViewer?: true;
  /** Each keyword's `original()` text, off the current face (`Keywords`). */
  keywords?: readonly string[];
  /** `AttachedCards`: what Forge says is attached TO this card. The stack's authority. */
  attachedCardIds?: readonly number[];
  /**
   * A face-down card in exile that is exiled with a permanent on its owner's battlefield (Hideaway's
   * card): that permanent's id. The board draws it under that permanent, in its pile, rather than in
   * the exile pile, until it is played ({@link tuckHidden}). Absent for every other card.
   */
  tuckedUnder?: number;
  /**
   * The cards this permanent holds, in Forge's order: each exiled with it face up (`ExiledWith`:
   * Agatha's Soul Cauldron, an Oblivion Ring) and each imprinted on it (`ImprintedCards`: Mimic Vat).
   * Drawn as chips on it, each the held card's own face ({@link holdCards}). Absent for a card holding none.
   */
  holds?: BoardHeldCard[];
  /**
   * `EntityAttachedTo`: what this card is attached to, as the bare int the
   * server flattens a `GameEntityView` to. A CARD or a PLAYER — the id spaces
   * overlap — so nothing may build a stack from it. See the header.
   */
  attachedToId?: number | null;
  /** Printed P/T from our own card data, or `null` when we do not know the card. */
  printed?: { power: number; toughness: number } | null;
  counters: { name: string; count: number }[];
  attacking: boolean;
  blocking: boolean;
  token: boolean;
  /**
   * Set when an effect has changed what this permanent IS: its current type line (the wire's
   * `Type`) is not the one printed on it, which Forge itself reports for every battlefield
   * permanent (`PlayBridge.java`'s `printedTypes`: the face's own type before any effect, plus its
   * characteristic-defining abilities; a copy's is the copied card's, so Phyrexian Metamorph's
   * "an artifact in addition" is a change). Magus of the Moon's nonbasic land reads `Land — Mountain`
   * against a printed `Land`; Urborg's Plains reads `Basic Land — Plains Swamp`. A token says so
   * on both lines, as a token's own card does (`Token Artifact Creature — Servo`), so a token copy
   * of a card — drawn with that card's art (Vaultborn Tyrant's death copy, a Cackling Counterpart
   * copy) — is a change too: `Token Artifact Creature — Dinosaur` against a printed
   * `Creature — Dinosaur`. `name` is the card's own; `current` the line the pill draws; `printed`
   * the printed line, drawn as the pill's hover text. `null` when nothing changed.
   *
   * `ChangedTypes` (`tier-c.ts`, Forge's `Card.getChangedTextTypeWords()`) is NOT this fact: it
   * is a word-substitution map for RULES TEXT (`forge-game/.../card/Card.java:5477`).
   */
  changedFrom?: { name: string; printed: string; current: string } | null;
  /**
   * The operator, 2026-10-12: *"any card that selects a color or makes a
   * decision that becomes a permanent thing about it on the battlefield should
   * recieve a visual indicator."* Every choice Forge tracks on this permanent's
   * `CardView` (`CHOICE_PROPS`: a colour, a creature type, a named card, a
   * player, a number, a mode…), one entry per property, in that table's order.
   * Absent/empty for a card that has chosen nothing, which is most cards.
   */
  choices?: BoardCardChoice[];
  /**
   * The operator, 2026-10-21: *"class cards should show their current level as a pip, currently they
   * show nothing"*. Every live state Forge tracks on this permanent's `CardView` that the board draws
   * as a mark (`STATE_PROPS`: a Class's level…), one entry per property, in that table's order.
   * Empty for a card with none, which is most cards.
   */
  states?: BoardCardState[];
  /**
   * The operator, 2026-10-13: *"indicator for active affect of narset -2 effect … maybe on a black
   * chip on the planes walker?"* What a resolved ability of this permanent left waiting
   * (`PlayBridge.java`'s `waitingEffects`): a delayed trigger Forge holds until it fires, or an
   * effect naming this card as its source. Forge's own words; absent for a card with none.
   */
  waiting?: BoardCardWaiting[];
  /**
   * The card that made this token (`PlayBridge.java`'s `tokenSources`): the host of the ability that
   * created it — Kalitas for the Zombie its replacement makes. Absent for a card Forge keeps none for.
   */
  createdBy?: number;
  /**
   * The cards that gave this permanent each keyword an effect gave it (`PlayBridge.java`'s
   * `keywordSources`), by the keyword's lower-case name: the aura, the anthem, the pump spell. A
   * keyword whose source Forge's record does not say has none here.
   */
  grantedBy?: Readonly<Record<string, readonly string[]>>;
  /**
   * The operator, 2026-10-15: *"would be nice if we had an indicator for can't block"*. Set when
   * Forge says this creature can't block (`PlayBridge.java`'s `cantBlock`, `CombatUtil.canBlock`
   * with its own restrictions only — tapped is not one). Absent for every creature that can.
   */
  cantBlock?: true;
  /**
   * The operator, 2026-10-15: *"i would like it if the game told you when things like 'metalcraft'
   * are active … in hearthstone the card turns orange when its conditional effect is 'active'"*. Set
   * when Forge says this card's own condition is met right now (`PlayBridge.java`'s `conditionMet`:
   * metalcraft, threshold, delirium, hellbent, "as long as you control …"), in a hand or on a
   * battlefield. Absent for every card whose condition is off, and for a card with none.
   */
  conditionMet?: true;
  /**
   * The operator: *"i played 'Cry of Contrition' which has haunt. i expect
   * to see the 'haunt' keyword on my creature … is there an easier way to
   * always get that effect name to popup rather than having to hardcode all
   * of them?"* Every relation Forge's wire names generically (`readRelations`'s
   * own table), read off `view` like `AttachedCards` — a live fact about the
   * permanent, not its printed face. Absent/empty for a card with none,
   * which is every card most of the time.
   */
  relations?: BoardCardRelation[];
  /**
   * Forge's live `AbilityText` (`CardStateView.getAbilityText`, the same face
   * `oracleText` reads off) — the ability text AS FORGE HAS IT NOW, haunt's
   * own granted keyword included, where `card.oracleText` is only ever the
   * PRINTED text. `null` when Forge sent nothing (never a drawn blank); see
   * `readAbilityText`'s own note for why this is never raw HTML.
   */
  abilityText?: string | null;
  /**
   * A Room's two doors on the battlefield, left then right, each with whether it is unlocked — see
   * {@link readDoors}. Absent for every other card, and for a Room anywhere else.
   */
  doors?: readonly [BoardDoor, BoardDoor];
  /**
   * It became a copy of another card (Forge's `Cloned`: a Clone, a Mockingbird that entered as one of
   * your creatures), so it wears that card's name and art and nothing on its face tells it from the
   * original (Draft Major #1, Heirloom Epic's tap choice) — see {@link copyOfCard}. Absent for every
   * other card, a token made as a copy included: it has no clone state to tell.
   */
  copyOf?: BoardCopy;
}

/** What a copy is ({@link BoardCard.copyOf}). */
export interface BoardCopy {
  /** The card it copies: the name it wears now. */
  name: string;
  /** Its own printed card (`PaperCardBackup`), when the wire names it: Mockingbird, under the creature it copies. */
  printed: string | null;
  /** The other card that made it a copy (`Cloner`), when it is not the copy itself: a Cytoshape, never a Mockingbird. */
  by: string | null;
}

/** Forge's `CardView.toString()`, `<name> (<id>)`: how `Cloner` names its card. */
const NAME_AND_ID = /^(.*) \((\d+)\)$/;

/**
 * Card `id` as a copy ({@link BoardCard.copyOf}), or undefined when it is not one. `Cloned` is Forge's
 * `Card.isCloned()` (`CardView.updateState`): a clone state that is neither a mutate nor a prototype.
 * `Cloner` is that state's host, named as `CardView.toString()` names a card, and is the copy itself
 * when it copied on its own (a Mockingbird, a Clone) — measured on a recorded Mockingbird copying Beza,
 * which named itself. Read by the board and by a prompt's lookup (`prompts/lookup.ts`), so a prompt
 * tile can say the same thing the board does.
 */
export function copyOfCard(state: WireState, id: number): BoardCopy | undefined {
  const view = state.get(deltaKey(DELTA_TYPE.card, id));
  if (!boolOf(view, 'Cloned')) return undefined;
  const name = wireName(view, currentFace(state, id));
  if (name === null) return undefined;
  const cloner = NAME_AND_ID.exec(strOf(view, 'Cloner') ?? '');
  const paper = prop(view, 'PaperCardBackup');
  const printed = paper?.t === 'papercard' && typeof paper.n === 'string' && paper.n !== name ? paper.n : null;
  return { name, printed, by: cloner === null || Number(cloner[2]) === id ? null : cloner[1]! };
}

/** A card a permanent holds ({@link BoardCard.holds}): its face, or null for one this seat may not see. */
export interface BoardHeldCard {
  id: number;
  card: TileCard | null;
}

/** One door of a Room: its face's name, and whether Forge has it unlocked. */
export interface BoardDoor {
  name: string;
  unlocked: boolean;
}

/**
 * A relation Forge's own wire says this card has to another — haunt, encode,
 * a must-block list, and whatever the wire
 * adds next. `ids` is the other side's forge id(s), in Forge's own order;
 * `names` is each one resolved to a name (`nameOfCard`), `HIDDEN_CARD_NAME`
 * for one this seat may not see.
 */
export interface BoardCardRelation {
  kind: RelationKind;
  ids: number[];
  names: string[];
}

/** Every relation kind the board draws a pill for. See `RELATION_PROPS`. */
export type RelationKind = 'hauntedBy' | 'haunting' | 'encoded' | 'mustBlock';

/** What a choice a permanent carries is OF — one per row of `CHOICE_PROPS`' kinds. */
export type ChoiceKind =
  | 'color'
  | 'type'
  | 'notedType'
  | 'card'
  | 'chosenCard'
  | 'player'
  | 'protector'
  | 'number'
  | 'mode'
  | 'direction'
  | 'evenOdd'
  | 'sector';

/**
 * One choice Forge says this permanent made or was given: `values` in Forge's
 * own order, already words — a colour capitalised (`Blue`), a card or player
 * resolved to its name. Never empty.
 */
export interface BoardCardChoice {
  kind: ChoiceKind;
  values: string[];
}

/** What a state a permanent is in is OF — one per row of `STATE_PROPS`. */
export type StateKind = 'classLevel';

/**
 * One state Forge tracks on this permanent: where it stands, and — when Forge's card names it — the
 * most it can reach, so the board can draw it as so many of so many.
 */
export interface BoardCardState {
  kind: StateKind;
  value: number;
  max?: number;
}

/**
 * How one of a card's two numbers stands: against its printed base (`buffed`,
 * `hurt`, `plain`), or — toughness only — `damaged`, which wins over the
 * printed comparison because the number drawn is already what is left.
 */
export type PTState = 'buffed' | 'hurt' | 'damaged' | 'plain';

/** What the board draws for a creature's power and toughness. */
export interface BoardPT {
  /** Forge's current power. */
  power: number;
  /** Current toughness less damage marked — what is left of it. */
  toughness: number;
  powerState: PTState;
  toughnessState: PTState;
  /** `null` when our card data has no printed base for this card. */
  printed: { power: number; toughness: number } | null;
  damage: number;
}

/**
 * The operator's spec (#12, #18): *a 1/2 with +2/+2 that has taken 3 reads
 * 3 (blue) / 1 (red)*.
 *
 * Power is Forge's current power; toughness is what is LEFT of it, current less
 * damage marked. Toughness with damage marked is `damaged` and nothing else —
 * the operator, 2026-10-11, of a 4/5 Tarmogoyf dealt 3: *"just show 4/2(red)"*.
 * Otherwise a number is `buffed` when it is above the printed base, `hurt` when
 * below it, and `plain` when nothing is known — which is what a card our data
 * has never heard of always gets, because an unknown base may not be drawn as a
 * buff.
 *
 * `null` for anything without both numbers: not a creature, or a creature whose
 * face carried no P/T.
 */
export function boardPT(entry: BoardCard): BoardPT | null {
  const power = Number(entry.card.power);
  const current = Number(entry.card.toughness);
  if (entry.card.power === undefined || entry.card.toughness === undefined) return null;
  if (!Number.isFinite(power) || !Number.isFinite(current)) return null;
  const damage = entry.damage;
  const toughness = current - damage;
  const printed = entry.printed ?? null;
  const against = (value: number, base: number | undefined): PTState =>
    base === undefined ? 'plain' : value > base ? 'buffed' : value < base ? 'hurt' : 'plain';
  return {
    power,
    toughness,
    powerState: against(power, printed?.power),
    toughnessState: damage > 0 ? 'damaged' : against(toughness, printed?.toughness),
    printed,
    damage,
  };
}

/**
 * One colour of a seat's mana pool. `C` is Forge's colourless mana — a mana
 * type, which is why it is not in `ManaColor`.
 */
export type PoolColor = ManaColor | 'C';

/** How much of one colour is floating in a seat's pool. Never zero. */
export interface ManaInPool {
  color: PoolColor;
  count: number;
}

export interface BoardPlayer {
  id: number;
  name: string;
  /** Forge's life total, less what the player has committed to an open payment (`AdaptOptions.lifePaying`). */
  life: number;
  isViewer: boolean;
  isActive: boolean;
  hasPriority: boolean;
  hasLost: boolean;
  /**
   * `PlayerView.NumLandThisTurn` / `.MaxLandPlay` (`tier-c.ts:449,451`) — a land already played this
   * turn, and how many this player may play. "I already played a land this turn." is exact
   * only when `numLandThisTurn >= maxLandPlay` (`./live/mistakes.ts`'s `mistakeOfClick`); the server
   * reads the same property for its own facts (`games/magic/server/src/stats/facts.ts:163`). OPTIONAL like
   * `BoardCard`'s late fields — `toBoardView` always sets both, a `BoardPlayer` typed out by hand in
   * another suite need not.
   */
  numLandThisTurn?: number;
  maxLandPlay?: number;
  /** `null` for anyone but the viewer: an opponent's hand is a count. */
  hand: BoardCard[] | null;
  /**
   * Someone else's hand in Forge's order, a card this seat was shown and still knows (the server's
   * projection keeps it and names the seat in its `PlayerMayLook` — `games/magic/server/src/play/
   * visibility.ts`, "What a seat was shown") in its place and `null` for every other. Absent when
   * the seat knows none of it, and for the viewer's own hand. A watcher's: every card its wire names.
   */
  handShown?: readonly (BoardCard | null)[];
  handCount: number;
  libraryCount: number;
  /**
   * The library's card ids, top first — ids only: the projection hides every
   * library card but a top one the seat may look at (`libraryTop`). Read so a reorder can be heard as a shuffle
   * (`live/sound-events.ts`); Forge re-sends the list on every shuffle
   * (`Zone.shuffle` → `onChanged` → `updateZoneForView`). Optional, like the
   * other late fields, for hand-typed players in other suites.
   */
  libraryIds?: readonly number[];
  /**
   * The library's top cards this seat knows, top first (`knownTop`): Forge lets it look (Courser of
   * Kruphix and Future Sight for everyone, Vizier of the Menagerie for its controller only), or it was
   * shown them (Goblin Guide's reveal) or looked at them (a scry or a fate seal it kept there, a card
   * it put back from its hand) and they are still there, and the server's projection then sends their
   * faces. Absent when it knows none — the projection sends a library card it may not see as existence
   * only, never a name.
   */
  libraryTop?: readonly BoardCard[];
  battlefield: BoardCard[];
  graveyard: BoardCard[];
  exile: BoardCard[];
  /**
   * The floating mana in this seat's pool, WUBRG then colourless, zero counts
   * dropped (`PlayerView.Mana`; see the header). A public fact in Magic, so it
   * is read for every seat and not only the viewer's.
   *
   * OPTIONAL for the same reason `BoardCard`'s late fields are: `toBoardView`
   * always sets it, and a `BoardPlayer` typed out by hand in a suite testing
   * something else (`inspect/index.test.ts`) need not restate the wire. Absent
   * means "nothing known", which draws the same as an empty pool.
   */
  manaPool?: readonly ManaInPool[];
  /**
   * The game's storm count — spells cast this turn (`GameView.StormCount`, which
   * `MagicStack` refreshes on every cast and clears at the turn's start) — set only
   * on the VIEWER's own seat and only while their hand holds a card with Storm, printed or one it
   * would be cast with ({@link AdaptOptions.heldGrants}):
   * the operator, 2026-10-14, *"show storm counter as an emblem if storm card in
   * hand"*, drawn in the seat's status zone since 2026-10-19. Never on another
   * seat: whether an opponent holds a Storm card is hidden, and a count that
   * appeared beside them would say so.
   */
  storm?: number;
  /**
   * The extra turns this player has coming, one after another (`PlayerView.ExtraTurnCount`): every
   * seat's, because a Time Walk resolving is public. Forge recounts it for every player when one is
   * added (`PhaseHandler.addExtraTurn`) and for the player whose turn begins when one is taken
   * (`getNextActivePlayer`), so it reads 1 from Time Walk's resolution until the extra turn starts,
   * then 0. Absent at 0.
   */
  extraTurns?: number;
  /**
   * This turn is an extra one, and it is this player's. `PlayerView.IsExtraTurn` is set only on the
   * player whose turn BEGINS (`PhaseHandler.getNextActivePlayer`) and never cleared on anyone
   * else, so the player who took an extra turn keeps `true` through the opponent's next turn; it is
   * read here only for the active player. Absent otherwise.
   */
  extraTurn?: true;
  /**
   * Player-level counters — poison, energy, experience, and anything else
   * Forge tracks on the PLAYER rather than a card (wave 33 item 4, the first
   * list's item 4: *"poison/infect counters are shown nowhere."*).
   *
   * Read off the SAME wire property a card's own counters use —
   * `GameEntityView.updateCounters` sets `TrackableProperty.Counters` from
   * `CounterMapType` on both `CardView` and `PlayerView` alike, because both
   * extend `GameEntityView` (`GameEntityView.java:94-97`, verified in the
   * cached build). A player's multiset holds `CounterEnumType.POISON` /
   * `ENERGY` / `EXPERIENCE` (`CounterEnumType.java:496-500`) under the SAME
   * `Counters` key a card's `+1/+1` lives under — `countersOf` already reads
   * it, unchanged, for either kind of object.
   *
   * OPTIONAL for the same reason `manaPool` above is: `toBoardView` always
   * sets it, and a `BoardPlayer` typed out by hand in a suite testing
   * something else need not restate the wire. Absent means "nothing known",
   * which draws the same as an empty list — never a drawn zero.
   */
  counters?: readonly { name: string; count: number }[];
  /**
   * The operator, 2026-10-14: *"i need a visual for emblems. let's make it so they go around the
   * player's avatar and hovering the players avatar shows all their emblems."* Every emblem this
   * player has, in Forge's order: an effect card with `IsEmblem` in the player's `Command` zone,
   * which the projection sends both seats in full (a public zone). Absent for a player with none.
   */
  emblems?: readonly BoardEmblem[];
  /**
   * The rest of the player's `Command` zone, as cards: the initiative, the monarch, a dungeon, a
   * commander (an emblem is not one: it is a medallion, {@link emblems}; nor is an ability's
   * lasting effect, `drawnInCommand`). The operator, 2026-10-22: *"i don't see 'initiative' anywhere … same with other
   * stuff like monarch"*, and *"for command zone i guess we need a place for that. maybe by default
   * we use the bottom right of the board?"* A public zone, sent both seats in full. Absent for a
   * player with nothing there.
   */
  command?: readonly BoardCard[];
  /**
   * The watchparty character this seat picked, as an id — wave 28 item 4's
   * render half, populated for real as of wave 29 §A.6-8.
   *
   * The remaining hop wave 28 left open (`docs/planning/wave28-evidence/D-avatar-field.md`
   * §2: `routes.ts` → `play/socket.ts` → `play/match.ts` → here) is wired: §B
   * sends every seat's identity on its own event, `forge:seats`
   * (`live/match.ts`'s `adoptSeats`), keyed by the join envelope's own
   * `playerId` — a Forge player id, the same id `BoardPlayer.id` already is —
   * and `toBoardView` below joins the two by it.
   *
   * Still additive and optional: `PlayerFace` draws it when it is there, and a
   * seat without one keeps the generated mark, because a seat with no face is
   * worse than a generic one. `AdaptOptions.avatarByPlayerId` is what a caller
   * (live or fixture) supplies to fill it; the fixture path supplies nothing,
   * so every committed fixture still draws the generated bust, unchanged.
   *
   * Two states, never three: a non-blank string, or absent —
   * `D-avatar-field.md` §3's rule, kept all the way to here. `avatarSquareUrl`
   * (`../room/avatar.ts`) answers `null` for absent, blank and over-long alike,
   * so one null check is the whole fallback.
   */
  avatarId?: string;
  /** Their picture and cosmetics (`AdaptOptions.lookByPlayerId`); absent for none. */
  look?: Look;
  /** This player's chess clock (`AdaptOptions.clockByPlayerId`); absent in a game without one. */
  clock?: PlayerClock;
}

/**
 * A chess clock as the server last told it (`SeatIdentity.clock`): `ms` left and whether it runs,
 * with `at`, when this screen heard it — a running clock is drawn as `ms - (now - at)`.
 *
 * `grace`: true for as long as a new game's clock holds before it runs at all — the server's own
 * fact (`Match.clockGrace`, cardtable's server), never derived here from `ms`/`running` alone,
 * which cannot tell a fresh game's held clock apart from one merely waiting on the other seat.
 *
 * `paused`: the room's leader or an operator has stopped both clocks (`ChessClock.pause`).
 */
export interface PlayerClock {
  ms: number;
  running: boolean;
  at: number;
  grace?: boolean;
  paused?: boolean;
}

/** One emblem a player has — {@link BoardPlayer.emblems}. */
export interface BoardEmblem {
  id: number;
  /** The card that made it: Forge names an emblem `Emblem — <source>`. */
  source: string;
  /** What it does, in Forge's own words (its `AbilityText`); its name when Forge sent none. */
  text: string;
  /** The source's art id, when the art index knows the source: the medallion's art. */
  scryfallId?: string;
  /** The emblem's own face — what its trigger's chip draws (`StackEntry.sourceCard`): its own name, and no art of its own. */
  card: DraftCard;
}

/**
 * The player designations Forge keeps as `EFFECT` cards in a Command zone (`Player.java`'s
 * `createMonarchEffect`, `createInitiativeEffect`, `createTheRing`, …), by the `[other]` piece each
 * one's face is drawn as (`ImageKeys.java`): `t:monarch|CMM|50`, `t:initiative|CLB|20☇`.
 */
const DESIGNATIONS = new Set(['monarch', 'initiative', 'the_ring', 'radiation', 'speed', 'max_speed', 'blessing', 'enduring_story']);

/**
 * Whether a card in a Command zone is drawn there: a commander, a dungeon, a plane, a scheme, and a
 * designation the player has. Not an emblem (a medallion, {@link readEmblems}), and not any other
 * `EFFECT` card: Forge keeps one for each resolved ability with a lasting effect
 * (`SpellAbilityEffect.createEffect`) — Nomads en-Kor's {0} made one per activation, and the operator,
 * 2026-10-23: *"i wouldn't want them to show in the command zone anyway"*.
 */
function drawnInCommand(state: WireState, id: number): boolean {
  const card = state.get(deltaKey(DELTA_TYPE.card, id));
  if (boolOf(card, 'IsEmblem')) return false;
  if (enumOf(card, 'GamePieceType') !== 'EFFECT') return true;
  const piece = /^t:([^|]+)/.exec(strOf(currentFace(state, id), 'ImageKey') ?? '')?.[1];
  return piece !== undefined && DESIGNATIONS.has(piece);
}

/** Forge's emblem name, `Emblem — Sorin, Lord of Innistrad`, to the card that made it. */
const EMBLEM_NAME = /^Emblem\s*[—–-]\s*/;

/** The emblems in a player's `Command` zone — a commander or a non-emblem effect card there is not one. */
function readEmblems(state: WireState, player: WireObject | undefined, printedPT: PrintedPTIndex): BoardEmblem[] {
  const out: BoardEmblem[] = [];
  for (const id of idsOf(player, 'Command')) {
    if (!boolOf(state.get(deltaKey(DELTA_TYPE.card, id)), 'IsEmblem')) continue;
    const c = toBoardCard(state, id, printedPT);
    if (c === null || c.hidden === true) continue;
    const source = c.card.name.replace(EMBLEM_NAME, '');
    // The server draws an emblem with its source's art: the medallion's, never the emblem's own face.
    const { scryfallId, ...card } = c.card;
    out.push({ id, source, text: c.abilityText ?? c.card.name, card, ...(scryfallId === undefined ? {} : { scryfallId }) });
  }
  return out;
}

export interface StackEntry {
  id: number;
  description: string;
  /**
   * The CardView the item came from. Forge names a spell on the stack by its
   * card, so this is the id `setSelectables` uses when the item is a target.
   */
  sourceCardId: number | null;
  sourceName: string | null;
  /** The source card's full face, so the stack can draw its art. Null when the item names no card. */
  sourceCard: DraftCard | null;
  /** This seat's wire names no source card (`BoardCard.hidden`) — a face-down spell of theirs: drawn as its back. */
  sourceHidden?: boolean;
  /**
   * An ability's own words, for its chip: `abilityTextOf` — never `description`'s stack-instance
   * notes (its targets, the object that triggered it). Absent on an entry typed out by hand: the
   * chip reads `description` then.
   */
  abilityText?: string;
  controllerName: string | null;
  isAbility: boolean;
  /**
   * Wave 33 agreed shape 2: this item's targets, from `StackItemView`'s own
   * `TargetCards` / `TargetPlayers` (`TrackableProperty.java:225-226`, both set
   * from `SpellAbilityStackInstance.getTargetChoices()` — `StackItemView.java`,
   * `updateTargetCards`/`updateTargetPlayers`) and from every `SubInstance`
   * under it (`subInstanceChain`): a modal spell's chosen modes target from
   * there, never from the item itself. Each id once; both cross as the same
   * `list`-of-`int` shape every other entity collection does (`readIds`),
   * empty when the item targets nothing of that kind — never missing.
   *
   * **Not how a Stifle-like ability is targeted.** Forge's own targeting for
   * "counter target activated or triggered ability" does not use these at
   * all: `TargetSelection.chooseCardFromStack` (`forge-gui/.../player/TargetSelection.java:299-342`)
   * asks a GENERIC list-choice (`getGui().one`/`oneOrNone`) over the
   * `StackItemView`s themselves, which is one of Forge's own prompts, not a
   * `setSelectables` card offer. So `interaction.selectable` never contains a
   * stack item id for this purpose, and clicking a stack entry can never BE
   * that answer; these two fields exist for drawing an ARROW from a resolved
   * target (shape 2's stated purpose — G's lane), not for making an entry
   * clickable.
   *
   * OPTIONAL for the same reason `BoardPlayer.manaPool` is: `toBoardView`
   * always sets both, and a `StackEntry` typed out by hand in a suite testing
   * something else (`inspect/index.test.ts`) need not restate the wire.
   * Absent means "nothing known", which draws no arrow — the same answer an
   * empty list gives.
   */
  targetCardIds?: readonly number[];
  targetPlayerIds?: readonly number[];
  /**
   * Wave 36 T8, the operator's own words: *"Alice · Lightning Bolt → Bob"* —
   * the stack's one line names its target. This is `targetCardIds` /
   * `targetPlayerIds` ABOVE, resolved to the names the board already knows
   * (a target card's name off the same wire `toBoardCard` reads any other
   * card by, a target player's off the same seat-identity-aware name
   * `BoardPlayer.name` carries) and joined, so `Board.tsx` draws a name and
   * never an id. Several targets join with a comma; no target is `null`,
   * never a drawn "→" with nothing after it.
   *
   * OPTIONAL for the same reason the two id lists above are: a `StackEntry`
   * typed out by hand (Q18's test, this file) need not restate the wire.
   */
  targetLabel?: string | null;
  /**
   * Wave 49 §A — the OTHER stack item this item targets, when its target is
   * itself a spell or ability on the stack (a counterspell, "counter target
   * activated or triggered ability"). NOT read from `targetCardIds`/
   * `targetPlayerIds` above: both read EMPTY for this exact case — Forge's
   * `TargetChoices` can hold a bare `SpellAbility`, which fails both
   * collections' runtime-type filter (confirmed against the real jar,
   * `scenario-w46-b-counterspell.jvm.test.ts`). This is `AdaptOptions.
   * stackTargetSpells`, keyed by this item's own id — the bridge's wire
   * fact, true for every seat. `live/placed.ts` draws the arc straight off
   * this field now (wave 64/J6); `match.ts`'s `stackTargetArcs` was the
   * CASTER's own client-side pairing, claimed before this wire fact caught
   * up, and `gestures/auto-targets.ts`'s `stackTargetArrows` was the one
   * reader that unioned the two — both deleted (wave 64/J6), dead with no
   * caller left once `placed.ts` took over drawing the arc.
   *
   * `null` when the item targets nothing on the stack, or when no
   * `stackTargetSpells` map was supplied at all. OPTIONAL for the same
   * reason `targetCardIds`/`targetPlayerIds` above are: `toBoardView` always
   * sets it, and a `StackEntry` typed out by hand in a suite testing
   * something else need not restate the wire. Absent and `null` both mean
   * "nothing on the stack" alike.
   */
  targetStackItemId?: number | null;
  /**
   * The cards that set this trigger off, when they are not its own card (`AdaptOptions.stackTriggeredBy`,
   * a pending trigger's own `triggeredBy`): the attacker a "whenever a creature attacks" trigger acts on
   * without targeting it. Two such triggers are otherwise the same chip twice (the operator, 2026-11-09,
   * on Jace, Architect of Thought's +1 meeting two attackers); `live/placed.ts` points each at its own.
   * Empty for anything else. OPTIONAL like `targetCardIds`.
   */
  triggeredByCardIds?: readonly number[];
  /**
   * A trigger Forge has collected and not yet put on the stack (`BoardView.pendingTriggers`):
   * drawn as its chip already, waiting. Its `id` is the trigger's ability id negated, so it never
   * meets a stack id.
   */
  pending?: true;
  /** The waiting trigger whose target question is open. */
  current?: true;
}

/**
 * One hit of damage on a card, as Forge dealt it (`PlayBridge.java`'s `damage`, beside the frame that
 * shows what it did). `seq` rises across a match and never repeats, so a view's newest hits are the
 * ones above the last `seq` already drawn. `sourceId` is null when Forge named no source or this
 * seat may not see it.
 */
export interface DamageHit {
  readonly seq: number;
  readonly cardId: number;
  readonly sourceId: number | null;
  readonly amount: number;
}

/**
 * One hit of damage on a player, as Forge dealt it (`PlayBridge.java`'s `faceDamage`): numbered with
 * the hits on cards (`DamageHit.seq`), so the two read in the order Forge dealt them. `combat` is
 * Forge's own word that it was combat damage.
 */
export interface FaceHit {
  readonly seq: number;
  readonly playerId: number;
  readonly sourceId: number | null;
  readonly amount: number;
  readonly combat: boolean;
}

/** Why a permanent went to its graveyard, as Forge says it (`PlayBridge.java`'s `deaths`, the fork's `GameEventCardDied.Cause`). */
export type DeathCause = 'DESTROYED' | 'LETHAL_DAMAGE' | 'DEATHTOUCH' | 'ZERO_TOUGHNESS' | 'STATE_RULE' | 'SACRIFICED';

export interface BoardView {
  seq: number;
  title: string;
  /**
   * Each seat Forge plays by a name the board no longer shows it by (a replay's people as they are now,
   * a room name changed since the game began): Forge's words still say the old one. Absent: none.
   */
  seatRenames?: readonly SeatRename[];
  turn: number;
  /** `PhaseType` constant name, e.g. `MAIN1`. `null` before the first turn. */
  phase: string | null;
  phaseLabel: string;
  activePlayerId: number | null;
  /** Viewer first, then the others in the game's own order. */
  players: BoardPlayer[];
  /** Top of the stack first. */
  stack: StackEntry[];
  /**
   * The triggers waiting to go on the stack, each as the entry it will be (`pending`). OPTIONAL like
   * `combat`: `toBoardView` always sets it.
   */
  pendingTriggers?: StackEntry[];
  /**
   * Forge's `CombatView`, one entry per attacking band, and empty outside
   * combat. OPTIONAL like `BoardCard`'s late fields: `toBoardView` always sets
   * it, and a view typed out by hand in another suite need not.
   */
  combat?: CombatBand[];
  gameOver: boolean;
  /** Ids a zone named whose object never arrived. A non-empty list is a bug upstream. */
  missingCardIds: number[];
  /** The latest damage hits (`DamageHit`), oldest first: what `live/numbers.ts` draws as hits. Absent on a view typed out by hand. */
  hits?: readonly DamageHit[];
  /** The latest damage hits on players (`FaceHit`), oldest first. Absent on a view typed out by hand. */
  faceHits?: readonly FaceHit[];
  /** Why the permanents that died lately died (`DeathCause`), by card id. Absent on a view typed out by hand, or from a Forge too old to say. */
  deathCauses?: ReadonlyMap<number, DeathCause>;
  /**
   * AE27 — stack item ids that left the stack lately not by resolving cleanly (a direct counter or a
   * fizzle). Absent on a view typed out by hand, or from a Forge too old to say.
   */
  counteredStackItems?: ReadonlySet<number>;
}

/**
 * The player drawn at the bottom (`isViewer`): this seat's own, or for a watcher the side it chose
 * (`match.ts`'s `viewerPlayerIdOf`; the front page's card, whose turn it is). For every window that may act this is the seat's own player.
 */
export function viewerOf(view: BoardView | null | undefined): BoardPlayer | undefined {
  return view?.players.find((p) => p.isViewer);
}

/** The seat whose side of the table draws `cardId` — on its battlefield, in its graveyard, exile or shown hand — or undefined. */
export function seatOfCard(view: BoardView | null | undefined, cardId: number): BoardPlayer | undefined {
  return view?.players.find((p) => [p.battlefield, p.graveyard, p.exile, p.hand ?? []].some((zone) => zone.some((c) => c.id === cardId)));
}

/** The player drawn at the top: the other side of a two-player table. */
export function opponentOf(view: BoardView | null | undefined): BoardPlayer | undefined {
  return view?.players.find((p) => !p.isViewer);
}

/** Who a band attacks: a player, or a planeswalker or battle (a card). */
export interface CombatDefender {
  kind: 'card' | 'player';
  id: number;
}

/**
 * One attacking band, read off `DeltaPacket.CombatData` (`forge-wire/src/tier-c.ts`).
 *
 * Forge's other blocker list, `blk`, is not read: `GameView.updateCombat`
 * (`GameView.java:216-235`) sends it only once `AttackingBand.isBlocked()` is
 * set, after declare-blockers has resolved (`Combat.java:677-679`), and then it
 * is the same list `pblk` has carried all along.
 */
export interface CombatBand {
  attackers: number[];
  defender: CombatDefender;
  /**
   * Forge's live assignment, `combat.getBlockers(band)` in every frame, while
   * `InputBlock` runs and after —
   * `AttackersWithPlannedBlockers`/`BandsWithPlannedBlockers`
   * (`TrackableProperty.java:237-238`), flattened band-wise into the wire's
   * `pblk` by the fork's own `DeltaSyncManager.combatViewToCombatData`
   * (`DeltaSyncManager.java:401-461`). OPTIONAL like `BoardCard`'s late
   * fields: `toBoardView` always sets it, and a band typed out by hand in
   * another suite need not.
   */
  plannedBlockers?: number[];
}

export interface AdaptOptions {
  viewerPlayerId: number;
  /** Where a card's PRINTED power/toughness is looked up. Defaults to `POOL_PRINTED_PT`. */
  printedPT?: PrintedPTIndex;
  /**
   * Every seat's watchparty character, keyed by Forge PLAYER id — item 4, wave
   * 29 §A.6-8. Absent (the fixture path's default) draws every seat with the
   * generated bust, exactly as before this wave. A live match supplies it from
   * `LiveMatch.avatarByPlayerId` (`live/match.ts`'s `adoptSeats`), and a
   * player id this map does not hold is the safe, common case — a seat with no
   * avatar — not an error.
   */
  avatarByPlayerId?: ReadonlyMap<number, string>;
  /** Every seat holder's picture and cosmetics, keyed like {@link avatarByPlayerId} (`LiveMatch.lookByPlayerId`). */
  lookByPlayerId?: ReadonlyMap<number, Look>;
  /** The face of the seat nobody holds (`LiveMatch.unclaimedAvatar`), for the one player no seat in `seated` names. */
  unclaimed?: { avatarId: string; seated: ReadonlySet<number> };
  /**
   * Every seat's display name, keyed by Forge PLAYER id — wave 31 §A.1, agreed
   * shape 2 (`SeatIdentity.name`, absent when unknown, on `forge:seats`). A live
   * match fills it the way it fills `avatarByPlayerId`; a player id this map does
   * not hold (or holds a blank for) keeps what Forge calls the player, which is
   * what the board showed before the names went in.
   */
  nameByPlayerId?: ReadonlyMap<number, string>;
  /** Every player's chess clock, keyed by Forge PLAYER id (`LiveMatch.clockByPlayerId`). Absent: no clock. */
  clockByPlayerId?: ReadonlyMap<number, PlayerClock>;
  /**
   * Wave 49 §A — `PlayBridge.java`'s own `stackTargetSpells` wire fact
   * (`../fold.ts`'s `FoldResult.stackTargetSpells`), a `fromId → toId` map
   * read onto each `StackEntry.targetStackItemId` below. A live match
   * supplies it from `LiveMatch.stackTargetSpells`; absent (the fixture
   * path's default) leaves every entry's `targetStackItemId` `null`, exactly
   * as before this wave.
   */
  stackTargetSpells?: ReadonlyMap<number, number>;
  /** `PlayBridge.java`'s `stackTriggeredBy` (`../fold.ts`), read onto each `StackEntry.triggeredByCardIds`. */
  stackTriggeredBy?: ReadonlyMap<number, readonly number[]>;
  /** `PlayBridge.java`'s `pendingTriggers` (`../fold.ts`), read onto `BoardView.pendingTriggers`. */
  pendingTriggers?: PendingTriggers;
  /** `PlayBridge.java`'s `waitingEffects` (`../fold.ts`), read onto each battlefield source's `BoardCard.waiting`. */
  waitingEffects?: WaitingEffects;
  /** `PlayBridge.java`'s `tokenSources` (`../fold.ts`), read onto each battlefield token's `BoardCard.createdBy`. */
  tokenSources?: ReadonlyMap<number, number>;
  /** `PlayBridge.java`'s `keywordSources` (`../fold.ts`), read onto each battlefield card's `BoardCard.grantedBy`. */
  keywordSources?: KeywordSources;
  /** `PlayBridge.java`'s `effectSources` (`../fold.ts`): a chip whose source is an effect card is shown as the card that made it. */
  effectSources?: ReadonlyMap<number, number>;
  /** `PlayBridge.java`'s `cantBlock` (`../fold.ts`), read onto each battlefield creature's `BoardCard.cantBlock`. */
  cantBlock?: ReadonlySet<number>;
  /** `PlayBridge.java`'s `printedTypes` (`../fold.ts`): each changed permanent's printed card, read onto its `BoardCard.changedFrom`. */
  printedTypes?: ReadonlyMap<number, PrintedCard>;
  /**
   * `PlayBridge.java`'s `printedPT` (`../fold.ts`): each battlefield creature whose numbers are not its
   * printed ones, with Forge's own printed base — read onto its `BoardCard.printed` over `printedPT`'s
   * table, which knows only the drafted cube's cards.
   */
  printedPTs?: ReadonlyMap<number, { power: number; toughness: number }>;
  /**
   * `PlayBridge.java`'s `lifePaying` (`../fold.ts`): life a player has committed to an open payment
   * that Forge takes only when the whole cost is paid. Taken off that player's `BoardPlayer.life`
   * now, so each press shows, and a cancelled payment gives it back.
   */
  lifePaying?: ReadonlyMap<number, number>;
  /** `PlayBridge.java`'s `conditionMet` (`../fold.ts`), read onto each card's `BoardCard.conditionMet`: the bridge names the cards in every zone the board draws (hand, battlefield, graveyard, exile) whose condition works there. */
  conditionMet?: ReadonlySet<number>;
  /** The latest damage hits (`live/match.ts`'s `hits`), carried onto `BoardView.hits` as they are. */
  hits?: readonly DamageHit[];
  /** The latest damage hits on players (`live/match.ts`'s `faceHits`), carried onto `BoardView.faceHits` as they are. */
  faceHits?: readonly FaceHit[];
  /** Why recent deaths happened (`live/match.ts`'s `deathCauses`), carried onto `BoardView.deathCauses` as they are. */
  deathCauses?: ReadonlyMap<number, DeathCause>;
  /**
   * AE27 — stack item ids that left the stack lately NOT by resolving cleanly: a direct counter or a
   * fizzle, journaled the same way as `deathCauses` (`PlayBridge.java`'s `EffectJournal`,
   * `live/match.ts`'s `counteredStackItems`), carried onto `BoardView.counteredStackItems` as they
   * are. `live/placed.ts` is the one reader: it decides the crack-and-fade from this set, never from
   * guessing at a drawn pairing alone.
   */
  counteredStackItems?: ReadonlySet<number>;
  /**
   * The cards the seat's open decision shows: the card Forge's current prompt names
   * (`showPromptMessage`'s third argument — a scry 1 asks Top or Bottom of ONE card,
   * `PlayerControllerHuman.willPutCardOnTop`, :1089-1099) and every card an open ask names (a scry's
   * order, a fate seal's choice). Those are the decision's, never a known top on the board.
   */
  promptCards?: ReadonlySet<number>;
  /**
   * The keywords continuous effects give the viewer's held cards, by card id, as Forge writes them
   * (the bridge's `heldChanges` `grants`): a storm a held instant would be cast with under Ral,
   * Crackling Wit's emblem counts as the hand holding a Storm card ({@link BoardPlayer.storm}).
   */
  heldGrants?: ReadonlyMap<number, readonly string[]>;
  /** A watcher's screen, not a seat's: it holds no hand, and like every player but the attacker, it sees an attack once it is locked in. */
  watcher?: boolean;
  /** This screen has already seen this Declare Attackers step's attack locked in ({@link attackLockedIn}). */
  attackLocked?: boolean;
}

/**
 * Whether Declare Attackers' attack is locked in, by what this one state shows. Priority alone cannot
 * say: the defender held it last in Beginning of Combat, keeps it on the wire while the attacker picks,
 * and holds it again once the attacker passes. What the OK moves is the attacker's priority
 * (`PhaseHandler` gives it only once the declaration is done) and the attackers' tap, in one delta; a
 * tapped creature cannot be picked, so a tapped attacker is a locked one. A vigilant attack taps
 * nothing, so a screen keeps what it saw for the rest of the step (`match.ts`'s `attackLocked`).
 */
export function attackLockedIn(players: readonly BoardPlayer[]): boolean {
  return players.some((p) => (p.isActive && p.hasPriority) || p.battlefield.some((c) => c.attacking && c.tapped));
}

// ── what a card's printed power and toughness are ───────────────────────────

/** Printed P/T by card name, lower-cased. A name it does not hold has no base. */
export type PrintedPTIndex = ReadonlyMap<string, { power: number; toughness: number }>;

/**
 * A printed-P/T index over anything shaped like our card data.
 *
 * Keyed by NAME alone, not name + set: a printing does not change a creature's
 * printed P/T, and Forge names a printing our tables often do not have. Only
 * rows whose power AND toughness are integers are kept — `*` and `1+*` are real
 * values in `pool.json` and they are not numbers, so those cards have no base
 * and `boardPT` draws them plain.
 */
export function printedPTIndex(
  cards: readonly { name?: unknown; power?: unknown; toughness?: unknown }[],
): PrintedPTIndex {
  const index = new Map<string, { power: number; toughness: number }>();
  for (const card of cards) {
    if (typeof card.name !== 'string') continue;
    const power = Number.parseInt(String(card.power), 10);
    const toughness = Number.parseInt(String(card.toughness), 10);
    if (String(card.power) !== String(power) || String(card.toughness) !== String(toughness)) continue;
    const key = card.name.trim().toLowerCase();
    if (!index.has(key)) index.set(key, { power, toughness });
  }
  return index;
}

/**
 * Every printed P/T the browser knows: the drafted cube's own pool.
 *
 * This is the whole of the coverage and the limit is deliberate — the wire
 * carries no printed base at all (see the header), and inventing a base for a
 * card nobody wrote down would paint an ordinary creature blue.
 */
export const POOL_PRINTED_PT: PrintedPTIndex = printedPTIndex(
  (poolData as { cards: { name: string; power?: string; toughness?: string }[] }).cards,
);

// ── reading tagged values ───────────────────────────────────────────────────

/**
 * `CombatView`: parallel lists, `def` as `[marker, id]` with 0 = card,
 * 1 = player, `pblk` the live blockers — see {@link CombatBand} for why `blk`
 * is not read.
 */
function readCombat(game: WireObject | undefined): CombatBand[] {
  const raw = prop(game, 'CombatView');
  if (raw === undefined || raw.t !== 'combat') return [];
  const v = raw as Extract<Tagged, { t: 'combat' }>;
  return v.atk.map((attackers, i) => {
    const [marker, id] = v.def[i]!;
    return {
      attackers,
      defender: { kind: marker === 0 ? 'card' : 'player', id },
      plannedBlockers: v.pblk[i] ?? [],
    };
  });
}

/**
 * A single entity reference: one int id, or `null`. Forge's `-1` is "nothing"
 * (`resolveFromNetwork` skips it), and so is a value of any other shape.
 */
function readEntityId(obj: WireObject | undefined, name: string): number | null {
  const v = prop(obj, name);
  if (v === undefined || (v.t !== 'int' && v.t !== 'long') || typeof v.v !== 'number') return null;
  return v.v === -1 ? null : v.v;
}

/**
 * `ManaAtom`'s byte → our letter (`ManaAtom.java:7-12`). **32, not 0, is
 * colourless**: `PlayerView.updateMana` walks `ManaAtom.MANATYPES`, and
 * `MagicColor.COLORLESS` — which is 0 — is a different constant that never
 * reaches this map. The committed capture's keys are exactly these six.
 */
const MANA_ATOM: ReadonlyMap<number, PoolColor> = new Map(POOL_COLORS.map((c, i) => [1 << i, c]));

/**
 * A `ManaMapType` — `{ t: 'map', v: [[byte, int], …] }` — as the pool the board
 * draws. Zero counts are dropped (Forge sends all six colours on every update),
 * an unknown key is ignored rather than guessed at, and the order is ours rather
 * than the `HashMap`'s: the capture's own iteration order is `16, 32, 1, 2, 4, 8`.
 */
function readManaPool(obj: WireObject | undefined, name: string): ManaInPool[] {
  const v = prop(obj, name);
  if (v === undefined || v.t !== 'map' || !Array.isArray(v.v)) return [];
  const counts = new Map<PoolColor, number>();
  for (const entry of v.v as unknown[]) {
    if (!Array.isArray(entry)) continue;
    const [key, value] = entry as (Tagged | null | undefined)[];
    if (key === null || key === undefined || value === null || value === undefined) continue;
    if (key.t !== 'byte' && key.t !== 'int' && key.t !== 'short') continue;
    if (value.t !== 'int' && value.t !== 'long') continue;
    if (typeof key.v !== 'number' || typeof value.v !== 'number') continue;
    const color = MANA_ATOM.get(key.v);
    if (color === undefined || value.v <= 0) continue;
    counts.set(color, (counts.get(color) ?? 0) + value.v);
  }
  return POOL_COLORS.filter((c) => counts.has(c)).map((c) => ({ color: c, count: counts.get(c)! }));
}

/**
 * A stack item and every `SubInstance` under it, in chain order. A charm's or a Command's chosen
 * modes, and any "…, then" clause, are sub-abilities: the item Forge publishes keeps only the
 * root's targets, and each further one is a `StackItemView` one link down
 * (`StackItemView.updateSubInstance`) — the chain Forge's own desktop arrows walk
 * (`TargetingOverlay.java`).
 */
function subInstanceChain(state: WireState, item: WireObject | undefined): WireObject[] {
  const chain: WireObject[] = [];
  for (let at = item; at !== undefined && !chain.includes(at); ) {
    chain.push(at);
    at = prop(at, 'SubInstance') === undefined ? undefined : state.get(deltaKey(DELTA_TYPE.stackItem, readInt(at, 'SubInstance')));
  }
  return chain;
}

// ── card faces ──────────────────────────────────────────────────────────────

/**
 * `ManaCostShard` constant → the cost token our pips draw
 * (`forge-core/.../card/mana/ManaCostShard.java`, the second constructor arg).
 * `COLORED_X` is Forge's "X paid in coloured mana"; its own label is `1`, which
 * would draw as a generic one, so it is drawn as the X it is.
 */
const SHARD_TOKEN: Record<string, string> = {
  WHITE: 'W', BLUE: 'U', BLACK: 'B', RED: 'R', GREEN: 'G', COLORLESS: 'C',
  WU: 'W/U', WB: 'W/B', UB: 'U/B', UR: 'U/R', BR: 'B/R', BG: 'B/G', RW: 'R/W', RG: 'R/G', GW: 'G/W', GU: 'G/U',
  W2: '2/W', U2: '2/U', B2: '2/B', R2: '2/R', G2: '2/G',
  CW: 'C/W', CU: 'C/U', CB: 'C/B', CR: 'C/R', CG: 'C/G',
  S: 'S', GENERIC: '1', X: 'X', COLORED_X: 'X',
  WP: 'W/P', UP: 'U/P', BP: 'B/P', RP: 'R/P', GP: 'G/P',
  BGP: 'B/G/P', BRP: 'B/R/P', GUP: 'G/U/P', GWP: 'G/W/P', RGP: 'R/G/P',
  RWP: 'R/W/P', UBP: 'U/B/P', URP: 'U/R/P', WBP: 'W/B/P', WUP: 'W/U/P',
};

/**
 * `ManaCost.serialize` → tokens. The format is the generic amount (`-1` for
 * "no cost", e.g. a land), then shard names, joined by U+0006
 * (`ManaCost.java:261`). An unknown shard name is kept verbatim — our pip
 * renders an unknown token rather than dropping it.
 */
export function manaCostTokens(serialized: string): { tokens: string[]; manaValue: number } {
  const [genericText = '-1', ...shards] = serialized.split('\u0006').filter((p) => p !== '');
  const generic = Number.parseInt(genericText, 10);
  const tokens: string[] = [];
  let manaValue = 0;
  if (generic > 0) {
    tokens.push(String(generic));
    manaValue += generic;
  }
  for (const shard of shards) {
    const token = SHARD_TOKEN[shard] ?? shard;
    tokens.push(token);
    manaValue += token === 'X' ? 0 : token.startsWith('2/') ? 2 : 1;
  }
  if (generic === 0 && shards.length === 0) tokens.push('0');
  return { tokens, manaValue };
}

const RARITY: Record<string, Rarity> = {
  BasicLand: 'common',
  Common: 'common',
  Uncommon: 'uncommon',
  Rare: 'rare',
  MythicRare: 'mythic',
  Special: 'special',
  Token: 'special',
};

/** `ColorSet` crosses as an enum name built from its letters (`BGU`, `R`, `C`). */
function colorsOf(enumName: string | null): ManaColor[] {
  if (enumName === null) return [];
  return DECK_COLORS.filter((c) => enumName.includes(c));
}

/**
 * A face's type line, in the shape Forge's own `CardType.toString` gives it:
 * a card with every creature type (Maskwood Nexus, Changeling) carries
 * `all`, not a list, and reads `(All)` after its subtypes — `(All except …)`
 * when some are excluded. Without it such a card read as printed, and its
 * type pill never showed.
 */
function typeLineOf(t: Tagged | undefined): string {
  if (t === undefined || t.t !== 'cardtype') return '';
  const ct = t as Extract<Tagged, { t: 'cardtype' }>;
  const head = [...ct.sup, ...ct.core].join(' ');
  const all = ct.all ? [ct.exc.length > 0 ? `(All except ${ct.exc.join(' ')})` : '(All)'] : [];
  const tail = [...ct.sub, ...all];
  return tail.length > 0 ? `${head} — ${tail.join(' ')}` : head;
}

/** A type line as a token's own card prints it: `Token Artifact Creature — Servo`. */
function tokenLine(token: boolean, line: string): string {
  return token ? `Token ${line}` : line;
}

function coreTypes(t: Tagged | undefined): string[] {
  return t !== undefined && t.t === 'cardtype' ? (t as Extract<Tagged, { t: 'cardtype' }>).core : [];
}

/** A `keywords` value — each keyword's `original()` text. */
function readKeywords(obj: WireObject | undefined): readonly string[] {
  const v = prop(obj, 'Keywords');
  if (v === undefined || v.t !== 'keywords' || !Array.isArray(v.v)) return [];
  return (v.v as unknown[]).filter((k): k is string => typeof k === 'string');
}

/**
 * A keyword's name: the text before any parameter.
 *
 * A keyword crosses as its own text, with any parameter after a colon
 * (`Affinity:Mountain` in the committed capture), so the token before the colon
 * is the keyword's name. This is a membership test on structured data, not a
 * match against prose.
 */
function keywordName(keyword: string): string {
  return (keyword.split(':')[0] ?? '').trim().toLowerCase();
}

/** Whether a keyword list carries this keyword (by name, lower case). */
export function hasKeyword(keywords: readonly string[] | undefined, name: string): boolean {
  return keywords?.some((k) => keywordName(k) === name) ?? false;
}

/**
 * The evergreen keywords the board draws as a tag, in this order, when the
 * card was not printed with them (`keywordTags`). Haste is not here: what it
 * changes is summoning sickness, which the board already draws.
 */
const TAGGED_KEYWORDS: readonly string[] = [
  'flying',
  'reach',
  'first strike',
  'double strike',
  'deathtouch',
  'lifelink',
  'trample',
  'menace',
  'vigilance',
  'defender',
  'hexproof',
  'indestructible',
];

/**
 * The Mana font's ability glyph (`symbols/mana.css`'s `ms-ability-*`) each keyword tag is drawn
 * as, by keyword name: every `TAGGED_KEYWORDS` entry and a held card's Flash. A keyword missing
 * here is drawn as its first two letters in the same chip (`keywordGlyph`).
 */
const KEYWORD_GLYPH: Readonly<Record<string, string>> = {
  flying: 'flying',
  reach: 'reach',
  'first strike': 'first-strike',
  'double strike': 'double-strike',
  deathtouch: 'deathtouch',
  lifelink: 'lifelink',
  trample: 'trample',
  menace: 'menace',
  vigilance: 'vigilance',
  defender: 'defender',
  hexproof: 'hexproof',
  indestructible: 'indestructible',
  flash: 'flash',
};

/** The `ms-ability-*` glyph a keyword tag wears, by Forge's word for it; undefined for none. */
export function keywordGlyph(keyword: string): string | undefined {
  return KEYWORD_GLYPH[keywordName(keyword)];
}

/**
 * Every counter glyph the Mana font draws (`symbols/mana.css`'s `ms-counter-*`, without its
 * `-print` and `-uneven` variants). Each is the lower-case name Forge gives that counter type
 * (`CounterEnumType.getName`, a keyword counter's keyword), so a counter's glyph is its own name
 * and this list is only what the font has; `adapter.test.ts` holds it to the stylesheet.
 */
export const COUNTER_GLYPHS: ReadonlySet<string> = new Set([
  'arrow', 'brick', 'charge', 'damage', 'deathtouch', 'devotion', 'doom', 'echo', 'finality', 'flame', 'flood',
  'fungus', 'goad', 'gold', 'ki', 'lore', 'loyalty', 'mining', 'minus', 'muster', 'paw', 'pin', 'plus', 'rad',
  'scream', 'shield', 'skeleton', 'skull', 'slime', 'stun', 'time', 'verse', 'void', 'vortex',
]);

/** The `ms-counter-*` glyph a counter type wears, by Forge's name for it (`+1/+1` is `plus`); undefined for none. */
export function counterGlyph(name: string): string | undefined {
  const glyph = name === '+1/+1' ? 'plus' : name === '-1/-1' ? 'minus' : name.toLowerCase();
  return COUNTER_GLYPHS.has(glyph) ? glyph : undefined;
}

/**
 * The keyword names a card's PRINTED text gives it, among the tagged ones.
 *
 * `OracleText` is the face's printed rules text: Forge sets it once, from the
 * card script's `Oracle:` line (`CardFactory.java:374`, `face.getOracleText()`),
 * and no continuous effect touches it — an aura's flying is in `Keywords` and
 * never here. A printed keyword sits on a keyword line, which is a list of
 * keywords and not a sentence: `Flying, vigilance` against `Enchanted creature
 * gets +1/+1 and has flying.` So a line counts once its reminder text is gone
 * and it does not end in a full stop, and each of its comma-separated items
 * that IS a tagged keyword's name is printed.
 */
function printedKeywordNames(oracleText: string): Set<string> {
  const printed = new Set<string>();
  for (const raw of oracleText.split(/\r?\n/)) {
    const line = raw.replace(/\([^)]*\)/g, '').trim();
    if (line === '' || line.endsWith('.')) continue;
    for (const item of line.split(/[,;]/)) {
      const name = item.trim().toLowerCase();
      if (TAGGED_KEYWORDS.includes(name)) printed.add(name);
    }
  }
  return printed;
}

/**
 * The keyword tags a card wears: each evergreen keyword it has NOW and was not
 * printed with — an aura's, an equipment's, an anthem's. The operator: *"those
 * types of written tabs should only go there if they received the effect from
 * something else."*
 *
 * NOW is Forge's CURRENT `Keywords` — the cached keywords of the face after
 * every continuous effect (`CardView.updateKeywords` runs on each change), so
 * a granted keyword is here the moment it attaches and gone when it leaves.
 * Printed is `printedKeywordNames` over the face's `OracleText`; a keyword the
 * card has printed AND granted is still printed, and wears no tag. Each tag is
 * Forge's own word for the keyword. A parameterised hexproof
 * (`Hexproof:Card.Black:black`, hexproof from) is not hexproof and gets no tag.
 */
export function keywordTags(keywords: readonly string[] | undefined, oracleText: string): string[] {
  const printed = printedKeywordNames(oracleText);
  const byName = new Map<string, string>();
  for (const k of keywords ?? []) {
    const name = keywordName(k);
    if (name === 'hexproof' && k.includes(':')) continue;
    if (!byName.has(name)) byName.set(name, (k.split(':')[0] ?? '').trim());
  }
  return TAGGED_KEYWORDS.flatMap((name) => {
    const word = byName.get(name);
    return word === undefined || printed.has(name) ? [] : [word];
  });
}

function countersOf(obj: WireObject | undefined): { name: string; count: number }[] {
  const v = prop(obj, 'Counters');
  if (v === undefined || v.t !== 'multiset' || !Array.isArray(v.v)) return [];
  return (v.v as [string, number][]).map(([name, count]) => ({ name, count }));
}

// ── hidden cards under their keeper ──────────────────────────────────────

/**
 * Every face-down card in a seat's exile that Forge says is exiled with a permanent on that seat's
 * battlefield (`ExiledWith`: Hideaway's card, under its land) names that permanent in `tuckedUnder`
 * (the operator, 2026-11-27). It stays in `exile`, where it is, so every reader of zones (sounds,
 * flights, counts) sees what Forge did; only the board's drawing puts it under its keeper
 * (`Board.tsx`'s `withTucked`). A face-up one is not tucked, nor one whose keeper is gone: Forge
 * leaves `ExiledWith` on a card after the fact (`Card.cleanupExiledWith` never updates the view).
 */
function tuckHidden(state: WireState, players: BoardPlayer[]): void {
  for (const p of players) {
    const field = new Set(p.battlefield.map((c) => c.id));
    let changed = false;
    const exile = p.exile.map((card) => {
      const view = state.get(deltaKey(DELTA_TYPE.card, card.id));
      const keeper = boolOf(view, 'Facedown') ? readEntityId(view, 'ExiledWith') : null;
      if (keeper === null || !field.has(keeper)) return card;
      changed = true;
      return { ...card, tuckedUnder: keeper };
    });
    if (changed) p.exile = exile;
  }
}

/**
 * Every battlefield permanent that holds cards gets them as {@link BoardCard.holds} (Draft Major #1: a
 * player asked to see what Agatha's Soul Cauldron and Mimic Vat hold): each face-up card in any exile
 * that Forge says is exiled with it (`ExiledWith`; a face-down one is tucked under it instead,
 * {@link tuckHidden}), then each card imprinted on it (`ImprintedCards`). A keeper no longer on a
 * battlefield holds nothing: Forge leaves `ExiledWith` behind (`tuckHidden`'s own note).
 */
function holdCards(state: WireState, players: BoardPlayer[], printedPT: PrintedPTIndex): void {
  const held = new Map<number, number[]>();
  const hold = (keeper: number, id: number): void => {
    const ids = held.get(keeper) ?? [];
    if (!ids.includes(id)) held.set(keeper, [...ids, id]);
  };
  for (const p of players)
    for (const card of p.exile) {
      const view = state.get(deltaKey(DELTA_TYPE.card, card.id));
      const keeper = boolOf(view, 'Facedown') ? null : readEntityId(view, 'ExiledWith');
      if (keeper !== null) hold(keeper, card.id);
    }
  for (const p of players) for (const card of p.battlefield) for (const id of idsOf(state.get(deltaKey(DELTA_TYPE.card, card.id)), 'ImprintedCards')) hold(card.id, id);
  if (held.size === 0) return;
  for (const p of players)
    p.battlefield = p.battlefield.map((card) => {
      const ids = held.get(card.id);
      return ids === undefined ? card : { ...card, holds: ids.map((id) => ({ id, card: known(toBoardCard(state, id, printedPT))?.card ?? null })) };
    });
}

// ── relations ────────────────────────────────────────────────────────────

/**
 * The relation properties `tier-c.ts` already types (`CardViewCollectionType`
 * except `Haunting`, which is `CardViewType` — a single id, Forge's own `-1`
 * meaning "none"). One row per kind: a card new to this table is one more
 * row, never a new per-card rule in `Relations.tsx`.
 */
const RELATION_PROPS: readonly { key: string; kind: RelationKind; single?: true }[] = [
  { key: 'HauntedBy', kind: 'hauntedBy' },
  { key: 'Haunting', kind: 'haunting', single: true },
  { key: 'EncodedCards', kind: 'encoded' },
  { key: 'MustBlockCards', kind: 'mustBlock' },
];

/** The index of the `close` that balances the `open` at `from`, or -1. */
function balancedEnd(text: string, from: number, open: string, close: string): number {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === open) depth += 1;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}

/**
 * `description` without its " (Targeting: …)" note. The bracket of objects Forge closes a trigger's
 * description with never reaches the wire: the bridge sends every stack item's description without
 * it (`PlayBridge.stackText`).
 */
function withoutTargetsNote(description: string): string {
  const out = description.trim();
  const targeting = out.indexOf(' (Targeting: ');
  const targetsEnd = targeting < 0 ? -1 : balancedEnd(out, targeting + 1, '(', ')');
  return targetsEnd > 0 ? `${out.slice(0, targeting)}${out.slice(targetsEnd + 1)}`.trim() : out;
}

/**
 * An ability's own words, for its chip on the stack. Forge's `StackItemView` carries two texts:
 *
 *   - `Description` (`TrackableProperty.Description`, `StackItemView.updateText` ←
 *     `SpellAbilityStackInstance.getStackDescription()`): the stack instance's, which for a trigger
 *     carries Forge's note of its targets — `WrappedAbility.getStackDescription` appends
 *     " (Targeting: [[Lightning Bolt (12)]])" (its closing " [Zone Changer: …]" the bridge has
 *     already taken off, `PlayBridge.stackText`);
 *   - `Key` (`TrackableProperty.Key`, `StackItemView.updateKey` ← `SpellAbility.yieldKey()`, the
 *     auto-yield key): "<card> (<id>): <text>", whose text is the trigger's own `TriggerDescription`
 *     (`WrappedAbility.yieldKey`) or the ability's own description, cost included — the card's words.
 *
 * So: `Key` past its card prefix. `Description` with its targets note taken off (and its leading
 * "<card> - ", which the chip's band already names) when there is no `Key`, or when its text was
 * never filled in — a modal trigger's "ABILITY", which also leaves "CARDNAME" in place
 * (`Trigger.toString`).
 *
 * (`m-4b9a388170c8`, Charming Prince's chip reading "When CARDNAME enters…"): the usual case
 * — Key still has the placeholder but Description was already resolved to the chosen mode's own
 * words, e.g. Kitchen Finks's "When Kitchen Finks enters, choose one — • You gain 2 life." — is not
 * the whole story. Charming Prince's own script
 * (`forge-gui/res/cardsfolder/c/charming_prince.txt:5`,
 * `TriggerDescription$ When CARDNAME enters, ABILITY`) shows the trigger sits on the stack with
 * `Description` carrying that SAME literal, unresolved text before its mode is chosen — Forge's
 * `getStackDescription()` has nothing else to say yet. So `CARDNAME` can survive in whichever text
 * this function ends up returning, `own` or `description` alike, and the fix is general rather than
 * reading `own`/`description` for it specially: substitute the source's name for every literal
 * `CARDNAME` in the text actually returned, for every card. `ABILITY` unresolved before its mode is
 * chosen is a separate, harder problem (which SpellDescription to show with nothing picked yet) that
 * this fix does not ask for.
 */
export function abilityTextOf(key: string | null, description: string, sourceName: string | null): string {
  const own = (key ?? '').replace(/^.*?\(H?\d+\): /, '').trim();
  const text =
    own !== '' && !/\b(?:ABILITY|CARDNAME)\b/.test(own)
      ? own
      : withoutTargetsNote(sourceName !== null && description.startsWith(`${sourceName} - `) ? description.slice(sourceName.length + 3) : description);
  return sourceName === null ? text : text.replace(/\bCARDNAME\b/g, sourceName);
}

/** What every text that names a card this seat may not see says: never its id, never a blank. */
export const HIDDEN_CARD_NAME = 'Hidden card';

/**
 * A card's own current name, off its face first and its view second — or
 * `null` when this seat's wire carries none (or a blank one): the server's
 * visibility layer (`games/magic/server/src/play/visibility.ts`) withholds every
 * name of a card this seat may not see — a face-down exile, an opponent's
 * hand — and an id it was never sent anything for is the same case.
 */
function wireName(view: WireObject | undefined, face: WireObject | undefined): string | null {
  const name = strOf(face, 'Name') ?? strOf(view, 'Name');
  return name === null || name.trim() === '' ? null : name;
}

/**
 * A card's name for a text that refers to it — a relation pill, a stack
 * target — read off the same two wire objects `toBoardCard` reads, but never
 * through `toBoardCard` itself: haunt is symmetric (a creature's `HauntedBy`
 * names the sorcery that haunts it, and that sorcery's own `Haunting` names
 * the creature right back), so building the OTHER card's full `BoardCard` —
 * which computes its own relations in turn — would recurse forever.
 */
/** A seat as Forge names it in its own words, and as the board shows it. */
export interface SeatRename {
  forge: string;
  shown: string;
}

const NO_RENAMES = (text: string): string => text;

/**
 * Forge's words with each seat's name in them read as the board shows that seat (`BoardView.seatRenames`):
 * a whole name only, never one inside another ("Player 8" in "Player 80583"), and every name at once, so
 * one seat's new name is never read again as another's old one.
 */
export function seatRenamer(renames: readonly SeatRename[] | undefined): (text: string) => string {
  if (renames === undefined || renames.length === 0) return NO_RENAMES;
  const shown = new Map(renames.map((r) => [r.forge, r.shown]));
  const names = [...shown.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  return (text) => text.replace(pattern, (name) => shown.get(name) ?? name);
}

/** A player's name as Forge's own `PlayerView` has it, for a reader with no seat names to hand. */
function wirePlayerName(state: WireState, pid: number): string {
  return strOf(state.get(deltaKey(DELTA_TYPE.player, pid)), 'Name') ?? `player ${pid}`;
}

function nameOfCard(state: WireState, id: number): string {
  const view = state.get(deltaKey(DELTA_TYPE.card, id));
  return wireName(view, view === undefined ? undefined : shownFace(state, id, view, false)) ?? HIDDEN_CARD_NAME;
}

/**
 * The face a card is read off: its current one — except a face-down card off
 * the battlefield that this seat may look at (Hideaway's exile, to the player
 * who exiled it). Forge's face-down face carries no name; the card itself is
 * its Original face (`CardStateName.Original`, ordinal 0), which the server
 * sends only to a seat Forge lets look (`PlayerMayLook`). On the battlefield
 * the face-down face is what is in play (a morph's 2/2), so it stays.
 */
function shownFace(state: WireState, id: number, view: WireObject, onBattlefield: boolean): WireObject | undefined {
  const current = currentFace(state, id);
  if (onBattlefield || !boolOf(view, 'Facedown') || wireName(view, current) !== null) return current;
  return state.get(cardStateKey(id, 0)) ?? current;
}

/**
 * Every relation this card's `view` carries, generically — `RELATION_PROPS`
 * is the whole rule. Empty for a kind with nothing (never a drawn
 * placeholder), and the whole array is empty for a card with no relation at
 * all, which is every card most of the time.
 */
function readRelations(state: WireState, view: WireObject | undefined): BoardCardRelation[] {
  const out: BoardCardRelation[] = [];
  for (const { key, kind, single } of RELATION_PROPS) {
    const relIds = single === true ? ((): number[] => {
      const one = readEntityId(view, key);
      return one === null ? [] : [one];
    })() : idsOf(view, key);
    if (relIds.length === 0) continue;
    out.push({ kind, ids: relIds, names: relIds.map((relId) => nameOfCard(state, relId)) });
  }
  return out;
}

// ── choices ─────────────────────────────────────────────────────────────

/**
 * Every choice property Forge's `CardView` tracks (`TrackableProperty.java`,
 * set by `CardView.updateChosen*`/`updateNamedCard`/`updateSector`…), with how
 * its value crosses the wire (`tier-c.ts`). A choice Forge adds is one more row
 * here, never a per-card rule in the board.
 */
const CHOICE_PROPS: readonly { key: string; kind: ChoiceKind; read: 'str' | 'strs' | 'enum' | 'player' | 'cards' }[] = [
  { key: 'ChosenColors', kind: 'color', read: 'strs' },
  { key: 'ChosenType', kind: 'type', read: 'str' },
  { key: 'ChosenType2', kind: 'type', read: 'str' },
  { key: 'NotedTypes', kind: 'notedType', read: 'strs' },
  { key: 'NamedCard', kind: 'card', read: 'strs' },
  { key: 'ChosenCards', kind: 'chosenCard', read: 'cards' },
  { key: 'ChosenPlayer', kind: 'player', read: 'player' },
  { key: 'ProtectingPlayer', kind: 'protector', read: 'player' },
  { key: 'ChosenNumber', kind: 'number', read: 'str' },
  { key: 'ChosenMode', kind: 'mode', read: 'str' },
  { key: 'ChosenDirection', kind: 'direction', read: 'enum' },
  { key: 'ChosenEvenOdd', kind: 'evenOdd', read: 'enum' },
  { key: 'Sector', kind: 'sector', read: 'str' },
];

// ── states ──────────────────────────────────────────────────────────────

/**
 * Every live state of a permanent Forge tracks as a number on its `CardView` (`TrackableProperty.java`)
 * that the board draws as a mark. `on` is Forge's own rule for which cards the property means
 * anything on — Forge sends some to every card (`Card.java` sets `ClassLevel` to 1 on each one it
 * makes) and draws them only where it applies (`CardView.updateMarkerText`: a Class on the
 * battlefield). `max`, when Forge's card names the top, reads it off the face's keywords. A state
 * Forge adds is one more row here, never a per-card rule in the board.
 */
const STATE_PROPS: readonly {
  key: string;
  kind: StateKind;
  on: (face: WireObject | undefined) => boolean;
  max?: (keywords: readonly string[]) => number | undefined;
}[] = [
  // `Card.isClassCard` is the Class subtype; each level past the first is one `Class:<level>:…` keyword.
  { key: 'ClassLevel', kind: 'classLevel', on: (face) => subtypes(face).includes('Class'), max: (keywords) => topParam(keywords, 'class') },
];

/** A face's subtypes, as Forge's `CardType` sends them. */
function subtypes(face: WireObject | undefined): readonly string[] {
  const t = prop(face, 'Type');
  return t !== undefined && t.t === 'cardtype' ? (t as Extract<Tagged, { t: 'cardtype' }>).sub : [];
}

/** The largest first parameter of the keywords named `name` (`Class:3:…` → 3); undefined when it has none. */
function topParam(keywords: readonly string[], name: string): number | undefined {
  const params = keywords.filter((k) => keywordName(k) === name).map((k) => Number.parseInt(k.split(':')[1] ?? '', 10));
  const known = params.filter((n) => Number.isFinite(n));
  return known.length > 0 ? Math.max(...known) : undefined;
}

/** Every state this card's `view` carries that applies to its `face`, generically — `STATE_PROPS` is the whole rule. */
function readStates(view: WireObject | undefined, face: WireObject | undefined, keywords: readonly string[]): BoardCardState[] {
  return STATE_PROPS.flatMap(({ key, kind, on, max }): BoardCardState[] => {
    if (prop(view, key) === undefined || !on(face)) return [];
    const top = max?.(keywords);
    return [{ kind, value: readInt(view, key), ...(top !== undefined && { max: top }) }];
  });
}

/** A `StringListType` value's strings (`{ t: 'list', v: [{ t: 'str', v }] }`). */
function readStrs(obj: WireObject | undefined, name: string): string[] {
  const v = prop(obj, name);
  if (v === undefined || v.t !== 'list' || !Array.isArray(v.v)) return [];
  return (v.v as (Tagged | null)[]).flatMap((item) => (item !== null && item.t === 'str' && typeof item.v === 'string' ? [item.v] : []));
}

/** Forge's colour names are lower-case (`MagicColor.Constant`); the board says them as words. */
const capitalised = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Every choice this card's `view` carries, generically — `CHOICE_PROPS` is the
 * whole rule. A blank value is Forge's "nothing chosen" (a cleared
 * `ChosenNumber` is `""`), never a drawn empty tag.
 */
function readChoices(state: WireState, view: WireObject | undefined, playerName: (pid: number) => string): BoardCardChoice[] {
  const out: BoardCardChoice[] = [];
  for (const { key, kind, read } of CHOICE_PROPS) {
    const raw = ((): string[] => {
      switch (read) {
        case 'str':
          return [strOf(view, key) ?? ''];
        case 'strs':
          return readStrs(view, key);
        case 'enum':
          return [enumOf(view, key) ?? ''];
        case 'player': {
          const pid = readEntityId(view, key);
          return pid === null ? [] : [playerName(pid)];
        }
        case 'cards':
          return idsOf(view, key).map((cid) => nameOfCard(state, cid));
      }
    })();
    const values = raw.map((v) => v.trim()).filter((v) => v !== '');
    if (values.length > 0) out.push({ kind, values: kind === 'color' ? values.map(capitalised) : values });
  }
  return out;
}

/**
 * Forge's live `AbilityText` (`CardStateView.getAbilityText`, the same face
 * `OracleText` reads off), with the gray reminder-text markup
 * `Card.getAbilityText` writes stripped back to plain text. That markup is
 * real on this bridge: `HostedMatch.startGame` sets
 * `GameRules.useGrayText()` from `ForgePreferences.UI_GRAY_INACTIVE_TEXT`,
 * whose own default is `"true"` (`forge-gui/src/main/java/forge/gamemodes/
 * match/HostedMatch.java:83`, `.../localinstance/properties/
 * ForgePreferences.java:111`), so the wire value really can read
 * `<span style="color:gray;">…</span>` — this is the one place that reads it
 * as text, never as markup `CardTile`/`RulesText` would have to parse.
 * `null` for a blank value, same as `oracleText`'s own CRLF normalisation.
 */
function readAbilityText(face: WireObject | undefined): string | null {
  const raw = strOf(face, 'AbilityText');
  if (raw === null) return null;
  const text = raw.replace(/<[^>]*>/g, '').replace(/\r\n?/g, '\n').trim();
  return text === '' ? null : text;
}

/** One face state as a card: what `CardTile` draws for it. `hidden` withholds its art. */
function faceCard(id: number, face: WireObject | undefined, name: string, hidden: boolean): DraftCard {
  const cost = prop(face, 'ManaCost');
  const { tokens, manaValue } =
    cost !== undefined && cost.t === 'manacost' && typeof cost.v === 'string'
      ? manaCostTokens(cost.v)
      : { tokens: [], manaValue: 0 };
  const type = prop(face, 'Type');
  const core = coreTypes(type);
  const card: DraftCard = {
    cardId: `w${id}`,
    name,
    manaCost: tokens,
    manaValue,
    colors: colorsOf(enumOf(face, 'Colors')),
    typeLine: typeLineOf(type),
    // Forge writes CRLF; CardTile splits on LF and drops empty lines.
    oracleText: (strOf(face, 'OracleText') ?? '').replace(/\r\n?/g, '\n'),
    setCode: strOf(face, 'SetCode') ?? '',
    collectorNumber: '',
    rarity: RARITY[enumOf(face, 'Rarity') ?? ''] ?? 'special',
  };
  const scryfallId = hidden ? null : strOf(face, 'ScryfallId');
  if (scryfallId !== null) card.scryfallId = scryfallId;
  if (core.includes('Creature')) {
    card.power = String(readInt(face, 'Power'));
    card.toughness = String(readInt(face, 'Toughness'));
  }
  if (core.includes('Planeswalker')) card.loyalty = strOf(face, 'Loyalty') ?? '0';
  return card;
}

/**
 * The face states Forge sends beside a card's current one: a split card's halves, left then right, then
 * the other side (a split card's is one of its halves, `Card.getAlternateStateName`, so it adds none).
 */
const OTHER_FACE_STATES = ['LeftSplitState', 'RightSplitState', 'AlternateState'] as const;

/** `CardStateName` ordinals (`forge-core/.../card/CardStateName.java`) of the faces printed on the card's one image. */
const LEFT_SPLIT = 5;
const RIGHT_SPLIT = 6;
const SECONDARY = 7;

/**
 * The part of the card's image the face in state `v` is printed in: a split card's half (an aftermath
 * card's, when its second half has Aftermath), an adventure's spell. Undefined for any other face — a
 * transformed or modal double-faced card's back is a whole card.
 */
function facePartOf(state: WireState, id: number, view: WireObject, v: number): FacePart | undefined {
  if (v === SECONDARY) return 'adventure';
  if (v !== LEFT_SPLIT && v !== RIGHT_SPLIT) return undefined;
  const aftermath = hasKeyword(readKeywords(state.get(cardStateKey(id, readInt(view, 'RightSplitState', -1)))), 'aftermath');
  if (v === LEFT_SPLIT) return aftermath ? 'aftermath-top' : 'split-left';
  return aftermath ? 'aftermath-bottom' : 'split-right';
}

/**
 * A card's faces other than `shown`, as cards — `DraftCard.faces`: a transformed card's front (Fable
 * of the Mirror-Breaker under Reflection of Kiki-Jiki), a modal double-faced card's back, a split
 * card's halves, an adventure. Read off the face states Forge sends beside the current one
 * (`AlternateState`, `LeftSplitState`, `RightSplitState`). A face with no name on this seat's wire is
 * one it may not see and is left out; a face-down card has none to show at all. A face printed on
 * the card's own image (a split half, an adventure) is drawn with that image, cropped to its part of
 * it; any other face without art of its own is drawn with the card's.
 */
function otherFaces(state: WireState, id: number, view: WireObject, shown: DraftCard): TileCard[] {
  if (boolOf(view, 'Facedown')) return [];
  const out: TileCard[] = [];
  const seen = new Set([shown.name]);
  for (const key of OTHER_FACE_STATES) {
    const v = readInt(view, key, -1);
    if (v < 0) continue;
    const face = state.get(cardStateKey(id, v));
    const name = strOf(face, 'Name');
    if (name === null || name.trim() === '' || seen.has(name)) continue;
    seen.add(name);
    const card = faceCard(id, face, name, false);
    const part = facePartOf(state, id, view, v);
    if (part !== undefined && shown.scryfallId !== undefined) {
      // Printed on the card's own image: that image, cropped to this face's part of it.
      out.push({ ...card, scryfallId: shown.scryfallId, faceCrop: part });
      continue;
    }
    if (card.scryfallId === undefined && shown.scryfallId !== undefined) card.scryfallId = shown.scryfallId;
    out.push(card);
  }
  return out;
}

/**
 * Every face of card `id` this seat may see, the one on show first — for a choice between them
 * (`prompts/lookup.ts`'s `faces`). Empty for a card this seat was sent nothing for.
 */
export function cardFaces(state: WireState, id: number): TileCard[] {
  const view = state.get(deltaKey(DELTA_TYPE.card, id));
  if (view === undefined) return [];
  const { doors, face, name } = drawnFace(state, id, view, enumOf(view, 'Zone') === 'Battlefield');
  if (name === null) return [];
  const shown = faceCard(id, face, name, false);
  return [shown, ...withDoors(otherFaces(state, id, view, shown), doors)];
}

/**
 * The face a card is drawn from and its name (null when this seat may not see it), and a Room's doors
 * on the battlefield. A Room there is drawn whole, its doors over it — see `roomFace`.
 */
function drawnFace(
  state: WireState,
  id: number,
  view: WireObject,
  onBattlefield: boolean,
): { doors: [BoardDoor, BoardDoor] | null; face: WireObject | undefined; name: string | null } {
  const doors = onBattlefield ? readDoors(state, id, view) : null;
  if (doors !== null) return { doors, face: roomFace(state, id, view), name: `${doors[0].name} // ${doors[1].name}` };
  const face = shownFace(state, id, view, onBattlefield);
  return { doors, face, name: wireName(view, face) };
}

/** One `toBoardCard` build: what it was asked, every wire object it read and every seat name it used, and the card. */
interface CardBuild {
  readonly printedPT: PrintedPTIndex;
  readonly onBattlefield: boolean;
  readonly printedCard: PrintedCard | undefined;
  readonly reads: readonly (readonly [string, WireObject | undefined])[];
  readonly names: readonly (readonly [number, string])[];
  readonly card: BoardCard;
}

/**
 * The last builds of each card, by its `CardView` object. A fold keeps every object a packet does not
 * name (`fold.ts`'s `applyPacket`), so a card nothing touched is the same object in the next state, and
 * its build stands while every other object it read (its faces, a related card's name) and every seat
 * name it used are too: the next view draws the same `BoardCard` without building or comparing it. A
 * changed card is a new object and builds afresh; weak, so a card's builds go with its object.
 */
const BUILDS = new WeakMap<WireObject, readonly CardBuild[]>();
/** Builds kept per card object: one per way a view asks for it (the battlefield's, a stack chip's, a held card's). */
const BUILDS_KEPT = 4;

/** `state`, writing down every key read through it and what it held: `buildBoardCard` reads nothing else. */
function readLog(state: WireState, reads: (readonly [string, WireObject | undefined])[]): WireState {
  const get = (key: string): WireObject | undefined => {
    const obj = state.get(key);
    reads.push([key, obj]);
    return obj;
  };
  return new Proxy(state, { get: (target, p) => (p === 'get' ? get : Reflect.get(target, p, target)) });
}

function toBoardCard(
  state: WireState,
  id: number,
  printedPT: PrintedPTIndex,
  onBattlefield = false,
  printedCard?: PrintedCard,
  playerName: (pid: number) => string = (pid) => wirePlayerName(state, pid),
): BoardCard | null {
  const view = state.get(deltaKey(DELTA_TYPE.card, id));
  if (view === undefined) return null;
  const builds = BUILDS.get(view) ?? [];
  const built = builds.find(
    (b) =>
      b.printedPT === printedPT &&
      b.onBattlefield === onBattlefield &&
      sameValue(b.printedCard, printedCard) &&
      b.reads.every(([key, obj]) => state.get(key) === obj) &&
      b.names.every(([pid, name]) => playerName(pid) === name),
  );
  if (built !== undefined) return built.card;
  const reads: (readonly [string, WireObject | undefined])[] = [];
  const names: (readonly [number, string])[] = [];
  const card = buildBoardCard(readLog(state, reads), id, view, printedPT, onBattlefield, printedCard, (pid) => {
    const name = playerName(pid);
    names.push([pid, name]);
    return name;
  });
  BUILDS.set(view, [{ printedPT, onBattlefield, printedCard, reads, names, card }, ...builds].slice(0, BUILDS_KEPT));
  return card;
}

function buildBoardCard(
  state: WireState,
  id: number,
  view: WireObject,
  printedPT: PrintedPTIndex,
  onBattlefield: boolean,
  printedCard: PrintedCard | undefined,
  playerName: (pid: number) => string,
): BoardCard {
  const { doors, face, name: known } = drawnFace(state, id, view, onBattlefield);
  const hidden = known === null;
  const name = known ?? HIDDEN_CARD_NAME;
  const type = prop(face, 'Type');
  const core = coreTypes(type);
  const counters = countersOf(view);
  const loyaltyCounter = counters.find((c) => c.name === 'Loyalty');
  const card: TileCard = faceCard(id, face, name, hidden);
  if (core.includes('Planeswalker') && loyaltyCounter !== undefined) card.loyalty = String(loyaltyCounter.count);
  const faces = hidden ? [] : withDoors(otherFaces(state, id, view, card), doors);
  if (faces.length > 0) card.faces = faces;

  const keywords = readKeywords(face);
  // Forge sets `Sickness` on cards in every zone; it only means something on
  // a creature on the battlefield, so it is only reported there.
  const arrivedThisTurn = onBattlefield && core.includes('Creature') && boolOf(view, 'Sickness');
  const printedBase = core.includes('Creature') ? printedPT.get(name.trim().toLowerCase()) : undefined;
  // Forge names a battlefield permanent's printed card only when its type line or token-ness differs from the current one.
  const token = boolOf(view, 'Token');
  const currentLine = tokenLine(token, card.typeLine);
  const printedLine = printedCard !== undefined ? tokenLine(printedCard.token, typeLineOf(printedCard.type)) : undefined;
  const changedFrom = printedLine !== undefined && printedLine !== currentLine ? { name, printed: printedLine, current: currentLine } : null;
  const choices = readChoices(state, view, playerName);
  const states = readStates(view, face, keywords);
  const relations = readRelations(state, view);
  const abilityText = readAbilityText(face);
  const copyOf = hidden ? undefined : copyOfCard(state, id);

  return {
    id,
    card,
    hidden,
    tapped: boolOf(view, 'Tapped'),
    // #17: a hasty creature CAN act, so it is not summoning sick — whatever
    // Forge's `Sickness` says about when it arrived.
    summoningSick: arrivedThisTurn && !hasKeyword(keywords, 'haste'),
    arrivedThisTurn,
    keywords,
    damage: readInt(view, 'Damage'),
    attachedCardIds: idsOf(view, 'AttachedCards'),
    attachedToId: readEntityId(view, 'EntityAttachedTo'),
    printed: printedBase ?? null,
    counters: counters.filter((c) => c.name !== 'Loyalty' || !core.includes('Planeswalker')),
    attacking: boolOf(view, 'Attacking'),
    blocking: boolOf(view, 'Blocking'),
    token,
    changedFrom,
    choices,
    states,
    relations,
    abilityText,
    ...(doors !== null && { doors }),
    ...(copyOf !== undefined && { copyOf }),
  };
}

/** A Room's faces, each marked with its door's state; any other card's, as they are. */
function withDoors(faces: TileCard[], doors: readonly BoardDoor[] | null): TileCard[] {
  if (doors === null) return faces;
  return faces.map((f) => {
    const door = doors.find((d) => d.name === f.name);
    return door === undefined ? f : { ...f, door: door.unlocked ? 'unlocked' : 'locked' };
  });
}

/** `CardStateName.Original`'s ordinal: a Room shows it once both doors are unlocked. */
const ORIGINAL_STATE = 0;

/**
 * A Room's doors, as Forge keeps them. `Card.updateRooms` shows the unlocked doors as the card's
 * current state — neither is `EmptyRoom`, one is that door's split state, both are `Original` — and
 * `CardView` sends it as `CurrentState` beside `Room` and both halves (`LeftSplitState`,
 * `RightSplitState`). So a door is unlocked when the current state is its own or the whole card's.
 * Measured against real Forge in `games/magic/server/src/play/rooms.jvm.test.ts`. Null for a card that is not
 * a Room, or one whose halves this seat was not sent.
 */
function readDoors(state: WireState, id: number, view: WireObject): [BoardDoor, BoardDoor] | null {
  if (!boolOf(view, 'Room')) return null;
  const current = readInt(view, 'CurrentState', ORIGINAL_STATE);
  const door = (key: 'LeftSplitState' | 'RightSplitState'): BoardDoor | null => {
    const ordinal = readInt(view, key, -1);
    const name = ordinal < 0 ? null : wireName(undefined, state.get(cardStateKey(id, ordinal)));
    return name === null ? null : { name, unlocked: current === ORIGINAL_STATE || current === ordinal };
  };
  const left = door('LeftSplitState');
  const right = door('RightSplitState');
  return left === null || right === null ? null : [left, right];
}

/**
 * The face a Room on the battlefield is drawn from: the whole card's when this seat holds it named,
 * else its left door's. Never the face Forge shows, which is one door, or a nameless one while neither
 * is unlocked — and a Room put onto the battlefield without being cast has only that one: its whole
 * face never reaches either seat (`rooms.jvm.test.ts`). It is named for both its doors either way.
 */
function roomFace(state: WireState, id: number, view: WireObject): WireObject | undefined {
  const whole = state.get(cardStateKey(id, ORIGINAL_STATE));
  return wireName(undefined, whole) !== null ? whole : state.get(cardStateKey(id, readInt(view, 'LeftSplitState', -1)));
}

// ── the board ───────────────────────────────────────────────────────────────

/** Our words for Forge's `PhaseType` constants (`PhaseType.java:16-28`). */
export const PHASE_LABEL: Readonly<Record<string, string>> = {
  UNTAP: 'Untap',
  UPKEEP: 'Upkeep',
  DRAW: 'Draw',
  MAIN1: 'Main 1',
  COMBAT_BEGIN: 'Beginning of combat',
  COMBAT_DECLARE_ATTACKERS: 'Declare attackers',
  COMBAT_DECLARE_BLOCKERS: 'Declare blockers',
  COMBAT_FIRST_STRIKE_DAMAGE: 'First-strike damage',
  COMBAT_DAMAGE: 'Combat damage',
  COMBAT_END: 'End of combat',
  MAIN2: 'Main 2',
  END_OF_TURN: 'End step',
  CLEANUP: 'Cleanup',
};

/**
 * Whether `viewer` may look at a card in someone else's hand: it is in the card's `PlayerMayLook`,
 * where Forge puts a seat it shows the card to and the server's projection puts a seat that still
 * knows it. A name alone is not enough — Forge's raw stream names every hand card to everybody.
 */
function shownTo(state: WireState, id: number, viewer: number): boolean {
  return idsOf(state.get(deltaKey(DELTA_TYPE.card, id)), 'PlayerMayLook').includes(viewer);
}

/** `card`, marked {@link BoardCard.seenByOpponent} when its `PlayerMayLook` names anyone but `viewer`. */
function seenByOthers(state: WireState, card: BoardCard, viewer: number): BoardCard {
  const seen = idsOf(state.get(deltaKey(DELTA_TYPE.card, card.id)), 'PlayerMayLook').some((p) => p !== viewer);
  return seen ? { ...card, seenByOpponent: true } : card;
}

/** A card the seat may see, or null — the projection sends a card it may not as existence only. */
function known(card: BoardCard | null): BoardCard | null {
  return card === null || card.hidden === true ? null : card;
}

/**
 * The library's top cards this seat knows, top first: the run from the top of the cards the server's
 * projection sends with a face (`games/magic/server/src/play/visibility.ts`, "What a seat was shown" — a look
 * at the top of a library, a reveal, a card put back from the hand, a static's `MayLookAt`), up to the
 * first it does not know. A card put on top that the seat does not know hides every one under it.
 *
 * None while the seat may see the WHOLE library: that is a search (`chooseSingleEntityForEffect` over
 * `ChangeZoneEffect`'s `toReveal`, `PlayerControllerHuman.java:596-599`), drawn on the board it put a
 * library card on the table mid-search (the operator, 2026-10-11: *"a hangerback walker appeared on my
 * board suddenly … i'm just searching my library"*), and the library is shuffled when it ends. And
 * the run stops at a card the open decision shows (`AdaptOptions.promptCards`): a scry's cards are the
 * scry's while it is open, and the library's once it is answered.
 */
function knownTop(
  state: WireState,
  libraryIds: readonly number[],
  printedPT: PrintedPTIndex,
  promptCards: ReadonlySet<number>,
  viewer: number,
): BoardCard[] {
  const out: BoardCard[] = [];
  for (const id of libraryIds) {
    const card = promptCards.has(id) ? null : known(toBoardCard(state, id, printedPT));
    if (card === null) break;
    const look = idsOf(state.get(deltaKey(DELTA_TYPE.card, id)), 'PlayerMayLook');
    out.push(look.length > 0 && look.every((p) => p === viewer) ? { ...card, onlyViewer: true } : card);
  }
  return out.length === libraryIds.length && out.length > 1 ? [] : out;
}


/**
 * Two values of plain data (primitives, arrays, plain objects, `Map`s and `Set`s: a view, a board's interaction)
 * say the same thing. A function, or a `Set`'s object member, is the same only as itself.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (a instanceof Map) return b instanceof Map && a.size === b.size && [...a].every(([k, v]) => b.has(k) && sameValue(v, b.get(k)));
  if (a instanceof Set) return b instanceof Set && a.size === b.size && [...a].every((x) => b.has(x));
  if (b instanceof Map || b instanceof Set) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const rb = b as Record<string, unknown>;
  return ka.length === Object.keys(b).length && ka.every((k) => k in rb && sameValue((a as Record<string, unknown>)[k], rb[k]));
}

/**
 * `next` with every card that says what it said in `before` drawn from `before`'s own object, and `before` itself
 * when the whole view does. A card a view asks for again is usually the same object already (`toBoardCard`'s
 * builds); one that is not (a stack chip's, one with a side fact spread onto it) is compared here, so a memoised
 * card (`Board.tsx`'s `CardOnBoard`) sees a new `entry` only when it says something new, and a message that
 * changes one life total redraws no card. A view that says what `before` said in every field but `seq` (a frame
 * that moved nothing this seat sees, a redraw for an ask or a seat) IS `before`: nothing that holds it draws again,
 * and its `seq` stays the frame that last changed what it draws. Values are unchanged, so nothing that diffs two
 * views (`live/numbers.ts`, `live/departures.ts`) can tell the difference.
 */
export function keepUnchangedCards(before: BoardView | null, next: BoardView): BoardView {
  if (before === null) return next;
  const was = new Map<number, BoardCard>();
  for (const p of before.players)
    for (const zone of [p.hand, p.handShown, p.libraryTop, p.battlefield, p.graveyard, p.exile, p.command])
      for (const c of zone ?? []) if (c !== null) was.set(c.id, c);
  const keep = (c: BoardCard): BoardCard => {
    const old = was.get(c.id);
    return old !== undefined && sameValue(old, c) ? old : c;
  };
  const kept: BoardView = {
    ...next,
    players: next.players.map((p) => ({
      ...p,
      hand: p.hand === null ? null : p.hand.map(keep),
      ...(p.handShown !== undefined && { handShown: p.handShown.map((c) => (c === null ? null : keep(c))) }),
      ...(p.libraryTop !== undefined && { libraryTop: p.libraryTop.map(keep) }),
      battlefield: p.battlefield.map(keep),
      graveyard: p.graveyard.map(keep),
      exile: p.exile.map(keep),
      ...(p.command !== undefined && { command: p.command.map(keep) }),
    })),
  };
  return sameValue({ ...kept, seq: before.seq }, before) ? before : kept;
}
/** The PlayerView lists a card can be drawn in; a spell whose card one of them holds has left the stack (header). */
const ZONE_LISTS = ['Hand', 'Library', 'Battlefield', 'Graveyard', 'Exile'] as const;

export function toBoardView(
  state: WireState,
  seq: number,
  {
    viewerPlayerId,
    printedPT = POOL_PRINTED_PT,
    avatarByPlayerId,
    lookByPlayerId,
    unclaimed,
    nameByPlayerId,
    clockByPlayerId,
    stackTargetSpells,
    stackTriggeredBy,
    pendingTriggers,
    waitingEffects,
    tokenSources,
    keywordSources,
    effectSources,
    cantBlock,
    printedTypes,
    printedPTs,
    lifePaying,
    conditionMet,
    hits,
    faceHits,
    deathCauses,
    counteredStackItems,
    promptCards = new Set(),
    heldGrants,
    watcher = false,
    attackLocked = false,
  }: AdaptOptions,
): BoardView {
  const game = gameOf(state);
  const missing: number[] = [];
  /** The seat's own name when the room gave one (defensive: only a non-blank string wins), else Forge's. */
  const playerName = (pid: number): string => {
    const seatName = nameByPlayerId?.get(pid);
    return typeof seatName === 'string' && seatName.trim() !== '' ? seatName : wirePlayerName(state, pid);
  };

  const waitingOn = new Map<number, BoardCardWaiting[]>();
  for (const { source, kind, text } of waitingEffects ?? []) waitingOn.set(source, [...(waitingOn.get(source) ?? []), { kind, text }]);
  const grantedOn = new Map<number, Record<string, string[]>>();
  for (const [card, keyword, source] of keywordSources ?? []) {
    const by = grantedOn.get(card) ?? {};
    const name = keywordName(keyword);
    const named = nameOfCard(state, source);
    if (!(by[name] ??= []).includes(named)) by[name].push(named);
    grantedOn.set(card, by);
  }
  const cardsIn = (ids: number[], onBattlefield = false): BoardCard[] => {
    const out: BoardCard[] = [];
    for (const id of ids) {
      const c = toBoardCard(state, id, printedPT, onBattlefield, onBattlefield ? printedTypes?.get(id) : undefined, playerName);
      const waiting = onBattlefield ? waitingOn.get(id) : undefined;
      const createdBy = onBattlefield ? tokenSources?.get(id) : undefined;
      const grantedBy = onBattlefield ? grantedOn.get(id) : undefined;
      const blockless = onBattlefield && cantBlock?.has(id) === true;
      const met = conditionMet?.has(id) === true;
      const printed = onBattlefield ? printedPTs?.get(id) : undefined;
      if (c === null) missing.push(id);
      else if (waiting === undefined && createdBy === undefined && grantedBy === undefined && !blockless && !met && printed === undefined) out.push(c);
      else
        out.push({
          ...c,
          ...(waiting === undefined ? {} : { waiting }),
          ...(createdBy === undefined ? {} : { createdBy }),
          ...(grantedBy === undefined ? {} : { grantedBy }),
          ...(blockless ? { cantBlock: true as const } : {}),
          ...(met ? { conditionMet: true as const } : {}),
          ...(printed === undefined ? {} : { printed }),
        });
    }
    return out;
  };

  const activePlayerId = prop(game, 'PlayerTurn') !== undefined ? readInt(game, 'PlayerTurn') : null;
  const playerIds = idsOf(game, 'Players');
  const players: BoardPlayer[] = playerIds.map((pid) => {
    const p = state.get(deltaKey(DELTA_TYPE.player, pid));
    const isViewer = pid === viewerPlayerId;
    const handIds = idsOf(p, 'Hand');
    const libraryIds = idsOf(p, 'Library');
    const top = knownTop(state, libraryIds, printedPT, promptCards, viewerPlayerId);
    // A watcher holds no hand: both are drawn as someone else's, face up wherever its wire sends the
    // card — every hand card, since 2026-10-28 (`visibility.ts`'s `EVERY_PLAYER`) — and a back where not.
    const ownHand = isViewer && !watcher;
    const shown = ownHand ? [] : handIds.map((id) => (watcher || shownTo(state, id, viewerPlayerId) ? known(toBoardCard(state, id, printedPT, false, undefined, playerName)) : null));
    // The viewer holds a seat whether or not the roster has named its player yet.
    const unheld = unclaimed !== undefined && !isViewer && !unclaimed.seated.has(pid);
    const avatarId = avatarByPlayerId?.get(pid) ?? (unheld ? unclaimed.avatarId : undefined);
    const look = lookByPlayerId?.get(pid);
    const clock = clockByPlayerId?.get(pid);
    const emblems = readEmblems(state, p, printedPT);
    const command = cardsIn(idsOf(p, 'Command').filter((id) => drawnInCommand(state, id)));
    const hand = ownHand ? cardsIn(handIds).map((c) => seenByOthers(state, c, viewerPlayerId)) : null;
    const holdsStorm = hand?.some((c) => hasKeyword(c.keywords, 'storm') || hasKeyword(heldGrants?.get(c.id), 'storm')) === true;
    const isActive = pid === activePlayerId;
    const extraTurns = readInt(p, 'ExtraTurnCount');
    return {
      id: pid,
      name: playerName(pid),
      life: readInt(p, 'Life') - (lifePaying?.get(pid) ?? 0),
      isViewer,
      isActive,
      hasPriority: boolOf(p, 'HasPriority'),
      hasLost: boolOf(p, 'HasLost'),
      numLandThisTurn: readInt(p, 'NumLandThisTurn'),
      maxLandPlay: readInt(p, 'MaxLandPlay'),
      hand,
      ...(shown.some((c) => c !== null) ? { handShown: shown } : {}),
      handCount: handIds.length,
      libraryCount: libraryIds.length,
      libraryIds,
      ...(top.length === 0 ? {} : { libraryTop: isViewer ? top.map((c) => seenByOthers(state, c, viewerPlayerId)) : top }),
      battlefield: cardsIn(idsOf(p, 'Battlefield'), true),
      graveyard: cardsIn(idsOf(p, 'Graveyard')),
      exile: cardsIn(idsOf(p, 'Exile')),
      manaPool: readManaPool(p, 'Mana'),
      counters: countersOf(p),
      ...(emblems.length === 0 ? {} : { emblems }),
      ...(command.length === 0 ? {} : { command }),
      ...(holdsStorm ? { storm: prop(game, 'StormCount') === undefined ? 0 : readInt(game, 'StormCount') } : {}),
      ...(extraTurns > 0 ? { extraTurns } : {}),
      ...(isActive && boolOf(p, 'IsExtraTurn') ? { extraTurn: true as const } : {}),
      // The key must be ABSENT for a seat with none — never `avatarId:
      // undefined` — so an in-process `'avatarId' in player` reader and a JSON
      // reader agree (`D-avatar-field.md` §3).
      ...(avatarId === undefined ? {} : { avatarId }),
      ...(look === undefined ? {} : { look }),
      ...(clock === undefined ? {} : { clock }),
    };
  });
  tuckHidden(state, players);
  holdCards(state, players, printedPT);
  players.sort((a, b) => Number(b.isViewer) - Number(a.isViewer));

  // T8: the stack names a target, and whose an item is, by the same seat-identity-aware
  // name the board draws everywhere else, not Forge's raw `PlayerView.Name`.
  const playerNameById = new Map(players.map((p) => [p.id, p.name]));
  const nameOfPlayer = (pid: number): string | null =>
    playerNameById.get(pid) ?? strOf(state.get(deltaKey(DELTA_TYPE.player, pid)), 'Name');
  const seatRenames = players.flatMap((p): SeatRename[] => {
    const forge = strOf(state.get(deltaKey(DELTA_TYPE.player, p.id)), 'Name');
    return forge === null || forge === p.name ? [] : [{ forge, shown: p.name }];
  });
  const renamed = seatRenamer(seatRenames);

  const inAZone = new Set(
    playerIds.flatMap((pid) => {
      const p = state.get(deltaKey(DELTA_TYPE.player, pid));
      return ZONE_LISTS.flatMap((zone) => idsOf(p, zone));
    }),
  );
  // A trigger that targets nothing is named for the cards that set it off: which attacker it is for.
  const triggeredLabel = (ids: readonly number[]): string | null => (ids.length > 0 ? ids.map((id) => nameOfCard(state, id)).join(', ') : null);
  /**
   * The card a stack chip is drawn as, and its words: an effect card (Forge's stand-in for "until your next
   * turn, whenever …", named `<source> (<id>)'s Effect` and drawn nowhere) is shown as the card that made
   * it, where this seat may see that card (`effectSources`; the operator, 2026-11-09). Its text is read
   * against the effect's own name, which is what Forge's key and description are prefixed with.
   */
  const chipSource = (
    id: number,
    key: string | null,
    description: string,
  ): Pick<StackEntry, 'sourceCardId' | 'sourceName' | 'sourceCard' | 'sourceHidden' | 'abilityText'> => {
    const own = toBoardCard(state, id, printedPT);
    const ownName = own?.card.name ?? null;
    const madeBy = effectSources?.get(id);
    const maker = madeBy === undefined ? null : toBoardCard(state, madeBy, printedPT);
    const shown = maker !== null && maker.hidden !== true ? maker : own;
    const shownName = shown?.card.name ?? null;
    const text = abilityTextOf(key, description, ownName);
    return {
      sourceCardId: shown === maker && madeBy !== undefined ? madeBy : id,
      sourceName: shownName,
      sourceCard: shown?.card ?? null,
      sourceHidden: shown?.hidden === true,
      abilityText: ownName !== null && shownName !== null && shownName !== ownName ? text.split(ownName).join(shownName) : text,
    };
  };
  const stack: StackEntry[] = idsOf(game, 'Stack').flatMap((sid) => {
    const item = state.get(deltaKey(DELTA_TYPE.stackItem, sid));
    const sourceCardId = prop(item, 'SourceCard') !== undefined ? readInt(item, 'SourceCard') : null;
    const isAbility = boolOf(item, 'Ability');
    if (!isAbility && sourceCardId !== null && inAZone.has(sourceCardId)) return [];
    const activator = prop(item, 'ActivatingPlayer') !== undefined ? readInt(item, 'ActivatingPlayer') : null;
    const chain = subInstanceChain(state, item);
    const targetCardIds = [...new Set(chain.flatMap((o) => idsOf(o, 'TargetCards')))];
    const targetPlayerIds = [...new Set(chain.flatMap((o) => idsOf(o, 'TargetPlayers')))];
    // T8: resolved NAMES, never ids — a card by the same resolver every other
    // card on the board goes through, a player by the board's own name.
    const targetNames = [
      ...targetCardIds.map((tid) => nameOfCard(state, tid)),
      ...targetPlayerIds.map((pid) => playerNameById.get(pid) ?? `player ${pid}`),
    ];
    const triggeredByCardIds = (stackTriggeredBy?.get(sid) ?? []).filter((id) => !targetCardIds.includes(id));
    const key = strOf(item, 'Key');
    const description = renamed(strOf(item, 'Description') ?? key ?? `stack item ${sid}`);
    const shownKey = key === null ? null : renamed(key);
    return [{
      id: sid,
      description,
      ...(sourceCardId === null
        ? { sourceCardId, sourceName: null, sourceCard: null, sourceHidden: false, abilityText: abilityTextOf(shownKey, description, null) }
        : chipSource(sourceCardId, shownKey, description)),
      controllerName: activator === null ? null : nameOfPlayer(activator),
      isAbility,
      targetCardIds,
      targetPlayerIds,
      targetLabel: targetNames.length > 0 ? targetNames.join(', ') : triggeredLabel(triggeredByCardIds),
      targetStackItemId: stackTargetSpells?.get(sid) ?? null,
      triggeredByCardIds,
    }];
  });

  const waiting: StackEntry[] = (pendingTriggers ?? []).map((t) => {
    const key = renamed(t.key);
    return {
      id: -t.id,
      description: key,
      ...chipSource(t.hostCard, key, key),
      controllerName: nameOfPlayer(t.controller),
      isAbility: true,
      targetCardIds: [],
      targetPlayerIds: [],
      targetLabel: triggeredLabel(t.triggeredBy ?? []),
      targetStackItemId: null,
      triggeredByCardIds: t.triggeredBy ?? [],
      pending: true,
      ...(t.current === true ? { current: true as const } : {}),
    };
  });

  const phase = enumOf(game, 'Phase');
  // An attack is the attacker's own until it is locked in (the operator, 2026-10-22: "avoid turning the
  // attackers red from the opponents perspective until the attackers actually locked in"). Forge marks
  // each creature `Attacking` as it is picked, and the step is COMBAT_DECLARE_ATTACKERS before the OK and
  // after it. Until then every other screen, and a watcher's, draws no attacker and no attack.
  const active = players.find((p) => p.isActive);
  const picking =
    phase === 'COMBAT_DECLARE_ATTACKERS' && active !== undefined && (watcher || !active.isViewer) && !attackLocked && !attackLockedIn(players);
  return {
    combat: picking ? [] : readCombat(game),
    seq,
    title: strOf(game, 'Title') ?? '',
    ...(seatRenames.length === 0 ? {} : { seatRenames }),
    turn: readInt(game, 'Turn'),
    phase,
    phaseLabel: phase === null ? 'Not started' : (PHASE_LABEL[phase] ?? phase),
    activePlayerId,
    players: picking ? players.map((p) => ({ ...p, battlefield: p.battlefield.map((c) => (c.attacking ? { ...c, attacking: false } : c)) })) : players,
    stack,
    pendingTriggers: waiting,
    gameOver: boolOf(game, 'GameOver'),
    missingCardIds: missing,
    ...(hits === undefined || hits.length === 0 ? {} : { hits }),
    ...(faceHits === undefined || faceHits.length === 0 ? {} : { faceHits }),
    ...(deathCauses === undefined || deathCauses.size === 0 ? {} : { deathCauses }),
    ...(counteredStackItems === undefined || counteredStackItems.size === 0 ? {} : { counteredStackItems }),
  };
}

/**
 * Every card this screen draws of `player`'s: its hand (the viewer's own, or the cards of another's it
 * was shown and still knows), the known run on top of its library, its battlefield and its piles.
 */
export function drawnCards(player: BoardPlayer): BoardCard[] {
  return [
    ...(player.hand ?? []),
    ...(player.handShown ?? []).filter((c): c is BoardCard => c !== null),
    ...player.battlefield,
    ...player.graveyard,
    ...player.exile,
    ...(player.libraryTop ?? []),
  ];
}

/**
 * Whether `view` already draws every one of `cardIds` face up, each in its own zone ({@link drawnCards}):
 * a reveal of only such cards shows the seat nothing the board does not (the operator, 2026-10-19, on
 * Gitaxian Probe: *"we show revealed cards in the players hand directly now"*). An empty reveal is not
 * one of them.
 */
export function drawsFaceUp(view: BoardView, cardIds: readonly number[]): boolean {
  if (cardIds.length === 0) return false;
  const drawn = new Set(view.players.flatMap(drawnCards).flatMap((c) => (c.hidden === true ? [] : [c.id])));
  return cardIds.every((id) => drawn.has(id));
}

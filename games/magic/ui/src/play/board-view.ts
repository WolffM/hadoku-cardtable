/*
 * The board's view model: what a board draws, and the pure questions asked of it. `./adapter.ts` builds a
 * `BoardView` off the wire; a module that only draws or reads one imports this one, never the builder.
 */

import type { DraftCard, Look, ManaColor, SeatIdentity } from '@hadoku/shared';
import type { TileCard } from '../components/faceCrop.ts';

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
   * the exile pile, until it is played (`adapter.ts`'s `tuckHidden`). Absent for every other card.
   */
  tuckedUnder?: number;
  /**
   * The cards this permanent holds, in Forge's order: each exiled with it face up (`ExiledWith`:
   * Agatha's Soul Cauldron, an Oblivion Ring) and each imprinted on it (`ImprintedCards`: Mimic Vat).
   * Drawn as chips on it, each the held card's own face (`adapter.ts`'s `holdCards`). Absent for a card holding none.
   */
  holds?: BoardHeldCard[];
  /**
   * `EntityAttachedTo`: what this card is attached to, as the bare int the
   * server flattens a `GameEntityView` to. A CARD or a PLAYER — the id spaces
   * overlap — so nothing may build a stack from it. See `adapter.ts`'s header.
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
   * permanent (`BoardFacts.java`'s `printedTypes`: the face's own type before any effect, plus its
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
   * (`BoardFacts.java`'s `waitingEffects`): a delayed trigger Forge holds until it fires, or an
   * effect naming this card as its source. Forge's own words; absent for a card with none.
   */
  waiting?: BoardCardWaiting[];
  /**
   * The card that made this token (`BoardFacts.java`'s `tokenSources`): the host of the ability that
   * created it — Kalitas for the Zombie its replacement makes. Absent for a card Forge keeps none for.
   */
  createdBy?: number;
  /**
   * The cards that gave this permanent each keyword an effect gave it (`BoardFacts.java`'s
   * `keywordSources`), by the keyword's lower-case name: the aura, the anthem, the pump spell. A
   * keyword whose source Forge's record does not say has none here.
   */
  grantedBy?: Readonly<Record<string, readonly string[]>>;
  /**
   * The operator, 2026-10-15: *"would be nice if we had an indicator for can't block"*. Set when
   * Forge says this creature can't block (`BoardFacts.java`'s `cantBlock`, `CombatUtil.canBlock`
   * with its own restrictions only — tapped is not one). Absent for every creature that can.
   */
  cantBlock?: true;
  /**
   * The operator, 2026-10-15: *"i would like it if the game told you when things like 'metalcraft'
   * are active … in hearthstone the card turns orange when its conditional effect is 'active'"*. Set
   * when Forge says this card's own condition is met right now (`BoardFacts.java`'s `conditionMet`:
   * metalcraft, threshold, delirium, hellbent, "as long as you control …"), in a hand or on a
   * battlefield. Absent for every card whose condition is off, and for a card with none.
   */
  conditionMet?: true;
  /**
   * The operator, 2026-12-17: *"for artifacts with conditional costs, it should show the updated cost on
   * the card (similar to how updated mana costs are shown on cards in hand)"*. What this permanent's
   * activated abilities cost now (`BoardFacts.java`'s `abilityCosts`), one per ability Forge would
   * charge differently from what is printed, in the card's own order. Absent when none differs.
   */
  abilityCosts?: readonly { readonly tokens: readonly string[]; readonly change: 'less' | 'more' | 'same'; readonly tip: string }[];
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
   * `adapter.ts`'s `readDoors`. Absent for every other card, and for a Room anywhere else.
   */
  doors?: readonly [BoardDoor, BoardDoor];
  /**
   * It became a copy of another card (Forge's `Cloned`: a Clone, a Mockingbird that entered as one of
   * your creatures), so it wears that card's name and art and nothing on its face tells it from the
   * original (Draft Major #1, Heirloom Epic's tap choice) — see `adapter.ts`'s `copyOfCard`. Absent for every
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

/** A card a permanent holds ({@link BoardCard.holds}): its face, or null for one this seat may not see. */
interface BoardHeldCard {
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
interface BoardPT {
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
 * A 1/2 with +2/+2 that has taken 3 reads 3 (blue) / 1 (red).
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
interface ManaInPool {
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
   * dropped (`PlayerView.Mana`; see `adapter.ts`'s header). A public fact in Magic, so it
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
   * would be cast with (`AdaptOptions.heldGrants`):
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
   * Forge tracks on the PLAYER rather than a card.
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
   * The commander damage this player has taken (`PlayerView.CommanderDamage`: a commander's card id →
   * the combat damage it has dealt this player; 21 from one commander loses, CR 903.10a), one entry a
   * commander that has dealt any. Absent for none.
   */
  commanderDamage?: readonly { cardId: number; name: string; damage: number }[];
  /**
   * How many times each of this player's commanders has been cast from the command zone
   * (`PlayerView.CommanderCast`, by its card id): each cast adds {2} to the next (CR 903.8). Absent
   * for none.
   */
  commanderCasts?: readonly { cardId: number; name: string; casts: number }[];
  /**
   * The watchparty character this seat picked, as an id. The server sends every seat's identity on
   * `forge:seats` (`live/match.ts`'s `adoptSeats`), keyed by Forge player id, and `toBoardView` joins
   * it here through `AdaptOptions.avatarByPlayerId`; the fixture path supplies none. `PlayerFace`
   * draws it when it is there, and a seat without one keeps the generated mark.
   *
   * Two states, never three: a non-blank string, or absent. `avatarSquareUrl` (`../room/avatar.ts`)
   * answers `null` for absent, blank and over-long alike, so one null check is the whole fallback.
   */
  avatarId?: string;
  /** Their picture and cosmetics (`AdaptOptions.lookByPlayerId`); absent for none. */
  look?: Look;
  /** This player's chess clock (`AdaptOptions.clockByPlayerId`); absent in a game without one. */
  clock?: PlayerClock;
}

/** The counter Forge names poison (`CounterEnumType.POISON`), the one player counter drawn on the face rather than the counts line. */
export const POISON = 'Poison';

/** Forge's `GameRules.poisonCountersToLose` for a two-player game. */
export const POISON_TO_LOSE = 10;

/** How many poison counters the player has ({@link BoardPlayer.counters}); 0 for none. */
export function poisonOf(player: BoardPlayer): number {
  return player.counters?.find((c) => c.name === POISON)?.count ?? 0;
}

/**
 * A chess clock as the server last told it (`SeatIdentity.clock`: `ms` left, whether it runs, its
 * `grace` and `paused`), with `at`, when this screen heard it — a running clock is drawn as
 * `ms - (now - at)`.
 */
export type PlayerClock = NonNullable<SeatIdentity['clock']> & { at: number };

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
   * This item's targets, from `StackItemView`'s own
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
   * target, not for making an entry clickable.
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
   * *"Alice · Lightning Bolt → Bob"*: the stack's one line names its target. This is `targetCardIds` /
   * `targetPlayerIds` ABOVE, resolved to the names the board already knows
   * (a target card's name off the same wire `toBoardCard` reads any other
   * card by, a target player's off the same seat-identity-aware name
   * `BoardPlayer.name` carries) and joined, so `Board.tsx` draws a name and
   * never an id. Several targets join with a comma; no target is `null`,
   * never a drawn "→" with nothing after it.
   *
   * OPTIONAL for the same reason the two id lists above are: a `StackEntry`
   * typed out by hand need not restate the wire.
   */
  targetLabel?: string | null;
  /**
   * The OTHER stack item this item targets, when its target is
   * itself a spell or ability on the stack (a counterspell, "counter target
   * activated or triggered ability"). NOT read from `targetCardIds`/
   * `targetPlayerIds` above: both read EMPTY for this exact case — Forge's
   * `TargetChoices` can hold a bare `SpellAbility`, which fails both
   * collections' runtime-type filter (confirmed against the real jar,
   * `scenario-w46-b-counterspell.jvm.test.ts`). This is `AdaptOptions.
   * stackTargetSpells`, keyed by this item's own id — the bridge's wire
   * fact, true for every seat, and `live/placed.ts` draws the arc off it.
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
 * One hit of damage on a card, as Forge dealt it (`EffectJournal.java`'s `damage`, beside the frame that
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
 * One hit of damage on a player, as Forge dealt it (`EffectJournal.java`'s `faceDamage`): numbered with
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

/** Why a permanent went to its graveyard, as Forge says it (`EffectJournal.java`'s `deaths`, the fork's `GameEventCardDied.Cause`). */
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
   * Stack item ids that left the stack lately not by resolving cleanly (a direct counter or a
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

/** The seat whose side of the table draws `cardId` ({@link drawnCards}: a revealed hand card and a known library top too), or undefined. */
export function seatOfCard(view: BoardView | null | undefined, cardId: number): BoardPlayer | undefined {
  return view?.players.find((p) => drawnCards(p).some((c) => c.id === cardId));
}

/** The player drawn at the top: the other side of a two-player table. */
export function opponentOf(view: BoardView | null | undefined): BoardPlayer | undefined {
  return view?.players.find((p) => !p.isViewer);
}

/** Card `id` on a battlefield, either seat's, with the player whose battlefield holds it; undefined anywhere else. */
export function battlefieldEntry(view: BoardView | null | undefined, id: number): { player: BoardPlayer; card: BoardCard } | undefined {
  for (const player of view?.players ?? []) {
    const card = player.battlefield.find((c) => c.id === id);
    if (card !== undefined) return { player, card };
  }
  return undefined;
}

/** Whether card `id` is on the viewer's own battlefield. */
export function onOwnBattlefield(view: BoardView | null | undefined, id: number): boolean {
  return viewerOf(view)?.battlefield.some((c) => c.id === id) === true;
}

/** Who a band attacks: a player, or a planeswalker or battle (a card). */
interface CombatDefender {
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
 * Every card this screen draws of `player`'s: its hand (the viewer's own, or the cards of another's it
 * was shown and still knows), the known run on top of its library, its battlefield, its piles and its
 * Command zone (a commander Forge offers to be cast is a card of that zone).
 */
export function drawnCards(player: BoardPlayer): BoardCard[] {
  return [
    ...(player.hand ?? []),
    ...(player.handShown ?? []).filter((c): c is BoardCard => c !== null),
    ...player.battlefield,
    ...player.graveyard,
    ...player.exile,
    ...(player.libraryTop ?? []),
    ...(player.command ?? []),
  ];
}

/** Every card id `view` draws: each seat's {@link drawnCards}, and the stack's sources. */
export function drawnCardIds(view: BoardView): Set<number> {
  return new Set([...view.players.flatMap(drawnCards).map((c) => c.id), ...view.stack.flatMap((item) => (item.sourceCardId === null ? [] : [item.sourceCardId]))]);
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

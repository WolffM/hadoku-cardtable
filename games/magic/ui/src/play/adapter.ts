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
 * The printed base therefore comes from the bridge: `BoardFacts.java`'s
 * `printedPT` names Forge's own printed base for each battlefield creature
 * whose numbers are not its printed ones (`AdaptOptions.printedPT`, folded by
 * `./fold.ts`). A creature it does not name has NO printed base: `boardPT`
 * then reports `plain`, never "buffed". Guessing a base would paint a plain
 * creature blue, which is worse than drawing it plain.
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
 * `Sickness` AND no `Haste`.
 *
 * ## The mana pool: `Mana`, and the one byte that is not the colour you expect
 *
 * A seat's FLOATING mana is `PlayerView.Mana` — set to an empty map in the
 * constructor (`PlayerView.java:54`) and refilled by `updateMana`
 * (`PlayerView.java:501-507`) — and until wave 26 nothing here read it, so a
 * player could not see mana they had already tapped for. A human's payment does not
 * spend the pool by itself (`InputPayMana.useManaFromPool` is a press), so a pool the
 * player cannot see is mana they cannot spend.
 *
 * It crosses as `ManaMapType` → `{ t: 'map', v: [[byte, int], …] }`
 * (`games/magic/packages/forge-wire/src/tier-c.ts`), read by forge-wire's `manaPoolOf`, which the
 * server's unpayable check reads too, and the keys are **`ManaAtom`'s**, not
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

import { DECK_COLORS } from '@hadoku/deck';
import type { DraftCard, Look, ManaColor, Rarity } from '@hadoku/shared';
import type { FacePart, TileCard } from '../components/faceCrop.ts';

import {
  boolOf,
  cardStateKey,
  currentFace,
  DELTA_TYPE,
  deltaKey,
  enumOf,
  gameOf,
  idsOf,
  intMapOf,
  intOf,
  manaPoolOf,
  strOf,
} from '@hadoku/forge-wire';
import type { PrintedCard, SideTables, WireState } from './fold.ts';
import { attackLockedIn, sameValue, seatRenamer } from './board-view.ts';
import type {
  BoardCard, BoardCardChoice, BoardCardRelation, BoardCardState, BoardCardWaiting, BoardCopy, BoardDoor, BoardEmblem, BoardPlayer, BoardView,
  ChoiceKind, CombatBand, DamageHit, DeathCause, FaceHit, PlayerClock, RelationKind, SeatRename, StackEntry, StateKind,
} from './board-view.ts';
import { hasKeyword, keywordName } from './card-words.ts';
import { costTip } from './tip/words.ts';
import { prop, readInt, type Tagged, type WireObject } from './wire.ts';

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
function readEmblems(state: WireState, player: WireObject | undefined, playerName: (pid: number) => string): BoardEmblem[] {
  const out: BoardEmblem[] = [];
  for (const id of idsOf(player, 'Command')) {
    if (!boolOf(state.get(deltaKey(DELTA_TYPE.card, id)), 'IsEmblem')) continue;
    const c = toBoardCard(state, id, playerName);
    if (c === null || c.hidden === true) continue;
    const source = c.card.name.replace(EMBLEM_NAME, '');
    // The server draws an emblem with its source's art: the medallion's, never the emblem's own face.
    const { scryfallId, ...card } = c.card;
    out.push({ id, source, text: c.abilityText ?? c.card.name, card, ...(scryfallId === undefined ? {} : { scryfallId }) });
  }
  return out;
}

/**
 * The fold's side tables (`./fold.ts`'s `SideTables`, the bridge's own facts), each read onto the stack entry, card or
 * player it names. Absent (the fixture path's default), each draws nothing. `canBlock` is combat's, never the board's.
 */
export interface AdaptOptions extends Partial<Omit<SideTables, 'canBlock'>> {
  viewerPlayerId: number;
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
  /** The latest damage hits (`live/match.ts`'s `hits`), carried onto `BoardView.hits` as they are. */
  hits?: readonly DamageHit[];
  /** The latest damage hits on players (`live/match.ts`'s `faceHits`), carried onto `BoardView.faceHits` as they are. */
  faceHits?: readonly FaceHit[];
  /** Why recent deaths happened (`live/match.ts`'s `deathCauses`), carried onto `BoardView.deathCauses` as they are. */
  deathCauses?: ReadonlyMap<number, DeathCause>;
  /**
   * Stack item ids that left the stack lately NOT by resolving cleanly: a direct counter or a
   * fizzle, journaled the same way as `deathCauses` (`EffectJournal.java`,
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

// ── reading tagged values ───────────────────────────────────────────────────

/**
 * `CombatView`: parallel lists, `def` as `[marker, id]` with 0 = card,
 * 1 = player, `pblk` the live blockers — see {@link CombatBand} for why `blk`
 * is not read.
 */
function readCombat(game: WireObject | undefined): CombatBand[] {
  const v = prop(game, 'CombatView');
  if (v === undefined || v.t !== 'combat') return [];
  return v.atk.map((attackers, i) => {
    const [marker, id] = v.def[i]!;
    return {
      attackers,
      defender: { kind: marker === 0 ? 'card' : 'player', id },
      plannedBlockers: v.pblk[i] ?? [],
    };
  });
}

/** A single entity reference (`intOf`), null for none: Forge's `-1` is "nothing" (`resolveFromNetwork` skips it). */
function entityOf(obj: WireObject | undefined, name: string): number | null {
  const id = intOf(obj, name);
  return id === -1 ? null : id;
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

/**
 * A cost Forge would charge differently from what is printed, as the board draws it (`CardBadges.tsx`'s
 * `CostNow`): its tokens now, whether that is less or more mana than printed, and a tip naming both
 * costs and the cards that changed it. Both costs are `ManaCost.serialize`'d.
 */
export function changedCost(cost: string, printed: string, by: readonly string[]): NonNullable<BoardCard['abilityCosts']>[number] {
  const now = manaCostTokens(cost);
  const was = manaCostTokens(printed);
  const change = now.manaValue < was.manaValue ? 'less' : now.manaValue > was.manaValue ? 'more' : 'same';
  return { tokens: now.tokens, change, tip: costTip({ now: now.tokens, printed: was.tokens, by }) };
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
  const head = [...t.sup, ...t.core].join(' ');
  const all = t.all ? [t.exc.length > 0 ? `(All except ${t.exc.join(' ')})` : '(All)'] : [];
  const tail = [...t.sub, ...all];
  return tail.length > 0 ? `${head} — ${tail.join(' ')}` : head;
}

/** A type line as a token's own card prints it: `Token Artifact Creature — Servo`. */
function tokenLine(token: boolean, line: string): string {
  return token ? `Token ${line}` : line;
}

function coreTypes(t: Tagged | undefined): string[] {
  return t !== undefined && t.t === 'cardtype' ? t.core : [];
}

/** A `keywords` value — each keyword's `original()` text. */
function readKeywords(obj: WireObject | undefined): readonly string[] {
  const v = prop(obj, 'Keywords');
  if (v === undefined || v.t !== 'keywords' || !Array.isArray(v.v)) return [];
  return v.v.filter((k) => typeof k === 'string');
}

function countersOf(obj: WireObject | undefined): { name: string; count: number }[] {
  const v = prop(obj, 'Counters');
  if (v === undefined || v.t !== 'multiset' || !Array.isArray(v.v)) return [];
  return v.v.map(([name, count]) => ({ name, count }));
}

// ── hidden cards under their keeper ──────────────────────────────────────

/**
 * Every face-down card in a seat's exile that Forge says is exiled with a permanent on that seat's
 * battlefield (`ExiledWith`: Hideaway's card, under its land) names that permanent in `tuckedUnder`
 * (the operator, 2026-11-27). It stays in `exile`, where it is, so every reader of zones (sounds,
 * flights, counts) sees what Forge did; only the board's drawing puts it under its keeper
 * (`arrangement.ts`'s `withTucked`). A face-up one is not tucked, nor one whose keeper is gone: Forge
 * leaves `ExiledWith` on a card after the fact (`Card.cleanupExiledWith` never updates the view).
 */
function tuckHidden(state: WireState, players: BoardPlayer[]): void {
  for (const p of players) {
    const field = new Set(p.battlefield.map((c) => c.id));
    let changed = false;
    const exile = p.exile.map((card) => {
      const view = state.get(deltaKey(DELTA_TYPE.card, card.id));
      const keeper = boolOf(view, 'Facedown') ? entityOf(view, 'ExiledWith') : null;
      if (keeper === null || !field.has(keeper)) return card;
      changed = true;
      return { ...card, tuckedUnder: keeper };
    });
    if (changed) p.exile = exile;
  }
}

/**
 * Every battlefield permanent that holds cards gets them as {@link BoardCard.holds}: each face-up card
 * in any exile whose `ExiledWith` names it, then each card imprinted on it (`ImprintedCards`). A face-up
 * card is held only when the bridge names its keeper, which it does only for a keeper that reads what it
 * exiled (`BoardFacts.java`'s `heldForNothing`): Agatha's Soul Cauldron holds its creatures, Food Chain's
 * cost holds nothing. A face-down one is tucked under its keeper instead ({@link tuckHidden}). A keeper
 * no longer on a battlefield holds nothing: Forge leaves `ExiledWith` behind (`tuckHidden`'s own note).
 */
function holdCards(state: WireState, players: BoardPlayer[], playerName: (pid: number) => string): void {
  const held = new Map<number, number[]>();
  const hold = (keeper: number, id: number): void => {
    const ids = held.get(keeper) ?? [];
    if (!ids.includes(id)) held.set(keeper, [...ids, id]);
  };
  for (const p of players)
    for (const card of p.exile) {
      const view = state.get(deltaKey(DELTA_TYPE.card, card.id));
      const keeper = boolOf(view, 'Facedown') ? null : entityOf(view, 'ExiledWith');
      if (keeper !== null) hold(keeper, card.id);
    }
  for (const p of players) for (const card of p.battlefield) for (const id of idsOf(state.get(deltaKey(DELTA_TYPE.card, card.id)), 'ImprintedCards')) hold(card.id, id);
  if (held.size === 0) return;
  for (const p of players)
    p.battlefield = p.battlefield.map((card) => {
      const ids = held.get(card.id);
      return ids === undefined ? card : { ...card, holds: ids.map((id) => ({ id, card: known(toBoardCard(state, id, playerName))?.card ?? null })) };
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
 * it (`BoardFacts.stackText`).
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
 *     already taken off, `BoardFacts.stackText`);
 *   - `Key` (`TrackableProperty.Key`, `StackItemView.updateKey` ← `SpellAbility.yieldKey()`, the
 *     auto-yield key): "<card> (<id>): <text>", whose text is the trigger's own `TriggerDescription`
 *     (`WrappedAbility.yieldKey`) or the ability's own description, cost included — the card's words.
 *
 * So: `Key` past its card prefix. `Description` with its targets note taken off (and its leading
 * "<card> - ", which the chip's band already names) when there is no `Key`, or when its text was
 * never filled in — a modal trigger's "ABILITY", which also leaves "CARDNAME" in place
 * (`Trigger.toString`).
 *
 * (Charming Prince's chip reading "When CARDNAME enters…"): the usual case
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
  return state.get(cardStateKey(id, ORIGINAL_STATE)) ?? current;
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
      const one = entityOf(view, key);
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
  return t !== undefined && t.t === 'cardtype' ? t.sub : [];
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
  return v.v.flatMap((item) => (item !== null && item.t === 'str' && typeof item.v === 'string' ? [item.v] : []));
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
          const pid = entityOf(view, key);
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
  if (core.includes('Battle')) card.defense = strOf(face, 'Defense') ?? '0';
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
 * The card under a face-down permanent, for the one face its back carries: a manifest, a morph, a
 * cloak, to the player Forge lets look (CR 708.5, `CardView.canFaceDownBeShownTo`). The table still
 * draws it face down; hovering it shows this (the operator, 2026-12-30: *"hovering it should show the
 * real card underneath"*). It is the card's Original face, which `visibility.ts` sends only to a seat
 * that may look, so on any other seat's wire there is nothing here.
 */
function underneath(state: WireState, id: number, view: WireObject, onBattlefield: boolean): TileCard[] {
  if (!onBattlefield || !boolOf(view, 'Facedown')) return [];
  const face = state.get(cardStateKey(id, ORIGINAL_STATE));
  const name = wireName(undefined, face);
  return name === null ? [] : [faceCard(id, face, name, false)];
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
 * The name the board draws card `id` by: a Room on the battlefield as both its doors, a face-down card this seat may
 * look at by its own name; null for one this seat may not see. A prompt names a card by it (`prompts/lookup.ts`).
 */
export function drawnName(state: WireState, id: number): string | null {
  const view = state.get(deltaKey(DELTA_TYPE.card, id));
  return view === undefined ? null : drawnFace(state, id, view, enumOf(view, 'Zone') === 'Battlefield').name;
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
  playerName: (pid: number) => string,
  onBattlefield = false,
  printedCard?: PrintedCard,
): BoardCard | null {
  const view = state.get(deltaKey(DELTA_TYPE.card, id));
  if (view === undefined) return null;
  const builds = BUILDS.get(view) ?? [];
  const built = builds.find(
    (b) =>
      b.onBattlefield === onBattlefield &&
      sameValue(b.printedCard, printedCard) &&
      b.reads.every(([key, obj]) => state.get(key) === obj) &&
      b.names.every(([pid, name]) => playerName(pid) === name),
  );
  if (built !== undefined) return built.card;
  const reads: (readonly [string, WireObject | undefined])[] = [];
  const names: (readonly [number, string])[] = [];
  const card = buildBoardCard(readLog(state, reads), id, view, onBattlefield, printedCard, (pid) => {
    const name = playerName(pid);
    names.push([pid, name]);
    return name;
  });
  BUILDS.set(view, [{ onBattlefield, printedCard, reads, names, card }, ...builds].slice(0, BUILDS_KEPT));
  return card;
}

function buildBoardCard(
  state: WireState,
  id: number,
  view: WireObject,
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
  const defenseCounter = counters.find((c) => c.name === 'Defense');
  if (core.includes('Battle') && defenseCounter !== undefined) card.defense = String(defenseCounter.count);
  const faces = hidden ? underneath(state, id, view, onBattlefield) : withDoors(otherFaces(state, id, view, card), doors);
  if (faces.length > 0) card.faces = faces;

  const keywords = readKeywords(face);
  // Forge sets `Sickness` on cards in every zone; it only means something on
  // a creature on the battlefield, so it is only reported there.
  const sick = onBattlefield && core.includes('Creature') && boolOf(view, 'Sickness');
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
    // A hasty creature can act, so it is not summoning sick, whatever Forge's `Sickness` says about when it arrived.
    summoningSick: sick && !hasKeyword(keywords, 'haste'),
    keywords,
    damage: readInt(view, 'Damage'),
    attachedCardIds: idsOf(view, 'AttachedCards'),
    attachedToId: entityOf(view, 'EntityAttachedTo'),
    printed: null,
    counters: counters.filter((c) => (c.name !== 'Loyalty' || !core.includes('Planeswalker')) && (c.name !== 'Defense' || !core.includes('Battle'))),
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
  promptCards: ReadonlySet<number>,
  viewer: number,
  playerName: (pid: number) => string,
): BoardCard[] {
  const out: BoardCard[] = [];
  for (const id of libraryIds) {
    const card = promptCards.has(id) ? null : known(toBoardCard(state, id, playerName));
    if (card === null) break;
    const look = idsOf(state.get(deltaKey(DELTA_TYPE.card, id)), 'PlayerMayLook');
    out.push(look.length > 0 && look.every((p) => p === viewer) ? { ...card, onlyViewer: true } : card);
  }
  return out.length === libraryIds.length && out.length > 1 ? [] : out;
}

/**
 * `next` with every card that says what it said in `before` drawn from `before`'s own object, and `before` itself
 * when the whole view does. A card a view asks for again is usually the same object already (`toBoardCard`'s
 * builds); one that is not (a stack chip's, one with a side fact spread onto it) is compared here, so a memoised
 * card (`CardOnBoard.tsx`'s `CardOnBoard`) sees a new `entry` only when it says something new, and a message that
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
    printedPT,
    lifePaying,
    conditionMet,
    abilityCosts,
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
  /** The seat's own name when the room gave one (defensive: only a non-blank string wins), else Forge's `PlayerView` name. */
  const playerName = (pid: number): string => {
    const seatName = nameByPlayerId?.get(pid);
    return typeof seatName === 'string' && seatName.trim() !== '' ? seatName : (strOf(state.get(deltaKey(DELTA_TYPE.player, pid)), 'Name') ?? `player ${pid}`);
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
      const c = toBoardCard(state, id, playerName, onBattlefield, onBattlefield ? printedTypes?.get(id) : undefined);
      const waiting = onBattlefield ? waitingOn.get(id) : undefined;
      const createdBy = onBattlefield ? tokenSources?.get(id) : undefined;
      const grantedBy = onBattlefield ? grantedOn.get(id) : undefined;
      const blockless = onBattlefield && cantBlock?.has(id) === true;
      const met = conditionMet?.has(id) === true;
      const printed = onBattlefield ? printedPT?.get(id) : undefined;
      const costs = onBattlefield ? abilityCosts?.get(id) : undefined;
      if (c === null) missing.push(id);
      else if (waiting === undefined && createdBy === undefined && grantedBy === undefined && !blockless && !met && printed === undefined && costs === undefined) out.push(c);
      else
        out.push({
          ...c,
          ...(waiting === undefined ? {} : { waiting }),
          ...(createdBy === undefined ? {} : { createdBy }),
          ...(grantedBy === undefined ? {} : { grantedBy }),
          ...(blockless ? { cantBlock: true as const } : {}),
          ...(met ? { conditionMet: true as const } : {}),
          ...(printed === undefined ? {} : { printed }),
          ...(costs === undefined ? {} : { abilityCosts: costs.map((c) => changedCost(c.cost, c.printed, c.by)) }),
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
    const top = knownTop(state, libraryIds, promptCards, viewerPlayerId, playerName);
    // A watcher holds no hand: both are drawn as someone else's, face up wherever its wire sends the
    // card — every hand card, since 2026-10-28 (`visibility.ts`'s `EVERY_PLAYER`) — and a back where not.
    const ownHand = isViewer && !watcher;
    const shown = ownHand ? [] : handIds.map((id) => (watcher || shownTo(state, id, viewerPlayerId) ? known(toBoardCard(state, id, playerName)) : null));
    // The viewer holds a seat whether or not the roster has named its player yet.
    const unheld = unclaimed !== undefined && !isViewer && !unclaimed.seated.has(pid);
    const avatarId = avatarByPlayerId?.get(pid) ?? (unheld ? unclaimed.avatarId : undefined);
    const look = lookByPlayerId?.get(pid);
    const clock = clockByPlayerId?.get(pid);
    const emblems = readEmblems(state, p, playerName);
    const command = cardsIn(idsOf(p, 'Command').filter((id) => drawnInCommand(state, id)));
    const hand = ownHand ? cardsIn(handIds).map((c) => seenByOthers(state, c, viewerPlayerId)) : null;
    const holdsStorm = hand?.some((c) => hasKeyword(c.keywords, 'storm') || hasKeyword(heldGrants?.get(c.id), 'storm')) === true;
    const isActive = pid === activePlayerId;
    const extraTurns = readInt(p, 'ExtraTurnCount');
    const commanderDamage = [...intMapOf(p, 'CommanderDamage')].filter(([, n]) => n > 0).map(([cardId, damage]) => ({ cardId, name: nameOfCard(state, cardId), damage }));
    const commanderCasts = [...intMapOf(p, 'CommanderCast')].filter(([, n]) => n > 0).map(([cardId, casts]) => ({ cardId, name: nameOfCard(state, cardId), casts }));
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
      manaPool: manaPoolOf(p, 'Mana'),
      counters: countersOf(p),
      ...(emblems.length === 0 ? {} : { emblems }),
      ...(command.length === 0 ? {} : { command }),
      ...(commanderDamage.length === 0 ? {} : { commanderDamage }),
      ...(commanderCasts.length === 0 ? {} : { commanderCasts }),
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
  holdCards(state, players, playerName);
  players.sort((a, b) => Number(b.isViewer) - Number(a.isViewer));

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
    const own = toBoardCard(state, id, playerName);
    const ownName = own?.card.name ?? null;
    const madeBy = effectSources?.get(id);
    const maker = madeBy === undefined ? null : toBoardCard(state, madeBy, playerName);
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
    // Resolved names, never ids: a card by the resolver every other card on the board goes through, a player
    // by the seat's own name the board draws everywhere else, not Forge's raw `PlayerView.Name`.
    const targetNames = [...targetCardIds.map((tid) => nameOfCard(state, tid)), ...targetPlayerIds.map(playerName)];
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
      controllerName: activator === null ? null : playerName(activator),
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
      controllerName: playerName(t.controller),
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


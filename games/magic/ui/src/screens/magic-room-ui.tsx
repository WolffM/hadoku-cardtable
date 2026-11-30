/*
 * A room, and what it plays: a constructed table, or a draft.
 *
 * The room screen is the only screen a room has. `constructed-1v1` is the table
 * below — YOUR deck, their state, and the match the server starts once both of
 * you are ready — and `draft` is a lobby with a readiness gate that becomes a
 * pod. Which one is drawn comes off the ROOM's own record (`rooms.get`), never
 * off the table.
 *
 * ## The draft branch, and why it is here rather than on a route of its own (w23)
 *
 * It used to be a route of its own: `#/draft/<id>`, a client-minted id, and a
 * server that dealt the draft the moment a socket connected. The operator, of
 * the button that opened it: *"old cruft that seems to auto-start with all
 * bots"*, and of what should happen instead: *"it should go to a room first and
 * only after everyone clicks ready should it actually start the draft"*. So
 * there is one door and one id. A room created with `gameType: 'draft'` shows:
 *
 *   `draftStartedAt === null`  the room's lobby — who is here, who is ready,
 *                              and a Ready toggle. No cards exist yet.
 *   `draftStartedAt !== null`  the pod (`PodScreen`), against the room's id.
 *
 * Every member ready is the gate, and either browser may ask the server to deal
 * — the same shape constructed's start already has, guarded by the same kind of
 * ref so a re-read cannot ask twice.
 *
 * **A draft room does not touch the tables API.** `http/routes.ts` answers 409
 * to `PUT …/deck`, `POST …/ready` and the room start for anything that is not
 * `constructed-1v1`, so none of them is called and the formats, decks and
 * legality sweep are not loaded either. The table READ still runs, because its
 * join-on-refusal (below) is what turns following an invite link into
 * membership, and a draft room needs that as much as a constructed one —
 * `GET /api/tables/rooms/:roomId` is the one table route that is not gated.
 *
 * ## Whose Ready toggle it is, and who the leader is — both from the server
 *
 * A member's id is a hashed participant id the browser cannot derive, and the
 * display name is not unique (an unnamed key is "friend"), so no client can work
 * out which member it is. It does not have to: the room record carries a
 * caller-scoped `you: { leader, ready }` (w25), beside the `you` the constructed
 * table has always had. The draft toggle's label is that flag rather than a
 * latch set by our own call — which is what used to make a reload mid-lobby read
 * "Ready" while the room knew otherwise (wave 23's stated cost) — and `leader`
 * is what decides who gets the table's settings.
 *
 * Both default FALSE when the field is absent (`rooms/api.ts`'s `parseYou`), so
 * a server that predates them leaves nobody in charge. That costs the leader a
 * control; it can never hand one to somebody else.
 *
 * The operator's flow (`docs/handoff/w13.md`): a room list, a room, a game
 * type, then *"once both players have a valid deck loaded the game can be
 * started"*. What this screen used to be — one person choosing BOTH decks and
 * sending a link — is the shape they rejected in exactly those words: *"this is
 * not how any of this should work"*. So there is no picker here for anybody's
 * deck but your own, and no call this file can make that names another member.
 *
 * ## The server is the authority, and it is asked once per deck
 *
 * Loading a deck is `PUT /api/tables/rooms/:roomId/deck`, which checks it with
 * the gate and stores the verdict; that stored verdict is what the match starts
 * from. The Ready toggle is disabled while your deck is illegal, and the server
 * refuses the same thing with the same sentence — the disabled button is a
 * courtesy, the refusal is the control.
 *
 * ## Choosing a deck IS loading it, and the ROOM's pool decides which decks
 *
 * The operator, of the Load button this used to have: *"just 'I'm ready' is
 * enough."* So picking a deck sends the `PUT` itself; there is no second thing
 * to press.
 *
 * The pool is the TABLE's, not the seat's (w25). Operator, 2026-09-27: *"the
 * room leader can change the set or other settings"* and *"people who join can
 * only select from the deck dropdown"*. So the pool is READ from the room
 * record, the leader alone gets a control that moves it
 * (`PATCH /api/rooms/:id` → `rooms.setFormat`), and a deck already chosen is
 * re-sent when the pool moves under it — on every browser, because it is
 * everybody's stored verdict the server clears, not only the leader's.
 *
 * `PUT …/deck` therefore names a deck and nothing else. It used to carry the
 * caller's own `rules`, which is how two players could sit at one table holding
 * decks legal in two different pools; the server now refuses a body that
 * carries `rules` at all (400), so there is no version of this screen that can
 * quietly disagree with the room about what was checked.
 *
 * The pool also NARROWS the deck list to the decks legal in it, which is one
 * `GET /api/tables/legal/:format` per era — see `legalDecksIn` for why the
 * gate answers it, and why every deck is offered when the era could not be
 * asked about. The answer is remembered per pool, so moving
 * back to one already asked about costs nothing.
 *
 * A room whose record has not been read yet, or a server that sends no
 * `format`, falls back to the NEWEST pool (`newestFormat`) — the same default
 * the server applies at create, and deliberately not `formats[0]`, which is
 * the oldest power-summer era (2008-07-25) and is where every room used to
 * open.
 *
 * Each option also says what COLOUR its deck is (wave 27 §D), folded out of the
 * deck's own card list by the one fold `DeckView.tsx` exports — see
 * {@link deckOptions} for where the costs come from and {@link optionLabel} for
 * why the option says `WU` in letters while the symbols sit beside the control.
 *
 * ## Waiting for the other person is the job
 *
 * The table — your own deck and verdict, and whether each player is ready —
 * is read from the room again whenever the server says it changed
 * (`@hadoku/game-ui/rooms/feed.ts`): no timer reads it.
 * When both are ready either browser asks the server to start; the
 * server answers one match to both, and `matchId` appearing on the table is
 * what sends each player to `#/match/<id>` — including a player who never
 * pressed anything.
 *
 * ## Two clients, and the room decides which (D19a)
 *
 * A room is created `builtin` — this table — or `streamed`, which is Forge's
 * own desktop client running in a container per seat and shown through the
 * server's `/stream/**` route. The choice is the ROOM's, made once at create
 * and never again, so this screen reads it and renders one of two bodies; it
 * offers no switch, because there is nothing to switch to mid-room.
 *
 * The mode comes from `GET /api/rooms/:id`, read beside the table, and is
 * latched the first time it is read: a later answer cannot turn a room someone
 * is sitting in into the other kind. A read that fails leaves the mode unknown
 * and this renders the builtin table — the same direction `parseRoomView`
 * defaults in, and the same outage the table read is already reporting in
 * words a few lines below.
 *
 * ## Without a room
 *
 * `#/play` has nothing left to do: a match against a person starts in a room.
 * It points back at the room list rather than rendering a table with no room.
 *
 * ## Where this sits in the room shell (w106 §M)
 *
 * `screens/ConstructedScreen.tsx` is now the thin route entry point only: it builds the room's
 * injected clients (the table client, the room feed, …) and provides them through
 * `rooms/game-clients.tsx`'s generic context, then renders {@link RoomTableScreen} from here.
 * Everything below — the whole room screen, Magic's deck/mode/tournament/gauntlet state
 * included — reads those clients back with `useGameClients`, never as function parameters.
 *
 * `registerGameRoomUi('draft', …)` and `registerGameRoomUi('constructed-1v1', …)` run once, at
 * this module's import, the same way `@hadoku/game-ui/rooms/external-games.tsx` registers each
 * configured external game — not on every render, which is what both did before this move. What
 * they register are small
 * context-reading components ({@link DraftSetup}, {@link DraftGame}, {@link ConstructedSetup},
 * {@link ConstructedGame}): `RoomTableScreen` is still the one place that owns the state, because
 * `constructed-1v1`'s `setup` and `game` are drawn TOGETHER, in the same render, and only ONE
 * stateful owner can answer both without running every effect below twice. What those four
 * components own is reading that state back out — `useMagicRoomUi()`, a React context of its own
 * (Magic's, not `game-clients.tsx`'s: it is not what the room shell hands in, it is what this
 * module hands its OWN four registrants) — rather than closing over `RoomTableScreen`'s locals
 * the way the two inline `registerGameRoomUi` calls here used to.
 */

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEventHandler,
  type PointerEventHandler,
  type ReactNode,
} from 'react';

import {
  CONSTRUCTED_LIMITS,
  deckColorsByName,
  LIMITED_MIN_MAIN_DECK_SIZE,
  mainDeckSize,
  moveToMain,
  type Deck,
  type DeckColor,
} from '@hadoku/deck';
import { LIBRARY_CARD_COSTS, LIBRARY_DECK_STYLES, type DeckStyle } from '@hadoku/deck/library';
/**
 * Aliased on import: `./tables.ts` separately exports its own, unrelated
 * `RoomTable` (a seat's whole state at one table), and the two would clash by
 * name if both were imported bare into this file.
 */
import { AI_SEAT, DEFAULT_ROOM_SETTINGS, isMagicGameType, magicGame, OPEN_ROOM_LOCKS, POD_SEATS, roomAiOf } from '@hadoku/shared';
import { clockOn, FREE_PICK, roomLiveFeedKey, type ClockStart, type ConstructedMode, type GauntletView, type PodView, type RoomMode, type RoomTable as SharedRoomTable, type TournamentDecks } from '@hadoku/shared';

import { navigate } from '@hadoku/game-ui/screens/route.ts';
import { myDecksClient, type MyDeck, type MyDecksClient } from '../deck/myDecks.ts';
import { listBuiltDecks, type BuiltDeck } from '../deck/builtDecks.ts';
import { followMatchOnce, openNewMatch } from '../play/live/matchStart.ts';
import { PodScreen } from './PodScreen.tsx';
import { DraftLobby } from './DraftLobby.tsx';
import { ActionButton } from '@hadoku/game-ui/components/ActionButton.tsx';
import { Avatar, faceOf, NO_FACE, type Face } from '@hadoku/game-ui/components/Avatar.tsx';
import { PlayerName } from '@hadoku/game-ui/room/look.tsx';
import { mainDeckColors } from '../components/DeckView.tsx';
import { assignDeckArt, libraryDeckArt, rankDeckArt, traitsOfDraftCard, withCover, type DeckArtChoice } from './deckArt.ts';
import { artCredit, useAnyArtist } from '../draft/artists.ts';
import { artReady, cardImageUrl, prefetchCardImages } from '../draft/cardImage.ts';
import { browseNeighbours, poolNeighbours } from './deckNeighbours.ts';
import { firstFaces, useDeckSwap } from './deckSwap.ts';
import { cardIndex, withSuggestedBasics } from '../deck/build.ts';
import { dckTextOf, deckFromPool, draftBuild, savedBuild } from '../draft/deckFromPool.ts';
import type { DraftTransport } from '../draft/socket.ts';
import type { DraftCard } from '../draft/types.ts';
import {
  roomsClient,
  streamPath,
  streamReachable,
  type ClientMode,
  type Fetch,
  type GameType,
  type JoinOutcome,
  type RoomMember,
  type RoomOutcome,
  type RoomView,
  type RoomsClient,
} from '../rooms/api.ts';
import { MatchRules } from '../rooms/MatchRules.tsx';
import { RoomHeader } from '../rooms/RoomHeader.tsx';
import { gameRoomUiFor, registerGameRoomUi, type GameRoomUi, type GameSetupProps } from '@hadoku/game-ui/rooms/game-setup.ts';
import { useGameClients } from '@hadoku/game-ui/rooms/game-clients.tsx';
import { RoomShell } from '@hadoku/game-ui/rooms/screen/RoomShell.tsx';
import { RoomSignups } from '../front/Signups.tsx';
import { ClassicOptions, toggledFreePick, type Browse } from './constructed-mode/ClassicOptions.tsx';
import { GauntletOptions } from './constructed-mode/GauntletOptions.tsx';
import { AllRandomOptions } from './random/AllRandomOptions.tsx';
import { GauntletScreen } from './gauntlet/GauntletScreen.tsx';
import { seatFaces } from './gauntlet/seats.tsx';
import { membersHere } from '@hadoku/game-ui/seats/platform.ts';
import { RoomSpectators } from './RoomSpectators.tsx';
import './pod/PodSeats.css';
import { freshRoomMode, ModeRow } from './constructed-mode/ModeRow.tsx';
import { StatusPill, TICK } from '@hadoku/game-ui/components/StatusPill.tsx';
import { useLeaderAsk } from './leader/LeaderAsk.tsx';
import { entrantLookup, heldFor, myCurrentTable, passRoomLeader, relayedPodSource, type HeldAt } from './pod/client.ts';
import { TablePage, type TableReady } from './pod/TablePage.tsx';
import { TableSideboard } from './TableSideboard.tsx';
import { doorGo, firstGameToFollow, seatAt, tableDoor } from './tableDoor.ts';
import { GoLink } from './GoLink.tsx';
import { useRoomSounds } from './roomSounds.ts';
import { PodLobby } from './pod/PodLobby.tsx';
import { SeatsOpenNote, useSeatsShutUntil } from '@hadoku/game-ui/room/seatsOpen.tsx';
import { RoomHub } from './pod/RoomHub.tsx';
import { leavingDrops, podDealable } from './pod/wire.ts';
import { TableCard } from './TableCard.tsx';
import { resolveTable } from './tableActions.ts';
import {
  RANDOM_DECK,
  isEra,
  legalDecksIn,
  newestFormat,
  pickRandom,
  type DeckRef,
  type LegalSweep,
  type RoomPlayer,
  type RoomTable,
  type TableDeck,
  type GauntletEraOption,
  type GauntletOutcome,
  type StartOutcome,
  type TableFormat,
  type TablesClient,
} from './tables.ts';
import { SettingsGear } from '@hadoku/game-ui/settings/Settings.tsx';
import { DeckPeek, usePeekHover, useTouchPeek, type PeekLine, type PeekList } from './DeckPeek.tsx';
import { libraryPeekList, namedPeekLine, useNamedArt } from './libraryPeek.ts';
import { DeckTile } from './DeckTile.tsx';
import { DeckFilterBar } from './DeckFilterBar.tsx';
import { NO_DECK_FILTER, deckPasses, type DeckFilter } from './deckFilter.ts';
import { byWinRate, type DeckRecords } from '../stats/deckOrder.ts';
import { takeWarmRoom } from '../rooms/warm.ts';
import { CloseRoom } from '../rooms/CloseRoom.tsx';
import { RoomDeck } from '../rooms/RoomDeck.tsx';
import type { RoomFeed } from '@hadoku/game-ui/rooms/feed.ts';
import { clearJoined, markJoined } from '../rooms/joined.ts';
import { latestReads } from '../rooms/latest.ts';
import { useChromeShell } from '@hadoku/ui-shell/chrome/shell';
import { startingText, useQueuePlace } from './queue-place.ts';

/** How often a seat that has no stream yet asks again. */
export const STREAM_PROBE_MS = 5000;

type Loaded = { formats: TableFormat[]; decks: TableDeck[] };

/**
 * A pool, as the screen names it: the id and the pool's own name.
 *
 * The same text in the leader's `<option>` and in the fixed value everybody else
 * reads, so the two screens are not two vocabularies. A pool the catalogue does
 * not hold is shown as its bare id rather than blank — the room said it, and a
 * value the screen cannot expand is still the value.
 */
/**
 * One row of the deck chooser: what it sends, what it reads, what colour it is,
 * and which card's art stands for it.
 *
 * The colours are folded once, here, and used twice — in the row's own pips and
 * in the pips beside the control — so the two cannot disagree with each other.
 */
export interface DeckOption {
  value: string;
  /** The whole name, which the tile's title and every accessible name carry. */
  label: string;
  /**
   * A library deck's two halves, from its file's own `Archetype` and `Pilot`:
   * the tile draws the deck on its first line and who played it on the second.
   * Absent for any other deck, which draws `label` alone.
   */
  name?: string;
  pilot?: string;
  colors: readonly DeckColor[];
  /** The deck's cards that could stand for it, best first (`deckArt.ts`). */
  art?: readonly DeckArtChoice[];
  /**
   * The Scryfall id of the card whose art represents this deck on the page it is
   * shown on — {@link assignDeckArt} over `art`, so no two tiles repeat a card —
   * or undefined when nothing in the list could be resolved.
   */
  artId?: string | undefined;
  /** The list a hover shows beside the tile (`DeckPeek.tsx`). */
  list?: PeekList;
  /** The selection's play style for a library deck; none for anything else. */
  deckStyle?: DeckStyle;
}

/** What a deck's peek draws. */
export type PeekedDeck = Pick<DeckOption, 'label' | 'name' | 'pilot' | 'colors' | 'deckStyle'> & { list: PeekList };

/** A library deck as its tile and its peek draw it: the wire sends its lines by name. */
export function libraryDeckPeek(d: TableDeck): PeekedDeck {
  return {
    label: d.name,
    name: d.archetype,
    pilot: d.pilot,
    list: libraryPeekList(d.main, d.sideboard),
    deckStyle: LIBRARY_DECK_STYLES[d.id],
    colors: deckColorsByName(
      d.main.map((line) => line.name),
      LIBRARY_CARD_COSTS,
    ),
  };
}

/** A "My decks" option's value: the pod it was drafted in, never a library id. */
const MY_DECK = 'mine:';

/* ── a drafted deck ───────────────────────────────────────────────────── */

/** Basics in an auto-built limited deck: the limited convention, one number. */
export const DRAFTED_BASICS = 17;

/**
 * A playable deck out of a drafted pool, with no choices asked: what a finished
 * draft with no saved build (or an unreadable one) is shown as.
 *
 * `#/deck/<podId>` is where a pool is refined into forty cards; this is only the
 * stand-in, and it has to be a deck Forge could actually play — which means
 * lands, because a maindeck of 45 spells and no lands is legal by every rule we
 * check and unplayable at the table.
 *
 * Everything drafted goes in the maindeck (45 ≥ `LIMITED_MIN_MAIN_DECK_SIZE`, and
 * a card you did not draft has no way in — `newDeck` opens with the pool
 * sideboarded and only `moveToMain` moves anything), and `DRAFTED_BASICS` basics
 * are split by the maindeck's own coloured pips, through the editor's Auto
 * (`withSuggestedBasics`) aimed at the maindeck plus seventeen. The basics come
 * from the table rather than the pool, which is what `setBasicLand` is and what
 * the gate's `splitBasicLands` exempts from the pool check.
 */
export function draftedDeckOf(draftId: string, pool: readonly DraftCard[]): Deck {
  let deck = deckFromPool(draftId, pool);
  for (const entry of [...deck.sideboard]) deck = moveToMain(deck, entry.card, entry.count);
  return withSuggestedBasics(deck, cardIndex(pool), mainDeckSize(deck) + DRAFTED_BASICS);
}

/**
 * The era's sets, as symbols. Operator: *"constructed selections should show the
 * set symbols that are in that era."*
 *
 * `GET /api/tables/formats` already sends each era's `sets`, so this is C's
 * `SetSymbol` on that list and nothing more — no host, no image, no WotC file: a
 * Keyrune glyph with the raw code beside it (D20, `docs/LICENSING.md` §3.2).
 * A drafted pool has no set list and draws nothing, which is the truth about it:
 * a cube is not an era.
 */

/* ── the era's sets, grouped by block (wave 28 §C, item 1) ─────────────── */

/**
 * Which block Scryfall files each set the eras are made of under.
 *
 * **A static map, on purpose, and here is the reason** — the alternative was to
 * put the block in the pool fixtures through their own generator
 * (`games/magic/packages/deck/src/library/build-pool-fixture.ts`), and that generator
 * **cannot answer the question**. It reads `$CARDTABLE_SCRYFALL_DIR/cards.jsonl`,
 * Scryfall's `default_cards` bulk export, and a Scryfall CARD object carries
 * `set`, `set_name` and `set_type` and **no `block` field at all** (verified
 * against the committed corpus: every key of a card row is listed by
 * `head -1 cards.jsonl`, and `block` is not among them). `block` and `block_code`
 * live on the SET object, which only `api.scryfall.com/sets` serves, so the
 * fixture route would have meant a new network dependency in a generator that has
 * none — for twelve rows that cannot change, because the eras are frozen.
 *
 * So: twelve codes, four groups, each one verified against
 * `https://api.scryfall.com/sets` on 2026-09-28 rather than remembered —
 *
 *   ZEN WWK ROE → Zendikar (`zen`)
 *   SOM MBS NPH → Scars of Mirrodin (`som`)
 *   ISD DKA AVR → Innistrad (`isd`)
 *   M11 M12 M13 → Core Set (`lea`)
 *
 * The core sets really are one Scryfall block whose `block_code` is `lea`, i.e.
 * Alpha, 1993. That is why {@link groupSetsByBlock} does not order blocks by
 * their own earliest set: it would put the core block in front of everything.
 */
interface SetBlock {
  readonly block: string;
  readonly blockCode: string;
}

const ZENDIKAR: SetBlock = { block: 'Zendikar', blockCode: 'zen' };
const SCARS: SetBlock = { block: 'Scars of Mirrodin', blockCode: 'som' };
const INNISTRAD: SetBlock = { block: 'Innistrad', blockCode: 'isd' };
const CORE: SetBlock = { block: 'Core Set', blockCode: 'lea' };

/** A set this screen has no block recorded for still draws, in a group of its own. */
const UNKNOWN_BLOCK: SetBlock = { block: 'Other sets', blockCode: 'other' };

const SET_BLOCKS: Readonly<Record<string, SetBlock>> = {
  ZEN: ZENDIKAR,
  WWK: ZENDIKAR,
  ROE: ZENDIKAR,
  SOM: SCARS,
  MBS: SCARS,
  NPH: SCARS,
  ISD: INNISTRAD,
  DKA: INNISTRAD,
  AVR: INNISTRAD,
  M11: CORE,
  M12: CORE,
  M13: CORE,
};

/** One block's worth of an era: the block, and the era's sets that belong to it. */
export interface SetBlockGroup {
  readonly block: string;
  readonly blockCode: string;
  readonly codes: string[];
}

/**
 * An era's sets, gathered into their blocks.
 *
 * Order: the sets arrive in release order (`GET /api/tables/formats` sends the
 * format's own list, and `standardPoolAt` builds it oldest-first), and that order
 * is kept INSIDE each group. The groups themselves come in first-appearance
 * order, except that the core-set block goes last and an unrecognised set's group
 * after it. Core last rather than in place because a core set is not part of the
 * story its neighbours tell, and because `M12` sits between `NPH` and `ISD` in
 * release order — leaving it there would split the two expansion blocks it falls
 * between, which is exactly the cramped, ungrouped look the operator objected to.
 */
export function groupSetsByBlock(sets: readonly string[]): SetBlockGroup[] {
  const groups = new Map<string, SetBlockGroup>();
  for (const code of sets) {
    const meta = SET_BLOCKS[code.toUpperCase()] ?? UNKNOWN_BLOCK;
    const held = groups.get(meta.blockCode);
    if (held === undefined) groups.set(meta.blockCode, { ...meta, codes: [code] });
    else held.codes.push(code);
  }
  const rank = (blockCode: string): number =>
    blockCode === UNKNOWN_BLOCK.blockCode ? 2 : blockCode === CORE.blockCode ? 1 : 0;
  // Stable sort, so first-appearance order survives inside a rank.
  return [...groups.values()].sort((a, b) => rank(a.blockCode) - rank(b.blockCode));
}

/**
 * The era's sets, as symbols and NOTHING else.
 *
 * Operator, 2026-09-28: *"this is ugly, just the symbols is okay. group them by
 * block and make them bigger."* So the raw set code that used to sit beside every
 * glyph is gone, the glyph is `2rem` (`screens.css`), and the sets are clustered
 * into their blocks with a gap between clusters.
 *
 * **The code is gone from the TEXT, not from the DOM's reach.** Hiding it in CSS
 * would have left it in `textContent`, which is a test that passes against a row
 * nobody can read — the trap the old `<option>` comment warned about. So the row
 * carries no text at all, and every set is still identifiable: `data-set` and a
 * `title` per glyph, and the block's name and its codes in the group's
 * `aria-label`, which is what a screen reader gets instead of twelve bare glyphs.
 *
 * Keyrune glyphs, from a third-party font — never a WotC file and never
 * `svgs.scryfall.io` (D20, `docs/LICENSING.md` §3.2). This deliberately does not
 * use `components/ManaPip.tsx`'s `SetSymbol`, which renders the code beside the
 * glyph by construction and is `CardTile`'s, not this screen's.
 *
 * A drafted pool has no set list and draws nothing, which is the truth about it:
 * a cube is not an era.
 */
/**
 * The most set symbols this row draws, however long a format's legal list is.
 *
 * Legacy never rotates, so its legal-set list is Forge's whole `Sets:` line up
 * to the era's date — 150+ codes by the eras this wave adds, against a dozen
 * for Standard. `groupSetsByBlock` renders fine at that size (small glyphs,
 * one block per cluster), but a row that long stops being "the era's set
 * symbols" and starts being Magic's entire set history, which answers a
 * different question than the one this row exists for. Chosen: the newest
 * {@link MAX_POOL_SETS}, which is what a player actually associates the era
 * with — Forge's `Sets:` line is oldest-first (verified against
 * `forge/forge-gui/res/formats/Archived/Legacy/*.txt`), so the newest sets are
 * the LAST entries, never a random sample.
 */
const MAX_POOL_SETS = 40;

/** How far a mouse has to move before a press on the sets row counts as a drag, not a click. */
const SETS_DRAG_SLOP = 4;

/**
 * Drags `.lobby__sets` sideways with a mouse (item 2b: *"maybe we make this horizontall
 * scrollable? do not display a scroll bar though, just allow it to be dragged."*). Touch already
 * gets this for free — `overflow-x: auto` (`screens.css`) is a native scroller on a touchscreen,
 * no JS needed — but a mouse has no equivalent gesture to pan one, so a press-and-move here moves
 * `scrollLeft` directly by the same distance, with `setPointerCapture` keeping every further
 * event routed here even once the pointer has left the row.
 *
 * A drag that actually moved must not ALSO fire the click the press would otherwise end in —
 * nothing under this row is clickable today, but the row still owns the row's own clicks, not
 * whatever a glyph becomes later. `onClickCapture` is the ROW's, fired on the way down to
 * whatever the pointer lifted over, before that element's own click handler (if it ever grows
 * one) sees the event at all.
 */
function useDragScroll(): {
  onPointerDown: PointerEventHandler<HTMLElement>;
  onPointerMove: PointerEventHandler<HTMLElement>;
  onPointerUp: PointerEventHandler<HTMLElement>;
  onPointerCancel: PointerEventHandler<HTMLElement>;
  onClickCapture: MouseEventHandler<HTMLElement>;
} {
  const drag = useRef<{ x: number; scrollLeft: number; moved: boolean } | null>(null);
  // Outlives `drag` itself (cleared the moment the gesture ends) long enough to reach the click
  // that follows the pointerup in the same gesture.
  const suppressClick = useRef(false);
  const end = (event: { currentTarget: HTMLElement; pointerId: number }): void => {
    const held = drag.current;
    if (held === null) return;
    if (held.moved) suppressClick.current = true;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    drag.current = null;
  };
  return {
    onPointerDown: (event) => {
      if (event.pointerType !== 'mouse') return;
      drag.current = { x: event.clientX, scrollLeft: event.currentTarget.scrollLeft, moved: false };
      // Capture is best-effort: a pointer id a dispatcher raised outside the real input pipeline
      // (a synthetic test event, say) is one a browser can refuse to capture — the drag still
      // works without it, just no longer immune to the pointer later straying off the row.
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // See above.
      }
    },
    onPointerMove: (event) => {
      // Explicit, not merely implied by `drag.current` staying null for a pointer type
      // `onPointerDown` never set it for: this row's own touch scroll is native and this hook
      // must stay inert for it at every handler, not only the one that happens to gate the rest.
      if (event.pointerType !== 'mouse') return;
      const held = drag.current;
      if (held === null) return;
      const dx = event.clientX - held.x;
      if (Math.abs(dx) > SETS_DRAG_SLOP) held.moved = true;
      event.currentTarget.scrollLeft = held.scrollLeft - dx;
    },
    onPointerUp: (event) => {
      if (event.pointerType !== 'mouse') return;
      end(event);
    },
    onPointerCancel: (event) => {
      if (event.pointerType !== 'mouse') return;
      end(event);
    },
    onClickCapture: (event) => {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

function PoolSets({ format }: { format: TableFormat | null }) {
  const drag = useDragScroll();
  if (format === null || format.sets.length === 0) return null;
  const sets = format.sets.length > MAX_POOL_SETS ? format.sets.slice(-MAX_POOL_SETS) : format.sets;
  return (
    <p className="lobby__sets" data-testid="pool-sets" data-sets={sets.join(' ')} {...drag}>
      {groupSetsByBlock(sets).map((group) => (
        <span
          key={group.blockCode}
          className="lobby__block"
          data-testid="pool-block"
          data-block={group.blockCode}
          data-sets={group.codes.join(' ')}
          aria-label={`${group.block}: ${group.codes.join(' ')}`}
        >
          {group.codes.map((code) => (
            <i
              key={code}
              className={`ss ss-${code.toLowerCase()}`}
              data-set={code}
              title={code}
              aria-hidden="true"
            />
          ))}
        </span>
      ))}
    </p>
  );
}

/* ── the deck chooser, which is not a dropdown (wave 28 §C, item 2) ─────── */

/**
 * A deck's art: a slice of the card the art rule chose, or nothing.
 *
 * **A lookup, not a URL.** The id goes to `cardImageUrl`, the one function in
 * this app that builds an image URL: the server's art route, which resolves it
 * — so repointing a card is still a one-line data edit and
 * this component names no host (D15). No bytes ship in the bundle: this is an
 * `<img src>` at a remote origin, and D18 repealed the restriction on which one.
 *
 * `normal` is what `cardImageUrl` defaults to: the whole card face, unmodified.
 * The SLICE is a CSS crop of those bytes for layout — `object-fit: cover` on a
 * short box — which is what *"a partial art that represents the deck"* asks for,
 * and it is a display crop rather than an `art_crop` URL, so we are still not
 * copying anybody's image metadata — but it is art shown without its frame all
 * the same, so it is credited like one.
 *
 * Decorative, and deliberately: `alt=""` plus `aria-hidden`. The row's accessible
 * name is the DECK's name, and announcing "Primeval Titan" for a deck called
 * Kessig Titan would be telling a screen-reader user about our art rule.
 *
 * A URL that 404s (a CDN key never uploaded) only shows up at fetch time, so
 * `onError` falls back to the same empty band an unresolved id gets.
 *
 * The `<img>` goes in only once `artReady` has its bytes decoded, so it paints
 * whole on its first frame (fading in, `screens.css`) and never draws in half
 * loaded — the band stands in until then.
 *
 * The slice drops the illustrator and copyright line printed at the card's
 * foot, so the band carries them itself (Scryfall's image guidelines for art
 * shown cropped), and shows no art it cannot credit. `useAnyArtist` finds the
 * credit for any printing (the committed table, else the server's corpus), so
 * that rule blanks a tile only for an id no printing has.
 */
export function DeckArt({ artId }: { artId: string | undefined }) {
  const [broken, setBroken] = useState(false);
  const artist = useAnyArtist(artId ?? null);
  const url = artId === undefined ? null : cardImageUrl(artId);
  // A face already decoded draws on the tile's first render: no second pass over a grid of new tiles.
  const [decoded, setDecoded] = useState<string | null>(() => (url !== null && artReady(url, () => undefined) ? url : null));
  // A face that arrives after its tile eases in; one there from the tile's first frame is simply drawn.
  const [late] = useState(decoded === null);
  useLayoutEffect(() => {
    if (url === null) return;
    let live = true;
    if (artReady(url, () => live && setDecoded(url))) setDecoded(url);
    return () => {
      live = false;
    };
  }, [url]);
  if (url === null || typeof artist !== 'string' || broken || decoded !== url) {
    return <span className="deckpick__art deckpick__art--none" aria-hidden="true" />;
  }
  return (
    <span className={late ? 'deckpick__art deckpick__art--late' : 'deckpick__art'} aria-hidden="true">
      <img src={url} alt="" onError={() => setBroken(true)} />
      <span className="deckpick__credit">{artCredit(artist)}</span>
    </span>
  );
}

/**
 * A drafted deck as a chooser tile: its list, its colours and its art, all
 * from the pool it was drafted from — Free pick's "My decks" and the Decks
 * page draw drafted decks with this one fold.
 *
 * The cover, in order: the deck's best card, its next card when a deck above
 * shows that one (`assignDeckArt`), then `coverArtId` — the cover of the cube or
 * set it was drafted from (`MyDeck.coverArtId`) — and the empty band only when
 * there is none of those.
 */
export function draftedDeckOption(value: string, label: string, deck: Deck, pool: readonly DraftCard[], coverArtId?: string): DeckOption {
  // A drafted card carries its own id and its own mana value, so the art rule
  // needs no lookup table here — the pool IS the table.
  const byName = new Map(pool.map((card) => [card.name, card]));
  // A drafted card is its own face; a basic is not in the pool and is looked up by name.
  const draftedLine = (entry: { card: { name: string; set: string | null }; count: number }): PeekLine => {
    const card = byName.get(entry.card.name);
    return card === undefined
      ? namedPeekLine({ name: entry.card.name, count: entry.count, set: entry.card.set ?? undefined })
      : { name: card.name, count: entry.count, cost: card.manaCost, manaValue: card.manaValue, face: card };
  };
  return {
    value,
    label,
    list: {
      main: [...deck.main, ...deck.basics].map(draftedLine),
      sideboard: deck.sideboard.map(draftedLine),
    },
    colors: mainDeckColors(deck, cardIndex(pool)),
    art: withCover(
      rankDeckArt(
        deck.main.flatMap((entry) => {
          const card = byName.get(entry.card.name);
          if (card === undefined || card.manaCost.length === 0) return [];
          return [
            {
              name: card.name,
              count: entry.count,
              manaValue: card.manaValue,
              traits: traitsOfDraftCard(card.rarity, card.typeLine),
              scryfallId: card.scryfallId,
            },
          ];
        }),
      ),
      coverArtId,
    ),
  };
}

/** A drafter's saved build as the deck builder opens it (`draftBuild`), or the auto-built one (`draftedDeckOf`) when there is none or it cannot be read. */
export function openDraftedDeck(saved: string | null | undefined, draftId: string, pool: readonly DraftCard[]): Deck {
  const build = savedBuild(saved, true);
  return build === null ? draftedDeckOf(draftId, pool) : draftBuild(draftId, pool, build);
}

/**
 * The deck chooser: one card-like row per legal deck, and not a `<select>`.
 *
 * Operator, 2026-09-28: *"the deck chooser dropdown is very ugly, needs a
 * complete redesign. it should have a partial art that represents the deck and
 * the two colored symbols. we cannot use a standard dropdown for this."*
 *
 * ## What the dropdown's own comment got right, and what dissolved with it
 *
 * The previous author argued FOR the `<select>`, and one of their two reasons
 * dissolves the moment it stops being one: `<option>` has a text-only content
 * model, so a `<span>` React puts inside one stays in the DOM while the browser
 * draws only the option's text — every symbol in this app is a `::before`-driven
 * font glyph since D20, so a pip inside an `<option>` rendered as nothing at all,
 * and *"a test that counted pip elements inside an `<option>` would pass against
 * a dropdown that shows a player nothing"*. Real elements hold real glyphs, so
 * the pips are in the rows now.
 *
 * **The lesson survives, because it was never about `<option>`:** assert on what
 * a browser would paint. `constructed.test.ts` asserts the glyph CLASSES the
 * fonts define and the text the rows carry, not that some node exists inside
 * them.
 *
 * Their second reason was real: three e2e specs drove it with Playwright's
 * `selectOption` — `e2e/play.spec.ts`, `e2e/arrow.spec.ts`, `e2e/table-fit.spec.ts`
 * (`room-mode` and `streamed-live` only ever asserted its presence, so the old
 * comment's "six specs" was already stale). None of those files is this lane's,
 * so the shape here is chosen to make each re-aim ONE line: `deck-mine` stays on
 * the ROOT, every row carries `data-deck-id="<library id>"`, and the root carries
 * `aria-disabled` so `toBeEnabled()` still means something.
 * `docs/planning/wave28-evidence/C-deck-chooser-e2e-recipe.md` has the exact
 * before/after line for each spec.
 *
 * The `Name · WU` letters the dropdown carried are gone, and colour is still not
 * the only signal: a Mana-font pip draws the colour's LETTER inside the coloured
 * disc, and `DeckColors` names the colours in an `aria-label` besides. The
 * letters were in the text only because an `<option>`'s colour cannot be styled.
 *
 * ## Keyboard, which a div cannot get for free
 *
 * A `role="radiogroup"` of `role="radio"` BUTTONS: native buttons, so Space and
 * Enter activate without a handler, and `disabled` is the real thing rather than
 * a class. One row is in the tab order at a time (a roving `tabIndex`), and until
 * somebody presses something that stop is the CHOSEN row — otherwise Tab would
 * land on one deck while another is checked. Arrow keys move focus and choose, as
 * the ARIA radio-group pattern says; choosing on arrow is also what the
 * `<select>` did, since a closed native select fires `change` on every arrow
 * press, so no extra `PUT` per keystroke has been introduced. Home and End jump
 * to the ends, and nothing wraps — a `<select>` does not wrap either, and here
 * wrapping past the end would silently re-roll onto another deck.
 *
 * `aria-checked` is what says which deck is chosen; `data-chosen` on the root is
 * the same fact for a test, and the row also paints a mark.
 */
/** The library decks a pool offers, as the grid lists them: winners first (`stats/deckOrder.ts`). */
function libraryOptions(decks: readonly TableDeck[], records: DeckRecords): DeckOption[] {
  return byWinRate(
    decks.map((d) => {
      const peek = libraryDeckPeek(d);
      return { value: d.id, ...peek, art: libraryDeckArt(peek.list) };
    }),
    records,
  );
}

/** A list as one grid shows it: each deck's art chosen over the whole list, so no two tiles repeat a card (the operator, 2026-10-11). */
function withDeckArt(shown: readonly DeckOption[]): DeckOption[] {
  const artIds = assignDeckArt(shown.map((o) => o.art ?? []));
  return shown.map((o, i) => ({ ...o, artId: artIds[i] }));
}

/** Free pick's tab and era, narrowing the whole offer. */
function browsed(options: readonly DeckOption[], eraOfDeck: ReadonlyMap<string, TableFormat>, browse: Browse): DeckOption[] {
  if (browse.family === 'mine') return options.filter((o) => o.value.startsWith(MY_DECK));
  return options.filter((o) => {
    const era = eraOfDeck.get(o.value);
    return era !== undefined && era.family === browse.family && (browse.era === '' || era.id === browse.era);
  });
}

/** How long a grid stands before the lists beside it warm: its own faces go first. */
const NEIGHBOUR_WARM_DELAY_MS = 600;

/** Tiles past this many arrive with the last of the stagger (`--deckpick-i` in `screens.css`): a long list is not a long wait. */
const ENTER_STAGGERED = 24;

export function DeckChooser({
  options: given,
  value,
  disabled,
  onChoose,
  empty,
  pending = false,
  pendingTiles = 8,
  swapKey = '',
  tileAction,
}: {
  options: readonly DeckOption[];
  value: string;
  disabled: boolean;
  onChoose: (value: string) => void;
  /** The pool has not said which decks it offers: tiles' outlines where they will be. */
  pending?: boolean;
  /** How many outlines `pending` draws. */
  pendingTiles?: number;
  /** Which list this is (an era, a tab): a change crossfades the old tiles into the new (`deckSwap.ts`). */
  swapKey?: string;
  /** Drawn in place of the tiles when there are none, if given. */
  empty?: string | undefined;
  /** A control drawn over a tile's corner, beside the tile's button rather than inside it. */
  tileAction?: (option: DeckOption) => ReactNode;
}) {
  const swap = useDeckSwap(given, swapKey, pending, pendingTiles);
  const options = swap.shown;
  /**
   * Where each held old tile stands, by key, read while it still holds its box: once the new tiles
   * take the grid's flow, it is lifted over that same box to fade out (`swap.crossing`).
   */
  const leavingEls = useRef(new Map<string, HTMLElement>());
  const leavingAt = useRef(new Map<string, CSSProperties>());
  useLayoutEffect(() => {
    if (swap.crossing) return;
    leavingAt.current = new Map(
      [...leavingEls.current].map(([key, el]) => [key, { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }]),
    );
  });
  const holdLeaving = (key: string) => (el: HTMLElement | null) => {
    if (el === null) leavingEls.current.delete(key);
    else leavingEls.current.set(key, el);
  };
  /** Where Tab lands. Null until the reader moves it, so it follows the choice. */
  const [focus, setFocus] = useState<number | null>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  /**
   * Which decks are drawn, and in what order: content, not the array's own
   * identity (`byWinRate` returns a fresh array on every records update).
   */
  const optionKey = options.map((o) => o.value).join('\u0000');
  /** The list as last committed, for a hover's delay to measure when it ends. */
  const drawn = useRef({ options, optionKey });
  useLayoutEffect(() => {
    drawn.current = { options, optionKey };
  });

  /**
   * The tile whose list is open, by its deck (`usePeekHover`), and the list it
   * was placed over. Nothing closes it when the grid changes: it is drawn only
   * while that same list is, which the render decides. An effect that closed it
   * instead ran a task after the list it reacted to was committed, and so
   * cancelled a hover that began on a tile in between — the CI-only red of
   * `constructed.test.ts`'s "a peeked list the pointer can reach" (run
   * 41358378234), made certain by `deckChooser.test.ts`.
   */
  const hover = usePeekHover<string>();
  // Touch's long-hold way into the same peek (item 2c) — see `DeckPeek.tsx`'s `useTouchPeek` for
  // why a hold that opens it never also chooses the tile.
  const touch = useTouchPeek<string>(hover);
  const peek = hover.peek;
  const [placedOver, setPlacedOver] = useState<string | null>(null);
  const locateTile = (value: string) => (): { anchor: DOMRect; bounds: DOMRect } | null => {
    const now = drawn.current;
    const tile = refs.current[now.options.findIndex((o) => o.value === value)];
    if (tile === null || tile === undefined) return null;
    setPlacedOver(now.optionKey);
    const screen = tile.closest('[data-testid="constructed"]') ?? document.documentElement;
    return { anchor: tile.getBoundingClientRect(), bounds: screen.getBoundingClientRect() };
  };
  const openPeekSoon = (value: string): void => hover.openSoon(value, locateTile(value));
  const peeked = peek === null || placedOver !== optionKey ? undefined : options.find((o) => o.value === peek.key);
  /** Where the pointer last was over the grid, so a scroll can find the tile now under it. */
  const pointerAt = useRef<{ x: number; y: number } | null>(null);
  const grid = useRef<HTMLDivElement | null>(null);
  const onScrolled = (): void => {
    hover.close();
    const at = pointerAt.current;
    if (at === null) return;
    const tile = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('[data-deck-id]');
    const index = tile === null || tile === undefined ? -1 : refs.current.indexOf(tile as HTMLButtonElement);
    const row = index < 0 ? undefined : options[index];
    if (row?.list !== undefined) openPeekSoon(row.value);
  };
  // The grid is never its own scroller: the room's screen, or the page, scrolls it.
  // A scroll does not bubble, so the listener is on the document in the capture
  // phase, and answers only a scroll of a box the grid is inside.
  const latestOnScrolled = useRef(onScrolled);
  latestOnScrolled.current = onScrolled;
  useEffect(() => {
    const onScroll = (event: Event): void => {
      if (event.target instanceof Node && grid.current !== null && event.target.contains(grid.current)) latestOnScrolled.current();
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, []);

  // A filter changes which tiles there are, so an index into the old list means
  // nothing: Tab goes back to following the choice.
  useEffect(() => {
    setFocus(null);
  }, [optionKey]);

  const chosen = options.findIndex((o) => o.value === value);
  const stop = focus !== null && focus < options.length ? focus : chosen >= 0 ? chosen : 0;

  const goTo = (index: number): void => {
    const next = Math.max(0, Math.min(options.length - 1, index));
    const row = options[next];
    if (row === undefined) return;
    setFocus(next);
    refs.current[next]?.focus();
    onChoose(row.value);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0;
    if (step !== 0) {
      event.preventDefault();
      goTo(stop + step);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      goTo(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      goTo(options.length - 1);
    }
  };

  return (
    <div
      className="deckpick"
      id="deck-mine"
      data-testid="deck-mine"
      role="radiogroup"
      aria-labelledby="deck-mine-label"
      aria-disabled={disabled ? 'true' : undefined}
      data-chosen={value}
      ref={grid}
      onKeyDown={disabled ? undefined : onKeyDown}
      onPointerMove={(event) => {
        if (event.pointerType !== 'touch') pointerAt.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerLeave={() => {
        pointerAt.current = null;
      }}
    >
      {[...options.map((option, index) => ({ option, index })), ...swap.leaving.map((option) => ({ option, index: -1 }))].map(({ option, index }) => {
        // One array, keyed by list: an old tile keeps its element from the switch until it has faded out.
        const key = `${index < 0 ? swap.leavingKey : swapKey}:${option.value}`;
        // A held old tile, lifted over the box it held once the new list draws, and fading there.
        const ghost = index < 0 && swap.crossing ? { className: 'deckpick__ghost', style: leavingAt.current.get(key) } : undefined;
        const forTouch = index >= 0 && option.list !== undefined ? touch(option.value, locateTile(option.value)) : null;
        const tile =
          index < 0 ? (
            // The last list going: no deck id, no focus, no press — a picture of the grid as it was.
            <DeckTile
              key={key}
              ref={tileAction === undefined ? holdLeaving(key) : undefined}
              option={option}
              className={tileAction === undefined && ghost !== undefined ? `deckpick__option--leaving ${ghost.className}` : 'deckpick__option--leaving'}
              style={tileAction === undefined ? ghost?.style : undefined}
              data-deck-id={undefined}
              tabIndex={-1}
              aria-hidden="true"
              inert
            />
          ) : (
            <DeckTile
              key={key}
              option={option}
              checked={option.value === value}
              role="radio"
              className={swap.cascade ? 'deckpick__option--in' : index < swap.boxes ? undefined : 'deckpick__option--grow'}
              data-testid="deck-option"
              style={{ '--deckpick-i': Math.min(index, ENTER_STAGGERED) } as CSSProperties}
              tabIndex={stop === index ? 0 : -1}
              disabled={disabled}
              ref={(el) => {
                refs.current[index] = el;
              }}
              onFocus={() => setFocus(index)}
              onClick={() => onChoose(option.value)}
              onPointerEnter={(event) => {
                if (event.pointerType !== 'touch' && option.list !== undefined) openPeekSoon(option.value);
              }}
              onPointerLeave={hover.closeSoon}
              onPointerDown={(event) => {
                // A press is a choice made: the list it was read from goes, and comes back on the
                // next hover. On touch — the only pointer type `forTouch.onPointerDown` itself
                // acts on — nothing is open yet to close; this starts the hold timer instead.
                hover.close();
                forTouch?.onPointerDown(event);
              }}
              onPointerMove={forTouch?.onPointerMove}
              onPointerUp={forTouch?.onPointerUp}
              onPointerCancel={forTouch?.onPointerCancel}
              onContextMenu={forTouch?.onContextMenu}
              onClickCapture={forTouch?.onClickCapture}
              aria-describedby={peeked !== undefined && peeked.value === option.value ? 'deck-peek' : undefined}
            />
          );
        return tileAction === undefined ? (
          tile
        ) : (
          <div
            key={key}
            ref={index < 0 ? holdLeaving(key) : undefined}
            className={ghost === undefined ? 'deckpick__cell' : `deckpick__cell ${ghost.className}`}
            style={ghost?.style}
          >
            {tile}
            {index >= 0 && tileAction(option)}
          </div>
        );
      })}
      {swap.outlines > 0 && <SkeletonTiles count={swap.outlines} />}
      {swap.outlines === 0 && swap.leaving.length === 0 && options.length === 0 && empty !== undefined && (
        <p className="deckpick__empty" data-testid="deck-none">
          {empty}
        </p>
      )}
      {peek !== null && peeked?.list !== undefined && (
        <DeckPeek
          id="deck-peek"
          label={peeked.label}
          name={peeked.name}
          pilot={peeked.pilot}
          colors={peeked.colors}
          deckStyle={peeked.deckStyle}
          list={peeked.list}
          anchor={peek.anchor}
          bounds={peek.bounds}
          onPointerEnter={hover.hold}
          onPointerLeave={hover.closeSoon}
        />
      )}
    </div>
  );
}

/**
 * What `screens/ConstructedScreen.tsx` injects through `rooms/game-clients.tsx`'s generic
 * context: the room's own table client, its feed, and every optional client a test stubs and
 * production builds for itself. The SAME shape `ConstructedScreenProps` used to be, just handed
 * in through context instead of as this component's own function parameters.
 */
export interface MagicRoomClients {
  client: TablesClient;
  feed: RoomFeed;
  rooms?: RoomsClient;
  streamFetch?: Fetch;
  rand: () => number;
  makeTransport?: () => DraftTransport;
  deckRecords: () => Promise<DeckRecords>;
  myDecks?: MyDecksClient;
}

export function RoomTableScreen({ roomId, tableId, step }: { roomId: string; tableId: string | undefined; step?: string | undefined }) {
  const {
    client,
    feed,
    rooms: givenRooms,
    streamFetch,
    rand,
    makeTransport,
    deckRecords: readDeckRecords,
    myDecks: givenMyDecks,
  } = useGameClients<MagicRoomClients>();
  const shellRef = useChromeShell('fit');
  const rooms = useMemo(() => givenRooms ?? roomsClient(), [givenRooms]);
  const myDecksStore = useMemo(() => givenMyDecks ?? myDecksClient(), [givenMyDecks]);
  // What the room list read before navigating here (`rooms/warm.ts`): the first
  // render is then the finished page. Every read below still runs as before.
  const [warm] = useState(() => takeWarmRoom(roomId));
  const [loaded, setLoaded] = useState<Loaded | null>(warm?.catalogue ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [table, setTable] = useState<RoomTable | null>(warm?.table ?? null);
  /** The table's reads and this screen's own writes of it, latest-wins (`../rooms/latest.ts`). */
  const [tableReads] = useState(latestReads);
  const [tableError, setTableError] = useState<string | null>(null);
  /**
   * The same refusal `tableError` holds, for a room of a game type Magic does not play. There is
   * no table to read for one (`http/routes.ts`'s `tableFor` 404s every room Magic does not play,
   * member or not) — joining it is the generic room read's own job, below, not this table read's.
   */
  const [genericJoinError, setGenericJoinError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deckId, setDeckId] = useState('');
  /**
   * One write at a time, held here and never drawn: greying every control for
   * the round trip made the room blink on each press (the operator, 2026-10-19:
   * *"whenever i click sit here or ai, i notice all the buttons flash"*). A press
   * while one is in flight waits its turn and goes out once it has answered.
   */
  const busyRef = useRef(false);
  const later = useRef<(() => void)[]>([]);
  const setBusy = (b: boolean): void => {
    busyRef.current = b;
    while (!busyRef.current && later.current.length > 0) later.current.shift()!();
  };
  /** True when a write is in flight: `run` is queued behind it. */
  const queued = (run: () => void): boolean => {
    if (!busyRef.current) return false;
    later.current.push(run);
    return true;
  };
  const [starting, setStarting] = useState(false);
  /** The pool's answer to "which decks are legal here", and one per pool kept. */
  const [legal, setLegal] = useState<LegalSweep | null>(warm?.sweep ?? null);
  const sweeps = useRef(new Map<string, LegalSweep>(warm?.sweep === undefined ? [] : [[warm.sweep.formatId, warm.sweep]]));
  /**
   * The room's pool as this screen last saw it, so a CHANGE can be told from a
   * first sighting. Null until the room has answered once: arriving in a room
   * whose pool is already set must not re-send a deck the server is holding
   * against that same pool, because a `PUT …/deck` stands you down
   * (`routes.ts`: a new deck un-readies you).
   */
  const seenPool = useRef<string | null>(null);
  const [startRefusal, setStartRefusal] = useState<string | null>(null);
  /** A start is in flight, or has been refused: not asked again on every read. */
  const asked = useRef(false);
  /** The picker is set from the server's copy of your choice exactly once. */
  const restored = useRef(false);
  /**
   * The join was refused. `need` is the first refusal, sent without a
   * password; `wrong` is a refusal for one we sent. The two are different
   * sentences to a person and the same response from the server, which cannot
   * tell us which it was without telling an outsider that the room exists.
   */
  const [locked, setLocked] = useState<null | 'need' | 'wrong' | 'rate-limited'>(null);
  const [password, setPassword] = useState('');
  /** Bumped to re-run the join with whatever `passwordRef` now holds. */
  const [attempt, setAttempt] = useState(0);
  const passwordRef = useRef('');
  /**
   * The room's own record: which client it runs, and who is in it. Streamed
   * rooms are drawn entirely from this — there is no deck to load and no
   * `players` list to read, so `table` says nothing useful about them.
   *
   * `resolved` flips on the first answer the screen keeps, success or failure, and
   * gates the body below so a streamed room never flashes the builtin table on
   * the way in. It is one extra concurrent request alongside the table read,
   * not a second round trip after it.
   */
  const [view, setView] = useState<RoomView | null>(warm?.view ?? null);
  /** Magic's part of the room, once it has been read. */
  const game = view === null ? null : magicGame(view);
  /** The room record's reads and this screen's own writes of it, latest-wins (`../rooms/latest.ts`). */
  const [roomReads] = useState(latestReads);
  const [resolved, setResolved] = useState(warm !== undefined);
  /** The pod's reads of the room are this screen's own (`relayedPodSource`): one read per ping, not one for each. */
  const podSource = useMemo(() => relayedPodSource(roomId), [roomId]);
  useEffect(() => {
    if (view !== null) podSource.land(view);
  }, [podSource, view]);
  /** Latched on the first read. A room does not change mode under its players. */
  const modeRef = useRef<ClientMode | null>(warm === undefined ? null : magicGame(warm.view).clientMode);
  /** A refusal from `ready` or `start`, in the server's own words. */
  const [draftError, setDraftError] = useState<string | null>(null);
  const [dealing, setDealing] = useState(false);
  /** A deal is in flight or was refused: not asked again on every read. */
  const askedDeal = useRef(false);
  /** Bumped by Try again, which is the only thing that re-asks by hand. */
  const [dealAttempt, setDealAttempt] = useState(0);

  /**
   * The room's game type, live rather than latched.
   *
   * Unlike `clientMode` — fixed at create — the leader may change the game type
   * while the room is in its lobby, and the server refuses the change once a
   * draft has started (`PATCH /api/rooms/:id` → 409) and clears every ready flag
   * when it allows it. So the screen follows it; latching would leave the room
   * drawing the game it was created as.
   *
   * A room record that could not be read leaves this false, which draws the
   * constructed table — the same direction `parseRoomView` defaults in, and the
   * behaviour every room had before there was a draft branch.
   */
  const draftRoom = view?.gameType === 'draft';
  /**
   * The room's own gameType string, read on its own rather than off `view` so neither effect
   * below re-subscribes on every polled `view` (a new object each read) — only when the game
   * type itself actually changes, which for a room already open never does.
   */
  const viewGameType = view?.gameType ?? null;
  /**
   * Known, not merely assumed: `null` until the room has answered at all, so the table read
   * below still runs on the very first render exactly as it always has — this only ever turns
   * true once a `rooms.get` answer names a type Magic does not play, and never turns true for a
   * Magic room (`view?.gameType` never flips away from Magic's own two once it is one of them).
   */
  const isKnownNonMagicRoom = viewGameType !== null && !isMagicGameType(viewGameType);
  const draftStartedAt = game?.draftStartedAt ?? null;
  const members = view?.members ?? [];
  const allReady = podDealable(game?.pod?.seats, members);
  /** Your own readiness in a DRAFT room, as the ROOM says it. Not a latch. */
  const iAmReady = view?.you.ready === true;
  /**
   * Whether the table's settings are yours.
   *
   * Two sources, and they are the same fact computed by the same server from the
   * same record: the room record's caller-scoped `you.leader` and the table
   * view's. Either arriving is enough — a draft room has no table, and a room
   * record that could not be read must not take the control off the leader of a
   * table that answered — and neither can be true for anybody else, because no
   * client computes it.
   */
  const iAmLeader = view?.you.leader === true || table?.you.leader === true;
  /** The member the room names as its leader, when the room said who is in it. */
  const leaderMember = members.find((m) => m.id === view?.leader) ?? null;
  /**
   * The pool the TABLE is on. The room's, or the newest one until the room has
   * said — never `formats[0]`, which is the oldest frozen pool and is where
   * every room used to open (operator, 2026-09-27: newest).
   */
  const poolId = game !== null && game.format !== '' ? game.format : newestFormat(loaded?.formats ?? []);
  /** The pool's own catalogue row: its name, and for an era its set list. */
  const poolFormat = loaded?.formats.find((f) => f.id === poolId) ?? null;
  /** Free pick: every library deck, whatever its era. No tab is the table's while it is on. */
  const freePick = poolId === FREE_PICK;
  const handSmoothing = view?.settings.handSmoothing ?? DEFAULT_ROOM_SETTINGS.handSmoothing;
  /** All Random's options once its pool is chosen (`parseRoomView` parses mode and options together). */
  /**
   * The mode and options the leader last asked for, from the ask until the room answers: the mode's
   * controls hold it rather than spring back to the room's for the round trip and then jump forward
   * (as `ClassicOptions` holds its year). A refusal clears it, and the controls are back on the room's.
   */
  const [askedMode, setAskedMode] = useState<RoomMode | null>(null);
  const shown: RoomMode | null = askedMode ?? (game?.mode == null ? null : ({ mode: game.mode, modeOptions: game.modeOptions } as RoomMode));
  const randomOptions = shown?.mode === 'random' ? shown.modeOptions : null;
  /**
   * Tournament mode (`docs/planning/tournament-mode-plan.md`): a Constructed
   * room plays a Swiss pod of its own mode, the same `RoomView.pod` a draft
   * room's does. `tournamentDecks` only matters once `tournament` is on.
   */
  const tournament = view?.settings.tournament === true;
  const clock = view !== null && view !== undefined && clockOn(view.settings, view.gameType);
  const tournamentDecks = view?.settings.tournamentDecks ?? DEFAULT_ROOM_SETTINGS.tournamentDecks;
  const pod: PodView | null = game?.pod ?? null;
  /** The pod's seats are still open — Tournament/Decks are the leader's, and seats, AI and Lock all act. */
  const tournamentLobby = tournament && pod !== null && pod.phase === 'lobby';
  /** Seats are locked: the bracket, standings and "your table" replace the lobby's seats entirely. */
  const tournamentRounds = tournament && pod !== null && (pod.phase === 'rounds' || pod.phase === 'done');
  /*
   * The tournament's rounds: my own table (if any) in the CURRENT round.
   * Computed here (ahead of the deck/table reads below) so a Gauntlet
   * tournament's own state effect, further down, can scope its reads to it.
   */
  const myTournamentTable: SharedRoomTable | undefined = myCurrentTable(pod, view?.tables ?? [], view?.you.id ?? null);
  /** A tournament Gauntlet table is scoped by this id; a non-tournament one reads `undefined` (the room's first table), same as before. */
  const gauntletTableId = tournament ? myTournamentTable?.id : undefined;

  // The formats and the decks — for a constructed table only. A draft room has
  // no deck to hold, and `routes.ts` refuses every table write it could make.
  //
  // NOT gated on the room record having answered. The catalogue read starts at
  // mount, as it always has, because holding it back until `rooms.get` answers
  // would put the deck picker a round trip later for EVERY constructed room to
  // save a draft room two cached GETs. What the guard does instead is discard
  // the answer: `draftRoom` flipping true re-runs this, the previous run's
  // cleanup clears `live`, and `loaded` stays null — so no picker is assembled
  // and the per-deck legality sweep (`picking`, below) never runs at all.
  useEffect(() => {
    if (draftRoom) return;
    let live = true;
    Promise.all([client.formats(), client.decks()])
      .then(([formats, decks]) => {
        if (!live) return;
        setLoaded({ formats, decks });
        // No pool is chosen here either: the room's is the pool, and until the
        // room answers `poolId` falls back to the newest of these. Nothing on
        // this screen ever picks one for the table.
        //
        // No deck is chosen for you. Choosing one is what loads it, and the
        // Ready button is dead until you have, so a default here would both
        // load a deck nobody picked and make Ready live on arrival.
      })
      .catch((err: unknown) => {
        if (live) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [client, draftRoom]);

  // The room's table: read now, and again whenever the feed says the room
  // changed (`@hadoku/game-ui/rooms/feed.ts` — never on a fast timer).
  //
  // ## Entering a room joins it
  //
  // Reaching a room by any route other than the list's Join button — an invite
  // link, a refresh, a bookmark, a second browser — used to leave you a
  // non-member. The server answers a non-member exactly as it answers a
  // missing room (`routes.ts` `tableFor`, deliberately: a different answer
  // would tell an outsider which rooms exist), so the screen said "this room
  // is not there" about a room that was, and read that 404 forever.
  //
  // Observed live 2026-09-19 on `r-8eb2a7cd614c`: the leader read it fine, the
  // second person got 404 on every read, and the room file on disk held
  // exactly one member. So a read that is refused tries to JOIN once, then
  // reads again.
  //
  // Only once, and only for a refusal. A locked room refuses the join too, and
  // retrying that on every read is a rate-limit trip and a password guessing
  // loop nobody asked for.
  //
  // **A draft room runs this too**, and that is the whole reason the read is not
  // switched off for one: the join-on-refusal here is what makes an invite link
  // a membership, and a draft room's invite link is the only link there is. The
  // table it reads back is empty for a draft room — nobody loads a deck — but
  // `GET /api/tables/rooms/:roomId` is not game-type gated, so the read is a
  // real answer and the join is a real join.
  //
  // **A room of a game Magic does not play never runs this.** `tableFor`
  // (`http/routes.ts`) 404s every such room, for every caller, member or not —
  // that is not a refusal this join-on-refusal dance can ever clear, and
  // retrying it forever is exactly the "no such room" the operator saw on a
  // bomberman room (2026-11-16). The generic room read below does the joining
  // for one of these instead, through `rooms.join`, the same mechanism this
  // effect uses — just never through this Magic-only table route. Before the
  // room's own type is known this still runs, same as it always has; it stops
  // only once `isKnownNonMagicRoom` says so.
  useEffect(() => {
    if (isKnownNonMagicRoom) return;
    let live = true;
    let joined = false;
    let stop = false;
    const read = (): void => {
      if (stop) return;
      const landed = tableReads.read();
      void client.table(roomId).then(async (outcome) => {
        if (!live) return;
        const verdict = landed();
        if (verdict === 'drop') return;
        if (verdict === 'reread') {
          read();
          return;
        }
        if (outcome.ok) {
          setTable(outcome.table);
          setTableError(null);
          // Proof enough that this tab is a member, whether that is because `rooms.join` just
          // answered `ok` below (this is the re-read it triggers) or because the viewer already
          // was one and the very FIRST read here came back `ok` — the server does not say which,
          // and `App.tsx`'s gate does not need to: it is the one thing that tells it the room's
          // chat may mount. See `rooms/joined.ts`.
          markJoined(roomId);
          return;
        }
        if (joined) {
          // The join went through, so this refusal is something else — a room
          // that has since gone, or a read that raced the write. Keep following:
          // stopping here would strand a member who is genuinely in the room.
          setTableError(outcome.error);
          return;
        }
        joined = true;
        const join = await rooms.join(roomId, passwordRef.current === '' ? undefined : passwordRef.current);
        if (!live) return;
        if (join.ok) {
          read();
          return;
        }
        stop = true;
        const refused = joinRefused(join, passwordRef.current);
        if ('locked' in refused) setLocked(refused.locked);
        else setTableError(refused.message);
      });
    };
    const stopFollowing = feed.follow({ room: roomId }, read);
    return () => {
      live = false;
      stopFollowing();
    };
  }, [client, rooms, roomId, feed, attempt, tableReads, isKnownNonMagicRoom]);

  // The room record, read beside the table on the same feed. The mode is
  // latched on the first read; the membership keeps moving, because a streamed
  // room's seats appear as people arrive.
  //
  // For a room of a game Magic does not play, this is ALSO the join: the
  // table read above never runs for one (`isKnownNonMagicRoom`), and
  // `GET /api/rooms/:id` answers any caller, member or not, so a refusal can
  // never signal "join me" the way the table route's 404 does. What signals
  // it instead is the room's own member list not naming `you.id` yet — true
  // for a fresh invite link, false forever after `rooms.join` lands one.
  useEffect(() => {
    let live = true;
    let joined = false;
    let stop = false;
    const read = (): void => {
      if (stop) return;
      // Latest-wins (`../rooms/latest.ts`): a dropped read decides nothing, opening the body included.
      const landed = roomReads.read();
      rooms.get(roomId).then(
        (room) => {
          if (!live) return;
          const verdict = landed();
          if (verdict === 'drop') return;
          if (room === null) {
            setResolved(true);
            // The room was here and is not any more: its owner closed it — so is this tab's
            // membership, and the next room this id names (ids are not reused, but a stale mark
            // costs nothing to clear and nothing to keep).
            clearJoined(roomId);
            if (modeRef.current !== null) navigate({ kind: 'lobby' }, { replace: true });
            return;
          }
          if (verdict === 'reread') {
            read();
            return;
          }
          modeRef.current ??= magicGame(room).clientMode;
          setView(room);
          setResolved(true);
          setGenericJoinError(null);
          if (isMagicGameType(room.gameType) || joined || room.members.some((m) => m.id === room.you.id)) return;
          joined = true;
          void rooms.join(roomId, passwordRef.current === '' ? undefined : passwordRef.current).then((join) => {
            if (!live) return;
            if (join.ok) {
              read();
              return;
            }
            stop = true;
            const refused = joinRefused(join, passwordRef.current);
            if ('locked' in refused) setLocked(refused.locked);
            else setGenericJoinError(refused.message);
          });
        },
        () => {
          // The room could not be read. That is the same server the table read
          // is asking, and `tableError` below already says so in words; adding
          // a second sentence about it would say it twice. What this must not
          // do is stay silent AND keep the body hidden, so the gate opens.
          if (live && landed() !== 'drop') setResolved(true);
        },
      );
    };
    // The live key: a table's turn or a life total moves its card, and nothing else on this screen.
    const stopFollowing = feed.follow({ room: roomLiveFeedKey(roomId) }, read);
    return () => {
      live = false;
      stopFollowing();
    };
  }, [rooms, roomId, feed, roomReads, attempt]);

  const players = table?.players ?? [];
  const mine = players.find((p) => p.you) ?? null;
  /** Your own deck's verdict: the only deck this screen is ever told about. */
  const myLegal = mine?.deck?.legal === true;
  const matchId = table?.room.matchId ?? null;
  const full = players.length >= (table?.room.seats ?? 2);
  /** I hold a seat (with or without a deck): sitting is its own act (2026-10-12). */
  const seated = table?.you.player === true;
  const spectating = table !== null && !seated && full;
  /** Nobody stands up: a match is live, or both players are ready (the operator's ruling, 2026-10-12). */
  const tableLocked = table?.room.locked === true || (table?.room.matchId ?? null) !== null;
  // Ready already means a legal deck: the server refuses it without one.
  const bothReady = players.length === 2 && players.every((p) => p.ready);
  /** A start asked for or a match running: the table is no longer anyone's to change. */
  const underway = starting || matchId !== null;
  // An event's room seats nobody, and so holds nobody's deck, until shortly before the event.
  const seatsShutUntil = useSeatsShutUntil(view?.scheduledFor ?? null);
  /**
   * The room's Constructed mode, or null until the leader picks one. A room
   * record that could not be read leaves the mode unknown, and the table then
   * draws as Classic — the table it has always drawn without that record. It
   * starts nothing until the record lands (`startAs`, below).
   */
  const mode = game === null ? 'classic' : game.mode;
  /** The mode the controls draw: the leader's ask while it is in flight, else the room's. */
  const shownMode = askedMode?.mode ?? mode;
  /** A Gauntlet room's state as I may see it; null in any other mode. */
  const [gauntlet, setGauntlet] = useState<GauntletView | null>(null);
  /** The Gauntlet's reads and this screen's own moves, latest-wins (`../rooms/latest.ts`). */
  const [gauntletReads] = useState(latestReads);
  /** Whether the player `players[index]` is ready: the Gauntlet keeps its own readiness (in that order), every other mode the table's. */
  const readyAt = (index: number): boolean => (mode === 'gauntlet' ? gauntlet?.ready[index] === true : players[index]?.ready === true);
  useRoomSounds(
    view === null
      ? null
      : {
          others: members.filter((m) => m.id !== view.you.id).map((m) => m.id).sort(),
          ready: [
            ...members.filter((m) => m.ready).map((m) => `member:${m.id}`),
            ...players.flatMap((p, seat) => (readyAt(seat) ? [`seat:${seat}:${p.name}`] : [])),
          ].sort(),
          readySource: `${mode}|${view.gameType}|${table !== null}|${gauntlet !== null}`,
        },
  );
  /**
   * What the leader may change now, as the server answers it (`RoomView.locks`: the same rule its
   * setters refuse with), so nothing on this screen is offered and then refused (the operator,
   * 2026-11-02: *"why was it even possible to click?"*). My own start on its way holds them too, a
   * moment before the server's answer says so.
   */
  const locks = view?.locks ?? OPEN_ROOM_LOCKS;
  /** The mode and its options, with what the room plays: frozen by a Ready, a game, or a dealt pod. */
  const modeLocked = locks.mode !== null || underway;
  /** Tournament and its decks. */
  const eventLocked = locks.event !== null || underway;
  /** A draft room's bots play its Swiss beside the humans (`settings.botsPlay`), or only draft. */
  const botsPlay = view?.settings.botsPlay ?? DEFAULT_ROOM_SETTINGS.botsPlay;
  const deckEdits = view?.settings.deckEdits ?? DEFAULT_ROOM_SETTINGS.deckEdits;
  /** A room past one pod's seats drafts as several, whose bots never play (`draftEntrants`): Bots play has nothing to switch. */
  const severalPods = (game?.pod?.seats.length ?? 0) > POD_SEATS;
  /** The pool, and the match rules: frozen by a game or a dealt pod. */
  const formatLocked = locks.format !== null || underway;
  const rulesLocked = locks.rules !== null || underway;
  /** What the room plays: Constructed or Draft, as the create form named it. */
  const gameType: GameType = draftRoom ? 'draft' : 'constructed-1v1';
  /** A draft room's type is the pod's once its deal is asked for. */
  const typeLocked = locks.gameType !== null || (draftRoom ? dealing : underway);
  /**
   * Tournament: am I seated in the POD (`pod.seats`), never the 1v1 table —
   * a real run, 2026-10-22 (room r-228e5e39987e), is what finding Random
   * and Gauntlet's tournament Ready permanently disabled cost: nothing
   * ever seats a tournament entrant at `table` (that's `seated`, below,
   * the 1v1 table's own seat), so gating Ready on it left the toggle dead
   * for either mode — never caught, since the real e2e only ever tried
   * Classic, whose own deck-PUT happens to auto-seat the 1v1 table as a
   * side effect of a mechanism that predates tournaments entirely.
   */
  const podSeated = tournament && pod !== null && view !== null && pod.seats.some((s) => s?.memberId === view.you.id);
  // A Challenge's seat comes with its real player's list: nothing to pick, and Ready needs only the seat.
  const seatDeck = pod === null || view === null ? undefined : view.seatDecks?.[String(pod.seats.findIndex((s) => s?.memberId === view.you.id))];
  /**
   * What stands between my seat and Ready: in Classic, a legal deck of my
   * own; in Gauntlet and All Random the room deals the decks, so only the seat
   * (and a Gauntlet only before its draw, or once it is decided, to begin the next).
   */
  const canReady =
    seatDeck !== undefined
      ? podSeated
      : mode === 'classic'
        ? deckId !== '' && myLegal
        : mode === 'gauntlet'
          ? (tournament ? podSeated : seated) && ['options', 'done'].includes(gauntlet?.phase ?? 'options')
          : tournament
            ? podSeated
            : seated;
  /**
   * The room's own table record (wave 71 §D's wire shape, via `@hadoku/shared`),
   * for the SERIES it carries — `wins`, `games`, `phase` — none of which
   * `./tables.ts`'s own `RoomTable` (`table`, above) has. A plain constructed
   * 1v1 room is the one-table case, so this is `tables[0]`; a TOURNAMENT room
   * never plays on `tables[0]` once it locks (`room/lobby.ts`'s
   * `#lockTournament` unseats it — a real run, 2026-10-22, is exactly what
   * reading it here regardless of mode cost), so this reads the player's own
   * CURRENT tournament table (`myTournamentTable`) instead.
   */
  const myTable: SharedRoomTable | null = tournament ? (myTournamentTable ?? null) : (view?.tables[0] ?? null);
  /** Between games of my series: the room links to my table's page, where the sideboard step is (`TablePage`). */
  const mySideboarding = myTable !== null && myTable.matchId === null && myTable.series.phase === 'sideboarding';
  /** My table's one way on (`tableDoor.ts`), by my seat at it. */
  const mySeatAtTable = myTable === null ? null : seatAt(myTable, view?.you.id);
  const myDoor = myTable !== null && mySeatAtTable !== null ? tableDoor(myTable, view?.tableGames?.[myTable.id], mySeatAtTable) : null;
  /**
   * The route's table at its full-screen step (`…/table/<id>/sideboard`), for a player of it, in
   * every kind of room: between its games, or with the next one up and not yet entered. Any other
   * state of the table has no such step, and the address goes back to the table's page.
   */
  const stepTable = step === 'sideboard' && tableId !== undefined ? (view?.tables.find((t) => t.id === tableId) ?? null) : null;
  const stepSeat = stepTable === null ? null : seatAt(stepTable, view?.you.id);
  const stepDoor = stepTable !== null && stepSeat !== null ? tableDoor(stepTable, view?.tableGames?.[stepTable.id], stepSeat) : null;
  const atSideboard = stepDoor?.kind === 'sideboard' || stepDoor?.kind === 'enter';
  const noSuchStep = step !== undefined && tableId !== undefined && view !== null && !atSideboard;
  useEffect(() => {
    if (noSuchStep) navigate({ kind: 'room', roomId, tableId: tableId! }, { replace: true });
  }, [noSuchStep, roomId, tableId]);
  const streamed = modeRef.current === 'streamed';
  /** The room's name as soon as either read has it; the id is never a title. */
  const roomTitle = streamed ? view?.name : (table?.room.name ?? view?.name);
  /**
   * The table read's refusal, while it still means anything. Once the room's own read says Magic
   * does not play it, the table route's 404 is that fact, not a missing room: a refusal that landed
   * before the type did (the table read races the room read, and its join's re-read can 404 first)
   * must not stay up as "no such room" over the game it plays. Joining such a room is the generic
   * read's job, and `genericJoinError` says when that fails.
   */
  const tableRefusal = isKnownNonMagicRoom ? null : tableError;
  /** The room answered with a refusal rather than a table: there is nothing more to wait for. */
  const settled = locked !== null || tableRefusal !== null || genericJoinError !== null;
  /** The empty seats Forge's AI is offered on: every one, while nobody but me is seated, as a pod offers it on every open seat. */
  const botSeats = players.every((p) => p.you) ? [0, 1].filter((seat) => !players.some((p) => p.seat === seat)) : [];
  /**
   * The AI holding that seat, if it does: a table's seats on the wire are its humans only
   * (`http/routes.ts`'s `tableView`), so a game against Forge's AI leaves the seat empty there. It is
   * the AI's while the table is locked to it — a live match with one person seated, or a Gauntlet
   * drawn against it and not yet decided — drawn as its own character (the Gauntlet's AI player,
   * else the room's `ai`), never as an open seat. A decided Gauntlet or a table between games offers
   * the seat again.
   */
  const roomAi = view === null ? undefined : roomAiOf(view);
  const gauntletAi = gauntlet?.players?.find((p) => p.memberId === null);
  const aiHolds = !tournament && players.length === 1 && (matchId !== null || (gauntletAi !== undefined && gauntlet?.phase !== 'done'));
  const aiSeat = aiHolds && botSeats.length === 1 ? { seat: botSeats[0]!, name: gauntletAi?.name ?? roomAi?.name ?? 'AI', avatarId: gauntletAi?.avatarId ?? roomAi?.avatarId } : null;
  /** Nothing of the room's own to draw yet: its skeleton instead. */
  /**
   * Whether this room ever has a table to wait on at all: a draft room never has, by the same
   * reasoning as below, and neither does a room of a game Magic does not play — treated as
   * "unknown, so assume yes" (`isKnownNonMagicRoom` false) until the room's own type says
   * otherwise, so a Magic room's existing wait for its table is unchanged either way.
   */
  const needsTable = !draftRoom && !isKnownNonMagicRoom;
  const pending = !streamed && !settled && (!resolved || (needsTable && table === null));
  /** Whether the deck card is on the screen at all: nothing below asks for it otherwise. */
  const picking =
    !streamed && !draftRoom && mode === 'classic' && resolved && locked === null && table !== null && !spectating && loaded !== null;

  // Which decks the ROOM's pool offers. One sweep per pool, remembered — see
  // `legalDecksIn`. Gated on the card being drawn, so a streamed room, a
  // locked room and a spectator ask nothing. The leader moving the pool re-runs
  // it, which is what narrows the dropdown for everybody in the room.
  /**
   * A pool's sweep, remembered once the server has answered it. A sweep the
   * server refused is NOT remembered: it offers every deck, and caching that
   * would leave the pool un-narrowed for as long as the page is open over one
   * dropped request. Coming back to it retries.
   */
  const asking = useRef(new Map<string, Promise<LegalSweep>>());
  const sweepOf = (formatId: string, decks: readonly TableDeck[]): Promise<LegalSweep> => {
    const known = sweeps.current.get(formatId);
    if (known !== undefined) return Promise.resolve(known);
    const asked = asking.current.get(formatId);
    if (asked !== undefined) return asked;
    const ask = legalDecksIn(client, formatId, decks).then((sweep) => {
      asking.current.delete(formatId);
      if (sweep.error === null) sweeps.current.set(sweep.formatId, sweep);
      return sweep;
    });
    asking.current.set(formatId, ask);
    return ask;
  };
  const latestSweepOf = useRef(sweepOf);
  latestSweepOf.current = sweepOf;
  useEffect(() => {
    if (!picking || loaded === null || poolId === '') return;
    const cached = sweeps.current.get(poolId);
    if (cached !== undefined) {
      setLegal(cached);
      return;
    }
    let live = true;
    void latestSweepOf.current(poolId, loaded.decks).then((sweep) => {
      if (!live) return;
      setLegal(sweep);
      if (sweep.error !== null) setActionError(sweep.error);
    });
    return () => {
      live = false;
    };
  }, [picking, loaded, poolId, client]);

  /**
   * Everyone's record per library deck, so the picker lists the winners first
   * (`stats/deckOrder.ts`). Empty until it answers, and empty if it cannot: the
   * library's own order is a fine picker, so a failed read is logged, not shown.
   */
  const [deckRecords, setDeckRecords] = useState<DeckRecords>(() => new Map());
  useEffect(() => {
    let live = true;
    readDeckRecords()
      .then((records) => {
        if (live) setDeckRecords(records);
      })
      .catch((err: unknown) => {
        console.warn('[cardtable] deck win rates are unavailable; the picker keeps the library order', err);
      });
    return () => {
      live = false;
    };
  }, [readDeckRecords]);

  /** The decks on offer, or null while the pool's answer is still in flight. */
  const offered = useMemo(
    () =>
      legal !== null && legal.formatId === poolId && loaded !== null
        ? loaded.decks.filter((d) => legal.ids.has(d.id))
        : null,
    [legal, poolId, loaded],
  );

  /**
   * What the deck dropdown offers, or null while the answer is in flight.
   *
   * An era offers the library decks legal in it; Free pick offers the whole
   * library plus your own drafted decks ("My decks"), and all of them are
   * {@link DeckOption} rows the same chooser renders. Null keeps the chooser
   * disabled — an option list assembled before the answer would offer decks the
   * pool does not have.
   *
   * ## The colours, and the ONE fold they come from
   *
   * Operator, wave 26: *"decks should have their corresponding mana symbols."*
   * Wave 26 §D drew them in `DeckView` and the deck screen's own builder and
   * exported the fold so a third screen could not invent a second one — which
   * is what this is.
   * Both arms call into `DeckView.tsx`:
   *
   *   - a LIBRARY deck is a list of names (`TableDeck.main`), so it folds
   *     through `deckColorsByName` against `LIBRARY_CARD_COSTS` — the cost of
   *     every card the library plays, sliced out of the same
   *     `decks/pools/*.generated.json` the fixtures are and shipped as 10 KB of
   *     data because a browser has no filesystem and `GET /api/tables/decks`
   *     sends names without costs.
   *   - a DRAFTED deck is a `Deck` of real cards, so it folds through
   *     `mainDeckColors`, which is the same fold plus the basics.
   *
   * The MAINDECK only, both times, and `DeckView`'s head does the same: a
   * sideboard is not what you are playing. Get this wrong and two screens
   * disagree about what colour a deck is, which is the failure wave 26's single
   * export exists to prevent.
   */
  /**
   * Free pick's "My decks": every draft you finished whose build is a deck —
   * the operator, 2026-10-19: *"the only other time this deck can be selected
   * to be played is if 'Free-Pick' is enabled"* — and every deck you built
   * from nothing that reaches the constructed floor (wave 125,
   * `deck/builtDecks.ts`). Asked for when Free pick is on and the deck card is
   * drawn; null until both answer. A built deck is drawn by its card names
   * alone (no pool to take faces from), and sent as its `.dck` like a drafted one.
   */
  const [myDecks, setMyDecks] = useState<{ drafted: MyDeck[]; built: BuiltDeck[] } | null>(null);
  useEffect(() => {
    if (!picking || !freePick) return;
    let live = true;
    const built = listBuiltDecks().catch((err: unknown) => {
      console.warn('[cardtable] your built decks are unavailable; My decks shows your drafted ones', err);
      return [];
    });
    myDecksStore
      .list()
      .then(async (decks) => {
        const ownBuilt = await built;
        if (live) setMyDecks({ drafted: decks, built: ownBuilt });
      })
      .catch((err: unknown) => {
        if (!live) return;
        setMyDecks({ drafted: [], built: [] });
        setActionError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [picking, freePick, myDecksStore]);
  // A card known by its name draws its art once the server has said what it is: the options again then.
  const namedArt = useNamedArt();
  const myDeckOptions = useMemo(
    () =>
      myDecks === null
        ? null
        : [
            ...myDecks.drafted.flatMap((d) => {
              if (d.deck === null) return [];
              const deck = openDraftedDeck(d.deck, d.id, d.pool);
              return mainDeckSize(deck) < LIMITED_MIN_MAIN_DECK_SIZE ? [] : [{ option: draftedDeckOption(`${MY_DECK}${d.id}`, d.name, deck, d.pool), dck: dckTextOf(deck) }];
            }),
            ...myDecks.built.flatMap((b) => {
              const deck = savedBuild(b.dck, true);
              return deck === null || mainDeckSize(deck) < CONSTRUCTED_LIMITS.minMainDeckSize ? [] : [{ option: draftedDeckOption(`${MY_DECK}${b.id}`, b.name, deck, []), dck: b.dck }];
            }),
          ],
    [myDecks, namedArt],
  );

  const deckOptions = useMemo<DeckOption[] | null>(() => {
    if (offered === null) return null;
    const mine = freePick ? (myDeckOptions ?? []).map((m) => m.option) : [];
    return [...libraryOptions(offered, deckRecords), ...mine];
  }, [offered, deckRecords, freePick, myDeckOptions, namedArt]);

  /**
   * On Free pick the whole library is on offer, and each player browses it by
   * format for themselves — the operator, 2026-10-10: *"when free-pick is
   * enabled, instead of showing all decks in one list can we expose the
   * Standard/Modern/Legacy to the other player?"* This moves nothing in the
   * room: it filters what THIS screen shows. `deckOptions` stays the whole
   * offer, so a deck you hold is still yours while you look at another tab.
   */
  const [browse, setBrowse] = useState<Browse>({ family: 'standard', era: '' });
  /** A library deck's era, by the era id the server gives each deck. */
  const eraOfDeck = useMemo(() => {
    const out = new Map<string, TableFormat>();
    if (loaded === null) return out;
    const eras = new Map(loaded.formats.filter(isEra).map((f) => [f.id, f]));
    for (const d of loaded.decks) {
      const era = eras.get(d.era);
      if (era !== undefined) out.set(d.id, era);
    }
    return out;
  }, [loaded]);
  // The art is assigned here, on the list as shown, so a card one tile uses is
  // not repeated further down — the operator, 2026-10-11.
  const shownOptions = useMemo(() => {
    if (deckOptions === null) return null;
    // "My decks" draws nothing until they have answered, not an empty tab that then fills.
    if (freePick && browse.family === 'mine' && myDeckOptions === null) return null;
    return withDeckArt(freePick ? browsed(deckOptions, eraOfDeck, browse) : deckOptions);
  }, [deckOptions, freePick, eraOfDeck, browse, myDeckOptions]);

  /**
   * The filter row's narrowing of the library on show (`deckFilter.ts`). It is
   * this screen's own view and moves nothing in the room: a chosen deck the
   * filter hides stays chosen. Kept across an era change, so a search follows
   * the reader from one year to the next.
   */
  /** Which list the grid is showing: the pool, and on Free pick the tab browsed. A change of it is a switch, not a filter (`deckSwap.ts`). */
  const deckGrid = freePick ? `${poolId}|${browse.family}|${browse.era}` : poolId;
  const [deckFilter, setDeckFilter] = useState<DeckFilter>(NO_DECK_FILTER);
  const visibleOptions = useMemo(
    () => (shownOptions === null ? shownOptions : shownOptions.filter((o) => deckPasses(o, deckFilter))),
    [shownOptions, deckFilter],
  );

  /**
   * Every art URL this room has already asked the browser to warm, and the
   * `Image` object doing it — kept for as long as this screen stays mounted,
   * so the warm cannot be garbage-collected mid-load. A ref rather than
   * state: it drives no render, and a map the size of the library is not
   * something to copy on every write the way `setState` would.
   */
  const prefetchedArt = useRef(new Map<string, HTMLImageElement>());

  // The moment an era's options are known, ask the browser to
  // warm every one of their art URLs at once — the operator: *"some loaded
  // quick, but others loaded extremely slowly… this is a static list we
  // should be able to cache these images."* One request per DISTINCT URL,
  // not per option (`deckOptions.map` can repeat an id — two decks named
  // after the same card — and `prefetchedArt` also catches a URL this room
  // already warmed under an earlier era), so the picker's own `<img>`s below
  // coalesce onto the warm rather than firing a second fetch. A failed warm
  // is silent and changes nothing: `DeckArt`'s `onError` still draws the
  // placeholder band the same as a cold 404 would.
  useEffect(() => {
    if (shownOptions === null) return;
    const urls = shownOptions.flatMap((o) => {
      if (o.artId === undefined) return [];
      const url = cardImageUrl(o.artId);
      return url === null ? [] : [url];
    });
    prefetchCardImages(urls, prefetchedArt.current);
  }, [shownOptions]);

  // While the grid is idle, the lists one press away decode their first screen of art at low
  // priority (`deckNeighbours.ts`), built exactly as the grid would build them, so switching to one
  // crossfades at once instead of holding the old grid while its art loads. A pool's own deck list
  // is the server's sweep, asked for and remembered as a switch would.
  useEffect(() => {
    if (!picking || loaded === null || shownOptions === null) return;
    let live = true;
    const warm = (options: readonly DeckOption[]): void => {
      if (live) for (const url of firstFaces(withDeckArt(options))) artReady(url, () => undefined, 'low');
    };
    const timer = setTimeout(() => {
      if (freePick) {
        if (deckOptions !== null) for (const near of browseNeighbours(loaded.formats, browse)) warm(browsed(deckOptions, eraOfDeck, near));
        return;
      }
      for (const near of poolNeighbours(loaded.formats, poolId)) {
        void latestSweepOf.current(near, loaded.decks).then((s) => warm(libraryOptions(loaded.decks.filter((d) => s.ids.has(d.id)), deckRecords)));
      }
    }, NEIGHBOUR_WARM_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [picking, loaded, shownOptions, freePick, deckOptions, eraOfDeck, browse, poolId, deckRecords]);

  // A deck the new pool does not offer is no longer chosen. The `PUT` under the
  // new rules has already gone (the re-send below), so its verdict is on the
  // screen saying which card is the problem; what this does is stop Ready
  // coming back to life over a deck the list no longer contains.
  useEffect(() => {
    if (deckOptions === null || deckId === '') return;
    if (!deckOptions.some((o) => o.value === deckId)) setDeckId('');
  }, [deckOptions, deckId]);

  // The match the server started — for whoever pressed nothing, too: a room carries its players into
  // a game ONCE, as it starts (`followMatchOnce`; the operator, 2026-10-19). Only one this screen saw
  // begin is new: a table that already had a match when it first loaded is a match under way, and
  // opens without the start sound.
  //
  // A plain room plays `tables[0]` (`table`/`matchId`). A pod's rounds (a draft's, a Constructed
  // tournament's) never do (`room/lobby.ts`'s `#lockTournament` unseats it): there it is my table of
  // the CURRENT round, whose FIRST game carries both its players in from any of the room's own screens
  // (the hub, the standings, the table page, the round's deck step) while they have not been at it
  // (`firstGameToFollow`: never a watcher, never game 2 or later, never a player who left it).
  const podRoom = draftRoom || tournament;
  const roundTable = podRoom ? (myTournamentTable ?? null) : null;
  const roundFollow = roundTable === null ? null : firstGameToFollow(roundTable, view?.tableGames?.[roundTable.id], seatAt(roundTable, view?.you.id));
  const sawNoMatch = useRef(false);
  if (table !== null && matchId === null) sawNoMatch.current = true;
  /** The round tables this screen saw with no game on them: a game that then starts at one is new. */
  const sawRoundBare = useRef(new Set<string>());
  if (roundTable !== null && roundTable.matchId === null) sawRoundBare.current.add(roundTable.id);
  /**
   * In a plain room, only a game my own press in this room started is followed into: a series' FIRST
   * game (my Ready), and each of a Gauntlet's, whose next game is set up in the room (its pick, its
   * Ready). Every other later game is entered by my own press on the table's door (`tableDoor.ts`):
   * the room's record says which game this is, so a reload or a slow read cannot walk me in.
   */
  const firstGame = myTable !== null && myTable.matchId === matchId && (myTable.series.games.length === 0 || mode === 'gauntlet');
  const follow = podRoom ? roundFollow : matchId !== null && firstGame ? matchId : null;
  const followNew = podRoom ? roundTable !== null && sawRoundBare.current.has(roundTable.id) : sawNoMatch.current;
  useEffect(() => {
    if (follow !== null) followMatchOnce(follow, followNew);
  }, [follow, followNew]);

  const startVsBot = (): void => {
    setStartRefusal(null);
    setStarting(true);
    startInto(client.startVsBot(roomId), setStartRefusal, setStarting);
  };

  // Both ready: either browser may ask, and the server answers one match to both.
  // A draft room never reaches this — it seats nobody at the table — and says so
  // explicitly, because `startRoom` is one of the calls `routes.ts` 409s for it.
  //
  // A Gauntlet game starts the same way once both of its decks are chosen and
  // dealt ('playing'); against the AI through the AI's start. Each game of the
  // series asks once: the ask is cleared when a match ends.
  //
  // Which of those rules holds is the room's mode, so nothing is asked before
  // this page has read the room record itself: an unread room draws as Classic
  // without being one, and the list's warm copy (`../rooms/warm.ts`) may predate
  // the leader's last change. A Gauntlet's seats read ready at the table from
  // its ban/pick on, and a start asked then is refused
  // (`e2e/wyear-gauntlet-start.spec.ts`).
  const roomRead = view !== null && view !== warm?.view;
  const startAs: 'room' | 'ai' | null = !roomRead
    ? null
    : mode === 'gauntlet'
      ? gauntlet?.phase === 'playing'
        ? gauntlet.players?.some((p) => p.memberId === null) === true
          ? 'ai'
          : 'room'
        : null
      : bothReady
        ? 'room'
        : null;
  const lastMatch = useRef<string | null>(null);
  useEffect(() => {
    if (lastMatch.current !== null && matchId === null) asked.current = false;
    lastMatch.current = matchId;
  }, [matchId]);
  useEffect(() => {
    // Never for a tournament: `startRoom`/`startVsBot` with no table id act on
    // `tables[0]`, which a tournament room never plays — its own start is its
    // table page's (`TablePage.tsx`'s `useTableStart`).
    //
    // Never while `sideboarding`: `bothReady` is the SAME per-player `ready` flag the sideboard
    // step's own Ready sets (`SideboardStep`'s `onReady` → `tables.ready`), so once both have
    // readied the SIDEBOARD, this effect saw `bothReady` again and started the match itself,
    // calling `openNewMatch` with no press — the exact flash `SeriesEnterNext` exists to stop,
    // just from a THIRD caller `TableSideboard.tsx`/`GameResultScreen.tsx` never touched. A
    // Gauntlet's `between` phase is untouched: its next round genuinely IS "set up in the room"
    // by this same effect (`GameResultScreen`'s own "starts nothing" case).
    if (tournament || draftRoom || startAs === null || matchId !== null || mine === null || asked.current || table?.room.phase === 'sideboarding') return;
    asked.current = true;
    setStarting(true);
    startInto(startAs === 'ai' ? client.startVsBot(roomId) : client.startRoom(roomId), setStartRefusal, setStarting);
  }, [tournament, draftRoom, startAs, matchId, mine, client, roomId]);

  /*
   * Every member ready: deal the draft.
   *
   * Either browser may ask and the server deals once — `startDraft` is
   * idempotent, so a room whose draft has already started answers with its view
   * rather than an error. The ref is what stops every re-read asking again
   * while one ask is in flight or has been refused; losing unanimity clears it,
   * so the next time everyone is ready the draft is asked for again rather than
   * the room sitting on a stale refusal for ever.
   */
  useEffect(() => {
    if (!draftRoom || draftStartedAt !== null || locked !== null) return;
    if (!allReady) {
      askedDeal.current = false;
      return;
    }
    if (askedDeal.current) return;
    askedDeal.current = true;
    setDealing(true);
    rooms
      .start(roomId)
      .then((outcome) => {
        if (outcome.ok) {
          roomReads.wrote();
          setView(outcome.room);
          setDraftError(null);
        } else {
          setDraftError(outcome.message);
        }
        setDealing(false);
      })
      .catch((err: unknown) => {
        setDraftError(err instanceof Error ? err.message : String(err));
        setDealing(false);
      });
  }, [draftRoom, draftStartedAt, locked, allReady, dealAttempt, rooms, roomId]);

  // Your own choice, as the server holds it: the picker opens where you left it.
  // The deck only — the pool is the room's, and reading it back off a stored
  // choice would be this screen holding a second opinion about the table.
  useEffect(() => {
    const choice = mine?.deck?.choice ?? null;
    if (restored.current || choice === null) return;
    const { deck } = choice;
    if ('library' in deck) {
      restored.current = true;
      setDeckId(deck.library);
      return;
    }
    // A `{ dck }` hold is one of Free pick's "My decks" — the only thing on this
    // screen that sends one — so the picker opens on the deck with those bytes.
    if (myDeckOptions === null) return;
    restored.current = true;
    const held = myDeckOptions.find((m) => m.dck === deck.dck);
    if (held !== undefined) setDeckId(held.option.value);
  }, [mine, myDeckOptions]);

  const apply = (outcome: Awaited<ReturnType<TablesClient['table']>>): void => {
    if (outcome.ok) {
      tableReads.wrote();
      setTable(outcome.table);
      setActionError(null);
      return;
    }
    setActionError(outcome.error);
  };

  /**
   * Hold a deck. There is no button: choosing is loading.
   *
   * No format goes with it. The room's pool is the rules for both seats, and the
   * server refuses a body that names one — so there is no way for this call to
   * check a deck against anything but what the table is on.
   */
  const loadDeckRef = (deck: DeckRef): void => {
    if (queued(() => loadDeckRef(deck))) return;
    setBusy(true);
    setActionError(null);
    client
      .loadDeck(roomId, deck)
      .then(apply)
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  /**
   * The chosen option as a deck reference.
   *
   * A "My decks" value is the `.dck` text of that draft's build as the builder
   * opens it (`openDraftedDeck`); every other value is a library id. Null for a "My
   * decks" value whose list has not answered.
   */
  const deckRefOf = (value: string): DeckRef | null => {
    if (value.startsWith(MY_DECK)) {
      const mine = myDeckOptions?.find((m) => m.option.value === value);
      return mine === undefined ? null : { dck: mine.dck };
    }
    return { library: value };
  };

  /**
   * The deck dropdown moved. `Random` is one of the decks ON OFFER — the room's
   * pool has already narrowed them, so it cannot roll an illegal deck — and it
   * resolves to that deck's id rather than staying a mystery: what you got is
   * what the dropdown then reads.
   */
  const chooseDeck = (value: string): void => {
    const chosen = value === RANDOM_DECK ? pickRandom(visibleOptions ?? [], rand)?.value : value;
    if (chosen === undefined || chosen === '') return;
    const ref = deckRefOf(chosen);
    if (ref === null) return;
    setDeckId(chosen);
    loadDeckRef(ref);
  };

  /**
   * The LEADER moved the table's pool.
   *
   * A write to the room, not to this screen's state: the room is the authority
   * on its own pool, so the answer replaces the room record and every other
   * browser reads the change when the feed says the room moved. A refusal — a non-leader, a room
   * that is drafting — is shown in the server's own words, and nothing local
   * has moved, so the screen still reads what the table is actually on.
   */
  /**
   * One LEADER write to the room (its pool, its mode, a setting), answered
   * with the room as it now is or the server's own refusal; `settled` runs
   * after either.
   */
  const writeRoom = (write: () => Promise<RoomOutcome>, settled?: () => void): void => {
    if (queued(() => writeRoom(write, settled))) return;
    setBusy(true);
    setActionError(null);
    write()
      .then((outcome) => {
        if (!outcome.ok) {
          setActionError(outcome.message);
          return;
        }
        roomReads.wrote();
        setView(outcome.room);
      })
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err)))
      .finally(() => {
        setBusy(false);
        settled?.();
      });
  };

  /** The LEADER moved the room's mode or its options; the controls hold the ask until the room answers. */
  const writeMode = (next: RoomMode): void => {
    setAskedMode(next);
    writeRoom(
      () => rooms.setRoomMode(roomId, next),
      () => setAskedMode((now) => (now === next ? null : now)),
    );
  };

  const choosePool = (value: string, settled?: () => void): void => {
    if (value !== poolId) writeRoom(() => rooms.setFormat(roomId, value), settled);
    else settled?.();
  };

  /** The LEADER flipped hand smoothing. */
  const toggleHandSmoothing = (): void => writeRoom(() => rooms.setSettings(roomId, { handSmoothing: !handSmoothing }));
  const toggleClock = (): void => writeRoom(() => rooms.setSettings(roomId, { clock: clock ? 'off' : 'on' }));
  const clockStart = { value: view?.settings.clockStart ?? DEFAULT_ROOM_SETTINGS.clockStart, onChange: (next: ClockStart) => writeRoom(() => rooms.setSettings(roomId, { clockStart: next })) };

  /** The LEADER flipped Free pick: the pool moves, and the browse with it. */
  const toggleFreePick = (formats: readonly TableFormat[]): void => {
    const next = toggledFreePick(formats, poolId, browse);
    if (next.browse !== undefined) setBrowse(next.browse);
    choosePool(next.pool);
  };

  /** The LEADER flipped All Random's Lock decks; the pool rides along, the room's mode options being one write. */
  const toggleRandomLock = (): void => {
    if (randomOptions !== null) writeMode({ mode: 'random', modeOptions: { ...randomOptions, lock: !randomOptions.lock } });
  };

  /**
   * The LEADER flipped Tournament, or moved Decks between Locked and Each
   * round — both `PATCH /api/rooms/:id` with `{ settings }`, same as hand
   * smoothing. Any of the three modes may run a tournament
   * (`docs/planning/tournament-mode-plan.md`).
   */
  const toggleTournament = (on: boolean): void => writeRoom(() => rooms.setSettings(roomId, { tournament: on }));
  const chooseTournamentDecks = (decks: TournamentDecks): void => writeRoom(() => rooms.setSettings(roomId, { tournamentDecks: decks }));

  /** The eras a Gauntlet is offered in, read once the room is on Gauntlet. */
  const [gauntletEras, setGauntletEras] = useState<GauntletEraOption[] | null>(null);
  const wantsGauntletEras = mode === 'gauntlet' && gauntletEras === null;
  useEffect(() => {
    if (!wantsGauntletEras) return;
    let live = true;
    client
      .gauntletEras()
      .then((eras) => {
        if (live) setGauntletEras(eras);
      })
      .catch((err: unknown) => {
        if (live) setActionError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [client, wantsGauntletEras]);

  // A Gauntlet room's state, read on the room's own feed: every move the server
  // stores pings it, so both screens and every watcher follow the board. A
  // tournament scopes the read to MY OWN table (`gauntletTableId`); between
  // rounds, before I have one, there is nothing of mine to show.
  useEffect(() => {
    if (mode !== 'gauntlet' || (tournament && gauntletTableId === undefined)) {
      setGauntlet(null);
      return;
    }
    let live = true;
    const read = (): void => {
      const landed = gauntletReads.read();
      client.gauntlet(roomId, gauntletTableId).then(
        (next) => {
          if (!live) return;
          const verdict = landed();
          if (verdict === 'keep') setGauntlet(next);
          else if (verdict === 'reread') read();
        },
        (err: unknown) => {
          if (live && landed() !== 'drop') setActionError(err instanceof Error ? err.message : String(err));
        },
      );
    };
    const stopFollowing = feed.follow({ room: roomId }, read);
    return () => {
      live = false;
      stopFollowing();
    };
  }, [client, feed, roomId, mode, gauntletReads, tournament, gauntletTableId]);

  /**
   * One Gauntlet move (ready, ban, pick, choose): the board as it now stands, or the server's words.
   * One at a time: a press while a move is unanswered was made on the board that answer replaces, so
   * it is dropped, not sent. A double click on a ban sent it twice, and the second came back "it is
   * not your turn", drawn as the room's error line, a scroll bar's worth taller.
   */
  const gauntletMoving = useRef(false);
  const gauntletMove = (move: () => Promise<GauntletOutcome>): void => {
    if (gauntletMoving.current) return;
    gauntletMoving.current = true;
    setActionError(null);
    move()
      .then((outcome) => {
        if (!outcome.ok) {
          setActionError(outcome.error);
          return;
        }
        gauntletReads.wrote();
        setGauntlet(outcome.view);
      })
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err)))
      .finally(() => {
        gauntletMoving.current = false;
      });
  };

  /** The LEADER picked the room's other type: it becomes that room, its mode unchosen and nobody ready. */
  const chooseGameType = (next: GameType): void => {
    if (next !== gameType) writeRoom(() => rooms.setGameType(roomId, next));
  };

  /** The LEADER picked a mode: the room moves to it with that mode's first options. */
  const chooseMode = (next: ConstructedMode): void => {
    if (next !== shownMode) writeMode(freshRoomMode(next));
  };

  /*
   * The pool moved under a deck we are holding, so the hold is re-sent.
   *
   * On EVERY browser, not only the leader's: the server clears both players'
   * readiness and stored verdict when the pool changes, because what they
   * readied with is not what the table is now. Re-sending is what puts a verdict
   * back on the screen — the one that names the offending card when the deck
   * does not survive the move — and the sweep above is what takes the deck off
   * the list when it does not.
   *
   * `seenPool` distinguishes a CHANGE from the first sighting. Arriving in a
   * room must not re-send: a `PUT …/deck` stands you down, so a reload would
   * silently un-ready a player who was ready.
   */
  useEffect(() => {
    if (!picking || poolId === '') return;
    const before = seenPool.current;
    seenPool.current = poolId;
    if (before === null || before === poolId) return;
    // `loadDeckRef` closes over `client` and `roomId`, which are this screen's own
    // props and do not change under it, so it is not a dependency.
    if (deckId === '') return;
    const ref = deckRefOf(deckId);
    if (ref !== null) loadDeckRef(ref);
  }, [picking, poolId, deckId]);

  const setReady = (ready: boolean): void => {
    if (queued(() => setReady(ready))) return;
    setBusy(true);
    setActionError(null);
    client
      .ready(roomId, ready)
      .then(apply)
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  /**
   * Taking a seat, and giving it back. Joining the room seats you while a seat
   * is open (`room/lobby.ts`'s `#autoSeat`, 2026-11-02); after that an open
   * seat sits you and the spectators' open slot (`RoomSpectators.tsx`) gives
   * it back. Choosing a deck while unseated still seats you when a seat is
   * free (the server's `PUT …/deck` auto-sits), so the one-click Random → Ready
   * path every spec and the watchparty production run drive is unchanged; the
   * picker is withheld only from someone the table has no seat for. The
   * server refuses a stand-up once both players are ready or the match is
   * live (`room.locked`), and the refusal is shown in its own words where a
   * deck or ready refusal is.
   */
  const sitDown = (seat: number): void => {
    if (queued(() => sitDown(seat))) return;
    setBusy(true);
    setActionError(null);
    client
      .sit(roomId, undefined, seat)
      .then(apply)
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };
  /** The leader hands the room to another member; the room's feed carries the new crown. */
  const leaderAsk = useLeaderAsk(
    (id) => members.find((m) => m.id === id)?.name,
    (memberId) => {
      setActionError(null);
      void passRoomLeader(roomId, memberId).then((outcome) => {
        if (!outcome.ok) setActionError(outcome.message);
      });
    },
  );
  const makeLeader = leaderAsk.ask;

  const standUp = (): void => {
    if (queued(() => standUp())) return;
    setBusy(true);
    setActionError(null);
    client
      .stand(roomId)
      .then(apply)
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  /**
   * Readiness in a DRAFT room, which is the room's own and not the table's.
   *
   * `POST /api/rooms/:id/ready`, not `POST /api/tables/rooms/:id/ready` — the
   * second answers 409 for anything that is not a constructed room, and it is
   * about a deck this room has nobody holding.
   *
   * The answer is the whole room, including its caller-scoped `you`, so the
   * toggle's own label comes off the room rather than off a latch. Nothing here
   * remembers what it asked for.
   */
  const setDraftReady = (ready: boolean): void => {
    if (queued(() => setDraftReady(ready))) return;
    setBusy(true);
    setDraftError(null);
    rooms
      .ready(roomId, ready)
      .then((outcome) => {
        if (!outcome.ok) {
          setDraftError(outcome.message);
          return;
        }
        roomReads.wrote();
          setView(outcome.room);
      })
      .catch((err: unknown) => setDraftError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  const entrants = entrantLookup(pod, members);
  const tNameOf = (id: string): string => entrants.names[id] ?? id;
  const tAvatarOf = (id: string): Face => entrants.avatars[id] ?? NO_FACE;


  /**
   * Classic's "Each round": my CURRENT round's own table, read fresh
   * whenever a new round's table replaces the last one — `client.table`/
   * `loadDeck`'s own `tableId`, the SAME per-table read and write the 1v1
   * flow already uses, just named at a tournament table instead of
   * `tables[0]`. A fresh round's table has played no game of its series yet
   * (`matchId === null`, no games), which is when the picker is shown; once
   * a game exists, the deck already held is the one being played.
   */
  const [tHeld, setTHeld] = useState<HeldAt<Awaited<ReturnType<TablesClient['table']>>> | null>(null);
  const tTableId = myTournamentTable?.id;
  // Only ever this table's own read: the last round's is still held for a moment when the next replaces it.
  const tTable = heldFor(tHeld, tTableId);
  useEffect(() => {
    if (tTableId === undefined) {
      setTHeld(null);
      return;
    }
    let live = true;
    client.table(roomId, tTableId).then((outcome) => {
      if (live) setTHeld({ tableId: tTableId, value: outcome });
    });
    return () => {
      live = false;
    };
  }, [client, roomId, tTableId]);
  const tFreshRound = myTournamentTable !== undefined && myTournamentTable.matchId === null && myTournamentTable.series.games.length === 0;
  const tDeckPicking = mode === 'classic' && tournamentDecks === 'per-round' && tFreshRound;
  const tMine = tTable?.ok === true ? tTable.table.players.find((p) => p.you) : undefined;
  /** Whether THIS round still needs a deck chosen before its table may start — "Each round" Classic only. */
  const tNeedsDeck = tDeckPicking && tMine?.deck?.legal !== true;
  const [tDeckId, setTDeckId] = useState('');
  const chooseTournamentTableDeck = (value: string): void => {
    if (tTableId === undefined) return;
    const chosen = value === RANDOM_DECK ? pickRandom(visibleOptions ?? [], rand)?.value : value;
    if (chosen === undefined || chosen === '') return;
    const ref = deckRefOf(chosen);
    if (ref === null) return;
    setTDeckId(chosen);
    client.loadDeck(roomId, ref, tTableId).then((outcome) => {
      setTHeld({ tableId: tTableId, value: outcome });
    });
  };

  /** What holds my tournament table's next game: this round's own deck pick, or Gauntlet's flow until its `playing`. */
  const tCanStart = !tNeedsDeck && (mode !== 'gauntlet' || gauntlet?.phase === 'playing');

  const queuePlace = useQueuePlace(starting && matchId === null, client.queuePlace);
  const startState = startStateText(starting, matchId, queuePlace);
  /** Back in the room by choice while the game goes on: the way into it again. */
  /** From a series' second game on (or between two), a plain room draws my table as its card, with the table's one way on. */
  const myDoorCard = mode !== 'gauntlet' && !spectating && myDoor !== null && myTable !== null && (mySideboarding || myTable.series.games.length > 0) && players.some((p) => p.you);
  const matchDoor = matchId === null ? null : doorGo(myDoor?.kind === 'enter' || myDoor?.kind === 'return' ? myDoor : { kind: 'watch', matchId }, roomId, myTable?.id ?? '', 'room-match-link');
  /** One way in: where my table's card is drawn (`myDoorCard`), the card is it, and this is not drawn too. */
  const matchLink = matchDoor !== null && !myDoorCard && <GoLink go={matchDoor} className="lobby__go" />;
  const startRefused = startRefusal !== null && (
    <div className="ct-error" role="alert" data-testid="start-refused">
      <p>{startRefusal}</p>
      <button
        type="button"
        data-testid="start-retry"
        onClick={() => {
          asked.current = false;
          setStartRefusal(null);
        }}
      >
        Try again
      </button>
    </div>
  );

  /**
   * A Gauntlet tournament table's own board — its table page's slot. Nobody sits or stands here (the pod's pairing already
   * fixed the two seats, ruling 5): before the draw, the table page's own seats and my Ready (`tGauntletReady`); from the
   * reveal on, `GauntletScreen`, exactly as a non-tournament Gauntlet table already draws it, just scoped to
   * `gauntletTableId`.
   */
  const tGauntletReady: TableReady | undefined =
    mode === 'gauntlet' && myTournamentTable !== undefined && gauntlet !== null && gauntlet.phase === 'options'
      ? { seats: gauntlet.ready, disabled: false, onReady: (ready) => gauntletMove(() => client.gauntletReady(roomId, ready, undefined, gauntletTableId)) }
      : undefined;
  const tGauntletBoard =
    mode === 'gauntlet' && myTournamentTable !== undefined && gauntlet !== null && gauntlet.phase !== 'options' ? (
      <section className="lobby__card" data-testid="tournament-gauntlet">
        <GauntletScreen
          view={gauntlet}
          faces={seatFaces(gauntlet, members)}
          onBan={(deck) => gauntletMove(() => client.gauntletAct(roomId, 'ban', deck, gauntletTableId))}
          onPick={(deck) => gauntletMove(() => client.gauntletAct(roomId, 'pick', deck, gauntletTableId))}
          onChoose={(deck) => gauntletMove(() => client.gauntletChoose(roomId, deck, gauntletTableId))}
        />
      </section>
    ) : undefined;

  /*
   * Magic's own rendering, reached from here through `gameRoomUiFor` rather than an inline
   * branch on `gameType` — but the two entries THEMSELVES are registered once, at this module's
   * import, at the bottom of this file ({@link DraftSetup} and friends). `draftUi`/`constructedUi`
   * below still close over this render's own locals (`view`, `table`, every piece of state
   * above): this component is the one state owner `constructed-1v1`'s `setup` and `game` share
   * (they draw together, in the same render), so what the two registered entries actually call is
   * `useMagicRoomUi()`, reading the LATEST `draftUi`/`constructedUi` this render just built,
   * through `MagicRoomUiContext` — never a closure captured once and left stale.
   */
  const gameUiProps: GameSetupProps = {
    view,
    me: { userId: view?.you.id ?? '', seat: mine?.seat ?? null, isLeader: iAmLeader },
    underway,
  };
  const draftUi: GameRoomUi = {
    // `locked === null`: the original JSX gated this whole section on it (a locked room asks
    // for its password first, in the body above, and draws nothing of the draft lobby below it
    // until that is answered).
    setup: () =>
      locked === null && (
        <>
          <section className="lobby__card">
            <RoomHeader gameType={gameType} typeDisabled={!iAmLeader || typeLocked} onGameType={chooseGameType} />
            {actionError !== null && (
              <p className="ct-error" role="alert" data-testid="table-error">
                {actionError}
              </p>
            )}
          </section>
          <DraftLobby
            roomId={roomId}
            pod={game?.pod ?? null}
            members={members}
            here={view?.here}
            leaderId={view?.leader ?? ''}
            myId={view?.you.id ?? ''}
            scheduledFor={view?.scheduledFor ?? null}
            iAmReady={iAmReady}
            allReady={allReady}
            dealing={dealing}
            error={draftError}
            onReady={setDraftReady}
            onRetry={() => {
              askedDeal.current = false;
              setDraftError(null);
              setDealAttempt((n) => n + 1);
            }}
          />
        </>
      ),
    game: () => <PodScreen draftId={roomId} tableId={tableId} makeTransport={makeTransport} podSource={podSource} roomPhase={game?.pod?.phase} />,
  };
  const constructedUi: GameRoomUi = {
    setup: () => (
      <>
        {loadError !== null && (
          <p className="ct-error" role="alert" data-testid="tables-load-error">
            Could not load the formats and decks: {loadError}
          </p>
        )}
        {table !== null && (
          <section className="lobby__card">
            {/* The room's type and its event above its mode (the operator, 2026-10-21 and
                2026-10-22), so the mode and its options keep their one line. Tournament applies
                across every mode (ruling 2) and is offered once a mode is chosen. */}
            <RoomHeader
              gameType={gameType}
              typeDisabled={!iAmLeader || typeLocked}
              onGameType={chooseGameType}
              event={mode === null ? undefined : { tournament, disabled: !iAmLeader || eventLocked, onChange: toggleTournament }}
            />
            <div className="lobby__modeline">
              <ModeRow mode={shownMode} disabled={!iAmLeader || modeLocked} onChoose={chooseMode} />
              {shownMode === 'classic' && loaded !== null && (
                <ClassicOptions
                  formats={loaded.formats}
                  poolId={poolId}
                  leader={iAmLeader}
                  disabled={formatLocked}
                  onPool={choosePool}
                  browse={browse}
                  onBrowse={setBrowse}
                />
              )}
              {shown?.mode === 'gauntlet' && gauntletEras !== null && (
                <GauntletOptions
                  eras={gauntletEras}
                  options={shown.modeOptions}
                  leader={iAmLeader}
                  disabled={modeLocked}
                  onChange={(options) => writeMode({ mode: 'gauntlet', modeOptions: options })}
                />
              )}
              {shownMode === 'random' && (
                <AllRandomOptions
                  // The pair parsed together (`parseRoomView`), so an All Random room's options carry its pool.
                  value={randomOptions?.pool ?? null}
                  disabled={!iAmLeader || modeLocked}
                  onChange={(pool) => writeMode({ mode: 'random', modeOptions: { ...randomOptions, pool } })}
                />
              )}
            </div>
            {actionError !== null && (
              <p className="ct-error" role="alert" data-testid="table-error">
                {actionError}
              </p>
            )}
          </section>
        )}
      </>
    ),
    game: () =>
      table === null ? null : (
        <>
          {mode !== null && tournamentLobby ? (
            <PodLobby
              testId="tournament-lobby"
              roomId={roomId}
              pod={pod}
              members={members}
              here={view?.here}
              leaderId={view?.leader ?? ''}
              myMemberId={view?.you.id ?? null}
              fieldFixed={view?.locks.gameType === 'historical'}
              scheduledFor={view?.scheduledFor ?? null}
              iAmReady={iAmReady}
              readyDisabled={!canReady}
              onReady={setDraftReady}
            >
              {mode === 'classic' && loaded !== null && (
                <DeckChooser
                  options={seatDeck === undefined ? (visibleOptions ?? []) : (shownOptions ?? []).filter((o) => o.value === seatDeck)}
                  empty={shownOptions !== null && shownOptions.length > 0 ? 'No decks' : undefined}
                  value={seatDeck ?? deckId}
                  disabled={deckOptions === null || underway || seatDeck !== undefined || seatsShutUntil !== null}
                  pending={shownOptions === null}
                  pendingTiles={ROOM_SKELETON_TILES}
                  swapKey={deckGrid}
                  onChoose={chooseDeck}
                />
              )}
            </PodLobby>
          ) : mode !== null && tournamentRounds ? (
            tableId !== undefined ? (
              <TablePage
                roomId={roomId}
                pod={pod!}
                table={view?.tables.find((t) => t.id === tableId)}
                myMemberId={view?.you.id ?? null}
                nameOf={tNameOf}
                avatarOf={tAvatarOf}
                canStart={tCanStart}
                game={tableId === undefined ? undefined : view?.tableGames?.[tableId]}
                ready={tGauntletReady}
                away={view?.away}
              >
                {tDeckPicking && loaded !== null && (
                  <DeckChooser
                    options={visibleOptions ?? []}
                    empty={shownOptions !== null && shownOptions.length > 0 ? 'No decks' : undefined}
                    value={tDeckId}
                    disabled={deckOptions === null}
                    pending={shownOptions === null}
                    pendingTiles={ROOM_SKELETON_TILES}
                    swapKey={deckGrid}
                    onChoose={chooseTournamentTableDeck}
                  />
                )}
                {tGauntletBoard}
              </TablePage>
            ) : (
              <RoomHub
                roomId={roomId}
                pod={pod!}
                tables={view?.tables ?? []}
                games={view?.tableGames}
                myMemberId={view?.you.id ?? null}
                nameOf={tNameOf}
                avatarOf={tAvatarOf}
                leaderId={view?.leader ?? ''}
              />
            )
          ) : mode !== null && tableId !== undefined ? (
            <TablePage
              roomId={roomId}
              pod={null}
              table={view?.tables.find((t) => t.id === tableId)}
              myMemberId={view?.you.id ?? null}
              nameOf={tNameOf}
              avatarOf={tAvatarOf}
              canStart={false}
                game={tableId === undefined ? undefined : view?.tableGames?.[tableId]}
            />
          ) : (
            mode !== null && (
            <>
          <section className="lobby__card">
            {/* Where the table stands sits on its heading's line, which has the
                width to spare: a line added under the seats comes off the room's height. */}
            <div className="lobby__deckhead">
              <h2>At the table</h2>
              {startState !== null && (
                <p className="lobby__note" data-testid="start-state">
                  {startState}
                </p>
              )}
              {seatsShutUntil !== null && <SeatsOpenNote opensAt={seatsShutUntil} />}
              {matchLink}
            </div>
            {/* Drawn as the draft room draws its seats (the operator, 2026-10-22: "can we also show seats the same way we show seats then in draft?"). */}
            <div className="table-sides">
              <div className="table-side">
                <h3 className="table-side__heading">Players</h3>
                <ul className="pod-seats pod-seats--table table-seats" data-testid="room-players">
                  {[0, 1].map((seat) => {
                    const player = players.find((p) => p.seat === seat);
                    if (aiSeat?.seat === seat) {
                      return (
                        <li key={seat} className="pod-seats__seat" data-testid={`room-seat-${seat}`} data-ai="">
                          <span className="pod-seats__avatar pod-seats__avatar--ai">
                            <Avatar id={aiSeat.avatarId} fallback="mark" className="pod-seats__avatar-img" fallbackClassName="pod-seats__avatar-fallback" />
                          </span>
                          <span className="pod-seats__label">{aiSeat.name}</span>
                        </li>
                      );
                    }
                    return player === undefined ? (
                      <li key={seat} className="pod-seats__seat" data-testid={`room-seat-${seat}-empty`}>
                        {/* Sitting is its own act (2026-10-12), in the seat pressed; seated, it moves me there, as a pod's seats do. Dead once the table is locked or a match is under way. */}
                        <ActionButton
                          action="sit"
                          className="pod-seats__avatar pod-seats__avatar--open"
                          data-testid="seat-sit"
                          data-seat={seat}
                          aria-label={`Sit in seat ${seat + 1}`}
                          disabled={tableLocked || underway || seatsShutUntil !== null}
                          onPress={() => sitDown(seat)}
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                            <path d="M12 5v14M5 12h14" />
                          </svg>
                        </ActionButton>
                        <span className="pod-seats__label">Open</span>
                        {/*
                         * Forge's AI takes this seat (the operator, 2026-10-02 and
                         * 2026-10-16): offered on every empty seat while nobody ELSE is
                         * seated, the first as well as the second (2026-11-08: "all
                         * seats should be treated the same"). Live once I am seated with
                         * a legal deck; the server plays a random library deck legal in
                         * this room's pool, and holds the same gate.
                         */}
                        {botSeats.includes(seat) && (
                          <span className="pod-seats__actions">
                            <ActionButton
                              action="vs-bot"
                              className="pod-seats__action"
                              data-testid="play-vs-bot"
                              aria-label="Play the AI"
                              disabled={!canReady || underway}
                              onPress={mode === 'gauntlet' ? () => gauntletMove(() => client.gauntletReady(roomId, true, true)) : startVsBot}
                            >
                              AI
                            </ActionButton>
                          </span>
                        )}
                      </li>
                    ) : (
                      <PlayerRow
                        key={seat}
                        seat={seat}
                        player={{ ...player, ready: readyAt(players.indexOf(player)) }}
                        face={faceOf(members.find((m) => m.name === player.name))}
                        leader={player.you ? iAmLeader : !iAmLeader && player.name === leaderMember?.name}
                        {...(iAmLeader && !player.you && members.some((m) => m.name === player.name)
                          ? { onMakeLeader: () => makeLeader(members.find((m) => m.name === player.name)!.id) }
                          : {})}
                        {...(player.you
                          ? {
                              onReady: () =>
                                mode === 'gauntlet' ? gauntletMove(() => client.gauntletReady(roomId, !readyAt(players.indexOf(player)))) : setReady(!player.ready),
                              readyDisabled: !canReady || underway,
                            }
                          : {})}
                      />
                    );
                  })}
                </ul>
              </div>
              <RoomSpectators
                spectators={membersHere(members, view?.here, view?.you.id ?? null).filter((m) => !players.some((p) => p.name === m.name))}
                myId={view?.you.id ?? null}
                leaderId={view?.leader ?? ''}
                {...(seated ? { onWatch: standUp } : {})}
                {...(iAmLeader ? { onMakeLeader: makeLeader } : {})}
                watchDisabled={tableLocked || underway}
              />
            </div>
            {startRefused}
          </section>

          {mode === 'gauntlet' ? (
            // The board between games too, from the choice onward. From the choice to the board the
            // room stays the screen the choice was made on (the operator, 2026-10-21: *"let's go
            // stragiht from deck selection into the next game"*, and *"theres still an extra screen …
            // we need to get rid of this"*): the start, its refusal and the way back into a live game
            // are the table's, above it, as in every mode.
            gauntlet !== null && (
              <GauntletScreen
                view={gauntlet}
                faces={seatFaces(gauntlet, members)}
                onBan={(deck) => gauntletMove(() => client.gauntletAct(roomId, 'ban', deck))}
                onPick={(deck) => gauntletMove(() => client.gauntletAct(roomId, 'pick', deck))}
                onChoose={(deck) => gauntletMove(() => client.gauntletChoose(roomId, deck))}
              />
            )
          ) : spectating ? null : myDoorCard ? (
            // From a series' second game on, the room's table is its card (`TableCard.tsx`) and the table's one way on.
            <TableCard
              testId="room-table-card"
              tableId={myTable!.id}
              players={[myTable!.players[0]?.memberId ?? '', myTable!.players[1]?.memberId ?? AI_SEAT]}
              nameOf={(id) => (id === AI_SEAT ? (roomAi?.name ?? tNameOf(id)) : tNameOf(id))}
              avatarOf={(id) => (id === AI_SEAT ? { id: roomAi?.avatarId ?? null } : tAvatarOf(id))}
              myMemberId={view?.you.id ?? null}
              series={{ length: myTable!.series.length, wins: myTable!.series.wins, played: myTable!.series.games.length, phase: myTable!.series.phase }}
              matchId={myTable!.matchId}
              game={view?.tableGames?.[myTable!.id]}
              go={doorGo(myDoor, roomId, myTable!.id, 'room-table-link')}
              onAbandon={() => resolveTable('abandon', roomId, myTable!.id)}
            />
          ) : mode !== 'classic' ? null : loaded === null ? (
            loadError === null && <DeckCardSkeleton />
          ) : (
              <section className="lobby__card lobby__decks">
                {/* The sets the chosen era is made of, as symbols — the operator's
                    own ask, for a Standard era. An
                    eternal format's forty-odd sets drew a strip the operator called
                    ridiculous (2026-10-07), so those draw none either. */}
                {/* Beside them, the deck grid's filters. */}
                <div className="lobby__setsrow">
                  {poolFormat !== null && isEra(poolFormat) && poolFormat.family === 'standard' && <PoolSets format={poolFormat} />}
                  <DeckFilterBar filter={deckFilter} onChange={setDeckFilter} />
                  {/* Random is a button and not one of the tiles because it is not a
                      state a deck can be in: it resolves to one of the decks on offer,
                      and the chooser then reads that deck (`chooseDeck`). */}
                  <button
                    type="button"
                    className="deckpick__random"
                    data-testid="deck-random"
                    data-deck-id={RANDOM_DECK}
                    disabled={deckOptions === null || underway}
                    onClick={() => chooseDeck(RANDOM_DECK)}
                  >
                    Random
                  </button>
                </div>

                {/* Only the decks the room's pool offers, and the pool's
                    answer is the gate's. Disabled until it has answered: an
                    option list assembled before the answer would offer decks
                    the pool does not have. */}
                <span className="lobby__field lobby__field--hidden" id="deck-mine-label">
                  You play
                </span>
                <DeckChooser
                  options={visibleOptions ?? []}
                  empty={shownOptions !== null && shownOptions.length > 0 ? 'No decks' : undefined}
                  value={deckId}
                  disabled={deckOptions === null || underway || seatsShutUntil !== null}
                  pending={shownOptions === null}
                  pendingTiles={ROOM_SKELETON_TILES}
                  swapKey={deckGrid}
                  onChoose={chooseDeck}
                />
              </section>
          )}
            </>
            )
          )}
        </>
      ),
  };
  const magicRoomUi: MagicRoomUi = { draft: draftUi, constructed1v1: constructedUi };
  /**
   * A table's sideboard step is its own full screen, in every kind of room (a draft pod's too): the
   * in-game step's own panel in the match's own frame, with nothing of the room around it. The
   * operator, 2026-11-19, of a pod's table page drawing it in what was left of a column: *"why is
   * my sideboarding process showing in this weird little squished window?"*
   */
  if (!streamed && atSideboard && stepTable !== null && locked === null) {
    return (
      <MagicRoomUiContext.Provider value={magicRoomUi}>
        {/* The match's own frame (`MatchScreen.tsx`'s `.shell.shell--match`, one viewport tall), so
            `.table-sideboard-frame` fills it as `.live` does and the panel is the in-game one's size. */}
        <div className="shell shell--match" data-testid="table-sideboard-page">
          <TableSideboard key={`${stepTable.id}:${stepTable.series.games.length}`} roomId={roomId} tableId={stepTable.id} refresh={view} tables={client} />
        </div>
      </MagicRoomUiContext.Provider>
    );
  }
  if (!streamed && draftRoom && draftStartedAt !== null && locked === null) {
    return (
      <MagicRoomUiContext.Provider value={magicRoomUi}>{gameRoomUiFor('draft')!.game(gameUiProps)}</MagicRoomUiContext.Provider>
    );
  }

  return (
    <MagicRoomUiContext.Provider value={magicRoomUi}>
    <RoomShell
      shellRef={shellRef}
      dataMembers={view?.members.length ?? undefined}
      roomTitle={roomTitle}
      titleAside={!streamed && view?.scheduledFor != null && <RoomSignups roomId={roomId} members={view.members.length} here={view.here} />}
      settled={settled}
      // Leaving a running event drops me from it: Leave says so and asks once more, and only that press drops.
      leave={() => rooms.leave(roomId, { drop: leavingDrops(pod, view?.you.id ?? null) })}
      leaveAsks={leavingDrops(pod, view?.you.id ?? null) ? 'Leave tournament' : undefined}
      streamed={streamed}
      resolved={resolved}
      pending={pending}
      pendingBody={<RoomSkeleton />}
      streamedBody={<StreamedSeats roomId={roomId} members={view?.members ?? []} streamFetch={streamFetch} />}
      streamedSubLine={
        // A streamed room says so under its name: it is not our table. Ours needs no line (the
        // operator, 2026-10-21: "i don't need the 'Constructed 1v1' title inside the room").
        <p className="shell__sub" data-testid="room-client-mode">
          Forge’s full client
        </p>
      }
      headerTools={
        <>
          {/* Room settings, beside Close: a draft room's before its deal, a constructed room's once a mode is chosen. */}
          {!streamed && resolved && draftRoom && (
            <MatchRules
              leader={iAmLeader}
              disabled={dealing}
              handSmoothing={{ on: handSmoothing, onToggle: toggleHandSmoothing }}
              clock={{ on: clock, onToggle: toggleClock }}
              clockStart={clockStart}
              pickTimer={{ value: view?.settings.pickTimer ?? DEFAULT_ROOM_SETTINGS.pickTimer, onChange: (pickTimer) => writeRoom(() => rooms.setSettings(roomId, { pickTimer })) }}
              draftBots={{ value: view?.settings.draftBots ?? DEFAULT_ROOM_SETTINGS.draftBots, onChange: (draftBots) => writeRoom(() => rooms.setSettings(roomId, { draftBots })) }}
              botsPlay={severalPods ? undefined : { on: botsPlay, locked: eventLocked, onToggle: () => writeRoom(() => rooms.setSettings(roomId, { botsPlay: !botsPlay })) }}
              deckEdits={{ on: deckEdits, locked: eventLocked, onToggle: () => writeRoom(() => rooms.setSettings(roomId, { deckEdits: !deckEdits })) }}
              ruleset={{ value: view?.settings.ruleset ?? null, locked: eventLocked, onChange: (ruleset) => writeRoom(() => rooms.setSettings(roomId, { ruleset })) }}
            />
          )}
          {!streamed && resolved && !draftRoom && table !== null && mode !== null && (
            <MatchRules
              leader={iAmLeader}
              disabled={rulesLocked}
              handSmoothing={mode === 'classic' ? { on: handSmoothing, onToggle: toggleHandSmoothing } : undefined}
              freePick={mode === 'classic' && loaded !== null ? { on: freePick, onToggle: () => toggleFreePick(loaded.formats) } : undefined}
              lockDecks={shownMode === 'random' && randomOptions !== null ? { on: randomOptions.lock === true, locked: modeLocked, onToggle: toggleRandomLock } : undefined}
              // A Gauntlet's decks are each table's own draw: it has none to lock (the server reads it per-round).
              tournamentDecks={tournament && mode !== 'gauntlet' ? { value: tournamentDecks, locked: eventLocked, onChange: chooseTournamentDecks } : undefined}
              clock={{ on: clock, onToggle: toggleClock }}
              clockStart={clockStart}
              ruleset={{ value: view?.settings.ruleset ?? null, locked: eventLocked, onChange: (ruleset) => writeRoom(() => rooms.setSettings(roomId, { ruleset })) }}
            />
          )}
          {tournamentRounds && view?.you.id !== undefined && pod.drafters.includes(view.you.id) && <RoomDeck roomId={roomId} />}
          {!streamed && iAmLeader && <CloseRoom roomId={roomId} rooms={rooms} resettable={draftStartedAt === null} />}
          <SettingsGear />
        </>
      }
      locked={locked}
      password={password}
      onPasswordChange={setPassword}
      onPasswordSubmit={() => {
        passwordRef.current = password;
        setLocked(null);
        setTableError(null);
        setAttempt((n) => n + 1);
      }}
      roomMissingMessage={locked === null && table === null ? (tableRefusal ?? genericJoinError) : null}
    >
      {/* The game type's own UI, through the registry: what it draws before the room is
          underway (`setup`), and what it draws once it is (`game`). `gameUiProps` is built
          above, right before this screen's early return for a dealt draft pod; `registerGameRoomUi`
          and `gameRoomUiFor` are `rooms/game-setup.ts`'s, and Magic's own two entries are
          registered once, at this module's bottom.

          `game` is NOT called here for a draft room: a dealt pod is a full-screen replacement
          (no room chrome at all — the early return above), never something drawn inside the
          shell's `<main>`, so draft's own `game` (`PodScreen`) is reached only from there. Here,
          a draft room draws only its `setup` (the lobby). */}
      {gameRoomUiFor(view?.gameType ?? gameType)?.setup?.(gameUiProps)}
      {!draftRoom && gameRoomUiFor(view?.gameType ?? gameType)?.game(gameUiProps)}
      {leaderAsk.sheet}
    </RoomShell>
    </MagicRoomUiContext.Provider>
  );
}

/* ── Magic's two `GameRoomUi` registrations (w106 §M) ────────────────────
 *
 * `RoomTableScreen` above is the one state owner: it builds `draftUi`/`constructedUi` fresh every
 * render and publishes them through this context. The four components below are the ones
 * actually handed to `registerGameRoomUi` — each reads the LATEST value back with
 * `useMagicRoomUi()` and delegates to it, so a gameType switch (the leader may change it) just
 * swaps which of these four is mounted, with no hook-order hazard: none of the four holds any
 * state of its own, so nothing is lost when React unmounts one and mounts another.
 */

/** What `RoomTableScreen` hands its own two registered game types, this render. */
interface MagicRoomUi {
  draft: GameRoomUi;
  constructed1v1: GameRoomUi;
}

const MagicRoomUiContext = createContext<MagicRoomUi | null>(null);

function useMagicRoomUi(): MagicRoomUi {
  const ui = useContext(MagicRoomUiContext);
  if (ui === null) throw new Error('Magic room UI read outside RoomTableScreen');
  return ui;
}

function DraftSetup(p: GameSetupProps): ReactNode {
  return useMagicRoomUi().draft.setup?.(p) ?? null;
}

function DraftGame(p: GameSetupProps): ReactNode {
  return useMagicRoomUi().draft.game(p);
}

function ConstructedSetup(p: GameSetupProps): ReactNode {
  return useMagicRoomUi().constructed1v1.setup?.(p) ?? null;
}

function ConstructedGame(p: GameSetupProps): ReactNode {
  return useMagicRoomUi().constructed1v1.game(p);
}

registerGameRoomUi('draft', {
  setup: (p) => <DraftSetup {...p} />,
  game: (p) => <DraftGame {...p} />,
});
registerGameRoomUi('constructed-1v1', {
  setup: (p) => <ConstructedSetup {...p} />,
  game: (p) => <ConstructedGame {...p} />,
});

/* ── a draft room, before the cards exist ─────────────────────────────── */

/**
 * The draft room's lobby: who is here, who is ready, and the rule a person
 * would otherwise have to guess — *"every member ready, then bots take the
 * rest of the eight seats"*, the operator's own design and the difference
 * between this and the pod button it replaced, which auto-started against
 * seven bots.
 *
 * The toggle carries `ready-toggle`, the same id the constructed table's does:
 * one room plays one game, so exactly one of the two is ever on the screen.
 *
 * The leader is marked on their own row — `leaderId` is `RoomView.leader`, and a
 * member's id is the one thing that identifies them, since the display name is
 * not unique. A mark, not a sentence (operator: *"i dont need prose in my ui"*).
 *
 * Nothing here draws a mana symbol, a set symbol, a tap symbol or a card frame.
 */
/* ── the streamed room's face ─────────────────────────────────────────── */

/**
 * A streamed room's body: one seat per member, each seat one stream.
 *
 * One container per seat is the settled shape (operator, at w18's dispatch), so
 * this is a grid of member-sized screens rather than one shared view. The seat
 * number is the member's place in the room's own member list — the same order
 * the server hands out and the same number its stream route is keyed by.
 *
 * Nothing here draws a mana symbol, a set symbol, a tap symbol or a card frame:
 * it is text, boxes and a frame. The pixels inside the frame are Forge's own.
 */
function StreamedSeats({
  roomId,
  members,
  streamFetch,
}: {
  roomId: string;
  members: RoomMember[];
  streamFetch?: Fetch;
}) {
  return (
    <section className="lobby__card streams" data-testid="room-streams">
      <h2>One screen each</h2>
      {members.length === 0 ? (
        <p className="lobby__note" data-testid="stream-nobody">
          Nobody has joined yet.
        </p>
      ) : (
        <ul className="streams__grid" data-testid="stream-seats">
          {members.map((member, seat) => (
            <StreamSeat key={member.id} roomId={roomId} seat={seat} member={member} streamFetch={streamFetch} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One seat's screen, or the honest reason there is not one.
 *
 * The frame is mounted only once the seat's page has been fetched and proved
 * to be the stream's (`streamReachable`). Anything else — no containers, a
 * container still starting, the route not there — is the stated waiting line.
 * It is never a spinner: a spinner says "nearly", and until a container exists
 * nobody knows that. Once a seat is up it stays up and the probe stops.
 */
function StreamSeat({
  roomId,
  seat,
  member,
  streamFetch,
}: {
  roomId: string;
  seat: number;
  member: RoomMember;
  streamFetch?: Fetch;
}) {
  const url = streamPath(roomId, seat);
  const [up, setUp] = useState(false);

  useEffect(() => {
    if (up) return;
    let live = true;
    const probe = (): void => {
      void streamReachable(url, streamFetch).then((ok) => {
        if (live && ok) setUp(true);
      });
    };
    probe();
    const timer = setInterval(probe, STREAM_PROBE_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [url, up, streamFetch]);

  return (
    <li className="streams__seat" data-testid="stream-seat" data-seat={seat}>
      <span className="streams__who" data-testid="stream-seat-who">
        <PlayerName name={member.name} />
      </span>
      {up ? (
        <iframe
          className="streams__frame"
          data-testid="stream-frame"
          title={`${member.name}’s screen`}
          src={url}
        />
      ) : (
        <p className="streams__waiting" data-testid="stream-waiting">
          No screen yet.
        </p>
      )}
    </li>
  );
}

/**
 * The line beside the table's heading, only while something is happening: who is waited on is the
 * seats' own ready rings and pills (the operator, 2026-10-22: "lets get rid of the 'Waiting for
 * Hadoku.' this is unecessary").
 */
function startStateText(starting: boolean, matchId: string | null, place: number | null): string | null {
  if (matchId !== null) return 'Match running — joining.';
  if (starting) return startingText(place);
  return null;
}

/**
 * Where a refused join leaves the room's screen, for both reads that join (the table's and the room's):
 * asking for its password (`need`, or `wrong` once one was given) for a room that is locked or not
 * there — the server will not say which, and should not, and an invite link that hits a locked room
 * must not send its follower back to the list (the operator's dead end, 2026-09-19) — waiting out a
 * rate limit, or the server's own sentence.
 */
function joinRefused(join: Exclude<JoinOutcome, { ok: true }>, password: string): { locked: 'need' | 'wrong' | 'rate-limited' } | { message: string } {
  if (join.reason === 'refused') return { locked: password === '' ? 'need' : 'wrong' };
  if (join.reason === 'rate-limited') return { locked: 'rate-limited' };
  return { message: join.message };
}

/** A start's answer, for every way this screen starts a match: into the match it made, or its refusal in words. */
function startInto(start: Promise<StartOutcome>, refuse: (sentence: string) => void, setStarting: (starting: boolean) => void): void {
  start
    .then((outcome) => {
      if (outcome.ok) {
        openNewMatch(outcome.matchId);
        return;
      }
      refuse(outcome.error);
      setStarting(false);
    })
    .catch((err: unknown) => {
      refuse(err instanceof Error ? err.message : String(err));
      setStarting(false);
    });
}

/** A seat's ready state in words: the same on my own pill, which sets it, as on everyone else's. */
const readyLabel = (ready: boolean): string => (ready ? 'ready' : 'not ready');

/** The leader's mark, our own five-point outline, on a 12-unit square. */
export const CROWN = 'M2 9V3.5l2.2 2L6 2.6l1.8 2.9L10 3.5V9Z';
/**
 * One seat at the table, drawn as a draft seat is (`pod/PodSeats.tsx`, the operator, 2026-10-22: "can
 * we also show seats the same way we show seats then in draft?"): the member's avatar, ringed once
 * ready and crowned for the room's owner, their name under it, then the ready state as a
 * `StatusPill` (a button on my own seat). Giving the seat back is the spectators' open slot beside
 * the seats (`RoomSpectators.tsx`), not a button on it (the operator, 2026-11-02).
 *
 * My own seat says so by `data-mine`, never in words beside my name (the operator, 2026-10-22:
 * "remove the (you) from the constructed table too").
 *
 * No deck lines under the name, mine included (the operator, 2026-10-22: "remove the two lines
 * below the character portrait at table … just Ready and stand are good enough"; Stand has since
 * moved to the spectators' side): the deck card
 * shows the deck I chose, and Ready is what an unplayable one holds back.
 */
function PlayerRow({
  seat,
  player,
  face,
  leader = false,
  onReady,
  readyDisabled = false,
  onMakeLeader,
}: {
  seat: number;
  player: RoomPlayer;
  /** The seated member's face, the one `Avatar` draws everywhere else. */
  face: Face;
  /** My own row only: the ready state is a button that sets it. */
  onReady?: () => void;
  readyDisabled?: boolean;
  /** This seat's player sets the table: a crown on their avatar. */
  leader?: boolean;
  /** Given to the leader on another player's row: hands them the room. */
  onMakeLeader?: () => void;
}) {
  return (
    <li className="pod-seats__seat" data-testid={`room-seat-${seat}`} data-mine={player.you ? '' : undefined}>
      <span className="pod-seats__avatar-wrap">
        <span className="pod-seats__avatar" data-ready={player.ready ? 'true' : 'false'}>
          <Avatar {...face} fallback="initial" name={player.name} className="pod-seats__avatar-img" fallbackClassName="pod-seats__avatar-fallback" />
        </span>
        {leader && (
          <svg className="pod-seats__crown" data-testid="room-leader" viewBox="0 0 12 12" role="img" aria-label="Room owner">
            <title>Room owner</title>
            <path d={CROWN} />
          </svg>
        )}
      </span>
      <PlayerName name={player.name} className="pod-seats__label" />
      {onReady === undefined ? (
        <StatusPill
          testId={`room-seat-${seat}-ready`}
          state={player.ready ? 'yes' : 'no'}
          mark={player.ready ? 'tick' : 'ring'}
          label={readyLabel(player.ready)}
        />
      ) : (
        <ActionButton
          action={player.ready ? 'unready' : 'ready'}
          className="pill pill--button"
          data-testid="ready-toggle"
          data-state={player.ready ? 'yes' : 'no'}
          data-mark={player.ready ? 'tick' : 'ring'}
          aria-pressed={player.ready}
          disabled={readyDisabled}
          onPress={onReady}
        >
          <svg className="pill__mark" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
            {player.ready ? <path d={TICK} /> : <circle cx="6" cy="6" r="3.4" />}
          </svg>
          {readyLabel(player.ready)}
        </ActionButton>
      )}
      {onMakeLeader !== undefined && (
        <span className="pod-seats__actions">
          <ActionButton action="make-leader" className="pod-seats__action" data-testid="room-seat-make-leader" data-seat={seat} aria-label={`Make ${player.name} the room leader`} onPress={onMakeLeader}>
            <svg className="pod-seats__action-icon" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d={CROWN} /></svg>
          </ActionButton>
        </span>
      )}
    </li>
  );
}

/*
 * The room before it has answered: its own layout in outline, the same cards at
 * the same sizes, so the loaded room replaces it without anything moving (the
 * operator, 2026-10-16: *"can we show a loading skeleton before the room is
 * loaded? that would look better than an incremental rename of the page"*).
 * No words: `aria-busy` on the room says it is still coming.
 */
function RoomSkeleton() {
  return (
    <>
      <section className="lobby__card" data-testid="room-skeleton">
        <div className="lobby__deckhead">
          <span className="skeleton skeleton--heading" />
        </div>
        <ul className="pod-seats pod-seats--table table-seats">
          <li className="skeleton skeleton--seat" />
          <li className="skeleton skeleton--seat" />
        </ul>
      </section>
      <DeckCardSkeleton />
    </>
  );
}

/** The deck card before the catalogue has answered: its heading's row, the sets and filters, and tiles. */
function DeckCardSkeleton() {
  return (
    <section className="lobby__card lobby__decks" data-testid="deck-skeleton">
      <span className="skeleton skeleton--row" />
      <span className="skeleton skeleton--sets" />
      <div className="deckpick">
        <SkeletonTiles count={ROOM_SKELETON_TILES} />
      </div>
    </section>
  );
}

/** A room's deck card while it loads: twelve outlines (the operator, 2026-10-20). */
const ROOM_SKELETON_TILES = 12;

/** `count` deck tiles' outlines, each the size a tile is. */
function SkeletonTiles({ count }: { count: number }) {
  return Array.from({ length: count }, (_, i) => <span key={i} className="skeleton skeleton--tile" />);
}

/** `#/play` with no room: the room list is where a match starts now. */
export function NoRoom() {
  return (
    <div className="shell" data-testid="constructed">
      <header className="shell__head">
        <h1 className="shell__title">Constructed</h1>
        <div className="shell__tools">
          <SettingsGear />
        </div>
      </header>
      <main className="lobby">
        <section className="lobby__card">
          <p data-testid="constructed-pointer">Constructed is played in a room.</p>
          <button
            type="button"
            className="lobby__go"
            data-testid="to-rooms"
            onClick={() => navigate({ kind: 'lobby' })}
          >
            See the rooms
          </button>
        </section>
      </main>
    </div>
  );
}


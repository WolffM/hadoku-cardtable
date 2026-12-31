/*
 * Build a deck — the one deck editor, for a drafted build (`limited`), for
 * the sideboard step between games (`sideboard`), and for a deck built from
 * nothing (`build`).
 *
 * ## The layout (the operator's pick, 2026-10-17: "A · Arena-style")
 *
 * The pool is a grid across the top, filterable by type and mana value, and
 * sorted and filtered by colour with the draft's own bar (`CardSortBar`), whose
 * counts are the deck's. The deck is piles by mana value along the bottom, lands
 * last, with a bar of counts and colours over it and a strip at its right for
 * the curve and the basics. At 100% the whole editor fits its box; the pool
 * and the piles never scroll, but each pans and zooms on top of that fit
 * (`pan.ts`): one shared zoom shown in a pill in the deck's bar, each area its
 * own pan. A phone's cards never draw under the stylesheet's `--cw-floor`, so
 * a name and a cost stay readable; what no longer fits is panned to. The bars
 * and the strip beside the piles never pan or zoom.
 *
 * A card moves by a click, or by dragging it onto the other area. The move is
 * always `moveToMain`/`moveToSideboard` (or `setBasicLand` for a basic), which
 * only ever shuffle the SAME pool between two piles — so "you may only play
 * what you drafted" and "you may only sideboard what was in your 75" both hold
 * by construction, with no rule of this component's own.
 *
 * ## An unfinished deck is not an error
 *
 * The deck's size is a meter, `n/floor`. At the floor the meter becomes the
 * way onward: Play for a build, Ready for a sideboard step. A build's Play
 * stays disabled until the server calls it legal (`POST /api/tables/check`,
 * asked once the deck reaches its floor and again as it changes, debounced);
 * the verdict itself is never text on screen. The room's gate still refuses
 * an illegal deck at ready and start, and that refusal is the caller's to
 * show. Saving is silent: the root carries `data-save` for anything that needs
 * to know, and only a real failure — a save that failed, a check that could
 * not be asked — shows, as one quiet `deck-fault` line.
 *
 * ## A room's own rules
 *
 * A room whose cube carries a ruleset hands its deck part in (`rules`). Its
 * floor is the meter's, and what else it refuses (a banned card, too many
 * copies, too many points) shows on one `deck-rules` line, as the room's gate
 * words it (`DeckFacts.tsx`'s `deckRuleIssues`); a points list adds the deck's
 * total against its cap. Play still waits on the server's verdict, which
 * applies the same rules. Those rules and the room's `game` part (a commander,
 * a banned list, singleton, starting life: `deckAndGameLines`) are listed in the
 * pool's top right, read here from what the editor judges by, so every mode
 * (the drafted build, the sideboard step, a built deck) shows them alike; with
 * nothing to say, nothing is drawn and the pool keeps the width.
 *
 * ## Basics
 *
 * `allowBasics` (a drafted pool, in either mode) gives the per-colour
 * counters and Auto (`build.ts`'s `suggestBasics`, Forge's own suggestion).
 * A drafted build (`limited`) also gets Auto build under it: the whole deck
 * rebuilt from the pool (`@hadoku/draft`'s `buildLimitedDeck`, the same
 * builder a bot's deck comes from) by colours, curve, creatures and lands,
 * made with the editor's own moves (`playingOnly`), so it plays only the pool.
 * A constructed 75 has no counters: its basics are ordinary cards of the 75.
 * Either way the lands pile draws one card per land with a ×N badge, so
 * seventeen basics never make a seventeen-card pile.
 *
 * ## Built from nothing
 *
 * `build` has no pool. The top area is the screen's card list (`pool`, under
 * the screen's own search box, `poolHead`): the editor reports its chips and
 * sort (`onPoolAsk`), the screen sends the list they draw, and as the pool's
 * pan nears its last card the editor asks for the next page (`onMore`). A
 * press there ADDS a copy (`build.ts`'s `addCopy`: up to the format's copy
 * limit, any number of a basic) where the other modes move one; a press on a
 * deck card takes a copy out. Each result carries how many the deck plays.
 * A card stays drawn in the deck after the search moves on: its face is kept
 * from the result it was added from, or from `deckFaces`, the faces the
 * screen found for a saved or pasted deck's cards. With the screen's Sideboard
 * toggle on (`searching` false) the top area is the deck's sideboard instead, moved to
 * and from the deck as a drafted pool is: a press there moves a copy into the
 * deck, and a deck card dragged onto it moves there. The meter counts to `minMain` (60)
 * and stops there: a built deck has no way onward here, it is saved and then
 * chosen in a room. The server's verdict on it under an era's rules
 * (`seatOf`) colours the meter; "Any card" has none to ask for. A format
 * whose rules are data (Canadian Highlander, `build.ts`'s `builtRules`) hands
 * them in as `rules`: each result carries its points, a banned one adds
 * nothing, a press stops at the rules' copy limit, and with no seat to ask
 * about, the rules themselves colour the meter.
 *
 * ## The shared inspector
 *
 * Every tile is the board's `CardTile`, and this mounts
 * `play/inspect/index.ts`'s inspector over its own root, with its own
 * `[data-board-zoom]` layer, as `DeckPeek.tsx` does. The inspector finds a
 * tile by `data-card-id` matching `w<digits>` (the board's convention), so the
 * faces handed to `CardTile` carry a synthetic `w<n>` id from ONE counter
 * across both areas — two tiles sharing an id would let a hover open the
 * wrong card. It is display-only; a move always keys on the entry's own
 * `CardRequest`.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { Icon } from '@wolffm/themes';
import { BACK_FACE, printingRef } from '@hadoku/carddata/art';
import type { CardRequest, DeckEntry } from '@hadoku/carddata/dck';
import { DECK_EDITS_BETWEEN_GAMES, deckAndGameLines, givenCommander, type RulesetDeck, type RulesetGame } from '@hadoku/shared';
import {
  BASIC_LAND_NAMES,
  BASIC_LAND_OF,
  COLOR_OF_BASIC_LAND,
  LIMITED_MIN_MAIN_DECK_SIZE,
  basicLand,
  cardKey,
  DECK_COLORS,
  isBasicLand,
  commandZoneFilter,
  commandIssues,
  commandZoneSettled,
  companionIssues,
  isCompanion,
  keptCompanion,
  deckSize,
  moveToMain,
  moveToSideboard,
  playingOnly,
  setBasicLand,
  sideboardSize,
  passesFilter,
  type CardFilter,
  type Deck,
  cardRequestOf,
} from '@hadoku/deck';

import { CardTile } from '../components/CardTile.tsx';
import { DeckPoints, deckRuleIssues, mainDeckColors, rulePoints } from '../components/DeckFacts.tsx';
import { ManaPip } from '../components/ManaPip.tsx';
import { CardSortBar } from '../components/CardSortBar.tsx';
import { mountInspector } from '../play/inspect/index.ts';
import { deckFromPool, dckTextOf, draftBuild, savedBuild } from '../draft/deckFromPool.ts';
import type { DraftCard, ManaColor } from '../draft/types.ts';
import { DraggableCard, DropArea, useCardSplit, type Area } from './dragMove.tsx';
import { CardPile, pileChrome } from '../components/CardPile.tsx';
import { TopLayer } from '@hadoku/game-ui/topLayer.tsx';
import { restartMark } from '@hadoku/ui-shell/motion';
import { uiLength, uiPx } from '@hadoku/ui-shell/settings';
import { transformOf, usePanZoom, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from './pan.ts';
import { cardHeightOf, cssPx, gridAt, largestCard, MIN_CARD_W, pilesAt, useBox } from '../components/cardFit.ts';
import { keptShare, SplitDivider } from '../components/SplitDivider.tsx';
import { MV_CAP, groupCards, mvLabel, sortCards, type SortKey } from './cardOrder.ts';
import { addCopy, byNameAlone, cardIndex, cardRuleOf, choosePrinting, chosenPrinting, draftedSeat, type CardRule, emptyBuild, fromCommand, fromCompanion, mainSummary, namedCardPool, removeCopy, toCommand, toCompanion, withCommander, withSuggestedBasics } from './build.ts';
import { cardLookup, type CardLookup } from './builtDecks.ts';
import { artClient, type ArtClient } from './artRules.ts';
import { DeckArtPicker } from './DeckArtPicker.tsx';
import { deckCardArtId, ownCardArtId, useNamedArt } from '../screens/libraryPeek.ts';
import type { SeatChoice, TablesClient, Verdict } from '../screens/tables.ts';
import './deckEditor.css';

export type DeckEditorMode = 'limited' | 'sideboard' | 'build';

export type SaveOutcome = { ok: true } | { ok: false; issues: string[] };

export type ReadyState = 'idle' | 'busy' | 'ready';

export interface DeckEditorProps {
  mode: DeckEditorMode;
  draftId: string;
  /** Every card the deck may play: the drafted pool (`limited`), or the fixed 75 (`sideboard`). */
  pool: readonly DraftCard[];
  /** The caller's last saved build. Undefined or null opens fresh from `pool`. */
  savedDeck?: string | null;
  /** `limited`'s server check, which enables Play. Absent: Play is never enabled. */
  client?: TablesClient;
  checkDelayMs?: number;
  /** Silent autosave, debounced. Absent saves nothing. */
  onSave?: (dck: string) => Promise<SaveOutcome>;
  saveDelayMs?: number;
  /** `limited`'s way onward, offered at the floor: Play with the build as it stands, not the debounced save, which may still be pending. */
  onPlay?: (dck: string) => void;
  /** `sideboard`'s way onward: submit THIS split. Offered once the deck reaches its floor. */
  onReady?: (deck: Deck) => void;
  readyState?: ReadyState;
  /**
   * `sideboard`: whether the split may still change once Ready is pressed, and be readied again
   * (`@hadoku/shared`'s `DECK_EDITS_BETWEEN_GAMES`, by default). Not allowed, a readied split is
   * fixed where it stands, so the editor never shows a deck other than the one that was sent.
   */
  resubmit?: boolean;
  /** The basics counters and Auto. Defaults to `mode === 'limited'`; a sideboard step on a drafted pool sets it. */
  allowBasics?: boolean;
  /** The main deck's floor: 40 for a drafted pool, the format's for a constructed 75. A room's `rules` that state one replace it. */
  minMain?: number;
  /** The room's own deck rules (its ruleset's deck part), or a built deck's format's. Absent: the mode's own. */
  rules?: RulesetDeck | undefined;
  /** The room ruleset's game part (starting life, a shared commander), listed beside the pool with `rules`'. */
  game?: RulesetGame | undefined;
  /**
   * The seat the server's check is asked about. Defaults to the drafted seat (`draftedSeat`); `build` passes its format's,
   * null for none to ask about. With none asked, a deck with `rules` is judged by them here once it is at its floor.
   */
  seatOf?: (deck: Deck) => SeatChoice | null;
  /** `build`: what heads the top area in place of its count, the screen's search. */
  poolHead?: ReactNode;
  /**
   * `build`: the top area is the search's answer (`pool`), pressed in a copy at a time. False: it is
   * the deck's sideboard, moved to and from the deck as a drafted pool is. Defaults to true.
   */
  searching?: boolean;
  /**
   * `build`: the top area's chips and sort, each time they change, so the screen asks for the list they
   * draw (`BuiltDeckScreen`'s browse); the list it sends back is already narrowed and in order.
   */
  onPoolAsk?: (filter: PoolFilter, sort: SortKey) => void;
  /** `build`: the pool's pan has come within a screen of its last card; the screen sends the next page, if there is one. */
  onMore?: () => void;
  /** `build`: a new list, not the next page of the last one: the pool's pan goes back to its start when it changes. */
  poolAsk?: string;
  /** `build`: faces for a saved deck's cards, which no search has answered yet. */
  deckFaces?: readonly DraftCard[];
  /** Every change to the deck, as it is made. */
  onChange?: (deck: Deck) => void;
  /** `build`: the player's art rules and a card's printings, for the art picker. Defaults to the server's. */
  art?: ArtClient;
  /** Cards by name, for the commander the rules give every deck (`rules.commander`). Defaults to the server's. */
  lookup?: CardLookup;
}

/** `build`: how many results the top area is sized for. More pan; fewer never resize the page. */
const BUILD_GRID_SLOTS = 16;

/** The largest a card is drawn here, at 100%. */
const MAX_CARD_W = 150;

/** Where this browser keeps the pool's share of the editor's height, once the player has moved the line (`SplitDivider`). */
export const POOL_SHARE_KEY = 'cardtable.deck.pool-share';

const BASIC_NAMES = new Set(BASIC_LAND_NAMES);

const NO_FACES: readonly DraftCard[] = [];

/**
 * A card with no copy of its name in `pool` — a basic, or a stale save — drawn by its name, as a
 * library card is (`namedCardPool`). Never picked from. A basic is a land, with no colour of its own.
 */
function fallbackFace(card: CardRequest): DraftCard {
  const face = namedCardPool([card])[0]!;
  return BASIC_NAMES.has(card.name) ? { ...face, typeLine: `Basic Land — ${face.name}`, colors: [], manaValue: 0 } : face;
}

/** `face` drawn as the printing `scryfallId` names: its own image, and its back's for a face that has one. */
function withArt(face: DraftCard, scryfallId: string | undefined): DraftCard {
  if (scryfallId === undefined || scryfallId === face.scryfallId) return face;
  const faces = face.faces?.map((f) => (f.scryfallId === undefined ? f : { ...f, scryfallId: f.scryfallId.endsWith(BACK_FACE) ? `${scryfallId}${BACK_FACE}` : scryfallId }));
  return { ...face, scryfallId, ...(faces === undefined ? {} : { faces }) };
}

function facesByKey(pool: readonly DraftCard[]): Map<string, DraftCard[]> {
  const index = new Map<string, DraftCard[]>();
  for (const card of pool) {
    const key = cardKey(cardRequestOf(card));
    const bucket = index.get(key);
    if (bucket) bucket.push(card);
    else index.set(key, [card]);
  }
  return index;
}

/** One copy of one entry, as drawn. */
interface Tile {
  /** `cardKey` of the entry — what a move and a drag carry. */
  key: string;
  copy: number;
  face: DraftCard;
  request: CardRequest;
  /** From `deck.basics` (a counter), not from the pool. */
  basic: boolean;
  /** The deck's companion (`deck.companion`), drawn in the command zone and kept in the sideboard. */
  companion?: true;
}

const faceOf = (t: Tile): DraftCard => t.face;

/** The top area's chips: the card list's own (`@hadoku/deck`'s `CardFilter`), and the rules' points list. */
export interface PoolFilter extends CardFilter {
  /** Only the cards the rules' points list names. */
  readonly pointed: boolean;
}

function matchesFilter(card: DraftCard, f: PoolFilter, ruleOf: (name: string) => CardRule): boolean {
  return passesFilter(card, f) && (!f.pointed || ruleOf(card.name).points > 0);
}

/** A limited build is the drafter's one build (`draftBuild`); a sideboard step opens on the 75 it was given; a built deck on its save, or on nothing. */
function openDeck(savedDeck: string | null | undefined, mode: DeckEditorMode, draftId: string, pool: readonly DraftCard[], allowBasics: boolean): Deck {
  const saved = savedBuild(savedDeck, allowBasics);
  if (mode === 'limited') return draftBuild(draftId, pool, saved);
  if (mode === 'build') return saved ?? emptyBuild('');
  return saved ?? deckFromPool(draftId, pool);
}

/**
 * Whether some OTHER screen already owns a `mountInspector` over this editor
 * — `PodScreen.tsx`'s one mount over the whole pod, which the pod's sideboard
 * step (`TableSideboard` → `SideboardStep` → this component) nests inside of.
 * A second mount here drew a SECOND, independent enlarged-card panel (shot
 * 053: two Decree of Justice previews stacked) — every `[data-board-zoom]`
 * top layer in the document belongs to some mount; one that is not inside
 * `el` is somebody else's, already covering every card `el` draws. The
 * standalone deck editor (`#/decks/…`) has no such ancestor — only its OWN
 * layer exists anywhere — so this is false there, and its own mount below is
 * the only one.
 */
function hasOuterInspector(el: Element): boolean {
  for (const layer of document.querySelectorAll<HTMLElement>('[data-board-zoom]')) {
    if (!el.contains(layer)) return true;
  }
  return false;
}

export function DeckEditor({
  mode,
  draftId,
  pool,
  savedDeck,
  client,
  checkDelayMs = 300,
  onSave,
  saveDelayMs = 600,
  onPlay,
  onReady,
  readyState = 'idle',
  resubmit = DECK_EDITS_BETWEEN_GAMES,
  allowBasics = mode !== 'sideboard',
  minMain: modeMin = LIMITED_MIN_MAIN_DECK_SIZE,
  rules,
  game,
  seatOf,
  poolHead,
  searching = true,
  deckFaces = NO_FACES,
  onChange,
  onPoolAsk,
  onMore,
  poolAsk,
  art: givenArt,
  lookup: givenLookup,
}: DeckEditorProps) {
  const build = mode === 'build';
  /** `build`'s top area is the search's answer, not the sideboard. */
  const results = build && searching;
  const minMain = rules?.minMain ?? modeMin;
  /** What the pool's top right lists: the rules the deck is judged by and the room's game rules. */
  const ruleLines = useMemo(() => deckAndGameLines({ deck: rules ?? {}, game: game ?? {} }), [rules, game]);
  /** Each card's copy limit and points under `rules`: what a search result shows and what a press there may add. */
  const ruleOf = useMemo(() => cardRuleOf(rules), [rules]);
  const [deck, setDeckState] = useState<Deck>(() => openDeck(savedDeck, mode, draftId, pool, allowBasics));
  /** A sideboard step's readied split stays what the editor shows, unless `resubmit`. */
  const fixed = mode === 'sideboard' && readyState === 'ready' && !resubmit;
  // Every move goes through here: a readied split that may not change does not.
  const setDeck = useCallback(
    (next: Deck | ((d: Deck) => Deck)): void => {
      // A companion is a sideboard card: a move that takes its last copy out leaves the deck without one.
      if (!fixed) setDeckState((d) => keptCompanion(typeof next === 'function' ? next(d) : next));
    },
    [fixed],
  );
  /** The split as it stood when Ready came back: a later change (`resubmit`) offers Ready again, to send that one. */
  const deckNow = useRef(deck);
  useEffect(() => {
    deckNow.current = deck;
  }, [deck]);
  const [readied, setReadied] = useState<Deck | null>(null);
  useEffect(() => {
    setReadied(mode === 'sideboard' && readyState === 'ready' ? deckNow.current : null);
  }, [mode, readyState]);
  const onwardState: ReadyState = readyState === 'ready' && readied !== null && readied !== deck ? 'idle' : readyState;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const opened = useRef(deck);
  useEffect(() => {
    if (deck !== opened.current) onChangeRef.current?.(deck);
  }, [deck]);
  /** `build`: the face each added card was added from, so it stays drawn once the search moves on. */
  const [added, setAdded] = useState<readonly DraftCard[]>(NO_FACES);
  /** The card that last moved, and where to — its tiles there flash once. */
  const [landed, setLanded] = useState<{ key: string; to: Area; n: number } | null>(null);

  /**
   * The commander the rules give every deck (`rules.commander`): the deck plays with it alone in its
   * command zone (`playing`), so its pile, its count and the rules' verdict here read that deck, as the
   * server's gate does. It is nobody's to move. Its face is the catalog's, asked once by its name.
   */
  const given = givenCommander(rules);
  const playing = useMemo(() => (given === undefined ? deck : withCommander(deck, given)), [deck, given]);
  const lookup = useMemo(() => givenLookup ?? cardLookup(), [givenLookup]);
  const [givenFace, setGivenFace] = useState<DraftCard | null>(null);
  useEffect(() => {
    setGivenFace(null);
    if (given === undefined) return;
    let live = true;
    lookup([given], []).then(
      ([card]) => {
        if (live) setGivenFace(card ?? null);
      },
      (err: unknown) => console.warn(`[cardtable] the rules' commander ${given} could not be looked up; it is drawn by its name`, err),
    );
    return () => {
      live = false;
    };
  }, [given, lookup]);
  /** Every face the deck's cards may be drawn from: the pool, or in `build` the results and every face known for the deck; and the given commander's. */
  const known = useMemo(() => {
    const own = build ? [...added, ...deckFaces, ...pool] : pool;
    return givenFace === null ? own : [givenFace, ...own];
  }, [build, added, deckFaces, pool, givenFace]);
  const faces = useMemo(() => facesByKey(known), [known]);
  // A face drawn by its name draws again once the server has said what its art is.
  const namedArt = useNamedArt();
  // A deck line naming a printing the pool does not (a library 75's faces are
  // by name alone) still draws that card's face, by its name.
  const facesByName = useMemo(() => {
    const byName = new Map<string, DraftCard>();
    for (const card of known) if (!byName.has(card.name)) byName.set(card.name, card);
    return byName;
  }, [known]);

  // ONE counter across both areas — see the header.
  const { mainTiles, sideTiles, commandTiles, companionTiles } = useMemo(() => {
    let n = 0;
    const tilesOf = (entries: readonly DeckEntry[], basic: boolean): Tile[] => {
      const out: Tile[] = [];
      for (const entry of entries) {
        const key = cardKey(entry.card);
        const known = faces.get(key) ?? [];
        // A built deck's card is drawn as the match will draw it: the printing its line chose, else its owner's art for it.
        const drawn = !build || basic ? undefined : entry.card.set === null ? ownCardArtId(entry.card.name) : deckCardArtId(printingRef(entry.card.name, entry.card.set, entry.card.collectorNumber));
        for (let i = 0; i < entry.count; i += 1) {
          const base = known.length > 0 ? known[i % known.length]! : (facesByName.get(entry.card.name) ?? fallbackFace(entry.card));
          out.push({ key, copy: i, face: { ...withArt(base, drawn), cardId: `w${n++}` }, request: entry.card, basic });
        }
      }
      return out;
    };
    const main = tilesOf(deck.main, false);
    const basics = tilesOf(deck.basics, true);
    // `build`'s search answer, one tile per card; it is never taken from.
    const answer = (): Tile[] =>
      pool.map((face): Tile => {
        // By its name alone: the deck chooses a printing in its art picker, never by which one the list showed.
        const request = byNameAlone(cardRequestOf(face));
        return { key: cardKey(request), copy: 0, face: { ...face, cardId: `w${n++}` }, request, basic: false };
      });
    // The companion is drawn in the command zone; the sideboard's other copies stay where they are.
    const named = deck.companion;
    const sideboard = named === undefined ? deck.sideboard : deck.sideboard.flatMap((e) => (e.card.name !== named ? [e] : e.count > 1 ? [{ count: e.count - 1, card: e.card }] : []));
    const companion = named === undefined ? [] : tilesOf(deck.sideboard.filter((e) => e.card.name === named).map((e) => ({ count: 1, card: e.card })).slice(0, 1), false).map((t): Tile => ({ ...t, companion: true }));
    return {
      mainTiles: [...main, ...basics],
      sideTiles: results ? answer() : tilesOf(sideboard, false),
      commandTiles: tilesOf(playing.command ?? [], false),
      companionTiles: companion,
    };
  }, [deck, playing, faces, facesByName, namedArt, results, pool, build]);
  /**
   * Cards by the key a deck entry carries, for the counts, the colours and Auto. A drafted deck's
   * are its pool's; a built deck's are the faces its tiles are drawn with, so a saved line pinned to
   * another printing still counts as the card it is.
   */
  const poolIndex = useMemo(() => {
    if (!build) return cardIndex(pool);
    const index = new Map<string, DraftCard>();
    for (const t of mainTiles) if (!t.basic) index.set(t.key, t.face);
    return index;
  }, [build, pool, mainTiles]);

  /* ── moves ── */
  /** A card taken from the list keeps the face it was shown with: the list is gone once the search moves on. */
  const keepFace = (tile: Tile): void => setAdded((a) => (a.some((f) => f.name === tile.face.name) ? a : [...a, tile.face]));
  const toMain = (tile: Tile): void => {
    if (results) {
      const { copies } = ruleOf(tile.face.name);
      if (copies === 0) return;
      keepFace(tile);
      setDeck((d) => addCopy(d, tile.request, copies));
    } else setDeck((d) => moveToMain(d, tile.request));
    setLanded((l) => ({ key: tile.key, to: 'deck', n: (l?.n ?? 0) + 1 }));
  };
  /** A deck card pressed, or `dropped` on the top area. A built deck's press takes a copy out; a drop on its sideboard moves one there. */
  const toSide = (tile: Tile, dropped = false): void => {
    if (build && (results || !dropped || tile.basic)) {
      setDeck((d) => removeCopy(d, tile.request));
      return;
    }
    if (tile.basic) {
      const left = (deck.basics.find((e) => cardKey(e.card) === tile.key)?.count ?? 1) - 1;
      setDeck((d) => setBasicLand(d, tile.request, Math.max(0, left)));
      return;
    }
    setDeck((d) => moveToSideboard(d, tile.request));
    setLanded((l) => ({ key: tile.key, to: 'pool', n: (l?.n ?? 0) + 1 }));
  };
  /**
   * A card into the command zone, from the list or the deck; or (`toMain`) out of it into the deck, else out of the deck.
   * A companion is the deck's companion once the zone has no commander to take (`companionInto`), else a commander.
   */
  const intoCommand = (tile: Tile): void => {
    const asCompanion = companionInto(tile.face);
    if (!asCompanion && given !== undefined) return;
    if (results) keepFace(tile);
    setDeck((d) => (asCompanion ? toCompanion(d, tile.request) : toCommand(d, tile.request)));
  };
  const outOfCommand = (tile: Tile, toMain = false): void => {
    // A built deck's commander or companion leaves it; a drafted one goes back to the pool.
    const to = toMain ? 'main' : build ? 'out' : 'sideboard';
    if (tile.companion === true) setDeck((d) => fromCompanion(d, to, ruleOf(tile.face.name).copies));
    else if (given === undefined) setDeck((d) => fromCommand(d, tile.request, to, ruleOf(tile.face.name).copies));
  };
  const dropOnto = (to: Area, key: string, from: Area): void => {
    const tile = (from === 'pool' ? sideTiles : from === 'deck' ? mainTiles : [...commandTiles, ...companionTiles]).find((t) => t.key === key);
    if (tile === undefined) return;
    if (to === 'command') intoCommand(tile);
    else if (from === 'command') outOfCommand(tile, to === 'deck');
    else if (to === 'deck') toMain(tile);
    else toSide(tile, true);
  };
  const split = useCardSplit((key, to, from) => dropOnto(to, key, from));
  /** `build`: what opens a deck card's art picker. A basic land is a counter with no line to choose a printing on. */
  const artButton = (tile: Tile): (() => void) | undefined => (build && !tile.basic ? () => setArtOf(tile.face.name) : undefined);
  /** `build`: the card whose art picker is open, by name. */
  const [artOf, setArtOf] = useState<string | null>(null);
  const art = useMemo(() => givenArt ?? artClient(), [givenArt]);
  const setBasic = (c: ManaColor, count: number): void => setDeck((d) => setBasicLand(d, basicLand(BASIC_LAND_OF[c]), Math.max(0, count)));
  const autoBasics = (): void => setDeck((d) => withSuggestedBasics(d, poolIndex, minMain));
  /** A chunk that would not load for Auto build: the one fault it can have. */
  const [buildError, setBuildError] = useState<string | null>(null);
  // The builder carries the cube ranking, so it loads on the first press rather than with the editor.
  const autoBuild = (): void => {
    import('@hadoku/draft/deckbuild').then(
      ({ buildLimitedDeck }) => {
        setBuildError(null);
        const built = buildLimitedDeck(pool, { size: minMain, refuse: (card) => ruleOf(card.name).copies === 0 });
        setDeck((d) => playingOnly(d, [...built.spells, ...built.lands].map(cardRequestOf), built.basics));
      },
      (err: unknown) => setBuildError(`Auto build could not load: ${err instanceof Error ? err.message : String(err)}`),
    );
  };

  /* ── the pool's filter and sort ── */
  const [filter, setFilter] = useState<PoolFilter>({ colors: new Set(), type: null, mv: null, pointed: false });
  const [sort, setSort] = useState<SortKey>('mv');
  /**
   * Under a format with a command zone, once it can take no more (`commandZoneSettled`: a commander
   * waits for its partner) the list holds only the cards its deck may play: within its colours
   * (CR 903.4), or let out of them by its own rules (`@hadoku/deck`'s `commandZoneFilter`). Keyed by
   * its cards' names, so a move that leaves the zone as it was asks nothing again.
   */
  const zone = rules?.command;
  const commanders = commandTiles.map(faceOf);
  // A given commander narrows the list once its face is known: drawn by its name alone, it has no colours to read.
  const unread = given !== undefined && givenFace === null;
  const settled = zone !== undefined && !unread && commandZoneSettled(zone, commanders);
  const zoneKey = !settled ? null : JSON.stringify(commanders.map((c) => c.name));
  /** A companion the deck could name: one in its pool, its list or the deck itself (CR 702.139). */
  const companionNear = useMemo(() => known.some(isCompanion), [known]);
  /** Whether `card` goes into the command zone as the companion: a companion, and the zone has no commander still to take (a given one, a settled one, or no format's). */
  function companionInto(card: DraftCard): boolean {
    return isCompanion(card) && (given !== undefined || zone === undefined || settled);
  }
  /** The zone's pile: under a format with one, while the deck could name a companion, and while it holds command cards, so they can be moved out. */
  const drawsZone = zone !== undefined || companionNear || commandTiles.length > 0 || companionTiles.length > 0;
  /** The zone takes a drop: a commander while it has none of its own, or a companion while the deck names none. */
  const takesDrop = (given === undefined && commandTiles.length === 0) || (companionNear && companionTiles.length === 0);
  // `commanders` is read under `zoneKey`, its names: the same names are the same cards.
  const asked = useMemo<PoolFilter>(() => (zoneKey === null ? filter : { ...filter, commandZone: commandZoneFilter(commanders) }), [filter, zoneKey]);
  const onPoolAskRef = useRef(onPoolAsk);
  onPoolAskRef.current = onPoolAsk;
  useEffect(() => {
    if (build) onPoolAskRef.current?.(asked, sort);
  }, [build, asked, sort]);
  // Pick order is the pool's own: a tile is ranked by the first pick of its card.
  const pickRank = useMemo(() => {
    const rank = new Map<string, number>();
    pool.forEach((card, at) => {
      const key = cardKey(cardRequestOf(card));
      if (!rank.has(key)) rank.set(key, at);
    });
    return rank;
  }, [pool]);
  const shownPool = useMemo(() => {
    // "Pointed cards" holds only while the rules list points: its chip goes with them.
    const applied = rules?.points === undefined ? { ...asked, pointed: false } : asked;
    const kept = sideTiles.filter((t) => matchesFilter(t.face, applied, ruleOf));
    const arrived = sort === 'pick' ? [...kept].sort((a, b) => (pickRank.get(a.key) ?? Infinity) - (pickRank.get(b.key) ?? Infinity)) : kept;
    return sortCards(arrived, sort, faceOf);
  }, [sideTiles, asked, sort, pickRank, ruleOf, rules]);
  /** How many of each name the deck holds, counted once a render rather than once a result (a search's `×n`). */
  const copies = useMemo(() => {
    const n = new Map<string, number>();
    for (const e of [...deck.main, ...deck.basics]) n.set(e.card.name, (n.get(e.card.name) ?? 0) + e.count);
    return n;
  }, [deck]);
  /** The bar's counts: the deck's own cards, the basics a counter adds left out. */
  const played = useMemo(() => mainTiles.filter((t) => !t.basic).map(faceOf), [mainTiles]);

  /* ── the deck's piles ── */
  const { piles, lands } = useMemo(() => {
    // A basic drawn from a counter may have no face of its own to say it is a land.
    const groups = groupCards(mainTiles, 'mv', (t) => (t.basic || isBasicLand(t.request) ? { ...t.face, typeLine: 'Basic Land' } : t.face), true);
    return { piles: groups.filter(([id]) => id !== 'L').map(([, tiles]) => tiles), lands: groups.find(([id]) => id === 'L')![1] };
  }, [mainTiles]);

  /* ── the inspector, over this editor's own root (`DeckPeek.tsx`'s pattern) ── */
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = host.current;
    if (el === null) return undefined;
    // Skip when a screen above already mounted one (see `hasOuterInspector`'s
    // own doc) — the pod's sideboard step is the one place that is true.
    if (hasOuterInspector(el)) return undefined;
    return mountInspector(el);
  }, []);

  /*
   * ── the sizes: the pool's grid and the deck's piles share the editor's height ──
   *
   * One card width for both areas, the largest at which the pool (at least a
   * row, so it is somewhere to drop) and the piles (beside the strip, never
   * shorter than it) fit together (`components/cardFit.ts`). The pool takes
   * the height its cards need and the deck the rest, so nothing scrolls, and
   * the split follows where the cards are, not a fixed share. Counted on the
   * whole pool, not the filtered one, so a filter never resizes the page.
   *
   * Where the player has moved the line between them (`SplitDivider`, the
   * draft's own), the pool has their share of the height instead, never less
   * than a row of the smallest card nor so much that the deck loses its strip
   * or a row of its own, and the card width is the largest at which the pool's
   * grid fits its share and the piles the rest, as the draft's pack scales to
   * its row. The share is kept in this browser (`POOL_SHARE_KEY`).
   */
  const [share, setShare] = useState<number | null>(() => keptShare(POOL_SHARE_KEY));
  const landGroups = useMemo(() => groupLands(lands), [lands]);
  const [measureGrid, gridBox] = useBox();
  const [measurePiles, pilesBox, pilesEl] = useBox<HTMLDivElement>();
  const strip = useRef<HTMLElement | null>(null);

  // Stable ref callbacks: a new one each render would detach and rebind the pan's listeners mid-gesture.
  /** `build`: the next page, once the pool's pan is within a screen of its last card. */
  const askMore = useRef((): void => undefined);
  const panZoom = usePanZoom((surface) => {
    if (surface === 'pool') askMore.current();
  });
  askMore.current = (): void => {
    if (results && onMore !== undefined && panZoom.poolNearEnd()) onMore();
  };
  // A page that does not fill the area, or one that came while the pan already sat at its end, asks again.
  useEffect(() => askMore.current(), [pool, gridBox]);
  useEffect(() => panZoom.homePool(), [poolAsk, panZoom.homePool]);
  const setPoolViewport = useCallback(
    (el: HTMLDivElement | null): void => {
      measureGrid(el);
      panZoom.bindPool(el);
    },
    [measureGrid, panZoom.bindPool],
  );
  const setDeckViewport = useCallback(
    (el: HTMLDivElement | null): void => {
      measurePiles(el);
      panZoom.bindDeck(el);
    },
    [measurePiles, panZoom.bindDeck],
  );
  const layout = useMemo(() => {
    if (gridBox.width <= 0 || pilesBox.width <= 0) return null;
    const total = gridBox.height + pilesBox.height;
    // Beside the piles (not under them, as on a phone), the strip's own height is the deck's floor:
    // its full shape's while the deck has room for it, its compact shape's under that.
    const beside = strip.current?.parentElement != null && getComputedStyle(strip.current.parentElement).flexDirection === 'row';
    const strips = beside && strip.current !== null ? stripHeights(strip.current) : { full: 0, compact: 0 };
    const counts = [...(drawsZone ? [Math.max(1, commandTiles.length)] : []), ...piles.map((p) => p.length), landGroups.length];
    // The gaps, a pile's head and the room under its last card, as the stylesheet draws them (at the UI scale).
    const gridEl = pilesEl?.closest('.deck-editor')?.querySelector('[data-testid="side-grid"]');
    const gridGap = cssPx(gridEl, 'column-gap', 6);
    const pileGap = cssPx(pilesEl, 'column-gap', 8);
    const head = pileChrome(pilesEl);
    const gridH = (w: number): number => Math.ceil(Math.max(gridAt(build ? BUILD_GRID_SLOTS : sideTiles.length, w, gridBox.width, gridGap).height, cardHeightOf(w)));
    const deckH = (w: number, stripH: number): number => Math.max(pilesAt(counts, w, pilesBox.width, pileGap).height + head, stripH);
    // A phone's floor: under it the cards are not readable, so the fit never goes below it and the rest pans.
    const floor = cssPx(pilesEl, '--cw-floor', 0);
    const maxW = uiPx(MAX_CARD_W, pilesEl);
    const colsAt = (w: number): number[] => pilesAt(counts, w, pilesBox.width, pileGap).cols;
    // The pool's least: a row of the smallest card; the deck's: its strip at its most compact, or a row of its own.
    const least = cardHeightOf(Math.max(floor, MIN_CARD_W));
    const most = total - Math.max(strips.compact, least + head);
    /** The fit at the player's share of `total` for the pool, or (null) the fit's own split; `compact`: the strip's shape there. */
    const at = (s: number | null): { cardW: number; gridH: number; cols: number[]; compact: boolean } => {
      if (s === null || most <= least) {
        const cardW = Math.max(floor, largestCard((w) => gridH(w) + deckH(w, strips.full) <= total, maxW));
        return { cardW, gridH: gridH(cardW), cols: colsAt(cardW), compact: false };
      }
      const poolH = Math.min(most, Math.max(least, s * total));
      const compact = total - poolH < strips.full;
      const stripH = compact ? strips.compact : strips.full;
      // Everything still fits at 100%, now inside the player's split: the pool's grid in its height, the deck in the rest.
      const cardW = Math.max(floor, largestCard((w) => gridH(w) <= poolH && deckH(w, stripH) <= total - poolH, maxW));
      return { cardW, gridH: poolH, cols: colsAt(cardW), compact };
    };
    return { total, at };
  }, [gridBox, pilesBox, piles, landGroups, sideTiles.length, build, drawsZone, commandTiles.length]);
  const fit = useMemo(() => layout?.at(share) ?? null, [layout, share]);
  /** Where the mana value piles start in the fit's columns: after the command zone's, when there is one. */
  const pileAt = drawsZone ? 1 : 0;
  /** The divider's ask: the pool at `s` of the height (null: the fit's own), and the share it stood at. */
  const placePool = (_el: HTMLElement, s: number | null): number | null => {
    if (layout === null) return s;
    const stood = s === null ? null : layout.at(s).gridH / layout.total;
    setShare(stood);
    return stood;
  };
  const measurePool = (): { row: number; inner: number } | null => (layout === null || fit === null ? null : { row: fit.gridH, inner: layout.total });

  const count = deckSize(playing);
  const complete = count >= minMain;

  /* ── limited: the server's verdict, asked once the deck is at its floor and has stopped moving ── */
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const seat = useMemo(() => (seatOf === undefined ? draftedSeat(draftId, deck) : seatOf(deck)), [seatOf, draftId, deck]);
  useEffect(() => {
    setVerdict(null);
    setCheckError(null);
    if (mode === 'sideboard' || client === undefined || !complete || seat === null) return;
    let live = true;
    const timer = setTimeout(() => {
      client.check(seat).then(
        (v) => {
          if (live) setVerdict(v);
        },
        (err: unknown) => {
          if (live) setCheckError(err instanceof Error ? err.message : String(err));
        },
      );
    }, checkDelayMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [mode, client, checkDelayMs, complete, seat]);

  /* ── silent autosave: only a build that differs from the last one saved ── */
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveIssues, setSaveIssues] = useState<string[]>([]);
  const lastSaved = useRef<string>(dckTextOf(deck));
  useEffect(() => {
    if (onSave === undefined) return;
    const text = dckTextOf(deck);
    if (text === lastSaved.current) {
      setSaveState((s) => (s === 'saving' ? 'saved' : s));
      return;
    }
    let live = true;
    setSaveState('saving');
    const timer = setTimeout(() => {
      onSave(text).then((outcome) => {
        if (!live) return;
        if (outcome.ok) {
          lastSaved.current = text;
          setSaveState('saved');
          setSaveIssues([]);
        } else {
          setSaveState('error');
          setSaveIssues(outcome.issues);
        }
      });
    }, saveDelayMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [deck, onSave, saveDelayMs]);

  const summary = mainSummary(deck, poolIndex);
  const colors = mainDeckColors(deck, poolIndex);
  const curve = Array.from({ length: MV_CAP + 1 }, (_, mv) => piles[mv]!.length);
  const basics: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const e of deck.basics) {
    const c = COLOR_OF_BASIC_LAND[e.card.name];
    if (c !== undefined) basics[c] += e.count;
  }
  // A save that failed, or a check that could not be asked. Never a verdict.
  const fault = saveState === 'error' ? saveIssues.join(', ') : (checkError ?? buildError);
  // The companion's condition, over the deck as it plays (a given commander is in its starting deck), as the gate reads it.
  const companionFaults = companionIssues(playing, (name) => facesByName.get(name), minMain);
  /** The cards that break the companion's condition, marked where they lie. */
  const breaking = new Set(companionFaults.flatMap((issue) => (issue.kind === 'breaks-companion' && issue.cardName !== null ? [issue.cardName] : [])));
  // The room's rules: what they refuse beyond the floor, which is the meter's; and the companion's.
  const ruleIssues = [
    ...(rules === undefined
      ? []
      : [
          ...deckRuleIssues(playing, rules).filter((issue) => issue.kind !== 'under-minimum-size'),
          ...(zone === undefined ? [] : commandIssues(playing, zone, (name) => facesByName.get(name), new Set(rules.bannedAsCommander ?? []))),
        ]),
    ...companionFaults,
  ];
  const points = rulePoints(deck, rules);
  // The server's word, or with none to ask, the rules' own: nothing past the floor refused.
  const judged: 'pending' | 'legal' | 'illegal' =
    verdict !== null ? (verdict.legal ? 'legal' : 'illegal') : seat === null && rules !== undefined ? (ruleIssues.length === 0 ? 'legal' : 'illegal') : 'pending';
  /** A tile's points coin under the rules (none unlisted): over when adding it from the top area would pass the cap. */
  const coinOf = (t: Tile, from: Area): Coin | undefined => {
    const rule = ruleOf(t.face.name);
    if (rule.points === 0) return undefined;
    const cap = rules?.maxPoints;
    const adds = from === 'pool' && (copies.get(t.face.name) ?? 0) < rule.copies;
    return { points: rule.points, over: adds && points !== null && typeof cap === 'number' && points.total + rule.points > cap };
  };
  const flash = (t: Tile, area: Area): boolean => landed !== null && landed.to === area && landed.key === t.key;

  return (
    <div
      className="deck-editor"
      data-testid="deck-editor"
      data-mode={mode}
      data-save={saveState}
      data-fixed={fixed ? 'true' : undefined}
      aria-disabled={fixed ? true : undefined}
      ref={host}
      data-fit={fit === null ? undefined : ''}
      style={fit === null ? undefined : ({ '--cw-raw': `${fit.cardW}px` } as CSSProperties)}
      {...split.handlers}
    >
      <DropArea area="pool" over={split.over} className="deck-editor__pool ct-panel" testid="pool-area">
        <div className="deck-editor__pool-main">
          <div className="deck-editor__bar">
            {build ? (
              <>
                {poolHead}
                {!results && deck.sideboard.length > 0 && (
                  <span className="deck-editor__n" data-testid="side-count">
                    {sideboardSize(deck)}
                  </span>
                )}
              </>
            ) : (
              <>
                <h2 className="deck-editor__title">Your pool</h2>
                <span className="deck-editor__n" data-testid="side-count" title="pool">
                  {sideboardSize(deck)}
                </span>
              </>
            )}
            <div className="deck-editor__chips" role="group" aria-label="type">
              {(
                [
                  ['creature', 'ms-creature', 'creatures'],
                  ['spell', 'ms-instant', 'other spells'],
                  ['land', 'ms-land', 'lands'],
                ] as const
              ).map(([t, icon, label]) => (
                <button
                  key={t}
                  type="button"
                  className="deck-editor__chip"
                  data-testid={`type-${t}`}
                  aria-pressed={filter.type === t}
                  title={label}
                  aria-label={label}
                  onClick={() => setFilter((f) => ({ ...f, type: f.type === t ? null : t }))}
                >
                  <i className={`ms ${icon}`} aria-hidden="true" />
                </button>
              ))}
            </div>
            <div className="deck-editor__chips" role="group" aria-label="mana value">
              {curve.map((_, mv) => (
                <button
                  key={mv}
                  type="button"
                  className="deck-editor__chip deck-editor__chip--num"
                  data-testid={`mv-${mv}`}
                  aria-pressed={filter.mv === mv}
                  onClick={() => setFilter((f) => ({ ...f, mv: f.mv === mv ? null : mv }))}
                >
                  {mvLabel(mv)}
                </button>
              ))}
            </div>
            {rules?.points !== undefined && (
              <button
                type="button"
                className="deck-editor__chip"
                data-testid="pointed-only"
                aria-pressed={filter.pointed}
                title="pointed cards"
                aria-label="pointed cards"
                onClick={() => setFilter((f) => ({ ...f, pointed: !f.pointed }))}
              >
                <span className="deck-editor__coin">P</span>
              </button>
            )}
            <span className="deck-editor__spacer" />
            <CardSortBar sort={sort} onSort={setSort} colors={filter.colors} onColors={(colors) => setFilter((f) => ({ ...f, colors }))} counted={played} />
          </div>
          <div className="deck-editor__grid" data-testid="side-grid" ref={setPoolViewport} style={fit === null ? undefined : { flexBasis: `${fit.gridH}px` }}>
            <div className="deck-editor__surface" style={{ transform: transformOf(panZoom.view.zoom, panZoom.view.pool) }}>
              {shownPool.map((t) => {
                if (!results) return <EditorCard key={`${t.key}#${t.copy}`} tile={t} from="pool" onMove={toMain} flash={flash(t, 'pool') ? landed!.n : 0} coin={coinOf(t, 'pool')} />;
                const played = copies.get(t.face.name) ?? 0;
                return (
                  <div key={t.key} className="deck-editor__result" data-testid="search-result" data-name={t.face.name} data-banned={ruleOf(t.face.name).copies === 0 ? '' : undefined}>
                    <EditorCard tile={t} from="pool" onMove={toMain} flash={0} coin={coinOf(t, 'pool')} />
                    {played > 0 && (
                      <span className="deck-editor__badge" data-testid="result-count">
                        ×{played}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        {ruleLines.length > 0 && (
          <aside className="deck-editor__rules" data-testid="deck-rule-lines" aria-label="Rules">
            <h2 className="deck-editor__title">Rules</h2>
            <ul className="deck-editor__rule-list">
              {ruleLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </aside>
        )}
      </DropArea>

      <SplitDivider storageKey={POOL_SHARE_KEY} testid="pool-divider" label="Cards and deck" className="deck-editor__divider" measure={measurePool} place={placePool} value={layout === null || fit === null ? null : fit.gridH / layout.total} />

      <DropArea area="deck" over={split.over} className="deck-editor__deck ct-panel" testid="deck-area">
        <div className="deck-editor__bar">
          <h2 className="deck-editor__title">Your deck</h2>
          <span className="deck-editor__types">
            <span title="creatures" data-testid="count-creatures">
              <i className="ms ms-creature" aria-hidden="true" /> {summary.creatures}
            </span>
            <span title="other spells" data-testid="count-spells">
              <i className="ms ms-instant" aria-hidden="true" /> {summary.spells}
            </span>
            <span title="lands" data-testid="count-lands">
              <i className="ms ms-land" aria-hidden="true" /> {summary.lands}
            </span>
          </span>
          <ColourBar colors={colors} pips={summary.pips} />
          {points !== null && <DeckPoints points={points} max={rules?.maxPoints} className="deck-editor__points" />}
          <span className="deck-editor__spacer" />
          {ruleIssues.length > 0 && (
            <p className="deck-editor__fault" data-testid="deck-rules">
              {ruleIssues.map((issue) => issue.message).join(', ')}
            </p>
          )}
          {fault !== null && (
            <p className="deck-editor__fault" data-testid="deck-fault">
              {fault}
            </p>
          )}
          <Onward
            count={count}
            min={minMain}
            mode={mode}
            readyState={onwardState}
            verdict={judged}
            onAct={
              mode === 'limited'
                ? onPlay && (() => onPlay(dckTextOf(deck)))
                : mode === 'sideboard'
                  ? () => onReady?.(deck)
                  : undefined
            }
          />
          <ZoomPill zoom={panZoom.view.zoom} onReset={panZoom.reset} onStep={panZoom.step} />
        </div>
        <div className="deck-editor__body">
          <div className="deck-editor__piles" data-testid="main-grid" ref={setDeckViewport}>
            <div className="deck-editor__surface deck-editor__surface--piles" style={{ transform: transformOf(panZoom.view.zoom, panZoom.view.deck) }}>
              {drawsZone && (
                <CardPile
                  testid="command-pile"
                  head={<i className="ms ms-commander" aria-label="command zone" />}
                  items={[...commandTiles, ...companionTiles]}
                  cols={fit?.cols[0] ?? 1}
                  drop={given === undefined || companionNear ? { area: 'command', over: split.over === 'command', ready: split.dragging !== null && split.dragging !== 'command' && takesDrop } : undefined}
                  render={(t) => (
                    <EditorCard
                      key={`${t.key}#${t.copy}${t.companion === true ? '#companion' : ''}`}
                      tile={t}
                      from="command"
                      onMove={(tile) => outOfCommand(tile)}
                      flash={0}
                      fault={breaking.has(t.face.name)}
                      onArt={given === undefined || t.companion === true ? artButton(t) : undefined}
                    />
                  )}
                />
              )}
              {piles.map((pile, mv) => (
                <CardPile
                  key={mv}
                  testid="curve-bucket"
                  mv={mv}
                  head={mvLabel(mv)}
                  items={pile}
                  cols={fit?.cols[mv + pileAt] ?? 1}
                  render={(t) => (
                    <EditorCard key={`${t.key}#${t.copy}`} tile={t} from="deck" onMove={toSide} flash={flash(t, 'deck') ? landed!.n : 0} coin={coinOf(t, 'deck')} fault={breaking.has(t.face.name)} onArt={artButton(t)} />
                  )}
                />
              ))}
              <CardPile
                testid="land-pile"
                head={<i className="ms ms-land" aria-label="lands" />}
                items={landGroups}
                n={lands.length}
                cols={fit?.cols[piles.length + pileAt] ?? 1}
                render={({ tile, n }) => (
                  <div key={`${tile.key}#${tile.basic ? 'b' : 'm'}`} className="deck-editor__landcard">
                    <EditorCard tile={tile} from="deck" onMove={toSide} flash={flash(tile, 'deck') ? landed!.n : 0} coin={coinOf(tile, 'deck')} fault={breaking.has(tile.face.name)} onArt={artButton(tile)} />
                    {n > 1 && (
                      <span className="deck-editor__badge" data-testid="land-count">
                        ×{n}
                      </span>
                    )}
                  </div>
                )}
              />
            </div>
          </div>
          <aside className="deck-editor__strip" ref={strip} data-testid="deck-strip" data-compact={fit?.compact === true ? '' : undefined}>
            <Curve curve={curve} />
            {allowBasics && (
              <div className="deck-editor__basics" data-testid="basics">
                {DECK_COLORS.map((c) => {
                  const name = BASIC_LAND_OF[c];
                  return (
                    <div key={c} className="deck-editor__basic" data-testid={`basic-${name}`}>
                      <button type="button" className="deck-editor__step" aria-label={`one fewer ${name}`} data-testid={`basic-${name}-less`} disabled={basics[c] === 0} onClick={() => setBasic(c, basics[c] - 1)}>
                        −
                      </button>
                      <span className="deck-editor__basic-n" data-zero={basics[c] === 0 ? '' : undefined}>
                        <ManaPip token={c} />
                        <span data-testid={`basic-${name}-count`}>{basics[c]}</span>
                      </span>
                      <button type="button" className="deck-editor__step" aria-label={`one more ${name}`} data-testid={`basic-${name}-more`} onClick={() => setBasic(c, basics[c] + 1)}>
                        +
                      </button>
                    </div>
                  );
                })}
                <button type="button" className="deck-editor__auto" data-testid="basics-auto" title="suggest basic lands" aria-label="Auto" onClick={autoBasics}>
                  <i className="ms ms-land" aria-hidden="true" /> <span className="deck-editor__auto-label">Auto</span>
                </button>
                {mode === 'limited' && (
                  <button type="button" className="deck-editor__auto" data-testid="deck-auto-build" title="build the whole deck" aria-label="Auto build" onClick={autoBuild}>
                    <i className="ms ms-multicolor" aria-hidden="true" /> <span className="deck-editor__auto-label">Auto build</span>
                  </button>
                )}
              </div>
            )}
          </aside>
        </div>
      </DropArea>

      {artOf !== null && (
        <DeckArtPicker
          name={artOf}
          chosen={chosenPrinting(deck, artOf)}
          defaultId={deckCardArtId(artOf)}
          client={art}
          onChoose={(printing) => setDeck((d) => choosePrinting(d, artOf, printing))}
          onClose={() => setArtOf(null)}
        />
      )}
      <TopLayer />
    </div>
  );
}

/**
 * The strip's content height in its full shape and in its compact one (`data-compact`): its content's,
 * not its box's, which is stretched to the piles'. Read by setting the shape and putting it back, so
 * the fit can choose the shape for a split before either is drawn.
 */
function stripHeights(el: HTMLElement): { full: number; compact: number } {
  const was = el.hasAttribute('data-compact');
  const content = (): number => {
    const last = el.lastElementChild;
    return last === null ? 0 : last.getBoundingClientRect().bottom - el.getBoundingClientRect().top;
  };
  el.removeAttribute('data-compact');
  const full = content();
  el.setAttribute('data-compact', '');
  const compact = content();
  if (!was) el.removeAttribute('data-compact');
  return { full, compact };
}

/** The zoom, as the board's own pill draws it: the percentage is the reset, beside a − and a +. */
function ZoomPill({ zoom, onReset, onStep }: { zoom: number; onReset: () => void; onStep: (factor: number) => void }) {
  return (
    <div className="deck-editor__zoom">
      <button type="button" className="deck-editor__zoom-n" data-testid="deck-zoom-pill" disabled={zoom <= ZOOM_MIN} onClick={onReset}>
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" className="deck-editor__zoom-step" data-testid="deck-zoom-out" aria-label="Zoom out" disabled={zoom <= ZOOM_MIN} onClick={() => onStep(1 / ZOOM_STEP)}>
        −
      </button>
      <button type="button" className="deck-editor__zoom-step" data-testid="deck-zoom-in" aria-label="Zoom in" disabled={zoom >= ZOOM_MAX} onClick={() => onStep(ZOOM_STEP)}>
        +
      </button>
    </div>
  );
}

/** One tile per land in the lands pile, with how many copies it stands for. */
function groupLands(lands: readonly Tile[]): Array<{ tile: Tile; n: number }> {
  const groups = new Map<string, { tile: Tile; n: number }>();
  for (const t of lands) {
    const id = `${t.key}#${t.basic ? 'b' : 'm'}`;
    const g = groups.get(id);
    if (g === undefined) groups.set(id, { tile: t, n: 1 });
    else g.n += 1;
  }
  return [...groups.values()];
}

/** A card's points under the rules, and whether adding it would pass their cap. */
interface Coin {
  points: number;
  over: boolean;
}

/** A tile in either area: click moves it, and it drags to the other area. A listed card carries its points coin. */
function EditorCard({
  tile,
  from,
  onMove,
  flash,
  coin,
  fault = false,
  onArt,
}: {
  tile: Tile;
  from: Area;
  onMove: (t: Tile) => void;
  flash: number;
  coin?: Coin | undefined;
  /** The card breaks the deck's companion's condition. */
  fault?: boolean;
  /** A built deck's card: opens its art picker. */
  onArt?: (() => void) | undefined;
}) {
  const card = useRef<HTMLDivElement>(null);
  // Each move of the same card lands it from the start; the mark stays until another card moves.
  useLayoutEffect(() => {
    if (flash > 0 && card.current !== null) restartMark(card.current, 'data-flash', { ms: 0, after: () => undefined });
  }, [flash]);
  return (
    <DraggableCard
      ref={card}
      className="deck-editor__card"
      data-flash={flash > 0 ? '' : undefined}
      data-name={tile.face.name}
      data-companion={tile.companion === true ? '' : undefined}
      data-fault={fault ? '' : undefined}
      from={from}
      dragKey={tile.key}
    >
      <CardTile card={tile.face} onPick={() => onMove(tile)} />
      {coin !== undefined && (
        <span className="deck-editor__coin" data-testid="card-points" data-over={coin.over ? '' : undefined} title="points">
          {coin.points}
        </span>
      )}
      {onArt !== undefined && (
        <button type="button" className="deck-editor__art" data-testid="card-art" aria-label={`Art of ${tile.face.name}`} draggable={false} onPointerDown={(e) => e.stopPropagation()} onClick={onArt}>
          <Icon name="image" size={uiLength('0.75rem')} />
        </button>
      )}
    </DraggableCard>
  );
}

/** The deck's colours: a bar in proportion to its coloured symbols, and each colour's pip with its count. */
function ColourBar({ colors, pips }: { colors: readonly string[]; pips: Record<ManaColor, number> }) {
  const total = DECK_COLORS.reduce((n, c) => n + pips[c], 0);
  return (
    <span className="deck-editor__colours" data-testid="deck-colors" data-colors={colors.join('')}>
      <span className="deck-editor__colourbar" aria-hidden="true">
        {total > 0 &&
          DECK_COLORS.filter((c) => pips[c] > 0).map((c) => <span key={c} className="deck-editor__colourseg" data-c={c} style={{ flexGrow: pips[c] }} />)}
      </span>
      <span className="deck-editor__colourpips">
        {colors.map((c) => (
          <span key={c} className="deck-editor__colourpip" data-color={c}>
            <ManaPip token={c} />
            {pips[c as ManaColor] > 0 && <span>{pips[c as ManaColor]}</span>}
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * The main deck's count at each mana value, one bar each, every bar its count's share of the same
 * track (never less than a 4 fills, so a thin deck does not draw every bar full). The count rides on
 * its bar's top.
 */
function Curve({ curve }: { curve: readonly number[] }) {
  const max = Math.max(4, ...curve);
  return (
    <div className="deck-editor__curve" data-testid="curve" aria-label={`curve ${curve.join(' ')}`}>
      {curve.map((n, mv) => {
        const share = `${(n / max) * 100}%`;
        return (
          <span key={mv} className="deck-editor__curvecol" title={`${n} at ${mvLabel(mv)}`}>
            <span className="deck-editor__curvetrack">
              <span className="deck-editor__curvebar" data-testid="curve-bar" style={{ height: share }} />
              <span className="deck-editor__curven" style={{ bottom: share }}>
                {n > 0 ? n : ''}
              </span>
            </span>
            <span className="deck-editor__curvemv">{mvLabel(mv)}</span>
          </span>
        );
      })}
    </div>
  );
}

/**
 * `n/min` while the deck is short; the way onward once it is not. The count is
 * `main-count` in both shapes, so a reader never has to know which is showing.
 */
function Onward({
  count,
  min,
  mode,
  readyState,
  verdict,
  onAct,
}: {
  count: number;
  min: number;
  mode: DeckEditorMode;
  readyState: ReadyState;
  /** `limited`: what the server has said of the build. Play is enabled by `legal` alone. */
  verdict: 'pending' | 'legal' | 'illegal';
  /** Absent: nothing to go on to — the Decks page's editor, outside any game. The count stays. */
  onAct?: () => void;
}) {
  if (count < min || onAct === undefined) {
    const complete = count >= min;
    return (
      <span
        className="deck-editor__meter"
        role="meter"
        aria-valuenow={count}
        aria-valuemin={0}
        aria-valuemax={min}
        data-testid="deck-meter"
        data-verdict={mode === 'build' && complete && verdict !== 'pending' ? verdict : undefined}
      >
        <span className="deck-editor__meter-fill" style={{ width: `${Math.min(1, count / min) * 100}%` }} />
        <span className="deck-editor__meter-text" data-complete={complete ? 'true' : 'false'}>
          <strong data-testid="main-count">{count}</strong>
          {!complete && `/${min}`}
        </span>
      </span>
    );
  }
  const limited = mode === 'limited';
  return (
    <button
      type="button"
      className="deck-editor__go"
      data-testid={limited ? 'play-deck' : 'sideboard-ready'}
      data-complete="true"
      data-verdict={limited ? verdict : undefined}
      aria-pressed={limited ? undefined : readyState === 'ready'}
      disabled={limited ? verdict !== 'legal' : readyState !== 'idle'}
      onClick={onAct}
    >
      <span className="deck-editor__go-n" data-testid="main-count">
        {count}
      </span>
      <span>{limited ? 'Play' : readyState === 'ready' ? 'Ready ✓' : 'Ready'}</span>
    </button>
  );
}

/*
 * The deck chooser and the deck rows it draws: what a library or drafted deck looks like as a tile
 * (`DeckOption`, `DeckArt`), the era's set symbols above the grid (`PoolSets`), and the grid itself
 * (`DeckChooser`). The room screen (`magic-room-ui.tsx`), Free play, the Library and the Gauntlet
 * all draw decks with these.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEventHandler,
  type PointerEventHandler,
  type ReactNode,
} from 'react';

import { deckColorsByName, mainDeckSize, moveToMain, type Deck, type DeckColor } from '@hadoku/deck';
import { LIBRARY_CARD_COSTS, LIBRARY_DECK_STYLES, type DeckStyle } from '@hadoku/deck/library';

import { mainDeckColors } from '../components/DeckFacts.tsx';
import { cardIndex, withSuggestedBasics } from '../deck/build.ts';
import { artCredit, useAnyArtist } from '../draft/artists.ts';
import { artReady, cardImageUrl } from '../draft/cardImage.ts';
import { deckFromPool, draftBuild, savedBuild } from '../draft/deckFromPool.ts';
import type { DraftCard } from '../draft/types.ts';
import { byWinRate, type DeckRecords } from '../stats/deckOrder.ts';
import { assignDeckArt, libraryDeckArt, rankDeckArt, traitsOfDraftCard, withCover, type DeckArtChoice } from './deckArt.ts';
import { DeckPeek, usePeekHover, useTouchPeek, type PeekLine, type PeekList } from './DeckPeek.tsx';
import { FADE_MS, useDeckSwap } from './deckSwap.ts';
import { DeckTile } from './DeckTile.tsx';
import { libraryPeekList, namedPeekLine, ruledLines } from './libraryPeek.ts';
import type { TableDeck, TableFormat } from './tables.ts';
import './deckChooser.css';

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

/** A library deck as its tile and its peek draw it: the wire sends its lines by name, and whoever looks would play it by their own art rules. */
export function libraryDeckPeek(d: TableDeck): PeekedDeck {
  return {
    label: d.name,
    name: d.archetype,
    pilot: d.pilot,
    list: libraryPeekList(ruledLines(d.main), ruledLines(d.sideboard)),
    deckStyle: LIBRARY_DECK_STYLES[d.id],
    colors: deckColorsByName(
      d.main.map((line) => line.name),
      LIBRARY_CARD_COSTS,
    ),
  };
}

/** A "My decks" option's value: the pod it was drafted in, never a library id. */
export const MY_DECK = 'mine:';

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

/* ── the era's sets, grouped by block ─────────────── */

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
interface SetBlockGroup {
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

export function PoolSets({ format }: { format: TableFormat | null }) {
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

/* ── the deck chooser, which is not a dropdown ─────── */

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
 * whole on its first frame (fading in, `deckChooser.css`) and never draws in half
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
 * from the pool it was drafted from — Free play's "My decks" and the Decks
 * page draw drafted decks with this one fold.
 *
 * The cover, in order: the deck's best card, its next card when a deck above
 * shows that one (`assignDeckArt`), then `coverArtId` — the cover of the cube or
 * set it was drafted from (`MyDeck.coverArtId`) — and the empty band only when
 * there is none of those.
 *
 * `built`: a deck its player built, with no pool. Its cards are looked up by name, by their
 * player's art rules wherever the deck chose no printing; a drafted deck's art is the draft's.
 */
export function draftedDeckOption(value: string, label: string, deck: Deck, pool: readonly DraftCard[], coverArtId?: string, built = false): DeckOption {
  // A drafted card carries its own id and its own mana value, so the art rule
  // needs no lookup table here — the pool IS the table.
  const byName = new Map(pool.map((card) => [card.name, card]));
  // A drafted card is its own face; a basic is not in the pool and is looked up by name.
  const draftedLine = (entry: { card: { name: string; set: string | null }; count: number }): PeekLine => {
    const card = byName.get(entry.card.name);
    return card === undefined
      ? namedPeekLine({ name: entry.card.name, count: entry.count, set: entry.card.set ?? undefined, mine: built && !(deck.chosenPrintings === true && entry.card.set !== null) })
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
export function libraryOptions(decks: readonly TableDeck[], records: DeckRecords): DeckOption[] {
  return byWinRate(
    decks.map((d) => {
      const peek = libraryDeckPeek(d);
      return { value: d.id, ...peek, art: libraryDeckArt(peek.list) };
    }),
    records,
  );
}

/** A list as one grid shows it: each deck's art chosen over the whole list, so no two tiles repeat a card (the operator, 2026-10-11). */
export function withDeckArt(shown: readonly DeckOption[]): DeckOption[] {
  const artIds = assignDeckArt(shown.map((o) => o.art ?? []));
  return shown.map((o, i) => ({ ...o, artId: artIds[i] }));
}

/** How long a grid stands before the lists beside it warm: its own faces go first. */
export const NEIGHBOUR_WARM_DELAY_MS = 600;

/** Tiles past this many arrive with the last of the stagger (`--deckpick-i` in `deckChooser.css`): a long list is not a long wait. */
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
      style={{ '--swap-out-ms': `${FADE_MS}ms` } as CSSProperties}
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

/** `count` deck tiles' outlines, each the size a tile is. */
export function SkeletonTiles({ count }: { count: number }) {
  return Array.from({ length: count }, (_, i) => <span key={i} className="skeleton skeleton--tile" />);
}

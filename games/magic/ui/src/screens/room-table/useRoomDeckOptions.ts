/*
 * The room's deck card: which decks the room's pool offers, and the player's own in Free play.
 *
 * The pool narrows the library to the decks legal in it, one `GET /api/tables/legal/:format` per pool
 * (`legalDecksIn`), remembered once answered, so moving back to a pool already asked about costs
 * nothing. Each option says what colour its deck is and wears its art (`deckChooser.tsx`); the art
 * of the list on show is warmed at once, and the lists one press away at low priority. A pick turns
 * into the deck reference the table write sends (`chosenRef`): `Random` resolves to one of the decks
 * on offer, a "My decks" value to its `.dck` text, anything else to a library id.
 *
 * Which decks a room seats is `seatedDecks` (`@hadoku/shared`), the answer the server's gate reads too
 * (`routes.ts`'s `seatRulesOf`). Decks with a command zone are the player's own: no library deck has a
 * commander, and the server checks one against every card under the room's rules rather than the era's,
 * so the pool does not narrow them. Decks without one are the pool's answer, and in Free play the
 * player's own as well. A Commander room that seats plain decks too (`plainDecks`) offers both. One whose table gives
 * every deck its commander (`deck.commander`) offers every deck of the player's own, each checked with that card as its commander.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { commandSize, CONSTRUCTED_LIMITS, LIMITED_MIN_MAIN_DECK_SIZE, mainDeckSize, type Deck } from '@hadoku/deck';
import type { SeatedDecks } from '@hadoku/shared';
import { messageOf, useLoad } from '@hadoku/game-ui/load.ts';

import type { MyDeck, MyDecksClient } from '../../deck/myDecks.ts';
import { listBuiltDecks, type BuiltDeck } from '../../deck/builtDecks.ts';
import { artReady, cardImageUrl, prefetchCardImages } from '../../draft/cardImage.ts';
import { dckTextOf, savedBuild } from '../../draft/deckFromPool.ts';
import type { DeckRecords } from '../../stats/deckOrder.ts';
import { draftedDeckOption, libraryOptions, MY_DECK, NEIGHBOUR_WARM_DELAY_MS, openDraftedDeck, withDeckArt, type DeckOption } from '../deckChooser.tsx';
import { NO_DECK_FILTER, deckPasses, type DeckFilter } from '../deckFilter.ts';
import { poolNeighbours } from '../deckNeighbours.ts';
import { firstFaces } from '../deckSwap.ts';
import { useNamedArt } from '../libraryPeek.ts';
import { RANDOM_DECK, isEra, legalDecksIn, pickRandom, type DeckRef, type LegalSweep, type TableDeck, type TableFormat, type TablesClient } from '../tables.ts';

/** The table's catalogue: every pool, and every library deck. */
export type Loaded = { formats: TableFormat[]; decks: TableDeck[] };

/** The picker's records before the stats have answered, or when they cannot: the library's own order. */
const NO_RECORDS: DeckRecords = new Map();

export interface RoomDeckOptionsInput {
  client: TablesClient;
  /** The sweep the room list read before navigating here, if it did. */
  warmSweep: LegalSweep | undefined;
  /** Whether the deck card is on the screen at all: nothing here asks for anything otherwise. */
  picking: boolean;
  freePlay: boolean;
  /** Which decks the room's tables seat (`seatedDecks`): with a command zone, and without one. */
  seats: SeatedDecks;
  loaded: Loaded | null;
  poolId: string;
  readDeckRecords: () => Promise<DeckRecords>;
  myDecksStore: MyDecksClient;
  rand: () => number;
  /** The table's chosen deck, which the pool moving may un-choose. */
  deckId: string;
  setDeckId: (id: string) => void;
  setActionError: (message: string | null) => void;
}

export function useRoomDeckOptions({
  client,
  warmSweep,
  picking,
  freePlay,
  seats,
  loaded,
  poolId,
  readDeckRecords,
  myDecksStore,
  rand,
  deckId,
  setDeckId,
  setActionError,
}: RoomDeckOptionsInput) {
  /** The pool's answer to "which decks are legal here", and one per pool kept. */
  const [legal, setLegal] = useState<LegalSweep | null>(warmSweep ?? null);
  const sweeps = useRef(new Map<string, LegalSweep>(warmSweep === undefined ? [] : [[warmSweep.formatId, warmSweep]]));
  // Which decks the ROOM's pool offers: one sweep per pool, remembered (`legalDecksIn`). Gated on the
  // card being drawn (`picking`), so a streamed room, a locked room and a spectator ask nothing. The
  // leader moving the pool re-runs it, which is what narrows the dropdown for everybody in the room.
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
  const deckRecords =
    useLoad(
      () =>
        readDeckRecords().catch((err: unknown) => {
          console.warn('[cardtable] deck win rates are unavailable; the picker keeps the library order', err);
          return NO_RECORDS;
        }),
      [readDeckRecords],
    ).value ?? NO_RECORDS;

  /** The decks on offer, or null while the pool's answer is still in flight. */
  const offered = useMemo(
    () =>
      legal !== null && legal.formatId === poolId && loaded !== null
        ? loaded.decks.filter((d) => legal.ids.has(d.id))
        : null,
    [legal, poolId, loaded],
  );

  /**
   * "My decks": every draft you finished whose build is a deck, and every deck you built from nothing
   * that reaches the constructed floor (`deck/builtDecks.ts`). Asked for when the room plays Free play,
   * or it seats command zone decks, and the deck card is drawn; null until both answer. A deck that holds
   * a command zone where the room seats one, at whatever size (the room's rules judge it, an Oathbreaker's
   * 58 included); one without, in Free play where the room seats those, at its floor. A built deck is drawn by its card names alone (no pool to take faces from), and sent as
   * its `.dck` like a drafted one.
   */
  const [myDecks, setMyDecks] = useState<{ drafted: MyDeck[]; built: BuiltDeck[] } | null>(null);
  const ownDecks = freePlay || seats.command;
  useEffect(() => {
    if (!picking || !ownDecks) return;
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
        setActionError(messageOf(err));
      });
    return () => {
      live = false;
    };
  }, [picking, ownDecks, myDecksStore]);
  // A card known by its name draws its art once the server has said what it is: the options again then.
  const namedArt = useNamedArt();
  const myDeckOptions = useMemo(() => {
    if (myDecks === null) return null;
    /** Whether a deck is offered: one with a command zone where the room seats those (any, where the table gives the commander), one without in Free play where it seats those, at its floor. */
    const offers = (deck: Deck, floor: number): boolean => (commandSize(deck) > 0 || seats.given === true ? seats.command : seats.plain && freePlay && mainDeckSize(deck) >= floor);
    return [
      ...myDecks.drafted.flatMap((d) => {
        if (d.deck === null) return [];
        const deck = openDraftedDeck(d.deck, d.id, d.pool);
        return offers(deck, LIMITED_MIN_MAIN_DECK_SIZE) ? [{ option: draftedDeckOption(`${MY_DECK}${d.id}`, d.name, deck, d.pool), dck: dckTextOf(deck) }] : [];
      }),
      ...myDecks.built.flatMap((b) => {
        const deck = savedBuild(b.dck, true);
        return deck !== null && offers(deck, CONSTRUCTED_LIMITS.minMainDeckSize) ? [{ option: draftedDeckOption(`${MY_DECK}${b.id}`, b.name, deck, [], undefined, true), dck: b.dck }] : [];
      }),
    ];
  }, [myDecks, namedArt, seats.command, seats.plain, seats.given, freePlay]);

  /**
   * What the deck dropdown offers, or null while an answer is in flight: an era's legal library
   * decks, and in Free play the whole library plus My decks, all drawn by one chooser. Null keeps the
   * chooser disabled, so it never offers a deck the pool does not have.
   */
  const deckOptions = useMemo<DeckOption[] | null>(() => {
    // The pool answers for decks without a command zone; a room that seats none of those does not wait on it.
    if (seats.plain && offered === null) return null;
    // The player's own decks join once they have answered: never a list that then grows under the search.
    if (ownDecks && myDeckOptions === null) return null;
    const mine = ownDecks ? (myDeckOptions ?? []).map((m) => m.option) : [];
    return [...(seats.plain && offered !== null ? libraryOptions(offered, deckRecords) : []), ...mine];
  }, [offered, deckRecords, ownDecks, seats.plain, myDeckOptions, namedArt]);

  /** A library deck's era, by the era id the server gives each deck: Free play's search reads its family and year. */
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
  // The art is assigned here, on the list as shown, so a card one tile uses is not repeated further down.
  const shownOptions = useMemo(() => (deckOptions === null ? null : withDeckArt(deckOptions)), [deckOptions]);

  /**
   * The filter row's narrowing of the library on show (`deckFilter.ts`). It is
   * this screen's own view and moves nothing in the room: a chosen deck the
   * filter hides stays chosen. Kept across an era change, so a search follows
   * the reader from one year to the next.
   */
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

  // The moment an era's options are known, ask the browser to warm every one of their art URLs at
  // once, so no tile of a static list loads slower than the rest. One request per DISTINCT URL,
  // not per option (`deckOptions.map` can repeat an id — two decks named
  // after the same card — and `prefetchedArt` also catches a URL this room
  // already warmed under an earlier era), so the picker's own `<img>`s below
  // coalesce onto the warm rather than firing a second fetch. A failed warm
  // is silent and changes nothing: `DeckArt`'s `onError` still draws the
  // placeholder band the same as a cold 404 would.
  useEffect(() => {
    // Free play's grid is the whole library, drawn a page at a time (`FreePlayPicker.tsx`): its tiles load their own.
    if (shownOptions === null || freePlay) return;
    const urls = shownOptions.flatMap((o) => {
      if (o.artId === undefined) return [];
      const url = cardImageUrl(o.artId);
      return url === null ? [] : [url];
    });
    prefetchCardImages(urls, prefetchedArt.current);
  }, [shownOptions, freePlay]);

  // While the grid is idle, the lists one press away decode their first screen of art at low
  // priority (`deckNeighbours.ts`), built exactly as the grid would build them, so switching to one
  // crossfades at once instead of holding the old grid while its art loads. A pool's own deck list
  // is the server's sweep, asked for and remembered as a switch would.
  useEffect(() => {
    if (!picking || loaded === null || shownOptions === null || freePlay) return;
    let live = true;
    const warm = (options: readonly DeckOption[]): void => {
      if (live) for (const url of firstFaces(withDeckArt(options))) artReady(url, () => undefined, 'low');
    };
    const timer = setTimeout(() => {
      for (const near of poolNeighbours(loaded.formats, poolId)) {
        void latestSweepOf.current(near, loaded.decks).then((s) => warm(libraryOptions(loaded.decks.filter((d) => s.ids.has(d.id)), deckRecords)));
      }
    }, NEIGHBOUR_WARM_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [picking, loaded, shownOptions, freePlay, poolId, deckRecords]);

  // A deck the new pool does not offer is no longer chosen. The `PUT` under the
  // new rules has already gone (the screen's re-send), so its verdict is on the
  // screen saying which card is the problem; what this does is stop Ready
  // coming back to life over a deck the list no longer contains.
  useEffect(() => {
    if (deckOptions === null || deckId === '') return;
    if (!deckOptions.some((o) => o.value === deckId)) setDeckId('');
  }, [deckOptions, deckId]);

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
   * The option a pick chose, and its deck. `Random` is one of the decks ON OFFER — the room's
   * pool has already narrowed them, so it cannot roll an illegal deck — and it
   * resolves to that deck's id rather than staying a mystery: what you got is
   * what the dropdown then reads. Null when there is nothing to load.
   */
  const chosenRef = (value: string): { chosen: string; ref: DeckRef } | null => {
    const chosen = value === RANDOM_DECK ? pickRandom(visibleOptions ?? [], rand)?.value : value;
    if (chosen === undefined || chosen === '') return null;
    const ref = deckRefOf(chosen);
    return ref === null ? null : { chosen, ref };
  };

  return { deckOptions, shownOptions, visibleOptions, eraOfDeck, deckFilter, setDeckFilter, myDeckOptions, deckRefOf, chosenRef };
}

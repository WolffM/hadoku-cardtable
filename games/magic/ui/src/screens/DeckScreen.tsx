/*
 * `#/deck/<podId>` — build a deck out of the pool you drafted, and play it.
 *
 * ## Where the pool and the build come from
 *
 * `GET /api/drafts/:podId/mine` (C's contract, `docs/planning/wave70-2026-10-17.md`):
 * the caller's own drafted pool and their last saved `.dck`, resolved by the
 * same participant id the gate's draft arm uses — and it answers whether or
 * not the caller still holds a seat in the pod, through the 120 s hold and
 * past a server restart. That is new this wave, and it is what replaces the
 * live pod socket this screen used to open: a socket answers only while it is
 * connected, and the whole point of this route surviving a visit to the room
 * list and back is that it must not need one. `404` is the one refusal the
 * contract defines — the caller drafted no seat in this pod — and this screen
 * reads it as "you have no seat", the same sentence a spectator used to get
 * from the socket.
 *
 * Every move is saved back with `PUT …/deck`, debounced by `DeckEditor` itself
 * (`deck/deckStore.ts`'s `save`), so the build a reload finds is the build you
 * left, and so is the build the room screen's own picker offers
 * (`ConstructedScreen.tsx`'s `DRAFTED_DECK`) — both read the one `.dck` text C
 * stores.
 *
 * ## What is not here
 *
 * The piles, the basics and the way onward are `deck/DeckEditor.tsx`; the
 * pool→deck model is `deck/build.ts`. This file only decides whether there is
 * a pool to build from, and says so when there is not. It is a fitted screen
 * (`shell--fit`): the editor takes the whole window under the header and
 * scrolls inside itself, never the page.
 *
 * ## Play
 *
 * Play saves the build as it stands, says this drafter is done building
 * (`pod/client.ts`'s `playPod`, which seats the deck at their round's table)
 * and goes to the room. Round 1 was dealt when the draft ended, so the match is
 * waiting there. Draft, build, Play, the game: no room to make and nothing to
 * choose (the operator, 2026-10-18). A refusal stays on the build and says why.
 *
 * ## The pod
 *
 * A finished draft lands here with no screen in between (`PodScreen.tsx`), so
 * who has pressed Play is drawn here too, as one strip over the editor
 * (`pod/PodBuilding.tsx`), for as long as the pod is building or playing. Its
 * row is held from the first frame, before the pod's first read and while the
 * last seats still pick, so nothing under it moves when the pills arrive. Once
 * the pod is over this hands the drafter back to the room.
 *
 * ## A deck built from nothing
 *
 * `#/decks/new` and `#/decks/built:<uuid>` open the same editor on no pool
 * (`BuiltDeckScreen`, below): a format (the eras a room offers, "Any
 * card", or Canadian Highlander, whose rules the editor holds the deck to), the
 * format's cards as the editor's top area (`GET /api/cards/search` with a sort:
 * every card of the format's sets, narrowed by the search box and the editor's
 * own chips, in its sort, a page at a time as its pan nears the end; "pointed
 * cards" is the rules' own list, by name), a Sideboard toggle that puts the
 * deck's sideboard there instead, then a name, Save and Delete (`deck/builtDecks.ts`, over
 * `/api/me/built`). Once saved, every move saves itself like a drafted build
 * does. The first save gives the deck its id, and the address moves to it; the
 * screen that remounts there opens on the very state the first one left
 * (`handoff`), not on a reload.
 *
 * The Library's New deck opens `#/decks/new` at once. Import at its top takes a pasted list
 * (`deck/PasteDeck.tsx`) into the same screen, in place of what was there: its name, its main deck
 * and sideboard, and the faces its cards were found with, ready to save. A saved deck has no
 * Import: its every move saves itself, and nobody asked to paste over one.
 *
 * `store`, `client` and `podSource` exist for tests. `App.tsx` passes none of
 * them, so production gets the real API.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { CONSTRUCTED_LIMITS, type Deck } from '@hadoku/deck';
import { DECK_NAME_MAX, FREE_PICK } from '@hadoku/shared';

import { DeckEditor, type PoolFilter } from '../deck/DeckEditor.tsx';
import type { ArtClient } from '../deck/artRules.ts';
import type { SortKey } from '../deck/cardOrder.ts';
import { PasteDeck, type PastedOpen } from '../deck/PasteDeck.tsx';
import { handoff, NEW_DECK, NEW_DECK_NAME } from '../deck/newDeck.ts';
import { builtRules, builtSeat, CASUAL_BUILDS, COMMANDER_BUILD, emptyBuild, withChosenPrintings } from '../deck/build.ts';
import {
  BROWSE_PAGE,
  builtDecksClient,
  cardBrowse,
  cardLookup,
  facesForNames,
  isBuiltDeckId,
  type BuiltDeck,
  type BuiltDecksClient,
  type CardBrowse,
  type CardLookup,
} from '../deck/builtDecks.ts';
import { dckTextOf, draftBuild, savedBuild } from '../draft/deckFromPool.ts';
import type { DraftCard } from '../draft/types.ts';
import { FORMAT_TABS, erasOf, isEra, type TableFormat } from './tables.ts';
import { eraStops, FormatTabs, type FormatTab } from './constructed-mode/FormatTabs.tsx';
import { YearSlider } from '../components/YearSlider.tsx';
import { deckStoreClient, type DeckStoreClient, type Mine } from '../deck/deckStore.ts';
import { BackLink } from './BackLink.tsx';
import { navigate } from '@hadoku/game-ui/screens/route.ts';
import { DeckManage } from './DeckManage.tsx';
import { myDecksClient, type MyDeck, type MyDecksClient } from '../deck/myDecks.ts';
import { livePodSource, playPod, usePodContext, type PodSource } from './pod/client.ts';
import { PodBuilding } from './pod/PodBuilding.tsx';
import { tablesClient, type TablesClient } from './tables.ts';
import { useChromeShell } from '@hadoku/ui-shell/chrome/shell';
import { messageOf, useLoad } from '@hadoku/game-ui/load.ts';
import '@hadoku/game-ui/components/Button.css';

export interface DeckScreenProps {
  draftId: string;
  /** Tests pass a stub store over a stub fetch. Production leaves it undefined and gets the real API. */
  store?: DeckStoreClient;
  /** Tests pass a client over a stub fetch. Production passes nothing. */
  client?: TablesClient;
  /** Passed through to the editor; tests set 0. */
  checkDelayMs?: number;
  saveDelayMs?: number;
  /** Tests pass a stub. Production leaves it undefined and reads the room over the feed. */
  podSource?: PodSource;
  /**
   * Opened from the Decks page (`#/decks/<podId>`), outside any game: the
   * same build, saved the same way, with no Play, no pod status and no
   * hand-off to the room once its rounds start.
   */
  standalone?: boolean;
  /** The Decks page's client, for the standalone head's name, rename and delete. Tests pass a stub. */
  decks?: MyDecksClient;
  /** A built deck's store. Tests pass a client over a stub fetch. */
  built?: BuiltDecksClient;
  /** A built deck's card list, a page at a time. Tests pass a stub. */
  browse?: CardBrowse;
  /** A built deck's lookup by name, for a saved deck's faces. Tests pass a stub. */
  lookup?: CardLookup;
  /** A built deck's art picker: the player's art rules and a card's printings. Tests pass a stub. */
  art?: ArtClient;
}

/** The deck screen: a built deck's (`new` or `built:<uuid>`), or a drafted pool's. */
export function DeckScreen(props: DeckScreenProps) {
  return props.draftId === NEW_DECK || isBuiltDeckId(props.draftId) ? <BuiltDeckScreen {...props} /> : <PodDeckScreen {...props} />;
}

type Loaded = { kind: 'no-seat' } | { kind: 'ready'; mine: Mine };

function PodDeckScreen({
  draftId,
  store: givenStore,
  client: givenClient,
  checkDelayMs,
  saveDelayMs,
  podSource = livePodSource,
  standalone = false,
  decks: givenDecks,
  built: givenBuilt,
}: DeckScreenProps) {
  const shellRef = useChromeShell('fit');
  const store = useMemo(() => givenStore ?? deckStoreClient(), [givenStore]);
  const built = useMemo(() => givenBuilt ?? builtDecksClient(), [givenBuilt]);
  const client = useMemo(() => givenClient ?? tablesClient(), [givenClient]);
  const { value: loaded, error: loadError } = useLoad(
    () => store.mine(draftId).then((mine): Loaded => (mine === null ? { kind: 'no-seat' } : { kind: 'ready', mine })),
    [draftId, store],
  );

  const ctx = usePodContext(draftId, podSource);
  const pod = ctx?.pod ?? null;
  const over = pod?.phase === 'done';
  /** Play is deciding where this player goes: the hand-off to the room below waits for it. */
  const playing = useRef(false);
  useEffect(() => {
    if (over && !standalone && !playing.current) navigate({ kind: 'room', roomId: draftId }, { replace: true });
  }, [over, draftId, standalone]);

  /** The standalone head's deck — its name, and whether it may be renamed — once the Decks list has answered. */
  const decksClient = useMemo(() => givenDecks ?? myDecksClient(), [givenDecks]);
  const listed = useLoad(
    standalone
      ? () =>
          decksClient.list().then(
            (all) => all.find((d) => d.id === draftId) ?? null,
            (err: unknown) => {
              console.warn('[cardtable] the deck’s name is unavailable; the editor still opens', err);
              return null;
            },
          )
      : null,
    [standalone, decksClient, draftId],
  ).value;
  // A rename draws at once, over what the list answered.
  const [renamed, setRenamed] = useState<MyDeck | null>(null);
  const myDeck = renamed?.id === draftId ? renamed : listed;

  const [playError, setPlayError] = useState<string | null>(null);
  // The build as it stands is saved first: the editor's own save is debounced,
  // and the pod seats whatever was saved last.
  /**
   * Play: saved, marked done, and then to the room's page: the bracket, every match, and mine lit
   * once it is ready (the operator, 2026-11-19: *"the main room page should be the default landing
   * zone for whenever things are done. after building and after finishing a match it would be nice
   * to go back there. then when your next match is ready it should light up"*). It starts no game
   * and walks into none: the table's page does the first, the player's own press the second.
   */
  const play = (dck: string): void => {
    setPlayError(null);
    playing.current = true;
    const toRoom = (): void => navigate({ kind: 'room', roomId: draftId });
    const fail = (message: string): void => {
      playing.current = false;
      setPlayError(message);
    };
    void (async () => {
      const saved = await store.save(draftId, dck);
      if (!saved.ok) return fail(saved.issues.join(' '));
      const marked = await playPod(draftId);
      if (!marked.ok) return fail(marked.message ?? 'The pod refused that.');
      // The room's page is where everything lands: the bracket, and my own match lit on it once it is ready.
      toRoom();
    })().catch((err: unknown) => fail(messageOf(err)));
  };

  /** The build as the editor last saved it; until it saves, the one the screen opened on. */
  const latest = useRef<string | null>(null);
  /**
   * A copy of this deck as a built one, opened in the builder. A drafted deck's cards and art are
   * its draft's for good (the operator, 2026-12-15); the copy is the player's own, to change as any
   * deck they built: its lines keep the drafted printings as its own choice of art.
   */
  const copy = (): void => {
    if (loaded?.kind !== 'ready' || myDeck === null) return;
    const saved = latest.current ?? loaded.mine.deck;
    const deck = savedBuild(saved, true) ?? draftBuild(draftId, loaded.mine.pool, null);
    const name = `${myDeck.name} copy`.slice(0, DECK_NAME_MAX);
    setPlayError(null);
    built.save({ name, format: FREE_PICK, dck: dckTextOf({ ...deck, name, chosenPrintings: true }) }).then(
      (out) => (out.ok ? navigate({ kind: 'decks', draftId: out.deck.id }) : setPlayError(out.message)),
      (err: unknown) => setPlayError(messageOf(err)),
    );
  };

  return (
    <div ref={shellRef} className="shell shell--fit deck-screen" data-testid="deck">
      {standalone && (
        <nav className="shell__head">
          <BackLink to={{ kind: 'decks' }} label="Decks" testId="back-to-decks" />
          {myDeck !== null && (
            <DeckManage deck={myDeck} client={decksClient} onRenamed={setRenamed} onDeleted={() => navigate({ kind: 'decks' })} onCopy={loaded?.kind === 'ready' ? copy : undefined} />
          )}
        </nav>
      )}
      {!standalone && (
        <PodBuilding pod={pod !== null && (pod.phase === 'building' || pod.phase === 'rounds') ? pod : null} nameOf={(id) => ctx?.names[id] ?? id} />
      )}

      {loadError !== null && (
        <p className="ct-error" role="alert" data-testid="deck-load-error">
          Could not load your pool: {loadError}
        </p>
      )}

      {playError !== null && (
        <p className="ct-error deck-screen__error" role="alert" data-testid="deck-play-error">
          {playError}
        </p>
      )}

      {loadError === null && loaded !== null && loaded.kind === 'ready' ? (
        <DeckEditor
          mode="limited"
          draftId={draftId}
          rules={ctx?.rules}
          ruleLines={ctx?.ruleLines}
          pool={loaded.mine.pool}
          savedDeck={loaded.mine.deck}
          client={client}
          checkDelayMs={checkDelayMs}
          saveDelayMs={saveDelayMs}
          onSave={(dck) => {
            latest.current = dck;
            return store.save(draftId, dck).then((outcome) => (outcome.ok ? { ok: true } : { ok: false, issues: outcome.issues }));
          }}
          onPlay={standalone ? undefined : play}
        />
      ) : (
        loadError === null && (
          <main className="lobby">
            <section className="lobby__card" data-testid={loaded === null ? 'deck-joining' : 'deck-no-seat'}>
              {loaded === null && <h2>Fetching your pool</h2>}
              {loaded !== null && loaded.kind === 'no-seat' && <h2>You have no seat in this pod</h2>}
              {!standalone && (
                <button
                  type="button"
                  className="lobby__go"
                  data-testid="back-to-pod"
                  onClick={() => navigate({ kind: 'draft', draftId })}
                >
                  Back to the pod
                </button>
              )}
            </section>
          </main>
        )
      )}
    </div>
  );
}

/* ── a deck built from nothing ───────────────────────────────────────── */

/** How long typing rests before the search is asked. */
const SEARCH_DELAY_MS = 250;

type BuiltLoad = { kind: 'loading' } | { kind: 'missing' } | { kind: 'ready'; stored: BuiltDeck | null; dck: string | null; faces: readonly DraftCard[] };

type BuiltSaveState = 'idle' | 'saving' | 'saved' | 'error';

function BuiltDeckScreen({ draftId, client: givenClient, built: givenBuilt, browse: givenBrowse, lookup: givenLookup, art, checkDelayMs, saveDelayMs }: DeckScreenProps) {
  const shellRef = useChromeShell('fit');
  const client = useMemo(() => givenClient ?? tablesClient(), [givenClient]);
  const store = useMemo(() => givenBuilt ?? builtDecksClient(), [givenBuilt]);
  const browse = useMemo(() => givenBrowse ?? cardBrowse(), [givenBrowse]);
  const lookup = useMemo(() => givenLookup ?? cardLookup(), [givenLookup]);
  const handed = useMemo(() => handoff.get(draftId), [draftId]);
  useEffect(() => {
    handoff.delete(draftId);
  }, [draftId]);

  /** The eras a room offers, and "Any card". */
  const formats = useLoad(
    () =>
      client.formats().catch((err: unknown): TableFormat[] => {
        console.warn('[cardtable] the formats are unavailable; a built deck offers Any card alone', err);
        return [];
      }),
    [client],
  ).value;

  const [load, setLoad] = useState<BuiltLoad>(() =>
    handed !== undefined
      ? { kind: 'ready', stored: handed.deck, dck: handed.dck, faces: handed.faces }
      : draftId === NEW_DECK
        ? { kind: 'ready', stored: null, dck: null, faces: [] }
        : { kind: 'loading' },
  );
  const [name, setName] = useState(handed?.name ?? NEW_DECK_NAME);
  const [format, setFormat] = useState(handed?.format ?? FREE_PICK);
  const [loadError, setLoadError] = useState<string | null>(null);

  const setsOf = useCallback((id: string): string[] => formats?.find((f) => f.id === id)?.sets ?? [], [formats]);

  // A saved deck: its text, then the faces of its cards, asked of the search by name.
  useEffect(() => {
    if (load.kind !== 'loading' || formats === null) return;
    let live = true;
    void (async () => {
      const all = await store.list();
      const stored = all.find((d) => d.id === draftId);
      if (stored === undefined) {
        if (live) setLoad({ kind: 'missing' });
        return;
      }
      const deck = savedBuild(stored.dck, true);
      const names = deck === null ? [] : [...(deck.command ?? []), ...deck.main, ...deck.sideboard].map((e) => e.card.name);
      const sets = formats.find((f) => f.id === stored.format)?.sets ?? [];
      const faces = await facesForNames(lookup, names, stored.format === FREE_PICK ? [] : sets);
      if (!live) return;
      setName(stored.name);
      setFormat(stored.format);
      // A deck saved before decks chose their printings opens as one that does (`withChosenPrintings`).
      setLoad({ kind: 'ready', stored, dck: deck === null ? stored.dck : dckTextOf(withChosenPrintings(deck, faces)), faces });
    })().catch((err: unknown) => {
      if (live) setLoadError(messageOf(err));
    });
    return () => {
      live = false;
    };
  }, [load.kind, formats, store, draftId, lookup]);

  /* ── the card list: every card of the format, narrowed by the search and the editor's chips, a page at a time ── */
  const [query, setQuery] = useState(handed?.query ?? '');
  /** The deck's sideboard in the top area, in place of the list. */
  const [side, setSide] = useState(false);
  /** The editor's chips and sort, as it last reported them: until then nothing is asked. */
  const [ask, setAsk] = useState<{ filter: PoolFilter; sort: SortKey } | null>(null);
  const onPoolAsk = useCallback((filter: PoolFilter, sort: SortKey) => setAsk({ filter, sort }), []);
  const [results, setResults] = useState<readonly DraftCard[]>(handed?.results ?? []);
  const [searchError, setSearchError] = useState<string | null>(null);
  /** What `results` are the list of, and whether a full page says there may be more. */
  const listed = useRef(handed?.listed ?? { key: '', more: false });
  /** A next page on its way: the pan asks once a frame while it sits near the end. */
  const paging = useRef(false);
  const rules = builtRules(format);
  /**
   * One page of the list. "Pointed cards" is the rules' own list, asked by name in one go, since only
   * the rules know it; anything else is the server's browse.
   */
  const pageOf = useCallback(
    async (q: string, at: { filter: PoolFilter; sort: SortKey }, offset: number): Promise<{ cards: readonly DraftCard[]; more: boolean }> => {
      const sets = format === FREE_PICK ? [] : setsOf(format);
      if (at.filter.pointed && rules?.points !== undefined) {
        const lower = q.toLowerCase();
        const names = Object.keys(rules.points).filter((n) => n.toLowerCase().includes(lower));
        return { cards: await facesForNames(lookup, names, sets), more: false };
      }
      const cards = await browse(q, sets, { sort: at.sort, filter: at.filter, offset });
      return { cards, more: cards.length === BROWSE_PAGE };
    },
    [format, setsOf, rules, lookup, browse],
  );
  const keyOf = (q: string, at: { filter: PoolFilter; sort: SortKey }): string =>
    JSON.stringify([q, format, at.sort, at.filter.type, at.filter.mv, [...at.filter.colors].sort(), at.filter.pointed, at.filter.commandZone?.names ?? null]);
  useEffect(() => {
    if (ask === null || formats === null) return;
    const q = query.trim();
    const key = keyOf(q, ask);
    if (listed.current.key === key) return;
    let live = true;
    const timer = setTimeout(() => {
      pageOf(q, ask, 0).then(
        ({ cards, more }) => {
          if (!live) return;
          listed.current = { key, more };
          setSearchError(null);
          setResults(cards);
        },
        (err: unknown) => {
          if (live) setSearchError(messageOf(err));
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, ask, formats, pageOf]);
  const onMore = useCallback(() => {
    if (ask === null || paging.current || !listed.current.more) return;
    const key = listed.current.key;
    if (key !== keyOf(query.trim(), ask)) return;
    paging.current = true;
    pageOf(query.trim(), ask, results.length).then(
      ({ cards, more }) => {
        paging.current = false;
        if (listed.current.key !== key) return;
        listed.current = { key, more };
        setResults((r) => [...r, ...cards]);
      },
      (err: unknown) => {
        paging.current = false;
        setSearchError(messageOf(err));
      },
    );
  }, [ask, query, pageOf, results.length]);

  /* ── save and delete ── */
  const stored = load.kind === 'ready' ? load.stored : null;
  const deckRef = useRef<Deck | null>(null);
  const faces = useRef<readonly DraftCard[]>([]);
  const [saveState, setSaveState] = useState<BuiltSaveState>(stored === null ? 'idle' : 'saved');
  const [saveError, setSaveError] = useState<string | null>(null);
  const dckOf = (deck: Deck | null, as: string): string => dckTextOf({ ...(deck ?? savedBuild(load.kind === 'ready' ? load.dck : null, true) ?? emptyBuild('')), name: as });
  const trimmed = name.trim();

  const save = (): void => {
    if (trimmed === '') return;
    setSaveState('saving');
    setSaveError(null);
    const dck = dckOf(deckRef.current, trimmed);
    void store.save({ ...(stored === null ? {} : { id: stored.id }), name: trimmed, format, dck }).then((out) => {
      if (!out.ok) {
        setSaveState('error');
        setSaveError(out.message);
        return;
      }
      setSaveState('saved');
      if (stored === null) {
        handoff.set(out.deck.id, { deck: out.deck, name: out.deck.name, format: out.deck.format, dck, faces: faces.current, query, results, listed: listed.current });
        navigate({ kind: 'decks', draftId: out.deck.id }, { replace: true });
      } else setLoad((l) => (l.kind === 'ready' ? { ...l, stored: out.deck } : l));
    });
  };

  // A stored deck saves its own moves, as a drafted build does; a name or a format is saved by Save.
  const onSave = useCallback(
    (dck: string) => {
      if (stored === null) return Promise.resolve({ ok: true as const });
      const deck = savedBuild(dck, true);
      if (deck === null) return Promise.resolve({ ok: false as const, issues: ['This deck cannot be read back.'] });
      const named = dckTextOf({ ...deck, name: stored.name });
      return store.save({ id: stored.id, name: stored.name, format: stored.format, dck: named }).then((out) => (out.ok ? { ok: true as const } : { ok: false as const, issues: [out.message] }));
    },
    [stored, store],
  );

  const [arming, setArming] = useState(false);
  const remove = (): void => {
    if (stored === null) return;
    if (!arming) {
      setArming(true);
      return;
    }
    setSaveState('saving');
    void store.remove(stored.id).then((out) => {
      if (out.ok) navigate({ kind: 'decks' });
      else {
        setArming(false);
        setSaveState('error');
        setSaveError(out.message);
      }
    });
  };

  /* ── a pasted list, on a deck not saved yet: the editor remounts on it, as `#/decks/new` would open it ── */
  const [pasting, setPasting] = useState(false);
  const [opened, setOpened] = useState(0);
  const takePasted = (deck: PastedOpen): void => {
    setPasting(false);
    deckRef.current = null;
    setName(deck.name);
    const pasted = savedBuild(deck.dck, true);
    // A list with a commander is a Commander deck; any other may hold any card.
    setFormat((pasted?.command?.length ?? 0) > 0 ? COMMANDER_BUILD : FREE_PICK);
    setQuery('');
    // What came in is what shows: a list with a sideboard opens on it.
    setSide((pasted?.sideboard.length ?? 0) > 0);
    setLoad({ kind: 'ready', stored: null, dck: deck.dck, faces: deck.faces });
    setOpened((n) => n + 1);
  };

  const changed = stored !== null && (trimmed !== stored.name || format !== stored.format);
  const seatOf = useCallback((deck: Deck) => builtSeat(format, deck), [format]);
  const onChange = useCallback(
    (deck: Deck): void => {
      deckRef.current = deck;
    },
    [],
  );
  // The faces the editor may need again after the first save remounts it: a saved deck's, and every result shown.
  useEffect(() => {
    if (load.kind !== 'ready') return;
    const byName = new Map<string, DraftCard>();
    for (const f of [...faces.current, ...load.faces, ...results]) if (!byName.has(f.name)) byName.set(f.name, f);
    faces.current = [...byName.values()];
  }, [load, results]);

  const fault = loadError ?? saveError ?? searchError;

  return (
    <div ref={shellRef} className="shell shell--fit deck-screen" data-testid="deck" data-built-save={saveState}>
      <nav className="shell__head deck-built__head">
        <BackLink to={{ kind: 'decks' }} label="Decks" testId="back-to-decks" />
        <input
          className="deck-built__name"
          data-testid="built-name"
          aria-label="deck name"
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          type="button"
          className="deck-built__save"
          data-testid="built-save"
          disabled={trimmed === '' || saveState === 'saving' || (stored !== null && !changed && saveState === 'saved')}
          onClick={save}
        >
          {stored !== null && !changed && saveState === 'saved' ? 'Saved' : 'Save'}
        </button>
        {stored !== null && (
          <button type="button" className="deck-built__delete" data-testid="built-delete" data-armed={arming ? '' : undefined} onClick={remove} onBlur={() => setArming(false)}>
            {arming ? 'Delete?' : 'Delete'}
          </button>
        )}
        {stored === null && load.kind === 'ready' && (
          <button type="button" className="ct-action deck-built__import" data-testid="built-import" aria-haspopup="dialog" onClick={() => setPasting(true)}>
            <span className="ct-action__label">Import</span>
          </button>
        )}
      </nav>
      <FormatPicker formats={formats} value={format} onChange={setFormat} />
      {pasting && <PasteDeck lookup={lookup} onClose={() => setPasting(false)} onOpen={takePasted} />}
      {fault !== null && (
        <p className="ct-error deck-screen__error" role="alert" data-testid="built-error">
          {fault}
        </p>
      )}
      {load.kind === 'ready' ? (
        <DeckEditor
          key={opened}
          mode="build"
          draftId={stored?.id ?? NEW_DECK}
          pool={results}
          deckFaces={load.faces}
          art={art}
          savedDeck={load.dck}
          client={client}
          checkDelayMs={checkDelayMs}
          saveDelayMs={saveDelayMs}
          onSave={stored === null ? undefined : onSave}
          onChange={onChange}
          seatOf={seatOf}
          searching={!side}
          minMain={CONSTRUCTED_LIMITS.minMainDeckSize}
          rules={rules}
          onPoolAsk={onPoolAsk}
          onMore={onMore}
          poolAsk={listed.current.key}
          poolHead={
            <>
              <label className="deck-built__search">
                <svg className="deck-built__search-glyph" viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  <path d="M10.4 10.4 14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
                <input
                  type="search"
                  data-testid="card-search"
                  aria-label="search cards"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setSide(false);
                  }}
                />
              </label>
              <button type="button" className="deck-editor__chip deck-built__side" data-testid="show-sideboard" aria-pressed={side} onClick={() => setSide((on) => !on)}>
                Sideboard
              </button>
            </>
          }
        />
      ) : (
        loadError === null && (
          <main className="lobby">
            <section className="lobby__card" data-testid={load.kind === 'loading' ? 'built-loading' : 'built-missing'}>
              {load.kind === 'loading' ? <h2>Fetching your deck</h2> : <h2>No such deck</h2>}
            </section>
          </main>
        )
      )}
    </div>
  );
}

/** A built deck's format, as a tab: one of the four families with eras (`FormatFamily`), a casual format by its id, or Free play. */
type BuildTab = string;

/** The tab a format is under: an era's family, a casual format's own, or Free play's (any card at all). */
function tabOf(format: string, formats: readonly TableFormat[]): BuildTab {
  if (CASUAL_BUILDS.some((b) => b.id === format)) return format;
  return formats.find((f) => f.id === format && isEra(f))?.family ?? FREE_TAB;
}

const FREE_TAB = 'free';

/**
 * The formats a built deck may be for, as the room's own picker draws them (`FormatTabs`, `YearSlider`;
 * the operator, 2026-12-14, of the dropdown: "start by choosing the first set … and then the time
 * period"): a tab for each, then, under a family with eras, the era by its year. A family keeps the era
 * it is on; choosing it fresh takes its newest. A family's tab is drawn once its eras have loaded;
 * the casual formats and Free play need nothing loaded and are pressable at once.
 */
function FormatPicker({ formats, value, onChange }: { formats: readonly TableFormat[] | null; value: string; onChange: (id: string) => void }) {
  const all = formats ?? [];
  const tabs: FormatTab<BuildTab>[] = [
    ...FORMAT_TABS.filter((t) => erasOf(all, t.id).length > 0),
    ...CASUAL_BUILDS.map(({ id, format }) => ({ id, label: format.name })),
    { id: FREE_TAB, label: 'Free play' },
  ];
  const tab = tabOf(value, all);
  const family = FORMAT_TABS.find((t) => t.id === tab)?.id ?? null;
  const choose = (next: BuildTab): void => {
    if (next === tab) return;
    const nextFamily = FORMAT_TABS.find((t) => t.id === next)?.id;
    const era = nextFamily === undefined ? undefined : erasOf(all, nextFamily)[0];
    if (era !== undefined) onChange(era.id);
    else onChange(next === FREE_TAB ? FREE_PICK : next);
  };
  return (
    <div className="lobby__formatrow" data-testid="built-format" data-format={value}>
      <FormatTabs tabs={tabs} value={tab} testId="built-format" onChoose={choose} />
      {family !== null && (
        <YearSlider
          testId="built-year"
          label={`${FORMAT_TABS.find((t) => t.id === family)!.label} year`}
          stops={eraStops(erasOf(all, family))}
          value={value}
          onChange={onChange}
        />
      )}
    </div>
  );
}

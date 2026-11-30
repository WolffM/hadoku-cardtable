/**
 * The drafter's build while they draft: which picks are the deck in progress
 * and which the sideboard (`draftBuild`'s header has the rule). It is the
 * same saved deck the builder opens on — read from `GET …/mine`, written by
 * `PUT …/deck` on every move — so a card dragged to the sideboard mid-draft
 * is in the builder's sideboard when the draft ends.
 *
 * What is saved names only the sideboard: every pick it does not name is the
 * deck's, so a pick still on its way to the server is never part of a save
 * the server would refuse. A pick filed in the sideboard before the server has
 * it (dragged there straight out of the pack) is the one move that names such
 * a pick: its save waits until the pool is `settled`, or until the screen goes
 * (the draft's last pick, whose confirmation is the draft's end).
 *
 * A watcher looking at a seat (`watched`) reads that seat's build instead
 * (`GET …/seats/:seat/deck`), again with each pick it sees, and never moves or
 * saves one: the sideboard is the drafter's.
 *
 * The picks' arrangement (`cardOrder.ts`'s `Layout`: the sort, and the piles
 * as the drafter dragged them) is saved with the build, as one `Layout=` line
 * of the `.dck`'s metadata, which Forge reads past. A build saved before it
 * existed has none and opens on `DEFAULT_LAYOUT`, the mana-value piles it was
 * drawn in then; nothing rewrites it until the drafter moves something.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { parseDck } from '@hadoku/carddata/dck';
import { moveToMain, moveToSideboard, type Deck, cardRequestOf } from '@hadoku/deck';

import { dckTextOf, draftBuild, savedBuild, splitPicks } from '../draft/deckFromPool.ts';
import type { DraftCard } from '../draft/types.ts';
import { DEFAULT_LAYOUT, layoutFrom, type Layout } from './cardOrder.ts';
import type { DeckStoreClient } from './deckStore.ts';
import type { Area } from './dragMove.tsx';

export interface DraftBuildStore {
  podId: string;
  client: DeckStoreClient;
}

export type BuildSave = 'idle' | 'saving' | 'saved' | 'error';

export interface DraftBuild {
  /** The picks in the sideboard, in pick order. */
  sideboard: DraftCard[];
  move: (cardId: string, to: Area) => void;
  /** How the picks are laid out: kept with the build (a watcher's is their own look, and saved nowhere). */
  layout: Layout;
  arrange: (layout: Layout) => void;
  save: BuildSave;
}

/** The metadata line a build's arrangement is kept on. */
const LAYOUT_KEY = 'Layout';

/** `dck` with `layout` on its metadata. */
export function withLayout(dck: string, layout: Layout): string {
  return dck.replace(/^\[metadata\]\r?\n/, (head) => `${head}${LAYOUT_KEY}=${JSON.stringify(layout)}\n`);
}

/** The arrangement a saved build carries: `DEFAULT_LAYOUT` for one saved before arrangements were kept, or one this app cannot read. */
export function layoutOf(dck: string | null | undefined): Layout {
  const text = typeof dck === 'string' ? parseDck(dck).metadata.get(LAYOUT_KEY.toLowerCase()) : undefined;
  if (text === undefined) return DEFAULT_LAYOUT;
  try {
    return layoutFrom(JSON.parse(text));
  } catch {
    // Not JSON: a line this app never wrote. The picks are still all there, in the mana-value piles.
    return DEFAULT_LAYOUT;
  }
}

export function useDraftBuild(draftId: string, pool: readonly DraftCard[], store: DraftBuildStore | null, settled = true, watched: number | null = null): DraftBuild {
  const [saved, setSaved] = useState<Deck | null>(null);
  const [save, setSave] = useState<BuildSave>('idle');
  const [layout, setLayout] = useState<Layout>(DEFAULT_LAYOUT);
  /** A move made before the stored build arrived wins over it. */
  const moved = useRef(false);

  const podId = store?.podId ?? null;
  const client = store?.client ?? null;
  // A watched seat's build is read again as its picks arrive: a move the drafter made since is in it.
  const picks = watched === null ? 0 : pool.length;
  useEffect(() => {
    if (podId === null || client === null) return;
    const reading = watched === null ? client.mine(podId) : client.seatDeck?.(podId, watched);
    if (reading === undefined) return;
    let live = true;
    reading.then(
      (mine) => {
        if (live && !moved.current && mine !== null) {
          setSaved(savedBuild(mine.deck, true));
          setLayout(layoutOf(mine.deck));
        }
      },
      () => {
        if (live) setSave('error');
      },
    );
    return () => {
      live = false;
    };
  }, [podId, client, watched, picks]);
  // Another seat watched: nothing of the last one's build is shown while its own is read.
  useEffect(() => {
    setSaved(null);
    setLayout(DEFAULT_LAYOUT);
  }, [watched]);

  const build = useMemo(() => draftBuild(podId ?? draftId, pool, saved), [podId, draftId, pool, saved]);
  const sideboard = useMemo(() => splitPicks(pool, build).side, [pool, build]);

  const buildRef = useRef(build);
  buildRef.current = build;
  const poolRef = useRef(pool);
  poolRef.current = pool;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const send = useCallback(
    (next: Deck): void => {
      if (podId === null || client === null) return;
      setSave('saving');
      client.save(podId, withLayout(dckTextOf({ ...next, main: [] }), layoutRef.current)).then(
        (outcome) => setSave(outcome.ok ? 'saved' : 'error'),
        () => setSave('error'),
      );
    },
    [podId, client],
  );
  const settledRef = useRef(settled);
  settledRef.current = settled;
  /** A move made while a pick was on its way: saved once the server has the pick. */
  const owed = useRef(false);
  const move = useCallback(
    (cardId: string, to: Area): void => {
      if (watched !== null) return;
      const card = poolRef.current.find((c) => c.cardId === cardId);
      if (card === undefined) return;
      const request = cardRequestOf(card);
      const next = to === 'pool' ? moveToSideboard(buildRef.current, request) : moveToMain(buildRef.current, request);
      moved.current = true;
      // Read by the next move and by an owed save before React renders this one.
      buildRef.current = next;
      setSaved(next);
      if (settledRef.current) send(next);
      else owed.current = true;
    },
    [send, watched],
  );
  const arrange = useCallback(
    (next: Layout): void => {
      layoutRef.current = next;
      setLayout(next);
      if (watched !== null) return;
      moved.current = true;
      if (settledRef.current) send(buildRef.current);
      else owed.current = true;
    },
    [send, watched],
  );
  // The build as the settled pool leaves it: a pick the server refused is in neither pile.
  useEffect(() => {
    if (!settled || !owed.current) return;
    owed.current = false;
    send(buildRef.current);
  }, [settled, send]);
  // Gone with a save still owed: the last pick is confirmed by the same view that ends the draft and
  // takes this screen away, so it never renders settled. The save goes now; one naming a pick the
  // server never took is refused whole, which leaves the build exactly as it stood.
  useEffect(
    () => () => {
      if (!owed.current) return;
      owed.current = false;
      send(buildRef.current);
    },
    [send],
  );

  return { sideboard, move, layout, arrange, save };
}

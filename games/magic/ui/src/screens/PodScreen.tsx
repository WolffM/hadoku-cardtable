/*
 * A pod, as the second phase of a draft ROOM.
 *
 * The engine runs on the server, and this browser renders what it is sent.
 *
 * ## Mounting this creates nothing
 *
 * It used to: `#/draft/<id>` was its own route, the id was minted in the
 * browser, and the server's `join` handler opened the room and dealt the draft
 * on first connect — so every seat nobody had taken was a bot by the time the
 * second person arrived. The operator, of the button that did that: *"old
 * cruft that seems to auto-start with all bots"*.
 *
 * So a draft is a room now. `ConstructedScreen` renders this only once the
 * ROOM's `draftStartedAt` is set, `draftId` IS the room's own id, and the
 * server refuses a `join` for a room whose draft has not started
 * (`games/magic/server/src/room/socket.ts`). Joining deals nothing; the room's
 * readiness gate is what deals, and the bots fill whatever seats are still
 * empty at that instant.
 *
 * ## Everything on the status bar comes off the server's own snapshot
 *
 * The cube name and size come from the `state` message's `cube`; the seats,
 * the capacity and who is human come from `view.seats`. Nothing here is a
 * client-side guess about what the server is doing, which is why there is no
 * cube dropdown and no pod-size selector — the server exposes neither, and a
 * control that cannot change anything is worse than an absent one.
 *
 * ## The transport is injectable
 *
 * `startDraft` defaults to a real same-origin socket.io connection. A test
 * passes a stub, the same way `socket.test.ts` does, so the pod can be driven
 * end to end without a server and without an open handle. `ConstructedScreen`
 * threads it through under the same name.
 *
 * ## A finished draft goes straight to the deck builder
 *
 * The operator: *"I dont need the 'confirm your draft' phase at all, should go
 * straight to deck building."* Once this seat's pool is complete and the room
 * is not yet in `rounds`/`done`, this screen replaces itself with
 * `#/deck/<podId>` — on the last pick, and on a reload or rejoin of a room
 * whose draft is already over for you — until you have pressed Play. It waits
 * for the room's first read, so a built drafter's reload stays on the tables.
 *
 * Round 1 is dealt the moment the draft ends (the operator, 2026-11-20: *"you
 * can do match pairing even when people are still building"*), so a drafter who
 * has pressed Play lands on the bracket at once, their match lit once their
 * opponent's deck is in (the operator, 2026-10-20: *"ideally it brings me to the
 * game lobby until my opponent is ready"*). Above it, who is still building.
 *
 * The rounds are the room's hub (`pod/RoomHub.tsx`) and one page per table
 * (`pod/TablePage.tsx`, `tableId`), which a paired player reaches from their own card on the bracket, lit while it waits for them.
 *
 * `mountInspector` is mounted ONCE here, over this screen's whole root, rather
 * than inside `DraftScreen` — this is the one component the pick screen and
 * the rounds pass through, so one mount covers the hover-to-read behaviour on
 * every card this pod ever draws.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { deckEditsClosed, planDisplayName, seriesUnderway, type PodPhase } from '@hadoku/shared';

import {
  applyPick as socketPick,
  applyAnswer,
  applyUse,
  leanOn,
  closeDraft,
  connectionFacts,
  isComplete,
  startDraft,
  watchSeat,
  type DraftTransport,
  type SocketDraft,
} from '../draft/socket.ts';
import { connectionState, type ConnectionPhase, type ConnectionState } from '@hadoku/game-ui/components/connection-state.ts';
import { tallySeats } from '../draft/seatStatus.ts';
import { initialState, nextTable, type TableState } from '../draft/table.ts';
import { DraftScreen, DraftSkeleton } from '../components/DraftScreen.tsx';
import { PackTools } from '../components/PackTools.tsx';
import { mountInspector } from '../play/inspect/index.ts';
import { navigate, routeHash } from '@hadoku/game-ui/screens/route.ts';
import { TopLayer } from '@hadoku/game-ui/topLayer.tsx';
import { SettingsGear } from '@hadoku/game-ui/settings/Settings.tsx';
import { fetchPodContext, livePodSource, usePodContext, type PodSource } from './pod/client.ts';
import { useToolbarPage } from '@hadoku/game-ui/chrome/toolbarPage.tsx';
import { DrafterTools } from './pod/DrafterTools.tsx';
import { PodBuilding } from './pod/PodBuilding.tsx';
import { PodSpectators } from './pod/PodSpectators.tsx';
import { usePageFrames } from '@hadoku/game-ui/perf/page-frames.ts';
import { FRAME_SEAMS } from '../play/live/frame-facts.ts';
import { RoomHub } from './pod/RoomHub.tsx';
import { TablePage } from './pod/TablePage.tsx';
import { preloadCubeArt, viewerCards } from '../play/live/art-preload.ts';
import { CloseRoom } from '../rooms/CloseRoom.tsx';
import { RoomDeck } from '../rooms/RoomDeck.tsx';
import { cubeIdsOf } from './DraftLobby.tsx';
import { poolsClient, roomsClient } from '../rooms/api.ts';
import { deckStoreClient } from '../deck/deckStore.ts';
import { MemberFaces, NO_FACE, type Face } from '@hadoku/game-ui/components/Avatar.tsx';
import './PodScreen.css';

const NO_FACES: Readonly<Record<string, Face>> = {};

export interface PodScreenProps {
  /** The ROOM's id. The draft runs against it. */
  draftId: string;
  /** The route's table of the rounds (`TablePage`); absent is the hub. */
  tableId?: string;
  /** Tests pass a stub. Production leaves it undefined and gets socket.io. */
  makeTransport?: () => DraftTransport;
  /** The room screen passes its own reads of the room (`relayedPodSource`); without one the pod follows the room itself. */
  podSource?: PodSource;
  /** The pod's phase as the room's own read has it, known before this screen's first read of the pod answers. */
  roomPhase?: PodPhase;
}

export function PodScreen({ draftId, tableId, makeTransport, podSource = livePodSource, roomPhase }: PodScreenProps) {
  const [draft, setDraft] = useState<SocketDraft | null>(null);
  const [table, setTable] = useState<TableState | null>(null);
  /**
   * The driver is a mutable handle — a socket's state changes under you. This
   * is what tells React something happened; the handle keeps its identity so
   * `socketPick(draft, …)` reads the same as the in-process engine's call.
   */
  const [, changed] = useReducer((n: number) => n + 1, 0);
  /** Stable, so the pack tells the server only when the card it would take changes. */
  const lean = useCallback((cardId: string | null) => {
    if (draft !== null) leanOn(draft, cardId);
  }, [draft]);

  /** The inspector, mounted over this whole screen's root — see the header. */
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = host.current;
    return el === null ? undefined : mountInspector(el);
  }, []);

  useEffect(() => {
    // The last payload rendered. A rejection or a reconnect notifies too, and
    // rebuilding the table on those would throw away the pending pick the
    // screen is showing.
    let shown = -1;
    let refused = 0;
    setTable(null);
    const live = startDraft({
      draftId,
      transport: makeTransport?.(),
      // A refused join is a room gone only when the room's own read is a 404 too.
      roomGone: () => fetchPodContext(draftId).then((c) => c.gone),
      onChange: (d) => {
        changed();
        if (d.view === null) {
          shown = -1;
          setTable(null);
          return;
        }
        // A refused pick is not in flight any more: its card is back to press.
        if (d.stats.rejected !== refused) {
          refused = d.stats.rejected;
          setTable((t) => (t === null ? t : initialState(t.view)));
        }
        // Redrawn for every payload the socket adopted, and only those: it alone decides what is new, the same
        // moment seen anew included (a watcher switching seats, a pick timer turned on mid-draft).
        if (d.stats.applied === shown) return;
        shown = d.stats.applied;
        const view = d.view;
        setTable((t) => nextTable(t, view));
      },
    });
    setDraft(live);
    return () => {
      closeDraft(live);
      setDraft(null);
    };
  }, [draftId, makeTransport]);

  const view = table?.view ?? null;
  const seats = view?.seats ?? [];
  const { humans, bots, open } = tallySeats(seats);
  const done = draft !== null && isComplete(draft);
  const connection = draft && connectionState(connectionFacts(draft));
  // The draft's frame rate, in the server's log (game-ui's `perf/page-frames.ts`): a summary every few picks, the frames split by
  // whether a pack waits on this seat.
  const myPack = view?.viewer.kind === 'seat' ? view.viewer.pack.length : 0;
  const picked = view?.viewer.kind === 'seat' ? view.viewer.pool.length : -1;
  usePageFrames('draft', view !== null && !done, () => ({ pick: picked, pack: myPack, seats: seats.length, bots, ui: __HADOKU_UI_VERSION__ }), picked < 0 ? undefined : Math.floor(picked / 3), myPack > 0 ? 'pick' : 'wait', FRAME_SEAMS);

  // This seat's visible cards, warmed in the background as each new pack or pool arrives
  // (the plan's own cards, since no bundled file names them any more — see `art-preload.ts`'s header).
  useEffect(() => {
    if (view !== null) preloadCubeArt(viewerCards(view));
  }, [view]);

  /** The ROOM's own pod state — `null` until the first read answers. */
  const ctx = usePodContext(draftId, podSource);
  const phase = ctx?.pod?.phase;
  const inRounds = phase === 'rounds' || phase === 'done';

  // The plan's own cube(s), warmed from `GET /api/pools/cubes/:id/cards` —
  // a reload mid-draft lands here directly, never through `DraftLobby.tsx`,
  // so the lobby's own warm-up (same idea, same helper) never ran for it.
  const poolsForArt = useMemo(() => poolsClient(), []);
  const planCubeIdsKey = cubeIdsOf(ctx?.pod?.plan).join(',');
  useEffect(() => {
    if (planCubeIdsKey === '') return;
    let cancelled = false;
    for (const id of planCubeIdsKey.split(',')) {
      poolsForArt.cubeCards(id).then((cards) => {
        if (!cancelled && cards !== null) preloadCubeArt(cards);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [planCubeIdsKey, poolsForArt]);

  const closeClient = useMemo(() => roomsClient(), []);
  const buildStore = useMemo(() => ({ podId: draftId, client: deckStoreClient() }), [draftId]);
  // Closed by its owner: there is nothing left here to show.
  const gone = ctx?.gone === true;
  useEffect(() => {
    if (gone) navigate({ kind: 'lobby' }, { replace: true });
  }, [gone]);

  const myMemberId = ctx?.me ?? null;
  const nameOf = (id: string): string => ctx?.names[id] ?? id;
  const avatarOf = (id: string): Face => ctx?.avatars[id] ?? NO_FACE;

  /** Pressed Play: my deck is in. */
  const ready = myMemberId !== null && ctx?.pod?.built.includes(myMemberId) === true;
  /** The header's own rule: a finished draft goes to the builder until I am done building, or the pod is over. */
  const toBuilder = done && ctx !== null && phase !== 'done' && !ready;
  /** Somebody's deck is not in yet: the hub says who. */
  const stillBuilding = (phase === 'building' || phase === 'rounds') && ctx?.pod != null && ctx.pod.drafters.some((id) => !ctx.pod!.built.includes(id));
  const myTableId = myMemberId === null ? undefined : ctx?.pod?.pairings.find((p) => p.players.includes(myMemberId))?.tableId;
  const myTable = ctx?.tables.find((t) => t.id === myTableId);
  /** My deck is fixed for the event: the room's deck edits are off and I have played (`playPod`'s own rule). */
  const deckClosed =
    myMemberId !== null && ctx?.pod != null && deckEditsClosed(myMemberId, { deckEdits: ctx.deckEdits !== false, results: ctx.pod.results, table: myTable });
  /** My seat still takes a new build: I drafted here, my deck is not fixed, and my table's series has not started (`playPod`'s own rule). */
  const canEditDeck =
    (phase === 'building' || phase === 'rounds') &&
    myMemberId !== null &&
    ctx?.pod?.drafters.includes(myMemberId) === true &&
    !deckClosed &&
    !(myTable !== undefined && seriesUnderway(myTable));
  const editDeck = (): void => navigate({ kind: 'deck', draftId });
  useEffect(() => {
    if (toBuilder) navigate({ kind: 'deck', draftId }, { replace: true });
  }, [toBuilder, draftId]);


  // Not `done`: that is a drafter's own pool, and a member who never drafted watches the rounds too.
  const rounds = ctx?.pod !== null && ctx?.pod !== undefined && inRounds;
  /** The draft's layout, drawn or still coming: the room's bar is in its side column, not on top. */
  const drafting = !rounds && !done && !inRounds;
  // The draft has no top bar. Only a phase that is known asks: a hub or a table page opening before
  // its pod has answered must not lose the bar for a frame and take it back.
  useToolbarPage(drafting && (phase ?? roomPhase) === 'drafting');
  /** The room's bar: on top of the pod, or at the top of the draft's side column while drafting. */
  const bar = (
    <>
      <div className="pod__who">
        {ctx !== null && ctx.name !== '' && <strong className="pod__name" data-testid="pod-name">{ctx.name}</strong>}
      </div>

      {/* What is being drafted and who is at the table, on one line under the room's name. */}
      <div className="pod__meta">
        {/* The plan by name, from the pod itself: one source's, or the three rounds' joined. */}
        {ctx?.pod?.plan != null && ctx.pod.roundNames !== null && <span className="pod__cube">{planDisplayName(ctx.pod.plan, ctx.pod.roundNames)}</span>}
        <PodSeats
          connection={connection}
          seated={seats.length}
          humans={humans}
          bots={bots}
          open={open}
        />
      </div>

      {/* The pack's controls, beside Close: the drafting area is all cards. */}
      {drafting && <PackTools skeleton={table === null} />}
      {/* The leader's hand on the drafters: the one control a mid-draft pod has, since the bracket's
          rows are the rounds' (`pod/DrafterTools.tsx`). In this row, so the side column gains no height. */}
      {drafting && ctx?.leader === true && (ctx.pod?.drafters.length ?? 0) > 0 && (
        <DrafterTools roomId={draftId} drafters={ctx.pod!.drafters} nameOf={nameOf} dropped={ctx.pod!.dropped} />
      )}
      {ready && <RoomDeck roomId={draftId} onEdit={deckClosed ? undefined : editDeck} />}
      {ctx?.leader === true && <CloseRoom roomId={draftId} rooms={closeClient} resettable={false} />}
      <SettingsGear />
    </>
  );
  const side = (
    <div className="pod__bar pod__bar--side">
      {bar}
      {ctx?.pod != null && <PodSpectators pod={ctx.pod} members={ctx.members} here={ctx.here} myId={myMemberId} leaderId={ctx.leaderId} />}
    </div>
  );

  return (
    <div className="shell" data-testid="pod" ref={host}>
      {!drafting && <header className="pod__bar">{bar}</header>}

      {draft !== null && draft.lastError !== null && (
        <p className="ct-error" role="alert" data-testid="pod-error">
          The server refused that: <strong>{draft.lastError.code}</strong>
          {draft.lastError.detail === undefined ? null : ` — ${draft.lastError.detail}`}
        </p>
      )}

      {draft?.gone === true ? (
        <a className="shell__link" href={routeHash({ kind: 'lobby' })} data-testid="pod-gone">
          Back to the lobby
        </a>
      ) : (rounds || (done && ready)) && tableId !== undefined && ctx!.pod!.phase !== 'building' ? (
        <TablePage
          roomId={draftId}
          pod={ctx!.pod!}
          table={ctx!.tables.find((t) => t.id === tableId)}
          myMemberId={myMemberId}
          nameOf={nameOf}
          avatarOf={avatarOf}
          game={ctx!.games[tableId]}
          away={ctx!.away}
        />
      ) : rounds || (done && ready) ? (
        <RoomHub
          roomId={draftId}
          pod={ctx!.pod!}
          tables={ctx!.tables}
          games={ctx!.games}
          myMemberId={myMemberId}
          nameOf={nameOf}
          avatarOf={avatarOf}
          leaderId={ctx!.leaderId}
        >
          {stillBuilding && <PodBuilding pod={ctx!.pod!} nameOf={nameOf} />}
          {canEditDeck && (
            <a
              className="shell__link"
              href={routeHash({ kind: 'deck', draftId })}
              data-testid="pod-edit-deck"
              onClick={(e) => {
                e.preventDefault();
                editDeck();
              }}
            >
              Edit deck
            </a>
          )}
        </RoomHub>
      ) : done || inRounds ? null : table === null ? (
        <DraftSkeleton side={side} seats={ctx?.pod?.drafters.length || undefined} />
      ) : (
        <MemberFaces.Provider value={ctx?.avatars ?? NO_FACES}>
          <DraftScreen
            state={table}
            onChange={setTable}
            onPick={(cardId, options) => {
              if (draft !== null) socketPick(draft, cardId, options);
            }}
            onAnswer={(askId, choice) => {
              if (draft !== null) applyAnswer(draft, askId, choice);
            }}
            onUse={(withCard, target) => {
              if (draft !== null) applyUse(draft, withCard, target);
            }}
            onLean={lean}
            buildStore={buildStore}
            arrivedWhole={draft?.arrivedWhole ?? false}
            connection={connection}
            side={side}
            onWatch={(seatId) => {
              if (draft !== null) watchSeat(draft, seatId);
            }}
          />
        </MemberFaces.Provider>
      )}
      <TopLayer fixed />
    </div>
  );
}

/* ── who is at the table ─────────────────────────────────────────────── */

interface PodSeatsProps {
  connection: ConnectionState | null;
  seated: number;
  humans: number;
  bots: number;
  open: number;
}

/** The dot's word for a phase: the socket is up, or why it is not. */
function dotState(phase: ConnectionPhase | undefined): 'connected' | 'connecting' | 'reconnecting' | 'updating' {
  if (phase === undefined || phase === 'connecting' || phase === 'updating') return phase ?? 'connecting';
  return phase === 'offline' ? 'reconnecting' : 'connected';
}

/**
 * The connection, as a dot (the phase the banner shows), and who is at the table, from the server's
 * snapshot and from nothing else — nothing at all before the first payload.
 */
function PodSeats(props: PodSeatsProps) {
  const { connection, seated, humans, bots, open } = props;
  const state = dotState(connection?.phase);

  return (
    <div className="pod__seats" data-testid="pod-seats">
      <span
        className={state === 'connected' ? 'pod__dot pod__dot--on' : 'pod__dot'}
        data-testid="pod-conn"
        data-state={state}
        role="img"
        aria-label={state}
      />
      {seated > 0 && (
        <span className="pod__tally" data-testid="pod-tally">
          {humans} {humans === 1 ? 'person' : 'people'} · {bots} {bots === 1 ? 'bot' : 'bots'}
          {open === 0 ? '' : ` · ${open} open`}
        </span>
      )}
    </div>
  );
}

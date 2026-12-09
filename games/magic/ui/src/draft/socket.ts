/*
 * A draft driven by a server, over socket.io.
 *
 * It produces what `fixtures.ts` does, a `DraftView` payload, so
 * `DraftScreen` cannot tell which one is driving it: the property the fixture
 * lane was built to preserve.
 *
 * ## Time
 *
 * The next view arrives later, or not at all, and `applyPick` only emits. That
 * is absorbed by the screen that drives this (`PodScreen.tsx`), not in
 * `DraftScreen`'s props: the screen still takes a `TableState` and an `onPick`.
 *
 * ## The base path, which is the failure nobody can read
 *
 * The browser is at `hadoku.me/cardtable/`. The edge strips `/cardtable` before
 * the server sees anything, so the server's socket.io endpoint is the default
 * `/socket.io/` — but the CLIENT must ask for `/cardtable/socket.io/` or the
 * edge routes the handshake somewhere that is not this app. A wrong path here
 * is a blank page and a 404 in a console nobody is looking at, which is exactly
 * what the kernel's boot check (`@hadoku/service-kernel/http`'s `checkBundle`) was written about. `socketPath()` derives
 * it from `import.meta.env.BASE_URL`, which `vite.config.ts` sets to
 * `/cardtable/`, so the prefix is declared once.
 *
 * ## Sequencing: `classifySeq`, and the duplicate rule in particular
 *
 * Every inbound envelope is classified against the last one applied. `ok`
 * applies, `gap` asks for a resync, `epoch-change` discards local state and
 * refetches — and `duplicate` DROPS, silently, without asking for anything.
 * That last one is not an optimisation. Retransmits arrive in bursts, so a
 * client that resynced on "anything that isn't ok" would answer a burst with a
 * request storm, aimed at the server that is already struggling enough to be
 * retransmitting. `needsResync(verdict)` is the helper that gets this right;
 * `verdict !== 'ok'` is the bug it exists to prevent, and it is never spelled
 * that way in this file.
 *
 * ## A gap is only a loss in a delta stream
 *
 * `classifySeq` models a delta stream, where a skipped seq is missing
 * information. An update marked `carries: 'full-state'` is not a delta: it is
 * the whole table, and the seqs it skipped are superseded by it. So a `gap`
 * verdict on one is still counted — `classifySeq` is not overruled about what
 * happened — but the envelope is applied rather than dropped for a resync.
 * The room sends exactly that after every pick, because the bots behind a
 * human pick move `seq` by several in one step; before this the recovery path
 * was the normal path, one resync per round.
 *
 * `epoch-change` is NOT bridged, whatever the envelope says: a different room
 * incarnation still discards everything local and refetches. And an unmarked
 * (or `delta`) update with a gap still resyncs exactly as before.
 */

import type { PickOptions } from './table.ts';
import {
  DRAFT_CHANNEL,
  asSeqCursor,
  carriesView,
  cursorOf,
  joinDraft,
  leaveDraft,
  pickCard,
  answerAsk,
  useCard,
  resyncRequest,
  watchDraft,
  leanDraft,
  safeParseServerMessage,
  type CubeMeta,
  type DraftStateMessage,
  type DraftUpdateMessage,
  type DraftView,
  type ValidationFailure,
  type WireCursor,
  type WireError,
} from '@hadoku/shared';
import { classifySeq, needsResync, type SeqVerdict } from '@wolffm/rooms-protocol';

import type { ConnectionFacts } from '@hadoku/game-ui/components/connection-state.ts';
import { defaultSocketPath, openSocket, socketOptions } from '@hadoku/game-ui/room/socket-options.ts';
import { withSettledTabId } from '@hadoku/game-ui/room/tab-id.ts';
import { trackConnection, type TrackedConnection } from '@hadoku/game-ui/track-connection.ts';

/**
 * The transport seam.
 *
 * Three methods, which is all socket.io is used for here. The driver is tested
 * against a stub implementing exactly this — there is no server to talk to
 * while this is being written, and testing socket.io is not our job anyway.
 * What is our job is the dispatch, and the dispatch is above this line.
 */
export interface DraftTransport {
  on(event: string, handler: (payload: unknown) => void): void;
  emit(event: string, payload: unknown): void;
  disconnect(): void;
}

/** Counters, so the sequencing rules can be asserted rather than believed. */
export interface SocketStats {
  /** Envelopes whose payload was applied. */
  applied: number;
  /** Dropped as already-seen. These must NEVER produce a resync. */
  duplicatesDropped: number;
  /** `gap` verdicts, whether or not they cost a resync. */
  gaps: number;
  /** Of those, the ones a full-state envelope carried across with no request. */
  gapsBridged: number;
  epochChanges: number;
  /** Resync requests actually put on the wire. The number the tests assert. */
  resyncsRequested: number;
  /** Rejections received from the server. */
  rejected: number;
  /** Envelopes that did not parse. Counted, never applied. */
  invalid: number;
}

export interface SocketDraft {
  readonly draftId: string;
  /** The seat this spectator asked to watch, asked again on a reconnect; null for the server's default. */
  watching: number | null;
  /** The last payload applied, or null before the first snapshot. */
  view: DraftView | null;
  /**
   * Whether `view` arrived whole — a snapshot, which answers a join, a rejoin
   * or a watch — rather than as the draft's next step seen live. The pod moves
   * only on a step: a table that arrives whole is drawn as it stands.
   */
  arrivedWhole: boolean;
  /** Where we are in the stream. Null means "nothing applied yet". */
  cursor: WireCursor | null;
  /** What the server said this draft is being drafted from, if it said. */
  cube: CubeMeta | null;
  /** The most recent rejection. Cleared when a payload applies. */
  lastError: WireError | null;
  /** The room is gone: its join refused (`unknown-draft`) and the room read says so too. Left, and never joined again. */
  gone: boolean;
  /** Why the most recent malformed envelope was refused. */
  lastInvalid: ValidationFailure[] | null;
  /** The verdict on the most recent envelope. Diagnostic. */
  lastVerdict: SeqVerdict | null;
  /** Connected, ever connected, a planned restart's drop, and the joins made, re-joins included. */
  connection: TrackedConnection;
  stats: SocketStats;
  /** Bumped on every observable change, so React has something to key on. */
  revision: number;
  /* Internals. */
  transport: DraftTransport;
  roomGone: (() => Promise<boolean>) | null;
  resyncPending: boolean;
  onChange: ((draft: SocketDraft) => void) | null;
  /**
   * `stats.applied` as it stood when the most recent RE-join went out.
   *
   * For the connection banner, and a sample rather than a new fact:
   * `stats.applied - appliedAtLastJoin` is "has anything arrived since we
   * came back", which no single existing counter answers and which is the
   * difference between telling a player "reconnected, waiting" and
   * "reconnected, you are back". See `connectionState`. Zero until a reconnect.
   */
  appliedAtLastJoin: number;
  /** The lean waiting out {@link LEAN_DEBOUNCE_MS}, and the last one sent (`leanOn`). */
  lean: { pending: string | null; sent: string | null; timer: ReturnType<typeof setTimeout> | null };
}

export interface SocketDraftOptions {
  draftId: string;
  /** Defaults to a real socket.io connection. Tests pass a stub. */
  transport?: DraftTransport;
  /** Called after every observable change. */
  onChange?: (draft: SocketDraft) => void;
  /** Whether the room is gone, asked when a join is refused as `unknown-draft`; absent, a refusal only shows. */
  roomGone?: () => Promise<boolean>;
}

/**
 * A real socket.io connection, same origin.
 *
 * Same origin on purpose: the app is served by the very server it talks to,
 * behind the friend gate, and a cross-origin socket would need the gate's
 * headers carried by hand.
 */
function socketIoTransport(path: string = defaultSocketPath()): DraftTransport {
  const socket = openSocket(socketOptions(path));

  // socket.io's event map is typed for apps that declare their events to it.
  // Ours are declared in `@hadoku/shared` and validated with Zod on arrival, so
  // the honest static type for a payload here is `unknown`.
  const raw = socket as unknown as {
    on(event: string, handler: (payload?: unknown) => void): void;
    emit(event: string, payload: unknown): void;
    disconnect(): void;
  };

  return {
    on: (event, handler) => {
      raw.on(event, (payload) => {
        handler(payload);
      });
    },
    emit: (event, payload) => {
      raw.emit(event, payload);
    },
    disconnect: () => {
      raw.disconnect();
    },
  };
}

/* ── The driver ──────────────────────────────────────────────────────── */

function emptyStats(): SocketStats {
  return {
    applied: 0,
    duplicatesDropped: 0,
    gaps: 0,
    gapsBridged: 0,
    epochChanges: 0,
    resyncsRequested: 0,
    rejected: 0,
    invalid: 0,
  };
}

function notify(draft: SocketDraft): void {
  draft.revision += 1;
  draft.onChange?.(draft);
}

function send(draft: SocketDraft, message: unknown): void {
  draft.transport.emit(DRAFT_CHANNEL.clientToServer, message);
}

/**
 * Connect, join, and start listening.
 *
 * The join goes out immediately — socket.io buffers an emit made before the
 * handshake completes — and again on any RECONNECT, which is what returns a
 * refreshed browser to its seat. The first `connect` event is not a re-join:
 * the buffered one already covered it, and joining twice would have the server
 * answer with two snapshots for no reason.
 */
export function startDraft(options: SocketDraftOptions): SocketDraft {
  const transport = options.transport ?? socketIoTransport();
  const draft: SocketDraft = {
    draftId: options.draftId,
    view: null,
    arrivedWhole: false,
    cursor: null,
    cube: null,
    lastError: null,
    gone: false,
    lastInvalid: null,
    lastVerdict: null,
    connection: trackConnection(transport, {
      // A reconnect means the server may have missed our whole session. Ask to
      // be seated again; its answer is a full snapshot, which re-baselines the
      // cursor without a resync request.
      onRejoin: () => {
        if (draft.gone) return;
        draft.resyncPending = false;
        // Sampled BEFORE the join goes out, so the snapshot that answers it is
        // counted as "arrived since we came back".
        draft.appliedAtLastJoin = draft.stats.applied;
        withSettledTabId((tabId) => {
          send(draft, joinDraft(draft.draftId, tabId));
          if (draft.watching !== null) send(draft, watchDraft(draft.draftId, draft.watching));
          // A restarted server kept no lean: say it again.
          if (draft.lean.sent !== null) send(draft, leanDraft(draft.draftId, draft.lean.sent));
        });
      },
    }),
    stats: emptyStats(),
    revision: 0,
    transport,
    roomGone: options.roomGone ?? null,
    resyncPending: false,
    onChange: options.onChange ?? null,
    appliedAtLastJoin: 0,
    lean: { pending: null, sent: null, timer: null },
    watching: null,
  };

  draft.transport.on(DRAFT_CHANNEL.serverToClient, (payload) => {
    ingest(draft, payload);
  });
  draft.connection.subscribe(() => notify(draft));

  withSettledTabId((tabId) => send(draft, joinDraft(draft.draftId, tabId)));
  return draft;
}

/**
 * Take a card.
 *
 * Emits and returns; the new state arrives as an envelope. `DraftScreen`
 * already shows the pick as pending until a payload lands (see `table.ts`), so
 * the round trip is visible rather than papered over with a guess about what
 * the next pack will be. Returns the same handle.
 */
export function applyPick(draft: SocketDraft, cardId: string, options?: PickOptions): SocketDraft {
  send(draft, pickCard(draft.draftId, cardId, options));
  return draft;
}

/** Answer a question a card asked this seat. The new state arrives as an envelope. */
export function applyAnswer(draft: SocketDraft, askId: number, choice: string): SocketDraft {
  send(draft, answerAsk(draft.draftId, askId, choice));
  return draft;
}

/** Use one of the seat's own face-up cards now. The new state arrives as an envelope. */
export function applyUse(draft: SocketDraft, withCard: string, target?: string): SocketDraft {
  send(draft, useCard(draft.draftId, withCard, target));
  return draft;
}

/** How long the pointer settles on a card before the server is told: a sweep across the fan is one lean. */
export const LEAN_DEBOUNCE_MS = 150;

/**
 * The card this drafter would take now (`LeanDraftSchema`): the server takes
 * it if their pick's time runs out. Debounced, and only a change is sent.
 */
export function leanOn(draft: SocketDraft, cardId: string | null): SocketDraft {
  const lean = draft.lean;
  lean.pending = cardId;
  if (lean.timer !== null) clearTimeout(lean.timer);
  lean.timer = setTimeout(() => {
    lean.timer = null;
    if (lean.pending === lean.sent) return;
    lean.sent = lean.pending;
    send(draft, leanDraft(draft.draftId, lean.sent));
  }, LEAN_DEBOUNCE_MS);
  return draft;
}

/** Watch this seat's pack and picks — a spectator's choice; a drafter's view stays their own seat. */
export function watchSeat(draft: SocketDraft, seatId: number): SocketDraft {
  draft.watching = seatId;
  send(draft, watchDraft(draft.draftId, seatId));
  return draft;
}

/**
 * Whether this seat's draft is over: the server says so (`DraftView.complete`), and nothing else does — a
 * pool's size does not, with a format's burns or a card that changes the draft. A spectator gets `false`.
 */
export function isComplete(draft: SocketDraft): boolean {
  const view = draft.view;
  return view !== null && view.viewer.kind === 'seat' && view.complete === true;
}

/** Which cube, if the server named one. */
export function cubeName(draft: SocketDraft): string | null {
  return draft.cube?.name ?? null;
}

/** The seat this client is sitting in, or null while spectating or waiting. */
export function mySeat(draft: SocketDraft): number | null {
  const view = draft.view;
  if (view === null || view.viewer.kind !== 'seat') return null;
  return view.viewer.seatId;
}

/**
 * The driver's own account of what its connection is doing.
 *
 * Every field is read straight off the handle — this adds no state, it only
 * puts the ones `connectionState` needs in one place so a component never has to
 * reach into `stats` itself.
 */
export function connectionFacts(draft: SocketDraft): ConnectionFacts {
  return {
    connected: draft.connection.connected,
    everConnected: draft.connection.everConnected,
    serverUpdating: draft.connection.serverUpdating,
    joins: draft.connection.joins,
    applied: draft.stats.applied,
    appliedAtLastJoin: draft.appliedAtLastJoin,
    resyncPending: draft.resyncPending,
    seatId: mySeat(draft),
    lastVerdict: draft.lastVerdict,
  };
}

/** Leave the draft and hang up. The seat reservation TTL decides the rest. */
export function closeDraft(draft: SocketDraft): void {
  if (draft.lean.timer !== null) clearTimeout(draft.lean.timer);
  draft.lean.timer = null;
  send(draft, leaveDraft(draft.draftId));
  draft.transport.disconnect();
  notify(draft);
}

/** A join refused for a room the room's own read no longer has either: left for good. */
async function leaveIfGone(draft: SocketDraft): Promise<void> {
  if (draft.gone || draft.roomGone === null || !(await draft.roomGone())) return;
  draft.gone = true;
  closeDraft(draft);
}

/* ── Inbound ─────────────────────────────────────────────────────────── */

function adopt(draft: SocketDraft, msg: DraftStateMessage | DraftUpdateMessage): void {
  draft.view = msg.view;
  draft.arrivedWhole = msg.type === 'state';
  draft.cursor = cursorOf(msg.view);
  draft.lastError = null;
  draft.lastInvalid = null;
  draft.resyncPending = false;
  if (msg.type === 'state' && msg.cube !== undefined) draft.cube = msg.cube;
  draft.stats.applied += 1;
}

/** Throw away everything local. Only an epoch change justifies this. */
function discardLocal(draft: SocketDraft): void {
  draft.view = null;
  draft.cursor = null;
  draft.cube = null;
}

/**
 * Ask for the whole state, at most once per outstanding request.
 *
 * The in-flight guard is a second line of defence behind the duplicate rule: a
 * long gap can produce several out-of-order envelopes in a row, and one resync
 * answers all of them. It clears when a payload applies, so a lost request is
 * retried by the next envelope rather than never.
 */
function requestResync(draft: SocketDraft): void {
  if (draft.resyncPending) return;
  draft.resyncPending = true;
  draft.stats.resyncsRequested += 1;
  send(draft, resyncRequest(draft.draftId, draft.cursor));
}

/**
 * One inbound envelope.
 *
 * Exported because this, not socket.io, is the thing worth testing: hand it
 * envelopes in any order and the driver has to behave.
 */
/** Whether a payload shows a watcher a different seat than the one on screen. */
function watchesAnother(shown: DraftView | null, next: DraftView): boolean {
  if (next.viewer.kind !== 'watcher') return false;
  return shown?.viewer.kind !== 'watcher' || shown.viewer.seatId !== next.viewer.seatId;
}

/**
 * The same moment with another pick timer: one turned on or off, or its speed changed, mid-draft. No card
 * moved, so the server sends the table again at the same seq (`room/socket.ts` `resync`). The time left
 * differs on every send, so only the timer's length and presence count.
 */
function retimed(shown: DraftView | null, next: DraftView): boolean {
  const timerOf = (view: DraftView | null): number | null => (view?.viewer.kind === 'seat' ? (view.viewer.timer?.totalMs ?? null) : null);
  return next.viewer.kind === 'seat' && timerOf(shown) !== timerOf(next);
}

export function ingest(draft: SocketDraft, raw: unknown): void {
  const parsed = safeParseServerMessage(raw);
  if (!parsed.ok) {
    // Junk, or a payload that broke a payload rule — a leaked seat, an image
    // URL. Counted and kept for display, never applied. The server is not
    // trusted more than a fixture is.
    draft.stats.invalid += 1;
    draft.lastInvalid = parsed.errors;
    notify(draft);
    return;
  }

  const msg = parsed.value;
  const verdict = classifySeq(draft.cursor, asSeqCursor(msg.cursor));
  draft.lastVerdict = verdict;

  if (!carriesView(msg)) {
    // A rejection carries a cursor so one handler can classify every envelope,
    // but it does not ADVANCE the stream — it is stamped with the state it was
    // evaluated against. So it is surfaced and the stream is left alone. In
    // particular it never asks for a resync: an error that did would let a
    // rate-limited client answer its own rate limit with more traffic.
    draft.lastError = msg.error;
    draft.stats.rejected += 1;
    notify(draft);
    // A draft room that still exists refuses too (not started, not a draft): only the room's own read says gone.
    if (msg.error.code === 'unknown-draft') void leaveIfGone(draft);
    return;
  }

  const sameMoment = msg.type === 'state' && draft.cursor?.epoch === msg.cursor.epoch && draft.cursor.seq === msg.cursor.seq;
  const rewatch = sameMoment && (watchesAnother(draft.view, msg.view) || retimed(draft.view, msg.view));
  if (verdict === 'duplicate' && !rewatch) {
    // Drop. No resync, and no clobbering newer state with an older snapshot.
    // Except the same moment of the draft seen anew: the answer to a `watch`
    // (over another drafter's shoulder), or a pick timer turned on or off.
    draft.stats.duplicatesDropped += 1;
    notify(draft);
    return;
  }

  if (verdict === 'epoch-change') {
    // A different draft incarnation. Everything local is about a draft that no
    // longer exists, including the cursor, so comparing sequence numbers to it
    // is meaningless — discard first, then refetch.
    draft.stats.epochChanges += 1;
    discardLocal(draft);
  } else if (verdict === 'gap') {
    draft.stats.gaps += 1;
  }

  if (msg.type === 'state') {
    // A snapshot IS the baseline, whatever the verdict said — see
    // `resync.d.ts`: a client that has missed everything is established by its
    // snapshot, not by another request. Answering a snapshot with a resync is
    // how a loop starts.
    adopt(draft, msg);
    notify(draft);
    return;
  }

  if (verdict === 'gap' && msg.carries === 'full-state') {
    // The whole table, so the skipped seqs are superseded, not lost. Only a
    // gap is bridged this way — an epoch change fell through to the resync
    // below, because a restarted room is not made safe by a complete payload.
    draft.stats.gapsBridged += 1;
    adopt(draft, msg);
    notify(draft);
    return;
  }

  if (needsResync(verdict)) {
    requestResync(draft);
    notify(draft);
    return;
  }

  adopt(draft, msg);
  notify(draft);
}

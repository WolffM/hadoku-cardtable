/*
 * A live match's connection: the send queue, the join and its retries, the resync and its guard, the
 * reload for a newer server, and the order of what comes in. It never loads the driver (`./match.ts`):
 * what it needs of it is the {@link MatchDriver} handed over once per board ({@link connectMatch}).
 *
 * ## Sequencing: `classifySeq`, the same four answers as the draft
 *
 *  - `ok` — the next frame. Apply it and advance the cursor.
 *  - `duplicate` — already seen. DROP, and ask for nothing. Retransmits come in
 *    bursts; a client that resynced on "anything that isn't ok" answers a burst
 *    with a request storm. `needsResync` is what gets this right, and
 *    `verdict !== 'ok'` is never spelled in this file.
 *  - `gap` — frames were missed. The state channel is a delta stream, so this
 *    frame cannot be folded onto what we hold. Drop it and resync.
 *  - `epoch-change` — the match process restarted. Everything local is about a
 *    process that no longer exists: discard it, then refetch.
 *
 * While a snapshot is in flight (the join, or a resync) inbound frames are
 * BUFFERED, not classified: the cursor they would be compared against is about
 * to be replaced. When the snapshot lands the buffer is replayed through the
 * same rules, so a frame the snapshot already covers comes out `duplicate` and
 * is dropped, and one that follows it comes out `ok`.
 */

import { asSeqCursor, ServerBuildSchema, type Placement } from '@hadoku/shared';
import { CHECKED_ACTS, safeParseServerFrame, type ClientAbort, type ServerFrame } from '@hadoku/forge-wire';
import { classifySeq, needsResync } from '@wolffm/rooms-protocol';
import { trackConnection } from '@hadoku/game-ui/track-connection.ts';
import { withSettledTabId } from '@hadoku/game-ui/room/tab-id.ts';
import { serverReleaseIsNewer, unreadableMeansStale } from '@hadoku/game-ui/stale-build.ts';
import { abortFrame, MATCH_EVENTS, parseMatchAck, parseServerEnvelope, type ClientEnvelope, type MatchRequest, type MatchSnapshot, type ServerEnvelope, type TransportIssue } from './transport.ts';
import { connectionFacts, drops, invalidFacts, reportConnecting, reporters, reportRejoin } from './match-reports.ts';
import type { LiveMatch, LiveMatchOptions, StaleBuildReload } from './match-types.ts';

/** What the connection asks of the driver: the board's own reactions to what the stream did. */
export interface MatchDriver {
  notify(match: LiveMatch): void;
  refuseInput(match: LiveMatch, errors: TransportIssue[]): void;
  adoptSnapshot(match: LiveMatch, snapshot: MatchSnapshot): void;
  discardLocal(match: LiveMatch): void;
}

/** Boards `closeMatch` has closed: a join still on its way to one is not sent, and its answer, or its timeout, changes nothing. */
export const closedMatches = new WeakSet<LiveMatch>();
/** Each standalone board's way to reload for a newer server. */
const staleBuilds = new WeakMap<LiveMatch, StaleBuildReload>();

/** Each board's driver, handed over once ({@link connectMatch}). */
const drivers = new WeakMap<LiveMatch, MatchDriver>();
const notify = (match: LiveMatch): void => drivers.get(match)!.notify(match);
const refuseInput = (match: LiveMatch, errors: TransportIssue[]): void => drivers.get(match)!.refuseInput(match, errors);
const adoptSnapshot = (match: LiveMatch, snapshot: MatchSnapshot): void => drivers.get(match)!.adoptSnapshot(match, snapshot);
const discardLocal = (match: LiveMatch): void => drivers.get(match)!.discardLocal(match);

/**
 * `match`'s connection, driven by `driver`. The join goes out at once (socket.io buffers an emit made before the
 * handshake) and again on every RE-connect, which is what returns a refreshed
 * browser to its seat. The first `connect` is not a re-join — joining twice
 * would fetch two snapshots for nothing. Same rule as the draft's driver.
 */
export function connectMatch(match: LiveMatch, options: LiveMatchOptions, driver: MatchDriver): void {
  drivers.set(match, driver);
  if (options.staleBuild !== undefined) staleBuilds.set(match, options.staleBuild);
  match.transport.on(MATCH_EVENTS.build, (payload) => {
    const parsed = ServerBuildSchema.safeParse(payload);
    if (!parsed.success) return;
    match.serverBuild = parsed.data.build;
    const stale = staleBuilds.get(match);
    if (stale !== undefined && serverReleaseIsNewer(stale.page, parsed.data.build)) reloadForServer(match, 'newer-release');
  });

  const connection = trackConnection(match.transport, {
    // A planned restart's drop ended by the socket coming back: the rejoin reads as updating until it is answered.
    onRejoin: () => {
      if (!match.awaitingSnapshot) match.rejoin = { updating: connection.backFromRestart };
      else if (match.rejoin !== null && connection.backFromRestart) match.rejoin.updating = true;
    },
  });
  let wasConnected = false;
  connection.subscribe(() => {
    const back = connection.connected && !wasConnected;
    const lost = wasConnected && !connection.connected;
    wasConnected = connection.connected;
    Object.assign(match, { connected: connection.connected, everConnected: connection.everConnected, serverUpdating: connection.serverUpdating });
    const drop = drops.get(match);
    if (back && drop !== undefined && drop.back === null) drop.back = Date.now();
    // A reconnect re-joins, and so does a first connect whose first join timed out before it.
    if (back && (connection.joins > 1 || match.stats.snapshots === 0)) fetchSnapshot(match, 'join');
    if (lost) {
      drops.set(match, { reason: connection.dropReason ?? '', at: Date.now(), back: null });
      if (match.stats.snapshots === 0) options.report?.('disconnected', { reason: connection.dropReason, ...connectionFacts(match) });
    }
    notify(match);
  });

  if (options.report !== undefined) reportConnecting(match, options.report);

  fetchSnapshot(match, 'join');
}

export function send(match: LiveMatch, frame: ClientEnvelope['frame'], placement?: Placement): void {
  // A reply or an abort settles its ask: one answer per callId leaves this client.
  if (frame.kind !== 'act') match.settled.add(frame.callId);
  // An act names the input of the window it was made on: one Forge has moved past is dropped, never applied to the next.
  const input = frame.kind === 'act' && CHECKED_ACTS.has(frame.method) && match.inputId !== null ? { input: match.inputId } : {};
  const envelope: ClientEnvelope = { matchId: match.matchId, frame, ...(placement === undefined ? {} : { placement }), ...input };
  if (frame.kind === 'act' && !match.connected) {
    match.heldActs.push(envelope);
    return;
  }
  match.transport.emit(MATCH_EVENTS.clientToServer, envelope);
}

/** The acts held while the socket was down ({@link LiveMatch.heldActs}), now that the seat is joined again. */
function sendHeldActs(match: LiveMatch): void {
  const held = match.heldActs;
  match.heldActs = [];
  for (const envelope of held) match.transport.emit(MATCH_EVENTS.clientToServer, envelope);
}

/** A payload addressed to another match: refused, naming both. */
export function otherMatch(match: LiveMatch, what: string, matchId: string): void {
  refuseInput(match, [{ path: '$.matchId', message: `${what} for match ${matchId}, not ${match.matchId}` }]);
}

export function sendAbort(match: LiveMatch, callId: string, reason: ClientAbort['reason'], detail: string): void {
  send(match, abortFrame(callId, reason, detail));
  match.stats.aborts += 1;
}

/* ── Snapshots ───────────────────────────────────────────────────────── */

/**
 * How many resyncs in a row may go by with no frame applied between them.
 *
 * A healthy server needs one: the snapshot re-baselines the cursor and the
 * next frame is `ok`. A server whose snapshot cursor lags its own stream would
 * answer every resync with a state that the very next frame gaps from again —
 * a loop paced by round trips that never ends and never shows the player
 * anything. This stops it after a few, and says why on screen.
 */
export const MAX_RESYNCS_WITHOUT_PROGRESS = 3;
/** Joins sent again on a live socket after one went unanswered: a minute, at the default ack timeout. */
const MAX_JOIN_RETRIES = 5;
/** What the server answers a resync from a socket that has not joined (`games/magic/server/src/play/socket.ts` `snapshotFor`). */
const NOT_JOINED = 'not-joined';

/**
 * `forge:join` or `forge:resync`, at most one in flight.
 *
 * The in-flight guard is the second line of defence behind the duplicate rule:
 * a long gap produces several out-of-order frames in a row, and one snapshot
 * answers all of them.
 */
function fetchSnapshot(match: LiveMatch, kind: 'join' | 'resync'): void {
  if (match.awaitingSnapshot || match.reloading || closedMatches.has(match)) return;
  if (kind === 'join' && match.tabId === null) {
    withSettledTabId((tabId) => {
      match.tabId = tabId;
      fetchSnapshot(match, 'join');
    });
    return;
  }
  if (kind === 'resync') {
    if (match.resyncsWithoutProgress >= MAX_RESYNCS_WITHOUT_PROGRESS) {
      // Every resync since the last snapshot was refused unread, or each one landed and the stream gapped from it again.
      match.lastError =
        match.lastInvalid !== null
          ? `stopped after ${MAX_RESYNCS_WITHOUT_PROGRESS} resyncs in a row: this page could not read what the server (${match.serverBuild ?? 'build unknown'}) sent`
          : `stopped after ${MAX_RESYNCS_WITHOUT_PROGRESS} resyncs in a row that did not catch up — the server's snapshot cursor is behind its own stream`;
      return;
    }
    match.resyncsWithoutProgress += 1;
    match.stats.resyncsRequested += 1;
  } else {
    // A join starts over, so it also clears a tripped resync guard.
    match.resyncsWithoutProgress = 0;
    match.stats.joins += 1;
  }
  match.awaitingSnapshot = true;

  const event = kind === 'join' ? MATCH_EVENTS.join : MATCH_EVENTS.resync;
  const request: MatchRequest = kind === 'join' && match.tabId !== null ? { matchId: match.matchId, tabId: match.tabId } : { matchId: match.matchId };
  match.transport.request(event, request, (err, response) => {
    match.awaitingSnapshot = false;
    if (closedMatches.has(match)) return;
    const rejoin = kind === 'join' ? match.rejoin : null;
    if (kind === 'join') match.rejoin = null;
    if (err !== null) {
      // Unanswered on a live socket: a restarted server holds a join until it has adopted the match,
      // and a request sent on a socket since dropped is lost. Nothing else asks again — a connect
      // that found this one waiting sent none — so this does. A socket that is down asks on connect.
      if (match.connected && match.joinRetries < MAX_JOIN_RETRIES) {
        match.joinRetries += 1;
        match.rejoin = rejoin;
        fetchSnapshot(match, 'join');
        return;
      }
      snapshotFailed(match, `${event} was not answered: ${err.message}`);
      return;
    }
    match.joinRetries = 0;
    const ack = parseMatchAck(response);
    if (!ack.ok) {
      refuseInput(match, ack.errors);
      if (reloadIfUnreadable(match)) return;
      snapshotFailed(match, `${event} was answered with something that is not a snapshot`);
      return;
    }
    if ('error' in ack.value) {
      // A resync carried by a reconnect's new socket, which has not joined yet: it joins.
      if (kind === 'resync' && ack.value.error === NOT_JOINED && match.connected) {
        fetchSnapshot(match, 'join');
        return;
      }
      snapshotFailed(match, `${event} was refused: ${ack.value.error}`);
      return;
    }
    if (kind === 'join') {
      match.settled.clear();
      reportRejoin(match);
    }
    adoptSnapshot(match, ack.value);
    if (kind === 'join') sendHeldActs(match);
  });
}

/**
 * A failed snapshot drops the buffer rather than replaying it: replaying would
 * re-trigger the resync that just failed, in a loop paced by the server's own
 * errors. The next live frame is what tries again.
 */
export function snapshotFailed(match: LiveMatch, why: string): void {
  reporters.get(match)?.('snapshot-failed', { why, ...connectionFacts(match), ...invalidFacts(match) });
  match.lastError = why;
  match.buffer = [];
  notify(match);
}

/**
 * The page reloads for the server's build: once per build per tab (`StaleBuildReload.claim`), told
 * to the server first over HTTP, which outlives the page. False when this board has no way to reload
 * or the tab already reloaded for that build, and the caller goes on as it would have.
 */
function reloadForServer(match: LiveMatch, cause: 'newer-release' | 'unreadable'): boolean {
  if (match.reloading) return true;
  const stale = staleBuilds.get(match);
  const target = match.serverBuild ?? 'unknown';
  if (stale === undefined || !stale.claim(target)) return false;
  match.reloading = true;
  match.buffer = [];
  reporters.get(match)?.('stale-build-reload', { page: stale.page, server: target, cause, ...connectionFacts(match), ...invalidFacts(match) });
  stale.reload();
  notify(match);
  return true;
}

/** A frame or ack this page could not read: a reload, when the server's build may be one this page predates. */
function reloadIfUnreadable(match: LiveMatch): boolean {
  const stale = staleBuilds.get(match);
  return stale !== undefined && unreadableMeansStale(stale.page, match.serverBuild) && reloadForServer(match, 'unreadable');
}

/* ── Inbound ─────────────────────────────────────────────────────────── */

/** An ask that failed to parse still has to be answered, if it can be addressed. */
function callIdOf(frame: unknown): string | null {
  if (typeof frame !== 'object' || frame === null) return null;
  const f = frame as { kind?: unknown; callId?: unknown };
  return f.kind === 'ask' && typeof f.callId === 'string' && f.callId !== '' ? f.callId : null;
}

/**
 * One inbound `forge:s2c` payload in its place in the stream: the frame to deliver and its envelope once
 * it is the next one and reads; null when it was buffered, dropped, refused or asked for a resync.
 */
export function sequence(match: LiveMatch, raw: unknown): { envelope: ServerEnvelope; frame: ServerFrame } | null {
  if (match.reloading) return null;
  if (match.awaitingSnapshot) {
    match.buffer.push(raw);
    match.stats.buffered += 1;
    return null;
  }

  const envelope = parseServerEnvelope(raw);
  if (!envelope.ok) {
    // No cursor we can trust, so no position in the stream: counted, dropped.
    refuseInput(match, envelope.errors);
    return null;
  }
  const { matchId, cursor, frame: rawFrame } = envelope.value;
  if (matchId !== match.matchId) {
    otherMatch(match, 'a frame', matchId);
    return null;
  }

  const verdict = classifySeq(match.cursor === null ? null : asSeqCursor(match.cursor), asSeqCursor(cursor));
  match.lastVerdict = verdict;

  if (verdict === 'duplicate') {
    // Drop. No resync, and no re-applying a delta we already folded.
    match.stats.duplicatesDropped += 1;
    notify(match);
    return null;
  }
  if (verdict === 'epoch-change') {
    // A different match process. The cursor is meaningless across epochs, and
    // so is every object we hold — discard first, then refetch.
    match.stats.epochChanges += 1;
    discardLocal(match);
  } else if (verdict === 'gap') {
    match.stats.gaps += 1;
  }
  if (needsResync(verdict)) {
    fetchSnapshot(match, 'resync');
    notify(match);
    return null;
  }

  const parsed = safeParseServerFrame(rawFrame);
  if (!parsed.ok) {
    // Its position is known and its content is not, so the state we hold is
    // now behind the server's. Do NOT advance the cursor; resync. An ask that
    // cannot be read is still answered, or Forge waits on it forever.
    refuseInput(match, parsed.errors);
    // A newer server's: the ask is re-sent to the reloaded page, so it is not refused here.
    if (reloadIfUnreadable(match)) return null;
    const callId = callIdOf(rawFrame);
    if (callId !== null) sendAbort(match, callId, 'unsupported', 'the ask did not parse on this client');
    fetchSnapshot(match, 'resync');
    notify(match);
    return null;
  }

  match.cursor = cursor;
  match.stats.applied += 1;
  match.resyncsWithoutProgress = 0;
  return { envelope: envelope.value, frame: parsed.value };
}

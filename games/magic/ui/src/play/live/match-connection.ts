/*
 * A live match's connection: what leaves for the server (the send queue, and the acts held while the
 * socket is down) and how the seat gets and keeps its place in the server's stream (the join and its
 * retries, the resync and its guard, the reload for a newer server).
 *
 * It never loads the driver (`./match.ts`, which loads it): what it needs of the driver is the
 * {@link MatchDriver} the driver hands it once per board ({@link connectMatch}).
 */

import { ServerBuildSchema, type Placement } from '@hadoku/shared';
import { CHECKED_ACTS, type ClientAbort } from '@hadoku/forge-wire';
import { trackConnection } from '@hadoku/game-ui/track-connection.ts';
import { withSettledTabId } from '@hadoku/game-ui/room/tab-id.ts';
import { serverReleaseIsNewer, unreadableMeansStale } from '@hadoku/game-ui/stale-build.ts';
import { abortFrame, MATCH_EVENTS, parseMatchAck, type ClientEnvelope, type MatchRequest, type MatchSnapshot, type TransportIssue } from './transport.ts';
import { connectionFacts, drops, invalidFacts, reportConnecting, reporters, reportRejoin } from './match-reports.ts';
import type { LiveMatch, LiveMatchOptions, StaleBuildReload } from './match-types.ts';

/** What the connection asks of the driver: the board's own reactions to what the stream did. */
export interface MatchDriver {
  notify(match: LiveMatch): void;
  refuseInput(match: LiveMatch, errors: TransportIssue[]): void;
  adoptSnapshot(match: LiveMatch, snapshot: MatchSnapshot): void;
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

/**
 * `match`'s connection, driven by `driver`: the server's build heard, the socket tracked, the trouble
 * before a first snapshot reported, and the join sent.
 *
 * The join goes out at once (socket.io buffers an emit made before the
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
export function fetchSnapshot(match: LiveMatch, kind: 'join' | 'resync'): void {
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
export function reloadIfUnreadable(match: LiveMatch): boolean {
  const stale = staleBuilds.get(match);
  return stale !== undefined && unreadableMeansStale(stale.page, match.serverBuild) && reloadForServer(match, 'unreadable');
}

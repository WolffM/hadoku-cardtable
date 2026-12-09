/* What a live board reports about itself, to the server's match log (`reportClient`) and to the page that opened it
 * (`LiveMatchOptions.report`): how its connection went, how long each ask took, and the presses that sent nothing. */

import { CLIENT_EVENT, selfAnswer, type ClientEvent } from '@hadoku/shared';
import type { LiveAsk, LiveMatch, LiveMatchOptions } from './match-types.ts';

/** How long a board may go without its first snapshot before it says so. */
export const NO_SNAPSHOT_REPORT_MS = 10_000;

/** A first connect slower than this is reported: every other board connects in under three seconds. */
export const SLOW_CONNECT_REPORT_MS = 3_000;

/**
 * Whether the page was hidden at any point since this was called. A hidden tab's timers are
 * throttled and a frozen one's sockets wait, so a slow connect in a tab the player left is not one
 * the network or the server made.
 */
function watchHidden(): { ever(): boolean; stop(): void } {
  if (typeof document === 'undefined') return { ever: () => false, stop: () => {} };
  let hidden = document.visibilityState === 'hidden';
  const onChange = (): void => {
    if (document.visibilityState === 'hidden') hidden = true;
  };
  document.addEventListener('visibilitychange', onChange);
  return { ever: () => hidden, stop: () => document.removeEventListener('visibilitychange', onChange) };
}

export const hiddenWatches = new WeakMap<LiveMatch, { stop(): void }>();
/** A socket that cannot connect retries for good: its first few errors are the story. */
const CONNECT_ERRORS_REPORTED = 3;

/** Each board's watchdog, so `closeMatch` can stop it. */
export const watchdogs = new WeakMap<LiveMatch, ReturnType<typeof setTimeout>>();
/** Each board's reporter: `match-connection.ts`'s `snapshotFailed` and `reloadForServer` report through it. */
export const reporters = new WeakMap<LiveMatch, NonNullable<LiveMatchOptions['report']>>();
/**
 * A board's last lost connection — socket.io's reason, when it was lost and, once the socket is
 * back, when — until its rejoin is answered and the board says so in the match log (`connection`).
 */
export const drops = new WeakMap<LiveMatch, { reason: string; at: number; back: number | null }>();

/** What the board knows about its connection, for a report. */
export function connectionFacts(match: LiveMatch): Record<string, unknown> {
  return {
    connected: match.connected,
    everConnected: match.everConnected,
    awaitingSnapshot: match.awaitingSnapshot,
    visibility: typeof document === 'undefined' ? null : document.visibilityState,
    seat: match.seat,
    joins: match.stats.joins,
    snapshots: match.stats.snapshots,
    lastError: match.lastError,
  };
}

/** Trouble before the board has a snapshot, told through `report`: the first connect errors, a slow first connect, no snapshot in time. */
export function reportConnecting(match: LiveMatch, report: NonNullable<LiveMatchOptions['report']>): void {
  reporters.set(match, report);
  let connectErrors = 0;
  match.transport.on('connect_error', (error) => {
    connectErrors += 1;
    if (connectErrors > CONNECT_ERRORS_REPORTED) return;
    report('connect-error', { message: error instanceof Error ? error.message : String(error), attempt: connectErrors, ...connectionFacts(match) });
  });
  const opened = Date.now();
  const hidden = watchHidden();
  hiddenWatches.set(match, hidden);
  let firstConnect = true;
  match.transport.on('connect', () => {
    if (!firstConnect) return;
    firstConnect = false;
    hidden.stop();
    const ms = Date.now() - opened;
    if (ms > SLOW_CONNECT_REPORT_MS) report('slow-connect', { ms, wasHidden: hidden.ever(), connectErrors, ...connectionFacts(match) });
  });
  watchdogs.set(
    match,
    setTimeout(() => {
      if (match.stats.snapshots === 0) report('no-snapshot', { afterMs: NO_SNAPSHOT_REPORT_MS, ...connectionFacts(match) });
    }, NO_SNAPSHOT_REPORT_MS),
  );
}

/** More open clocks than any board holds asks: the oldest goes, so an ask closed elsewhere cannot grow the map. */
const ASK_CLOCKS_KEPT = 32;

/** Start, or keep, `frame`'s clock as it joins the open asks. */
export function startAskClock(match: LiveMatch, callId: string, rx: number | null): void {
  const known = match.askClock.get(callId);
  if (known !== undefined) {
    known.resent += 1;
    return;
  }
  match.askClock.set(callId, { rx, applied: Date.now(), behind: match.asks.length, resent: 0 });
  if (match.askClock.size > ASK_CLOCKS_KEPT) match.askClock.delete(match.askClock.keys().next().value!);
}

/**
 * Client telemetry (`@hadoku/shared`'s `telemetry.ts`): the server writes it into the match's log beside
 * its own events. The one writer of the client-event envelope, so every event names its own match.
 */
export function reportClient(match: Pick<LiveMatch, 'matchId' | 'transport'>, kind: ClientEvent['kind'], data: ClientEvent['data']): void {
  match.transport.emit(CLIENT_EVENT, { matchId: match.matchId, kind, data } satisfies ClientEvent);
}

/**
 * Where an ask's time went, which neither the server's log nor the pacer can say alone. Every ask
 * this seat closes says: `paceMs`, from the socket to the
 * board (the pacer, a resync's buffer); `openMs`, on the board until it closed; `agoMs`, since the
 * socket handed it over — the event's server log time less `agoMs` is when it arrived, on the server's
 * clock, to read against its `ask-forwarded`. `-1` where the frame did not come off a socket.
 */
export function reportAskTiming(match: LiveMatch, ask: LiveAsk, how: 'answered' | 'aborted'): void {
  const clock = match.askClock.get(ask.callId);
  match.askClock.delete(ask.callId);
  if (clock === undefined || match.role === 'watcher') return;
  const now = Date.now();
  reportClient(match, 'info', {
    what: 'ask-timing',
    callId: ask.callId,
    method: ask.method,
    how,
    auto: selfAnswer(ask) !== null,
    paceMs: clock.rx === null ? -1 : clock.applied - clock.rx,
    openMs: now - clock.applied,
    agoMs: clock.rx === null ? -1 : now - clock.rx,
    behind: clock.behind,
    resent: clock.resent,
  });
}

/**
 * A click on a card Forge offers that the gestures layer swallowed (`gestures/install.ts`'s `swallowClick`):
 * the press went to a lift, a cast or an attack instead of the card. Logged, because it sends nothing
 * else and the match log could not say the card was ever pressed. `by`: the branch that claimed it.
 */
export function reportSwallowedClick(match: LiveMatch, cardId: number, by: string): void {
  if (match.role === 'watcher') return;
  reportClient(match, 'info', {
    what: 'click-swallowed',
    card: cardId,
    by,
    selection: match.selectables !== null,
    inSelection: match.selectables?.cards.has(cardId) ?? false,
    asks: match.asks.length,
    prompt: (match.prompt ?? '').split('\n')[0]!.slice(0, 80),
  });
}

/**
 * A rejoin after a lost connection, in the match log: why the last one closed, as socket.io
 * said it (`transport close`, `ping timeout`, `io server disconnect`, …), and how long the board
 * was without one. Sent once the join is answered, so the server holds this socket in the seat.
 */
export function reportRejoin(match: LiveMatch): void {
  const drop = drops.get(match);
  if (drop === undefined) return;
  drops.delete(match);
  reportClient(match, 'connection', { what: 'rejoined', reason: drop.reason.slice(0, 80), downMs: (drop.back ?? Date.now()) - drop.at, joins: match.stats.joins });
}

/** How many of `lastInvalid`'s issues a report carries, and how long each may be: a report is bounded. */
const ISSUES_REPORTED = 4;
const ISSUE_CHARS = 160;

/** Why the last frame or ack was refused, short enough for a report and the server's log line. */
export function invalidFacts(match: LiveMatch): { lastInvalid?: string[] } {
  if (match.lastInvalid === null) return {};
  return { lastInvalid: match.lastInvalid.slice(0, ISSUES_REPORTED).map((i) => `${i.path} ${i.message}`.slice(0, ISSUE_CHARS)) };
}

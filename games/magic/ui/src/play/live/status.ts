/*
 * Where a live match is: one state, and one line for it.
 *
 * The operator, on seeing `forge:join was refused: unknown-match`,
 * `Connected, not seated.` and `Waiting for the game state.` stacked together:
 * *"are these messages coordinated? are they in the right spot? i wonder if it
 * makes sense to show all three."* No — they were three lines for one
 * situation, and two of them were hopeful about a match that was already gone.
 *
 * `liveStatus` is the whole state machine (`LiveStatus`, one name per state). One
 * of them holds, `statusText` gives it one line, and that line is the only one
 * the board draws about where it is. A failure INSIDE a live match (a prompt
 * that would not draw, a resync that never caught up) is not a state, and the
 * board draws `lastError` for it on its own row; in every other state the line
 * has already said what the error was about.
 *
 * A refusal is an **outcome**, not a status, so it outranks every hopeful
 * branch — and `unknown-match` in particular means the match is gone.
 * `isMatchGone` is the seam that decides that.
 *
 * A LIVE match draws no line at all. The operator, 2026-09-27: *"i dont
 * understand what 'turn bar' and 'seat 1 live' are relevant for so i think
 * these should just be deleted."* Every other state keeps its line, and that is
 * not a hedge: in most of them there is no board, so the line is the only thing
 * on the page, and the ones that keep a board (`reconnecting`, `updating`) are
 * a table nobody can act on until the socket is back. `Match gone.` with nothing
 * under it is a player being told what happened.
 *
 * Plain functions of a `LiveMatch`'s connection fields, so they test without a socket or a DOM.
 */
import type { LiveMatch } from './match.ts';

/**
 * The states a live board can be in. Exactly one holds, and exactly one line
 * is drawn for it.
 *
 * The server owns what it says when a match is gone; these names are the client's
 * and never invent the server's text. `unknown-match` is NOT one of them: it is a
 * refusal on the wire, and what it MEANS is `match-gone`.
 */
export type LiveStatus =
  | 'connecting'
  | 'updating'
  | 'reconnecting'
  | 'connected-not-seated'
  | 'seated-waiting-for-state'
  | 'live'
  | 'refused'
  | 'match-gone'
  | 'elsewhere';

/** The refusal that means the match itself is gone, rather than this join. */
const MATCH_GONE_REFUSAL = 'unknown-match';

/**
 * What a player is told when the match they asked for is not there any more —
 * the server's own sentence (`MATCH_GONE_WORDS`, `games/magic/server/src/play/socket.ts`,
 * sent as `message` on the `match-gone` ack).
 *
 * It is held here and not read off the ack because `fetchSnapshot` (`./match-connection.ts`) folds a refused ack
 * into `lastError` as the refusal CODE alone and keeps nothing else of it; until
 * it keeps `message`, this is the same string the server sends, and it is only
 * ever drawn for `unknown-match`, which is the one refusal that carries it.
 */
export const MATCH_GONE_SENTENCE =
  'This match is no longer running on the server — it ended when the server restarted or when Forge stopped. Nothing you did caused it. Start a new match to play again.';

/** `forge:join was refused: unknown-match` → `unknown-match`. */
const REFUSAL = /\bwas refused: (.+)$/;

/**
 * The refusal a `forge:join` / `forge:resync` ack carried, or null.
 *
 * `fetchSnapshot` (`./match-connection.ts`) folds a refused ack into one sentence — the event, then the
 * server's own word — and this is the ONE place the client reads that word back
 * out. Every other `lastError` (an unanswered ack, a snapshot that did not
 * parse, a prompt that would not draw) is not a refusal and does not come back
 * through here.
 */
export function refusalOf(match: LiveMatch): string | null {
  const found = REFUSAL.exec(match.lastError ?? '');
  return found === null ? null : found[1]!;
}

/**
 * **The seam.** Whether the match this board is pointed at is gone.
 *
 * The signal is the refusal word on the join ack, so that is what this reads.
 * Nothing else asks the question — not the board, and nothing in `live.css` —
 * so a gone match told apart on the wire some other way changes this body alone.
 */
export function isMatchGone(match: LiveMatch): boolean {
  return refusalOf(match) === MATCH_GONE_REFUSAL;
}

/**
 * Which state the board is in. The whole machine, in reading order.
 *
 * An outcome outranks a status: a refused join is not "connecting", and a match
 * that is gone is not "not seated" — which is exactly the stack of three the
 * operator was shown. `connecting` covers the handshake whole, socket and join
 * both, because a join in flight with no seat yet is not a state a player can
 * do anything about; `connected-not-seated` is the one that lasts — the socket
 * is up, nothing is in flight, and no seat came back.
 *
 * `reconnecting` is a socket this page HAD and lost — a deploy restarting the
 * server mid-game is the usual one, and the server holds the seat through it.
 * It is not `connecting`: that word is for a page that has never reached the
 * server, and the operator read it over his own open mulligan (2026-10-13).
 * When the server said it was restarting before the drop, the first
 * `QUIET_RECONNECT_MS` of it are `updating` instead (`restart-notice.ts`).
 */
export function liveStatus(match: LiveMatch): LiveStatus {
  if (isMatchGone(match)) return 'match-gone';
  // Before `connected`: the server let this socket go when the newer window took the seat.
  if (match.role === 'elsewhere') return 'elsewhere';
  if (refusalOf(match) !== null) return 'refused';
  if (!match.connected) return !match.everConnected ? 'connecting' : match.serverUpdating ? 'updating' : 'reconnecting';
  // Connected again, and the server has not answered the join: still away from the match.
  if (match.rejoin !== null) return match.rejoin.updating ? 'updating' : 'reconnecting';
  if (match.seat === null) return match.awaitingSnapshot ? 'connecting' : 'connected-not-seated';
  if (match.view === null) return 'seated-waiting-for-state';
  return 'live';
}

/**
 * The one line, in the operator's register: a state, and no prose about it —
 * and **no line at all for a live match** (`null`): `Seat 1, live.` said nothing
 * a player could not see by looking at their own table. Every other state
 * returns a sentence; see the module header.
 */
export function statusText(match: LiveMatch): string | null {
  // Both seated branches are reached only with a seat; the fallback keeps this
  // total rather than asserting.
  const seat = `Seat ${(match.seat ?? 0) + 1}`;
  switch (liveStatus(match)) {
    case 'connecting':
      return 'Connecting…';
    case 'updating':
      return 'Updating…';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'connected-not-seated':
      return 'Connected, not seated.';
    case 'seated-waiting-for-state':
      return `${seat}, waiting for the state.`;
    case 'live':
      return null;
    case 'refused':
      return `Refused: ${refusalOf(match) ?? ''}`;
    case 'match-gone':
      return MATCH_GONE_SENTENCE;
    case 'elsewhere':
      return 'Open in another window.';
  }
}

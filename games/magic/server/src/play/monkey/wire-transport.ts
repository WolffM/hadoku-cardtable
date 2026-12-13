/*
 * The monkey's own socket.io connection — the actual wire protocol a browser
 * tab speaks, never an in-process shortcut. `games/magic/ui/src/play/live/match.ts`
 * already has `socketIoMatchTransport`, but it has no way to carry the
 * identity cookie the e2e stand-in edge (`e2e/edge.ts`) resolves a caller
 * from, so this is that same shape with one more option.
 *
 * Every frame crossing this socket, in both directions, is also handed to
 * `onEnvelope` — the monkey's flag detector taps the real wire traffic there
 * (`flashIncorrectAction`, a loop, a stall) rather than guessing from the
 * client's folded state.
 */

import { mintTabId } from '@wolffm/rooms-protocol';
import { io, type Socket } from 'socket.io-client';

import { socketPath } from '@hadoku/game-ui/room/socket-options.ts';
import { startMatch, type LiveMatch, type MatchTransport, type MatchTrouble } from '../../../../ui/src/play/live/match.ts';
import { DEFAULT_ACK_TIMEOUT_MS } from '../../../../ui/src/play/live/transport.ts';

export interface WireTap {
  /** Every inbound `forge:s2c` envelope, as `match.ts`'s own transport sees it — before it folds anything. */
  onServerFrame?(envelope: unknown): void;
  /** Every outbound client frame this seat sends, on `forge:c2s`. */
  onClientFrame?(payload: unknown): void;
}

export interface SocketTransportOptions {
  url: string;
  path: string;
  /** The e2e stand-in edge's session cookie (`e2e/identities.ts`'s `SESSION_COOKIE=<name>`). */
  cookie: string;
  ackTimeoutMs?: number;
  tap?: WireTap;
}

/** The raw socket, for the caller that needs to close it directly (`closeSocketTransport`). */
const sockets = new WeakMap<MatchTransport, Socket>();

export function closeSocketTransport(transport: MatchTransport): void {
  sockets.get(transport)?.disconnect();
}

export function socketTransport(options: SocketTransportOptions): MatchTransport {
  const socket: Socket = io(options.url, {
    path: options.path,
    transports: ['websocket'],
    extraHeaders: { Cookie: options.cookie },
    reconnection: true,
  });

  const transport: MatchTransport = {
    on: (event, handler) => {
      socket.on(event, (payload?: unknown) => {
        if (event === 'forge:s2c') options.tap?.onServerFrame?.(payload);
        handler(payload);
      });
    },
    emit: (event, payload) => {
      if (event === 'forge:c2s') options.tap?.onClientFrame?.(payload);
      socket.emit(event, payload);
    },
    request: (event, payload, onAck) => {
      socket.timeout(options.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS).emit(event, payload, (err: Error | null, response?: unknown) => {
        onAck(err, response);
      });
    },
    disconnect: () => {
      socket.disconnect();
    },
  };
  sockets.set(transport, socket);
  return transport;
}

/**
 * Whether a frame the seat received refuses something it sent: Forge's own turned-away click. Not the
 * server's `unpayable` flash — that is the server cancelling a cost nothing can pay (e2d49c260), a
 * handled case any player meets by clicking a spell they cannot afford.
 */
export function isRefusal(payload: unknown): boolean {
  const frame = (payload as { frame?: { kind?: string; method?: string; cause?: string } }).frame;
  return frame?.kind === 'notify' && frame.method === 'flashIncorrectAction' && frame.cause !== 'unpayable';
}

/** Forge's wait, as its host composes it (`AbstractGuiGame.updatePromptForAwait`): "Waiting for …" last, under any yield line. */
const WAIT_PROMPT = /(?:^|\n)Waiting for [^\n]*$/;

/**
 * What a frame says about whether this seat's input has ended: `true` for the wait Forge's host composes
 * once the seat's input is over (`SeatGuiOffers.awaitNextInput`, dropped if anything of a later input
 * came first), `false` for a delta or any other prompt (the game moved, or the seat has a window),
 * `null` for a frame that says neither. The newest answer wins: a wait after the delta that gave the seat
 * priority means that priority was passed. Forge sends no delta while its AI thinks, so the seat's view
 * keeps the HasPriority it had before it passed until the AI acts (m-4bf452e03c8e: 60 s, then 107 s).
 */
export function waitSaid(payload: unknown): boolean | null {
  const frame = (payload as { frame?: { kind?: string; method?: string; message?: unknown } }).frame;
  if (frame?.kind !== 'notify') return null;
  if (frame.method === 'applyDelta') return false;
  if (frame.method !== 'showPromptMessage') return null;
  return typeof frame.message === 'string' && WAIT_PROMPT.test(frame.message);
}

/**
 * Whether a board's trouble report means the match cannot go on. Two are a board noting how its
 * connect went while it keeps trying, which a real tab recovers from by itself: `slow-connect` (a
 * first connect over three seconds, `match-reports.ts`'s `SLOW_CONNECT_REPORT_MS`) and `connect-error`
 * (one failed attempt, retried). Ending a match on those threw away healthy games on a loaded claw:
 * all 20 "crashes" in run 43055771453 were `slow-connect`, the socket connected and its snapshot on
 * the way. A connect that never comes good still ends the match, as `no-snapshot` ten seconds in.
 */
export function troubleEndsMatch(what: MatchTrouble): boolean {
  return what !== 'slow-connect' && what !== 'connect-error';
}

/** The trouble that ended a seat's match, as its board reported it. */
export interface SeatCrash {
  what: MatchTrouble;
  detail: Record<string, unknown>;
}

/** One seat on a match, over its own socket. */
export interface Seat {
  match: LiveMatch;
  /** Disconnects the seat's socket. */
  close(): void;
  /** How many of the seat's acts Forge has turned away (`isRefusal`). */
  refusals(): number;
  /** Whether the newest word on this seat's input is Forge's wait (`waitSaid`): its input has ended. */
  waited(): boolean;
  /** The first trouble its board reported that ends the match (`troubleEndsMatch`), or null. */
  crashed(): SeatCrash | null;
}

/**
 * A seat joins `matchId` as a browser tab does: its own socket under `cookie`, and `startMatch` on it.
 * `onWire` sees every frame each way; `onTrouble` every trouble the board reports, ending or not.
 */
export function joinSeat(
  opts: { origin: string; prefix: string },
  matchId: string,
  cookie: string,
  hooks: { onWire?(dir: 's2c' | 'c2s', payload: unknown): void; onTrouble?(what: MatchTrouble, detail: Record<string, unknown>): void } = {},
): Seat {
  let refusals = 0;
  let waited = false;
  let crashed: SeatCrash | null = null;
  const transport = socketTransport({
    url: opts.origin,
    path: socketPath(opts.prefix),
    cookie,
    tap: {
      onServerFrame: (payload) => {
        hooks.onWire?.('s2c', payload);
        if (isRefusal(payload)) refusals += 1;
        waited = waitSaid(payload) ?? waited;
      },
      onClientFrame: (payload) => hooks.onWire?.('c2s', payload),
    },
  });
  const match = startMatch({
    matchId,
    transport,
    // A seat is its own tab. Left to default, the join waits on the page's tab id, whose probe opens a
    // BroadcastChannel, and in Node an open channel keeps the process alive after the report is written.
    tabId: mintTabId(),
    report: (what, detail) => {
      hooks.onTrouble?.(what, detail);
      if (troubleEndsMatch(what)) crashed ??= { what, detail };
    },
  });
  return {
    match,
    close: () => {
      transport.disconnect();
      closeSocketTransport(transport);
    },
    refusals: () => refusals,
    waited: () => waited,
    crashed: () => crashed,
  };
}

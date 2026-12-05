/*
 * The A↔B transport contract, client side.
 *
 * **Wave 64 §S (S1/S8): the schemas moved to `packages/shared/src/match-wire.ts`,
 * once.** This file and its server mirror (`apps/server/src/play/transport.ts`)
 * used to each define the same nine (really ten — see that module's own
 * header) schemas side by side; both said "the duplication is deliberate …
 * and is recorded as a follow-up: the schemas belong in a shared package.
 * Until then a change here is a change there." That follow-up is this file
 * now: every match-wire schema below is imported and re-exported, never
 * redefined, so the two apps share the SAME schema instance and a drift is
 * impossible rather than merely discouraged.
 *
 * `forge:seats` and `forge:role` are shared too: the server builds their
 * payloads as the shared types and this client parses them with the shared
 * schemas. What stays HERE is the ack union (`MatchAckSchema` /
 * `parseMatchAck`), which combines the shared `MatchSnapshotSchema` and
 * `MatchErrorSchema` for the one side that ever receives either.
 *
 * ## Why a wrapper at all
 *
 * `ServerFrame` carries no sequence cursor, and this client runs
 * `classifySeq` on everything it applies — the same rule the draft socket
 * lives by (`games/magic/ui/src/draft/socket.ts`). So every frame crosses inside
 * `{ matchId, cursor, frame }`, and the cursor is **per recipient**: `seq`
 * starts at 1 and rises by exactly 1 per `forge:s2c` frame to THIS browser,
 * and `epoch` is minted once per match-process start.
 *
 * ## The events
 *
 *   client → server  `forge:join`    `{ matchId }`, ack → `MatchSnapshot | { error }`
 *   client → server  `forge:resync`  `{ matchId }`, ack → `MatchSnapshot | { error }`
 *   client → server  `forge:c2s`     `{ matchId, frame: ClientFrame }`
 *   client → server  `forge:full-control`  `{ matchId, on }` — this seat's escape
 *                    hatch (Wave 19 lane C's `play/auto.ts`); carries nothing
 *                    about the game, and no ack: the server only logs a refusal
 *   client → server  `forge:stop-preference`  `{ matchId, type: 'stopPreference',
 *                    stopAtEndStep }` — the settings panel's End step
 *                    checkbox (on by default). Client → server
 *                    only, same as full control's own no-ack shape.
 *   client → server  `forge:auto-yield`  `{ matchId, on }` — the Auto
 *                    Yield / Cancel Yield toggle. Client → server only, no ack.
 *   server → client  `forge:s2c`     `{ matchId, cursor, frame: ServerFrame }`
 *   server → client  `forge:seats`   one entry per seat — see the shared `SeatIdentitySchema`.
 *   server → client  `forge:role`    `{ matchId, role: 'player' | 'elsewhere' | 'watcher' }`.
 *                    `watcher` (2026-10-12): a socket with NO seat, sent the
 *                    public projection — every hand and library a count.
 *
 * `POST <base>/api/play/matches` starts a match; its body is the server's,
 * and nothing in this client needs it.
 *
 * `socketIoMatchTransport` is the `MatchTransport` the live board talks through.
 */

import {
  type BlockingMethod,
  type ClientAbort,
  type ClientReply,
} from '@hadoku/forge-wire';
import {
  AutoYieldSchema,
  autoYieldFrame,
  ClientEnvelopeSchema,
  FullControlSchema,
  fullControlFrame,
  MATCH_EVENTS,
  MatchErrorSchema,
  MatchRequestSchema,
  MatchSnapshotSchema,
  parseClientEnvelope,
  parseMatchRole,
  parseMatchSeats,
  parseWith,
  PhaseStopSchema,
  phaseStopFrame,
  StopPhaseSchema,
  stopStep,
  parseServerEnvelope as sharedParseServerEnvelope,
  ServerEnvelopeSchema,
  StopPreferenceSchema,
  stopPreferenceFrame,
  TriggerDecisionRequestSchema,
  triggerDecisionFrame,
  TriggerDecisionsSchema,
  type ClientEnvelope,
  type MatchError,
  type MatchRequest,
  type MatchRole,
  type MatchSeats,
  type MatchSnapshot,
  type SeatIdentity,
  type MatchWireIssue,
  type MatchWireParse,
  type ServerEnvelope,
  type StopPhase,
  type WireCursor,
} from '@hadoku/shared';
import { defaultSocketPath, openSocket, socketOptions } from '@hadoku/game-ui/room/socket-options.ts';
import type { MatchTransport } from './match-types.ts';

export {
  MATCH_EVENTS,
  MatchRequestSchema,
  ClientEnvelopeSchema,
  FullControlSchema,
  fullControlFrame,
  AutoYieldSchema,
  autoYieldFrame,
  PhaseStopSchema,
  phaseStopFrame,
  StopPhaseSchema,
  stopStep,
  type StopPhase,
  StopPreferenceSchema,
  stopPreferenceFrame,
  TriggerDecisionRequestSchema,
  triggerDecisionFrame,
  TriggerDecisionsSchema,
  ServerEnvelopeSchema,
  MatchSnapshotSchema,
  MatchErrorSchema,
  parseClientEnvelope,
  parseMatchRole,
  parseMatchSeats,
};
export type { WireCursor, MatchRequest, ClientEnvelope, ServerEnvelope, MatchSnapshot, MatchRole, MatchSeats, SeatIdentity };

export const MatchAckSchema = MatchSnapshotSchema.or(MatchErrorSchema);

export type MatchAck = MatchSnapshot | MatchError;

/* ── Parsing, with paths — kept under this file's own long-standing names ── */

export type TransportIssue = MatchWireIssue;
export type TransportParse<T> = MatchWireParse<T>;

export function parseServerEnvelope(raw: unknown): TransportParse<ServerEnvelope> {
  return sharedParseServerEnvelope(raw);
}

/**
 * Branches on `error` rather than parsing the union: a union's failure is one
 * issue at `$`, and a snapshot that fails should say WHICH frame, at which
 * path, is wrong.
 */
export function parseMatchAck(raw: unknown): TransportParse<MatchAck> {
  const isError = typeof raw === 'object' && raw !== null && 'error' in raw;
  return isError ? parseWith(MatchErrorSchema, raw) : parseWith(MatchSnapshotSchema, raw);
}

/* ── Frame builders, server events this client alone defines ─────────── */

export function replyFrame(callId: string, method: BlockingMethod, result: unknown): ClientReply {
  return { kind: 'reply', callId, method, result };
}

export function abortFrame(
  callId: string,
  reason: ClientAbort['reason'],
  detail?: string,
): ClientAbort {
  return detail === undefined ? { kind: 'abort', callId, reason } : { kind: 'abort', callId, reason, detail };
}

/* ── The socket.io transport ─────────────────────────────────────────── */

export interface SocketIoMatchOptions {
  /**
   * The server's origin, e.g. `http://localhost:9008`. Omitted: same origin,
   * which is production — the app is served by the server it talks to.
   */
  url?: string;
  /** socket.io path. Defaults to the bundle's `/cardtable/socket.io/`. */
  path?: string;
  /**
   * `['websocket']` for a cross-origin dev server: a websocket is not subject
   * to CORS, where the long-polling handshake would be.
   */
  transports?: ('websocket' | 'polling')[];
  /** How long a join or resync may go unanswered. */
  ackTimeoutMs?: number;
}

export const DEFAULT_ACK_TIMEOUT_MS = 10_000;

/**
 * How long a hang-up waits so the frames emitted just before it arrive.
 *
 * Measured, not assumed: a socket.io SERVER dispatches an inbound event on the
 * next tick and drops it if the socket disconnected in between ("ignore packet
 * received after disconnection"). An abort emitted and immediately followed by
 * `disconnect()` travels in the same flush as the DISCONNECT packet and is
 * lost — `match.test.ts`'s "closing the board" case failed exactly that way
 * before this grace existed. It is best effort by nature: a tab that is
 * killed sends nothing at all, which is why the server must also treat a
 * disconnect with a question open as an abort (`disconnected`).
 */
export const DISCONNECT_GRACE_MS = 100;

/**
 * When each `forge:s2c` payload came off the socket, before the pacer (`./pace.ts`) or a resync's
 * buffer held it: the start of an ask's `ask-timing` report. Keyed by the payload itself, which every
 * wrapper hands on unchanged.
 */
const received = new WeakMap<object, number>();

/** When the socket handed this payload over, or null for one that did not come off a socket (a test's, a replay's). */
export function receivedAt(raw: unknown): number | null {
  return typeof raw === 'object' && raw !== null ? (received.get(raw) ?? null) : null;
}

export function socketIoMatchTransport(options: SocketIoMatchOptions = {}): MatchTransport {
  const path = options.path ?? defaultSocketPath();
  const settings = options.transports === undefined ? socketOptions(path) : { path, transports: options.transports };
  const socket = openSocket(settings, options.url);
  const timeoutMs = options.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;

  // Same reasoning as the draft's transport: our events are declared and
  // Zod-validated in this repo, not declared to socket.io, so the honest type
  // of a payload at this boundary is `unknown`.
  const raw = socket as unknown as {
    on(event: string, handler: (payload?: unknown) => void): void;
    emit(event: string, payload: unknown): void;
    timeout(ms: number): {
      emit(event: string, payload: unknown, ack: (err: Error | null, response?: unknown) => void): void;
    };
    disconnect(): void;
  };

  return {
    on: (event, handler) => {
      raw.on(event, (payload) => {
        if (event === MATCH_EVENTS.serverToClient && typeof payload === 'object' && payload !== null) received.set(payload, Date.now());
        handler(payload);
      });
    },
    emit: (event, payload) => {
      raw.emit(event, payload);
    },
    // Timed from when it leaves on a connected socket: the ack timeout measures the server, and a
    // request queued behind a slow connect would otherwise be dropped just as its answer arrived.
    request: (event, payload, onAck) => {
      const send = (): void => {
        raw.timeout(timeoutMs).emit(event, payload, (err, response) => {
          onAck(err, response);
        });
      };
      if (socket.connected) send();
      else socket.once('connect', send);
    },
    disconnect: () => {
      setTimeout(() => raw.disconnect(), DISCONNECT_GRACE_MS);
    },
  };
}

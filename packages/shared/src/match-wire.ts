/*
 * The match transport contract: how a Forge frame travels between the play
 * server (`apps/server/src/play/transport.ts`) and the browser
 * (`games/magic/ui/src/play/live/transport.ts`), on top of `@hadoku/forge-wire`'s
 * envelope.
 *
 * ## Wave 64 §S (S1/S8) — one copy, not two
 *
 * Both apps wrote this contract in parallel against one fixed design (wave 9)
 * and each kept its own mirror, "until the schemas belong in one shared
 * package" — which is the whole of what this file is. The nine schemas that
 * were byte-identical in both mirrors live here once: `MATCH_EVENTS`,
 * `WireCursorSchema`, `MatchRequestSchema`, `ClientEnvelopeSchema`,
 * `FullControlSchema`, `StopPreferenceSchema`, `ServerEnvelopeSchema`,
 * `MatchSnapshotSchema` and `MatchErrorSchema` — plus a tenth,
 * `AutoYieldSchema`, which the wave-64 inventory's own count missed (it was
 * added after that inventory was taken, by the same fork commit as the other
 * nine) but is the identical duplicate the other nine are. Both apps' own
 * `transport.ts` import and re-export NONE of these as their own — see each
 * file's header.
 *
 * `fullControlEcho` (the server's name) and `fullControlFrame` (the client's)
 * were the same one-line builder under two names; this file keeps one,
 * `fullControlFrame`, since it already named the one direction-agnostic idea
 * ("build this payload"), where "echo" implied only the server→client half.
 *
 * ## `ServerEnvelopeSchema` stays eager; `parseServerEnvelope` does not
 *
 * The two mirrors disagreed here before this fold, in a way that mattered:
 * the server's `ServerEnvelopeSchema` validated `frame` eagerly, inline, as a
 * full `ServerFrameSchema` (every `apps/server/src/play/browser/*.test.ts`
 * and `match.test.ts` call relies on `.parse(...)` handing back a FRAME,
 * typed, not `unknown`); the client's left `frame` as `unknown` on the
 * SCHEMA and `parseServerEnvelope` does NOT check it at all — it is the
 * ENVELOPE's own parse, nothing more.
 *
 * **The frame's own validation is the CALLER's second stage, not this
 * function's.** `games/magic/ui/src/play/live/match.ts`'s `ingest()` calls
 * `parseServerEnvelope` first, reads `cursor` off the result, decides
 * duplicate/gap/resync from it, and only THEN calls `safeParseServerFrame`
 * on the frame itself — because a frame that fails to parse is exactly the
 * one whose CURSOR the client needs, to know it has missed state and must
 * resync. Folding frame validation into `parseServerEnvelope` would make it
 * fail the WHOLE envelope the instant the frame was the problem, and
 * `ingest()` would have no cursor left to resync from — which is a real
 * regression this file shipped once and a real-browser-shaped unit test
 * (`match.test.ts`'s "an ask that does not parse is still aborted, and the
 * client resyncs") caught: a resync and an `unsupported` abort both depend
 * on `ingest()` getting a cursor back from an envelope whose FRAME is
 * garbage.
 *
 * So: `ServerEnvelopeSchema` itself is the server's eager shape (one schema,
 * used directly by both apps' own `.parse`/`.safeParse` tests), and
 * `parseServerEnvelope` derives its own more lenient variant from it
 * (`.extend({ frame: z.unknown() })`) rather than hand-duplicating a second
 * schema — but it stops there. It never calls `safeParseServerFrame`. The
 * `ServerEnvelope` interface's `frame: ServerFrame` field is therefore a
 * TYPE the caller is trusted to re-check, exactly as it was before this
 * fold's UI mirror.
 *
 * ## No direct `zod` import — from the OTHER two packages' point of view
 *
 * `@hadoku/server` and `@hadoku/ui` do not depend on `zod` directly; their
 * manifests are the manager's. That is still true after this fold — they
 * import compiled schema INSTANCES from here, never `zod` itself. This
 * package already depends on `zod` directly (see `wire.ts`), so the schemas
 * below are built with it plainly, rather than through the "borrowed
 * primitives" device both mirrors used to dodge a dependency they are not
 * the one holding any more.
 */

import { z } from 'zod';
import {
  FORGE_CHANNEL,
  PHASE_TYPES,
  PhaseTypeSchema,
  ServerFrameSchema,
  TriggerDecisionSchema,
  safeParseClientFrame,
  type ClientFrame,
  type PhaseType,
  type ServerFrame,
} from '@hadoku/forge-wire';
import { serverEnvelopeSchema, type ServerEnvelope as PlatformServerEnvelope } from '@hadoku/platform-wire/envelope';
import { LookSchema } from '@hadoku/platform-wire/look';

import { SeqCursorSchema, TabIdSchema, type WireCursor } from './wire.ts';
import { PlacementSchema, type Placement } from './placement.ts';
import { formatPath } from './semantics.ts';

/* ── Event names ─────────────────────────────────────────────────────── */

/** Every socket.io event the match transport uses, both directions. */
export const MATCH_EVENTS = {
  join: 'forge:join',
  resync: 'forge:resync',
  serverToClient: FORGE_CHANNEL.serverToClient,
  clientToServer: FORGE_CHANNEL.clientToServer,
  /** Wave 19 lane C: the full-control escape hatch, per seat, off by default. */
  fullControl: 'forge:full-control',
  /**
   * The opponent's-turn yield toggle. Client → server only, no ack: the
   * override's own lifetime is one turn, so a reload simply draws the
   * button off. See {@link AutoYieldSchema}.
   */
  autoYield: 'forge:auto-yield',
  /**
   * The seat's one-shot stop at a phase, both ways like `forge:full-control`:
   * client → server sets or clears it, server → client is the seat's current
   * stop, after every snapshot and whenever it changes. See {@link PhaseStopSchema}.
   */
  phaseStop: 'forge:phase-stop',
  /**
   * The settings' End step checkbox (on by default since 2026-10-13). Client →
   * server only, same no-ack shape as `forge:full-control`. See
   * {@link StopPreferenceSchema}.
   */
  stopPreference: 'forge:stop-preference',
  /**
   * Wave 29 §B item 4: every seat's `{ seat, claimed, playerId, avatarId?,
   * name?, waitingOn? }`, sent on this event right after the full-control
   * echo, on every join AND every resync. See {@link MatchSeatsSchema}: the
   * server builds it as that type, the client parses it with that schema.
   */
  seats: 'forge:seats',
  /**
   * Which kind of connection THIS socket is for its seat — the one that plays
   * it, one a newer window of the same player took it from (`elsewhere`, sent
   * just before the server lets that socket go), or a watcher with no seat.
   * Server → client only, to the one socket, after every join and resync. The
   * server enforces; the client only explains. See {@link MatchRoleSchema}.
   */
  role: 'forge:role',
  /**
   * An optional trigger's remembered answer — "Always" on its confirm, or a
   * clear in the settings. Client → server, see {@link TriggerDecisionRequestSchema}.
   */
  triggerDecision: 'forge:trigger-decision',
  /**
   * The seat's remembered trigger answers, all of them. Server → client, to the
   * seat's own socket, on every change and every join and resync. See
   * {@link TriggerDecisionsSchema}.
   */
  triggerDecisions: 'forge:trigger-decisions',
  /**
   * Restart turn: the active seat asks, the other seat allows or declines, the
   * asker may take it back. Client → server. See {@link RestartTurnRequestSchema}.
   */
  restartTurn: 'forge:restart-turn',
  /**
   * Where a restart stands this turn. Server → every socket of the match, on
   * every change and every join and resync. See {@link RestartStateSchema}.
   */
  restartState: 'forge:restart-state',
  /**
   * The server's build (`packages/devkit/src/release/build-version.ts`), server → client, once per socket, on
   * connect. Its own event rather than a field on the join ack: `MatchSnapshotSchema` is
   * `.strict()`, so a page still running an older bundle would refuse every ack that carried a new
   * key, where socket.io drops an event nobody listens to. See {@link ServerBuildSchema}.
   */
  build: 'forge:build',
} as const;

/**
 * `forge:build`'s payload. Not strict, unlike the frames: a page reads the build it needs and
 * tolerates whatever a later server adds beside it.
 */
export const ServerBuildSchema = z.object({ build: z.string().min(1) });
export type ServerBuild = z.infer<typeof ServerBuildSchema>;

/**
 * What a board reports over HTTP (`POST /api/play/matches/:id/report`), when the socket is the
 * thing in trouble or is about to go: the server logs each as a `client-report` line and refuses
 * any other `what`.
 */
export const MATCH_REPORT_KINDS = ['connect-error', 'disconnected', 'snapshot-failed', 'no-snapshot', 'stale-build-reload', 'slow-connect'] as const;
export type MatchReportKind = (typeof MATCH_REPORT_KINDS)[number];

/* ── Cursor ──────────────────────────────────────────────────────────── */

/** `{ epoch: string, seq: positive int }` — the draft's cursor, unchanged. */
export const WireCursorSchema = SeqCursorSchema;
export type { WireCursor };

/* ── Client → server ─────────────────────────────────────────────────── */

/**
 * `forge:join` and `forge:resync` carry the same payload.
 *
 * `tabId` names the browser tab the socket belongs to, and is read on a join only. A socket cut
 * without a close reaching the server (a proxy, a sleeping laptop) stays the seat's controller
 * until its ping times out, so the same tab's reconnect used to be told it was a second window.
 * A join whose tab id matches one of the seat's sockets of the SAME participant replaces that
 * socket in place (`games/magic/server/src/play/socket.ts`). It is a hint between one person's own
 * sockets and never a credential: the seat is still the edge identity's. Optional, so a tab still
 * running an older bundle across a deploy keeps the old behaviour.
 */
export const MatchRequestSchema = z
  .object({ matchId: z.string().min(1), tabId: TabIdSchema.optional() })
  .strict();
export type MatchRequest = z.infer<typeof MatchRequestSchema>;

/** `forge:c2s`. `frame` is checked second, by forge-wire's `safeParseClientFrame`. */
export const ClientEnvelopeSchema = z
  .object({ matchId: z.string().min(1), frame: z.unknown(), placement: PlacementSchema.optional(), input: z.number().int().positive().optional() })
  .strict();

export interface ClientEnvelope {
  matchId: string;
  frame: ClientFrame;
  /** Where the card a `selectCard` act plays goes (`placement.ts`); only with a `selectCard` act. */
  placement?: Placement;
  /**
   * With an act: the input it was made on, the `input` of the window's envelope. The bridge drops an
   * act whose input Forge has moved past by the time it applies it, so it never lands on a window
   * the seat did not see (#40).
   */
  input?: number;
}

/**
 * `forge:full-control` — this seat wants every question and every stop, or
 * wants the shortcuts back (`games/magic/server/src/play/auto.ts`). Nothing about
 * the game crosses here: it is a preference of the person sitting in the
 * seat, and the server binds it to the seat the socket claimed, never to a
 * payload field.
 *
 * **It travels both ways, on one event and one schema.** Client → server it
 * is a request; server → client it is the seat's CURRENT state, sent to a
 * socket that has just been answered a snapshot — a refresh needs it told
 * again, the same reason the prompt and the bar are (`resendAfterSnapshot`).
 * The payload is identical in both directions, so neither side needs a
 * second schema and a drift is impossible.
 */
export const FullControlSchema = z.object({ matchId: z.string().min(1), on: z.boolean() }).strict();
export type FullControlRequest = z.infer<typeof FullControlSchema>;

/** The payload of a `forge:full-control` message, built THROUGH the schema so a malformed one cannot be sent. */
export function fullControlFrame(matchId: string, on: boolean): FullControlRequest {
  return FullControlSchema.parse({ matchId, on });
}

/**
 * `forge:auto-yield` — a preference of the seat, the same shape as
 * `forge:full-control`'s own schema; nothing about the game crosses here.
 * Client → server only: the override's own lifetime is one turn, so a reload
 * simply draws the button off, same as a turn that already moved on would.
 */
export const AutoYieldSchema = z.object({ matchId: z.string().min(1), on: z.boolean() }).strict();
export type AutoYieldRequest = z.infer<typeof AutoYieldSchema>;

/** The payload of a `forge:auto-yield` emit, parsed through its own schema. */
export function autoYieldFrame(matchId: string, on: boolean): AutoYieldRequest {
  return AutoYieldSchema.parse({ matchId, on });
}

/**
 * `forge:restart-turn` — a take-back between the two seats: the asker wants its
 * turn played again from its start (`kind: 'restart'`, the active seat only) or
 * its last action taken back (`kind: 'undo'`); `ask`, the other seat answers
 * (`allow` / `decline`), the asker takes the ask back (`cancel`). One ask at a
 * time, of either kind. The seat is the one the socket claimed, never a
 * payload's; the server decides who may send which (`Match.restartAct`).
 */
export const RESTART_ACTS = ['ask', 'allow', 'decline', 'cancel'] as const;
export type RestartAct = (typeof RESTART_ACTS)[number];
export const TAKE_BACK_KINDS = ['restart', 'undo'] as const;
export type TakeBackKind = (typeof TAKE_BACK_KINDS)[number];
export const RestartTurnRequestSchema = z
  .object({ matchId: z.string().min(1), act: z.enum(RESTART_ACTS), kind: z.enum(TAKE_BACK_KINDS).optional() })
  .strict();
export type RestartTurnRequest = z.infer<typeof RestartTurnRequestSchema>;

/** The payload of a `forge:restart-turn` emit, parsed through its own schema. */
export function restartTurnFrame(matchId: string, act: RestartAct, kind: TakeBackKind = 'restart'): RestartTurnRequest {
  return RestartTurnRequestSchema.parse({ matchId, act, kind });
}

/**
 * `forge:restart-state` — the same for every socket of the match: the turn it
 * is about, the open take-back ask (`from`: the asking seat, `kind`: a restart
 * or an undo) or null, whether a restart ask was declined this turn (no second
 * ask until the next), whether this turn's start can be restored at all
 * (`restorable`: the server holds its snapshot, and the snapshot holds the
 * whole game), and the seats that may ask to undo now (`undoable`: Forge has
 * an action of theirs to take back, and no undo of it was declined).
 */
export const RestartStateSchema = z
  .object({
    matchId: z.string().min(1),
    turn: z.number().int().nonnegative(),
    ask: z.object({ from: z.number().int().nonnegative(), kind: z.enum(TAKE_BACK_KINDS) }).strict().nullable(),
    declined: z.boolean(),
    restorable: z.boolean(),
    undoable: z.array(z.number().int().nonnegative()),
  })
  .strict();
export type RestartState = z.infer<typeof RestartStateSchema>;

/**
 * What a stop can be put on: every phase Forge opens a priority window in, and
 * `COMBAT`, the rail's one row for the six combat steps outside combat — a stop
 * on the next combat as a whole, held at the step {@link stopStep} names.
 * Untap never gives priority, and Cleanup only does when something triggers
 * in it (`PhaseHandler.onPhaseBegin`), so a stop on either would wait for a
 * window Forge does not open.
 */
export const StopPhaseSchema = z.enum([...PhaseTypeSchema.exclude(['UNTAP', 'CLEANUP']).options, 'COMBAT']);
export type StopPhase = z.infer<typeof StopPhaseSchema>;

const COMBAT_STEPS: readonly string[] = PHASE_TYPES.filter((p) => p.startsWith('COMBAT_'));

/**
 * The step a stop holds the seat's priority in, on a turn that is (`myTurn`) or
 * is not the seat's own. A phase stop is its own phase. `COMBAT` on the seat's
 * own turn is Beginning of combat, before it declares; on the opponent's it is
 * Declare attackers, once the attackers are known and before blocks — the
 * defender's window for a combat trick (the operator, 2026-10-12: a trick cast
 * at the opponent's Beginning of combat has no attackers to affect).
 */
export function stopStep(stop: StopPhase, myTurn: boolean): PhaseType {
  if (stop !== 'COMBAT') return stop;
  return myTurn ? 'COMBAT_BEGIN' : 'COMBAT_DECLARE_ATTACKERS';
}

/** Whether `phase` (a `PhaseType` name) is part of the stop's occurrence: the phase itself, or any combat step for `COMBAT`. */
export function stopCovers(stop: StopPhase, phase: string): boolean {
  return stop === 'COMBAT' ? COMBAT_STEPS.includes(phase) : stop === phase;
}

/**
 * What a priority window in `phase` does to a pending stop: `hold` it is the
 * stop's step; `missed` it is a later step of the stop's own occurrence, so the
 * step went by with no window — Forge gives none in Declare attackers when
 * nobody attacks (`PhaseHandler.onPhaseBegin`), and the stop is spent with that
 * combat rather than carried to a later turn; `wait` anything else.
 */
export function stopAt(stop: StopPhase, myTurn: boolean, phase: PhaseType): 'hold' | 'missed' | 'wait' {
  const step = stopStep(stop, myTurn);
  if (phase === step) return 'hold';
  return stopCovers(stop, phase) && PHASE_TYPES.indexOf(phase) > PHASE_TYPES.indexOf(step) ? 'missed' : 'wait';
}

/**
 * `forge:phase-stop` — this seat's stop at the next occurrence of one phase, on
 * either player's turn; `null` is none. One-shot: the server clears it once it
 * has held the seat's priority there. The same payload both ways, the server's
 * word after every snapshot and every change, so a reload still draws it.
 */
export const PhaseStopSchema = z.object({ matchId: z.string().min(1), phase: StopPhaseSchema.nullable() }).strict();
export type PhaseStopRequest = z.infer<typeof PhaseStopSchema>;

/** The payload of a `forge:phase-stop` message, parsed through its own schema. */
export function phaseStopFrame(matchId: string, phase: StopPhase | null): PhaseStopRequest {
  return PhaseStopSchema.parse({ matchId, phase });
}

/**
 * `forge:stop-preference` — the settings' End step checkbox: *"End step always
 * stop if something can be used. on by default"* (the operator, 2026-10-13;
 * wave 30's unconditional, default-off stop before it). This is that one
 * preference, travelling from the settings panel to the seat's own
 * `StopPolicy` (`games/magic/server/src/play/auto.ts`) through the ALREADY-EXISTING
 * per-seat setter, `ForgeSession.setStopPolicy` (wave 26 §E) — nothing here is a
 * second mechanism.
 *
 * `type` rides on the PAYLOAD even though the event name alone already
 * disambiguates it, so a client that logs the raw payload can tell what it
 * sent without cross-referencing the event name. **Client → server only**:
 * unlike `forge:full-control` there is no echo — nothing server-side changes
 * the MEANING of "sent it", so a fresh page reads the last value it itself
 * persisted (`@wolffm/prefs-client`) rather than anything the server answers.
 */
export const StopPreferenceSchema = z
  .object({
    matchId: z.string().min(1),
    type: z.string().min(1).refine((v) => v === 'stopPreference', { message: "must be 'stopPreference'" }),
    stopAtEndStep: z.boolean(),
    /** "Always stop at their end step": held with nothing to play. Optional, so a page loaded before it existed still parses. */
    alwaysAtEndStep: z.boolean().optional(),
  })
  .strict();

export interface StopPreferenceRequest {
  matchId: string;
  type: 'stopPreference';
  stopAtEndStep: boolean;
  alwaysAtEndStep?: boolean;
}

/** The payload of a `forge:stop-preference` emit, parsed through its own schema. */
export function stopPreferenceFrame(matchId: string, stopAtEndStep: boolean, alwaysAtEndStep = false): StopPreferenceRequest {
  return StopPreferenceSchema.parse({ matchId, type: 'stopPreference', stopAtEndStep, alwaysAtEndStep }) as StopPreferenceRequest;
}

/**
 * `forge:trigger-decision` — Forge's own `AutoYieldStore.TriggerDecision` for
 * one optional trigger of this seat's: `ACCEPT`/`DECLINE` and Forge answers
 * that trigger itself from then on, `ASK` and it asks again. `key` is the
 * storage key the trigger's confirm named (`ShowPromptMessage.confirmAbility.trigger`);
 * the server takes only a key it showed this seat.
 */
export const TriggerDecisionRequestSchema = z
  .object({ matchId: z.string().min(1), key: z.string().min(1), decision: TriggerDecisionSchema })
  .strict();
export type TriggerDecisionRequest = z.infer<typeof TriggerDecisionRequestSchema>;

/** The payload of a `forge:trigger-decision` emit, parsed through its own schema. */
export function triggerDecisionFrame(matchId: string, key: string, decision: TriggerDecisionRequest['decision']): TriggerDecisionRequest {
  return TriggerDecisionRequestSchema.parse({ matchId, key, decision });
}

/** One remembered answer: the trigger's storage key, its host card's name, and the answer. */
export const RememberedTriggerSchema = z
  .object({ key: z.string().min(1), name: z.string(), decision: z.enum(['ACCEPT', 'DECLINE']) })
  .strict();
export type RememberedTrigger = z.infer<typeof RememberedTriggerSchema>;

/** `forge:trigger-decisions` — every answer the seat has Forge remembering, oldest first. */
export const TriggerDecisionsSchema = z
  .object({ matchId: z.string().min(1), decisions: z.array(RememberedTriggerSchema) })
  .strict();
export type TriggerDecisions = z.infer<typeof TriggerDecisionsSchema>;

/* ── Server → client ─────────────────────────────────────────────────── */

/**
 * `forge:s2c`. `frame` is validated eagerly here, as a full
 * `ServerFrameSchema` — the server's own original shape, kept because both
 * apps' tests call `.parse`/`.safeParse` on this schema directly and expect a
 * typed frame back. `parseServerEnvelope` below does NOT use this schema
 * as-is: see this file's own header ("`ServerEnvelopeSchema` stays eager;
 * `parseServerEnvelope` does not").
 */
export const ServerEnvelopeSchema = serverEnvelopeSchema(ServerFrameSchema)
  .extend({
    displayOnly: z.literal(true).optional(),
    pairsWithNext: z.literal(true).optional(),
    forceNotice: z.literal(true).optional(),
    revealOver: z.string().min(1).optional(),
    /** The input Forge showed this window frame for: what an act made on it names back (`ClientEnvelope.input`). */
    input: z.number().int().positive().optional(),
  })
  .strict();

/** `ServerEnvelopeSchema`, with `frame` loosened to `unknown` — `parseServerEnvelope`'s own first stage. */
const ServerEnvelopeShapeSchema = ServerEnvelopeSchema.extend({ frame: z.unknown() });

export interface ServerEnvelope extends PlatformServerEnvelope<ServerFrame> {
  /**
   * The frame is a reveal Forge has ALREADY been answered for (`games/magic/server/src/play/match.ts`'s
   * `showReveal`): something to show, never a question. Nothing replies to it. On the envelope, not
   * the frame, because the frame is Forge's own and stays byte-for-byte what Forge sent; whether
   * anyone still waits on it is the server's fact. Absent on every other frame.
   */
  displayOnly?: true;
  /**
   * The frame is a `displayOnly` reveal whose cards will NOT still be visible on the board once
   * the frames already queued behind it are applied (`games/magic/server/src/play/match.ts`'s
   * `revealMustForceNotice`, AF403) — a reveal that repositions its own cards within the same
   * resolution (`DigUntilEffect`'s move to the bottom: Calibrated Blast). The client's
   * `drawsFaceUp`/`knownTop` (`games/magic/ui/src/play/adapter.ts`) would otherwise read the cards' still,
   * transiently, being the library's known top and skip the only place the seat would ever see
   * them; this tells it not to. Never set on a reveal a persistent look grant (Courser of Kruphix)
   * produces — nothing repositions those cards, so the server has nothing to flag. Absent on every
   * other frame, and only ever alongside `displayOnly`.
   */
  forceNotice?: true;
  /**
   * The `displayOnly` reveal with this callId is over: whoever it was shown to has moved on to their
   * next decision (`games/magic/server/src/play/match.ts`'s `emit`). On a seat's wire it rides on the frame
   * that opens that decision. On the watcher channel, which is shown no decision, it rides on the
   * reveal's own frame sent again — that frame is a carrier, not a reveal to show. One rule for every
   * board, live or replayed: a reveal stays until its OK, or until this names it.
   */
  revealOver?: string;
  /**
   * The frame is one half of a Forge window (`showPromptMessage` and `updateButtons`, which Forge
   * sends as two notifies in an order of each input's own) and its other half is the very next
   * frame on this seat's wire (`games/magic/server/src/play/match.ts`'s `sendWindow`). The browser applies
   * the two together, so a prompt is never drawn under another input's buttons, nor buttons under
   * another input's prompt. Absent on every other frame.
   */
  pairsWithNext?: true;
  /** The input Forge showed this window frame for; an act made on the window names it (`ClientEnvelope.input`). */
  input?: number;
}

/**
 * The answer to `forge:join` and `forge:resync`. `frames` is this seat's
 * state-channel history (`setGameView` / `openView` / `applyDelta`, already
 * projected for the seat), compacted at the start of each turn into one
 * `setGameView` of the board it folds to (`games/magic/server/src/play/history.ts`):
 * folded, it is the board the whole history gives. A pending ask is re-sent
 * after it as an ordinary `forge:s2c` frame.
 *
 * `MatchSnapshot.cursor` is that seat's LATEST cursor, of any kind — not the
 * cursor of the last STATE frame in `frames`: with the literal reading, a
 * prompt sent after the last state frame leaves the snapshot's cursor behind
 * the stream, the pending ask re-sent after the snapshot then arrives as a
 * `gap`, and the client resyncs forever.
 */
export const MatchSnapshotSchema = z
  .object({
    matchId: z.string().min(1),
    /** 0-based. */
    seat: z.number().int().min(0),
    /** This seat's Forge `PlayerView` id — who "me" is on the board. */
    playerId: z.number().int(),
    cursor: WireCursorSchema.nullable(),
    frames: ServerFrameSchema.array(),
  })
  .strict();

export interface MatchSnapshot {
  matchId: string;
  seat: number;
  playerId: number;
  cursor: WireCursor | null;
  frames: ServerFrame[];
}

/**
 * A refused `forge:join` / `forge:resync`.
 *
 * `error` is the machine code every refusal carries, and it is unchanged.
 * `outcome` and `message` are optional because **exactly one refusal sends
 * them**: a match that is gone answers `{ error: 'unknown-match', outcome:
 * 'match-gone', message: '<a sentence>' }` (wave 22 lane E — `matchGone` /
 * `MATCH_GONE_WORDS` in `games/magic/server/src/play/socket.ts`), while
 * `match-full`, `not-joined`, `match-starting` and `malformed: …` keep the
 * bare `{ error }` they always had. Requiring the two fields would make every
 * OTHER refusal malformed.
 *
 * `outcome` is a non-empty string rather than the literal `'match-gone'`: a
 * PARSE schema that pins the literal refuses the next outcome the system
 * learns to send, which is this class of bug again. The object stays
 * `.strict()`, so a misspelled `outcom` or `mesage` is still an error and not
 * quietly dropped.
 *
 * **Nothing on the server parses through this schema** — the shape is BUILT
 * by `socket.ts`'s `MatchRefusal`, which pins `outcome` to `'match-gone'`; a
 * builder is narrow where a parser is wide. Widening this is not fixing a
 * live bug: it keeps the one contract so that the day something validates an
 * outbound refusal against it, a `match-gone` passes.
 */
export const MatchErrorSchema = z
  .object({
    error: z.string().min(1),
    outcome: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
  })
  .strict();

export interface MatchError {
  error: string;
}

/**
 * `forge:seats`: one entry per seat, the shape the server's
 * `ForgeSession.seatIdentities()` builds. `avatarId` is `unknown` rather than a
 * string on purpose: three states can arrive (a string, `null`, absent) even
 * though the server only ever sends a string or omits the key, and a string
 * type would make one stray `null` refuse the WHOLE seat list instead of
 * drawing that one seat's fallback bust.
 */
export const SeatIdentitySchema = z
  .object({
    seat: z.number().int().min(0),
    claimed: z.boolean(),
    /** Null until that seat's `openView` has landed — see `MatchSnapshot.playerId`'s own note. */
    playerId: z.number().int().nullable(),
    avatarId: z.unknown().optional(),
    /** The holder's picture and cosmetics (`look.ts`); one that does not read costs only itself. */
    look: LookSchema.optional().catch(undefined),
    /** The name Forge shows for this seat. Absent when the server was not told one. */
    name: z.string().min(1).optional(),
    /**
     * This seat's own open ask or mana payment, so the OTHER seat's banner can
     * say what it is waiting for. `method` is the ask's wire method, or the
     * synthetic `'pay'`; the client owns turning it into a verb. `hostCard` is
     * the card Forge named for the ask, resolved against the OTHER seat's own
     * state, so a card still in a hand is `null` and never crosses.
     */
    waitingOn: z.object({ method: z.string().min(1), hostCard: z.string().min(1).nullable() }).strict().optional(),
    /**
     * This seat holds a window Forge forwarded it right now: the chain has halted on it. Told the
     * moment it changes, never after `waitingOn`'s grace, so the other screen draws an ability chip
     * for a pass however quick (`games/magic/ui/src/play/live/placed.ts`'s `setChainHalted`). Absent: it holds none.
     */
    holds: z.literal(true).optional(),
    /**
     * The coin toss: the same row on every seat's entry while the winner's
     * Play/Draw bar is live, so BOTH screens draw the flip landing on the
     * winner. Forge tells the losing seat nothing for this moment.
     */
    coinToss: z.object({ winner: z.number().int().min(0), at: z.unknown() }).strict().optional(),
    /** This seat's player left, past the server's grace. Absent while they are here. */
    away: z.boolean().optional(),
    /**
     * This seat's chess clock, as of the roster: `ms` left and whether it is running. Re-sent
     * whenever a clock starts or stops, so a screen counts a running one down from when this
     * arrived and never decides time itself. Absent in a game without a clock.
     *
     * `grace`: true for as long as a new game's clock holds before it runs at all (cardtable's
     * `Match.clockGrace`) — absent rather than `false` once the grace ends, the same shape every
     * other momentary flag here uses (`away`, `holds`). A screen never running yet otherwise looks
     * identical to one merely waiting on the other seat's turn; this is what tells the two apart.
     *
     * `paused`: the room's leader or an operator has stopped both clocks; absent while they may run.
     */
    clock: z.object({ ms: z.number().int().min(0), running: z.boolean(), grace: z.boolean().optional(), paused: z.boolean().optional() }).strict().optional(),
  })
  .strict();
export type SeatIdentity = z.infer<typeof SeatIdentitySchema>;

export const MatchSeatsSchema = z.object({ matchId: z.string().min(1), seats: SeatIdentitySchema.array() }).strict();
export type MatchSeats = z.infer<typeof MatchSeatsSchema>;

/** Which kind of connection a socket is for its seat (`forge:role`). */
export const MATCH_ROLES = ['player', 'elsewhere', 'watcher'] as const;
export const MatchRoleSchema = z
  .object({ matchId: z.string().min(1), role: z.enum(MATCH_ROLES, { error: 'role is player, elsewhere or watcher' }) })
  .strict();
export type MatchRole = z.infer<typeof MatchRoleSchema>;

/* ── Parsing, with paths — the one adapter both mirrors re-wrote ─────── */

export interface WireIssue {
  path: string;
  message: string;
}

export type MatchWireParse<T> = { ok: true; value: T } | { ok: false; errors: WireIssue[] };

/** Any schema's `safeParse` result, turned into {@link MatchWireParse}, path and all. */
export function parseWith<T>(schema: { safeParse(raw: unknown): z.ZodSafeParseResult<T> }, raw: unknown): MatchWireParse<T> {
  const result = schema.safeParse(raw);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, errors: result.error.issues.map((i) => ({ path: formatPath(i.path as (string | number)[]), message: i.message })) };
}

export function parseMatchSeats(raw: unknown): MatchWireParse<MatchSeats> {
  return parseWith(MatchSeatsSchema, raw);
}

export function parseMatchRole(raw: unknown): MatchWireParse<MatchRole> {
  return parseWith(MatchRoleSchema, raw);
}

export function parseMatchRequest(raw: unknown): MatchWireParse<MatchRequest> {
  return parseWith(MatchRequestSchema, raw);
}

export function parseFullControl(raw: unknown): MatchWireParse<FullControlRequest> {
  return parseWith(FullControlSchema, raw);
}

export function parseAutoYield(raw: unknown): MatchWireParse<AutoYieldRequest> {
  return parseWith(AutoYieldSchema, raw);
}

export function parseRestartTurn(raw: unknown): MatchWireParse<RestartTurnRequest> {
  return parseWith(RestartTurnRequestSchema, raw);
}

export function parsePhaseStop(raw: unknown): MatchWireParse<PhaseStopRequest> {
  return parseWith(PhaseStopSchema, raw);
}

export function parseStopPreference(raw: unknown): MatchWireParse<StopPreferenceRequest> {
  return parseWith(StopPreferenceSchema, raw) as MatchWireParse<StopPreferenceRequest>;
}

export function parseTriggerDecision(raw: unknown): MatchWireParse<TriggerDecisionRequest> {
  return parseWith(TriggerDecisionRequestSchema, raw);
}

export function parseTriggerDecisions(raw: unknown): MatchWireParse<TriggerDecisions> {
  return parseWith(TriggerDecisionsSchema, raw);
}

/** Envelope first, then the frame — a reply's `result` is checked against its method here. */
export function parseClientEnvelope(raw: unknown): MatchWireParse<ClientEnvelope> {
  const envelope = parseWith(ClientEnvelopeSchema, raw);
  if (!envelope.ok) return envelope;
  const frame = safeParseClientFrame(envelope.value.frame);
  if (!frame.ok) {
    return { ok: false, errors: frame.errors.map((e) => ({ path: `$.frame${e.path.slice(1)}`, message: e.message })) };
  }
  return {
    ok: true,
    value: {
      matchId: envelope.value.matchId,
      frame: frame.value,
      ...(envelope.value.placement === undefined ? {} : { placement: envelope.value.placement as Placement }),
      ...(envelope.value.input === undefined ? {} : { input: envelope.value.input }),
    },
  };
}

/**
 * The envelope's own parse ONLY — `frame` is handed back unchecked (typed as
 * `ServerFrame`, not actually verified as one). See this file's own header
 * ("`ServerEnvelopeSchema` stays eager; `parseServerEnvelope` does not") for
 * why: `games/magic/ui/src/play/live/match.ts`'s `ingest()` is the caller that
 * validates the frame, in its own second step, once it already has the
 * cursor this function returned.
 */
export function parseServerEnvelope(raw: unknown): MatchWireParse<ServerEnvelope> {
  return parseWith(ServerEnvelopeShapeSchema, raw) as MatchWireParse<ServerEnvelope>;
}

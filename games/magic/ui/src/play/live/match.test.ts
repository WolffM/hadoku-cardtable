/*
 * The live match driver, against a REAL socket.io server replaying a REAL
 * match's frames (`./replay-server.ts`), over a real `socket.io-client`
 * connection. The board state every live case ends in is compared, whole,
 * against the fixture path's — `boardFromFixture` — because the two sources
 * must agree, not merely both look plausible.
 *
 * The sequencing cases assert COUNTS, and the one that matters most is a
 * negative: a burst of duplicates produces exactly zero resync requests, on
 * the client AND as received by the server.
 */

import { createServer, type Server as HttpServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { parseServerFrame, type ServerFrame, DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';
import { buttonsFrame, deltaFrame, highlightFrame, phaseDelta, promptFrame, selectablesFrame, weaklyFrame } from '../../../../packages/forge-wire/src/frames.testing.ts';
import { ClientEventSchema, SERVER_RESTARTING_EVENT } from '@hadoku/shared';

import { opponentOf, viewerOf, type BoardCard, type BoardView } from '../board-view.ts';
import { boardFromFixture, PLAY_FIXTURES } from '../fixtures.ts';
import { type Tagged } from '../wire.ts';
import {
  abortAsk,
  answerAsk,
  answerConfirm,
  asksForHandCards,
  boardInteraction,
  closeMatch,
  concede,
  currentAsk,
  drawnOffer,
  combatAimer,
  dismissReveal,
  doomAskOf,
  undoManaChoice,
  payWithLife,
  payFromPool,
  genuinelyAsked,
  ingest,
  openInputDefaults,
  isAutoYieldOn,
  MAX_RESYNCS_WITHOUT_PROGRESS,
  nothingToDecide,
  pressButton,
  REFUSED_MS,
  liveBar,
  selectCard,
  viewerPlayerIdOf,
  playsSeat,
  flipPerspective,
  forgeInputDefaults,
  replayMatch,
  selectPlayer,
  setAutoYield,
  setFullControl,
  sameTargetOffered,
  setSameTarget,
  SAYS_KEPT,
  startMatch,
  subscribe,
  type LiveMatch,
  type MatchTransport,
} from './match.ts';
import { attackAssignment, attackIntents, declaringAttackers, defenderChoices, blockFocusOf, combatCandidates, declaringBlockers, pickedOf, declaringCombat, isBlockAssignment, attackersLeft } from './combat.ts';
import { lifePayable, lifePerPress, lifePayer, payingMana, undoableManaSource, poolChoice, poolPays } from './payment.ts';
import { NO_SNAPSHOT_REPORT_MS, reportSwallowedClick, SLOW_CONNECT_REPORT_MS } from './match-reports.ts';
import { confirmAsk, fixtureFrames, startReplayServer, until, untilMatch, type ReplayServer } from './replay-server.ts';
import { HOLD_MAX_MS } from './timed-hold.ts';
import { diffViews, planRams } from './numbers.ts';
import { MATCH_EVENTS, parseMatchAck, parseServerEnvelope, socketIoMatchTransport } from './transport.ts';

const FRAMES = fixtureFrames();
const FIXTURE_VIEW = boardFromFixture(PLAY_FIXTURES[0]!);

/** A delta that changes nothing, sent to mark "everything before me has been processed". */
function sentinel(): ServerFrame {
  return parseServerFrame(deltaFrame(27, {}));
}

/** A blocking ask other than showConfirmDialog — drawn by `../prompts/`. */
function optionAsk(callId: string): ServerFrame {
  return parseServerFrame({
    kind: 'ask',
    callId,
    method: 'showOptionDialog',
    message: 'Choose a mode',
    title: 'Modes',
    icon: null,
    options: ['Deal 2 damage', 'Gain 2 life'],
    defaultOption: 0,
  });
}

let server: ReplayServer | null = null;
let match: LiveMatch | null = null;

afterEach(async () => {
  if (match !== null) closeMatch(match);
  match = null;
  if (server !== null) await server.close();
  server = null;
});

async function connect(s: ReplayServer): Promise<LiveMatch> {
  const m = startMatch({
    matchId: s.matchId,
    transport: socketIoMatchTransport({ url: s.url, path: '/socket.io/', transports: ['websocket'] }),
  });
  match = m;
  await until('the join snapshot', () => m.stats.snapshots === 1);
  return m;
}

/** Send, and wait until the client has applied it. */
async function sendAndApply(s: ReplayServer, m: LiveMatch, frames: readonly unknown[], input?: number): Promise<void> {
  const target = m.stats.applied + frames.length;
  for (const f of frames) s.send(parseServerFrame(f), input);
  await until(`${frames.length} frame(s) applied`, () => m.stats.applied >= target);
}

async function fullGame(): Promise<{ s: ReplayServer; m: LiveMatch }> {
  const s = (server = await startReplayServer());
  const m = await connect(s);
  await sendAndApply(s, m, FRAMES);
  return { s, m };
}

describe('the transport contract', () => {
  it('a snapshot and an error both parse as the join ack', () => {
    const snapshot = { matchId: 'm', seat: 0, playerId: 0, cursor: null, frames: [FRAMES[0]] };
    expect(parseMatchAck(snapshot).ok).toBe(true);
    expect(parseMatchAck({ error: 'no such match' }).ok).toBe(true);
  });

  it('a snapshot carrying a malformed frame is refused, with the path named', () => {
    const bad = { matchId: 'm', seat: 0, playerId: 0, cursor: null, frames: [{ kind: 'notify', method: 'applyDelta' }] };
    const result = parseMatchAck(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toContain('$.frames[0].payload');
  });

  it('an envelope with a field the contract does not have is refused', () => {
    const result = parseServerEnvelope({ matchId: 'm', cursor: { epoch: 'e', seq: 1 }, frame: {}, seat: 1 });
    expect(result.ok).toBe(false);
  });

  it('a cursor must be a positive seq', () => {
    expect(parseServerEnvelope({ matchId: 'm', cursor: { epoch: 'e', seq: 0 }, frame: {} }).ok).toBe(false);
  });
});

describe('a live delta stream', () => {
  it('joins mid-game, then follows the stream to the fixture’s exact board', async () => {
    const s = (server = await startReplayServer());
    for (const f of FRAMES.slice(0, 10)) s.send(f); // before anyone joined: history only
    const m = await connect(s);

    expect(m.seat).toBe(0);
    expect(m.playerId).toBe(0);
    expect(m.cursor).toEqual({ epoch: 'epoch-a', seq: 10 });
    const early = m.view!;
    expect(early.players.map((p) => p.name)).toEqual(['Bob (Capturing)', 'Alice (Host AI)']);

    await sendAndApply(s, m, FRAMES.slice(10));
    expect(m.view).toEqual(FIXTURE_VIEW);
    expect(m.view!.turn).not.toBe(early.turn);
    expect(m.stats).toMatchObject({ snapshots: 1, applied: 17, resyncsRequested: 0, duplicatesDropped: 0, invalid: 0 });
    expect(s.resyncs).toBe(0);
  });

  it('a whole game streamed from an empty join ends on the fixture’s board', async () => {
    const { s, m } = await fullGame();
    expect(m.view).toEqual(FIXTURE_VIEW);
    expect(m.cursor).toEqual({ epoch: 'epoch-a', seq: 27 });
    expect(m.skippedDeltas).toBe(0);
    expect(s.joins).toBe(1);
  });

  /*
   * A priority window is a prompt, a bar and an offer, none of them state: each used to rebuild the
   * whole view, so everything keyed on it ran again three times per window for nothing.
   */
  it('a window’s prompt, bar and offer leave the view as it was; a state frame that changes what it draws rebuilds it', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const view = m.view;
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame(mine), highlightFrame([mine[0]!], true), highlightFrame([mine[0]!], false), clearActionable()]);
    expect(m.view, 'no state frame: the same view').toBe(view);
    await sendAndApply(s, m, [deltaFrame(++seq, {})]);
    expect(m.view, 'a state frame that moves nothing this seat sees: the same view').toBe(view);
    const me = viewerOf(m.view)!;
    await sendAndApply(s, m, [deltaFrame(++seq, { [deltaKey(DELTA_TYPE.player, me.id)]: { _type: DELTA_TYPE.player, _id: me.id, Life: { t: 'int', v: me.life - 1 } } })]);
    expect(m.view).not.toBe(view);
  });

  it('the game’s end and the server’s ending notice still redraw (they drop the prompt card the view reads)', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority')]);
    const view = m.view;
    await sendAndApply(s, m, [parseServerFrame({ kind: 'notify', method: 'finishGame' })]);
    expect(m.promptCard, 'the prompt card is dropped').toBeNull();
    expect(m.view, 'and the board redrawn without it: nothing else it draws changed').toEqual(view);
  });
});

describe('sequencing: classifySeq, over the wire', () => {
  it('drops a burst of duplicates and asks for NOTHING', async () => {
    const { s, m } = await fullGame();
    for (const seq of [27, 20, 27, 1, 26, 27]) s.sendRaw(s.sent(seq));
    await sendAndApply(s, m, [sentinel()]);

    expect(m.stats.duplicatesDropped).toBe(6);
    expect(m.stats.resyncsRequested).toBe(0);
    expect(s.resyncs).toBe(0);
    expect(m.stats.gaps).toBe(0);
    expect(m.view).toEqual(FIXTURE_VIEW);
  });

  it('a gap asks for exactly one resync, and the snapshot restores the stream', async () => {
    const s = (server = await startReplayServer());
    const m = await connect(s);
    await sendAndApply(s, m, FRAMES.slice(0, 10));

    s.lose(FRAMES[10]!); // seq 11 never arrives
    s.send(FRAMES[11]!); // seq 12: a gap
    await until('the resync snapshot', () => m.stats.snapshots === 2);

    expect(m.stats.gaps).toBe(1);
    expect(m.stats.resyncsRequested).toBe(1);
    expect(s.resyncs).toBe(1);
    expect(m.cursor).toEqual({ epoch: 'epoch-a', seq: 12 });

    await sendAndApply(s, m, FRAMES.slice(12));
    expect(m.view).toEqual(FIXTURE_VIEW);
    expect(m.stats.resyncsRequested).toBe(1);
  });

  it('an epoch change discards everything and refetches', async () => {
    const { s, m } = await fullGame();
    s.restart('epoch-b');
    for (const f of FRAMES) s.send(f);
    await until('the new epoch at seq 27', () => m.cursor?.epoch === 'epoch-b' && m.cursor.seq === 27);

    expect(m.stats.epochChanges).toBe(1);
    expect(m.stats.resyncsRequested).toBe(1);
    expect(s.resyncs).toBe(1);
    expect(m.view).toEqual(FIXTURE_VIEW);
  });

  it('stops resyncing when snapshots never catch up, and says so', () => {
    // A server whose snapshot cursor lags its own stream: every frame after
    // the snapshot is a gap. Stubbed, because it is the server being wrong.
    const acks: ((err: Error | null, response: unknown) => void)[] = [];
    const transport: MatchTransport = {
      on: () => {},
      emit: () => {},
      request: (_event, _payload, onAck) => acks.push(onAck),
      disconnect: () => {},
    };
    const m = startMatch({ matchId: 'm', transport });
    const lagging = { matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [FRAMES[0]] };
    acks.shift()!(null, lagging);
    for (let i = 0; i < 10; i += 1) {
      ingest(m, { matchId: 'm', cursor: { epoch: 'e', seq: 3 }, frame: FRAMES[1] });
      acks.shift()?.(null, lagging);
    }
    expect(m.stats.resyncsRequested).toBe(MAX_RESYNCS_WITHOUT_PROGRESS);
    expect(m.lastError).toMatch(/stopped after 3 resyncs/);
  });
});

// The operator, 2026-10-20, after a watcher sat on "Connecting…" with nothing logged: "we absolutely need logging".
describe('a board that never gets its snapshot says so', () => {
  it('reports a connect error, a refused join and, after the watchdog, no snapshot — and nothing once it has one', () => {
    vi.useFakeTimers();
    try {
      const handlers = new Map<string, (payload: unknown) => void>();
      const acks: ((err: Error | null, response: unknown) => void)[] = [];
      const transport: MatchTransport = {
        on: (event, handler) => void handlers.set(event, handler),
        emit: () => {},
        request: (_event, _payload, onAck) => acks.push(onAck),
        disconnect: () => {},
      };
      const reports: { what: string; detail: Record<string, unknown> }[] = [];
      const m = startMatch({ matchId: 'm', transport, report: (what, detail) => reports.push({ what, detail }) });
      handlers.get('connect_error')!(new Error('xhr poll error'));
      acks.shift()!(null, { error: 'match-starting' });
      vi.advanceTimersByTime(NO_SNAPSHOT_REPORT_MS);
      expect(reports.map((r) => r.what)).toEqual(['connect-error', 'snapshot-failed', 'no-snapshot']);
      expect(reports[0]!.detail).toMatchObject({ message: 'xhr poll error', connected: false, everConnected: false });
      expect(reports[1]!.detail.why).toMatch(/refused: match-starting/);
      closeMatch(m);

      const quiet: string[] = [];
      const again = startMatch({ matchId: 'm', transport, report: (what) => quiet.push(what) });
      acks.shift()!(null, { matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [FRAMES[0]] });
      vi.advanceTimersByTime(NO_SNAPSHOT_REPORT_MS);
      expect(quiet).toEqual([]);
      closeMatch(again);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a first join that times out before the socket connects', () => {
  it('is sent again on the first connect, and only when none is still waiting', () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    const acks: ((err: Error | null, response: unknown) => void)[] = [];
    const transport: MatchTransport = {
      on: (event, handler) => void handlers.set(event, handler),
      emit: () => {},
      request: (_event, _payload, onAck) => acks.push(onAck),
      disconnect: () => {},
    };
    const m = startMatch({ matchId: 'm', transport });
    expect(acks).toHaveLength(1);
    acks.shift()!(new Error('operation has timed out'), undefined);
    handlers.get('connect')!(undefined);
    expect(m.stats.joins).toBe(2);
    handlers.get('disconnect')!('transport close');
    handlers.get('connect')!(undefined);
    expect(m.stats.joins).toBe(2);
    acks.shift()!(null, { matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [FRAMES[0]] });
    expect(m.stats.snapshots).toBe(1);
    closeMatch(m);
  });

  // Match m-e449418e2aee, 2026-11-08: the first join was still waiting when the socket connected, so
  // the connect sent none, and it timed out 30 ms before the server's answer. The page read
  // "Connected, not seated." while the server held its seat and sent it the mulligan.
  it('still waiting when the socket connects, and then unanswered, is sent again', () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    const acks: ((err: Error | null, response: unknown) => void)[] = [];
    const transport: MatchTransport = {
      on: (event, handler) => void handlers.set(event, handler),
      emit: () => {},
      request: (_event, _payload, onAck) => acks.push(onAck),
      disconnect: () => {},
    };
    const m = startMatch({ matchId: 'm', transport });
    handlers.get('connect')!(undefined);
    expect(m.stats.joins, 'the connect leaves the waiting join alone').toBe(1);
    acks.shift()!(new Error('operation has timed out'), undefined);
    expect(m.stats.joins, 'the unanswered join is sent again').toBe(2);
    expect(m.awaitingSnapshot).toBe(true);
    acks.shift()!(null, { matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [FRAMES[0]] });
    expect(m.seat).toBe(0);
    closeMatch(m);
  });

  it('is sent again only so many times on a live socket, and not at all on a dropped one', () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    const acks: ((err: Error | null, response: unknown) => void)[] = [];
    const transport: MatchTransport = {
      on: (event, handler) => void handlers.set(event, handler),
      emit: () => {},
      request: (_event, _payload, onAck) => acks.push(onAck),
      disconnect: () => {},
    };
    const m = startMatch({ matchId: 'm', transport });
    handlers.get('connect')!(undefined);
    while (acks.length > 0) acks.shift()!(new Error('operation has timed out'), undefined);
    expect(m.stats.joins, 'the first join and five more').toBe(6);
    expect(m.lastError).toMatch(/not answered/);

    const dropped = startMatch({ matchId: 'm', transport });
    acks.shift()!(new Error('operation has timed out'), undefined);
    expect(dropped.stats.joins, 'a socket that is not up waits for its connect').toBe(1);
    expect(acks).toHaveLength(0);
    closeMatch(m);
    closeMatch(dropped);
  });

  it('a resync refused because this socket never joined joins instead', () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    const requests: { event: string; onAck: (err: Error | null, response: unknown) => void }[] = [];
    const transport: MatchTransport = {
      on: (event, handler) => void handlers.set(event, handler),
      emit: () => {},
      request: (event, _payload, onAck) => requests.push({ event, onAck }),
      disconnect: () => {},
    };
    const m = startMatch({ matchId: 'm', transport });
    handlers.get('connect')!(undefined);
    requests.shift()!.onAck(null, { matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [FRAMES[0]] });
    // A gap asks for a resync, which a reconnect's new socket carries before it has joined.
    handlers.get(MATCH_EVENTS.serverToClient)!({ matchId: 'm', cursor: { epoch: 'e', seq: 5 }, frame: FRAMES[1] });
    expect(requests.map((r) => r.event)).toEqual([MATCH_EVENTS.resync]);
    requests.shift()!.onAck(null, { error: 'not-joined' });
    expect(requests.map((r) => r.event)).toEqual([MATCH_EVENTS.join]);
    closeMatch(m);
  });
});

describe('a slow first connect', () => {
  it('is reported with how long it took and whether the page was hidden meanwhile; a quick one is not', () => {
    vi.useFakeTimers();
    const listeners = new Set<() => void>();
    const page = {
      visibilityState: 'visible' as DocumentVisibilityState,
      addEventListener: (_event: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_event: string, fn: () => void) => void listeners.delete(fn),
    };
    vi.stubGlobal('document', page);
    try {
      const open = (): { connect: () => void; reports: { what: string; detail: Record<string, unknown> }[]; m: LiveMatch } => {
        const handlers = new Map<string, ((payload: unknown) => void)[]>();
        const transport: MatchTransport = {
          on: (event, handler) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]),
          emit: () => {},
          request: () => {},
          disconnect: () => {},
        };
        const reports: { what: string; detail: Record<string, unknown> }[] = [];
        const m = startMatch({ matchId: 'm', transport, report: (what, detail) => reports.push({ what, detail }) });
        return { connect: () => handlers.get('connect')!.forEach((h) => h(undefined)), reports, m };
      };

      const slow = open();
      page.visibilityState = 'hidden';
      listeners.forEach((l) => l());
      page.visibilityState = 'visible';
      listeners.forEach((l) => l());
      vi.advanceTimersByTime(SLOW_CONNECT_REPORT_MS + 1);
      slow.connect();
      expect(slow.reports.map((r) => r.what)).toEqual(['slow-connect']);
      expect(slow.reports[0]!.detail).toMatchObject({ ms: SLOW_CONNECT_REPORT_MS + 1, wasHidden: true, visibility: 'visible', connected: true });
      expect(listeners.size, 'the page is watched only until the connect').toBe(0);
      closeMatch(slow.m);

      const quick = open();
      vi.advanceTimersByTime(SLOW_CONNECT_REPORT_MS);
      quick.connect();
      expect(quick.reports).toEqual([]);
      closeMatch(quick.m);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe('the socket transport', () => {
  // A join's ack timeout measures the server, not the connection: on prod the socket took ~10 s to
  // connect, and the join sent before it was timed from the moment it was queued.
  it('times a request from when it is sent on a connected socket, not from when it was queued', async () => {
    const serverRequire = createRequire(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../server/package.json'));
    const { Server } = serverRequire('socket.io') as {
      Server: new (http: HttpServer) => {
        use(fn: (socket: unknown, next: () => void) => void): void;
        on(event: 'connection', handler: (socket: { on(event: string, fn: (payload: unknown, ack: (r: unknown) => void) => void): void }) => void): void;
        close(): void;
      };
    };
    const http = createServer();
    const io = new Server(http);
    const CONNECT_MS = 1000;
    io.use((_socket, next) => void setTimeout(next, CONNECT_MS));
    io.on('connection', (socket) => socket.on('ping-me', (_payload, ack) => ack('pong')));
    await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
    const transport = socketIoMatchTransport({
      url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
      path: '/socket.io/',
      transports: ['websocket'],
      ackTimeoutMs: CONNECT_MS / 2,
    });
    try {
      const answer = await new Promise<{ err: Error | null; response: unknown }>((done) => transport.request('ping-me', {}, (err, response) => done({ err, response })));
      expect(answer.err).toBeNull();
      expect(answer.response).toBe('pong');
    } finally {
      transport.disconnect();
      io.close();
    }
  });

  // chips-clickable, run 42390533706: a press made while the socket was down never reached Forge.
  // socket.io sends an emit it buffered while down as the socket reconnects, ahead of the `connect`
  // that re-joins, and the server drops an act from a socket that has not joined.
  it('an act made while the socket is down reaches the server after the rejoin, not ahead of it', async () => {
    const serverRequire = createRequire(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../server/package.json'));
    type ServerSocket = {
      on(event: string, fn: (payload: unknown, ack?: (r: unknown) => void) => void): void;
      conn: { close(): void };
    };
    const { Server } = serverRequire('socket.io') as {
      Server: new (http: HttpServer) => {
        use(fn: (socket: unknown, next: () => void) => void): void;
        on(event: 'connection', handler: (socket: ServerSocket) => void): void;
        close(): void;
      };
    };
    const http = createServer();
    const io = new Server(http);
    // The server's rule (`games/magic/server/src/play/socket.ts`): an act counts only from a socket that has joined.
    const acts: { joined: boolean; payload: unknown }[] = [];
    const sockets: ServerSocket[] = [];
    let connections = 0;
    // The reconnect waits, so the press lands while the socket is down.
    io.use((_socket, next) => void setTimeout(next, ++connections === 1 ? 0 : 300));
    io.on('connection', (socket) => {
      sockets.push(socket);
      let joined = false;
      socket.on(MATCH_EVENTS.join, (_payload, ack) => {
        joined = true;
        ack?.({ matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [FRAMES[0]] });
      });
      socket.on(MATCH_EVENTS.clientToServer, (payload) => void acts.push({ joined, payload }));
    });
    await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
    const m = startMatch({
      matchId: 'm',
      tabId: 'tab-12345678',
      transport: socketIoMatchTransport({ url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, path: '/socket.io/', transports: ['websocket'] }),
    });
    try {
      await until('the first join', () => m.connected && m.stats.snapshots === 1);
      sockets[0]!.conn.close();
      await until('the drop', () => !m.connected);
      concede(m);
      await until('the rejoin', () => m.stats.snapshots === 2);
      await until('the act at the server', () => acts.length === 1);
      expect(acts).toEqual([{ joined: true, payload: { matchId: 'm', frame: { kind: 'act', method: 'concede' } } }]);
    } finally {
      closeMatch(m);
      io.close();
    }
  });
});

// Match m-ca7bad04b715, 2026-10-28: the server could not tell this tab's reconnect from a second window.
describe('a reconnect names its tab and says why it dropped', () => {
  it('sends the tab id with every join (not a resync), and reports the drop once the rejoin is answered', () => {
    vi.useFakeTimers();
    try {
      const handlers = new Map<string, (payload: unknown) => void>();
      const requests: { event: string; payload: unknown; onAck: (err: Error | null, response: unknown) => void }[] = [];
      const emitted: { event: string; payload: unknown }[] = [];
      const transport: MatchTransport = {
        on: (event, handler) => void handlers.set(event, handler),
        emit: (event, payload) => void emitted.push({ event, payload }),
        request: (event, payload, onAck) => void requests.push({ event, payload, onAck }),
        disconnect: () => {},
      };
      const snapshot = { matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [FRAMES[0]] };
      const m = startMatch({ matchId: 'm', transport, tabId: 'tab-12345678' });
      handlers.get('connect')!(undefined);
      expect(requests.map((r) => r.payload)).toEqual([{ matchId: 'm', tabId: 'tab-12345678' }]);
      requests.shift()!.onAck(null, snapshot);
      expect(emitted.filter((e) => e.event === 'forge:client'), 'a first join has nothing to report').toEqual([]);

      handlers.get('disconnect')!('ping timeout');
      vi.advanceTimersByTime(8000);
      handlers.get('connect')!(undefined);
      vi.advanceTimersByTime(300);
      expect(requests.map((r) => r.payload), 'the rejoin carries the same tab id').toEqual([{ matchId: 'm', tabId: 'tab-12345678' }]);
      expect(emitted.filter((e) => e.event === 'forge:client'), 'nothing until the rejoin is answered').toEqual([]);
      requests.shift()!.onAck(null, snapshot);
      expect(emitted.filter((e) => e.event === 'forge:client').map((e) => e.payload)).toEqual([
        { matchId: 'm', kind: 'connection', data: { what: 'rejoined', reason: 'ping timeout', downMs: 8000, joins: 2 } },
      ]);
      closeMatch(m);
    } finally {
      vi.useRealTimers();
    }
  });

  it('defaults to the page’s tab id, the same for every board the page opens', () => {
    const payloads: unknown[] = [];
    const transport: MatchTransport = { on: () => {}, emit: () => {}, request: (_e, payload) => void payloads.push(payload), disconnect: () => {} };
    const a = startMatch({ matchId: 'm', transport });
    const b = startMatch({ matchId: 'm', transport });
    expect(a.tabId).toMatch(/^[0-9a-f]{32}$/);
    expect(b.tabId).toBe(a.tabId);
    expect(payloads).toEqual([{ matchId: 'm', tabId: a.tabId }, { matchId: 'm', tabId: a.tabId }]);
    closeMatch(a);
    closeMatch(b);
  });
});

describe('a rejoin after a planned restart', () => {
  it('reads as updating until it is answered, and one after an unannounced drop does not', () => {
    const handlers = new Map<string, ((payload: unknown) => void)[]>();
    const fire = (event: string, payload?: unknown): void => handlers.get(event)?.forEach((h) => h(payload));
    const acks: ((err: Error | null, response: unknown) => void)[] = [];
    const transport: MatchTransport = {
      on: (event, handler) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]),
      emit: () => {},
      request: (_event, _payload, onAck) => acks.push(onAck),
      disconnect: () => {},
    };
    const snapshot = { matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [FRAMES[0]] };
    const m = startMatch({ matchId: 'm', transport });
    fire('connect');
    acks.shift()!(null, snapshot);
    expect(m.rejoin).toBeNull();

    fire(SERVER_RESTARTING_EVENT);
    fire('disconnect', 'transport close');
    fire('connect');
    expect(m.rejoin).toEqual({ updating: true });
    acks.shift()!(new Error('operation has timed out'), undefined);
    expect(m.rejoin, 'still updating while the join is sent again').toEqual({ updating: true });
    acks.shift()!(null, snapshot);
    expect(m.rejoin).toBeNull();

    fire('disconnect', 'ping timeout');
    fire('connect');
    expect(m.rejoin).toEqual({ updating: false });
    fire(SERVER_RESTARTING_EVENT);
    fire('disconnect', 'transport close');
    fire('connect');
    expect(m.rejoin, 'a restart under a waiting rejoin turns it to updating').toEqual({ updating: true });
    closeMatch(m);
  });
});

describe('showConfirmDialog, end to end', () => {
  it('the ask arrives, and the answer — the opposite of the default — reaches the server', async () => {
    const { s, m } = await fullGame();
    s.send(confirmAsk('c-1', true));
    await until('the ask', () => currentAsk(m) !== null);
    expect(currentAsk(m)).toMatchObject({ callId: 'c-1', title: 'Mulligan', defaultYes: true });

    expect(answerConfirm(m, 'c-1', false)).toBe(true);
    await until('the reply at the server', () => s.clientFrames().length === 1);
    const [reply] = s.clientFrames();
    expect(reply).toEqual({
      ok: true,
      value: { kind: 'reply', callId: 'c-1', method: 'showConfirmDialog', result: false },
    });
    expect(s.received.at(-1)?.payload).toMatchObject({ matchId: s.matchId });
    expect(currentAsk(m)).toBeNull();
  });

  it('one ask gets one answer: a second click sends nothing', async () => {
    const { s, m } = await fullGame();
    s.send(confirmAsk('c-2', false));
    await until('the ask', () => currentAsk(m) !== null);
    expect(answerConfirm(m, 'c-2', true)).toBe(true);
    expect(answerConfirm(m, 'c-2', false)).toBe(false);
    expect(answerConfirm(m, 'c-other', true)).toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(1);
    expect(m.stats.replies).toBe(1);
  });

  it('an answered ask the server re-sends before it reads the answer is not drawn again, and is never answered twice', async () => {
    // The race a resync opens: the snapshot's re-send of the open asks leaves the
    // server after this client's answer did, but before the server read it.
    const { s, m } = await fullGame();
    s.send(confirmAsk('c-4', false));
    await until('the ask', () => currentAsk(m) !== null);
    expect(answerConfirm(m, 'c-4', true)).toBe(true);
    s.send(confirmAsk('c-4', false));
    await sendAndApply(s, m, [sentinel()]);
    expect(currentAsk(m)).toBeNull();
    expect(answerConfirm(m, 'c-4', true)).toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(1);
    expect(m.stats).toMatchObject({ replies: 1, reasksDropped: 1 });
  });

  it('a new process may reuse an answered callId: after an epoch change it is a new question', async () => {
    const { s, m } = await fullGame();
    s.send(confirmAsk('c-5', false));
    await until('the ask', () => currentAsk(m) !== null);
    expect(answerConfirm(m, 'c-5', true)).toBe(true);
    s.restart('epoch-b');
    for (const f of FRAMES) s.send(f);
    await until('the new epoch at seq 27', () => m.cursor?.epoch === 'epoch-b' && m.cursor.seq === 27);
    s.send(confirmAsk('c-5', false));
    await until('the new ask', () => currentAsk(m)?.callId === 'c-5');
    expect(answerConfirm(m, 'c-5', false)).toBe(true);
    await until('both replies', () => s.clientFrames().length === 2);
  });

  it('a pending ask survives a resync: the server re-sends it after the snapshot', async () => {
    const s = (server = await startReplayServer());
    const m = await connect(s);
    await sendAndApply(s, m, FRAMES.slice(0, 5));
    s.send(confirmAsk('c-3'));
    await until('the ask', () => currentAsk(m)?.callId === 'c-3');

    s.lose(FRAMES[5]!);
    s.send(FRAMES[6]!);
    await until('the resync, and the ask again', () => m.stats.snapshots === 2 && currentAsk(m)?.callId === 'c-3');
    expect(m.stats.resyncsRequested).toBe(1);

    expect(answerConfirm(m, 'c-3', true)).toBe(true);
    await until('the reply', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { callId: 'c-3', result: true } });
  });
});

describe('the other fourteen asks: held open for their prompt, answered through the same seam', () => {
  it('an ask other than showConfirmDialog is held open, not aborted, and its answer reaches the server', async () => {
    const { s, m } = await fullGame();
    s.send(optionAsk('c-9'));
    await until('the ask', () => currentAsk(m)?.callId === 'c-9');
    await sendAndApply(s, m, [sentinel()]);
    expect(await s.framesFrom(m)).toHaveLength(0);
    expect(m.stats.aborts).toBe(0);

    expect(answerAsk(m, 'c-9', 'showOptionDialog', 1)).toBe(true);
    await until('the reply at the server', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toEqual({
      ok: true,
      value: { kind: 'reply', callId: 'c-9', method: 'showOptionDialog', result: 1 },
    });
    expect(currentAsk(m)).toBeNull();
  });

  it('refuses an answer for the wrong method, or one its wire schema rejects, and sends nothing', async () => {
    const { s, m } = await fullGame();
    s.send(optionAsk('c-10'));
    await until('the ask', () => currentAsk(m) !== null);
    expect(answerAsk(m, 'c-10', 'showConfirmDialog', true)).toBe(false);
    expect(answerConfirm(m, 'c-10', true)).toBe(false);
    expect(answerAsk(m, 'c-10', 'showOptionDialog', 'the first one')).toBe(false);
    expect(m.lastError).toMatch(/fails its wire schema/);
    expect(await s.framesFrom(m)).toHaveLength(0);
    expect(currentAsk(m)?.callId).toBe('c-10');
  });

  it('an ask that does not parse is still aborted, and the client resyncs', async () => {
    const { s, m } = await fullGame();
    s.sendRaw({
      matchId: s.matchId,
      cursor: { epoch: 'epoch-a', seq: 28 },
      frame: { kind: 'ask', callId: 'c-bad', method: 'showConfirmDialog', message: 'no buttons' },
    });
    await until('the resync', () => m.stats.snapshots === 2);
    expect(m.stats.invalid).toBe(1);
    expect((await s.framesFrom(m))[0]).toMatchObject({ ok: true, value: { kind: 'abort', callId: 'c-bad', reason: 'unsupported' } });
    expect(m.view).toEqual(FIXTURE_VIEW);
  });

  it('abortAsk gives up one open ask and never answers a closed one', async () => {
    const { s, m } = await fullGame();
    s.send(optionAsk('c-11'));
    await until('the ask', () => currentAsk(m) !== null);
    expect(abortAsk(m, 'c-11', 'unsupported', 'the prompt failed to draw')).toBe(true);
    expect(abortAsk(m, 'c-11', 'unsupported', 'again')).toBe(false);
    await until('the abort at the server', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { kind: 'abort', callId: 'c-11', reason: 'unsupported' } });
    expect(answerAsk(m, 'c-11', 'showOptionDialog', 0)).toBe(false);
  });

  it('closing the board with a question open cancels it', async () => {
    const { s, m } = await fullGame();
    s.send(confirmAsk('c-4'));
    await until('the ask', () => currentAsk(m) !== null);
    closeMatch(m);
    match = null;
    await until('the abort at the server', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { kind: 'abort', callId: 'c-4', reason: 'cancelled' } });
  });
});

describe('an open prompt never desyncs the board', () => {
  it('a second ask QUEUES behind the first: neither is dropped, and each gets exactly its own answer', async () => {
    // The server holds a seat's asks by callId (a probe can open one beside
    // the game's). An ask that replaced another would park Forge on the first.
    const { s, m } = await fullGame();
    s.send(optionAsk('c-first'));
    s.send(confirmAsk('c-second'));
    await until('both asks', () => m.asks.length === 2);
    expect(m.asks.map((a) => a.callId)).toEqual(['c-first', 'c-second']);
    expect(currentAsk(m)?.callId).toBe('c-first');

    expect(answerAsk(m, 'c-first', 'showOptionDialog', 0)).toBe(true);
    expect(currentAsk(m)?.callId).toBe('c-second');
    expect(answerConfirm(m, 'c-second', false)).toBe(true);
    await until('both replies', () => s.clientFrames().length === 2);
    expect(s.clientFrames().map((f) => (f.ok && f.value.kind !== 'act' ? [f.value.callId, f.value.kind] : null))).toEqual([
      ['c-first', 'reply'],
      ['c-second', 'reply'],
    ]);
    expect(m.stats.aborts).toBe(0);
  });

  it('a resync with two questions open gets BOTH back, in order, and neither is answered twice', async () => {
    const s = (server = await startReplayServer());
    const m = await connect(s);
    await sendAndApply(s, m, FRAMES.slice(0, 5));
    s.send(optionAsk('c-x'));
    s.send(confirmAsk('c-y'));
    await until('both asks', () => m.asks.length === 2);

    s.lose(FRAMES[5]!);
    s.send(FRAMES[6]!);
    await until('the resync, and both asks again', () => m.stats.snapshots === 2 && m.asks.length === 2);
    expect(m.asks.map((a) => a.callId)).toEqual(['c-x', 'c-y']);
    await sendAndApply(s, m, FRAMES.slice(7));
    expect(m.view).toEqual(FIXTURE_VIEW);
    expect(answerAsk(m, 'c-x', 'showOptionDialog', 0)).toBe(true);
    expect(answerAsk(m, 'c-x', 'showOptionDialog', 0)).toBe(false);
    expect(answerConfirm(m, 'c-y', true)).toBe(true);
    await until('two replies', () => s.clientFrames().length === 2);
  });

  it('closing with two questions open cancels BOTH', async () => {
    const { s, m } = await fullGame();
    s.send(optionAsk('c-a'));
    s.send(confirmAsk('c-b'));
    await until('both asks', () => m.asks.length === 2);
    closeMatch(m);
    match = null;
    await until('two aborts at the server', () => s.clientFrames().length === 2);
    expect(s.clientFrames().map((f) => (f.ok && f.value.kind === 'abort' ? f.value.callId : null)).sort()).toEqual(['c-a', 'c-b']);
  });

  it('state that arrives while a prompt is open is folded as if none were: same board, same cursor', async () => {
    const s = (server = await startReplayServer());
    const m = await connect(s);
    await sendAndApply(s, m, FRAMES.slice(0, 8));
    s.send(optionAsk('c-mid'));
    await until('the ask', () => currentAsk(m) !== null);

    // The rest of the game streams in with the question still unanswered.
    await sendAndApply(s, m, FRAMES.slice(8));
    expect(m.view).toEqual(FIXTURE_VIEW);
    expect(m.cursor).toEqual({ epoch: 'epoch-a', seq: FRAMES.length + 1 });
    expect(m.stats).toMatchObject({ gaps: 0, resyncsRequested: 0, invalid: 0 });
    expect(currentAsk(m)?.callId).toBe('c-mid');

    // And the answer, given after all of it, is still the one Forge asked for.
    expect(answerAsk(m, 'c-mid', 'showOptionDialog', 1)).toBe(true);
    await until('the reply', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { callId: 'c-mid', result: 1 } });
  });

  it('an epoch change drops the open prompt, and an answer to it afterwards sends nothing', async () => {
    const { s, m } = await fullGame();
    s.send(optionAsk('c-old'));
    await until('the ask', () => currentAsk(m) !== null);
    s.restart('epoch-b');
    for (const f of FRAMES) s.send(f);
    await until('the new epoch at seq 27', () => m.cursor?.epoch === 'epoch-b' && m.cursor.seq === 27);
    expect(currentAsk(m)).toBeNull();
    expect(answerAsk(m, 'c-old', 'showOptionDialog', 0)).toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(0);
    expect(m.view).toEqual(FIXTURE_VIEW);
  });
});

describe('what the client refuses', () => {
  it('a refused join is surfaced, not retried', async () => {
    const s = (server = await startReplayServer());
    s.refuseWith = 'no such match';
    const m = startMatch({
      matchId: s.matchId,
      transport: socketIoMatchTransport({ url: s.url, path: '/socket.io/', transports: ['websocket'] }),
    });
    match = m;
    await until('the refusal', () => m.lastError !== null);
    expect(m.lastError).toBe(`${MATCH_EVENTS.join} was refused: no such match`);
    expect(m.view).toBeNull();
    expect(s.joins).toBe(1);
  });

  it('a frame for another match is refused and does not move the cursor', async () => {
    const { s, m } = await fullGame();
    s.sendRaw({ ...s.sent(27), matchId: 'someone-else', cursor: { epoch: 'epoch-a', seq: 28 } });
    await sendAndApply(s, m, [sentinel()]);
    expect(m.stats.invalid).toBe(1);
    expect(m.cursor).toEqual({ epoch: 'epoch-a', seq: 28 });
    expect(m.stats.resyncsRequested).toBe(0);
  });
});

describe('the viewer comes from the snapshot', () => {
  it('a playerId that names no seat hides EVERY hand rather than showing one', async () => {
    const s = (server = await startReplayServer({ playerId: 99 }));
    const m = await connect(s);
    await sendAndApply(s, m, FRAMES);
    expect(m.view!.players.map((p) => [p.id, p.isViewer, p.hand, p.handCount])).toEqual([
      [0, false, null, 5],
      [1, false, null, 2],
    ]);
  });
});

const clear = () => parseServerFrame({ kind: 'notify', method: 'clearSelectables' });
const clearActionable = () => parseServerFrame({ kind: 'notify', method: 'clearWeaklySelectable' });

/** Card ids on the fixture board: the viewer's battlefield, and the opponent's. */
function ids(m: LiveMatch): { mine: number[]; theirs: number[] } {
  const players = m.view!.players;
  const mine = players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
  const theirs = players.find((p) => !p.isViewer)!.battlefield.map((c) => c.id);
  expect(mine.length).toBeGreaterThan(1);
  expect(theirs.length).toBeGreaterThan(0);
  return { mine, theirs };
}

/** The ids of the viewer's own untapped battlefield cards: a tapped one Forge offers is an untap click in any input. */
function myUntapped(m: LiveMatch): number[] {
  const ids = m.view!.players.find((p) => p.isViewer)!.battlefield.filter((c) => !c.tapped).map((c) => c.id);
  expect(ids.length).toBeGreaterThan(1);
  return ids;
}

/** The id of a NON-land on the viewer's own battlefield — the fixture's first slot is a land. */
function myNonLand(m: LiveMatch): number {
  const me = m.view!.players.find((p) => p.isViewer)!;
  const card = me.battlefield.find((c) => !c.card.typeLine.includes('Land'));
  if (card === undefined) throw new Error('the fixture has no non-land card on the viewer’s battlefield');
  return card.id;
}

/** The id of a LAND on the viewer's own battlefield. */
function myLand(m: LiveMatch): number {
  const me = m.view!.players.find((p) => p.isViewer)!;
  const card = me.battlefield.find((c) => c.card.typeLine.includes('Land'));
  if (card === undefined) throw new Error('the fixture has no land on the viewer’s battlefield');
  return card.id;
}

/** The id of a card in the viewer's own HAND matching `wantLand` (true: a land; false: a non-land). */
function myHandCard(m: LiveMatch, wantLand: boolean): number {
  const me = m.view!.players.find((p) => p.isViewer)!;
  const card = (me.hand ?? []).find((c) => c.card.typeLine.includes('Land') === wantLand);
  if (card === undefined) throw new Error(`the fixture's hand has no ${wantLand ? 'land' : 'non-land'} card`);
  return card.id;
}

const cardAct = (id: number) => ({
  ok: true,
  value: { kind: 'act', method: 'selectCard', card: { kind: 'card', id }, otherCardViewsToSelect: [], triggerEvent: null },
});
/** A click answering an open selection: marked so the bridge keeps it off the next input. */
const selectionAct = (id: number) => ({ ok: true, value: { ...cardAct(id).value, forSelection: true } });

/** The Game object's wire key, and one synthetic delta. */
const GAME_KEY = String((DELTA_TYPE.game << 28) | 1);
let seq = FRAMES.length;

/** Send a known-good act and require it to be the first thing the server got. */
async function barrier(s: ReplayServer, m: LiveMatch, id: number): Promise<void> {
  await sendAndApply(s, m, [promptFrame('barrier'), weaklyFrame([id])]);
  // A click while a selection is still open answers it, and is marked so (`selectCard`'s `forSelection`).
  const expected = m.selectables === null ? cardAct(id) : selectionAct(id);
  expect(selectCard(m, id)).toBe(true);
  await until('the barrier act', () => s.clientFrames().length >= 1);
  expect(s.clientFrames()).toEqual([expected]);
}

describe('clicking the board: only what Forge offered', () => {
  /*
   * THE mutation target for Wave 19 §B item 1 (the operator's #1 complaint).
   * The old code answered "Forge has named nothing" with "then offer
   * everything", and this is the case that says otherwise.
   */
  it('Forge has named nothing: an input is live and the board offers NOTHING', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    // Forge's input has shown itself — prompt and an enabled bar — but it has
    // sent neither a selection nor an actionable set.
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(m.inputLive).toBe(true);
    expect(m.selectables).toBeNull();
    expect(m.weaklySelectable).toBeNull();

    const open = boardInteraction(m);
    expect(open.selectable.size).toBe(0);
    expect(open.selectablePlayers.size).toBe(0);
    // Every card the seat can see, and every player: none of them is offered.
    for (const id of [...mine, ...theirs]) expect(open.selectable.has(id)).toBe(false);
    for (const p of m.view!.players) expect(open.selectablePlayers.has(p.id)).toBe(false);
    expect(selectCard(m, mine[0]!)).toBe(false);
    expect(selectPlayer(m, 1)).toBe(false);
    await barrier(s, m, theirs[0]!);
  });

  it('setWeaklySelectable is Forge’s answer at priority: exactly those cards, and no player', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    // Forge weights its list — a card twice when the auto-tap preview names it
    // too. Membership is all a board needs, and a duplicate is not two cards.
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame([mine[0]!, mine[0]!, theirs[0]!])]);
    expect(m.weaklySelectable).toEqual(new Set([mine[0], theirs[0]]));
    const open = boardInteraction(m);
    expect(open.selectable).toEqual(new Set([mine[0], theirs[0]]));
    expect(open.selectablePlayers.size).toBe(0);
    expect(selectCard(m, mine[1]!)).toBe(false);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await until('the act', () => s.clientFrames().length === 1);
    expect(s.clientFrames()).toEqual([cardAct(mine[0]!)]);
  });

  it('an EMPTY actionable set is Forge saying "nothing here", not "I have not spoken"', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame([])]);
    expect(m.weaklySelectable).toEqual(new Set());
    expect(boardInteraction(m).selectable.size).toBe(0);
    expect(selectCard(m, mine[0]!)).toBe(false);
    await barrier(s, m, mine[1]!);
  });

  it('clearWeaklySelectable ends the offer, and leaves the bar where it is', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!])]);
    expect(boardInteraction(m).selectable).toEqual(new Set([mine[0]]));

    await sendAndApply(s, m, [clearActionable()]);
    expect(m.weaklySelectable).toBeNull();
    expect(boardInteraction(m).selectable.size).toBe(0);
    // Still drawn (`./offer-hold.ts`), so the press is kept for Forge's next set — and a pass drops it.
    expect(selectCard(m, mine[0]!)).toBe(true);
    // The input has not been answered, so the bar Forge sent is still pressable.
    expect(m.inputLive).toBe(true);
    expect(pressButton(m, 'ok')).toBe(true);
    await until('the press', () => s.clientFrames().length === 1);
    expect(s.clientFrames().map((f) => (f.ok && 'method' in f.value ? f.value.method : null))).toEqual(['selectButtonOk']);
  });

  it('a card Forge dropped from the view is not offered, whichever list still names it', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame([mine[0]!, 999_999])]);
    expect(m.weaklySelectable!.has(999_999)).toBe(true);
    expect(boardInteraction(m).selectable).toEqual(new Set([mine[0]]));
    expect(selectCard(m, 999_999)).toBe(false);
    await barrier(s, m, mine[1]!);
  });

  it('setSelectables is held with its min and max, REPLACED by the next set, and dropped by clearSelectables', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    await sendAndApply(s, m, [selectablesFrame([mine[0]!, theirs[0]!], 1, 2)]);
    expect(m.selectables).toEqual({ cards: new Set([mine[0], theirs[0]]), min: 1, max: 2, players: null });
    expect(boardInteraction(m).selectable).toEqual(new Set([mine[0], theirs[0]]));

    await sendAndApply(s, m, [selectablesFrame([mine[1]!], 0, 1)]);
    expect(m.selectables).toEqual({ cards: new Set([mine[1]]), min: 0, max: 1, players: null });
    expect(boardInteraction(m).selectable).toEqual(new Set([mine[1]]));

    await sendAndApply(s, m, [clear()]);
    expect(m.selectables).toBeNull();
    expect(boardInteraction(m).selectable.size).toBe(0);
  });

  it('a selection OUTRANKS the actionable set: only Forge’s targets, and the players a selection takes', async () => {
    const { s, m } = await fullGame();
    const { theirs } = ids(m);
    const mine = myUntapped(m);
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame([mine[0]!, mine[1]!])]);
    expect(boardInteraction(m).selectablePlayers.size).toBe(0);

    // The spell is cast; Forge's targeting input opens.
    await sendAndApply(s, m, [selectablesFrame([theirs[0]!], 1, 1)]);
    const open = boardInteraction(m);
    expect(open.selectable).toEqual(new Set([theirs[0]]));
    expect(open.selectablePlayers).toEqual(new Set(m.view!.players.map((p) => p.id)));
    expect(selectCard(m, mine[0]!)).toBe(false);
    await barrier(s, m, theirs[0]!);
  });

  it('a click that answers a selection says so, for the bridge to keep it off the next input; a play says nothing', async () => {
    const { s, m } = await fullGame();
    const mine = myUntapped(m);
    await sendAndApply(s, m, [promptFrame('Select cards'), selectablesFrame([mine[0]!], 1, 1)]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await until('the answer at the server', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { method: 'selectCard', card: { id: mine[0] }, forSelection: true } });

    await sendAndApply(s, m, [clear(), promptFrame('Priority'), weaklyFrame([mine[1]!])]);
    expect(selectCard(m, mine[1]!)).toBe(true);
    await until('the play at the server', () => s.clientFrames().length === 2);
    const play = s.clientFrames()[1];
    expect(play).toMatchObject({ ok: true, value: { method: 'selectCard', card: { id: mine[1] } } });
    expect(play && play.ok ? 'forSelection' in play.value : true, 'a play carries no selection mark').toBe(false);
  });

  it('a click on a selectable Forge has CLEARED sends nothing', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Select targets'), selectablesFrame([mine[0]!], 1, 1), clear()]);
    expect(selectCard(m, mine[0]!)).toBe(false);
    await barrier(s, m, mine[1]!);
  });

  it('a click on a card only the REPLACED set held sends nothing', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    await sendAndApply(s, m, [selectablesFrame([mine[0]!, theirs[0]!], 1, 1), selectablesFrame([theirs[0]!], 1, 1)]);
    expect(selectCard(m, mine[0]!)).toBe(false);
    expect(selectCard(m, theirs[0]!)).toBe(true);
    await until('the act', () => s.clientFrames().length === 1);
    expect(s.clientFrames()).toEqual([selectionAct(theirs[0]!)]);
  });

  it('a card clicked is spent until Forge speaks again: a double click sends once', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame([mine[0]!, mine[1]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    expect(selectCard(m, mine[0]!)).toBe(false);
    // Another card Forge named is still Forge's to judge: an ignored click gets no answer.
    expect(selectCard(m, mine[1]!)).toBe(true);
    await until('two acts', () => s.clientFrames().length === 2);
    expect(s.clientFrames()).toEqual([cardAct(mine[0]!), cardAct(mine[1]!)]);

    await sendAndApply(s, m, [promptFrame('Priority again')]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await until('the third act', () => s.clientFrames().length === 3);
    expect(m.stats.replies).toBe(3);
  });

  it('nothing is clicked while a question is open, before Forge has shown an input, or for an id not on the board', async () => {
    const { s, m } = await fullGame();
    const mine = myUntapped(m);
    expect(selectCard(m, mine[0]!)).toBe(false);
    expect(selectPlayer(m, 1)).toBe(false);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!]), optionAsk('c-open')]);
    expect(boardInteraction(m).selectable.size).toBe(0);
    expect(selectCard(m, mine[0]!)).toBe(false);
    expect(pressButton(m, 'ok')).toBe(false);
    expect(answerAsk(m, 'c-open', 'showOptionDialog', 0)).toBe(true);
    await until('the reply', () => s.clientFrames().length === 1);
    expect(selectCard(m, 999_999)).toBe(false);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await until('the act', () => s.clientFrames().length === 2);
    expect(s.clientFrames().map((f) => (f.ok && 'method' in f.value ? f.value.method : null))).toEqual(['showOptionDialog', 'selectCard']);
  });

  /*
   * J12 (wave 64): `lastSelectedCard` used to survive a card-less ask
   * entirely, so `clickOrigin`'s fallback (`gestures/install.ts`) could
   * still anchor a click-targeting arrow to a card the player clicked for a
   * PREVIOUS, already-finished action — stale by the time a plain yes/no
   * opens with nothing to do with it. `showConfirmDialog`/`showOptionDialog`/
   * `showInputDialog` never carry a card on their own wire shape
   * (`games/magic/packages/forge-wire/src/tier-a.ts`); a NEW one of these clears it.
   */
  it('J12: a card-less ask (showOptionDialog) clears `lastSelectedCard` — a stale click must not supply the next arrow a tail', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame([mine[0]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    expect(m.lastSelectedCard).toBe(mine[0]);
    s.send(optionAsk('c-ae-j12'));
    await until('the card-less ask', () => currentAsk(m) !== null);
    expect(m.lastSelectedCard).toBeNull();
  });

  it('a refusal marks the card whose click began the act — not a target picked after it — and the mark goes', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    const flash = parseServerFrame({ kind: 'notify', method: 'flashIncorrectAction' });
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await sendAndApply(s, m, [promptFrame('Select target'), selectablesFrame([theirs[0]!], 1, 1)]);
    expect(selectCard(m, theirs[0]!)).toBe(true);
    expect(m.actCard).toBe(mine[0]);
    // The mark goes on a timer, and a timer counts from its event-loop turn's own start, not from the
    // moment it was set: on a busy host the wall clock saw a 900 ms mark gone after 805. So the timer's
    // clock is the one read — a fake one, moving with real time so the socket still runs, read in the
    // turn that sets the mark (`untilMatch` runs its check there) and again once the mark is gone.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let marked = 0;
    for (const f of [clear(), parseServerFrame(promptFrame('Priority')), parseServerFrame(buttonsFrame({ enable1: true, enable2: false })), flash]) s.send(f);
    await untilMatch(m, () => {
      expect(m.refused).toEqual({ card: mine[0], seq: 1 });
      marked = Date.now();
    });
    // no payment was open when this flash landed — `InputPassPriority`'s own shape, not the
    // auto-cancel's — so the classifier says nothing rather than guess.
    expect(m.mistake).toBeNull();
    await until('the mark to go', () => m.refused === null);
    expect(Date.now() - marked).toBeGreaterThanOrEqual(REFUSED_MS);
  });

  it('a refusal with no act of this seat behind it marks nothing', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), parseServerFrame({ kind: 'notify', method: 'flashIncorrectAction' })]);
    expect(m.refused).toBeNull();
    expect(m.mistake).toBeNull();
  });

  it('a button press spends the whole input: a click under it waits for the next one, and is sent there once', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!])]);
    expect(pressButton(m, 'ok')).toBe(true);
    expect(boardInteraction(m).selectable.size).toBe(0);
    expect(selectCard(m, mine[0]!), 'kept, the offer being drawn').toBe(true);
    await until('the press', () => s.clientFrames().length === 1);
    await sendAndApply(s, m, [promptFrame('Next'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!])]);
    await until('the click', () => s.clientFrames().length === 2);
    expect(s.clientFrames().map((f) => (f.ok && 'method' in f.value ? f.value.method : null))).toEqual(['selectButtonOk', 'selectCard']);
  });

  it('a press holds the bar back until Forge shows the next one, and never longer than HOLD_MAX_MS', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(pressButton(m, 'ok')).toBe(true);
    expect(m.barHold?.reason).toBe('pressed-ok');
    // The server's bar is never edited: the hold is the only thing between it and the screen.
    expect(m.buttons?.enable1).toBe(true);
    expect(liveBar(m)?.enable1).toBe(false);
    expect(pressButton(m, 'ok')).toBe(false);
    s.holdClock.advance(HOLD_MAX_MS - 1);
    expect(liveBar(m)?.enable1, 'Forge silent, inside the bound').toBe(false);
    // Forge says nothing more: the bar it showed is live again, as are the board's clicks.
    s.holdClock.advance(1);
    expect(m.barHold).toBeNull();
    expect(liveBar(m)?.enable1).toBe(true);
    expect(m.inputLive).toBe(true);
    expect(pressButton(m, 'ok')).toBe(true);
    await until('both presses', () => s.clientFrames().length === 2);
  });

  it('the next updateButtons lifts a hold at once, whatever it says', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(pressButton(m, 'ok')).toBe(true);
    await sendAndApply(s, m, [buttonsFrame({ enable1: true, enable2: false })]);
    expect(m.barHold).toBeNull();
    expect(liveBar(m)?.enable1).toBe(true);
  });

  /*
   * ee-thicket (proof run 42160571843): a pick of {R}{G} on Fire-Lit Thicket's ring, then Forge's payment of
   * the filter's own {R/G} — a prompt about the Thicket — then its colour question. The payment dropped the
   * pick, and the ring asked for the combination it had already been given.
   */
  it('a mana pick outlives the prompt that pays its own ability, and no other prompt', async () => {
    const { s, m } = await fullGame();
    const about = (card: number | null) =>
      parseServerFrame(promptFrame('Pay Mana Cost: {R/G}', { card }));
    m.manaIntent = { colors: ['R', 'G'], source: 40 };
    await sendAndApply(s, m, [about(40), buttonsFrame({ enable1: true, enable2: false })]);
    expect(m.manaIntent, 'paying the Thicket’s own cost keeps the pick').toEqual({ colors: ['R', 'G'], source: 40 });
    await sendAndApply(s, m, [about(41), buttonsFrame({ enable1: true, enable2: false })]);
    expect(m.manaIntent, 'a prompt about another card drops it').toBeNull();
    m.manaIntent = { colors: ['R', 'G'], source: 40 };
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(m.manaIntent, 'so does a prompt about no card').toBeNull();
  });

  it('"same target for all" rides on the pick while identical triggers wait, and is gone with the next question', async () => {
    const { s, m } = await fullGame();
    const { theirs } = ids(m);
    const target = (more: number) =>
      parseServerFrame({ ...promptFrame('Valakut, the Molten Pinnacle - Select any target'), targetAbility: { hostCard: { kind: 'card', id: 40 }, abilityId: 7, trigger: '40:9', more } });
    await sendAndApply(s, m, [target(2), selectablesFrame([theirs[0]!], 1, 1)]);
    expect(m.promptTargetMore).toBe(2);
    setSameTarget(m, true);
    expect(selectPlayer(m, 1)).toBe(true);
    await until('the act', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toEqual({ ok: true, value: { kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: 1 }, triggerEvent: null, sameTarget: true } });

    await sendAndApply(s, m, [target(0), selectablesFrame([theirs[0]!], 1, 1)]);
    expect(m.sameTarget, 'unticked for each new question').toBe(false);
    setSameTarget(m, true);
    expect(selectPlayer(m, 1)).toBe(true);
    await until('the second act', () => s.clientFrames().length === 2);
    expect(s.clientFrames()[1], 'nothing waits behind the last one').toEqual({ ok: true, value: { kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: 1 }, triggerEvent: null } });
  });

  /*
   * cut3 valakut2 (m-bd6418a7bf16, seat 0, wire seq 122–190): the first trigger's sheet, answered with
   * the box ticked, came back for ~0.4 s while the other nine resolved. After its clearSelectables the
   * server sent no new question, only an empty mark for the last trigger (seq 184, ahead of its held
   * set) and the auto-passed priority's offer (seq 189). Each set `inputLive`, and the answered
   * prompt's `targetAbility.more` was still there to draw the box from.
   */
  it('an answered target question is not drawn again by what arrives after it, only by a new one', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    const target = (more: number) =>
      parseServerFrame({ ...promptFrame('Valakut, the Molten Pinnacle - Select any target'), targetAbility: { hostCard: { kind: 'card', id: 40 }, abilityId: 7, trigger: '40:9', more }, selection: { targets: true } });
    await sendAndApply(s, m, [selectablesFrame([theirs[0]!], 1, 1), highlightFrame([], true), target(9), buttonsFrame({ enable1: false, enable2: false })]);
    expect(sameTargetOffered(m)).toBe(true);
    setSameTarget(m, true);
    expect(selectPlayer(m, 1)).toBe(true);
    await sendAndApply(s, m, [highlightFrame([1], true, 'player'), highlightFrame([1], false, 'player'), clear()]);
    expect(sameTargetOffered(m), 'gone on the answer').toBe(false);
    const after: Array<[string, ServerFrame]> = [
      ['the last trigger’s empty mark', parseServerFrame(highlightFrame([], true))],
      ['the withheld priority’s offer', parseServerFrame(weaklyFrame([mine[0]!]))],
      ['its end', clearActionable()],
      ['a bar', parseServerFrame(buttonsFrame({ enable1: false, enable2: false }))],
    ];
    for (const [what, frame] of after) {
      await sendAndApply(s, m, [frame]);
      expect(sameTargetOffered(m), what).toBe(false);
      expect(m.promptSelection, what).toBeNull();
    }
    await sendAndApply(s, m, [selectablesFrame([theirs[0]!], 1, 1), target(3)]);
    expect(sameTargetOffered(m), 'a new question draws it').toBe(true);
  });

  it('selectPlayer carries the player, and a snapshot is followed by the selection the server re-sends', async () => {
    const { s, m } = await fullGame();
    const { theirs } = ids(m);
    await sendAndApply(s, m, [promptFrame('Target'), selectablesFrame([theirs[0]!], 1, 1)]);
    expect(selectPlayer(m, 1)).toBe(true);
    expect(selectPlayer(m, 1)).toBe(false);
    await until('the act', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toEqual({
      ok: true,
      value: { kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: 1 }, triggerEvent: null },
    });

    s.lose(parseServerFrame(promptFrame('lost')));
    s.send(parseServerFrame(promptFrame('after the gap')));
    await until('the resync', () => m.stats.snapshots === 2);
    // Wave 31 §S (P10): the snapshot clears what the client held, and the
    // server then re-sends the open selection as normal frames — a reload with a
    // selection open is no longer a soft-lock.
    await until('the selection to be re-sent', () => m.selectables !== null);
    expect([...m.selectables!.cards]).toEqual([theirs[0]]);
    expect(m.weaklySelectable).toBeNull();
    expect(selectCard(m, theirs[0]!)).toBe(true);
  });
});

/*
 * `reportRefusedClick`'s `reason` (`refusal()`) feeds `mistakes.ts`'s classifier, which is
 * proved on its own in `mistakes.test.ts` — this block proves the WIRING: the live `match.view`
 * (`numLandThisTurn`/`maxLandPlay`, `hasPriority`, a card's `summoningSick`) reaches the classifier
 * on a real refusal, and the result lands on `match.mistake` and the telemetry's `said` field. The
 * view is patched directly, the same device `attackersLeft`'s own tests use above (`withMine`): the
 * wire path that fills `numLandThisTurn`/`maxLandPlay` is `adapter.test.ts`'s own proof, not this
 * file's.
 */
describe('the mistake bubble’s classifier, wired to a live refusal', () => {
  type ViewerPatch = Partial<BoardView['players'][number]>;
  const patchViewer = (m: LiveMatch, patch: ViewerPatch): void => {
    const view = m.view!;
    m.view = { ...view, players: view.players.map((p) => (p.isViewer ? { ...p, ...patch } : p)) };
  };
  const mockCard = (id: number, typeLine: string, extra: Partial<BoardCard> = {}): BoardCard => ({
    id,
    card: { cardId: `mock-${id}`, name: `Mock ${id}`, manaCost: [], manaValue: 0, colors: [], typeLine, oracleText: '', setCode: 'TST', collectorNumber: '1', rarity: 'common' as const },
    tapped: false,
    summoningSick: false,
    damage: 0,
    counters: [],
    attacking: false,
    blocking: false,
    token: false,
    ...extra,
  });

  it('a second land press is "land", exactly when numLandThisTurn reaches maxLandPlay — not before', async () => {
    const { s, m } = await fullGame();
    const other = myHandCard(m, false);
    const land = mockCard(555_001, 'Basic Land — Forest');
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([other])]);
    patchViewer(m, { hand: [...(m.view!.players.find((p) => p.isViewer)!.hand ?? []), land], numLandThisTurn: 0, maxLandPlay: 1 });
    expect(selectCard(m, land.id)).toBe(false);
    expect(m.mistake, 'the limit is not reached yet').toBeNull();
    patchViewer(m, { numLandThisTurn: 1 });
    const woken: number[] = [];
    const off = subscribe(m, () => woken.push(m.revision));
    expect(selectCard(m, land.id)).toBe(false);
    off();
    expect(m.mistake).toEqual({ key: 'land', seq: 1 });
    expect(woken.length, 'the board is woken to draw it, with nothing else from Forge').toBeGreaterThan(0);
    await until('the telemetry', () => s.received.filter((r) => r.event === 'forge:client').length >= 2);
    const clicks = s.received.filter((r) => r.event === 'forge:client');
    expect(clicks.at(-1)?.payload).toMatchObject({ data: { what: 'click-refused', reason: 'not-offered', said: 'land' } });
  });

  it('a press with no priority is "priority" — the card shake’s own gate, not the click’s target', async () => {
    const { s, m } = await fullGame();
    const card = myNonLand(m);
    await sendAndApply(s, m, [clearActionable(), promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    patchViewer(m, { hasPriority: false });
    expect(selectCard(m, card)).toBe(false);
    expect(m.mistake).toEqual({ key: 'priority', seq: 1 });
  });

  it('an attack aim at a summoning-sick creature is "sick" (the operator’s own wording)', async () => {
    const { s, m } = await fullGame();
    const sick = mockCard(555_002, 'Creature — Bear', { summoningSick: true });
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([myLand(m)])]);
    patchViewer(m, { battlefield: [...m.view!.players.find((p) => p.isViewer)!.battlefield, sick] });
    expect(selectCard(m, sick.id)).toBe(false);
    expect(m.mistake).toEqual({ key: 'sick', seq: 1 });
  });

  it('a plain "not-offered" on a nonland spell says nothing — ambiguous, so the classifier is silent', async () => {
    const { s, m } = await fullGame();
    const spell = myHandCard(m, false);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([myLand(m)])]);
    expect(selectCard(m, spell)).toBe(false);
    expect(m.mistake).toBeNull();
  });
});

/*
 * `nothingToDecide` — wave 35 §S shape 3. Three states for `weaklySelectable`
 * (null, empty, non-empty) and two for `selectables`/`asks`, and only ONE
 * combination is "nothing to decide": no ask, no selection, and Forge's
 * actionable set explicitly empty.
 */
/**
 * The operator, 2026-10-16, on activating Nomads en-Kor and choosing its target: *"everything
 * turns black then things turn green again … can we remove the intermittent flashing to black?"*
 * Between a click and Forge's next input the board is told "nothing" several times over — the
 * input stopping, the asks the browser answers itself — and `drawnOffer` keeps the last offer
 * drawn through that silence. `boardInteraction`, what a click may SEND, never holds.
 */
describe('an act names the input of the window it was made on (#40)', () => {
  const sentEnvelopes = (s: ReplayServer) => s.received.filter((r) => r.event === 'forge:c2s').map((r) => r.payload as { frame: { method?: string }; input?: number });

  it('a click carries the input of the window drawn', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const target = m.stats.applied + 3;
    s.send(parseServerFrame(promptFrame('Priority')), 41);
    s.send(parseServerFrame(buttonsFrame({ enable1: true, enable2: false })), 41);
    s.send(parseServerFrame(weaklyFrame([mine[0]!])), 41);
    await until('the window', () => m.stats.applied >= target);
    expect(m.inputId).toBe(41);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await until('the click at the server', () => sentEnvelopes(s).length === 1);
    expect(sentEnvelopes(s)[0]).toMatchObject({ frame: { method: 'selectCard' }, input: 41 });
  });

  it('a window frame the server named no input for leaves none: the next act names none', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const target = m.stats.applied + 4;
    s.send(parseServerFrame(promptFrame('Priority')), 41);
    s.send(parseServerFrame(promptFrame('Priority')));
    s.send(parseServerFrame(buttonsFrame({ enable1: true, enable2: false })));
    s.send(parseServerFrame(weaklyFrame([mine[0]!])));
    await until('the window', () => m.stats.applied >= target);
    expect(m.inputId).toBeNull();
    expect(selectCard(m, mine[0]!)).toBe(true);
    await until('the click at the server', () => sentEnvelopes(s).length === 1);
    expect(sentEnvelopes(s)[0]).not.toHaveProperty('input');
  });

  /*
   * Monkey run 44985866898, m-083b80e06bc0 (1 Land Belcher, #90): input 71 offered Seething Song,
   * then Forge's yield prompt ("Yielding until end of turn", `updateAutoPassPrompt`, no input open)
   * came 66 ms before its `clearWeaklySelectable`. A click in between named no input, waited in
   * Forge's act gate for the next one, and End of Combat's priority refused it.
   */
  it('an offer outlives no input: under a window of another input, its cards are not clickable', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const target = m.stats.applied + 4;
    s.send(parseServerFrame(weaklyFrame([mine[0]!])), 71);
    s.send(parseServerFrame(promptFrame('Priority')), 71);
    s.send(parseServerFrame(buttonsFrame({ enable1: true, enable2: false })), 71);
    s.send(parseServerFrame(promptFrame('Yielding until end of turn.\nYou may cancel this yield to take an action.')));
    await until('the yield', () => m.stats.applied >= target);
    expect(boardInteraction(m).selectable.has(mine[0]!)).toBe(false);
    expect(selectCard(m, mine[0]!)).toBe(false);
    expect(sentEnvelopes(s)).toHaveLength(0);
  });

  it('the offer stands under the next frame of its own input', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const target = m.stats.applied + 3;
    s.send(parseServerFrame(promptFrame('Priority')), 71);
    s.send(parseServerFrame(weaklyFrame([mine[0]!])), 71);
    s.send(parseServerFrame(buttonsFrame({ enable1: true, enable2: false })), 71);
    await until('the window', () => m.stats.applied >= target);
    expect(boardInteraction(m).selectable.has(mine[0]!)).toBe(true);
  });

  it('a state frame between windows leaves the window’s input standing', async () => {
    const { s, m } = await fullGame();
    const target = m.stats.applied + 2;
    s.send(parseServerFrame(promptFrame('Priority')), 41);
    s.send(clearActionable());
    await until('the frames', () => m.stats.applied >= target);
    expect(m.inputId).toBe(41);
  });
});

describe('a mark a target selection sends after it closed', () => {
  /*
   * Monkey run 42393623986, m-db4cd5c0ce22 (Tezzeret Control): Tezzeret's -1 targeted Inkmoth Nexus;
   * `InputSelectTargets` marked it, unmarked it in `done()`, cleared its selection, and only then did
   * its constructor's EDT mark arrive. The card read clickable for two turns; Forge refused all 25 clicks.
   */
  it('the late mark is dropped: the card is not offered, and not drawn marked', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [nexus, other] = [mine[0]!, mine[1]!];
    await sendAndApply(s, m, [promptFrame('Select target artifact'), selectablesFrame([nexus, other], 1, 1), highlightFrame([nexus], true), highlightFrame([nexus], false), clear(), highlightFrame([nexus], true)]);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([other])]);
    expect(m.highlighted?.has(nexus) ?? false, 'not drawn marked').toBe(false);
    expect(boardInteraction(m).selectable).toEqual(new Set([other]));
  });

  it('a mark after Forge shows its next input is that input’s own: kept', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [nexus, other] = [mine[0]!, mine[1]!];
    await sendAndApply(s, m, [promptFrame('Select target artifact'), selectablesFrame([nexus, other], 1, 1), highlightFrame([nexus], true), highlightFrame([nexus], false), clear()]);
    await sendAndApply(s, m, [promptFrame('Declare attackers'), buttonsFrame({ enable1: true, enable2: false }), highlightFrame([nexus], true)]);
    expect(m.highlighted?.has(nexus)).toBe(true);
  });
});

describe('the offer through a click’s turnaround', () => {
  /** The `click-dropped` client events the server received. */
  const droppedAtServer = (s: { received: { event: string; payload: unknown }[] }): unknown[] =>
    s.received.filter((r) => r.event === 'forge:client' && (r.payload as { data?: { what?: string } }).data?.what === 'click-dropped').map((r) => r.payload);
  /** `getAbilityToPlay` with one ability: the browser answers it itself (`selfAnswer`). */
  const oneAbility = (callId: string, host: number) =>
    parseServerFrame({ kind: 'ask', callId, method: 'getAbilityToPlay', hostCard: { kind: 'card', id: host }, abilities: [{ kind: 'spellAbility', id: 9001 }], triggerEvent: null });
  /** A second self-answering ask this harness never actually answers (`abortAsk` closes it instead). */
  const anotherAsk = (callId: string, host: number) =>
    parseServerFrame({ kind: 'ask', callId, method: 'getAbilityToPlay', hostCard: { kind: 'card', id: host }, abilities: [{ kind: 'spellAbility', id: 9002 }], triggerEvent: null });

  it('activate → its own asks → the target selection: the rest of the offer is drawn throughout, and only Forge’s offer takes a click', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    const [nomads, bears, land] = [mine[0]!, mine[1]!, theirs[0]!];
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([nomads, land])]);
    expect(selectCard(m, nomads)).toBe(true);
    // The clicked card goes dark at once; the rest stays drawn through each "nothing".
    expect(drawnOffer(m).selectable).toEqual(new Set([land]));
    const drawnThrough = (step: string): void => {
      expect(boardInteraction(m).selectable.size, `Forge offers nothing after ${step}`).toBe(0);
      expect(drawnOffer(m).selectable, `the board still draws the offer after ${step}`).toEqual(new Set([land]));
    };
    await sendAndApply(s, m, [clearActionable()]);
    drawnThrough('clearWeaklySelectable');
    await sendAndApply(s, m, [oneAbility('s0-1', nomads)]);
    drawnThrough('getAbilityToPlay');
    // A held outline is not refused, and not sent either: the press waits for Forge's word.
    expect(selectCard(m, land)).toBe(true);
    const selects = async () => (await s.framesFrom(m)).filter((f) => f.ok && 'method' in f.value && f.value.method === 'selectCard').length;
    expect(await selects(), 'only the Nomads went out').toBe(1);
    expect(answerAsk(m, 's0-1', 'getAbilityToPlay', { kind: 'spellAbility', id: 9001 })).toBe(true);
    await sendAndApply(s, m, [anotherAsk('s0-2', land)]);
    drawnThrough('a second ask');
    expect(abortAsk(m, 's0-2', 'unsupported', 'not drawn as a question on this board')).toBe(true);
    drawnThrough('the asks closing');
    await sendAndApply(s, m, [selectablesFrame([nomads, bears], 1, 1)]);
    expect(drawnOffer(m).selectable).toEqual(new Set([nomads, bears]));
    expect(drawnOffer(m).selectionOpen).toBe(true);
    // The press waiting on the held land is a play, never an answer to the target question: dropped.
    expect(await selects(), 'the kept press never answers a selection').toBe(1);
    // Dropped, and logged: the card, why, and the selection that opened instead.
    await until('the drop at the server', () => droppedAtServer(s).length === 1);
    expect(droppedAtServer(s)[0]).toMatchObject({ kind: 'info', data: { what: 'click-dropped', card: land, why: 'selection-opened', selection: 'on-board', inSelection: false } });
    expect(ClientEventSchema.safeParse(droppedAtServer(s)[0]).success, 'the match log keeps it').toBe(true);
    // And shown: the land wears the mark of a card Forge turned away.
    expect(m.refused?.card, 'the dropped press marks its card').toBe(land);
    await sendAndApply(s, m, [clear(), promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([land])]);
    expect(await selects(), 'nor goes out later, once dropped').toBe(1);
  });

  it('every ask this seat closes reports its clock: off the socket, onto the board, closed', async () => {
    const timings = (s: { received: { event: string; payload: unknown }[] }): { data: Record<string, unknown> }[] =>
      s.received
        .filter((r) => r.event === 'forge:client' && (r.payload as { data?: { what?: string } }).data?.what === 'ask-timing')
        .map((r) => r.payload as { data: Record<string, unknown> });
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    await sendAndApply(s, m, [oneAbility('s0-1', mine[0]!), anotherAsk('s0-2', theirs[0]!)]);
    expect(answerAsk(m, 's0-1', 'getAbilityToPlay', { kind: 'spellAbility', id: 9001 })).toBe(true);
    expect(abortAsk(m, 's0-2', 'unsupported', 'not drawn')).toBe(true);
    await until('both clocks at the server', () => timings(s).length === 2);
    const [answered, aborted] = timings(s);
    expect(answered!.data).toMatchObject({ callId: 's0-1', method: 'getAbilityToPlay', how: 'answered', auto: true, behind: 0, resent: 0 });
    expect(aborted!.data).toMatchObject({ callId: 's0-2', how: 'aborted', behind: 1 });
    for (const t of [answered!, aborted!]) {
      // Off a real socket: every span is measured, and the board took it no earlier than the socket gave it.
      expect(t.data.paceMs as number).toBeGreaterThanOrEqual(0);
      expect(t.data.agoMs as number).toBeGreaterThanOrEqual((t.data.paceMs as number) + (t.data.openMs as number));
      expect(ClientEventSchema.safeParse(s.received.find((r) => r.payload === t)?.payload).success, 'the match log keeps it').toBe(true);
    }
  });

  /*
   * e2e/w59-stack.spec.ts's chain reaction, red three times on 2026-10-17: alice cast, her outlines
   * were held through the turnaround, bob responded inside the server's 150 ms grace on telling her
   * she was waiting, and her press on the still-drawn Quicken was refused — the card floated home and
   * nothing was sent, though Forge offered it a moment later.
   */
  it('a press on a held outline is sent the moment Forge offers that card again', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [first, second] = [mine[0]!, mine[1]!];
    const selected = async () => (await s.framesFrom(m)).flatMap((f) => (f.ok && 'method' in f.value && f.value.method === 'selectCard' ? [f.value.card.id] : []));
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([first, second])]);
    expect(selectCard(m, first)).toBe(true);
    await sendAndApply(s, m, [clearActionable()]);
    expect(drawnOffer(m).selectable).toEqual(new Set([second]));
    expect(selectCard(m, first), 'the card already pressed is not pressed again').toBe(false);
    expect(selectCard(m, second), 'the held outline takes the press').toBe(true);
    expect(await selected(), 'not sent while Forge has not offered it').toEqual([first]);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([second])]);
    expect(await selected(), 'sent once Forge offers it').toEqual([first, second]);
  });

  /*
   * stacking.spec.ts:142 and w70-clue.spec.ts:34 on the claws: a land pressed at priority, its own
   * `getAbilityToPlay` answered, and the next land pressed before Forge showed its next input. Forge
   * stops the priority input on any ability picked (`InputPassPriority.onCardSelected`) and says so
   * only with the next input's frames, so the press went out naming the input the answer had spent,
   * and the bridge dropped it as stale with nothing on the board to show it.
   */
  describe('a press after this seat’s own answer spent its input', () => {
    const twoAbilities = (callId: string, host: number) =>
      parseServerFrame({ kind: 'ask', callId, method: 'getAbilityToPlay', hostCard: { kind: 'card', id: host }, abilities: [{ kind: 'spellAbility', id: 9001 }, { kind: 'spellAbility', id: 9002 }], triggerEvent: null });
    const selects = (s: ReplayServer): { card: number; input: number | undefined }[] =>
      s.received
        .filter((r) => r.event === MATCH_EVENTS.clientToServer)
        .map((r) => r.payload as { frame?: { method?: string; card?: { id: number } }; input?: number })
        .flatMap((p) => (p.frame?.method === 'selectCard' ? [{ card: p.frame.card!.id, input: p.input }] : []));
    const priority = (s: ReplayServer, m: LiveMatch, cards: number[], input: number) =>
      sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame(cards)], input);
    /** The first land pressed on input 4 and its question answered with `ability`; the second land pressed then. */
    async function spentThenPressed(ask: (callId: string, host: number) => ServerFrame, ability: { kind: 'spellAbility'; id: number } | null) {
      const { s, m } = await fullGame();
      const [first, second] = ids(m).mine as [number, number];
      await priority(s, m, [first, second], 4);
      expect(selectCard(m, first)).toBe(true);
      await sendAndApply(s, m, [ask('s0-1', first)], 4);
      expect(answerAsk(m, 's0-1', 'getAbilityToPlay', ability)).toBe(true);
      const pressed = selectCard(m, second);
      await sendAndApply(s, m, [sentinel()]);
      return { s, m, first, second, pressed };
    }

    it('waits for the input Forge opens next, and goes out on it', async () => {
      const { s, m, first, second, pressed } = await spentThenPressed(oneAbility, { kind: 'spellAbility', id: 9001 });
      expect(pressed, 'the press is taken').toBe(true);
      expect(selects(s), 'nothing named the spent input but the first land').toEqual([{ card: first, input: 4 }]);
      expect(boardInteraction(m).selectable.size, 'no click goes out on it').toBe(0);
      expect(drawnOffer(m).selectable.has(second), 'the second land is still drawn offered').toBe(true);
      await sendAndApply(s, m, [clearActionable()], 5);
      await priority(s, m, [first, second], 5);
      await until('the press at the server', () => selects(s).length === 2);
      expect(selects(s)[1], 'on the input Forge opened').toEqual({ card: second, input: 5 });
    });

    it('waits through a question answered by hand too, the rest of the offer drawn', async () => {
      const { s, m, first, second, pressed } = await spentThenPressed(twoAbilities, { kind: 'spellAbility', id: 9002 });
      expect(pressed, 'the press is taken').toBe(true);
      expect(drawnOffer(m).selectable, 'drawn through the silence, the land answered for dark').toEqual(new Set([second]));
      expect(selects(s)).toHaveLength(1);
      await priority(s, m, [first, second], 5);
      await until('the press at the server', () => selects(s).length === 2);
      expect(selects(s)[1]).toEqual({ card: second, input: 5 });
    });

    it('is dropped, its card marked, when the next input does not offer it', async () => {
      const { s, m, first, second } = await spentThenPressed(oneAbility, { kind: 'spellAbility', id: 9001 });
      await priority(s, m, [first], 5);
      expect(selects(s), 'never sent').toHaveLength(1);
      await until('the drop at the server', () => droppedAtServer(s).length === 1);
      expect(droppedAtServer(s)[0]).toMatchObject({ data: { what: 'click-dropped', card: second, why: 'offer-withdrawn' } });
      expect(m.refused?.card).toBe(second);
    });

    it('a question cancelled spends nothing: the press goes out on the same input', async () => {
      const { s, second, pressed } = await spentThenPressed(twoAbilities, null);
      expect(pressed).toBe(true);
      await until('the press at the server', () => selects(s).length === 2);
      expect(selects(s)[1]).toEqual({ card: second, input: 4 });
    });
  });

  it('a press on a held outline is dropped when the hold ends without that card', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [first, second] = [mine[0]!, mine[1]!];
    const selected = async () => (await s.framesFrom(m)).flatMap((f) => (f.ok && 'method' in f.value && f.value.method === 'selectCard' ? [f.value.card.id] : []));
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([first, second])]);
    expect(selectCard(m, first)).toBe(true);
    await sendAndApply(s, m, [clearActionable()]);
    expect(selectCard(m, second)).toBe(true);
    await sendAndApply(s, m, [weaklyFrame([])]);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([second])]);
    expect(await selected(), 'Forge named a set without it: the press was dropped there').toEqual([first]);
    await until('the drop at the server', () => droppedAtServer(s).length === 1);
    expect(droppedAtServer(s)[0]).toMatchObject({ data: { what: 'click-dropped', card: second, why: 'offer-withdrawn', selection: 'none' } });
    expect(m.refused?.card, 'the dropped press marks its card').toBe(second);
  });

  it('a press on a held outline is dropped and its card marked when the hold runs out; the player pressing the bar drops it unmarked', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [first, second] = [mine[0]!, mine[1]!];
    const kept = async (): Promise<void> => {
      await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([first, second])]);
      expect(selectCard(m, first)).toBe(true);
      await sendAndApply(s, m, [clearActionable()]);
      expect(selectCard(m, second), 'the held outline takes the press').toBe(true);
    };
    await kept();
    s.holdClock.advance(HOLD_MAX_MS);
    await until('the drop at the server', () => droppedAtServer(s).length === 1);
    expect(droppedAtServer(s)[0]).toMatchObject({ data: { what: 'click-dropped', card: second, why: 'hold-ended' } });
    expect(m.refused?.card, 'the press Forge never took marks its card').toBe(second);
    const marked = m.refused?.seq;

    await kept();
    await sendAndApply(s, m, [buttonsFrame({ enable1: true, enable2: false })]);
    expect(pressButton(m, 'ok')).toBe(true);
    await until('the second drop at the server', () => droppedAtServer(s).length === 2);
    expect(droppedAtServer(s)[1]).toMatchObject({ data: { what: 'click-dropped', card: second, why: 'bar-pressed' } });
    expect(m.refused?.seq ?? marked, 'their own press of the bar is no refusal').toBe(marked);
  });

  it('choose the target → Forge stops the selection and the ability resolves: still drawn, until priority names its set', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [nomads, bears] = [mine[0]!, mine[1]!];
    await sendAndApply(s, m, [promptFrame('Target'), buttonsFrame({ enable1: false, enable2: false }), selectablesFrame([nomads, bears], 1, 1)]);
    expect(selectCard(m, bears)).toBe(true);
    await sendAndApply(s, m, [clear()]);
    expect(drawnOffer(m).selectable).toEqual(new Set([nomads]));
    // The caster's own priority, passed by the server: its set shows, then clears — the newest is held.
    await sendAndApply(s, m, [weaklyFrame([nomads, bears]), clearActionable()]);
    expect(drawnOffer(m).selectable).toEqual(new Set([nomads, bears]));
    await sendAndApply(s, m, [weaklyFrame([nomads])]);
    expect(drawnOffer(m).selectable).toEqual(new Set([nomads]));
  });

  /*
   * af69's Searing Blaze, red in full run 39032975298 (match m-74aa7e3abec2): bob's face clicked as
   * the first target, Forge marked him chosen (`setHighlighted`) before closing the selection, and the
   * hold kept drawing his face as offered through the turnaround to the second target. A press on
   * that outline landed once the creature step was open, named nothing it offered, and cancelled the
   * cast.
   */
  it('a target chosen in the selection Forge then closes is never drawn as offered again', async () => {
    const { s, m } = await fullGame();
    const { theirs } = ids(m);
    const bob = m.view!.players.find((p) => !p.isViewer)!.id;
    await sendAndApply(s, m, [promptFrame('Target'), buttonsFrame({ enable1: false, enable2: false }), selectablesFrame([], 1, 1)]);
    expect(selectPlayer(m, bob)).toBe(true);
    await sendAndApply(s, m, [highlightFrame([bob], true, 'player'), clear(), anotherAsk('s0-5', theirs[0]!)]);
    expect(drawnOffer(m).selectablePlayers.has(bob), 'the chosen player through the turnaround').toBe(false);
    expect(abortAsk(m, 's0-5', 'unsupported', 'not drawn as a question on this board')).toBe(true);
    expect(drawnOffer(m).selectablePlayers.has(bob), 'the chosen player once the asks close').toBe(false);
    await sendAndApply(s, m, [selectablesFrame([theirs[0]!], 1, 1)]);
    expect(drawnOffer(m).selectable).toEqual(new Set([theirs[0]]));
  });

  it('a card chosen as a target and marked by Forge stays dark through the turnaround', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [nomads, bears] = [mine[0]!, mine[1]!];
    await sendAndApply(s, m, [promptFrame('Target'), buttonsFrame({ enable1: false, enable2: false }), selectablesFrame([nomads, bears], 1, 1)]);
    expect(selectCard(m, bears)).toBe(true);
    await sendAndApply(s, m, [highlightFrame([bears], true), clear()]);
    expect(drawnOffer(m).selectable).toEqual(new Set([nomads]));
  });

  it('Forge naming an EMPTY set ends the hold: nothing is drawn', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!, mine[1]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await sendAndApply(s, m, [clearActionable()]);
    expect(drawnOffer(m).selectable.size).toBe(1);
    await sendAndApply(s, m, [weaklyFrame([])]);
    expect(drawnOffer(m).selectable.size).toBe(0);
  });

  it('a question this seat answers by hand ends the hold: nothing is drawn under it', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!, mine[1]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await sendAndApply(s, m, [clearActionable(), optionAsk('s0-9')]);
    expect(drawnOffer(m).selectable.size).toBe(0);
  });

  /*
   * The operator, 2026-10-28: *"there is a lot of flashing going on when proceeding through phases.
   * this happens whenever cards are clickable and briefly become not-clickable between phases."*
   * Measured in e2e/w80-steady-glow.spec.ts: Next Phase, then Forge's clear and its next set a pacer
   * beat later, in every step it passes through.
   */
  it('a pass holds the offer through the steps Forge passes, until it names the next set', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const viewer = m.view!.players.find((p) => p.isViewer)!.id;
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!, mine[1]!])]);
    expect(pressButton(m, 'ok')).toBe(true);
    expect(drawnOffer(m).selectable, 'the press').toEqual(new Set([mine[0], mine[1]]));
    await sendAndApply(s, m, [clearActionable(), phaseDelta(++seq, 'COMBAT_BEGIN', viewer)]);
    expect(drawnOffer(m).selectable, 'Forge’s clear, and the next step').toEqual(new Set([mine[0], mine[1]]));
    // A step the server passes for this seat: its set shows, then clears — and stays drawn.
    await sendAndApply(s, m, [weaklyFrame([mine[0]!]), clearActionable(), phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', viewer)]);
    expect(drawnOffer(m).selectable).toEqual(new Set([mine[0]]));
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[1]!])]);
    expect(drawnOffer(m).selectable, 'Forge’s word: the card it dropped goes').toEqual(new Set([mine[1]]));
  });

  it('a pass to a seat that then decides: nothing is drawn while it decides, nor once it is done', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!, mine[1]!])]);
    expect(pressButton(m, 'ok')).toBe(true);
    await sendAndApply(s, m, [clearActionable()]);
    expect(drawnOffer(m).selectable.size).toBe(2);
    s.sendSeats([{ seat: 0, claimed: true, playerId: 0 }, { seat: 1, claimed: true, playerId: 1, waitingOn: { method: 'priority', hostCard: null } }]);
    await until('the other seat deciding', () => (m.waitingOn?.size ?? 0) > 0);
    expect(drawnOffer(m).selectable.size).toBe(0);
    s.sendSeats([{ seat: 0, claimed: true, playerId: 0 }, { seat: 1, claimed: true, playerId: 1 }]);
    await until('the other seat done', () => m.waitingOn?.size === 0);
    expect(drawnOffer(m).selectable.size, 'the old offer does not come back').toBe(0);
  });

  it('the card pressed stays dark until Forge names it again: never lit from the set its press answered', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!, mine[1]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    // Forge disables the bar first: an input frame, so the spend is lifted while the old set still stands.
    await sendAndApply(s, m, [buttonsFrame({ enable1: false, enable2: false })]);
    expect(boardInteraction(m).selectable.has(mine[0]!), 'Forge’s stale set still names it').toBe(true);
    expect(drawnOffer(m).selectable).toEqual(new Set([mine[1]]));
    await sendAndApply(s, m, [clearActionable(), promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!, mine[1]!])]);
    expect(drawnOffer(m).selectable, 'Forge offers it again: drawn').toEqual(new Set([mine[0], mine[1]]));
  });

  /*
   * The operator, 2026-10-29, of the other seat's counter: "from what i can see it's 0% now not 90%?" — the held
   * offer kept the hand lit through what it did, with nothing a click could do until the next offer.
   */
  it('another seat’s spell resolving ends the hold; the seat’s own counter of it does not', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const me = m.view!.players.find((p) => p.isViewer)!.id;
    const them = m.view!.players.find((p) => !p.isViewer)!.id;
    const item = (id: number, activator: number): ServerFrame => {
      return parseServerFrame(deltaFrame(++seq, {}, { [deltaKey(DELTA_TYPE.stackItem, id)]: { _type: DELTA_TYPE.stackItem, _id: id, ActivatingPlayer: { t: 'int', v: activator }, Description: { t: 'str', v: `item ${id}` } } }));
    };
    const stackOf = (ids: number[]): ServerFrame => parseServerFrame(deltaFrame(++seq, { [GAME_KEY]: { _type: DELTA_TYPE.game, _id: 1, Stack: { t: 'list', v: ids.map((id) => ({ t: 'int', v: id })) } } }));
    const passOver = async (stack: number[]): Promise<void> => {
      await sendAndApply(s, m, [stackOf(stack), promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!, mine[1]!])]);
      expect(pressButton(m, 'ok')).toBe(true);
      await sendAndApply(s, m, [clearActionable()]);
      expect(drawnOffer(m).selectable.size, 'her pass: the offer stays drawn').toBe(2);
    };
    // Her Counterspell at his spell resolves: her own act, so the hold stands.
    await sendAndApply(s, m, [item(9201, them), item(9202, me)]);
    await passOver([9202, 9201]);
    await sendAndApply(s, m, [stackOf([])]);
    expect(drawnOffer(m).selectable.size, 'her own counter, his spell gone with it').toBe(2);
    // His spell resolves: what it does is drawn with her hand dark.
    await sendAndApply(s, m, [item(9203, them)]);
    await passOver([9203]);
    await sendAndApply(s, m, [stackOf([])]);
    expect(drawnOffer(m).selectable.size, 'his spell resolved').toBe(0);
  });

  it('on the other seat’s turn, Forge’s end of a window this seat never acted in holds nothing', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const opponent = m.view!.players.find((p) => !p.isViewer)!.id;
    await sendAndApply(s, m, [phaseDelta(++seq, 'UPKEEP', opponent), promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!])]);
    expect(m.view!.players.find((p) => p.isViewer)!.isActive).toBe(false);
    await sendAndApply(s, m, [clearActionable()]);
    expect(drawnOffer(m).selectable.size).toBe(0);
  });

  it('a pass drops a press kept under the hold: it was made for the window the pass answered', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!, mine[1]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await sendAndApply(s, m, [clearActionable(), promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(selectCard(m, mine[1]!), 'kept').toBe(true);
    expect(pressButton(m, 'ok')).toBe(true);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[1]!])]);
    const sent = (await s.framesFrom(m)).flatMap((f) => (f.ok && 'method' in f.value ? [f.value.method] : []));
    expect(sent).toEqual(['selectCard', 'selectButtonOk']);
  });
});

describe('nothingToDecide: the one state End Turn gets highlighted from (R5)', () => {
  // The fixture is the viewer's own MAIN1 with an untapped Fire Urchin, a state
  // in which attacking is still to come (`attackersLeft`). Every case below
  // moves to MAIN2 first, so it tests its own reason and not that one.
  const viewerId = (m: LiveMatch) => m.view!.players.find((p) => p.isViewer)!.id;
  const pastAttackers = (m: LiveMatch) => parseServerFrame(phaseDelta(++seq, 'MAIN2', viewerId(m)));

  it('false before any state has folded at all', () => {
    // No snapshot has landed, so every field this reads still holds its unset
    // default — `view` most of all, which is the guard that keeps them from
    // agreeing for the wrong reason.
    const inert: MatchTransport = { on: () => {}, emit: () => {}, request: () => {}, disconnect: () => {} };
    const m = startMatch({ matchId: 'nobody-joined-yet', transport: inert });
    expect(m.view).toBeNull();
    expect(nothingToDecide(m)).toBe(false);
    closeMatch(m);
  });

  it('false when Forge has named nothing yet (weaklySelectable is null, not empty)', async () => {
    const { m } = await fullGame();
    expect(m.weaklySelectable).toBeNull();
    expect(nothingToDecide(m)).toBe(false);
  });

  it('false while a selection is open, even with an empty actionable set underneath', async () => {
    const { s, m } = await fullGame();
    const { theirs } = ids(m);
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), weaklyFrame([])]);
    expect(nothingToDecide(m)).toBe(true);
    await sendAndApply(s, m, [selectablesFrame([theirs[0]!], 1, 1)]);
    expect(m.selectables).not.toBeNull();
    expect(nothingToDecide(m)).toBe(false);
    await barrier(s, m, theirs[0]!);
  });

  it('false while an ask is open, even with an empty actionable set underneath', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), weaklyFrame([])]);
    expect(nothingToDecide(m)).toBe(true);
    await sendAndApply(s, m, [optionAsk('ask-1')]);
    expect(currentAsk(m)).not.toBeNull();
    expect(nothingToDecide(m)).toBe(false);
    expect(abortAsk(m, 'ask-1', 'cancelled', 'test cleanup')).toBe(true);
  });

  it('false when Forge named at least one actionable NON-land card', async () => {
    const { s, m } = await fullGame();
    const nonLand = myNonLand(m);
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), weaklyFrame([nonLand])]);
    expect(nothingToDecide(m)).toBe(false);
    await barrier(s, m, nonLand);
  });

  it('true at a priority window with no open ask, no selection, and an explicit empty actionable set', async () => {
    const { s, m } = await fullGame();
    const nonLand = myNonLand(m);
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([])]);
    expect(m.asks.length).toBe(0);
    expect(m.selectables).toBeNull();
    expect(m.weaklySelectable).toEqual(new Set());
    expect(nothingToDecide(m)).toBe(true);
    // And it goes false again the instant Forge names something that is NOT
    // one of the viewer's own lands.
    await sendAndApply(s, m, [weaklyFrame([nonLand])]);
    expect(nothingToDecide(m)).toBe(false);
  });

  it('clearWeaklySelectable un-decides it: Forge stopped saying "nothing", it did not start saying "something"', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), weaklyFrame([])]);
    expect(nothingToDecide(m)).toBe(true);
    await sendAndApply(s, m, [clearActionable()]);
    expect(m.weaklySelectable).toBeNull();
    expect(nothingToDecide(m)).toBe(false);
  });

  /*
   * Lane F's land-tapping fix (wave 35) put every untapped land with a mana
   * ability into `weaklySelectable` at ordinary priority — so an actionable
   * set naming ONLY the viewer's own battlefield lands is now the common
   * case, not "Forge found nothing", and must still read as "nothing to
   * decide" or End Turn would almost never highlight on the viewer's own
   * turn. The approximation is scoped tightly: a land anywhere OTHER than
   * the viewer's own battlefield (their hand, the opponent's board) is still
   * a real decision.
   */
  it('true when the actionable set names ONLY the viewer’s own battlefield land(s)', async () => {
    const { s, m } = await fullGame();
    const land = myLand(m);
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), weaklyFrame([land])]);
    expect(nothingToDecide(m)).toBe(true);
    await barrier(s, m, land);
  });

  /*
   * Wave 53 T, w52 follow-up: End Turn was not highlighted for a seat whose
   * only offer was a Signet, because `weaklySelectable`'s only exemption was
   * the viewer's own lands. `manaOnly` (w52 §S, the SAME `setWeaklySelectable`
   * frame) is the fix: a NON-land offered id still clears the loop when it is
   * also named there.
   */
  it('true when the actionable set names ONLY a manaOnly source (a Signet, not a land)', async () => {
    const { s, m } = await fullGame();
    const rock = myNonLand(m); // stands in for a mana rock on the viewer's own battlefield
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), weaklyFrame([rock], [rock])]);
    expect(nothingToDecide(m)).toBe(true);
    await barrier(s, m, rock);
  });

  it('false for the SAME non-land card when manaOnly is absent — not every non-land is excused, only one the bridge named', async () => {
    const { s, m } = await fullGame();
    const rock = myNonLand(m);
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), weaklyFrame([rock])]);
    expect(nothingToDecide(m)).toBe(false);
    await barrier(s, m, rock);
  });

  it('false for a land on the OPPONENT’s battlefield — only the viewer’s OWN battlefield lands are ignored', async () => {
    const { s, m } = await fullGame();
    const { theirs } = ids(m);
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), weaklyFrame([theirs[0]!])]);
    expect(nothingToDecide(m)).toBe(false);
    await barrier(s, m, theirs[0]!);
  });

  it('false for a castable creature in hand', async () => {
    const { s, m } = await fullGame();
    const creature = myHandCard(m, false);
    await sendAndApply(s, m, [pastAttackers(m), promptFrame('Priority'), weaklyFrame([creature])]);
    expect(nothingToDecide(m)).toBe(false);
    await barrier(s, m, creature);
  });
  // The operator, 2026-10-03: "the 'End Turn' button shouldn't be showing
  // flashing if i have creatures that can still attack."
  it('false in the viewer\'s own MAIN1 with a creature that can still attack, even with only lands actionable', async () => {
    const { s, m } = await fullGame();
    const land = myLand(m);
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN1', viewerId(m)), promptFrame('Priority'), weaklyFrame([land])]);
    expect(attackersLeft(m.view!)).toBe(true);
    expect(nothingToDecide(m)).toBe(false);
    await barrier(s, m, land);
  });

  it('attackersLeft: only the viewer\'s own turn, before attackers, with an untapped, unsick, non-Defender creature', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN1', viewerId(m))]);
    const view = m.view!;
    expect(attackersLeft(view)).toBe(true);
    const withMine = (f: (c: BoardView['players'][number]['battlefield'][number]) => object): BoardView => ({
      ...view,
      players: view.players.map((p) => (p.isViewer ? { ...p, battlefield: p.battlefield.map((c) => ({ ...c, ...f(c) })) } : p)),
    });
    expect(attackersLeft(withMine(() => ({ tapped: true }))), 'tapped').toBe(false);
    expect(attackersLeft(withMine(() => ({ summoningSick: true }))), 'summoning sick').toBe(false);
    expect(attackersLeft(withMine((c) => ({ keywords: [...(c.keywords ?? []), 'Defender'] }))), 'Defender').toBe(false);
    for (const later of ['COMBAT_DECLARE_ATTACKERS', 'MAIN2', 'END_OF_TURN']) {
      expect(attackersLeft({ ...view, phase: later }), later).toBe(false);
    }
    const theirTurn: BoardView = { ...view, players: view.players.map((p) => ({ ...p, isActive: !p.isViewer })) };
    expect(attackersLeft(theirTurn), 'the opponent\'s turn').toBe(false);
  });

});

/*
 * `genuinelyAsked` — T9. `LiveBoard.tsx`'s own board-flag gate (wave 63 lane
 * F's "seam filter") combined the SAME two facts by hand; this is the one
 * place that does it now, so a future reader has one function to call rather
 * than a formula to copy correctly.
 */
describe('genuinelyAsked: the fact the board’s priority flag gates on (T9)', () => {
  it('"you": true on the bare bar case — Forge\'s bar live, nothing else open', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(genuinelyAsked(m, 'you', { ownDecisionOpen: false, waitingForOpponent: false })).toBe(true);
  });

  it('"you": true whenever the caller\'s own pop-ups say so, even with no bar at all', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority')]);
    expect(genuinelyAsked(m, 'you', { ownDecisionOpen: true, waitingForOpponent: false })).toBe(true);
  });

  it('"you": false once Forge\'s own yield window is up ("Yielding until…"), even with an enabled bar', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Yielding until end of turn. You may cancel this.'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(genuinelyAsked(m, 'you', { ownDecisionOpen: false, waitingForOpponent: false })).toBe(false);
  });

  it('"you": false on the press itself, before Forge sends the next bar, and live again if the hold lapses', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(pressButton(m, 'ok')).toBe(true);
    expect(genuinelyAsked(m, 'you', { ownDecisionOpen: false, waitingForOpponent: true })).toBe(false);
    expect(genuinelyAsked(m, 'them', { ownDecisionOpen: false, waitingForOpponent: true })).toBe(true);
    s.holdClock.advance(HOLD_MAX_MS);
    expect(genuinelyAsked(m, 'you', { ownDecisionOpen: false, waitingForOpponent: false })).toBe(true);
  });

  it('"them": the server\'s waitingForOpponent fact, but never while the viewer\'s own is also open', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: false, enable2: false })]);
    expect(genuinelyAsked(m, 'them', { ownDecisionOpen: false, waitingForOpponent: true })).toBe(true);
    expect(genuinelyAsked(m, 'them', { ownDecisionOpen: true, waitingForOpponent: true })).toBe(false);
    expect(genuinelyAsked(m, 'them', { ownDecisionOpen: false, waitingForOpponent: false })).toBe(false);
  });
});

/*
 * `setHighlighted` — the third entity frame, Wave 22 lane L.
 *
 * `InputLondonMulligan` publishes no selection and no actionable set; the only
 * thing it says per-card is this mark (`InputLondonMulligan.java:138,144`), and
 * the bridge used to drop it, so the seat was left with prose and an OK/Auto bar
 * and nothing to click — the operator's report.
 *
 * The mutation targets, in order: delete the `setHighlighted` arm of
 * `applyFrame` and the first two fail; fold `highlighted` into `selectables`
 * instead of keeping it beside, and the fourth fails.
 */
describe('setHighlighted: Forge’s mark is offered, and never widens an offer', () => {
  it('a mark makes exactly those cards clickable when Forge has named nothing else', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    // The London mulligan's shape: prose, the OK/Auto pair, no selection, no
    // actionable set. Before the mark there is nothing to click.
    await sendAndApply(s, m, [promptFrame('Return 1 card(s) to the bottom of your library'), buttonsFrame({ enable1: false, enable2: false })]);
    expect(boardInteraction(m).selectable.size).toBe(0);

    await sendAndApply(s, m, [highlightFrame([mine[0]!], true)]);
    expect(m.highlighted).toEqual(new Set([mine[0]]));
    expect(m.selectables).toBeNull();
    expect(m.weaklySelectable).toBeNull();
    const open = boardInteraction(m);
    expect(open.selectable).toEqual(new Set([mine[0]]));
    // A mark is not the selection signal, so it offers no player either.
    expect(open.selectablePlayers.size).toBe(0);
    expect(selectCard(m, theirs[0]!)).toBe(false);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await until('the act', () => s.clientFrames().length === 1);
    expect(s.clientFrames()).toEqual([cardAct(mine[0]!)]);
  });

  it('un-marking takes it back, one card at a time, and the set FOLDS rather than replacing', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Return 2 card(s) to the bottom of your library')]);
    // Forge marks one card per accepted click, so a second frame must ADD.
    await sendAndApply(s, m, [highlightFrame([mine[0]!], true), highlightFrame([mine[1]!], true)]);
    expect(m.highlighted).toEqual(new Set([mine[0], mine[1]]));
    expect(boardInteraction(m).selectable).toEqual(new Set([mine[0], mine[1]]));

    await sendAndApply(s, m, [highlightFrame([mine[0]!], false)]);
    expect(m.highlighted).toEqual(new Set([mine[1]]));
    expect(boardInteraction(m).selectable).toEqual(new Set([mine[1]]));
    expect(selectCard(m, mine[0]!)).toBe(false);

    // `resetCardHighlights` un-marks the whole set at once (`:144`).
    await sendAndApply(s, m, [highlightFrame([mine[0]!, mine[1]!], false)]);
    expect(m.highlighted).toEqual(new Set());
    expect(boardInteraction(m).selectable.size).toBe(0);
    await barrier(s, m, mine[1]!);
  });

  it('clearSelectables still clears, and drops the marks of the input that stopped', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    await sendAndApply(s, m, [promptFrame('Select targets'), selectablesFrame([theirs[0]!], 1, 1), highlightFrame([theirs[0]!], true)]);
    expect(m.selectables).toEqual({ cards: new Set([theirs[0]]), min: 1, max: 1, players: null });
    expect(m.highlighted).toEqual(new Set([theirs[0]]));

    await sendAndApply(s, m, [clear()]);
    expect(m.selectables).toBeNull();
    expect(m.highlighted).toBeNull();
    expect(boardInteraction(m).selectable.size).toBe(0);
    expect(selectCard(m, theirs[0]!)).toBe(false);
    await barrier(s, m, mine[1]!);
  });

  it('a mark does NOT widen a real setSelectables — the offer wins', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    // Forge's selection offers one card; its mark names a card the selection
    // does not (a target already chosen, `InputSelectManyBase.java:127`).
    await sendAndApply(s, m, [promptFrame('Select targets'), selectablesFrame([theirs[0]!], 1, 1), highlightFrame([mine[0]!], true)]);
    expect(m.highlighted).toEqual(new Set([mine[0]]));
    expect(boardInteraction(m).selectable).toEqual(new Set([theirs[0]]));
    expect(selectCard(m, mine[0]!)).toBe(false);
    expect(selectCard(m, theirs[0]!)).toBe(true);
    await until('the act', () => s.clientFrames().length === 1);
    expect(s.clientFrames()).toEqual([selectionAct(theirs[0]!)]);
  });

  it('outside a selection a mark joins the actionable set rather than replacing it', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    await sendAndApply(s, m, [promptFrame('Declare attackers'), weaklyFrame([mine[0]!]), highlightFrame([mine[1]!], true)]);
    expect(boardInteraction(m).selectable).toEqual(new Set([mine[0], mine[1]]));
    expect(selectCard(m, theirs[0]!)).toBe(false);
    await barrier(s, m, theirs[0]!);
  });

  it('a marked card the seat cannot see is not offered, and a marked PLAYER is not a click', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [
      promptFrame('Return 1 card(s) to the bottom of your library'),
      highlightFrame([mine[0]!, 999_999], true),
      highlightFrame([1], true, 'player'),
    ]);
    // The wire carried the player; the offered set is cards only, and the view
    // is still the hidden-information boundary.
    expect(m.highlighted).toEqual(new Set([mine[0], 999_999]));
    expect(boardInteraction(m).selectable).toEqual(new Set([mine[0]]));
    expect(boardInteraction(m).selectablePlayers.size).toBe(0);
    expect(selectCard(m, 999_999)).toBe(false);
    expect(selectPlayer(m, 1)).toBe(false);
    await barrier(s, m, mine[1]!);
  });

  it('a snapshot is followed by the marks too — the server re-sends them', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Return 1 card(s) to the bottom of your library'), highlightFrame([mine[0]!], true)]);
    expect(boardInteraction(m).selectable).toEqual(new Set([mine[0]]));

    s.lose(parseServerFrame(promptFrame('lost')));
    s.send(parseServerFrame(promptFrame('after the gap')));
    await until('the resync', () => m.stats.snapshots === 2);
    await until('the marks to be re-sent', () => m.highlighted !== null);
    expect([...m.highlighted!]).toEqual([mine[0]]);
    expect(selectCard(m, mine[0]!)).toBe(true);
  });
});

/*
 * The London mulligan — the operator's item #7, closed.
 *
 * `InputLondonMulligan` publishes no selection, no actionable set, and marks a
 * card only after a click it already accepted, so nothing above starts the
 * loop. What Forge DOES publish is `GameView.Mulligan`
 * (`InputLondonMulligan.java:60`, cleared at `:105`), on the state channel; and
 * the cards that input accepts are exactly the seat's own hand (`:113`,
 * `player.getZone(ZoneType.Hand).contains(c0)`).
 *
 * Two of these are hidden-information tests and they are the ones to keep: the
 * OPPONENT's hand ids are in this client's folded state (Forge's stream carries
 * zone lists as ids, and `visibility.ts` redacts faces, not lists), so "only the
 * viewer's own hand" is a claim with something real to get wrong.
 *
 * Mutation target: delete `mulliganHand`'s term from `boardInteraction`'s
 * `union` — every positive case below fails.
 */
describe('the London mulligan: Forge’s own flag makes the seat’s own hand clickable', () => {
  /** The one `GameView`'s delta key, dug out of the folded state rather than guessed. */
  function gameEntry(m: LiveMatch): { key: string; id: number } {
    for (const [key, obj] of m.state) {
      if (obj._type === DELTA_TYPE.game) return { key, id: obj._id };
    }
    throw new Error('no GameView in the folded state');
  }

  let seq = 900;
  /** A state-channel delta setting `GameView.Mulligan`. `null` is Forge's "back to the default". */
  function mulligan(m: LiveMatch, on: boolean | null): ServerFrame {
    const { key, id } = gameEntry(m);
    const value: Tagged | null = on === null ? null : { t: 'bool', v: on };
    return parseServerFrame(deltaFrame((seq += 1), { [key]: { _type: DELTA_TYPE.game, _id: id, Mulligan: value } }));
  }

  /** The viewer's hand, from the view. */
  function myHand(m: LiveMatch): number[] {
    const me = m.view!.players.find((p) => p.isViewer)!;
    expect(me.hand).not.toBeNull();
    expect(me.hand!.length).toBeGreaterThan(1);
    return me.hand!.map((c) => c.id);
  }

  /**
   * The OPPONENT's hand ids, read out of the raw folded state. The view does not
   * expose them (`hand` is null for anyone but the viewer) — which is the point:
   * this client HOLDS these ids and must never offer them.
   */
  function theirHand(m: LiveMatch): number[] {
    const them = m.view!.players.find((p) => !p.isViewer)!;
    expect(them.hand).toBeNull();
    const obj = m.state.get(deltaKey(DELTA_TYPE.player, them.id))!;
    const list = obj.Hand;
    expect(typeof list === 'object' && list !== null && (list.t === 'list' || list.t === 'set')).toBe(true);
    const ids = (list as { v: Tagged[] }).v.map((e) => (e as { v: number }).v);
    expect(ids).toHaveLength(them.handCount);
    expect(ids.length).toBeGreaterThan(0);
    return ids;
  }

  it('while Mulligan is up the seat’s own hand is clickable, and a click reaches Forge', async () => {
    const { s, m } = await fullGame();
    const hand = myHand(m);
    // Exactly the frames InputLondonMulligan.showMessage sends: the flag, then
    // the prose, then the OK/Auto pair. No selection, no actionable set.
    await sendAndApply(s, m, [
      mulligan(m, true),
      promptFrame('Return 1 card(s) to the bottom of your library'),
      buttonsFrame({ enable1: false, enable2: false }),
    ]);
    expect(m.selectables).toBeNull();
    expect(m.weaklySelectable).toBeNull();
    expect(m.highlighted).toBeNull();

    const open = boardInteraction(m);
    expect(open.selectable).toEqual(new Set(hand));
    // Still no player: the mulligan takes cards, and nothing published says
    // otherwise.
    expect(open.selectablePlayers.size).toBe(0);
    expect(selectCard(m, hand[0]!)).toBe(true);
    await until('the act', () => s.clientFrames().length === 1);
    expect(s.clientFrames()).toEqual([cardAct(hand[0]!)]);

    // Forge answers an accepted click with the mark, which un-spends the card so
    // the seat can click it again to take it back. That is the whole loop.
    await sendAndApply(s, m, [highlightFrame([hand[0]!], true), promptFrame('Return 0 card(s) to the bottom of your library'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(m.highlighted).toEqual(new Set([hand[0]]));
    expect(boardInteraction(m).selectable).toEqual(new Set(hand));
    expect(selectCard(m, hand[0]!)).toBe(true);
  });

  it('a London return asks for hand cards (a phone docks it on the hand); with the flag down nothing does', async () => {
    const { s, m } = await fullGame();
    expect(asksForHandCards(m), 'no question').toBe(false);
    await sendAndApply(s, m, [mulligan(m, true), promptFrame('Return 1 card(s) to the bottom of your library'), buttonsFrame({ enable1: false, enable2: false })]);
    expect(asksForHandCards(m), 'the return publishes no pick, and still asks for hand cards').toBe(true);
    await sendAndApply(s, m, [mulligan(m, false)]);
    expect(asksForHandCards(m)).toBe(false);
  });

  it('ONLY the viewer’s own hand: the opponent’s hand ids are held and never offered', async () => {
    const { s, m } = await fullGame();
    const hand = myHand(m);
    const hidden = theirHand(m);
    await sendAndApply(s, m, [mulligan(m, true), promptFrame('Return 2 card(s) to the bottom of your library')]);

    const open = boardInteraction(m);
    expect(open.selectable).toEqual(new Set(hand));
    for (const id of hidden) {
      expect(open.selectable.has(id)).toBe(false);
      expect(selectCard(m, id)).toBe(false);
    }
    await barrier(s, m, hand[1]!);
  });

  it('the HAND only — not the battlefield, graveyard or exile the seat can also see', async () => {
    const { s, m } = await fullGame();
    const hand = myHand(m);
    await sendAndApply(s, m, [mulligan(m, true), promptFrame('Return 1 card(s) to the bottom of your library')]);

    const open = boardInteraction(m);
    const me = m.view!.players.find((p) => p.isViewer)!;
    const elsewhere = [...me.battlefield, ...me.graveyard, ...me.exile].map((c) => c.id);
    expect(elsewhere.length).toBeGreaterThan(0);
    for (const id of elsewhere) expect(open.selectable.has(id)).toBe(false);
    expect(open.selectable).toEqual(new Set(hand));
    // The opponent's battlefield is visible and is not part of a mulligan either.
    for (const id of ids(m).theirs) expect(open.selectable.has(id)).toBe(false);
    await barrier(s, m, hand[0]!);
  });

  it('it ends when Forge clears the flag — both as false and as a deleted property', async () => {
    const { s, m } = await fullGame();
    const hand = myHand(m);
    await sendAndApply(s, m, [mulligan(m, true), promptFrame('Return 1 card(s) to the bottom of your library')]);
    expect(boardInteraction(m).selectable).toEqual(new Set(hand));

    await sendAndApply(s, m, [mulligan(m, false)]);
    expect(boardInteraction(m).selectable.size).toBe(0);
    expect(selectCard(m, hand[0]!)).toBe(false);

    await sendAndApply(s, m, [mulligan(m, true)]);
    expect(boardInteraction(m).selectable).toEqual(new Set(hand));

    // `updateIsMulligan(false)` reaches us as a DELETE, because Forge drops a
    // property that equals its default (`fold.ts` rule 3).
    await sendAndApply(s, m, [mulligan(m, null)]);
    expect(boardInteraction(m).selectable.size).toBe(0);
    expect(selectCard(m, hand[0]!)).toBe(false);
    await barrier(s, m, hand[0]!);
  });

  it('a real setSelectables still wins outright while the flag is up', async () => {
    const { s, m } = await fullGame();
    const hand = myHand(m);
    const { theirs } = ids(m);
    await sendAndApply(s, m, [
      mulligan(m, true),
      promptFrame('Select targets'),
      selectablesFrame([theirs[0]!], 1, 1),
    ]);
    expect(boardInteraction(m).selectable).toEqual(new Set([theirs[0]]));
    for (const id of hand) expect(selectCard(m, id)).toBe(false);
    expect(selectCard(m, theirs[0]!)).toBe(true);
    await until('the act', () => s.clientFrames().length === 1);
    expect(s.clientFrames()).toEqual([selectionAct(theirs[0]!)]);
  });

  it('the offer SURVIVES a resync — the flag is state, and the server re-sends the mark (wave 31 §S)', async () => {
    const { s, m } = await fullGame();
    const hand = myHand(m);
    await sendAndApply(s, m, [mulligan(m, true), promptFrame('Return 1 card(s) to the bottom of your library'), highlightFrame([hand[0]!], true)]);
    expect(boardInteraction(m).selectable).toEqual(new Set(hand));

    s.lose(parseServerFrame(promptFrame('lost')));
    s.send(parseServerFrame(promptFrame('after the gap')));
    await until('the resync', () => m.stats.snapshots === 2);
    // The snapshot itself drops the held mark (`adoptSnapshot`), and the server
    // then re-sends it: the London bottom pick is a mark, and before wave 31
    // nothing re-sent it, so a reload with it open was a soft-lock (P10).
    await until('the mark to be re-sent', () => m.highlighted !== null);
    expect([...m.highlighted!]).toEqual([hand[0]]);
    expect(m.selectables).toBeNull();
    expect(m.weaklySelectable).toBeNull();
    expect(boardInteraction(m).selectable).toEqual(new Set(hand));
    expect(selectCard(m, hand[0]!)).toBe(true);
  });

  it('the flag alone is not an affordance: nothing is offered until Forge shows an input', async () => {
    const { s, m } = await fullGame();
    const hand = myHand(m);
    await sendAndApply(s, m, [mulligan(m, true)]);
    expect(m.inputLive).toBe(false);
    expect(boardInteraction(m).selectable.size).toBe(0);
    expect(selectCard(m, hand[0]!)).toBe(false);
    await barrier(s, m, hand[0]!);
  });
});

/*
 * The says (`message` notifies) and the full-control toggle — Wave 19's §C.2
 * observability and §C.4 escape hatch, client side.
 *
 * The case that matters is the negative one: a `message` frame is DISPLAY
 * ONLY. It must not make anything clickable, unspend a click, answer an ask,
 * or send anything — the board's whole discipline is that only Forge's two
 * offered sets are affordances, and a say is not one of them.
 */
describe('the says, and full control', () => {
  const texts = (m: LiveMatch): string[] => m.says.map((say) => say.text);
  const says = (text: string) =>
    parseServerFrame({ kind: 'notify', method: 'message', message: text, title: '' });

  /*
   * `SAYS_KEPT` used to be 8, mirroring the server's own per-seat cap, and the
   * panel showed nothing further back than that. This proves the client's own
   * cap is now generous enough that a full game's worth of lines (well past
   * the old eight) all survive, newest last.
   */
  it('holds a generous history, not the server’s old eight', async () => {
    const { s, m } = await fullGame();
    const n = 40;
    await sendAndApply(
      s,
      m,
      Array.from({ length: n }, (_, i) => says(`line ${i + 1}`)),
    );
    expect(texts(m)).toHaveLength(n);
    expect(texts(m)[0]).toBe('line 1');
    expect(texts(m).at(-1)).toBe(`line ${n}`);
  });

  it('is still bounded, so a very long game cannot grow the log forever', async () => {
    const { s, m } = await fullGame();
    // Fill to exactly the cap in ONE round trip (`sendAndApply` sends the
    // whole batch, then waits once), rather than one await per line — the cap
    // is 2000, and a per-line await would make this test absurdly slow.
    const filler = Array.from({ length: SAYS_KEPT - 1 }, (_, i) => says(`filler ${i}`));
    await sendAndApply(s, m, [says('before the cap'), ...filler]);
    expect(texts(m)).toHaveLength(SAYS_KEPT);
    expect(texts(m)[0]).toBe('before the cap');
    // One more line past the cap: the oldest line is the one that goes.
    await sendAndApply(s, m, [says('one too many')]);
    expect(texts(m)).toHaveLength(SAYS_KEPT);
    expect(texts(m)).not.toContain('before the cap');
    expect(texts(m).at(-1)).toBe('one too many');
  });

  it('a say with no text is not a line', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [says(''), says('auto-passed Upkeep step')]);
    expect(texts(m)).toEqual(['auto-passed Upkeep step']);
  });

  it("a line of Forge's game log keeps its entry type and the cards it names", async () => {
    const { s, m } = await fullGame();
    const log = { type: 'STACK_ADD' as const, cards: [{ id: 70, name: 'Opt' }] };
    await sendAndApply(s, m, [parseServerFrame({ kind: 'notify', method: 'message', message: 'Alice cast Opt', title: '', log }), says('full control on')]);
    expect(m.says).toEqual([
      { text: 'Alice cast Opt', log },
      { text: 'full control on', log: null },
    ]);
  });

  it('a die roll stays a line of the log, and is kept for the board to draw', async () => {
    const { s, m } = await fullGame();
    const roll = { player: { kind: 'player' as const, id: 0 }, sides: 20, results: [14], source: { kind: 'card' as const, id: 48 } };
    await sendAndApply(s, m, [parseServerFrame({ kind: 'notify', method: 'message', message: 'Alice rolled 14', title: "Wizard's Spellbook (48)", roll }), says('Bob rolled 3')]);
    expect(texts(m)).toEqual(['Alice rolled 14', 'Bob rolled 3']);
    expect(m.rolls).toHaveLength(1);
    expect(m.rolls[0]).toMatchObject({ player: 0, sides: 20, results: [14], ignored: [], source: 48 });
  });

  it('a snapshot clears the log, and the lines that come after it refill it', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [says('auto-passed Upkeep step'), says('paid U — Volcanic Island')]);
    expect(texts(m)).toHaveLength(2);

    s.lose(says('lost')); // a gap: the client must resync, and the server re-sends its kept says
    s.send(says('after the gap'));
    await until('the resync', () => m.stats.snapshots === 2);
    expect(texts(m)).toEqual([]);
    await sendAndApply(s, m, [says('auto-passed Draw step')]);
    expect(texts(m)).toEqual(['auto-passed Draw step']);
  });

  it('a message frame offers nothing, answers nothing, and spends nothing — it is display only', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await until('the act', () => s.clientFrames().length === 1);
    const before = boardInteraction(m);
    expect(before.selectable.size).toBe(0); // mine[0] is spent; nothing else was offered

    await sendAndApply(s, m, [says('auto-passed Upkeep step')]);
    expect(texts(m)).toEqual(['auto-passed Upkeep step']);
    const after = boardInteraction(m);
    expect(after.selectable).toEqual(before.selectable);
    expect(after.selectablePlayers).toEqual(before.selectablePlayers);
    expect(m.inputLive).toBe(true);
    expect(m.spent.cards.has(mine[0]!)).toBe(true);
    expect(m.asks).toEqual([]);
    // And nothing was sent on the say's own account: the next legitimate act
    // must be the SECOND frame the server receives (the first was the click
    // above), with nothing between them.
    await sendAndApply(s, m, [promptFrame('barrier'), weaklyFrame([mine[1]!])]);
    expect(selectCard(m, mine[1]!)).toBe(true);
    await until('the barrier act', () => s.clientFrames().length >= 2);
    expect(s.clientFrames()[1]).toEqual(cardAct(mine[1]!));
  });

  it('the full-control toggle sends its event, and only when it changes', async () => {
    const { s, m } = await fullGame();
    expect(m.fullControl).toBe(false);
    expect(setFullControl(m, false)).toBe(false);
    expect(s.received.filter((r) => r.event === MATCH_EVENTS.fullControl)).toEqual([]);

    expect(setFullControl(m, true)).toBe(true);
    expect(m.fullControl).toBe(true);
    expect(setFullControl(m, true)).toBe(false); // already on: nothing crosses
    expect(setFullControl(m, false)).toBe(true);
    expect(m.fullControl).toBe(false);
    await until('both full-control emits', () => s.received.filter((r) => r.event === MATCH_EVENTS.fullControl).length >= 2);

    const seen = s.received.filter((r) => r.event === MATCH_EVENTS.fullControl);
    expect(seen).toEqual([
      { event: MATCH_EVENTS.fullControl, payload: { matchId: s.matchId, on: true } },
      { event: MATCH_EVENTS.fullControl, payload: { matchId: s.matchId, on: false } },
    ]);
    // It is a preference, not a frame: nothing of it crossed forge:c2s.
    expect(await s.framesFrom(m)).toEqual([]);
  });
});

describe('the auto-yield toggle (opponent’s-turn only, one turn)', () => {
  it('sends its event only when the EFFECTIVE state changes, and a turn change expires it with nothing run to clear it', async () => {
    const { s, m } = await fullGame();
    const turn = m.view!.turn;
    expect(isAutoYieldOn(m)).toBe(false);
    expect(setAutoYield(m, false)).toBe(false); // already off: nothing crosses
    expect(s.received.filter((r) => r.event === MATCH_EVENTS.autoYield)).toEqual([]);

    expect(setAutoYield(m, true)).toBe(true);
    expect(isAutoYieldOn(m)).toBe(true);
    expect(setAutoYield(m, true)).toBe(false); // already on, same turn: nothing crosses

    // The turn moves on: the SAME stored toggle now reads off, by the lazy
    // compare alone — nothing here runs on the turn changing.
    await sendAndApply(s, m, [deltaFrame(++seq, { [GAME_KEY]: { _type: DELTA_TYPE.game, _id: 1, Turn: { t: 'int', v: turn + 1 } } })]);
    expect(isAutoYieldOn(m)).toBe(false);
    // So pressing Auto Yield again, on the new turn, is a real change and crosses again.
    expect(setAutoYield(m, true)).toBe(true);

    await until('both auto-yield emits', () => s.received.filter((r) => r.event === MATCH_EVENTS.autoYield).length >= 2);
    const seen = s.received.filter((r) => r.event === MATCH_EVENTS.autoYield);
    expect(seen).toEqual([
      { event: MATCH_EVENTS.autoYield, payload: { matchId: s.matchId, on: true } },
      { event: MATCH_EVENTS.autoYield, payload: { matchId: s.matchId, on: true } },
    ]);
    // A preference, not a frame: nothing of it crossed forge:c2s.
    expect(await s.framesFrom(m)).toEqual([]);
  });

  it('Cancel Yield (on=false) sent mid-turn reads off at once, the same turn', async () => {
    const { s, m } = await fullGame();
    expect(setAutoYield(m, true)).toBe(true);
    expect(isAutoYieldOn(m)).toBe(true);
    expect(setAutoYield(m, false)).toBe(true);
    expect(isAutoYieldOn(m)).toBe(false);
    await until('both emits', () => s.received.filter((r) => r.event === MATCH_EVENTS.autoYield).length >= 2);
    expect(s.received.filter((r) => r.event === MATCH_EVENTS.autoYield).map((r) => r.payload)).toEqual([
      { matchId: s.matchId, on: true },
      { matchId: s.matchId, on: false },
    ]);
  });
});

/*
 * The other direction of `forge:full-control` (§C.1). The server holds the
 * seat's preference and no frame carries it, so a refreshed page has no way to
 * know it — it used to draw the toggle off while the server had the seat in
 * full control, and only the next click re-synced it. The server now emits the
 * seat's state on the same event, with the same payload, to the socket it has
 * just answered a snapshot.
 *
 * Stubbed, because the inbound direction is the SERVER's to send and
 * `./replay-server.ts` does not send it (it only records the client's emits).
 * The server's half is `games/magic/server/src/play/socket.test.ts`'s "full control
 * survives a refresh", over real sockets, which asserts the exact bytes these
 * cases feed in — and asserts they satisfy the same strict schema this handle
 * parses them with, so the two halves cannot drift apart silently.
 */
/*
 * Concede (wave 24, §C.4's wire half).
 *
 * `IGameController.concede` has been on the wire since the beginning
 * (`forge-wire/src/tier-a.ts:52,199-202`) and has never had a sender. Lane C
 * owns the button and the confirmation; this is the send, and the cases below
 * are about what reaches the server and how often.
 */
describe('concede: the wire has always carried it, and now something sends it', () => {
  const concedeAct = { ok: true, value: { kind: 'act', method: 'concede' } };

  it('reaches the wire exactly once per call, and one more call is one more frame', async () => {
    const { s, m } = await fullGame();
    expect(concede(m)).toBe(true);
    await until('the concede act', () => s.clientFrames().length >= 1);
    expect(s.clientFrames()).toEqual([concedeAct]);
    expect(m.stats.replies).toBe(1);

    // Pressed twice (the confirmation double-fired, a key repeated): two calls,
    // two frames, and never one call that sends two.
    expect(concede(m)).toBe(true);
    await until('the second concede act', () => s.clientFrames().length >= 2);
    expect(s.clientFrames()).toEqual([concedeAct, concedeAct]);
    expect(m.stats.replies).toBe(2);
  });

  it('is NOT gated on the board: nothing is offered, nothing is asked, and it still goes', async () => {
    const { s, m } = await fullGame();
    // No prompt, no bar, no selection: `boardInteraction` offers nothing at all
    // and `pressButton` would refuse. Giving up is not an answer to a question.
    expect(boardInteraction(m).selectable.size).toBe(0);
    expect(m.inputLive).toBe(false);
    expect(pressButton(m, 'ok')).toBe(false);

    expect(concede(m)).toBe(true);
    await until('the concede act', () => s.clientFrames().length >= 1);
    expect(s.clientFrames()).toEqual([concedeAct]);
  });

  it('goes with a question still open — leaving the game is not answering it', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [confirmAsk('c-concede')]);
    expect(currentAsk(m)!.callId).toBe('c-concede');

    expect(concede(m)).toBe(true);
    await until('the concede act', () => s.clientFrames().length >= 1);
    expect(s.clientFrames()).toEqual([concedeAct]);
    // The ask is untouched: conceding did not answer it, and did not close it.
    expect(currentAsk(m)!.callId).toBe('c-concede');
  });
});

/*
 * `payingMana` — which INPUT Forge is parked on, and the stale bar it must survive.
 *
 * `e2e/play.spec.ts:970-972` pays for a cast spell by dragging a land already on
 * the battlefield; `e2e/table-fit.spec.ts` drags an equally-offered land between
 * rows to arrange it. `selectable` cannot tell those apart. What can is the input,
 * and the trap is that Forge emits `updateButtons` BEFORE `showPromptMessage`
 * (`InputConfirm.java:107-121`) so the BAR lags and can go stale — which is why
 * the load-bearing fact here is the PROMPT's own card, not the button.
 */
describe('a known library top and the open decision', () => {
  it('draws no card an open ask shows on its library, and draws it again once the ask is answered', async () => {
    const { s, m } = await fullGame();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const [top, ...hand] = me.hand!.map((c) => c.id);
    const list = (xs: readonly number[]) => ({ t: 'list', v: xs.map((v) => ({ t: 'int', v })) });
    const player = m.state.get(deltaKey(DELTA_TYPE.player, me.id))!;
    const library = ((player.Library as { v?: { v: number }[] } | undefined)?.v ?? []).map((x) => x.v);
    await sendAndApply(s, m, [deltaFrame(++seq, { [deltaKey(DELTA_TYPE.player, me.id)]: { _type: DELTA_TYPE.player, _id: me.id, Hand: list(hand), Library: list([top!, ...library]) } })]);
    const drawn = () => m.view!.players.find((p) => p.isViewer)!.libraryTop?.map((c) => c.id);
    expect(drawn(), 'a card the seat knows, on top of its library').toEqual([top]);
    const look = parseServerFrame({ kind: 'ask', callId: 'look-1', method: 'chooseEntitiesForEffect', title: 'Put on the bottom', optionList: [{ kind: 'card', id: top }], min: 0, max: 1, delayedReveal: null });
    await sendAndApply(s, m, [look]);
    expect(drawn(), 'the decision’s card while it is open').toBeUndefined();
    expect(answerAsk(m, 'look-1', 'chooseEntitiesForEffect', [])).toBe(true);
    expect(drawn(), 'the library’s again once answered').toEqual([top]);
  });
});

describe('payingMana: the payment input, and not a bar that outlived it', () => {
  it('promptCard is Forge’s third argument, and every prompt overwrites it — including with null', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    expect(m.promptCard).toBeNull();
    await sendAndApply(s, m, [promptFrame('Pay {1}{U}', { card: mine[0]! })]);
    expect(m.promptCard).toBe(mine[0]!);
    await sendAndApply(s, m, [promptFrame('Priority')]);
    expect(m.promptCard).toBeNull();
  });

  it('promptCard travels with the prompt across a snapshot — a resync mid-payment does not stop the payment', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Pay {1}{U}', { card: mine[0]! })]);
    expect(m.promptCard).toBe(mine[0]!);

    // `adoptSnapshot` keeps `prompt` and `buttons` on purpose — the server
    // re-sends exactly those two (`resendAfterSnapshot`) — so the prompt's CARD
    // belongs with them. Clearing it here would silently stop a payment paying
    // until Forge happened to speak again.
    s.lose(sentinel());
    s.send(sentinel());
    await until('the resync', () => m.stats.snapshots === 2);
    expect(m.prompt).toBe('Pay {1}{U}');
    expect(m.promptCard).toBe(mine[0]!);
    // …but the input is not live until Forge says so, so nothing is a payment yet.
    expect(m.inputLive).toBe(false);
    expect(payingMana(m)).toBe(false);
    await sendAndApply(s, m, [weaklyFrame([mine[0]!])]);
    expect(payingMana(m)).toBe(true);
  });

  it('the payment input: the bar names Auto and the prompt names the ability', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    expect(payingMana(m)).toBe(false);
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Pay {1}{U}', { card: mine[0]! }), weaklyFrame([mine[0]!])]);
    expect(payingMana(m)).toBe(true);
  });

  it('enable1 is the auto-pay OFFER, not the input: a cost that cannot be auto-paid is still a payment', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    // `InputPayMana.java:391` — the input's first bar, Auto present and disabled.
    // Tapping sources by hand is precisely what this window is for, so gating on
    // `enable1` would refuse the gesture exactly when it is needed most.
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: false, focus1: false }), promptFrame('Pay {7}', { card: mine[0]! }), weaklyFrame([mine[0]!])]);
    expect(m.buttons!.enable1).toBe(false);
    expect(payingMana(m)).toBe(true);
  });

  it('a pool that pays the cost two ways is spent by a press on its colour: Forge’s own useMana, once per prompt', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const choice = parseServerFrame({ ...promptFrame('Pay Mana Cost: {1}', { card: mine[0]! }), poolPays: ['R', 'G'], poolChoice: ['R', 'G'] });
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), choice, weaklyFrame([])]);
    expect(poolPays(m)).toEqual(['R', 'G']);
    expect(poolChoice(m)).toBe(true);
    expect(payFromPool(m, 'U')).toBe(false);
    const before = s.clientFrames().length;
    expect(payFromPool(m, 'G')).toBe(true);
    await until('the pool payment reached the server', () => s.clientFrames().length > before);
    expect(s.clientFrames().at(-1)).toMatchObject({ ok: true, value: { kind: 'act', method: 'useMana', color: 16 } });
    // Spent until Forge's next prompt.
    expect(poolPays(m)).toEqual([]);
    expect(poolChoice(m)).toBe(false);
    expect(payFromPool(m, 'R')).toBe(false);
    // A prompt naming no pool mana offers none.
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Pay Mana Cost: {1}', { card: mine[0]! }), weaklyFrame([])]);
    expect(poolPays(m)).toEqual([]);
  });

  it('a pool that pays the cost one way is pressable too, and not highlighted: {B}{B}{B} for Doomsday', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const exact = parseServerFrame({ ...promptFrame('Pay Mana Cost: {B}{B}{B}', { card: mine[0]! }), poolPays: ['B'] });
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), exact, weaklyFrame([])]);
    expect(poolPays(m)).toEqual(['B']);
    expect(poolChoice(m)).toBe(false);
    const before = s.clientFrames().length;
    expect(payFromPool(m, 'B')).toBe(true);
    await until('the pool payment reached the server', () => s.clientFrames().length > before);
    expect(s.clientFrames().at(-1)).toMatchObject({ ok: true, value: { kind: 'act', method: 'useMana', color: 4 } });
  });

  it('a press pays what Forge names: 2 life a Phyrexian shard, the named life for Channel’s life-paid mana', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: false, focus1: false }), promptFrame('Pay Mana Cost: {U/P}\n(Click on your life total to pay life for phyrexian mana.)', { card: mine[0]! }), weaklyFrame([])]);
    expect(lifePerPress(m)).toBe(2);
    // `InputPayManaOfCostPayment.getMessage`: a Command-zone mana ability paid only with life.
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: false, focus1: false }), promptFrame('Pay Mana Cost: {15}\n(Click on your life total to pay life for mana, 1 life a click.)', { card: mine[0]! }), weaklyFrame([])]);
    expect(lifePayable(m)).toBe(true);
    expect(lifePerPress(m)).toBe(1);
  });

  it('a payment Forge says takes life is paid with a press, one shard each, and the life total is no target', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const me = m.view!.players.find((p) => p.isViewer)!.id;
    // `InputPayManaOfCostPayment.getMessage`: the Phyrexian line, under a cost no land can pay.
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: false, focus1: false }), promptFrame('Gitaxian Probe\n\nPay Mana Cost: {U/P}{U/P}\n(Click on your life total to pay life for phyrexian mana.)', { card: mine[0]! }), weaklyFrame([])]);
    expect(lifePayable(m)).toBe(true);
    expect([...boardInteraction(m).selectablePlayers]).toEqual([]);
    expect(selectPlayer(m, me)).toBe(false);
    expect(lifePayer(m)).toBe(me);
    const before = s.clientFrames().length;
    expect(payWithLife(m)).toBe(true);
    await until('the life payment reached the server', () => s.clientFrames().length > before);
    expect(s.clientFrames().at(-1)).toMatchObject({ ok: true, value: { kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: me } } });
    // Spent until Forge's next frame: {U/P}{U/P} is two presses, each answered first.
    expect(lifePayer(m)).toBeNull();
    expect(payWithLife(m)).toBe(false);
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: false, focus1: false }), promptFrame('Pay Mana Cost: {U/P} (2 life paid for phyrexian mana)\n(Click on your life total to pay life for phyrexian mana.)', { card: mine[0]! }), weaklyFrame([])]);
    expect(lifePayer(m)).toBe(me);
    // A payment with no life line takes no life.
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Pay Mana Cost: {1}{U}', { card: mine[0]! }), weaklyFrame([mine[0]!])]);
    expect(lifePayable(m)).toBe(false);
    expect(payWithLife(m)).toBe(false);
  });

  it('THE STALE BAR: an Auto bar that outlived its payment is not a payment', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Pay {1}{U}', { card: mine[0]! }), weaklyFrame([mine[0]!])]);
    expect(payingMana(m)).toBe(true);

    // Priority comes back. Its PROMPT names no card; the bar has not caught up.
    await sendAndApply(s, m, [promptFrame('Priority')]);
    expect(m.buttons!.label1).toBe('Auto');
    expect(m.buttons!.enable1).toBe(true);
    expect(payingMana(m)).toBe(false);
  });

  it('a selection is not a payment, however it announces itself', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    // `InputSelectTargets` / `InputSelectManyBase` also name a card
    // (`InputSelectTargets.java:129`, `InputSelectManyBase.java:92-94`), and the
    // latter's `updateButtons` overload sets only enablement, so an Auto label can
    // still be standing. A payment opens no selection, so this is excluded.
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Choose a target', { card: mine[0]! }), selectablesFrame([mine[1]!], 1, 1)]);
    expect(m.promptCard).toBe(mine[0]!);
    expect(m.buttons!.label1).toBe('Auto');
    expect(payingMana(m)).toBe(false);
  });

  it('no live input, or a question queued in front of it, is not a payment either', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Pay {1}{U}', { card: mine[0]! }), weaklyFrame([mine[0]!])]);
    expect(payingMana(m)).toBe(true);

    // An ask queues in front: nothing on the board is clickable, so nothing here
    // may claim a press either — the same gate `boardInteraction` uses.
    await sendAndApply(s, m, [confirmAsk('c-pay')]);
    expect(payingMana(m)).toBe(false);
    expect(answerConfirm(m, 'c-pay', true)).toBe(true);

    // And `clearSelectables` ends the input outright.
    await sendAndApply(s, m, [clear()]);
    expect(m.inputLive).toBe(false);
    expect(payingMana(m)).toBe(false);
  });

  it('a priority window with its own bar is not a payment, card or no card', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [buttonsFrame({ enable1: true, enable2: false }), promptFrame('Priority'), weaklyFrame([mine[0]!])]);
    expect(payingMana(m)).toBe(false);
  });

  // the server's own auto-cancel of an unpayable cost (`games/magic/server/src/play/match.ts`'s
  // `maybeCancelUnpayable`) withholds the payment window, so the seat never sees a payment: the
  // frame's `cause` is the only thing that says "mana" (claw run 41170793426).
  it('an unpayable cancel is the "mana" mistake, with no payment ever shown', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    expect(payingMana(m)).toBe(false);
    await sendAndApply(s, m, [parseServerFrame({ kind: 'notify', method: 'flashIncorrectAction', cause: 'unpayable' })]);
    expect(m.mistake).toEqual({ key: 'mana', seq: 1 });
  });

  // #12053 (2026-12-04): Forge's InputAttack refuses an illegal OK itself, with a warning dialog the bridge answers
  // for the seat; the bridge names the broken rule on the flash it sends instead, and the seat says it.
  it('a combat refusal on the flash is that refusal’s mistake', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Select creatures to attack'), buttonsFrame({ enable1: true, enable2: false })]);
    await sendAndApply(s, m, [parseServerFrame({ kind: 'notify', method: 'flashIncorrectAction', cause: 'must-attack' })]);
    expect(m.mistake).toEqual({ key: 'must-attack', seq: 1 });
  });

  // A bar Forge would refuse (`refusal1`) keeps its OK from Forge; a press on it says which rule, and sends nothing.
  it('a press on an OK Forge would refuse says the bar’s refusal and sends nothing', async () => {
    const { s, m } = await fullGame();
    const refused = parseServerFrame({ ...buttonsFrame({ enable1: true, enable2: false }), refusal1: 'Attack declaration invalid', refusalCause1: 'attack-not-alone' });
    await sendAndApply(s, m, [promptFrame('Select creatures to attack'), refused]);
    expect(pressButton(m, 'ok')).toBe(false);
    expect(m.mistake).toEqual({ key: 'attack-not-alone', seq: 1 });
    expect(s.clientFrames()).toEqual([]);
  });

  it('Forge’s own flash, with no cause, says nothing — even mid-payment', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false }), weaklyFrame([mine[0]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await sendAndApply(s, m, [buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Pay {7}', { card: mine[0]! }), weaklyFrame([mine[0]!])]);
    expect(payingMana(m)).toBe(true);
    await sendAndApply(s, m, [parseServerFrame({ kind: 'notify', method: 'flashIncorrectAction' })]);
    expect(m.refused).toEqual({ card: mine[0], seq: 1 });
    expect(m.mistake).toBeNull();
  });
});

/*
 * A Forge window's two halves, applied together.
 *
 * `showPromptMessage` and `updateButtons` are two notifies, in each input's own order: a
 * confirm sends its Yes/No first (`InputConfirm.showMessage`), a priority window its line first
 * (`InputPassPriority.showMessage`). The server pairs them (`holdPromptWindow`) and marks the
 * first `pairsWithNext`; the client holds it until the second, so `prompt` and `buttons` never
 * belong to two different inputs — measured on a claw as "Priority: Alice … Stack: Empty"
 * under "Search your hand?"'s Yes/No, and "Select a card from your hand" under "Cancel Search?"'s.
 */
describe('a window is applied whole: a prompt never stands under another input’s bar', () => {
  const yesNo = parseServerFrame(buttonsFrame({ label1: 'Yes', label2: 'No' }));

  /** Deliver `frame` marked `pairsWithNext`, and wait until the client has taken it. */
  async function firstHalf(s: ReplayServer, m: LiveMatch, frame: ServerFrame): Promise<void> {
    const target = m.stats.applied + 1;
    const cursor = s.lose(frame);
    s.sendRaw({ ...s.sent(cursor.seq), pairsWithNext: true });
    await until('the first half taken', () => m.stats.applied >= target);
  }

  it("a confirm's Yes/No, sent before its question, is not drawn under the priority line", async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority: Alice'), buttonsFrame({ enable1: true, enable2: false })]);

    await firstHalf(s, m, yesNo);
    expect(m.prompt).toBe('Priority: Alice');
    expect(liveBar(m)).toMatchObject({ label1: 'OK', label2: 'Cancel' });

    await sendAndApply(s, m, [promptFrame('Search your hand?')]);
    expect(m.prompt).toBe('Search your hand?');
    expect(liveBar(m)).toMatchObject({ label1: 'Yes', label2: 'No', enable1: true, enable2: true });
    expect(m.windowHalf).toEqual([]);
  });

  it("a priority line, sent before its bar, is not drawn over the last window's Yes/No", async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [yesNo, promptFrame('Cancel Search?')]);

    await firstHalf(s, m, parseServerFrame(promptFrame('Priority: Alice')));
    expect(m.prompt).toBe('Cancel Search?');
    expect(liveBar(m)).toMatchObject({ label1: 'Yes', label2: 'No' });

    await sendAndApply(s, m, [buttonsFrame({ enable1: true, enable2: false })]);
    expect(m.prompt).toBe('Priority: Alice');
    expect(liveBar(m)).toMatchObject({ label1: 'OK', label2: 'Cancel' });
  });

  it('a chain is applied whole: nothing marked pairsWithNext is drawn before the frame that ends it', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority: Alice'), buttonsFrame({ enable1: true, enable2: false })]);

    // The server's look hold: a delta, a bar, then the question that shows the card, each marked but the last.
    await firstHalf(s, m, yesNo);
    await firstHalf(s, m, parseServerFrame(promptFrame('Search your hand?')));
    expect(m.prompt).toBe('Priority: Alice');
    expect(liveBar(m)).toMatchObject({ label1: 'OK', label2: 'Cancel' });
    expect(m.windowHalf).toHaveLength(2);

    await sendAndApply(s, m, [buttonsFrame({ enable1: true, enable2: false })]);
    expect(m.prompt).toBe('Search your hand?');
    expect(liveBar(m)).toMatchObject({ label1: 'OK', label2: 'Cancel' });
    expect(m.windowHalf).toEqual([]);
  });

  it('a resync drops a held half: the server re-sends the window whole after the snapshot', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority: Alice'), buttonsFrame({ enable1: true, enable2: false })]);
    await firstHalf(s, m, yesNo);
    expect(m.windowHalf).toHaveLength(1);

    // A frame lost on the way: the gap asks for a snapshot, and nothing held from before it survives.
    s.lose(parseServerFrame(promptFrame('Search your hand?')));
    s.send(sentinel());
    await until('the resync snapshot', () => m.stats.snapshots === 2);
    expect(m.windowHalf).toEqual([]);
  });
});

/*
 * Combat, read off the state channel (wave 24 §B.1 and §B.3).
 *
 * The phase and the attackers are structured facts that have been on the wire
 * all along — `GameView.Phase` / `PlayerTurn`, and each card's own `Attacking`.
 * Nothing here reads Forge's prompt text, which is the wave's rule §0b.
 */
describe('combat, off the state channel: the intent mark and the block target', () => {
  const attacking = (cardIds: number[]) =>
    parseServerFrame(deltaFrame(++seq, Object.fromEntries(cardIds.map((id) => [String(id), { _type: DELTA_TYPE.card, _id: id, Attacking: { t: 'bool', v: true } }]))));
  const me = (m: LiveMatch) => m.view!.players.find((p) => p.isViewer)!;
  const them = (m: LiveMatch) => m.view!.players.find((p) => !p.isViewer)!;

  it('the intent is recorded at SELECTION, and it is never a claim about tapped', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const card = me(m).battlefield.find((c) => !c.tapped)!.id;
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id)]);
    expect(declaringAttackers(m)).toBe(true);
    await sendAndApply(s, m, [promptFrame('Declare attackers'), weaklyFrame([card, mine[1]!])]);

    expect(attackIntents(m).size).toBe(0);
    expect(selectCard(m, card)).toBe(true);
    await until('the act', () => s.clientFrames().length >= 1);
    expect(s.clientFrames()).toEqual([cardAct(card)]);
    // Sent, and only sent: Forge has not answered yet.
    expect(attackIntents(m).get(card)).toBe('sent');
    // THE SAFETY CONTROL: an intent is not a tapped state, and the view still
    // says what Forge says.
    expect(me(m).battlefield.find((c) => c.id === card)!.tapped).toBe(false);
    // And the card the player did not point at carries no intent.
    expect(attackIntents(m).has(mine[1]!)).toBe(false);
  });

  it('Forge answered and did not declare it: the intent says so rather than going quiet', async () => {
    const { s, m } = await fullGame();
    const card = me(m).battlefield.find((c) => !c.tapped)!.id;
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id)]);
    await sendAndApply(s, m, [promptFrame('Declare attackers'), weaklyFrame([card])]);
    expect(selectCard(m, card)).toBe(true);
    expect(attackIntents(m).get(card)).toBe('sent');

    // Forge re-offers the card: `pushAttackerCandidates` drops the ones it HAS
    // declared, so this is Forge saying it did not take the click.
    await sendAndApply(s, m, [weaklyFrame([card])]);
    expect(attackIntents(m).get(card)).toBe('refused');

    // Then it declares it, and Forge's own truth takes the mark over.
    await sendAndApply(s, m, [attacking([card])]);
    expect(attackIntents(m).get(card)).toBe('declared');
  });

  it('an intent does not survive the phase or the turn', async () => {
    const { s, m } = await fullGame();
    const card = me(m).battlefield.find((c) => !c.tapped)!.id;
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id)]);
    await sendAndApply(s, m, [promptFrame('Declare attackers'), weaklyFrame([card])]);
    expect(selectCard(m, card)).toBe(true);
    expect(attackIntents(m).size).toBe(1);

    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', me(m).id)]);
    expect(attackIntents(m).size).toBe(0);
    // Back in declare-attackers, but the NEXT turn: an old intent is not a new one.
    await sendAndApply(s, m, [
      deltaFrame(++seq, {
        [GAME_KEY]: {
          _type: DELTA_TYPE.game,
          _id: 1,
          Phase: { t: 'enum', c: 'forge.game.phase.PhaseType', v: 'COMBAT_DECLARE_ATTACKERS' },
          PlayerTurn: { t: 'int', v: me(m).id },
          Turn: { t: 'int', v: m.view!.turn + 2 },
        },
      }),
    ]);
    expect(declaringAttackers(m)).toBe(true);
    expect(attackIntents(m).size).toBe(0);
  });

  /*
   * `selectionOpen` — lane A's arrange gesture stands down on it, so it has to
   * mean exactly one thing and keep meaning it.
   *
   * The distinction it draws is the one that turned `e2e/table-fit.spec.ts` red:
   * at ordinary priority Forge's ACTIONABLE set names most of a player's own
   * permanents, so `selectable` is large and arranging must still work. An OPEN
   * SELECTION is Forge asking, and that is when arranging stands down.
   */
  it('selectionOpen is Forge’s open selection and nothing else — not the actionable set', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    expect(boardInteraction(m).selectionOpen).toBe(false);

    // Priority: plenty offered, and NOT an open selection.
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame(mine)]);
    expect(boardInteraction(m).selectable.size).toBe(mine.length);
    expect(boardInteraction(m).selectionOpen).toBe(false);

    // A selection: open, and it closes with `clearSelectables`.
    await sendAndApply(s, m, [selectablesFrame([mine[0]!], 1, 1)]);
    expect(boardInteraction(m).selectionOpen).toBe(true);
    expect(boardInteraction(m).selectionOpen).toBe(m.selectables !== null);
    await sendAndApply(s, m, [clear()]);
    expect(boardInteraction(m).selectionOpen).toBe(false);
  });

  it('selectionOpen survives an ask and a dropped socket: it is about Forge’s input, not about us', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [promptFrame('Choose a target'), selectablesFrame([mine[0]!], 1, 1)]);
    expect(boardInteraction(m).selectionOpen).toBe(true);

    // An ask queues in front: nothing is clickable, the selection is still open.
    await sendAndApply(s, m, [confirmAsk('c-open')]);
    expect(boardInteraction(m).selectable.size).toBe(0);
    expect(boardInteraction(m).selectionOpen).toBe(true);
    expect(answerConfirm(m, 'c-open', true)).toBe(true);

    // And the phase never enters it: combat declaration opens no selection.
    await sendAndApply(s, m, [clear()]);
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), promptFrame('Declare attackers'), weaklyFrame(mine)]);
    expect(declaringCombat(m)).toBe(true);
    expect(boardInteraction(m).selectionOpen).toBe(false);
  });

  /*
   * `declaringCombat` — the predicate that partitions the press with lane A's
   * arrange gesture, and the reason it is not `selectionOpen`.
   *
   * `setSelectables` has exactly two game-side call sites,
   * `InputSelectTargets.java:68` and `InputSelectEntitiesFromList.java:57`.
   * `InputAttack` and `InputBlock` are neither, so a rule that only stood
   * arranging down for an open selection would leave the attacker and the
   * blocker natively draggable — which is §B.2 and §B.3 gone.
   */
  it('blocking: Forge’s current attacker is the block focus, never a picked card (the operator, 2026-10-09: "a green checkmark on one of the attackers? that\'s weird")', async () => {
    const { s, m } = await fullGame();
    const { theirs } = ids(m);
    // InputBlock marks the attacker the next blocker click goes to (`InputBlock.java:192`).
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', them(m).id), highlightFrame([theirs[0]!], true)]);
    expect(declaringBlockers(m)).toBe(true);
    expect(blockFocusOf(m)).toBe(theirs[0]);
    expect(pickedOf(m).size, 'no check on it').toBe(0);
    // Outside the block step the same mark is a pick, as before.
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN2', me(m).id)]);
    expect(blockFocusOf(m)).toBeNull();
    expect(pickedOf(m).has(theirs[0]!)).toBe(true);
  });

  /*
   * A spell cast in the block step, after blocks, opens a target selection while the step still reads
   * as blocking. Its picked target is Forge's highlight too, but it is a pick, not InputBlock's current
   * attacker: read as the block focus it made the player's own blocker a combat aimer, and every click
   * on it as a target was taken for a block aim and swallowed (six of them at the Major, one game).
   */
  it('a target selection in the block step is not InputBlock: its pick is a pick, and the blocker takes a plain click', async () => {
    const { s, m } = await fullGame();
    const { mine, theirs } = ids(m);
    const attackers = them(m).battlefield.map((c) => c.id).slice(0, 2);
    expect(attackers).toHaveLength(2);
    const blocked = parseServerFrame(deltaFrame(++seq, {
      [GAME_KEY]: {
        _type: DELTA_TYPE.game,
        _id: 1,
        CombatView: { t: 'combat', atk: [attackers.slice(0, 1), attackers.slice(1)], def: [[1, me(m).id], [1, me(m).id]], blk: [[mine[0]!], []], pblk: [[mine[0]!], []] },
      },
    }));
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', them(m).id), attacking(attackers), blocked]);
    // The spell's target selection: one target picked (Forge marks it), the own blocker still offered.
    await sendAndApply(s, m, [promptFrame('Choose two target creatures'), selectablesFrame([mine[0]!, theirs[0]!], 2, 2), highlightFrame([theirs[0]!], true)]);
    expect(blockFocusOf(m), 'a pick is not a block focus').toBeNull();
    expect(pickedOf(m).has(theirs[0]!), 'the picked target is drawn picked').toBe(true);
    expect(combatAimer(m, mine[0]!), 'a click on the blocker is a target click').toBe(false);
  });

  it('declaringCombat is the two combat inputs, and neither of them opens a selection', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    expect(declaringCombat(m)).toBe(false);

    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), promptFrame('Declare attackers'), weaklyFrame(mine)]);
    expect(declaringAttackers(m)).toBe(true);
    expect(declaringCombat(m)).toBe(true);
    expect(m.selectables).toBeNull();

    // The opponent's declare-attackers is not this seat's.
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', them(m).id)]);
    expect(declaringCombat(m)).toBe(false);

    // Their attack, this seat's block.
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', them(m).id)]);
    expect(declaringBlockers(m)).toBe(true);
    expect(declaringCombat(m)).toBe(true);
    expect(m.selectables).toBeNull();

    // And a phase that is neither is neither.
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN2', me(m).id)]);
    expect(declaringCombat(m)).toBe(false);
  });

  /*
   * Wave 32, Q14. `InputAttack.onCardSelected` undeclares a declared attacker that is
   * clicked again, but `pushAttackerCandidates` drops declared attackers from the offer
   * (`PlayerControllerHuman.java:1613-1614`), so the click was refused client-side.
   */
  it('a declared attacker is clickable while InputAttack runs, so a second click can call it back', async () => {
    const { s, m } = await fullGame();
    const [a, b] = me(m).battlefield.map((c) => c.id);
    const bar2 = (label2: string) =>
      parseServerFrame(buttonsFrame({ label2 }));
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), promptFrame('Declare attackers'), bar2('Alpha Strike')]);
    // Forge offers the undeclared candidates only; `a` is declared and so is not among them.
    await sendAndApply(s, m, [attacking([a!]), weaklyFrame([b!])]);
    // Alpha Strike: no attacker is declared as far as Forge's own button says. Not offered.
    expect(boardInteraction(m).selectable.has(a!)).toBe(false);

    // `Call Back` is Forge saying an attacker is declared: now the declared one is offered too.
    await sendAndApply(s, m, [bar2('Call Back')]);
    expect(boardInteraction(m).selectable.has(a!)).toBe(true);
    expect(boardInteraction(m).selectable.has(b!)).toBe(true);
    expect(selectCard(m, a!)).toBe(true);

    // The priority window that follows reads `End Turn`: nothing is undeclared by a click there.
    await sendAndApply(s, m, [promptFrame('Priority'), bar2('End Turn'), weaklyFrame([b!])]);
    expect(boardInteraction(m).selectable.has(a!)).toBe(false);
  });

  it('the attackers become offerable while InputBlock is running, and only then', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const attackers = them(m).battlefield.map((c) => c.id).slice(0, 2);
    expect(attackers).toHaveLength(2);
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', them(m).id), attacking(attackers)]);
    expect(declaringBlockers(m)).toBe(true);

    // Forge's priority input in the same step: blocker candidates, no mark.
    // `setCurrentAttacker` is the only thing that marks here, so no mark means
    // this is not InputBlock, and no attacker is offered.
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame([mine[0]!])]);
    expect(boardInteraction(m).selectable.has(attackers[0]!)).toBe(false);
    expect(isBlockAssignment(m, mine[0]!, attackers[1]!)).toBe(false);
    expect(selectCard(m, attackers[1]!)).toBe(false);

    // InputBlock: the mark appears, and BOTH attackers become offerable — the
    // marked one through `setHighlighted`, the other through `blockTargets`.
    await sendAndApply(s, m, [highlightFrame([attackers[0]!], true)]);
    expect(boardInteraction(m).selectable.has(attackers[0]!)).toBe(true);
    expect(boardInteraction(m).selectable.has(attackers[1]!)).toBe(true);
    expect(isBlockAssignment(m, mine[0]!, attackers[1]!)).toBe(true);
    // The other way round is not a block: an attacker does not block.
    expect(isBlockAssignment(m, attackers[1]!, mine[0]!)).toBe(false);

    // Nothing of the viewer's own becomes a block target, whatever is marked.
    expect(isBlockAssignment(m, mine[0]!, mine[1]!)).toBe(false);
    await barrier(s, m, mine[0]!);
  });

  it('a blocker is aimed only at the attackers Forge says it may block (canBlock), and a lone illegal attacker is not blocked by a click', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const attackers = them(m).battlefield.map((c) => c.id).slice(0, 2);
    expect(attackers).toHaveLength(2);
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', them(m).id), attacking(attackers)]);
    await sendAndApply(s, m, [promptFrame('Select a blocker'), weaklyFrame([mine[0]!, mine[1]!]), highlightFrame([attackers[0]!], true)]);
    // Before the bridge names the attackers, Forge alone decides: both are aimed at.
    expect(isBlockAssignment(m, mine[0]!, attackers[0]!)).toBe(true);
    expect(isBlockAssignment(m, mine[0]!, attackers[1]!)).toBe(true);

    // attackers[1] has protection from creatures: no creature of ours may block it.
    seq += 1;
    const pairs = parseServerFrame({
      kind: 'notify',
      method: 'applyDelta',
      payload: {
        packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: {}, events: [] },
        canBlock: [
          [attackers[0]!, [mine[0]!]],
          [attackers[1]!, []],
        ],
      },
    });
    await sendAndApply(s, m, [pairs]);
    expect(isBlockAssignment(m, mine[0]!, attackers[0]!)).toBe(true);
    expect(isBlockAssignment(m, mine[1]!, attackers[0]!), 'a creature not named for attackers[0]').toBe(false);
    expect(isBlockAssignment(m, mine[0]!, attackers[1]!), 'an attacker nothing may block').toBe(false);
    await barrier(s, m, mine[0]!);
  });

  it('a card the viewer was never sent cannot become a block target', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const attackers = them(m).battlefield.map((c) => c.id).slice(0, 1);
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', them(m).id), attacking(attackers)]);
    await sendAndApply(s, m, [promptFrame('Select a blocker'), weaklyFrame([mine[0]!]), highlightFrame([attackers[0]!], true)]);
    const offered = boardInteraction(m).selectable;
    // Every offered id is a card this seat holds a projection of. An id Forge
    // never sent (999) is not one of them, marked or not.
    expect(offered.has(999)).toBe(false);
    expect(isBlockAssignment(m, mine[0]!, 999)).toBe(false);
    expect(selectCard(m, 999)).toBe(false);
    await barrier(s, m, mine[0]!);
  });

  /*
   * `InputBlock.onCardSelected` undoes a block when the click lands on a
   * creature already blocking the current attacker
   * (`InputBlock.java:132-146`, "lblRemoveFromCombat"), but
   * `pushBlockerCandidates` drops a creature from the offer once it IS
   * assigned, so the second click that would undo it had nowhere to land.
   * `declaredBlockers` (through `boardInteraction`) reads the wire's own
   * planned map (`board-view.ts`'s `CombatBand.plannedBlockers`) to offer it
   * back, and stops offering it the moment Forge's own next frame no longer
   * carries the assignment — with no click of ours in between, so this is
   * the map's own say, not `spent` catching up with one.
   */
  it('a creature already blocking is offered too, and stops being offered once Forge drops the assignment', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const attackers = them(m).battlefield.map((c) => c.id).slice(0, 1);
    const combat = (pblk: number[]) =>
      parseServerFrame(deltaFrame(++seq, {
        [GAME_KEY]: {
          _type: DELTA_TYPE.game,
          _id: 1,
          CombatView: { t: 'combat', atk: [attackers], def: [[1, me(m).id]], blk: [[]], pblk: [pblk] },
        },
      }));
    await sendAndApply(s, m, [
      phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', them(m).id),
      promptFrame('Select a blocker'),
      attacking(attackers),
      // InputBlock's own signature: its current attacker, marked (`InputBlock.setCurrentAttacker`).
      highlightFrame([attackers[0]!], true),
    ]);
    expect(declaringBlockers(m)).toBe(true);
    // Not offered before the wire says this creature is blocking anything.

    await sendAndApply(s, m, [combat([mine[0]!])]);
    expect(boardInteraction(m).selectable.has(mine[0]!)).toBe(true);

    // Forge's own next frame drops the assignment: the offer drops with it,
    // with nothing of ours sent in between.
    await sendAndApply(s, m, [combat([])]);

    // And once offered again, the click out is an ordinary `selectCard` —
    // Forge decides what it means, same as every other offer.
    await sendAndApply(s, m, [combat([mine[0]!])]);
    expect(selectCard(m, mine[0]!)).toBe(true);
    await until('the undo act', () => s.clientFrames().length >= 1);
    expect(s.clientFrames()).toEqual([cardAct(mine[0]!)]);

    // Blocks confirmed: `InputBlock.onOk` unmarks its current attacker. The step's priority stop
    // that follows takes neither the attacker nor the blocker — nothing of combat is offered.
    await sendAndApply(s, m, [highlightFrame([attackers[0]!], false)]);
    expect(boardInteraction(m).selectable.has(mine[0]!), 'the blocker, at priority').toBe(false);
    expect(boardInteraction(m).selectable.has(attackers[0]!), 'the attacker, at priority').toBe(false);
  });
});

/*
 * X1/W14 — attacking a planeswalker or a player. `attackDefenders` (not
 * exported; read here through `boardInteraction`'s offer and through
 * `attackAssignment`'s own verdict) offers opponents' planeswalkers and
 * battles, and `boardInteraction`'s own player branch offers every opponent
 * while attackers are being declared. `attackAssignment` is what `commit.ts`
 * reads to decide the DEFENDER-FIRST order — `gestures/gestures.test.ts`'s
 * "X1/W14" block proves the two-frame drag end to end; this proves the
 * decision it is built on.
 */
describe('X1/W14 — attackDefenders and attackAssignment, off the state channel', () => {
  const me = (m: LiveMatch) => m.view!.players.find((p) => p.isViewer)!;
  const them = (m: LiveMatch) => m.view!.players.find((p) => !p.isViewer)!;

  /**
   * A genuinely live, forwarded bar that is NOT about attacking — Forge's
   * own `InputPassPriority.showYieldSuggestionPrompt` ("Accept"/"Decline",
   * `en-US.properties`' `lblAccept`/`lblDecline`), which can land on this
   * seat's screen DURING `COMBAT_DECLARE_ATTACKERS` while End Turn is
   * skipping it (confirmed against a real jar: this exact shape reached the
   * wire and lit the opponent up before this gate read the label).
   */
  const yieldSuggestionBar = () =>
    parseServerFrame(buttonsFrame({ label1: 'Accept', label2: 'Decline' }));

  /** Retype one of the opponent's existing battlefield cards a planeswalker — the fixture's capture has none. */
  function retypePlaneswalker(id: number): ServerFrame {
    return parseServerFrame(deltaFrame(++seq, {
      [deltaKey(DELTA_TYPE.cardState, id * 16)]: {
        _type: DELTA_TYPE.cardState,
        _id: id * 16,
        Type: { t: 'cardtype', sup: [], core: ['Planeswalker'], sub: ['Jace'], all: false, exc: [] },
      },
    }));
  }

  it('a creature given every creature type reads (All), as Forge’s own type line does', async () => {
    const { s, m } = await fullGame();
    const creature = them(m).battlefield.find((c) => c.card.typeLine.startsWith('Creature'))!;
    const sub = creature.card.typeLine.split(' — ')[1]?.split(' ') ?? [];
    const allTypes = (exc: string[]) =>
      parseServerFrame(deltaFrame(++seq, {
        [deltaKey(DELTA_TYPE.cardState, creature.id * 16)]: {
          _type: DELTA_TYPE.cardState,
          _id: creature.id * 16,
          Type: { t: 'cardtype', sup: [], core: ['Creature'], sub, all: true, exc },
        },
      }));
    await sendAndApply(s, m, [allTypes([])]);
    const all = them(m).battlefield.find((c) => c.id === creature.id)!;
    expect(all.card.typeLine).toBe([`Creature —`, ...sub, '(All)'].join(' '));
    await sendAndApply(s, m, [allTypes(['Elf'])]);
    expect(them(m).battlefield.find((c) => c.id === creature.id)!.card.typeLine).toMatch(/\(All except Elf\)$/);
  });

  it('combatCandidates: Forge’s attack candidates while InputAttack is live, and nothing at the same step’s priority', async () => {
    const { s, m } = await fullGame();
    const attacker = me(m).battlefield.find((c) => !c.tapped)!.id;
    expect(combatCandidates(m).size).toBe(0);
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), promptFrame('Declare attackers'), buttonsFrame({ label2: 'Alpha Strike' }), weaklyFrame([attacker])]);
    expect([...combatCandidates(m)]).toEqual([attacker]);
    // Attacks confirmed: the step's own priority pushes an ordinary actionable set, which is not this.
    await sendAndApply(s, m, [yieldSuggestionBar(), weaklyFrame([attacker])]);
    expect(combatCandidates(m).size).toBe(0);
  });

  it('combatCandidates: the attack window closes on the OK press itself, and is live again if the hold lapses', async () => {
    const { s, m } = await fullGame();
    const attacker = me(m).battlefield.find((c) => !c.tapped)!.id;
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), promptFrame('Declare attackers'), buttonsFrame({ label2: 'Call Back' }), weaklyFrame([attacker])]);
    expect([...combatCandidates(m)]).toEqual([attacker]);
    expect(pressButton(m, 'ok')).toBe(true);
    expect(combatCandidates(m).size).toBe(0);
    s.holdClock.advance(HOLD_MAX_MS);
    expect([...combatCandidates(m)]).toEqual([attacker]);
  });

  it('a planeswalker is offered as a card target while declaring attackers, and attackAssignment says ASSIGN', async () => {
    const { s, m } = await fullGame();
    const attacker = me(m).battlefield.find((c) => !c.tapped)!.id;
    const pw = them(m).battlefield[0]!.id;
    await sendAndApply(s, m, [retypePlaneswalker(pw)]);
    expect(them(m).battlefield.find((c) => c.id === pw)!.card.typeLine).toContain('Planeswalker');

    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), promptFrame('Declare attackers'), buttonsFrame({ label2: 'Alpha Strike' }), weaklyFrame([attacker])]);
    expect(declaringAttackers(m)).toBe(true);
    expect(boardInteraction(m).selectable.has(pw)).toBe(true);
    expect(attackAssignment(m, attacker, { kind: 'card', id: pw })).toBe('assign');
  });

  /*
   * The operator, 2026-10-13: "enemy planeswalker is showing as clickable". Production match
   * m-a58ab8a6bb79: at the attacker's own priority stop in declare attackers (OK / End Turn, Forge's
   * offer naming none of the opponent's cards) the seat clicked the opponent's planeswalker, the board
   * sent it, and Forge never answered (`act-unanswered`). A defender is InputAttack's click only.
   */
  it('the opponent’s planeswalker is not offered at the declare-attackers priority stop, nor under any bar but InputAttack’s', async () => {
    const { s, m } = await fullGame();
    const attacker = me(m).battlefield.find((c) => !c.tapped)!.id;
    const pw = them(m).battlefield[0]!.id;
    await sendAndApply(s, m, [retypePlaneswalker(pw)]);
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), promptFrame('Declare attackers'), buttonsFrame({ label2: 'Call Back' }), weaklyFrame([attacker])]);
    expect(boardInteraction(m).selectable.has(pw), 'InputAttack takes it').toBe(true);
    // Attacks confirmed: the same step's priority — Forge's own OK / End Turn bar and its ordinary offer.
    const endTurnBar = parseServerFrame(buttonsFrame({ label2: 'End Turn' }));
    await sendAndApply(s, m, [promptFrame('Priority'), endTurnBar, weaklyFrame([attacker])]);
    expect(declaringAttackers(m)).toBe(true);
    expect(boardInteraction(m).selectable.has(pw), 'the priority stop does not').toBe(false);
    expect(attackAssignment(m, attacker, { kind: 'card', id: pw })).toBe(null);
    await sendAndApply(s, m, [yieldSuggestionBar()]);
    expect(boardInteraction(m).selectable.has(pw), 'nor a yield suggestion').toBe(false);
  });

  it('the opponent is offered as a player target while declaring attackers, and attackAssignment says ASSIGN', async () => {
    const { s, m } = await fullGame();
    const attacker = me(m).battlefield.find((c) => !c.tapped)!.id;
    const opponent = them(m).id;
    // The live window itself, bar included — real Forge opens InputAttack
    // with a pressable bar (`w51-control-box.spec.ts`'s own "declaring:
    // Forge's OK is the pop-up's"), not merely a phase change.
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), promptFrame('Declare attackers'), buttonsFrame({ label2: 'Alpha Strike' }), weaklyFrame([attacker])]);
    expect(boardInteraction(m).selectablePlayers.has(opponent)).toBe(true);
    expect(attackAssignment(m, attacker, { kind: 'player', id: opponent })).toBe('assign');
  });

  it('the opponent is NOT offered as a player target merely because the phase changed and the seat’s own creatures were named — the bar itself has to be live', async () => {
    const { s, m } = await fullGame();
    const attacker = me(m).battlefield.find((c) => !c.tapped)!.id;
    const opponent = them(m).id;
    // The seat's own last bar is already disabled (e.g. its own End Turn
    // click just disabled it) when the phase moves to declare-attackers and
    // a weakly-selectable update for the seat's own creatures still arrives
    // — the shape a window the server is about to auto-pass leaves on the
    // wire. No live bar ever follows it, so the opponent must not light up.
    await sendAndApply(s, m, [buttonsFrame({ enable1: false, enable2: false })]);
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), weaklyFrame([attacker])]);
    expect(declaringAttackers(m)).toBe(true);
    expect(boardInteraction(m).selectablePlayers.has(opponent)).toBe(false);
  });

  it('a genuinely live bar that is not InputAttack’s own does not make the opponent a target either — the yield-suggestion prompt, confirmed against a real jar', async () => {
    const { s, m } = await fullGame();
    const attacker = me(m).battlefield.find((c) => !c.tapped)!.id;
    const opponent = them(m).id;
    // Forge's own End-Turn yield can open ITS OWN, unrelated question
    // (Accept/Decline the yield) while the phase already reads
    // COMBAT_DECLARE_ATTACKERS — a real, live, forwarded bar, just not this
    // one. `boardInteraction` must tell the two apart by Forge's own button
    // label, not merely "something is pressable".
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id), promptFrame('Yielding until end of turn.'), yieldSuggestionBar(), weaklyFrame([attacker])]);
    expect(declaringAttackers(m)).toBe(true);
    expect(boardInteraction(m).selectablePlayers.has(opponent)).toBe(false);
  });

  it('a defender this attacker already attacks (Forge’s own CombatView) reads ALREADY, not assign', async () => {
    const { s, m } = await fullGame();
    const attacker = me(m).battlefield.find((c) => !c.tapped)!.id;
    const opponent = them(m).id;
    await sendAndApply(s, m, [
      phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id),
      promptFrame('Declare attackers'),
      buttonsFrame({ label2: 'Call Back' }),
      weaklyFrame([attacker]),
      deltaFrame(++seq, {
        [GAME_KEY]: {
          _type: DELTA_TYPE.game,
          _id: 1,
          CombatView: { t: 'combat', atk: [[attacker]], def: [[1, opponent]], blk: [[]], pblk: [[]] },
        },
      }),
    ]);
    expect(attackAssignment(m, attacker, { kind: 'player', id: opponent })).toBe('already');
    // A DIFFERENT defender is still a fresh assignment.
    const pw = them(m).battlefield[0]!.id;
    await sendAndApply(s, m, [retypePlaneswalker(pw)]);
    expect(attackAssignment(m, attacker, { kind: 'card', id: pw })).toBe('assign');
  });

  it('is null outside declare-attackers, and null for a card that is not this seat’s own battlefield', async () => {
    const { s, m } = await fullGame();
    const attacker = me(m).battlefield[0]!.id;
    const opponent = them(m).id;
    const theirCard = them(m).battlefield[0]!.id;

    // Outside the phase at all.
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN1', me(m).id)]);
    expect(attackAssignment(m, attacker, { kind: 'player', id: opponent })).toBeNull();

    // Inside the phase, but the "attacker" is the OPPONENT's own card.
    await sendAndApply(s, m, [phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me(m).id)]);
    expect(attackAssignment(m, theirCard, { kind: 'player', id: opponent })).toBeNull();

    // And a target that is neither a legal player nor an offered planeswalker/battle.
    expect(attackAssignment(m, attacker, { kind: 'card', id: theirCard })).toBeNull();
  });
});

/*
 * X3 — the counterspell arc's CLIENT-SIDE pairing (`stackTargetIntent`/
 * `stackTargetArcs`, claimed from inside `answerAsk`) is gone (wave 64/J6):
 * its one reader, `gestures/auto-targets.ts`'s `stackTargetArrows`, had no
 * caller left once `live/placed.ts` started drawing the arc straight off the
 * bridge's own wire fact, `stackTargetSpells` (wave 49 §A,
 * `StackEntry.targetStackItemId`) — true for every seat already, caster and
 * opponent alike, with no ask to answer and no claim-and-prune. That wire
 * fact's own fold (`fold.ts`'s `FoldResult.stackTargetSpells`) is still
 * covered, by the adapter and fold suites that exercise it directly.
 */
/*
 * A permanent tapped for mana untaps on a click when its mana is unspent and the
 * tap fired nothing, in any order (the operator, six times; ledger V6, AC7, AE21).
 * Forge decides which ones: it offers each such permanent in its actionable set
 * (`AvailableActions.cardHasActionable`) and undoes that one activation on the
 * click (`InputPassPriority.onCardSelected` → `PlayerControllerHuman.tryUndo`).
 * The board keeps no record of its own: the click is a plain `selectCard`.
 */
describe('a tapped permanent is clicked to untap exactly when Forge offers it', () => {
  const me = (m: LiveMatch) => m.view!.players.find((p) => p.isViewer)!;
  const tap = (id: number, tapped: boolean) =>
    parseServerFrame(deltaFrame(++seq, { [String(id)]: { _type: DELTA_TYPE.card, _id: id, Tapped: { t: 'bool', v: tapped } } }));

  async function twoTapped() {
    const { s, m } = await fullGame();
    const lands = me(m).battlefield.filter((c) => c.card.typeLine.includes('Land')).map((c) => c.id);
    expect(lands.length, 'the fixture gives this seat two lands').toBeGreaterThanOrEqual(2);
    const [a, b] = lands as [number, number];
    await sendAndApply(s, m, [tap(a, true), tap(b, true), promptFrame('Priority'), buttonsFrame({ label2: 'Undo (2)' })]);
    return { s, m, a, b };
  }

  it('the FIRST of two tapped lands, offered by Forge, is clicked as a selectCard — no Undo button press', async () => {
    const { s, m, a, b } = await twoTapped();
    await sendAndApply(s, m, [weaklyFrame([a, b])]);
    expect(boardInteraction(m).selectable.has(a)).toBe(true);
    expect(selectCard(m, a)).toBe(true);
    await until('the click at the server', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { kind: 'act', method: 'selectCard', card: { kind: 'card', id: a } } });
  });

  /*
   * The operator, 2026-10-17: "mox opal: should be able to 'cancel' choosing a color to untap it". Forge taps
   * the source before it asks its colour and takes no cancel, so giving the question up answers it and
   * clicks the source back: Forge's undo while the mana floats.
   */
  const colourAsk = (source: number | null, callId = 'cc-1', message = 'Select Mana to Produce') =>
    parseServerFrame({
      kind: 'ask',
      callId,
      ...(source === null ? {} : { source: { card: { kind: 'card', id: source }, text: 'Add one mana of any color.' } }),
      method: 'getChoices',
      message,
      min: 1,
      max: 1,
      choices: ['W', 'U', 'B', 'R', 'G'].map((c, i) => ({ key: `c${i}`, label: c, ref: null })),
      selected: [],
      colors: ['W', 'U', 'B', 'R', 'G'],
    });

  it("a mana source's colour question at priority is given up by its first colour, then the source's undo click", async () => {
    const { s, m } = await fullGame();
    const [a] = me(m).battlefield.filter((c) => !c.tapped).map((c) => c.id) as [number];
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ label2: 'End Turn' })]);
    await sendAndApply(s, m, [tap(a, true), colourAsk(a)]);
    const ask = m.asks[0]!;
    expect(undoableManaSource(m, ask)).toBe(a);
    undoManaChoice(m, ask as Extract<typeof ask, { method: 'getChoices' }>, a);
    await until('the colour at the server', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { kind: 'reply', callId: 'cc-1', method: 'getChoices', result: ['c0'] } });
    // Forge offers the tapped source back once nothing asks: that click is its undo.
    expect(m.asks, 'the answer closes the question').toHaveLength(0);
    await sendAndApply(s, m, [weaklyFrame([a])]);
    await until('the undo click', () => s.clientFrames().length === 2);
    expect(s.clientFrames()[1]).toMatchObject({ ok: true, value: { kind: 'act', method: 'selectCard', card: { kind: 'card', id: a } } });
  });

  /*
   * af141-mox-opal.spec.ts:24, run 42782506722: the colour reply and the undo click went out in the same
   * millisecond. The tapped Mox was still drawn offered from the priority window it was tapped in (the
   * held offer), so the click named that input; Forge opened its next one 26 ms later and the server
   * refused the click as stale, leaving the Mox tapped. Mutation: drop the input check in
   * `undoManaChoice` and the click goes out on input 4.
   */
  it('the undo click waits for the input Forge opens after the colour, not the old window still drawn', async () => {
    const { s, m } = await fullGame();
    const [a] = me(m).battlefield.filter((c) => !c.tapped).map((c) => c.id) as [number];
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ label2: 'End Turn' }), weaklyFrame([a])], 4);
    expect(selectCard(m, a)).toBe(true);
    await sendAndApply(s, m, [tap(a, true), colourAsk(a)]);
    const ask = m.asks[0]!;
    undoManaChoice(m, ask as Extract<typeof ask, { method: 'getChoices' }>, a);
    await until('the colour at the server', () => s.clientFrames().length >= 2);
    // The old window drawn again, still input 4: nothing goes out on it.
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame([a])], 4);
    expect(s.clientFrames(), 'no click on the input Forge has left').toHaveLength(2);
    await sendAndApply(s, m, [promptFrame('Priority'), weaklyFrame([a])], 5);
    await until('the undo click', () => s.clientFrames().length === 3);
    expect(s.clientFrames()[2]).toMatchObject({ ok: true, value: { kind: 'act', method: 'selectCard', card: { kind: 'card', id: a } } });
    const inputs = s.received.filter((r) => r.event === MATCH_EVENTS.clientToServer).map((r) => (r.payload as { input?: number }).input);
    expect(inputs.at(-1), 'on the input Forge opened').toBe(5);
  });

  it("a mana ability's question names no source (it never uses the stack): the click that began the act does", async () => {
    const { s, m } = await fullGame();
    const [a] = me(m).battlefield.filter((c) => !c.tapped).map((c) => c.id) as [number];
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ label2: 'End Turn' }), weaklyFrame([a])]);
    expect(selectCard(m, a)).toBe(true);
    await sendAndApply(s, m, [tap(a, true), colourAsk(null, 'cc-5')]);
    expect(undoableManaSource(m, m.asks[0]!)).toBe(a);
  });

  // A snapshot drops Forge's word, which the server re-sends, and never this seat's own presses.
  // Mutation: `adoptSnapshot` dropping all of `dropOpenInput` loses the click, and the undo with it.
  it('the click that began the act still names the source of a colour question re-sent after a resync', async () => {
    const { s, m } = await fullGame();
    const [a] = me(m).battlefield.filter((c) => !c.tapped).map((c) => c.id) as [number];
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ label2: 'End Turn' }), weaklyFrame([a])]);
    expect(selectCard(m, a)).toBe(true);
    await sendAndApply(s, m, [tap(a, true), colourAsk(null, 'cc-6')]);
    s.lose(sentinel());
    s.send(sentinel());
    await until('the resync, and the question again', () => m.stats.snapshots === 2 && m.asks.length === 1);
    expect(undoableManaSource(m, m.asks[0]!)).toBe(a);
  });

  it('no undo under a payment, for another seat\'s card, or for a colour question that is not a mana ability\'s', async () => {
    const { s, m } = await fullGame();
    const [a] = me(m).battlefield.map((c) => c.id) as [number];
    const theirs = m.view!.players.find((p) => !p.isViewer)!.battlefield[0]!.id;
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ label2: 'End Turn' }), colourAsk(theirs, 'cc-2'), colourAsk(a, 'cc-3', 'Choose a color')]);
    expect(undoableManaSource(m, m.asks.find((q) => q.callId === 'cc-2')!), 'their card').toBeNull();
    expect(undoableManaSource(m, m.asks.find((q) => q.callId === 'cc-3')!), 'not the mana label').toBeNull();
    await sendAndApply(s, m, [
      parseServerFrame(buttonsFrame({ label1: 'Auto' })),
      colourAsk(a, 'cc-4'),
    ]);
    expect(undoableManaSource(m, m.asks.find((q) => q.callId === 'cc-4')!), 'under a payment').toBeNull();
  });

  it('a tapped land Forge does not offer is not clickable, whatever the bar says', async () => {
    const { s, m, a, b } = await twoTapped();
    await sendAndApply(s, m, [weaklyFrame([b])]);
    expect(boardInteraction(m).selectable.has(a)).toBe(false);
    expect(selectCard(m, a)).toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  /*
   * The operator, 2026-10-24: "clicking a land to untap it should work even when a question is on
   * the board". Forge offers the permanents a click would untap in every input
   * (`InputBase.selectCard`, `PlayerControllerHuman.pushUntappable`); a question open over the
   * board leaves exactly those clickable.
   */
  it('with a question open, the tapped land Forge offers is clicked to untap; nothing else Forge offered is', async () => {
    const { s, m, a } = await twoTapped();
    const other = me(m).battlefield.find((c) => !c.card.typeLine.includes('Land'))!.id;
    await sendAndApply(s, m, [
      weaklyFrame([a, other]),
      parseServerFrame({ kind: 'ask', callId: 'q-1', method: 'showConfirmDialog', message: 'Pay the kicker?', title: 'Kicker', yesButtonText: 'Yes', noButtonText: 'No', defaultYes: true }),
    ]);
    expect(m.asks).toHaveLength(1);
    expect(boardInteraction(m).selectable).toEqual(new Set([a]));
    expect(selectCard(m, other)).toBe(false);
    expect(selectCard(m, a)).toBe(true);
    await until('the click at the server', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { kind: 'act', method: 'selectCard', card: { kind: 'card', id: a } } });
  });

  it('a click on an offered card that a gesture swallowed is logged: the card and the branch that took the press', async () => {
    const { s, m, a } = await twoTapped();
    reportSwallowedClick(m, a, 'lift-release');
    await until('the report at the server', () => s.received.some((r) => r.event === 'forge:client'));
    expect(s.received.find((r) => r.event === 'forge:client')?.payload).toMatchObject({
      kind: 'info',
      data: { what: 'click-swallowed', card: a, by: 'lift-release', selection: false, inSelection: false, asks: 0 },
    });
    expect(ClientEventSchema.safeParse(s.received.find((r) => r.event === 'forge:client')?.payload).success, 'the match log keeps it').toBe(true);
    expect(s.clientFrames(), 'nothing sent to Forge').toEqual([]);
  });

  it('a click the board turns away is logged as a client event: the card, why, and what was open', async () => {
    const { s, m, a, b } = await twoTapped();
    await sendAndApply(s, m, [weaklyFrame([b]), optionAsk('q-2')]);
    expect(selectCard(m, a)).toBe(false);
    await until('the refusal at the server', () => s.received.some((r) => r.event === 'forge:client'));
    const payload = s.received.find((r) => r.event === 'forge:client')?.payload;
    expect(payload).toMatchObject({
      kind: 'info',
      data: { what: 'click-refused', card: a, reason: 'ask-open', asks: 1, ask: 'showOptionDialog', selection: false, offered: false, said: '-' },
    });
    // What the server keeps: a refusal that is nobody's mistake once said `null`, which the schema
    // turns away, so the refusal never reached the match log (issue #20).
    expect(ClientEventSchema.safeParse(payload).success).toBe(true);
  });

  it('while targets are chosen, the tapped land Forge offers is clickable beside the targets', async () => {
    const { s, m, a } = await twoTapped();
    const { theirs } = ids(m);
    await sendAndApply(s, m, [selectablesFrame([theirs[0]!], 1, 1), weaklyFrame([a])]);
    expect(boardInteraction(m).selectable).toEqual(new Set([theirs[0], a]));
    expect(selectCard(m, a)).toBe(true);
    await until('the click at the server', () => s.clientFrames().length === 1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { kind: 'act', method: 'selectCard', card: { kind: 'card', id: a } } });
  });
});

describe('stackTargetSpells (wave 49 §A) — the bridge’s own wire fact', () => {
  /** A brand new `StackItem` object, same shape the X3 block's own helper builds. */
  function newStackItem(id: number, activatingPlayer: number, description: string): ServerFrame {
    return parseServerFrame(deltaFrame(++seq, {}, { [deltaKey(DELTA_TYPE.stackItem, id)]: { _type: DELTA_TYPE.stackItem, _id: id, ActivatingPlayer: { t: 'int', v: activatingPlayer }, Description: { t: 'str', v: description }, }, }));
  }

  const stackOf = (ids: number[]): ServerFrame =>
    parseServerFrame(deltaFrame(++seq, {
      [GAME_KEY]: { _type: DELTA_TYPE.game, _id: 1, Stack: { t: 'list', v: ids.map((id) => ({ t: 'int', v: id })) } },
    }));

  /** The same two-item stack `applyDelta` naming the pairing as a SIBLING of `packet`. */
  function applyDeltaWithPairs(pairs: readonly (readonly [number, number])[]): ServerFrame {
    seq += 1;
    return parseServerFrame({
      kind: 'notify',
      method: 'applyDelta',
      payload: {
        packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: {}, events: [] },
        stackTargetSpells: pairs,
      },
    });
  }

  it('folds onto LiveMatch.stackTargetSpells and onto the targeting item’s own StackEntry', async () => {
    const { s, m } = await fullGame();
    const target = 9101;
    const counter = 9102;
    await sendAndApply(s, m, [
      newStackItem(target, m.view!.players.find((p) => !p.isViewer)!.id, 'Memnite'),
      newStackItem(counter, m.view!.players.find((p) => p.isViewer)!.id, 'Counterspell'),
      stackOf([counter, target]),
      applyDeltaWithPairs([[counter, target]]),
    ]);
    expect(m.stackTargetSpells.get(counter)).toBe(target);
    const item = m.view!.stack.find((i) => i.id === counter);
    expect(item?.targetStackItemId).toBe(target);
    // The targeted item itself names no target of its own.
    const targetItem = m.view!.stack.find((i) => i.id === target);
    expect(targetItem?.targetStackItemId ?? null).toBeNull();
  });

  it('is empty before any frame ever carries it', async () => {
    const { m } = await fullGame();
    expect(m.stackTargetSpells.size).toBe(0);
  });

  it('a later applyDelta that carries no stackTargetSpells at all leaves the snapshot as it was', async () => {
    const { s, m } = await fullGame();
    const target = 9103;
    const counter = 9104;
    await sendAndApply(s, m, [
      newStackItem(target, m.view!.players.find((p) => !p.isViewer)!.id, 'Memnite'),
      newStackItem(counter, m.view!.players.find((p) => p.isViewer)!.id, 'Counterspell'),
      stackOf([counter, target]),
      applyDeltaWithPairs([[counter, target]]),
    ]);
    expect(m.stackTargetSpells.get(counter)).toBe(target);
    // An ordinary delta that touches something unrelated, and carries no
    // `stackTargetSpells` field at all — never produced by a real bridge
    // (every live frame carries it), but this proves the fold does not wipe
    // what it already knew just because one packet did not restate it.
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN2', m.view!.players.find((p) => p.isViewer)!.id)]);
    expect(m.stackTargetSpells.get(counter)).toBe(target);
  });
});

describe('cantBlock — the bridge’s own wire fact', () => {
  function applyDeltaWith(payload: Record<string, unknown>): ServerFrame {
    seq += 1;
    return parseServerFrame({
      kind: 'notify',
      method: 'applyDelta',
      payload: { packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: {}, events: [] }, ...payload },
    });
  }

  it('folds onto LiveMatch.cantBlock and onto the creature’s own BoardCard, and a delta without it keeps it', async () => {
    const { s, m } = await fullGame();
    expect(m.cantBlock.size, 'empty before any frame carries it').toBe(0);
    const id = m.view!.players.find((p) => p.isViewer)!.battlefield[0]!.id;
    await sendAndApply(s, m, [applyDeltaWith({ cantBlock: [id] })]);
    expect([...m.cantBlock]).toEqual([id]);
    expect(m.view!.players.flatMap((p) => p.battlefield).filter((c) => c.cantBlock === true).map((c) => c.id)).toEqual([id]);
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN2', m.view!.players.find((p) => p.isViewer)!.id)]);
    expect([...m.cantBlock]).toEqual([id]);
    await sendAndApply(s, m, [applyDeltaWith({ cantBlock: [] })]);
    expect(m.view!.players.flatMap((p) => p.battlefield).some((c) => c.cantBlock === true)).toBe(false);
  });
});

describe('printedTypes — the bridge’s own wire fact', () => {
  function applyDeltaWith(payload: Record<string, unknown>): ServerFrame {
    seq += 1;
    return parseServerFrame({
      kind: 'notify',
      method: 'applyDelta',
      payload: { packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: {}, events: [] }, ...payload },
    });
  }

  it('folds onto the permanent’s own changedFrom, and a delta without it keeps it', async () => {
    const { s, m } = await fullGame();
    const changed = () => m.view!.players.flatMap((p) => p.battlefield).filter((c) => c.changedFrom != null);
    expect(changed(), 'nothing is changed before a frame says so').toEqual([]);
    const permanent = m.view!.players.find((p) => p.isViewer)!.battlefield[0]!;
    const printed = { t: 'cardtype', sup: ['Legendary'], core: ['Tribal'], sub: [], all: false, exc: [] };
    await sendAndApply(s, m, [applyDeltaWith({ printedTypes: [[permanent.id, printed, permanent.token]] })]);
    expect(changed().map((c) => [c.id, c.changedFrom])).toEqual([[permanent.id, { name: permanent.card.name, printed: 'Legendary Tribal', current: permanent.card.typeLine }]]);
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN2', m.view!.players.find((p) => p.isViewer)!.id)]);
    expect(changed().map((c) => c.id)).toEqual([permanent.id]);
    await sendAndApply(s, m, [applyDeltaWith({ printedTypes: [] })]);
    expect(changed()).toEqual([]);
  });
});

describe('lifePaying — life committed to an open payment', () => {
  function applyDeltaWith(payload: Record<string, unknown>, objectDeltas: Record<string, unknown> = {}): ServerFrame {
    seq += 1;
    return parseServerFrame({
      kind: 'notify',
      method: 'applyDelta',
      payload: { packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas, events: [] }, ...payload },
    });
  }
  const lifeDelta = (pid: number, life: number) => ({ [deltaKey(DELTA_TYPE.player, pid)]: { _type: DELTA_TYPE.player, _id: pid, Life: { t: 'int', v: life } } });
  const lives = (m: LiveMatch) => Object.fromEntries(m.view!.players.map((p) => [p.isViewer ? 'me' : 'them', p.life]));

  it('each press comes off the payer’s life on the board, and the payment’s end draws Forge’s own total without a step back', async () => {
    const { s, m } = await fullGame();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const start = lives(m);
    await sendAndApply(s, m, [applyDeltaWith({ lifePaying: [[me.id, 2]] })]);
    expect(lives(m)).toEqual({ ...start, me: me.life - 2 });
    await sendAndApply(s, m, [applyDeltaWith({ lifePaying: [[me.id, 4]] })]);
    expect(lives(m)).toEqual({ ...start, me: me.life - 4 });
    // A delta that does not restate it keeps it.
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN2', me.id)]);
    expect(lives(m)).toEqual({ ...start, me: me.life - 4 });
    // Forge takes the life: the frame with the new total no longer holds the payment.
    await sendAndApply(s, m, [applyDeltaWith({ lifePaying: [] }, lifeDelta(me.id, me.life - 4))]);
    expect(lives(m)).toEqual({ ...start, me: me.life - 4 });
  });

  it('a cancelled payment gives the life back: Forge never took it', async () => {
    const { s, m } = await fullGame();
    const me = m.view!.players.find((p) => p.isViewer)!;
    await sendAndApply(s, m, [applyDeltaWith({ lifePaying: [[me.id, 2]] })]);
    expect(m.view!.players.find((p) => p.isViewer)!.life).toBe(me.life - 2);
    await sendAndApply(s, m, [applyDeltaWith({ lifePaying: [] })]);
    expect(m.view!.players.find((p) => p.isViewer)!.life).toBe(me.life);
  });

  it('the opponent’s payment shows on the opponent’s total', async () => {
    const { s, m } = await fullGame();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    await sendAndApply(s, m, [applyDeltaWith({ lifePaying: [[them.id, 2]] })]);
    expect(lives(m)).toEqual({ me: m.view!.players.find((p) => p.isViewer)!.life, them: them.life - 2 });
  });
});

describe('deaths — the bridge’s causes', () => {
  function applyDeltaWith(payload: Record<string, unknown>): ServerFrame {
    seq += 1;
    return parseServerFrame({
      kind: 'notify',
      method: 'applyDelta',
      payload: { packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: {}, events: [] }, ...payload },
    });
  }

  it('each death’s cause lands on BoardView.deathCauses by card id, the newest kept', async () => {
    const { s, m } = await fullGame();
    expect(m.view!.deathCauses).toBeUndefined();
    await sendAndApply(s, m, [applyDeltaWith({ deaths: [[901, 'LETHAL_DAMAGE'], [902, 'DESTROYED']] }), applyDeltaWith({ deaths: [[901, 'SACRIFICED']] })]);
    expect([...m.view!.deathCauses!]).toEqual([
      [902, 'DESTROYED'],
      [901, 'SACRIFICED'],
    ]);
  });
});

describe('counteredStackItems — AE27, the bridge’s own word a departure was not a clean resolve', () => {
  function applyDeltaWith(payload: Record<string, unknown>): ServerFrame {
    seq += 1;
    return parseServerFrame({
      kind: 'notify',
      method: 'applyDelta',
      payload: { packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: {}, events: [] }, ...payload },
    });
  }

  it('each id lands on BoardView.counteredStackItems, same pattern as deathCauses, and a later frame adds rather than replaces', async () => {
    const { s, m } = await fullGame();
    expect(m.view!.counteredStackItems).toBeUndefined();
    await sendAndApply(s, m, [applyDeltaWith({ counteredStackItems: [701, 702] }), applyDeltaWith({ counteredStackItems: [703] })]);
    expect(new Set(m.view!.counteredStackItems)).toEqual(new Set([701, 702, 703]));
  });

  it('a snapshot after a fight (a reconnect, a resync) brings none back as new, same as deaths: it is read once, never re-drawn', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [applyDeltaWith({ counteredStackItems: [701] })]);
    expect(m.view!.counteredStackItems?.has(701)).toBe(true);
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN2', m.view!.players.find((p) => p.isViewer)!.id)]);
    expect(m.view!.counteredStackItems?.has(701), 'still known, not dropped by an unrelated frame').toBe(true);
  });
});

describe('damage — the bridge’s own hits', () => {
  function applyDeltaWith(payload: Record<string, unknown>): ServerFrame {
    seq += 1;
    return parseServerFrame({
      kind: 'notify',
      method: 'applyDelta',
      payload: { packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: {}, events: [] }, ...payload },
    });
  }

  it('each hit is numbered as it comes onto LiveMatch.hits and BoardView.hits, a source of -1 is none, and a delta without any keeps them', async () => {
    const { s, m } = await fullGame();
    expect(m.view!.hits, 'no hits before any frame carries one').toBeUndefined();
    const id = m.view!.players.find((p) => p.isViewer)!.battlefield[0]!.id;
    await sendAndApply(s, m, [applyDeltaWith({ damage: [[id, 131, 3]] }), applyDeltaWith({ damage: [[id, -1, 1]] })]);
    expect(m.view!.hits).toEqual([
      { seq: 1, cardId: id, sourceId: 131, amount: 3 },
      { seq: 2, cardId: id, sourceId: null, amount: 1 },
    ]);
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN2', m.view!.players.find((p) => p.isViewer)!.id)]);
    expect(m.view!.hits?.map((h) => h.seq), 'an event list: kept, and never drawn twice (numbers reads above the last seq)').toEqual([1, 2]);
  });

  it('a whole view Forge sends mid-game brings the hits it shows: the life it drops comes with who dealt it, and the ram', async () => {
    const { s, m } = await fullGame();
    const before = m.view!;
    const viewer = before.players.find((p) => p.isViewer)!;
    const attacker = before.players.find((p) => !p.isViewer)!.battlefield[0]!.id;
    const key = deltaKey(DELTA_TYPE.player, viewer.id);
    const gameView = { ...Object.fromEntries(m.state), [key]: { ...m.state.get(key)!, Life: { t: 'int', v: viewer.life - 3 } } };
    seq += 1;
    await sendAndApply(s, m, [parseServerFrame({ kind: 'notify', method: 'setGameView', payload: { gameView, sequenceNumber: seq, faceDamage: [[viewer.id, attacker, 3, true]] } })]);
    const diff = diffViews(before, m.view!);
    expect(diff.life.map((c) => c.to - c.from), 'the whole view drops the life').toEqual([-3]);
    expect(diff.faceHits.map((h) => [h.playerId, h.sourceId, h.amount]), 'and says who dealt it, in the same view').toEqual([[viewer.id, attacker, 3]]);
    expect(planRams(diff.hits, diff.faceHits, () => true).rams.map((r) => r.sourceId), 'so the attacker rams').toEqual([attacker]);
  });

  it('a snapshot after a fight (a reconnect, a resync) brings none of its hits back as new: the board does not ram again', async () => {
    const { s, m } = await fullGame();
    const viewer = m.view!.players.find((p) => p.isViewer)!;
    const id = viewer.battlefield[0]!.id;
    await sendAndApply(s, m, [applyDeltaWith({ damage: [[id, 131, 3]], faceDamage: [[viewer.id, 131, 2, true]] })]);
    const before = m.view!;
    expect(diffViews(null, before).hits, 'the first view a board sees draws nothing').toEqual([]);

    s.lose(applyDeltaWith({}));
    s.send(applyDeltaWith({}));
    await until('the resync snapshot', () => m.stats.snapshots === 2);
    const after = m.view!;
    const replayed = diffViews(before, after);
    expect(replayed.hits, 'the snapshot’s history holds the fight, which already happened').toEqual([]);
    expect(replayed.faceHits).toEqual([]);
    expect(planRams(replayed.hits, replayed.faceHits, () => true).rams, "no creature rams").toEqual([]);

    await sendAndApply(s, m, [applyDeltaWith({ damage: [[id, -1, 1]] })]);
    expect(diffViews(after, m.view!).hits.map((h) => h.amount), 'a hit after the snapshot is drawn').toEqual([1]);
  });
});

describe('conditionMet — the bridge’s own wire fact', () => {
  function applyDeltaWith(payload: Record<string, unknown>): ServerFrame {
    seq += 1;
    return parseServerFrame({
      kind: 'notify',
      method: 'applyDelta',
      payload: { packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: {}, events: [] }, ...payload },
    });
  }

  it('folds onto LiveMatch.conditionMet and onto the card’s own BoardCard, and a delta without it keeps it', async () => {
    const { s, m } = await fullGame();
    expect(m.conditionMet.size, 'empty before any frame carries it').toBe(0);
    const viewer = m.view!.players.find((p) => p.isViewer)!;
    const field = viewer.battlefield[0]!.id;
    const held = viewer.hand![0]!.id;
    await sendAndApply(s, m, [applyDeltaWith({ conditionMet: [field, held] })]);
    expect([...m.conditionMet]).toEqual([field, held]);
    const lit = () => m.view!.players.flatMap((p) => [...p.battlefield, ...(p.hand ?? [])]).filter((c) => c.conditionMet === true).map((c) => c.id);
    expect(lit()).toEqual([field, held]);
    await sendAndApply(s, m, [phaseDelta(++seq, 'MAIN2', viewer.id)]);
    expect([...m.conditionMet]).toEqual([field, held]);
    await sendAndApply(s, m, [applyDeltaWith({ conditionMet: [] })]);
    expect(lit()).toEqual([]);
  });
});

describe('full control, restored after a refresh', () => {
  /*
   * `cursor` is seq 1 with no frames in it, which the contract allows and the
   * last case needs: `frames` is the STATE history and the cursor is the latest
   * of any kind, so a seat whose only frame so far was a prompt looks exactly
   * like this. It makes the seq-9 frame below a gap, and the gap is what makes
   * the resync happen.
   */
  const SNAPSHOT = { matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [] as unknown[] };

  interface Stub {
    m: LiveMatch;
    /** Deliver a payload on `forge:full-control`, as the server does. */
    tell(payload: unknown): void;
    emitted: { event: string; payload: unknown }[];
    /** Answer the join (or a resync) with a snapshot. */
    ack(): void;
  }

  /** A fresh page: a new handle, the toggle off, nothing remembered. */
  function fresh(): Stub {
    const handlers = new Map<string, (payload: unknown) => void>();
    const emitted: { event: string; payload: unknown }[] = [];
    const acks: ((err: Error | null, response: unknown) => void)[] = [];
    const transport: MatchTransport = {
      on: (event, handler) => {
        handlers.set(event, handler);
      },
      emit: (event, payload) => emitted.push({ event, payload }),
      request: (_event, _payload, onAck) => acks.push(onAck),
      disconnect: () => {},
    };
    const m = startMatch({ matchId: 'm', transport });
    return {
      m,
      emitted,
      tell: (payload) => {
        const handler = handlers.get(MATCH_EVENTS.fullControl);
        if (handler === undefined) throw new Error('the handle does not listen on forge:full-control at all');
        handler(payload);
      },
      ack: () => acks.shift()!(null, SNAPSHOT),
    };
  }

  it('a page that joins into a seat the server holds in full control draws it ON', () => {
    const { m, tell, emitted, ack } = fresh();
    ack();
    // A fresh handle knows nothing: off is what it must draw until told.
    expect(m.fullControl).toBe(false);
    const before = m.revision;

    tell({ matchId: 'm', on: true });

    expect(m.fullControl).toBe(true);
    // It redrew: `LiveBoard` reads the flag through `subscribe`.
    expect(m.revision).toBeGreaterThan(before);
    // Nothing was sent back. The server is telling us; answering would loop.
    expect(emitted).toEqual([]);
    // And the toggle now agrees with the seat: the click that would turn it ON
    // is the documented no-op, and the one that turns it OFF is what crosses.
    expect(setFullControl(m, true)).toBe(false);
    expect(setFullControl(m, false)).toBe(true);
    expect(emitted).toEqual([{ event: MATCH_EVENTS.fullControl, payload: { matchId: 'm', on: false } }]);
  });

  it('the server has the last word: it turns the flag OFF as well as on', () => {
    const { m, tell, ack } = fresh();
    ack();
    tell({ matchId: 'm', on: true });
    expect(m.fullControl).toBe(true);
    tell({ matchId: 'm', on: false });
    expect(m.fullControl).toBe(false);
  });

  it('a payload for another match, or one the schema refuses, changes nothing and is counted', () => {
    const { m, tell, ack } = fresh();
    ack();
    for (const bad of [
      { matchId: 'someone-elses-match', on: true },
      { matchId: 'm', on: 'yes' },
      { matchId: 'm' },
      { matchId: 'm', on: true, seat: 0 },
      null,
    ]) {
      tell(bad);
      expect(m.fullControl, `${JSON.stringify(bad)} must not open the hatch`).toBe(false);
    }
    expect(m.stats.invalid).toBe(5);
    expect(m.lastInvalid).not.toBeNull();
  });

  it('a snapshot does not clear it: the echo lands after the ack, and a resync must not undo it', () => {
    const { m, tell, ack } = fresh();
    ack();
    tell({ matchId: 'm', on: true });
    // A resync adopts a fresh snapshot. It clears asks, selections and the log
    // — it must NOT clear a preference the server has not withdrawn.
    ingest(m, { matchId: 'm', cursor: { epoch: 'e', seq: 9 }, frame: FRAMES[0] });
    expect(m.stats.resyncsRequested).toBe(1);
    ack();
    expect(m.stats.snapshots).toBe(2);
    expect(m.fullControl).toBe(true);
  });
});

describe('the seat identities — item 4, wave 29 §A.6-8', () => {
  /*
   * Real players, off a real replay server (`fullGame`), because the join key
   * this joins by (`playerId`) has to be a real Forge player id — the whole
   * point of the claim is that it is THE SAME id `BoardPlayer.id` already is,
   * not a stand-in.
   */

  it('before forge:seats has ever arrived, the seat table is "not yet", not "arrived empty" — and nobody carries the key', async () => {
    const { m } = await fullGame();
    expect(m.avatarByPlayerId).toBeNull();
    for (const p of m.view!.players) expect(p).not.toHaveProperty('avatarId');
  });

  it('joins the avatar onto the viewer’s own BoardPlayer by playerId, and leaves the other seat’s key off entirely', async () => {
    const { s, m } = await fullGame();
    const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
    const theirId = m.view!.players.find((p) => !p.isViewer)!.id;
    const before = m.revision;
    s.sendSeats([
      { seat: 0, claimed: true, playerId: viewerId, avatarId: 'wanderer' },
      { seat: 1, claimed: true, playerId: theirId },
    ]);
    await until('forge:seats to be adopted', () => m.avatarByPlayerId !== null);
    expect(m.revision, 'it redrew — PlayerFace reads this through subscribe').toBeGreaterThan(before);
    expect(m.view!.players.find((p) => p.isViewer)).toHaveProperty('avatarId', 'wanderer');
    expect(m.view!.players.find((p) => !p.isViewer)).not.toHaveProperty('avatarId');
  });

  it('a seat table that HAS arrived with nobody wearing a face is a real, empty Map — not null', async () => {
    const { s, m } = await fullGame();
    const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
    s.sendSeats([{ seat: 0, claimed: true, playerId: viewerId }]);
    await until('forge:seats to be adopted', () => m.avatarByPlayerId !== null);
    expect(m.avatarByPlayerId).not.toBeNull();
    expect(m.avatarByPlayerId!.size).toBe(0);
  });

  it('null, "", whitespace and an absent key all collapse to no avatar — the client tolerates every shape the wire could carry', async () => {
    const { s, m } = await fullGame();
    const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
    for (const avatarId of [null, '', '   ', undefined]) {
      const before = m.revision;
      s.sendSeats([{ seat: 0, claimed: true, playerId: viewerId, ...(avatarId === undefined ? {} : { avatarId }) }]);
      await until(`forge:seats(${JSON.stringify(avatarId)}) to be adopted`, () => m.revision > before);
      expect(m.view!.players.find((p) => p.isViewer), JSON.stringify(avatarId)).not.toHaveProperty('avatarId');
    }
  });

  it('a malformed forge:seats payload is recorded and invalid, and the seat table stays "not yet arrived"', async () => {
    const { s, m } = await fullGame();
    s.sendSeats('not an array of seats');
    await until('the payload to be refused', () => m.lastInvalid !== null);
    expect(m.avatarByPlayerId).toBeNull();
  });

  it('a seat nobody holds and naming no player id (Forge’s AI) gives its face to the other player, never to the viewer', async () => {
    const { s, m } = await fullGame();
    s.sendSeats([{ seat: 1, claimed: false, playerId: null, avatarId: 'rogue' }]);
    await until('forge:seats to be adopted', () => m.avatarByPlayerId !== null);
    expect(m.avatarByPlayerId!.size).toBe(0);
    expect(m.view!.players.find((p) => p.isViewer)).not.toHaveProperty('avatarId');
    expect(m.view!.players.find((p) => !p.isViewer)).toHaveProperty('avatarId', 'rogue');
  });

  it('a claimed seat that has not named its player yet lends nobody its face', async () => {
    const { s, m } = await fullGame();
    s.sendSeats([{ seat: 1, claimed: true, playerId: null, avatarId: 'rogue' }]);
    await until('forge:seats to be adopted', () => m.avatarByPlayerId !== null);
    for (const p of m.view!.players) expect(p).not.toHaveProperty('avatarId');
  });
});

/**
 * `forge:seats`' `waitingOn`, keyed by SEAT rather than
 * player id because an ask can precede `openView`.
 */
describe('waitingOn', () => {
  it('is null before forge:seats has ever arrived', async () => {
    const { m } = await fullGame();
    expect(m.waitingOn).toBeNull();
  });

  it('carries a seat that has one, and leaves the key off the entry for a seat that does not', async () => {
    const { s, m } = await fullGame();
    s.sendSeats([
      { seat: 0, claimed: true, playerId: 0, waitingOn: { method: 'getChoices', hostCard: 'Thirst for Knowledge' } },
      { seat: 1, claimed: true, playerId: 1 },
    ]);
    await until('forge:seats to be adopted', () => m.waitingOn !== null);
    expect(m.waitingOn!.get(0)).toEqual({ method: 'getChoices', hostCard: 'Thirst for Knowledge' });
    expect(m.waitingOn!.has(1)).toBe(false);
  });

  it('a later forge:seats with nobody waiting replaces the map rather than leaving a stale entry', async () => {
    const { s, m } = await fullGame();
    s.sendSeats([{ seat: 0, claimed: true, playerId: 0, waitingOn: { method: 'confirm', hostCard: null } }]);
    await until('forge:seats to be adopted', () => (m.waitingOn?.size ?? 0) > 0);
    s.sendSeats([{ seat: 0, claimed: true, playerId: 0 }]);
    await until('the clear to be adopted', () => (m.waitingOn?.size ?? -1) === 0);
  });
});

describe('holds: the other seat halts the chain, told at once', () => {
  it('counts each hold the other seat begins, never this seat’s own, and clears with the roster', async () => {
    const { s, m } = await fullGame();
    const other = m.seat === 0 ? 1 : 0;
    const seats = (holding: number | null) =>
      [0, 1].map((seat) => ({ seat, claimed: true, playerId: seat, ...(seat === holding ? { holds: true as const } : {}) }));
    s.sendSeats(seats(other));
    await until('the hold adopted', () => m.othersHold);
    expect(m.othersHalted).toBe(1);
    s.sendSeats(seats(other));
    s.sendSeats(seats(null));
    await until('the pass adopted', () => !m.othersHold);
    expect(m.othersHalted, 'the same hold re-told is one hold').toBe(1);
    s.sendSeats(seats(m.seat));
    s.sendSeats(seats(other));
    await until('the next hold adopted', () => m.othersHold);
    expect(m.othersHalted, 'this seat’s own hold is not the other’s').toBe(2);
  });

  // The server re-tells the roster after every snapshot (`socket.ts`), so a snapshot keeps it.
  // Mutation: `adoptSnapshot` dropping all of `dropOpenInput` counts the re-told hold as a second one.
  it('a hold re-told after a resync is the same hold', async () => {
    const { s, m } = await fullGame();
    const other = m.seat === 0 ? 1 : 0;
    const seats = [0, 1].map((seat) => ({ seat, claimed: true, playerId: seat, ...(seat === other ? { holds: true as const } : {}) }));
    s.sendSeats(seats);
    await until('the hold adopted', () => m.othersHold);
    s.lose(sentinel());
    s.send(sentinel());
    await until('the resync', () => m.stats.snapshots === 2);
    s.sendSeats(seats);
    await sendAndApply(s, m, [sentinel()]);
    expect(m.othersHold).toBe(true);
    expect(m.othersHalted).toBe(1);
  });
});

/*
 * Wave 31 §S: `forge:role`, `forge:seats`' `name`, and `over`.
 */
describe('role, names and the end of the game', () => {
  it('a joining page is told player, and holds spectator = false', async () => {
    const { m } = await fullGame();
    await until('forge:role to land', () => m.role === 'player');
    expect(playsSeat(m)).toBe(true);
  });

  it('forge:role elsewhere: a newer window took the seat, so this page can act on nothing and says so', async () => {
    const { s, m } = await fullGame();
    const before = m.revision;
    s.sendRole('elsewhere');
    await until('the role', () => m.role === 'elsewhere');
    expect(playsSeat(m), 'every gate that keeps hands off the table holds').toBe(false);
    expect(m.revision, 'subscribers are told').toBeGreaterThan(before);
  });

  /** The other player's turn begins: `GameView.PlayerTurn` moves to `to`. */
  async function passTurn(s: ReplayServer, m: LiveMatch, to: number, seq: number): Promise<void> {
    const game = [...m.state.values()].find((o) => o._type === DELTA_TYPE.game)!;
    await sendAndApply(s, m, [
      parseServerFrame(deltaFrame(seq, { [deltaKey(DELTA_TYPE.game, game._id)]: { _type: DELTA_TYPE.game, _id: game._id, PlayerTurn: { t: 'int', v: to } } })),
    ]);
  }

  it('forge:role watcher: a spectator with no seat, holding no hand, drawn from the seat it joined on — and the table does NOT turn with the turn (2026-11-01)', async () => {
    const { s, m } = await fullGame();
    const bottom = viewerOf(m.view)!.id;
    expect(viewerOf(m.view)!.hand, 'a seat sees its own hand').not.toBeNull();
    s.sendRole('watcher');
    await until('the role', () => m.role === 'watcher');
    expect(playsSeat(m), 'every gate that keeps hands off the table holds').toBe(false);
    expect(m.view!.players.every((p) => p.hand === null), 'a watcher holds no hand: both are drawn as someone else’s').toBe(true);
    expect(viewerOf(m.view)!.id, 'the seat the snapshot names (seat 0) is at the bottom').toBe(m.playerId);
    const other = opponentOf(m.view)!.id;
    await passTurn(s, m, other, 28);
    expect(m.view!.activePlayerId, 'the turn passed').toBe(other);
    expect(viewerOf(m.view)!.id, 'the operator, 2026-11-01: no auto-swap for a spectator').toBe(m.playerId);
    expect(viewerPlayerIdOf(m)).toBe(m.playerId);
    await passTurn(s, m, m.playerId!, 29);
    expect(viewerOf(m.view)!.id).toBe(m.playerId);
    s.sendRole('player');
    await until('the promotion', () => m.role === 'player');
    expect(playsSeat(m)).toBe(true);
    expect(viewerOf(m.view)!.id, 'a seat is always drawn as its own player').toBe(bottom);
    expect(viewerOf(m.view)!.hand).not.toBeNull();
  });

  it('flipPerspective: a watcher turns the table, either way, at any time; nothing is sent; a seat cannot (2026-11-01)', async () => {
    const { s, m } = await fullGame();
    expect(flipPerspective(m), 'a seat’s own window cannot turn the table').toBe(false);
    expect(viewerOf(m.view)!.id).toBe(m.playerId);
    s.sendRole('watcher');
    await until('the role', () => m.role === 'watcher');
    const first = viewerOf(m.view)!.id;
    const other = opponentOf(m.view)!.id;
    const before = m.revision;
    const replies = m.stats.replies;
    expect(flipPerspective(m)).toBe(true);
    expect(viewerOf(m.view)!.id, 'the other player is drawn at the bottom').toBe(other);
    expect(viewerPlayerIdOf(m)).toBe(other);
    expect(m.view!.players.every((p) => p.hand === null), 'still nobody’s own hand').toBe(true);
    expect(m.revision, 'subscribers are told').toBeGreaterThan(before);
    expect(m.stats.replies, 'nothing is sent').toBe(replies);
    // The turn passes to the side now at the bottom and back: the table stays where the watcher put it.
    await passTurn(s, m, first, 30);
    expect(viewerOf(m.view)!.id).toBe(other);
    expect(flipPerspective(m)).toBe(true);
    expect(viewerOf(m.view)!.id, 'and back').toBe(first);
    // A promotion puts the seat's own player at the bottom, whatever the watcher chose.
    expect(flipPerspective(m)).toBe(true);
    s.sendRole('player');
    await until('the promotion', () => m.role === 'player');
    expect(viewerOf(m.view)!.id).toBe(m.playerId);
  });

  it('the watcher’s side is remembered per match: a reload of the same match opens on it, another match does not (2026-11-01)', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    try {
      const { s, m } = await fullGame();
      s.sendRole('watcher');
      await until('the role', () => m.role === 'watcher');
      const other = opponentOf(m.view)!.id;
      flipPerspective(m);
      expect(viewerOf(m.view)!.id).toBe(other);
      closeMatch(m);
      // The same match, again (a reload).
      const again = await connect(s);
      await sendAndApply(s, again, FRAMES);
      s.sendRole('watcher');
      await until('the role', () => again.role === 'watcher');
      expect(viewerOf(again.view)!.id, 'opens on the side it was left on').toBe(other);
      // Another match id: the default, seat 0's player.
      expect(replayMatch(s.matchId, 0).match.perspective, 'a replay of the same match too').toBe(other);
      expect(replayMatch(`${s.matchId}-other`, 0).match.perspective).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the front page’s card follows the turn (followTurn), and its table cannot be turned by hand (2026-11-01)', async () => {
    const s = (server = await startReplayServer());
    const m = startMatch({ matchId: s.matchId, followTurn: true, transport: socketIoMatchTransport({ url: s.url, path: '/socket.io/', transports: ['websocket'] }) });
    match = m;
    await until('the join snapshot', () => m.stats.snapshots === 1);
    await sendAndApply(s, m, FRAMES);
    s.sendRole('watcher');
    await until('the role', () => m.role === 'watcher');
    const active = m.view!.activePlayerId!;
    expect(viewerOf(m.view)!.id, 'whoever’s turn it is is drawn at the bottom').toBe(active);
    const other = opponentOf(m.view)!.id;
    await passTurn(s, m, other, 28);
    expect(viewerOf(m.view)!.id, 'the turn passed: the table turned with it').toBe(other);
    expect(viewerPlayerIdOf(m)).toBe(other);
    expect(flipPerspective(m), 'nothing to switch on a card that follows the turn').toBe(false);
  });

  it('a malformed or foreign forge:role changes nothing and is recorded', async () => {
    const { s, m } = await fullGame();
    s.sendRole('admin');
    await until('the refusal', () => m.lastInvalid !== null);
    expect(m.role).toBe('player');
  });

  it('carries the seat name onto nameByPlayerId, only for a seat that has one', async () => {
    const { s, m } = await fullGame();
    const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
    const theirId = m.view!.players.find((p) => !p.isViewer)!.id;
    expect(m.nameByPlayerId).toBeNull();
    s.sendSeats([
      { seat: 0, claimed: true, playerId: viewerId, name: 'Hadoku' },
      { seat: 1, claimed: true, playerId: theirId },
    ]);
    await until('forge:seats to be adopted', () => m.nameByPlayerId !== null);
    expect([...m.nameByPlayerId!]).toEqual([[viewerId, 'Hadoku']]);
  });

  it('draws the server’s seat name on the BoardPlayer, and leaves an unnamed seat with what Forge calls it', async () => {
    const { s, m } = await fullGame();
    const viewer = m.view!.players.find((p) => p.isViewer)!;
    const other = m.view!.players.find((p) => !p.isViewer)!;
    const forgeName = other.name;
    s.sendSeats([
      { seat: 0, claimed: true, playerId: viewer.id, name: 'Hadoku' },
      { seat: 1, claimed: true, playerId: other.id },
    ]);
    await until('forge:seats to be adopted', () => m.nameByPlayerId !== null);
    expect(m.view!.players.find((p) => p.isViewer)!.name).toBe('Hadoku');
    expect(m.view!.players.find((p) => !p.isViewer)!.name).toBe(forgeName);
  });

  it('over is false in a live game and true once the server’s ending notice has arrived', async () => {
    const { s, m } = await fullGame();
    expect(m.over).toBe(false);
    await sendAndApply(s, m, [
      parseServerFrame({ kind: 'notify', method: 'showErrorDialog', title: 'Game over', message: 'Forge stopped.', matchEnded: true }),
    ]);
    expect(m.over).toBe(true);
    expect(m.ended, 'the server’s own words, for the screen').toEqual({ title: 'Game over', message: 'Forge stopped.' });
    expect(m.finished, 'no game result came with it').toBe(false);
  });

  it('the game’s end closes whatever Forge asked before it: a concede that met the coin toss leaves no Play/Draw under the result (#19)', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [buttonsFrame({ enable1: true, enable2: false }), promptFrame('Do you want to play or draw?')]);
    expect(m.buttons).not.toBeNull();
    await sendAndApply(s, m, [parseServerFrame({ kind: 'notify', method: 'finishGame', losers: [1] })]);
    expect(m.over).toBe(true);
    expect(m.buttons).toBeNull();
    expect(m.prompt).toBeNull();
    expect(m.asks).toEqual([]);
  });

  it('an unrelated error dialog does not end the game, whatever its title', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [
      parseServerFrame({ kind: 'notify', method: 'showErrorDialog', title: 'Oops', message: 'x' }),
      parseServerFrame({ kind: 'notify', method: 'showErrorDialog', title: 'Match ended', message: 'x' }),
    ]);
    expect(m.over).toBe(false);
  });
});

describe('a display-only reveal is a notice, never a question', () => {
  /** A reveal of `ids` — the fixture's 121 is in no zone, so the board draws it nowhere. */
  function reveal(callId: string, ids: readonly (number | null)[] = [121]): ServerFrame {
    return parseServerFrame({
      kind: 'ask',
      callId,
      method: 'getChoices',
      message: 'Looking at cards',
      min: -1,
      max: -1,
      choices: ids.map((id, i) => (id === null ? { key: `c${i}`, label: 'Heads', ref: null } : { key: `c${i}`, label: `Card (${id})`, ref: { kind: 'card', id } })),
      selected: [],
    });
  }

  /** Stamp `frame` on the replay server's stream, deliver it marked `displayOnly` (and `forceNotice` when asked), and wait until it is applied. */
  async function showReveal(s: ReplayServer, m: LiveMatch, frame: ServerFrame, forceNotice = false): Promise<void> {
    const target = m.stats.applied + 1;
    const cursor = s.lose(frame);
    s.sendRaw({ ...s.sent(cursor.seq), displayOnly: true, ...(forceNotice ? { forceNotice: true } : {}) });
    await until('the reveal applied', () => m.stats.applied >= target);
  }

  it('is held as the reveal, opens no ask, and sends nothing back', async () => {
    const { s, m } = await fullGame();
    await showReveal(s, m, reveal('r1'));
    expect(m.reveal?.callId).toBe('r1');
    expect(m.asks).toEqual([]);
    expect(currentAsk(m)).toBeNull();
    expect((await s.framesFrom(m)).filter((f) => f.ok && f.value.kind !== 'act')).toEqual([]);
  });

  async function sendMarked(s: ReplayServer, m: LiveMatch, frame: ServerFrame, marks: Record<string, unknown>): Promise<void> {
    const target = m.stats.applied + 1;
    const cursor = s.lose(frame);
    s.sendRaw({ ...s.sent(cursor.seq), ...marks });
    await until('the marked frame applied', () => m.stats.applied >= target);
  }

  it("closes when the server says it is over, on the frame of the seat's next question", async () => {
    const { s, m } = await fullGame();
    await showReveal(s, m, reveal('r2'));
    await sendMarked(s, m, optionAsk('o2'), { revealOver: 'r2' });
    expect(m.reveal).toBeNull();
    expect(currentAsk(m)?.callId).toBe('o2');
  });

  it('a question the server does not mark leaves it showing: the board never decides a reveal is over alone', async () => {
    const { s, m } = await fullGame();
    await showReveal(s, m, reveal('r2'));
    await sendAndApply(s, m, [optionAsk('o2')]);
    expect(m.reveal?.callId).toBe('r2');
    expect(currentAsk(m)?.callId).toBe('o2');
  });

  it("a watcher's close is the reveal's own frame again: it closes the notice and opens no question", async () => {
    const { s, m } = await fullGame();
    await showReveal(s, m, reveal('r2'));
    await sendMarked(s, m, reveal('r2'), { revealOver: 'r2' });
    expect(m.reveal).toBeNull();
    expect(m.asks).toEqual([]);
  });

  it("a close for another reveal leaves this one showing", async () => {
    const { s, m } = await fullGame();
    await showReveal(s, m, reveal('r2'));
    await sendMarked(s, m, optionAsk('o2'), { revealOver: 'r-old' });
    expect(m.reveal?.callId).toBe('r2');
  });

  it('dismissing it clears it; a stale dismissal of another reveal does not', async () => {
    const { s, m } = await fullGame();
    await showReveal(s, m, reveal('r3'));
    dismissReveal(m, 'r-old');
    expect(m.reveal?.callId).toBe('r3');
    dismissReveal(m, 'r3');
    expect(m.reveal).toBeNull();
  });

  it('a reveal of cards the board already draws face up opens no notice — a hand, a battlefield — and still gives the board its beat', async () => {
    const { s, m } = await fullGame();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const them = m.view!.players.find((p) => !p.isViewer)!;
    const ids = [...me.hand!.slice(0, 2).map((c) => c.id), them.battlefield[0]!.id];
    await showReveal(s, m, reveal('r5', ids));
    expect(m.reveal, 'no notice: the board is where the seat sees them').toBeNull();
    expect(m.revealed?.cardIds).toEqual(ids);
  });

  it('a reveal of a library the board does not draw still opens the notice — a search that found nothing', async () => {
    const { s, m } = await fullGame();
    const library = m.view!.players.find((p) => p.isViewer)!.libraryIds!.slice(0, 5);
    await showReveal(s, m, reveal('r6', library));
    expect(m.reveal?.callId).toBe('r6');
  });

  it('a mixed reveal — one card the board does not draw — opens the notice with every card', async () => {
    const { s, m } = await fullGame();
    const me = m.view!.players.find((p) => p.isViewer)!;
    await showReveal(s, m, reveal('r7', [me.hand![0]!.id, me.libraryIds![0]!]));
    expect(m.reveal?.callId).toBe('r7');
    expect(m.reveal?.choices).toHaveLength(2);
  });

  it('a reveal that names something other than a card opens the notice', async () => {
    const { s, m } = await fullGame();
    const me = m.view!.players.find((p) => p.isViewer)!;
    await showReveal(s, m, reveal('r8', [me.hand![0]!.id, null]));
    expect(m.reveal?.callId).toBe('r8');
  });

  it('a reveal the board draws leaves a notice still up for the seat to read', async () => {
    const { s, m } = await fullGame();
    const me = m.view!.players.find((p) => p.isViewer)!;
    await showReveal(s, m, reveal('r9'));
    await showReveal(s, m, reveal('r10', [me.hand![0]!.id]));
    expect(m.reveal?.callId).toBe('r9');
    expect(m.revealed?.cardIds).toEqual([me.hand![0]!.id]);
  });

  it('AF403: forceNotice opens the notice even for cards the board already draws face up', async () => {
    const { s, m } = await fullGame();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const ids = me.hand!.slice(0, 2).map((c) => c.id);
    // Without the flag this exact reveal is the suppressed case (see "a
    // reveal of cards the board already draws face up..." above) — the
    // server sets `forceNotice` only when it already found that the SAME
    // resolution's own next move takes these ids off the visible position
    // that made them look already-shown (AF403); the flag's correctness is
    // match.test.ts's job, not this one's. This test is narrower: once the
    // envelope carries it, the client must not run `drawsFaceUp` at all.
    await showReveal(s, m, reveal('r11', ids), true);
    expect(m.reveal?.callId, 'forceNotice overrides drawsFaceUp’s suppression').toBe('r11');
    expect(m.revealed?.cardIds).toEqual(ids);
  });

  it('only a getChoices reveal may be display-only: anything else so marked is counted invalid', async () => {
    const { s, m } = await fullGame();
    const invalid = m.stats.invalid;
    await showReveal(s, m, optionAsk('o4'));
    expect(m.reveal).toBeNull();
    expect(m.asks).toEqual([]);
    expect(m.stats.invalid).toBe(invalid + 1);
  });
});

/*
 * AF397 (doomed cards): `doomAskOf` — hand-built `selection` frames, matching exactly what
 * `SeatGuiOffers.java`'s `openSelection` puts on the wire (`games/magic/packages/forge-wire/src/tier-b.ts`'s own
 * schema), proven against real Forge for the legend rule (`af397-legend-rule.jvm.test.ts`) and a
 * destroy/exile target (`af397-destroy-target.jvm.test.ts`).
 */
describe('AF397: doomAskOf — what an open choice would send off the battlefield', () => {
  const selectionPrompt = (selection: {
    targets: boolean;
    aimed?: { kind: 'card' | 'player'; id: number }[];
    sacrifice?: { cards: { kind: 'card'; id: number }[]; min: number; max: number };
    offBattlefield?: { cards: { kind: 'card'; id: number }[] };
    keepOne?: { cards: { kind: 'card'; id: number }[] };
  }) => parseServerFrame({ ...promptFrame('Priority'), selection });

  it('no open selection: undefined', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(doomAskOf(m)).toBeUndefined();
  });

  it('a target choice with no offBattlefield (a bounce, a tap): undefined', async () => {
    const { s, m } = await fullGame();
    await sendAndApply(s, m, [selectionPrompt({ targets: true })]);
    expect(doomAskOf(m)).toBeUndefined();
  });

  it('the legend rule: selection.keepOne — every candidate, fate keep-one', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [a, b] = [mine[0]!, mine[1]!];
    await sendAndApply(s, m, [selectionPrompt({ targets: false, keepOne: { cards: [{ kind: 'card', id: a }, { kind: 'card', id: b }] } })]);
    expect(doomAskOf(m)).toEqual({ candidates: new Set([a, b]), fate: 'keep-one' });
  });

  it('a sacrifice: selection.sacrifice — every candidate, fate chosen-goes', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [a, b, c] = [mine[0]!, mine[1]!, mine[2]!];
    await sendAndApply(s, m, [selectionPrompt({ targets: false, sacrifice: { cards: [{ kind: 'card', id: a }, { kind: 'card', id: b }, { kind: 'card', id: c }], min: 1, max: 1 } })]);
    expect(doomAskOf(m)).toEqual({ candidates: new Set([a, b, c]), fate: 'chosen-goes' });
  });

  it('a destroy/exile target: selection.offBattlefield — the legal targets, fate chosen-goes', async () => {
    const { s, m } = await fullGame();
    const { theirs } = ids(m);
    const target = theirs[0]!;
    await sendAndApply(s, m, [selectionPrompt({ targets: true, offBattlefield: { cards: [{ kind: 'card', id: target }] } })]);
    expect(doomAskOf(m)).toEqual({ candidates: new Set([target]), fate: 'chosen-goes' });
  });

  it('a keepOne of one card (nothing else to lose to it) is not a doom ask', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    await sendAndApply(s, m, [selectionPrompt({ targets: false, keepOne: { cards: [{ kind: 'card', id: mine[0]! }] } })]);
    expect(doomAskOf(m)).toBeUndefined();
  });

  it('clears once the selection closes', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [a, b] = [mine[0]!, mine[1]!];
    await sendAndApply(s, m, [selectionPrompt({ targets: false, keepOne: { cards: [{ kind: 'card', id: a }, { kind: 'card', id: b }] } })]);
    expect(doomAskOf(m)).not.toBeUndefined();
    await sendAndApply(s, m, [promptFrame('Priority'), buttonsFrame({ enable1: true, enable2: false })]);
    expect(doomAskOf(m)).toBeUndefined();
  });

  it('clears when the selection stops, whatever arrives after it without a question of its own', async () => {
    const { s, m } = await fullGame();
    const { mine } = ids(m);
    const [a, b] = [mine[0]!, mine[1]!];
    await sendAndApply(s, m, [selectionPrompt({ targets: false, sacrifice: { cards: [{ kind: 'card', id: a }, { kind: 'card', id: b }], min: 1, max: 1 } })]);
    expect(doomAskOf(m)).not.toBeUndefined();
    await sendAndApply(s, m, [clear(), weaklyFrame([a])]);
    expect(doomAskOf(m)).toBeUndefined();
  });
});

describe('defenderChoices', () => {
  const seat = (id: number, battlefield: [number, string][], hasLost = false) => ({
    id,
    isViewer: id === 2,
    hasLost,
    battlefield: battlefield.map(([cid, typeLine]) => ({ id: cid, card: { typeLine } })),
  });
  const view = (...players: ReturnType<typeof seat>[]) => ({ players }) as unknown as BoardView;

  it('counts the opponent alone when nothing else can be attacked: our own planeswalker and their creature are no defenders', () => {
    expect(defenderChoices(view(seat(1, [[40, 'Creature — Wall']]), seat(2, [[10, 'Creature — Bear'], [12, 'Planeswalker — Ours']])), 2)).toBe(1);
  });

  it("counts the opponent's planeswalker and a battle anywhere, and a player who has lost not at all", () => {
    expect(defenderChoices(view(seat(1, [[55, 'Legendary Planeswalker — Jace']]), seat(2, [[10, 'Creature — Bear']])), 2)).toBe(2);
    expect(defenderChoices(view(seat(1, []), seat(2, [[10, 'Creature — Bear'], [13, 'Battle — Siege']])), 2)).toBe(2);
    expect(defenderChoices(view(seat(1, []), seat(2, [[10, 'Creature — Bear']]), seat(3, [], true)), 2)).toBe(1);
  });
});

// PPE soak 2026-11-28: 120 of 127 watcher "snapshot-failed" reports came from a board already closed,
// its join still waiting on a socket that never connected; the timeout reported a board nobody had.
describe('a board closed while its join is waiting', () => {
  it('reports nothing and keeps no error when the join times out after the close', () => {
    const acks: ((err: Error | null, response: unknown) => void)[] = [];
    const transport: MatchTransport = { on: () => {}, emit: () => {}, request: (_event, _payload, onAck) => acks.push(onAck), disconnect: () => {} };
    const reports: string[] = [];
    const m = startMatch({ matchId: 'm', transport, tabId: 'tab-1', report: (what) => reports.push(what) });
    expect(acks).toHaveLength(1);
    closeMatch(m);
    acks.shift()!(new Error('operation has timed out'), undefined);
    expect(acks).toEqual([]);
    expect(reports).toEqual([]);
    expect(m.lastError).toBeNull();
  });
});

describe('the input a reset drops', () => {
  /** Every Set, Map and array `o` holds, and those of the plain objects inside it. */
  function collections(o: object): object[] {
    return Object.values(o).flatMap((v: unknown) =>
      v instanceof Set || v instanceof Map || Array.isArray(v) ? [v] : typeof v === 'object' && v !== null ? collections(v) : [],
    );
  }

  it('a reset leaves the forge input exactly as a new match has it', async () => {
    const defaults = { ...forgeInputDefaults(), ...openInputDefaults() };
    const transport: MatchTransport = { on: () => {}, emit: () => {}, request: () => {}, disconnect: () => {} };
    const fresh = startMatch({ matchId: 'm', transport });
    for (const [key, value] of Object.entries(defaults)) expect(fresh[key as keyof LiveMatch], `a new match's ${key}`).toEqual(value);
    closeMatch(fresh);

    const { s, m } = await fullGame();
    const id = m.view!.players.find((p) => p.isViewer)!.battlefield[0]!.id;
    await sendAndApply(s, m, [promptFrame('Choose a creature'), buttonsFrame({ enable1: true, enable2: false }), selectablesFrame([id], 1, 1)]);
    expect(m.selectables, 'an input is open').not.toBeNull();
    await sendAndApply(s, m, [parseServerFrame({ kind: 'notify', method: 'finishGame' })]);
    for (const [key, value] of Object.entries(defaults)) expect(m[key as keyof LiveMatch], `${key} after the game's end`).toEqual(value);
  });

  it('two calls never share a Set, Map or list', () => {
    const first = collections({ ...forgeInputDefaults(), ...openInputDefaults() });
    const second = new Set(collections({ ...forgeInputDefaults(), ...openInputDefaults() }));
    expect(first.length, 'the defaults hold collections').toBeGreaterThan(0);
    for (const c of first) expect(second.has(c)).toBe(false);
  });
});

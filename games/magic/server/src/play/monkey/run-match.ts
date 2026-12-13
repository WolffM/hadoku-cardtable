/*
 * One vs-AI match, start to finish, over the real socket protocol: HTTP
 * start (the same `POST /api/play/matches` a deck builder uses), one
 * socket.io connection for the human seat, `driveSeat` until the game ends
 * or a cap is hit.
 */

import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { CONCEDE_ANSWER_MS } from '@hadoku/game-server/play/match/shell';
import { concede, type LiveMatch } from '../../../../ui/src/play/live/match.ts';

import type { ExitedJvm, Flag, MatchResult, ServerEnded } from './report.ts';
import type { Rng } from './rng.ts';
import { driveSeat } from './seat-driver.ts';
import { joinSeat, type SeatCrash } from './wire-transport.ts';

export { isRefusal } from './wire-transport.ts';

export interface RunMatchOptions {
  origin: string;
  prefix: string;
  cookie: string;
  seed: number;
  rng: Rng;
  decks: { seat0: string; seat1: string };
  deckRefs: { seat0: { id: string; era: string }; seat1: { id: string; era: string } };
  stuckMs: number;
  /** The wall a match may run to: a backstop only, well past what a game still moving takes. */
  matchTimeoutMs: number;
  turnCap: number;
  /** How long one turn may go on before the match is timed out as a game that stopped advancing. */
  turnStallMs: number;
  /** When the run's budget is spent (epoch ms): a match still playing then is conceded, unflagged. */
  stopAt: number;
  /** The running stack's own server log, for `ask-unanswerable`/`ask-unclassified`. */
  serverLogFile: string;
  /** The running stack's work dir: each JVM's run dir, and its `bridge.stderr.txt`, is under it. */
  workDir: string;
}

/** How big the stack's log is now: where a match about to start begins reading it ({@link makeLogTail}). */
export function logEnd(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/**
 * The JSON lines appended to `path` since the last call (since byte `from`, on the first), tolerating
 * a torn final line. It reads the appended bytes and nothing else. A seat drains its tail every tick,
 * so one that read the whole log each time cost the run the size of the log per tick and seat, on the
 * thread its sockets are read on: by 250 MB a new seat's connect took over ten seconds, and its board
 * reported `no-snapshot` on a server that had answered at once (nightlies 43583433129, 43702177989).
 */
export function makeLogTail(path: string, from = 0): () => Record<string, unknown>[] {
  let offset = from;
  return () => {
    let added: Buffer;
    try {
      const fd = openSync(path, 'r');
      try {
        const size = fstatSync(fd).size;
        if (size <= offset) return [];
        const buffer = Buffer.allocUnsafe(size - offset);
        added = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, offset));
      } finally {
        closeSync(fd);
      }
    } catch {
      return [];
    }
    const lastNewline = added.lastIndexOf(0x0a);
    if (lastNewline === -1) return []; // no whole line yet
    offset += lastNewline + 1;
    const out: Record<string, unknown>[] = [];
    for (const line of added.subarray(0, lastNewline).toString('utf8').split('\n')) {
      if (!line.startsWith('{')) continue;
      try {
        out.push(JSON.parse(line) as Record<string, unknown>);
      } catch {
        // A torn or non-JSON line is not this file's concern; the e2e harness's own invariant checks cover it.
      }
    }
    return out;
  };
}

async function startAiMatch(opts: RunMatchOptions): Promise<{ matchId: string } | { error: string; status: number }> {
  const res = await fetch(`${opts.origin}${opts.prefix}/api/play/matches`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: opts.cookie },
    body: JSON.stringify({
      opponent: 'ai',
      seats: [
        { deck: { library: opts.deckRefs.seat0.id }, rules: { kind: 'standard', format: opts.deckRefs.seat0.era } },
        { deck: { library: opts.deckRefs.seat1.id }, rules: { kind: 'standard', format: opts.deckRefs.seat1.era } },
      ],
    }),
  });
  const body = (await res.json()) as { matchId?: string; error?: string };
  if (res.status !== 201 || body.matchId === undefined) {
    return { error: body.error ?? `HTTP ${res.status}`, status: res.status };
  }
  return { matchId: body.matchId };
}

/**
 * This match's server log lines worth a flag: `ask-unclassified`, a question `answerability` has no
 * rule for, and `ai-acted-for-seat`, the AI making a play for the monkey's seat. Not `ask-unanswerable`: that is the server answering a question no seat could, by its own
 * rule (7f343ec90) — an unpayable cost cancelled, an empty ability offer declined.
 */
export function serverFlagsOf(rows: readonly Record<string, unknown>[], matchId: string): { evt: string; detail: string }[] {
  return rows.filter((row) => row.matchId === matchId && (row.evt === 'ask-unclassified' || row.evt === 'ai-acted-for-seat')).map((row) => ({ evt: String(row.evt), detail: JSON.stringify(row) }));
}

/** Rows that only echo a frame on its way to a seat: what the server decided is in every other row. */
const FRAME_ECHOES = new Set(['wire-frame', 'forge-frame']);

/**
 * The last `n` server log rows about `matchId` (frame echoes left out), as JSON lines, after one line saying how big the log
 * is and what its newest row from ANY match was: a match gone quiet and a server gone quiet look the
 * same from its own rows alone. Read from byte `from`, where the log ended when the match was asked
 * for ({@link logEnd}): none of its rows is older, and `rows` counts the ones since.
 */
export function lastServerRows(path: string, matchId: string, from: number, n = 40): string[] {
  const rows = makeLogTail(path, from)();
  let bytes: number | null = null;
  try {
    bytes = statSync(path).size;
  } catch {
    // No log file: `bytes` says so.
  }
  const newest = rows.at(-1);
  const header = { log: path, bytes, from, rows: rows.length, newestAnyMatch: newest === undefined ? null : { t: newest.t, evt: newest.evt, matchId: newest.matchId ?? null } };
  return [
    JSON.stringify(header),
    ...rows
      .filter((row) => row.matchId === matchId && !FRAME_ECHOES.has(String(row.evt)))
      .slice(-n)
      .map((row) => JSON.stringify(row)),
  ];
}

/**
 * The last `n` lines of the `bridge.stderr.txt` of the JVM that played `matchId` (its `match-placed`
 * row names the host) that mention the match, a concede, an exception or a time-out: what Forge did
 * with an act the server's own log only shows being sent. A time-out is the highlight's scan running
 * out of budget (`AvailableActions: heuristic timed out`), which offers every card it did not reach,
 * so a click on one is refused; the line names no match, and the JVM may host others.
 */
export function jvmStderrLines(serverLogFile: string, workDir: string, matchId: string, from: number, n = 30): string[] {
  const host = placedHost(serverLogFile, matchId, from);
  if (host === null) return [`no match-placed row for ${matchId}`];
  const file = join(workDir, host, 'bridge.stderr.txt');
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    return [`${file}: ${(err as Error).message}`];
  }
  return text
    .split('\n')
    .filter((line) => line.includes(matchId) || /concede|exception|error|timed out/i.test(line))
    .slice(-n)
    .map((line) => `stderr: ${line.slice(0, 400)}`);
}

/** The host id of the JVM the server placed `matchId` on (its `match-placed` row), or null. */
function placedHost(serverLogFile: string, matchId: string, from: number): string | null {
  const placed = makeLogTail(serverLogFile, from)().find((row) => row.evt === 'match-placed' && row.matchId === matchId);
  return placed === undefined ? null : String(placed.hostId);
}

/** How much of an exited JVM's stderr a report keeps: an `OutOfMemoryError` and Forge's last lines before it, where the whole file is megabytes. */
export const STDERR_TAIL = { lines: 60, bytes: 8 * 1024 };

/** The JVM whose run dir is `run`, as the server keeps a crashed one (`CRASH_RECORD_FILES`): how it ended (`crash.json`) and the end of its `bridge.stderr.txt`. */
export function exitedJvm(run: string): ExitedJvm {
  const read = (name: string): Buffer | null => (existsSync(join(run, name)) ? readFileSync(join(run, name)) : null);
  const crash = JSON.parse(read('crash.json')?.toString('utf8') ?? '{}') as Partial<ExitedJvm>;
  const text = read('bridge.stderr.txt') ?? Buffer.from(`no bridge.stderr.txt in ${run}`);
  // A tail that starts inside the file starts mid-line: that line is dropped.
  const lines = text.subarray(-STDERR_TAIL.bytes).toString('utf8').split('\n').slice(text.length > STDERR_TAIL.bytes ? 1 : 0);
  return { hostId: basename(run), code: crash.code ?? null, signal: crash.signal ?? null, at: crash.at ?? null, stderr: lines.filter((line) => line !== '').slice(-STDERR_TAIL.lines) };
}

/**
 * How the server ended a match itself (its `ended` notice, in its words), or null. The client sets `over` with `ended`, so
 * this, not `over`, tells it from a match played out. A runner records it and raises no flag.
 */
export function serverEndedDetail(match: Pick<LiveMatch, 'ended' | 'finished'>): ServerEnded | null {
  return match.ended === null ? null : { reason: match.ended.message, afterGameOver: match.finished };
}

/** How many of the seat's last socket frames a flag carries. */
const WIRE_KEPT = 30;

/** How long a conceded match gets to end before the run moves on without it: the server's own concede watch, and a margin. */
const GIVE_UP_MS = 2 * CONCEDE_ANSWER_MS + 5_000;

/**
 * Concede a match the run is giving up on, as a player quitting does, and wait for it to end. Walking
 * away is not the same: every run is one player, always online in the next match, and a match its
 * holder is still about is kept for them (`armRejoinGrace`) — so each abandoned match held one of the
 * server's `MAX_CONCURRENT_MATCHES` for the rest of the run, the next ones queued behind them and
 * timed out unstarted, and from the 50th every start was refused (every nightly to 2026-11-05).
 */
export async function giveUp(match: LiveMatch): Promise<{ ended: boolean; evidence: string[] }> {
  const sent = JSON.stringify({ monkey: 'concede-sent', at: new Date().toISOString(), connected: match.connected, turn: match.view?.turn ?? null, asks: match.asks.map((a) => a.method) });
  concede(match);
  const deadline = Date.now() + GIVE_UP_MS;
  while (!match.over && match.ended === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  const v = match.view;
  const seen = JSON.stringify({
    monkey: 'view-after-concede',
    turn: v?.turn ?? null,
    phase: v?.phase ?? null,
    activePlayerId: v?.activePlayerId ?? null,
    gameOver: v?.gameOver ?? null,
    players: (v?.players ?? []).map((p) => ({ id: p.id, life: p.life, hasLost: p.hasLost, library: p.libraryCount, hand: p.handCount, priority: p.hasPriority })),
  });
  return { ended: match.over || match.ended !== null, evidence: [sent, seen] };
}

/** Why a match the seat is still playing must stop now, or null to play on. */
export type StopFor = 'turn-cap' | 'turn-stall' | 'wall' | 'budget';

/**
 * Whether to stop a match still in progress, and why. Only a game that stopped advancing is a
 * finding: one turn going on past `turnStallMs`, or the whole match past its wall. Reaching the turn
 * cap is a long game, and the run's budget running out is the run's own limit; neither is flagged.
 * A wall of 6 s a turn timed out games still moving at 12-25 s a turn (control and combo decks,
 * 25-45 decisions a turn at about 2 a second) in dispatch 43055771453.
 */
export function stopFor(
  state: { turn: number; turnSince: number; startedAt: number },
  opts: Pick<RunMatchOptions, 'turnCap' | 'turnStallMs' | 'matchTimeoutMs' | 'stopAt'>,
  now: number,
): StopFor | null {
  if (state.turn > opts.turnCap) return 'turn-cap';
  if (now >= opts.stopAt) return 'budget';
  if (now - state.turnSince > opts.turnStallMs) return 'turn-stall';
  if (now - state.startedAt > opts.matchTimeoutMs) return 'wall';
  return null;
}

export async function runMatch(opts: RunMatchOptions): Promise<MatchResult> {
  const started = new Date().toISOString();
  // Every row the server writes about this match comes after this point in its log.
  const logStart = logEnd(opts.serverLogFile);
  const started201 = await startAiMatch(opts);
  if ('error' in started201) {
    // A 503 is the server saying it cannot host a match (its ceiling, a drain, no Forge, no JVM):
    // nothing about this deck, so no flag — the run stops on it (`stopReason`).
    const serverFull = started201.status === 503;
    const run = /; see (.+)\/bridge\.stderr\.txt/.exec(started201.error)?.[1]; // a start the JVM's exit refused names its run dir
    const jvm = run === undefined ? undefined : exitedJvm(run);
    return {
      matchId: 'unstarted',
      deck: opts.decks,
      seed: opts.seed,
      started,
      ended: new Date().toISOString(),
      turns: null,
      outcome: serverFull ? 'refused' : 'crashed',
      refused: { status: started201.status, error: started201.error },
      ...(jvm === undefined ? {} : { exitedJvm: jvm }),
      decisions: 0,
      flags: serverFull
        ? []
        : [
            {
              kind: 'no-finish',
              matchId: 'unstarted',
              seed: opts.seed,
              deck: opts.decks,
              seat: null,
              turn: null,
              phase: null,
              detail: `POST /api/play/matches refused: ${started201.error} (HTTP ${started201.status})`,
              context: (jvm?.stderr ?? []).map((line) => `stderr: ${line}`),
              at: new Date().toISOString(),
            },
          ],
    };
  }
  const matchId = started201.matchId;

  // The last frames each way on this seat's socket: what Forge last showed the seat, and what it last sent.
  const wire: string[] = [];
  const seat = joinSeat(opts, matchId, opts.cookie, {
    onWire: (dir, payload) => {
      wire.push(`${new Date().toISOString()} ${dir} ${JSON.stringify(payload).slice(0, 400)}`);
      if (wire.length > WIRE_KEPT) wire.shift();
    },
  });
  const { match } = seat;

  const drainLog = makeLogTail(opts.serverLogFile, logStart);
  const drainServerFlags = (): { evt: string; detail: string }[] => serverFlagsOf(drainLog(), matchId);

  const progress = { turn: 0, turnSince: Date.now(), startedAt: Date.now() };
  let stopped: StopFor | null = null;
  const isOver = (): boolean => {
    if (seat.crashed() !== null) return true;
    if (match.over || match.ended !== null) return true;
    const now = Date.now();
    const turn = match.view?.turn ?? 0;
    if (turn !== progress.turn) {
      progress.turn = turn;
      progress.turnSince = now;
    }
    stopped = stopFor(progress, opts, now);
    return stopped !== null;
  };

  const { flags, decisions, repeated } = await driveSeat(
    match,
    opts.rng,
    {
      matchId,
      seed: opts.seed,
      deck: opts.decks,
      seat: 0,
      stuckMs: opts.stuckMs,
      refusals: seat.refusals,
      waited: seat.waited,
      drainServerFlags,
      serverRows: () => [
        ...lastServerRows(opts.serverLogFile, matchId, logStart),
        ...jvmStderrLines(opts.serverLogFile, opts.workDir, matchId, logStart),
        ...wire.map((w) => `wire: ${w}`),
      ],
    },
    isOver,
  );

  const noFinishFlag = (detail: string, context: string[] = []): Flag => ({
    kind: 'no-finish',
    matchId,
    seed: opts.seed,
    deck: opts.decks,
    seat: 0,
    turn: match.view?.turn ?? null,
    phase: match.view?.phase ?? null,
    detail,
    context,
    at: new Date().toISOString(),
  });
  const troubleDetail = (t: SeatCrash): string => `connection trouble: ${t.what} ${JSON.stringify(t.detail)}`;

  const extra: Flag[] = [];
  // Every match this run leaves unfinished is conceded, a crashed one too: the server cannot tell
  // a seat whose socket broke from one about to reconnect, and keeps its slot for it.
  const unfinished = !match.over && match.ended === null;
  const reason = stopped as StopFor | null;
  const timedOut = seat.crashed() === null && unfinished && (reason === 'turn-stall' || reason === 'wall');
  const gaveUp = unfinished ? await giveUp(match) : null;
  const crashed = seat.crashed();
  const ended = gaveUp?.ended ?? true;
  const notEnded = ended ? '' : `; its concede was not seen to end it within ${GIVE_UP_MS} ms`;
  // A concede that did not end the match leaves it holding a server slot: what the server last did with it is the evidence.
  const evidence = ended ? [] : [...gaveUp!.evidence, ...lastServerRows(opts.serverLogFile, matchId, logStart), ...jvmStderrLines(opts.serverLogFile, opts.workDir, matchId, logStart)];
  if (timedOut) {
    // What the seat kept doing on its last turn, and what the server last did with this match: a match
    // that ran out its cap is either a seat repeating one act or a game that stopped answering.
    extra.push(
      noFinishFlag(
        reason === 'turn-stall'
          ? `turn ${match.view?.turn ?? '?'} went on for over ${opts.turnStallMs} ms (${decisions} decision(s) in the match)${notEnded}`
          : `the match did not finish within its wall (${opts.matchTimeoutMs} ms, turn ${match.view?.turn ?? '?'})${notEnded}`,
        [...repeated.map((r) => `repeated: ${r}`), ...(ended ? lastServerRows(opts.serverLogFile, matchId, logStart) : evidence), ...wire.map((w) => `wire: ${w}`)],
      ),
    );
  }
  if (crashed !== null) extra.push(noFinishFlag(`${troubleDetail(crashed)}${notEnded}`, evidence));
  // The server ended the match itself, as it does when Forge stops (`Match.fail`): its notice says why.
  const serverEnded = serverEndedDetail(match);
  const host = serverEnded === null ? null : placedHost(opts.serverLogFile, matchId, logStart);
  // A long game or the run's own budget is no finding, but a concede that did not end it still is.
  if (crashed === null && unfinished && !timedOut && !ended) extra.push(noFinishFlag(`stopped (${reason})${notEnded}`, evidence));

  const turns = match.view?.turn ?? null;
  let outcome: MatchResult['outcome'] = 'unknown';
  if (crashed !== null) outcome = 'crashed';
  else if (timedOut) outcome = 'timed-out';
  else if (unfinished && reason === 'turn-cap') outcome = 'turn-capped';
  else if (unfinished && reason === 'budget') outcome = 'cut-short';
  else if (serverEnded !== null) outcome = 'crashed';
  else if (match.over) {
    const myId = match.playerId;
    const losers = match.losers ?? new Set<number>();
    if (losers.size === 0) outcome = 'drawn';
    else if (myId !== null && losers.has(myId)) outcome = losers.size > 1 ? 'drawn' : 'lost';
    else outcome = losers.size > 1 ? 'drawn' : 'won';
  }

  seat.close();

  return {
    matchId,
    deck: opts.decks,
    seed: opts.seed,
    started,
    ended: new Date().toISOString(),
    turns,
    outcome,
    ...(serverEnded === null ? {} : { serverEnded }),
    ...(host === null ? {} : { exitedJvm: exitedJvm(join(opts.workDir, host)) }),
    decisions,
    flags: [...flags, ...extra],
  };
}

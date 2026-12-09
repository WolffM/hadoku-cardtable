import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Server } from 'socket.io';
import { afterEach, describe, expect, it } from 'vitest';

import { MATCH_EVENTS, MATCH_REPORT_KINDS } from '@hadoku/shared';
import { socketPath } from '@hadoku/game-ui/room/socket-options.ts';
import { closeMatch, type MatchTrouble } from '../../../../ui/src/play/live/match.ts';

import { makeRng } from './rng.ts';
import { exitedJvm, runMatch, serverEndedDetail, STDERR_TAIL, stopFor, type RunMatchOptions } from './run-match.ts';
import { joinSeat, troubleEndsMatch } from './wire-transport.ts';
import { closeListened, listenApp } from '@hadoku/game-server/listen.testing';

afterEach(closeListened);

describe('joinSeat', () => {
  it('counts what Forge turned away, hands every frame to onWire, and keeps the trouble that ends the match', async () => {
    const http = createServer();
    const io = new Server(http, { path: socketPath('/cardtable') });
    const refused = { frame: { kind: 'notify', method: 'flashIncorrectAction' } };
    io.on('connection', (socket) => {
      socket.emit('forge:s2c', refused);
      socket.emit('forge:s2c', { frame: { kind: 'notify', method: 'flashIncorrectAction', cause: 'unpayable' } });
      socket.emit('forge:s2c', refused);
      // Gone before any snapshot: the board reports `disconnected`, which ends a match.
      setTimeout(() => socket.disconnect(true), 200);
    });
    const { base } = await listenApp(http);
    const wire: string[] = [];
    const troubles: MatchTrouble[] = [];
    const seat = joinSeat({ origin: base, prefix: '/cardtable' }, 'm-1', 'SESSION_COOKIE=monkey', {
      onWire: (dir) => wire.push(dir),
      onTrouble: (what) => troubles.push(what),
    });
    try {
      await expect.poll(() => seat.crashed(), { timeout: 4_000 }).not.toBeNull();
      expect(seat.refusals()).toBe(2);
      expect(wire.filter((dir) => dir === 's2c')).toHaveLength(3);
      expect(troubles).toContain('disconnected');
      expect(seat.crashed()?.what).toBe(troubles.find(troubleEndsMatch));
    } finally {
      closeMatch(seat.match);
      seat.close();
      await io.close();
    }
  });
});

describe('troubleEndsMatch', () => {
  it('a board noting a slow or failed connect attempt plays on; everything else ends the match', () => {
    const ending = MATCH_REPORT_KINDS.filter(troubleEndsMatch);
    expect(ending).toEqual(['disconnected', 'snapshot-failed', 'no-snapshot', 'stale-build-reload']);
  });
});

describe('stopFor', () => {
  const opts = { turnCap: 60, turnStallMs: 300_000, matchTimeoutMs: 1_800_000, stopAt: Infinity };
  const at = (turn: number, turnFor: number, matchFor: number) => ({ now: 10_000_000, state: { turn, turnSince: 10_000_000 - turnFor, startedAt: 10_000_000 - matchFor } });

  it('plays on through a long game that keeps moving: 28 turns at 13 s a turn is not timed out', () => {
    const { state, now } = at(28, 13_000, 376_000);
    expect(stopFor(state, opts, now)).toBeNull();
  });

  it('a game at the turn cap stops as turn-cap, not as a time-out', () => {
    const { state, now } = at(61, 1_000, 900_000);
    expect(stopFor(state, opts, now)).toBe('turn-cap');
  });

  it('one turn going on past the stall limit is the finding, however young the match', () => {
    const { state, now } = at(4, 300_001, 400_000);
    expect(stopFor(state, opts, now)).toBe('turn-stall');
  });

  it('the wall is only a backstop, and the run’s budget stops a match before either', () => {
    expect(stopFor(at(40, 1_000, 1_800_001).state, opts, 10_000_000)).toBe('wall');
    expect(stopFor(at(40, 1_000, 1_800_001).state, { ...opts, stopAt: 9_000_000 }, 10_000_000)).toBe('budget');
  });
});

/** The server's ending notice as `Match.endNotice` sends it when the JVM a match was on exits. */
const ENDED = { kind: 'notify', method: 'showErrorDialog', title: 'Match ended', message: 'Forge stopped, and this match cannot continue: the JVM exited (code 3, signal null).', matchEnded: true };

describe('serverEndedDetail', () => {
  it('a match the server ended carries its notice, so a crash is never reported without a reason', () => {
    expect(serverEndedDetail({ ended: { title: ENDED.title, message: ENDED.message }, finished: false })).toEqual({ reason: ENDED.message, afterGameOver: false });
    expect(serverEndedDetail({ ended: { title: ENDED.title, message: ENDED.message }, finished: true })?.afterGameOver).toBe(true);
    expect(serverEndedDetail({ ended: null, finished: true })).toBeNull();
  });
});

/** A match against a stand-in at `origin`, with no server log or work dir of its own. */
const options = (origin: string): RunMatchOptions => ({
  origin,
  prefix: '/cardtable',
  cookie: 'SESSION_COOKIE=monkey',
  seed: 1,
  rng: makeRng(1),
  decks: { seat0: 'A', seat1: 'B' },
  deckRefs: { seat0: { id: 'a', era: 'modern' }, seat1: { id: 'b', era: 'modern' } },
  stuckMs: 20_000,
  matchTimeoutMs: 20_000,
  turnCap: 60,
  turnStallMs: 20_000,
  stopAt: Infinity,
  serverLogFile: '/nonexistent',
  workDir: '/nonexistent',
});

/** A run dir as the server keeps a crashed JVM's: its `crash.json` and a `bridge.stderr.txt` of `lines`. */
function keptRun(lines: string[]): string {
  const run = join(mkdtempSync(join(tmpdir(), 'monkey-run-')), 'h-000000000001');
  mkdirSync(run);
  writeFileSync(join(run, 'crash.json'), JSON.stringify({ id: 'h-000000000001', reason: 'the JVM exited (code 3, signal null)', code: 3, signal: null, at: '2026-01-01T00:00:00.000Z' }));
  writeFileSync(join(run, 'bridge.stderr.txt'), `${lines.join('\n')}\n`);
  return run;
}

describe('exitedJvm', () => {
  it('reads how the JVM ended and the end of its stderr, its last lines within the byte cap', () => {
    const long = Array.from({ length: 200 }, (_, i) => `${String(i).padStart(3, '0')} ${'x'.repeat(196)}`);
    const run = keptRun([...long, 'java.lang.OutOfMemoryError: Java heap space']);
    const jvm = exitedJvm(run);
    rmSync(join(run, '..'), { recursive: true, force: true });
    expect(jvm).toMatchObject({ hostId: 'h-000000000001', code: 3, signal: null, at: '2026-01-01T00:00:00.000Z' });
    expect(jvm.stderr.at(-1)).toBe('java.lang.OutOfMemoryError: Java heap space');
    expect(Buffer.byteLength(jvm.stderr.join('\n'))).toBeLessThanOrEqual(STDERR_TAIL.bytes);
    expect(long).toContain(jvm.stderr[0]);
  });

  it('keeps at most its last lines, and says when a dir holds no crash record', () => {
    const run = keptRun(Array.from({ length: 100 }, (_, i) => `line ${i}`));
    rmSync(join(run, 'crash.json'));
    const jvm = exitedJvm(run);
    rmSync(join(run, '..'), { recursive: true, force: true });
    expect(jvm.stderr).toEqual(Array.from({ length: STDERR_TAIL.lines }, (_, i) => `line ${100 - STDERR_TAIL.lines + i}`));
    expect(jvm).toMatchObject({ code: null, signal: null, at: null });
  });
});

describe('runMatch', () => {
  it("a start the JVM's exit refused carries that JVM's stderr, on its flag and in the result", async () => {
    const run = keptRun(['[bridge] match m-1: started', 'java.lang.OutOfMemoryError: Java heap space']);
    const { base } = await listenApp((_req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `the JVM exited (code 3, signal null); see ${run}/bridge.stderr.txt` }));
    });
    const result = await runMatch(options(base));
    rmSync(join(run, '..'), { recursive: true, force: true });
    expect(result.outcome).toBe('crashed');
    expect(result.exitedJvm).toMatchObject({ hostId: 'h-000000000001', code: 3 });
    expect(result.flags.map((f) => f.context)).toEqual([['stderr: [bridge] match m-1: started', 'stderr: java.lang.OutOfMemoryError: Java heap space']]);
  });


  it('a match the server ended is crashed, with the notice in its words, and raises no flag', async () => {
    const http = createServer((_req, res) => {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ matchId: 'm-1' }));
    });
    const io = new Server(http, { path: socketPath('/cardtable') });
    io.on('connection', (socket) => {
      socket.on(MATCH_EVENTS.join, (_payload: unknown, ack: (snapshot: unknown) => void) => {
        ack({ matchId: 'm-1', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: 1 }, frames: [] });
        socket.emit(MATCH_EVENTS.serverToClient, { matchId: 'm-1', cursor: { epoch: 'e', seq: 2 }, frame: ENDED });
      });
    });
    const { base } = await listenApp(http);
    try {
      const result = await runMatch(options(base));
      expect(result.outcome).toBe('crashed');
      expect(result.serverEnded).toEqual({ reason: ENDED.message, afterGameOver: false });
      expect(result.flags).toEqual([]);
    } finally {
      await io.close();
    }
  });
});

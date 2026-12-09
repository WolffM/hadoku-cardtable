import { createServer } from 'node:http';

import { Server } from 'socket.io';
import { describe, expect, it } from 'vitest';

import { MATCH_EVENTS, MATCH_REPORT_KINDS } from '@hadoku/shared';
import { socketPath } from '@hadoku/game-ui/room/socket-options.ts';
import { closeMatch, type MatchTrouble } from '../../../../ui/src/play/live/match.ts';

import { makeRng } from './rng.ts';
import { runMatch, serverEndedDetail, stopFor } from './run-match.ts';
import { joinSeat, troubleEndsMatch } from './wire-transport.ts';
import { listenApp } from '@hadoku/game-server/listen.testing';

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

describe('runMatch', () => {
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
      const result = await runMatch({
        origin: base,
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
      expect(result.outcome).toBe('crashed');
      expect(result.serverEnded).toEqual({ reason: ENDED.message, afterGameOver: false });
      expect(result.flags).toEqual([]);
    } finally {
      await io.close();
    }
  });
});

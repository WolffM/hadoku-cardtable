/*
 * Where a live match is (`./status.ts`) and what this seat is waiting on (`./waiting.ts`), as plain functions of a
 * `LiveMatch`: no socket, no DOM. Beside them, the seams `LiveBoard.tsx` was split along, read from the sources:
 * the result screen owns how a game ended, the board re-exports nothing, and none of its modules imports it back.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { BoardView, StackEntry } from '../board-view.ts';
import { closeMatch, startMatch, type LiveMatch, type MatchTransport } from './match.ts';
import { isMatchGone, liveStatus, MATCH_GONE_SENTENCE, refusalOf, statusText } from './status.ts';
import { isWaitingForOpponent, theirWaitingOn, waitingSentence } from './waiting.ts';

const HERE = import.meta.dirname ?? 'games/magic/ui/src/play/live';
const source = (file: string): string => readFileSync(resolve(HERE, file), 'utf8');

/** The modules `LiveBoard.tsx` draws and reads with. */
const LIVE_BOARD_MODULES = ['status.ts', 'waiting.ts', 'PhaseRail.tsx', 'live-report.ts', 'LiveSheets.tsx', 'board-sound.ts', 'ActionBar.tsx'];
/** A static or a dynamic import of `LiveBoard.tsx`. */
const IMPORTS_LIVE_BOARD = /\bfrom\s+['"][^'"]*\/LiveBoard\.tsx['"]|\bimport\(\s*['"][^'"]*\/LiveBoard\.tsx['"]/;

describe('LiveBoard.tsx is the composition, and nothing imports it back', () => {
  it('the result screen imports nothing from the board', () => {
    expect(source('series/GameResultScreen.tsx')).not.toMatch(IMPORTS_LIVE_BOARD);
  });

  it('the board re-exports nothing', () => {
    const board = source('LiveBoard.tsx');
    expect(board.match(/^export \{/gm) ?? []).toEqual([]);
    expect(board.match(/^export \* from/gm) ?? []).toEqual([]);
  });

  it('none of the board’s modules imports the board', () => {
    expect(LIVE_BOARD_MODULES.filter((file) => IMPORTS_LIVE_BOARD.test(source(file)))).toEqual([]);
  });
});

const NO_TRANSPORT: MatchTransport = { on: () => {}, emit: () => {}, request: () => {}, disconnect: () => {} };
let opened: LiveMatch[] = [];
afterEach(() => {
  for (const m of opened) closeMatch(m);
  opened = [];
});

/** A match that has heard nothing yet, for each case to move where it needs to be. */
function fresh(): LiveMatch {
  const m = startMatch({ matchId: 'm-status', transport: NO_TRANSPORT });
  opened.push(m);
  return m;
}

/** A board with only what these functions read off it: the stack, top first. */
function viewWith(stack: readonly Partial<StackEntry>[], gameOver = false): BoardView {
  return { stack, players: [], gameOver, turn: 3 } as unknown as BoardView;
}

/** Seated at seat 0 of a live board. */
function seated(stack: readonly Partial<StackEntry>[] = []): LiveMatch {
  const m = fresh();
  m.connected = true;
  m.everConnected = true;
  m.seat = 0;
  m.view = viewWith(stack);
  return m;
}

describe('liveStatus and statusText: one state, one line', () => {
  it('connecting, before the page has ever reached the server', () => {
    const m = fresh();
    expect(liveStatus(m)).toBe('connecting');
    expect(statusText(m)).toBe('Connecting…');
  });

  it('reconnecting, for a socket the page had and lost; updating while the server said it was restarting', () => {
    const m = seated();
    m.connected = false;
    expect(liveStatus(m)).toBe('reconnecting');
    expect(statusText(m)).toBe('Reconnecting…');
    m.serverUpdating = true;
    expect(liveStatus(m)).toBe('updating');
    expect(statusText(m)).toBe('Updating…');
  });

  it('connected and not seated, then seated with no state, then live with no line at all', () => {
    const m = fresh();
    m.connected = true;
    m.everConnected = true;
    m.awaitingSnapshot = false;
    expect(statusText(m)).toBe('Connected, not seated.');
    m.seat = 1;
    expect(liveStatus(m)).toBe('seated-waiting-for-state');
    expect(statusText(m)).toBe('Seat 2, waiting for the state.');
    m.view = viewWith([]);
    expect(liveStatus(m)).toBe('live');
    expect(statusText(m)).toBeNull();
  });

  it('a gone match is gone, whatever the socket does: the server’s own sentence', () => {
    const m = seated();
    m.lastError = 'forge:join was refused: unknown-match';
    expect(liveStatus(m)).toBe('match-gone');
    expect(statusText(m)).toBe(MATCH_GONE_SENTENCE);
    m.connected = false;
    m.everConnected = false;
    expect(liveStatus(m)).toBe('match-gone');
    expect(statusText(m)).toBe(MATCH_GONE_SENTENCE);
  });

  it('a refusal outranks every hopeful branch, and a seat taken elsewhere says so', () => {
    const m = seated();
    m.lastError = 'forge:join was refused: seat-taken';
    expect(liveStatus(m)).toBe('refused');
    expect(statusText(m)).toBe('Refused: seat-taken');
    m.lastError = null;
    m.role = 'elsewhere';
    expect(liveStatus(m)).toBe('elsewhere');
    expect(statusText(m)).toBe('Open in another window.');
  });

  it('the seam reads the refusal and nothing else: an unanswered ack is not a refusal', () => {
    const m = fresh();
    m.lastError = 'forge:join was not answered: operation has timed out';
    expect(refusalOf(m)).toBeNull();
    expect(isMatchGone(m)).toBe(false);
    m.lastError = 'forge:resync was refused: unknown-match';
    expect(refusalOf(m)).toBe('unknown-match');
    expect(isMatchGone(m)).toBe(true);
  });
});

describe('what this seat is waiting on', () => {
  it('the other seat’s own ask, as the server reported it', () => {
    const m = seated();
    m.waitingOn = new Map([[1, { method: 'getChoices', hostCard: 'Thirst for Knowledge' }]]);
    expect(theirWaitingOn(m)).toEqual({ method: 'getChoices', hostCard: 'Thirst for Knowledge' });
    expect(isWaitingForOpponent(m)).toBe(true);
  });

  it('a priority hold is nothing to wait for over an empty stack, and a response to the top of a full one', () => {
    const m = seated();
    m.waitingOn = new Map([[1, { method: 'priority', hostCard: null }]]);
    expect(theirWaitingOn(m)).toBeNull();
    expect(isWaitingForOpponent(m)).toBe(false);
    m.view = viewWith([{ sourceName: 'Cranial Plating' }, { sourceName: 'Oko, Thief of Crowns' }]);
    expect(theirWaitingOn(m)).toEqual({ method: 'priority', hostCard: 'Cranial Plating' });
    expect(isWaitingForOpponent(m)).toBe(true);
  });

  it('a player who left is waited for; a watcher, a board not yet drawn and a game over wait for nobody', () => {
    const m = seated();
    m.awaySeats = new Set([1]);
    expect(isWaitingForOpponent(m)).toBe(true);
    m.over = true;
    expect(isWaitingForOpponent(m)).toBe(false);
    m.over = false;
    m.view = null;
    expect(isWaitingForOpponent(m)).toBe(false);
    m.view = viewWith([]);
    m.role = 'watcher';
    expect(isWaitingForOpponent(m)).toBe(false);
  });

  it('the sentence: a verb for the method, the host card when there is one, and plain "decide" for the rest', () => {
    expect(waitingSentence('Bob', { method: 'getChoices', hostCard: 'Thirst for Knowledge' })).toBe('Waiting for Bob to choose cards for Thirst for Knowledge…');
    expect(waitingSentence('Bob', { method: 'target', hostCard: null })).toBe('Waiting for Bob to choose a target…');
    expect(waitingSentence('Bob', { method: 'pay', hostCard: 'Counterspell' })).toBe('Waiting for Bob to pay for Counterspell…');
    expect(waitingSentence('Bob', { method: 'declareAttackers', hostCard: null })).toBe('Waiting for Bob to decide…');
    expect(waitingSentence('Bob', { method: 'priority', hostCard: 'Cranial Plating' })).toBe('Waiting for Bob to respond to Cranial Plating…');
    expect(waitingSentence('Bob', { method: 'priority', hostCard: null })).toBe('Waiting for Bob to respond…');
  });
});

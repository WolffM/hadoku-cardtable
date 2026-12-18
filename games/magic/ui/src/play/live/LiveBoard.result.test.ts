// @vitest-environment jsdom
/*
 * The live board at a game's end, against a real server replaying a real
 * game: the wait on the other player, the result drawn over the board, the
 * series and its sideboarding, and Rematch. As in `LiveBoard.test.ts`, every
 * wait is RTL's `waitFor`; the harness is `LiveBoard.testing.ts`.
 */

import { describe, expect, it, onTestFinished, vi } from 'vitest';

// The kit first: it mocks the room's and the table's clients, the room feed, `Board` and the preference hook before anything below loads them.
import {
  CONSTRUCTED_RULES,
  liveBoard,
  roomPing,
  roomsClientState,
  sendTheirWaitingOn,
  soundCalls,
  stackDelta,
  tableState,
  trackMatch,
  trackServer,
  useLiveBoardTest,
} from './LiveBoard.testing.ts';
import { createElement } from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { parseServerFrame, DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';
import { buttonsFrame, deltaFrame, promptFrame, weaklyFrame } from '../../../../packages/forge-wire/src/frames.testing.ts';
import { parseDck } from '@hadoku/carddata/dck';
import { deckFromDeckFile } from '@hadoku/deck';
import type { BoardPlayer, BoardView } from '../board-view.ts';
import { boardPlayer, boardView } from '../board-view.testing.ts';
import { LiveBoard } from './LiveBoard.tsx';
import { isWaitingForOpponent } from './waiting.ts';
import { tossSounds } from './live-report.ts';
import { END_UNSHOWN_MS } from './board-sound.ts';
import { endingSentence, gameOutcome, reasonLost, rematchOf } from './series/GameResultScreen.tsx';
import { choosingMulligan, currentAsk, type LiveMatch } from './match.ts';
import { FLIP_MS } from './CoinToss.tsx';
import { Stage } from '@hadoku/ui-shell/motion';
import { confirmAsk, connectReplay, deliver, fixtureFrames, startReplayServer, untilMatch } from './replay-server.ts';
import { currentRoute } from '@hadoku/game-ui/screens/route.ts';

useLiveBoardTest();

describe('R16 — Victory, Defeat or Draw, and how it ended (pure logic)', () => {
  const fakePlayer = (over: Partial<BoardPlayer> & Pick<BoardPlayer, 'id' | 'name'>): BoardPlayer => boardPlayer(over.id, { libraryCount: 40, ...over });
  const fakeView = (players: BoardPlayer[], gameOver = true): BoardView => boardView(players, { turn: 5, gameOver });
  const matchWithView = (view: BoardView | null, lost: LiveMatch['lost'] = null, endedBy: LiveMatch['endedBy'] = null): LiveMatch =>
    ({ view, losers: null, lost, endedBy }) as unknown as LiveMatch;

  it('the viewer lost, the opponent did not: Defeat', () => {
    const view = fakeView([
      fakePlayer({ id: 0, name: 'You', isViewer: true, hasLost: true, life: 0 }),
      fakePlayer({ id: 1, name: 'Them' }),
    ]);
    expect(gameOutcome(matchWithView(view))).toBe('defeat');
  });

  it('the opponent lost, the viewer did not: Victory', () => {
    const view = fakeView([
      fakePlayer({ id: 0, name: 'You', isViewer: true }),
      fakePlayer({ id: 1, name: 'Them', hasLost: true, life: 0 }),
    ]);
    expect(gameOutcome(matchWithView(view))).toBe('victory');
  });

  it('both lost, or neither: Draw', () => {
    const bothLost = fakeView([
      fakePlayer({ id: 0, name: 'You', isViewer: true, hasLost: true, life: 0 }),
      fakePlayer({ id: 1, name: 'Them', hasLost: true, life: 0 }),
    ]);
    expect(gameOutcome(matchWithView(bothLost))).toBe('draw');
    const neitherLost = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true }), fakePlayer({ id: 1, name: 'Them' })]);
    expect(gameOutcome(matchWithView(neitherLost))).toBe('draw');
  });

  it('null while the game is not over, and before any view exists', () => {
    const notOver = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true })], false);
    expect(gameOutcome(matchWithView(notOver))).toBeNull();
    expect(gameOutcome(matchWithView(null))).toBeNull();
  });

  it('reasonLost reads life, poison, decking and concede off facts already on BoardPlayer, in that priority', () => {
    expect(reasonLost(fakePlayer({ id: 0, name: 'A', life: 0 }))).toBe('life');
    expect(reasonLost(fakePlayer({ id: 0, name: 'A', life: 3, counters: [{ name: 'Poison', count: 10 }] }))).toBe('poison');
    expect(reasonLost(fakePlayer({ id: 0, name: 'A', life: 3, libraryCount: 0 }))).toBe('decking');
    expect(reasonLost(fakePlayer({ id: 0, name: 'A', life: 3, libraryCount: 12 }))).toBe('concede');
    // Life wins over poison when both happen to read true at once — checked first.
    expect(
      reasonLost(fakePlayer({ id: 0, name: 'A', life: 0, counters: [{ name: 'Poison', count: 10 }] })),
    ).toBe('life');
  });

  it('endingSentence names every loser by name and reason; null when nobody lost', () => {
    const view = fakeView([
      fakePlayer({ id: 0, name: 'You', isViewer: true, hasLost: true, life: 0 }),
      fakePlayer({ id: 1, name: 'Them' }),
    ]);
    expect(endingSentence(matchWithView(view), view)).toBe('You — life total reached 0');
    const nobody = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true })]);
    expect(endingSentence(matchWithView(nobody), nobody)).toBeNull();
  });

  it("endingSentence words Forge's own reason when the end notice carries one, over the board's guess", () => {
    const decked = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true, hasLost: true, libraryCount: 0 }), fakePlayer({ id: 1, name: 'Them' })]);
    expect(endingSentence(matchWithView(decked, new Map([[0, { player: 0, reason: 'Milled' }]])), decked)).toBe('You — had to draw from an empty library');
    // An empty library is not always why: an effect that ends the game names its card.
    expect(endingSentence(matchWithView(decked, new Map([[0, { player: 0, reason: 'SpellEffect', source: 'Door to Nothingness' }]])), decked)).toBe(
      'You — lost to Door to Nothingness',
    );
    expect(endingSentence(matchWithView(decked), decked), "without Forge's reason, the board's").toBe('You — had to draw from an empty library');
  });

  /**
   * The server ends a game whose chess clock ran out by conceding it for that seat (`Match.flag`), so
   * Forge's reason is `Conceded`. A loser whose clock reads zero ran out of time (the operator,
   * 2026-11-07, after rhomancer's game 2 read "conceded").
   */
  it('a loser whose chess clock reads zero is Out of Time, not conceded', () => {
    const view = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true, hasLost: true }), fakePlayer({ id: 1, name: 'Them' })]);
    const conceded = new Map([[0, { player: 0, reason: 'Conceded' }]]);
    const clocks = (mine: number) => new Map([[0, { ms: mine, running: false, at: 0 }], [1, { ms: 700_000, running: false, at: 0 }]]);
    const timed = { ...matchWithView(view, conceded), clockByPlayerId: clocks(0) } as LiveMatch;
    expect(endingSentence(timed, view)).toBe('You — Out of Time');
    const gaveUp = { ...matchWithView(view, conceded), clockByPlayerId: clocks(300_000) } as LiveMatch;
    expect(endingSentence(gaveUp, view), 'time left on the clock: a real concede').toBe('You — conceded');
    expect(endingSentence(matchWithView(view, conceded), view), 'no clock in the game').toBe('You — conceded');
  });

  // The operator, 2026-10-29: a game in progress for more than 8 hours is forced into a draw.
  it('a game the server called a draw after eight hours says so, and is a Draw for both seats', () => {
    // Forge's draw marks both players drawn, which `hasLost` reads as lost.
    const view = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true, hasLost: true }), fakePlayer({ id: 1, name: 'Them', hasLost: true })]);
    const drew = new Map([0, 1].map((player) => [player, { player, reason: 'IntentionalDraw' }]));
    const drawn = { ...matchWithView(view, drew, 'time-limit'), finished: true } as LiveMatch;
    expect(gameOutcome(drawn)).toBe('draw');
    expect(endingSentence(drawn, view)).toBe('The game ran for 8 hours and ended in a draw');
  });
});

describe('R16 — the result screen, drawn over the board', () => {
  const GAME_KEY = String(deltaKey(DELTA_TYPE.game, 1));
  const gameOverDelta = (seq: number, loserId: number) =>
    parseServerFrame(deltaFrame(seq, { [GAME_KEY]: { _type: DELTA_TYPE.game, _id: 1, GameOver: { t: 'bool', v: true } }, [String(deltaKey(DELTA_TYPE.player, loserId))]: { _type: DELTA_TYPE.player, _id: loserId, HasLost: { t: 'bool', v: true }, Life: { t: 'int', v: 0 } } }));

  it("Victory from Forge's finishGame alone, when the view's GameOver delta never comes (w35 R16, 2026-10-08)", async () => {
    // No GameOver delta ever arrives, so the result screen only shows once `useGameEnded`'s
    // END_UNSHOWN_MS fallback fires. Real timers would need END_UNSHOWN_MS (2s) of wall clock,
    // longer than waitFor's default budget on a fast host; advance the fake clock instead.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const loserId = m.view!.players.find((p) => !p.isViewer)!.id;
    // Forge's last flush carried only the loser's outcome: no `GameOver` on the game.
    const outcomeOnly = parseServerFrame(deltaFrame(m.view!.seq + 1, { [String(deltaKey(DELTA_TYPE.player, loserId))]: { _type: DELTA_TYPE.player, _id: loserId, HasLost: { t: 'bool', v: true } } }));
    s.send(outcomeOnly);
    await untilMatch(m, () => expect(m.view!.players.find((p) => p.id === loserId)!.hasLost).toBe(true));
    expect(queryByTestId('game-result'), 'the loser is drawn as lost, but nothing yet says the game is over').toBeNull();

    s.send(parseServerFrame({ kind: 'notify', method: 'finishGame' }));
    await untilMatch(m, () => expect(m.finished).toBe(true));
    act(() => {
      vi.advanceTimersByTime(END_UNSHOWN_MS);
    });
    await waitFor(() => expect(getByTestId('game-result').dataset.result).toBe('victory'));
    expect(getByTestId('game-result').textContent).toContain('Victory');
  });

  it('Victory from the end notice alone, when this view never caught up with the end (a concede during the deal)', async () => {
    // Same fallback as above: this view's `GameOver` delta never comes, only the notice.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { s, m, getByTestId } = await liveBoard();
    const loserId = m.view!.players.find((p) => !p.isViewer)!.id;
    expect(m.view!.players.some((p) => p.hasLost), 'nobody is drawn as lost').toBe(false);
    expect((getByTestId('live-concede') as HTMLButtonElement).disabled).toBe(false);

    s.send(parseServerFrame({ kind: 'notify', method: 'finishGame', losers: [loserId] }));
    await untilMatch(m, () => expect(m.finished).toBe(true));
    act(() => {
      vi.advanceTimersByTime(END_UNSHOWN_MS);
    });
    await waitFor(() => expect(getByTestId('game-result').dataset.result).toBe('victory'));
    expect(getByTestId('game-result').textContent).toContain('conceded');
    expect((getByTestId('live-concede') as HTMLButtonElement).disabled, 'a finished game cannot be conceded').toBe(true);
  });

  it("the end notice's own reason is the one the result screen words: a decked player had to draw", async () => {
    // Same fallback again: the notice carries the reason, but no `GameOver` delta ever shows it.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { s, m, getByTestId } = await liveBoard();
    const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
    s.send(parseServerFrame({ kind: 'notify', method: 'finishGame', losers: [viewerId], lost: [{ player: viewerId, reason: 'Milled' }] }));
    await untilMatch(m, () => expect(m.finished).toBe(true));
    act(() => {
      vi.advanceTimersByTime(END_UNSHOWN_MS);
    });
    await waitFor(() => expect(getByTestId('game-result').dataset.result).toBe('defeat'));
    expect(getByTestId('game-result').textContent).toContain('had to draw from an empty library');
  });

  it('Defeat, over the still-visible board, with no known room: Rematch has no table to ready at, Main menu goes to the lobby', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
    s.send(gameOverDelta(m.view!.seq + 1, viewerId));
    await untilMatch(m, () => expect(m.over).toBe(true));
    await untilBoardStill();

    await waitFor(() => expect(getByTestId('game-result').dataset.result).toBe('defeat'));
    expect(getByTestId('game-result').textContent).toContain('Defeat');
    expect(getByTestId('game-result').textContent).toContain('life total reached 0');
    // Over the board, which stays visible behind it (shape 4).
    expect(document.querySelector('.board'), 'the board is still drawn underneath').not.toBeNull();

    expect((getByTestId('game-result-rematch') as HTMLButtonElement).disabled).toBe(true);
    expect((getByTestId('game-result-room') as HTMLButtonElement).disabled, 'no room to go back to').toBe(true);

    fireEvent.click(getByTestId('game-result-menu'));
    expect(roomsClientState.leave, 'no room to leave').not.toHaveBeenCalled();
    await waitFor(() => expect(currentRoute()).toEqual({ kind: 'lobby' }));
  });

  /**
   * The end's last beats (`numbers.ts`'s views) run on real timers, and the result screen waits for them
   * (`useAfterTheBoard`); this waits on the board's own stage, with no deadline, so a `waitFor` after it covers
   * only the screen's own draw — on a loaded host the beats alone outlasted its second.
   */
  async function untilBoardStill(): Promise<void> {
    await act(() => new Promise<void>((resolve) => Stage.of(document.querySelector('.live'))!.whenStill(resolve)));
  }

  /** The outcome first, then Next opens the sideboard step (the operator, 2026-10-19). */
  async function toSideboard(getByTestId: (id: string) => HTMLElement): Promise<void> {
    fireEvent.click(await waitFor(() => getByTestId('game-result-next')));
  }

  /** A finished game in room `r-1`: the opponent lost, so the viewer sees Victory. */
  async function victoryInRoom() {
    const s = trackServer(await startReplayServer());
    const m = trackMatch(connectReplay(s));
    const utils = render(createElement(LiveBoard, { match: m, roomId: 'r-1' }));
    await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
    await deliver(s, m, fixtureFrames());
    await waitFor(() => expect(utils.getByTestId('live-turn-n').textContent).toBe('14'));

    const opponentId = m.view!.players.find((p) => !p.isViewer)!.id;
    s.send(gameOverDelta(m.view!.seq + 1, opponentId));
    await untilMatch(m, () => expect(m.over).toBe(true));
    await untilBoardStill();
    await waitFor(() => expect(utils.getByTestId('game-result').dataset.result).toBe('victory'));
    const rematch = () => utils.getByTestId('game-result-rematch') as HTMLButtonElement;
    const check = (you: boolean) =>
      utils.container.querySelector(`[data-testid="game-result-face"][data-you="${you}"] [data-testid="game-result-check"]`);
    return { ...utils, rematch, check };
  }

  it('Victory: Rematch readies me — a check over my face, nothing started — and pressing again stands me down', async () => {
    const { getByTestId, rematch, check } = await victoryInRoom();
    expect(getByTestId('game-result').textContent).toContain('Victory');
    await waitFor(() => expect(rematch().disabled, 'the table has answered').toBe(false));
    expect(check(true)).toBeNull();

    fireEvent.click(rematch());
    await waitFor(() => expect(check(true), 'my check').not.toBeNull());
    expect(tableState.ready, 'the press says it is a Rematch').toHaveBeenCalledWith('r-1', true, undefined, { rematch: true });
    expect(rematch().getAttribute('aria-pressed')).toBe('true');
    expect(rematch().hasAttribute('data-highlight'), 'my own press is not a highlight').toBe(false);
    expect(check(false), 'they have not pressed').toBeNull();
    expect(tableState.startRoom, 'one press starts nothing').not.toHaveBeenCalled();
    expect(globalThis.location.hash).not.toBe('#/match/m-next00000000');

    fireEvent.click(rematch());
    await waitFor(() => expect(check(true), 'pressed again: taken back').toBeNull());
    expect(tableState.ready).toHaveBeenLastCalledWith('r-1', false);
    expect(rematch().getAttribute('aria-pressed')).toBe('false');
  });

  it('the other player pressed first: their check, my button highlighted; my press starts the match once and walks me into it', async () => {
    tableState.other.ready = true;
    const { rematch, check, queryByTestId } = await victoryInRoom();
    await waitFor(() => expect(check(false), 'their check').not.toBeNull());
    expect(rematch().getAttribute('data-highlight')).toBe('true');

    fireEvent.click(rematch());
    await waitFor(() => expect(tableState.startRoom).toHaveBeenCalledTimes(1));
    expect(tableState.startRoom).toHaveBeenCalledWith('r-1');
    // The start's own answer is the way in: no second press.
    await waitFor(() => expect(globalThis.location.hash).toBe('#/match/m-next00000000'));
    expect(queryByTestId('game-result-enter'), 'no Enter game on the way').toBeNull();
  });

  it('a series a room change interrupted is not rematched: the table no longer lists this game', async () => {
    // The room's mode changed after this game: both stay seated (AF344), but the table's series is a fresh one.
    const series = { length: 1, wins: [0, 0], games: [], phase: 'seating' };
    roomsClientState.room = { settings: { handSmoothing: true }, mode: 'random', tables: [{ id: 't-1', players: [], matchId: null, series }], pod: null };
    tableState.phase = 'seating';
    const { rematch } = await victoryInRoom();
    expect(rematch().disabled, 'nothing of the interrupted series to rematch').toBe(true);
  });

  /* Two reads of the same thing in flight: the older answering last must not put the older state back (`latestReads`). */
  describe('a read a newer one overtook', () => {
    const release = async (held: (() => void)[], i: number): Promise<void> => {
      await act(async () => {
        held[i]!();
      });
    };

    it('the table: an older read answering last does not take back what the newer one showed', async () => {
      const { check } = await victoryInRoom();
      tableState.hold = true;
      tableState.other.ready = true;
      roomPing();
      await waitFor(() => expect(tableState.held).toHaveLength(1));
      tableState.other.ready = false;
      roomPing();
      await waitFor(() => expect(tableState.held).toHaveLength(2));

      await release(tableState.held, 1);
      expect(check(false), 'the newer read: they have not pressed').toBeNull();
      await release(tableState.held, 0);
      expect(check(false), 'the older read lands nothing').toBeNull();
    });

    it('the table: a read sent before my own Rematch answered is asked again, not landed', async () => {
      const { rematch, check } = await victoryInRoom();
      await waitFor(() => expect(rematch().disabled).toBe(false));
      tableState.hold = true;
      roomPing();
      await waitFor(() => expect(tableState.held).toHaveLength(1));
      fireEvent.click(rematch());
      await waitFor(() => expect(check(true), 'my check').not.toBeNull());

      tableState.hold = false;
      await release(tableState.held, 0);
      await waitFor(() => expect(check(true), 'the read from before my press does not take it back').not.toBeNull());
      expect(rematch().getAttribute('aria-pressed')).toBe('true');
    });

    it('the room: an older read answering last does not put the older room back', async () => {
      const series = { length: 3, wins: [2, 1], games: [], phase: 'done' };
      roomsClientState.room = { settings: { handSmoothing: true }, mode: null, tables: [{ id: 't-1', players: [], matchId: null, series }], pod: null };
      const { queryByTestId } = await victoryInRoom();
      await waitFor(() => expect(queryByTestId('game-result-rematch')).not.toBeNull());

      // Each table move makes the tick read the room again.
      roomsClientState.hold = true;
      tableState.other.ready = true;
      roomPing();
      await waitFor(() => expect(roomsClientState.held).toHaveLength(1));
      roomsClientState.room = { ...roomsClientState.room, mode: 'gauntlet' };
      tableState.other.ready = false;
      roomPing();
      await waitFor(() => expect(roomsClientState.held).toHaveLength(2));

      await release(roomsClientState.held, 1);
      await waitFor(() => expect(queryByTestId('game-result-rematch'), 'the newer room: a Gauntlet').toBeNull());
      await release(roomsClientState.held, 0);
      expect(queryByTestId('game-result-rematch'), 'the older room lands nothing').toBeNull();
    });
  });

  it("the other screen started the match: this one, up since before it, is walked into the room's new match", async () => {
    const { rematch, check, queryByTestId } = await victoryInRoom();
    await waitFor(() => expect(rematch().disabled).toBe(false));
    fireEvent.click(rematch());
    await waitFor(() => expect(check(true)).not.toBeNull());
    tableState.matchId = 'm-theirs000000';
    roomPing();
    await waitFor(() => expect(globalThis.location.hash).toBe('#/match/m-theirs000000'));
    expect(queryByTestId('game-result-enter'), 'no Enter game on the way').toBeNull();
  });

  it('a result screen opened on a game whose series already went on walks nobody: it draws the table’s own Enter game', async () => {
    tableState.matchId = 'm-newer0000000';
    const { getByTestId } = await victoryInRoom();
    const enter = await waitFor(() => getByTestId('game-result-enter'));
    expect(globalThis.location.hash, 'no walk: this screen never saw the game start').not.toBe('#/match/m-newer0000000');
    // The table's own Enter game, drawn as its page draws it.
    expect(enter.className).toBe('lobby__go');
    expect(enter.getAttribute('data-door')).toBe('enter');
    expect(enter.textContent).toBe('Enter game');
    fireEvent.click(enter);
    await waitFor(() => expect(globalThis.location.hash).toBe('#/match/m-newer0000000'));
  });

  it('the other player leaves: their check and my highlight go, and Rematch has nobody to agree with', async () => {
    tableState.other.ready = true;
    const { rematch, check } = await victoryInRoom();
    await waitFor(() => expect(check(false)).not.toBeNull());
    tableState.other = { ready: false, present: false };
    roomPing();
    await waitFor(() => expect(check(false), 'their check is gone').toBeNull());
    expect(rematch().hasAttribute('data-highlight')).toBe(false);
    expect(rematch().disabled).toBe(true);
  });

  it('a game played alone against the bot: Rematch readies the one seat, and a series that did not convert walks into the bot’s next game', async () => {
    tableState.other = { ready: false, present: false };
    const { rematch } = await victoryInRoom();
    await waitFor(() => expect(rematch().disabled).toBe(false));
    fireEvent.click(rematch());
    expect(tableState.ready, 'the press says it is a Rematch').toHaveBeenCalledWith('r-1', true, undefined, { rematch: true });
    await waitFor(() => expect(globalThis.location.hash).toBe('#/match/m-bot000000000'));
    expect(tableState.startVsBot, 'the start says it is a Rematch, so the bot keeps its deck').toHaveBeenCalledWith('r-1', undefined, { rematch: true });
  });

  it('Main menu leaves the room first, then goes to the lobby', async () => {
    const { getByTestId } = await victoryInRoom();
    fireEvent.click(getByTestId('game-result-menu'));
    await waitFor(() => expect(roomsClientState.leave).toHaveBeenCalledWith('r-1'));
    await waitFor(() => expect(currentRoute()).toEqual({ kind: 'lobby' }));
  });

  it('Back to room opens the room and changes nothing at its table: no leave, no ready, no start', async () => {
    const { getByTestId } = await victoryInRoom();
    const labels = Array.from(getByTestId('game-result').querySelectorAll('.confirm__actions button')).map((b) => b.textContent);
    expect(labels).toEqual(['Rematch', 'Back to room', 'Main menu']);
    fireEvent.click(getByTestId('game-result-room'));
    await waitFor(() => expect(currentRoute()).toEqual({ kind: 'room', roomId: 'r-1' }));
    expect(roomsClientState.leave).not.toHaveBeenCalled();
    expect(tableState.ready).not.toHaveBeenCalled();
    expect(tableState.startRoom).not.toHaveBeenCalled();
  });

  it('Draw: both players hasLost — neither Victory nor Defeat', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
    const opponentId = m.view!.players.find((p) => !p.isViewer)!.id;
    s.send(
      parseServerFrame(deltaFrame(m.view!.seq + 1, { [GAME_KEY]: { _type: DELTA_TYPE.game, _id: 1, GameOver: { t: 'bool', v: true } }, [String(deltaKey(DELTA_TYPE.player, viewerId))]: { _type: DELTA_TYPE.player, _id: viewerId, HasLost: { t: 'bool', v: true } }, [String(deltaKey(DELTA_TYPE.player, opponentId))]: { _type: DELTA_TYPE.player, _id: opponentId, HasLost: { t: 'bool', v: true } } })),
    );
    await untilMatch(m, () => expect(m.over).toBe(true));
    await untilBoardStill();
    await waitFor(() => expect(getByTestId('game-result').dataset.result).toBe('draw'));
    expect(getByTestId('game-result').textContent).toContain('Draw');
  });

  /* ── wave 72 §Q.3/§Q.4: series on screen, and the sideboard step ────────── */

  describe('series on screen (wave 72 §Q)', () => {
    it('between the games of a series that does not sideboard, the button reads "Next game"', async () => {
      // The table read says `between` too: a room and table that disagree are drawn only after
      // RESULT_SETTLE_MS gives up waiting for them, and that is not the screen this case is about.
      tableState.phase = 'between';
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 3, wins: [1, 0], games: [], phase: 'between' } }],
        pod: null,
      };
      const { rematch } = await victoryInRoom();
      await waitFor(() => expect(rematch().textContent).toBe('Next game'));
    });

    it.each([
      ['a person', false],
      ['the AI', true],
    ])('Next game between the games of a series whose next game is set up in the room goes back to the room, and starts nothing (against %s)', async (_who, alone) => {
      if (alone) tableState.other = { ready: false, present: false };
      tableState.phase = 'between';
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 3, wins: [1, 0], games: [], phase: 'between' } }],
        pod: null,
      };
      const { rematch } = await victoryInRoom();
      await waitFor(() => expect(rematch().textContent).toBe('Next game'));
      await waitFor(() => expect(rematch().disabled).toBe(false));
      globalThis.location.hash = '#/match/m-1';
      fireEvent.click(rematch());
      await waitFor(() => expect(currentRoute()).toEqual({ kind: 'room', roomId: 'r-1' }));
      expect(tableState.ready).not.toHaveBeenCalled();
      expect(tableState.startRoom).not.toHaveBeenCalled();
      expect(tableState.startVsBot).not.toHaveBeenCalled();
    });

    it('a finished Bo3 reads "Rematch"', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 3, wins: [2, 0], games: [], phase: 'done' } }],
        pod: null,
      };
      const { rematch } = await victoryInRoom();
      await waitFor(() => expect(rematch().textContent).toBe('Rematch'));
    });

    it('a pod room has no Rematch at all — Back to room already opens the pod', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 3, wins: [0, 0], games: [], phase: 'done' } }],
        pod: { phase: 'rounds', seats: [], round: 1, rounds: 2, results: [], standings: [], pairings: [], bye: null, drafters: [], built: [] },
      };
      const { queryByTestId, getByTestId } = await victoryInRoom();
      await waitFor(() => expect(getByTestId('game-result-room')).toBeTruthy());
      expect(queryByTestId('game-result-rematch')).toBeNull();
    });

    /**
     * The agreeing press, with sideboarding on: the server begins the step and
     * spends both Readys in the same `POST …/ready` (`routes.ts`), so its
     * answer reads both seats unready. The screen must take that as "the step
     * has begun": no second press, no start, and a sideboard Ready that reads
     * unpressed, never "Waiting for the other player…".
     */
    it('Rematch that begins sideboarding: the answer reads both unready — no re-press, no start, the step opens unpressed', async () => {
      const sideboardingRoom = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      roomsClientState.room = {
        ...sideboardingRoom,
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [1, 0], games: [], phase: 'done' } }],
      };
      tableState.other.ready = true;
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n60 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      tableState.ready.mockImplementationOnce(() => {
        tableState.me.ready = false;
        tableState.other.ready = false;
        roomsClientState.room = sideboardingRoom;
      });
      const { getByTestId, rematch } = await victoryInRoom();
      await waitFor(() => expect(rematch().disabled).toBe(false));
      fireEvent.click(rematch());
      await waitFor(() => expect(tableState.ready).toHaveBeenCalledWith('r-1', true, 't-1', { rematch: true }));
      roomPing();
      await toSideboard(getByTestId);
      const ready = await waitFor(() => getByTestId('sideboard-ready'));
      expect(ready.getAttribute('aria-pressed')).toBe('false');
      expect(ready.textContent).toContain('Ready');
      expect(ready.textContent).not.toContain('✓');
      roomPing();
      await waitFor(() => expect(getByTestId('sideboard-ready')).toBeTruthy());
      expect(tableState.ready).toHaveBeenCalledTimes(1);
      expect(tableState.startRoom).not.toHaveBeenCalled();
    });

    /**
     * Claw run 39093583786: bob's screen never read alice's press (it landed
     * between two of his table reads), so his own agreeing press took the
     * table from "nobody ready" to "nobody ready" — the agreement spends both
     * Readys. Only the table's `phase` moved, and the screen must still notice
     * and read the room, or the sideboard step never opens for him.
     */
    it('Rematch that begins sideboarding when the other press was never seen: the phase alone opens the step', async () => {
      const sideboardingRoom = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      roomsClientState.room = {
        ...sideboardingRoom,
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [1, 0], games: [], phase: 'done' } }],
      };
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n60 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      tableState.ready.mockImplementationOnce(() => {
        tableState.me.ready = false;
        tableState.phase = 'sideboarding';
        roomsClientState.room = sideboardingRoom;
      });
      const { getByTestId, rematch } = await victoryInRoom();
      await waitFor(() => expect(rematch().disabled).toBe(false));
      fireEvent.click(rematch());
      await waitFor(() => expect(tableState.ready).toHaveBeenCalledWith('r-1', true, 't-1', { rematch: true }));
      roomPing();
      await toSideboard(getByTestId);
      await waitFor(() => expect(getByTestId('sideboard-step')).toBeTruthy());
      expect(tableState.startRoom).not.toHaveBeenCalled();
    });

    it('a pod of one has no Next game once its series is over — Back to room, to the standings', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 3, wins: [2, 0], games: [], phase: 'done' } }],
        pod: { phase: 'done', seats: [], round: 1, rounds: 1, results: [], standings: [], pairings: [], bye: null, built: [] },
      };
      tableState.other = { ready: false, present: false };
      const { getByTestId, queryByTestId } = await victoryInRoom();
      await waitFor(() => expect(getByTestId('game-result-room')).toBeTruthy());
      expect(queryByTestId('game-result-rematch')).toBeNull();
      expect(queryByTestId('game-result-next')).toBeNull();
      expect(tableState.startVsBot).not.toHaveBeenCalled();
      // A match that is over: the lit way on is the room, and nothing carries me there.
      await waitFor(() => expect(getByTestId('game-result-room').getAttribute('data-highlight')).toBe('true'));
      expect(getByTestId('game-result-menu').hasAttribute('data-highlight')).toBe(false);
      expect(currentRoute().kind, 'the result stays until I press').not.toBe('room');
      fireEvent.click(getByTestId('game-result-room'));
      expect(currentRoute()).toEqual({ kind: 'room', roomId: 'r-1' });
    });

    it.each([
      ['a person', false],
      ['the AI', true],
    ])('a decided Gauntlet has no Rematch — Back to room, where a new one is set up (against %s)', async (_who, alone) => {
      if (alone) tableState.other = { ready: false, present: false };
      tableState.phase = 'done';
      roomsClientState.room = {
        settings: { handSmoothing: true },
        mode: 'gauntlet',
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 3, wins: [2, 1], games: [], phase: 'done' } }],
        pod: null,
      };
      const { getByTestId, queryByTestId } = await victoryInRoom();
      await waitFor(() => expect(getByTestId('game-result-room')).toBeTruthy());
      expect(queryByTestId('game-result-rematch')).toBeNull();
      expect(tableState.startVsBot).not.toHaveBeenCalled();
      expect(tableState.ready).not.toHaveBeenCalled();
    });

    it('against the AI, my sideboard Ready alone starts the next game — the bot’s, not a two-player start', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 3, wins: [0, 1], games: [], phase: 'sideboarding' } }],
        pod: { phase: 'rounds', seats: [], round: 1, rounds: 1, results: [], standings: [], pairings: [], bye: null, built: [] },
      };
      tableState.phase = 'sideboarding';
      tableState.other = { ready: false, present: false };
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n40 Island\n[Sideboard]\n' }, rules: { kind: 'draft', draftId: 'r-1' } } };
      const { getByTestId } = await victoryInRoom();
      await toSideboard(getByTestId);
      await waitFor(() => expect(getByTestId('sideboard-step')).toBeTruthy());
      expect(tableState.startVsBot).not.toHaveBeenCalled();
      fireEvent.click(getByTestId('sideboard-ready'));
      await waitFor(() => expect(tableState.ready).toHaveBeenCalledWith('r-1', true, 't-1'));
      roomPing(); // the server's push of my own write
      await waitFor(() => expect(tableState.startVsBot).toHaveBeenCalledWith('r-1', 't-1'));
      expect(tableState.startRoom).not.toHaveBeenCalled();
    });

    /**
     * The operator's pod (2026-10-19) and claw run 39207516746: the first room
     * read was taken before the game was recorded — it still said `playing`
     * while the table already said `sideboarding` — so the sideboard step never
     * opened and Back to room was all there was. Now nothing is drawn until the
     * two agree, and a room read that is behind the table is taken again.
     */
    it('a room read from before the game was recorded is read again, and nothing shows until it agrees with the table', async () => {
      const s = trackServer(await startReplayServer());
      const pod = { phase: 'rounds', seats: [], round: 1, rounds: 1, results: [], standings: [], pairings: [], bye: null, drafters: [], built: [] };
      const settings = { handSmoothing: true };
      // Before the game is recorded: the match is still the table's live game.
      roomsClientState.room = { settings, pod, tables: [{ id: 't-1', players: [], matchId: s.matchId, series: { length: 3, wins: [0, 0], games: [], phase: 'playing' } }] };
      // Two reads still from before; the one after that finds it recorded.
      roomsClientState.afterGet = () => {
        if (roomsClientState.gets < 2) return;
        roomsClientState.room = { settings, pod, tables: [{ id: 't-1', players: [], matchId: null, series: { length: 3, wins: [0, 1], games: [{ matchId: s.matchId, winner: 1 }], phase: 'sideboarding' } }] };
        roomsClientState.afterGet = null;
      };
      tableState.phase = 'sideboarding';
      tableState.other = { ready: false, present: false };
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n40 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      const m = trackMatch(connectReplay(s));
      const shown: string[] = [];
      const utils = render(createElement(LiveBoard, { match: m, roomId: 'r-1' }));
      const observer = new MutationObserver(() => {
        if (utils.queryByTestId('sideboard-loading') !== null) shown.push('sideboard-loading');
        else if (utils.queryByTestId('game-result-room') !== null && utils.queryByTestId('sideboard-step') === null && utils.queryByTestId('game-result-next') === null) shown.push('back-to-room-alone');
        if (utils.queryByTestId('game-result-rematch') !== null) shown.push('rematch');
      });
      observer.observe(utils.container, { childList: true, subtree: true });
      await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
      await deliver(s, m, fixtureFrames());
      await waitFor(() => expect(utils.getByTestId('live-turn-n').textContent).toBe('14'));
      s.send(gameOverDelta(m.view!.seq + 1, m.view!.players.find((p) => !p.isViewer)!.id));
      await untilMatch(m, () => expect(m.over).toBe(true));
      await waitFor(() => expect(roomsClientState.gets).toBe(2));
      // Both reads so far are behind the table: nothing is drawn yet.
      expect(utils.queryByTestId('game-result')).toBeNull();
      // The next tick of the room (another seat's write, the fallback timer)
      // reads the table, sees the room behind it, and reads the room again.
      roomPing();
      await toSideboard(utils.getByTestId);
      await waitFor(() => expect(utils.getByTestId('sideboard-step')).toBeTruthy(), { timeout: 3_000 });
      observer.disconnect();
      expect(roomsClientState.gets).toBeGreaterThanOrEqual(2);
      // It opened on the outcome with Next, then the step: no Back-to-room-only screen, no Rematch, first.
      expect(shown).toEqual([]);
    });

    // The operator, 2026-10-19: "victory screen should show when winning a match in pod … let the player click 'next'".
    it('between games, shows the outcome first, and Next opens the sideboard step', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 3, wins: [1, 0], games: [], phase: 'sideboarding' } }],
        pod: { phase: 'rounds', seats: [], round: 1, rounds: 2, results: [], standings: [], pairings: [], bye: null, built: [] },
      };
      tableState.phase = 'sideboarding';
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n40 Island\n[Sideboard]\n' }, rules: { kind: 'draft', draftId: 'r-1' } } };
      const { getByTestId, queryByTestId } = await victoryInRoom();
      const next = await waitFor(() => getByTestId('game-result-next'));
      expect(getByTestId('game-result').dataset['result']).toBe('victory');
      expect(queryByTestId('sideboard-step')).toBeNull();
      expect(queryByTestId('game-result-rematch')).toBeNull();
      fireEvent.click(next);
      await waitFor(() => expect(getByTestId('sideboard-step')).toBeTruthy());
    });

    it('mounting the sideboard step sends no ready request — the server already began it with nobody ready', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      tableState.phase = 'sideboarding';
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n60 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      const { getByTestId } = await victoryInRoom();
      await toSideboard(getByTestId);
      await waitFor(() => expect(getByTestId('sideboard-ready')).toBeTruthy());
      roomPing();
      await waitFor(() => expect(getByTestId('sideboard-ready')).toBeTruthy());
      expect(tableState.ready).not.toHaveBeenCalled();
    });

    it('a drafted 75 sideboards with the basics counters and a floor of 40; a constructed one with neither', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      tableState.phase = 'sideboarding';
      tableState.me = {
        ready: false,
        present: true,
        choice: { deck: { dck: '[Main]\n23 Lightning Bolt\n17 Mountain\n[Sideboard]\n2 Abrade\n' }, rules: { kind: 'draft', draftId: 'pod-1' } },
      };
      const { getByTestId } = await victoryInRoom();
      await toSideboard(getByTestId);
      await waitFor(() => expect(getByTestId('sideboard-ready')).toBeTruthy());
      expect(getByTestId('sideboard-step').querySelector('[data-testid="basics"]'), 'basics are free on a drafted pool').not.toBeNull();
      expect(getByTestId('basic-Mountain-count').textContent).toBe('17');
      fireEvent.click(getByTestId('basic-Mountain-less'));
      expect(getByTestId('deck-meter').textContent).toBe('39/40');
    });

    it('a constructed 75 has no basics counters on its sideboard step', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      tableState.phase = 'sideboarding';
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n60 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      const { getByTestId } = await victoryInRoom();
      await toSideboard(getByTestId);
      await waitFor(() => expect(getByTestId('sideboard-ready')).toBeTruthy());
      expect(getByTestId('sideboard-step').querySelector('[data-testid="basics"]')).toBeNull();
    });

    it('both Ready on the sideboard step: the other seat readied first, mine completes the agreement and starts the next game on this table', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      tableState.phase = 'sideboarding';
      tableState.other.ready = true;
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n60 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      const { getByTestId } = await victoryInRoom();
      await toSideboard(getByTestId);
      await waitFor(() => expect(getByTestId('sideboard-step')).toBeTruthy());
      expect(tableState.startRoom).not.toHaveBeenCalled();
      fireEvent.click(getByTestId('sideboard-ready'));
      await waitFor(() => expect(tableState.ready).toHaveBeenCalledWith('r-1', true, 't-1'));
      roomPing(); // the server's push of my own write
      await waitFor(() => expect(tableState.startRoom).toHaveBeenCalledWith('r-1', 't-1'));
      // The operator, 2026-12-17: "when i click ready, it should take me into the game immediately if my opponent is also ready".
      await waitFor(() => expect(globalThis.location.hash).toBe('#/match/m-next00000000'));
    });

    it('my Ready on the sideboard step with the other seat still sideboarding takes me to the room, which carries me in', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      tableState.phase = 'sideboarding';
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n60 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      const { getByTestId } = await victoryInRoom();
      await toSideboard(getByTestId);
      await waitFor(() => expect(getByTestId('sideboard-step')).toBeTruthy());
      fireEvent.click(getByTestId('sideboard-ready'));
      await waitFor(() => expect(tableState.ready).toHaveBeenCalledWith('r-1', true, 't-1'));
      await waitFor(() => expect(currentRoute()).toEqual({ kind: 'room', roomId: 'r-1' }));
      expect(tableState.startRoom, 'nothing to start until the other seat is ready').not.toHaveBeenCalled();
    });

    /**
     * A real-Forge run found `sideboard-ready` below the fold at 1280×800:
     * `.confirm`'s dialog sizes to its content, and the full editor's card
     * grids are easily taller than the window. The fix (`deckEditor.css`'s
     * own note) is a bounded box with ONE scrolling part; this pins down
     * the structure that makes it work — `sideboard-ready` a SIBLING of the
     * scroller, never a descendant of it, so capping the scroller's height
     * can never also hide the button inside it.
     */
    it('Ready sits OUTSIDE the editor’s scrolling areas, in the deck’s own bar (the fix for the below-the-fold defect)', async () => {
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      tableState.phase = 'sideboarding';
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n60 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      const { getByTestId } = await victoryInRoom();
      await toSideboard(getByTestId);
      const ready = await waitFor(() => getByTestId('sideboard-ready'));
      const step = getByTestId('sideboard-step');
      for (const scroller of [getByTestId('side-grid'), getByTestId('main-grid')]) {
        expect(step.contains(scroller), 'the step holds the editor’s scrolling areas').toBe(true);
        expect(scroller.contains(ready), 'Ready is not inside one').toBe(false);
      }
      expect(ready.closest('.deck-editor__bar'), 'Ready is in the deck’s bar, which never scrolls').not.toBeNull();
    });

    it('the sideboard editor: Ready submits the current 75 through PUT …/deck, then readies — an unchanged deck is a valid submission', async () => {
      const dck = '[Main]\n4 Lightning Bolt\n56 Island\n[Sideboard]\n2 Abrade\n';
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      tableState.phase = 'sideboarding';
      tableState.me = { ready: false, present: true, choice: { deck: { dck }, rules: CONSTRUCTED_RULES } };
      const { getByTestId, queryByTestId } = await victoryInRoom();
      // No Rematch press: the step opens on its own once `phase` says so.
      await toSideboard(getByTestId);
      await waitFor(() => expect(getByTestId('sideboard-step')).toBeTruthy());
      expect(queryByTestId('game-result-rematch'), 'the editor replaces the button, not beside it').toBeNull();

      fireEvent.click(getByTestId('sideboard-ready'));
      await waitFor(() => expect(tableState.ready).toHaveBeenCalledWith('r-1', true, 't-1'));
      expect(tableState.loadDeck).toHaveBeenCalledTimes(1);
      const [calledRoomId, sent] = tableState.loadDeck.mock.calls[0]!;
      expect(calledRoomId).toBe('r-1');
      const roundTripped = deckFromDeckFile(parseDck((sent as { dck: string }).dck));
      expect(roundTripped.main.find((e) => e.card.name === 'Lightning Bolt')?.count).toBe(4);
      expect(roundTripped.main.find((e) => e.card.name === 'Island')?.count).toBe(56);
      expect(roundTripped.sideboard.find((e) => e.card.name === 'Abrade')?.count).toBe(2);
      await waitFor(() => expect(getByTestId('sideboard-ready').getAttribute('aria-pressed')).toBe('true'));
    });

    it('a 409 from the server’s 75 check shows its own sentence', async () => {
      tableState.loadDeckRefusal = 'during sideboarding you may only move cards between your main deck and sideboard';
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [{ id: 't-1', players: [], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'sideboarding' } }],
        pod: null,
      };
      tableState.phase = 'sideboarding';
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n60 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      const { getByTestId } = await victoryInRoom();
      await toSideboard(getByTestId);
      await waitFor(() => expect(getByTestId('sideboard-step')).toBeTruthy());

      fireEvent.click(getByTestId('sideboard-ready'));
      await waitFor(() => expect(getByTestId('sideboard-refusal').textContent).toBe(tableState.loadDeckRefusal));
      // No ready at all is sent once `loadDeck` itself refused.
      expect(tableState.ready).not.toHaveBeenCalled();
    });

    /**
     * A pod room holds several tables (wave 72 §P); this match's OWN table
     * can be any of them, never assumed to be `tables[0]`. Built directly
     * (not through `victoryInRoom`, which always addresses `'r-1'`'s single
     * table) because the room has to be set up with the real match id this
     * screen is showing BEFORE it is rendered: `findMyTable` matches a
     * table by `series.games[].matchId` — the shape a game reaches it in
     * once it has actually ended (`recordGameResult` clears `table.matchId`
     * at that same moment, wave 72 §P's eager series).
     */
    it('a room with several tables: the sideboard step addresses THIS match’s own table, never tables[0]', async () => {
      const s = trackServer(await startReplayServer());
      const m = trackMatch(connectReplay(s));
      roomsClientState.room = {
        settings: { handSmoothing: true },
        tables: [
          {
            id: 't-other0000',
            players: [],
            matchId: null,
            series: { length: 3, wins: [2, 0], games: [{ matchId: 'm-someoneelse', winner: 0 }], phase: 'done' },
          },
          {
            id: 't-mine00000',
            players: [],
            matchId: null,
            series: { length: 3, wins: [0, 1], games: [{ matchId: s.matchId, winner: 1 }], phase: 'sideboarding' },
          },
        ],
        pod: { phase: 'rounds', seats: [], round: 1, rounds: 1, results: [], standings: [], pairings: [], bye: null, drafters: [], built: [] },
      };
      tableState.phase = 'sideboarding';
      tableState.me = { ready: false, present: true, choice: { deck: { dck: '[Main]\n60 Island\n[Sideboard]\n' }, rules: CONSTRUCTED_RULES } };
      const utils = render(createElement(LiveBoard, { match: m, roomId: 'r-1' }));
      await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
      await deliver(s, m, fixtureFrames());
      await waitFor(() => expect(utils.getByTestId('live-turn-n').textContent).toBe('14'));
      const opponentId = m.view!.players.find((p) => !p.isViewer)!.id;
      s.send(gameOverDelta(m.view!.seq + 1, opponentId));
      await untilMatch(m, () => expect(m.over).toBe(true));
      await untilBoardStill();
      await toSideboard(utils.getByTestId);
      await waitFor(() => expect(utils.getByTestId('sideboard-step')).toBeTruthy());

      fireEvent.click(utils.getByTestId('sideboard-ready'));
      await waitFor(() => expect(tableState.ready).toHaveBeenCalledWith('r-1', true, 't-mine00000'));
      expect(tableState.loadDeck).toHaveBeenCalledWith('r-1', { dck: expect.any(String) }, 't-mine00000');
    });
  });
});

/*
 * ── Wave 36 lane L ──────────────────────────────────────────────────────
 */

describe('a match that ends with no result (its JVM died, the server stopping) says so, and leaves nothing open', () => {
  const ENDED = { kind: 'notify', method: 'showErrorDialog', title: 'Match ended', message: 'Forge stopped, and this match cannot continue: the JVM exited (signal SIGKILL).', matchEnded: true };

  it('draws the server’s words with the ways off the match, and drops the open prompt', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 'fx-open',
        method: 'getAbilityToPlay',
        hostCard: { kind: 'card', id: mine[0]! },
        abilities: [
          { kind: 'spellAbility', id: 9001, label: '{T}: Add {R}.' },
          { kind: 'spellAbility', id: 9002, label: '{2}, Sacrifice Pyrite Spellbomb: Draw a card.' },
        ],
        triggerEvent: null,
      }),
    );
    await waitFor(() => expect(getByTestId('live-prompt').dataset.method).toBe('getAbilityToPlay'));

    s.send(parseServerFrame(ENDED));
    const notice = await waitFor(() => getByTestId('match-ended'));
    expect(notice.querySelector('h2')!.textContent).toBe('Match ended');
    expect(notice.textContent).toContain(ENDED.message);
    expect([...notice.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Back to room', 'Main menu']);
    expect(queryByTestId('live-prompt'), 'nothing left to answer').toBeNull();
    expect(currentAsk(m)).toBeNull();
    expect(queryByTestId('game-result'), 'no game result: the game did not finish').toBeNull();
    expect((getByTestId('live-concede') as HTMLButtonElement).disabled).toBe(true);
  });

  it('drops the line that says the other player is deciding', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    await sendTheirWaitingOn(s, m, { method: 'getChoices', hostCard: null });
    await waitFor(() => getByTestId('live-waiting-pop'));
    s.send(parseServerFrame(ENDED));
    await waitFor(() => getByTestId('match-ended'));
    expect(queryByTestId('live-waiting-pop'), 'nobody is deciding anything').toBeNull();
    expect(isWaitingForOpponent(m)).toBe(false);
  });

  it('a game that finished keeps its result screen, even when the server stops after it', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    s.send(parseServerFrame({ kind: 'notify', method: 'finishGame', losers: [m.view!.players.find((p) => !p.isViewer)!.id] }));
    s.send(parseServerFrame({ ...ENDED, message: 'The server is restarting for a deploy.' }));
    await untilMatch(m, () => expect(m.ended).not.toBeNull());
    await waitFor(() => expect(getByTestId('game-result').dataset.result).toBe('victory'), { timeout: END_UNSHOWN_MS + 2000 });
    expect(queryByTestId('match-ended')).toBeNull();
  });
});

describe('T2 — a calm "waiting for the other player"', () => {
  it('shows the server’s own fact — a verb, and the host card’s name when the ask has one', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const theirName = m.view!.players.find((p) => !p.isViewer)!.name;
    await sendTheirWaitingOn(s, m, { method: 'getChoices', hostCard: 'Thirst for Knowledge' });
    const waiting = await waitFor(() => getByTestId('live-waiting-pop'));
    expect(waiting.textContent).toBe(`Waiting for ${theirName} to choose cards for Thirst for Knowledge…`);
    expect(isWaitingForOpponent(m)).toBe(true);
  });

  // PF-24: about half a game is spent waiting; with no stack card to step clear of, the pop lays nothing out.
  it('measures nothing while it waits over an empty stack', async () => {
    const { s, m, getByTestId } = await liveBoard();
    await sendTheirWaitingOn(s, m, { method: 'getChoices', hostCard: 'Thirst for Knowledge' });
    const waiting = await waitFor(() => getByTestId('live-waiting-pop'));
    const root = waiting.closest('.live')!;
    // The fixture's game has spells on the stack: their marks go, so the pop finds the stack empty.
    for (const el of root.querySelectorAll('[data-stack-id]')) el.removeAttribute('data-stack-id');
    let reads = 0;
    const real = Element.prototype.getBoundingClientRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === waiting || this === root) reads += 1;
      return real.call(this);
    });
    onTestFinished(() => spy.mockRestore());
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(reads, 'layout reads by the waiting pop in 1.1 s').toBe(0);
  });

  // Its host (`QuestionHost`) keeps every centred question clear of the stack; the pop has no step-aside of its own.
  it('the waiting pop never moves itself', async () => {
    const { s, m, container, getByTestId } = await liveBoard();
    const root = container.querySelector<HTMLElement>('.live')!;
    const card = document.createElement('div');
    card.setAttribute('data-stack-id', '9101');
    root.append(card);
    const box = (left: number, top: number, w: number, h: number): DOMRect => new DOMRect(left, top, w, h);
    const real = Element.prototype.getBoundingClientRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === root) return box(0, 0, 1600, 900);
      if (this === card) return box(860, 390, 120, 170);
      if (this.getAttribute('data-testid') === 'live-waiting-pop') return box(900, 540, 420, 44);
      return real.call(this);
    });
    onTestFinished(() => spy.mockRestore());
    await sendTheirWaitingOn(s, m, { method: 'getChoices', hostCard: 'Thirst for Knowledge' });
    const waiting = await waitFor(() => getByTestId('live-waiting-pop'));
    // Longer than the old step-aside's 250 ms look, so a look it took would show.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(waiting.style.translate, 'the pop over a stack card carries no offset of its own').toBe('');
  });

  // The rejoin audit, 2026-10-19: a player who closed the tab left the other reading "is choosing…".
  it('says the other player is gone, whatever they were doing, and drops it when they are back', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId },
      { seat: 1, claimed: true, playerId: them.id, name: them.name, away: true },
    ]);
    const waiting = await waitFor(() => getByTestId('live-waiting-pop'));
    expect(waiting.textContent).toBe(`Waiting for ${them.name} to reconnect…`);
    expect(isWaitingForOpponent(m)).toBe(true);
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId },
      { seat: 1, claimed: true, playerId: them.id, name: them.name },
    ]);
    await waitFor(() => expect(queryByTestId('live-waiting-pop')).toBeNull());
  });

  // AE17: "both players should see the coinflip" — the loser draws the coin landed on the winner,
  // never the sentence; the winner draws the coin beside their own Play/Draw question.
  it('the coin toss: the LOSER draws the coin landed on the winner’s face and name, and no "Waiting for…" sentence', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId, coinToss: { winner: 1, at: Date.now() } },
      { seat: 1, claimed: true, playerId: them.id, name: them.name, avatarId: 'herald', coinToss: { winner: 1, at: Date.now() } },
    ]);
    await untilMatch(m, () => expect(m.coinToss?.winner).toBe(1));
    // This fixture is mid-game (turn 14): a toss arriving now is a rejoin's, and stays silent.
    expect(soundCalls.map((e) => e.role)).not.toContain('g.game-start');
    const coin = await waitFor(() => getByTestId('coin-toss'));
    expect(coin.getAttribute('data-winner')).toBe('1');
    expect(coin.querySelector('.coin-toss__name')?.textContent).toBe(them.name);
    expect(coin.querySelector('.coin-toss__face--front .coin-toss__avatar'), 'the winner’s own face on the coin').not.toBeNull();
    expect(coin.querySelector('.coin-toss__face--back .coin-toss__mark'), 'the loser’s side is a face too, not a blank disc').not.toBeNull();
    expect(queryByTestId('live-waiting-pop'), 'no sentence while the coin is up').toBeNull();
    expect(coin.textContent).not.toContain('Waiting');
    // Withdrawn: the sentence is back for whatever the other seat decides next.
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId },
      { seat: 1, claimed: true, playerId: them.id, name: them.name, avatarId: 'herald' },
    ]);
    await untilMatch(m, () => expect(m.coinToss).toBeNull());
    expect(queryByTestId('coin-toss')).toBeNull();
  });

  it('the coin toss sounds Game start only in the pregame and only while it is fresh', () => {
    const now = 1_000_000;
    expect(tossSounds(now - 500, 0, now)).toBe(true);
    expect(tossSounds(now - 500, -1, now), 'no turn yet is the pregame too').toBe(true);
    expect(tossSounds(null, 0, now)).toBe(false);
    expect(tossSounds(now - 500, 1, now), 'the game has started').toBe(false);
    expect(tossSounds(now - 60_000, 0, now), 'a rejoin finds an old toss').toBe(false);
  });

  it('the coin toss: the WINNER sees the coin flip first, and their Play/Draw question once it lands', async () => {
    // The operator, 2026-10-11: "can we make it so the cointoss finishes before showing the prompt of who goes first?"
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    s.send(
      parseServerFrame(promptFrame('Seat 1, you have won the coin toss.\n\nPlay or draw?')),
    );
    s.send(parseServerFrame(buttonsFrame({ label1: 'Play', label2: 'Draw' })));
    // The toss is stamped on a stopped clock. The coin reads `Date.now()` against its stamp once, as it
    // mounts (`useCoinFlipping`), so it is in the air then however long the frame took to arrive, and
    // its own timer lands it `FLIP_MS` later.
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId, coinToss: { winner: 0, at: Date.now() } },
      { seat: 1, claimed: true, playerId: null, coinToss: { winner: 0, at: Date.now() } },
    ]);
    await untilMatch(m, () => expect(m.coinToss?.winner).toBe(0));
    const host = await waitFor(() => getByTestId('live-play-or-draw-host'));
    expect(host.querySelector('[data-testid="coin-toss"]')?.getAttribute('data-winner')).toBe('0');
    expect(queryByTestId('live-play-or-draw-play'), 'no question while the coin is in the air').toBeNull();
    await waitFor(() => expect(getByTestId('live-play-or-draw-play').textContent).toBe('Play'), { timeout: FLIP_MS + 2_000 });
    expect(host.querySelector('[data-testid="coin-toss"]'), 'the landed coin stays beside the question').not.toBeNull();
  }, FLIP_MS + 10_000);

  it('the coin toss: a toss already landed (a reload, a late joiner) shows the Play/Draw question at once', async () => {
    const { s, m, getByTestId } = await liveBoard();
    s.send(
      parseServerFrame(promptFrame('Seat 1, you have won the coin toss.\n\nPlay or draw?')),
    );
    s.send(parseServerFrame(buttonsFrame({ label1: 'Play', label2: 'Draw' })));
    const at = Date.now() - FLIP_MS - 1_000;
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId, coinToss: { winner: 0, at } },
      { seat: 1, claimed: true, playerId: null, coinToss: { winner: 0, at } },
    ]);
    await untilMatch(m, () => expect(m.coinToss?.winner).toBe(0));
    expect((await waitFor(() => getByTestId('live-play-or-draw-play'))).textContent).toBe('Play');
    expect(getByTestId('live-play-or-draw').textContent, 'a real toss keeps Forge’s own line').toContain('won the coin toss');
  });

  it('`priority` over an EMPTY stack — the other seat merely holds priority — draws NO pop-out: it is for an effect being resolved, never a wait', async () => {
    // The operator, 2026-10-08: "'Waiting for Hadoku…' this shouldn't be showing at all times, that
    // was not the intent. i wanted this to show when player is resolving an effect not simply when
    // waiting on them."
    const { s, m, queryByTestId } = await liveBoard();
    s.send(stackDelta(m));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(0));
    await sendTheirWaitingOn(s, m, { method: 'priority', hostCard: null });
    await new Promise((r) => setTimeout(r, 50));
    expect(queryByTestId('live-waiting-pop')).toBeNull();
    expect(isWaitingForOpponent(m)).toBe(false);
  });

  it('`priority` over the stack is a wait: they are deciding whether to respond to its top item', async () => {
    // The operator, 2026-10-09: "if i'm waiting on my opponent to respond to 'Resolve Cranial
    // Plating?' then there should at least be some kind of waiting indicator for me".
    const { s, m, getByTestId } = await liveBoard();
    const theirName = m.view!.players.find((p) => !p.isViewer)!.name;
    const top = m.view!.stack[0]!;
    expect(top, 'the fixture has a stack').toBeDefined();
    await sendTheirWaitingOn(s, m, { method: 'priority', hostCard: null });
    const waiting = await waitFor(() => getByTestId('live-waiting-pop'));
    expect(waiting.textContent).toBe(`Waiting for ${theirName} to respond to ${top.sourceName}…`);
    expect(isWaitingForOpponent(m)).toBe(true);
  });

  /** The shipped verb table (Settled), one row each, plus no-host-card and the unmapped fallback. */
  it.each([
    ['chooseSingleEntityForEffect', 'Mountain', 'choose for Mountain'],
    ['getChoices', 'Thirst for Knowledge', 'choose cards for Thirst for Knowledge'],
    ['chooseEntitiesForEffect', 'Fact or Fiction', 'choose cards for Fact or Fiction'],
    ['confirm', 'Giant Growth', 'decide for Giant Growth'],
    ['pay', 'Lightning Bolt', 'pay for Lightning Bolt'],
    ['target', 'Spell Pierce', 'choose a target for Spell Pierce'],
    ['confirm', null, 'decide'],
    ['getAbilityToPlay', null, 'decide'],
  ] as const)('the shipped verb table: %s + %s → "%s"', async (method, hostCard, tail) => {
    const { s, m, getByTestId } = await liveBoard();
    const theirName = m.view!.players.find((p) => !p.isViewer)!.name;
    await sendTheirWaitingOn(s, m, { method, hostCard });
    const waiting = await waitFor(() => getByTestId('live-waiting-pop'));
    expect(waiting.textContent).toBe(`Waiting for ${theirName} to ${tail}…`);
  });

  it('is gone until the server says the other seat actually has something open — the mulligan-end flash', async () => {
    const { m, queryByTestId } = await liveBoard();
    // No `forge:seats` has landed yet: nothing to wait FOR.
    expect(isWaitingForOpponent(m)).toBe(false);
    expect(queryByTestId('live-waiting-pop')).toBeNull();
  });

  it('is gone while a SELECTION is open for the viewer, even with the bar’s OK disabled — a reveal or a discard is their move (T12)', async () => {
    const { s, m, queryByTestId } = await liveBoard();
    const hand = m.view!.players.find((p) => p.isViewer)!.hand!.map((c) => c.id);
    s.send(parseServerFrame(buttonsFrame({ enable1: false, focus1: false })));
    s.send(parseServerFrame({ kind: 'notify', method: 'setSelectables', cards: [{ kind: 'card', id: hand[0]! }], min: 1, max: 1 }));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(isWaitingForOpponent(m)).toBe(false);
    expect(queryByTestId('live-waiting-pop')).toBeNull();
  });

  // Ledger Z2 (the operator, 2026-10-07): "when i mulligan once and then keep it just says 'Waiting for Bella…'
  // but it should probably tell me how many cards to put at the bottom."
  it('is gone during the London bottom pick, and Forge’s own instruction is in the decision pop-up with OK as Forge enables it', async () => {
    const { s, m, queryByTestId, getByTestId } = await liveBoard();
    const GAME = String(deltaKey(DELTA_TYPE.game, 1));
    s.send(parseServerFrame(promptFrame('Return 1 card(s) to the bottom of your library')));
    s.send(parseServerFrame(buttonsFrame({ enable1: false, focus1: false })));
    s.send(parseServerFrame(deltaFrame(900, { [GAME]: { _type: DELTA_TYPE.game, _id: 1, Mulligan: { t: 'bool', v: true } } })));
    await untilMatch(m, () => expect(choosingMulligan(m)).toBe(true));
    expect(isWaitingForOpponent(m), 'the pick is this seat’s move').toBe(false);
    expect(queryByTestId('live-waiting-pop'), 'no waiting pop-out either').toBeNull();
    const decision = getByTestId('live-decision');
    expect(decision.textContent).toContain('Return 1 card(s) to the bottom of your library');
    expect((getByTestId('live-decision-ok') as HTMLButtonElement).disabled, 'OK off until a card is set aside').toBe(true);
    s.send(parseServerFrame(buttonsFrame()));
    await waitFor(() => expect((getByTestId('live-decision-ok') as HTMLButtonElement).disabled).toBe(false));
  });

  // The operator, 2026-10-07: "'Return 1 card(s)…' → 'Return 0 card(s)…' is
  // awkward. remove the 'auto' button, grey out OK until the criteria has been met." Forge sends a
  // fresh count-down sentence after every card set aside; the pop-up must keep the FIRST one for the
  // whole pick and never draw Forge's second button ("Auto") for it.
  it('the FIRST "Return N card(s)…" sentence holds for the whole bottom pick, with one button, and lets go once the pick ends', async () => {
    const { s, m, queryByTestId, getByTestId } = await liveBoard();
    const GAME = String(deltaKey(DELTA_TYPE.game, 1));

    const setMulligan = (v: boolean) =>
      s.send(
        parseServerFrame(deltaFrame(900, { [GAME]: { _type: DELTA_TYPE.game, _id: 1, Mulligan: { t: 'bool', v } } })),
      );

    // Return 1 card(s)… — OK off, no second button.
    s.send(parseServerFrame(promptFrame('Return 1 card(s) to the bottom of your library')));
    s.send(parseServerFrame(buttonsFrame({ enable1: false, focus1: false })));
    setMulligan(true);
    await untilMatch(m, () => expect(choosingMulligan(m)).toBe(true));
    expect(getByTestId('live-decision').textContent).toContain('Return 1 card(s) to the bottom of your library');
    expect((getByTestId('live-decision-ok') as HTMLButtonElement).disabled, 'OK off until a card is set aside').toBe(true);
    expect(queryByTestId('live-decision-cancel'), 'no second button during the pick').toBeNull();

    // the pick narrows — Forge's own count-down sentence arrives and enables OK — but the pop-up
    // keeps the FIRST sentence, not the new one, and still draws no second button.
    s.send(parseServerFrame(promptFrame('Return 0 card(s) to the bottom of your library')));
    s.send(parseServerFrame(buttonsFrame()));
    await waitFor(() => expect((getByTestId('live-decision-ok') as HTMLButtonElement).disabled).toBe(false));
    expect(getByTestId('live-decision').textContent, 'the first sentence the whole pick, not the count-down').toContain('Return 1 card(s) to the bottom of your library');
    expect(getByTestId('live-decision').textContent).not.toContain('Return 0 card(s)');
    expect(queryByTestId('live-decision-cancel'), 'still no second button once OK is enabled').toBeNull();

    // the pick ends; the next one gets its own fresh FIRST sentence — proof the hold let go.
    setMulligan(false);
    await untilMatch(m, () => expect(choosingMulligan(m)).toBe(false));
    s.send(parseServerFrame(promptFrame('Return 2 card(s) to the bottom of your library')));
    s.send(parseServerFrame(buttonsFrame({ enable1: false, focus1: false })));
    setMulligan(true);
    await untilMatch(m, () => expect(choosingMulligan(m)).toBe(true));
    expect(getByTestId('live-decision').textContent).toContain('Return 2 card(s) to the bottom of your library');
  });

  // The operator, 2026-10-07: "i don't really like the 'yielding until next turn' text. i dont need a way to
  // cancel my 'end turn' decision. if i click end turn i'm locked in" — "no popup is needed for the end turn decision".
  it('Forge’s yield window after End Turn draws no decision pop-up and no cancel', async () => {
    const { s, m, queryByTestId } = await liveBoard();
    s.send(parseServerFrame(promptFrame('Yielding until end of turn.\nYou may cancel this yield at any time.')));
    s.send(parseServerFrame(buttonsFrame({ enable1: false, focus1: false })));
    await untilMatch(m, () => expect(m.prompt).toMatch(/^Yielding until/));
    await new Promise((r) => setTimeout(r, 30));
    expect(queryByTestId('live-decision-host'), 'no pop-up').toBeNull();
    expect(queryByTestId('live-decision-cancel'), 'and nothing to cancel with').toBeNull();
  });

  it('is gone the instant Forge enables the viewer’s own OK — that is "my move"', async () => {
    const { s, m, queryByTestId } = await liveBoard();
    s.send(parseServerFrame(buttonsFrame()));
    await untilMatch(m, () => expect(m.buttons?.enable1).toBe(true));
    expect(isWaitingForOpponent(m)).toBe(false);
    expect(queryByTestId('live-waiting-pop')).toBeNull();
  });

  it('appears the instant the server reports the other seat’s own ask, and clears the instant it reports none', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    expect(queryByTestId('live-waiting-pop')).toBeNull();
    await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
    expect(getByTestId('live-waiting-pop')).not.toBeNull();
    expect(isWaitingForOpponent(m)).toBe(true);
    await sendTheirWaitingOn(s, m, null);
    expect(queryByTestId('live-waiting-pop')).toBeNull();
    expect(isWaitingForOpponent(m)).toBe(false);
  });

  it('is independent of the viewer’s OWN ask or bar — only the server’s fact about the OTHER seat decides (closes the mulligan-end flash)', async () => {
    const { s, m } = await liveBoard();
    await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
    s.send(parseServerFrame(buttonsFrame()));
    s.send(confirmAsk('c-wait'));
    await untilMatch(m, () => expect(currentAsk(m)).not.toBeNull());
    // The viewer's own stale bar and open ask change nothing about the fact
    // the server reported for the OTHER seat — unlike the old `!myMoveNow`
    // inference, which would have read this as "my move" and hidden it.
    expect(isWaitingForOpponent(m)).toBe(true);
    await sendTheirWaitingOn(s, m, null);
    expect(isWaitingForOpponent(m)).toBe(false);
  });

  // Measured against a real Forge jar with two browsers
  // (`e2e/w62-condescend.spec.ts`): the server sequences the two seats'
  // decisions strictly, but a stale `waitingOn` fact can still outlive the
  // frame that clears it long enough for a render to draw this seat's own
  // NEW ask beside the pop-out still naming the OTHER seat — `isWaitingForOpponent`
  // (the fact, above) stays true, but the POP-OUT must not draw over this
  // seat's own live decision, stale fact or not.
  it('never draws over the viewer’s OWN open ask, even with a stale theirWaitingOn fact', async () => {
    const { s, m, queryByTestId } = await liveBoard();
    await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
    await untilMatch(m, () => expect(isWaitingForOpponent(m)).toBe(true));
    s.send(parseServerFrame(buttonsFrame()));
    s.send(confirmAsk('c-wait'));
    await untilMatch(m, () => expect(currentAsk(m)).not.toBeNull());
    expect(isWaitingForOpponent(m), 'the fact itself is unchanged — this is a render rule, not a fact change').toBe(true);
    expect(queryByTestId('live-waiting-pop'), 'the pop-out does not draw over the viewer’s own open ask').toBeNull();
    expect(queryByTestId('live-prompt'), 'the viewer’s own ask is what draws instead').not.toBeNull();
  });

  it('is gone during a mana payment — the one state neither an open ask nor bar.enable1 alone would catch', async () => {
    const { s, m } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    s.send(parseServerFrame(buttonsFrame({ label1: 'Auto' })));
    s.send(
      parseServerFrame(promptFrame('Pay Mana Cost: {1}', { card: mine[0]! })),
    );
    s.send(
      parseServerFrame(weaklyFrame(mine)),
    );
    await untilMatch(m, () => expect(m.promptCard).toBe(mine[0]!));
    expect(isWaitingForOpponent(m)).toBe(false);
  });

  it('never shows for a spectator, even with nothing enabled for the viewer', async () => {
    const { m, rerender, queryByTestId } = await liveBoard();
    Object.assign(m, { role: 'watcher' });
    rerender(createElement(LiveBoard, { match: m }));
    expect(isWaitingForOpponent(m)).toBe(false);
    expect(queryByTestId('live-waiting-pop')).toBeNull();
  });

  it('never shows once the game has ended — the result screen says so instead', async () => {
    const { m, rerender, queryByTestId } = await liveBoard();
    m.view = { ...m.view!, gameOver: true };
    rerender(createElement(LiveBoard, { match: m }));
    expect(isWaitingForOpponent(m)).toBe(false);
    expect(queryByTestId('live-waiting-pop')).toBeNull();
  });

  it('never shows before the match has a view at all', async () => {
    const s = trackServer(await startReplayServer());
    const m = trackMatch(connectReplay(s));
    const { queryByTestId } = render(createElement(LiveBoard, { match: m }));
    await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
    expect(m.view).toBeNull();
    expect(isWaitingForOpponent(m)).toBe(false);
    expect(queryByTestId('live-waiting-pop')).toBeNull();
  });
});

describe('rematchOf — who has pressed Rematch, read off the room table', () => {
  const row = (you: boolean, ready: boolean) => ({
    seat: you ? 0 : 1,
    name: '',
    you,
    ready,
  });
  const table = (...players: ReturnType<typeof row>[]) => ({
    room: { id: 'r-1', name: '', gameType: 'constructed-1v1', matchId: null, seats: 2 },
    you: { player: true, leader: false },
    players,
  });

  it('nothing until the table answers', () => {
    expect(rematchOf(null, false)).toEqual({ mine: false, theirs: false, highlight: false, possible: false, agreed: false });
  });

  it('the other pressed: highlighted for me; both pressed: agreed, no highlight', () => {
    expect(rematchOf(table(row(true, false), row(false, true)), false)).toMatchObject({ theirs: true, highlight: true, agreed: false });
    expect(rematchOf(table(row(true, true), row(false, true)), false)).toMatchObject({ mine: true, highlight: false, agreed: true });
  });

  it('the other left a human game: nothing to agree with; alone against the bot: possible', () => {
    expect(rematchOf(table(row(true, true)), false)).toMatchObject({ possible: false, agreed: false });
    expect(rematchOf(table(row(true, false)), true)).toMatchObject({ possible: true, agreed: false });
  });
});

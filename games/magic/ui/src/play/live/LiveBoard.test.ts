// @vitest-environment jsdom
/*
 * The live board in a DOM: a real server replaying a real game, a real
 * socket, and a person's click on the confirm dialog travelling back to the
 * server as the reply Forge is waiting on. This file holds the stream, the
 * prompts, the log and the decision pop-up; the controls are
 * `LiveBoard.controls.test.ts`'s and the game's end `LiveBoard.result.test.ts`'s.
 * The harness all three share is `LiveBoard.testing.ts`.
 *
 * Every wait is RTL's `waitFor`, because the updates come from socket events
 * outside React's `act` — `waitFor` is what makes that legitimate.
 */

import { describe, expect, it, onTestFinished, vi } from 'vitest';

// The kit first: it mocks the room's and the table's clients, the room feed, `Board` and the preference hook before anything below loads them.
import {
  MATCH_GONE_MESSAGE,
  captured,
  currentStep,
  lines,
  liveBoard,
  liveCss,
  sendTheirWaitingOn,
  soundCalls,
  stackDelta,
  standingChildren,
  trackMatch,
  trackServer,
  useLiveBoardTest,
} from './LiveBoard.testing.ts';
import { declarations, readSheet, styled } from '@hadoku/game-ui/css-source.testing.ts';
import { createElement, type ComponentType } from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { parseServerFrame, type GameLogLine, DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';
import { buttonsFrame, deltaFrame, phaseDelta, promptFrame, selectablesFrame, weaklyFrame } from '../../../../packages/forge-wire/src/frames.testing.ts';
import { ATTACKING_PENDING_ATTR } from './gestures/pending.ts';
import { TURNED } from '../turn.ts';
import { SERVER_RESTARTING_EVENT } from '@hadoku/shared';
import { QUIET_RECONNECT_MS } from '@hadoku/game-ui/restart-notice.ts';
import { viewerOf, type BoardPlayer, type BoardView, type StackEntry } from '../board-view.ts';
import { boardPlayer, boardView } from '../board-view.testing.ts';
import { PROMPT_FIXTURES, askFor } from '../prompts/fixtures.ts';
import { PROMPT_COMPONENTS, PROMPT_METHODS } from '../prompts/index.ts';
import { decisionMessage, LiveBoard, questionTopOf, withGatedPriority } from './LiveBoard.tsx';
import { isMatchGone, liveStatus, MATCH_GONE_SENTENCE, refusalOf, statusText, type LiveStatus } from './status.ts';
import { isWaitingForOpponent, isWaitingForPregameDecision } from './waiting.ts';
import { nextStepName } from './PhaseRail.tsx';
import {
  answerAsk,
  boardInteraction,
  currentAsk,
  ingest,
  pressButton,
  selectCard,
  startMatch,
  subscribe,
  type LiveMatch,
} from './match.ts';
import { FLIP_MS } from './CoinToss.tsx';
import { confirmAsk, connectReplay, fixtureFrames, startReplayServer, untilMatch, type ReplayServer } from './replay-server.ts';
import { BAR_STUCK_MS } from './bar-hold.ts';
import { HOLD_MAX_MS } from './timed-hold.ts';
import { parseMatchAck } from './transport.ts';
import { stubMatchTransport } from './transport.testing.ts';

useLiveBoardTest();

describe('the board follows the stream', () => {
  it('waits, then draws the game as the frames arrive', async () => {
    const s = trackServer(await startReplayServer());
    const m = trackMatch(connectReplay(s));
    const { container, getByTestId, queryByTestId } = render(createElement(LiveBoard, { match: m }));
    // Seated, with no state yet: ONE line says exactly that, and it is the
    // line — there is no second "waiting" row under it any more (§F.2).
    await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
    await waitFor(() => expect(getByTestId('live-status').textContent).toBe('Seat 1, waiting for the state.'));
    expect(lines(container)).toEqual(['Seat 1, waiting for the state.']);
    // No state, so no rail: the turn indicator arrives with the board.
    expect(queryByTestId('live-turn-n')).toBeNull();

    const frames = fixtureFrames();
    s.send(frames[0]!);
    await waitFor(() => expect(getByTestId('live-turn-n')).toBeTruthy());
    for (const f of frames.slice(1)) s.send(f);
    // 27 frames over a real socket, each re-rendering the whole board: 0.5-0.8 s alone, past waitFor's
    // 1 s default under a full-suite load (it failed there at turn 11 after w46-w48 were integrated).
    await waitFor(() => expect(getByTestId('live-turn-n').textContent).toBe('14'), { timeout: 5000 });
    // And the phase, from the rail's own current step — the bar that used to say
    // it is gone (§A).
    expect(currentStep(container)?.textContent).toBe('Main 1');
    // The line the board drew about itself while it waited is gone now that it is
    // live (§B.5): there is nothing on the page but the table and its overlays.
    expect(lines(container)).toEqual([]);
  });
});

describe('showConfirmDialog', () => {
  it('renders the ask, focuses the default, and a click on the OTHER button reaches the server', async () => {
    const { s, m, getByTestId, getByRole, queryByTestId } = await liveBoard();
    s.send(confirmAsk('c-1', true));
    const dialog = await waitFor(() => getByTestId('confirm-dialog'));

    expect(getByRole('alertdialog', { name: 'Mulligan' })).toBe(dialog);
    expect(dialog.textContent).toContain('Keep this hand of seven?');
    const keep = dialog.querySelector<HTMLButtonElement>('[data-answer="yes"]')!;
    const mulligan = dialog.querySelector<HTMLButtonElement>('[data-answer="no"]')!;
    expect([keep.textContent, mulligan.textContent]).toEqual(['Keep', 'Mulligan']);
    expect(document.activeElement).toBe(keep);

    fireEvent.click(mulligan);
    await s.untilClientFrames(1);
    expect(s.clientFrames()[0]).toEqual({
      ok: true,
      value: { kind: 'reply', callId: 'c-1', method: 'showConfirmDialog', result: false },
    });
    await waitFor(() => expect(queryByTestId('confirm-dialog')).toBeNull());
    expect(m.stats.replies).toBe(1);
  });

  it('a double click answers once', async () => {
    const { s, getByTestId } = await liveBoard();
    s.send(confirmAsk('c-2', false));
    const dialog = await waitFor(() => getByTestId('confirm-dialog'));
    const keep = dialog.querySelector<HTMLButtonElement>('[data-answer="yes"]')!;
    expect(document.activeElement).toBe(dialog.querySelector('[data-answer="no"]'));
    fireEvent.click(keep);
    fireEvent.click(keep);
    await s.untilClientFrames(1);
    expect(s.clientFrames()[0]).toMatchObject({ ok: true, value: { callId: 'c-2', result: true } });
  });
});

describe('hidden information, on the live path', () => {
  it('the viewer is the snapshot’s player, and the other hand is a count', async () => {
    const { container, queryByTestId } = await liveBoard(0);
    const viewer = container.querySelector<HTMLElement>('[data-viewer]')!;
    expect(viewer.dataset.playerId).toBe('0');
    // `Seat 1, live.` is deleted (§B.5); a live board says nothing about itself.
    expect(queryByTestId('live-status')).toBeNull();
    // Alice's hand, whose names ARE on the wire (Board.test.ts proves that).
    expect(container.textContent).not.toContain('Talon of Pain');
    expect(container.textContent).not.toContain('Electrostatic Bolt');
  });

  it('seated as the other player, the SAME stream hides the other hand', async () => {
    const { container } = await liveBoard(1);
    expect(container.querySelector<HTMLElement>('[data-viewer]')!.dataset.playerId).toBe('1');
    expect(container.textContent).toContain('Talon of Pain');
    for (const name of ['Leapfrog', 'Fearless Halberdier', "Ral's Dispersal", 'Hellkite Whelp']) {
      expect(container.textContent).not.toContain(name);
    }
  });
});

describe('the other twelve prompts, on the live board', () => {
  it('draws all twelve', () => {
    expect(PROMPT_METHODS).toHaveLength(12);
  });

  it.each(PROMPT_METHODS)('%s: an ask from the stream draws its own component', async (method) => {
    const { s, container, getByTestId } = await liveBoard();
    const fixture = PROMPT_FIXTURES.find((f) => f.method === method)!;
    s.send(parseServerFrame(fixture.raw));
    const sheet = await waitFor(() => getByTestId('live-prompt'));
    expect(sheet.dataset.method).toBe(method);
    expect(container.querySelector(`[data-prompt="${method}"]`)).not.toBeNull();
    expect(container.querySelector('[data-testid="live-error"]')).toBeNull();
  });

  it('a choice half-made survives the board moving under it, and the answer is the one Forge asked for', async () => {
    const s = trackServer(await startReplayServer());
    const m = trackMatch(connectReplay(s));
    const { getByTestId, container } = render(createElement(LiveBoard, { match: m }));
    await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
    const frames = fixtureFrames();
    for (const f of frames.slice(0, 8)) s.send(f);
    await waitFor(() => expect(getByTestId('live-turn-n')).toBeTruthy());
    const turnBefore = getByTestId('live-turn-n').textContent;

    s.send(askFor('getChoices'));
    await waitFor(() => getByTestId('live-prompt'));
    const red = () => container.querySelector<HTMLInputElement>('[data-testid="prompt-choice"][data-key="red"]')!;
    fireEvent.click(red());
    expect(red().checked).toBe(true);

    // The rest of the game arrives with the question open.
    for (const f of frames.slice(8)) s.send(f);
    await waitFor(() => expect(getByTestId('live-turn-n').textContent).toBe('14'));
    expect(turnBefore).not.toBe('14');
    expect(red().checked).toBe(true);
    expect(getByTestId('live-prompt').dataset.callId).toBe('fx-getChoices');

    fireEvent.click(getByTestId('prompt-submit'));
    await s.untilClientFrames(1);
    expect(s.clientFrames()[0]).toEqual({
      ok: true,
      value: { kind: 'reply', callId: 'fx-getChoices', method: 'getChoices', result: ['red'] },
    });
    expect(currentAsk(m)).toBeNull();
    expect(m.stats).toMatchObject({ gaps: 0, resyncsRequested: 0, invalid: 0 });
  });

  it('two asks open: the oldest is drawn, and the next is drawn once it is answered', async () => {
    const { s, getByTestId } = await liveBoard();
    s.send(askFor('getChoices'));
    s.send(confirmAsk('c-next'));
    await waitFor(() => expect(getByTestId('live-prompt').dataset.callId).toBe('fx-getChoices'));
    fireEvent.click(document.querySelector('[data-testid="prompt-choice"][data-key="blue"]')!);
    fireEvent.click(getByTestId('prompt-submit'));
    const dialog = await waitFor(() => getByTestId('confirm-dialog'));
    expect(dialog.dataset.callId).toBe('c-next');
    fireEvent.click(dialog.querySelector('[data-answer="yes"]')!);
    await s.untilClientFrames(2);
    expect(s.clientFrames().map((f) => (f.ok && f.value.kind === 'reply' ? [f.value.callId, f.value.result] : null))).toEqual([
      ['fx-getChoices', ['blue']],
      ['c-next', true],
    ]);
  });

  it('a prompt that throws is aborted, so Forge is not left waiting on it', async () => {
    const table = PROMPT_COMPONENTS as unknown as Record<string, ComponentType<unknown>>;
    const original = table.showOptionDialog!;
    table.showOptionDialog = () => {
      throw new Error('boom');
    };
    const quiet = console.error;
    console.error = () => {};
    try {
      const { s, m, getByTestId, queryByTestId } = await liveBoard();
      s.send(askFor('showOptionDialog'));
      await s.untilClientFrames(1);
      expect(s.clientFrames()[0]).toMatchObject({
        ok: true,
        value: { kind: 'abort', callId: 'fx-showOptionDialog', reason: 'unsupported' },
      });
      await waitFor(() => expect(queryByTestId('live-prompt')).toBeNull());
      expect(getByTestId('live-error').textContent).toMatch(/could not show showOptionDialog/);
      expect(m.stats.aborts).toBe(1);
    } finally {
      table.showOptionDialog = original;
      console.error = quiet;
    }
  });
});

/*
 * The coin toss, and the gap that let every production match hang at Turn 0.
 *
 * Forge opens a match by asking "play or draw?" through `showPromptMessage` +
 * `updateButtons`. Neither is a blocking `ask`: no callId, no reply schema,
 * nothing for `currentAsk` to return. The board drew only `asks`, so the page
 * showed an empty table with no control on it and the game never started —
 * observed live on 2026-09-19, with Forge's own log
 * carrying `updateButtons` and `showPromptMessage` for a seat whose browser
 * rendered neither.
 *
 * `e2e/play/hands.ts` existed to press these buttons over a second socket, so
 * the browser suite went green while the product could not be played. These
 * tests are the ones that bite instead.
 */
describe('Forge asks with buttons, not only with asks', () => {
  /*
   * R2, wave 35: the coin toss / play-draw question moved OFF the control bar
   * and into the decision area (`PlayOrDrawPrompt`, lane G) — this used to
   * assert the bar drew `Play`/`Draw`; now the control box's End Turn is
   * greyed and no decision pop-up opens while `PlayOrDrawPrompt` owns the question. See
   * `g.md` for the full shape.
   */
  it('the coin toss / play-draw question renders in the decision area, not the control bar, and sends the click Forge is waiting for', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();

    for (const f of [promptFrame('Seat 1, you have won the coin toss.\n\nPlay or draw?'), buttonsFrame({ label1: 'Play', label2: 'Draw' })].map((r) => parseServerFrame(r))) {
      s.send(f);
    }

    await waitFor(() => expect(getByTestId('live-play-or-draw-host')).toBeTruthy());
    // No coin was tossed (a series' next game asks the previous loser), so Forge's "won the coin toss" is not said.
    expect(getByTestId('live-play-or-draw').textContent).not.toContain('coin toss');
    expect(getByTestId('live-play-or-draw').textContent).toContain('Choose play or draw.');
    expect(getByTestId('live-play-or-draw-play').textContent).toBe('Play');
    expect(getByTestId('live-play-or-draw-draw').textContent).toBe('Draw');
    // The control box does not ALSO answer it, and no second pop-up does either.
    expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(true);
    expect(queryByTestId('live-decision'), 'no pass can double-fire the answer').toBeNull();

    const before = m.stats.replies;
    fireEvent.click(getByTestId('live-play-or-draw-play'));

    await untilMatch(m, () => expect(m.stats.replies).toBe(before + 1));
    await s.caughtUp(m);
    expect(s.clientFrames().some((f) => f.ok && f.value.kind === 'act' && f.value.method === 'selectButtonOk')).toBe(true);
  });

  /*
   * A player, 2026-11-29: "When I float mana on an opponent's turn I'm not warned when I'll lose it." End
   * Turn passes every step left, so with mana the step's end would take it asks first, as Next Phase does;
   * Pass anyway is the End Turn press.
   */
  it('End Turn with mana the step would take asks first, and Pass anyway ends the turn', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const cancels = () => s.clientFrames().filter((f) => f.ok && f.value.kind === 'act' && f.value.method === 'selectButtonCancel').length;

    s.send(stackDelta(m));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(0));
    for (const f of [promptFrame('Priority'), buttonsFrame({ label2: 'End Turn', manaLost: 1 })]) s.send(parseServerFrame(f));
    const end = await waitFor(() => getByTestId('live-button-end-turn') as HTMLButtonElement);
    await waitFor(() => expect(end.disabled).toBe(false));

    fireEvent.click(end);
    await waitFor(() => expect(queryByTestId('live-mana-ask')).not.toBeNull());
    expect(cancels(), 'the ask holds End Turn').toBe(0);
    fireEvent.click(getByTestId('live-mana-pass'));
    await waitFor(() => expect(queryByTestId('live-mana-ask')).toBeNull());
    await s.untilClientFrames(1);
    expect(cancels(), 'Pass anyway pressed End Turn').toBe(1);
  });

  it('a bar Forge has disabled is not pressable, so a stale click cannot answer the NEXT question', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();

    s.send(stackDelta(m));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(0));
    for (const f of [promptFrame('Priority'), buttonsFrame({ label2: 'End Turn' })]) s.send(parseServerFrame(f));
    const pass = await waitFor(() => getByTestId('live-decision-ok'));

    fireEvent.click(pass);
    // The pop-up goes with the bar, and the box stays where it is, greyed, until Forge sends a fresh bar.
    await waitFor(() => expect(queryByTestId('live-decision')).toBeNull());
    expect(getByTestId('live-buttons')).toBeTruthy();
    // `pressButton` disabled both of Forge's buttons, so End Turn greys with it.
    expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(pass);
    expect(pressButton(m, 'ok')).toBe(false);
    await s.untilClientFrames(1);
    expect(m.stats.replies).toBe(1);
  });

  it('the box is there before Forge has sent a bar: our End Turn, greyed, nothing said', async () => {
    const { getByTestId, queryByTestId } = await liveBoard();
    expect(getByTestId('live-says').textContent).toBe('');
    const end = getByTestId('live-button-end-turn') as HTMLButtonElement;
    expect([end.textContent, end.disabled]).toEqual(['End Turn', true]);
    expect(queryByTestId('live-decision')).toBeNull();
  });

  it('the bar stays while a question is open, disabled, and a press sends nothing', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    s.send(stackDelta(m));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(0));
    for (const f of [promptFrame('Priority'), buttonsFrame({ label2: 'End Turn' })]) s.send(parseServerFrame(f));
    const pass = await waitFor(() => getByTestId('live-decision-ok'));
    expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled, 'Forge’s End Turn, enabled').toBe(false);

    s.send(confirmAsk('c-open'));
    await waitFor(() => getByTestId('confirm-dialog'));
    expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled, 'a question is open: End Turn greys').toBe(true);
    expect(queryByTestId('live-decision'), 'the ask owns the column: no pass beside it').toBeNull();
    expect(getByTestId('live-says').textContent).toBe('Priority');
    fireEvent.click(pass);
    expect(pressButton(m, 'ok')).toBe(false);
    expect(m.stats.replies).toBe(0);

    fireEvent.click(getByTestId('confirm-dialog').querySelector('[data-answer="yes"]')!);
    await waitFor(() => getByTestId('live-decision-ok'));
    expect((await s.framesFrom(m)).map((f) => (f.ok ? f.value.kind : null))).toEqual(['reply']);
  });
});

/*
 * The board's cards, clicked. `Board` draws a card as a button only when
 * `boardInteraction` offers it; the click goes to `selectCard`, which checks
 * Forge's CURRENT state before sending.
 *
 * `[data-selectable]` (wave 35 R10, lane B, twice over): a battlefield card's
 * face is now always a `<button>`, so "a button exists" stopped meaning
 * "selectable" the first time (B's flicker fix). It briefly read
 * `button:not([disabled])` here; B's own follow-up (a real browser never
 * dispatches pointer events to, or bubbles them past, a `disabled` form
 * control — jsdom does not reproduce that, so a disabled card's arrange-drag
 * could never start on a real mouse) switched the face to
 * `tabIndex={-1}` instead, so `disabled` stopped existing on it at all. The
 * board's own selectable marker — `data-selectable` on the card's OUTER
 * wrapper, `[data-board-card]`'s own element — is the one fact that has not
 * moved under this file twice; these queries read that now, and press the
 * inner `<button>` (found inside it) to fire the click.
 */
describe('clicking a card on the live board', () => {
  function notify(raw: unknown[]) {
    return raw.map((r) => parseServerFrame(r));
  }

  it('a card Forge lists is clickable and sends selectCard; once Forge clears the list it is inert and sends nothing', async () => {
    const { s, m, container } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    const [target, other] = [mine[0]!, mine[1]!];
    const selectableCard = (id: number) => container.querySelector<HTMLElement>(`[data-board-card="${id}"][data-selectable]`);
    expect(selectableCard(target)).toBeNull();

    for (const f of notify([
      { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Select a target', card: null },
      { kind: 'notify', method: 'setSelectables', cards: [{ kind: 'card', id: target }], min: 1, max: 1 },
    ])) {
      s.send(f);
    }
    await waitFor(() => expect(selectableCard(target)).not.toBeNull());
    expect(selectableCard(other)).toBeNull();

    fireEvent.click(selectableCard(target)!.querySelector('button')!);
    await s.untilClientFrames(1);
    expect(s.clientFrames()[0]).toEqual({
      ok: true,
      // Clicked while Forge's selection is open: an answer to it, marked so (`selectCard`'s `forSelection`).
      value: { kind: 'act', method: 'selectCard', card: { kind: 'card', id: target }, otherCardViewsToSelect: [], triggerEvent: null, forSelection: true },
    });
    // Spent: not selectable again until Forge speaks — asserted by the wire
    // above (exactly one frame sent) and by the marker going away here.
    await waitFor(() => expect(selectableCard(target)).toBeNull());

    s.send(parseServerFrame({ kind: 'notify', method: 'clearSelectables' }));
    await untilMatch(m, () => expect(m.selectables).toBeNull());
    expect(selectableCard(target)).toBeNull();
    expect(selectableCard(other)).toBeNull();
    expect(selectCard(m, target)).toBe(false);
    expect(m.stats.replies).toBe(1);
  });
});

/*
 * Dragging, box-drawing and the targeter arrow are NOT here any more.
 *
 * Wave 24 re-homed the whole pointer layer into `./gestures/` (lane B's, and
 * framework-free), and the tests that asserted what a drag put on the WIRE went
 * with it. What is left of that layer in this component is one effect that
 * installs it on `.live` and disposes it, which is what "the frame installs the
 * gesture layer" below asserts — everything else about a drag is now provable
 * without React.
 */

/*
 * The says, the full-control toggle, and the ability label — Wave 19's §C
 * items as they reach the player's eyes. All three assert on the WIRE (what
 * `s.received` / `s.clientFrames()` hold) or on the text drawn, never on
 * internals.
 */
describe('the says, the toggle, and the ability label', () => {
  const says = (text: string) => parseServerFrame({ kind: 'notify', method: 'message', message: text, title: '' });

  it('draws every say the match holds, in a panel that is there before any arrive', async () => {
    const { s, container } = await liveBoard();
    const log = container.querySelector('[data-testid="live-log"]')!;
    expect(log.querySelectorAll('li')).toHaveLength(0); // the panel, empty, not gone

    for (const f of [says('auto-passed Upkeep step'), says('paid U — Volcanic Island'), says('auto-passed Draw step')]) {
      s.send(f);
    }
    // All three, not the two the cluster's fixed row had room for (§C.3).
    await waitFor(() => expect(log.querySelectorAll('li')).toHaveLength(3));
    expect([...log.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'auto-passed Upkeep step',
      'paid U — Volcanic Island',
      'auto-passed Draw step',
    ]);
  });

  // Draft Major #1: "pop the match log out into its own window".
  it('pops the log out into a window of its own, kept current, and closed with the board', async () => {
    const popup = document.implementation.createHTMLDocument('');
    const win = { document: popup, focus: vi.fn(), close: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(win as unknown as Window);
    onTestFinished(() => open.mockRestore());
    const { s, getByTestId, unmount } = await liveBoard();
    s.send(says('auto-passed Upkeep step'));
    fireEvent.click(getByTestId('live-log-toggle'));
    fireEvent.click(getByTestId('live-log-popout'));
    expect(open).toHaveBeenCalledTimes(1);
    expect(getByTestId('live-logbook').hidden, 'the panel on the board closes').toBe(true);
    const lines = () => [...popup.querySelectorAll('[data-testid="live-log"] li')].map((li) => li.textContent);
    await waitFor(() => expect(lines()).toEqual(['auto-passed Upkeep step']));
    expect(popup.querySelector('[data-testid="live-log-popout"]'), 'a window of its own has no way further out').toBeNull();
    s.send(says('auto-passed Draw step'));
    await waitFor(() => expect(lines()).toEqual(['auto-passed Upkeep step', 'auto-passed Draw step']));
    fireEvent.click(getByTestId('live-log-popout'));
    expect(open, 'a second press finds the window it opened').toHaveBeenCalledTimes(1);
    unmount();
    expect(win.close).toHaveBeenCalled();
  });

  it('says a say\'s brace notation in words, like every other rules text', async () => {
    const { s, container } = await liveBoard();
    s.send(says('paid {U} — {T} Volcanic Island'));
    await waitFor(() => expect(container.querySelector('[data-testid="live-log"] li')?.textContent).toBe('paid U — Tap Volcanic Island'));
  });

  it('the toggle: off by default, a click sends forge:full-control and the button says on, and back', async () => {
    const { s, m, getByTestId } = await liveBoard();
    // Each state is its own element (`ActionButton`): read the toggle afresh after every press.
    const toggle = (): HTMLElement => getByTestId('live-full-control');
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(s.received.filter((r) => r.event === 'forge:full-control')).toEqual([]);

    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().getAttribute('aria-pressed')).toBe('true'));
    await waitFor(() => expect(s.received.filter((r) => r.event === 'forge:full-control')).toHaveLength(1));
    expect(s.received.filter((r) => r.event === 'forge:full-control')[0]!.payload).toEqual({
      matchId: s.matchId,
      on: true,
    });

    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().getAttribute('aria-pressed')).toBe('false'));
    await waitFor(() => expect(s.received.filter((r) => r.event === 'forge:full-control')).toHaveLength(2));
    expect(s.received.filter((r) => r.event === 'forge:full-control')[1]!.payload).toEqual({
      matchId: s.matchId,
      on: false,
    });
    // A preference, not a frame: none of it crossed forge:c2s.
    expect(await s.framesFrom(m)).toEqual([]);
  });

  it('the ability picker shows the LABEL the bridge sent, braces in words, and the reply still names the ability', async () => {
    const { s, m, container, getByTestId } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 'fx-labelled',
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
    const sheet = container.querySelector('[data-prompt="getAbilityToPlay"]')!;
    const offered = [...sheet.querySelectorAll<HTMLButtonElement>('[data-testid="prompt-choice"]')];
    // The label is the affordance — no number is drawn anywhere in it.
    // The plain words are the accessible name; the button draws the tap and mana symbols (2026-10-08).
    expect(offered.map((b) => b.getAttribute('aria-label'))).toEqual(['Tap: Add R.', '2, Sacrifice Pyrite Spellbomb: Draw a card.']);
    expect(offered[0]!.querySelector('.pip'), 'the {R} is a symbol').not.toBeNull();
    expect(sheet.textContent).not.toMatch(/ability #/);

    fireEvent.click(offered[1]!);
    await s.untilClientFrames(1);
    expect(s.clientFrames()[0]).toMatchObject({
      ok: true,
      value: { kind: 'reply', callId: 'fx-labelled', method: 'getAbilityToPlay', result: { kind: 'spellAbility', id: 9002 } },
    });
  });

  it('an offer with no labels keeps its fallback — the shape a bridge that predates them sends', async () => {
    const { s, m, container, getByTestId } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 'fx-unlabelled',
        method: 'getAbilityToPlay',
        hostCard: { kind: 'card', id: mine[0]! },
        // Two, because one answers itself and is never drawn — see below.
        abilities: [{ kind: 'spellAbility', id: 9001 }, { kind: 'spellAbility', id: 9002 }],
        triggerEvent: null,
      }),
    );
    await waitFor(() => expect(getByTestId('live-prompt').dataset.method).toBe('getAbilityToPlay'));
    const sheet = container.querySelector('[data-prompt="getAbilityToPlay"]')!;
    expect(sheet.querySelector('[data-testid="prompt-choice"]')!.textContent).toBe('ability #9001');
  });

  /*
   * Wave 20 §B.1, the operator's #4: *"one choice shouldn't require this dialog
   * at all"*. The policy is `@hadoku/shared`'s `selfAnswer`; this is the wiring.
   */
  it('an offer with ONE ability is answered without drawing anything', async () => {
    const { s, m, queryByTestId } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 'fx-only-one',
        method: 'getAbilityToPlay',
        hostCard: { kind: 'card', id: mine[0]! },
        abilities: [{ kind: 'spellAbility', id: 9001, label: '{T}: Add {R}.' }],
        triggerEvent: null,
      }),
    );
    await s.untilClientFrames(1);
    expect(s.clientFrames()[0]).toMatchObject({
      ok: true,
      value: { kind: 'reply', callId: 'fx-only-one', method: 'getAbilityToPlay', result: { kind: 'spellAbility', id: 9001 } },
    });
    // Nothing was ever drawn for it, and nothing is left open.
    expect(queryByTestId('live-prompt')).toBeNull();
    expect(m.asks).toEqual([]);
    // The browser writes nothing to the log itself: what was played is Forge's own log line.
    expect(m.says).toEqual([]);
  });

  /*
   * The operator, 2026-10-19, in full control: *"for cards like timewarp, why is it asking me to
   * 'select' an ability? there is only one valid choice here."* Full control brings back every
   * stop and every real choice, never a question with one answer.
   */
  it('full control answers that same one-ability offer too, and still draws two', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    fireEvent.click(getByTestId('live-full-control'));
    await untilMatch(m, () => expect(m.fullControl).toBe(true));
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 'fx-full-control',
        method: 'getAbilityToPlay',
        hostCard: { kind: 'card', id: mine[0]! },
        abilities: [{ kind: 'spellAbility', id: 9001, label: '{T}: Add {R}.' }],
        triggerEvent: null,
      }),
    );
    await s.untilClientFrames(1);
    expect(s.clientFrames()[0]).toMatchObject({
      ok: true,
      value: { kind: 'reply', callId: 'fx-full-control', method: 'getAbilityToPlay', result: { kind: 'spellAbility', id: 9001 } },
    });
    expect(queryByTestId('live-prompt')).toBeNull();
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 'fx-full-control-two',
        method: 'getAbilityToPlay',
        hostCard: { kind: 'card', id: mine[0]! },
        abilities: [{ kind: 'spellAbility', id: 9001 }, { kind: 'spellAbility', id: 9002 }],
        triggerEvent: null,
      }),
    );
    await waitFor(() => expect(getByTestId('live-prompt').dataset.callId).toBe('fx-full-control-two'));
  });
});

/*
 * §N — the two lanes meet: lane E's honest `match-gone` ack has to survive
 * lane F's client.
 *
 * Lane E made a gone match say so on the wire, lane F made the board render
 * `match-gone`, and between them `MatchErrorSchema` was `.strict()` with one
 * field, so E's three-field ack parsed as MALFORMED and F's state was never
 * reached. Neither lane's own suite could see it: E asserts what the server
 * sends and F drove the bare `{ error }` shape.
 */

describe('the refusal wire: a gone match, and every other refusal', () => {
  it('a bare { error } still parses — every refusal but one sends exactly that, and so does an older server', () => {
    for (const error of ['unknown-match', 'match-full', 'not-joined', 'match-starting', 'malformed: $.matchId']) {
      const ack = parseMatchAck({ error });
      expect(ack).toEqual({ ok: true, value: { error } });
    }
  });

  it('lane E’s three-field match-gone ack parses — the fields are optional, so both shapes are one schema', () => {
    const refusal = { error: 'unknown-match', outcome: 'match-gone', message: MATCH_GONE_MESSAGE };
    const ack = parseMatchAck(refusal);
    expect(ack).toEqual({ ok: true, value: refusal });
  });

  it('the refusal is still strict: a field the contract does not have is an error, not a shrug', () => {
    // A typo in one of the new names is the case this guards — `outcom` must
    // not slip through as "some key we now tolerate".
    const typo = parseMatchAck({ error: 'unknown-match', outcom: 'match-gone' });
    expect(typo.ok).toBe(false);
    if (!typo.ok) {
      expect(typo.errors.map((e) => e.path)).toEqual(['$']);
      expect(typo.errors[0]!.message).toContain('outcom');
    }
    // And an empty `message` is not a message: the primitives still hold.
    expect(parseMatchAck({ error: 'unknown-match', outcome: 'match-gone', message: '' }).ok).toBe(false);
  });
});

/*
 * §F — the match's own chrome: six states, ONE line, and Leave where a person
 * looks for it.
 *
 * The operator saw `forge:join was refused: unknown-match`, `Connected, not
 * seated.` and `Waiting for the game state.` stacked together and asked
 * whether anybody had decided that. Nobody had. Every case below drives a real
 * state and asserts what the WHOLE board says about itself — `lines()`, not one
 * element — because "exactly one line" is a claim about everything drawn, and a
 * test that reads a single test-id cannot fail when a second line appears
 * beside it.
 *
 * The five states before `live` are driven through a stub transport rather than
 * the replay server: a refused join, an unanswered one and a socket that has
 * not come up yet are exactly what a real server does NOT do.
 */
describe('one state, one line', () => {
  const MATCH_ID = 'm-chrome';
  /** A snapshot that seats this client and carries no state yet. */
  const seatOnly = { matchId: MATCH_ID, seat: 0, playerId: 0, cursor: null, frames: [] };

  function stubBoard() {
    const stub = stubMatchTransport();
    const m = trackMatch(startMatch({ matchId: MATCH_ID, transport: stub }));
    const utils = render(createElement(LiveBoard, { match: m }));
    return { stub, m, ...utils };
  }

  /** The state, the one line, and that it IS the only line. */
  function only(container: HTMLElement, m: LiveMatch, state: LiveStatus, text: string): void {
    expect(liveStatus(m)).toBe(state);
    expect(lines(container)).toEqual([text]);
    const line = container.querySelector<HTMLElement>('[data-testid="live-status"]')!;
    expect(line.dataset.status).toBe(state);
    expect(container.querySelectorAll('[data-testid="live-status"]')).toHaveLength(1);
  }

  it('connecting: the socket is not up, and then the join is in flight', () => {
    const { stub, m, container } = stubBoard();
    only(container, m, 'connecting', 'Connecting…');

    // The socket comes up; the join it sent is still unanswered, so there is
    // still no seat and still nothing a player could do.
    act(() => stub.fire('connect'));
    expect(m.awaitingSnapshot).toBe(true);
    only(container, m, 'connecting', 'Connecting…');
  });

  it('connected-not-seated: the join was answered with something that is not a seat', () => {
    const { stub, m, container, queryByTestId } = stubBoard();
    act(() => stub.fire('connect'));
    act(() => stub.answer({}));

    expect(m.seat).toBeNull();
    expect(m.awaitingSnapshot).toBe(false);
    only(container, m, 'connected-not-seated', 'Connected, not seated.');
    // Not a refusal, so the seam says nothing about it — and the server's own
    // sentence is on the line's title, not on a second row.
    expect(refusalOf(m)).toBeNull();
    expect(queryByTestId('live-error')).toBeNull();
    expect(queryByTestId('live-status')!.title).toMatch(/is not a snapshot/);
  });

  it('seated-waiting-for-state: a seat, and no board yet', () => {
    const { stub, m, container, queryByTestId } = stubBoard();
    act(() => stub.fire('connect'));
    act(() => stub.answer(seatOnly));

    only(container, m, 'seated-waiting-for-state', 'Seat 1, waiting for the state.');
    expect(container.querySelector('.board')).toBeNull();
    expect(container.textContent).not.toContain('Waiting for the game state.');
    expect(queryByTestId('live-error')).toBeNull();
    // With no table under it the line takes the table's space; see `live.css`.
    expect(queryByTestId('live-status')!.dataset.perch).toBe('table');
  });

  /*
   * §B.5 — `Seat 1, live.` is DELETED. Operator, 2026-09-27: *"i dont understand
   * what 'turn bar' and 'seat 1 live' are relevant for so i think these should
   * just be deleted."*
   *
   * So the live state is the one state with no line, and this asserts the whole
   * page rather than one element: `lines()` is every row of text the board draws
   * about itself, and it is empty. What a player reads instead is their own table
   * — and the turn, on the rail.
   */
  it('live: NO line at all, and the turn is the rail’s', async () => {
    const { m, container, queryByTestId, getByTestId } = await liveBoard();
    expect(liveStatus(m)).toBe('live');
    expect(statusText(m)).toBeNull();
    expect(lines(container)).toEqual([]);
    expect(queryByTestId('live-status')).toBeNull();
    expect(container.textContent).not.toContain('Seat 1, live.');
    // The one indicator that replaced it, and it is Forge's own counter.
    expect(getByTestId('live-turn-n').textContent).toBe(String(m.view!.turn));
  });

  it('reconnecting, not connecting: a socket the page had and lost (a deploy mid-game) — and gone again once it is back', async () => {
    const { m, container, queryByTestId } = await liveBoard();
    expect(liveStatus(m)).toBe('live');
    act(() => m.transport.disconnect());
    await untilMatch(m, () => expect(m.connected).toBe(false));
    only(container, m, 'reconnecting', 'Reconnecting…');
    expect(container.querySelector('.board'), 'the table stays drawn under it').not.toBeNull();
    expect(queryByTestId('live-status')!.dataset.perch).toBe('corner');
  });

  it('updating, not reconnecting: a drop the server announced as a restart, for the quiet window only', () => {
    vi.useFakeTimers();
    try {
      const { stub, m, container } = stubBoard();
      act(() => stub.fire('connect'));
      act(() => stub.answer(seatOnly));
      act(() => stub.fire(SERVER_RESTARTING_EVENT));
      act(() => stub.fire('disconnect', 'transport close'));
      only(container, m, 'updating', 'Updating…');
      act(() => vi.advanceTimersByTime(QUIET_RECONNECT_MS - 1));
      expect(liveStatus(m)).toBe('updating');
      act(() => vi.advanceTimersByTime(1));
      only(container, m, 'reconnecting', 'Reconnecting…');

      // Back, and dropped again with no notice: an ordinary lost connection.
      act(() => stub.fire('connect'));
      act(() => stub.fire('disconnect', 'transport close'));
      only(container, m, 'reconnecting', 'Reconnecting…');
    } finally {
      vi.useRealTimers();
    }
  });

  // Prod v0.53.0, 2026-11-06: a restarted server listens before it has adopted the matches the last
  // one left running, and holds a join until it has. Back on a socket is not back in the match.
  it('updating until the rejoin is answered, and a rejoin whose ack timed out is sent again', () => {
    const { stub, m, container } = stubBoard();
    act(() => stub.fire('connect'));
    act(() => stub.answer(seatOnly));
    act(() => stub.fire(SERVER_RESTARTING_EVENT));
    act(() => stub.fire('disconnect', 'transport close'));
    act(() => stub.fire('connect'));
    expect(m.connected).toBe(true);
    only(container, m, 'updating', 'Updating…');
    act(() => stub.fail(new Error('operation has timed out')));
    expect(stub.requests, 'the join was sent again').toHaveLength(1);
    only(container, m, 'updating', 'Updating…');
    act(() => stub.answer(seatOnly));
    expect(liveStatus(m)).toBe('seated-waiting-for-state');

    // A drop nobody announced: the same wait reads as reconnecting.
    act(() => stub.fire('disconnect', 'transport close'));
    act(() => stub.fire('connect'));
    only(container, m, 'reconnecting', 'Reconnecting…');
  });

  it('the seat number is the snapshot’s seat, not a guess — seat 1 is “Seat 2”', () => {
    // The replay server always seats a client at 0, so the second seat is
    // driven here. `Seat 2, live.` — which `e2e/play.spec.ts` waits on — is the
    // same `match.seat + 1` this renders.
    const { stub, m, container } = stubBoard();
    act(() => stub.fire('connect'));
    act(() => stub.answer({ ...seatOnly, seat: 1, playerId: 1 }));
    only(container, m, 'seated-waiting-for-state', 'Seat 2, waiting for the state.');
  });

  it('refused: the server’s own word, once, and it outranks every hopeful branch', () => {
    const { stub, m, container, queryByTestId } = stubBoard();
    act(() => stub.fire('connect'));
    act(() => stub.answer({ error: 'seat-taken' }));

    expect(refusalOf(m)).toBe('seat-taken');
    expect(isMatchGone(m)).toBe(false);
    only(container, m, 'refused', 'Refused: seat-taken');
    // The state a refused join leaves behind — connected, no seat — is NOT
    // what is drawn: an outcome outranks a status.
    expect(m.connected).toBe(true);
    expect(m.seat).toBeNull();
    expect(queryByTestId('live-error')).toBeNull();
  });

  it('match-gone: unknown-match is not a status, and the three lines are one', () => {
    const { stub, m, container, queryByTestId, getByTestId } = stubBoard();
    act(() => stub.fire('connect'));
    act(() => stub.answer({ error: 'unknown-match' }));

    expect(isMatchGone(m)).toBe(true);
    only(container, m, 'match-gone', MATCH_GONE_SENTENCE);
    // The operator's three, as they were: the refusal, the seat line and the
    // waiting line. Exactly one of them is drawn now, and it is none of them.
    expect(container.textContent).not.toContain('Connected, not seated.');
    expect(container.textContent).not.toContain('Waiting for the game state.');
    expect(container.textContent).not.toContain('was refused');
    expect(queryByTestId('live-error')).toBeNull();
    // Item 5 deleted `Leave` and the `data-urgent` treatment that rode on it;
    // the status line's own `data-status="match-gone"` (asserted in `only`
    // above) is what is left to act on the state.
    expect(getByTestId('live-status').title).toContain('unknown-match');
  });

  /*
   * Wave 31 §L.5 — *"why can I still join this if the match is gone?"*. What the
   * page showed before: the one line AND the whole of the table's chrome — the
   * Log toggle and its empty logbook, the OK / Cancel / Full control / Settings /
   * Concede cluster — over nothing. Now: the server's sentence and ONE way back.
   */
  it('match-gone: the server’s sentence, one way back, and no board chrome or Join-shaped control', () => {
    const { stub, container, queryByTestId, getByTestId } = stubBoard();
    act(() => stub.fire('connect'));
    act(() => stub.answer({ error: 'unknown-match', outcome: 'match-gone', message: MATCH_GONE_MESSAGE }));

    expect(getByTestId('live-status').textContent).toBe(MATCH_GONE_SENTENCE);
    for (const id of ['live-buttons', 'live-log-toggle', 'live-logbook', 'live-concede', 'live-settings', 'live-full-control']) {
      expect(queryByTestId(id), `${id} is table chrome and there is no table`).toBeNull();
    }
    expect(container.querySelectorAll('button'), 'nothing to press, least of all something that says Join').toHaveLength(0);
    // The way back: no room on a `#/match/<id>` route, so the lobby.
    const back = getByTestId('live-gone-back') as HTMLAnchorElement;
    expect(back.getAttribute('href')).toBe('#/');
    expect(back.textContent).toBe('Back to the lobby');
    expect(container.querySelectorAll('a')).toHaveLength(1);
  });

  it('match-gone inside a room goes back to that room', () => {
    const stub = stubMatchTransport();
    const m = trackMatch(startMatch({ matchId: MATCH_ID, transport: stub }));
    const { getByTestId } = render(createElement(LiveBoard, { match: m, roomId: 'room 7' }));
    act(() => stub.fire('connect'));
    act(() => stub.answer({ error: 'unknown-match' }));
    const back = getByTestId('live-gone-back') as HTMLAnchorElement;
    expect(back.getAttribute('href')).toBe('#/room/room%207');
    expect(back.textContent).toBe('Back to the room');
  });

  it('match-gone, from lane E’s ACTUAL ack: the outcome and the sentence do not make it malformed', () => {
    const { stub, m, container, queryByTestId } = stubBoard();
    act(() => stub.fire('connect'));
    // The shape the server really sends now (§E). With `MatchErrorSchema`
    // strict and one field, this parsed as malformed, `lastError` became
    // "answered with something that is not a snapshot", the seam found no
    // refusal word, and the board sat in `connected-not-seated` telling a
    // player whose match had ended that they were merely not seated.
    act(() => stub.answer({ error: 'unknown-match', outcome: 'match-gone', message: MATCH_GONE_MESSAGE }));

    // Nothing was recorded as malformed: this ack is a REFUSAL, not a broken one.
    expect(m.lastInvalid).toBeNull();
    expect(m.stats.invalid).toBe(0);
    expect(refusalOf(m)).toBe('unknown-match');
    expect(isMatchGone(m)).toBe(true);
    only(container, m, 'match-gone', MATCH_GONE_SENTENCE);
    expect(container.textContent).not.toContain('is not a snapshot');
    expect(queryByTestId('live-error')).toBeNull();
  });

  it('a gone match that the socket then drops is still gone, not connecting', () => {
    const { stub, m, container } = stubBoard();
    act(() => stub.fire('connect'));
    act(() => stub.answer({ error: 'unknown-match' }));
    act(() => stub.fire('disconnect'));
    expect(m.connected).toBe(false);
    only(container, m, 'match-gone', MATCH_GONE_SENTENCE);
  });

  it('a failure INSIDE a live match still gets its own line — that is a different kind of thing', async () => {
    const { s, m, container, getByTestId } = await liveBoard();
    // A real failure through a real seam: an answer that fails its own wire
    // schema is refused by `answerAsk`, which is where this `lastError` comes
    // from in production too.
    s.send(confirmAsk('c-bad', true));
    await waitFor(() => getByTestId('confirm-dialog'));
    act(() => {
      expect(answerAsk(m, 'c-bad', 'showConfirmDialog', 'not a boolean')).toBe(false);
    });
    expect(liveStatus(m)).toBe('live');
    // The ONE line a live board can draw: the state line above it is gone (§B.5),
    // so a failure inside a live match is now the only thing that speaks.
    expect(lines(container)).toEqual([
      'refused to send an answer to showConfirmDialog that fails its wire schema',
    ]);
    expect(getByTestId('live-error')).toBeTruthy();
    expect(await s.framesFrom(m)).toEqual([]);
  });
});

/*
 * §C.3 — a prompt belongs where the player is looking.
 *
 * Teetering Peaks' ask *"appeared as text at the bottom of the screen"*. Where
 * it sits is this lane's; what it looks like inside is lane D's.
 */
describe('a prompt belongs where the player is looking', () => {
  it('the host is a column over the board with the sheet centred in it, and takes no click the sheet does not', async () => {
    const css = styled(liveCss());
    const { s, getByTestId } = await liveBoard();
    s.send(confirmAsk('c-host', true));
    const host = await waitFor(() => getByTestId('live-prompt'));
    expect(css(host, 'position')).toBe('absolute');
    expect(css(host, 'align-items')).toBe('center');
    expect(css(host, 'justify-content')).toBe('center');
    // The host covers the board, so it must not swallow the table's clicks; the sheet takes them back.
    expect(css(host, 'pointer-events')).toBe('none');
    expect(css(host.firstElementChild!, 'pointer-events')).not.toBe('none');
  });

  it('an open prompt is a sibling of the board, drawn last — nothing in the canvas moves for it', async () => {
    const { s, container, getByTestId } = await liveBoard();
    s.send(confirmAsk('c-centre', true));
    await waitFor(() => getByTestId('live-prompt'));
    // No `live__status`: a live board draws no line about itself (§B.5). The log's
    // button is its own child of `.live` now, not the cluster's (§B.4).
    expect(standingChildren(container.querySelector('.live')!)).toEqual([
      'board',
      'live__phases',
      'live__logbook',
      // Our own settings gear: no host draws the settings here, as inside a watchparty room.
      'ct-round-button live__settings',
      // Wave 89 §B: see the other `standingChildren` assertion's own note —
      // same two elements, one wrapper deeper, plus the new portrait-only bar.
      'live__menu-items',
      'action-bar',
      'live__prompt',
    ]);
    expect(container.querySelector('.board')!.contains(getByTestId('live-prompt'))).toBe(false);
  });
});

/*
 * ── Wave 25 §C.2: a payment is a question, so it is drawn as one ───────────
 *
 * The operator hit a Mana Leak and got `Pay Mana Cost: {3}` buried in the
 * corner's multi-line blob, with the cluster's OK and Cancel underneath it as
 * its answers: *"if an effect happens that is necessary, it should popout into
 * its own popover modal on top of the game not in some text box."*
 *
 * A payment is not one of Forge's `ask` methods — it is `showPromptMessage`
 * plus `updateButtons`, which is why it had no window. `payment.ts`'s
 * `payingMana` already names that state off four facts, and these cases drive it
 * with the frames a real Forge sends (`InputPayMana`'s own `Auto` bar, a prompt
 * that names the ability being paid for, and the actionable set that makes the
 * input live) and assert where the text comes out.
 */
describe('a mana payment pops out of the corner', () => {
  /** Into the payment input, exactly as Forge enters it. */
  async function payment(enable1 = true) {
    const live = await liveBoard();
    const mine = live.m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    for (const f of [parseServerFrame(buttonsFrame({ label1: 'Auto', enable1, focus1: enable1 })), parseServerFrame(promptFrame('Mana Leak - Counter target spell.\n\nPay Mana Cost: {3}', { card: mine[0]! })), parseServerFrame(weaklyFrame(mine))]) {
      live.s.send(f);
    }
    await untilMatch(live.m, () => expect(live.m.promptCard).toBe(mine[0]!));
    return live;
  }

  it('a split payment says the mana first, and what it pays for as its own line under it', async () => {
    const live = await liveBoard();
    const mine = live.m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    const parts = { question: 'Pay Mana Cost: {3}', context: 'Mana Leak - Counter target spell.', input: 'pay' };
    for (const f of [parseServerFrame(buttonsFrame({ label1: 'Auto' })), parseServerFrame({ ...promptFrame('Mana Leak - Counter target spell.\n\nPay Mana Cost: {3}', { card: mine[0]! }), parts }), parseServerFrame(weaklyFrame(mine))])
      live.s.send(f);
    const sheet = await waitFor(() => live.getByTestId('live-payment'));
    expect(sheet.querySelector('.confirm__message')?.textContent).toBe('Pay Mana Cost: ');
    expect(sheet.querySelector('.confirm__message i.ms.ms-3')).not.toBeNull();
    const context = live.getByTestId('prompt-source-text');
    expect(context.textContent).toBe('Mana Leak - Counter target spell.');
    expect(sheet.querySelector('.confirm__message')!.compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders the sheet, with Forge’s own text and Forge’s own two labels', async () => {
    const { getByTestId, queryByTestId } = await payment();
    const sheet = await waitFor(() => getByTestId('live-payment'));
    // The whole claim: the payment is IN the same host the other questions use,
    // not in a line in the corner — and that host is the fixed column §B.1 gave
    // every question, so a payment appears where a player has learned to look.
    const host = getByTestId('live-payment-host');
    expect(host.contains(sheet)).toBe(true);
    expect(host.className).toBe('live__prompt');
    expect(declarations(liveCss(), '.live__prompt')).toContain('left: var(--live-col-x)');
    expect(sheet.textContent).toContain('Pay Mana Cost:');
    // The cost is the Mana font's symbol, never the bare digit (operator, 2026-10-06: "show the actual mana cost icons").
    expect(sheet.querySelector('.confirm__message i.ms.ms-3')).not.toBeNull();
    expect(sheet.textContent).toContain('Mana Leak');
    // Forge's labels, not ours.
    expect(getByTestId('live-payment-ok').textContent).toBe('Auto');
    expect(getByTestId('live-payment-cancel').textContent).toBe('Cancel');
    // Auto/Cancel is not a yes/no, so the two sit together at the right, Forge's button one first
    // (the operator, 2026-10-24: "let's keep the left/right decisions only for yes/no").
    const row = sheet.querySelector<HTMLElement>('.answers')!;
    expect(row.dataset.pair).toBeUndefined();
    expect(row.firstElementChild).toBe(getByTestId('live-payment-ok'));
    expect(row.lastElementChild).toBe(getByTestId('live-payment-cancel'));
    /*
     * And it is NOT `live-prompt`. That id means "one of Forge's fifteen asks is
     * open" to three e2e readers — `e2e/play/prompts.ts` switches on the host's
     * `data-method` and THROWS when there is none, and `table-fit`'s stuck
     * detector leaves an open prompt alone. A payment wearing that id would break
     * two other lanes' specs and wedge a real game.
     */
    expect(queryByTestId('live-prompt')).toBeNull();
    expect(host.hasAttribute('data-method')).toBe(false);
  });

  it('a cost Forge lets the payer pay with life gets a life button, and only that cost', async () => {
    const live = await payment(false);
    const { getByTestId, queryByTestId } = live;
    expect(queryByTestId('live-payment-life')).toBeNull();
    const mine = live.m.view!.players.find((p) => p.isViewer)!;
    live.s.send(parseServerFrame(buttonsFrame({ label1: 'Auto', enable1: false, focus1: false })));
    live.s.send(parseServerFrame(promptFrame('Gitaxian Probe\n\nPay Mana Cost: {U/P}\n(Click on your life total to pay life for phyrexian mana.)', { card: mine.battlefield[0]!.id })));
    const life = await waitFor(() => getByTestId('live-payment-life'));
    // What one press costs, in the Phyrexian symbol; Forge's "click on your life total" is not repeated.
    expect(life.textContent).toBe(' 2 life');
    expect(life.querySelector('i.ms.ms-p')).not.toBeNull();
    expect(getByTestId('live-payment').textContent).not.toMatch(/life total/i);
    expect(getByTestId('live-payment').textContent).toContain('Pay Mana Cost:');
    expect(life.hasAttribute('disabled')).toBe(false);
    const before = live.s.clientFrames().length;
    fireEvent.click(life);
    await live.s.untilClientFrames(before + 1);
    expect(live.s.clientFrames().at(-1)).toMatchObject({ ok: true, value: { kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: mine.id } } });
    // Refused until Forge answers the press.
    await waitFor(() => expect(getByTestId('live-payment-life').hasAttribute('disabled')).toBe(true));
  });

  /*
   * THE REGRESSION, as the operator met it: the payment's text in the corner,
   * with the cluster's buttons as its only answers. The corner has no text row
   * at all now, so this is asserted as an absence in the cluster and a presence
   * in the sheet — reverting either half turns it red.
   */
  it('and NOT a corner line: the cluster holds no text about the payment', async () => {
    const { getByTestId } = await payment();
    await waitFor(() => getByTestId('live-payment'));
    const cluster = getByTestId('live-buttons');
    expect(cluster.textContent, 'the corner says nothing about the cost').not.toContain('Pay Mana Cost');
    expect(cluster.querySelector('[data-testid="live-says"]')).toBeNull();
    // The message is readable exactly once on the page — in the sheet. The
    // logbook's copy of Forge's line is collapsed and is the same one line.
    expect(getByTestId('live-payment').textContent).toContain('Pay Mana Cost:');
    expect(getByTestId('live-payment').querySelector('i.ms.ms-3')).not.toBeNull();
    expect(getByTestId('live-logbook').hasAttribute('hidden')).toBe(true);
  });

  it('its buttons are the same sender as the cluster’s: one press, one act, and the window is gone', async () => {
    const { s, m, getByTestId, queryByTestId } = await payment();
    await waitFor(() => getByTestId('live-payment'));
    fireEvent.click(getByTestId('live-payment-ok'));
    await untilMatch(m, () => expect(m.stats.replies).toBe(1));
    await s.caughtUp(m);
    expect(s.clientFrames().map((f) => (f.ok && f.value.kind === 'act' ? f.value.method : null))).toEqual(['selectButtonOk']);
    // `pressButton` ends the input as well as answering it, so the payment state
    // is over and the window goes with it — there is nothing left to press twice.
    await waitFor(() => expect(queryByTestId('live-payment')).toBeNull());
    expect(m.inputLive).toBe(false);
    expect(m.stats.replies).toBe(1);
  });

  /* And Cancel is the other of Forge's two answers, through the same sender. */
  it('Cancel sends Forge’s own cancel and nothing else', async () => {
    const { s, m, getByTestId, queryByTestId } = await payment();
    await waitFor(() => getByTestId('live-payment'));
    fireEvent.click(getByTestId('live-payment-cancel'));
    await untilMatch(m, () => expect(m.stats.replies).toBe(1));
    await s.caughtUp(m);
    expect(s.clientFrames().map((f) => (f.ok && f.value.kind === 'act' ? f.value.method : null))).toEqual(['selectButtonCancel']);
    await waitFor(() => expect(queryByTestId('live-payment')).toBeNull());
  });

  /*
   * A cost that cannot be auto-paid is exactly when the player taps sources on
   * the board, so the window is still up and still says the cost — it just has
   * no default answer. `payingMana` does not require `enable1` for the same
   * reason (`match.ts`).
   */
  it('a cost Forge cannot auto-pay still gets the window, with no default answer', async () => {
    const { getByTestId } = await payment(false);
    const sheet = await waitFor(() => getByTestId('live-payment'));
    expect(sheet.textContent).toContain('Pay Mana Cost:');
    // The cost is the Mana font's symbol, never the bare digit (operator, 2026-10-06: "show the actual mana cost icons").
    expect(sheet.querySelector('.confirm__message i.ms.ms-3')).not.toBeNull();
    const ok = getByTestId('live-payment-ok') as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    expect(ok.hasAttribute('data-default')).toBe(false);
    expect((getByTestId('live-payment-cancel') as HTMLButtonElement).disabled).toBe(false);
  });

  /* Priority is not a payment: the window closes the moment the input ends. */
  it('closes when Forge moves on, even while the stale Auto bar is still standing', async () => {
    const { s, queryByTestId, getByTestId } = await payment();
    await waitFor(() => getByTestId('live-payment'));
    s.send(
      parseServerFrame(promptFrame('Priority: you\nTurn: 14\nPhase: Main 1\nStack: Empty')),
    );
    await waitFor(() => expect(queryByTestId('live-payment')).toBeNull());
    expect(queryByTestId('live-payment-host')).toBeNull();
  });
});

/*
 * The two fields lane A reads off `BoardInteraction`, and why this component is
 * where they are filled.
 *
 * `e2e/table-fit.spec.ts` went red on a real match because the arrangement stood
 * down whenever a card was `selectable`, and outside an open selection
 * `selectable` is Forge's ACTIONABLE set — most of a player's own permanents on
 * their own turn. The fix splits the two states, and the split rests on a fact
 * from Forge's own source: `setSelectables` has exactly two call sites in all of
 * Forge (`InputSelectEntitiesFromList.java:57`, `InputSelectTargets.java:68`),
 * and `InputAttack` / `InputBlock` are neither. So Forge publishes NO open
 * selection while attackers or blockers are declared, and *"a selection is
 * open"* and *"a card is actionable"* are genuinely different states.
 *
 * Neither fact is computed here. `selectionOpen` arrives on `LiveClickables`
 * from `boardInteraction`, so it rides in with the spread and is NOT named
 * twice; `declaringAttackers` is lane B's function over `view.phase` and
 * `view.activePlayerId`. This component is only the one place both can be read
 * off the same handle, so these cases assert the HANDOVER — what reached
 * `Board`, off the props it was called with.
 */
describe('what the board is told about Forge’s input', () => {
  const notify = (raw: unknown) => parseServerFrame(raw);

  it('no selection open and not declaring attackers, at rest', async () => {
    const { m } = await liveBoard();
    await waitFor(() => expect(captured.interaction).not.toBeNull());
    expect(captured.interaction!.selectionOpen).toBe(false);
    expect(captured.interaction!.declaringAttackers).toBe(false);
    expect(m.selectables).toBeNull();
  });

  it('an open selection is passed through as one — and it is the SPREAD that carries it, not a second copy', async () => {
    const { s, m, container } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    expect(captured.interaction!.selectionOpen).toBe(false);

    for (const f of [promptFrame('Choose one'), selectablesFrame([mine[0]!], 1, 1)]) s.send(notify(f));
    // Wait on the STATE and on a settled RENDER, never on the field under test —
    // a `waitFor` on the assertion itself passes on any transient that happens to
    // satisfy it, which is how an inverted field got past an earlier version of
    // the case below.
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    await waitFor(() => expect(container.querySelector(`[data-board-card="${mine[0]}"][data-selectable]`)).not.toBeNull());
    expect(captured.interaction!.selectionOpen).toBe(true);
    // Exactly `match.selectables !== null`, which is also what `boardInteraction`
    // put on `LiveClickables` — one source, so the two can never disagree.
    expect(captured.interaction!.selectionOpen).toBe(m.selectables !== null);
    expect(boardInteraction(m).selectionOpen).toBe(true);
    expect(captured.interaction!.declaringAttackers).toBe(false);

    s.send(notify({ kind: 'notify', method: 'clearSelectables' }));
    await untilMatch(m, () => expect(m.selectables).toBeNull());
    await waitFor(() => expect(container.querySelector(`[data-board-card="${mine[0]}"][data-selectable]`)).toBeNull());
    expect(captured.interaction!.selectionOpen).toBe(false);
  });

  /*
   * THE REGRESSION, stated as the state it is about: Forge names most of this
   * seat's own permanents at ordinary priority, so `selectable` is large while
   * NOTHING is being asked. A board told "a selection is open" here is a board
   * whose arrangement stands down for most of a game.
   */
  it('actionable is not asking: a full selectable set with no selection open', async () => {
    const { s, m } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    for (const f of [promptFrame('Priority: you'), weaklyFrame(mine)]) s.send(notify(f));
    await waitFor(() => expect(captured.interaction!.selectable.size).toBe(mine.length));
    expect(mine.length).toBeGreaterThan(1);
    expect(captured.interaction!.selectionOpen).toBe(false);
    expect(m.selectables).toBeNull();
  });

  /*
   * Every wait here is on the VIEW and on the rail's own rendered attributes —
   * never on `declaringAttackers` itself. An earlier version waited on the field,
   * and an inverted field passed: inverted, it is already `true` at rest, so the
   * first wait was satisfied before any delta arrived and the case never saw the
   * state it was about. Waiting on the thing under test is how a mutant survives.
   */
  it('declaring attackers is told separately, because Forge opens no selection for it', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const them = m.view!.players.find((p) => !p.isViewer)!;
    const mine = me.battlefield.map((c) => c.id);
    // At rest — Main 1, and nobody is declaring anything.
    expect(getByTestId('live-phases').dataset.phase).toBe('MAIN1');
    expect(captured.interaction!.declaringAttackers).toBe(false);

    for (const f of [parseServerFrame(phaseDelta(m.view!.seq + 1, 'COMBAT_DECLARE_ATTACKERS', me.id)), notify(promptFrame('Declare attackers')), notify(weaklyFrame(mine))]) {
      s.send(f);
    }
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_ATTACKERS'));
    await waitFor(() => expect(getByTestId('live-phases').dataset.phase).toBe('COMBAT_DECLARE_ATTACKERS'));
    expect(getByTestId('live-phases').dataset.whose).toBe('yours');
    expect(captured.interaction!.declaringAttackers).toBe(true);
    // And it is NOT a selection: `InputAttack` publishes none.
    expect(captured.interaction!.selectionOpen).toBe(false);
    expect(m.selectables).toBeNull();

    // The same step, but the OTHER seat is the one declaring.
    s.send(parseServerFrame(phaseDelta(m.view!.seq + 1, 'COMBAT_DECLARE_ATTACKERS', them.id)));
    await untilMatch(m, () => expect(m.view!.activePlayerId).toBe(them.id));
    await waitFor(() => expect(getByTestId('live-phases').dataset.whose).toBe('theirs'));
    expect(getByTestId('live-phases').dataset.phase).toBe('COMBAT_DECLARE_ATTACKERS');
    expect(captured.interaction!.declaringAttackers).toBe(false);
    expect(captured.interaction!.selectionOpen).toBe(false);
  });
});

/* ── §A.6 / item 16 — Forge's second button during declare-attackers ─── */

/**
 * The operator, 2026-09-28: *"i hate the 'alpha strike' button just delete it."*
 * Wave 30 item 16 widens the refusal from just `Alpha Strike` to `Call Back`
 * too: *"delete the Call Back button… the operator has asked for it anyway"*,
 * knowing the cost — `Call Back` is Forge's own `lblCallBack`
 * (`InputAttack.canCallBackAttackers()`), and it was the only way this UI let a
 * player un-declare attackers already committed. `InputAttack.java:89` sets the
 * bar's second label to `lblAlphaStrike` with nothing declared and `lblCallBack`
 * once something is, and this component used to paint `bar.label2` verbatim
 * for the second case. Now `offersSecondButton` refuses BOTH, off
 * `declaringAttackers` alone — never off the label's text, which is localized,
 * and a client that reads Forge's prose to decide what a button means is a
 * client that breaks in French.
 */
describe('§A.6 / item 16 — Forge’s second button is refused for the whole of declare-attackers', () => {
  const notify = (raw: unknown) => parseServerFrame(raw);

  const attacking = (m: LiveMatch, ids: number[]) =>
    notify(deltaFrame(m.view!.seq + 1, Object.fromEntries(ids.map((id) => [String(id), { _type: DELTA_TYPE.card, _id: id, Attacking: { t: 'bool', v: true } }]))));

  it('paints Forge’s label2 while Forge enables it, and refuses it whether or not an attacker is declared', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const cancel = () => queryByTestId('live-decision-cancel') as HTMLButtonElement | null;

    // 1. Outside combat, Forge's word is Forge's word, on the decision pop-up.
    s.send(notify(buttonsFrame()));
    await waitFor(() => expect(cancel()).not.toBeNull());
    expect(cancel()!.textContent).toBe('Cancel');

    // 2. Declaring attackers with none declared (the old Alpha Strike state):
    //    the button is not offered at all, and never says Forge's word.
    s.send(notify(phaseDelta(m.view!.seq + 1, 'COMBAT_DECLARE_ATTACKERS', me.id)));
    s.send(notify(buttonsFrame({ label2: 'Alpha Strike' })));
    await waitFor(() => expect(cancel()).toBeNull());
    expect(m.buttons!.label2, 'Forge still sent it — we simply do not offer it').toBe('Alpha Strike');
    expect(getByTestId('live-buttons').textContent).not.toContain('Alpha Strike');
    expect(getByTestId('live-decision').textContent).not.toContain('Alpha Strike');
    expect(getByTestId('live-decision-ok').textContent, 'done declaring says what it does').toBe('Done Attacking');
    expect(
      getByTestId('live-decision').querySelector<HTMLElement>('.answers')!.hasAttribute('data-start'),
      'Done Attacking ends the choosing: bottom left, where a No goes (the operator, 2026-10-24)',
    ).toBe(true);

    // 3. One attacker declared. Forge's own `canCallBackAttackers()` is true now
    //    and it sends `Call Back` — item 16 refuses this one too, on the operator's
    //    own instruction, so the button stays absent instead of becoming Forge's undo.
    s.send(attacking(m, [me.battlefield.find((c) => !c.tapped)!.id]));
    s.send(notify(buttonsFrame({ label2: 'Call Back' })));
    await untilMatch(m, () => expect(m.buttons!.label2).toBe('Call Back'));
    expect(cancel(), 'Call Back is refused too (item 16)').toBeNull();
    expect(getByTestId('live-buttons').textContent).not.toContain('Call Back');
    expect(getByTestId('live-decision').textContent).not.toContain('Call Back');
  });

  /*
   * Wave 32 Q15b — *"what is the point of the cancel button in the control
   * pane?"* — and wave 51: Forge's second button is the decision pop-up's,
   * drawn only while Forge enables it and in Forge's own word; the cluster
   * keeps its four buttons whatever Forge sends.
   */
  it('Q15b: the second button is drawn only while Forge enables it, in Forge’s word, and the cluster keeps its four buttons', async () => {
    const { s, getByTestId, queryByTestId } = await liveBoard();
    expect(queryByTestId('live-decision-cancel'), 'no bar yet').toBeNull();

    s.send(notify(buttonsFrame({ label2: 'Auto' })));
    await waitFor(() => expect(queryByTestId('live-decision-cancel')).not.toBeNull());
    expect(getByTestId('live-decision-cancel').textContent).toBe('Auto');

    s.send(notify(buttonsFrame({ label2: 'Auto', enable2: false })));
    await waitFor(() => expect(queryByTestId('live-decision-cancel')).toBeNull());
    expect(getByTestId('live-decision-ok').textContent).toBe('OK');
    expect([...getByTestId('live-buttons').querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'End Turn',
      'Full control',
      '↶Undo',
      'Restart turn',
      'Concede',
    ]);
  });

  /*
   * The operator: *"when a menace creature is attacking, if i only assign one creature to block then
   * it should not allow me to click 'Done Blocking'"*. Forge enables `InputBlock`'s OK whatever the
   * blocks are; the bridge sends what `CombatUtil.validateBlocks` says (`refusal1`) and which rule
   * that is (`refusalCause1`). Done Blocking is drawn refused while it is set, with no tooltip (the
   * operator, 2026-10-27), and a press on it sends nothing and says the rule (#12053, 2026-12-04).
   */
  it('Done Blocking is refused while Forge would refuse the blocks, and a press says why; on again once it would take them', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const opponent = m.view!.players.find((p) => !p.isViewer)!;
    const blockBar = (refusal1?: string) =>
      notify({
        kind: 'notify',
        method: 'updateButtons',
        owner: { kind: 'player', id: 0 },
        label1: 'OK',
        label2: 'Cancel',
        enable1: true,
        enable2: false,
        focus1: true,
        ...(refusal1 === undefined ? {} : { refusal1, refusalCause1: 'block-too-few' }),
      });
    const done = () => getByTestId('live-decision-ok') as HTMLButtonElement;

    s.send(notify(phaseDelta(m.view!.seq + 1, 'COMBAT_DECLARE_BLOCKERS', opponent.id)));
    s.send(blockBar("Boggart Brute (57) cannot be blocked with 1 creatures you've assigned"));
    await waitFor(() => expect(done().getAttribute('aria-disabled'), 'one blocker on a menace attacker').toBe('true'));
    expect(done().textContent).toBe('Done Blocking');
    expect(done().disabled, 'pressable, so the press can say why').toBe(false);
    expect(done().closest('[data-tip]'), 'no tooltip').toBeNull();
    const sent = s.clientFrames().length;
    done().click();
    await waitFor(() => expect(m.mistake?.key).toBe('block-too-few'));
    expect(s.clientFrames().length, 'no press is sent while Forge would refuse it').toBe(sent);

    s.send(blockBar());
    await waitFor(() => expect(done().hasAttribute('aria-disabled'), 'a second blocker, or none').toBe(false));
    expect(pressButton(m, 'ok')).toBe(true);
  });

  /*
   * Done Attacking and Done Blocking name the declaration, not the step: once it is made, the same
   * step's priority stop (`InputPassPriority`, OK beside End Turn) is the pass every other step has,
   * in the answers' usual place.
   */
  it('a declare step’s own priority stop is the pass, in the answers’ usual place', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const opponent = m.view!.players.find((p) => !p.isViewer)!;
    const ok = () => getByTestId('live-decision-ok');
    const start = () => getByTestId('live-decision').querySelector<HTMLElement>('.answers')!.hasAttribute('data-start');

    for (const [step, active] of [
      ['COMBAT_DECLARE_ATTACKERS', me.id],
      ['COMBAT_DECLARE_BLOCKERS', opponent.id],
    ] as const) {
      s.send(notify(phaseDelta(m.view!.seq + 1, step, active)));
      s.send(notify(buttonsFrame({ label2: 'End Turn' })));
      // The pass's own word: Next Phase with the stack empty, Resolve over this fixture's stack (`passLabel`).
      const pass = m.view!.stack.length === 0 ? 'Next Phase' : 'Resolve';
      await waitFor(() => expect(ok().textContent, `${step}: the priority stop`).toBe(pass));
      expect(start(), `${step}: the pass sits where every pass does`).toBe(false);
    }
  });

  /**
   * Wave 76 §C. The operator, 2026-10-26: *"all attack button on all attackers"*, then
   * *"All should essentially just function as a macro for dragging the arrows in one click"*.
   * `attackAllTarget` names every id `combatCandidates` offers (Forge's own actionable set — the
   * same one `data-selectable` draws from) and sends them through `attackWith`
   * (`gestures/commit.ts`), the exact function a drag's release and a box's aim both call — so this
   * proves the WIRING: one press sends the defender's own click first (frames go out DEFENDER
   * FIRST, `attackWith`'s own note), waits for Forge to mark it current, then one `selectCard` per
   * offered id, in order, and nothing for a creature Forge never offered. `e2e/attack-all.spec.ts`
   * is the real-Forge proof that both screens end up with the right attackers; this is the fast,
   * local one for the exact frames sent.
   */
  it('"All" sends the defender first, then one selectCard per Forge-offered attacker, in order', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const them = m.view!.players.find((p) => !p.isViewer)!;
    const mine = me.battlefield.map((c) => c.id);
    expect(mine.length, 'the fixture gives the viewer at least two of their own creatures').toBeGreaterThanOrEqual(2);
    const offered = mine.slice(0, 2);

    const defenderMarked = () => notify({ kind: 'notify', method: 'setHighlighted', entities: [{ kind: 'player', id: them.id }], on: true });

    expect(queryByTestId('live-attack-all'), 'not declaring attackers yet').toBeNull();
    for (const f of [phaseDelta(m.view!.seq + 1, 'COMBAT_DECLARE_ATTACKERS', me.id), buttonsFrame({ label2: 'Alpha Strike' }), weaklyFrame(offered)]) s.send(notify(f));
    await waitFor(() => expect((getByTestId('live-attack-all') as HTMLButtonElement).disabled).toBe(false));

    const before = s.clientFrames().length;
    fireEvent.click(getByTestId('live-attack-all'));
    // The defender's own click, first — nothing of the attackers' until Forge marks it current.
    await s.untilClientFrames(before + 1);
    expect(s.clientFrames().at(-1)).toMatchObject({ ok: true, value: { kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: them.id } } });

    s.send(defenderMarked());
    await s.untilClientFrames(before + 1 + offered.length);
    const declared = s.clientFrames()
      .slice(before + 1)
      .map((f) => (f.ok ? f.value : null));
    expect(declared).toEqual(
      offered.map((id) => ({ kind: 'act', method: 'selectCard', card: { kind: 'card', id }, otherCardViewsToSelect: [], triggerEvent: null })),
    );

    // The viewer's third creature, never offered, is never sent — "All" sends only what a drag could have.
    const unoffered = mine.find((id) => !offered.includes(id));
    expect(unoffered, 'the fixture gives a third creature to leave out').not.toBeUndefined();
    expect(s.clientFrames().some((f) => f.ok && f.value.kind === 'act' && f.value.method === 'selectCard' && f.value.card.id === unoffered)).toBe(false);

    // Forge declares them one at a time; every one sent is drawn attacking at once, and only those.
    const card = (id: number) => document.querySelector(`li.board-card[data-board-card="${id}"]`)!;
    for (const id of offered) {
      expect(card(id).hasAttribute(ATTACKING_PENDING_ATTR), `creature ${id} is drawn attacking as it is sent`).toBe(true);
      expect(card(id).matches(TURNED), `creature ${id} is drawn turned`).toBe(true);
      expect(card(id).hasAttribute('data-attacking'), 'Forge has declared none of them yet').toBe(false);
    }
    expect(card(unoffered!).hasAttribute(ATTACKING_PENDING_ATTR), 'the creature never sent is not').toBe(false);
    // Forge declares the first: its own attribute takes over, the second stays drawn on its mark.
    s.send(notify(deltaFrame(m.view!.seq + 1, { [String(offered[0])]: { _type: DELTA_TYPE.card, _id: offered[0]!, Attacking: { t: 'bool', v: true } } })));
    await waitFor(() => expect(card(offered[0]!).hasAttribute('data-attacking')).toBe(true));
    expect(card(offered[0]!).hasAttribute(ATTACKING_PENDING_ATTR), 'the mark goes as Forge’s own attacking is drawn').toBe(false);
    expect(card(offered[1]!).hasAttribute(ATTACKING_PENDING_ATTR)).toBe(true);
    // Declaring ends with the second never declared: it is drawn as Forge has it again.
    s.send(notify(phaseDelta(m.view!.seq + 1, 'COMBAT_DECLARE_BLOCKERS', me.id)));
    await waitFor(() => expect(card(offered[1]!).hasAttribute(ATTACKING_PENDING_ATTR)).toBe(false));
  });

  /**
   * The operator, 2026-11-08: *"flip the position of 'All' and 'Done attacking' and add a bit of a gap
   * between the buttons"*. All is drawn first, its row marked for the wider gap (`prompt-answers.css`); Done
   * Attacking keeps button one's meaning. `e2e/attack-all.spec.ts` measures the gap in a real browser.
   */
  it('"All" is drawn before "Done Attacking", in a row set apart; no other row is reordered', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const offered = me.battlefield.slice(0, 2).map((c) => c.id);
    s.send(notify(phaseDelta(m.view!.seq + 1, 'COMBAT_DECLARE_ATTACKERS', me.id)));
    s.send(notify(buttonsFrame({ label2: 'Alpha Strike' })));
    s.send(notify(weaklyFrame(offered)));
    const all = await waitFor(() => getByTestId('live-attack-all'));
    const done = getByTestId('live-decision-ok');
    expect(done.textContent).toBe('Done Attacking');
    expect(all.compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING, 'All comes first').toBeTruthy();
    const row = getByTestId('live-decision').querySelector<HTMLElement>('.answers')!;
    expect(row.hasAttribute('data-second-first'), 'the attack row is set apart').toBe(true);

    // A priority stop's two answers keep Forge's order, unmarked.
    s.send(notify(phaseDelta(m.view!.seq + 1, 'MAIN1', me.id)));
    s.send(notify(buttonsFrame({ label2: 'End Turn' })));
    await waitFor(() => expect(document.querySelector('[data-testid="live-attack-all"]')).toBeNull());
    expect(getByTestId('live-decision').querySelector('.answers')!.hasAttribute('data-second-first')).toBe(false);
  });
});

/* ── §A.11 — the log, as something you can read ──────────────────────── */

/**
 * The render half of the log. The lines are Forge's own game log, worded per
 * player by the bridge (`GameLogForward.java`); this is what they LOOK like.
 */
describe('§A.11 — the log marks what happened and whose it was, and its card names reveal the card', () => {
  const says = (text: string) => parseServerFrame({ kind: 'notify', method: 'message', message: text, title: '' });
  /** A line of Forge's own game log, as the server sends it. */
  const logged = (text: string, type: GameLogLine['type'], cards: GameLogLine['cards'] = []) =>
    parseServerFrame({ kind: 'notify', method: 'message', message: text, title: '', log: { type, cards } });
  const lines = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-testid="live-log"] [data-log-line]')];

  it('marks each line with its kind, from Forge’s own entry type, and marks it in the colour of whose it was', async () => {
    const { s, container } = await liveBoard();
    for (const f of [
      logged('Fire Urchin deals 2 damage to Goblin Replica.', 'DAMAGE'),
      says('full control on'),
      logged('Alice played Island', 'LAND'),
      logged('Alice cast Opt', 'STACK_ADD'),
      says('nothing in particular'),
      logged('Bob triggered Fire Urchin', 'STACK_ADD'),
      logged('Life: Bob 20 > 17', 'LIFE'),
      logged('Bob discards Island.', 'DISCARD'),
    ]) {
      s.send(f);
    }
    await waitFor(() => expect(lines(container)).toHaveLength(8));
    expect(lines(container).map((li) => li.dataset.logKind)).toEqual(['damage', 'said', 'land', 'cast', 'said', 'trigger', 'life', 'discard']);
    expect(lines(container).map((li) => li.dataset.logType ?? null)).toEqual(['DAMAGE', null, 'LAND', 'STACK_ADD', null, 'STACK_ADD', 'LIFE', 'DISCARD']);
    // Each line's mark takes its seat's colour, and both are the theme's own inks (`log/log.css`).
    const css = readSheet(import.meta.dirname ?? 'games/magic/ui/src/play/live', 'log/log.css');
    expect(declarations(css, ".game-log__row[data-log-who='you'] .game-log__mark")).toContain('stroke: var(--game-log-you)');
    expect(declarations(css, ".game-log__row[data-log-who='them'] .game-log__mark")).toContain('stroke: var(--game-log-them)');
    expect(declarations(css, '.game-log')).toContain('--game-log-you: var(--accent-ink)');
    expect(declarations(css, '.game-log')).toContain('--game-log-them: var(--condition-ink)');
  });

  it('tells the table’s lines from your own, by the player Forge’s line opens with', async () => {
    const { s, m, container } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(logged(`${me.name} played Island`, 'LAND'));
    s.send(logged(`${them.name} played Mountain`, 'LAND'));
    await waitFor(() => expect(lines(container)).toHaveLength(2));
    expect(lines(container).map((li) => li.dataset.logWho)).toEqual(['you', 'them']);
  });

  it('a card a Forge log line names is a hover target for THAT card, by its own id', async () => {
    const { s, m, container } = await liveBoard();
    const islands = m.view!.players.flatMap((p) => [...(p.hand ?? []), ...p.battlefield]).filter((c) => c.card.name === 'Island').map((c) => c.id);
    expect(islands.length).toBeGreaterThan(0);
    const named = islands.at(-1)!;
    s.send(logged('Island - Add U.', 'MANA', [{ id: named, name: 'Island' }]));
    await waitFor(() => expect(lines(container)).toHaveLength(1));
    const name = lines(container)[0]!.querySelector<HTMLElement>('.game-log__card')!;
    expect(name.dataset.logCard).toBe('Island');
    expect(Number(name.dataset.inspectIds!.split(',')[0]), 'the named card first, for the inspector').toBe(named);
    // A name Forge's line did not list is plain text, even when the board holds a card of that name.
    s.send(logged('Bob discards Island.', 'DISCARD', []));
    await waitFor(() => expect(lines(container)).toHaveLength(2));
    expect(lines(container)[1]!.querySelectorAll('.game-log__card')).toHaveLength(0);
  });

  it('a card name the viewer’s own board holds is a tab stop, and hovering it draws the card through the inspector', async () => {
    const { s, m, container } = await liveBoard();
    s.send(says('paid U — Island, Izzet Guildgate'));
    await waitFor(() => expect(lines(container)).toHaveLength(1));
    const names = [...lines(container)[0]!.querySelectorAll<HTMLElement>('.game-log__card')];
    expect(names.map((n) => n.dataset.logCard)).toEqual(['Island', 'Izzet Guildgate']);
    expect(names.map((n) => n.tabIndex), 'the keyboard gets what the pointer gets').toEqual([0, 0]);
    // The line still READS as the line: wrapping a name changes no text.
    expect(lines(container)[0]!.textContent).toBe('paid U — Island, Izzet Guildgate');
    // The name points at the cards of that name the view holds; the inspector resolves one.
    const islandIds = m.view!.players.flatMap((p) => [...(p.hand ?? []), ...p.battlefield]).filter((c) => c.card.name === 'Island').map((c) => c.id);
    expect(islandIds.length).toBeGreaterThan(0);
    expect(names[0]!.dataset.inspectIds!.split(',').map(Number).sort()).toEqual(expect.arrayContaining(islandIds));
    // Nothing is drawn until it is wanted, and then it is the inspector's own panel.
    expect(container.querySelector('[data-inspect]')).toBeNull();
    fireEvent.pointerOver(names[0]!, { pointerType: 'mouse' });
    await waitFor(() => expect(container.querySelector('[data-inspect]')).not.toBeNull());
    expect(container.querySelector('[data-inspect] .card__name')!.textContent).toBe('Island');
    // P12: there is no second hover display — the log's own peek is gone.
    expect(container.querySelector('[data-testid="live-log-peek"]')).toBeNull();
    expect(container.querySelector('.live__log-peek')).toBeNull();
    fireEvent.pointerOut(names[0]!, { pointerType: 'mouse', relatedTarget: container });
    await waitFor(() => expect(container.querySelector('[data-inspect]')).toBeNull());
  });

  it('a log name whose card has no tile on the page draws NOTHING — it does not get a surface of its own', async () => {
    const { s, container } = await liveBoard();
    s.send(says('paid U — Island'));
    await waitFor(() => expect(lines(container)).toHaveLength(1));
    const name = lines(container)[0]!.querySelector<HTMLElement>('.game-log__card')!;
    name.dataset.inspectIds = '999999';
    fireEvent.pointerOver(name, { pointerType: 'mouse' });
    expect(container.querySelector('[data-inspect]')).toBeNull();
    expect(container.querySelector('[data-testid="live-log-peek"]')).toBeNull();
  });

  it('a name the viewer’s board does not hold is left as text: we have no card to show', async () => {
    const { s, container } = await liveBoard();
    s.send(says('paid B — Swamp'));
    await waitFor(() => expect(lines(container)).toHaveLength(1));
    expect(lines(container)[0]!.querySelectorAll('.game-log__card')).toHaveLength(0);
    expect(lines(container)[0]!.textContent).toBe('paid B — Swamp');
  });
});

describe('a decision window has the panel line of every other dialog', () => {
  /*
   * The operator, 2026-10-26: "it only happens on decision windows, not other modals. i see the non-curved
   * edges have a color". The site trim's scooped frame cuts a panel's corners, so an accent border showed
   * only along the straight edges, on the questions and the confirmation and nowhere else.
   */
  it('neither the question sheet nor the confirmation draws its border in the accent', () => {
    const css = `${liveCss()}\n${readSheet(import.meta.dirname ?? 'games/magic/ui/src/play/live', '../prompts/ConfirmPrompt.css')}`;
    const rule = (selector: string): string => css.slice(css.indexOf(`${selector} {`)).split('}')[0] ?? '';
    expect(rule('.live__prompt > .prompt,\n.live__prompt > .confirm')).not.toMatch(/border/);
    expect(rule('\n.confirm')).toMatch(/border: 1px solid var\(--line\);/);
  });
});

/*
 * Wave 42 §L, W1. Operator: *"if opponent is choosing to play/draw something
 * needs to be showing on the other persons screen as well. i think the
 * coinflip prompt should be shown to both players at once. and for the one
 * who lost they get the waiting prompt. same for mulligan, if opponent is
 * chosing to mulligan we need some waiting prompt."* `isWaitingForOpponent`'s
 * small line (above) fires identically for the ordinary mid-game wait AND
 * the pregame one; this is the pregame-only pop-up the operator asked for,
 * in the decision area, the same `.confirm` card chrome the winner's own
 * Play/Draw and Keep/Mulligan pop-ups use. See
 * `isWaitingForPregameDecision`'s own note on why `view.turn` is the signal
 * — Forge sends the losing/non-deciding seat no wire text for this moment at
 * all.
 */
describe('W1 — the pregame decision-area pop-up (the coin toss, either seat’s opening mulligan)', () => {
  const GAME_KEY = String(deltaKey(DELTA_TYPE.game, 1));
  const setTurn = (m: LiveMatch, turn: number) =>
    parseServerFrame(deltaFrame(m.view!.seq + 1, { [GAME_KEY]: { _type: DELTA_TYPE.game, _id: 1, Turn: { t: 'int', v: turn } } }));

  /*
   * The toss sounds only while its coin is in the air (`tossSounds`: under FLIP_MS after `at`), and a
   * loaded runner can take longer than that to draw the seats frame (jit-claw-10, 2026-12-30: this file
   * ran 113 s against 16 s here, and the toss had landed before the board saw it). So the clock stands
   * at the toss's own moment for the rest of the test.
   */
  const pinClock = (): number => {
    const at = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at);
    onTestFinished(() => clock.mockRestore());
    return at;
  };

  it('a fresh coin toss in the pregame sounds Game start once, and says so in the match log', async () => {
    const { s, m } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(setTurn(m, 0));
    await untilMatch(m, () => expect(m.view!.turn).toBe(0));
    const at = pinClock();
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId, coinToss: { winner: 1, at } },
      { seat: 1, claimed: true, playerId: them.id, name: them.name, coinToss: { winner: 1, at } },
    ]);
    await waitFor(() => expect(soundCalls.filter((e) => e.role === 'g.game-start')).toHaveLength(1));
    await waitFor(() =>
      expect(s.received.some((r) => r.event === 'forge:client' && (r.payload as { data: Record<string, unknown> }).data.why === 'toss')).toBe(true),
    );
    // The same toss again (a re-sent seats frame) does not sound it twice.
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId, coinToss: { winner: 1, at } },
      { seat: 1, claimed: true, playerId: them.id, name: them.name, coinToss: { winner: 1, at } },
    ]);
    await new Promise((r) => setTimeout(r, 50));
    expect(soundCalls.filter((e) => e.role === 'g.game-start')).toHaveLength(1);
  });

  // The operator, 2026-11-28: the coin toss sounded again on going back into the match screen.
  it('a board drawn again on the same match (back to the match screen) sounds none of its one-shot cues again', async () => {
    const { s, m, unmount } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    const me = viewerOf(m.view!)!;
    s.send(
      parseServerFrame({ kind: 'notify', method: 'message', message: `${me.name} rolled 14`, title: '', roll: { player: { kind: 'player', id: me.id }, sides: 20, results: [14], source: null } }),
    );
    s.send(
      parseServerFrame({
        kind: 'notify',
        method: 'message',
        message: `${them.name}’s flip comes up heads`,
        title: '',
        flip: { player: { kind: 'player', id: them.id }, outcome: 'heads', won: null, source: null },
      }),
    );
    s.send(setTurn(m, 0));
    await untilMatch(m, () => expect(m.view!.turn).toBe(0));
    const at = pinClock();
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId, coinToss: { winner: 1, at } },
      { seat: 1, claimed: true, playerId: them.id, name: them.name, coinToss: { winner: 1, at } },
    ]);
    const once = ['g.game-start', 'g.coin-flip', 'g.die-roll'];
    const heard = () => soundCalls.filter((e) => once.includes(e.role)).map((e) => e.role).sort();
    await waitFor(() => expect(heard()).toEqual(['g.coin-flip', 'g.die-roll', 'g.game-start']));
    unmount();
    render(createElement(LiveBoard, { match: m }));
    await new Promise((r) => setTimeout(r, 100));
    expect(heard(), 'each sounded once, for its own moment').toEqual(['g.coin-flip', 'g.die-roll', 'g.game-start']);
  });

  it('a coin toss that has already landed when the board is drawn does not sound', async () => {
    const { s, m } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(setTurn(m, 0));
    await untilMatch(m, () => expect(m.view!.turn).toBe(0));
    const at = Date.now() - FLIP_MS - 1000;
    s.sendSeats([
      { seat: 0, claimed: true, playerId: m.playerId, coinToss: { winner: 1, at } },
      { seat: 1, claimed: true, playerId: them.id, name: them.name, coinToss: { winner: 1, at } },
    ]);
    await untilMatch(m, () => expect(m.coinToss).not.toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(soundCalls.map((e) => e.role)).not.toContain('g.game-start');
  });

  it('a die thrown and a coin flipped in the game each sound their own slot as they start, the other seat’s quieter, and say so in the match log', async () => {
    const { s, m } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    const me = viewerOf(m.view!)!;
    const telemetry = () => s.received.filter((r) => r.event === 'forge:client').map((r) => (r.payload as { data: Record<string, unknown> }).data);
    s.send(
      parseServerFrame({ kind: 'notify', method: 'message', message: `${me.name} rolled 14`, title: '', roll: { player: { kind: 'player', id: me.id }, sides: 20, results: [14], source: null } }),
    );
    await waitFor(() => expect(soundCalls.filter((e) => e.role === 'g.die-roll')).toEqual([expect.objectContaining({ role: 'g.die-roll', seat: 'me' })]));
    await waitFor(() => expect(telemetry()).toContainEqual(expect.objectContaining({ why: 'throw', roles: 'g.die-roll' })));
    s.send(
      parseServerFrame({
        kind: 'notify',
        method: 'message',
        message: `${them.name}’s flip comes up heads`,
        title: '',
        flip: { player: { kind: 'player', id: them.id }, outcome: 'heads', won: null, source: null },
      }),
    );
    await waitFor(() => expect(soundCalls.filter((e) => e.role === 'g.coin-flip')).toEqual([expect.objectContaining({ role: 'g.coin-flip', seat: 'opp' })]));
    await waitFor(() => expect(telemetry()).toContainEqual(expect.objectContaining({ why: 'throw', roles: 'g.coin-flip@opp' })));
    expect(soundCalls.map((e) => e.role), 'an in-game flip is not the toss').not.toContain('g.game-start');
  });

  it(
    'shows the decision-area pop-up, named, while turn is still 0 and it is not the viewer’s move — the same ' +
      'signal covers the coin toss and either seat’s opening mulligan, since Forge tells this client nothing else',
    async () => {
      const { s, m, getByTestId } = await liveBoard();
      const theirName = m.view!.players.find((p) => !p.isViewer)!.name;
      // The server's own fact, same as T2's first case above;
      // turn 0 is the only extra fact pregame carries.
      await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
      expect(isWaitingForOpponent(m)).toBe(true);
      s.send(setTurn(m, 0));
      await untilMatch(m, () => expect(m.view!.turn).toBe(0));

      const waiting = await waitFor(() => getByTestId('live-waiting-pop'));
      // Pregame has no Forge text for this moment at all (see
      // `isWaitingForPregameDecision`'s own note) — the plain sentence, not
      // the verb table `sendTheirWaitingOn`'s fact would otherwise pick.
      expect(waiting.textContent).toBe(`Waiting for ${theirName}…`);
      expect(isWaitingForPregameDecision(m)).toBe(true);
    },
  );

  it('carries the server’s own verb-based sentence once turn is 1 or more — mid-game priority keeps its own shape, not the pregame’s plain one', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const theirName = m.view!.players.find((p) => !p.isViewer)!.name;
    // The default fixture is already turn 14 — mid-game.
    expect(m.view!.turn).toBeGreaterThan(0);
    await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
    const waiting = await waitFor(() => getByTestId('live-waiting-pop'));
    expect(waiting.textContent).toBe(`Waiting for ${theirName} to decide…`);
    expect(isWaitingForPregameDecision(m)).toBe(false);
  });

  it('is gone once it is the viewer’s own move, even at turn 0 — it is "my move", not pregame waiting', async () => {
    const { s, m, queryByTestId } = await liveBoard();
    s.send(setTurn(m, 0));
    s.send(
      parseServerFrame(buttonsFrame({ label1: 'Play', label2: 'Draw' })),
    );
    await untilMatch(m, () => expect(m.buttons?.enable1).toBe(true));
    expect(isWaitingForPregameDecision(m)).toBe(false);
    expect(queryByTestId('live-waiting-pop')).toBeNull();
  });

  it('the stack band stands aside for the pregame pop-up too, the same as any other question', async () => {
    const { s, m, getByTestId, container } = await liveBoard();
    await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
    s.send(setTurn(m, 0));
    await waitFor(() => getByTestId('live-waiting-pop'));
    expect(container.querySelector('[data-testid="board-mid"]')?.hasAttribute('data-question')).toBe(true);
  });
});

/*
 * ── T4 (shape 1, lane G’s `ConfirmPrompt`) — every yes/no that is an ANSWER
 * moves to the decision area; a priority pass and a mana payment stay on the
 * control bar. See `docs/planning/wave36-evidence/g-shape1.md`.
 */
/*
 * The operator, 2026-10-10: *"for things like 'Use triggered ability of Soul's Attendant? Triggered by:
 * Soul Warden' can we add a checkmark that allows me to always yes?"* — an optional trigger's confirm
 * carries the trigger (`confirmAbility.trigger`); ticked, the answer pressed goes to Forge to keep.
 */
/*
 * A player, 2026-11-28: *"The popup should tell the second player whether the first player has
 * mulliganed and how many cards they kept."* The bridge sends where each other player's opening hand
 * stands on the Keep/Mulligan prompt (`mulligans`), and the popup says it under the question.
 */
describe("the Keep/Mulligan popup says where the other player's hand stands", () => {
  const keepPrompt = (mulligans?: { player: { kind: 'player'; id: number }; mulligans: number; kept?: number }[]) =>
    parseServerFrame({
      kind: 'notify',
      method: 'showPromptMessage',
      player: { kind: 'player', id: 0 },
      message: 'Bob is going first.\nAlice, you are going 2nd.\n\nDo you want to keep your hand?',
      card: null,
      ...(mulligans === undefined ? {} : { mulligans }),
    });

  it('kept after a mulligan, or mulliganed and still deciding, under the question; nothing when nothing is known', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(keepPrompt([{ player: { kind: 'player', id: them.id }, mulligans: 1, kept: 6 }]));
    s.send(parseServerFrame(buttonsFrame({ label1: 'Keep', label2: 'Mulligan' })));
    await waitFor(() => expect(getByTestId('live-confirm').textContent).toContain('keep your hand?'));
    expect(getByTestId('prompt-source-text').textContent).toBe(`${them.name} mulliganed and kept 6`);

    s.send(keepPrompt([{ player: { kind: 'player', id: them.id }, mulligans: 2 }]));
    s.send(parseServerFrame(buttonsFrame({ label1: 'Keep', label2: 'Mulligan' })));
    await waitFor(() => expect(getByTestId('prompt-source-text').textContent).toBe(`${them.name} mulliganed twice`));

    s.send(keepPrompt());
    s.send(parseServerFrame(buttonsFrame({ label1: 'Keep', label2: 'Mulligan' })));
    await waitFor(() => expect(queryByTestId('prompt-source-text')).toBeNull());
  });
});

describe("an optional trigger's confirm has an Always box", () => {
  const KEY = 'Whenever another creature enters the battlefield, you may gain 1 life.';

  function triggerFrames() {
    return [
      parseServerFrame({ ...promptFrame("Use triggered ability of Soul's Attendant?\nTriggered by: Memnite"), confirmAbility: { hostCard: { kind: 'card', id: 40 }, abilityId: 7, trigger: { key: KEY, name: "Soul's Attendant" } } }),
      parseServerFrame(buttonsFrame({ label1: 'Yes', label2: 'No' })),
    ];
  }
  const sentEvents = (s: { received: { event: string }[] }) =>
    s.received.filter((r) => r.event === 'forge:trigger-decision' || r.event === 'forge:c2s').map((r) => r.event);
  const decisionsSent = (s: { received: { event: string; payload: unknown }[] }) =>
    s.received.filter((r) => r.event === 'forge:trigger-decision').map((r) => r.payload);

  it('ticked with Yes: ACCEPT for the trigger goes before the press', async () => {
    const { s, getByTestId } = await liveBoard();
    for (const f of triggerFrames()) s.send(f);
    const always = (await waitFor(() => getByTestId('live-confirm-always'))) as HTMLInputElement;
    expect(always.checked).toBe(false);
    fireEvent.click(always);
    fireEvent.click(getByTestId('prompt-confirm-yes'));
    await waitFor(() => expect(sentEvents(s)).toEqual(['forge:trigger-decision', 'forge:c2s']));
    expect(decisionsSent(s)).toEqual([{ matchId: s.matchId, key: KEY, decision: 'ACCEPT' }]);
  });

  it('ticked with No: DECLINE', async () => {
    const { s, getByTestId } = await liveBoard();
    for (const f of triggerFrames()) s.send(f);
    fireEvent.click(await waitFor(() => getByTestId('live-confirm-always')));
    fireEvent.click(getByTestId('prompt-confirm-no'));
    await waitFor(() => expect(sentEvents(s)).toEqual(['forge:trigger-decision', 'forge:c2s']));
    expect(decisionsSent(s)).toEqual([{ matchId: s.matchId, key: KEY, decision: 'DECLINE' }]);
  });

  it('unticked, the press is all that is sent; a confirm that is not a trigger has no box', async () => {
    const { s, getByTestId, queryByTestId } = await liveBoard();
    for (const f of triggerFrames()) s.send(f);
    await waitFor(() => getByTestId('live-confirm-always'));
    fireEvent.click(getByTestId('prompt-confirm-yes'));
    await waitFor(() => expect(sentEvents(s)).toEqual(['forge:c2s']));

    s.send(parseServerFrame(promptFrame('Watery Grave\n\nPay 2 life?')));
    s.send(parseServerFrame(buttonsFrame({ label1: 'Yes', label2: 'No' })));
    await waitFor(() => expect(getByTestId('live-confirm').textContent).toContain('Pay 2 life?'));
    expect(queryByTestId('live-confirm-always')).toBeNull();
  });

  it('the settings list what the server says Forge remembers, and a clear sends ASK', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard(0, true);
    expect(queryByTestId('live-settings-trigger')).toBeNull();
    s.sendTriggerDecisions([{ key: KEY, name: "Soul's Attendant", decision: 'ACCEPT' }]);
    await untilMatch(m, () => expect(m.triggerDecisions).toHaveLength(1));
    expect(getByTestId('live-settings-trigger').textContent).toBe("Soul's Attendant — always yes");
    fireEvent.click(getByTestId('live-settings-trigger-clear'));
    await waitFor(() => expect(decisionsSent(s)).toEqual([{ matchId: s.matchId, key: KEY, decision: 'ASK' }]));
    s.sendTriggerDecisions([]);
    await waitFor(() => expect(queryByTestId('live-settings-trigger')).toBeNull());
  });
});

describe('T4 — every yes/no confirm is the pop-up, never the control bar', () => {
  it('the shockland’s "pay 2 life?" (Yes/No) renders in the decision area, and the control box answers none of it', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    for (const f of [promptFrame('Watery Grave\n\nPay 2 life?'), buttonsFrame({ label1: 'Yes', label2: 'No' })]) s.send(parseServerFrame(f));

    await waitFor(() => expect(getByTestId('live-confirm-host')).toBeTruthy());
    expect(getByTestId('live-confirm').textContent).toContain('Pay 2 life?');
    expect(getByTestId('prompt-confirm-yes').textContent).toBe('Yes');
    expect(getByTestId('prompt-confirm-no').textContent).toBe('No');
    expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(true);
    expect(queryByTestId('live-decision'), 'one pop-up at a time').toBeNull();

    const before = m.stats.replies;
    fireEvent.click(getByTestId('prompt-confirm-yes'));
    await untilMatch(m, () => expect(m.stats.replies).toBe(before + 1));
    expect(
      (await s.framesFrom(m)).some((f) => f.ok && f.value.kind === 'act' && f.value.method === 'selectButtonOk'),
    ).toBe(true);
  });

  it('the "No" side sends Forge’s cancel, the same sender the bar already uses', async () => {
    const { s, m, getByTestId } = await liveBoard();
    for (const f of [promptFrame('Watery Grave\n\nPay 2 life?'), buttonsFrame({ label1: 'Yes', label2: 'No' })]) s.send(parseServerFrame(f));
    await waitFor(() => getByTestId('prompt-confirm-no'));

    fireEvent.click(getByTestId('prompt-confirm-no'));
    await untilMatch(m, () => expect(m.stats.replies).toBe(1));
    expect(
      (await s.framesFrom(m)).some((f) => f.ok && f.value.kind === 'act' && f.value.method === 'selectButtonCancel'),
    ).toBe(true);
  });

  it('the mulligan’s Keep/Mulligan is the same pop-up, with Forge’s own words', async () => {
    const { s, getByTestId } = await liveBoard();
    for (const f of [promptFrame('Keep this hand of seven?'), buttonsFrame({ label1: 'Keep', label2: 'Mulligan' })]) s.send(parseServerFrame(f));

    await waitFor(() => getByTestId('live-confirm-host'));
    expect(getByTestId('prompt-confirm-yes').textContent).toBe('Keep');
    expect(getByTestId('prompt-confirm-no').textContent).toBe('Mulligan');
  });

  /*
   * The bar-stuck clock judges the bar the server has sent, not the one last drawn. Three CI matches
   * at the mulligan (2026-11-24, every page drawing a few frames a second): the seat pressed Keep, the
   * server took the bar off within milliseconds, and the press's 2 s clock ran out with that dead bar
   * already on the match but not yet drawn. `held` was reported with Keep and Mulligan both off — a
   * seat that had already answered, failing every spec's dead-bar check.
   */
  describe('bar-stuck after a press', () => {
    const stuckReports = (emit: { mock: { calls: unknown[][] } }) =>
      emit.mock.calls.filter(([, payload]) => (payload as { kind?: string }).kind === 'bar-stuck').map(([, payload]) => (payload as { data: { phase: string } }).data);
    const keepOff = parseServerFrame(buttonsFrame({ label1: 'Keep', label2: 'Mulligan', enable1: false, enable2: false, focus1: false }));

    async function pressedKeep() {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const board = await liveBoard();
      for (const f of [promptFrame('Alice, you are going first!\n\nDo you want to keep your hand?'), buttonsFrame({ label1: 'Keep', label2: 'Mulligan' })]) board.s.send(parseServerFrame(f));
      const keep = await waitFor(() => board.getByTestId('prompt-confirm-yes'));
      const emit = vi.spyOn(board.m.transport, 'emit');
      fireEvent.click(keep);
      return { ...board, emit };
    }

    it('the server’s dead bar reached the match before the board drew it: not stuck, nothing reported', async () => {
      const { m, emit } = await pressedKeep();
      setTimeout(() => ingest(m, { matchId: m.matchId, cursor: { ...m.cursor!, seq: m.cursor!.seq + 1 }, frame: keepOff }), BAR_STUCK_MS - 100);
      act(() => {
        vi.advanceTimersByTime(BAR_STUCK_MS + 100);
      });
      act(() => {
        vi.advanceTimersByTime(2 * BAR_STUCK_MS);
      });
      expect(m.buttons?.enable1).toBe(false);
      expect(stuckReports(emit)).toEqual([]);
    });

    it('a press the server never answers is still reported, and cleared when the bar comes', async () => {
      const { s, m, emit } = await pressedKeep();
      act(() => {
        vi.advanceTimersByTime(BAR_STUCK_MS + 100);
      });
      expect(stuckReports(emit).map((r) => r.phase)).toEqual(['held']);
      s.send(keepOff);
      await untilMatch(m, () => expect(m.buttons?.enable1).toBe(false));
      await waitFor(() => expect(stuckReports(emit).map((r) => r.phase)).toEqual(['held', 'cleared']));
    });
  });

  it('an ordinary priority pass (OK/End Turn) with nothing on the stack is the pass pop-up, never the yes/no one', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    s.send(stackDelta(m));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(0));
    for (const f of [promptFrame('Priority: you'), buttonsFrame({ label2: 'End Turn' })]) s.send(parseServerFrame(f));

    await waitFor(() => expect(getByTestId('live-decision-ok').textContent).toBe('Next Phase'));
    expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(false);
    expect(queryByTestId('live-confirm-host')).toBeNull();
  });

  it('a mana payment’s Auto/Cancel is not the yes/no pop-up — AUTO_PAY_LABEL is one of the excluded mechanical words', async () => {
    const { s, getByTestId, queryByTestId } = await liveBoard();
    for (const f of [promptFrame('Pay Mana Cost: {1}'), buttonsFrame({ label1: 'Auto' })]) s.send(parseServerFrame(f));

    // Forge named no card, so there is no payment window either: the bar is the decision pop-up's.
    await waitFor(() => getByTestId('live-decision'));
    expect(queryByTestId('live-confirm-host')).toBeNull();
  });

  it('the coin toss keeps PlayOrDrawPrompt — the two pop-ups are mutually exclusive by construction', async () => {
    const { s, getByTestId, queryByTestId } = await liveBoard();
    for (const f of [promptFrame('You have won the coin toss.\n\nPlay or draw?'), buttonsFrame({ label1: 'Play', label2: 'Draw' })]) s.send(parseServerFrame(f));

    await waitFor(() => getByTestId('live-play-or-draw-host'));
    expect(queryByTestId('live-confirm-host')).toBeNull();
  });

  /*
   * T4, finished: the bar used to keep showing Forge's own word (`Keep`,
   * `Yes`, `Play`, …) while the pop-up already showed it — a disabled bar
   * repeating the unanswered question. The operator: *"never put yes/no there,
   * always the big pop-up."* Wave 51 makes the box's words ours outright; these
   * two pin that for both pop-ups.
   */
  it('T4, finished: the box reads only its own words while the yes/no pop-up is up', async () => {
    const { s, getByTestId } = await liveBoard();
    for (const f of [promptFrame('Keep this hand of seven?'), buttonsFrame({ label1: 'Keep', label2: 'Mulligan' })]) s.send(parseServerFrame(f));

    await waitFor(() => getByTestId('live-confirm-host'));
    expect(getByTestId('live-buttons').textContent).toBe('End TurnFull control↶UndoRestart turnConcede');
  });

  it('T4, finished: the box never says "Play" while the coin-toss pop-up is up', async () => {
    const { s, getByTestId } = await liveBoard();
    for (const f of [promptFrame('You have won the coin toss.\n\nPlay or draw?'), buttonsFrame({ label1: 'Play', label2: 'Draw' })]) s.send(parseServerFrame(f));

    await waitFor(() => getByTestId('live-play-or-draw-host'));
    expect(getByTestId('live-buttons').textContent).toBe('End TurnFull control↶UndoRestart turnConcede');
  });

  /*
   * The stack band stands aside for a question (items 7 and 13,
   * `Board.tsx`'s `data-question` on `board-mid`) — before this wave that
   * only covered the fifteen `ask`s and a mana payment; the yes/no pop-up and
   * the coin toss are two more things that cover the same column and used to
   * leave the band roomy underneath them.
   */
  it('the stack band stands aside for the yes/no pop-up too, the same as any other question', async () => {
    const { s, getByTestId, container } = await liveBoard();
    for (const f of [promptFrame('Keep this hand of seven?'), buttonsFrame({ label1: 'Keep', label2: 'Mulligan' })]) s.send(parseServerFrame(f));

    await waitFor(() => getByTestId('live-confirm-host'));
    expect(container.querySelector('[data-testid="board-mid"]')?.hasAttribute('data-question')).toBe(true);
  });

  it('the stack band stands aside for the coin-toss pop-up too', async () => {
    const { s, getByTestId, container } = await liveBoard();
    for (const f of [promptFrame('You have won the coin toss.\n\nPlay or draw?'), buttonsFrame({ label1: 'Play', label2: 'Draw' })]) s.send(parseServerFrame(f));

    await waitFor(() => getByTestId('live-play-or-draw-host'));
    expect(container.querySelector('[data-testid="board-mid"]')?.hasAttribute('data-question')).toBe(true);
  });
});

/*
 * The operator, 2026-10-06: *"any 'Ok' situations are popups decisions
 * instead"* and *"keep the same … buttons in the control box at all times? just
 * grey out … when they are not relevant."* Then 2026-10-24: *"the 'next phase'
 * button must go and instead we should use the decision modal for passing
 * priority always"*, its button saying what the player agrees to.
 */
describe('the control box is fixed furniture; every answer to Forge, passing priority included, is the decision pop-up', () => {
  const notify = (raw: unknown) => parseServerFrame(raw);

  const box = (getByTestId: (id: string) => HTMLElement) => ({
    labels: [...getByTestId('live-buttons').querySelectorAll('button')].map((el) => el.textContent),
    endTurn: !(getByTestId('live-button-end-turn') as HTMLButtonElement).disabled,
  });
  const FOUR = ['End Turn', 'Full control', '↶Undo', 'Restart turn', 'Concede'];
  const acts = (s: ReplayServer) =>
    s.clientFrames().flatMap((f) => (f.ok && f.value.kind === 'act' ? [f.value.method] : []));
  const ok = (queryByTestId: (id: string) => HTMLElement | null) => queryByTestId('live-decision-ok')?.textContent ?? null;

  it('draws the same four buttons in every state; the pop-up answers the pass, with words for what it does', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    const states: [string, () => unknown[], { endTurn: boolean; ok: string | null }][] = [
      ['no bar yet', () => [], { endTurn: false, ok: null }],
      ['priority with spells on the stack', () => [notify(promptFrame('Priority: you')), notify(buttonsFrame({ label2: 'End Turn' }))], { endTurn: true, ok: 'Resolve' }],
      ['priority, stack empty', () => [stackDelta(m), notify(promptFrame('Priority: you')), notify(buttonsFrame({ label2: 'End Turn' }))], { endTurn: true, ok: 'Next Phase' }],
      ['priority after a mana tap (OK + Undo), stack empty', () => [notify(buttonsFrame({ label2: 'Undo (1)' }))], { endTurn: false, ok: 'Next Phase' }],
      ['a yes/no', () => [notify(promptFrame('Pay 2 life?')), notify(buttonsFrame({ label1: 'Yes', label2: 'No' }))], { endTurn: false, ok: null }],
      ['the coin toss', () => [notify(promptFrame('Play or draw?')), notify(buttonsFrame({ label1: 'Play', label2: 'Draw' }))], { endTurn: false, ok: null }],
      ['a target being chosen', () => [notify(promptFrame('Select targets for Lightning Bolt')), notify(buttonsFrame({ enable1: false, focus1: false }))], { endTurn: false, ok: null }],
      ['a payment', () => [notify(buttonsFrame({ label1: 'Auto' })), notify(promptFrame('Pay Mana Cost: {1}', { card: mine[0]! }))], { endTurn: false, ok: null }],
    ];
    for (const [what, frames, expected] of states) {
      for (const f of frames()) s.send(f as never);
      await waitFor(() => expect({ ...box(getByTestId), ok: ok(queryByTestId) }, what).toEqual({ labels: FOUR, ...expected }));
      expect(queryByTestId('live-button-next-phase'), `${what}: no Next Phase in the box`).toBeNull();
      // One pop-up at a time, whichever it is.
      const popups = ['live-decision', 'live-confirm', 'live-play-or-draw', 'live-payment'].filter((id) => queryByTestId(id) !== null);
      expect(popups.length, `${what}: ${popups.join(', ')}`).toBeLessThanOrEqual(1);
    }
  });

  it('priority with spells on the stack: the pop-up’s Resolve passes; End Turn stays in the box', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    expect(m.view!.stack.length, 'the fixture has spells on the stack').toBeGreaterThan(0);
    for (const f of [promptFrame('Priority: you\nStack: Direct Current'), buttonsFrame({ label2: 'End Turn' })]) s.send(notify(f));

    const popup = await waitFor(() => getByTestId('live-decision'));
    expect(getByTestId('live-decision-host').className).toBe('live__prompt');
    expect(popup.textContent).toContain('Stack: Direct Current');
    expect(getByTestId('live-decision-ok').textContent).toBe('Resolve');
    expect(getByTestId('live-decision-host').hasAttribute('data-pass'), 'a stack to resolve is a question the zoom stands beside').toBe(false);
    expect(queryByTestId('live-decision-cancel'), 'End Turn is the box’s, never drawn twice').toBeNull();
    expect(box(getByTestId)).toEqual({ labels: FOUR, endTurn: true });
    expect(getByTestId('board-mid').hasAttribute('data-question'), 'the stack knows a question is up').toBe(true);

    fireEvent.click(getByTestId('live-decision-ok'));
    expect(queryByTestId('live-decision'), 'pressed: the pop-up goes with the bar').toBeNull();
    await waitFor(() => expect(acts(s)).toEqual(['selectButtonOk']));
    act(() => s.holdClock.advance(HOLD_MAX_MS - 1));
    expect(queryByTestId('live-decision'), 'Forge silent, inside the hold').toBeNull();
    // Forge kept the input it showed: its pass is pressable again.
    act(() => s.holdClock.advance(1));
    expect(getByTestId('live-decision-ok').textContent).toBe('Resolve');
  });

  it('the empty-stack pass asks to proceed to the next step, and its one Next Phase button presses Forge’s button one', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    s.send(stackDelta(m));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(0));
    expect(m.view!.phase, 'the fixture is in main 1').toBe('MAIN1');
    for (const f of [promptFrame('Priority: you'), buttonsFrame({ label2: 'End Turn' })]) s.send(notify(f));
    const popup = await waitFor(() => getByTestId('live-decision'));
    expect(popup.querySelector('.confirm__message')!.textContent).toBe('Proceed to Combat?');
    expect(getByTestId('live-decision-ok').textContent).toBe('Next Phase');
    expect(queryByTestId('live-decision-cancel'), 'End Turn is the box’s').toBeNull();
    expect(popup.querySelector<HTMLElement>('.answers')!.hasAttribute('data-start'), 'agreeing to a step: bottom right').toBe(false);
    expect(getByTestId('live-decision-host').hasAttribute('data-pass'), 'the hover zoom does not stand beside the pass').toBe(true);
    fireEvent.click(getByTestId('live-decision-ok'));
    await waitFor(() => expect(acts(s)).toEqual(['selectButtonOk']));
  });

  it('End Turn presses Forge’s button two', async () => {
    const { s, getByTestId } = await liveBoard();
    s.send(notify(buttonsFrame({ label2: 'End Turn' })));
    await waitFor(() => expect(box(getByTestId).endTurn).toBe(true));
    fireEvent.click(getByTestId('live-button-end-turn'));
    await waitFor(() => expect(acts(s)).toContain('selectButtonCancel'));
  });

  it('a target’s Cancel is the pop-up’s, alone, in Forge’s word — and it backs out', async () => {
    const { s, getByTestId, queryByTestId } = await liveBoard();
    for (const f of [promptFrame('Select targets for Lightning Bolt'), buttonsFrame({ enable1: false, focus1: false })]) s.send(notify(f));
    await waitFor(() => getByTestId('live-decision'));
    expect(queryByTestId('live-decision-ok'), 'Forge has not enabled OK: not drawn').toBeNull();
    expect(getByTestId('live-decision-cancel').textContent).toBe('Cancel');
    fireEvent.click(getByTestId('live-decision-cancel'));
    await waitFor(() => expect(acts(s)).toEqual(['selectButtonCancel']));
  });

  it('OK + Undo (N) after a mana tap, stack empty: the pass, and Forge’s Undo is not drawn (the land itself untaps)', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    s.send(stackDelta(m));
    s.send(notify(buttonsFrame({ label2: 'Undo (1)' })));
    await waitFor(() => expect(getByTestId('live-decision-ok').textContent).toBe('Next Phase'));
    expect(queryByTestId('live-decision-cancel')).toBeNull();
    expect(box(getByTestId)).toEqual({ labels: FOUR, endTurn: false });
  });

  it('OK + Undo (N) with spells on the stack: Resolve, and Forge’s Undo is not drawn beside it either', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    expect(m.view!.stack.length, 'the fixture has spells on the stack').toBeGreaterThan(0);
    for (const f of [promptFrame('Priority: you\nStack: Direct Current'), buttonsFrame({ label2: 'Undo (1)' })]) s.send(notify(f));
    await waitFor(() => expect(getByTestId('live-decision-ok').textContent).toBe('Resolve'));
    expect(queryByTestId('live-decision-cancel')).toBeNull();
  });

  it('the payment window and a selection pop-up keep their inputs: no decision pop-up beside them', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    for (const f of [buttonsFrame({ label1: 'Auto' }), promptFrame('Pay Mana Cost: {1}', { card: mine[0]! })]) s.send(notify(f));
    await waitFor(() => getByTestId('live-payment'));
    expect(queryByTestId('live-decision')).toBeNull();

    const GRAVEYARD_CARD = 555001;
    s.send(notify({ kind: 'notify', method: 'setSelectables', cards: [{ kind: 'card', id: GRAVEYARD_CARD }], min: 1, max: 1 }));
    for (const f of [promptFrame('Return a Zombie from your graveyard?'), buttonsFrame({ enable1: false, focus1: false })]) s.send(notify(f));
    await waitFor(() => getByTestId('live-selection-host'));
    expect(queryByTestId('live-decision')).toBeNull();
    expect(queryByTestId('selection-done'), 'Forge has not enabled OK: no Done').toBeNull();

    // Enough picked (min 1 of up to 2): Forge enables OK, and the pop-up's Done is where it is pressed now.
    s.send(notify(buttonsFrame()));
    await waitFor(() => expect(getByTestId('selection-done').textContent).toBe('OK'));
    expect(queryByTestId('live-decision')).toBeNull();
    fireEvent.click(getByTestId('selection-done'));
    await waitFor(() => expect(acts(s)).toContain('selectButtonOk'));
  });

  /*
   * §A.6 — *"why is the stack carousel so much higher than the decision box?
   * thats silly it should be right above the decision box."* jsdom lays out
   * nothing, so the boxes are given; what is pinned is the arithmetic and that
   * the root carries it only while something is in the column.
   */
  /** jsdom has no `ResizeObserver`: this one reports a target as a real one does, once after it is observed and again when a test resizes it. */
  class Resizes {
    static made = 0;
    static all: Resizes[] = [];
    readonly observed = new Set<Element>();
    constructor(private readonly report: ResizeObserverCallback) {
      Resizes.made += 1;
      Resizes.all.push(this);
    }
    observe(el: Element): void {
      this.observed.add(el);
      queueMicrotask(() => {
        if (this.observed.has(el)) this.report([Resizes.entry(el)], this as unknown as ResizeObserver);
      });
    }
    unobserve(el: Element): void {
      this.observed.delete(el);
    }
    disconnect(): void {
      this.observed.clear();
    }
    static entry(target: Element): ResizeObserverEntry {
      return { target, contentRect: new DOMRect(), contentBoxSize: [], borderBoxSize: [], devicePixelContentBoxSize: [] };
    }
    static resize(el: Element): void {
      for (const o of Resizes.all) if (o.observed.has(el)) o.report([Resizes.entry(el)], o as unknown as ResizeObserver);
    }
  }

  it('§A.6: --question-top is the topmost sheet’s top edge in the band’s frame, and only while a question is up', async () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      Resizes.all = [];
    });
    const { s, m, getByTestId, container, rerender } = await liveBoard();
    const rects = new Map<string, number>([
      ['board', 40],
      ['confirm', 340],
    ]);
    const real = Element.prototype.getBoundingClientRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = [...rects].find(([cls]) => this.classList.contains(cls))?.[1];
      return top === undefined ? real.call(this) : new DOMRect(0, top, 200, 120);
    });
    try {
      const root = container.querySelector<HTMLElement>('.live')!;
      // On the band, its one reader: on the root it would restyle the whole table each time the edge moved.
      const band = () => container.querySelector<HTMLElement>('.board__mid')!;
      expect(questionTopOf(root), 'nothing in the column').toBeNull();
      for (const f of [promptFrame('Priority: you\nStack: Direct Current'), buttonsFrame({ label2: 'End Turn' })]) s.send(notify(f));
      await waitFor(() => getByTestId('live-decision'));
      expect(questionTopOf(root)).toBe(300);
      await waitFor(() => expect(band().style.getPropertyValue('--question-top')).toBe('300px'));
      expect(root.style.getPropertyValue('--question-top'), 'never on the root').toBe('');

      // The band moving with no frame from Forge wakes the match's subscribers (the gesture layer's
      // arcs repaint), without a new revision — and an unchanged edge wakes nobody.
      const woken = vi.fn();
      const unsubscribe = subscribe(m, woken);
      const revision = m.revision;
      const made = Resizes.made;
      rerender(createElement(LiveBoard, { match: m }));
      rerender(createElement(LiveBoard, { match: m }));
      expect(Resizes.made, 'a render builds no observer: the one made at mount watches').toBe(made);
      rects.set('confirm', 360);
      act(() => Resizes.resize(container.querySelector('.live__prompt > *')!));
      expect(band().style.getPropertyValue('--question-top'), 'measured on the resize').toBe('320px');
      expect(woken, 'not inside the commit: a landing measured there flies to the wrong slot').not.toHaveBeenCalled();
      await waitFor(() => expect(woken, 'the band moved: subscribers repaint on the next frame').toHaveBeenCalled());
      expect(m.revision, 'and no new revision').toBe(revision);
      woken.mockClear();
      rerender(createElement(LiveBoard, { match: m }));
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      expect(woken, 'nothing moved: nobody woken').not.toHaveBeenCalled();
      unsubscribe();

      pressButton(m, 'ok');
      act(() => {
        m.revision += 1;
      });
      // No pop-up: the last measured edge stands (2026-10-07), so the band neither jumps to the column's top
      // when a pop-up closes nor flashes there for the frame before the next one opens.
      await new Promise((r) => setTimeout(r, 30));
      expect(band().style.getPropertyValue('--question-top'), 'no pop-up: the last edge stands').toBe('320px');
    } finally {
      spy.mockRestore();
    }
  });
});

/*
 * Wave 42 §L. A Forge SELECTION (`setSelectables`) that needs more than the
 * board's own highlighted ring — `classifySelection` (`../prompts/index.ts`,
 * lane P's) is the classifier; these cases are about the HANDOVER into it and
 * what `LiveBoard.tsx` mounts off each of its non-`'none'` answers, the same
 * shape the "what the board is told about Forge's input" cases above take
 * for `selectionOpen`/`declaringAttackers`. No `'confirm'` kind: lane P
 * measured Sanctum of Ugin to be an ordinary bar confirm (already handled by
 * the existing `confirmPrompt`, wave 36's T4), never a selection, and
 * removed the speculative kind — see `SelectionPrompt.tsx`'s own header.
 */
describe('W18/W16 — a selection that is an off-board target or a silent on-board choice', () => {
  const notify = (raw: unknown) => parseServerFrame(raw);

  /*
   * W18, the soft-lock: Relentless Dead's own dies trigger names a card in
   * the graveyard. No board element draws a graveyard card, so
   * `classifySelection` reads `'off-board'` and the picker carries the whole
   * offer — this is the one case `fixtureFrames()`'s own board has no
   * clickable tile for at all.
   */
  it('the picker draws once, whole: never before the input’s own buttons, so its Cancel is there on its first frame', async () => {
    const { s, queryByTestId, getByTestId } = await liveBoard();
    const GRAVEYARD_CARD = 555002;
    const [pick, buttons] = [ notify(selectablesFrame([GRAVEYARD_CARD], 1, 1)), notify(buttonsFrame({ enable1: false, focus1: false })) ];
    for (const f of [notify(promptFrame('Return a Zombie from your graveyard?')), pick!]) s.send(f);
    await new Promise((r) => setTimeout(r, 150));
    expect(queryByTestId('live-selection-host'), 'not drawn while its buttons have not come').toBeNull();
    s.send(buttons!);
    await waitFor(() => getByTestId('live-selection-host'));
    expect(getByTestId('live-selection-host').querySelector('[data-testid="selection-cancel"]'), 'and Cancel with it').not.toBeNull();
  });

  it('a selection naming a card off any battlefield is the picker, not a silent lock', async () => {
    const { s, getByTestId, queryByTestId, container } = await liveBoard();
    const GRAVEYARD_CARD = 555001;
    for (const f of [notify(promptFrame('Return a Zombie from your graveyard?')), notify(selectablesFrame([GRAVEYARD_CARD], 1, 1)), notify(buttonsFrame({ enable1: false, focus1: false }))]) s.send(f);

    await waitFor(() => getByTestId('live-selection-host'));
    expect(getByTestId('live-selection-host').textContent).toContain('Return a Zombie from your graveyard?');
    expect(container.querySelector(`[data-testid="prompt-choice"][data-card-id="${GRAVEYARD_CARD}"]`)).not.toBeNull();
    // A hard (min 1) target offers no "Done" — Forge has not enabled skipping it.
    expect(queryByTestId('selection-done')).toBeNull();
    // The stack stands aside for this pop-up too, the same as any other question.
    expect(container.querySelector('[data-testid="board-mid"]')?.hasAttribute('data-question')).toBe(true);
  });

  /*
   * W16, Worldbreaker: the choice already had a legal board target; what was
   * silent was Forge's own prompt text. `'on-board'` mounts the SAME picker
   * beside the board's own highlight, never in place of it.
   */
  it('a selection naming only on-board cards still gets the titled picker, beside the board\'s own highlight', async () => {
    const { s, m, getByTestId, container } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id);
    expect(mine.length).toBeGreaterThan(0);
    for (const f of [notify(promptFrame('Choose a mode')), notify(selectablesFrame([mine[0]!], 1, 1)), notify(buttonsFrame({ enable1: false, focus1: false }))]) s.send(f);

    await waitFor(() => getByTestId('live-selection-host'));
    expect(getByTestId('live-selection-host').textContent).toContain('Choose a mode');
    // The board's own highlighted ring is untouched — still a real board click target.
    expect(container.querySelector(`[data-board-card="${mine[0]}"][data-selectable]`)).not.toBeNull();
  });

  /*
   * The operator, 2026-10-19, on Bone Shards: the sacrifice sheet read "Destroy target creature or
   * planeswalker. (Additional cost: Sacrifice a creature) Select creature to sacrifice (1 left)".
   * Forge's two real prompts for the cast, with the bridge's split of each (`parts`).
   */
  const BONE_SHARDS = 'Destroy target creature or planeswalker. (Additional cost: Sacrifice a creature)';
  const splitPrompt = (message: string, cardId: number, parts: { question: string; context: string; input: string }) =>
    notify({ ...promptFrame(message, { card: cardId }), parts });
  const sheetOf = (host: HTMLElement) => ({
    question: host.querySelector('.prompt__title')?.textContent ?? null,
    context: host.querySelector('[data-testid="prompt-source-text"]')?.textContent ?? null,
    source: host.querySelector('[data-testid="prompt-source"]')?.getAttribute('data-card-id') ?? null,
  });

  it('Bone Shards’ sacrifice sheet asks the sacrifice alone, beside the spell’s card', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!;
    const shards = mine.hand![0]!.id;
    const creature = mine.battlefield[0]!.id;
    for (const f of [
      splitPrompt(`Bone Shards (${shards})\n - ${BONE_SHARDS}\nSelect creature to sacrifice (1 left)`, shards, { question: 'Select creature to sacrifice (1 left)', context: BONE_SHARDS, input: 'select' }),
      notify(selectablesFrame([creature], 1, 1)), notify(buttonsFrame({ enable1: false, focus1: false })),
    ])
      s.send(f);
    await waitFor(() => getByTestId('live-selection-host'));
    const host = getByTestId('live-selection-host');
    expect(sheetOf(host)).toEqual({ question: 'Select creature to sacrifice (1 left)', context: null, source: String(shards) });
    expect(host.textContent).not.toMatch(/Destroy|Additional cost/);
    // The line keeps Forge's whole words.
    expect(getByTestId('live-says').textContent).toContain('Destroy target creature or planeswalker.');
  });

  it('Bone Shards’ target sheet asks for the target, with what the spell does as its own line under it', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const mine = m.view!.players.find((p) => p.isViewer)!;
    const shards = mine.hand![0]!.id;
    const creature = mine.battlefield[0]!.id;
    for (const f of [
      splitPrompt(`Bone Shards (${shards}) - ${BONE_SHARDS}\n\nSelect target creature or planeswalker`, shards, { question: 'Select target creature or planeswalker', context: BONE_SHARDS, input: 'target' }),
      notify(selectablesFrame([creature], 1, 1)), notify(buttonsFrame({ enable1: false, focus1: false })),
    ])
      s.send(f);
    await waitFor(() => getByTestId('live-selection-host'));
    expect(sheetOf(getByTestId('live-selection-host'))).toEqual({ question: 'Select target creature or planeswalker', context: BONE_SHARDS, source: String(shards) });
  });

  it('clicking a tile in the picker sends the same act a board click would, for an off-board card the board never drew', async () => {
    const { s, m, getByTestId } = await liveBoard();
    // A real card this client already knows (its own hand) but that the board
    // draws as a pile, never a per-card clickable tile — the same "off-board"
    // shape as a graveyard target, and one `selectCard` will actually accept.
    const HAND_CARD = m.view!.players.find((p) => p.isViewer)!.hand![0]!.id;
    for (const f of [notify(promptFrame('Discard a card?')), notify(selectablesFrame([HAND_CARD], 1, 1)), notify(buttonsFrame({ enable1: false, focus1: false }))]) s.send(f);
    await waitFor(() => getByTestId(`live-selection-host`));

    fireEvent.click(getByTestId('prompt-choice'));
    await untilMatch(m, () => expect(m.stats.replies).toBe(1));
    await s.caughtUp(m);
    const sent = s.clientFrames().find((f) => f.ok && f.value.kind === 'act' && f.value.method === 'selectCard');
    expect(sent?.ok && sent.value.kind === 'act' && sent.value.method === 'selectCard' ? sent.value.card.id : null).toBe(HAND_CARD);
  });
});

/*
 * Wave 59 §P, AD4 rule 6. The operator, 2026-10-07: *"why not just show
 * 'Resolve?'"* was wave 53's answer; this wave's design (AD4) supersedes it —
 * the pop-up names what it is asking to resolve.
 */
describe('wave 59 §P — "Resolve {name}?" names the top of the stack', () => {
  /** `match.view.stack[0]`'s own shape (`../adapter.ts`), built by hand so each case pins one field at a time. */
  const stackEntry = (over: Partial<StackEntry>): StackEntry => ({
    id: 1,
    description: 'stack item 1',
    sourceCardId: 9,
    sourceName: 'Remand',
    sourceCard: null,
    controllerName: 'Alice',
    isAbility: false,
    ...over,
  });
  /** Forge's own priority-with-stack status block (`PRIORITY_OVER_STACK`'s own shape, `w20-turn-flow.json`'s real capture). */
  const PRIORITY_WITH_STACK = 'Priority: A\nTurn: 2 (A)\nPhase: Main phase, precombat\nStack: 1 to Resolve.';

  it('a spell names itself', () => {
    expect(decisionMessage(PRIORITY_WITH_STACK, stackEntry({ sourceName: 'Keiga, the Tide Star' }), null)).toBe('Resolve Keiga, the Tide Star?');
  });

  it('a trigger or an ability names its source, with "trigger" — never a bare "Resolve?"', () => {
    expect(decisionMessage(PRIORITY_WITH_STACK, stackEntry({ isAbility: true, sourceName: 'Bitterblossom' }), null)).toBe(
      "Resolve Bitterblossom's trigger?",
    );
  });

  it('no stack item known yet (the view has not caught up to the prompt): the old bare question, never a guessed name', () => {
    expect(decisionMessage(PRIORITY_WITH_STACK, null, null)).toBe('Resolve?');
  });

  it('a stack item that reached this seat with no source name falls back rather than draw "Resolve null?"', () => {
    expect(decisionMessage(PRIORITY_WITH_STACK, stackEntry({ sourceName: null }), null)).toBe('Resolve unknown source?');
  });

  it('priority on an empty stack asks to proceed to the step the rail moves to', () => {
    expect(decisionMessage('Priority: A\nTurn: 2 (A)\nPhase: Main phase, precombat', null, 'Combat')).toBe('Proceed to Combat?');
    expect(decisionMessage('Priority: A', null, 'Declare blockers')).toBe('Proceed to Declare blockers?');
    expect(decisionMessage(PRIORITY_WITH_STACK, stackEntry({ sourceName: 'Remand' }), 'Combat'), 'a stack wins: it resolves, the step does not move').toBe('Resolve Remand?');
  });

  it('the step after each step is the rail\'s next row, combat collapsed outside combat', () => {
    const at = (phase: string) => nextStepName({ phase } as BoardView);
    expect(at('MAIN1')).toBe('Combat');
    expect(at('COMBAT_DECLARE_ATTACKERS')).toBe('Declare blockers');
    expect(at('COMBAT_DECLARE_BLOCKERS'), 'first strike is not a step Forge always runs').toBe('Combat damage');
    expect(at('COMBAT_FIRST_STRIKE_DAMAGE')).toBe('Combat damage');
    expect(at('COMBAT_END')).toBe('Main 2');
    expect(at('END_OF_TURN')).toBe('Cleanup');
    expect(at('CLEANUP')).toBe('Untap');
    expect(at('NOT_A_STEP')).toBeNull();
  });

  it('a prompt that is not the priority-over-stack shape is untouched: Forge\'s own words, same as before this wave', () => {
    expect(decisionMessage('Pay 2 life?', stackEntry({}), null)).toBe('Pay 2 life?');
    expect(decisionMessage('Pay 2 life?', null, null)).toBe('Pay 2 life?');
  });

  it('the real fixture: the decision pop-up names Fire Urchin\'s trigger while it sits on top, then Direct Current once it is the only item left', async () => {
    const { s, m, getByTestId } = await liveBoard();
    expect(m.view!.stack.length, 'the fixture has two items on the stack').toBe(2);
    const [triggerItem, spellItem] = m.view!.stack;
    expect(triggerItem!.isAbility, 'Fire Urchin\'s trigger is on top').toBe(true);
    expect(spellItem!.isAbility, 'Direct Current is the spell underneath').toBe(false);

    for (const f of [
      parseServerFrame(promptFrame(`Priority: you\nTurn: 14 (you)\nPhase: Main phase, precombat\nStack: 2 to Resolve.`)),
      parseServerFrame(buttonsFrame({ label2: 'End Turn' })),
    ]) {
      s.send(f);
    }

    await waitFor(() => expect(getByTestId('live-decision').textContent).toContain(`Resolve ${triggerItem!.sourceName}'s trigger?`));

    // The trigger resolves off the stack — only Direct Current is left.
    s.send(stackDelta(m, [spellItem!.id]));
    s.send(
      parseServerFrame(promptFrame(`Priority: you\nTurn: 14 (you)\nPhase: Main phase, precombat\nStack: 1 to Resolve.`)),
    );

    await waitFor(() => expect(getByTestId('live-decision').textContent).toContain(`Resolve ${spellItem!.sourceName}?`));
  });
});

describe('the priority ring is gated on a real decision, not drawn from Forge’s raw per-frame fact', () => {
  const fakePlayer = (over: Partial<BoardPlayer> & Pick<BoardPlayer, 'id' | 'name'>): BoardPlayer => boardPlayer(over.id, { libraryCount: 40, ...over });
  const fakeView = (players: BoardPlayer[]): BoardView => boardView(players, { turn: 5, phase: 'UPKEEP' });

  describe('withGatedPriority', () => {
    it('draws a player’s hasPriority only while their own side is open', () => {
      const view = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true, hasPriority: true }), fakePlayer({ id: 1, name: 'Them', hasPriority: true })]);
      const out = withGatedPriority(view, false, true);
      expect(out.players.find((p) => p.isViewer)!.hasPriority).toBe(false);
      expect(out.players.find((p) => !p.isViewer)!.hasPriority).toBe(true);
    });

    it('the viewer’s own ring is their open decision alone — lit while they declare blockers, when Forge’s priority player is still the attacker', () => {
      const view = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true, hasPriority: false })]);
      expect(withGatedPriority(view, true, false).players[0]!.hasPriority).toBe(true);
    });

    it('the opponent’s flag is the server’s waiting fact alone — lit while the paced view still says they lack priority (AE16, the ~4.8 s lag behind an End Turn crawl)', () => {
      const view = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true, hasPriority: false }), fakePlayer({ id: 1, name: 'Them', hasPriority: false })]);
      expect(withGatedPriority(view, false, true).players.find((p) => !p.isViewer)!.hasPriority).toBe(true);
      expect(withGatedPriority(view, false, false).players.find((p) => !p.isViewer)!.hasPriority).toBe(false);
    });

    it('returns the SAME view, unchanged, when nothing needs correcting — no object rebuilt most frames', () => {
      const view = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true, hasPriority: false }), fakePlayer({ id: 1, name: 'Them', hasPriority: true })]);
      expect(withGatedPriority(view, false, true)).toBe(view);
    });

    it('rebuilds only when at least one side disagrees, and leaves the other player object untouched', () => {
      const them = fakePlayer({ id: 1, name: 'Them', hasPriority: true });
      const view = fakeView([fakePlayer({ id: 0, name: 'You', isViewer: true, hasPriority: true }), them]);
      const out = withGatedPriority(view, false, true);
      expect(out).not.toBe(view);
      expect(out.players.find((p) => !p.isViewer)).toBe(them);
    });
  });

  describe('through the real board', () => {
    const seatFlag = (container: HTMLElement, who: 'you' | 'opp'): Element | null =>
      container.querySelector(who === 'you' ? '.seat[data-viewer][data-priority]' : '.seat:not([data-viewer])[data-priority]');
    const bothFlagsLit = (container: HTMLElement): boolean => seatFlag(container, 'you') !== null && seatFlag(container, 'opp') !== null;

    const priorityDelta = (seq: number, playerId: number, v: boolean) =>
      parseServerFrame(deltaFrame(seq, { [String(deltaKey(DELTA_TYPE.player, playerId))]: { _type: DELTA_TYPE.player, _id: playerId, HasPriority: { t: 'bool', v } } }));
    // `label2: 'End Turn'`: the control cluster's End Turn button is enabled
    // exactly when Forge's own button two is (`offersEndTurn`), independent
    // of button one.

    it('an auto-passed window’s raw fact ping-pong never reaches the flag — nothing was ever withheld or forwarded for it', async () => {
      const { s, m, container } = await liveBoard();
      const opponentId = m.view!.players.find((p) => !p.isViewer)!.id;
      let seq = m.view!.seq + 1;
      expect(seatFlag(container, 'opp'), 'nothing open for the opponent yet').toBeNull();
      s.send(priorityDelta(seq++, opponentId, true));
      await untilMatch(m, () => expect(m.view!.players.find((p) => !p.isViewer)!.hasPriority).toBe(true));
      expect(seatFlag(container, 'opp'), 'Forge\'s own raw fact flipped, with no server fact behind it').toBeNull();
      s.send(priorityDelta(seq++, opponentId, false));
      await untilMatch(m, () => expect(m.view!.players.find((p) => !p.isViewer)!.hasPriority).toBe(false));
      s.send(priorityDelta(seq, opponentId, true));
      await untilMatch(m, () => expect(m.view!.players.find((p) => !p.isViewer)!.hasPriority).toBe(true));
      expect(seatFlag(container, 'opp'), 'still nothing — the ping-pong alone never moves the drawn flag').toBeNull();
    });

    it('lights for a plain priority hold too — the pop-out ignores `priority` over an empty stack, the flag must not (the 0670a98 regression AE16 found)', async () => {
      const { s, m, container } = await liveBoard();
      s.send(stackDelta(m));
      await untilMatch(m, () => expect(m.view!.stack).toHaveLength(0));
      expect(seatFlag(container, 'opp')).toBeNull();
      await sendTheirWaitingOn(s, m, { method: 'priority', hostCard: null });
      await waitFor(() => expect(seatFlag(container, 'opp')).not.toBeNull());
      expect(container.querySelector('[data-testid="live-waiting-pop"]'), 'and no pop-out for a mere priority hold').toBeNull();
      await sendTheirWaitingOn(s, m, null);
      await waitFor(() => expect(seatFlag(container, 'opp')).toBeNull());
    });

    it('in portrait the bar says the wait for a plain priority hold, the one line Mockup 2 draws, and drops it with the hold', async () => {
      vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const { s, m, container } = await liveBoard();
      s.send(stackDelta(m));
      await untilMatch(m, () => expect(m.view!.stack).toHaveLength(0));
      const said = () => container.querySelector('[data-testid="action-bar"] [data-testid="live-waiting-pop"]');
      expect(said(), 'nothing to wait on yet').toBeNull();
      await sendTheirWaitingOn(s, m, { method: 'priority', hostCard: null });
      await waitFor(() => expect(said()?.textContent).toMatch(/^Waiting for .+…$/));
      expect(container.querySelectorAll('[data-testid="live-waiting-pop"]'), 'said once').toHaveLength(1);
      await sendTheirWaitingOn(s, m, null);
      await waitFor(() => expect(said()).toBeNull());
    });

    it('appears the instant the server reports the opponent genuinely parked on something, and is gone the instant the server clears it — Forge’s paced fact moves neither (AE16)', async () => {
      const { s, m, container } = await liveBoard();
      const opponentId = m.view!.players.find((p) => !p.isViewer)!.id;
      const seq = m.view!.seq + 1;
      expect(seatFlag(container, 'opp')).toBeNull();

      // The server's fact alone lights it, while the paced view still says "no priority".
      await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
      await waitFor(() => expect(seatFlag(container, 'opp')).not.toBeNull());

      // A late raw delta does not move it either way…
      s.send(priorityDelta(seq, opponentId, false));
      await untilMatch(m, () => expect(m.view!.seq).toBe(seq));
      expect(seatFlag(container, 'opp')).not.toBeNull();

      // …the server clearing its fact does.
      await sendTheirWaitingOn(s, m, null);
      await waitFor(() => expect(seatFlag(container, 'opp')).toBeNull());
    });

    it('is off the instant the viewer passes a real window of their own — no stale lit flag left behind', async () => {
      const { s, m, container, getByTestId } = await liveBoard();
      const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
      s.send(priorityDelta(m.view!.seq + 1, viewerId, true));
      s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn', enable1: false, focus1: false })));
      await waitFor(() => expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(false));
      expect(seatFlag(container, 'you'), 'the viewer’s own live window lights their flag').not.toBeNull();

      s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn', enable1: false, enable2: false, focus1: false })));
      await waitFor(() => expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(true));
      expect(seatFlag(container, 'you'), 'passed: no stale flag left lit').toBeNull();
    });

    it('never lights both flags at once — a stale "waiting for them" fact does not survive the viewer’s own window opening', async () => {
      const { s, m, container, getByTestId } = await liveBoard();
      const opponentId = m.view!.players.find((p) => !p.isViewer)!.id;
      const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
      let seq = m.view!.seq + 1;
      s.send(priorityDelta(seq++, opponentId, true));
      await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
      await waitFor(() => expect(seatFlag(container, 'opp')).not.toBeNull());

      // The viewer's own window opens while the stale "waiting for them" fact has not cleared yet.
      s.send(priorityDelta(seq, viewerId, true));
      s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn', enable1: false, focus1: false })));
      await waitFor(() => expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(false));
      expect(bothFlagsLit(container), 'the viewer’s own live window is never the stale one').toBe(false);
      expect(seatFlag(container, 'you')).not.toBeNull();
    });

    // The operator, 2026-10-11, under full control: "on full control side i see 'Waiting for Hadoku to
    // decide…'" — over his own live End Turn. The flags held; the pop-out read only the viewer's own
    // pop-ups, never a plain live bar.
    it('the waiting pop-out never draws while the viewer holds a live bar of their own', async () => {
      const { s, m, container, getByTestId } = await liveBoard();
      const viewerId = m.view!.players.find((p) => p.isViewer)!.id;
      const pop = () => container.querySelector('[data-testid="live-waiting-pop"]');
      await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
      await waitFor(() => expect(pop()).not.toBeNull());

      s.send(priorityDelta(m.view!.seq + 1, viewerId, true));
      s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn', enable1: false, focus1: false })));
      await waitFor(() => expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(false));
      expect(pop(), 'the viewer’s own bar is live: nothing to wait for').toBeNull();

      s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn', enable1: false, enable2: false, focus1: false })));
      await waitFor(() => expect(pop(), 'passed: the other seat’s decision is theirs again').not.toBeNull());
    });
  });
});

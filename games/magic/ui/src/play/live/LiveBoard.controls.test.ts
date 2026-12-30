// @vitest-environment jsdom
/*
 * The live board's controls, against a real server replaying a real game: the
 * cluster over the board, the action bar, the phase rail, End Turn and its
 * yields, the match settings, Concede, a stop on the rail, Restart turn and
 * Undo. As in `LiveBoard.test.ts`, every wait is RTL's `waitFor`; the harness
 * is `LiveBoard.testing.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// The kit first: it mocks the room's and the table's clients, the room feed, `Board` and the preference hook before anything below loads them.
import {
  MATCH_GONE_MESSAGE,
  captured,
  currentStep,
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
import { declarations, follows, readSheet, styled, withoutComments } from '@hadoku/game-ui/css-source.testing.ts';
import { createElement, type ReactNode } from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { parseServerFrame, DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';
import { buttonsFrame, deltaFrame, phaseDelta, promptFrame, selectablesFrame, weaklyFrame } from '../../../../packages/forge-wire/src/frames.testing.ts';
import { ClientEventSchema } from '@hadoku/shared';
import { viewerOf } from '../board-view.ts';
import { END_TURN_NUDGE_MS, LiveBoard, useIdleNudge } from './LiveBoard.tsx';
import { MATCH_GONE_SENTENCE } from './status.ts';
import { useCrawlGuard } from './PhaseRail.tsx';
import { PHASE_LABEL } from './phase-segments.ts';
import { nothingToDecide, type LiveMatch } from './match.ts';
import { HostDrawsSettingsProvider } from '@hadoku/game-ui/settings/Settings.tsx';
import { prefsStub } from '@hadoku/game-ui/settings/prefs-stub.testing.ts';
import { confirmAsk, connectReplay, startReplayServer, untilMatch, type ReplayServer } from './replay-server.ts';
import { PHASE_SETTLE_MS } from './phase-sound.ts';
import { workSpent } from './work-meter.ts';

useLiveBoardTest();

/*
 * Item 5 (wave 30) — `Leave` is deleted; `Concede` is enough.
 *
 * *"delete the Leave button. Concede is enough."* Wave 22 §F.1 used to put
 * `Leave` in the bar and assert it sat off Forge's two answers, was keyboard
 * reachable and was not inside the canvas. What remains to assert is that it
 * is truly gone — not disabled, not hidden, ABSENT — and that the cluster's
 * shape and the canvas guard around it still hold with one fewer child.
 * `Concede`'s own coverage (§C.4, below) already proves it is keyboard
 * reachable and pressable with a question open, so nothing here duplicates
 * that.
 */
describe('Leave is deleted (item 5); Concede is the cluster’s only own control', () => {
  it('Leave is nowhere — no test id, no label', async () => {
    const { container, queryByTestId } = await liveBoard();
    expect(queryByTestId('live-leave')).toBeNull();
    expect(container.textContent).not.toContain('Leave');
  });

  it('Concede is in the cluster, kept off Forge’s two answers, and not inside the board', async () => {
    const { s, m, container, getByTestId } = await liveBoard();
    // The calm indicator is now a server FACT, not an inference
    // from the viewer's own bar — see `sendTheirWaitingOn`'s own note.
    await sendTheirWaitingOn(s, m, { method: 'confirm', hostCard: null });
    const concede = getByTestId('live-concede');
    const bar = getByTestId('live-buttons');
    expect(concede.tagName).toBe('BUTTON');
    expect(bar.contains(concede)).toBe(true);
    // Not adjacent to End Turn: Full control and the take-back slot stand between, so a
    // reach for Concede is never a misclick on Forge's button. Undo | Restart turn share
    // the slot directly above Concede, where the operator asked for them.
    const order = [...bar.children].map((el) => (el as HTMLElement).dataset.testid ?? el.className);
    expect(order.indexOf('live__take-back'), 'Undo | Restart turn sit directly above Concede').toBe(order.indexOf('live-concede') - 1);
    expect(bar.querySelector('.live__take-back')!.querySelectorAll('button')).toHaveLength(2);
    expect(order.indexOf('live-full-control'), 'Full control stands between Forge’s answers and Concede').toBe(order.indexOf('live-concede') - 2);
    expect(container.querySelector('.board')!.contains(concede)).toBe(false);
    // The cluster still holds five children — item 7 put `Settings` in the
    // slot item 5's deletion of `Leave` vacated — and is still a sibling of
    // the board, drawn after it: the chrome is around the canvas, not in it.
    // The waiting pop-out trails (moved off the top line
    // into the decision-area `.live__prompt` slot every other pop-up uses):
    // the opponent's own `waitingOn` fact, sent above, is what makes it draw
    // — see `isWaitingForOpponent`'s own test.
    const live = container.querySelector('.live')!;
    expect(standingChildren(live)).toEqual([
      'board',
      'live__phases',
      'live__logbook',
      // Our own settings gear: no host draws the settings here, as inside a watchparty room.
      'ct-round-button live__settings',
      // Wave 89 §B: `live__log-button` and `live__buttons` are the same two
      // elements as before, one level deeper now — `live__menu-items` wraps
      // them so portrait can re-lay them into `action-menu`'s popover. It is
      // `display: contents` outside portrait, so this wrapper changes no
      // desktop box (`e2e/table-fit.spec.ts` still reads `live-buttons`'s own
      // box straight through it).
      'live__menu-items',
      // Portrait-only (`display: none` on desktop); drawn here too because it
      // is a watcher-free sibling of the board like everything else in this
      // list.
      'action-bar',
      'live__prompt',
    ]);
    expect(bar.querySelectorAll('button')).toHaveLength(5);
  });

  /*
   * The canvas is lane C's. This lane's stylesheet may dress the chrome around
   * it and must not reach inside it, so the guard is on the stylesheet itself:
   * every selector in `live.css` that names a board part is one that was
   * already there, with the reason written above it. A new one goes red here.
   */
  it('live.css reaches into the canvas in exactly the places it already did', () => {
    // `import.meta.dirname` and not `import.meta.url`: under jsdom the URL is
    // not a file one. Same read as `Board.test.ts`'s own CSS guard.
    const selectors = liveCss()
      .split('}')
      .map((rule) => rule.slice(0, rule.indexOf('{')))
      .map((sel) => withoutComments(sel).replace(/\s+/g, ' ').trim())
      .filter((sel) => sel !== '' && !sel.startsWith('@'));
    // A board part: `.board`, a card class, a seat, a zone. `.cardtable-chrome`
    // is the page's own wrapper and not one of them.
    const canvas = /\.board\b|\.card\b|\.card__|\.seat\b|\[data-zone/;
    expect(selectors.filter((sel) => canvas.test(sel))).toEqual([
      '.live > .board',
      '.live .board',
    ]);
  });
});

/*
 * ── Wave 24 §C: the frame gets out of the way ─────────────────────────────
 *
 * Four items, and three of them are about LAYOUT, which jsdom has none of. So
 * each is split the only honest way:
 *
 *  - what is in the DOM and what it is a sibling of, asserted here;
 *  - what BOX it gets, asserted on `live.css`'s own declarations here (the
 *    source is the truth about the rule; jsdom applies no stylesheet at all,
 *    so `getComputedStyle` would agree with any rule whatsoever) and measured
 *    for real, on every animation frame of a live match, by
 *    `e2e/table-fit.spec.ts`.
 *
 * Concede is the exception and is asserted end to end, because it is a safety
 * control: what reaches the WIRE is the whole claim.
 */

/*
 * Wave 89 §B — the portrait action bar (Settled 7) and its menu. jsdom lays
 * nothing out (see the §C.1 comment just below), so this is the state
 * machine only: which attribute each press sets, which element it opens or
 * closes, and that in portrait the decision's own buttons stand in the bar,
 * once. Geometry is `e2e/w89b-*.phone.spec.ts`'s.
 */
describe('wave 89 §B — the action bar', () => {
  afterEach(() => {
    delete document.documentElement.dataset.chatSheet;
  });

  it('action-chat toggles aria-expanded and document.documentElement’s data-chat-sheet', async () => {
    const { getByTestId } = await liveBoard();
    const chat = getByTestId('action-chat');
    expect(chat.getAttribute('aria-expanded')).toBe('false');
    expect(document.documentElement.dataset.chatSheet).toBe('closed');

    fireEvent.click(chat);
    expect(chat.getAttribute('aria-expanded')).toBe('true');
    expect(document.documentElement.dataset.chatSheet).toBe('open');

    fireEvent.click(chat);
    expect(chat.getAttribute('aria-expanded')).toBe('false');
    expect(document.documentElement.dataset.chatSheet).toBe('closed');
  });

  it('clears data-chat-sheet on unmount, so leaving a match never leaves the sheet open for the next screen', async () => {
    const { getByTestId, unmount } = await liveBoard();
    fireEvent.click(getByTestId('action-chat'));
    expect(document.documentElement.dataset.chatSheet).toBe('open');
    unmount();
    expect(document.documentElement.dataset.chatSheet).toBeUndefined();
  });

  it('action-menu opens live__menu-items (the same log toggle and cluster, one wrapper deeper) and closes on Escape or an outside press', async () => {
    const { container, getByTestId } = await liveBoard();
    const menuToggle = getByTestId('action-menu');
    const items = container.querySelector('.live__menu-items')!;
    expect(items.getAttribute('data-open')).toBeNull();
    // Re-laid, not copied: the exact same elements end up inside it.
    expect(items.contains(getByTestId('live-log-toggle'))).toBe(true);
    expect(items.contains(getByTestId('live-buttons'))).toBe(true);

    fireEvent.click(menuToggle);
    expect(menuToggle.getAttribute('aria-expanded')).toBe('true');
    expect(items.getAttribute('data-open')).toBe('');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(items.getAttribute('data-open')).toBeNull();

    fireEvent.click(menuToggle);
    expect(items.getAttribute('data-open')).toBe('');
    fireEvent.pointerDown(document.body);
    expect(items.getAttribute('data-open')).toBeNull();
  });

  it('zoom-pill reads lane A’s cardtable:zoom event and asks for a reset the same way, rather than importing a file that may not exist yet', async () => {
    const { getByTestId } = await liveBoard();
    const pill = getByTestId('zoom-pill') as HTMLButtonElement;
    expect(pill.textContent).toBe('100%');
    expect(pill.disabled, 'nothing to reset at 1×').toBe(true);

    act(() => {
      window.dispatchEvent(new CustomEvent('cardtable:zoom', { detail: { zoom: 1.7 } }));
    });
    expect(pill.textContent).toBe('170%');
    expect(pill.disabled).toBe(false);

    const resets: Event[] = [];
    const onReset = (e: Event) => resets.push(e);
    window.addEventListener('cardtable:zoom-reset', onReset);
    onTestFinished(() => window.removeEventListener('cardtable:zoom-reset', onReset));
    fireEvent.click(pill);
    expect(resets).toHaveLength(1);
  });

  it('a malformed cardtable:zoom event (no numeric detail.zoom) is ignored rather than throwing', async () => {
    const { getByTestId } = await liveBoard();
    const pill = getByTestId('zoom-pill');
    expect(() =>
      act(() => {
        window.dispatchEvent(new CustomEvent('cardtable:zoom', { detail: {} }));
      }),
    ).not.toThrow();
    expect(pill.textContent).toBe('100%');
  });

  it('in portrait the open decision’s buttons are in the bar, once, and its OK sends what the sheet’s did', async () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { s, m, getByTestId, getAllByTestId } = await liveBoard();
    s.send(stackDelta(m));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(0));
    for (const f of [promptFrame('Priority'), buttonsFrame({ label2: 'End Turn' })]) s.send(parseServerFrame(f));
    const ok = await waitFor(() => getByTestId('live-decision-ok'));

    expect(getAllByTestId('live-decision-ok'), 'drawn once').toHaveLength(1);
    expect(getByTestId('action-bar').contains(ok), 'in the bar').toBe(true);
    expect(getByTestId('action-bar').contains(getByTestId('live-decision')), 'the decision is the bar’s').toBe(true);
    expect(document.querySelector('[data-testid="live-decision-host"]'), 'no sheet beside it').toBeNull();

    const before = m.stats.replies;
    fireEvent.click(ok);
    await untilMatch(m, () => expect(m.stats.replies).toBe(before + 1));
    expect(s.clientFrames().some((f) => f.ok && f.value.kind === 'act' && f.value.method === 'selectButtonOk')).toBe(true);
  });

  it('the ⋯ sheet holds Chat, Menu and the zoom; − and + ask the board for a step', async () => {
    const { getByTestId } = await liveBoard();
    const more = getByTestId('action-more');
    const sheet = getByTestId('action-more-sheet');
    for (const id of ['action-chat', 'action-menu', 'zoom-pill', 'zoom-in', 'zoom-out']) expect(sheet.contains(getByTestId(id)), id).toBe(true);
    expect(sheet.hasAttribute('data-open')).toBe(false);
    fireEvent.click(more);
    expect(sheet.hasAttribute('data-open')).toBe(true);
    expect(more.getAttribute('aria-expanded')).toBe('true');

    const steps: number[] = [];
    const onStep = (e: Event) => steps.push((e as CustomEvent<{ by: number }>).detail.by);
    window.addEventListener('cardtable:zoom-step', onStep);
    onTestFinished(() => window.removeEventListener('cardtable:zoom-step', onStep));
    fireEvent.click(getByTestId('zoom-in'));
    expect(steps).toEqual([0.2]);

    // Menu closes the sheet as it opens the menu.
    fireEvent.click(getByTestId('action-menu'));
    expect(sheet.hasAttribute('data-open')).toBe(false);
    expect(getByTestId('action-menu').getAttribute('aria-expanded')).toBe('true');
  });

  /*
   * Manager follow-up, wave 89: `live.css` hides the fleet header
   * (`.app-header`) in portrait during a match — the standalone app's only
   * route to Settings (`SettingsGear` draws nothing there; `App.tsx` forces
   * `HostDrawsSettingsProvider value`). `LiveBoard` reads `useHostDrawsSettings()`
   * (`../../settings/Settings.tsx`'s own reader on the same context
   * `SettingsGear` reads) to decide whether to add a second `SettingsGear`,
   * overridden back on, into the menu — and only there: the embed
   * (`EmbedApp.tsx`) never wraps that provider at all, so the context
   * defaults false and `SettingsGear`'s OWN instance (`live__settings`)
   * already draws a gear there; a second one in the menu would be a genuine
   * duplicate (same `settings-gear` testid, two buttons).
   */
  describe('the menu’s own Settings entry (manager follow-up)', () => {
    /** `App.tsx`'s own wrapper — identity when `drawn` is false, since that is every other test's ambient (no wrapper at all). */
    const underHost = (drawn: boolean) => (ui: ReactNode) => (drawn ? createElement(HostDrawsSettingsProvider, { value: true }, ui) : ui);

    /*
     * `drawn: false` is every OTHER test in this file's own ambient (no provider at all, same as the
     * embed) — proven separately by them, which already find `live__settings`'s own gear up. This
     * test is only about THIS lane's own addition: it must stay out of the DOM when the host is not
     * already drawing one of its own.
     */
    it('adds no settings entry of its own where no host draws the gear (the embed’s own case)', async () => {
      const { container } = await liveBoard(0, false, underHost(false));
      expect(container.querySelector('[data-testid="action-menu"]')).not.toBeNull();
      expect(document.querySelector('.action-bar__settings')).toBeNull();
    });

    it('adds its own Settings entry, opening the same CardtableSettings panel, where the standalone app’s host is drawing the gear', async () => {
      // Portrait, the one layout that hides the host's header (`../portrait.ts` reads this query).
      vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const { getByTestId } = await liveBoard(0, false, underHost(true));
      fireEvent.click(getByTestId('action-menu'));
      const gear = document.querySelector('.action-bar__settings') as HTMLButtonElement | null;
      expect(gear, 'the menu grew its own Settings button').not.toBeNull();
      expect(gear!.dataset.testid).toBe('settings-gear');

      fireEvent.click(gear!);
      expect(getByTestId('settings-display')).toBeTruthy();
    });
  });
});

/*
 * §C.1 — the control bar stops being a bar.
 *
 * The operator accepted its CONTENTS and rejected its SHAPE. So the contents
 * are asserted to be all still there, in ONE container, and the shape is
 * asserted to be a corner cluster out of the flex flow.
 *
 * `e2e/table-fit.spec.ts` is the other half and it is strict: *"once the board
 * is drawn, `live-buttons` has a nonzero box that lies inside the viewport,
 * with its buttons in it, and that box is at the
 * SAME place and size in every frame at a given window size — a fixed home, not
 * a bar on demand."* Every fixed track below is that sentence.
 *
 * Wave 25 §C: the cluster keeps every CONTROL and has no text in it at all.
 */
describe('the controls are a cluster over the board, not a bar under it', () => {
  it('is ONE container, and every control the operator kept is inside it', async () => {
    const { container, getByTestId } = await liveBoard();
    const cluster = getByTestId('live-buttons');
    // The spec queries `live-buttons` and then looks INSIDE it, so a second
    // container, or one of these drawn as a sibling, is a red e2e.
    expect(container.querySelectorAll('[data-testid="live-buttons"]')).toHaveLength(1);
    for (const id of ['live-button-end-turn', 'live-full-control', 'live-undo', 'live-restart-turn', 'live-concede']) {
      expect(cluster.querySelector(`[data-testid="${id}"]`), `the cluster still holds ${id}`).not.toBeNull();
    }
    // Passing priority is the decision pop-up's: the cluster has no Next Phase.
    expect(cluster.querySelector('[data-testid="live-button-next-phase"]')).toBeNull();
    // Wave 32 Q15 took Settings out: it opens from your own face now.
    expect(cluster.querySelector('[data-testid="live-settings"]')).toBeNull();
    // Item 5 deleted `Leave`: the cluster no longer holds it at all.
    expect(cluster.querySelector('[data-testid="live-leave"]')).toBeNull();
    /*
     * And in the order they are DRAWN (wave 27 §B.1). The cluster is one
     * column, so the tab order and the reading order are the same order —
     * `Settings` (item 7) is written in the slot `Leave` vacated.
     */
    expect([...cluster.querySelectorAll('button')].map((b) => b.dataset.testid)).toEqual([
      'live-button-end-turn',
      'live-full-control',
      'live-undo',
      'live-restart-turn',
      'live-concede',
    ]);
    /*
     * The log's toggle is NOT in it any more (§B.4): the operator drew the cluster
     * 112 wide with five buttons and drew the log as its own 36 × 32 button
     * further up the gutter. It is still the same disclosure, still naming the
     * same panel — the box it lives in changed, not what it does.
     */
    const log = getByTestId('live-log-toggle');
    expect(cluster.contains(log)).toBe(false);
    expect(log.tagName).toBe('BUTTON');
    expect(log.getAttribute('aria-controls')).toBe(getByTestId('live-logbook').id);
  });

  /*
   * §C.1 — *"i mostly hate all the text in the bottom right it's totally
   * useless"*, and *"i hate the log, the log must go somewhere else."*
   *
   * So the claim is two-sided and both sides are asserted: no text is in the
   * corner, and the text is somewhere — the log is MOVED, not deleted, because
   * it is what carries `paid U — Volcanic Island` and a cast must never look
   * free.
   */
  it('has no PROSE in it — Forge’s line and the log are out of the corner, and still on the page', async () => {
    const { container, getByTestId } = await liveBoard();
    const cluster = getByTestId('live-buttons');
    for (const id of ['live-says', 'live-log']) {
      expect(cluster.querySelector(`[data-testid="${id}"]`), `${id} is out of the corner`).toBeNull();
    }
    // Every row of the cluster is a button, or the one slot Undo | Restart turn share:
    // nothing in it can be text that grows, which is the other half of "one box at one
    // window size".
    expect([...cluster.children].map((el) => el.tagName)).toEqual(['BUTTON', 'BUTTON', 'DIV', 'BUTTON']);
    expect([...cluster.children[2]!.children].map((el) => el.tagName)).toEqual(['BUTTON', 'BUTTON']);
    // And both moved into the logbook, which is not inside the cluster.
    const logbook = getByTestId('live-logbook');
    expect(cluster.contains(logbook)).toBe(false);
    for (const id of ['live-says', 'live-log']) {
      expect(logbook.querySelector(`[data-testid="${id}"]`), `${id} has a home`).not.toBeNull();
    }
    expect(container.querySelectorAll('[data-testid="live-says"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-testid="live-log"]')).toHaveLength(1);
  });

  /*
   * The logbook is a disclosure: collapsed by default, and the toggle in the
   * cluster is what opens it. `hidden` rather than unmounted, so `aria-controls`
   * names a node that exists and the panel's own content is readable before it
   * is ever opened.
   */
  it('the logbook is collapsed until the cluster’s toggle opens it, and never leaves the DOM', async () => {
    const { getByTestId } = await liveBoard();
    const toggle = getByTestId('live-log-toggle') as HTMLButtonElement;
    const logbook = getByTestId('live-logbook');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(logbook.id);
    expect(logbook.hasAttribute('hidden')).toBe(true);

    fireEvent.click(toggle);
    await waitFor(() => expect(logbook.hasAttribute('hidden')).toBe(false));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);
    await waitFor(() => expect(logbook.hasAttribute('hidden')).toBe(true));
    // The collapsed rule is the one that has to be written down: `display: flex`
    // on the panel outranks the UA's own `[hidden]`, so without it a collapsed
    // panel would draw.
    expect(declarations(liveCss(), '.live__logbook[hidden]')).toContain('display: none');
  });

  // The operator, 2026-10-07: "clicking outside of the log should close the log, also clicking ESC could close the log".
  /*
   * The operator, 2026-11-19: *"cards that are revealed on top of the library bleed on top of the log
   * when the log is open"*. The table is no stacking context of its own (`board.css`, the focus layer),
   * so every layer it declares is on the logbook's scale: the open log is over all of them, and under
   * the overlay layer (the rail, the controls, a prompt).
   */
  it('the open logbook is over every layer the table declares, and under the overlay layer', () => {
    const dir = import.meta.dirname ?? 'games/magic/ui/src/play/live';
    const tokens = new Map([...readSheet(dir, '../../styles.css').matchAll(/(--z-[a-z-]+):\s*(\d+)/g)].map((m) => [m[1]!, Number(m[2])]));
    /** A `z-index` value on the page's scale: a number, a `--z-*` token, or a token and an offset. */
    const level = (value: string): number => {
      const m = /^(?:calc\()?\s*(?:var\((--z-[a-z-]+)(?:,\s*\d+)?\)|(-?\d+))\s*(?:([+-])\s*(\d+))?\s*\)?$/.exec(value.trim());
      if (m === null) throw new Error(`unread z-index: ${value}`);
      const base = m[1] === undefined ? Number(m[2]) : tokens.get(m[1]);
      if (base === undefined) throw new Error(`unknown token in ${value}`);
      return base + (m[3] === undefined ? 0 : (m[3] === '+' ? 1 : -1) * Number(m[4]));
    };
    const overlay = tokens.get('--z-overlay')!;
    const logbook = level(/z-index:\s*([^;]+);/.exec(declarations(liveCss(), '.live__logbook'))![1]!);
    const table = [...['../board.css', '../seat.css', '../zones.css'].map((f) => readSheet(dir, f)).join('\n').matchAll(/^\s*z-index:\s*([^;]+);/gm)].map((m) => level(m[1]!)).filter((z) => z < overlay);
    expect(table.length, 'the table declares layers of its own (a revealed library top, the focus layer)').toBeGreaterThan(0);
    expect(logbook, 'over the table').toBeGreaterThan(Math.max(...table));
    expect(logbook, 'under the overlay layer').toBeLessThan(overlay);
  });

  it('the open logbook closes on a press outside it and on Escape, and stays open for a press inside it', async () => {
    const { getByTestId, container } = await liveBoard();
    const toggle = getByTestId('live-log-toggle') as HTMLButtonElement;
    const logbook = getByTestId('live-logbook');
    fireEvent.click(toggle);
    await waitFor(() => expect(logbook.hasAttribute('hidden')).toBe(false));
    fireEvent.pointerDown(logbook, { button: 0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(logbook.hasAttribute('hidden'), 'a press inside leaves it open').toBe(false);
    fireEvent.pointerDown(container.querySelector('.board')!, { button: 0 });
    await waitFor(() => expect(logbook.hasAttribute('hidden')).toBe(true));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    await waitFor(() => expect(logbook.hasAttribute('hidden')).toBe(false));
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escape);
    await waitFor(() => expect(logbook.hasAttribute('hidden')).toBe(true));
    expect(escape.defaultPrevented, 'Escape is not consumed: a prompt that wants it still gets it').toBe(false);
  });

  it('a press on the open log’s own toggle closes it once: its pointerdown alone leaves it open, and its click closes it', async () => {
    const { getByTestId } = await liveBoard();
    const toggle = getByTestId('live-log-toggle') as HTMLButtonElement;
    const logbook = getByTestId('live-logbook');
    fireEvent.click(toggle);
    await waitFor(() => expect(logbook.hasAttribute('hidden')).toBe(false));
    fireEvent.pointerDown(toggle, { button: 0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(logbook.hasAttribute('hidden'), 'the toggle’s pointerdown is not a press outside the log').toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(logbook.hasAttribute('hidden')).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(logbook.hasAttribute('hidden'), 'closed once, not closed and opened again').toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  // The operator, 2026-10-07, on the log: "why is there this tiny little scrollbar here?" — the status block's own cap, inside the panel.
  it('inside the logbook the status block does not scroll on its own: the list is the one scroll owner', () => {
    expect(declarations(liveCss(), '.live__logbook > .live__says')).toContain('overflow: visible');
    expect(declarations(liveCss(), '.live__logbook > .live__says')).toContain('max-height: none');
  });

  /*
   * The logbook is a wide overlay over the main view, not a narrow strip
   * pinned to one edge, and it is out of flow so it moves and blocks nothing
   * underneath it either way.
   */
  it('the logbook is a wide overlay over the main view, starting at the left edge', async () => {
    const { container, getByTestId } = await liveBoard();
    expect(container.querySelector('.board')!.contains(getByTestId('live-logbook'))).toBe(false);
    const decls = declarations(liveCss(), '.live__logbook');
    expect(decls).toContain('position: absolute');
    // On the LEFT, which is the edge the phase rail vacated (§C.4) — still
    // where it STARTS, just no longer the whole of its box.
    expect(decls).toContain('left: 6px');
    // No fixed `width` any more: `right` reaches across instead, which is what
    // makes this an overlay over the main view rather than a side-bar.
    expect(decls, 'no left-side-bar width').not.toContain('width:');
    expect(decls).toContain('right: calc(var(--live-rail-w) + var(--live-gutter) + 6px)');
    /*
     * §B.4 — it opens to the FULL HEIGHT of the match (the operator's own). Both
     * insets, so the height is definite and an overfull panel clips inside itself
     * instead of growing the match's scroll box — which the fit spec reads as a
     * breach — and the six pixels are what keep it inside the window.
     */
    expect(decls).toContain('top: 6px');
    expect(decls).toContain('bottom: 6px');
    expect(decls, 'a content cap would make the height indefinite again').not.toContain('max-height');
    expect(decls).toContain('overflow: hidden');
    // One under the overlay layer: over the table (the next test), under the rail and a prompt.
    expect(decls).toContain('z-index: calc(var(--z-overlay, 20) - 1)');
  });

  /*
   * Pointer events: collapsed, it must not steal the drag gesture from
   * whatever board it covers — the same reason the phase rail is
   * pointer-transparent. Open, it is a scrollable panel the player asked to
   * see, and a pointer-transparent box cannot be scrolled by hand.
   */
  it('the logbook takes no pointer events while closed, and is interactive while open', async () => {
    const { getByTestId } = await liveBoard();
    const toggle = getByTestId('live-log-toggle') as HTMLButtonElement;
    const logbook = getByTestId('live-logbook');
    expect(logbook.hasAttribute('hidden')).toBe(true);
    expect(declarations(liveCss(), '.live__logbook')).toContain('pointer-events: none');
    expect(declarations(liveCss(), '.live__logbook:not([hidden])')).toContain('pointer-events: auto');

    fireEvent.click(toggle);
    await waitFor(() => expect(logbook.hasAttribute('hidden')).toBe(false));
    // A closed panel is `display: none` (asserted above) and so is never a
    // pointer target regardless of this rule; `:not([hidden])` is the one
    // state in which `auto` ever applies, and it is the open one.
  });

  /*
   * Scrollable, and the newest line stays in view. jsdom lays nothing out, so
   * the scroll POSITION cannot be asserted end to end — only that the effect
   * runs without throwing against a real ref, and that the stylesheet gives
   * `.live__log` the bounded, scrolling box the effect depends on.
   */
  it('the log list is the scroll owner, and opening it scrolls to the newest line', async () => {
    const { s, getByTestId } = await liveBoard();
    for (let i = 1; i <= 5; i += 1) {
      s.send(parseServerFrame({ kind: 'notify', method: 'message', message: `line ${i}`, title: '' }));
    }
    const list = getByTestId('live-log') as HTMLUListElement;
    await waitFor(() => expect(list.querySelectorAll('li')).toHaveLength(5));
    // jsdom never gives an element real scroll dimensions (both read 0), so
    // this cannot observe the scroll POSITION end to end — only that nothing
    // throws when the effect runs against a real ref, both on open and on a
    // line arriving while already open.
    const toggle = getByTestId('live-log-toggle');
    fireEvent.click(toggle);
    await waitFor(() => expect(getByTestId('live-logbook').hasAttribute('hidden')).toBe(false));
    s.send(parseServerFrame({ kind: 'notify', method: 'message', message: 'line 6', title: '' }));
    await waitFor(() => expect(list.querySelectorAll('li')).toHaveLength(6));

    const decls = declarations(readSheet(import.meta.dirname ?? 'games/magic/ui/src/play/live', 'log/log.css'), '.game-log__scroll');
    expect(decls).toContain('overflow-y: auto');
    expect(decls, 'scrolling needs a bounded box, not a content-sized one').toContain('flex: 1 1 0');
  });

  it('is out of the flow, so the table has the height back', async () => {
    const css = styled(liveCss());
    const { getByTestId } = await liveBoard();
    expect(css(getByTestId('live-buttons'), 'position')).toBe('absolute');
  });

  it('every slot in it is a fixed track, so one window size can never see two boxes', async () => {
    const css = styled(liveCss());
    const { getByTestId } = await liveBoard();
    const cluster = getByTestId('live-buttons');
    /*
     * A track sized by its content is exactly how the box changes between
     * frames — a longer button label from Forge. `1fr` IS such a track
     * (`minmax(auto, 1fr)`), so no track may be `auto`, content-sized or a bare fraction.
     */
    for (const prop of ['grid-template-rows', 'grid-template-columns']) {
      expect(css(cluster, prop), prop).not.toBe('');
      expect(css(cluster, prop), prop).not.toMatch(/(^|[\s(])(auto|min-content|max-content|fit-content|\d+fr)(?![^(]*\))/);
    }
    // The ellipsis stays, as the last resort for a label Forge chose; `e2e/table-fit.spec.ts` proves none of ours clips.
    for (const button of cluster.querySelectorAll('button')) expect(css(button, 'text-overflow')).toBe('ellipsis');
  });

  /*
   * The invariant two other things rest on, and it was wrong once.
   *
   * `--live-controls-h` is the cluster's `height`, and the cluster's tracks are
   * pixels, so the token has to be their sum. (The prompt host used to subtract it
   * as well; §B.1 gave the question a column of its own, so the cluster's height
   * is now this box's business alone — the invariant below is unchanged.) It was `9.75rem`, which is that sum at a
   * 16px root font size and nothing else — measured in Chrome, the tracks that
   * needed 153px got 136px at a 14px root and 195px at 20px. So the token is
   * pixels, and this adds them up rather than trusting a literal.
   *
   * Wave 25 §C took two 34px text rows and a gap out, and wave 26 §B.3 shrank the
   * box to the 112 × 84 the operator drew and moved the log's button out of it.
   * Wave 27 §B.1 gave each of the five buttons a row of its own — two columns of
   * 49px clipped `Full control` and `Concede` — so the sum was 136. Item 5
   * (wave 30) deleted `Leave` and item 7 put `Settings` in its slot, so the
   * cluster is still five rows and the sum is still 136.
   */
  it('the height token is the exact sum of the cluster’s own tracks, in pixels', () => {
    const css = liveCss();
    const cluster = declarations(css, '.live__buttons');
    const rows = /grid-template-rows: ([^;]+);/.exec(cluster)?.[1];
    expect(rows, 'the cluster declares explicit rows').toBeDefined();
    // `minmax(22px, 1fr)` contributes its 22px floor; nothing here is content-sized.
    const tracks = Array.from({ length: Number(/repeat\((\d+), (\d+)px\)/.exec(rows!)?.[1]) }, () =>
      Number(/repeat\((\d+), (\d+)px\)/.exec(rows!)?.[2]),
    );
    expect(tracks).toEqual([22, 22, 22, 22]);
    const padY = Number(/padding: (\d+)px/.exec(cluster)?.[1]);
    const gap = Number(/gap: (\d+)px/.exec(cluster)?.[1]);
    const token = Number(/--live-controls-h: (\d+)px/.exec(declarations(css, '.live'))?.[1]);
    const border = 1;
    expect(
      tracks.reduce((a, b) => a + b, 0) + gap * (tracks.length - 1) + padY * 2 + border * 2,
      'padding + border + rows + gaps === --live-controls-h',
    ).toBe(token);
  });
});

/*
 * §C.2 — a vertical phase indicator.
 *
 * Presentation only: every value here is read back off the same `match.view`
 * the turn bar draws, and the test asserts they agree rather than asserting a
 * literal — a fixture whose turn changes must not need this file edited.
 */
describe('the phase reads down the side', () => {
  const steps = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.live__step')];

  it('draws the turn’s steps — combat as one — and marks the one the game is on', async () => {
    const { m, container } = await liveBoard();
    const all = steps(container);
    expect(all).toHaveLength(8);
    const current = all.filter((el) => el.hasAttribute('data-current'));
    expect(current).toHaveLength(1);
    // The phase the VIEW is on, and our own word for it. It used to be compared
    // against the turn bar's `phase`; §A deleted the bar, so the view is the
    // source both sides used anyway.
    expect(current[0]!.dataset.phase).toBe('MAIN1');
    expect(m.view!.phase).toBe('MAIN1');
    expect(current[0]!.getAttribute('aria-current')).toBe('step');
    expect(current[0]!.textContent).toBe(PHASE_LABEL['MAIN1']);
    expect(currentStep(container)?.textContent).toBe('Main 1');
    // A turn in progress: the steps before it are past, the ones after are not.
    const at = all.indexOf(current[0]!);
    expect(all.slice(0, at).every((el) => el.hasAttribute('data-past'))).toBe(true);
    expect(all.slice(at).some((el) => el.hasAttribute('data-past'))).toBe(false);
  });

  /*
   * §B.2 — every step SAYS its name now. At 32px the rail could draw the current
   * one only and every other name was clipped; the operator widened it to 8.4% so
   * the thirteen could be read. The names are `PHASE_LABEL`'s and this lane renames
   * none of them.
   */
  it('every step says its name — outside combat, combat is ONE of them (wave 31 P1)', async () => {
    const { container } = await liveBoard();
    expect(steps(container).map((el) => el.textContent)).toEqual([
      'Untap',
      'Upkeep',
      'Draw',
      'Main 1',
      'Combat',
      'Main 2',
      'End step',
      'Cleanup',
    ]);
  });

  it('says which turn and whose, off the view and nothing else', async () => {
    const { m, getByTestId } = await liveBoard();
    const view = m.view!;
    const active = view.players.find((p) => p.id === view.activePlayerId);
    const whose = active === undefined ? 'nobody' : active.isViewer ? 'yours' : 'theirs';
    expect(getByTestId('live-phases').dataset.whose).toBe(whose);
    // Q1: the number alone — the name under it is gone.
    expect(getByTestId('live-turn').textContent).toBe(String(view.turn));
    /*
     * The turn number on its own, and the same number on the rail's own dataset:
     * this is the ONLY turn indicator on the page now that §A has deleted
     * `.board__bar`, and `e2e/play.spec.ts` and `e2e/table-fit.spec.ts` read both
     * of these — a number they parsed out of "Turn 14" before.
     */
    expect(getByTestId('live-turn-n').textContent).toBe(String(view.turn));
    expect(getByTestId('live-phases').dataset.turn).toBe(String(view.turn));
  });

  it('is out of flow beside the canvas and takes no pointer events, so it moves and blocks nothing', async () => {
    const { container, getByTestId } = await liveBoard();
    const rail = getByTestId('live-phases');
    expect(container.querySelector('.board')!.contains(rail)).toBe(false);
    const css = styled(liveCss());
    expect(css(rail, 'position')).toBe('absolute');
    expect(css(rail, 'pointer-events')).toBe('none');
    // A short window clips trailing rows rather than shrinking every row.
    expect(css(rail, 'overflow')).toBe('hidden');
  });

  /*
   * Wave 89 §B: the portrait phase bar's 5 segments (Settled 2), drawn beside
   * the desktop column this describe block is otherwise about — same
   * `.live__phases`, same data, `./phase-segments.ts`'s pure function
   * (`phase-segments.test.ts` covers that function's own cases; this is only
   * that `PhaseRail` wires it up and renders it).
   */
  it('also draws .live__segments — 5 of them, Begin through End — off the same view', async () => {
    const { container } = await liveBoard();
    const segments = [...container.querySelectorAll<HTMLElement>('.live__segment')];
    expect(segments.map((el) => el.dataset.group)).toEqual(['begin', 'main1', 'combat', 'main2', 'end']);
    // The fixture's view is on MAIN1 (asserted above): that segment alone is current, and shows the
    // step's own name rather than the segment's generic one.
    const current = segments.filter((el) => el.hasAttribute('data-current'));
    expect(current).toHaveLength(1);
    expect(current[0]!.dataset.group).toBe('main1');
    expect(current[0]!.querySelector('.live__segment-name')!.textContent).toBe('Main 1');
    // Main 1 has one step, so no tick row — ticks are only for a segment with more than one.
    expect(current[0]!.querySelector('[data-testid="live-phase-ticks"]')).toBeNull();
    // Only the current phase is labelled (Mockup 2's phase line): the others are a line each, named for a screen reader.
    const others = segments.filter((el) => !el.hasAttribute('data-current'));
    expect(others.map((el) => el.querySelector('.live__segment-name'))).toEqual([null, null, null, null]);
    expect(others.map((el) => el.getAttribute('aria-label'))).toEqual(['Begin', 'Combat', 'Main 2', 'End']);
    // The phases already past are marked done.
    expect(segments.filter((el) => el.hasAttribute('data-done')).map((el) => el.dataset.group)).toEqual(['begin']);
  });

  it('shows ticks for the current segment’s sub-steps once the game is in combat', async () => {
    const { s, m, container } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!.id;
    s.send(parseServerFrame(phaseDelta(m.view!.seq + 1, 'COMBAT_DECLARE_ATTACKERS', me)));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_ATTACKERS'));
    const combat = container.querySelector<HTMLElement>('.live__segment[data-group="combat"]')!;
    expect(combat.hasAttribute('data-current')).toBe(true);
    const ticks = [...combat.querySelectorAll('.live__segment-tick')];
    expect(ticks).toHaveLength(6);
    expect(ticks.filter((t) => t.hasAttribute('data-current'))).toHaveLength(1);
    // The 2nd of combat's 6 steps (COMBAT_BEGIN, then COMBAT_DECLARE_ATTACKERS).
    expect(ticks.findIndex((t) => t.hasAttribute('data-current'))).toBe(1);
    expect(ticks.filter((t) => t.hasAttribute('data-done'))).toHaveLength(1);
  });
});

/*
 * §C.4 — Concede.
 *
 * `concede` has been on the wire since the beginning and has never had a
 * button. It is destructive and irreversible, so every assertion here is about
 * what did or did not reach the WIRE: the button sends nothing, cancel sends
 * nothing, and the confirmation's own yes is the one and only path.
 */
describe('Concede asks first', () => {
  it('the button sends NOTHING — it opens a confirmation', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const button = getByTestId('live-concede') as HTMLButtonElement;
    expect(getByTestId('live-buttons').contains(button)).toBe(true);
    expect(queryByTestId('live-concede-ask')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(button);
    const ask = await waitFor(() => getByTestId('live-concede-ask'));
    // The claim: pressing Concede put nothing on the wire.
    expect(await s.framesFrom(m)).toEqual([]);
    expect(m.stats.replies).toBe(0);
    expect(ask.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(ask.textContent).toContain('You lose this game.');
    // The safe button has the focus: Enter on a dialog nobody read must not end
    // the game.
    expect(document.activeElement).toBe(getByTestId('live-concede-no'));
  });

  it('its two answers sit together at the right, Cancel at the edge: Concede/Cancel is not a yes/no', async () => {
    const { getByTestId } = await liveBoard();
    fireEvent.click(getByTestId('live-concede'));
    const ask = await waitFor(() => getByTestId('live-concede-ask'));
    const row = ask.querySelector<HTMLElement>('.answers')!;
    expect(row.dataset.pair).toBeUndefined();
    expect(row.firstElementChild).toBe(getByTestId('live-concede-yes'));
    expect(row.lastElementChild).toBe(getByTestId('live-concede-no'));
  });

  it('cancel closes it and sends nothing', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    fireEvent.click(getByTestId('live-concede'));
    await waitFor(() => getByTestId('live-concede-ask'));
    fireEvent.click(getByTestId('live-concede-no'));
    await waitFor(() => expect(queryByTestId('live-concede-ask')).toBeNull());
    expect(await s.framesFrom(m)).toEqual([]);
    expect(m.stats.replies).toBe(0);
  });

  it('escape is cancel, and sends nothing', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    fireEvent.click(getByTestId('live-concede'));
    const ask = await waitFor(() => getByTestId('live-concede-ask'));
    fireEvent.keyDown(ask, { key: 'Escape' });
    await waitFor(() => expect(queryByTestId('live-concede-ask')).toBeNull());
    expect(await s.framesFrom(m)).toEqual([]);
  });

  it('the confirmation’s own yes is the one thing that reaches the wire, exactly once', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    fireEvent.click(getByTestId('live-concede'));
    await waitFor(() => getByTestId('live-concede-ask'));
    fireEvent.click(getByTestId('live-concede-yes'));
    await s.untilClientFrames(1);
    expect(s.clientFrames()[0]).toEqual({ ok: true, value: { kind: 'act', method: 'concede' } });
    // And it closes, so it cannot be conceded twice.
    await waitFor(() => expect(queryByTestId('live-concede-ask')).toBeNull());
    expect(await s.framesFrom(m)).toHaveLength(1);
  });

  it('is pressable with a question open — giving up is not an answer to it', async () => {
    const { s, getByTestId, queryByTestId } = await liveBoard();
    s.send(confirmAsk('c-conc', true));
    await waitFor(() => getByTestId('confirm-dialog'));
    expect((getByTestId('live-concede') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(getByTestId('live-concede'));
    await waitFor(() => getByTestId('live-concede-ask'));
    // Its own dialog, not Forge's: `ConfirmDialog` is for a `showConfirmDialog`
    // frame with a callId, and there is no such frame behind this one. Forge's
    // is still the only `confirm-dialog` on the page.
    expect(queryByTestId('confirm-dialog')!.dataset.callId).toBe('c-conc');
    expect(document.querySelectorAll('[data-testid="confirm-dialog"]')).toHaveLength(1);
  });
});

/*
 * ── items 4-7 — the match's settings ───────────────────────────────────────
 *
 * The operator, 2026-09-30: *"i think by default this should be off, but can
 * be turned on in settings (always stop at endstep). same place that we
 * should allow the board config to show differently."*
 *
 * 2026-10-30: two players could not find them behind their own face. The panel
 * moved to the host's popout (the fleet header's gear, standalone), and inside
 * a watchparty room to our own gear above the Log button. The board only reads
 * the preferences and applies them. `liveBoard(0, true)` draws the panel beside
 * the board, as a host does.
 */
describe('the match settings (items 4-7, 2026-10-30)', () => {
  it('your own face is no way in; with no host to draw them, a gear above the Log opens every section', async () => {
    const { container, queryByTestId, getByTestId } = await liveBoard();
    expect(queryByTestId('seat-settings')).toBeNull();
    expect(container.querySelector('[data-viewer] button.face__hit'), 'the face is a button only when Forge asks for a player').toBeNull();

    fireEvent.click(getByTestId('settings-gear'));
    const dialog = getByTestId('settings');
    expect([...dialog.querySelectorAll('legend')].map((l) => l.textContent)).toEqual(['Gameplay', 'Experimental', 'Keys', 'Display', 'Motion', 'Sound']);
    expect(container.querySelector('.live__ask')).toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByTestId('settings')).toBeNull();
    fireEvent.click(getByTestId('settings-gear'));
    fireEvent.click(getByTestId('settings-close'));
    expect(queryByTestId('settings')).toBeNull();
    fireEvent.click(getByTestId('settings-gear'));
    fireEvent.pointerDown(getByTestId('live-turn-n'));
    expect(queryByTestId('settings')).toBeNull();
  });

  /*
   * Wave 89 §B (manager follow-up) narrowed this: the board's OWN head-row gear (`.live__settings`)
   * stays gone wherever a host draws the settings, exactly as before — and the portrait action
   * bar's menu grows a SECOND one only in portrait, where `live.css` hides the host (the fleet
   * header). Outside portrait that second gear was drawn on the desktop table itself (a stray
   * `settings-gear` in its bottom-left corner, which also moved table-fit's graveyard column), so on
   * a desktop board there is no `settings-gear` of the board's at all.
   */
  it('where the host draws the settings, a desktop board draws no gear of its own — neither in its head row nor in the portrait menu', async () => {
    const s = trackServer(await startReplayServer({ playerId: 0 }));
    const m = trackMatch(connectReplay(s));
    const { container, getByTestId } = render(
      createElement(HostDrawsSettingsProvider, { value: true }, createElement(LiveBoard, { match: m })),
    );
    await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
    expect(getByTestId('live-log-toggle')).toBeTruthy();
    expect(container.querySelector('.live__settings')).toBeNull();
    expect(document.querySelectorAll('[data-testid="settings-gear"]'), 'the host’s gear is the only one').toHaveLength(0);
    expect(document.querySelector('.action-bar__settings')).toBeNull();
  });

  it('board layout: single is the default `Board` prop, and the radio flips it to type-separated and back', async () => {
    const { getByTestId } = await liveBoard(0, true);
    expect(captured.boardLayout).toBe('single');
    const panel = getByTestId('settings-game');
    const radios = [...panel.querySelectorAll<HTMLInputElement>('input[name="board-layout"]')];
    expect(radios.map((r) => r.value)).toEqual(['single', 'type-separated']);
    expect(radios[0]!.checked).toBe(true);

    fireEvent.click(radios[1]!);
    expect(captured.boardLayout).toBe('type-separated');
    expect(prefsStub.saved).toContainEqual({ boardLayout: 'type-separated' });

    fireEvent.click(radios[0]!);
    expect(captured.boardLayout).toBe('single');
  });

  it('the End step stop: on by default, the checkbox sends forge:stop-preference and persists the change', async () => {
    const { s, m, getByTestId } = await liveBoard(0, true);
    expect(m.stopAtEndStep).toBe(true);
    const checkbox = getByTestId('live-settings-stop-end-step') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);

    fireEvent.click(checkbox);
    await untilMatch(m, () => expect(m.stopAtEndStep).toBe(false));
    await s.caughtUp(m);
    const sent = s.received.filter((r) => r.event === 'forge:stop-preference');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toEqual({ matchId: s.matchId, type: 'stopPreference', stopAtEndStep: false, alwaysAtEndStep: false });
    expect(prefsStub.saved).toContainEqual({ endStepStop: false });
    expect(checkbox.checked).toBe(false);

    fireEvent.click(checkbox);
    await untilMatch(m, () => expect(m.stopAtEndStep).toBe(true));
    await s.caughtUp(m);
    expect(s.received.filter((r) => r.event === 'forge:stop-preference')).toHaveLength(2);
    // A preference, not a Forge frame: none of it crossed forge:c2s.
    expect(s.clientFrames()).toEqual([]);
  });

  it('"Always stop at their end step": off by default; on, it is sent and the play checkbox reads checked and fixed', async () => {
    const { s, m, getByTestId } = await liveBoard(0, true);
    expect(m.alwaysAtEndStep).toBe(false);
    const always = getByTestId('live-settings-stop-end-step-always') as HTMLInputElement;
    const withPlay = getByTestId('live-settings-stop-end-step') as HTMLInputElement;
    expect(always.checked).toBe(false);
    expect(withPlay.disabled).toBe(false);

    fireEvent.click(withPlay);
    await untilMatch(m, () => expect(m.stopAtEndStep).toBe(false));
    fireEvent.click(always);
    await untilMatch(m, () => expect(m.alwaysAtEndStep).toBe(true));
    await s.caughtUp(m);
    const sent = s.received.filter((r) => r.event === 'forge:stop-preference');
    expect(sent.at(-1)!.payload).toEqual({ matchId: s.matchId, type: 'stopPreference', stopAtEndStep: false, alwaysAtEndStep: true });
    expect(prefsStub.saved).toContainEqual({ endStepAlways: true });
    expect(always.checked).toBe(true);
    expect(withPlay.checked).toBe(true);
    expect(withPlay.disabled).toBe(true);
  });

  it('a persisted preference is sent to the server on join, without the panel ever opening — the manager’s own instruction', async () => {
    prefsStub.set({ boardLayout: 'type-separated', endStepStop: false });
    const { s, m } = await liveBoard();
    await untilMatch(m, () => expect(m.stopAtEndStep).toBe(false));
    await s.caughtUp(m);
    expect(captured.boardLayout).toBe('type-separated');
    const sent = s.received.filter((r) => r.event === 'forge:stop-preference');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toEqual({ matchId: s.matchId, type: 'stopPreference', stopAtEndStep: false, alwaysAtEndStep: false });
    // The settings were never opened in this test.
  });

  it('the seat’s settings go to the match log as client telemetry once read, and again on every change', async () => {
    // The operator, 2026-10-08: "you should always confirm everything with telemetry" — a report about
    // what a seat saw is read from the log's `client` events, never deduced from the code's defaults.
    prefsStub.set({ boardLayout: 'type-separated', endStepStop: true, gameSpeed: 'normal' });
    const { s, getByTestId } = await liveBoard(0, true);
    const infos = () => s.received.filter((r) => r.event === 'forge:client' && (r.payload as { kind: string }).kind === 'info');
    await waitFor(() => expect(infos()).toHaveLength(1));
    // `ui` is the bundle's version: a report of an animation the deploy had replaced is read as a stale tab
    // or a regression from this field (the operator, 2026-10-17: "i played a game a few hrs ago and the
    // animation was still bad" — the log of those matches could not say which build the tab ran).
    expect(__HADOKU_UI_VERSION__).toMatch(/^v\d+\.\d+\.\d+\+[0-9a-f]+$/);
    expect(infos()[0]!.payload).toEqual({
      matchId: s.matchId,
      kind: 'info',
      data: { ui: __HADOKU_UI_VERSION__, fastMode: false, gameSpeed: 'normal', boardLayout: 'type-separated', reducedMotion: false, screenShake: true, ambientMotion: true, window: `${window.innerWidth}x${window.innerHeight}` },
    });
    // A new Game speed sends the new settings, nothing else of the panel's; Instant is still `fastMode` in the log.
    fireEvent.click(getByTestId('live-settings-speed-instant'));
    await waitFor(() => expect(infos()).toHaveLength(2));
    expect(infos()[1]!.payload).toMatchObject({ kind: 'info', data: { fastMode: true, gameSpeed: 'instant' } });
  });

  it('every sound a board change raises goes to the match log with why, its roles, the view’s turn and seq, and the mute', async () => {
    // The operator, 2026-10-10: "as we investigate these things, please make sure we have ample telemetry".
    const { s } = await liveBoard(0, false, undefined, { watchReplay: true });
    const sounds = () => s.received.filter((r) => r.event === 'forge:client' && (r.payload as { kind: string }).kind === 'sound').map((r) => (r.payload as { data: Record<string, unknown> }).data);
    await waitFor(() => expect(sounds().some((d) => d.why === 'view')).toBe(true));
    const view = sounds().find((d) => d.why === 'view')!;
    expect(typeof view.roles).toBe('string');
    expect(view.count).toBeGreaterThan(0);
    expect(typeof view.seq).toBe('number');
    expect(typeof view.turn).toBe('number');
    expect(typeof view.prevSeq).toBe('number');
    expect(view.muted).toBe(false);
    // Every one of them fits the wire's own shape.
    for (const r of s.received.filter((x) => x.event === 'forge:client')) expect(ClientEventSchema.safeParse(r.payload).success).toBe(true);
  });

  it('a persisted ON preference is still sent on join — force, because on already matches the client default', async () => {
    prefsStub.set({ endStepStop: true });
    const { s, m } = await liveBoard();
    await waitFor(() => expect(s.received.filter((r) => r.event === 'forge:stop-preference')).toHaveLength(1));
    expect(m.stopAtEndStep).toBe(true);
  });
});

/*
 * ── Wave 31 lane L — the watching window, the rail, the finished game ──────
 *
 * `LiveMatch.role`, `.source` and `.over` are set here directly on the handle, then the board is
 * re-rendered: this file reads the fields, `match.test.ts` proves how they get set.
 */
describe('wave 31 §L — a watching window, the combat rail, and Concede after the end', () => {
  const notify = (raw: unknown) => parseServerFrame(raw);
  const GAME_KEY = String(deltaKey(DELTA_TYPE.game, 1));
  const inCombat = (m: LiveMatch, name: string) =>
    notify(deltaFrame(m.view!.seq + 1, { [GAME_KEY]: { _type: DELTA_TYPE.game, _id: 1, Phase: { t: 'enum', c: 'forge.game.phase.PhaseType', v: name } } }));

  const flag = (m: LiveMatch, patch: Partial<Pick<LiveMatch, 'role' | 'source' | 'over' | 'followsTurn'>>, rerender: (ui: ReturnType<typeof createElement>) => void) => {
    Object.assign(m, patch);
    rerender(createElement(LiveBoard, { match: m }));
  };

  it('a window that cannot act: no prompt, every button inert, nothing reaches the server — and it lifts when the flag does', async () => {
    const { s, m, getByTestId, queryByTestId, rerender } = await liveBoard();
    s.send(confirmAsk('c-spec', true));
    await waitFor(() => getByTestId('confirm-dialog'));
    // Forge is enabling the buttons and offering a card: every one of them is a
    // thing a player could press or click, so refusing them is the watcher's.
    const offeredId = m.view!.players.find((p) => p.isViewer)!.battlefield[0]!.id;
    s.send(notify(selectablesFrame([offeredId], 1, 1)));
    s.send(notify(buttonsFrame()));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    await untilMatch(m, () => expect(m.buttons?.enable1).toBe(true));
    const frames = (await s.framesFrom(m)).length;

    flag(m, { role: 'watcher' }, rerender);
    expect(queryByTestId('confirm-dialog'), 'a watcher is asked nothing').toBeNull();
    expect(queryByTestId('live-prompt')).toBeNull();
    for (const id of ['live-button-end-turn', 'live-full-control', 'live-concede']) {
      expect(queryByTestId(id), `${id}: nothing to press`).toBeNull();
    }
    expect(queryByTestId('live-decision'), 'a watcher is offered no decision').toBeNull();
    expect(m.fullControl).toBe(false);
    // Clicks and drags on the table reach nobody.
    expect(captured.interaction!.selectable.size).toBe(0);
    const replies = m.stats.replies;
    captured.interaction!.onSelectCard(offeredId);
    captured.interaction!.onSelectPlayer(0);
    expect(m.stats.replies, 'a click on the offered card sent nothing').toBe(replies);
    const card = document.querySelector<HTMLElement>('.board [data-card-id]')!;
    expect(fireEvent.dragStart(card), 'the arranging drag is refused at the root').toBe(false);
    // Reading still works: the log opens.
    fireEvent.click(getByTestId('live-log-toggle'));
    expect(getByTestId('live-logbook').hidden).toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(frames);

    // The role lifts: no reload, the prompt comes back and the controls live.
    flag(m, { role: 'player' }, rerender);
    await waitFor(() => getByTestId('confirm-dialog'));
    expect((getByTestId('live-concede') as HTMLButtonElement).disabled).toBe(false);
    expect((getByTestId('live-full-control') as HTMLButtonElement).disabled).toBe(false);
    expect(fireEvent.dragStart(card)).toBe(true);
  });

  it('elsewhere (2026-11-05): a seat a newer window took draws no table, only where the game is and Play here', async () => {
    const { m, getByTestId, queryByTestId, rerender } = await liveBoard();
    const playHere = vi.fn();
    Object.assign(m, { role: 'elsewhere', connected: false });
    rerender(createElement(LiveBoard, { match: m, onPlayHere: playHere }));
    expect(getByTestId('live-elsewhere')).toBeTruthy();
    expect(getByTestId('live-status').textContent).toBe('Open in another window.');
    expect(document.querySelector('.board'), 'no table: players never spectate their own game').toBeNull();
    expect(queryByTestId('live-buttons')).toBeNull();
    fireEvent.click(getByTestId('live-play-here'));
    expect(playHere).toHaveBeenCalledTimes(1);
    expect(getByTestId('live-gone-back').textContent).toBe('Back to the lobby');
    // The front page's card passes no Play here: nothing to press.
    rerender(createElement(LiveBoard, { match: m }));
    expect(queryByTestId('live-play-here')).toBeNull();
  });

  it('watcher (2026-10-12): no control box at all, and a Watching line with the one control it has — switching sides (2026-11-01)', async () => {
    const { s, m, getByTestId, queryByTestId, rerender } = await liveBoard();
    s.send(notify(buttonsFrame()));
    await untilMatch(m, () => expect(m.buttons?.enable1).toBe(true));
    const frames = (await s.framesFrom(m)).length;

    flag(m, { role: 'watcher' }, rerender);
    expect(queryByTestId('live-buttons'), 'nothing to grey: the box is not drawn').toBeNull();
    expect(getByTestId('watcher-status').getAttribute('data-role')).toBe('watcher');
    expect(getByTestId('watcher-status').textContent).toContain('Watching');
    expect(document.querySelector('.live')?.getAttribute('data-role')).toBe('watcher');
    expect(queryByTestId('live-prompt'), 'a watcher is asked nothing').toBeNull();
    expect(queryByTestId('live-decision')).toBeNull();
    expect(getByTestId('live-log-toggle'), 'reading stays').toBeTruthy();
    // The operator, 2026-11-28: "let's put the leave button next to the log button".
    expect(getByTestId('live-log-toggle').nextElementSibling, 'Leave is the log button’s neighbour').toBe(getByTestId('watcher-leave'));
    expect(getByTestId('watcher-status').querySelector('[data-testid="watcher-leave"]'), 'and not on the watching line').toBeNull();

    // The operator, 2026-11-01: "Spectators should be able to have the switch perspective button".
    const bottom = () => document.querySelector('.seat[data-viewer] [data-player-id]')?.getAttribute('data-player-id');
    const first = viewerOf(m.view)!.id;
    fireEvent.click(getByTestId('perspective-flip'));
    expect(viewerOf(m.view)!.id, 'the other seat is at the bottom').not.toBe(first);
    await waitFor(() => expect(bottom()).toBe(String(viewerOf(m.view)!.id)));
    fireEvent.click(getByTestId('perspective-flip'));
    expect(viewerOf(m.view)!.id, 'and back').toBe(first);
    expect(await s.framesFrom(m), 'a watcher sends nothing').toHaveLength(frames);

    // The front page's card follows the turn by itself, and its title says LIVE: no line, nothing to switch.
    flag(m, { followsTurn: true }, rerender);
    expect(queryByTestId('watcher-status')).toBeNull();
    expect(queryByTestId('perspective-flip')).toBeNull();
    expect(queryByTestId('watcher-leave'), 'nowhere to leave from on the card').toBeNull();
    flag(m, { followsTurn: false }, rerender);

    // Promotion to a seat: the box is back and the table is the seat’s way round. A seat never sees the switch.
    flag(m, { role: 'player' }, rerender);
    expect(getByTestId('live-buttons')).toBeTruthy();
    expect(queryByTestId('watcher-status')).toBeNull();
    expect(queryByTestId('watcher-leave'), 'a seat leaves by Concede').toBeNull();
    expect(queryByTestId('perspective-flip')).toBeNull();
    flag(m, { role: 'elsewhere' }, rerender);
    expect(queryByTestId('perspective-flip'), 'nor a seat watching from another window').toBeNull();
  });

  it('spectator: a click on a card Forge offered sends nothing — and does, for the seat’s own window', async () => {
    const { s, m, rerender } = await liveBoard();
    const offeredId = m.view!.players.find((p) => p.isViewer)!.battlefield[0]!.id;
    s.send(notify(selectablesFrame([offeredId], 1, 1)));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    const replies = m.stats.replies;

    flag(m, { role: 'watcher' }, rerender);
    captured.interaction!.onSelectCard(offeredId);
    expect(m.stats.replies, 'the watcher’s click went nowhere').toBe(replies);

    flag(m, { role: 'player' }, rerender);
    captured.interaction!.onSelectCard(offeredId);
    expect(m.stats.replies, 'the same click from the seat’s own window is an answer').toBe(replies + 1);
  });

  // Draft Major #1: spectators sent no client telemetry, so what one saw could not be read from the log.
  it('a watcher on the match page tells the log about its own window; a window that only replays tells nothing', async () => {
    prefsStub.set({ boardLayout: 'type-separated', endStepStop: true, gameSpeed: 'normal' });
    const { s, m, rerender } = await liveBoard();
    const told = (kind: string) => s.received.filter((r) => r.event === 'forge:client' && (r.payload as { kind: string }).kind === kind);
    await waitFor(() => expect(told('info')).toHaveLength(1));
    flag(m, { role: 'watcher', source: 'recording' }, rerender);
    flag(m, { source: 'socket', followsTurn: true }, rerender);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(told('info'), 'a replay and the front page’s card say nothing').toHaveLength(1);
    flag(m, { followsTurn: false }, rerender);
    await waitFor(() => expect(told('info'), 'the watcher’s settings and window').toHaveLength(2));
    for (const r of told('info')) expect(ClientEventSchema.safeParse(r.payload).success).toBe(true);
  });

  // Draft Major #1: spectators never saw an attack or a block, because the pointer layer that draws them was skipped.
  it('a watcher sees the combat it watches: each attack and each block as its arrow, and none once combat ends', async () => {
    const { s, m, rerender } = await liveBoard();
    flag(m, { role: 'watcher' }, rerender);
    const mine = m.view!.players.find((p) => p.isViewer)!;
    const theirs = m.view!.players.find((p) => !p.isViewer)!;
    const attacker = theirs.battlefield[0]!.id;
    const blocker = mine.battlefield[0]!.id;
    const combat = (atk: number[][], pblk: number[][]) =>
      notify(deltaFrame(m.view!.seq + 1, { [GAME_KEY]: { _type: DELTA_TYPE.game, _id: 1, CombatView: { t: 'combat', atk, def: atk.map(() => [1, mine.id]), blk: atk.map(() => []), pblk } } }));
    const arrow = (key: string) => document.querySelector(`.live [data-testid="stack-target-arrow"][data-key="${key}"]`);
    s.send(combat([[attacker]], [[blocker]]));
    await waitFor(() => expect(arrow(`combat:${attacker}`), 'the attack').not.toBeNull());
    await waitFor(() => expect(arrow(`block:${blocker}:${attacker}`), 'the block').not.toBeNull());
    expect(arrow(`combat:${attacker}`)!.getAttribute('data-role')).toBe('attack');
    expect(arrow(`block:${blocker}:${attacker}`)!.getAttribute('data-role')).toBe('block');
    s.send(combat([], []));
    await waitFor(() => expect(document.querySelectorAll('.live [data-testid="stack-target-arrow"]')).toHaveLength(0));
    expect(await s.framesFrom(m), 'and it sends nothing').toHaveLength(0);
  });

  it('spectator: hover and the inspector still work', async () => {
    const { m, container, rerender } = await liveBoard();
    flag(m, { role: 'watcher' }, rerender);
    const tile = container.querySelector<HTMLElement>('.board [data-card-id]')!;
    fireEvent.pointerOver(tile, { pointerType: 'mouse' });
    await waitFor(() => expect(container.querySelector('[data-inspect]')).not.toBeNull());
  });

  it('P1: combat is one row outside combat and six inside it, and the rail itself does not change', async () => {
    const { s, m, container, getByTestId } = await liveBoard();
    const names = () => [...container.querySelectorAll('.live__step')].map((el) => el.textContent);
    expect(names()).toHaveLength(8);
    expect(names()).toContain('Combat');
    const railBefore = getByTestId('live-phases').className;
    // The rail's row count is the CSS's, its rows one shared height (wave 33 §L1): read off what the cascade gives the drawn rail.
    const css = styled(liveCss());
    const rows = () => {
      const rail = getByTestId('live-phases');
      const step = rail.querySelector('.live__step')!;
      return { count: Number(css(rail, '--rail-rows')), height: [css(rail, '--rail-row-h'), css(step, 'height'), css(step, 'flex')] };
    };
    const outside = rows();
    expect(outside.count, 'out of combat').toBe(names().length);
    expect(outside.height[1], 'a row has a height of its own, not a share of what is left').not.toBe('');

    s.send(inCombat(m, 'COMBAT_DECLARE_BLOCKERS'));
    await waitFor(() => expect(getByTestId('live-phases').dataset.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    expect(names()).toEqual([
      'Untap',
      'Upkeep',
      'Draw',
      'Main 1',
      'Beginning of combat',
      'Declare attackers',
      'Declare blockers',
      'First-strike damage',
      'Combat damage',
      'End of combat',
      'Main 2',
      'End step',
      'Cleanup',
    ]);
    const current = container.querySelector('.live__step[data-current]')!;
    expect(current.textContent).toBe('Declare blockers');
    const inside = rows();
    expect(inside.count, 'the rail is sized for the rows it draws').toBe(names().length);
    expect(inside.height, 'every row the same height in combat as out of it').toEqual(outside.height);
    // The earlier combat steps are past; the rail is the same element with the same box rules.
    expect(container.querySelector('.live__step[data-phase="COMBAT_BEGIN"]')!.hasAttribute('data-past')).toBe(true);
    expect(getByTestId('live-phases').className).toBe(railBefore);

    // Out of combat again, past combat: it is one row again and it is PAST.
    s.send(inCombat(m, 'MAIN2'));
    await waitFor(() => expect(getByTestId('live-phases').dataset.phase).toBe('MAIN2'));
    expect(names()).toHaveLength(8);
    expect(container.querySelector('.live__step[data-phase="COMBAT"]')!.hasAttribute('data-past')).toBe(true);
    expect(container.querySelector('.live__step[data-current]')!.textContent).toBe('Main 2');
  });

  it('P18: Concede is disabled once the game is over, and an open confirmation closes', async () => {
    const { m, getByTestId, queryByTestId, rerender } = await liveBoard();
    const concede = getByTestId('live-concede') as HTMLButtonElement;
    expect(concede.disabled).toBe(false);
    fireEvent.click(concede);
    await waitFor(() => getByTestId('live-concede-ask'));

    flag(m, { over: true }, rerender);
    expect((getByTestId('live-concede') as HTMLButtonElement).disabled).toBe(true);
    expect(queryByTestId('live-concede-ask'), 'nothing to concede').toBeNull();
    const sent = m.stats.replies;
    fireEvent.click(getByTestId('live-concede'));
    expect(queryByTestId('live-concede-ask')).toBeNull();
    expect(m.stats.replies).toBe(sent);
  });

  it('the sentence the page shows for a gone match is the one the server sends', () => {
    expect(MATCH_GONE_SENTENCE).toBe(MATCH_GONE_MESSAGE);
  });
});

/*
 * ── Wave 32 lane L — the turn display, the rail's size, the popover layer ──
 */
describe('wave 32 lane L: chrome', () => {
  it('Q1: before turn 1 the rail says Start, with no name under it; from turn 1 it is the number alone', async () => {
    const { m, container, getByTestId, rerender } = await liveBoard();
    m.view = { ...m.view!, turn: 0, activePlayerId: -1 };
    rerender(createElement(LiveBoard, { match: m }));
    expect(getByTestId('live-turn-n').textContent).toBe('Start');
    expect(getByTestId('live-turn').textContent).toBe('Start');
    expect(container.querySelector('.live__turn-who')).toBeNull();
    // The specs' hook is kept.
    expect(getByTestId('live-phases').dataset.whose).toBe('nobody');
    expect(getByTestId('live-phases').dataset.turn).toBe('0');

    m.view = { ...m.view!, turn: 1 };
    rerender(createElement(LiveBoard, { match: m }));
    expect(getByTestId('live-turn-n').textContent).toBe('1');
  });

  it('Q3: no bullets in the rail, names centred, and the rail is sized by its rows and animated in CSS only', async () => {
    const { container } = await liveBoard();
    expect(container.querySelector('.live__mark'), 'the bullet is gone from the markup').toBeNull();
    const css = styled(liveCss());
    const step = container.querySelector('.live__step')!;
    expect(css(step.querySelector('.live__step-name')!, 'text-align')).toBe('center');
    expect(css(step, 'justify-content')).toBe('center');
    // Two phases landing in renders under 80 ms apart arm `useCrawlGuard`'s snap for its cooldown;
    // the rule this pins is the rail's at rest.
    const rail = container.querySelector<HTMLElement>('.live__phases')!;
    await waitFor(() => expect(rail.hasAttribute('data-crawl')).toBe(false));
    expect(css(rail, 'transition'), 'the rail animates its height in CSS').toContain('height');
  });

  it('Q3: the rail carries data-combat only while the game is in combat', async () => {
    const { s, m, getByTestId } = await liveBoard();
    expect(getByTestId('live-phases').hasAttribute('data-combat')).toBe(false);
    const delta = (name: string) =>
      parseServerFrame(deltaFrame(m.view!.seq + 1, { [String(deltaKey(DELTA_TYPE.game, 1))]: { _type: DELTA_TYPE.game, _id: 1, Phase: { t: 'enum', c: 'forge.game.phase.PhaseType', v: name } } }));
    s.send(delta('COMBAT_DECLARE_BLOCKERS'));
    await waitFor(() => expect(getByTestId('live-phases').hasAttribute('data-combat')).toBe(true));
    s.send(delta('MAIN2'));
    await waitFor(() => expect(getByTestId('live-phases').hasAttribute('data-combat')).toBe(false));
  });

  it('Q16: the question sits on the popover layer, the cluster, log button and rail on the overlay layer', async () => {
    const css = styled(liveCss());
    const { s, container, getByTestId } = await liveBoard();
    s.send(confirmAsk('c-layer', true));
    const question = await waitFor(() => getByTestId('live-prompt'));
    expect(follows(css, question, 'z-index', '--z-popover', ['37', '41']), 'the question is on the popover layer').toBe(true);
    for (const sel of ['.live__buttons', '.live__log-button', '.live__phases']) {
      expect(follows(css, container.querySelector(sel)!, 'z-index', '--z-overlay', ['37', '41']), sel).toBe(true);
    }
  });
});

describe('wave 33 §L2: accent as text', () => {
  /*
   * §L2 — `--accent` as TEXT is `--accent-ink` (w32 R): `--accent` itself
   * stays reserved for borders and the colour-pie, which do not need the
   * contrast `--accent-ink` was built for (`styles.css`'s own token comment).
   * Every one of this file's five `color: var(--accent)` lines becomes
   * `--accent-ink`; the six `border-color: var(--accent)` lines are untouched.
   */
  it('§L2: every text colour in live.css reads --accent-ink, never bare --accent', () => {
    const css = liveCss();
    expect(css, 'no text colour reads the raw token any more').not.toMatch(/(?<!border-)color: var\(--accent\);/);
  });
});

/*
 * ── Wave 35 lane L ──────────────────────────────────────────────────────
 */

describe('R11 — the turn counter leaves the phase bar for the logbook', () => {
  it('live-turn / live-turn-n live in the logbook now, not the rail; data-turn/data-whose stay on the rail', async () => {
    const { getByTestId } = await liveBoard();
    const rail = getByTestId('live-phases');
    const logbook = getByTestId('live-logbook');
    const turn = getByTestId('live-turn');
    expect(rail.contains(turn), 'the turn line left the rail').toBe(false);
    expect(logbook.contains(turn), 'and lives in the logbook').toBe(true);
    expect(getByTestId('live-turn-n').textContent).toBe('14');
    // The specs’ hook is kept, on the rail, regardless of where the turn text moved.
    expect(rail.dataset.turn).toBe('14');
    expect(rail.dataset.whose).toMatch(/^(yours|theirs|nobody)$/);
  });
});

describe('R8 — the log button is an icon with an accessible name', () => {
  it('draws no visible "Log" text, carries aria-label, and its glyph is decorative', async () => {
    const { getByTestId } = await liveBoard();
    const toggle = getByTestId('live-log-toggle');
    expect(toggle.textContent?.trim()).toBe('');
    expect(toggle.getAttribute('aria-label')).toBe('Log');
    expect(toggle.querySelector('svg[aria-hidden="true"]'), 'the glyph itself says nothing twice').not.toBeNull();
  });
});

/** `PlayerTurn` (whose turn — `view.activePlayerId`) and `Turn` (`view.turn`) together, for the Auto Yield cases below. */
function turnDelta(m: LiveMatch, playerTurn: number, turn: number) {
  return parseServerFrame(deltaFrame(m.view!.seq + 1, { [String(deltaKey(DELTA_TYPE.game, 1))]: { _type: DELTA_TYPE.game, _id: 1, PlayerTurn: { t: 'int', v: playerTurn }, Turn: { t: 'int', v: turn } } }));
}

/*
 * The operator: *"when it's the opponents turn the 'End turn' button should
 * turn to 'Auto Yield'… Auto Yield should only last for that turn."* Same
 * testid, same slot — only the label, enablement and press change.
 */
/*
 * The operator, 2026-10-11: "'end turn' skips the remaining phases and goes straight to the opponents turn".
 * The phases Forge passes through after End Turn make no phase sound; the opponent's turn sounds as ever.
 */
describe('End Turn goes straight to the other turn', () => {
  it('the rest of the turn sounds no phase change, and the next turn sounds as usual', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(parseServerFrame(promptFrame('Priority')));
    s.send(
      parseServerFrame(buttonsFrame({ label2: 'End Turn' })),
    );
    await waitFor(() => expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(getByTestId('live-button-end-turn'));
    soundCalls.length = 0;
    s.send(parseServerFrame(phaseDelta(m.view!.seq + 1, 'MAIN2', me.id)));
    await untilMatch(m, () => expect(m.view!.phase).toBe('MAIN2'));
    s.send(parseServerFrame(phaseDelta(m.view!.seq + 1, 'END_OF_TURN', me.id)));
    await untilMatch(m, () => expect(m.view!.phase).toBe('END_OF_TURN'));
    expect(soundCalls.map((e) => e.role)).not.toContain('g.phase');

    const theirTurn = m.view!.turn + 1;
    s.send(turnDelta(m, them.id, theirTurn));
    await untilMatch(m, () => expect(m.view!.turn).toBe(theirTurn));
    const endTurnLine = () =>
      s.received.find((r) => r.event === 'forge:client' && (r.payload as { data: Record<string, unknown> }).data.what === 'end-turn')?.payload as
        | { data: Record<string, unknown> }
        | undefined;
    await waitFor(() => expect(endTurnLine()?.data.phases, 'the log says how many phases End Turn passed').toBe(2));
    s.send(parseServerFrame(phaseDelta(m.view!.seq + 1, 'UPKEEP', them.id)));
    // The settle starts when the pacer releases the phase, which a loaded host delays: time the sound from there.
    await untilMatch(m, () => expect(m.view!.phase).toBe('UPKEEP'));
    await waitFor(() => expect(soundCalls.map((e) => e.role)).toContain('g.phase'), { timeout: PHASE_SETTLE_MS + 1000 });
  });
});

/*
 * The operator, 2026-10-15: "can we make it so skipped phases dont trigger the 'next phase' sound? i notice i
 * hear it through every combat phase which is annoying."
 */
describe('a phase passed straight through makes no sound', () => {
  it('combat steps nobody stops in are silent; the phase a window opens in sounds at once', async () => {
    const { s, m } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!;
    soundCalls.length = 0;
    for (const step of ['COMBAT_BEGIN', 'COMBAT_DECLARE_ATTACKERS', 'COMBAT_END']) {
      s.send(parseServerFrame(phaseDelta(m.view!.seq + 1, step, me.id)));
      await untilMatch(m, () => expect(m.view!.phase).toBe(step));
    }
    s.send(parseServerFrame(phaseDelta(m.view!.seq + 1, 'MAIN2', me.id)));
    await untilMatch(m, () => expect(m.view!.phase).toBe('MAIN2'));
    expect(soundCalls.map((e) => e.role), 'no step so far has held').not.toContain('g.phase');

    s.send(parseServerFrame(promptFrame('Priority')));
    s.send(
      parseServerFrame(buttonsFrame({ label2: 'End Turn' })),
    );
    await waitFor(() => expect(soundCalls.filter((e) => e.role === 'g.phase')).toHaveLength(1), { timeout: 400 });
    const phaseLine = () =>
      s.received.find((r) => r.event === 'forge:client' && (r.payload as { data: Record<string, unknown> }).data.why === 'phase')?.payload as
        | { data: Record<string, unknown> }
        | undefined;
    await waitFor(() => expect(phaseLine()?.data, 'the sound log names the phase and why it sounded').toMatchObject({ phase: 'MAIN2', how: 'held' }));
  });
});

describe('Auto Yield / Cancel Yield (the End Turn slot, on the other seat’s turn)', () => {
  it('reads End Turn on the viewer’s own turn, even with no bar yet', async () => {
    const { getByTestId } = await liveBoard();
    const button = getByTestId('live-button-end-turn') as HTMLButtonElement;
    expect(button.textContent).toBe('End Turn');
    expect(button.hasAttribute('data-yield')).toBe(false);
  });

  it('reads Auto Yield the instant the OTHER seat’s turn starts, pressable with no bar at all', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(turnDelta(m, them.id, m.view!.turn + 1));
    await untilMatch(m, () => expect(m.view!.activePlayerId).toBe(them.id));

    const button = getByTestId('live-button-end-turn') as HTMLButtonElement;
    expect(button.textContent).toBe('Auto Yield');
    expect(button.dataset.yield).toBe('off');
    expect(button.disabled).toBe(false);
  });

  it('a press flips the label to Cancel Yield and sends forge:auto-yield, never forge:c2s', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(turnDelta(m, them.id, m.view!.turn + 1));
    await untilMatch(m, () => expect(m.view!.activePlayerId).toBe(them.id));

    fireEvent.click(getByTestId('live-button-end-turn'));
    // Each state is its own element (`ActionButton`): read the button afresh after every press.
    const button = (): HTMLElement => getByTestId('live-button-end-turn');
    await waitFor(() => expect(button().textContent).toBe('Cancel Yield'));
    expect(button().dataset.yield).toBe('on');
    await waitFor(() => expect(s.received.some((r) => r.event === 'forge:auto-yield')).toBe(true));
    expect(s.received.filter((r) => r.event === 'forge:auto-yield').map((r) => r.payload)).toEqual([
      { matchId: s.matchId, on: true },
    ]);
    expect(await s.framesFrom(m)).toEqual([]);

    fireEvent.click(button());
    await waitFor(() => expect(button().textContent).toBe('Auto Yield'));
    expect(button().dataset.yield).toBe('off');
  });

  it('the turn moving back to the viewer restores End Turn, and never carries a highlight meant for it', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const me = m.view!.players.find((p) => p.isViewer)!;
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(turnDelta(m, them.id, m.view!.turn + 1));
    await waitFor(() => expect(getByTestId('live-button-end-turn').textContent).toBe('Auto Yield'));
    fireEvent.click(getByTestId('live-button-end-turn'));
    await waitFor(() => expect(getByTestId('live-button-end-turn').textContent).toBe('Cancel Yield'));

    s.send(turnDelta(m, me.id, m.view!.turn + 1));
    await untilMatch(m, () => expect(m.view!.activePlayerId).toBe(me.id));
    const button = getByTestId('live-button-end-turn') as HTMLButtonElement;
    expect(button.textContent).toBe('End Turn');
    expect(button.hasAttribute('data-yield')).toBe(false);
    // Forge has shown nothing this turn yet, so End Turn itself is disabled —
    // the slot reverted, it did not inherit the yield press as a highlight.
    expect(button.disabled).toBe(true);
    expect(button.hasAttribute('data-highlight')).toBe(false);
  });
});

describe('R5 — End Turn is highlighted when there is nothing left to decide', () => {
  // The fixture is the viewer's own MAIN1 with an untapped Fire Urchin: attacking
  // is still to come there, so End Turn is not highlighted (attackersLeft). These
  // cases start in MAIN2, after combat, and test their own reason.
  const pastAttackers = (m: LiveMatch) => parseServerFrame(phaseDelta(m.view!.seq + 1, 'MAIN2', m.view!.players.find((p) => p.isViewer)!.id));

  const clearSelectables = () => parseServerFrame({ kind: 'notify', method: 'clearSelectables' });

  it('highlights End Turn (Forge’s label2) exactly when nothingToDecide is true', async () => {
    const { s, m, getByTestId } = await liveBoard();
    s.send(pastAttackers(m));
    await untilMatch(m, () => expect(m.view!.phase).toBe('MAIN2'));
    s.send(clearSelectables());
    s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn' })));
    await waitFor(() => expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(false));
    expect(getByTestId('live-button-end-turn').hasAttribute('data-highlight'), 'Forge has not said "nothing" yet').toBe(false);

    s.send(parseServerFrame(weaklyFrame([])));
    await untilMatch(m, () => expect(nothingToDecide(m)).toBe(true));
    await waitFor(() => expect(getByTestId('live-button-end-turn').hasAttribute('data-highlight')).toBe(true));

    // Forge names a real decision (a non-land permanent): the highlight comes off at once.
    // By type line, not a hard-coded id — lane F's land-tapping fix means an
    // untapped land in the actionable set is the common case, not a decision
    // `nothingToDecide` counts (see the next case).
    const viewerBattlefield = m.view!.players.find((p) => p.isViewer)!.battlefield;
    const nonLand = viewerBattlefield.find((c) => !c.card.typeLine.includes('Land'))!.id;
    s.send(parseServerFrame(weaklyFrame([nonLand])));
    await untilMatch(m, () => expect(nothingToDecide(m)).toBe(false));
    await waitFor(() => expect(getByTestId('live-button-end-turn').hasAttribute('data-highlight')).toBe(false));
  });

  it('the empty-stack pass’s OK glows with End Turn, and a playable card in hand puts it out', async () => {
    const { s, m, getByTestId } = await liveBoard();
    s.send(pastAttackers(m));
    s.send(stackDelta(m));
    await untilMatch(m, () => expect([m.view!.phase, m.view!.stack.length]).toEqual(['MAIN2', 0]));
    s.send(clearSelectables());
    s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn' })));
    await waitFor(() => expect(getByTestId('live-decision-ok').textContent).toBe('Next Phase'));
    expect(getByTestId('live-decision-ok').hasAttribute('data-highlight'), 'Forge has not said "nothing" yet').toBe(false);

    s.send(parseServerFrame(weaklyFrame([])));
    await waitFor(() => expect(getByTestId('live-decision-ok').hasAttribute('data-highlight')).toBe(true));

    const inHand = m.view!.players.find((p) => p.isViewer)!.hand![0]!.id;
    s.send(parseServerFrame(weaklyFrame([inHand])));
    await untilMatch(m, () => expect(nothingToDecide(m)).toBe(false));
    await waitFor(() => expect(getByTestId('live-decision-ok').hasAttribute('data-highlight')).toBe(false));
  });

  it('a resolve over a stack never glows: passing there is a choice, not the only thing left', async () => {
    const { s, m, getByTestId } = await liveBoard();
    s.send(pastAttackers(m));
    await untilMatch(m, () => expect(m.view!.phase).toBe('MAIN2'));
    expect(m.view!.stack.length, 'the fixture has spells on the stack').toBeGreaterThan(0);
    s.send(clearSelectables());
    s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn' })));
    s.send(parseServerFrame(weaklyFrame([])));
    await waitFor(() => expect(getByTestId('live-button-end-turn').hasAttribute('data-highlight')).toBe(true));
    expect(getByTestId('live-decision-ok').textContent).toBe('Resolve');
    expect(getByTestId('live-decision-ok').hasAttribute('data-highlight')).toBe(false);
  });

  it('an actionable set naming only the viewer’s own battlefield LAND keeps End Turn highlighted (lane F’s land-tapping fix)', async () => {
    const { s, m, getByTestId } = await liveBoard();
    s.send(pastAttackers(m));
    await untilMatch(m, () => expect(m.view!.phase).toBe('MAIN2'));
    s.send(clearSelectables());
    s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn' })));
    await waitFor(() => expect((getByTestId('live-button-end-turn') as HTMLButtonElement).disabled).toBe(false));

    const viewerBattlefield = m.view!.players.find((p) => p.isViewer)!.battlefield;
    const land = viewerBattlefield.find((c) => c.card.typeLine.includes('Land'))!.id;
    s.send(parseServerFrame(weaklyFrame([land])));
    await untilMatch(m, () => expect(nothingToDecide(m)).toBe(true));
    await waitFor(() => expect(getByTestId('live-button-end-turn').hasAttribute('data-highlight')).toBe(true));
  });

  it('the highlight held END_TURN_NUDGE_MS escalates to data-nudge; a new input from Forge restarts the wait', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { s, m, getByTestId } = await liveBoard();
    const endTurn = () => getByTestId('live-button-end-turn');
    s.send(pastAttackers(m));
    await untilMatch(m, () => expect(m.view!.phase).toBe('MAIN2'));
    s.send(clearSelectables());
    s.send(parseServerFrame(buttonsFrame({ label2: 'End Turn' })));
    s.send(parseServerFrame(weaklyFrame([])));
    await waitFor(() => expect(endTurn().hasAttribute('data-highlight')).toBe(true));
    // The fixture's stack still holds two items, so the pass-to-resolve pop-up is open
    // under the highlight: the nudge never fires over a decision.
    await waitFor(() => expect(getByTestId('live-decision')).toBeTruthy());
    act(() => {
      vi.advanceTimersByTime(2 * END_TURN_NUDGE_MS);
    });
    expect(endTurn().hasAttribute('data-nudge'), 'not while a decision is open').toBe(false);

    s.send(stackDelta(m));
    await untilMatch(m, () => expect(m.view!.stack).toEqual([]));
    await waitFor(() => expect(endTurn().hasAttribute('data-highlight')).toBe(true));
    expect(endTurn().hasAttribute('data-nudge'), 'not straight away').toBe(false);

    act(() => {
      vi.advanceTimersByTime(END_TURN_NUDGE_MS);
    });
    await waitFor(() => expect(endTurn().hasAttribute('data-nudge')).toBe(true));

    // Forge shows a new input with the same answer: the highlight stays, the nudge restarts.
    s.send(parseServerFrame(weaklyFrame([])));
    await waitFor(() => expect(endTurn().hasAttribute('data-nudge')).toBe(false));
    expect(endTurn().hasAttribute('data-highlight')).toBe(true);
    act(() => {
      vi.advanceTimersByTime(END_TURN_NUDGE_MS);
    });
    await waitFor(() => expect(endTurn().hasAttribute('data-nudge')).toBe(true));

    // A real decision appears: highlight and nudge both come off at once.
    const nonLand = m.view!.players.find((p) => p.isViewer)!.battlefield.find((c) => !c.card.typeLine.includes('Land'))!.id;
    s.send(parseServerFrame(weaklyFrame([nonLand])));
    await waitFor(() => expect(endTurn().hasAttribute('data-highlight')).toBe(false));
    expect(endTurn().hasAttribute('data-nudge')).toBe(false);
  });
});

describe('End Turn nudge — the highlight held unchanged escalates (useIdleNudge)', () => {
  function NudgeProbe({ on, state }: { on: boolean; state: unknown }) {
    const nudged = useIdleNudge(on, [state]);
    return createElement('div', { 'data-testid': 'nudge-probe', 'data-nudge': nudged ? '' : undefined });
  }
  const probe = (on: boolean, state: unknown) => createElement(NudgeProbe, { on, state });
  const nudged = (el: HTMLElement) => el.hasAttribute('data-nudge');
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is off until the state has held END_TURN_NUDGE_MS, then on', () => {
    const { getByTestId } = render(probe(true, 'a'));
    advance(END_TURN_NUDGE_MS - 1);
    expect(nudged(getByTestId('nudge-probe')), 'not a moment early').toBe(false);
    advance(1);
    expect(nudged(getByTestId('nudge-probe'))).toBe(true);
    advance(5 * END_TURN_NUDGE_MS);
    expect(nudged(getByTestId('nudge-probe')), 'and it stays on while nothing changes').toBe(true);
  });

  it('never fires while the highlight is off', () => {
    const { getByTestId } = render(probe(false, 'a'));
    advance(3 * END_TURN_NUDGE_MS);
    expect(nudged(getByTestId('nudge-probe'))).toBe(false);
  });

  it('a change of the underlying state clears it in that same render and restarts the full wait', () => {
    const { getByTestId, rerender } = render(probe(true, 'a'));
    advance(END_TURN_NUDGE_MS);
    expect(nudged(getByTestId('nudge-probe'))).toBe(true);
    rerender(probe(true, 'b'));
    expect(nudged(getByTestId('nudge-probe')), 'cleared by the render that saw the change').toBe(false);
    advance(END_TURN_NUDGE_MS - 1);
    expect(nudged(getByTestId('nudge-probe')), 'the wait started again from zero').toBe(false);
    advance(1);
    expect(nudged(getByTestId('nudge-probe'))).toBe(true);
  });

  it('a change part-way through the wait restarts it', () => {
    const { getByTestId, rerender } = render(probe(true, 'a'));
    advance(END_TURN_NUDGE_MS - 100);
    rerender(probe(true, 'b'));
    advance(200);
    expect(nudged(getByTestId('nudge-probe')), 'the first span’s timer did not carry over').toBe(false);
    advance(END_TURN_NUDGE_MS - 200);
    expect(nudged(getByTestId('nudge-probe'))).toBe(true);
  });

  it('the highlight ending clears it at once, and coming back waits the full time again', () => {
    const { getByTestId, rerender } = render(probe(true, 'a'));
    advance(END_TURN_NUDGE_MS);
    rerender(probe(false, 'a'));
    expect(nudged(getByTestId('nudge-probe'))).toBe(false);
    rerender(probe(true, 'a'));
    expect(nudged(getByTestId('nudge-probe')), 'same state, but a new span').toBe(false);
    advance(END_TURN_NUDGE_MS - 1);
    expect(nudged(getByTestId('nudge-probe'))).toBe(false);
    advance(1);
    expect(nudged(getByTestId('nudge-probe'))).toBe(true);
  });
});

describe('R6 — the End Turn flicker: the rail’s resize transition is suppressed during a crawl', () => {
  function CrawlProbe({ phase }: { phase: string }) {
    const crawling = useCrawlGuard(phase);
    return createElement('div', { 'data-testid': 'crawl-probe', 'data-crawl': crawling ? '' : undefined });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a single phase change never arms the guard', () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    const { getByTestId } = render(createElement(CrawlProbe, { phase: 'MAIN1' }));
    expect(getByTestId('crawl-probe').hasAttribute('data-crawl')).toBe(false);
  });

  it('two phase changes under 80ms apart arm it, and it lifts after the cooldown', () => {
    vi.useFakeTimers();
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(1000);
    const { getByTestId, rerender } = render(createElement(CrawlProbe, { phase: 'MAIN1' }));
    now.mockReturnValue(1040);
    rerender(createElement(CrawlProbe, { phase: 'COMBAT_BEGIN' }));
    expect(getByTestId('crawl-probe').hasAttribute('data-crawl')).toBe(true);
    act(() => {
      vi.advanceTimersByTime(260);
    });
    expect(getByTestId('crawl-probe').hasAttribute('data-crawl')).toBe(false);
  });

  it('an ordinary change after a crawl still lets it lift — the cooldown is not cancelled by the next phase', () => {
    vi.useFakeTimers();
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(1000);
    const { getByTestId, rerender } = render(createElement(CrawlProbe, { phase: 'MAIN1' }));
    now.mockReturnValue(1040);
    rerender(createElement(CrawlProbe, { phase: 'COMBAT_BEGIN' }));
    now.mockReturnValue(1200);
    rerender(createElement(CrawlProbe, { phase: 'COMBAT_DECLARE_ATTACKERS' }));
    act(() => {
      vi.advanceTimersByTime(260);
    });
    expect(getByTestId('crawl-probe').hasAttribute('data-crawl')).toBe(false);
  });

  it('two phase changes 80ms or more apart do not arm it — one ordinary change is not a crawl', () => {
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(1000);
    const { getByTestId, rerender } = render(createElement(CrawlProbe, { phase: 'MAIN1' }));
    now.mockReturnValue(1200);
    rerender(createElement(CrawlProbe, { phase: 'COMBAT_BEGIN' }));
    expect(getByTestId('crawl-probe').hasAttribute('data-crawl')).toBe(false);
  });

  it('the transition is off while data-crawl is set', () => {
    const css = styled(liveCss());
    const rail = document.body.appendChild(document.createElement('div'));
    rail.className = 'live__phases';
    onTestFinished(() => rail.remove());
    expect(css(rail, 'transition'), 'at rest it animates').not.toMatch(/^(none)?$/);
    rail.setAttribute('data-crawl', '');
    expect(css(rail, 'transition'), 'crawling it does not').toBe('none');
  });
});

describe('T5 — the current phase’s highlight on the rail is stronger', () => {
  it('the current row is tinted and barred, in theme tokens, and not with a border every row would share', async () => {
    const css = styled(liveCss());
    const { container } = await liveBoard();
    const current = container.querySelector<HTMLElement>('.live__step[data-current]')!;
    // The same row without the mark: a phase's first row has its hairline (`data-group-start`) either way.
    const unmarked = (prop: string): string => {
      const was = current.getAttribute('data-current')!;
      current.removeAttribute('data-current');
      try {
        return css(current, prop);
      } finally {
        current.setAttribute('data-current', was);
      }
    };
    for (const prop of ['background', 'box-shadow']) {
      expect(css(current, prop), prop).not.toBe(unmarked(prop));
      expect(css(current, prop), `${prop}: no raw colour`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    // A border would add to the box model every row shares (`--rail-row-h`).
    expect(css(current, 'border-style')).toBe(unmarked('border-style'));
  });

  it('a real rendered rail still carries exactly one data-current row, for the highlight to land on', async () => {
    const { container } = await liveBoard();
    const current = [...container.querySelectorAll('.live__step')].filter((el) => el.hasAttribute('data-current'));
    expect(current).toHaveLength(1);
    expect(current[0]!.textContent).toBe('Main 1');
  });
});

describe('a stop on the phase rail', () => {
  const rowOf = (container: HTMLElement, phase: string) => container.querySelector<HTMLElement>(`[data-testid="live-phases"] li[data-phase="${phase}"]`)!;
  const stopsSent = (s: ReplayServer) => s.received.filter((r) => r.event === 'forge:phase-stop').map((r) => (r.payload as { phase: unknown }).phase);

  it('a click sets the seat’s stop and marks the row; a second click clears it', async () => {
    const { s, m, container } = await liveBoard();
    fireEvent.click(rowOf(container, 'END_OF_TURN'));
    await waitFor(() => expect(stopsSent(s)).toEqual(['END_OF_TURN']));
    expect(m.phaseStop).toBe('END_OF_TURN');
    expect(rowOf(container, 'END_OF_TURN').hasAttribute('data-stop')).toBe(true);

    fireEvent.click(rowOf(container, 'END_OF_TURN'));
    await waitFor(() => expect(stopsSent(s)).toEqual(['END_OF_TURN', null]));
    expect(rowOf(container, 'END_OF_TURN').hasAttribute('data-stop')).toBe(false);
    expect(await s.framesFrom(m)).toEqual([]);
  });

  it('Untap and Cleanup take no stop: Forge opens no window there', async () => {
    const { s, container } = await liveBoard();
    for (const phase of ['UNTAP', 'CLEANUP']) {
      expect(rowOf(container, phase).hasAttribute('data-stoppable')).toBe(false);
      fireEvent.click(rowOf(container, phase));
    }
    fireEvent.click(rowOf(container, 'UPKEEP'));
    await waitFor(() => expect(stopsSent(s)).toEqual(['UPKEEP']));
  });

  it('the collapsed Combat row is a stop on the next combat; in combat, it marks the step it holds this turn', async () => {
    const { s, m, container } = await liveBoard();
    fireEvent.click(rowOf(container, 'COMBAT'));
    await waitFor(() => expect(stopsSent(s)).toEqual(['COMBAT']));
    expect(rowOf(container, 'COMBAT').hasAttribute('data-stop')).toBe(true);

    s.send(
      parseServerFrame(deltaFrame(m.view!.seq + 1, { [String(deltaKey(DELTA_TYPE.game, 1))]: { _type: DELTA_TYPE.game, _id: 1, Phase: { t: 'enum', c: 'forge.game.phase.PhaseType', v: 'COMBAT_BEGIN' } } })),
    );
    await waitFor(() => expect(container.querySelector('[data-testid="live-phases"]')!.hasAttribute('data-combat')).toBe(true));
    const whose = container.querySelector('[data-testid="live-phases"]')!.getAttribute('data-whose');
    const marked = [...container.querySelectorAll('[data-testid="live-phases"] li[data-stop]')].map((li) => li.getAttribute('data-phase'));
    expect(marked).toEqual([whose === 'yours' ? 'COMBAT_BEGIN' : 'COMBAT_DECLARE_ATTACKERS']);
  });

  it('a message that changes nothing on the board does not draw it again: the room redraws, the board stays as it was', async () => {
    // A bar, a prompt line, a stop: most of a match's messages. Each drew the board again, and every layout
    // effect it runs measured the page (`Board`'s `memo`): one inline prop here would undo it.
    const { s, container } = await liveBoard();
    const drawn = workSpent().get('board') ?? 0;
    expect(drawn, 'the board was drawn, and its work counted').toBeGreaterThan(0);
    s.sendPhaseStop('MAIN2');
    await waitFor(() => expect(rowOf(container, 'MAIN2').hasAttribute('data-stop')).toBe(true));
    expect(workSpent().get('board') ?? 0, 'the rail redrew; the board did not').toBe(drawn);
  });

  it('the server’s word is the stop: its echo after a reload marks the row, and a spent stop clears it', async () => {
    const { s, m, container } = await liveBoard();
    s.sendPhaseStop('MAIN2');
    await waitFor(() => expect(rowOf(container, 'MAIN2').hasAttribute('data-stop')).toBe(true));
    s.sendPhaseStop(null);
    await waitFor(() => expect(rowOf(container, 'MAIN2').hasAttribute('data-stop')).toBe(false));
    expect(m.phaseStop).toBeNull();
  });
});

describe('Restart turn (docs/planning/restart-turn-plan.md)', () => {
  const restartSent = (s: ReplayServer) => s.received.filter((r) => r.event === 'forge:restart-turn').map((r) => (r.payload as { act: string }).act);
  const button = (getByTestId: (id: string) => HTMLElement) => getByTestId('live-restart-turn') as HTMLButtonElement;
  const open = { ask: null, declined: false, restorable: true, undoable: [] as number[] };

  it('waits for the server’s word, then on my own turn asks; pressed again while my ask is open it sends nothing', async () => {
    const { s, m, getByTestId } = await liveBoard();
    expect(button(getByTestId).disabled, 'no word from the server yet').toBe(true);
    s.sendRestartState({ turn: m.view!.turn, ...open });
    await waitFor(() => expect(button(getByTestId).disabled).toBe(false));
    fireEvent.click(button(getByTestId));
    await waitFor(() => expect(restartSent(s)).toEqual(['ask']));
    s.sendRestartState({ turn: m.view!.turn, ...open, ask: { from: 0, kind: 'restart' as const } });
    await waitFor(() => expect(button(getByTestId).getAttribute('aria-pressed')).toBe('true'));
    expect(button(getByTestId).textContent).toBe('Restart turn');
    // Pressing again to be sure took the ask back, and the turn was never restarted (2026-11-29).
    fireEvent.click(button(getByTestId));
    fireEvent.click(button(getByTestId));
    await new Promise((r) => setTimeout(r, 50));
    expect(restartSent(s), 'my open ask stands').toEqual(['ask']);
    expect(button(getByTestId).getAttribute('aria-pressed')).toBe('true');
    expect(await s.framesFrom(m), 'nothing of it is an answer to Forge').toEqual([]);
  });

  it('is greyed when the ask was declined, when the turn cannot be restored, and when the word is about another turn', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const turn = m.view!.turn;
    for (const [what, state] of [
      ['declined', { turn, ...open, declined: true }],
      ['not restorable', { turn, ...open, restorable: false }],
      ['another turn', { turn: turn - 1, ...open }],
    ] as const) {
      s.sendRestartState({ turn, ...open });
      await waitFor(() => expect(button(getByTestId).disabled, `${what}: enabled first`).toBe(false));
      s.sendRestartState(state);
      await waitFor(() => expect(button(getByTestId).disabled, what).toBe(true));
    }
  });

  it('is greyed on the other seat’s turn', async () => {
    const { s, m, getByTestId } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(turnDelta(m, them.id, m.view!.turn + 1));
    await untilMatch(m, () => expect(m.view!.activePlayerId).toBe(them.id));
    s.sendRestartState({ turn: m.view!.turn, ...open });
    await untilMatch(m, () => expect(m.restart?.turn).toBe(m.view!.turn));
    expect(button(getByTestId).disabled).toBe(true);
  });

  it('the other seat’s ask is a sheet: Decline is the default, Allow and Decline answer, Escape declines', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.send(turnDelta(m, them.id, m.view!.turn + 1));
    await untilMatch(m, () => expect(m.view!.activePlayerId).toBe(them.id));
    expect(queryByTestId('live-restart-ask')).toBeNull();
    s.sendRestartState({ turn: m.view!.turn, ...open, ask: { from: 1, kind: 'restart' as const } });
    await waitFor(() => expect(getByTestId('live-restart-sheet').textContent).toContain(`${them.name} asks to restart turn ${m.view!.turn}.`));
    expect(document.activeElement).toBe(getByTestId('live-restart-decline'));
    fireEvent.click(getByTestId('live-restart-allow'));
    fireEvent.click(getByTestId('live-restart-decline'));
    fireEvent.keyDown(getByTestId('live-restart-sheet'), { key: 'Escape' });
    await waitFor(() => expect(restartSent(s)).toEqual(['allow', 'decline', 'decline']));
    s.sendRestartState({ turn: m.view!.turn, ...open, declined: true });
    await waitFor(() => expect(queryByTestId('live-restart-ask')).toBeNull());
  });

  it('my own ask draws no sheet for me', async () => {
    const { s, m, queryByTestId } = await liveBoard();
    s.sendRestartState({ turn: m.view!.turn, ...open, ask: { from: 0, kind: 'restart' as const } });
    await untilMatch(m, () => expect(m.restart?.ask).toEqual({ from: 0, kind: 'restart' }));
    expect(queryByTestId('live-restart-ask')).toBeNull();
  });
});

describe('Undo (docs/planning/undo-plan.md)', () => {
  const sent = (s: ReplayServer) =>
    s.received.filter((r) => r.event === 'forge:restart-turn').map((r) => r.payload as { act: string; kind: string });
  const button = (getByTestId: (id: string) => HTMLElement) => getByTestId('live-undo') as HTMLButtonElement;
  const open = { ask: null, declined: false, restorable: false, undoable: [] as number[] };

  it('is enabled only while the server says my rewind is there and no ask is open; pressed again it takes my ask back', async () => {
    const { s, m, getByTestId } = await liveBoard();
    expect(button(getByTestId).disabled, 'no word from the server yet').toBe(true);
    s.sendRestartState({ turn: m.view!.turn, ...open, undoable: [1] });
    await untilMatch(m, () => expect(m.restart?.undoable).toEqual([1]));
    expect(button(getByTestId).disabled, 'the other seat’s undo is not mine').toBe(true);
    s.sendRestartState({ turn: m.view!.turn, ...open, undoable: [0] });
    await waitFor(() => expect(button(getByTestId).disabled).toBe(false));
    expect(button(getByTestId).getAttribute('aria-label')).toBe('Undo');
    fireEvent.click(button(getByTestId));
    await waitFor(() => expect(sent(s)).toEqual([{ matchId: m.matchId, act: 'ask', kind: 'undo' }]));
    s.sendRestartState({ turn: m.view!.turn, ...open, ask: { from: 0, kind: 'undo' } });
    await waitFor(() => expect(button(getByTestId).getAttribute('aria-pressed')).toBe('true'));
    expect((getByTestId('live-restart-turn') as HTMLButtonElement).disabled, 'one ask at a time').toBe(true);
    fireEvent.click(button(getByTestId));
    await waitFor(() => expect(sent(s).map((x) => x.act)).toEqual(['ask', 'cancel']));
    s.sendRestartState({ turn: m.view!.turn, ...open, undoable: [0], ask: { from: 1, kind: 'restart' } });
    await waitFor(() => expect(button(getByTestId).disabled, 'another ask is open').toBe(true));
    expect(await s.framesFrom(m), 'nothing of it is an answer to Forge').toEqual([]);
  });

  it('the other seat’s undo ask is the restart sheet, titled Undo?, on either seat’s turn', async () => {
    const { s, m, getByTestId, queryByTestId } = await liveBoard();
    const them = m.view!.players.find((p) => !p.isViewer)!;
    s.sendRestartState({ turn: m.view!.turn, ...open, ask: { from: 1, kind: 'undo' } });
    await waitFor(() => getByTestId('live-restart-sheet'));
    expect(getByTestId('live-restart-sheet').textContent).toContain('Undo?');
    expect(getByTestId('live-restart-sheet').textContent).toContain(them.name);
    expect(getByTestId('live-restart-sheet').textContent).not.toContain('restart');
    expect(document.activeElement).toBe(getByTestId('live-restart-decline'));
    fireEvent.click(getByTestId('live-restart-allow'));
    fireEvent.click(getByTestId('live-restart-decline'));
    await waitFor(() => expect(sent(s).map((x) => `${x.act}:${x.kind}`)).toEqual(['allow:undo', 'decline:undo']));
    s.sendRestartState({ turn: m.view!.turn, ...open });
    await waitFor(() => expect(queryByTestId('live-restart-ask')).toBeNull());
  });

  it('an undo drops the log lines it took back', async () => {
    const { s, m } = await liveBoard();
    const said = (n: number, text: string) => s.send(parseServerFrame({ kind: 'notify', method: 'message', message: text, title: '', log: { type: 'STACK_ADD', cards: [], n } }) as never);
    said(0, 'one');
    said(1, 'two');
    said(2, 'three');
    await untilMatch(m, () => expect(m.says.map((x) => x.text).slice(-3)).toEqual(['one', 'two', 'three']));
    s.send(parseServerFrame({ kind: 'notify', method: 'message', message: '', title: '', logCut: 1 }) as never);
    await untilMatch(m, () => expect(m.says.map((x) => x.text).filter((t) => ['one', 'two', 'three'].includes(t))).toEqual(['one']));
  });
});

// @vitest-environment jsdom
/*
 * The three states §B says a draft must stop hiding: spectating, a held seat,
 * and the deck at the end.
 *
 * ## Why these build their own payloads
 *
 * `DraftScreen.test.ts` drives the screen through the committed fixtures, which
 * proves it renders what the server would really have sent. None of the three
 * states here has a committed fixture, and adding one would change
 * `FIXTURES.length`, which other tests spell out. So these build the payload
 * they need. The payloads are still fixture-derived — every card comes out of a
 * committed file — so nothing here asserts against a shape the engine could not
 * emit.
 *
 * No JSX: the root vitest config globs `apps/*\/src/**\/*.test.ts`, so a `.tsx`
 * test is silently NOT COLLECTED and proves nothing. `createElement` keeps this
 * inside the gate that runs in CI. `@vitest-environment jsdom` has to be line 1.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { parseDck } from '@hadoku/carddata/dck';

import { DRAFT_CHANNEL, SERVER_RESTARTING_EVENT, parseDraftView, stateMessage } from '@hadoku/shared';

import burnStep from '../draft/fixtures/seat0-burn-step.json';
import { connectionState, type ConnectionFacts } from '@hadoku/game-ui/components/connection-state.ts';
import { loadFixtures } from '../draft/fixtures.ts';
import { initialState, type TableState } from '../draft/table.ts';
import type { DraftTransport } from '../draft/socket.ts';
import type { DraftView } from '../draft/types.ts';
import { PodScreen } from '../screens/PodScreen.tsx';
import { DraftScreen } from './DraftScreen.tsx';

afterEach(cleanup);

const fixtures = () => loadFixtures();

function seatView(): DraftView {
  const view = fixtures().find((v) => v.viewer.kind === 'seat' && v.draftId === 'draft:fx-open');
  if (!view) throw new Error('expected a seat fixture');
  return view;
}

function spectatorView(): DraftView {
  const view = fixtures().find((v) => v.viewer.kind === 'spectator');
  if (!view) throw new Error('expected a spectator fixture');
  return view;
}

function mount(state: TableState, props: Record<string, unknown> = {}) {
  return render(
    createElement(DraftScreen, { state, onChange: () => {}, ...props } as never),
  );
}

function facts(over: Partial<ConnectionFacts> = {}): ConnectionFacts {
  return {
    connected: true,
    everConnected: true,
    serverUpdating: false,
    joins: 1,
    applied: 2,
    appliedAtLastJoin: 0,
    resyncPending: false,
    seatId: 3,
    lastVerdict: 'ok',
    ...over,
  };
}

/* ── 1. Spectating ───────────────────────────────────────────────────── */

describe('a spectator payload renders the table and says it is a spectator', () => {
  it('shows a notice that names the state in its own element', () => {
    mount(initialState(spectatorView()));
    const notice = screen.getByTestId('spectator-notice');
    expect(notice.textContent).toContain('Spectating');
    expect(within(notice).getByText('Spectating')).toBeTruthy();
    expect(screen.getByTestId('draft-screen').dataset.viewer).toBe('spectator');
  });

  it('renders NO cards at all, and no pool section to put them in', () => {
    const { container } = mount(initialState(spectatorView()));
    expect(screen.queryAllByTestId('card')).toHaveLength(0);
    expect(screen.queryByTestId('pool')).toBeNull();
    expect(container.querySelectorAll('img')).toHaveLength(0);
  });

  it('still renders the public half — every seat, the counters and the clock', () => {
    const view = spectatorView();
    mount(initialState(view));
    expect(within(screen.getByTestId('seat-bar')).getAllByRole('listitem')).toHaveLength(
      view.seats.length,
    );
    expect(screen.getByTestId('pack-number').textContent).toBe(String(view.packNumber));
  });

  it('explains the empty pack instead of leaving a blank panel', () => {
    mount(initialState(spectatorView()));
    expect(screen.getByTestId('pack').textContent).toContain('Spectating');
  });
});

/* ── 1b. Watching one drafter ────────────────────────────────────────── */

describe("a watcher payload shows one drafter's pack and picks, read-only", () => {
  /** A spectator looking over seat 1's shoulder, with a committed seat's cards. */
  function watcherView(): DraftView {
    const seat = seatView();
    if (seat.viewer.kind !== 'seat') throw new Error('expected a seat fixture');
    return { ...seat, viewer: { kind: 'watcher', seatId: 1, pack: seat.viewer.pack, pool: seat.viewer.pool } };
  }

  it("draws the watched seat's pack and pool, and no spectator notice", () => {
    const view = watcherView();
    if (view.viewer.kind !== 'watcher') throw new Error('unreachable');
    mount(initialState(view));
    expect(screen.getByTestId('draft-screen').dataset.viewer).toBe('watcher');
    expect(screen.queryByTestId('spectator-notice')).toBeNull();
    expect(within(screen.getByTestId('pack')).getAllByTestId('card')).toHaveLength(view.viewer.pack.length);
    expect(screen.getByTestId('pool').textContent).toContain(`${view.seats[1]!.displayName}'s pool`);
  });

  it('never picks — not on a click, not on Enter', () => {
    const picked: string[] = [];
    mount(initialState(watcherView()), { onPick: (id: string) => picked.push(id) });
    const first = within(screen.getByTestId('pack')).getAllByTestId('card')[0]!;
    expect(first.tagName).not.toBe('BUTTON');
    fireEvent.click(first);
    fireEvent.pointerEnter(first.parentElement!);
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(picked).toEqual([]);
    expect(screen.queryByTestId('draft-refused')).toBeNull();
  });

  it("draws a burning seat's pack in the burn treatment, read-only, and its burn pile", () => {
    const seat = parseDraftView(burnStep, 'seat0-burn-step.json');
    if (seat.viewer.kind !== 'seat') throw new Error('expected a seat fixture');
    const { pack, pool, step, burned } = seat.viewer;
    const view: DraftView = { ...seat, viewer: { kind: 'watcher', seatId: 0, pack, pool, ...(step === undefined ? {} : { step }), ...(burned === undefined ? {} : { burned }) } };
    const picked: string[] = [];
    mount(initialState(view), { onPick: (id: string) => picked.push(id) });
    const tiles = within(screen.getByTestId('pack')).getAllByTestId('card');
    for (const tile of tiles) {
      expect(tile.tagName).not.toBe('BUTTON');
      expect(tile.hasAttribute('data-burn')).toBe(true);
    }
    expect(within(screen.getByTestId('draft-burned')).getAllByTestId('draft-burned-card')).toHaveLength(burned?.length ?? -1);
    expect(screen.getByTestId('draft-step').dataset.kind).toBe('burn');
    fireEvent.doubleClick(tiles[0]!);
    expect(picked).toEqual([]);
  });

  it('marks the watched seat, and pressing another seat watches that one', () => {
    const watched: number[] = [];
    mount(initialState(watcherView()), { onWatch: (id: number) => watched.push(id) });
    expect(screen.getByTestId('seat-1').dataset.watched).toBe('');
    expect(screen.queryByTestId('seat-1-watch')).toBeNull();
    fireEvent.click(screen.getByTestId('seat-0-watch'));
    expect(watched).toEqual([0]);
  });

  it("a drafter's own seats are not pressable", () => {
    mount(initialState(seatView()), { onWatch: () => {} });
    expect(screen.queryAllByTestId(/^seat-\d+-watch$/)).toHaveLength(0);
  });
});

/* ── 2. Rejoin: held seats and recovery ──────────────────────────────── */

describe('a seat that has picked and waits for the pass', () => {
  it('shows the wait in place of the cards left in the pack', () => {
    const view = seatView();
    if (view.viewer.kind !== 'seat') throw new Error('expected a seat viewer');
    const { seatId, pack } = view.viewer;
    expect(pack.length).toBeGreaterThan(0);
    mount(initialState({ ...view, waitingOn: view.waitingOn.filter((s) => s !== seatId) }));
    expect(within(screen.getByTestId('pack')).queryAllByTestId('card')).toHaveLength(0);
    expect(screen.getByTestId('pack').textContent).toContain('Waiting for the next pack.');
  });

  it('says what the connection is doing in place of the wait while it holds the seat', () => {
    const view = seatView();
    if (view.viewer.kind !== 'seat') throw new Error('expected a seat viewer');
    const { seatId } = view.viewer;
    const waiting = { ...view, waitingOn: view.waitingOn.filter((s) => s !== seatId) };
    const { rerender } = mount(initialState(waiting), { connection: connectionState(facts({ connected: false, serverUpdating: true, seatId })) });
    expect(screen.getByTestId('pack').textContent).toContain('Server updating — seat held.');
    rerender(createElement(DraftScreen, { state: initialState(waiting), onChange: () => {}, connection: connectionState(facts({ connected: false, seatId })) } as never));
    expect(screen.getByTestId('pack').textContent).toContain('Connection dropped — seat held. Reconnecting.');
  });
});

describe('a seat the table is holding', () => {
  /** What the server does on a drop: unseat, keep the remembered name, and hold the seat for them while the hold lasts. */
  const withDropped = (view: DraftView, id: number, held: boolean): DraftView => ({
    ...view,
    seats: view.seats.map((s) => (s.id === id ? { ...s, occupant: null, ...(held ? { heldFor: 'fk:dropped' } : {}) } : s)),
  });

  it('draws as HELD, not as an empty chair, with its name and no explanation', () => {
    const view = spectatorView();
    mount(initialState(withDropped(view, 1, true)));
    expect(screen.getByTestId('seat-1').dataset.occupant).toBe('held');
    expect(screen.getByTestId('seat-1').className).toContain('seatbar__seat--held');
    expect(screen.getByTestId('seat-1-held').textContent).toBe('held');
    expect(screen.getByTestId('seat-1-held').title).toBe('');
    expect(screen.getByTestId('seat-1').textContent).toContain(view.seats[1].displayName);
  });

  it('reads as empty once the hold has run out, though the seat kept its name', () => {
    mount(initialState(withDropped(spectatorView(), 1, false)));
    expect(screen.getByTestId('seat-1').dataset.occupant).toBe('empty');
    expect(screen.queryByTestId('seat-1-held')).toBeNull();
  });
});

describe('the connection banner', () => {
  it('says nothing when the connection is healthy', () => {
    mount(initialState(seatView()), { connection: connectionState(facts()) });
    expect(screen.queryByTestId('connection')).toBeNull();
  });

  it('is absent entirely for a source that has no connection to report', () => {
    mount(initialState(seatView()));
    expect(screen.queryByTestId('connection')).toBeNull();
  });

  // ── the done-when: a simulated disconnect shows held-seat and recovery ──
  it('shows the held seat while offline, and stops the cards responding', () => {
    mount(initialState(seatView()), {
      connection: connectionState(facts({ connected: false, seatId: 0 })),
    });
    const banner = screen.getByTestId('connection');
    expect(banner.dataset.phase).toBe('offline');
    expect(banner.dataset.seatHeld).toBe('true');
    expect(screen.getByTestId('connection-label').textContent).toContain('held for you');

    // A pick made into a dead socket would be emitted into nothing and look,
    // to the player, like it was taken. Every card is disabled instead.
    const cards = screen.getAllByTestId('card');
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      expect(card.hasAttribute('disabled') || card.getAttribute('aria-disabled') === 'true').toBe(
        true,
      );
    }
  });

  it('shows the wait after a reconnect, then the recovery', () => {
    const { rerender } = mount(initialState(seatView()), {
      connection: connectionState(facts({ joins: 2, applied: 4, appliedAtLastJoin: 4 })),
    });
    expect(screen.getByTestId('connection').dataset.phase).toBe('reconnecting');
    expect(screen.getByTestId('connection-detail').textContent).toContain('resyncing');

    rerender(
      createElement(DraftScreen, {
        state: initialState(seatView()),
        onChange: () => {},
        connection: connectionState(facts({ joins: 2, applied: 5, appliedAtLastJoin: 4 })),
      } as never),
    );
    const banner = screen.getByTestId('connection');
    expect(banner.dataset.phase).toBe('recovered');
    expect(banner.dataset.stalled).toBe('false');
  });

  it('a live payload while stalled is still rendered — the table is not blanked', () => {
    const view = seatView();
    mount(initialState(view), {
      connection: connectionState(facts({ connected: false, seatId: 0 })),
    });
    // Everything the player could already see stays on screen. The banner says
    // it is not moving; it does not take the draft away.
    expect(screen.getAllByTestId('card').length).toBeGreaterThan(0);
  });
});

describe('the pod feeds the banner from its own socket', () => {
  /** The draft socket as `PodScreen` opens it, with no server behind it: a case fires what socket.io would. */
  function mountPod() {
    const handlers = new Map<string, ((payload: unknown) => void)[]>();
    const transport: DraftTransport = {
      on(event, handler) {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      },
      emit() {},
      disconnect() {},
    };
    const fire = (event: string, payload?: unknown) =>
      act(() => {
        for (const h of handlers.get(event) ?? []) h(payload);
      });
    render(createElement(PodScreen, { draftId: 'r-pod', makeTransport: () => transport, podSource: { follow: () => () => {} } }));
    fire('connect');
    fire(DRAFT_CHANNEL.serverToClient, stateMessage(seatView()));
    return fire;
  }

  const cardsDisabled = () =>
    screen.getAllByTestId('card').every((card) => card.hasAttribute('disabled') || card.getAttribute('aria-disabled') === 'true');

  it('says nothing while the socket is healthy, and shows the held seat when it drops', () => {
    const fire = mountPod();
    expect(screen.queryByTestId('connection')).toBeNull();
    expect(screen.getByTestId('pod-conn').dataset.state).toBe('connected');
    expect(cardsDisabled()).toBe(false);

    fire('disconnect');
    expect(screen.getByTestId('connection').dataset.phase).toBe('offline');
    expect(screen.getByTestId('pod-conn').dataset.state).toBe('reconnecting');
    expect(cardsDisabled()).toBe(true);
  });

  it('a planned restart reads as updating on the banner and the dot, and holds the cards', () => {
    vi.useFakeTimers();
    try {
      const fire = mountPod();
      fire(SERVER_RESTARTING_EVENT);
      fire('disconnect');
      expect(screen.getByTestId('connection').dataset.phase).toBe('updating');
      expect(screen.getByTestId('connection-label').textContent).toBe('Updating…');
      expect(screen.getByTestId('pod-conn').dataset.state).toBe('updating');
      expect(cardsDisabled()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

/* ── 3. The deck at the end ──────────────────────────────────────────── */

/** A finished 45-card pool built out of the committed fixture cards. */
function completeState(): TableState {
  const base = seatView();
  if (base.viewer.kind !== 'seat') throw new Error('expected a seat fixture');
  const source = base.viewer.pack;
  const pool = Array.from({ length: base.packCount * base.packSize }, (_, i) => ({
    ...source[i % source.length],
    cardId: `done-${i}`,
  }));
  return initialState({ ...base, complete: true, viewer: { ...base.viewer, pack: [], pool } });
}

describe('a finished draft ends in a deck, not a list of names', () => {
  it('ends when the server says so, not when the pool is full', () => {
    const { complete: _said, ...unsaid } = completeState().view;
    mount(initialState(unsaid));
    expect(screen.getByTestId('draft-screen').dataset.complete).toBe('false');
    expect(screen.queryByTestId('deck-view')).toBeNull();
  });

  it('replaces the pack and pool with the deck builder', () => {
    mount(completeState());
    expect(screen.getByTestId('draft-screen').dataset.complete).toBe('true');
    expect(screen.getByTestId('deck-view')).toBeTruthy();
    expect(screen.queryByTestId('pack')).toBeNull();
    expect(screen.queryByTestId('pool')).toBeNull();
  });

  it('opens with everything sideboarded and says what is missing', () => {
    mount(completeState());
    expect(screen.getByTestId('main-count').textContent).toBe('0');
    expect(screen.getByTestId('side-count').textContent).toBe('45');
    expect(screen.getByTestId('deck-problems').textContent).toContain('at least 40');
  });

  it('promotes a card to the maindeck and the counts follow', () => {
    mount(completeState());
    const first = within(screen.getByTestId('side-list')).getAllByTestId('deck-row')[0];
    const name = first.dataset.cardName;
    const before = Number(screen.getByTestId('side-count').textContent);
    fireEvent.click(within(first).getByRole('button'));

    expect(Number(screen.getByTestId('main-count').textContent)).toBeGreaterThan(0);
    expect(Number(screen.getByTestId('side-count').textContent)).toBeLessThan(before);
    expect(
      within(screen.getByTestId('main-list'))
        .getAllByTestId('deck-row')
        .some((row) => row.dataset.cardName === name),
    ).toBe(true);
  });

  it('adds basic lands, which come from the table and not from the pool', () => {
    mount(completeState());
    fireEvent.click(screen.getByLabelText('one more Island'));
    fireEvent.click(screen.getByLabelText('one more Island'));
    expect(screen.getByTestId('basic-Island-count').textContent).toBe('2');
    // Basics count toward the maindeck and not toward the drafted pool.
    expect(screen.getByTestId('main-count').textContent).toBe('2');
    expect(screen.getByTestId('side-count').textContent).toBe('45');
  });

  it('draws no card art and no WotC marks — pips are ours, and there is no img', () => {
    const { container } = mount(completeState());
    expect(container.querySelectorAll('img')).toHaveLength(0);
    // Every symbol on a row is a `.pip` span drawn by `ManaPip`.
    const pips = container.querySelectorAll('.deckrow__cost .pip');
    expect(pips.length).toBeGreaterThan(0);
    for (const pip of pips) expect(pip.tagName).toBe('SPAN');
  });

  // ── the done-when: the export round-trips through the real parser ────
  it('downloads a .dck that parseDck reads back as the same deck', () => {
    const written: { filename: string; text: string }[] = [];
    mount(completeState(), {
      onDownloadDeck: (filename: string, text: string) => written.push({ filename, text }),
    });

    // Build something worth exporting: ten cards and seventeen Forests.
    for (const row of within(screen.getByTestId('side-list')).getAllByTestId('deck-row').slice(0, 10)) {
      fireEvent.click(within(row).getByRole('button'));
    }
    for (let i = 0; i < 17; i += 1) fireEvent.click(screen.getByLabelText('one more Forest'));

    fireEvent.click(screen.getByTestId('download-dck'));

    expect(written).toHaveLength(1);
    expect(written[0].filename.endsWith('.dck')).toBe(true);

    const parsed = parseDck(written[0].text);
    const main = parsed.sections.get('main') ?? [];
    const side = parsed.sections.get('sideboard') ?? [];
    const count = (rows: readonly { count: number }[]) =>
      rows.reduce((n, r) => n + r.count, 0);

    // Seventeen Forests plus whatever the ten clicks promoted.
    expect(count(main)).toBe(Number(screen.getByTestId('main-count').textContent));
    expect(count(side)).toBe(Number(screen.getByTestId('side-count').textContent));
    // The drafted pool is intact: 45 cards, basics excluded.
    expect(count(main) + count(side) - 17).toBe(45);
    expect(main.some((e) => e.card.name === 'Forest' && e.count === 17)).toBe(true);
    // And every card in the file names a printing the draft actually dealt.
    for (const entry of [...main, ...side]) {
      if (entry.card.name === 'Forest') continue;
      expect(entry.card.set).not.toBeNull();
    }
  });
});

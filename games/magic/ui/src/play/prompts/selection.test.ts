// @vitest-environment jsdom
/*
 * Wave 42 §P — `classifySelection` and `SelectionPrompt`, synthetic:
 * `SelectionLike`/the lookup are built by hand here (there is no committed
 * fixture for `setSelectables`, unlike the fourteen `ask` methods), but the
 * ids are the real match's own (`fixtureLookup`, `fixtures.ts`), so a card's
 * name and art resolve exactly as a live tile's would. The real-Forge proof
 * — that Relentless Dead's graveyard target really reaches the wire this
 * shape, and that picking or declining it really completes the trigger — is
 * `offboard.jvm.test.ts`; this file is `classifySelection`'s own unit cover
 * and the component's rendering contract.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';

import { classifySelection, SelectionPrompt, type SelectionLike } from './SelectionPrompt.tsx';
import { fixtureLookup } from './fixtures.ts';
import { EMPTY_LOOKUP } from './lookup.ts';

afterEach(cleanup);

// Real ids from the committed match fixture (`fixtures.ts`'s own header):
// 99 Alice's Vulshok War Boar, 21 Bob's Fire Urchin, 67 Goblin Replica — all
// three are on A battlefield in that match, so "on the board" below is
// simulated by which of them this test puts in `boardCardIds`, not by what
// the fixture itself says.
const GRAVEYARD_CARD = 99;
const BOARD_CARD = 21;

describe('classifySelection', () => {
  it('is none when nothing is open', () => {
    expect(classifySelection(null, new Set())).toBe('none');
  });

  it('is none when the selection names no cards and no players', () => {
    expect(classifySelection({ cards: [], min: 0, max: 1 }, new Set([BOARD_CARD]))).toBe('none');
    expect(classifySelection({ cards: [], min: 0, max: 1, players: null }, new Set([BOARD_CARD]))).toBe('none');
  });

  it('is on-board when the selection names no cards but offers players — True-Name Nemesis’s “choose a player”', () => {
    const sel: SelectionLike = { cards: [], min: 1, max: 1, players: new Set([0, 1]) };
    expect(classifySelection(sel, new Set([BOARD_CARD]))).toBe('on-board');
  });

  it('is off-board when any named card is not on the board — W18’s soft-lock shape', () => {
    const sel: SelectionLike = { cards: [GRAVEYARD_CARD], min: 1, max: 1 };
    expect(classifySelection(sel, new Set([BOARD_CARD]))).toBe('off-board');
  });

  it('is off-board even when the selection mixes an on-board card with an off-board one', () => {
    const sel: SelectionLike = { cards: [BOARD_CARD, GRAVEYARD_CARD], min: 1, max: 1 };
    expect(classifySelection(sel, new Set([BOARD_CARD]))).toBe('off-board');
  });

  it('is on-board when every named card is already drawable on the board', () => {
    const sel: SelectionLike = { cards: [BOARD_CARD], min: 1, max: 1 };
    expect(classifySelection(sel, new Set([BOARD_CARD]))).toBe('on-board');
  });

  it('is on-board even for a lone card at min 0 — no special-cased "confirm" shape (removed: no real card sends it, see SelectionPrompt.tsx)', () => {
    const sel: SelectionLike = { cards: [BOARD_CARD], min: 0, max: 1 };
    expect(classifySelection(sel, new Set([BOARD_CARD]))).toBe('on-board');
  });
});

describe('SelectionPrompt', () => {
  it('draws Forge’s own message verbatim, one tile per named card, and nothing invented', () => {
    const { getByRole, getAllByTestId } = render(
      createElement(SelectionPrompt, {
        message: 'Select target Zombie creature card',
        cards: [GRAVEYARD_CARD],
        lookup: fixtureLookup(),
        picked: new Set<number>(),
        onPick: () => {},
      }),
    );
    expect(getByRole('dialog').getAttribute('aria-label')).toBe('Select target Zombie creature card');
    expect(getAllByTestId('prompt-choice')).toHaveLength(1);
  });

  it('the question is the title, the ability’s text a line of its own under it, and the source card beside them', () => {
    const { container, getByTestId } = render(
      createElement(SelectionPrompt, {
        message: 'Select target artifact, enchantment or land',
        context: 'When you cast this spell, exile target artifact, enchantment, or land. […]',
        source: BOARD_CARD,
        cards: [BOARD_CARD],
        lookup: fixtureLookup(),
        picked: new Set<number>(),
        onPick: () => {},
      }),
    );
    expect(container.querySelector('.prompt__title')?.textContent).toBe('Select target artifact, enchantment or land');
    expect(getByTestId('prompt-source-text').textContent).toBe('When you cast this spell, exile target artifact, enchantment, or land. […]');
    expect(getByTestId('prompt-source').getAttribute('data-card-id')).toBe(String(BOARD_CARD));
  });

  it('a question that stands alone draws nothing under it — Bone Shards’ sacrifice is the sacrifice', () => {
    const { container, queryByTestId } = render(
      createElement(SelectionPrompt, {
        message: 'Select creature to sacrifice (1 left)',
        cards: [BOARD_CARD],
        lookup: fixtureLookup(),
        picked: new Set<number>(),
        onPick: () => {},
      }),
    );
    expect(container.querySelector('.prompt__title')?.textContent).toBe('Select creature to sacrifice (1 left)');
    expect(queryByTestId('prompt-source-text')).toBeNull();
    expect(container.textContent).not.toMatch(/Destroy/);
  });

  it('a card the lookup knows nothing about still draws, named by its id, never invented text', () => {
    const { getAllByText } = render(
      createElement(SelectionPrompt, {
        message: 'Select a card',
        cards: [12345],
        lookup: EMPTY_LOOKUP,
        picked: new Set<number>(),
        onPick: () => {},
      }),
    );
    expect(getAllByText('card #12345')).toHaveLength(1);
  });

  it('a players-only selection lists each player by name, and a pick sends that player — True-Name Nemesis’s “choose a player”', () => {
    const picked: number[] = [];
    const lookup = { ...EMPTY_LOOKUP, player: (id: number) => ({ name: id === 0 ? 'Alice' : 'Bob', life: 20 }) };
    const { container, getAllByTestId } = render(
      createElement(SelectionPrompt, {
        message: 'Choose a player',
        cards: [],
        players: [0, 1],
        onPickPlayer: (id) => picked.push(id),
        lookup,
        picked: new Set<number>(),
        onPick: () => {},
      }),
    );
    expect(container.querySelector('[data-testid="prompt-cards"]')).toBeNull();
    const rows = getAllByTestId('prompt-choice');
    expect(rows.map((r) => r.closest('label')?.textContent)).toEqual(['Aliceplayer', 'Bobplayer']);
    fireEvent.click(rows[1]!);
    expect(picked).toEqual([1]);
  });

  it('clicking a tile calls onPick with its id — a selection click answers immediately, it does not stage', () => {
    const picks: number[] = [];
    const { getAllByTestId } = render(
      createElement(SelectionPrompt, {
        message: 'Select target Zombie creature card',
        cards: [GRAVEYARD_CARD],
        lookup: fixtureLookup(),
        picked: new Set<number>(),
        onPick: (id) => picks.push(id),
      }),
    );
    fireEvent.click(getAllByTestId('prompt-choice')[0]!);
    expect(picks).toEqual([GRAVEYARD_CARD]);
  });

  it('a choice spanning both sides of the table: each tile carries its seat’s face, theirs first as the board draws them — thyeggman’s Frantic Search', () => {
    const MINE = [GRAVEYARD_CARD, 67];
    const seats = { me: { id: 0, isViewer: true }, them: { id: 1, isViewer: false } };
    const { container } = render(
      createElement(SelectionPrompt, {
        message: 'Select cards to untap',
        cards: [MINE[0]!, BOARD_CARD, MINE[1]!],
        seatOf: (id) => (MINE.includes(id) ? seats.me : seats.them),
        lookup: fixtureLookup(),
        picked: new Set<number>(),
        onPick: () => undefined,
      }),
    );
    const tiles = [...container.querySelectorAll('[data-testid="prompt-cards"] > li[data-card-id]')].map((li) => [
      Number(li.getAttribute('data-card-id')),
      Number(li.querySelector('[data-seat-mark]')?.getAttribute('data-player-id')),
    ]);
    expect(tiles).toEqual([
      [BOARD_CARD, 1],
      [MINE[0], 0],
      [MINE[1], 0],
    ]);
    expect(container.textContent, 'the face is the whole of it: no words').not.toMatch(/yours|theirs|opponent/i);
  });

  it('a choice among the viewer’s own cards alone carries no seat marks and keeps Forge’s order', () => {
    const { container } = render(
      createElement(SelectionPrompt, {
        message: 'Discard two cards',
        cards: [67, GRAVEYARD_CARD],
        seatOf: () => ({ id: 0, isViewer: true }),
        lookup: fixtureLookup(),
        picked: new Set<number>(),
        onPick: () => undefined,
      }),
    );
    expect(container.querySelectorAll('[data-seat-mark]')).toHaveLength(0);
    expect([...container.querySelectorAll('[data-testid="prompt-cards"] > li[data-card-id]')].map((li) => Number(li.getAttribute('data-card-id')))).toEqual([67, GRAVEYARD_CARD]);
  });

  it('a picked card reads checked, from `picked` alone — a redraw never loses what Forge already has', () => {
    const { getAllByTestId } = render(
      createElement(SelectionPrompt, {
        message: 'Select target Zombie creature card',
        cards: [GRAVEYARD_CARD],
        lookup: fixtureLookup(),
        picked: new Set([GRAVEYARD_CARD]),
        onPick: () => {},
      }),
    );
    expect((getAllByTestId('prompt-choice')[0] as HTMLInputElement).checked).toBe(true);
  });

  it('draws Cancel and Done only when the caller supplied them — Forge’s own bar, never invented buttons', () => {
    const { queryByTestId, rerender } = render(
      createElement(SelectionPrompt, {
        message: 'Select target Zombie creature card',
        cards: [GRAVEYARD_CARD],
        lookup: fixtureLookup(),
        picked: new Set<number>(),
        onPick: () => {},
      }),
    );
    expect(queryByTestId('selection-cancel')).toBeNull();
    expect(queryByTestId('selection-done')).toBeNull();

    let cancelled = false;
    let done = false;
    rerender(
      createElement(SelectionPrompt, {
        message: 'Select target Zombie creature card',
        cards: [GRAVEYARD_CARD],
        lookup: fixtureLookup(),
        picked: new Set<number>(),
        onPick: () => {},
        cancel: { label: 'Cancel', enabled: true, onClick: () => (cancelled = true) },
        done: { label: 'Done', enabled: false, onClick: () => (done = true) },
      }),
    );
    const cancelBtn = queryByTestId('selection-cancel') as HTMLButtonElement;
    const doneBtn = queryByTestId('selection-done') as HTMLButtonElement;
    expect(cancelBtn).not.toBeNull();
    expect(doneBtn).not.toBeNull();
    expect(doneBtn.disabled).toBe(true);
    fireEvent.click(cancelBtn);
    expect(cancelled).toBe(true);
    expect(done).toBe(false);
  });
});

describe('SelectionPrompt — a double click picks and presses Done', () => {
  /** Forge's side: each pick toggles its set; Done is enabled once `min` cards are picked. */
  function forgeSelection(min: number, start: number[] = []) {
    const picks = new Set<number>(start);
    const sent: string[] = [];
    const props = () => ({
      message: 'Select two cards',
      cards: [GRAVEYARD_CARD, BOARD_CARD, 67],
      lookup: fixtureLookup(),
      picked: new Set(picks),
      onPick: (id: number) => {
        sent.push(`pick ${id}`);
        if (picks.has(id)) picks.delete(id);
        else picks.add(id);
      },
      done: picks.size >= min ? { label: 'OK', enabled: true, onClick: () => sent.push('done') } : undefined,
    });
    const utils = render(createElement(SelectionPrompt, props()));
    /** Forge's answer reaching the page. */
    const update = () => utils.rerender(createElement(SelectionPrompt, props()));
    const doubleClick = (i: number) => {
      const label = utils.getAllByTestId('prompt-choice')[i]!.closest('label')!;
      fireEvent.click(label, { detail: 1 });
      fireEvent.click(label, { detail: 2 });
      fireEvent.dblClick(label, { detail: 2 });
    };
    return { sent, update, doubleClick, utils };
  }

  it('the pick that makes the set legal is followed by Done, once Forge has taken it', () => {
    const f = forgeSelection(2);
    f.doubleClick(0);
    f.update();
    expect(f.sent, 'one pick of two: no Done').toEqual([`pick ${GRAVEYARD_CARD}`]);
    f.doubleClick(1);
    expect(f.sent, 'Done waits for Forge to take the pick').toEqual([`pick ${GRAVEYARD_CARD}`, `pick ${BOARD_CARD}`]);
    f.update();
    expect(f.sent).toEqual([`pick ${GRAVEYARD_CARD}`, `pick ${BOARD_CARD}`, 'done']);
  });

  it('a card already picked is picked back, not dropped, before Done', () => {
    const f = forgeSelection(1, [BOARD_CARD]);
    f.doubleClick(1);
    f.update();
    expect(f.sent).toEqual([`pick ${BOARD_CARD}`, `pick ${BOARD_CARD}`, 'done']);
  });

  it('a later single pick withdraws the double click: Done is the player’s again', () => {
    const f = forgeSelection(2);
    f.doubleClick(0);
    fireEvent.click(f.utils.getAllByTestId('prompt-choice')[1]!.closest('label')!, { detail: 1 });
    f.update();
    expect(f.sent).toEqual([`pick ${GRAVEYARD_CARD}`, `pick ${BOARD_CARD}`]);
  });
});

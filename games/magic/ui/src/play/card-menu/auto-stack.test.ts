// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';

import { Board } from '../Board.tsx';
import { forgetArrangements, matchKey, onOwnArrangement, setArranged } from '../arrangement-store.ts';
import type { BoardCard, BoardView } from '../board-view.ts';
import { boardFromFixture, PLAY_FIXTURES } from '../fixtures.ts';
import { useAutoStack } from './auto-stack.ts';

afterEach(() => {
  cleanup();
  forgetArrangements();
  globalThis.sessionStorage?.clear();
});

const base = boardFromFixture(PLAY_FIXTURES[0]!);
const me = base.players.find((p) => p.isViewer)!;
const seed = me.battlefield.find((c) => c.id === 8)!;
const soldier = (id: number, over: Partial<BoardCard> = {}): BoardCard => ({
  ...seed,
  id,
  card: { ...seed.card, name: 'Soldier', power: '1', toughness: '1' },
  token: true,
  tapped: false,
  summoningSick: false,
  counters: [],
  keywords: [],
  abilityText: null,
  attachedCardIds: [],
  attachedToId: null,
  ...over,
});
const withMine = (battlefield: readonly BoardCard[]): BoardView => ({
  ...base,
  players: base.players.map((p) => (p.isViewer ? { ...p, battlefield: [...battlefield] } : p)),
});
const START = [soldier(901), soldier(902), soldier(903, { tapped: true }), { ...seed, token: false }];

function Harness({ view, on }: { view: BoardView; on: boolean }) {
  useAutoStack(view, on, 'single');
  return createElement(Board, { view });
}

function renderAt(on: boolean) {
  const utils = render(createElement(Harness, { view: withMine(START), on }));
  const arrive = (...cards: BoardCard[]) => {
    act(() => {
      utils.rerender(createElement(Harness, { view: withMine([...START, ...cards]), on }));
    });
  };
  const card = (id: number) => utils.container.querySelector<HTMLElement>(`.seat[data-viewer] li.board-card[data-card-id="${id}"]`)!;
  const pileOf = (id: number): number[] => {
    let pile = card(id);
    for (let up = pile.parentElement?.closest<HTMLElement>('li.board-card'); up; up = up.parentElement?.closest<HTMLElement>('li.board-card')) pile = up;
    return [Number(pile.dataset.cardId), ...[...pile.querySelectorAll<HTMLElement>(':scope > ul li.board-card')].map((m) => Number(m.dataset.cardId))];
  };
  return { arrive, pileOf };
}

describe('"Always stack the same cards"', () => {
  it('an arrival goes onto its twin’s pile, and the other screen is told; what was there does not move', () => {
    const b = renderAt(true);
    const sent: number[][][] = [];
    const stop = onOwnArrangement(({ rows }) => sent.push(Object.values(rows).flat().map((p) => [...p])));
    try {
      b.arrive(soldier(910));
    } finally {
      stop();
    }
    expect(b.pileOf(901)).toEqual([901, 910]);
    expect(b.pileOf(902)).toEqual([902]);
    expect(b.pileOf(903)).toEqual([903]);
    expect(sent.at(-1)!.find((p) => p.includes(910))).toEqual([901, 910]);
  });

  it('a tapped arrival goes onto the tapped pile, and one with no twin takes its own column', () => {
    const b = renderAt(true);
    b.arrive(soldier(910, { tapped: true }), soldier(911, { counters: [{ name: 'P1P1', count: 1 }] }));
    expect(b.pileOf(903)).toEqual([903, 910]);
    expect(b.pileOf(911)).toEqual([911]);
  });

  it('leaves an arrival the player placed where they put it', () => {
    const b = renderAt(true);
    act(() => {
      setArranged(matchKey(withMine(START)), me.id, { [`${me.id}:front`]: [[901], [902], [903], [910]] });
    });
    b.arrive(soldier(910));
    expect(b.pileOf(910)).toEqual([910]);
  });

  it('off, an arrival takes its own column as it always did', () => {
    const b = renderAt(false);
    b.arrive(soldier(910));
    expect(b.pileOf(910)).toEqual([910]);
    expect(b.pileOf(901)).toEqual([901]);
  });
});

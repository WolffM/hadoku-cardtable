// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

import { Board } from '../Board.tsx';
import type { BoardLayout } from '../arrangement.ts';
import { forgetArrangements, onOwnArrangement } from '../arrangement-store.ts';
import type { BoardCard, BoardView } from '../board-view.ts';
import { boardFromFixture, PLAY_FIXTURES } from '../fixtures.ts';
import { CARD_LONG_PRESS } from '../inspect/index.ts';

afterEach(() => {
  cleanup();
  forgetArrangements();
  globalThis.sessionStorage?.clear();
});

const base = boardFromFixture(PLAY_FIXTURES[0]!);
const me = base.players.find((p) => p.isViewer)!;
const seed = me.battlefield.find((c) => c.id === 8)!;
const token = (id: number, name: string, over: Partial<BoardCard> = {}): BoardCard => ({
  ...seed,
  id,
  card: { ...seed.card, name, power: '1', toughness: '1' },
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
/** Four untapped Soldiers and two tapped, a Soldier with a counter, a Goblin, and the fixture's own first card. */
const SOLDIERS = [901, 902, 904, 905];
const TAPPED = [903, 908];
const view: BoardView = {
  ...base,
  players: base.players.map((p) =>
    !p.isViewer
      ? p
      : {
          ...p,
          battlefield: [
            ...[...SOLDIERS, ...TAPPED].sort().map((id) => token(id, 'Soldier', { tapped: TAPPED.includes(id) })),
            token(906, 'Soldier', { counters: [{ name: 'P1P1', count: 1 }] }),
            token(907, 'Goblin'),
            { ...seed, token: false },
          ],
        },
  ),
};

function renderBoard(layout: BoardLayout = 'single') {
  const utils = render(createElement(Board, { view, boardLayout: layout }));
  const card = (id: number) => utils.container.querySelector<HTMLElement>(`.seat[data-viewer] li.board-card[data-card-id="${id}"]`)!;
  const menu = () => utils.container.querySelector<HTMLElement>('[role="menu"]');
  const items = () => [...(menu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  /** A right-click: the `contextmenu` a browser fires, bubbling to the document; true when it was prevented. */
  const rightClick = (id: number): boolean => {
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 });
    act(() => {
      card(id).dispatchEvent(ev);
    });
    return ev.defaultPrevented;
  };
  const pileOf = (id: number): number[] => {
    // The pile's base: the outermost card around this one, in either layout's markup.
    let base = card(id);
    for (let up = base.parentElement?.closest<HTMLElement>('li.board-card'); up; up = up.parentElement?.closest<HTMLElement>('li.board-card')) base = up;
    return [Number(base.dataset.cardId), ...[...base.querySelectorAll<HTMLElement>(':scope > ul li.board-card')].map((m) => Number(m.dataset.cardId))];
  };
  return { ...utils, card, menu, items, rightClick, pileOf };
}

describe('the board’s card menu', () => {
  it('a right-click on a token with twins opens it, the first action focused, and the browser’s menu stays shut', () => {
    const b = renderBoard();
    // A browser will not focus what is still `visibility: hidden` (the menu before it is placed).
    const shownAtFocus: string[] = [];
    const onFocus = (e: FocusEvent) => shownAtFocus.push((e.target as HTMLElement).closest<HTMLElement>('[role="menu"]')?.style.visibility ?? '');
    document.addEventListener('focusin', onFocus);
    try {
      expect(b.rightClick(902)).toBe(true);
    } finally {
      document.removeEventListener('focusin', onFocus);
    }
    expect(b.menu()).not.toBeNull();
    expect(b.items().map((i) => i.textContent)).toEqual(['Stack all of the same tokens', 'Stack all of the same cards']);
    expect(document.activeElement).toBe(b.items()[0]);
    expect(shownAtFocus, 'focused once placed, never while hidden').toEqual(['']);
  });

  it('a card with nothing of its own to offer lists the board’s action alone', () => {
    const b = renderBoard();
    for (const id of [906, 907, 8]) {
      expect(b.rightClick(id), `card ${id}`).toBe(true);
      expect(b.items().map((i) => i.textContent), `card ${id}`).toEqual(['Stack all of the same cards']);
    }
  });

  it('anywhere else on the board — the other seat’s cards, the table between — lists the board’s action', () => {
    const b = renderBoard();
    const theirs = b.container.querySelector<HTMLElement>('.seat:not([data-viewer]) li.board-card')!;
    for (const at of [theirs, b.container.querySelector<HTMLElement>('.seat[data-viewer]')!]) {
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      act(() => {
        at.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(true);
      expect(b.items().map((i) => i.textContent)).toEqual(['Stack all of the same cards']);
      expect(b.menu()!.getAttribute('aria-label')).toBe('Board');
    }
  });

  it('a right-click outside the board is left to the browser', () => {
    const b = renderBoard();
    const outside = document.createElement('div');
    document.body.append(outside);
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      outside.dispatchEvent(ev);
    });
    outside.remove();
    expect(ev.defaultPrevented).toBe(false);
    expect(b.menu()).toBeNull();
  });

  it('"Stack all of the same cards": every set of twins into one pile, tapped apart, and then it is not offered', () => {
    const b = renderBoard();
    b.rightClick(8);
    act(() => {
      b.items()[0]!.click();
    });
    expect(b.menu()).toBeNull();
    expect(b.pileOf(904).sort()).toEqual([...SOLDIERS].sort());
    expect(b.pileOf(908).sort()).toEqual([...TAPPED].sort());
    expect(b.pileOf(906)).toEqual([906]);
    expect(b.rightClick(8)).toBe(false);
  });

  it('Escape closes it, and so does a press outside it', () => {
    const b = renderBoard();
    b.rightClick(902);
    fireEvent.keyDown(b.items()[0]!, { key: 'Escape' });
    expect(b.menu()).toBeNull();
    b.rightClick(902);
    fireEvent.pointerDown(b.card(907));
    expect(b.menu()).toBeNull();
  });

  it('the arrow keys move between items and wrap', () => {
    const b = renderBoard();
    b.rightClick(902);
    const [first, second] = b.items();
    fireEvent.keyDown(first!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first!, { key: 'End' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second!, { key: 'Home' });
    expect(document.activeElement).toBe(first);
  });

  it.each<BoardLayout>(['single', 'type-separated'])('"Stack all of the same tokens": the untapped into one pile, the tapped into another; the other screen is told, and it closes (%s)', (layout) => {
    const b = renderBoard(layout);
    const sent: number[][][] = [];
    const stop = onOwnArrangement(({ rows }) => sent.push(Object.values(rows).flat().map((p) => [...p])));
    try {
      b.rightClick(904);
      act(() => {
        b.items()[0]!.click();
      });
    } finally {
      stop();
    }
    expect(b.menu()).toBeNull();
    expect(b.pileOf(904).sort()).toEqual([...SOLDIERS].sort());
    expect(b.pileOf(908).sort()).toEqual([...TAPPED].sort());
    expect(b.pileOf(906)).toEqual([906]);
    expect(b.pileOf(907)).toEqual([907]);
    const piles = sent.at(-1)!.filter((p) => p.length > 0);
    expect(piles.find((p) => p.includes(904))!.sort()).toEqual([...SOLDIERS].sort());
    expect(piles.find((p) => p.includes(903))!.sort()).toEqual([...TAPPED].sort());
    // Nothing left to stack: no menu.
    expect(b.rightClick(901)).toBe(false);
    expect(b.menu()).toBeNull();
  });

  it('a touch long-press on a card (the inspector’s own) opens it too', () => {
    const b = renderBoard();
    act(() => {
      b.card(901).dispatchEvent(new CustomEvent(CARD_LONG_PRESS, { bubbles: true, detail: { x: 30, y: 30 } }));
    });
    expect(b.items().map((i) => i.textContent)).toEqual(['Stack all of the same tokens', 'Stack all of the same cards']);
  });
});

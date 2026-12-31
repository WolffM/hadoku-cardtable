// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { TURNED } from '../../turn.ts';
import { TAPPED_PENDING_ATTR, clearTapPending, clearTapPendingWhenDrawn, markTapPending } from './commit.ts';

/** One land on the board, as `Board.tsx` draws it. */
function land(id: number): HTMLElement {
  const li = document.createElement('li');
  li.className = 'board-card';
  li.setAttribute('data-board-card', String(id));
  document.body.append(li);
  return li;
}

const flush = () => Promise.resolve();

afterEach(() => {
  document.body.innerHTML = '';
});

describe('a boxed land’s optimistic tap', () => {
  it('stays drawn tapped from the release until React draws Forge’s own tap: never upright between', async () => {
    const li = land(7);
    markTapPending(document.body, [7], true);
    // Forge confirmed it; React has not committed `data-tapped` yet.
    clearTapPendingWhenDrawn(document.body, 7, true);
    expect(li.matches(TURNED), 'still drawn turned while React has not drawn the tap').toBe(true);
    li.setAttribute('data-tapped', 'true');
    await flush();
    expect(li.hasAttribute(TAPPED_PENDING_ATTR), 'the mark goes as the real tap comes').toBe(false);
    expect(li.matches(TURNED)).toBe(true);
  });

  it('a land React already drew tapped loses its mark at once, and one the sweep gave up on loses it whatever it shows', () => {
    const drawn = land(1);
    const given = land(2);
    drawn.setAttribute('data-tapped', 'true');
    markTapPending(document.body, [1, 2], true);
    clearTapPendingWhenDrawn(document.body, 1, true);
    clearTapPending(document.body, 2);
    expect(drawn.hasAttribute(TAPPED_PENDING_ATTR)).toBe(false);
    expect(given.hasAttribute(TAPPED_PENDING_ATTR)).toBe(false);
  });

  it('a land marked again before React drew the last confirm keeps its new mark', async () => {
    const li = land(3);
    markTapPending(document.body, [3], true);
    clearTapPendingWhenDrawn(document.body, 3, true);
    markTapPending(document.body, [3], true);
    li.setAttribute('data-tapped', 'true');
    await flush();
    expect(li.hasAttribute(TAPPED_PENDING_ATTR), 'the new mark is the new sweep’s').toBe(true);
  });
});

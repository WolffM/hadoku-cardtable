// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TURNED } from '../../turn.ts';
import { ATTACKING_PENDING_ATTR, TAPPED_PENDING_ATTR, clearAttackPending, clearTapPending, clearTapPendingWhenDrawn, markAttackPending, markTapPending } from './pending.ts';
import { HOLD_MAX_MS } from '../timed-hold.ts';

/** One card on the board, as `Board.tsx` draws it. */
function land(id: number): HTMLElement {
  const li = document.createElement('li');
  li.className = 'board-card';
  li.setAttribute('data-board-card', String(id));
  document.body.append(li);
  return li;
}

const flush = () => Promise.resolve();

afterEach(() => {
  clearAttackPending(document);
  vi.useRealTimers();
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

describe('the attackers a gesture declared', () => {
  it('are all drawn attacking at once, and each mark goes as React draws Forge’s own attacking', async () => {
    const [a, b] = [land(1), land(2)];
    markAttackPending(document.body, [1, 2]);
    expect([a, b].every((li) => li.matches(TURNED) && li.hasAttribute(ATTACKING_PENDING_ATTR)), 'both drawn attacking before Forge declares either').toBe(true);
    a.setAttribute('data-attacking', 'true');
    await flush();
    expect(a.hasAttribute(ATTACKING_PENDING_ATTR), 'Forge declared it: its own attribute draws it now').toBe(false);
    expect(a.matches(TURNED)).toBe(true);
    expect(b.hasAttribute(ATTACKING_PENDING_ATTR), 'the other is still on its mark').toBe(true);
  });

  it('a creature already attacking is not marked, and declaring’s end takes every mark left', () => {
    const [declared, sent] = [land(3), land(4)];
    declared.setAttribute('data-attacking', 'true');
    markAttackPending(document.body, [3, 4]);
    expect(declared.hasAttribute(ATTACKING_PENDING_ATTR)).toBe(false);
    clearAttackPending(document);
    expect(sent.hasAttribute(ATTACKING_PENDING_ATTR), 'Forge never took it: drawn as Forge has it').toBe(false);
  });

  it('marks Forge goes quiet on lapse, and every confirmation keeps the rest', async () => {
    vi.useFakeTimers();
    const [first, second] = [land(5), land(6)];
    markAttackPending(document.body, [5, 6]);
    vi.advanceTimersByTime(HOLD_MAX_MS - 100);
    first.setAttribute('data-attacking', 'true');
    await flush();
    vi.advanceTimersByTime(HOLD_MAX_MS - 100);
    expect(second.hasAttribute(ATTACKING_PENDING_ATTR), 'Forge is still answering: the rest stay drawn').toBe(true);
    vi.advanceTimersByTime(200);
    expect(second.hasAttribute(ATTACKING_PENDING_ATTR), 'nothing confirmed for the whole lapse: it goes').toBe(false);
  });
});

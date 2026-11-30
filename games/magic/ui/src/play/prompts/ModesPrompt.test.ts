// @vitest-environment jsdom
/**
 * A spell whose modes may be picked again, as one question (`ModesPrompt.tsx`): Season of Loss's five
 * pawprints over modes of 1, 2 and 3, mounted through the prompt registry as the board mounts it, from
 * the question the server shows the seat (`games/magic/server/src/play/modes.ts`'s `modesAsk`).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent } from '@testing-library/react';
import { parseServerFrame } from '@hadoku/forge-wire';

import { expectWireReply, mountPrompt } from './testing.ts';
import type { AskOf } from './index.ts';

afterEach(cleanup);

const LABELS = ['Each player sacrifices a creature.', 'Draw a card for each creature you controlled that died this turn.', 'Each opponent loses X life.'];

function season(modes: Record<string, unknown> = { repeat: true, costs: [1, 2, 3] }, min = 0, max = 5): AskOf<'getChoices'> {
  return parseServerFrame({
    kind: 'ask',
    callId: 's-1',
    method: 'getChoices',
    message: 'A activated Season of Loss - Choose a mode',
    min,
    max,
    choices: LABELS.map((label, i) => ({ key: `c${i}`, label, ref: { kind: 'spellAbility', id: 100 + i } })),
    selected: [],
    modes: { min, max, card: { kind: 'card', id: 17 }, ...modes },
  }) as AskOf<'getChoices'>;
}

const lit = (el: HTMLElement) => el.querySelectorAll('[data-lit]').length;

describe('Season of Loss: one question, five pawprints, a mode picked again', () => {
  it('draws the budget, counts each pick against it, and greys a mode the pawprints left cannot pay', () => {
    const { getByTestId, getAllByTestId, answers, submit } = mountPrompt('getChoices', season());
    expect(getAllByTestId('prompt-mode').map((li) => li.querySelectorAll('.ms-paw').length), 'each mode’s pawprints').toEqual([1, 2, 3]);
    const budget = getByTestId('prompt-paw-budget');
    expect(budget.querySelectorAll('.ms-paw')).toHaveLength(5);
    expect(lit(budget), 'nothing spent').toBe(0);
    const more = getAllByTestId('prompt-mode-more') as HTMLButtonElement[];
    fireEvent.click(more[0]!);
    fireEvent.click(more[0]!);
    expect(lit(getByTestId('prompt-paw-budget')), 'two sacrifices: two pawprints').toBe(2);
    expect(getAllByTestId('prompt-mode-count').map((o) => o.textContent)).toEqual(['2', '0', '0']);
    fireEvent.click(more[2]!);
    expect(lit(getByTestId('prompt-paw-budget')), 'and the life loss: all five').toBe(5);
    expect(more.map((b) => b.disabled), 'nothing more fits').toEqual([true, true, true]);
    fireEvent.click(submit());
    expect(answers).toEqual([['c0', 'c0', 'c2']]);
    expectWireReply('getChoices', answers[0]);
  });

  it('stops under five: one sacrifice is an answer', () => {
    const { getAllByTestId, answers, submit } = mountPrompt('getChoices', season());
    fireEvent.click(getAllByTestId('prompt-mode-add')[0]!);
    fireEvent.click(submit());
    expect(answers).toEqual([['c0']]);
  });

  it('a pick taken back frees its pawprints', () => {
    const { getAllByTestId } = mountPrompt('getChoices', season());
    const more = getAllByTestId('prompt-mode-more') as HTMLButtonElement[];
    fireEvent.click(more[2]!);
    fireEvent.click(more[1]!);
    expect(more[1]!.disabled, 'three and two spent all five').toBe(true);
    fireEvent.click(getAllByTestId('prompt-mode-less')[2]!);
    expect(more.map((b) => b.disabled)).toEqual([false, false, false]);
  });

  it('a spell that counts modes, not pawprints, counts picks against its number', () => {
    const { getByTestId, getAllByTestId, answers, submit } = mountPrompt('getChoices', season({ repeat: true }, 3, 3));
    expect(getByTestId('prompt-bounds').textContent).toBe('0 / 3');
    const more = getAllByTestId('prompt-mode-more') as HTMLButtonElement[];
    fireEvent.click(more[1]!);
    fireEvent.click(submit());
    expect(answers, 'three to choose: one is not an answer').toEqual([]);
    fireEvent.click(more[1]!);
    fireEvent.click(more[0]!);
    fireEvent.click(submit());
    expect(answers).toEqual([['c0', 'c1', 'c1']]);
  });

  it('a modal spell without repeats keeps its list of ticks', () => {
    const { queryByTestId } = mountPrompt('getChoices', season({}, 1, 2));
    expect(queryByTestId('prompt-modes')).toBeNull();
  });
});

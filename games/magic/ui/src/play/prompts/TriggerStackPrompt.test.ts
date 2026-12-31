// @vitest-environment jsdom
/**
 * `TriggerStackPrompt.tsx` — an order of simultaneous abilities, drawn as the stack it becomes: one
 * column of ability chips, the top one resolving first, dragged into place, with Auto answering the
 * order Forge's AI would stack them in.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent } from '@testing-library/react';

import { askFor } from './fixtures.ts';
import { dragRow, expectWireReply, mountPrompt } from './testing.ts';
import { abilityWords, isAbilityOrder } from './TriggerStackPrompt.tsx';

afterEach(cleanup);

const OFFERED = ['sa-9101', 'sa-9102', 'sa-9103'];

function stack(ask = askFor('order')) {
  const utils = mountPrompt('order', ask);
  const column = () => utils.getByTestId('trigger-stack');
  const rows = () => [...column().querySelectorAll<HTMLElement>(':scope > li')];
  const keys = () => rows().map((li) => li.dataset.key);
  return { ...utils, column, rows, keys };
}

describe('an order of simultaneous abilities', () => {
  it('is one column of ability chips in Forge’s order, the top one first and lit, and OK is ready', () => {
    const { keys, rows, queryByTestId, submit } = stack();
    expect(keys()).toEqual(OFFERED);
    expect(queryByTestId('zone-dest'), 'not the zones sheet').toBeNull();
    expect(rows().map((li) => li.querySelector('.trigger-stack__place')!.textContent)).toEqual(['1', '2', '3']);
    expect(rows().map((li) => li.hasAttribute('data-first'))).toEqual([true, false, false]);
    expect(rows().every((li) => li.querySelector('[data-ability-chip]') !== null)).toBe(true);
    expect(submit().disabled).toBe(false);
  });

  it('names each chip by the card the bridge says it is of, and writes the ability’s words', () => {
    const { rows } = stack();
    const urchin = rows()[0]!;
    expect(urchin.querySelector('.placed__chip-name')!.textContent).toBe('Fire Urchin');
    expect(urchin.querySelector('.placed__chip-text')!.textContent).toBe('Whenever you cast an instant or sorcery spell, Fire Urchin gets +1/+0 until end of turn.');
  });

  it('a chip dragged to the top resolves first, and the places follow it', () => {
    const { rows, keys, submit, answers } = stack();
    dragRow(rows()[2]!, rows()[0]!);
    expect(keys()).toEqual(['sa-9103', 'sa-9101', 'sa-9102']);
    expect(rows()[0]!.hasAttribute('data-first')).toBe(true);
    fireEvent.click(submit());
    expect(answers).toEqual([{ ordered: ['sa-9103', 'sa-9101', 'sa-9102'], rememberDecision: false }]);
    expectWireReply('order', answers[0]);
  });

  it('the arrow keys move a focused chip along the column, and stop at its ends', () => {
    const { rows, keys } = stack();
    fireEvent.keyDown(rows()[0]!, { key: 'ArrowUp' });
    expect(keys()).toEqual(OFFERED);
    fireEvent.keyDown(rows()[0]!, { key: 'ArrowDown' });
    expect(keys()).toEqual(['sa-9102', 'sa-9101', 'sa-9103']);
  });

  it('Auto answers the order Forge offered when the bridge sent no AI order, whatever the column says, unremembered', () => {
    const { rows, getByTestId, answers } = stack();
    dragRow(rows()[2]!, rows()[0]!);
    fireEvent.click(getByTestId('zone-remember'));
    fireEvent.click(getByTestId('trigger-stack-auto'));
    expect(answers).toEqual([{ ordered: OFFERED, rememberDecision: false }]);
  });

  it('Auto answers the order Forge’s AI would stack them in, whatever the column says', () => {
    const ai = ['sa-9103', 'sa-9101', 'sa-9102'];
    const { rows, getByTestId, answers } = stack({ ...askFor('order'), aiOrder: ai });
    expect(rows().map((li) => li.dataset.key), 'the column still opens in Forge’s order').toEqual(OFFERED);
    dragRow(rows()[1]!, rows()[0]!);
    fireEvent.click(getByTestId('trigger-stack-auto'));
    expect(answers).toEqual([{ ordered: ai, rememberDecision: false }]);
    expectWireReply('order', answers[0]);
  });

  it('Auto falls back to Forge’s order when the AI order does not place exactly the items asked about', () => {
    for (const aiOrder of [['sa-9101', 'sa-9102'], ['sa-9101', 'sa-9101', 'sa-9102'], ['sa-9101', 'sa-9102', 'sa-0000']]) {
      const { getByTestId, answers, unmount } = stack({ ...askFor('order'), aiOrder });
      fireEvent.click(getByTestId('trigger-stack-auto'));
      expect(answers, aiOrder.join(',')).toEqual([{ ordered: OFFERED, rememberDecision: false }]);
      unmount();
    }
  });

  it('remembers the order when asked to', () => {
    const { getByTestId, submit, answers } = stack();
    fireEvent.click(getByTestId('zone-remember'));
    fireEvent.click(submit());
    expect(answers).toEqual([{ ordered: OFFERED, rememberDecision: true }]);
  });

  it('a re-order ask (a remembered order) draws its items in the order it remembered', () => {
    const base = askFor('order');
    const remembered = [base.sourceChoices[2]!, base.sourceChoices[0]!, base.sourceChoices[1]!];
    const { keys } = stack({ ...base, title: 'Reorder simultaneous abilities', sourceChoices: [], destChoices: remembered });
    expect(keys()).toEqual(['sa-9103', 'sa-9101', 'sa-9102']);
  });
});

describe('which orders are an order of abilities', () => {
  it('is every item an ability, everything to place, the remember checkbox, two or more', () => {
    const base = askFor('order');
    expect(isAbilityOrder(base)).toBe(true);
    expect(isAbilityOrder({ ...base, sourceChoices: base.sourceChoices.map((c) => ({ ...c, ref: null })) }), 'replacement effects').toBe(false);
    expect(isAbilityOrder({ ...base, showRememberCheckbox: false }), 'a library order').toBe(false);
    expect(isAbilityOrder({ ...base, remainingObjectsMax: 1 }), 'slack').toBe(false);
    expect(isAbilityOrder({ ...base, sourceChoices: base.sourceChoices.slice(0, 1) }), 'one item').toBe(false);
  });

  it('a chip says a trigger’s words without Forge’s own tag on the end', () => {
    expect(abilityWords('At the beginning of your upkeep, you draw a card and you lose 1 life. [Phase: A]')).toBe('At the beginning of your upkeep, you draw a card and you lose 1 life.');
    expect(abilityWords('Whenever Hellkite Whelp attacks, it deals 1 damage to target creature defending player controls.')).toBe(
      'Whenever Hellkite Whelp attacks, it deals 1 damage to target creature defending player controls.',
    );
  });

  it('an ability the bridge names no card for draws its words alone', () => {
    const base = askFor('order');
    const { rows } = stack({ ...base, sourceChoices: base.sourceChoices.map(({ host: _, ...c }) => c) });
    expect(rows()[0]!.querySelector('.placed__chip-name')!.textContent).toBe('');
    expect(rows()[0]!.querySelector('.placed__chip-text')!.textContent).toBe('Whenever you cast an instant or sorcery spell, Fire Urchin gets +1/+0 until end of turn.');
  });
});

// @vitest-environment jsdom
/**
 * Naming a card: Cabal Therapy's ask carried 33,659 names, and drawing them all
 * froze the tab until its socket timed out (the operator, 2026-10-11). The picker
 * is a search that draws a few matches, at any list size.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent } from '@testing-library/react';

import { foldName, nameIndex, NAME_MATCHES_SHOWN, searchNames } from './name-search.ts';
import { expectWireReply, mountPrompt } from './testing.ts';
import type { AskOf } from './types.ts';

afterEach(cleanup);

const NAMES = ['"Ach! Hans, Run!"', 'Bear Cub', 'Grizzly Bears', 'Jötun Grunt', 'Lim-Dûl’s Vault', 'Llanowar Elves', 'Werebear'];

/** Forge's own size for "Choose a nonland card name.", the real names among filler. */
const HUGE = [...NAMES, ...Array.from({ length: 33_659 - NAMES.length }, (_, i) => `Filler Card ${i}`)];

function nameAsk(names: readonly string[], min = 1): AskOf<'getChoices'> {
  return { kind: 'ask', callId: 'c-name', method: 'getChoices', message: 'Choose a nonland card name.', min, max: 1, choices: [], selected: [], names: [...names] };
}

describe('searchNames', () => {
  const index = nameIndex(NAMES);

  it('folds case, accents and punctuation', () => {
    expect(foldName('Lim-Dûl’s Vault')).toBe('lim dul s vault');
    expect(searchNames(index, 'JOTUN')).toEqual(['Jötun Grunt']);
    expect(searchNames(index, 'lim dul')).toEqual(['Lim-Dûl’s Vault']);
  });

  it('a name that starts with the query comes first, then a word that does, then the rest', () => {
    expect(searchNames(index, 'bear')).toEqual(['Bear Cub', 'Grizzly Bears', 'Werebear']);
  });

  it('an empty query lists a short ask whole and a long one not at all', () => {
    expect(searchNames(index, '')).toEqual(NAMES);
    expect(searchNames(nameIndex(HUGE), '')).toEqual([]);
  });

  it('draws at most a screenful', () => {
    expect(searchNames(nameIndex(HUGE), 'filler')).toHaveLength(NAME_MATCHES_SHOWN);
  });
});

describe('the name picker', () => {
  it('types, moves with the arrows, and Enter names the highlighted card by its own key', () => {
    const { getByTestId, getAllByTestId, answers } = mountPrompt('getChoices', nameAsk(NAMES));
    const search = getByTestId('prompt-name-search');
    fireEvent.change(search, { target: { value: 'bear' } });
    expect(getAllByTestId('prompt-name-option').map((li) => li.textContent)).toEqual(['Bear Cub', 'Grizzly Bears', 'Werebear']);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(answers).toEqual([['Grizzly Bears']]);
    expectWireReply('getChoices', answers[0]);
  });

  it('a name Forge lists twice is drawn once, and the matches follow the query', () => {
    const { getByTestId, getAllByTestId, queryAllByTestId } = mountPrompt('getChoices', nameAsk([...NAMES, 'Grizzly Bears', 'Goblin Bombardment', 'Goblin Bombardment']));
    const search = getByTestId('prompt-name-search');
    for (const query of ['g', 'go', 'gob', 'goblin', 'goblin g', 'goblin gu']) fireEvent.change(search, { target: { value: query } });
    expect(queryAllByTestId('prompt-name-option')).toHaveLength(0);
    for (const query of ['', 'g', 'gr', 'grizzly b']) fireEvent.change(search, { target: { value: query } });
    expect(getAllByTestId('prompt-name-option').map((li) => li.textContent)).toEqual(['Grizzly Bears']);
  });

  it('a click names the card', () => {
    const { getByTestId, getAllByTestId, answers } = mountPrompt('getChoices', nameAsk(NAMES));
    fireEvent.change(getByTestId('prompt-name-search'), { target: { value: 'elves' } });
    fireEvent.click(getAllByTestId('prompt-name-option')[0]!);
    expect(answers).toEqual([['Llanowar Elves']]);
  });

  /*
   * The budget is CPU time on this thread, not the wall clock: what it guards is
   * work done per name, and a wall clock also counts the time a loaded host gave
   * the core to someone else (251 ms against 200 on a full check at load 22).
   * Even CPU time grows on a busy host (210 ms against 200), so the budget takes
   * the best of three openings: a picker that does too much work per name is
   * slow every time, a busy core only some of the time.
   */
  it('opens at once on 33,659 names and draws none of them until asked', () => {
    const cpuMs = (since: NodeJS.CpuUsage): number => {
      const { user, system } = process.threadCpuUsage(since);
      return (user + system) / 1000;
    };
    const openings: number[] = [];
    const openOnce = () => {
      cleanup();
      const started = process.threadCpuUsage();
      const mounted = mountPrompt('getChoices', nameAsk(HUGE));
      openings.push(cpuMs(started));
      return mounted;
    };
    openOnce();
    openOnce();
    const { getByTestId, queryAllByTestId } = openOnce();
    const opened = Math.min(...openings);
    expect(queryAllByTestId('prompt-name-option')).toHaveLength(0);
    const typed = process.threadCpuUsage();
    fireEvent.change(getByTestId('prompt-name-search'), { target: { value: 'griz' } });
    const searched = cpuMs(typed);
    console.log(`[gg-name] jsdom: ${HUGE.length} names open in ${opened.toFixed(0)} ms of CPU at best (${openings.map((ms) => ms.toFixed(0)).join(', ')}), a search in ${searched.toFixed(0)} ms`);
    expect(queryAllByTestId('prompt-name-option').map((li) => li.textContent)).toEqual(['Grizzly Bears']);
    expect(opened).toBeLessThan(200);
  });

  it('an optional name can be declined', () => {
    const { answers, submit } = mountPrompt('getChoices', nameAsk(NAMES, 0));
    fireEvent.click(submit());
    expect(answers).toEqual([[]]);
  });
});

/** Booster Tutor's pack: a short card-name ask the server stamped as cards (`name-faces.ts`). */
const PACK = [
  { name: 'Llanowar Elves', scryfallId: '00000000-0000-4000-8000-00000000e1f5' },
  { name: 'Grizzly Bears' },
  { name: 'Werebear', scryfallId: '00000000-0000-4000-8000-0000000be4b5' },
];

describe('a short name ask with faces', () => {
  it('draws one tile per card, in order, with its stamped art and no search box', () => {
    const { container, getByTestId, queryByTestId } = mountPrompt('getChoices', { ...nameAsk(PACK.map((f) => f.name)), faces: PACK });
    expect(queryByTestId('prompt-name-search')).toBeNull();
    const tiles = [...getByTestId('prompt-cards').querySelectorAll('.card')];
    expect(tiles.map((t) => t.querySelector('.card__name')?.textContent)).toEqual(PACK.map((f) => f.name));
    expect(tiles.map((t) => t.getAttribute('data-card-id')), 'the inspector enlarges an n<index> tile').toEqual(['n0', 'n1', 'n2']);
    const art = [...container.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '');
    expect(art.some((src) => src.includes(PACK[0]!.scryfallId!))).toBe(true);
    expect(art.some((src) => src.includes(PACK[2]!.scryfallId!))).toBe(true);
  });

  it('a click ticks a card and OK names it; a double click names it at once', () => {
    const first = mountPrompt('getChoices', { ...nameAsk(PACK.map((f) => f.name)), faces: PACK });
    fireEvent.click(first.getAllByTestId('prompt-choice')[2]!);
    fireEvent.click(first.submit());
    expect(first.answers).toEqual([['Werebear']]);
    expectWireReply('getChoices', first.answers[0]);
    cleanup();
    const second = mountPrompt('getChoices', { ...nameAsk(PACK.map((f) => f.name)), faces: PACK });
    fireEvent.doubleClick(second.getAllByTestId('prompt-choice')[1]!);
    expect(second.answers).toEqual([['Grizzly Bears']]);
  });
});


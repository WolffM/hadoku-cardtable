// @vitest-environment jsdom
/*
 * The board's components are modules of their own: a card renders without a board around it, none of the
 * modules the board is drawn from reaches back into `Board.tsx`, and the card's three sheets never declare the
 * same thing twice, so the order `Board.tsx` imports them in cannot change what a card looks like.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withoutComments } from '@hadoku/game-ui/css-source.testing.ts';

import { CardOnBoard } from './CardOnBoard.tsx';
import { boardFromFixture, PLAY_FIXTURES } from './fixtures.ts';
import type { BoardInteraction } from './interaction.ts';

/** `hasKeyword(…, 'vigilance')` is read once per card drawn, so it counts the draws (`card-memo.test.ts` reads it the same way). */
const drawn = vi.hoisted(() => ({ cards: 0 }));
vi.mock('./card-words.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./card-words.ts')>();
  return {
    ...real,
    hasKeyword: (keywords: readonly string[] | undefined, keyword: string) => {
      if (keyword === 'vigilance') drawn.cards += 1;
      return real.hasKeyword(keywords, keyword);
    },
  };
});

afterEach(cleanup);

const here = import.meta.dirname ?? 'games/magic/ui/src/play';
const read = (file: string): string => readFileSync(resolve(here, file), 'utf8');

const noop = (): void => undefined;
/** A new interaction object for every render, as the live board builds one; its callbacks are the same. */
const interaction = (): BoardInteraction => ({ selectable: new Set(), selectablePlayers: new Set(), onSelectCard: noop, onSelectPlayer: noop });

describe('a card is a module of its own', () => {
  const entry = boardFromFixture(PLAY_FIXTURES[0]!).players.flatMap((p) => p.battlefield)[0]!;
  const card = (e: typeof entry) => createElement('ul', null, createElement(CardOnBoard, { entry: e, interaction: interaction(), slot: 'front' }));

  it('draws on its own, with nothing of the board around it', () => {
    const { container } = render(card(entry));
    const li = container.querySelector<HTMLElement>('li.board-card')!;
    expect(li).not.toBeNull();
    expect(li.dataset.cardId).toBe(String(entry.id));
    expect(li.querySelector('[data-testid="card"]'), 'its tile').not.toBeNull();
  });

  it('draws again only when its card changed', () => {
    const { rerender } = render(card(entry));
    drawn.cards = 0;
    act(() => rerender(card(entry)));
    expect(drawn.cards, 'the same card, a new interaction saying the same').toBe(0);
    act(() => rerender(card({ ...entry, damage: entry.damage + 1 })));
    expect(drawn.cards, 'a card that took damage').toBe(1);
  });
});

describe('the modules the board is drawn from', () => {
  it('none of them imports Board.tsx, and Board.tsx is the zones and the board', () => {
    const reachesBack = ['CardOnBoard.tsx', 'seat.tsx', 'PortraitHud.tsx', 'useArrangeDrag.ts'].filter((file) =>
      [...read(file).matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].some((m) => /(^|\/)Board\.tsx$/.test(m[1]!)),
    );
    expect(reachesBack).toEqual([]);
    expect(read('Board.tsx').split('\n').length).toBeLessThan(1900);
  });
});

/** A selector list's selectors: split at its own commas, never at one inside `:is(…)` or `:not(…)`. */
function topLevel(list: string): string[] {
  const out = [''];
  let depth = 0;
  for (const ch of list) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (ch === ',' && depth === 0) out.push('');
    else out[out.length - 1] += ch;
  }
  return out;
}

/** Every `(at-rule context, selector, property)` a sheet declares. */
function declared(css: string): Set<string> {
  const out = new Set<string>();
  const stack: string[] = [];
  let buf = '';
  for (const ch of withoutComments(css)) {
    if (ch === '{') {
      stack.push(buf.trim());
      buf = '';
    } else if (ch === '}') {
      const selector = stack.pop() ?? '';
      const context = stack.filter((s) => s.startsWith('@')).join(' ');
      for (const prop of buf.matchAll(/(?:^|;)\s*([-a-z]+)\s*:/g))
        for (const part of topLevel(selector)) out.add(`${context} | ${part.trim().replace(/\s+/g, ' ')} | ${prop[1]}`);
      buf = '';
    } else buf += ch;
  }
  return out;
}

describe("the card's sheets", () => {
  const sheets = ['card.css', 'card-badges.css', 'face.css'].map((file) => ({ file, css: read(file) }));

  it('never declare one selector and property in two of them, so their order decides nothing', () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const { file, css } of sheets)
      for (const key of declared(css)) {
        const first = seen.get(key);
        if (first !== undefined && first !== file) twice.push(`${key} in ${first} and ${file}`);
        seen.set(key, file);
      }
    expect(twice).toEqual([]);
  });

  it("keep a player's face in face.css", () => {
    const FACE = /\.face(?![\w-])|\.face__|\.seat__ring(?![\w-])|\.player-mark(?![\w-])/;
    const strays = sheets
      .filter(({ file }) => file !== 'face.css')
      .flatMap(({ file, css }) => [...withoutComments(css).matchAll(/([^{};]+)\{/g)].filter((m) => FACE.test(m[1]!)).map((m) => `${file}: ${m[1]!.trim()}`));
    expect(strays).toEqual([]);
    expect(sheets.find((s) => s.file === 'face.css')!.css).toMatch(/\.seat__ring/);
  });
});

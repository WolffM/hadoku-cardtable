// @vitest-environment jsdom
/*
 * The board's arrows in Magic's colours (`arrow.css`): the other seat's aim wears the theme's plain ink.
 * The arrow's shape and aims are `@hadoku/ui-shell/effects`'s, and its `arrow.test.ts` pins them.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

describe('the other seat\'s aim (`.arrow--theirs`)', () => {
  it('is drawn in the theme\'s plain ink, no colour of its own', () => {
    const sheet = document.createElement('style');
    sheet.textContent = readFileSync(resolve(import.meta.dirname ?? 'games/magic/ui/src/play/live/gestures', 'arrow.css'), 'utf8');
    const ink = document.createElement('p');
    ink.style.color = 'var(--ink)';
    const svg = (cls: string) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      el.setAttribute('class', cls);
      return el;
    };
    const theirs = svg('arrow arrow--theirs');
    const mine = svg('arrow');
    document.body.append(sheet, ink, theirs, mine);
    const arrowInk = (el: Element) => getComputedStyle(el).getPropertyValue('--arrow-ink').trim();
    expect(arrowInk(theirs), 'the other seat\'s aim wears the text\'s own ink').toBe(ink.style.color);
    expect(arrowInk(mine), 'the seat\'s own aim keeps its colour').not.toBe(arrowInk(theirs));
    for (const el of [sheet, ink, theirs, mine]) el.remove();
  });
});

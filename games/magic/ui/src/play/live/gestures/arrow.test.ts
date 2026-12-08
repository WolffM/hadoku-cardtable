// @vitest-environment jsdom
/*
 * The board's arrows in Magic's colours (`arrow.css`): the other seat's aim wears the theme's plain ink.
 * The arrow's shape and aims are `@hadoku/ui-shell/effects`'s, and its `arrow.test.ts` pins them.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PAGE_CSS } from '../../../page-css.testing.ts';

describe('the other seat\'s aim (`.arrow--theirs`)', () => {
  it('is drawn in the theme\'s plain ink, no colour of its own', () => {
    const sheet = document.createElement('style');
    // On the page the app draws it on: the theme's ink is a colour there, not an unset token.
    sheet.textContent = `${PAGE_CSS}\n${readFileSync(resolve(import.meta.dirname ?? 'games/magic/ui/src/play/live/gestures', 'arrow.css'), 'utf8')}`;
    const svg = (cls: string) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      el.setAttribute('class', cls);
      return el;
    };
    const theirs = svg('arrow arrow--theirs');
    const mine = svg('arrow');
    document.head.append(sheet);
    document.body.append(theirs, mine);
    const arrowInk = (el: Element) => getComputedStyle(el).getPropertyValue('--arrow-ink').trim();
    const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
    expect(ink, 'the page has an ink').not.toBe('');
    expect(arrowInk(theirs), 'the other seat\'s aim wears the text\'s own ink').toBe(ink);
    expect(arrowInk(mine), 'the seat\'s own aim keeps its colour').not.toBe(arrowInk(theirs));
    for (const el of [sheet, theirs, mine]) el.remove();
  });
});

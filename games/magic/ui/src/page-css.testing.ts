/**
 * The page every Magic sheet is drawn on, for a test that reads the cascade on a rendered element
 * (`styled()`): the theme's tokens, as `main.tsx` loads `@wolffm/themes`, and this UI's own base sheet
 * (`styles.css`: the tokens the play sheets read, a heading's weight, a button's cursor). Put first, a
 * value the page decides reads as the app draws it, not as jsdom's own default or a declaration whose
 * token is missing: jsdom resolves `var()` inside a shorthand, so `border: 1px solid var(--line-soft)`
 * with no `--line-soft` is no border at all, and it draws an `<h3>` bold as a browser does.
 *
 * One theme stands for all of them, its tokens on `:root`. What each theme's values are is
 * `screens/tokens.test.ts`'s to check, not these tests'.
 */
import { readSheet } from '@hadoku/game-ui/css-source.testing.ts';

const HERE = import.meta.dirname ?? 'games/magic/ui/src';

const THEME = readSheet(HERE, '../node_modules/@wolffm/themes/src/style.css').replaceAll("[data-theme='dark']", ':root');

/** `styles.css` without its `@import`s: the symbol fonts, which no computed style reads. */
const BASE = readSheet(HERE, 'styles.css').replace(/^@import [^;]+;$/gm, '');

export const PAGE_CSS = `${THEME}\n${BASE}`;

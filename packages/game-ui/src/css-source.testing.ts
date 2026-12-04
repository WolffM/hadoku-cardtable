/*
 * Reading the UI's stylesheets in a test. jsdom resolves the cascade but lays nothing out, so a test
 * reads a sheet's text (a rule is there, a declaration is not) or puts the sheet on the document and
 * reads what a rendered element gets. A sheet's file name stays a literal at the call site: the land
 * script finds the suites a changed sheet can redden by that literal.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { onTestFinished } from 'vitest';

const COMMENT = /\/\*[\s\S]*?\*\//g;

/** `text` without its block comments, so prose about a rule never stands in for it; `keepLines` blanks them instead, so a failure's line and column still hold. */
export function withoutComments(text: string, { keepLines = false }: { keepLines?: boolean } = {}): string {
  return keepLines ? text.replace(COMMENT, (comment) => comment.replace(/[^\n]/g, ' ')) : text.replace(COMMENT, '');
}

/** The file `name` in `dir` (a sheet, or a module a source guard reads), comments kept: a test that reads the prose on purpose still can. */
export function readSheet(dir: string, name: string): string {
  return readFileSync(resolve(dir, name), 'utf8');
}

/** The declarations of the first rule whose selector is exactly `selector`, comments out and whitespace collapsed. */
export function declarations(css: string, selector: string): string {
  const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
  for (const rule of withoutComments(css).split('}')) {
    const at = rule.indexOf('{');
    if (at >= 0 && clean(rule.slice(0, at)) === selector) return clean(rule.slice(at + 1));
  }
  throw new Error(`no rule for ${selector}`);
}

/** `css` on the document until this test ends, and a reader of what the cascade gives a rendered element for a property. */
export function styled(css: string): (el: Element, property: string) => string {
  const sheet = document.createElement('style');
  sheet.textContent = css;
  document.head.append(sheet);
  onTestFinished(() => sheet.remove());
  return (el, property) => getComputedStyle(el).getPropertyValue(property).trim();
}

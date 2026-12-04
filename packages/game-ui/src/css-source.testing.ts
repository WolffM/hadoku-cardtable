/*
 * Reading the UI's stylesheets in a test. jsdom matches selectors and resolves the cascade but lays
 * nothing out, so a test either reads a sheet's text (a rule is there, a declaration is not) or puts
 * the sheet on the document and asks the cascade what a rendered element gets (a keyword, or two
 * elements compared). Every suite reads them through these, so a fix to how a comment is taken out
 * or a sheet is taken off reaches all of them.
 *
 *   const css = withoutComments(readSheet(import.meta.dirname ?? 'games/magic/ui/src/play', 'board.css'));
 *
 * A sheet's file name stays a literal at the call site: the land script finds the suites a changed
 * sheet can redden by that literal.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { onTestFinished } from 'vitest';

const COMMENT = /\/\*[\s\S]*?\*\//g;

/**
 * `text` with its block comments taken out, so a grep for a rule cannot be satisfied by prose about
 * that rule. `keepLines` turns each comment into spaces instead, so every line and column still
 * points where it did in the file, for a failure that names one.
 */
export function withoutComments(text: string, { keepLines = false }: { keepLines?: boolean } = {}): string {
  return text.replace(COMMENT, keepLines ? (comment) => comment.replace(/[^\n]/g, ' ') : '');
}

/** The sheet `name` in `dir`, comments kept: a test that reads the prose on purpose still can. */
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

/**
 * `css` on the document for this test, and a reader of what the cascade gives a rendered element
 * for a property. Per test, not file-wide: the sheet comes off when the test ends, so the rest of a
 * suite runs against a document with no stylesheet.
 */
export function styled(css: string): (el: Element, property: string) => string {
  const sheet = document.createElement('style');
  sheet.textContent = css;
  document.head.append(sheet);
  onTestFinished(() => sheet.remove());
  return (el, property) => getComputedStyle(el).getPropertyValue(property).trim();
}

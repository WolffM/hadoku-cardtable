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

/**
 * A drawn element's `box-shadow` that draws nothing. jsdom (31) serializes the property's initial value
 * as `currentcolor none` where a browser says `none`; a stylesheet's own `none` reads `none`.
 */
export const NO_SHADOW = /^((currentcolor )?none)?$/;

/**
 * What `read` gives `el`'s `property` with each custom property in `tokens` set to its value on `el` and
 * every element above it (where a rule defines it, the inline value wins), then put back. A computed
 * value has every `var()` resolved, as a browser's has, so which token a value is drawn from is read by
 * moving the token, not by finding its name in the value.
 */
export function readWith(read: (el: Element, property: string) => string, el: Element, property: string, tokens: Record<string, string>): string {
  const chain: CSSStyleDeclaration[] = [];
  for (let at: Element | null = el; at !== null; at = at.parentElement) if ('style' in at) chain.push((at as HTMLElement).style);
  const was = chain.map((style) => Object.keys(tokens).map((name) => [name, style.getPropertyValue(name)] as const));
  for (const style of chain) for (const [name, value] of Object.entries(tokens)) style.setProperty(name, value);
  try {
    return read(el, property);
  } finally {
    chain.forEach((style, i) => {
      for (const [name, value] of was[i]!) {
        if (value === '') style.removeProperty(name);
        else style.setProperty(name, value);
      }
    });
  }
}

/** Whether `el`'s `property` is drawn from `token`: it reads differently with the token at each of two values (lengths, numbers or colours, as the token holds). */
export function follows(read: (el: Element, property: string) => string, el: Element, property: string, token: string, [a, b]: readonly [string, string]): boolean {
  return readWith(read, el, property, { [token]: a }) !== readWith(read, el, property, { [token]: b });
}

/** `css` on the document until this test ends, and a reader of what the cascade gives a rendered element for a property. */
export function styled(css: string): (el: Element, property: string) => string {
  const sheet = document.createElement('style');
  sheet.textContent = css;
  document.head.append(sheet);
  onTestFinished(() => sheet.remove());
  return (el, property) => getComputedStyle(el).getPropertyValue(property).trim();
}

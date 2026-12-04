// @vitest-environment node
/*
 * A comment in the code says why the code is what it is, in the present tense. When and by whom it
 * changed is git's: a comment that cites a wave, a date, an item or a ruling goes stale the day the code
 * moves on, and the next reader trusts it anyway. The files named here are held to that; the sheets
 * guard (`sheet-history.test.ts`) holds Magic's sheets to the same pattern.
 */
// @reads games/magic/ui/src/play/live/LiveBoard.tsx games/magic/ui/src/play/live/match.ts
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = dirname(fileURLToPath(import.meta.url));

/** The live table: its composition and the match it draws. */
const FILES = ['play/live/LiveBoard.tsx', 'play/live/match.ts'];

/** What a history comment cites: a wave, a lane id, a date, the operator, a ledger row, a section, an item, a ruling. The sheets guard holds the same. */
const HISTORY = /[Ww]ave \d+|\bw\d{2,3}\b|20\d\d-\d\d-\d\d|operator|AF\d+|§|[Ii]tem \d+|\bR\d+\b|Settled \d/;

interface Comment {
  line: number;
  text: string;
}

const isJsDoc = (kind: ts.SyntaxKind): boolean => kind >= ts.SyntaxKind.FirstJSDocNode && kind <= ts.SyntaxKind.LastJSDocNode;
const isJsxText = (kind: ts.SyntaxKind): boolean => kind === ts.SyntaxKind.JsxText || kind === ts.SyntaxKind.JsxTextAllWhiteSpaces;

/**
 * Every comment in `source` (block, JSDoc or `//`) with the line it opens on. The parser finds the
 * tokens, so a `//` or `/*` inside a string, a template, a regex or JSX text is never taken for one;
 * TypeScript's scanner reads the comments in the trivia before each token.
 */
function commentsOf(file: string, source: string): Comment[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = new Map<number, Comment>();
  const collect = (at: number): void => {
    for (const { pos, end } of [...(ts.getTrailingCommentRanges(source, at) ?? []), ...(ts.getLeadingCommentRanges(source, at) ?? [])]) {
      if (!found.has(pos)) found.set(pos, { line: tree.getLineAndCharacterOfPosition(pos).line + 1, text: source.slice(pos, end) });
    }
  };
  const visit = (node: ts.Node): void => {
    if (isJsDoc(node.kind) || isJsxText(node.kind)) return;
    if (ts.isTokenKind(node.kind)) collect(node.pos);
    else for (const child of node.getChildren(tree)) visit(child);
  };
  visit(tree);
  return [...found.values()].sort((a, b) => a.line - b.line);
}

/** Every line of a comment in `file` that cites its history, as `file:line: words`. */
function citedIn(file: string, source: string): string[] {
  return commentsOf(file, source)
    .flatMap(({ line, text }) => text.split('\n').map((words, i) => ({ line: line + i, words })))
    .filter(({ words }) => HISTORY.test(words))
    .map(({ line, words }) => `${file}:${line}: ${words.trim()}`);
}

describe("the live table's code says why, not when", () => {
  it.each(FILES)('no comment in %s cites its history', (file) => {
    expect(citedIn(file, readFileSync(join(SRC, file), 'utf8'))).toEqual([]);
  });

  it('a string, a template, a regex or JSX text that holds a // is not a comment', () => {
    const source = [
      "const said = 'wave 12 // in a string';",
      'const shown = `w123 // in a template ${said}`;',
      'const slashes = /\\/\\/ w123/;',
      'const text = <p>wave 12 // on the page</p>;',
      '/* w100 */ const real = 1; // wave 7',
      '',
    ].join('\n');
    expect(citedIn('fixture.tsx', source)).toEqual(['fixture.tsx:5: /* w100 */', 'fixture.tsx:5: // wave 7']);
  });
});

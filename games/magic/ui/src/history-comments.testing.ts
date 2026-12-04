/**
 * What makes a comment a history comment, for the guards that hold Magic's UI to comments that say why
 * and not when: the sheets guard (`sheet-history.test.ts`) and the code guard (`code-history.test.ts`).
 * Each finds its comments its own way (a sheet's `/* … *\/` blocks, a module's parsed trivia); what a
 * comment may not cite, and how a citing line is reported, is one rule for both.
 */

/** What a history comment cites: a wave, a lane id, a date, the operator, a ledger row, a section, an item, a ruling. */
export const HISTORY = /[Ww]ave \d+|\bw\d{2,3}\b|20\d\d-\d\d-\d\d|operator|AF\d+|§|[Ii]tem \d+|\bR\d+\b|Settled \d/;

/** A comment and the line it opens on. */
export interface Comment {
  line: number;
  text: string;
}

/** Every line of `comments` that cites its history, as `file:line: words`. */
export function historyCited(file: string, comments: readonly Comment[]): string[] {
  return comments
    .flatMap(({ line, text }) => text.split('\n').map((words, i) => ({ line: line + i, words })))
    .filter(({ words }) => HISTORY.test(words))
    .map(({ line, words }) => `${file}:${line}: ${words.trim()}`);
}

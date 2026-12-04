// @vitest-environment node
/*
 * A sheet's comments say why a rule is what it is, in the present tense. When and by whom it changed is
 * git's: a comment that cites a wave, a date, an item or a ruling goes stale the day the rule moves on,
 * and the next reader trusts it anyway. The match's sheets are held to that here, and two declarations a
 * later rule always overrode stay gone.
 */
// @reads games/magic/ui/src/play/live/*.css games/magic/ui/src/play/*.css games/magic/ui/src/screens/screens.css
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = dirname(fileURLToPath(import.meta.url));

/** The match's sheets: the table's frame and its overlays, a player's side and the zones, the board, its cards and their badges, and the screens around it. */
const SHEETS = [
  'play/live/live.css',
  'play/live/phase-rail.css',
  'play/live/action-bar.css',
  'play/live/series/result.css',
  'play/seat.css',
  'play/zones.css',
  'play/board.css',
  'play/card.css',
  'play/card-badges.css',
  'play/face.css',
  'screens/screens.css',
];

/** What a history comment cites: a wave, a lane id, a date, the operator, a ledger row, a section, an item, a ruling. */
const HISTORY = /[Ww]ave \d+|\bw\d{2,3}\b|20\d\d-\d\d-\d\d|operator|AF\d+|§|[Ii]tem \d+|\bR\d+\b|Settled \d/;

interface Comment {
  line: number;
  text: string;
}

/** Every `/* … *\/` block in `css` with the line it opens on, and the sheet with each block blanked. */
function scan(css: string): { comments: Comment[]; rules: string } {
  const comments: Comment[] = [];
  let rules = '';
  let at = 0;
  for (let open = css.indexOf('/*'); open >= 0; open = css.indexOf('/*', at)) {
    const close = css.indexOf('*/', open + 2);
    if (close < 0) throw new Error('an unclosed comment');
    comments.push({ line: css.slice(0, open).split('\n').length, text: css.slice(open, close + 2) });
    rules += `${css.slice(at, open)} `;
    at = close + 2;
  }
  return { comments, rules: rules + css.slice(at) };
}

const read = (sheet: string): string => readFileSync(join(SRC, sheet), 'utf8');

/** The properties one rule declares, found by its whole selector list (whitespace collapsed). */
function propertiesOf(sheet: string, selector: string): string[] {
  const found = scan(read(sheet))
    .rules.split('}')
    .map((rule) => rule.split('{'))
    .filter((parts) => parts.length === 2 && parts[0]!.replace(/\s+/g, ' ').trim() === selector);
  expect(found, `${sheet} has one rule for ${selector}`).toHaveLength(1);
  return found[0]![1]!
    .split(';')
    .map((decl) => decl.split(':')[0]!.trim())
    .filter((prop) => prop !== '');
}

describe("the match's sheets say why, not when", () => {
  it.each(SHEETS)('no comment in %s cites its history', (sheet) => {
    const cited = scan(read(sheet))
      .comments.flatMap(({ line, text }) => text.split('\n').map((words, i) => ({ line: line + i, words })))
      .filter(({ words }) => HISTORY.test(words))
      .map(({ line, words }) => `${sheet}:${line}: ${words.trim()}`);
    expect(cited).toEqual([]);
  });

  it('the shared row-zone rule leaves the right pad, the gap and the overflow to each zone', () => {
    const shared = propertiesOf('play/zones.css', '.seat > .zone--battlefield, .seat[data-viewer] > .zone--hand');
    expect(shared.filter((prop) => ['padding-right', 'gap', 'overflow'].includes(prop))).toEqual([]);
  });

  it('the question host sizes a question sheet only, and leaves the confirmation its own width', () => {
    const shared = propertiesOf('play/live/live.css', '.live__prompt > .prompt, .live__prompt > .confirm');
    expect(shared.filter((prop) => ['width', 'max-width'].includes(prop))).toEqual([]);
  });
});

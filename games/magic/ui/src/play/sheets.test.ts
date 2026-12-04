// @vitest-environment node
/*
 * A sheet is what one part of the table looks like. The confirmation's look is `ConfirmPrompt.css`'s, so the
 * prompt imports no match sheet; the phase rail, the action bar and the result screen are sheets of their
 * own beside `live.css`; a player's side and the zones are `seat.css` and `zones.css` beside `board.css`.
 * Read from the source, the way `css-ownership.test.ts` reads it.
 */
// @reads games/magic/ui/src/
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withoutComments } from '@hadoku/game-ui/css-source.testing.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(join(SRC, path), 'utf8');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [relative(SRC, join(dir, e.name))]));
}
const sources = walk(SRC).filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\.tsx?$/.test(f));
const modules = sources.filter((f) => /\.tsx?$/.test(f));

/** A sheet's selectors, one per member of a selector list, comments out. */
function selectorsOf(sheet: string): string[] {
  const css = withoutComments(read(sheet));
  return [...css.matchAll(/([^{};]+)\{/g)]
    .map((m) => m[1]!.replace(/\s+/g, ' ').trim())
    .filter((s) => !s.startsWith('@') && !/^(from|to|\d[\d.]*%)\b/.test(s))
    .flatMap((s) => s.split(/,(?![^(]*\))/).map((part) => part.trim()));
}
const leftmostClass = (selector: string): string | undefined => /\.(-?[_a-zA-Z][\w-]*)/.exec(selector.replace(/\[[^\]]*\]/g, ''))?.[1];

/** The modules that import `sheet` (a path under the source root). */
const importersOf = (sheet: string): string[] =>
  modules.filter((m) => [...read(m).matchAll(/^import\s+['"]([^'"]+\.css)['"]/gm)].some((x) => join(dirname(m), x[1]!) === sheet));

/** A player's side, as `board.css` held it. */
const SEAT = [
  '.board .seat',
  '.board .seat:not([data-viewer])',
  '.board .seat[data-viewer]',
  '.board__opponents > .seat:last-child',
  '.board .seat[data-active]',
  '.board:has(.seat[data-active]) .seat:not([data-active])',
  '.board .seat__side',
  '.board .seat:not([data-viewer]) > .seat__side',
  '.board .seat__who',
  '.board .seat:not([data-viewer]) .seat__who',
  ".board .seat__status[data-items='0']",
  '.seat__ident',
  '.seat__ident > .face .face__name',
  '.board .seat__name',
  '.board .seat__counts',
  '.board .seat__count',
  '.board .seat__count--open',
  '.board .seat__count--open:hover',
  '.board .seat__count--open:focus-visible',
  '.board .seat__count-art',
  '.board .seat__status',
  '.seat__chip',
  '.seat__chip-art',
  '.seat__chip--now',
  '.seat__counter',
  '.board .seat__mana',
  '.seat__mana-pip',
  '.board .seat__mana[data-pool-pays]',
  '.seat__mana-pip[data-pool-pay]',
  '.seat__mana-symbol',
  '.seat > .zone--hand',
  '.board .seat:has(> .zone--command)',
  '.board .seat:not([data-viewer]):has(> .zone--command)',
  '.seat > .zone--command',
  '.board .seat .zone--command .zone__cards',
  '.board .seat .zone--command .zone__cards > li',
  '.board .seat .zone--command:has(.zone__cards > li)',
  '.seat__piles',
  ".board .seat .seat__piles:has(> .zone--exile:not([data-count='0']))",
  '.seat:not([data-viewer]) .seat__piles',
  '.seat:not([data-viewer]) .seat__piles > .zone--graveyard',
  '.seat:not([data-viewer]) .seat__piles > .zone--exile',
  '.board .seat .zone--library',
  '.board .seat .zone--library:has(.zone__cards > li + li)',
  '.board .seat .zone--library .zone__cards',
  '.board .seat .zone--library .zone__cards > li:nth-child(1)',
  '.board .seat .zone--library[data-can-act]',
  ".board .seat .zone--exile[data-count='0']",
];

/** The zones, as `board.css` held them. */
const ZONES = [
  '.zone',
  '.zone__count',
  '.zone__cards',
  '.seat[data-viewer] > .zone--hand',
  '.board > .seat > .zone--battlefield',
  '.board__opponents > .seat:last-child > .zone--battlefield',
  '.zone__rows',
  '.zone__row',
  '.zone__row:first-child',
  '.zone__row[data-empty]',
  '.zone__row-head',
  '.zone__row:not([data-empty]) > .zone__row-head',
  '.board .seat .board-card[data-arrange-card]',
  '.seat > .zone--battlefield .zone__row > .zone__cards',
  '.seat > .zone--battlefield > .zone__cards',
  '.seat[data-viewer] > .zone--hand > .zone__cards',
  '.seat > .zone--hand.zone--backs > .card-backs',
  '.board-card[data-pile-size]',
  '.zone__tiers',
  '.zone--hand > :is(.zone__cards, .card-backs)',
  '.seat > .zone--battlefield > .zone__rows',
  "[data-zone-aspect='3']",
  "[data-zone-aspect='10']",
  '.zone--hand[data-zone-aspect] > .zone__rows',
  '.seat > .zone--hand.zone--backs',
  '.seat[data-viewer] > .zone--hand.zone--backs',
  '.board .seat .zone--graveyard',
  '.board .seat .zone--exile .zone__cards',
  '.board .seat:not([data-viewer]) .zone--graveyard',
  '.board .seat :is(.zone--graveyard, .zone--exile) .board-card[data-can-act]::after',
  '.board-card',
  '.board .seat .board-card',
];

describe('the sheets', () => {
  it('the confirmation draws with its own sheet: no match sheet, no `.confirm` rule in `live.css`, no `live__danger`', () => {
    expect(read('play/prompts/ConfirmPrompt.tsx')).not.toMatch(/^import\s+['"][^'"]*live\.css['"]/m);
    expect(selectorsOf('play/live/live.css').filter((s) => /^confirm(__|$)/.test(leftmostClass(s) ?? ''))).toEqual([]);
    expect(selectorsOf('play/prompts/ConfirmPrompt.css')).toContain('.confirm__button[data-highlight]');
    expect(sources.filter((f) => read(f).includes('live__danger'))).toEqual([]);
  });

  it('the phase rail, the action bar and the result screen are sheets of their own, each imported once by the match', () => {
    const moved = /^(live__phases|live__steps|live__segments|action-bar|live__result)/;
    expect(selectorsOf('play/live/live.css').filter((s) => moved.test(leftmostClass(s) ?? ''))).toEqual([]);
    for (const sheet of ['play/live/phase-rail.css', 'play/live/action-bar.css', 'play/live/series/result.css']) {
      const importers = importersOf(sheet);
      expect(importers, sheet).toHaveLength(1);
      expect(importers[0], sheet).toMatch(/^play\/live\//);
    }
    expect(selectorsOf('play/live/phase-rail.css')).toContain('.live__phases');
    expect(selectorsOf('play/live/action-bar.css')).toContain('.action-bar');
    expect(selectorsOf('play/live/series/result.css')).toContain('.live__result');
  });

  it("a player's side and the zones leave `board.css` for `seat.css` and `zones.css`, imported right after it", () => {
    const board = new Set(selectorsOf('play/board.css'));
    expect(SEAT.filter((s) => board.has(s))).toEqual([]);
    expect(ZONES.filter((s) => board.has(s))).toEqual([]);
    expect(SEAT.filter((s) => !selectorsOf('play/seat.css').includes(s))).toEqual([]);
    expect(ZONES.filter((s) => !selectorsOf('play/zones.css').includes(s))).toEqual([]);
    const sheets = [...read('play/Board.tsx').matchAll(/^import\s+['"](\.\/[^'"]+\.css)['"]/gm)].map((m) => m[1]);
    expect(sheets.slice(sheets.indexOf('./board.css'), sheets.indexOf('./board.css') + 3)).toEqual(['./board.css', './seat.css', './zones.css']);
  });

  it('the action bar draws no chat badge', () => {
    expect(sources.filter((f) => f.endsWith('.css') && selectorsOf(f).some((s) => s.includes('.action-bar__badge')))).toEqual([]);
    expect(modules.filter((m) => read(m).includes('action-chat-badge'))).toEqual([]);
  });
});

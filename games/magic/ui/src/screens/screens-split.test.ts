/*
 * The deck screens' sheets came out of `screens.css` whole: the five together hold exactly the
 * rules it held (`screens-split.fixture.json`, recorded once from it), each new sheet holds only
 * its own block's rules, and no selector sets one property in two of them, so the order the four
 * components load them in cannot change a winner among them. Each is imported by the component
 * that draws it, and by nothing else.
 */
// @reads games/magic/ui/src/screens/*.tsx
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withoutComments } from '@hadoku/game-ui/css-source.testing.ts';

import { uiFiles, uiPath } from '../ui-sources.testing.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Each new sheet, the component that imports it, and the blocks its rules may claim. */
const SPLIT = [
  { sheet: 'deckChooser.css', by: 'deckChooser.tsx', blocks: ['deckpick'] },
  { sheet: 'DeckFilterBar.css', by: 'DeckFilterBar.tsx', blocks: ['deckfilter'] },
  { sheet: 'DeckStyleTag.css', by: 'DeckStyleTag.tsx', blocks: ['decktag'] },
  { sheet: 'DeckPeek.css', by: 'DeckPeek.tsx', blocks: ['peek', 'peek-host'] },
];
const SHEETS = ['screens.css', ...SPLIT.map((s) => s.sheet)];

interface Rule {
  context: string;
  selector: string;
  declarations: string[];
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** A sheet's rules: the at-rules around each, its selector list and its declarations, as written. */
function rulesOf(css: string): Rule[] {
  const out: Rule[] = [];
  const open: string[] = [];
  let text = '';
  for (const ch of withoutComments(css)) {
    if (ch === '{') {
      open.push(squash(text.split(';').pop()!));
      text = '';
    } else if (ch === '}') {
      const selector = open.pop()!;
      const declarations = text.split(';').map((d) => squash(d).replace(/\s*:\s*/, ': ')).filter((d) => d !== '');
      if (declarations.length > 0) out.push({ context: open.join(' / '), selector: selector.split(/\s*,\s*(?![^(]*\))/).join(', '), declarations });
      text = '';
    } else text += ch;
  }
  return out;
}

const rules = (sheet: string): Rule[] => rulesOf(readFileSync(resolve(HERE, sheet), 'utf8'));
const blockOf = (cls: string): string => cls.split(/__|--/)[0]!;

describe("the deck screens' sheets", () => {
  it('hold, together, exactly the rules screens.css held', () => {
    const key = (r: Rule): string => JSON.stringify([r.context, r.selector, r.declarations]);
    const recorded = JSON.parse(readFileSync(resolve(HERE, 'screens-split.fixture.json'), 'utf8')) as Rule[];
    expect(SHEETS.flatMap(rules).map(key).sort()).toEqual(recorded.map(key).sort());
  });

  it("each hold only their own block's rules", () => {
    const strays = SPLIT.flatMap(({ sheet, blocks }) =>
      rules(sheet).flatMap((r) => {
        const frames = /^@keyframes (\S+)/.exec(r.context.split(' / ').pop() ?? '');
        if (frames) return blocks.some((b) => frames[1]!.startsWith(`${b}-`)) ? [] : [`${sheet}: ${r.context}`];
        return r.selector.split(', ').flatMap((part) => {
          const first = /\.(-?[_a-zA-Z][\w-]*)/.exec(part.replace(/\[[^\]]*\]/g, ''))?.[1];
          return first !== undefined && blocks.includes(blockOf(first)) ? [] : [`${sheet}: ${part}`];
        });
      }),
    );
    expect(strays).toEqual([]);
  });

  it('never set one property of one selector in two of them', () => {
    const where = new Map<string, string>();
    const twice: string[] = [];
    for (const sheet of SHEETS)
      for (const r of new Set(
        rules(sheet).flatMap((r) => r.selector.split(', ').flatMap((part) => r.declarations.map((d) => `${r.context} { ${part} { ${d.split(':')[0]} } }`))),
      )) {
        if (where.has(r)) twice.push(`${r}: ${where.get(r)} and ${sheet}`);
        where.set(r, sheet);
      }
    expect(twice).toEqual([]);
  });

  it('are each imported by the component that draws them, and by nothing else', () => {
    const modules = uiFiles((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name));
    for (const { sheet, by } of SPLIT) {
      const importers = modules.filter((m) => new RegExp(`^import ['"][^'"]*/${sheet.replace('.', '\\.')}['"];$`, 'm').test(readFileSync(m, 'utf8')));
      expect(importers.map(uiPath), sheet).toEqual([uiPath(resolve(HERE, by))]);
    }
  });
});

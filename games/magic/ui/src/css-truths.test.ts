/*
 * One copy of each keyframe. Two `@keyframes` with the same frames under two names drift apart the
 * first time one is tuned and the other is forgotten. A motion more than one Magic sheet runs lives once,
 * in `styles.css`, which every Magic entry loads. The sets below share a body on purpose, each with why;
 * any other shared body is a copy.
 */
// @reads games/magic/ui/src/ apps/ui/src/ packages/ui-shell/src/ packages/game-ui/src/
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { uiPath, uiSheets } from './ui-sources.testing.ts';

/** Names that share one body on purpose, each set exactly as it is found, with why. */
const SHARED: readonly { names: readonly string[]; why: string }[] = [
  { names: ['deck-editor-land-a', 'deck-editor-land-b'], why: 'a landing restarts by swapping between the two names' },
  { names: ['card-refused-odd', 'card-refused-even'], why: 'a refusal restarts by swapping between the two names' },
  { names: ['board-number-fade', 'pt-glint-fade'], why: 'the stage tracks each by its prefix (`board-number-`) or sheet' },
  { names: ['placed-countered-fade', 'deckpick-out', 'reveal-out'], why: 'the stage tracks `placed-` by prefix; `reveal-out` is ui-shell’s, which a Magic page does not always load' },
  { names: ['placed-crack-draw', 'board-entry-crack'], why: 'the stage tracks `placed-` by prefix' },
  { names: ['ghost-breathe', 'draft-ghost-breathe'], why: 'one side is ui-shell’s `reveal.css`, which the draft does not always load' },
  { names: ['fade-in', 'reveal-in'], why: '`reveal-in` is ui-shell’s, which a Magic page does not always load' },
  { names: ['match-clock-grace', 'podium-glow'], why: 'a clock’s grace and the podium’s glow, merged with the clock’s own work' },
];

/** Every `@keyframes` block across the sheets, by its frames with comments and whitespace taken out. */
function bodies(files: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of files) {
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      let i = m.index + m[0].length;
      for (let depth = 1; depth > 0; i += 1) depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
      const body = text.slice(m.index + m[0].length, i - 1).replace(/\s+/g, '');
      out.set(body, [...(out.get(body) ?? []), `${m[1]!} (${uiPath(file)})`]);
    }
  }
  return out;
}

const key = (names: readonly string[]): string => [...names].sort().join(' ');

describe('a keyframe body is written once', () => {
  const groups = [...bodies(uiSheets()).values()].filter((names) => names.length > 1);
  const found = groups.map((names) => key(names.map((n) => n.split(' ')[0]!)));
  const listed = new Set(SHARED.map((s) => key(s.names)));

  it('no two keyframes share a body, but the sets listed with why', () => {
    const copies = groups.filter((_, n) => !listed.has(found[n]!)).map((names) => names.join(' ≡ '));
    expect(copies, 'one copy, run by every sheet that names it (a motion several Magic sheets run goes in `styles.css`)').toEqual([]);
  });

  it('every set listed is still found as it is written', () => {
    expect([...listed].filter((names) => !found.includes(names))).toEqual([]);
  });
});

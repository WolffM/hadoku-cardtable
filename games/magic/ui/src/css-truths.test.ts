/*
 * One copy of each keyframe. Two `@keyframes` with the same frames under two names drift apart the
 * first time one is tuned and the other is forgotten. A motion more than one Magic sheet runs lives once,
 * in `styles.css`, which every Magic entry loads. The sets below share a body on purpose, each with why;
 * any other shared body is a copy.
 *
 * The same holds for the board's and cards' sheets: a look several rules share is written once, a
 * token is declared beside the tokens it reads, and a value is not dressed as a token nothing declares.
 */
// @reads games/magic/ui/src/ apps/ui/src/ packages/ui-shell/src/ packages/game-ui/src/
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { readSheet, withoutComments } from '@hadoku/game-ui/css-source.testing.ts';

import { HOUSE_CURVE } from './play/lift.ts';
import { uiPath, uiSheets } from './ui-sources.testing.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Names that share one body on purpose, each set exactly as it is found, with why. */
const SHARED: readonly { names: readonly string[]; why: string }[] = [
  { names: ['board-number-fade', 'pt-glint-fade'], why: 'the stage tracks each by its prefix (`board-number-`) or sheet' },
  { names: ['placed-countered-fade', 'deckpick-out', 'reveal-out'], why: 'the stage tracks `placed-` by prefix; `reveal-out` is ui-shell’s, which a Magic page does not always load' },
  { names: ['placed-crack-draw', 'board-entry-crack'], why: 'the stage tracks `placed-` by prefix' },
  { names: ['ghost-breathe', 'draft-ghost-breathe'], why: 'one side is ui-shell’s `reveal.css`, which the draft does not always load' },
  { names: ['fade-in', 'reveal-in'], why: '`reveal-in` is ui-shell’s, which a Magic page does not always load' },
];

/** Every `@keyframes` block across the sheets, by its frames with comments and whitespace taken out. */
function bodies(files: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of files) {
    const text = withoutComments(readFileSync(file, 'utf8'));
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

/** The house glide, as `play/lift.ts`'s `HOUSE_CURVE` writes it for script. */
const HOUSE = 'cubic-bezier(0.3, 0.7, 0.3, 1)';

/** What eases by the house curve in each sheet that runs it, in the order the sheet writes them: a property or an animation. */
const HOUSE_EASED: Record<string, readonly string[]> = {
  'play/live/gestures/gestures.css': ['left', 'top', 'left', 'top', 'width', 'height'],
  'play/live/placed.css': ['translate', 'stack-settle'],
  'play/live/presence.css': ['left', 'top'],
  'play/live/coin-toss.css': ['coin-toss-flip'],
  'screens/gauntlet/gauntlet.css': ['title-land', 'gauntlet-deal'],
  'screens/pod/FaceOff.css': ['title-land'],
  'screens/pod/PodPodium.css': ['podium-rise'],
};

describe('the house curve', () => {
  it('each house-curve declaration eases by it, written as the curve or as `--ease-house`, which `styles.css` declares as the curve', () => {
    const token = /--ease-house\s*:\s*([^;]+);/.exec(withoutComments(readSheet(HERE, 'styles.css')))?.[1]?.trim();
    const eased = (sheet: string): string[] =>
      [...withoutComments(readSheet(HERE, sheet)).matchAll(/([\w-]+)\s+(?:var\([^)]*\)|[\d.]+m?s)\s+(cubic-bezier\(0\.3, 0\.7, 0\.3, 1\)|var\(--ease-house\))/g)].map(
        ([, what, ease]) => `${what!} ${ease === 'var(--ease-house)' ? String(token) : ease!}`,
      );
    const sheets = Object.keys(HOUSE_EASED);
    expect(sheets.map((sheet) => [sheet, eased(sheet)])).toEqual(sheets.map((sheet) => [sheet, HOUSE_EASED[sheet]!.map((what) => `${what} ${HOUSE}`)]));
  });

  it("`--ease-house` is `play/lift.ts`'s `HOUSE_CURVE`, the copy script eases by", () => {
    expect(/--ease-house\s*:\s*([^;]+);/.exec(withoutComments(readSheet(HERE, 'styles.css')))?.[1]?.trim()).toBe(HOUSE_CURVE);
  });

  it('no sheet writes the curve itself but the token that names it', () => {
    const written = uiSheets().flatMap((f) =>
      withoutComments(readFileSync(f, 'utf8'), { keepLines: true })
        .split('\n')
        .flatMap((line, i) => (line.includes(HOUSE) ? [`${uiPath(f)}:${String(i + 1)}: ${line.trim()}`] : [])),
    );
    const token = (w: string): boolean => w.startsWith('games/magic/ui/src/styles.css:') && w.endsWith(`: --ease-house: ${HOUSE};`);
    expect(written.filter((w) => !token(w)), 'every other easing reads `var(--ease-house)`').toEqual([]);
    expect(written.filter(token), 'the token itself').toHaveLength(1);
  });
});

interface Rule {
  context: string;
  selector: string;
  declarations: string[];
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** A sheet's rules outside `@keyframes`: the at-rules around each, its selector and its declarations. */
function rulesOf(sheet: string): Rule[] {
  const out: Rule[] = [];
  const open: string[] = [];
  let text = '';
  for (const ch of withoutComments(readSheet(HERE, sheet))) {
    if (ch === '{') {
      open.push(squash(text.split(';').pop()!));
      text = '';
    } else if (ch === '}') {
      const selector = open.pop()!;
      const declarations = text.split(';').map((d) => squash(d).replace(/\s*:\s*/, ': ')).filter((d) => d !== '');
      if (declarations.length > 0 && !open.some((c) => c.startsWith('@keyframes'))) out.push({ context: open.join(' / '), selector, declarations });
      text = '';
    } else text += ch;
  }
  return out;
}

/** The board's and cards' sheets, from this directory. */
const TABLE_SHEETS = ['play/board.css', 'play/card.css', 'play/card-badges.css', 'play/face.css', 'screens/screens.css'];

/** A rule whose selector names `cls` itself, not a longer class it begins (`__counter`, not `__counters`). */
const names = (rule: Rule, cls: string): boolean => new RegExp(`\\.${cls}(?![\\w-])`).test(rule.selector);

/** The rules in `card-badges.css` that name one of `classes` and write `declaration`. */
const writers = (classes: readonly string[], declaration: string): string[] =>
  rulesOf('play/card-badges.css')
    .filter((r) => classes.some((c) => names(r, c)) && r.declarations.includes(declaration))
    .map((r) => r.selector);

describe("the board's and cards' sheets write a thing once", () => {
  it('no sheet reads `--focus-dim`, which no sheet declares', () => {
    expect(uiSheets().filter((f) => readFileSync(f, 'utf8').includes('--focus-dim')).map(uiPath)).toEqual([]);
  });

  it('`--can-act-glow` is declared once, in `styles.css` beside the theme tokens it mixes', () => {
    const declared = uiSheets().flatMap((f) => (readFileSync(f, 'utf8').match(/--can-act-glow\s*:/g) ?? []).map(() => uiPath(f)));
    expect(declared).toEqual(['games/magic/ui/src/styles.css']);
  });

  it('`screens.css` has no `.lobby__card > .pill` rule: no pill is drawn as a lobby card\'s child', () => {
    expect(rulesOf('screens/screens.css').filter((r) => r.selector.split(/\s*,\s*/).includes('.lobby__card > .pill'))).toEqual([]);
  });

  it('no two rules in one of these sheets write the same three or more declarations', () => {
    const copies = TABLE_SHEETS.flatMap((sheet) => {
      const by = new Map<string, string[]>();
      for (const r of rulesOf(sheet)) {
        const set = [...new Set(r.declarations)].sort();
        if (set.length < 3) continue;
        const key = JSON.stringify([r.context, set]);
        by.set(key, [...(by.get(key) ?? []), r.selector]);
      }
      return [...by.values()].filter((sels) => sels.length > 1).map((sels) => `${sheet}: ${sels.join(' ≡ ')}`);
    });
    expect(copies, 'one rule, its selectors listed together').toEqual([]);
  });

  it("`card-badges.css` writes the badges' capsule look once", () => {
    const badges = ['board-card__counter', 'board-card__tag', 'board-card__cost'];
    const capsule = ['background: var(--bg-raised)', 'border: 1px solid var(--line)', 'border-radius: 999px', 'color: var(--ink)', 'font-weight: 700'];
    expect(capsule.map((d) => [d, writers(badges, d)])).toEqual(capsule.map((d) => [d, [badges.map((b) => `.${b}`).join(', ')]]));
  });

  it("`card-badges.css` writes the badge rails' block once", () => {
    const rails = ['board-card__marks', 'board-card__counters', 'board-card__tags', 'board-card__relations'];
    const rail = [
      'position: absolute',
      'z-index: var(--z-card-badge, 1)',
      'display: flex',
      'gap: 2px',
      'margin: 0',
      'padding: 0',
      'list-style: none',
      'pointer-events: none',
    ];
    expect(rail.map((d) => [d, writers(rails, d)])).toEqual(rail.map((d) => [d, [rails.map((r) => `.${r}`).join(', ')]]));
  });
});

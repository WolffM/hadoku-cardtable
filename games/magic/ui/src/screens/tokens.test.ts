/*
 * Wave 31 P4 guard: the chrome's dim and faint ink are legible in EVERY theme
 * `@wolffm/themes` ships. `--ink-faint` first aliased `--color-text-tertiary`,
 * which is cyan in ocean-light (2.6:1 on white; the e2e measured 2.77).
 * Reads the real theme stylesheet and the real `styles.css`; nothing is restated.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { declarations, withoutComments } from '@hadoku/game-ui/css-source.testing.ts';

import { uiPath, uiSheets } from '../ui-sources.testing.ts';

type Rgb = [number, number, number];

// @reads games/magic/ui/src/*.css apps/ui/src/*.css packages/ui-shell/src/*.css packages/game-ui/src/*.css
const themeCss = readFileSync(new URL('../../node_modules/@wolffm/themes/src/style.css', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const ownCss = readFileSync(new URL('../styles.css', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
/** The draft table's sheets: the global one, and the draft screen's and its cards' own. */
const draftCss = ['../styles.css', '../components/draft.css', '../components/CardTile.css', '../components/CardPile.css'].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8'));

function hex(v: string | undefined): Rgb | null {
  if (v === undefined) return null;
  const t = v.trim();
  if (t === 'white') return [255, 255, 255];
  if (t === 'black') return [0, 0, 0];
  const m = /^#([0-9a-f]{6})$/i.exec(t);
  if (m === null) return null;
  const h = m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}
/** A theme colour as written: `#rrggbb` or `rgba(r, g, b, a)`; an alpha is composited over `over`. */
function paint(v: string | undefined, over: Rgb): Rgb | null {
  const a = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec((v ?? '').trim());
  if (a === null) return hex(v);
  const alpha = Number(a[4]);
  return [1, 2, 3].map((i) => Number(a[i]) * alpha + over[i - 1] * (1 - alpha)) as Rgb;
}
const channel = (x: number): number => (x / 255 <= 0.03928 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4);
const lum = (c: Rgb): number => 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
const contrast = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** The theme tokens `--name` reads, in order: `var(--color-a, var(--color-b, #fallback))` → ['a', 'b']. */
function tokensOf(token: string): string[] | null {
  const m = new RegExp(`--${token}:\\s*(var\\(--color-[^;]+);`).exec(ownCss);
  return m === null ? null : [...m[1].matchAll(/--color-([a-z-]+)/g)].map((x) => x[1]);
}

const themes: { name: string; bg: Rgb; card: Rgb; vars: Record<string, string> }[] = [];
for (const m of themeCss.matchAll(/^([^\n{}/]+(?:,\n[^\n{}/]+)*)\{\n([\s\S]*?)^\}/gm)) {
  const v = Object.fromEntries([...m[2].matchAll(/--color-([a-z-]+):\s*([^;]+);/g)].map((x) => [x[1], x[2]]));
  const [bg, card] = [hex(v.bg), hex(v['bg-card'])];
  if (bg === null || card === null || hex(v.text) === null) continue;
  const name = /data-theme='([a-z-]+)'/.exec(m[1])?.[1] ?? 'light';
  themes.push({ name, bg, card, vars: v });
}

describe('the chrome’s dim and faint ink', () => {
  it('alias the theme’s text tokens, and never the accent-tinted tertiary one', () => {
    for (const token of ['ink-dim', 'ink-faint']) {
      const names = tokensOf(token);
      expect(names, token).not.toBeNull();
      expect(names, token).not.toContain('text-tertiary');
      expect(names, token).not.toContain('text-muted');
    }
  });

  it('read the stylesheet of every theme', () => {
    expect(themes.length).toBeGreaterThanOrEqual(16);
    expect(themes.map((t) => t.name)).toContain('ocean-light');
  });

  it('clear 4.5:1 on the page and on a card in every theme', () => {
    const worst: string[] = [];
    for (const token of ['ink-dim', 'ink-faint']) {
      const names = tokensOf(token) ?? [];
      for (const t of themes) {
        // What the browser resolves: the first token the theme defines.
        const ink = paint(t.vars[names.find((n) => t.vars[n] !== undefined) ?? ''], t.bg);
        if (ink === null) {
          worst.push(`${token} in ${t.name}: resolves to nothing the theme defines`);
          continue;
        }
        const c = Math.min(contrast(ink, t.bg), contrast(ink, t.card));
        if (c < 4.5) worst.push(`${token} in ${t.name}: ${c.toFixed(2)}`);
      }
    }
    expect(worst).toEqual([]);
  });
});

/*
 * Wave 32 (a w31 leftover): `--accent` as TEXT was 1.56:1 in izakaya-light and
 * 2.28:1 in ocean-light. `--accent-ink` is the text token; `--accent` stays the
 * fill. The mix is computed the way `color-mix(in srgb, …)` does it: per channel
 * in gamma space.
 */
describe('the accent as text', () => {
  const mixOf = /--accent-ink:\s*color-mix\(in srgb,\s*var\(--accent\)\s*(\d+)%,\s*var\(--ink\)\)/.exec(ownCss);
  const share = mixOf === null ? 1 : Number(mixOf[1]) / 100;

  it('is a mix toward the ink, and the fill token is still the theme primary', () => {
    expect(mixOf).not.toBeNull();
    expect(ownCss).toMatch(/--accent:\s*var\(--color-primary\);/);
  });

  it('clears 4.5:1 on the page and on a card in every theme (the old accent did not)', () => {
    const failures: string[] = [];
    let oldWorst = Infinity;
    for (const t of themes) {
      const primary = hex(t.vars.primary);
      const ink = hex(t.vars.text);
      if (primary === null || ink === null) continue;
      const mixed = primary.map((c, i) => Math.round(c * share + ink[i] * (1 - share))) as Rgb;
      const c = Math.min(contrast(mixed, t.bg), contrast(mixed, t.card));
      oldWorst = Math.min(oldWorst, contrast(primary, t.bg), contrast(primary, t.card));
      if (c < 4.5) failures.push(`${t.name}: ${c.toFixed(2)}`);
    }
    expect(failures).toEqual([]);
    // The reason the token exists: the raw accent is under 3:1 somewhere.
    expect(oldWorst).toBeLessThan(3);
  });

  it('is what the draft table draws glyphs with: no `color: var(--accent)` left in its sheets', () => {
    for (const css of draftCss) expect(css).not.toMatch(/(^|[^-])color:\s*var\(--accent\)/m);
  });
});

/*
 * The viewer's edge light on their own turn (`board.css`, the operator 2026-10-14) is a line: a
 * non-text mark, so it must clear 3:1 against the seat it is drawn on (`--bg-raised`, the
 * theme's card colour) in every theme. It is the theme's success, the viewer's colour (the
 * operator 2026-10-24); the raw colour does not clear it everywhere, so it is mixed toward the ink.
 */
describe('the turn’s edge light', () => {
  const mixOf = /--turn-edge:\s*color-mix\(in srgb,\s*var\(--success\)\s*(\d+)%,\s*var\(--ink\)\)/.exec(ownCss);
  const share = mixOf === null ? 1 : Number(mixOf[1]) / 100;

  it('is the success colour mixed toward the ink', () => {
    expect(mixOf).not.toBeNull();
  });

  it('clears 3:1 on the seat in every theme', () => {
    const failures: string[] = [];
    for (const t of themes) {
      const primary = hex(t.vars.success);
      const ink = hex(t.vars.text);
      if (primary === null || ink === null) continue;
      const mixed = primary.map((c, i) => Math.round(c * share + ink[i] * (1 - share))) as Rgb;
      const c = contrast(mixed, t.card);
      if (c < 3) failures.push(`${t.name}: ${c.toFixed(2)}`);
    }
    expect(failures).toEqual([]);
  });
});

/*
 * 2026-10-06: the board borrowed the colour-pie's red, green and blue for
 * damage, a life gain and a buffed number. They are the theme's danger, success
 * and primary now, and as TEXT each is a mix toward the ink, like the accent.
 */
describe('danger and success as text', () => {
  const inks = [
    { token: 'danger', theme: 'danger' },
    { token: 'success', theme: 'success' },
  ];
  /** The lowest contrast, on the page or on a card in any theme, of the theme's `theme` fill at `s` mixed toward the ink. */
  const worstAt = (theme: string, s: number): number => {
    let worst = Infinity;
    for (const t of themes) {
      const fill = hex(t.vars[theme]);
      const ink = hex(t.vars.text);
      if (fill === null || ink === null) continue;
      const mixed = fill.map((c, i) => Math.round(c * s + ink[i] * (1 - s))) as Rgb;
      worst = Math.min(worst, contrast(mixed, t.bg), contrast(mixed, t.card));
    }
    return worst;
  };

  for (const { token, theme } of inks) {
    const mixOf = new RegExp(`--${token}-ink:\\s*color-mix\\(in srgb,\\s*var\\(--${token}\\)\\s*(\\d+)%,\\s*var\\(--ink\\)\\)`).exec(ownCss);
    const share = mixOf === null ? 1 : Number(mixOf[1]) / 100;

    it(`--${token} is the theme's own, and --${token}-ink clears 4.5:1 on the page and on a card in every theme`, () => {
      expect(ownCss).toContain(`--${token}: var(--color-${theme});`);
      expect(mixOf).not.toBeNull();
      expect(worstAt(theme, share)).toBeGreaterThanOrEqual(4.5);
      // The reason the ink token exists: the raw fill does not.
      expect(worstAt(theme, 1)).toBeLessThan(3);
    });
  }

  // The kit draws every game's error line, and a game has the theme's tokens and nothing else: its default ink is the same mix, in them.
  it('the kit’s error line is the danger mixed toward the text, and clears 4.5:1 on the page and on a card in every theme', () => {
    const chromeCss = readFileSync(new URL('../../../../../packages/ui-shell/src/chrome/chrome.css', import.meta.url), 'utf8');
    const color = /color:\s*var\(--ct-error-ink,\s*(.+)\);$/.exec(declarations(chromeCss, '.ct-error'))?.[1];
    const mix = /^color-mix\(in srgb,\s*var\(--color-danger\)\s*(\d+)%,\s*var\(--color-text\)\)$/.exec(color ?? '');
    const share = color === 'var(--color-danger)' ? 1 : Number(mix?.[1]) / 100;
    expect(worstAt('danger', share), `.ct-error's default ink, ${color}`).toBeGreaterThanOrEqual(4.5);
  });

  it('nothing on the board says danger, success or emphasis in a colour-pie hue any more', () => {
    const play = ['../play/card.css', '../play/card-badges.css', '../play/face.css', '../play/prompts/ConfirmPrompt.css', '../play/live/live.css', '../play/live/series/result.css', '../play/live/phase-rail.css', '../play/live/action-bar.css', '../play/live/gestures/gestures.css'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8'));
    for (const css of play) expect(css).not.toMatch(/var\(--c-(red|green|blue|white|black)\)/);
    // The board's sheets keep them for exactly one thing, the mana pool's pips (`seat.css`), which ARE the colour pie.
    const board = ['board.css', 'seat.css', 'zones.css'].map((f) => readFileSync(new URL(`../play/${f}`, import.meta.url), 'utf8')).join('\n');
    for (const rule of board.matchAll(/([^{}]+)\{[^{}]*var\(--c-(?:red|green|blue|white|black)\)[^{}]*\}/g)) {
      expect(rule[1], 'a colour-pie hue outside the mana pool').toMatch(/seat__mana-pip/);
    }
  });
});

/*
 * A card whose condition is on glows in `--condition` (the warning pulled toward the danger), and
 * the ability word it lights is `--condition-ink`, a mix of that toward the ink.
 */
describe('the condition glow and its ink', () => {
  const fillOf = /--condition:\s*color-mix\(in srgb,\s*var\(--warn\)\s*(\d+)%,\s*var\(--danger\)\)/.exec(ownCss);
  const inkOf = /--condition-ink:\s*color-mix\(in srgb,\s*var\(--condition\)\s*(\d+)%,\s*var\(--ink\)\)/.exec(ownCss);

  it('is the warning toward the danger, and its ink clears 4.5:1 on the page and on a card in every theme', () => {
    expect(fillOf).not.toBeNull();
    expect(inkOf).not.toBeNull();
    const [warnShare, inkShare] = [Number(fillOf![1]) / 100, Number(inkOf![1]) / 100];
    const mix = (a: Rgb, b: Rgb, s: number): Rgb => a.map((c, i) => Math.round(c * s + b[i]! * (1 - s))) as Rgb;
    let worst = Infinity;
    for (const t of themes) {
      const [warning, danger, ink] = [hex(t.vars.warning), hex(t.vars.danger), hex(t.vars.text)];
      expect(warning, `${t.name} defines a warning`).not.toBeNull();
      expect(danger, `${t.name} defines a danger`).not.toBeNull();
      const text = mix(mix(warning!, danger!, warnShare), ink!, inkShare);
      worst = Math.min(worst, contrast(text, t.bg), contrast(text, t.card));
    }
    expect(worst).toBeGreaterThanOrEqual(4.5);
  });
});

/** Every stylesheet the UI owns, by path from the repo root; the vendored symbol fonts' sheets are third-party. */
const root = new URL('../../../../../', import.meta.url);
const sheets: string[] = uiSheets(['symbols']).map(uiPath);

describe('the stacking scale (wave 32 shape 2)', () => {
  it('declares the layers on :root, in order', () => {
    const z = (n: string): number => Number(new RegExp(`--z-${n}:\\s*(\\d+);`).exec(ownCss)?.[1] ?? Number.NaN);
    expect([z('board'), z('card-badge'), z('overlay'), z('popover'), z('modal'), z('zoom')]).toEqual([0, 1, 20, 40, 50, 60]);
  });

  it('every stacking order the app’s sheets write is a layer, and only a small local order is a bare number', () => {
    const found: string[] = [];
    for (const rel of sheets) {
      for (const m of readFileSync(new URL(rel, root), 'utf8').matchAll(/z-index:\s*(\d+)/g)) if (Number(m[1]) > 9) found.push(`${rel}: z-index ${m[1]}`);
    }
    expect(found).toEqual([]);
  });
});

/*
 * The operator, 2026-10-10: "do not use hardcoded colors, that is forbidden.
 * use a color from the theme system". Every stylesheet the app owns, comments
 * aside, holds no literal colour — not even as a `var()` fallback, which paints
 * its literal the moment a token is missing. The exceptions are two palettes
 * in `styles.css` that no theme has a token for: the colour pie (a card's
 * colour identity) and Discord's own colours (the front page's chat card is a
 * picture of Discord, the operator 2026-10-28). The vendored symbol fonts' sheets are third-party.
 */
describe('no hardcoded colours', () => {
  // A relative colour derived from a token (`oklch(from var(--bg) …)`) is the theme's own colour, not a literal.
  const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\((?!from\s+var\()|(?<![-\w])(?:white|black|red|blue|green|gray|grey|silver)(?![-\w])/i;
  const PALETTE = /^\s*--(?:c-(?:white|blue|black|red|green|generic)|discord-[a-z0-9-]+):\s*#[0-9a-f]{6};\s*$/i;

  it('finds the app’s stylesheets', () => {
    expect(sheets).toContain('games/magic/ui/src/styles.css');
    expect(sheets).toContain('packages/game-ui/src/settings/settings.css');
    expect(sheets).toContain('packages/ui-shell/src/chrome/chrome.css');
  });

  it('no stylesheet writes a literal colour, outside the colour-pie and Discord palettes', () => {
    const found: string[] = [];
    for (const rel of sheets) {
      const css = withoutComments(readFileSync(new URL(rel, root), 'utf8'), { keepLines: true });
      css.split('\n').forEach((line, i) => {
        if (LITERAL.test(line) && !(rel === 'games/magic/ui/src/styles.css' && PALETTE.test(line))) found.push(`${rel}:${String(i + 1)}: ${line.trim()}`);
      });
    }
    expect(found).toEqual([]);
  });

  // Magic's own sheets only: the aliases are `styles.css`'s, and a platform package's sheet is drawn
  // by games that have none of them, so it reads the theme's own tokens (game-ui's `front/paint.test.ts`
  // holds its front page and seat sheets to that).
  it('a state colour is read through its alias (`--success`, `--danger`, `--warn` and their pairings), never the theme’s own name, outside the two global sheets', () => {
    const found: string[] = [];
    for (const rel of sheets) {
      if (rel === 'games/magic/ui/src/styles.css' || rel.startsWith('packages/')) continue;
      for (const m of readFileSync(new URL(rel, root), 'utf8').matchAll(/var\(--color-(?:on-)?(?:success|danger|warning)[a-z-]*\)/g)) found.push(`${rel}: ${m[0]}`);
    }
    expect(found).toEqual([]);
  });

  it('every theme defines every colour token the stylesheets read, so nothing resolves to nothing', () => {
    const used = new Set<string>();
    for (const rel of sheets) for (const m of readFileSync(new URL(rel, root), 'utf8').matchAll(/var\(--color-([a-z-]+)\)/g)) used.add(m[1]);
    const missing: string[] = [];
    for (const t of themes) for (const name of used) if (t.vars[name] === undefined) missing.push(`${t.name}: --color-${name}`);
    expect(used.size).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });
});

/*
 * A filled control's ink (the operator, 2026-11-04, on the phone card view's Cast: "white text inside a
 * light color button. classic theme layering mistake ... buttons are intentionally light colored so need
 * black text"). Every theme pairs each fill with its own ink (`--color-on-primary` with
 * `--color-primary`, and so on); the page's text, or the accent mixed toward it, is not that ink.
 */
describe('a filled control’s ink', () => {
  const FILLS: Record<string, readonly string[]> = {
    'accent': ['on-accent', 'color-on-primary'],
    'color-primary': ['on-accent', 'color-on-primary'],
    'success': ['on-success'],
    'danger': ['on-danger'],
  };

  it('a rule that fills with a theme colour draws its text and glyphs in that fill’s own ink, nothing else', () => {
    const found: string[] = [];
    for (const rel of sheets) {
      const css = withoutComments(readFileSync(new URL(rel, root), 'utf8'));
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const fill = /(?:^|;|\s)background(?:-color)?:\s*var\(--([a-z-]+)\)\s*;/.exec(m[2]!)?.[1];
        const inks = fill === undefined ? undefined : FILLS[fill];
        if (inks === undefined) continue;
        for (const ink of m[2]!.matchAll(/(?:^|;|\s)(?:color|fill):\s*([^;]+);/g)) {
          const token = /^var\(--([a-z-]+)\)$/.exec(ink[1]!.trim())?.[1];
          if (token === undefined || !inks.includes(token)) found.push(`${rel}: ${m[1]!.trim().slice(0, 70)} fills --${fill} and inks ${ink[1]!.trim()}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it('each fill and its own ink clear 4.5:1 in every theme', () => {
    const low: string[] = [];
    for (const t of themes)
      for (const [fill, ink] of [
        ['primary', 'on-primary'],
        ['success', 'on-success'],
        ['danger', 'on-danger'],
      ] as const) {
        const f = paint(t.vars[fill], t.bg);
        const i = f === null ? null : paint(t.vars[ink], f);
        if (f === null || i === null) low.push(`${t.name}: --color-${fill}/--color-${ink} unreadable`);
        else if (contrast(f, i) < 4.5) low.push(`${t.name}: --color-${ink} on --color-${fill} is ${contrast(f, i).toFixed(2)}:1`);
      }
    expect(themes.length).toBeGreaterThan(10);
    expect(low).toEqual([]);
  });
});

/*
 * The board's arrows (`play/live/gestures/arrow.css`). The theme's colours alone fall under 3:1 on
 * the board in most light themes (izakaya-light's success is 1.06:1), so every arrow is its own
 * colour inside a rim: that colour mixed toward the theme's ink. The rim must clear 3:1 on the
 * page and the battlefield in every theme, for every colour an arrow is drawn in, at the largest
 * share of the arrow's own hue that still does.
 */
describe('the arrow rim', () => {
  const arrowCss = readFileSync(new URL('../play/live/gestures/arrow.css', import.meta.url), 'utf8');
  const share = /--arrow-rim:\s*color-mix\(in srgb,\s*var\(--arrow-ink\)\s*(\d+)%,\s*var\(--ink\)\);/.exec(arrowCss);
  const mix = (a: Rgb, b: Rgb, s: number): Rgb => a.map((c, i) => Math.round(c * s + b[i]! * (1 - s))) as Rgb;
  const worstAt = (s: number): { worst: number; failing: string[] } => {
    const failing: string[] = [];
    let worst = Infinity;
    for (const t of themes) {
      const ink = hex(t.vars.text)!;
      for (const name of ['primary', 'danger', 'success', 'warning']) {
        const colour = hex(t.vars[name]);
        expect(colour, `${t.name} defines --color-${name}`).not.toBeNull();
        const rim = mix(colour!, ink, s);
        const edge = Math.min(contrast(rim, t.bg), contrast(rim, t.card));
        worst = Math.min(worst, edge);
        if (edge < 3) failing.push(`${t.name} ${name}: ${edge.toFixed(2)}`);
      }
    }
    return { worst, failing };
  };

  it('is the arrow’s colour mixed toward the theme’s ink', () => {
    expect(share, 'arrow.css declares --arrow-rim in the measured shape').not.toBeNull();
  });

  it('clears 3:1 on the page and the battlefield, in every theme, for every arrow colour', () => {
    expect(worstAt(Number(share![1]) / 100).failing).toEqual([]);
  });

  it('keeps as much of the arrow’s hue as that allows: five points more and some theme fails', () => {
    expect(worstAt((Number(share![1]) + 5) / 100).worst).toBeLessThan(3);
  });

  it('is needed: the theme colours alone are all but invisible on some board', () => {
    expect(Math.min(...themes.map((t) => contrast(hex(t.vars.success)!, t.card)))).toBeLessThan(1.5);
  });
});

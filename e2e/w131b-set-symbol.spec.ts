/**
 * Wave 131 §B, #30 — after Draft Major #1 the operator: the set symbol beside the 3-letter set code
 * is not centred on it, nor on the same line. `SetSymbol` (`components/ManaPip.tsx`) wrapped Keyrune's
 * glyph and the code in a `.setsym` no sheet styled, and Keyrune's `.ss` is `vertical-align: middle`
 * beside baseline text: the glyph sat about a pixel and a half under the code's middle, touching it.
 *
 * Measured on the real draft screen (`apps/ui/src/fit/pod.html`), whose pack tiles print their set
 * line: every `.setsym` there, its glyph's middle against its code's, and the gap between them.
 * `[w131b-setsym]` lines are the evidence, before and after.
 */
import { expect, test } from '@playwright/test';

import { serveFitPages, type FitPages } from './fit-pages.ts';

test.use({ viewport: { width: 1280, height: 800 } });

let fit: FitPages | null = null;

test.beforeAll(async () => {
  fit = await serveFitPages();
});

test.afterAll(async () => {
  await fit?.close();
});

test('#30: a set symbol sits centred beside its code, on the same line, never touching it', async ({ page }) => {
  await page.goto(`${fit!.base}src/fit/pod.html?n=4`);
  const symbols = page.locator('.setsym');
  await expect(symbols.first()).toBeVisible();
  const measured = await symbols.evaluateAll((els) =>
    els.flatMap((el) => {
      const glyph = el.querySelector('.ss')?.getBoundingClientRect();
      const code = el.querySelector('.setsym__code')?.getBoundingClientRect();
      if (glyph === undefined || code === undefined || glyph.width === 0 || code.width === 0) return [];
      return [{ set: el.getAttribute('data-set') ?? '', off: glyph.top + glyph.height / 2 - (code.top + code.height / 2), gap: code.left - glyph.right, lines: Math.abs(glyph.top - code.top) < code.height ? 1 : 2 }];
    }),
  );
  console.log(`[w131b-setsym] ${measured.length} drawn; worst off-centre ${Math.max(...measured.map((m) => Math.abs(m.off))).toFixed(2)}px, least gap ${Math.min(...measured.map((m) => m.gap)).toFixed(2)}px`);
  expect(measured.length, 'the pack prints set symbols').toBeGreaterThan(0);
  for (const m of measured) {
    expect(Math.abs(m.off), `${m.set}: the glyph's middle is the code's`).toBeLessThan(0.5);
    expect(m.gap, `${m.set}: the glyph does not touch its code`).toBeGreaterThanOrEqual(1);
    expect(m.lines, `${m.set}: one line`).toBe(1);
  }
});

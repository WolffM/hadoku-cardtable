/**
 * `promo-valakut`'s Scapeshift, driven by alice's page from her cast to her first Valakut target question.
 */
import { expect, type Page } from '@playwright/test';

import { pressPaymentAuto, says } from './board.ts';
import { answerPrompt, pickTiles, pressIfThere, sheetTiles } from './prompts.ts';

/**
 * Pay, sacrifice all eleven lands, fetch Valakut and every Mountain, until the first Valakut target question.
 * Nothing else is answered before the search: an empty answer to the sacrifice sheet sacrifices nothing.
 * `other`'s open decision is passed on every step; `label` logs each new thing alice's bar says under that prefix.
 */
export async function searchToFirstValakutTarget(page: Page, opts: { other?: Page; label?: string } = {}): Promise<void> {
  let lastSays = '';
  let searched = false;
  await expect
    .poll(
      async () => {
        const text = await says(page);
        if (opts.label !== undefined && text !== lastSays) console.log(`[${opts.label}] alice says "${(lastSays = text).trim().slice(0, 120)}"`);
        if (/Valakut, the Molten Pinnacle/.test(text) && !/^Priority|^Do you want to deal/.test(text)) return true;
        const sheet = await sheetTiles(page);
        if (sheet.some((t) => /Valakut/.test(t.text))) {
          await pickTiles(page, [...sheet.filter((t) => /Valakut/.test(t.text)), ...sheet.filter((t) => t.text.startsWith('Mountain'))].map((t) => t.id));
          searched = true;
        } else if (sheet.length >= 11 && !searched) {
          await pickTiles(page, sheet.map((t) => t.id));
        } else if (!(await pressPaymentAuto(page))) {
          await pressIfThere(page.locator('[data-testid="prompt-confirm-yes"]:enabled'));
          if (searched) await answerPrompt(page).catch(() => null);
        }
        if (opts.other !== undefined) await pressIfThere(opts.other.locator('[data-testid="live-decision-ok"]:enabled'));
        return false;
      },
      { timeout: 120_000, intervals: [300], message: "alice's first Valakut target question is up" },
    )
    .toBe(true);
}

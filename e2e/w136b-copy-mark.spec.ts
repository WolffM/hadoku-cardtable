/**
 * Wave 136 §B, #6 — a copy wears a copy mark. A card that entered as a copy of another reads, on the
 * board, as the card it copies; `copyOfCard` (`games/magic/ui/src/play/adapter.ts`) reads Forge's
 * `Cloned`/`Cloner`/`PaperCardBackup` and `StateMarks` (`games/magic/ui/src/play/CardBadges.tsx`) draws a
 * `copy` mark whose tooltip names the card's own printed card and what it copies.
 *
 * Scenario `w136b-clone`: alice casts Clone and has it enter as a copy of her Grizzly Bears. On both
 * screens the Clone (now drawn as Grizzly Bears) wears the copy mark and the original does not, and
 * the mark's tooltip reads "Clone, copying Grizzly Bears". `[w136b-copy]` lines are the evidence.
 */
import { expect, test, type Page } from '@playwright/test';

import { makeTitled } from './play/board.ts';
import { cloneTheBears, nameOf } from './play/clone.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[w136b-copy] ${JSON.stringify({ step, data })}`);

const copyMark = (page: Page, id: number) => page.locator(`[data-board-card="${id}"] > .board-card__marks > [data-mark="copy"]`);

/** What the board's tooltip says now, or null when none is showing. */
const tip = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="board-tip"]');
    return el === null || getComputedStyle(el).visibility === 'hidden' ? null : (el.textContent ?? '').trim();
  });

forgeTest(titled('#6: a Clone that entered as a copy wears the copy mark, its original does not, and the tip names Clone'), async ({ browser, stack }) => {
  test.setTimeout(3 * 60_000);

  const { alice, bob } = await startScenarioMatch(browser, stack, 'w136b-clone');
  const { bears, clone } = await cloneTheBears(alice.page, bob.page);
  log('cards', { bears, clone });

  for (const [who, page] of [
    ['alice', alice.page],
    ['bob', bob.page],
  ] as const) {
    await expect(copyMark(page, clone), `${who}: the copy wears the copy mark`).toHaveCount(1, { timeout: 15_000 });
    await expect(copyMark(page, bears), `${who}: the original wears no copy mark`).toHaveCount(0);
    await expect(copyMark(page, clone), `${who}: the mark's tip names the printed card and what it copies`).toHaveAttribute('data-tip', 'Clone, copying Grizzly Bears');

    // Hover shows that tip in the board's tooltip. The Clone may still be flying onto the battlefield, so every
    // read rests the pointer on where the mark is now (run 46518001680: one hover at the first box read no tip).
    let seen: string | null = null;
    await expect
      .poll(
        async () => {
          const box = await copyMark(page, clone).boundingBox();
          if (box === null) return null;
          await page.mouse.move(box.x + box.width / 2 - 2, box.y + box.height / 2 - 2);
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 2 });
          return (seen = await tip(page));
        },
        { timeout: 10_000, message: `${who}: hovering the copy mark shows its tooltip` },
      )
      .toBe('Clone, copying Grizzly Bears');
    log(who, { clone: await nameOf(page, clone), bears: await nameOf(page, bears), tip: seen, originalMarks: await copyMark(page, bears).count() });
    await page.mouse.move(0, 0);
  }
});

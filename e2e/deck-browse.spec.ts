/**
 * A deck built from nothing lists the format's cards before anything is typed (the operator, 2026-12-14:
 * "it would be cool if the top list always showed something rather than only showing cards when i
 * type"): the first page shows at once, a wheel between its cards pans it and the next page arrives as it
 * nears the end, a chip narrows the list on the server rather than among what is already shown, and
 * the search box narrows it by name.
 *
 * The plain harness, over its fixture catalog (`e2e/fixtures/sets-catalog.json`, past 900 cards): no
 * Forge, never skips.
 */
import { expect, test } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { openFriend } from './play/browser.ts';

const UI_TIMEOUT = 30_000;
/** `builtDecks.ts`'s `BROWSE_PAGE`. */
const PAGE = 60;

test("New deck lists the format's cards before a name is typed, pages on as the list is wheeled, and narrows by its chips and its search", async ({ browser }) => {
  test.setTimeout(3 * 60_000);
  const alice = await openFriend(browser, 'alice');
  try {
    const page = alice.page;
    await page.goto(`${PREFIX}/#/decks/new`);
    await expect(page.getByTestId('deck-editor')).toHaveAttribute('data-mode', 'build', { timeout: UI_TIMEOUT });
    const results = page.getByTestId('search-result');
    await expect(results, 'a page of the catalog, nothing typed').toHaveCount(PAGE, { timeout: UI_TIMEOUT });

    // Wheeled down, the list pans, and the next page arrives before its end shows.
    const grid = page.getByTestId('side-grid');
    const box = (await grid.boundingBox())!;
    // Between cards: over one, the wheel is the card's.
    const gap = await grid.evaluate((el) => {
      const v = el.getBoundingClientRect();
      for (let y = v.top + 20; y < v.bottom - 20; y += 3)
        for (let x = v.left + 20; x < v.right - 20; x += 3) if (document.elementFromPoint(x, y)?.closest('.deck-editor__card') == null) return { x, y };
      return null;
    });
    expect(gap, 'a point between cards').not.toBeNull();
    await page.mouse.move(gap!.x, gap!.y);
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, box.height);
          return results.count();
        },
        { timeout: UI_TIMEOUT, message: 'the next page arrives as the list is wheeled' },
      )
      .toBeGreaterThan(PAGE);

    // A chip is the server's: lands only, a fresh list from its start.
    await page.getByTestId('type-land').click();
    await expect
      .poll(async () => {
        const types = await page.getByTestId('side-grid').locator('.card__type').allTextContents();
        return types.length > 0 && types.every((t) => /\bLand\b/.test(t));
      }, { timeout: UI_TIMEOUT })
      .toBe(true);
    await page.getByTestId('type-land').click();

    // The search narrows it by name, anywhere in the name.
    await page.getByTestId('card-search').fill('griffin');
    await expect(results.first()).toBeVisible({ timeout: UI_TIMEOUT });
    await expect
      .poll(async () => {
        const names = await results.evaluateAll((els) => els.map((el) => el.getAttribute('data-name') ?? ''));
        return names.length > 0 && names.every((n) => /griffin/i.test(n));
      }, { timeout: UI_TIMEOUT })
      .toBe(true);

    // Pressed in, a card is counted in the deck, and the sideboard toggle puts the sideboard in the list's place.
    await results.first().getByTestId('card').click();
    await expect(page.getByTestId('main-count')).toHaveText('1');
    await page.getByTestId('show-sideboard').click();
    await expect(results).toHaveCount(0);
    await page.getByTestId('show-sideboard').click();
    await expect(results.first()).toBeVisible({ timeout: UI_TIMEOUT });
  } finally {
    await alice.context.close();
  }
});

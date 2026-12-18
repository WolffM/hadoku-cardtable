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

import { ART_ROUTE } from './art.ts';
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

test("the format is a tab, and a family's year is its slider: Canadian Highlander counts to 100, a year narrows the list to its sets", async ({ browser }) => {
  test.setTimeout(2 * 60_000);
  const alice = await openFriend(browser, 'alice');
  try {
    const page = alice.page;
    await page.goto(`${PREFIX}/#/decks/new`);
    await expect(page.getByTestId('deck-editor')).toHaveAttribute('data-mode', 'build', { timeout: UI_TIMEOUT });
    const picker = page.getByTestId('built-format');
    const meter = page.getByTestId('deck-meter');
    await expect(page.getByTestId('built-format-tab-free')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('built-year')).toHaveCount(0);
    await expect(meter).toHaveText('0/60');

    // A family: its newest year, on its slider.
    await page.getByTestId('built-format-tab-modern').click({ timeout: UI_TIMEOUT });
    const newest = await picker.getAttribute('data-format');
    const year = /^modern-(\d{4})-/.exec(newest ?? '')?.[1];
    expect(year, "Modern's newest era").toBeDefined();
    await expect(page.getByTestId('built-year')).toBeVisible();
    await expect(page.getByTestId('built-year-year')).toHaveAttribute('aria-valuetext', year!);

    // A year earlier is an era of its own, and the list is that era's.
    await page.getByTestId('built-year-earlier').click();
    await expect.poll(() => picker.getAttribute('data-format'), { timeout: UI_TIMEOUT }).not.toBe(newest);
    await expect(page.getByTestId('search-result').first()).toBeVisible({ timeout: UI_TIMEOUT });

    // Canadian Highlander: no years, a hundred cards.
    await page.getByTestId('built-format-tab-chl').click();
    await expect(page.getByTestId('built-year')).toHaveCount(0);
    await expect(meter).toHaveText('0/100');

    await page.getByTestId('built-format-tab-free').click();
    await expect(picker).toHaveAttribute('data-format', 'free');
    await expect(meter).toHaveText('0/60');
  } finally {
    await alice.context.close();
  }
});

test("a Commander deck: a card dragged onto the command zone leads it, and the list keeps to the commander's colours", async ({ browser }) => {
  test.setTimeout(2 * 60_000);
  const alice = await openFriend(browser, 'alice');
  try {
    const page = alice.page;
    await page.goto(`${PREFIX}/#/decks/new`);
    await expect(page.getByTestId('deck-editor')).toHaveAttribute('data-mode', 'build', { timeout: UI_TIMEOUT });
    await expect(page.getByTestId('command-pile')).toHaveCount(0);
    await page.getByTestId('built-format-tab-commander').click({ timeout: UI_TIMEOUT });
    const zone = page.getByTestId('command-pile');
    await expect(zone).toBeVisible();
    await expect(page.getByTestId('deck-meter')).toHaveText('0/100');
    await expect(page.getByTestId('deck-rules')).toHaveText('the command zone has no commander');

    const search = page.getByTestId('card-search');
    const named = (name: string) => page.locator(`[data-testid="search-result"][data-name="${name}"]`);
    // Alania is blue and red: listed while nothing leads the deck.
    await search.fill('Alania');
    await expect(named('Alania, Divergent Storm')).toHaveCount(1, { timeout: UI_TIMEOUT });

    await search.fill('Beza');
    await named('Beza, the Bounding Spring').getByTestId('card').dragTo(zone);
    await expect(zone.getByTestId('card')).toHaveCount(1);
    await expect(page.getByTestId('deck-meter')).toHaveText('1/100');
    await expect(page.getByTestId('deck-rules')).toHaveCount(0);

    // Beza is white: Alania is no longer a card this deck may play.
    await search.fill('Alania');
    await expect(page.getByTestId('search-result')).toHaveCount(0, { timeout: UI_TIMEOUT });
  } finally {
    await alice.context.close();
  }
});

test("a deck card's art picker: this deck's printing is drawn at once and after a reload, and a pick for all my decks draws a card the deck chose nothing for", async ({ browser }) => {
  test.setTimeout(3 * 60_000);
  const alice = await openFriend(browser, 'alice');
  const api = alice.context.request;
  const artUrl = `${PREFIX}/api/me/art`;
  // Alice's art rules are the server's, and other specs read them: put back as found.
  const before = (await (await api.get(artUrl)).json()) as unknown;
  try {
    const page = alice.page;
    await page.goto(`${PREFIX}/#/decks/new`);
    await expect(page.getByTestId('deck-editor')).toHaveAttribute('data-mode', 'build', { timeout: UI_TIMEOUT });
    const search = page.getByTestId('card-search');
    const named = (name: string) => page.locator(`[data-testid="search-result"][data-name="${name}"]`);
    const inDeck = (name: string) => page.getByTestId('main-grid').locator(`[data-name="${name}"]`).first();
    const artOf = (name: string) => inDeck(name).locator('img.card__art').getAttribute('src');
    // Maha is printed twice in one set (a second collector number); Naturalize in two sets.
    const MAHA = 'Maha, Its Feathers Night';
    for (const name of [MAHA, 'Naturalize']) {
      await search.fill(name.slice(0, 6));
      await named(name).getByTestId('card').click({ timeout: UI_TIMEOUT });
    }
    await expect(page.getByTestId('main-count')).toHaveText('2');
    const deckName = `art ${Date.now()}`;
    await page.getByTestId('built-name').fill(deckName);
    await page.getByTestId('built-save').click();
    await page.waitForURL(/#\/decks\/built(:|%3A)[0-9a-f-]{36}$/, { timeout: UI_TIMEOUT });

    /** Open `name`'s picker from its card in the deck: its two printings. */
    const open = async (name: string) => {
      await inDeck(name).hover();
      await inDeck(name).getByTestId('card-art').click();
      await expect(page.getByTestId('deck-art')).toBeVisible({ timeout: UI_TIMEOUT });
      await expect(page.getByTestId('deck-art-printing')).toHaveCount(2, { timeout: UI_TIMEOUT });
    };
    const unpressed = page.locator('[data-testid="deck-art-printing"][aria-pressed="false"]');
    const close = () => page.getByTestId('deck-art-close').click();

    // This deck: the printing the deck is not drawing yet. The card draws it at once.
    await open(MAHA);
    const mahaWas = await artOf(MAHA);
    const other = page.locator('[data-testid="deck-art-printing"]:not([data-default])');
    await expect(other).toHaveCount(1);
    const chosen = (await other.getAttribute('data-scryfall-id'))!;
    await other.click();
    await expect(other).toHaveAttribute('aria-pressed', 'true');
    await close();
    await expect.poll(() => artOf(MAHA), { timeout: UI_TIMEOUT, message: "the deck's card is drawn as the printing chosen" }).toContain(chosen);
    expect(mahaWas).not.toContain(chosen);
    // The deck saves its own moves a moment after each: the server holds the line, set and collector number, before the reload.
    await expect
      .poll(
        async () => ((await (await api.get(`${PREFIX}/api/me/library`)).json()) as { built: { name: string; dck: string }[] }).built.find((d) => d.name === deckName)?.dck,
        { timeout: UI_TIMEOUT, message: 'the saved line names the printing' },
      )
      .toContain('[289]');

    await page.reload();
    await expect(page.getByTestId('main-count')).toHaveText('2', { timeout: UI_TIMEOUT });
    await expect.poll(() => artOf(MAHA), { timeout: UI_TIMEOUT, message: 'the chosen printing, after a reload' }).toContain(chosen);

    // All my decks: Naturalize, which this deck chose nothing for, is drawn as the pick.
    await open('Naturalize');
    await page.getByTestId('deck-art-scope-tab-all').click();
    await expect(unpressed).toHaveCount(2);
    // Neither of its two is the catalog's default printing here: any will do.
    const pick = page.getByTestId('deck-art-printing').first();
    const picked = (await pick.getAttribute('data-scryfall-id'))!;
    await pick.click();
    await expect(pick).toHaveAttribute('aria-pressed', 'true', { timeout: UI_TIMEOUT });
    await close();
    await expect.poll(() => artOf('Naturalize'), { timeout: UI_TIMEOUT, message: 'a card the deck chose nothing for follows the pick' }).toContain(picked);
    // Maha's line is the deck's own: the pick for another card leaves it.
    expect(await artOf(MAHA)).toContain(chosen);

    // Outside the builder too: with Naturalize alone in it, the deck's Library tile is drawn as the pick.
    await inDeck(MAHA).getByTestId('card').click();
    await expect(page.getByTestId('main-count')).toHaveText('1');
    await expect
      .poll(async () => ((await (await api.get(`${PREFIX}/api/me/library`)).json()) as { built: { name: string; dck: string }[] }).built.find((d) => d.name === deckName)?.dck, { timeout: UI_TIMEOUT })
      .not.toContain('Maha');
    // This stack serves no image, so a tile never gets as far as an <img>: the claim is the art it asks for.
    const asked = page.waitForRequest((r) => ART_ROUTE.test(new URL(r.url()).pathname) && r.url().includes(picked), { timeout: UI_TIMEOUT });
    await page.goto(`${PREFIX}/#/library`);
    await expect(page.getByTestId('deck-option').filter({ hasText: deckName })).toBeVisible({ timeout: UI_TIMEOUT });
    await asked;
  } finally {
    await api.put(artUrl, { data: before });
    await alice.context.close();
  }
});

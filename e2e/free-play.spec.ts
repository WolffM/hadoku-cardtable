/**
 * Free play (the operator, 2026-11-30: "a free-play mode to constructed that gives a new UI to easily
 * search through and pick decks"), end to end in real Forge: a room made in Free play offers the
 * whole library, a player searches it by a deck's player and then by a card in its list, narrows it
 * to the deck's own format, picks the deck, sits it against the AI, and the match reaches turn 1.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS
 * and its title says why.
 */
import { expect, test } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';
import { pressIntoTurnOne } from './play/turn.ts';

const forge = forgeAvailability();

test(forge.ok ? 'a Free play room: search the library by player and by card, narrow it to a format, pick the deck, and play it against the AI to turn 1' : `SKIPPED: ${forge.reason}`, async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);

  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const page = alice.page;
    await page.goto(`${stack.origin}${PREFIX}/`);
    await submitCreateRoom(page, { name: `free play ${Date.now()}`, mode: 'freeplay' });
    await page.waitForURL(/\/room\/r-[0-9a-f]{12}$/, { timeout: 30_000 });

    // The whole library, a page at a time, and no format of the room's to choose.
    await expect(page.getByTestId('constructed-mode-freeplay')).toBeChecked({ timeout: 30_000 });
    const grid = page.getByTestId('deck-mine');
    const tiles = grid.getByTestId('deck-option');
    await expect(page.getByTestId('freeplay-more'), 'more of the library than one page').toBeAttached({ timeout: 30_000 });
    // A page's tiles are drawn together: the sixth there, the page is.
    await expect(tiles.nth(5)).toBeAttached();
    const firstPage = await tiles.count();
    await expect(page.getByTestId('format-tabs')).toHaveCount(0);

    // The deck to find: one a few tiles in, by what its tile says and what its peek lists.
    const target = tiles.nth(5);
    const deckId = (await target.getAttribute('data-deck-id'))!;
    const pilot = (await target.locator('.deckpick__pilot').textContent())!.trim();
    const surname = pilot.split(/\s+/).at(-1)!;
    console.log(`[free-play] first page ${firstPage} tiles; looking for ${deckId} (${pilot})`);
    const tile = grid.locator(`[data-deck-id="${deckId}"]`);

    // By its player.
    await page.getByTestId('deck-filter-text').fill(surname);
    await expect(tile).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => tiles.count(), { message: 'the search narrows the grid' }).toBeLessThan(firstPage);

    // By a card in its list, which its peek shows.
    await tile.hover();
    const peek = page.getByTestId('deck-peek');
    await expect(peek).toBeVisible({ timeout: 10_000 });
    const card = (await peek.locator('.peek__name').first().textContent())?.trim();
    expect(card, 'the peek lists the deck’s cards').toBeTruthy();
    await page.getByTestId('deck-filter-text').fill(`${surname} ${card!}`);
    await expect(tile).toBeVisible({ timeout: 15_000 });

    // Its own format's shelf keeps it; My decks has none of the library's.
    const family = await page.evaluate(async ({ prefix, id }) => {
      const [decks, formats] = await Promise.all([
        fetch(`${prefix}/api/tables/decks`).then((r) => r.json() as Promise<{ decks: { id: string; era: string }[] }>),
        fetch(`${prefix}/api/tables/formats`).then((r) => r.json() as Promise<{ formats: { id: string; family: string }[] }>),
      ]);
      const era = decks.decks.find((d) => d.id === id)!.era;
      return formats.formats.find((f) => f.id === era)!.family;
    }, { prefix: PREFIX, id: deckId });
    await page.getByTestId('freeplay-shelf-tab-mine').click();
    await expect(tile).toHaveCount(0);
    await page.getByTestId(`freeplay-shelf-tab-${family}`).click();
    await expect(page.getByTestId(`freeplay-shelf-tab-${family}`)).toHaveAttribute('aria-selected', 'true');
    await expect(tile).toBeVisible({ timeout: 15_000 });

    // Picked, seated, against the AI, to turn 1.
    await tile.click();
    await expect(grid).toHaveAttribute('data-chosen', deckId);
    await expect(page.getByTestId('ready-toggle'), 'any library deck is legal in Free play').toBeEnabled({ timeout: 30_000 });
    await expect(page.getByTestId('play-vs-bot')).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId('play-vs-bot').click();
    await page.waitForURL(/#\/match\/m-[0-9a-f]{12}$/, { timeout: 90_000 });
    await expect(page.locator('[aria-label="Game board"]')).toBeVisible({ timeout: 30_000 });
    await pressIntoTurnOne(page);
    console.log(`[free-play] ${deckId} (${family}) found by "${surname}" and "${card!}", played to turn 1`);
  } finally {
    await stack.stop();
  }
});

/**
 * New deck from a pasted list (the operator, 2026-11-30: "make it easy to paste decklists"; and
 * 2026-12-07: New deck opens the builder at once, with Import at its top): the Library's New deck
 * lands on `#/decks/new`, Import there takes an Arena export pasted with one name misspelt, the
 * missed line is fixed where it is, Open, and the same screen holds the list's main deck and
 * sideboard under the name the export carried. Saved, it moves to its own id, offers no Import, and
 * a reload opens the same deck.
 *
 * The plain harness, over its fixture catalog (`e2e/fixtures/sets-catalog.json`): nothing here
 * starts a game, so it needs no Forge and never skips.
 */
import { expect, test } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { openFriend } from './play/browser.ts';

const UI_TIMEOUT = 30_000;

test('New deck opens the builder; Import there takes a pasted Arena list, one line fixed in place, fills the builder with its main deck and sideboard, and saves', async ({ browser }) => {
  test.setTimeout(3 * 60_000);
  const name = `e2e pasted ${Date.now()}`;
  // Arena's export: About's name, a printing on each line, a two-faced card by its front, Deck and Sideboard.
  const list = ['About', `Name ${name}`, '', 'Deck', '4 Abattoir Ghoul (ISD) 85', '4 Delver of Secrets (ISD) 51', '2x Abbey Griffn', '30 Swamp (ISD) 258', '', 'Sideboard', '3 Ambush Viper (ISD) 172'].join('\n');

  const alice = await openFriend(browser, 'alice');
  try {
    const page = alice.page;
    await page.goto(`${PREFIX}/#/library`);
    await page.getByTestId('library-new-deck').click({ timeout: UI_TIMEOUT });
    await page.waitForURL(/#\/decks\/new$/, { timeout: UI_TIMEOUT });
    await expect(page.getByTestId('deck-editor')).toHaveAttribute('data-mode', 'build', { timeout: UI_TIMEOUT });
    await expect(page.getByTestId('main-count')).toHaveText('0');
    await expect(page.getByTestId('new-deck'), 'no dialog before the builder').toHaveCount(0);

    await page.getByTestId('built-import').click();
    await expect(page.getByTestId('new-deck')).toBeVisible();
    await page.getByTestId('new-deck-list').fill(list);
    await page.getByTestId('new-deck-import').click();

    // The misspelt line, and nothing else, waits to be fixed; the found count is every other card.
    const miss = page.getByTestId('new-deck-miss');
    await expect(miss).toHaveCount(1, { timeout: UI_TIMEOUT });
    await expect(miss).toHaveValue('2x Abbey Griffn');
    await expect(page.getByTestId('new-deck-found')).toHaveText('41');
    await miss.fill('2x Abbey Griffin');
    await miss.press('Enter');
    await expect(miss).toHaveCount(0, { timeout: UI_TIMEOUT });
    await expect(page.getByTestId('new-deck-found')).toHaveCount(0);

    // Open fills the screen it was pressed on: still `#/decks/new`, nothing saved yet.
    await page.getByTestId('new-deck-import').click();
    await expect(page.getByTestId('new-deck')).toHaveCount(0);
    expect(page.url()).toMatch(/#\/decks\/new$/);
    await expect(page.getByTestId('built-name')).toHaveValue(name, { timeout: UI_TIMEOUT });
    await expect(page.getByTestId('main-count')).toHaveText('40');
    await expect(page.getByTestId('side-count')).toHaveText('3');
    await expect(page.getByTestId('side-grid').getByTestId('card')).toHaveCount(3);

    await page.getByTestId('built-save').click();
    await page.waitForURL(/#\/decks\/built(:|%3A)[0-9a-f-]{36}$/, { timeout: UI_TIMEOUT });
    await expect(page.getByTestId('built-save')).toHaveText('Saved');
    await expect(page.getByTestId('built-import'), 'a saved deck offers no Import').toHaveCount(0);

    // From the server, not the hand-off: the same deck, sideboard and all.
    await page.reload();
    await expect(page.getByTestId('main-count')).toHaveText('40', { timeout: UI_TIMEOUT });
    // A deck opens on the format's cards; its sideboard is a press away.
    await page.getByTestId('show-sideboard').click();
    await expect(page.getByTestId('side-count')).toHaveText('3');
    await expect(page.getByTestId('built-name')).toHaveValue(name);
    const named = (area: 'main-grid' | 'side-grid') => page.getByTestId(area).locator('[data-name]').evaluateAll((els) => [...new Set(els.map((el) => el.getAttribute('data-name')))].sort());
    const main = await named('main-grid');
    console.log(`[deck-paste] saved ${page.url()}; main: ${main.join(', ')}`);
    expect(main).toEqual(['Abattoir Ghoul', 'Abbey Griffin', 'Delver of Secrets // Insectile Aberration', 'Swamp']);
    expect(await named('side-grid')).toEqual(['Ambush Viper']);
  } finally {
    await alice.context.close();
  }
});

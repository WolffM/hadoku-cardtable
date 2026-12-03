/**
 * The Library's Cards tab draws every printing whole, however many there are. A player, 2026-12-03, on
 * the 2/2 black Zombie token's 66 printings: every tile was a thin strip showing only the card's name
 * bar. The strip is a grid capped in height that scrolls; a tile clips its own overflow, which drops its
 * automatic grid minimum to zero, so once the rows no longer fit the cap the browser shared the cap out
 * between them and each tile clipped its art away. Only where the strip's scrollbar takes room (a
 * desktop browser with classic scrollbars): Playwright's headless Chromium hides scrollbars, so this
 * spec launches it without `--hide-scrollbars`, and asserts the strip really has one.
 *
 * Measured for a token with many printings at a desktop window, and for a card (Mountain, the fixture
 * catalog's most printed card) in a short one: every tile holds its whole image and its set line.
 * Screenshots of each strip are kept beside the run's videos.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { ART_ROUTE } from './art.ts';
import { PREFIX } from './identities.ts';
import { makeTitled, resizeWindow } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, forgeTest, RUN_DIR } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** A Chromium that draws classic scrollbars, as a desktop player's browser does. */
const withScrollbars = forgeTest.extend({
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] });
    },
    { scope: 'worker' },
  ],
});

/** Kept with the videos, which a dispatch with `video` uploads even on success. */
const SHOTS = resolve(RUN_DIR, 'videos', 'library-printings-rows');

/** A card-shaped stand-in: a dark name bar over a bright art box, so a shot shows which part a tile draws. */
const ART_STAND_IN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680"><rect width="488" height="680" fill="#222"/><rect x="24" y="24" width="440" height="56" fill="#888"/><rect x="24" y="96" width="440" height="330" fill="#3a8a4a"/><text x="244" y="290" font-size="96" text-anchor="middle" fill="#fff">ART</text></svg>';

interface TileFit {
  id: string;
  tile: number;
  image: number;
  imageWidth: number;
  set: number;
  scrollbar: number;
}

/** Each printing tile's height beside what it holds: its image and its set line, top to bottom. */
const fits = (page: Page): Promise<TileFit[]> =>
  page.getByTestId('library-printing').evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      const img = el.querySelector('img')!.getBoundingClientRect();
      const set = el.querySelector('.library-cards__set')!.getBoundingClientRect();
      const strip = el.parentElement!;
      return { id: el.getAttribute('data-scryfall-id') ?? '', tile: box.height, image: img.height, imageWidth: img.width, set: set.bottom - box.top, scrollbar: strip.offsetWidth - strip.clientWidth };
    }),
  );

async function expectWholeTiles(page: Page, what: string, shot: string): Promise<number> {
  const strip = page.getByTestId('library-printing');
  await expect(strip.first()).toBeVisible({ timeout: 15_000 });
  const measured = await fits(page);
  console.log(`[printings-rows] ${what}: ${measured.length} tiles, first ${JSON.stringify(measured[0])}`);
  expect.soft(measured[0]!.scrollbar, `${what}: the strip scrolls with a scrollbar that takes room`).toBeGreaterThan(0);
  mkdirSync(SHOTS, { recursive: true });
  await page.getByTestId('library-printings').screenshot({ path: resolve(SHOTS, `${shot}.png`) });
  // Soft, so a red names every strip that clips, the card's as well as the token's.
  expect.soft(measured.filter((f) => f.image <= f.imageWidth), `${what}: every image is card-shaped`).toEqual([]);
  expect.soft(measured.filter((f) => f.tile < f.set - 1), `${what}: every tile holds its whole image and set line`).toEqual([]);
  const art = measured[0]!.image;
  expect.soft(measured.filter((f) => Math.abs(f.image - art) > 1), `${what}: every image is the same height`).toEqual([]);
  return art;
}

withScrollbars(titled('every printing tile in the Library holds its whole image, for a token with many printings and for a card in a short window'), async ({ browser, stack }) => {
  test.setTimeout(2 * 60_000);

  const alice = await openFriend(browser, 'alice');
  const page = alice.page;
  const printings = async (name: string): Promise<number> =>
    ((await (await alice.context.request.get(`${stack.origin}${PREFIX}/api/cards/printings?name=${name}`)).json()) as { printings: unknown[] }).printings.length;
  await page.route(ART_ROUTE, (route) => route.fulfill({ contentType: 'image/svg+xml', body: ART_STAND_IN }));

  // The token: many printings, more rows than the strip's cap holds.
  await resizeWindow(page, { width: 1280, height: 800 });
  await page.goto(`${stack.origin}${PREFIX}/#/library`);
  await page.getByTestId('library-tab-cards').click();
  await page.getByTestId('library-cards-search').fill('zombie');
  const token = page.locator('[data-testid="library-card"] [data-card-id="t:b_2_2_zombie"]');
  await expect(token, 'the search answers the 2/2 Zombie token').toBeVisible({ timeout: 15_000 });
  await token.click();
  const tokenCount = await printings('t:b_2_2_zombie');
  expect(tokenCount, 'more printings than the strip shows at once').toBeGreaterThan(20);
  await expect(page.getByTestId('library-printing')).toHaveCount(tokenCount, { timeout: 15_000 });
  const tokenArt = await expectWholeTiles(page, 'the Zombie token', 'token-zombie-1280x800');

  // A card: Mountain's printings in a window too short for two rows of them.
  await resizeWindow(page, { width: 1280, height: 420 });
  await page.getByTestId('library-cards-search').fill('Mountain');
  const card = page.locator('[data-testid="library-card"][data-name="Mountain"]').first();
  await expect(card, 'the search answers Mountain').toBeVisible({ timeout: 15_000 });
  await card.click();
  await expect(page.locator('[data-testid="library-printings"][aria-label="Mountain"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('library-printing')).toHaveCount(await printings('Mountain'), { timeout: 15_000 });
  const cardArt = await expectWholeTiles(page, 'Mountain', 'card-mountain-1280x420');
  expect(Math.abs(cardArt - tokenArt), 'the art is as tall in a short strip as in a long one').toBeLessThanOrEqual(1);
});

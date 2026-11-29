/**
 * The deck builder of a drafted pool, measured on the REAL screen (`apps/ui/src/fit/deck.html` mounts
 * `DeckScreen` over a stub pool and a stub pod). The operator's 2026-11-28 playtest:
 *
 *   - the whole builder shifted down when the "<name> — building" pills arrived a few seconds in. The
 *     builder opens once MY pool is full, and the pod reads `building` only once every seat (bots on
 *     their pick delay, slower humans) has made its last pick, so the strip always arrives late. Its
 *     row is held from the first frame: every box is where it was before and after.
 *   - the curve drew a 6 and a 4 at the same height: each bar is its count's share of the tallest.
 *   - the two lists are named: "Your pool" over the pool, "Your deck" over the deck.
 */
import { expect, test, type Page } from '@playwright/test';

import { serveFitPages, type FitPages } from './fit-pages.ts';

test.use({ viewport: { width: 1280, height: 800 } });

let fit: FitPages | null = null;
let base = '';

test.beforeAll(async () => {
  fit = await serveFitPages();
  base = fit.base;
});

test.afterAll(async () => {
  await fit?.close();
});

const BOXES = ['deck-editor', 'pool-area', 'deck-area', 'side-grid', 'main-grid', 'curve'];

function boxesOf(page: Page): Promise<Record<string, string>> {
  return page.evaluate(
    (ids) =>
      Object.fromEntries(
        ids.map((id) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          if (el === null) return [id, 'missing'];
          const r = el.getBoundingClientRect();
          return [id, [r.x, r.y, r.width, r.height].map((n) => n.toFixed(1)).join(' ')];
        }),
      ),
    BOXES,
  );
}

for (const drafters of [4, 8]) {
  test(`${drafters} drafters: the building pills arrive without moving the builder`, async ({ page }) => {
    await page.goto(`${base}src/fit/deck.html?podMs=1500&drafters=${drafters}`);
    await expect(page.getByTestId('deck-editor')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('pod-built-m0-pill')).toHaveCount(0);
    const before = await boxesOf(page);
    await expect(page.getByTestId('pod-built-m0-pill')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-testid^="pod-built-m"][data-testid$="-pill"]')).toHaveCount(drafters);
    expect(await boxesOf(page)).toEqual(before);
  });
}

test('the curve draws each mana value to scale', async ({ page }) => {
  const counts = [0, 2, 6, 4, 1, 1, 2];
  await page.goto(`${base}src/fit/deck.html?curve=${counts.join(',')}`);
  await expect(page.getByTestId('curve')).toHaveAttribute('aria-label', `curve ${counts.join(' ')}`, { timeout: 30_000 });
  // The bars ease to their height: read them once two reads a frame apart agree.
  const heights = (): Promise<string> =>
    page.getByTestId('curve-bar').evaluateAll(async (bars) => {
      const read = (): string => JSON.stringify(bars.map((b) => b.getBoundingClientRect().height));
      const first = read();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      return first === read() ? first : 'moving';
    });
  await expect.poll(heights, { timeout: 5_000 }).not.toBe('moving');
  const drawn = JSON.parse(await heights()) as number[];
  const tallest = Math.max(...drawn);
  const most = Math.max(...counts);
  expect(tallest, 'the tallest bar is drawn').toBeGreaterThan(20);
  for (const [mv, n] of counts.entries()) {
    expect(drawn[mv]!, `mana value ${mv} (${n} cards) is ${n}/${most} of the tallest`).toBeCloseTo((n / most) * tallest, 0);
  }
});

test('the two lists are named', async ({ page }) => {
  await page.goto(`${base}src/fit/deck.html`);
  await expect(page.getByTestId('pool-area').getByRole('heading', { name: 'Your pool' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('deck-area').getByRole('heading', { name: 'Your deck' })).toBeVisible();
});

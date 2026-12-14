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

test.describe('on a taller window', () => {
  // Room past the deck's strip of counters, so the line has somewhere to go.
  test.use({ viewport: { width: 1600, height: 1200 } });

  test("the line between the pool and the deck is the draft's: dragged, the pool takes the height above it; kept over a reload; arrow keys move it; a double-click resets it", async ({ page }) => {
    await page.goto(`${base}src/fit/deck.html`);
    const editor = page.getByTestId('deck-editor');
    await expect(editor).toHaveAttribute('data-fit', '', { timeout: 30_000 });
    const height = (id: string): Promise<number> => page.getByTestId(id).evaluate((el) => el.getBoundingClientRect().height);
    const cardW = (): Promise<number> => page.getByTestId('main-grid').getByTestId('card').first().evaluate((el) => el.getBoundingClientRect().width);
    const kept = (): Promise<string | null> => page.evaluate(() => localStorage.getItem('cardtable.deck.pool-share'));
    const settled = async (): Promise<void> => {
      // The fit measures, then lays out once more: read once two reads a frame apart agree.
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const read = (): string => document.querySelector('[data-testid="side-grid"]')!.getBoundingClientRect().height.toFixed(1);
            const first = read();
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            return first === read();
          }),
        )
        .toBe(true);
    };
    await settled();
    const before = { pool: await height('side-grid'), deck: await height('main-grid'), editor: await height('deck-editor'), card: await cardW() };
    expect(await kept()).toBeNull();

    // Dragged down 80 px: the pool's grid is that much taller, the deck that much shorter, its cards no larger, the editor the same height.
    const divider = page.getByTestId('pool-divider');
    await expect(divider).toHaveAttribute('role', 'separator');
    const box = (await divider.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 40);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 80);
    await page.mouse.up();
    await settled();
    const down = { pool: await height('side-grid'), deck: await height('main-grid'), editor: await height('deck-editor'), card: await cardW() };
    expect(down.pool, 'the pool took the 80 px').toBeCloseTo(before.pool + 80, 0);
    expect(down.deck, 'from the deck').toBeCloseTo(before.deck - 80, 0);
    expect(down.editor, 'the editor still fits its box').toBeCloseTo(before.editor, 0);
    expect(down.card, 'the deck has less room, so its cards are no larger').toBeLessThanOrEqual(before.card + 0.5);
    const share = Number(await kept());
    expect(share, 'kept as the pool share of the two').toBeCloseTo(down.pool / (down.pool + down.deck), 2);

    // Kept over a reload.
    await page.reload();
    await expect(editor).toHaveAttribute('data-fit', '', { timeout: 30_000 });
    await settled();
    expect(await height('side-grid')).toBeCloseTo(down.pool, 0);

    // The arrow keys move it once focused.
    await divider.focus();
    await page.keyboard.press('ArrowUp');
    await settled();
    expect(await height('side-grid')).toBeLessThan(down.pool - 5);
    expect(Number(await kept())).toBeLessThan(share);

    // A double-click puts it back where the fit had it, and keeps nothing.
    await divider.dblclick();
    await settled();
    expect(await height('side-grid')).toBeCloseTo(before.pool, 0);
    expect(await kept()).toBeNull();
  });
});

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
 *   - the wheel over a card is the card's, and a scroll begun between cards is the list's until it ends.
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

test('the wheel over a card is the card\'s; a scroll begun between cards keeps scrolling as cards pass under the pointer, and opens no card', async ({ page }) => {
  // The operator, 2026-12-14: "scrolling while hovering a card is still scrolling the list. please make
  // sure that scrolling the list only happens when not hovering a card". Measured before the fix: 120 px
  // of wheel over a hovered card moved the list 120 px, and the enlarged card stayed one no longer there.
  await page.goto(`${base}src/fit/deck.html`);
  await expect(page.getByTestId('deck-editor')).toHaveAttribute('data-fit', '', { timeout: 30_000 });
  // The fit measures, then lays out once more: wait for two reads a moment apart to agree.
  const poolH = (): Promise<number> => page.getByTestId('side-grid').evaluate((el) => el.querySelector('.deck-editor__surface')!.getBoundingClientRect().height);
  let was = -1;
  await expect.poll(async () => { const now = await poolH(); const same = now === was; was = now; return same; }, { intervals: [200] }).toBe(true);
  // Zoomed in three steps: the pool is longer than its area, with rows of cards and gaps between them.
  for (let i = 0; i < 3; i++) await page.getByTestId('deck-zoom-in').click();
  const panY = (): Promise<number> =>
    page.getByTestId('side-grid').evaluate((el) => new DOMMatrix(getComputedStyle(el.querySelector('.deck-editor__surface')!).transform).m42);
  const shown = (): Promise<number> => page.locator('.inspect .card__name').count();
  // A card's middle, and a point between cards with a card just below it, for the list to slide under it.
  const spots = await page.getByTestId('side-grid').evaluate((grid) => {
    const v = grid.getBoundingClientRect();
    const onCard = (x: number, y: number): boolean => document.elementFromPoint(x, y)?.closest('.deck-editor__card') != null;
    const whole = [...grid.querySelectorAll('.deck-editor__card')].map((c) => c.getBoundingClientRect()).find((r) => r.top > v.top && r.bottom < v.bottom && r.left > v.left && r.right < v.right);
    const card = whole === undefined ? null : { x: whole.left + whole.width / 2, y: whole.top + whole.height / 2 };
    let gap: { x: number; y: number } | null = null;
    for (let x = v.left + 40; x < v.right - 40 && gap === null; x += 9)
      for (let y = v.top + 40; y < v.bottom - 80 && gap === null; y += 2) if (!onCard(x, y) && !onCard(x, y - 4) && onCard(x, y + 30)) gap = { x, y };
    return { card, gap };
  });
  expect(spots.card, 'a card in view').not.toBeNull();
  expect(spots.gap, 'a gap with a card below it').not.toBeNull();

  await page.mouse.move(spots.card!.x, spots.card!.y);
  await expect.poll(shown, { message: 'the hovered card opens' }).toBeGreaterThan(0);
  const still = await panY();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  expect(await panY(), 'the wheel over a card leaves the list where it was').toBe(still);

  await page.mouse.move(spots.gap!.x, spots.gap!.y);
  await expect.poll(shown).toBe(0);
  // A trackpad's run of small deltas, back to back as one gesture: the card below the gap (at most 30 px
  // down) slides under the pointer within 8 of them, and the list goes on moving for all 20.
  const room = await page.getByTestId('side-grid').evaluate((el) => {
    const surface = el.querySelector('.deck-editor__surface')!;
    return surface.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom;
  });
  expect(room, 'room below to scroll 80 px').toBeGreaterThan(90);
  const start = await panY();
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 4);
  await expect.poll(panY, { message: 'the whole run moved the list, past the card that came under the pointer' }).toBe(start - 80);
  expect(
    await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.deck-editor__card') != null, [spots.gap!.x, spots.gap!.y] as const),
    'a card is under the pointer now',
  ).toBe(true);
  expect(await shown(), 'no card opened while the list scrolled').toBe(0);
});

test.describe('on a taller window', () => {
  // Room past the deck's strip of counters, so the line has somewhere to go.
  test.use({ viewport: { width: 1600, height: 1200 } });

  test('dragged low, the strip beside the deck goes compact, so the deck can be shorter than the full strip; everything in it still shows', async ({ page }) => {
    // The operator, 2026-12-14: "can we do something to allow dragging the vertical divider further down? … the
    // content on the right side for the mana buttons and the curve indicator". The full strip (curve, five
    // basics, Auto, Auto build) was the deck's floor; compact, its basics pair up and the Autos are icons.
    await page.goto(`${base}src/fit/deck.html`);
    await expect(page.getByTestId('deck-editor')).toHaveAttribute('data-fit', '', { timeout: 30_000 });
    const strip = page.getByTestId('deck-strip');
    const content = (): Promise<number> => strip.evaluate((el) => el.lastElementChild!.getBoundingClientRect().bottom - el.getBoundingClientRect().top);
    await expect(strip).not.toHaveAttribute('data-compact');
    const full = await content();

    const line = page.getByTestId('pool-divider');
    const b = (await line.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + 2000, { steps: 10 });
    await page.mouse.up();

    await expect(strip).toHaveAttribute('data-compact', '');
    const deckH = await page.getByTestId('deck-area').evaluate((el) => el.getBoundingClientRect().height);
    expect(deckH, `the deck went below the full strip's ${full} px`).toBeLessThan(full);
    // Every stepper and both Autos inside the strip's box: compact, not clipped.
    const clipped = await strip.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll('button')].filter((btn) => {
        const r = btn.getBoundingClientRect();
        return r.height === 0 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5 || r.left < box.left - 0.5 || r.right > box.right + 0.5;
      }).map((btn) => btn.getAttribute('aria-label') ?? btn.textContent);
    });
    expect(clipped, 'buttons outside the strip').toEqual([]);
    await page.getByTestId('basic-Forest-more').click();
    await expect(page.getByTestId('basic-Forest-count')).toHaveText('1');

    await line.dblclick();
    await expect(strip).not.toHaveAttribute('data-compact');
    expect(await content()).toBeCloseTo(full, 0);
  });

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

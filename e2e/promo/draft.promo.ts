/**
 * Clip: a cube draft. A pod of eight (seven AI), the pack fanned and swept through, a few picks, the grid,
 * and a double-faced card turned over in the inspector with the mouse wheel.
 */
import { test, type Page } from '@playwright/test';

import { fillWithAi, readyPod, sitPodAt } from '../podSeats.ts';
import { submitCreateRoom } from '../play/rooms.ts';
import { forgeAvailability, startPlayStack, type PlayStack } from '../play/harness.ts';
import { humanMove, humanRest, until } from './drive.ts';
import { HERO, openPromoFriend, startFilm } from './rig.ts';

const PREFIX = '/cardtable';

const pickable = (page: Page) => page.locator('[data-testid="pack"] button[data-testid="card"]:not([disabled])');
const poolCount = async (page: Page): Promise<number> => Number((await page.getByTestId('pool-count').textContent().catch(() => '0')) ?? '0');

/** Take the first card on offer, then wait for the next pack (the server paces picks). */
async function pickOne(page: Page): Promise<void> {
  const before = await poolCount(page);
  await until('a card is on offer', async () => (await pickable(page).count()) > 0, 90_000, 100);
  // The fan overlaps its cards, so a pointer press lands on a neighbour (the cursor is not in the footage):
  // the card's own double-click, the pick (`PackView.tsx`), sent to it straight.
  const card = pickable(page).first();
  const confirm = (b: Element): boolean => b.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await card.evaluate(confirm);
  await page.waitForTimeout(500);
  if ((await poolCount(page)) === before && (await card.count()) > 0) await card.evaluate(confirm).catch(() => undefined);
  await until('the pick landed', async () => (await poolCount(page)) > before, 30_000, 100);
  await page.waitForTimeout(350);
}

test('draft: the pod, fan and grid, a card turned over', async () => {
  const forge = forgeAvailability();
  if (!forge.ok) throw new Error(forge.reason);
  const film = await startFilm('draft');
  let stack: PlayStack | undefined;
  try {
    stack = await startPlayStack(forge);
    const hero = await openPromoFriend(film.hero, HERO);
    const page = hero.page;
    await page.goto(`${stack.origin}${PREFIX}/`);
    await submitCreateRoom(page, { name: 'Vintage Cube Night', gameType: 'draft' });
    await page.waitForURL(/\/room\/r-[0-9a-f]{12}$/, { timeout: 30_000 });
    await page.getByTestId('pod-seats').waitFor({ timeout: 30_000 });
    await film.beat(1_500);
    await film.roll();
    film.mark('lobby');
    await film.beat(1_500);
    // Entering seats a newcomer (`room/lobby.ts`'s autoSeat); this holds seat 0 whether or not it already does.
    await sitPodAt(page, 0);
    await film.beat(800);
    await readyPod(page);
    await fillWithAi(page, 30_000);
    film.mark('pod');
    await page.getByTestId('pod').waitFor({ timeout: 60_000 });
    await until('the first pack', async () => (await pickable(page).count()) > 0, 90_000, 100);
    await film.beat(1_200);

    // The fan: sweep the pointer along it and wheel through it.
    film.mark('fan');
    const fanBtn = page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'fan' });
    if ((await fanBtn.getAttribute('aria-pressed')) !== 'true') await fanBtn.click();
    await film.beat(700);
    const pack = await page.getByTestId('pack').boundingBox();
    if (pack !== null) {
      const y = pack.y + pack.height * 0.55;
      await humanMove(page, { x: pack.x + pack.width * 0.25, y });
      for (let i = 0; i < 6; i++) {
        await page.mouse.wheel(0, 120);
        await humanRest(page, 420);
      }
      await humanMove(page, { x: pack.x + pack.width * 0.7, y: y + 6 });
      await humanRest(page, 800);
    }
    film.mark('picks');
    for (let i = 0; i < 3; i++) {
      await pickOne(page);
      if (i === 0) film.mark('picked');
    }

    // The grid, and a double-faced card turned over in the inspector.
    film.mark('grid');
    await page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'grid' }).click();
    await film.beat(1_200);
    // A transformed card: its other face is its own Scryfall back image — not a split card's halves, nor a
    // token it makes (`withRelatedFaces` draws both of those as faces too).
    const transformer = async (): Promise<string | null> =>
      page.evaluate(() => {
        for (const el of Array.from(document.querySelectorAll('[data-testid="pack"] [data-testid="card"][data-faces]'))) {
          const faces = document.querySelector(`[data-faces-of="${el.getAttribute('data-faces')}"]`);
          if (faces?.querySelector('img[src$="/back"]') != null) return el.getAttribute('data-card-id');
        }
        return null;
      });
    for (let i = 0; i < 30 && (await transformer()) === null; i++) await pickOne(page);
    // Thirty packs without a transform card happens (cut 4's take): any card with another face will do.
    const anyFaces = async (): Promise<string | null> =>
      page.evaluate(() => document.querySelector('[data-testid="pack"] [data-testid="card"][data-faces]')?.getAttribute('data-card-id') ?? null);
    const id = (await transformer()) ?? (await anyFaces());
    const faced = page.locator(`[data-testid="pack"] [data-testid="card"][data-card-id="${id}"]`).first();
    if (id !== null) {
      film.mark('flip');
      const box = (await faced.boundingBox())!;
      await humanMove(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
      await humanRest(page, 1_400);
      for (const dy of [120, 120, -120]) {
        await page.mouse.wheel(0, dy);
        await humanRest(page, 1_300);
      }
      console.log(`[promo:draft] turned over: ${(await faced.locator('.card__name').first().textContent())?.trim()}`);
    } else {
      console.warn('[promo:draft] no double-faced card came by in thirty packs');
    }
    film.mark('end');
    await film.beat(1_500);
  } finally {
    await film.stop();
    await stack?.stop();
  }
});

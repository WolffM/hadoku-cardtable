/**
 * Reduced motion stops the slides, against real Forge: with the system asking for less motion, a hand card put down
 * in a new place and an ordering row dropped in a new place just move. From the moment the order changes, and for
 * the 400 ms after, no hand card or ordering row carries an inline `transform` or runs an animation of `transform`.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and its title says
 * why. Serves the prebuilt `apps/ui/dist` — rebuild before running.
 */

import { expect, test, type Page } from '@playwright/test';

import { castCard, handIds, makeTitled, offered, offeredCard, promptMethod, resizeWindow } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { dragRowOnto } from './play/order.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** How long after the order changes nothing may slide. */
const WATCH_MS = 400;

interface Watch {
  done: boolean;
  changed: boolean;
  /** Each element seen sliding after the change, as `id transform animations`. */
  seen: string[];
}

/**
 * Watches every element `selector` matches, every frame, from now until `WATCH_MS` after their order changes: what
 * slides then is in `seen`. Read it with `slidesSeen`.
 */
async function watchSlides(page: Page, selector: string, watchMs: number): Promise<void> {
  await page.evaluate(
    ({ selector, watchMs }) => {
      const state: Watch = { done: false, changed: false, seen: [] };
      (window as unknown as { __slides: Watch }).__slides = state;
      const els = () => Array.from(document.querySelectorAll<HTMLElement>(selector));
      const idOf = (el: Element) => el.getAttribute('data-board-card') ?? el.getAttribute('data-card-id');
      const order = () => els().map(idOf).join();
      const first = order();
      const nameOf = (a: Animation) => ('transitionProperty' in a ? String(a.transitionProperty) : 'animationName' in a ? String(a.animationName) : 'web-animation');
      const moving = (a: Animation) =>
        a.playState === 'running' && (nameOf(a) === 'transform' || (a.effect instanceof KeyframeEffect && a.effect.getKeyframes().some((k) => k.transform !== undefined)));
      let until = Infinity;
      const giveUp = performance.now() + 20_000;
      const tick = (now: number) => {
        if (!state.changed && order() !== first) {
          state.changed = true;
          until = now + watchMs;
        }
        if (state.changed) {
          for (const el of els()) {
            const anims = el.getAnimations().filter(moving);
            if (el.style.transform !== '' || anims.length > 0) {
              const names = anims.map(nameOf);
              if (state.seen.length < 20) state.seen.push(`${idOf(el)} transform=${el.style.transform || '-'} animations=${names.join('+') || '-'}`);
            }
          }
        }
        if (now >= until || now >= giveUp) state.done = true;
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { selector, watchMs },
  );
}

async function slidesSeen(page: Page): Promise<Watch> {
  await page.waitForFunction(() => (window as unknown as { __slides?: Watch }).__slides?.done === true, undefined, { timeout: 25_000 });
  return page.evaluate(() => (window as unknown as { __slides: Watch }).__slides);
}

const HAND_CARDS = '[data-zone="hand"][data-owner="you"] li.board-card';
const ORDER_ROWS = '[data-testid="live-prompt"] li[data-card-id]';

test(titled('reduced motion: a hand card put down in a new place moves there without sliding, and so does every card it pushed along'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice } = await startScenarioMatch(browser, stack, 'hc-hand-click-own');
    const page = alice.page;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await resizeWindow(page, { width: 1280, height: 800 });

    const before = await handIds(page);
    expect(before.length, 'the scenario’s five-card hand').toBe(5);
    await expect.poll(async () => (await offered(page)).filter((id) => before.includes(id)).length, { timeout: 30_000, message: 'Forge offers every card in her hand' }).toBe(5);
    const [a, b, c, d, e] = before as [number, number, number, number, number];

    const box = async (id: number) => (await page.locator(`[data-board-card="${id}"]`).boundingBox())!;
    const from = await box(a);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator(`[data-board-card="${a}"]`), 'picked up').toHaveAttribute('data-cast-lift', 'lifted');
    const [cBox, dBox] = [await box(c), await box(d)];
    await page.mouse.move((cBox.x + cBox.width + dBox.x) / 2, cBox.y + cBox.height / 2, { steps: 10 });
    await expect(page.locator(`[data-board-card="${d}"]`), 'in front of the fourth card').toHaveAttribute('data-arrange-target', 'before');

    await watchSlides(page, HAND_CARDS, WATCH_MS);
    await page.mouse.down();
    await page.mouse.up();
    const watch = await slidesSeen(page);
    console.log(`[still-slides] hand ${JSON.stringify(watch)}`);
    expect(watch.changed, 'the hand took the new order').toBe(true);
    expect(await handIds(page), 'it landed between the third and fourth cards').toEqual([b, c, a, d, e]);
    expect(watch.seen, `nothing slid in the ${WATCH_MS} ms after the order changed`).toEqual([]);
    await expect(page.locator(`${HAND_CARDS}[data-hand-flip]`), 'no card is marked as sliding').toHaveCount(0);
  } finally {
    await stack.stop();
  }
});

test(titled('reduced motion: an ordering row dropped in a new place moves there without sliding, and so do the rows it pushed along'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice } = await startScenarioMatch(browser, stack, 'order-drag-ponder');
    const page = alice.page;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await resizeWindow(page, { width: 1280, height: 800 });

    const ponder = await offeredCard(page, 'Ponder', { zone: 'hand', timeout: 30_000, message: 'alice is offered Ponder' });
    await castCard(page, ponder!);
    await expect.poll(() => promptMethod(page), { timeout: 20_000, message: 'Ponder’s order opened' }).toBe('order');
    const dest = page.getByTestId('zone-dest');
    const ids = () => dest.locator(':scope > li').evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-card-id'))));
    await expect(dest.locator(':scope > li'), 'the three looked-at cards').toHaveCount(3);
    const [a, b, c] = (await ids()) as [number, number, number];
    const card = (id: number) => page.getByTestId('live-prompt').locator(`li[data-card-id="${id}"]`);

    await watchSlides(page, ORDER_ROWS, WATCH_MS);
    await dragRowOnto(page, card(c), card(a), 'before');
    const watch = await slidesSeen(page);
    console.log(`[still-slides] rows ${JSON.stringify(watch)}`);
    expect(watch.changed, 'the rows took the new order').toBe(true);
    expect(await ids(), 'the third card is first').toEqual([c, a, b]);
    expect(watch.seen, `nothing slid in the ${WATCH_MS} ms after the order changed`).toEqual([]);
  } finally {
    await stack.stop();
  }
});

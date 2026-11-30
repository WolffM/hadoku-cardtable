/**
 * The front page's featured match is a picture of a game, never a board to point at (the Major's
 * after-action list, item 36: "Front-page featured match: hovering stacked cards (enchanted, equipped,
 * stacked lands) expands inside the small player. It shouldn't.").
 *
 * The preview's frame took no pointer with `pointer-events: none`, which its children inherit, and some
 * of them set back: a card stacked in a pile is one (`card.css`, `.board-card__pile > .board-card`), so
 * the pointer reached it and the board's card view opened inside the card. The frame is `inert` now:
 * nothing in it is hit, whatever its own stylesheet says.
 *
 * `tp-tooltips.state` enchants alice's Grizzly Bears with Arcane Flight: the aura is drawn stacked on the
 * creature. Bob concedes, and carol's front page plays the recording on its card.
 */
import { expect, test } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { makeTitled, resizeWindow } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

test(titled('hovering a stacked card in the front page’s featured match opens nothing, and nothing in it is hit'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice, bob, matchId } = await startScenarioMatch(browser, stack, 'tp-tooltips');
    await expect(alice.page.locator('.board-card__pile > .board-card').first(), 'alice’s aura is stacked on her bears').toBeAttached({ timeout: 30_000 });
    await bob.page.getByTestId('live-concede').click();
    await bob.page.getByTestId('live-concede-yes').click();
    await expect(alice.page.getByTestId('game-result'), 'the game is over').toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await alice.context.request.get(`${stack.origin}${PREFIX}/api/replays/${matchId}`)).status(), { timeout: 30_000, message: 'the recording is there' }).toBe(200);

    const carol = await openFriend(browser, 'carol');
    const front = carol.page;
    await resizeWindow(front, { width: 1280, height: 800 });
    await front.goto(`${stack.origin}${PREFIX}/`);
    const featured = front.getByTestId('featured-match');
    await expect(featured.getByTestId('featured-match-tag')).toHaveText('REPLAY', { timeout: 30_000 });

    // A stacked card the card's window shows: its middle, on the page.
    const stacked = featured.locator('.board-card__pile > .board-card');
    const middle = async (): Promise<{ x: number; y: number } | null> => {
      const view = await featured.locator('.featured-match__viewport').boundingBox();
      for (const box of await Promise.all((await stacked.all()).map((c) => c.boundingBox()))) {
        if (box === null || view === null) continue;
        const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        if (at.x > view.x && at.x < view.x + view.width && at.y > view.y && at.y < view.y + view.height) return at;
      }
      return null;
    };
    await expect.poll(middle, { timeout: 60_000, message: 'the featured board shows a stacked card' }).not.toBeNull();
    const at = (await middle())!;

    const hit = await front.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return el === null || el.closest('.featured-match__frame') === null ? 'outside the board' : `${el.tagName.toLowerCase()}.${el.className}`;
    }, at);
    expect(hit, 'the pointer over the stacked card reaches nothing inside the featured board').toBe('outside the board');

    await front.mouse.move(at.x, at.y);
    await front.waitForTimeout(800);
    await expect(front.locator('[data-inspect]'), 'no card view opens on the front page').toHaveCount(0);
  } finally {
    await stack.stop();
  }
});

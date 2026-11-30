/**
 * A face's overlay stays on the face when a watcher switches sides (the Major's after-action list,
 * item 29: "Petal effect visual bug above [a player]'s icon, a regression (fixed 3× before), seen on
 * the match screen").
 *
 * An overlay is placed by measuring its face, and was measured again only when the face, its parent or
 * its host resized. Three earlier fixes each caught one way a face moved without that (a hidden member
 * list, a scrolling list); the reporter's own one is not in the record. `room/look.tsx` now watches the
 * face itself, whatever moves it. Here alice's face is moved inside its seat by an offset that resizes
 * nothing (the class, not one case: red on the base), and a watcher's Switch sides, there and back, keeps
 * the petals on her face.
 */
import { expect, test } from '@playwright/test';

import { FRIENDS } from './identities.ts';
import { dress, expectDecorOver, servePictures } from './looks.ts';
import { makeTitled } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { enterMatch } from './play/enter.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

test.describe.configure({ mode: 'serial' });

const forge = forgeAvailability();
const titled = makeTitled(forge);

const PICTURES = 'https://cdn.e2e-w131d.test';
const PICTURE = `${PICTURES}/alice.svg`;

test(titled('alice’s petals stay on her face when it moves and nothing resizes, and when a watcher switches sides'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    const carol = await openFriend(browser, 'carol');
    for (const f of [alice, bob, carol]) {
      await servePictures(f.context, PICTURES);
      await servePictures(f.context, `${stack.origin}/watchparty/media/sprites`);
    }
    await dress(alice.context.request, stack.origin, FRIENDS.alice.key, {
      source: 'upload',
      url: PICTURE,
      sprite: 'sage',
      name: FRIENDS.alice.name,
      cosmetics: { overlay: 'overlay.petals' },
    });
    const { matchId, roomUrl } = await enterMatch(alice, bob, stack.origin);

    await carol.page.goto(roomUrl);
    await carol.page.waitForURL(new RegExp(`#/match/${matchId}$`), { timeout: 60_000 });
    await expect(carol.page.locator('.live[data-role="watcher"]'), 'carol watches').toBeVisible({ timeout: 30_000 });
    const face = carol.page.locator('[data-player-face]').getByTestId('seat-avatar').and(carol.page.locator(`img[src="${PICTURE}"]`));
    await expect(face, 'carol sees alice’s picture').toHaveCount(1, { timeout: 30_000 });
    await expect(carol.page.locator('[data-player-face] .face-decor .hc-petal').first(), 'alice wears petals').toBeAttached();
    await expectDecorOver(carol.page, face, 'carol, before switching sides');

    const before = await face.boundingBox();
    await carol.page.addStyleTag({ content: `[data-player-face] img[src="${PICTURE}"] { position: relative; top: 14px; left: 6px; }` });
    await expect.poll(async () => (await face.boundingBox())?.y, { message: 'alice’s face moved, and no box around it resized' }).toBe((before?.y ?? 0) + 14);
    await expectDecorOver(carol.page, face, 'carol, after the face moved inside its seat');

    const flip = carol.page.getByTestId('perspective-flip');
    for (const turn of ['switched once', 'switched back']) {
      const from = await face.boundingBox();
      await flip.click();
      await expect.poll(async () => (await face.boundingBox())?.y, { message: `${turn}: alice’s face moved` }).not.toBe(from?.y);
      await expectDecorOver(carol.page, face, `carol, ${turn}`);
    }
  } finally {
    await stack.stop();
  }
});

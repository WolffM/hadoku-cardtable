/*
 * A draft watcher sees the drafter's sideboard (Draft Major #1): someone watching a seat was shown every
 * pick as one pool, the cards the drafter had moved to their sideboard among them, because the watcher's
 * pool drew no split and no route answered a watcher the seat's saved one. The drafter here moves a pick
 * to the sideboard, picks on, and the watcher finds that card in the watched seat's sideboard pile,
 * where nothing drags.
 */
import { expect, test } from '@playwright/test';

import { pickFromPack } from './draftActions.ts';
import { fillWithAi, readyPod, sitPodAt, spectate } from './podSeats.ts';
import { PREFIX } from './identities.ts';
import { makeTitled, resizeWindow, roomIdFromAddress } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
const PACK_TIMEOUT = 90_000;

test(titled('a draft watcher sees the watched seat’s sideboard, and moves none of it'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);

  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    await alice.page.goto(`${stack.origin}${PREFIX}/`);
    await submitCreateRoom(alice.page, { name: `e2e w133a watch ${Date.now()}`, gameType: 'draft' });
    const roomId = await roomIdFromAddress(alice.page);
    await bob.page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
    for (const p of [alice, bob]) await expect(p.page.getByTestId('draft-lobby'), `${p.name}: joined the room`).toBeVisible({ timeout: UI_TIMEOUT });

    // "Which seat is mine" reads `/session/whoami`, which this edge does not serve (`draftActions.ts`'s `dealPod`).
    const readRoom = async () =>
      (await alice.page.evaluate(
        (id) => fetch(`${window.location.pathname.replace(/(\/room\/[^/]+)?\/?$/, '/')}api/rooms/${id}`).then((r) => r.json()),
        roomId,
      )) as { members: { id: string; name: string }[] };
    let members: { id: string; name: string }[] = [];
    await expect
      .poll(
        async () => {
          members = (await readRoom()).members;
          return [alice, bob].every((p) => members.some((m) => m.name === `e2e-${p.name}`));
        },
        { timeout: UI_TIMEOUT, message: 'both are the room’s members' },
      )
      .toBe(true);
    for (const p of [alice, bob]) {
      const me = members.find((m) => m.name === `e2e-${p.name}`)!;
      await p.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: `e2e-${p.name}` } }));
      await p.page.reload();
      await resizeWindow(p.page, { width: 1280, height: 800 });
    }

    // Bob gives his seat back and watches; alice drafts against the AI.
    await spectate(bob.page, UI_TIMEOUT);
    await sitPodAt(alice.page, 0);
    await readyPod(alice.page);
    await fillWithAi(alice.page, UI_TIMEOUT);
    for (const p of [alice, bob]) await expect(p.page.getByTestId('pod'), `${p.name}: the pod is dealt`).toBeVisible({ timeout: UI_TIMEOUT });
    await expect(bob.page.getByTestId('draft-screen'), 'bob watches').toHaveAttribute('data-viewer', 'watcher', { timeout: UI_TIMEOUT });
    const grid = alice.page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'grid' });
    if ((await grid.getAttribute('aria-pressed')) !== 'true') await grid.click();

    const poolCount = (page: typeof alice.page) => page.getByTestId('pool-count');
    for (let n = 1; n <= 3; n++) {
      await expect(alice.page.locator('[data-testid="pack"] button[data-testid="card"]:not([disabled])').first()).toBeVisible({ timeout: PACK_TIMEOUT });
      await pickFromPack(alice.page, 0);
      await expect(poolCount(alice.page)).toHaveText(String(n), { timeout: PACK_TIMEOUT });
    }

    // Alice moves a pick to her sideboard, and it is saved as her pod's build.
    const tile = alice.page.locator('[data-testid="pool-main"] .pile__stack > .pool__tile').last();
    const sided = (await tile.locator('.card__name').first().textContent())!.trim();
    const saved = alice.page.waitForResponse((r) => r.url().includes('/api/drafts/') && r.url().endsWith('/deck') && r.request().method() === 'PUT');
    await tile.dragTo(alice.page.getByTestId('pool-sideboard'), { sourcePosition: { x: 12, y: 6 } });
    await expect(alice.page.getByTestId('pool-side').locator('.card__name')).toHaveText([sided]);
    expect((await saved).status(), 'the split is saved').toBe(200);
    console.log(`[w133a] alice sideboarded ${sided}`);

    // She picks on: the watcher's view of her picks reads her build again with it.
    await expect(alice.page.locator('[data-testid="pack"] button[data-testid="card"]:not([disabled])').first()).toBeVisible({ timeout: PACK_TIMEOUT });
    await pickFromPack(alice.page, 0);
    await expect(poolCount(alice.page)).toHaveText('4', { timeout: PACK_TIMEOUT });
    await expect(poolCount(bob.page), 'bob sees her fourth pick').toHaveText('4', { timeout: UI_TIMEOUT });

    const side = bob.page.getByTestId('pool-side');
    await expect(side, 'the watched seat’s sideboard pile').toBeVisible({ timeout: UI_TIMEOUT });
    await expect(side.locator('.card__name'), 'holding the card she moved there').toHaveText([sided], { timeout: UI_TIMEOUT });
    await expect(bob.page.getByTestId('pool-main').locator('.card__name', { hasText: sided }), 'and not among her deck').toHaveCount(0);
    await expect(bob.page.locator('[data-testid="pool"] [draggable="true"]'), 'nothing of hers drags for him').toHaveCount(0);
  } finally {
    // `stack.stop()` closes every `openFriend` context itself (`w72-pod.spec.ts`'s note).
    await stack.stop();
  }
});

/**
 * A watcher sees the combat it watches (Draft Major #1: "spectators never see attack/block arrows").
 *
 * The lasting attack and block arrows were drawn by the pointer layer (`live/gestures/`), which a
 * watcher's board never installs, so a watcher saw creatures marked attacking and nothing pointing
 * anywhere. Its board now draws the same arrows from the same combat, with no pointer layer under them.
 *
 * Scenario `menace-block`: bob (seat 1) attacks alice (seat 0) with Boggart Brute; alice holds two
 * Walls of Stone. Carol opens the match by its link and watches: she sees the Brute's attack arrow from
 * the start, and the block arrow once alice puts a wall on it, as alice and bob do; and nothing she
 * does reaches the match.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why. Serves the prebuilt `apps/ui/dist`. Filmed with `video=true`: both screens.
 */
import { expect, test, type Page } from '@playwright/test';

import { makeTitled, says } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { assignBlock, attackingCards, ownBattlefieldCards, passDeclareAttackers } from './play/combat.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { matchUrl, startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[w131c arrows] ${JSON.stringify({ step, data })}`);

/** Every lasting combat arrow `page` draws, by key and role, sorted. */
const arrows = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="stack-target-arrow"]'))
      .map((el) => `${el.getAttribute('data-role') ?? ''} ${el.getAttribute('data-key') ?? ''}`)
      .filter((s) => s.startsWith('attack ') || s.startsWith('block '))
      .sort(),
  );

test(titled('a watcher sees the attack and the block it watches, as the seats do'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const seated = await startScenarioMatch(browser, stack, 'menace-block');
    const alice = seated.alice.page;
    const bob = seated.bob.page;
    await expect(attackingCards(alice), 'the scenario declared the Brute attacking').toHaveCount(1);
    const brute = Number(await attackingCards(alice).first().getAttribute('data-board-card'));
    const wall = Number(await ownBattlefieldCards(alice).first().getAttribute('data-board-card'));

    const carol = await openFriend(browser, 'carol');
    await carol.page.goto(matchUrl(stack.origin, seated.matchId));
    await expect(carol.page.locator('.live[data-role="watcher"]'), 'carol watches').toBeVisible({ timeout: 60_000 });

    const attack = `attack combat:${brute}`;
    await expect.poll(() => arrows(carol.page), { timeout: 15_000, message: 'the watcher sees the Brute attack' }).toContain(attack);
    await expect.poll(() => arrows(bob), { timeout: 15_000, message: 'as its attacker does' }).toContain(attack);
    log('attack', { carol: await arrows(carol.page), bob: await arrows(bob) });

    await passDeclareAttackers(bob);
    await expect.poll(() => says(alice), { timeout: 90_000, message: 'the block window is open for alice' }).toMatch(/select creatures to block/i);
    await assignBlock(alice, wall, brute);
    const block = `block block:${wall}:${brute}`;
    await expect.poll(() => arrows(alice), { timeout: 10_000, message: 'alice blocks the Brute with a wall' }).toContain(block);
    await expect.poll(() => arrows(carol.page), { timeout: 10_000, message: 'and the watcher sees the block' }).toContain(block);
    log('block', { carol: await arrows(carol.page), alice: await arrows(alice) });

    // A watcher's pointer still reaches nobody: a press on the wall and a drag onto the Brute send nothing.
    const before = await arrows(alice);
    const from = carol.page.locator(`[data-board-card="${wall}"]`);
    const to = carol.page.locator(`[data-board-card="${brute}"]`);
    await from.dragTo(to);
    await carol.page.waitForTimeout(1_000);
    expect(await arrows(alice), 'nothing carol did reached the match').toEqual(before);
    // On the board: the room's chat divider always carries `data-dragging` ("0" at rest), outside it.
    expect(await carol.page.locator('.live [data-dragging], .live[data-dragging], .live [data-aiming], .live[data-aiming]').count(), 'and no gesture of hers is drawn').toBe(0);
  } finally {
    await stack.stop();
  }
});

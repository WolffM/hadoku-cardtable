/**
 * A Commander deck against a deck with no commander, end to end in real Forge (the operator, 2026-12-29:
 * "can we make it so a commander deck can play against a normal standard deck?").
 *
 * Alice has a Commander deck of her own (`PUT /api/me/built/:id`, format `commander`), over this stack's
 * fixture catalog. She makes a Classic room, opens Room settings → Rules → Edit, presses the Commander
 * preset and "Decks with no commander too", and saves. Her deck card offers her own Commander deck; bob's
 * offers the era's library decks with the era picker beside them, since the era checks a deck with no
 * command zone (`@hadoku/shared`'s `seatDeckRule`). Both ready, and the match is one Commander game: her
 * commander in her command zone, his empty and not drawn, both at Commander's 40.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why.
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { lifeOf, makeTitled, MATCH_URL } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** A mono-coloured legendary creature in the fixture catalog (`e2e/fixtures/sets-catalog.json`) and 99 basics of its colour. */
const commanderDck = (name: string): string => `[metadata]\nName=${name}\n[Commander]\n1 Lumra, Bellow of the Woods\n[Main]\n99 Forest\n`;

forgeTest(titled('a Classic room set to Commander with decks with no commander too seats a Commander deck against a library deck, as one Commander game'), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const alice = await openFriend(browser, 'alice');
  const bob = await openFriend(browser, 'bob');
  try {
    const stamp = Date.now();
    const name = `Lumra ${stamp}`;
    const id = `built:${randomUUID()}`;
    const saved = await alice.context.request.put(`${stack.origin}${PREFIX}/api/me/built/${encodeURIComponent(id)}`, { data: { name, format: 'commander', dck: commanderDck(name) } });
    expect(saved.status(), 'alice saves a Commander deck').toBe(200);

    await alice.page.goto(`${stack.origin}${PREFIX}/`);
    await submitCreateRoom(alice.page, { name: `commander vs plain ${stamp}`, mode: 'classic' });
    await alice.page.waitForURL(/\/room\/r-[0-9a-f]{12}$/, { timeout: 30_000 });
    const roomUrl = alice.page.url();
    await bob.page.goto(roomUrl);
    await expect(bob.page.getByTestId('constructed'), 'bob is in the room alice made').toBeVisible({ timeout: 30_000 });

    await alice.page.getByTestId('match-rules').click({ timeout: 30_000 });
    await alice.page.getByTestId('room-ruleset').click();
    await expect(alice.page.getByTestId('room-rules')).toBeVisible();
    await alice.page.getByTestId('ruleset-preset-commander').click();
    await alice.page.getByTestId('ruleset-plainDecks').click();
    await expect(alice.page.getByTestId('ruleset-plainDecks')).toHaveAttribute('aria-pressed', 'true');
    await alice.page.getByTestId('room-rules-save').click();
    await expect(alice.page.getByTestId('room-rules')).toHaveCount(0);

    const mine = alice.page.getByTestId('deck-mine').locator(`[data-deck-id="mine:${id}"]`);
    await expect(mine, 'alice: her Commander deck is offered').toBeVisible({ timeout: 30_000 });
    await mine.click();
    await expect(alice.page.getByTestId('ready-toggle'), 'alice: the Commander deck is legal here').toBeEnabled({ timeout: 30_000 });

    const library = bob.page.getByTestId('deck-mine').locator('[data-testid="deck-option"]:not([data-deck-id^="mine:"])').first();
    await expect(library, "bob: the era's library decks are offered beside a command zone").toBeVisible({ timeout: 30_000 });
    await expect(bob.page.locator('[data-testid="format-tabs"], [data-testid="format-fixed"]'), 'bob: the era that checks a deck with no commander').not.toHaveCount(0);
    await library.click();
    await expect(bob.page.getByTestId('ready-toggle'), 'bob: a deck with no commander is legal here').toBeEnabled({ timeout: 30_000 });

    await alice.page.getByTestId('ready-toggle').click();
    await expect(alice.page.getByTestId('ready-toggle')).toHaveAttribute('aria-pressed', 'true');
    await bob.page.getByTestId('ready-toggle').click();
    for (const f of [alice, bob]) {
      await f.page.waitForURL(MATCH_URL, { timeout: 120_000 });
      await expect(f.page.locator('[aria-label="Game board"]')).toBeVisible({ timeout: 30_000 });
      await expect(lifeOf(f.page, 'me'), `${f.name}: Commander's 40`).toHaveText('40', { timeout: 60_000 });
      await expect(lifeOf(f.page, 'opp'), `${f.name}: the opponent's 40`).toHaveText('40', { timeout: 60_000 });
    }
    await expect(alice.page.locator('.seat [data-zone="command"][data-owner="you"]'), 'alice: her commander is in her command zone').toBeVisible({ timeout: 60_000 });
    await expect(bob.page.locator('.seat [data-zone="command"][data-owner="them"]'), "bob: alice's commander, across the table").toBeVisible({ timeout: 60_000 });
    await expect(bob.page.locator('.seat [data-zone="command"][data-owner="you"]'), 'bob: no commander, no command zone').toHaveCount(0);
    console.log(`[commander-vs-plain] room ${roomUrl}; a Commander deck and a library deck on one board at 40`);
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});

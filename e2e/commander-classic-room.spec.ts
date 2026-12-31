/**
 * Commander in a Classic room, end to end in real Forge (rhomancer, 2026-12-22: "can't set up commander").
 *
 * Alice and bob each have a Commander deck of their own (`PUT /api/me/built/:id`, format `commander`),
 * over this stack's fixture catalog. Alice makes a Classic room, opens Room settings → Rules → Edit: the
 * popover closes as the dialog opens, so nothing is drawn over the rules. She presses the Commander
 * preset, which stays pressed, and saves. The room's deck card then offers each player their own command
 * decks under My decks, beside the era picker that checks a deck with no commander (a command zone seats
 * those too) and narrows no Commander deck; the server takes them
 * on every card under the room's rules rather than the era's (`routes.ts`'s `seatRulesOf`), both ready,
 * and the match starts with each seat's commander in its command zone.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why.
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { makeTitled } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { MATCH_URL } from './play/enter.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** A mono-coloured legendary creature in the fixture catalog (`e2e/fixtures/sets-catalog.json`) and 99 basics of its colour. */
const commanderDck = (name: string, commander: string, basic: string): string => `[metadata]\nName=${name}\n[Commander]\n1 ${commander}\n[Main]\n99 ${basic}\n`;

/** Saves a built Commander deck as `f`, the way the Decks page saves one; its built id. */
async function saveCommanderDeck(f: Friend, origin: string, name: string, commander: string, basic: string): Promise<string> {
  const id = `built:${randomUUID()}`;
  const res = await f.context.request.put(`${origin}${PREFIX}/api/me/built/${encodeURIComponent(id)}`, { data: { name, format: 'commander', dck: commanderDck(name, commander, basic) } });
  expect(res.status(), `${f.name} saves a Commander deck`).toBe(200);
  return id;
}

forgeTest(titled('a Classic room set to Commander offers each player their own command decks and starts the match with both commanders'), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const alice = await openFriend(browser, 'alice');
  const bob = await openFriend(browser, 'bob');
  try {
    const stamp = Date.now();
    const decks = [
      { f: alice, id: await saveCommanderDeck(alice, stack.origin, `Lumra ${stamp}`, 'Lumra, Bellow of the Woods', 'Forest') },
      { f: bob, id: await saveCommanderDeck(bob, stack.origin, `Dragonhawk ${stamp}`, "Dragonhawk, Fate's Tempest", 'Mountain') },
    ];

    await alice.page.goto(`${stack.origin}${PREFIX}/`);
    await submitCreateRoom(alice.page, { name: `commander classic ${stamp}`, mode: 'classic' });
    await alice.page.waitForURL(/\/room\/r-[0-9a-f]{12}$/, { timeout: 30_000 });
    const roomUrl = alice.page.url();
    await bob.page.goto(roomUrl);
    await expect(bob.page.getByTestId('constructed'), 'bob is in the room alice made').toBeVisible({ timeout: 30_000 });

    // Rules: the popover gives way to the dialog, and the Commander preset reads pressed.
    await alice.page.getByTestId('match-rules').click({ timeout: 30_000 });
    await alice.page.getByTestId('room-ruleset').click();
    await expect(alice.page.getByTestId('room-rules')).toBeVisible();
    await expect(alice.page.getByTestId('match-rules-popover'), 'nothing of Room settings is left over the rules').toHaveCount(0);
    await alice.page.getByTestId('ruleset-preset-commander').click();
    await expect(alice.page.getByTestId('ruleset-preset-commander')).toHaveAttribute('aria-pressed', 'true');
    await expect(alice.page.getByTestId('ruleset-command-tab-commander')).toHaveAttribute('aria-selected', 'true');
    await alice.page.getByTestId('room-rules-save').click();
    await expect(alice.page.getByTestId('room-rules')).toHaveCount(0);

    for (const { f, id } of decks) {
      const tile = f.page.getByTestId('deck-mine').locator(`[data-deck-id="mine:${id}"]`);
      await expect(tile, `${f.name}: their Commander deck is offered`).toBeVisible({ timeout: 30_000 });
      // A command zone seats decks with no commander too, and the era checks those: it is drawn, and hides no Commander deck.
      await expect(f.page.locator('[data-testid="format-tabs"], [data-testid="format-fixed"]'), `${f.name}: the era that checks a deck with no commander is drawn beside the Commander decks`).not.toHaveCount(0);
      await tile.click();
      await expect(f.page.getByTestId('ready-toggle'), `${f.name}: the Commander deck is legal here`).toBeEnabled({ timeout: 30_000 });
    }

    await alice.page.getByTestId('ready-toggle').click();
    await expect(alice.page.getByTestId('ready-toggle')).toHaveAttribute('aria-pressed', 'true');
    await bob.page.getByTestId('ready-toggle').click();
    for (const f of [alice, bob]) {
      await f.page.waitForURL(MATCH_URL, { timeout: 120_000 });
      await expect(f.page.locator('[aria-label="Game board"]')).toBeVisible({ timeout: 30_000 });
      await expect(f.page.locator('.seat [data-zone="command"][data-owner="you"]'), `${f.name}: their commander is in their command zone`).toBeVisible({ timeout: 60_000 });
    }
    console.log(`[commander-classic] room ${roomUrl}; both seats on the board with a command zone`);
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});

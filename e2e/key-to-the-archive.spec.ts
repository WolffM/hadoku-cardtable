/**
 * The operator, 2026-12-30, of Key to the Archive (an Alchemy: Innistrad card in their Smokestack cube):
 * "lets make that card playable".
 *
 * When it enters, Forge's `DraftEffect` makes three cards from its spellbook that sit in no zone and asks
 * `chooseSingleCardForZoneChange` for one (Booster Tutor's `MakeCard` asks for a name instead). The
 * drafted card goes to hand, then a card is discarded. No state walk reaches a card in no zone, so the
 * bridge sends the offered ones before the ask (`SeatGuiFrames.showOffZoneCards`); without that they drew
 * as "card #121".
 *
 * Scenario `key-to-the-archive`: alice casts it from a hand of it and an Island. Her decision window
 * draws three named spellbook cards; she takes one, then discards the Island; the drafted card is her
 * hand, and the Key is on her battlefield tapped.
 */
import { expect, test, type Page } from '@playwright/test';

import { castByDrag, graveyardCount, handCardNamed, isTapped, livePrompt, makeTitled, ownNamed, passOverStack, says } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { answerPrompt } from './play/prompts.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** Key to the Archive's spellbook, as its Forge script lists it. */
const SPELLBOOK = [
  'Approach of the Second Sun', 'Day of Judgment', 'Time Warp', 'Counterspell', 'Demonic Tutor', 'Doom Blade', 'Lightning Bolt',
  'Claim the Firstborn', 'Krosan Grip', 'Regrowth', 'Despark', 'Electrolyze', 'Growth Spiral', 'Lightning Helix', 'Putrefy',
];

const handNames = (page: Page): Promise<string[]> =>
  page.locator('[data-zone="hand"][data-owner="you"] .card__name').allTextContents().then((t) => t.map((s) => s.trim()));

forgeTest(titled('Key to the Archive drafts one of three spellbook cards shown in the decision window, then discards'), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const { alice, bob } = await startScenarioMatch(browser, stack, 'key-to-the-archive');
  const pages = [alice.page, bob.page];

  const key = await handCardNamed(alice.page, 'Key to the Archive');
  expect(key, 'Key to the Archive is in alice’s hand').toBeDefined();
  const field = (await alice.page.locator('.seat[data-viewer] [data-zone="battlefield"]').boundingBox())!;
  await castByDrag(alice.page, stack, key!, { x: field.x + field.width / 2, y: field.y + field.height / 2 });
  console.log(`[key-archive] the Key is on the stack; alice says: "${await says(alice.page)}"`);

  // Pass until the draft opens: the only prompt naming spellbook cards.
  const draft = livePrompt(alice.page).filter({ has: alice.page.locator('.card__name', { hasText: new RegExp(`^(${SPELLBOOK.join('|')})$`) }) });
  const deadline = Date.now() + 90_000;
  while ((await draft.count()) === 0 && Date.now() < deadline) {
    for (const p of pages) await passOverStack(p);
    await alice.page.waitForTimeout(100);
  }
  await expect(draft, 'the spellbook draft opens on alice’s screen').toHaveCount(1);
  const offered = await draft.first().locator(':is(.prompt__cards, .prompt__list) > li').evaluateAll((els) =>
    els.map((e) => e.querySelector('.card__name')?.textContent?.trim() ?? ''),
  );
  console.log(`[key-archive] drafting from: [${offered.join(', ')}] (${await draft.first().getAttribute('data-method')})`);
  expect(offered, 'three cards are offered').toHaveLength(3);
  for (const name of offered) expect(SPELLBOOK, `"${name}" is a spellbook card`).toContain(name);

  await answerPrompt(alice.page);

  // Then the discard: a one-pick selection of her hand, the Island and the drafted card. She discards the Island.
  const discard = alice.page.locator('.live__prompt').filter({ hasText: /discard/i });
  await expect(discard, 'the discard opens on alice’s screen').toHaveCount(1, { timeout: 30_000 });
  const tiles = await discard.locator('.prompt__cards > li .card__name').allTextContents();
  console.log(`[key-archive] discarding from: [${tiles.map((t) => t.trim()).join(', ')}]`);
  expect(tiles.map((t) => t.trim()).sort(), 'it offers her hand: the Island and the drafted card').toHaveLength(2);
  await discard.locator('.prompt__cards > li').filter({ hasText: 'Island' }).first().locator('label').click();
  const ok = discard.getByTestId(/^(selection-done|prompt-submit)$/);
  if (await ok.isEnabled({ timeout: 1_000 }).catch(() => false)) await ok.click({ timeout: 2_000 }).catch(() => undefined);
  await expect(discard, 'the discard closes').toHaveCount(0, { timeout: 15_000 });

  await expect.poll(() => handNames(alice.page), { timeout: 15_000, message: 'her hand is the drafted card alone' }).toHaveLength(1);
  const hand = await handNames(alice.page);
  console.log(`[key-archive] alice's hand: [${hand.join(', ')}], graveyard ${await graveyardCount(alice.page, 'me')}`);
  expect(offered, 'the card left in her hand is the one she drafted, one of the three offered').toContain(hand[0]);
  await expect.poll(() => graveyardCount(alice.page, 'me'), { timeout: 10_000, message: 'the Island is in her graveyard' }).toBe('1');
  const [onField] = await ownNamed(alice.page, 'Key to the Archive');
  expect(onField, 'the Key is on alice’s battlefield').toBeDefined();
  expect(await isTapped(alice.page, onField!), 'and it entered tapped').toBe(true);
});

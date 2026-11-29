/**
 * The operator, 2026-11-28: hovering a keyword tag said "From an Effect"; it should name the card that
 * gave the keyword. Forge files a one-shot effect's keyword with no source (`Card.addChangedCardKeywords`
 * with no static ability), so the bridge journals which resolution made it (`PlayBridge.java`'s
 * `KeywordGrants`), and a static's keyword names its ability's host.
 *
 * `kw-source`: alice's Grizzly Bears fly by Levitation, and the Flying tag's tip names Levitation, on
 * both screens. She casts Jump on the Bears: the tip names Levitation and Jump.
 *
 * Needs a Forge build; without one the test SKIPS and its title says why.
 */
import { expect, test, type Page } from '@playwright/test';

import { boardCard, castAndPassUntil, makeTitled, offeredCard, ownNamed } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** The Flying tag's tip on card `id`, as `page` draws it; null while it wears none. */
const flyingTip = (page: Page, id: number): Promise<string | null> =>
  page.evaluate((cardId) => document.querySelector(`[data-board-card="${cardId}"] > .board-card__tags > [data-keyword="flying"]`)?.getAttribute('data-tip') ?? null, id);

test(titled('a granted keyword’s tip names the card that gave it: a static’s and a pump’s'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice, bob } = await startScenarioMatch(browser, stack, 'kw-source');
    const [bears] = await ownNamed(alice.page, 'Grizzly Bears');
    if (bears === undefined) throw new Error('no Grizzly Bears on alice’s battlefield');
    for (const [who, page] of [
      ['alice', alice.page],
      ['bob', bob.page],
    ] as const) {
      await expect.poll(() => flyingTip(page, bears), { timeout: 30_000, message: `${who}: the Bears’ Flying names Levitation` }).toMatch(/\(from Levitation\)$/);
    }

    const jump = await offeredCard(alice.page, 'Jump', { zone: 'hand', message: 'alice is offered Jump' });
    const named = async (): Promise<boolean> => /\(from Levitation, Jump\)$/.test((await flyingTip(alice.page, bears)) ?? '');
    await castAndPassUntil([alice.page, bob.page], stack, jump, [boardCard(alice.page, bears)], named);
    for (const [who, page] of [
      ['alice', alice.page],
      ['bob', bob.page],
    ] as const) {
      await expect.poll(() => flyingTip(page, bears), { timeout: 15_000, message: `${who}: Jump resolved and the Bears’ Flying names both` }).toMatch(/\(from Levitation, Jump\)$/);
    }
  } finally {
    await stack.stop();
  }
});

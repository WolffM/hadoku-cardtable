/**
 * Wave 131 §B, #32 — a player at Draft Major #1 asked for a +1/+1 counter to read as "+1/+1" rather
 * than the "+1" badge. `counterFace` (`games/magic/ui/src/play/Board.tsx`) now draws both halves.
 *
 * Scenario `glyph-rail`: two of alice's Grizzly Bears carry one +1/+1 counter each. On both screens
 * every plus counter's badge reads `+1/+1` and stays inside its card. `[w131b-counter]` lines are
 * the evidence, before and after.
 */
import { expect, test, type Page } from '@playwright/test';

import { makeTitled } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** Every +1/+1 badge on the page: what it says and whether it lies inside its card's face. */
function plusBadges(page: Page) {
  return page.locator('li.board-card .board-card__counter[data-counter="plus"]').evaluateAll((els) =>
    els.map((el) => {
      const face = el.closest('li.board-card')!.querySelector(':scope > .board-card__face')!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return { text: el.textContent ?? '', inside: r.left >= face.left - 1 && r.right <= face.right + 1 && r.top >= face.top - 1 && r.bottom <= face.bottom + 1 };
    }),
  );
}

test(titled('#32: a +1/+1 counter reads "+1/+1" on both screens, inside its card'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);

  const stack = await startPlayStack(forge);
  try {
    const { alice, bob } = await startScenarioMatch(browser, stack, 'glyph-rail');
    for (const [who, page] of [
      ['alice', alice.page],
      ['bob', bob.page],
    ] as const) {
      // The Bears fly in on entry, narrow and stacked: a badge is read only once both have settled on their cards.
      await expect
        .poll(async () => (await plusBadges(page)).map((b) => `${b.text} ${b.inside ? 'inside' : 'outside'}`).join(', '), {
          timeout: 60_000,
          message: `${who}: both counters drawn, settled inside their cards`,
        })
        .toBe('+1/+1 inside, +1/+1 inside');
      const badges = await plusBadges(page);
      expect(badges, `${who}: both counters drawn`).toHaveLength(2);
      console.log(`[w131b-counter] ${who} ${JSON.stringify(badges)}`);
      for (const b of badges) {
        expect(b.text, `${who}: the badge says what the counter adds`).toBe('+1/+1');
        expect(b.inside, `${who}: the badge lies inside its card`).toBe(true);
      }
    }
  } finally {
    await stack.stop();
  }
});

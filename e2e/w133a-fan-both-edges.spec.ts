/*
 * The desktop fan shows the partial edge of the next card on both sides (the operator, 2026-11-29,
 * settled in wave 131 as #28). The row draws the open card and three either side; a card past the
 * row is not drawn until the row is scrolled to it (AF187). Where the pack has a card past either
 * end of the row, the edge of that next card shows there, a sliver inside the pack's box, so the
 * row reads as going on; and the open card's own neighbours peek on each side, as the phone's
 * carousel does (`w90c-pack-fan.phone.spec.ts`, whose measurement this mirrors).
 *
 * Needs no Forge: a draft never touches it (the plain draft server `playwright.config.ts` starts).
 */
import { expect, test, type Page } from '@playwright/test';

import { openIndex, soloDraftPack, withAlice } from './w90c-touch.ts';

interface Rect {
  left: number;
  right: number;
  width: number;
}

/**
 * Each slot's box (null: not drawn), the pack's, and which slot is open, once the fan has come to
 * rest. A move slides every slot (`draft.css`'s `transition: transform` on a placed fan), and
 * `data-focused` moves before the slide ends: measured mid-slide, the card before the next one past
 * the row still covers it (nightlies on dded8b68a, 70083933a and 5f99a4b32 read 0 and 5 px).
 */
async function fanOf(page: Page): Promise<{ pack: Rect; slots: (Rect | null)[]; open: number }> {
  const pack = page.getByTestId('pack');
  await expect
    .poll(() => pack.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition && a.playState === 'running').length), {
      message: 'the fan has stopped sliding',
    })
    .toBe(0);
  return pack.evaluate((el) => {
    const box = (r: DOMRect): Rect => ({ left: r.left, right: r.right, width: r.width });
    const slots = [...el.querySelectorAll<HTMLElement>('.pack__slot')];
    return {
      pack: box(el.getBoundingClientRect()),
      slots: slots.map((s) => (getComputedStyle(s).display === 'none' ? null : box(s.getBoundingClientRect()))),
      open: slots.findIndex((s) => s.hasAttribute('data-focused')),
    };
  });
}

/** How much of slot `i` shows inside the pack's box, past the card stacked over it on the `side` it peeks from. */
function peekOf(fan: { pack: Rect; slots: (Rect | null)[] }, i: number, side: 'left' | 'right'): number {
  const card = fan.slots[i];
  const over = fan.slots[side === 'left' ? i + 1 : i - 1];
  if (card == null) return 0;
  const left = Math.max(card.left, fan.pack.left);
  const right = Math.min(card.right, fan.pack.right);
  // The part not under the card above it: left of its left edge, or right of its right edge.
  const visible = over == null ? right - left : side === 'left' ? Math.min(right, over.left) - left : right - Math.max(left, over.right);
  return Math.max(0, visible);
}

test('the desktop fan: the next card past either end of the row shows its edge, and the open card’s neighbours peek on both sides', async ({ browser }) => {
  await withAlice(browser, async (page) => {
    await soloDraftPack(page);
    const pack = page.getByTestId('pack');
    await expect(pack).toHaveAttribute('data-layout', 'fan');
    await expect(pack).toHaveClass(/pack--fan/);
    const count = Number(await pack.getAttribute('data-card-count'));
    expect(count, 'a whole first pack, longer than the row of seven').toBeGreaterThan(8);
    expect(await openIndex(page), 'the pack opens on its first card').toBe(0);

    // At the first card: the row is cards 0–6, and card 7, the next past its right end, shows its edge.
    let fan = await fanOf(page);
    const cardW = fan.slots[0]!.width;
    const right = peekOf(fan, 7, 'right');
    expect(right, 'the next card past the row’s right end shows its edge').toBeGreaterThan(8);
    expect(right, 'an edge, not the whole card').toBeLessThan(cardW * 0.5);

    // Into the middle of the pack: the row is cards 4–10, with 3 and 11 past its ends.
    for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => openIndex(page), { message: 'the arrow keys moved the open card along' }).toBe(7);
    fan = await fanOf(page);
    const before = peekOf(fan, 3, 'left');
    const after = peekOf(fan, 11, 'right');
    expect(before, 'the card before the row shows its edge on the left').toBeGreaterThan(8);
    expect(before, 'an edge, not the whole card').toBeLessThan(cardW * 0.5);
    expect(after, 'the card after the row shows its edge on the right').toBeGreaterThan(8);
    expect(after, 'an edge, not the whole card').toBeLessThan(cardW * 0.5);

    // The open card's own neighbours peek on each side.
    expect(peekOf(fan, 6, 'left'), 'the previous card peeks from the left').toBeGreaterThan(8);
    expect(peekOf(fan, 8, 'right'), 'the next card peeks from the right').toBeGreaterThan(8);

    // Every drawn card, edges included, stays inside the pack's box.
    for (const slot of fan.slots) {
      if (slot === null) continue;
      expect(slot.left, 'nothing is drawn left of the pack').toBeGreaterThanOrEqual(fan.pack.left - 1);
      expect(slot.right, 'nothing is drawn right of the pack').toBeLessThanOrEqual(fan.pack.right + 1);
    }
  });
});

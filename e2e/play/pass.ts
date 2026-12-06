/**
 * Passing a two-screen match on to a turn and playing a land into it, for the specs that need a
 * given seat's own main phase of a given turn (the restart specs). Both press by state only.
 */

import { expect, type Locator, type Page } from '@playwright/test';

import { clickHandCard, nextPhaseLive, offeredCard } from './board.ts';
import { railAt } from './combat.ts';

/** One side's battlefield cards on this screen: its viewer's own (`mine`) or the other seat's. */
export const lands = (page: Page, whose: 'mine' | 'theirs'): Locator =>
  page.locator(`.seat${whose === 'mine' ? '[data-viewer]' : ':not([data-viewer])'} [data-zone="battlefield"] [data-board-card]`);

/**
 * Pass both screens on until `turn` is `owner`'s own main phase, pressing by state only: the
 * active screen's End Turn, and its Next Phase where the end-step stop holds it — once per turn
 * and step.
 */
export async function passTo(owner: Page, other: Page, turn: number): Promise<void> {
  const pressed = new Set<string>();
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const at = await railAt(owner);
    if (at !== null && at.turn === turn && at.whose === 'yours' && at.phase === 'MAIN1') return;
    for (const page of [owner, other]) {
      const now = await railAt(page);
      if (now === null || now.whose !== 'yours' || now.turn >= turn) continue;
      const key = `${now.turn}:${now.phase}`;
      if (pressed.has(key)) continue;
      const end = page.getByTestId('live-button-end-turn');
      if (now.phase !== 'END_OF_TURN' && (await end.isEnabled())) {
        pressed.add(key);
        await end.click({ timeout: 2_000 }).catch(() => pressed.delete(key));
      } else if (now.live) {
        pressed.add(key);
        await nextPhaseLive(page).click({ timeout: 2_000 }).catch(() => pressed.delete(key));
      }
    }
    await owner.waitForTimeout(50);
  }
  throw new Error(`turn ${turn} never reached its own main phase: ${JSON.stringify(await railAt(owner))}`);
}

/** Play the hand's land of this name and wait for it on both screens. */
export async function playLand(page: Page, other: Page, name: string): Promise<void> {
  // Offered, not only held: after a restart the hand is drawn before Forge's window offers the land.
  const id = await offeredCard(page, name, { zone: 'hand', message: `the hand's ${name} is offered` });
  await clickHandCard(page, id);
  await expect(lands(page, 'mine'), `${name} on its owner's battlefield`).toHaveCount(1, { timeout: 15_000 });
  await expect(lands(other, 'theirs'), `${name} on the other screen`).toHaveCount(1, { timeout: 15_000 });
}

/**
 * A counter war, cast by hand: each seat releases its spell over its own battlefield, aims it at a spell on
 * the stack and pays, the other seat passing until the caster holds priority.
 */
import { expect, type Page } from '@playwright/test';

import { dragHandCard, handCardNamed, pressPaymentAuto, says, stackCount } from './board.ts';
import { answerPrompt, pickTiles, pressIfThere, sheetTiles } from './prompts.ts';

/** Release `name` over `seat`'s own battlefield, at the trailer's one point. */
export async function release(seat: Page, name: string): Promise<void> {
  const id = await handCardNamed(seat, name);
  expect(id, `${name} is in hand`).not.toBeUndefined();
  const field = (await seat.locator('.seat[data-viewer] [data-zone="battlefield"]').boundingBox())!;
  await expect.poll(() => dragHandCard(seat, id!, { x: field.x + field.width / 2, y: field.y + field.height * 0.35 }), { timeout: 10_000 }).toBe(true);
}

/** Pick `target` for a stack-target ask: its stack item, or its row of a choice list. */
export async function aim(seat: Page, target: string): Promise<boolean> {
  const list = seat.locator('section[data-prompt="getChoices"] li', { hasText: target }).first();
  if ((await list.count()) > 0) {
    await list.locator('label').click().catch(() => undefined);
    await pressIfThere(seat.locator('section[data-prompt="getChoices"] [data-testid="prompt-submit"]:enabled'));
    return true;
  }
  const item = seat.locator(`[data-stack-id][aria-label*="${target}"]`).first();
  if ((await item.count()) > 0 && /target/i.test(await says(seat))) {
    await item.click({ timeout: 1_000 }).catch(() => undefined);
    return true;
  }
  return false;
}

/**
 * `seat` casts `name` (at `target`) and pays, until the stack is `depth` deep. The other seat passes until
 * `seat` holds priority with the card offered; a release that came back to the hand (Forge had not
 * handed `seat` priority after all) is let go again. `alt` is an alternative cost's own question (Force of
 * Will's "Exile 1 card"), answered with the sheet's tile that starts with `alt.card`.
 */
export async function respond(seat: Page, other: Page, name: string, target: string | null, depth: number, opts: { alt?: { asks: RegExp; card: string } } = {}): Promise<void> {
  const inHand = seat.locator('.seat[data-viewer] [data-zone="hand"] [data-board-card]', { hasText: name });
  const offered = seat.locator('.seat[data-viewer] [data-zone="hand"] [data-board-card][data-selectable]', { hasText: name });
  const holds = seat.locator('[data-testid="live-decision-ok"]:enabled');
  const handBefore = await inHand.count();
  let released = 0;
  await expect
    .poll(
      async () => {
        const said = await says(seat);
        const altAsks = opts.alt !== undefined && opts.alt.asks.test(said);
        const asking = (await seat.locator('[data-testid="live-prompt"]').count()) > 0 || /pay|choose|select|target/i.test(said) || altAsks;
        if ((await stackCount(seat)) >= depth && !asking) return true;
        if (altAsks) {
          const tile = (await sheetTiles(seat)).find((t) => t.text.startsWith(opts.alt!.card));
          if (tile !== undefined) await pickTiles(seat, [tile.id]);
          return false;
        }
        if (target !== null && (await aim(seat, target))) return false;
        if (await pressPaymentAuto(seat)) return false;
        if (asking) {
          await answerPrompt(seat).catch(() => null);
          return false;
        }
        if ((await inHand.count()) < handBefore || Date.now() - released < 2_000) return false;
        if ((await holds.count()) > 0 && (await offered.count()) > 0) {
          await release(seat, name);
          released = Date.now();
        } else {
          await pressIfThere(other.locator('[data-testid="live-decision-ok"]:enabled'));
        }
        return false;
      },
      { timeout: 60_000, intervals: [300], message: `${name} is on the stack (${depth})` },
    )
    .toBe(true);
}

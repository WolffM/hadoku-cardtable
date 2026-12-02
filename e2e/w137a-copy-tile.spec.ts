/**
 * Wave 137 §A2, #6 — a copy's tile in a prompt wears the board's copy mark. Heirloom Epic's tap choice
 * (Forge's `InputSelectCardsForConvokeOrImprovise`, drawn as `SelectionPrompt`'s tiles) listed a Clone and
 * the creature it copies as two identical tiles. `promptTileFor` (`games/magic/ui/src/play/prompts/PromptShell.tsx`)
 * now carries the lookup's `copyOf` onto the tile and `CardTile` draws the board's own mark
 * (`games/magic/ui/src/play/copyMark.tsx`) from it.
 *
 * Scenario `w137a-copy-tile`: alice casts Clone as a copy of her Grizzly Bears, then activates Heirloom
 * Epic. The tap choice lists both creatures as tiles; only the Clone's wears the copy mark, its tip
 * reads "Clone, copying Grizzly Bears", and hovering the mark shows that tip in the board's tooltip
 * (`tipAt` finds a tile's mark by its box). `[w137a-tile]` lines are the evidence.
 */
import { expect, test, type Page } from '@playwright/test';

import { castCard, clickPermanent, handCardNamed, makeTitled, ownNamed, passOverStack } from './play/board.ts';
import { confirmOpen, confirmYes } from './play/confirm.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { answerPrompt } from './play/prompts.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[w137a-tile] ${JSON.stringify({ step, data })}`);

const onBattlefield = (page: Page, id: number) => page.locator(`[data-zone="battlefield"] [data-board-card="${id}"]`);
const nameOf = (page: Page, id: number): Promise<string> =>
  onBattlefield(page, id).locator('.card__name').first().textContent().then((t) => (t ?? '').trim());
const tile = (page: Page, id: number) => page.locator(`[data-testid="live-selection-host"] [data-testid="prompt-cards"] > li[data-card-id="${id}"]`);
const tileMark = (page: Page, id: number) => tile(page, id).locator('[data-mark="copy"]');

/** What the board's tooltip says now, or null when none is showing. */
const shownTip = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="board-tip"]');
    return el === null || getComputedStyle(el).visibility === 'hidden' ? null : (el.textContent ?? '').trim();
  });

test(titled('#6: in Heirloom Epic’s tap choice the Clone’s tile wears the copy mark and the Bears’ does not, tip "Clone, copying Grizzly Bears", and hovering the mark shows it'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);

  const stack = await startPlayStack(forge);
  try {
    const { alice, bob } = await startScenarioMatch(browser, stack, 'w137a-copy-tile');
    const pages = [alice.page, bob.page];

    let bears: number | undefined;
    await expect.poll(async () => (bears = (await ownNamed(alice.page, 'Grizzly Bears'))[0]), { timeout: 30_000, message: 'the Bears are on alice’s battlefield' }).not.toBeUndefined();
    let epic: number | undefined;
    await expect.poll(async () => (epic = (await ownNamed(alice.page, 'Heirloom Epic'))[0]), { timeout: 30_000, message: 'Heirloom Epic is on alice’s battlefield' }).not.toBeUndefined();
    let clone: number | undefined;
    await expect.poll(async () => (clone = await handCardNamed(alice.page, 'Clone')), { timeout: 30_000, message: 'Clone is in alice’s hand' }).not.toBeUndefined();
    log('cards', { bears, epic, clone });

    await castCard(alice.page, clone!);
    // Both pass until Clone resolves; alice says yes to the copy and picks the Bears (the one creature it may copy).
    const resolved = async () =>
      (await onBattlefield(alice.page, clone!).count()) > 0 && (await alice.page.locator('[data-zone="stack"][data-count="0"]').count()) > 0;
    const deadline = Date.now() + 90_000;
    while (!(await resolved()) && Date.now() < deadline) {
      if (await confirmOpen(alice.page)) {
        await confirmYes(alice.page).click({ timeout: 1_000 }).catch(() => undefined);
        await alice.page.waitForTimeout(150);
        continue;
      }
      for (const p of pages) await answerPrompt(p);
      for (const p of pages) await passOverStack(p);
      await alice.page.waitForTimeout(60);
    }
    expect(await resolved(), 'Clone resolved onto alice’s battlefield').toBe(true);
    await expect.poll(() => nameOf(alice.page, clone!), { timeout: 10_000, message: 'the Clone entered as a copy of the Bears' }).toBe('Grizzly Bears');

    // Heirloom Epic's {4}, {T}: Forge asks which untapped creatures to tap for its mana, as the selection's tiles.
    expect(await clickPermanent(alice.page, epic!), 'alice activates Heirloom Epic').toBe(true);
    await expect(tile(alice.page, clone!), 'the Clone is a tile in the tap choice').toHaveCount(1, { timeout: 30_000 });
    await expect(tile(alice.page, bears!), 'the Bears are a tile in the tap choice').toHaveCount(1);

    await expect(tileMark(alice.page, clone!), 'the copy’s tile wears the copy mark').toHaveCount(1);
    await expect(tileMark(alice.page, clone!), 'the mark is drawn').toBeVisible();
    await expect(tileMark(alice.page, bears!), 'the original’s tile wears none').toHaveCount(0);
    await expect(tileMark(alice.page, clone!), 'the mark’s tip names the printed card and what it copies').toHaveAttribute('data-tip', 'Clone, copying Grizzly Bears');

    // Hover shows that tip in the board's tooltip; every read rests the pointer on where the mark is now.
    let seen: string | null = null;
    await expect
      .poll(
        async () => {
          const at = await tileMark(alice.page, clone!).boundingBox();
          if (at === null) return null;
          await alice.page.mouse.move(at.x + at.width / 2 - 2, at.y + at.height / 2 - 2);
          await alice.page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 2 });
          return (seen = await shownTip(alice.page));
        },
        { timeout: 10_000, message: 'hovering the tile’s copy mark shows its tooltip' },
      )
      .toBe('Clone, copying Grizzly Bears');

    const box = await tileMark(alice.page, clone!).boundingBox();
    const tileBox = await tile(alice.page, clone!).boundingBox();
    expect(box !== null && tileBox !== null && box.width > 0 && box.x >= tileBox.x && box.y >= tileBox.y && box.x + box.width <= tileBox.x + tileBox.width, 'the mark sits on its tile').toBe(true);
    log('tiles', {
      clone: await tile(alice.page, clone!).locator('.card__name').first().textContent(),
      bears: await tile(alice.page, bears!).locator('.card__name').first().textContent(),
      tip: await tileMark(alice.page, clone!).getAttribute('data-tip'),
      shown: seen,
      mark: box,
      tile: tileBox,
    });
  } finally {
    await stack.stop();
  }
});

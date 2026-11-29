/**
 * A click on nothing never drops a resolution's own choice, and the choice's sheet says whose each
 * card is.
 *
 * thyeggman, 2026-11-29: "If you misclick on nothing while choosing things, sometimes it will just
 * cancel your selection and ignore you. … for me it happened with Frantic Search while choosing which
 * lands to untap. I was clicking the lands individually since it's sometimes hard to tell whose lands
 * are whose in the selection window." Their match (m-be46ff30e026, 05:44:03Z): Frantic Search was cast
 * by a drag, so the hand gesture held it parked through its whole resolution; with two lands picked
 * in the untap choice, a press on their own seat's empty space read as a stray press on a parked
 * cast, and that sent Forge's Cancel (`park how:cancel by:stray-click under:testid:player`) —
 * nothing untapped.
 *
 * Scenario `select-misclick`, against the AI: alice drags Frantic Search out, discards a card she
 * drew and her Mountain, then answers the untap choice — every tapped land on either side. She picks
 * one tapped Island on the board, presses her seat's empty space, picks a second, and presses Done:
 * both Islands untap, the Plains stay tapped, and no cancel was ever sent. Before that, with the sheet
 * open, every tile carries the face of the seat whose side of the table it is on, theirs drawn first
 * as the board draws theirs at the top.
 */
import { expect, test, type Page } from '@playwright/test';

import { boardCard, clickTarget, dragHandCard, isTapped, makeTitled, offeredCard, ownNamed, pressPaymentAuto, says, selectionOpen, serverLog } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioVsAi } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const sheet = (page: Page) => page.getByTestId('live-selection-host');
const tile = (page: Page, id: number) => sheet(page).locator(`[data-testid="prompt-cards"] > li[data-card-id="${id}"]`);
const picked = (page: Page, id: number) => tile(page, id).locator('input:checked').count().then((n) => n > 0);

/** A point inside the viewer's own seat that names nothing: no card, no button, no face, no sheet. */
async function emptySeatPoint(page: Page): Promise<{ x: number; y: number }> {
  const point = await page.evaluate(() => {
    const seat = document.querySelector('.seat[data-viewer]');
    if (seat === null) return null;
    const r = seat.getBoundingClientRect();
    for (let fy = 0.2; fy <= 0.8; fy += 0.05) {
      for (let fx = 0.9; fx >= 0.1; fx -= 0.05) {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        const el = document.elementFromPoint(x, y);
        if (el === null || el.closest('.seat[data-viewer]') === null) continue;
        if (el.closest('[data-board-card], button, [data-player-face], input, label, [data-testid="live-selection-host"]') !== null) continue;
        return { x, y };
      }
    }
    return null;
  });
  expect(point, 'the seat has some empty space to press').not.toBeNull();
  return point!;
}

test(titled('a press on nothing while choosing Frantic Search’s lands keeps the chosen lands, and the sheet shows whose each land is'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice } = await startScenarioVsAi(browser, stack, 'select-misclick');
    const page = alice.page;
    const islands = await ownNamed(page, 'Island');
    expect(islands, 'five Islands').toHaveLength(5);
    const tappedAtStart: number[] = [];
    for (const id of islands) if (await isTapped(page, id)) tappedAtStart.push(id);
    expect(tappedAtStart, 'two of them start tapped').toHaveLength(2);
    const plains = await page
      .locator('.seat:not([data-viewer]) [data-zone="battlefield"] [data-board-card]')
      .evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-board-card'))));
    expect(plains, 'the AI’s two Plains').toHaveLength(2);
    const viewer = Number(await page.locator('.seat[data-viewer]').getAttribute('data-player-id'));
    const them = Number(await page.locator('.seat:not([data-viewer])').getAttribute('data-player-id'));

    // Cast by the drag, as thyeggman did: the gesture parks it for the whole resolution.
    const fs = await offeredCard(page, 'Frantic Search', { zone: 'hand', timeout: 30_000, message: 'Frantic Search is offered' });
    const field = (await page.locator('.seat[data-viewer] [data-zone="battlefield"]').boundingBox())!;
    expect(await dragHandCard(page, fs, { x: field.x + field.width * 0.5, y: field.y + field.height * 0.4 }), 'the press lifted Frantic Search').toBe(true);

    // Pay, discard two, until the untap choice is open: every tapped land, on both sides.
    const untapOpen = async (): Promise<boolean> => {
      if (/Pay Mana Cost/i.test(await says(page))) await pressPaymentAuto(page);
      if (!(await selectionOpen(page))) return false;
      const offeredIds = await sheet(page)
        .locator('[data-testid="prompt-cards"] > li[data-card-id]')
        .evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-card-id'))));
      if (offeredIds.some((id) => plains.includes(id))) return true;
      // The discard: any card still unpicked in the sheet.
      const free = sheet(page).locator('[data-testid="prompt-cards"] > li[data-card-id]:not(:has(input:checked)) label').first();
      if ((await free.count()) > 0) await free.click({ timeout: 2_000 }).catch(() => undefined);
      return false;
    };
    await expect.poll(untapOpen, { timeout: 60_000, intervals: [300], message: `the untap choice opens — says "${await says(page)}"` }).toBe(true);
    // The cast's park has not ended (its own `park` client row): it is live through the resolution, as in their match.
    const parkEnds = () => serverLog(stack).filter((r) => r.evt === 'client' && r.kind === 'park' && r.card === fs);
    expect(parkEnds(), 'Frantic Search is still parked through its resolution').toEqual([]);

    // Whose each land is: every tile carries its seat's face, theirs first (the board's top).
    const sides = await sheet(page)
      .locator('[data-testid="prompt-cards"] > li[data-card-id]')
      .evaluateAll((els) => els.map((e) => ({ id: Number(e.getAttribute('data-card-id')), seat: Number(e.querySelector('[data-seat-mark]')?.getAttribute('data-player-id') ?? 'NaN') })));
    console.log(`[select-misclick] sheet: ${JSON.stringify(sides)}`);
    const tappedNow: number[] = [];
    for (const id of islands) if (await isTapped(page, id)) tappedNow.push(id);
    expect(sides.map((s) => s.id).sort(), 'the sheet offers every tapped land').toEqual([...tappedNow, ...plains].sort());
    // Soft: the press-on-nothing half below still runs and reports when these are red.
    for (const s of sides) expect.soft(s.seat, `card ${s.id} carries its controller's face`).toBe(plains.includes(s.id) ? them : viewer);
    const firstOwn = sides.findIndex((s) => s.seat === viewer);
    expect.soft(firstOwn >= 0 && sides.slice(firstOwn).every((s) => s.seat === viewer), 'their lands come first, then mine').toBe(true);

    // Pick one, press nothing, pick another, Done.
    const [first, second] = tappedNow as [number, number];
    expect(await clickTarget(page, first), `Island ${first} pressed`).toBe(true);
    await expect.poll(() => picked(page, first), { timeout: 10_000, message: 'the first Island is picked' }).toBe(true);
    const nothing = await emptySeatPoint(page);
    await page.mouse.click(nothing.x, nothing.y);
    await page.waitForTimeout(1_000);
    expect(parkEnds().map((r) => `${String(r.how)} by ${String(r.by)} under ${String(r.under)}`), 'the press on nothing cancelled nothing').toEqual([]);
    expect(await selectionOpen(page), 'the untap choice is still open').toBe(true);
    expect(await picked(page, first), 'and the first Island is still picked').toBe(true);
    expect(await clickTarget(page, second), `Island ${second} pressed`).toBe(true);
    await expect.poll(() => picked(page, second), { timeout: 10_000, message: 'the second Island is picked' }).toBe(true);
    await sheet(page).getByTestId('selection-done').click({ timeout: 5_000 });

    await expect.poll(async () => (await isTapped(page, first)) || (await isTapped(page, second)), { timeout: 20_000, message: 'both chosen Islands untap' }).toBe(false);
    for (const id of plains) expect(await boardCard(page, id).evaluate((e) => e.hasAttribute('data-tapped')), `their Plains ${id} stays tapped`).toBe(true);
  } finally {
    await stack.stop();
  }
});

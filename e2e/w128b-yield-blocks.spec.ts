/**
 * The operator, 2026-11-29: *auto-yield never passes declare blockers.* At a tournament, Auto Yield
 * passed one player's block windows with no blocks five times: three times pressed while the block
 * window was open, twice already on for the turn. Forge's block window (`InputBlock`) has a notice's
 * shape, OK live and Cancel dead, and the yield answered it like one.
 *
 * Two real browsers, `one-defender-click`: alice's Grizzly Bears against bob's Wall of Stone, alice's
 * Main 1. Bob's Auto Yield is on — pressed before alice attacks, or pressed while his block window is
 * open — and each time the block window is his: it is drawn with OK live, nothing answers it for him,
 * a click on the Wall blocks, and his own OK declares it. The Bears are stopped and bob is at 20 when
 * combat is over; a block window the yield had answered would have left him at 18.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one this SKIPS and the
 * title says why. Serves the prebuilt `apps/ui/dist` — rebuild before running.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

import { clickOnce, enabledOk, lifeOf, makeTitled, pressOffered, says, serverLog } from './play/board.ts';
import { passToDeclareAttackers, phaseOf } from './play/combat.ts';
import { forgeAvailability, startPlayStack, type PlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const BLOCKS = /select creatures to block/i;
const endTurnSlot = (page: Page): Locator => page.getByTestId('live-button-end-turn');

/** The id of the creature named `name` on this page's own battlefield. */
async function ownId(page: Page, name: string): Promise<number> {
  const li = page.locator('.seat[data-viewer] [data-zone="battlefield"] li.board-card').filter({ hasText: name }).first();
  await expect(li, `${name} is drawn`).toBeVisible({ timeout: 30_000 });
  return Number(await li.getAttribute('data-board-card'));
}

const flag = (page: Page, id: number, name: string): Promise<string | null> => page.locator(`[data-board-card="${id}"]`).first().getAttribute(name);

/** Bob's Auto Yield pressed: the slot reads Cancel Yield, and the server saw it. */
async function yieldOn(page: Page, stack: PlayStack): Promise<void> {
  await expect(endTurnSlot(page), "it is alice's turn: bob's slot reads Auto Yield").toHaveText('Auto Yield', { timeout: 30_000 });
  await endTurnSlot(page).click();
  await expect(endTurnSlot(page), 'Cancel Yield').toHaveText('Cancel Yield');
  await expect.poll(() => serverLog(stack).some((r) => r.evt === 'auto-yield' && r.seat === 1 && r.on === true), { message: "the server saw bob's Auto Yield" }).toBe(true);
}

/** Alice declares the Bears at bob and confirms. */
async function attack(a: Page, bears: number): Promise<void> {
  await passToDeclareAttackers(a);
  expect(await pressOffered(a.locator(`[data-board-card="${bears}"]`)), 'the Bears pressed').toBe(true);
  await expect.poll(() => flag(a, bears, 'data-attacking'), { timeout: 10_000, message: 'Forge declared the Bears' }).toBe('true');
  await enabledOk(a).first().click();
}

/** Bob's block window, open on his screen with its OK live. */
async function expectBlockWindow(b: Page, why: string): Promise<void> {
  await expect.poll(() => says(b), { timeout: 30_000, message: `${why}: bob's block window is shown` }).toMatch(BLOCKS);
  await expect(enabledOk(b), `${why}: its OK is live`).toBeVisible({ timeout: 10_000 });
}

/** The block windows the server answered for bob. */
const blockNotices = (stack: PlayStack): Record<string, unknown>[] =>
  serverLog(stack).filter((r) => r.evt === 'auto-passed' && r.seat === 1 && r.phase === 'notice' && BLOCKS.test(String(r.message ?? '')));

/** Bob blocks the Bears with the Wall and presses OK; alice passes her priority to the end of combat, and bob took nothing. */
async function blockAndFinishCombat(a: Page, b: Page, wall: number, stack: PlayStack): Promise<void> {
  expect(await pressOffered(b.locator(`[data-board-card="${wall}"]`)), 'the Wall pressed').toBe(true);
  await expect.poll(() => flag(b, wall, 'data-blocking'), { timeout: 10_000, message: 'Forge assigned the block' }).toBe('true');
  await expect(enabledOk(b), "bob's OK is still live with the block assigned").toBeVisible();
  await enabledOk(b).click();
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const phase = (await phaseOf(a))?.phase ?? '';
    if (/^(MAIN2|END_OF_TURN|CLEANUP)$/.test(phase)) break;
    const text = await says(a);
    if (/^Priority:/.test(text)) await clickOnce(a, text, 'ok');
    await a.waitForTimeout(60);
  }
  await expect.poll(async () => (await phaseOf(a))?.phase, { timeout: 5_000, message: "combat is over: alice's Main 2" }).toMatch(/^(MAIN2|END_OF_TURN|CLEANUP)$/);
  await expect(lifeOf(b, 'me'), 'the Wall stopped the Bears: bob is at 20').toHaveText('20');
  expect(blockNotices(stack), 'no block window was answered for bob').toEqual([]);
}

test(titled('Auto Yield on before alice attacks: bob is still shown his block window, and blocks'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  let seated: Awaited<ReturnType<typeof startScenarioMatch>> | null = null;
  try {
    seated = await startScenarioMatch(browser, stack, 'one-defender-click');
    const a = seated.alice.page;
    const b = seated.bob.page;
    const bears = await ownId(a, 'Grizzly Bears');
    const wall = await ownId(b, 'Wall of Stone');

    await yieldOn(b, stack);
    await attack(a, bears);
    await expectBlockWindow(b, 'with the yield on');
    await blockAndFinishCombat(a, b, wall, stack);
  } finally {
    await seated?.alice.context.close();
    await seated?.bob.context.close();
    await stack.stop();
  }
});

test(titled('Auto Yield pressed while bob’s block window is open: the window stays, and bob blocks'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  let seated: Awaited<ReturnType<typeof startScenarioMatch>> | null = null;
  try {
    seated = await startScenarioMatch(browser, stack, 'one-defender-click');
    const a = seated.alice.page;
    const b = seated.bob.page;
    const bears = await ownId(a, 'Grizzly Bears');
    const wall = await ownId(b, 'Wall of Stone');

    await attack(a, bears);
    await expectBlockWindow(b, 'before the yield');
    await yieldOn(b, stack);
    // Whatever the press brings has arrived; the window is still bob's.
    await b.waitForTimeout(1_000);
    await expectBlockWindow(b, 'after the yield');
    expect(blockNotices(stack), 'the press answered nothing').toEqual([]);
    await blockAndFinishCombat(a, b, wall, stack);
  } finally {
    await seated?.alice.context.close();
    await seated?.bob.context.close();
    await stack.stop();
  }
});

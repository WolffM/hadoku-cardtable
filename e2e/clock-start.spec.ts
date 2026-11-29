/**
 * When a game's chess clock may first run (`MatchSpec.clockStart`, the room's Clock start setting),
 * against a real Forge match. The operator, 2026-11-28: *"either theres a grace period and it starts
 * immediately once your match is ready, or theres no grace period and the clock doesn't start until
 * both players have entered their table."*
 *
 * Bob is late: alice opens the game and bob opens his only once the new-game grace
 * (`NEW_GAME_CLOCK_GRACE_MS`, 60 s) is over. `'seated'`: neither clock has moved and both draw held
 * while he is away; once he is there his clock runs (`w121b-bolt-ai.state` puts him on priority), and
 * it keeps running through his reload. `'ready'`: past the grace the clock runs without him.
 *
 * `[clock-start]` lines are the evidence: alice's two readings while bob is away, then after.
 */

import { expect, test, type Page } from '@playwright/test';

import { makeTitled } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const say = (line: string): void => console.log(`[clock-start] ${line}`);

/** `play/match.ts`'s `NEW_GAME_CLOCK_GRACE_MS`. */
const GRACE_MS = 60_000;
const CLOCK_MS = 20 * 60_000;

interface Reading {
  seconds: number;
  running: boolean;
  grace: boolean;
}

/** The viewer's own clock and the other seat's, as this screen draws them. */
function clocks(page: Page): Promise<{ you: Reading | null; them: Reading | null }> {
  return page.evaluate(() => {
    const read = (seat: Element | null) => {
      const clock = seat?.querySelector<HTMLElement>('[data-testid="match-clock"]') ?? null;
      if (clock === null) return null;
      const [m, s] = (clock.textContent?.trim() ?? '').split(':').map(Number);
      return { seconds: (m ?? 0) * 60 + (s ?? 0), running: clock.hasAttribute('data-running'), grace: clock.hasAttribute('data-grace') };
    };
    return { you: read(document.querySelector('.seat[data-viewer]')), them: read(document.querySelector('.seat:not([data-viewer])')) };
  });
}

/** Bob opens his game only after this: alice has been at it past the whole new-game grace. */
const late = (alice: () => Page | null, check: (seen: Awaited<ReturnType<typeof clocks>>) => void) => async (): Promise<void> => {
  const page = alice();
  if (page === null) throw new Error('alice opens first');
  await page.waitForTimeout(GRACE_MS + 10_000);
  const seen = await clocks(page);
  say(`bob away ${(GRACE_MS + 10_000) / 1000}s, on alice's screen: ${JSON.stringify(seen)}`);
  check(seen);
};

test(titled("'seated': a late player's opponent loses no time, and the clock runs from his arrival through his reload"), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);
  const stack = await startPlayStack(forge);
  let alicePage: Page | null = null;
  let seated: Awaited<ReturnType<typeof startScenarioMatch>> | null = null;
  try {
    seated = await startScenarioMatch(browser, stack, 'w121b-bolt-ai', {
      clockMs: [CLOCK_MS, CLOCK_MS],
      clockStart: 'seated',
      beforeAlice: async (page) => void (alicePage = page),
      beforeBob: late(
        () => alicePage,
        (seen) => {
          expect(seen.you, "alice's clock is drawn").not.toBeNull();
          for (const reading of [seen.you!, seen.them!]) {
            expect(reading.seconds, 'nobody was charged while bob was away').toBe(CLOCK_MS / 1000);
            expect(reading.running, 'no clock runs while bob is away').toBe(false);
            expect(reading.grace, 'both clocks draw held').toBe(true);
          }
        },
      ),
    });
    const { alice, bob } = seated;
    await expect.poll(async () => (await clocks(bob.page)).you?.running, { timeout: 30_000, message: "bob is here: his clock runs" }).toBe(true);
    await expect.poll(async () => (await clocks(alice.page)).them?.running, { timeout: 10_000, message: "and on alice's screen" }).toBe(true);
    expect((await clocks(alice.page)).you?.grace, 'nothing draws held once both are here').toBe(false);

    await bob.page.waitForTimeout(3_000);
    const before = (await clocks(bob.page)).you!;
    await bob.page.reload();
    await expect.poll(async () => (await clocks(bob.page)).you?.running, { timeout: 30_000, message: "bob's clock still runs after his reload" }).toBe(true);
    await bob.page.waitForTimeout(3_000);
    const after = (await clocks(bob.page)).you!;
    say(`bob's clock: before his reload ${JSON.stringify(before)}, after ${JSON.stringify(after)}`);
    expect(before.seconds, 'it ran before the reload').toBeLessThan(CLOCK_MS / 1000);
    expect(after.seconds, 'and on through it').toBeLessThan(before.seconds);
  } finally {
    await seated?.alice.context.close();
    await seated?.bob.context.close();
    await stack.stop();
  }
});

test(titled("'ready': past the new-game grace the clock runs while the late player is away"), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);
  const stack = await startPlayStack(forge);
  let alicePage: Page | null = null;
  let seated: Awaited<ReturnType<typeof startScenarioMatch>> | null = null;
  try {
    seated = await startScenarioMatch(browser, stack, 'w121b-bolt-ai', {
      clockMs: [CLOCK_MS, CLOCK_MS],
      clockStart: 'ready',
      beforeAlice: async (page) => void (alicePage = page),
      beforeBob: late(
        () => alicePage,
        (seen) => {
          const readings = [seen.you, seen.them];
          expect(readings.some((r) => r?.running === true), 'a clock runs without bob').toBe(true);
          expect(readings.some((r) => r?.grace === true), 'the grace is over').toBe(false);
        },
      ),
    });
  } finally {
    await seated?.alice.context.close();
    await seated?.bob.context.close();
    await stack.stop();
  }
});

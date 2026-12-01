/**
 * The room's top bar is one height whatever the room plays (the operator, 2026-10-23: 'in classic, the
 * top bar is very slightly bigger in height than the other modes. can we find a way to keep the height
 * consistent for all?').
 *
 * One Constructed room, its leader moving it through every mode, single match and tournament, then to
 * Draft: at each, the header row's height, the mode row's, the card's, and every control's in them.
 * Classic and a Gauntlet tournament are measured on every format tab too, so the mode line holds one
 * row whichever family is chosen. `[room-header]` lines are the evidence.
 */
import { expect, test, type Page } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { resizeWindow } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { submitCreateRoom } from './play/rooms.ts';
import { pickRadio } from './click-trail.ts';

interface Bar {
  header: number;
  modeline: number | null;
  card: number;
  controls: string[];
  width: number;
}

/** The top bar's rows as drawn now, and each control in them with its height. */
async function measure(page: Page, what: string): Promise<Bar> {
  const bar = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>('.lobby__header')!;
    const card = header.closest<HTMLElement>('.lobby__card')!;
    const modeline = card.querySelector<HTMLElement>('.lobby__modeline');
    const h = (el: Element): number =>
      Math.round(el.getBoundingClientRect().height * 10) / 10;
    const named = (el: Element): string =>
      el.getAttribute('data-testid') ??
      (el.className.toString() || el.tagName.toLowerCase());
    const w = (el: Element): number =>
      Math.round(el.getBoundingClientRect().width);
    const controls = [...header.children, ...(modeline?.children ?? [])].map(
      (el) => `${named(el)}=${w(el)}x${h(el)}`,
    );
    return {
      header: h(header),
      modeline: modeline === null ? null : h(modeline),
      card: h(card),
      controls,
      width: w(card),
    };
  });
  console.log(`[room-header] ${what}: ${JSON.stringify(bar)}`);
  return bar;
}

/** Each tab of a mode's format row chosen in turn, the bar measured on each once the room has answered. */
async function onEveryTab(page: Page, row: 'format' | 'gauntlet', what: string, bars: Record<string, Bar>): Promise<void> {
  const tabs = await page
    .getByTestId(`${row}-tabs`)
    .getByRole('tab')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
  expect(tabs.length, `${row} has its tabs`).toBeGreaterThan(1);
  for (const id of tabs) {
    const tab = page.getByTestId(id);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    if (row === 'format') await expect(page.getByTestId('format')).not.toHaveAttribute('aria-busy', 'true', { timeout: 15_000 });
    bars[`${what} ${id}`] = await measure(page, `${what} ${id}`);
  }
}

/** The operator's window (their match telemetry) and the smallest the room is laid out for. */
for (const size of [
  { width: 1950, height: 1212 },
  { width: 1280, height: 800 },
]) {
  test(`the top bar is one height in every mode, single match or tournament, Constructed or Draft, at ${size.width}×${size.height}`, async ({
    browser,
  }) => {
    const alice = await openFriend(browser, 'alice');
    try {
      await alice.page.goto(`${PREFIX}/`);
      await resizeWindow(alice.page, size);
      await submitCreateRoom(alice.page, {
        name: `e2e header height ${Date.now()}`,
        mode: 'classic',
      });
      const page = alice.page;
      await expect(page.getByTestId('deck-mine')).toBeVisible();

      const bars: Record<string, Bar> = {};
      for (const mode of ['classic', 'freeplay', 'gauntlet', 'random'] as const) {
        await page.getByTestId(`constructed-mode-${mode}`).click();
        await expect(
          page.getByTestId(`constructed-mode-${mode}`),
        ).toBeChecked();
        await expect(page.getByTestId('room-event-single')).toBeChecked();
        bars[mode] = await measure(page, `${mode} at ${size.width}`);
        if (mode === 'classic') {
          await onEveryTab(page, 'format', `classic at ${size.width}`, bars);
          // Seated with a deck in hand: the deck picker drawn, my seat taken (the operator, 2026-10-23,
          // "it happens in classic when the decker picker is displayed").
          await page.getByTestId('deck-random').click();
          await expect(page.getByTestId('ready-toggle')).toBeEnabled();
          await expect(page.getByTestId('deck-mine')).toBeVisible();
          bars['classic seated'] = await measure(page, `classic seated at ${size.width}`);
        }
        await pickRadio(page, 'room-event-tournament', 'the app took the choice');
        await expect(page.getByTestId('tournament-lobby')).toBeVisible();
        bars[`${mode} tournament`] = await measure(
          page,
          `${mode} tournament at ${size.width}`,
        );
        if (mode === 'gauntlet') await onEveryTab(page, 'gauntlet', `gauntlet tournament at ${size.width}`, bars);
        await pickRadio(page, 'room-event-single', 'the app took the choice');
      }
      await page.getByTestId('room-game-type-draft').click();
      await expect(page.getByTestId('draft-lobby')).toBeVisible();
      bars['draft'] = await measure(page, `draft at ${size.width}`);

      const headers = Object.fromEntries(
        Object.entries(bars).map(([k, b]) => [k, b.header]),
      );
      const constructed = Object.fromEntries(
        Object.entries(bars)
          .filter(([k]) => k !== 'draft')
          .map(([k, b]) => [k, b.card]),
      );
      expect
        .soft(
          new Set(Object.values(headers)).size,
          `the header row is one height: ${JSON.stringify(headers)}`,
        )
        .toBe(1);
      expect
        .soft(
          new Set(Object.values(constructed)).size,
          `a Constructed room's top bar is one height in every mode: ${JSON.stringify(constructed)}`,
        )
        .toBe(1);
    } finally {
      await alice.context.close();
    }
  });
}

/**
 * The pod lobby's AI button, on every open seat: a draft deals only once no
 * seat is open (the operator, 2026-10-19: "drafts should not immediately start
 * with open seats"). Pressed from one page, once that page's player is seated.
 *
 * Done when the draft deals, not after a counted number of presses: another
 * player's Ready can take an open seat before this page has drawn it, and then
 * the last press this page planned has nothing left to fill.
 *
 * ## `readyPod`: drivers press by state, not blindly (wave 73 §B follow-up)
 *
 * A new pod's plan checks itself in the background (`room/lobby.ts`'s
 * `#checkPlan`), and the server refuses `start` until that verdict is ok
 * (`plan-not-ready`). `ready-toggle` is disabled client-side until then too —
 * but a driver racing ahead of either (a blind `.click()` the instant the
 * lobby renders) can still lose: on a cold/busy claw the pool JVM has taken
 * 10+ s to report, past the suite's own 20 s `actionTimeout`
 * (`playwright.config.ts`), which turned a real product race into a false
 * red on main (`39715581903`: "Could not start the draft: the draft pool is
 * still being checked…"). `readyPod` waits on the pool-picker's own verdict
 * state — drawn for every draft pod, whether or not a spec ever touches the
 * picker — with a timeout generous enough for that cold JVM, before pressing.
 */

import { expect, type Page } from '@playwright/test';
import { pickFromPack } from './draftActions.ts';
import { envelopesOf } from './frames.ts';
import { draftEnvelopes } from './isolation.ts';
import type { Friend } from './play/browser.ts';

/**
 * Selects a Custom pack slot (AF305 §B, "the draft room redesign, option
 * B"): the picker draws only the ACTIVE round's cube/set gallery, so a round
 * other than the default (round 0) must be picked here before any of that
 * round's own test ids (`pool-picker-custom-round-<n>-type-set`,
 * `…-cubes-<id>`, `…-sets-<code>`, `…-style-<style>`) resolve. Added in the
 * shared driver, not per spec (AF305's brief) — a spec that already named a
 * round's own id just needs this one call in front of it.
 */
export async function selectCustomRound(page: Page, round: 0 | 1 | 2): Promise<void> {
  await page.getByTestId(`pool-picker-custom-round-${round}`).click();
}

/** Press Ready only once the pod's own plan verdict reads `ready` — never a blind press (see the header). */
export async function readyPod(page: Page, timeout = 60_000): Promise<void> {
  await expect(page.getByTestId('pool-picker-verdict'), 'the pod’s plan check settles before Ready').toHaveAttribute('data-state', 'ready', { timeout });
  await page.getByTestId('ready-toggle').click();
}

/**
 * `page`'s player holds pod seat `seat`. Entering a room seats a newcomer at the first open seat
 * (`room/lobby.ts`'s `#autoSeat`), so they may be there already, or move to it from another
 * (an open seat sits a seated player there). Retried by state, not counted: the page can still be
 * drawing the seat it was given on entering when this is called.
 */
export async function sitPodAt(page: Page, seat: number, timeout = 30_000): Promise<void> {
  const mine = page.locator(`[data-testid="pod-seat-${seat}"][data-mine]`);
  await expect(async () => {
    if ((await mine.count()) === 0) await page.locator(`[data-testid="pod-seat-sit"][data-seat="${seat}"]`).click({ timeout: 2_000 });
    await expect(mine).toBeVisible({ timeout: 3_000 });
  }, `holds pod seat ${seat}`).toPass({ timeout });
}

/** The player gives their seat back by the spectators' open slot, and is drawn among the spectators. */
export async function spectate(page: Page, timeout = 30_000): Promise<void> {
  await page.getByTestId('seat-stand').click({ timeout });
  await expect(page.locator('[data-testid="room-spectator"][data-mine]'), 'a spectator now').toBeVisible({ timeout });
}

/**
 * Several players at chosen seats, whatever entering gave them: whoever is not at their own seat
 * gives theirs back first, so no one waits on a seat another is about to leave.
 */
export async function arrangePod(at: readonly (readonly [Page, number])[], timeout = 30_000): Promise<void> {
  for (const [page, seat] of at) {
    await expect(page.getByTestId('pod-seats')).toBeVisible({ timeout });
    // Settled first: seated somewhere, or among the spectators, as the room drew this page.
    await expect(page.locator('[data-testid^="pod-seat-"][data-mine], [data-testid="room-spectator"][data-mine]')).toHaveCount(1, { timeout });
    if ((await page.locator(`[data-testid="pod-seat-${seat}"][data-mine]`).count()) === 0 && (await page.getByTestId('seat-stand').count()) > 0) await spectate(page, timeout);
  }
  for (const [page, seat] of at) await sitPodAt(page, seat, timeout);
}

export async function fillWithAi(page: Page, timeout = 15_000): Promise<void> {
  await expect(page.getByTestId('seat-stand'), 'the presser holds a seat first').toBeVisible({ timeout });
  const ai = page.getByTestId('pod-seat-ai');
  const dealt = page.getByTestId('pod');
  const deadline = Date.now() + timeout * 4;
  while ((await dealt.count()) === 0) {
    if (Date.now() > deadline) throw new Error('the pod never dealt with every seat filled');
    const n = await ai.count();
    if (n === 0) {
      await page.waitForTimeout(100);
      continue;
    }
    // The button can go between finding it and pressing it (the seat taken, the draft dealt), and on a busy
    // renderer a press can run out of its time before the page takes it, and then may never reach the room.
    // Look again rather than wait on it: a press that did land shows as one fewer open seat on the next look.
    const pressed = await ai.first().click({ timeout: 2_000 }).then(
      () => true,
      () => false,
    );
    if (!pressed) continue;
    await expect
      .poll(async () => ((await dealt.count()) > 0 ? 0 : await ai.count()), { timeout, message: 'the seat takes the AI' })
      .toBeLessThan(n);
  }
}

/** Clicks the lowest-indexed enabled card over and over, until the finished draft lands in the deck builder. */
export async function draftUntilDone(page: Page): Promise<void> {
  // The grid, not the fan: the fan overlaps its cards on purpose (`draft.spec.ts`'s
  // own note), so a click at a card's centre can land outside the viewport
  // or on a neighbour.
  const grid = page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'grid' });
  if ((await grid.getAttribute('aria-pressed')) !== 'true') await grid.click();
  for (;;) {
    const next = await page.waitForFunction(
      () => {
        if (window.location.hash.startsWith('#/deck/')) return 'done';
        return document.querySelector('[data-testid="pack"] button[data-testid="card"]:not([disabled])') !== null ? 'pick' : null;
      },
      null,
      { timeout: 90_000, polling: 50 },
    );
    if ((await next.jsonValue()) === 'done') return;
    await pickFromPack(page, 0);
    // Paced under the server's own pick rate limit (15 burst, then one per
    // 250 ms — `PICK_RATE_LIMIT`).
    await page.waitForTimeout(400);
  }
}

/** A draft table as one page received it: every seat's pick count, and what this page's viewer holds. */
export interface DraftView {
  seats: { id: number; pickedCount: number }[];
  viewer: { kind: string; seatId?: number; pack?: { cardId: string }[]; pool?: unknown[]; timer?: { totalMs: number; msLeft: number } };
}

/** Every draft message the server sent `f`'s page, oldest first. `M` is the shape the reader expects. */
export function received<M = { view?: DraftView }>(f: Friend): M[] {
  return draftEnvelopes({ name: f.name, seat: -1, envelopes: envelopesOf(f.captures.filter((c) => c.dir === 'in')) }).map((e) => e.msg as M);
}

/** Every draft view `f`'s page received, oldest first. */
export function views<V = DraftView>(f: Friend): V[] {
  return received<{ view?: V }>(f).flatMap((m) => (m.view === undefined ? [] : [m.view]));
}

export const lastView = <V = DraftView>(f: Friend): V | undefined => views<V>(f).at(-1);
/** What `f`'s own seat held at each view, oldest first. */
export const seatViews = (f: Friend): DraftView['viewer'][] => views(f).map((v) => v.viewer).filter((v) => v.kind === 'seat');
/** The seat `f` drafts from, by their own screen. */
export const seatOf = (f: Friend): number | undefined => seatViews(f).at(-1)?.seatId;
/** How many cards `seat` has drafted, as `watcher`'s screen last showed the table. */
export const pickedAt = (watcher: Friend, seat: number): number => lastView(watcher)?.seats.find((s) => s.id === seat)?.pickedCount ?? 0;
/** How many cards `f` holds, by their own screen's last seat view. */
export const poolSize = (f: Friend): number => seatViews(f).at(-1)?.pool?.length ?? 0;
/** How many cards `f` has drafted, by the table as their own screen last showed their seat. */
export const ownPool = (f: Friend): number => {
  const v = views(f).findLast((x) => x.viewer.kind === 'seat');
  return v?.viewer.seatId === undefined ? 0 : (v.seats.find((s) => s.id === v.viewer.seatId)?.pickedCount ?? 0);
};

/** `f` picks the first card their pack offers, and the server confirms it. */
export async function pickOne(f: Friend, timeout = 30_000): Promise<void> {
  const card = f.page.locator('[data-testid="pack"] button[data-testid="card"]:not([disabled])').first();
  await card.waitFor({ timeout });
  const before = ownPool(f);
  await pickFromPack(f.page, card);
  await expect.poll(() => ownPool(f), { timeout }).toBe(before + 1);
}

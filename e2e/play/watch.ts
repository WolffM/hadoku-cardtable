/**
 * A watcher's Leave sits beside the log's button (the operator, 2026-11-28: "let's put the leave button
 * next to the log button"), drawn as that button's sibling, and is not part of the watching line.
 */
import { expect, type Page } from '@playwright/test';

/** Leave and the log's button: both on screen, side by side on one row, one skin, and neither over the watching line. */
export async function expectLeaveBesideLog(page: Page, label: string): Promise<void> {
  const leave = page.getByTestId('watcher-leave');
  const log = page.getByTestId('live-log-toggle');
  await expect(leave, `${label}: Leave is drawn`).toBeVisible();
  await expect(log, `${label}: the log's button is drawn`).toBeVisible();
  const g = await page.evaluate(() => {
    const el = (id: string) => document.querySelector(`[data-testid="${id}"]`);
    const r = (e: Element | null) => (e === null ? null : (({ left, top, right, bottom }) => ({ left, top, right, bottom }))(e.getBoundingClientRect()));
    const skin = (e: Element | null) => {
      if (e === null) return null;
      const s = getComputedStyle(e);
      return { radius: s.borderTopLeftRadius, border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`, background: s.backgroundColor };
    };
    const leaveEl = el('watcher-leave');
    return {
      leave: r(leaveEl),
      log: r(el('live-log-toggle')),
      line: r(el('watcher-status')),
      inLine: leaveEl?.closest('[data-testid="watcher-status"]') != null,
      leaveSkin: skin(leaveEl),
      logSkin: skin(el('live-log-toggle')),
      view: { width: innerWidth, height: innerHeight },
    };
  });
  console.log(`[watcher leave] ${label}: ${JSON.stringify(g)}`);
  const { leave: l, log: b, line } = g;
  if (l === null || b === null) throw new Error(`${label}: Leave or the log's button is not drawn`);
  expect(g.inLine, `${label}: Leave is not part of the watching line`).toBe(false);
  expect(Math.abs((l.top + l.bottom) / 2 - (b.top + b.bottom) / 2), `${label}: on the log button's row`).toBeLessThanOrEqual(1);
  expect(Math.abs(l.bottom - l.top - (b.bottom - b.top)), `${label}: the log button's height`).toBeLessThanOrEqual(1);
  const gap = l.right <= b.left ? b.left - l.right : l.left - b.right;
  expect(gap, `${label}: right beside the log's button`).toBeGreaterThanOrEqual(0);
  expect(gap, `${label}: right beside the log's button`).toBeLessThanOrEqual(12);
  expect(g.leaveSkin, `${label}: drawn as the log button's sibling`).toEqual(g.logSkin);
  for (const [name, box] of [['Leave', l], ['the log button', b]] as const) {
    expect(box.left >= 0 && box.top >= 0 && box.right <= g.view.width && box.bottom <= g.view.height, `${label}: ${name} inside the window`).toBe(true);
    if (line !== null) expect(box.left < line.right && line.left < box.right && box.top < line.bottom && line.top < box.bottom, `${label}: ${name} not over the watching line`).toBe(false);
  }
}

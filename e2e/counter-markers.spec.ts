/**
 * The operator, 2026-11-30: *"make sure that hovering the counter tells you what it is. also make
 * sure that a creature with multiple different kinds of counters on it has different markers for
 * each of them."* `Counters` (`games/magic/ui/src/play/Board.tsx`) draws one marker per kind: a
 * +1/+1 counter the compact `+N`, a kind the Mana font draws its glyph and count, any other its count
 * and name; the board's tooltip names each.
 *
 * Scenario `counter-markers`: alice's Grizzly Bears #101 carries two +1/+1 counters, a shield and a
 * stun counter; #102 one +1/+1 counter and a flying counter. On both screens every marker lies inside
 * its card, no two markers on a card look alike, and hovering each shows its kind and count.
 * `[counter-markers]` lines are the evidence.
 */
import { expect, test, type Page } from '@playwright/test';

import { makeTitled } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[counter-markers] ${JSON.stringify({ step, data })}`);

interface Marker {
  kind: string;
  count: number;
  text: string;
  glyph: string;
  tip: string;
  inside: boolean;
  box: { x: number; y: number; width: number; height: number };
}

/** Every Grizzly Bears' counter markers as `page` draws them, by card. */
function markers(page: Page): Promise<Marker[][]> {
  return page.locator('[data-zone="battlefield"] li.board-card').evaluateAll((els) =>
    els
      .filter((e) => e.querySelector(':scope > .board-card__face .card__name')?.textContent?.trim() === 'Grizzly Bears')
      .map((e) => {
        const face = e.querySelector(':scope > .board-card__face')!.getBoundingClientRect();
        return [...e.querySelectorAll<HTMLElement>(':scope > .board-card__counters > .board-card__counter')].map((m) => {
          const r = m.getBoundingClientRect();
          return {
            kind: m.dataset.kind ?? '',
            count: Number(m.dataset.count),
            text: (m.textContent ?? '').trim(),
            glyph: m.querySelector('i.ms')?.className ?? '',
            tip: m.dataset.tip ?? '',
            inside: r.left >= face.left - 1 && r.right <= face.right + 1 && r.top >= face.top - 1 && r.bottom <= face.bottom + 1,
            box: { x: r.left, y: r.top, width: r.width, height: r.height },
          };
        });
      }),
  );
}

/** What the board's tooltip says now, or null when none is showing. */
const tip = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="board-tip"]');
    return el === null || getComputedStyle(el).visibility === 'hidden' ? null : (el.textContent ?? '').trim();
  });

test(titled('a marker per kind of counter on both screens, each inside its card, and hovering one names it'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);

  const stack = await startPlayStack(forge);
  try {
    const { alice, bob } = await startScenarioMatch(browser, stack, 'counter-markers');
    for (const [who, page] of [
      ['alice', alice.page],
      ['bob', bob.page],
    ] as const) {
      // Polled until settled: a card still flying in draws its markers outside its face.
      await expect
        .poll(async () => (await markers(page)).map((card) => `${card.length}:${card.every((m) => m.inside)}`).sort(), {
          timeout: 60_000,
          message: `${who}: both Bears draw their markers inside their cards`,
        })
        .toEqual(['2:true', '3:true']);
      const cards = await markers(page);
      log(who, cards);
      const three = cards.find((c) => c.length === 3)!;
      const two = cards.find((c) => c.length === 2)!;

      expect(three.map((m) => [m.kind, m.count]), `${who}: one marker per kind, with its own count`).toEqual([
        ['+1/+1', 2],
        ['Shield', 1],
        ['Stun', 1],
      ]);
      expect(three[0]!.text, `${who}: +1/+1 reads as the compact +N`).toBe('+2');
      expect(three.slice(1).map((m) => m.glyph), `${who}: shield and stun are their Mana glyphs`).toEqual([
        expect.stringContaining('ms-counter-shield'),
        expect.stringContaining('ms-counter-stun'),
      ]);
      expect(two[0]!.text, `${who}: a single +1/+1 reads +1`).toBe('+1');
      expect(two[1]!.text, `${who}: a kind with no glyph reads its count and name`).toBe(`1 ${two[1]!.kind}`);
      for (const card of cards) {
        const looks = card.map((m) => `${m.glyph}|${m.text.replace(String(m.count), '')}`);
        expect(new Set(looks).size, `${who}: no two markers on one card look alike (${looks.join(' ; ')})`).toBe(card.length);
      }

      for (const m of [...three, ...two]) {
        const want = m.count === 1 ? `${m.kind} counter` : `${m.kind} counter ×${m.count}`;
        let seen: string | null = null;
        await expect
          .poll(
            async () => {
              const now = (await markers(page)).flat().find((x) => x.kind === m.kind && x.count === m.count) ?? m;
              await page.mouse.move(now.box.x + now.box.width / 2 - 2, now.box.y + now.box.height / 2 - 2);
              await page.mouse.move(now.box.x + now.box.width / 2, now.box.y + now.box.height / 2, { steps: 2 });
              return (seen = await tip(page));
            },
            { timeout: 10_000, message: `${who}: hovering the ${m.kind} marker names it` },
          )
          .toBe(want);
        log(`${who} hover`, { kind: m.kind, tip: seen });
      }
    }
  } finally {
    await stack.stop();
  }
});

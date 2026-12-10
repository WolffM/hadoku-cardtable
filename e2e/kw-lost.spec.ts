/**
 * The operator, 2026-12-10, of Draft Major #1: *"when a flying creatures loses flying it should also lose the
 * flying animation"*, and *"same with any other animations we have on cards related to keywords"*. Their game
 * (m-6817ed155610): Starforged Sword equipped to Dragonhawk, Fate's Tempest, tapped, where the float is faint.
 *
 * The board animates three keywords: flying (the `fly-*` loop on the card, its parts and its shadow), vigilance
 * (an attacker stays upright) and hexproof/shroud/ward (the protection layer's loop). `kw-lost` gives alice one card
 * for each way Forge takes a keyword away, and after each resolves this reads, on both screens, the card's own
 * attributes and every animation still running anywhere in it:
 *
 *   - Starforged Sword (Equip, a static "loses flying"), activated onto the tapped Dragonhawk: it loses flying;
 *   - Canopy Claws (a Debuff): a Wind Drake loses flying;
 *   - Turn to Frog (a one-shot, loses all abilities): Serra Angel loses flying and vigilance;
 *   - Kenrith's Transformation (an aura's static, loses all abilities): Silhana Ledgewalker loses hexproof;
 *   - Gravity Sphere (a global static removing Flying): the other Wind Drake loses flying.
 *
 * Needs a Forge build; without one the test SKIPS and its title says why.
 */
import { expect, test, type Page } from '@playwright/test';

import { boardCard, castAndPassUntil, clickPermanent, clickTarget, makeTitled, offeredCard, ownNamed, passOverStack, pressPaymentAuto } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[kw-lost] ${JSON.stringify({ step, data })}`);

interface Drawn {
  flying: boolean;
  vigilant: boolean;
  protection: string | null;
  /** Every animation running in the card, its parts and pseudo-elements: its name. */
  running: string[];
  /** The art's computed `translate`: where the flying loop holds it. */
  lift: string;
}

/** What `page` draws of card `id`; null while it is not on the board. */
function drawn(page: Page, id: number): Promise<Drawn | null> {
  return page.evaluate((cardId) => {
    const li = document.querySelector<HTMLElement>(`[data-board-card="${cardId}"]`);
    if (li === null) return null;
    const art = li.querySelector<HTMLElement>(':scope > .board-card__face > .card');
    return {
      flying: li.hasAttribute('data-flying'),
      vigilant: li.hasAttribute('data-vigilant'),
      protection: li.getAttribute('data-protection'),
      running: li
        .getAnimations({ subtree: true })
        .filter((a) => a.playState === 'running')
        .map((a) => (a as Animation & { animationName?: string }).animationName ?? a.id),
      lift: art === null ? 'no art' : getComputedStyle(art).translate,
    };
  }, id);
}

const KEYWORD_LOOPS = /^(fly-|protection-)/;
const keywordLoops = (d: Drawn | null): string[] => (d?.running ?? []).filter((n) => KEYWORD_LOOPS.test(n));

/** Both screens draw card `id` as `want` says, with no keyword loop left running in it when it has none of them. */
async function bothDraw(pages: readonly [string, Page][], id: number, label: string, want: Partial<Drawn>): Promise<void> {
  for (const [who, page] of pages) {
    let seen: Drawn | null = null;
    try {
      await expect
        .poll(
          async () => {
            seen = await drawn(page, id);
            return seen === null ? null : { flying: seen.flying, vigilant: seen.vigilant, protection: seen.protection };
          },
          { timeout: 20_000, message: `${who}: ${label}` },
        )
        .toMatchObject(want);
    } finally {
      log(`${label} (${who})`, { id, seen });
    }
    if (want.flying === false && want.protection === null) {
      expect.soft(keywordLoops(seen), `${who}: ${label}: no keyword loop still runs in it`).toEqual([]);
      expect.soft(seen!.lift, `${who}: ${label}: its art rests on the table`).toMatch(/^(none|0px)$/);
    }
  }
}

forgeTest(titled('a creature that loses a keyword loses its animation, however Forge takes it away'), async ({ browser, stack }) => {
  test.setTimeout(5 * 60_000);
  const { alice, bob } = await startScenarioMatch(browser, stack, 'kw-lost');
  const pages = [alice.page, bob.page] as const;
  const screens: [string, Page][] = [
    ['alice', alice.page],
    ['bob', bob.page],
  ];
  /** The ids of alice's permanents called `name`: exactly `count` of them, or this throws. */
  const own = async (name: string, count = 1): Promise<number[]> => {
    const ids = await ownNamed(alice.page, name);
    if (ids.length !== count) throw new Error(`kw-lost: alice has ${ids.length} ${name}, not ${count}`);
    return ids;
  };
  const [clawed, grounded] = (await own('Wind Drake', 2)) as [number, number];
  const [angel] = (await own('Serra Angel')) as [number];
  const [walker] = (await own('Silhana Ledgewalker')) as [number];
  const [dragonhawk] = (await own("Dragonhawk, Fate's Tempest")) as [number];
  const [sword] = (await own('Starforged Sword')) as [number];

  await bothDraw(screens, dragonhawk, 'the tapped Dragonhawk flies', { flying: true });
  await bothDraw(screens, clawed, 'a Wind Drake flies', { flying: true });
  await bothDraw(screens, angel, 'Serra Angel flies and is vigilant', { flying: true, vigilant: true });
  await bothDraw(screens, walker, 'Silhana has hexproof', { protection: 'hexproof' });
  for (const [who, page] of screens) {
    expect(keywordLoops(await drawn(page, dragonhawk)), `${who}: the tapped Dragonhawk’s loops run`).not.toEqual([]);
    expect(keywordLoops(await drawn(page, clawed)), `${who}: a flyer’s loops run`).not.toEqual([]);
    expect(keywordLoops(await drawn(page, walker)), `${who}: hexproof’s loop runs`).not.toEqual([]);
  }

  const gone = (id: number, attr: 'data-flying' | 'data-protection') => async (): Promise<boolean> =>
    (await Promise.all(pages.map((p) => boardCard(p, id).evaluate((e, a) => !e.hasAttribute(a), attr)))).every(Boolean);

  // The operator's own game: Equip {3} puts Starforged Sword on the tapped Dragonhawk (before Gravity Sphere grounds everything).
  expect(await clickPermanent(alice.page, sword), 'alice activates Starforged Sword’s Equip').toBe(true);
  expect(await clickTarget(alice.page, dragonhawk), 'and equips the Dragonhawk').toBe(true);
  const equipped = gone(dragonhawk, 'data-flying');
  await expect
    .poll(
      async () => {
        if (await equipped()) return true;
        await pressPaymentAuto(alice.page);
        for (const page of pages) await passOverStack(page);
        return equipped();
      },
      { timeout: 60_000, intervals: [100], message: 'the Equip resolved and the Dragonhawk no longer flies' },
    )
    .toBe(true);
  await bothDraw(screens, dragonhawk, 'Starforged Sword: the tapped Dragonhawk lost flying', { flying: false, protection: null });

  const claws = await offeredCard(alice.page, 'Canopy Claws', { zone: 'hand' });
  await castAndPassUntil(pages, stack, claws, [boardCard(alice.page, clawed)], gone(clawed, 'data-flying'));
  await bothDraw(screens, clawed, 'Canopy Claws: the Wind Drake lost flying', { flying: false, protection: null });
  await bothDraw(screens, grounded, 'Canopy Claws: the other Wind Drake still flies', { flying: true });

  const frog = await offeredCard(alice.page, 'Turn to Frog', { zone: 'hand' });
  await castAndPassUntil(pages, stack, frog, [boardCard(alice.page, angel)], gone(angel, 'data-flying'));
  await bothDraw(screens, angel, 'Turn to Frog: Serra Angel lost flying and vigilance', { flying: false, vigilant: false, protection: null });

  const elk = await offeredCard(alice.page, "Kenrith's Transformation", { zone: 'hand' });
  await castAndPassUntil(pages, stack, elk, [boardCard(alice.page, walker)], gone(walker, 'data-protection'));
  await bothDraw(screens, walker, 'Kenrith’s Transformation: Silhana lost hexproof', { flying: false, protection: null });

  const sphere = await offeredCard(alice.page, 'Gravity Sphere', { zone: 'hand' });
  await castAndPassUntil(pages, stack, sphere, [], gone(grounded, 'data-flying'));
  await bothDraw(screens, grounded, 'Gravity Sphere: the other Wind Drake lost flying', { flying: false, protection: null });
});

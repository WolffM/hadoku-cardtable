/**
 * Tapping and untapping turn the card instead of snapping it (the operator asked twice). The layout changes at once,
 * as it always did; only the drawn card moves, its parts' `transform`s eased together on the compositor (`turn.ts`,
 * each animation's `id` `card-turn`; the angle is read off the art's own matrix).
 * The first attempt turned the art without shrinking it and the card hung out of a one-card battlefield for five
 * frames (`table-fit.spec.ts`), so this reads the drawn card on every frame of each turn, on both screens: inside the
 * place the row keeps for it (its `<li>`'s width, a portrait card's height), inside the battlefield, and the
 * battlefield never scrolling.
 *
 * Each turn is stepped by the page's own clock, a fixed slice a frame, so a slow runner's frames still see every stage
 * of it; the spec waits on the turn's own `finished` (`getAnimations({ subtree: true })`), never a sleep. With card motion off, by the
 * system's setting or by the player's switch, there is no turn to see: no frame between upright and turned.
 *
 * Scenario: `bolt-player` (alice's one Mountain, alone in its row, Main 1 with a Bolt in hand: tapping it floats
 * {R}, pressing it again takes the mana back and untaps it). Every step prints one `[w185c-tap-turn]` line.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one this SKIPS and the title says why.
 * Serves the prebuilt `apps/ui/dist`: rebuild before running.
 */

import { expect, test, type Page } from '@playwright/test';

import { installFrameClock } from './frame-clock.ts';
import { clickPermanent, isTapped, makeTitled, ownNamed } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';
import { closeSettings, openSettings } from './play/w32.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[w185c-tap-turn] ${JSON.stringify({ step, data })}`);

/** How far each frame moves a turn: 220 ms in about eleven frames, whatever the runner's frame rate. */
const STEP_MS = 20;
/** Sub-pixel rounding between two boxes laid out from the same card. */
const SLACK = 0.5;

type Sample = { frame: number; turn: number; misses: string[] };
type Watch = { samples: Sample[]; held: WeakSet<Animation> };

/** Every frame from now on: the card's angle, and its drawn box against its place and the battlefield. Read with {@link turnSeen}. */
async function watchTurns(page: Page, id: number): Promise<void> {
  await page.evaluate(
    ({ id, step, slack }) => {
      const w = window as unknown as { __turn: Watch; __frameNo?: number };
      w.__turn = { samples: [], held: new WeakSet() };
      const box = (r: { left: number; top: number; right: number; bottom: number }): string => [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n * 10) / 10).join(',');
      const out = (r: DOMRect, b: { left: number; top: number; right: number; bottom: number }): boolean =>
        r.left < b.left - slack || r.top < b.top - slack || r.right > b.right + slack || r.bottom > b.bottom + slack;
      const tick = (): void => {
        const li = document.querySelector<HTMLElement>(`[data-zone="battlefield"] [data-board-card="${id}"]`);
        const art = li?.querySelector(':scope > .board-card__face > .card');
        const zone = li?.closest<HTMLElement>('[data-zone="battlefield"]');
        if (li != null && art != null && zone != null) {
          // The turn runs on this page's frames, a fixed slice each: paused where it was first seen, then stepped.
          for (const a of li.getAnimations({ subtree: true })) {
            if (a.id !== 'card-turn') continue;
            if (!w.__turn.held.has(a)) {
              w.__turn.held.add(a);
              a.pause();
              continue;
            }
            const end = Number(a.effect?.getComputedTiming().endTime ?? 0);
            const next = Number(a.currentTime ?? 0) + step;
            if (next >= end) a.finish();
            else a.currentTime = next;
          }
          // Less the art's own lift under the pointer (its `translate`, the hover's and the ring's, not the turn's), turned with the face.
          const [lx, ly] = getComputedStyle(art).translate.split(' ').map((n) => parseFloat(n) || 0);
          const faceTurn = getComputedStyle(art.parentElement!).transform;
          const m = faceTurn === 'none' ? new DOMMatrix() : new DOMMatrix(faceTurn);
          const drawn = DOMRect.fromRect(art.getBoundingClientRect());
          drawn.x -= m.a * (lx ?? 0) + m.c * (ly ?? 0);
          drawn.y -= m.b * (lx ?? 0) + m.d * (ly ?? 0);
          const own = li.getBoundingClientRect();
          const style = getComputedStyle(li);
          const place = { left: own.left, right: own.right, top: own.top - parseFloat(style.marginTop), bottom: own.bottom + parseFloat(style.marginBottom) };
          const misses: string[] = [];
          if (out(drawn, place)) misses.push(`outside its place: drawn ${box(drawn)}, place ${box(place)}`);
          if (out(drawn, zone.getBoundingClientRect())) misses.push(`outside the battlefield: drawn ${box(drawn)}, battlefield ${box(zone.getBoundingClientRect())}`);
          if (zone.scrollWidth > zone.clientWidth + 1 || zone.scrollHeight > zone.clientHeight + 1) misses.push(`the battlefield scrolls: ${zone.scrollWidth}×${zone.scrollHeight} in ${zone.clientWidth}×${zone.clientHeight}`);
          w.__turn.samples.push({ frame: w.__frameNo ?? -1, turn: (() => { const t = getComputedStyle(art).transform; const m = t === 'none' || t === '' ? new DOMMatrix() : new DOMMatrix(t); return Math.round(Math.atan2(m.b, m.a) * 1800 / Math.PI) / 10; })(), misses });
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { id, step: STEP_MS, slack: SLACK },
  );
}

/** Empties the record, so the next read holds one turn's frames. */
const restartWatch = (page: Page): Promise<void> => page.evaluate(() => void ((window as unknown as { __turn: Watch }).__turn.samples = []));

/** Waits out the card's turn on its own `finished`; then its angle at rest and, for the record, every frame since the last read. */
async function turnSeen(page: Page, id: number): Promise<{ rest: string; mid: number[]; frames: number; misses: string[]; running: number }> {
  return page.evaluate(async (cardId) => {
    const li = document.querySelector<HTMLElement>(`[data-zone="battlefield"] [data-board-card="${cardId}"]`)!;
    const turns = li.getAnimations({ subtree: true }).filter((a) => a.id === 'card-turn');
    await Promise.all(turns.map((a) => a.finished));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const { samples } = (window as unknown as { __turn: Watch }).__turn;
    return {
      rest: (() => {
        const art = li.querySelector(':scope > .board-card__face > .card')!;
        return `${(() => { const t = getComputedStyle(art).transform; const m = t === 'none' || t === '' ? new DOMMatrix() : new DOMMatrix(t); return Math.round(Math.atan2(m.b, m.a) * 1800 / Math.PI) / 10; })()}deg`;
      })(),
      mid: [...new Set(samples.filter((s) => s.turn > 0.5 && s.turn < 89.5).map((s) => Math.round(s.turn)))],
      frames: samples.length,
      misses: samples.flatMap((s) => s.misses.map((m) => `f${s.frame} ${Math.round(s.turn)}°: ${m}`)).slice(0, 12),
      running: turns.length,
    };
  }, id);
}

forgeTest(
  titled('a land turns as it taps and turns back as it untaps, inside its own place on every frame on both screens; with card motion off it snaps'),
  async ({ browser, stack, seat }) => {
    test.setTimeout(4 * 60_000);
    const { alice, bob } = seat(await startScenarioMatch(browser, stack, 'bolt-player', { beforeAlice: installFrameClock, beforeBob: installFrameClock }));

    let mountain = 0;
    await expect.poll(async () => (mountain = (await ownNamed(alice.page, 'Mountain'))[0] ?? 0), { timeout: 45_000, message: 'alice’s Mountain is drawn' }).toBeGreaterThan(0);
    await expect.poll(() => bob.page.locator(`[data-zone="battlefield"] [data-board-card="${mountain}"]`).count(), { message: 'bob draws her Mountain' }).toBe(1);
    for (const page of [alice.page, bob.page]) await watchTurns(page, mountain);

    /** One press on the Mountain, seen to the end of its turn on each page in `on`; returns what each page drew. */
    const press = async (tapped: boolean, on: Page[]): Promise<Record<string, Awaited<ReturnType<typeof turnSeen>>>> => {
      for (const page of on) await restartWatch(page);
      expect(await clickPermanent(alice.page, mountain, 15_000), `the Mountain is offered to ${tapped ? 'tap' : 'untap'}`).toBe(true);
      const seen: Record<string, Awaited<ReturnType<typeof turnSeen>>> = {};
      for (const page of on) {
        const who = page === alice.page ? 'alice' : 'bob';
        await expect.poll(() => isTapped(page, mountain), { timeout: 15_000, message: `${who} draws the Mountain ${tapped ? 'tapped' : 'untapped'}` }).toBe(tapped);
        seen[who] = await turnSeen(page, mountain);
      }
      return seen;
    };

    // Card motion on: each turn passes through the angles between, and every frame of it fits.
    for (const tapped of [true, false]) {
      const seen = await press(tapped, [alice.page, bob.page]);
      log(tapped ? 'tap' : 'untap', seen);
      for (const [who, s] of Object.entries(seen)) {
        const what = `${who}, ${tapped ? 'tapping' : 'untapping'}`;
        expect(s.mid.length, `${what}: the card is drawn at three or more angles between upright and turned (${s.mid.join(', ')})`).toBeGreaterThanOrEqual(3);
        expect(s.misses, `${what}: every frame inside its place and the battlefield`).toEqual([]);
        expect(s.rest, `${what}: at rest`).toBe(tapped ? '90deg' : '0deg');
      }
    }

    // Card motion off, the system's way and then the switch's: the card is upright or turned, never between.
    const still = async (how: string): Promise<void> => {
      for (const tapped of [true, false]) {
        const seen = await press(tapped, [alice.page]);
        log(`${how} ${tapped ? 'tap' : 'untap'}`, seen);
        const s = seen.alice!;
        expect(s.running, `${how}, ${tapped ? 'tapping' : 'untapping'}: no turn runs`).toBe(0);
        expect(s.mid, `${how}, ${tapped ? 'tapping' : 'untapping'}: no frame between upright and turned`).toEqual([]);
        expect(s.misses, `${how}: every frame inside its place and the battlefield`).toEqual([]);
        expect(s.rest, `${how}: at rest`).toBe(tapped ? '90deg' : '0deg');
      }
    };
    await alice.page.emulateMedia({ reducedMotion: 'reduce' });
    await still('the system asks for less motion');
    await alice.page.emulateMedia({ reducedMotion: 'no-preference' });
    const panel = await openSettings(alice.page, 'Display');
    const cardMotion = panel.getByTestId('settings-card-motion');
    if (await cardMotion.isChecked()) await cardMotion.click();
    await expect(cardMotion, 'Card animations reads off').not.toBeChecked();
    await closeSettings(alice.page);
    await expect.poll(() => alice.page.evaluate(() => document.documentElement.getAttribute('data-motion')), { message: 'the switch reaches the sheets' }).toBe('reduce');
    await still('card motion switched off');
    log('green', {});
  },
);

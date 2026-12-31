/**
 * The overlays drawn on a card's art turn with it: a warded flyer's protection layer, and the ring an attacking
 * flyer wears, take the art's own turn and box on every frame of the turn, both ways.
 *
 * The operator, 2026-12-10: *"Turn the overlays with the art."* Since the face stopped turning (a flyer's loop
 * jumped on every untap, `fly-jump.spec.ts`) only the art eased a quarter turn, and every overlay laid in the
 * face's box snapped to the new orientation on the first frame. Now each is laid in the art's box and takes the
 * art's `transform` (`card-badges.css`'s `--art-turn` at rest, `turn.ts`'s keyframes between), while its own loop stays on `translate`, in the face's
 * frame, as the art's does; the face itself is never transformed.
 *
 * Scenario `tr-protection`: alice's Main Phase 1 with Owlin Shieldmage (flying, ward) untapped. At her
 * declare-attackers window she declares it (an attacker is drawn turned, so it turns) and calls it back (it
 * turns back). Each turn is stepped by the page's own clock, a fixed slice a frame, so every stage of it is seen;
 * the spec waits on the turn's own `finished`, never a sleep. On each frame the art's matrix is read against
 * the protection layer's and, while it attacks, the ring's (`::before`), and each one's box against the art's.
 *
 * Every step prints one `[w186c-overlay-turn]` line. Needs a Forge build (`CARDTABLE_FORGE_JAR` +
 * `CARDTABLE_FORGE_RES`); without one this SKIPS and the title says why. Serves the prebuilt `apps/ui/dist`.
 */
import { expect, test, type Page } from '@playwright/test';

import { boardCard, makeTitled, ownNamed } from './play/board.ts';
import { clickCombat, passToDeclareAttackers } from './play/combat.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[w186c-overlay-turn] ${JSON.stringify({ step, data })}`);

/** How far each frame moves a turn: 220 ms in about eleven frames, whatever the runner's frame rate. */
const STEP_MS = 20;

type Sample = { turn: number; ring: boolean; misses: string[] };
type Watch = { samples: Sample[]; held: WeakSet<Animation> };

/** Every frame from now on: the card's angle, and each overlay's turn and box against the art's. Read with {@link turnSeen}. */
async function watchOverlays(page: Page, id: number): Promise<void> {
  await page.evaluate(
    ({ id, step }) => {
      const w = window as unknown as { __ov: Watch };
      w.__ov = { samples: [], held: new WeakSet() };
      const matrix = (t: string): DOMMatrix => (t === 'none' || t === '' ? new DOMMatrix() : new DOMMatrix(t));
      const near = (a: number, b: number, by: number): boolean => Math.abs(a - b) <= by;
      // The border box: a ring sized as content has its border outside its `width`.
      const outer = (style: CSSStyleDeclaration, side: 'width' | 'height'): number => {
        const edges = side === 'width' ? ['padding-left', 'padding-right', 'border-left-width', 'border-right-width'] : ['padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width'];
        const extra = style.boxSizing === 'border-box' ? 0 : edges.reduce((n, k) => n + (parseFloat(style.getPropertyValue(k)) || 0), 0);
        return Math.round((parseFloat(style[side]) + extra) * 100) / 100;
      };
      const tick = (): void => {
        const li = document.querySelector<HTMLElement>(`[data-zone="battlefield"] [data-board-card="${id}"]`);
        const face = li?.querySelector<HTMLElement>(':scope > .board-card__face');
        const art = face?.querySelector(':scope > .card');
        if (li != null && face != null && art != null) {
          for (const a of li.getAnimations({ subtree: true })) {
            if (a.id !== 'card-turn') continue;
            if (!w.__ov.held.has(a)) {
              w.__ov.held.add(a);
              a.pause();
              continue;
            }
            const end = Number(a.effect?.getComputedTiming().endTime ?? 0);
            const next = Number(a.currentTime ?? 0) + step;
            if (next >= end) a.finish();
            else a.currentTime = next;
          }
          const drawn = getComputedStyle(art);
          const m = matrix(drawn.transform);
          const misses: string[] = [];
          const read = (what: string, style: CSSStyleDeclaration, out: number): void => {
            const o = matrix(style.transform);
            const turned = (['a', 'b', 'c', 'd'] as const).every((k) => near(o[k], m[k], 1e-3));
            const [w, h, aw, ah] = [outer(style, 'width'), outer(style, 'height'), outer(drawn, 'width'), outer(drawn, 'height')];
            const boxed = near(w, aw + 2 * out, 0.6) && near(h, ah + 2 * out, 0.6);
            if (!turned) misses.push(`${what} turn ${[o.a, o.b, o.c, o.d].map((n) => n.toFixed(3)).join(',')} vs the art's ${[m.a, m.b, m.c, m.d].map((n) => n.toFixed(3)).join(',')}`);
            if (!boxed) misses.push(`${what} box ${w}×${h} vs the art's ${aw}×${ah}`);
          };
          const protection = face.querySelector(':scope > .board-card__protection');
          if (protection !== null) read('protection', getComputedStyle(protection), 0);
          const ringStyle = getComputedStyle(face, '::before');
          const ring = li.hasAttribute('data-attacking') && ringStyle.content !== 'none' && ringStyle.content !== 'normal';
          if (ring) read('ring', ringStyle, 4);
          w.__ov.samples.push({ turn: (() => { const t = getComputedStyle(art).transform; const m = t === 'none' || t === '' ? new DOMMatrix() : new DOMMatrix(t); return Math.round(Math.atan2(m.b, m.a) * 1800 / Math.PI) / 10; })(), ring, misses });
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { id, step: STEP_MS },
  );
}

const restartWatch = (page: Page): Promise<void> => page.evaluate(() => void ((window as unknown as { __ov: Watch }).__ov.samples = []));

/** Waits out the card's turn on its own `finished`; then its angle at rest and every frame since the last read. */
async function turnSeen(page: Page, id: number): Promise<{ rest: string; mid: number[]; frames: number; ringFrames: number; misses: string[] }> {
  return page.evaluate(async (cardId) => {
    const li = document.querySelector<HTMLElement>(`[data-zone="battlefield"] [data-board-card="${cardId}"]`)!;
    await Promise.all(li.getAnimations({ subtree: true }).filter((a) => a.id === 'card-turn').map((a) => a.finished));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const { samples } = (window as unknown as { __ov: Watch }).__ov;
    return {
      rest: (() => {
        const art = li.querySelector(':scope > .board-card__face > .card')!;
        return `${(() => { const t = getComputedStyle(art).transform; const m = t === 'none' || t === '' ? new DOMMatrix() : new DOMMatrix(t); return Math.round(Math.atan2(m.b, m.a) * 1800 / Math.PI) / 10; })()}deg`;
      })(),
      mid: [...new Set(samples.filter((s) => s.turn > 0.5 && s.turn < 89.5).map((s) => Math.round(s.turn)))],
      frames: samples.length,
      ringFrames: samples.filter((s) => s.ring).length,
      misses: samples.flatMap((s) => s.misses.map((m) => `${Math.round(s.turn)}°: ${m}`)).slice(0, 12),
    };
  }, id);
}

forgeTest(titled('a warded flyer’s protection layer and its attacking ring turn with its art on every frame, as it is declared and called back'), async ({ browser, stack, seat }) => {
  test.setTimeout(4 * 60_000);
  const { alice } = seat(await startScenarioMatch(browser, stack, 'tr-protection'));
  const page = alice.page;

  let owlin = 0;
  await expect.poll(async () => (owlin = (await ownNamed(page, 'Owlin Shieldmage'))[0] ?? 0), { timeout: 45_000, message: 'Owlin Shieldmage is drawn' }).toBeGreaterThan(0);
  await expect(boardCard(page, owlin), 'it flies').toHaveAttribute('data-flying', /.*/);
  await expect(boardCard(page, owlin), 'it wears ward').toHaveAttribute('data-protection', 'ward');
  await passToDeclareAttackers(page);
  await watchOverlays(page, owlin);

  for (const attacking of [true, false]) {
    await restartWatch(page);
    expect(await clickCombat(boardCard(page, owlin)), `Owlin Shieldmage is offered to ${attacking ? 'declare' : 'call back'}`).toBe(true);
    await expect
      .poll(() => boardCard(page, owlin).evaluate((e) => e.hasAttribute('data-attacking')), { timeout: 15_000, message: attacking ? 'it attacks' : 'it is called back' })
      .toBe(attacking);
    const seen = await turnSeen(page, owlin);
    const what = attacking ? 'declared' : 'called back';
    log(what, seen);
    expect(seen.mid.length, `${what}: the card is drawn at three or more angles between upright and turned (${seen.mid.join(', ')})`).toBeGreaterThanOrEqual(3);
    if (attacking) expect(seen.ringFrames, `${what}: the ring is drawn while it attacks`).toBeGreaterThan(0);
    expect(seen.misses, `${what}: every overlay takes the art's turn and box on every frame`).toEqual([]);
    expect(seen.rest, `${what}: at rest`).toBe(attacking ? '90deg' : '0deg');
  }
  log('green', {});
});

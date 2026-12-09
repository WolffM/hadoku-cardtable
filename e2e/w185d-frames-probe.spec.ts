/**
 * A measurement, not a guard: what drops the front page's and a board's frames on a weak machine. The
 * tournament days' slow time came from a few Firefox machines, at stretches whose running animations were
 * the front page's featured match (`fly-figure`), the petal cosmetic (`hc-fall`) and the skeleton's
 * `ghost-breathe`; this times each of them alone, in the engine the spec runs in, in a browser of its own
 * held to a CPU quota (`systemd-run --user --scope -p CPUQuota`, else `taskset` to one core, else none:
 * the line says which).
 *
 * The visitor's page is timed by its own `requestAnimationFrame` loop, with the frame watch's own lines
 * (`packages/game-ui/src/perf/frame-watch.ts`: a gap over 30 ms is a drop, three in a second or one over
 * 200 ms a stretch). `[w185d]` lines are the table: one per scenario, fps, p50/p95/p99, drops, stretches
 * and what was animating. Nothing here is gated on a number.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium, expect, firefox, test, type Browser, type Page } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { makeTitled, resizeWindow } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { concede } from './play/concede.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';
import { closeSettings, openSettings } from './play/w32.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const SIZE = { width: 1920, height: 1080 };
const QUOTA = '200%';

/** A browser of the spec's own engine, launched under a CPU quota where the claw allows one. */
async function quotaBrowser(engine: string): Promise<{ browser: Browser; quota: string }> {
  const type = engine === 'firefox' ? firefox : chromium;
  const real = type.executablePath();
  const dir = mkdtempSync(join(tmpdir(), 'w185d-'));
  const wrap = (line: string): string => {
    const path = join(dir, 'browser.sh');
    writeFileSync(path, `#!/bin/sh\nexec ${line} "${real}" "$@"\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const args = engine === 'firefox' ? [] : ['--disable-site-isolation-trials', '--disable-features=IsolateOrigins,site-per-process'];
  const tries: { quota: string; line: string | null }[] = [];
  if (spawnSync('systemd-run', ['--user', '--scope', '-q', '-p', `CPUQuota=${QUOTA}`, 'true']).status === 0) tries.push({ quota: `systemd CPUQuota=${QUOTA}`, line: `systemd-run --user --scope -q -p CPUQuota=${QUOTA}` });
  if (spawnSync('taskset', ['-c', '0', 'true']).status === 0) tries.push({ quota: 'taskset one core', line: 'taskset -c 0' });
  tries.push({ quota: 'none', line: null });
  for (const t of tries) {
    try {
      const browser = await type.launch({ args, ...(t.line === null ? {} : { executablePath: wrap(t.line) }) });
      return { browser, quota: t.quota };
    } catch (err) {
      console.log(`[w185d] ${engine} would not launch under ${t.quota}: ${String(err).slice(0, 200)}`);
    }
  }
  throw new Error('no browser launched');
}

interface Sample {
  frames: number;
  fps: number;
  p50: number;
  p95: number;
  p99: number;
  worst: number;
  drops: number;
  stretches: number;
  freezes: number;
  anims: number;
  top: string;
}

/** `ms` of the page's frames, timed by its own rAF loop with the frame watch's lines; what was running as it ends. */
function sample(page: Page, ms: number): Promise<Sample> {
  return page.evaluate(async (ms) => {
    const gaps: number[] = [];
    let last = -1;
    let t0 = -1;
    let stretches = 0;
    let freezes = 0;
    let open = false;
    let lastSlow = 0;
    const slowEnds: number[] = [];
    await new Promise<void>((done) => {
      const frame = (t: number): void => {
        if (t0 < 0) t0 = t;
        if (last >= 0) {
          const gap = t - last;
          gaps.push(gap);
          if (gap > 30) {
            slowEnds.push(t);
            if (open) lastSlow = t;
            else if (gap > 200 || (slowEnds.length >= 3 && t - slowEnds[slowEnds.length - 3]! <= 1_000)) {
              open = true;
              lastSlow = t;
              stretches += 1;
              if (gap > 200) freezes += 1;
            }
          } else if (open && t - lastSlow >= 1_000) open = false;
        }
        last = t;
        if (t - t0 < ms) requestAnimationFrame(frame);
        else done();
      };
      requestAnimationFrame(frame);
    });
    const sorted = [...gaps].sort((a, b) => a - b);
    const q = (p: number): number => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0);
    const watched = gaps.reduce((a, b) => a + b, 0);
    const running = document.getAnimations().filter((a) => a.playState === 'running');
    const counts = new Map<string, number>();
    for (const a of running) {
      const name = (a as Animation & { animationName?: string }).animationName ?? (a as Animation & { transitionProperty?: string }).transitionProperty ?? 'js';
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return {
      frames: gaps.length,
      fps: Math.round((gaps.length * 10_000) / Math.max(1, watched)) / 10,
      p50: q(0.5),
      p95: q(0.95),
      p99: q(0.99),
      worst: Math.round(sorted[sorted.length - 1] ?? 0),
      drops: gaps.filter((g) => g > 30).length,
      stretches,
      freezes,
      anims: running.length,
      top: [...counts]
        .sort((x, y) => y[1] - x[1])
        .slice(0, 5)
        .map(([k, v]) => `${k}x${v}`)
        .join(','),
    };
  }, ms);
}

forgeTest(titled('frames probe: the front page with and without its featured match, a board of flyers, the petal cosmetic'), async ({ browser, browserName, stack }) => {
  test.setTimeout(15 * 60_000);
  const { browser: weak, quota } = await quotaBrowser(browserName);
  const row = async (page: Page, scenario: string, ms: number): Promise<void> => {
    const s = await sample(page, ms);
    console.log(
      `[w185d] ${browserName} | ${scenario} | quota=${quota} | ${ms / 1000}s frames=${s.frames} fps=${s.fps} p50=${s.p50} p95=${s.p95} p99=${s.p99} worst=${s.worst} drops=${s.drops} stretches=${s.stretches} freezes=${s.freezes} anims=${s.anims}[${s.top}]`,
    );
  };
  try {
    // (b) A board of flyers: alice's own seat, in the weak browser, the board idle.
    const { alice, bob } = await startScenarioMatch(browser, stack, 'w121d-frame-rate', {
      seats: { open: [() => openFriend(weak, 'alice'), () => openFriend(browser, 'bob')], names: ['Alice', 'Bob'] },
    });
    await resizeWindow(alice.page, SIZE);
    await alice.page.waitForTimeout(3_000);
    await row(alice.page, 'board, five flyers, idle', 60_000);

    // The replay carries a cursor that moves and rests, as a real game's does: alice sweeps her board, then parks.
    for (let i = 0; i < 4; i += 1) {
      await alice.page.mouse.move(200 + i * 300, 700, { steps: 30 });
      await alice.page.mouse.move(1700 - i * 200, 300, { steps: 30 });
      await alice.page.waitForTimeout(2_000);
    }
    // Ended there, the match is the replay the front page loops (`front-skeleton.spec.ts`'s own way).
    await concede(bob.page);
    await expect(alice.page.getByTestId('game-result')).toBeVisible({ timeout: 30_000 });
    await alice.context.close();

    // (a) The front page, its featured card looping that replay.
    const carol = await openFriend(weak, 'carol');
    const page = carol.page;
    await page.addInitScript(() => ((globalThis as { __w185dCamera?: string }).__w185dCamera = 'old'));
    /** The camera as `mode` (`old`: main's, a step every frame; `off`: none; `fix`: rests when nothing moves), remounted by a pause and play. */
    const camera = async (mode: 'old' | 'off' | 'fix'): Promise<void> => {
      await page.evaluate((m) => ((globalThis as { __w185dCamera?: string }).__w185dCamera = m === 'fix' ? undefined : m), mode);
      await page.getByTestId('featured-match-pause').click();
      await expect(page.getByTestId('featured-match')).toHaveAttribute('data-paused', 'true');
      await page.getByTestId('featured-match-pause').click();
      await expect(page.getByTestId('featured-match')).not.toHaveAttribute('data-paused');
      await page.waitForTimeout(2_000);
    };
    page.on('request', (r) => {
      if (!r.url().endsWith('/api/client-events') || r.method() !== 'POST') return;
      const body = r.postDataJSON() as { page?: string; data?: Record<string, unknown> } | null;
      if (body?.data?.what === 'summary') console.log(`[w185d] ${browserName} | product summary | ${JSON.stringify(body.data)}`);
    });
    await page.goto(`${stack.origin}${PREFIX}/`);
    await resizeWindow(page, SIZE);
    await expect(page.getByTestId('featured-match-tag'), 'the kept replay plays on the front page').toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(5_000);
    await row(page, 'front, featured on, camera every frame (main)', 60_000);
    await camera('off');
    await row(page, 'front, featured on, no camera', 30_000);
    await camera('fix');
    await row(page, 'front, featured on, camera rests (the fix)', 60_000);
    await camera('old');

    await page.getByTestId('featured-match-pause').click();
    await expect(page.getByTestId('featured-match')).toHaveAttribute('data-paused', 'true');
    await row(page, 'front, featured paused (camera and loops stopped)', 30_000);
    await page.getByTestId('featured-match-pause').click();
    await expect(page.getByTestId('featured-match')).not.toHaveAttribute('data-paused');
    await page.evaluate(() => {
      for (const a of document.querySelector('.featured-match__frame')?.getAnimations({ subtree: true }) ?? []) if (a.effect?.getComputedTiming().iterations === Infinity) a.pause();
    });
    await row(page, 'front, featured on, its endless loops held (camera and replay run)', 30_000);

    const panel = await openSettings(page, 'Display');
    const box = panel.getByTestId('settings-front-match');
    if (await box.isChecked()) await box.click();
    await expect(box).toBeChecked({ checked: false });
    await closeSettings(page);
    await expect(page.getByTestId('front-live-slot')).toHaveAttribute('data-present', 'false', { timeout: 30_000 });
    await page.waitForTimeout(3_000);
    await row(page, 'front, featured off', 60_000);

    // (c) Four names wearing the petal cosmetic (`@hadoku/prefs-client`'s `decorHtml`: four `.hc-ol.hc-petal` each, `hc-fall` endless).
    await page.evaluate(() => {
      const host = document.createElement('div');
      host.dataset.w185d = 'petals';
      host.style.cssText = 'position:fixed;right:24px;bottom:24px;display:flex;gap:12px;z-index:5';
      host.innerHTML = Array.from(
        { length: 4 },
        () =>
          `<span class="hc-av" style="--hc-sz:32px"><span class="hc-pic"></span>${[15, 40, 62, 85].map((l, i) => `<i class="hc-ol hc-petal" style="left:${l}%;animation-delay:${(i * 0.85).toFixed(2)}s"></i>`).join('')}</span>`,
      ).join('');
      document.body.append(host);
    });
    await page.waitForTimeout(1_000);
    await row(page, 'front, featured off, 4 names in petals', 60_000);
    await page.evaluate(() => document.querySelector('[data-w185d="petals"]')?.remove());
    await row(page, 'front, featured off, petals removed', 30_000);
    await page.goto('about:blank');
    await bob.context.close();
  } finally {
    await weak.close();
  }
});

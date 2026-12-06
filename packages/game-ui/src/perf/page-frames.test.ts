// @vitest-environment jsdom
/*
 * `usePageFrames` (`./page-frames.ts`): a screen with no match reports its frames as `perf` page events,
 * each under the page the screen names, to the page-event route.
 */
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAGE_EVENT_PATH, PageEventSchema } from '@hadoku/platform-wire/telemetry';

import { apiUrl } from '../http.ts';
import { usePageFrames, type PageFrameSeams } from './page-frames.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A page's frames, driven by hand: a fake `requestAnimationFrame` and clock, nothing else watched. */
function frames() {
  let clock = 0;
  let pending: ((t: number) => void) | null = null;
  const seams: PageFrameSeams = {
    raf: (cb) => {
      pending = cb;
      return 1;
    },
    caf: () => {
      pending = null;
    },
    now: () => clock,
    observer: null,
    env: () => ({ dpr: 1 }),
    wakeOn: () => () => undefined,
    timer: { set: () => 0, clear: () => undefined },
  };
  return {
    seams,
    run(count: number): void {
      for (let i = 0; i < count; i += 1) {
        clock += 16;
        const step = pending;
        pending = null;
        step?.(clock);
      }
    },
  };
}

describe('usePageFrames', () => {
  it.each(['front', 'draft'] as const)('posts every perf event of the %s page under that page, kept alive past a closing tab', async (page) => {
    const posted: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      posted.push({ url, init });
      return new Response(null, { status: 204 });
    });
    const f = frames();
    const { unmount } = renderHook(() => usePageFrames(page, true, () => ({ rooms: 3 }), undefined, 'pick', f.seams));
    f.run(20);
    unmount();
    await Promise.resolve();
    const bodies = posted.map((p) => PageEventSchema.parse(JSON.parse(String(p.init.body))));
    expect(bodies.map((b) => b.data.what), 'the summary as the screen closes, the machine beside it, and the frames by phase').toEqual(['env', 'summary', 'phases']);
    for (const body of bodies) expect(body).toMatchObject({ page, kind: 'perf' });
    expect(bodies[2]!.data.pick, 'the phase the page named').toMatch(/^f19 /);
    for (const p of posted) {
      expect(p.url).toBe(apiUrl(PAGE_EVENT_PATH));
      expect(p.init).toMatchObject({ method: 'POST', keepalive: true });
    }
  });

  it('watches nothing while it is off', () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const f = frames();
    const { unmount } = renderHook(() => usePageFrames('draft', false, () => ({}), undefined, undefined, f.seams));
    f.run(20);
    unmount();
    expect(fetched).not.toHaveBeenCalled();
  });
});

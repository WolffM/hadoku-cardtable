/*
 * The replay server's waits (`./replay-server.ts`). `untilMatch` once had no deadline but the test's own
 * 30 s: on a loaded claw (main ci 46568942283) LiveBoard.test's "the real fixture" waited out the whole of
 * it on a counter that never moved, and the failure said only "Test timed out". A wait the socket never
 * answers now fails within its own deadline, and says what it waited on and what it saw.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextFrame, resetFrames } from '@hadoku/ui-shell/motion';

import { closeMatch, subscribe, type LiveMatch } from './match.ts';
import { connectReplay, deliver, fixtureFrames, startReplayServer, untilMatch, type ReplayServer } from './replay-server.ts';

let server: ReplayServer | null = null;
let match: LiveMatch | null = null;

afterEach(async () => {
  if (match !== null) closeMatch(match);
  match = null;
  if (server !== null) await server.close();
  server = null;
  vi.unstubAllGlobals();
  resetFrames();
});

describe('untilMatch', () => {
  it('a wait the socket never answers fails within its deadline, naming the counter and the value it saw', async () => {
    const s = (server = await startReplayServer());
    const m = (match = connectReplay(s));
    await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));

    // Nothing is sent: the frame this waits for never comes.
    const started = performance.now();
    const error = await untilMatch(m, () => expect(m.stats.applied).toBe(1), 500).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error, 'it rejects rather than waiting out the test').toBeInstanceOf(Error);
    expect((error as Error).message, 'the counter it waited on').toContain('m.stats.applied');
    expect((error as Error).message, 'the value it saw').toMatch(/expected \+?0 to be 1/);
    expect(performance.now() - started, 'at its own deadline, long before the test’s').toBeLessThan(5_000);
  });

  it('it resolves only once the board has drawn the frame the change asked for, however late that frame is', async () => {
    const s = (server = await startReplayServer());
    const m = (match = connectReplay(s));
    await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
    // A loaded host's frame: well past the task RTL's settle drains on, as a claw's was when the
    // gestures' aim was still drawn after Forge had left the attack input.
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 60));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    const drawn: number[] = [];
    // What the gesture layer does on every change: paint it on the next frame.
    const unsubscribe = subscribe(m, () => void nextFrame(() => drawn.push(m.stats.applied)));
    try {
      await deliver(s, m, fixtureFrames().slice(0, 1));
      expect(drawn, 'the frame the delivery owed has drawn').toContain(1);
    } finally {
      // The match's close is a change too, and by then this file's node has no frame to ask for.
      unsubscribe();
    }
  });
});

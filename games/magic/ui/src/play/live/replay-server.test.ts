/*
 * The replay server's waits (`./replay-server.ts`). `untilMatch` once had no deadline but the test's own
 * 30 s: on a loaded claw (main ci 46568942283) LiveBoard.test's "the real fixture" waited out the whole of
 * it on a counter that never moved, and the failure said only "Test timed out". A wait the socket never
 * answers now fails within its own deadline, and says what it waited on and what it saw.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { closeMatch, startMatch, type LiveMatch } from './match.ts';
import { socketIoMatchTransport } from './transport.ts';
import { startReplayServer, untilMatch, type ReplayServer } from './replay-server.ts';

let server: ReplayServer | null = null;
let match: LiveMatch | null = null;

afterEach(async () => {
  if (match !== null) closeMatch(match);
  match = null;
  if (server !== null) await server.close();
  server = null;
});

describe('untilMatch', () => {
  it('a wait the socket never answers fails within its deadline, naming the counter and the value it saw', async () => {
    const s = (server = await startReplayServer());
    const m = (match = startMatch({ matchId: s.matchId, transport: socketIoMatchTransport({ url: s.url, path: '/socket.io/', transports: ['websocket'] }) }));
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
});

// @vitest-environment jsdom
/*
 * A message that changes nothing the board draws draws nothing again. Every envelope re-renders the live
 * board; the board's own interaction was new on each one, so the placed-cards layer was told the whole
 * view again (`placed.ts`'s `notify`, which walks every zone) and every card compared its facts afresh.
 * `notify` is counted through the real layer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { parseServerFrame, type ServerFrame } from '@hadoku/forge-wire';
import { buttonsFrame } from '../../../../packages/forge-wire/src/frames.testing.ts';

import { LiveBoard } from './LiveBoard.tsx';
import { closeMatch, ingest, startMatch, type LiveMatch } from './match.ts';
import { fixtureFrames } from './replay-server.ts';
import { stubMatchTransport } from './transport.testing.ts';

const told = vi.hoisted(() => ({ views: 0 }));
vi.mock('./placed.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./placed.ts')>();
  return {
    ...real,
    installPlaced: (...args: Parameters<typeof real.installPlaced>) => {
      const handle = real.installPlaced(...args);
      return {
        ...handle,
        notify: (...a: Parameters<typeof handle.notify>) => {
          told.views += 1;
          handle.notify(...a);
        },
      };
    },
  };
});

let match: LiveMatch | null = null;
afterEach(() => {
  cleanup();
  if (match !== null) closeMatch(match);
  match = null;
});

/** A match seated on the committed capture, every frame folded, with nothing in flight. */
async function seated(): Promise<LiveMatch> {
  const transport = stubMatchTransport();
  const m = (match = startMatch({ matchId: 'm', transport }));
  const frames = fixtureFrames();
  act(() => transport.fire('connect'));
  // The join waits for this tab's id to settle first (`match-connection.ts`'s `fetchSnapshot`).
  await vi.waitFor(() => expect(transport.requests).toHaveLength(1));
  act(() => transport.answer({ matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: frames.length }, frames }));
  return m;
}

describe('an envelope that changes nothing the board draws', () => {
  it('tells the placed-cards layer nothing again', async () => {
    const m = await seated();
    let seq = fixtureFrames().length;
    const send = (frame: ServerFrame): void => act(() => ingest(m, { matchId: 'm', cursor: { epoch: 'e', seq: (seq += 1) }, frame }));
    render(createElement(LiveBoard, { match: m }));
    send(parseServerFrame(buttonsFrame({ enable1: false, enable2: false })));
    expect(m.view, 'the capture is drawn').not.toBeNull();
    const before = told.views;
    for (let i = 0; i < 10; i += 1) send(parseServerFrame(buttonsFrame({ enable1: false, enable2: false })));
    expect(told.views - before, 'ten envelopes that say the same').toBe(0);
  });
});

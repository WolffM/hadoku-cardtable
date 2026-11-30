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

import { LiveBoard } from './LiveBoard.tsx';
import { closeMatch, ingest, startMatch, type LiveMatch, type MatchTransport } from './match.ts';
import { fixtureFrames } from './replay-server.ts';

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
  const acks: ((err: Error | null, response: unknown) => void)[] = [];
  const handlers = new Map<string, ((payload?: unknown) => void)[]>();
  const transport: MatchTransport = {
    on: (event, handler) => void handlers.set(event, [...(handlers.get(event) ?? []), handler as (payload?: unknown) => void]),
    emit: () => {},
    request: (_e, _p, onAck) => void acks.push(onAck),
    disconnect: () => {},
  };
  const m = (match = startMatch({ matchId: 'm', transport }));
  const frames = fixtureFrames();
  act(() => handlers.get('connect')?.forEach((handler) => handler()));
  // The join waits for this tab's id to settle first (`match.ts`'s `fetchSnapshot`).
  await vi.waitFor(() => expect(acks).toHaveLength(1));
  act(() => acks.shift()!(null, { matchId: 'm', seat: 0, playerId: 0, cursor: { epoch: 'e', seq: frames.length }, frames }));
  return m;
}

const bar = (): ServerFrame =>
  parseServerFrame({ kind: 'notify', method: 'updateButtons', owner: { kind: 'player', id: 0 }, label1: 'OK', label2: 'Cancel', enable1: false, enable2: false, focus1: true });

describe('an envelope that changes nothing the board draws', () => {
  it('tells the placed-cards layer nothing again', async () => {
    const m = await seated();
    let seq = fixtureFrames().length;
    const send = (frame: ServerFrame): void => act(() => ingest(m, { matchId: 'm', cursor: { epoch: 'e', seq: (seq += 1) }, frame }));
    render(createElement(LiveBoard, { match: m }));
    send(bar());
    expect(m.view, 'the capture is drawn').not.toBeNull();
    const before = told.views;
    for (let i = 0; i < 10; i += 1) send(bar());
    expect(told.views - before, 'ten envelopes that say the same').toBe(0);
  });
});

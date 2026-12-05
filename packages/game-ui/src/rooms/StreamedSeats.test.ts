// @vitest-environment jsdom
/*
 * A streamed room's seats: one per member, each a frame only once its page is proved to be the
 * stream's, asked again on a timer until it is, and never again after. The stream route is a stub the
 * test answers; the room's own screen draws these too (`constructed.test.ts`'s streamed room).
 *
 * `.test.ts` with `createElement`, not `.test.tsx`: the root vitest config collects `.test.ts` only.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Fetch } from '../http.ts';
import { StreamedSeats } from './StreamedSeats.tsx';

const ROOM_ID = 'r-0123456789ab';
const NOVNC = '<!DOCTYPE html><title>noVNC</title>';
const OUR_PAGE = '<!DOCTYPE html><html><body><div id="root"></div></body></html>';

/** A stream route that answers our own page until `up` says the container is there. */
function route() {
  const asked: string[] = [];
  const state = { up: false };
  const fetchImpl: Fetch = async (url) => {
    asked.push(url);
    return new Response(state.up ? NOVNC : OUR_PAGE, { status: 200 });
  };
  return { asked, state, fetchImpl };
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('StreamedSeats', () => {
  it('waits in words while the page is not the stream, asks again, and frames the seat once it is, then stops asking', async () => {
    const r = route();
    render(createElement(StreamedSeats, { roomId: ROOM_ID, members: [{ id: 'p-alice', name: 'alice' }], streamFetch: r.fetchImpl }));
    await tick(0);
    expect(screen.getByTestId('stream-waiting').textContent).toBe('No screen yet.');
    expect(r.asked).toHaveLength(1);

    await tick(5000);
    expect(r.asked, 'one more ask per probe interval').toHaveLength(2);
    expect(screen.queryByTestId('stream-frame')).toBeNull();

    r.state.up = true;
    await tick(5000);
    expect(screen.getByTestId('stream-frame').getAttribute('src')).toBe(r.asked[0]);
    const asks = r.asked.length;
    await tick(15000);
    expect(r.asked, 'a seat that is up is not probed again').toHaveLength(asks);
  });

  it('keys each seat by its member’s place in the room, and says so when nobody is in it', async () => {
    const r = route();
    const { rerender } = render(
      createElement(StreamedSeats, {
        roomId: ROOM_ID,
        members: [
          { id: 'p-alice', name: 'alice' },
          { id: 'p-bob', name: 'bob' },
        ],
        streamFetch: r.fetchImpl,
      }),
    );
    await tick(0);
    expect(screen.getAllByTestId('stream-seat').map((s) => s.getAttribute('data-seat'))).toEqual(['0', '1']);
    expect(r.asked.map((u) => u.split('/vnc.html')[0])).toEqual([`/stream/${ROOM_ID}/0`, `/stream/${ROOM_ID}/1`]);

    rerender(createElement(StreamedSeats, { roomId: ROOM_ID, members: [], streamFetch: r.fetchImpl }));
    expect(screen.getByTestId('stream-nobody').textContent).toBe('Nobody has joined yet.');
    expect(screen.queryByTestId('stream-seat')).toBeNull();
  });
});

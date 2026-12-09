/**
 * The frame rate of a screen with no match: a front page, a draft. The match's own watch
 * (`./frame-watch.ts`: bad stretches, what was drawing in them, long frames attributed, a summary, the
 * machine) runs unchanged; only where its events go differs. A match sends them over its socket into the
 * play log; these pages have no match socket, so each event is a `perf` page event to `/api/client-events`
 * (`PageEventSchema`), logged with the page it names and the user.
 *
 * `turn` and `phase` are the page's own clock and state, as a match's turn and phase are: a summary every few
 * turns, and the frames split by phase. A draft passes its pick count and whether a pack is waiting; a page
 * that passes no turn (the front) is summarised every few minutes it is watched.
 */
import { useEffect, useRef } from 'react';

import { PAGE_EVENT_PATH, type ClientData, type PageEvent } from '@hadoku/platform-wire/telemetry';

import { apiUrl, sendJson } from '../http.ts';
import { watchFrames, type FrameWatch, type FrameWatchHost } from './frame-watch.ts';

/** The watch's own seams a page may fill in: the game's quiet nodes and work meter, or a test's clock and frames. */
export type PageFrameSeams = Omit<FrameWatchHost, 'report' | 'board'>;

/** Send one `perf` event of `page`: kept alive past a closing tab, as the watch's last summary is sent then. */
export function sendPagePerf(page: PageEvent['page'], data: ClientData): void {
  void sendJson(apiUrl(PAGE_EVENT_PATH), 'POST', { page, kind: 'perf', data } satisfies PageEvent, undefined, { keepalive: true }).catch((err: unknown) =>
    console.warn(`[${page}] could not report frames`, err),
  );
}

/** Watch this screen's frames while it is mounted and `on`; `facts` are read as a stretch opens, like a match's board. */
export function usePageFrames(page: PageEvent['page'], on: boolean, facts: () => ClientData, turn?: number, phase?: string, seams: PageFrameSeams = {}): void {
  const read = useRef(facts);
  read.current = facts;
  const host = useRef(seams);
  host.current = seams;
  const watch = useRef<FrameWatch | null>(null);
  useEffect(() => {
    if (!on) return undefined;
    const w = watchFrames({ ...host.current, report: (data) => sendPagePerf(page, data), board: () => read.current() });
    watch.current = w;
    return () => {
      watch.current = null;
      w.dispose();
    };
  }, [page, on]);
  useEffect(() => {
    if (turn !== undefined && turn >= 0) watch.current?.noteTurn(turn);
  }, [turn]);
  useEffect(() => {
    if (phase !== undefined) watch.current?.notePhase(phase);
  }, [phase]);
}

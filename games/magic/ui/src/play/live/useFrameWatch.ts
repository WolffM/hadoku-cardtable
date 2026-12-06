import { useEffect, useRef } from 'react';

import { watchFrames, type FrameWatch } from '@hadoku/game-ui/perf/frame-watch.ts';
import type { Stage } from '@hadoku/ui-shell/motion';
import { boardFacts, FRAME_SEAMS } from './frame-facts.ts';
import { reportClient } from './match-reports.ts';
import type { LiveMatch } from './match-types.ts';
import { isPacedTransport } from './pace.ts';

/** The frame rate, in the match's log (game-ui's `perf/frame-watch.ts`): its bad stretches, what the board was doing, and a summary every few turns. */
export function useFrameWatch(match: LiveMatch, tells: boolean, stage: Stage): void {
  const frameWatch = useRef<FrameWatch | null>(null);
  useEffect(() => {
    if (!tells) return undefined;
    const watch = watchFrames({
      ...FRAME_SEAMS,
      report: (data) => reportClient(match, 'perf', data),
      board: () => ({
        ...boardFacts(match.view),
        beats: stage.drawingCount,
        paceQueue: isPacedTransport(match.transport) ? match.transport.queued() : -1,
        ui: __HADOKU_UI_VERSION__,
      }),
    });
    frameWatch.current = watch;
    return () => {
      frameWatch.current = null;
      watch.dispose();
    };
  }, [match, tells, stage]);
  const frameTurn = match.view?.turn ?? -1;
  useEffect(() => {
    if (frameTurn >= 0) frameWatch.current?.noteTurn(frameTurn);
  }, [frameTurn]);
  const framePhase = match.view?.phase ?? 'none';
  useEffect(() => {
    frameWatch.current?.notePhase(framePhase);
  }, [framePhase]);
  const frameOver = match.view?.gameOver === true;
  useEffect(() => {
    if (frameOver) frameWatch.current?.noteGameOver();
  }, [frameOver]);
}

import { useEffect, useMemo, useRef } from 'react';

import { playSoundEvents } from '@hadoku/game-ui/sound/index.ts';
import type { DelayedSoundEvent } from '@hadoku/ui-shell/sound';
import type { Stage } from '@hadoku/ui-shell/motion';
import { useMatchMusic } from '../../sound/match-music.ts';
import type { BoardView } from '../board-view.ts';
import { boardStage } from '../motion.ts';
import { afterTheHits, END_ROLES, fromTheBoard, useAfterTheBoard, useGameEnded } from './board-sound.ts';
import { reportSound, stillEndingTurn } from './live-report.ts';
import type { LiveMatch } from './match-types.ts';
import { isPacedTransport } from './pace.ts';
import { phaseSoundGate } from './phase-sound.ts';
import { deriveSoundEvents } from './sound-events.ts';
import { openWindows } from './waiting.ts';

/**
 * The table's sound: every view the pacer releases is diffed against the one
 * before it (`./sound-events.ts`), so a sound starts with the change on screen.
 * A watching window stays silent: the seat's own window is already playing it.
 * With them, the match's music, and the board's stage the sounds wait on; the
 * game's end sounds with its result screen (`resultShown`).
 */
export function useMatchSounds(match: LiveMatch, acts: boolean, watcher: boolean): { stage: Stage; resultShown: boolean } {
  // The match's music: one of your deck's colours, once the server has said which (`../../sound/match-music.ts`).
  useMatchMusic(match.matchId, match.deckColors);
  // The board's stage: its pacer's, whose beats it waits on, else its own; what draws on the board finds it (`Stage.of`).
  const stage = useMemo(() => (isPacedTransport(match.transport) ? match.transport.stage : boardStage()), [match.transport]);
  // The result screen waits for the board to finish drawing what ended the game.
  const resultShown = useAfterTheBoard(useGameEnded(match), stage);
  const soundView = match.view;
  const lastSoundView = useRef<BoardView | null>(null);
  /** The game's end sound, from the view that ended it, held for the result screen. */
  const endSound = useRef<{ events: DelayedSoundEvent[]; prevSeq: number } | null>(null);
  // A phase's sound waits for the phase to hold, so a step Forge passes straight through makes none (./phase-sound.ts).
  const phaseSound = useMemo(
    () =>
      phaseSoundGate((event, phase, how) => {
        playSoundEvents([event]);
        reportSound(match, 'phase', [event], { phase, how });
      }),
    [match],
  );
  useEffect(() => () => phaseSound.drop(), [phaseSound]);
  useEffect(() => {
    if (soundView === null) return;
    const prev = lastSoundView.current;
    lastSoundView.current = soundView;
    if (!acts && !watcher) return;
    try {
      const ending = stillEndingTurn(match, soundView);
      const all = deriveSoundEvents(prev, soundView);
      const phase = all.find((e) => e.role === 'g.phase');
      if (ending || (prev !== null && soundView.turn !== prev.turn)) phaseSound.drop();
      if (phase !== undefined && !ending) phaseSound.enter(soundView.phase ?? '', phase, openWindows(match));
      const end = all.filter((e) => END_ROLES.has(e.role));
      if (end.length > 0) endSound.current = { events: end, prevSeq: prev?.seq ?? -1 };
      const events = [
        ...afterTheHits(
          all.filter((e) => e.role !== 'g.phase' && !END_ROLES.has(e.role)),
          soundView.seq,
          stage,
        ),
        ...fromTheBoard(soundView.seq, stage),
      ];
      playSoundEvents(events);
      reportSound(match, 'view', events, { prevSeq: prev?.seq ?? -1 });
    } catch (err) {
      // Sound must never take the board down; say so in the console instead.
      console.error('[cardtable] sound events for this view failed', err);
    }
  }, [soundView, acts, watcher, match, stage]);
  // The game's end sounds with its result screen, once the board has drawn what ended it.
  useEffect(() => {
    const end = endSound.current;
    if (!resultShown || end === null) return;
    endSound.current = null;
    playSoundEvents(end.events);
    reportSound(match, 'view', end.events, { prevSeq: end.prevSeq, end: true });
  }, [resultShown, soundView, match]);
  // Every redraw: a window that opened since the phase began is the phase holding, and its sound plays now.
  useEffect(() => {
    phaseSound.hold(openWindows(match));
  });
  return { stage, resultShown };
}

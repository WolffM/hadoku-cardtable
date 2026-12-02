/*
 * When the table's sounds play: each waits for what the board draws of it. A hit's sound waits for the hit
 * to land, a sound only the board's drawing knows the moment of comes on its beat, and the game's end
 * waits for the board to finish drawing what ended it. Every wait reads the board's `Stage`
 * (`@hadoku/ui-shell/motion`), whose beats the drawing writes.
 */
import { useEffect, useState } from 'react';

import type { DelayedSoundEvent } from '@hadoku/ui-shell/sound';
import type { Stage } from '@hadoku/ui-shell/motion';
import { CUE, type BoardSound } from '../motion.ts';
import type { LiveMatch } from './match.ts';

/** The sounds of a permanent leaving the battlefield: each waits for the first exit drawn. */
const EXIT_ROLES: ReadonlySet<string> = new Set(['g.dies', 'g.destroy', 'g.exile', 'g.bounce']);

/** The game's own end: its sound is the result screen's, and plays with it (`useAfterTheBoard`). */
export const END_ROLES: ReadonlySet<string> = new Set(['g.win', 'g.lose']);

/**
 * The sounds a hit is the cause of wait for the hit (`motion.ts`'s beat clock, written by `numbers.ts`
 * in the same commit): a life total's, until the first hit on a player lands; a creature's damage,
 * until the first hit on a card lands; a permanent leaving, until the first exit starts; a mill, until
 * its first card leaves the library.
 */
export function afterTheHits(events: readonly DelayedSoundEvent[], seq: number, stage: Stage): DelayedSoundEvent[] {
  const now = Date.now();
  const life = stage.cueAt(CUE.life, seq);
  const card = stage.cueAt(CUE.card, seq);
  const exit = stage.cueAt(CUE.exit, seq);
  const mill = stage.cueAt(CUE.mill, seq);
  return events.map((e) => {
    const until =
      e.role === 'g.damage-player' || e.role === 'g.lifegain'
        ? life
        : e.role === 'g.damage'
          ? card
          : EXIT_ROLES.has(e.role)
            ? exit
            : e.role === 'g.mill'
              ? mill
              : null;
    return until === null || until <= now ? e : { ...e, delayMs: Math.max(e.delayMs ?? 0, until - now) };
  });
}

/** The sounds only the board's drawing knows the moment of (a ram's charge and blow, a spell's hit, a creature cracking), each on its beat. */
export function fromTheBoard(seq: number, stage: Stage): DelayedSoundEvent[] {
  const now = Date.now();
  return (stage.cueAt<readonly BoardSound[]>(CUE.sounds, seq) ?? []).map((s) => ({ role: s.role, seat: s.mine ? 'me' : 'opp', intensity: s.intensity, colourCell: s.colourCell ?? null, delayMs: Math.max(0, s.at - now) }));
}

/**
 * How long the result screen waits for the frame that shows the end (`GameOver`) after the server's notice
 * (`finishGame`) before it goes up without it. The bridge sends the notice first; measured on a busy claw,
 * that frame came 0 to 480 ms behind it (`e2e/cp-lethal-blow.spec.ts`). An end no frame shows at all (a
 * concede during the deal, whose winner Forge never flushes to) is shown this late instead of never.
 */
export const END_UNSHOWN_MS = 2_000;

/**
 * Whether the game has ended on this screen: the view shows it — the frame that carries the killing
 * blow — or the server's notice came and no frame showed it within `END_UNSHOWN_MS`. Never the notice
 * alone: it arrives ahead of the blow it announces, and the frames reach the board in the server's order
 * (`pace.ts`'s "The game's end keeps its place").
 */
export function useGameEnded(match: LiveMatch): boolean {
  const shown = match.view?.gameOver === true;
  const finished = match.finished;
  const [unshown, setUnshown] = useState(false);
  useEffect(() => {
    if (!finished || shown) {
      setUnshown(false);
      return undefined;
    }
    const timer = setTimeout(() => setUnshown(true), END_UNSHOWN_MS);
    return () => clearTimeout(timer);
  }, [finished, shown]);
  return match.view !== null && (shown || unshown);
}

/**
 * The game's end is the board's last beat: the result screen comes once the board has drawn what ended
 * the game — the bolt that took the last life lands (the operator, 2026-10-15), the last attacker's
 * charge lands and comes home (2026-10-17) — and at once when nothing is playing.
 */
export function useAfterTheBoard(over: boolean, stage: Stage): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!over) {
      setShown(false);
      return undefined;
    }
    return stage.whenStill(() => setShown(true));
  }, [over, stage]);
  return shown;
}

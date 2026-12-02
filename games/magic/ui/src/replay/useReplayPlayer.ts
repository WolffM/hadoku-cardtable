/*
 * A replay opened for a screen: loaded, its first board made ready (`./load.ts`), playing, and closed
 * with its clock when the screen goes. A recording that will not load or ready is reported once
 * (`load-failed`) and handed back as an error, never thrown past the screen.
 */

import { useEffect, useState } from 'react';

import type { Fetch } from '@hadoku/game-ui/http.ts';
import { closeMatch } from '../play/live/match.ts';
import { readyPlayer } from './load.ts';
import type { ReplayOptions, ReplayPlayer } from './player.ts';
import { reportReplayTrouble, type ReplayData } from './transport.ts';

export interface ReplayPlayerOptions extends ReplayOptions {
  /** The match `load` fetches, for a failure's report; `null` for one chosen at random. */
  matchId: string | null;
  /** Asked once the replay is ready: `true` leaves its clock paused. */
  paused?: () => boolean;
  fetchImpl?: Fetch;
}

/**
 * The replay `load` fetches (`null` from it: "No replay of this match."), while the screen holds it;
 * a `null` load opens nothing. Both fields are `null` while it loads. Opened again when `matchId`
 * changes or `load` comes or goes; the function's own identity is not read.
 */
export function useReplayPlayer(load: (() => Promise<ReplayData | null>) | null, options: ReplayPlayerOptions): { player: ReplayPlayer | null; error: string | null } {
  const [state, setState] = useState<{ player: ReplayPlayer | null; error: string | null }>({ player: null, error: null });
  useEffect(() => {
    setState({ player: null, error: null });
    if (load === null) return undefined;
    let live = true;
    let built: ReplayPlayer | null = null;
    let matchId = options.matchId;
    load()
      .then(async (data) => {
        if (data === null) return live && setState({ player: null, error: 'No replay of this match.' });
        matchId = data.header.matchId;
        built = await readyPlayer(data, options);
        if (!live) return closeReplay(built);
        if (options.paused?.() !== true) built.clock.play();
        setState({ player: built, error: null });
      })
      .catch((err: unknown) => {
        const error = err instanceof Error ? err.message : 'Could not load the replay.';
        reportReplayTrouble('load-failed', matchId, { error }, options.fetchImpl);
        if (live) setState({ player: null, error });
      });
    return () => {
      live = false;
      if (built !== null) closeReplay(built);
    };
    // `load`, `paused` and `fetchImpl` are read as the replay opens, never watched.
  }, [load !== null, options.matchId]);
  return state;
}

function closeReplay(player: ReplayPlayer): void {
  closeMatch(player.match);
  player.clock.dispose();
}

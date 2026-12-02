/*
 * `#/replay/<matchId>` — a recorded match, played back through a transport
 * bar (wave 77 §B, `docs/planning/wave77-2026-10-27.md`).
 *
 * Structurally the same shape as `screens/MatchScreen.tsx`: it owns the
 * `LiveMatch` handle's lifetime (a read-only board fed by `./player.ts`, not a
 * socket), opened on mount and closed on unmount (`./useReplayPlayer.ts`). Nothing is drawn until
 * the first board and its art are ready (`./load.ts`): a replay never reads
 * "Connecting…". It reuses
 * `screens.css`'s `.shell--match` (never edited here) for the SAME reason
 * `MatchScreen` does — `LiveBoard`'s own table-fit math expects that shell —
 * and overlays the transport bar absolutely inside the same relative
 * container `MatchScreen` already uses for its own chrome, rather than
 * taking height away from the board as a flex sibling would. That is what
 * "wrap it, never edit it" means for a CSS file this lane does not own.
 *
 * `roomId` is always `null`: a replay has no room to go back to, and
 * `LiveBoard`'s own "Back to the lobby" fallback is exactly the right answer
 * for it.
 */

import { useEffect } from 'react';

import { useChromeShell } from '@hadoku/ui-shell/chrome/shell';
import { whenArtSettles } from './art-tally.ts';
import { ReplayBoard } from './ReplayBoard.tsx';
import { fetchReplay, reportReplayTrouble } from './transport.ts';
import { TransportBar } from './TransportBar.tsx';
import { useReplayPlayer } from './useReplayPlayer.ts';
import './replay.css';

export interface ReplayScreenProps {
  matchId: string;
}

export function ReplayScreen({ matchId }: ReplayScreenProps) {
  const shellRef = useChromeShell('match');
  const { player, error } = useReplayPlayer(() => fetchReplay(matchId), { matchId });
  const loaded = player !== null;

  // Once per replay: how many of the first board's faces drew their art, in the server log.
  useEffect(() => {
    if (!loaded) return undefined;
    return whenArtSettles(
      () => document.querySelector('[data-testid="replay"]'),
      (tally) => reportReplayTrouble('replay-art', matchId, { ...tally }),
    );
  }, [loaded, matchId]);

  return (
    <div ref={shellRef} className="shell shell--match replay-screen" data-testid="replay" style={{ position: 'relative' }}>
      {error !== null && <p className="replay-screen__error">{error}</p>}
      {player !== null && (
        <>
          <ReplayBoard match={player.match} clock={player.clock} />
          <TransportBar clock={player.clock} className="replay-screen__bar" />
        </>
      )}
    </div>
  );
}

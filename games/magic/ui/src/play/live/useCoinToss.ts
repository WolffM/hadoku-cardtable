import { useEffect } from 'react';

import { NO_FACE, type Face } from '@hadoku/game-ui/components/Avatar.tsx';
import { playRole, takeUiTally } from '@hadoku/game-ui/sound/index.ts';
import { firstSounding } from '@hadoku/game-ui/sound/once.ts';
import { isMuted } from '@hadoku/ui-shell/sound';
import { useCoinFlipping } from './CoinToss.tsx';
import { reportSound, tossSounds, UI_TALLY_EVERY_MS } from './live-report.ts';
import { reportClient } from './match-reports.ts';
import type { LiveMatch } from './match-types.ts';
import { matchEntry, matchStartSounded } from './matchStart.ts';

/**
 * The match's opening on this screen: the log hears how the page walked in, the coin toss is resolved to
 * faces and names and sounded, and the interface sounds the screen raises are tallied into the log.
 */
export function useCoinToss(match: LiveMatch, acts: boolean, watcher: boolean): { coinToss: { winner: number; name: string; face: Face; loserFace: Face; at: number } | null; coinFlipping: boolean } {
  /*
   * The coin toss on both screens (`CoinToss.tsx`): the server's fact,
   * resolved to the winner's face and name by the roster the same `forge:seats`
   * message carried. Drawn beside the winner's own Play/Draw question, and on
   * the loser's screen INSTEAD of "Waiting for {name}…" for this one moment.
   */
  const coinToss = ((): { winner: number; name: string; face: Face; loserFace: Face; at: number } | null => {
    const toss = match.coinToss;
    if (toss === null) return null;
    const pid = toss.playerId;
    const player = pid === null ? undefined : match.view?.players.find((p) => p.id === pid);
    const name = (pid === null ? undefined : match.nameByPlayerId?.get(pid)) ?? player?.name ?? `Seat ${toss.winner + 1}`;
    const avatarId = (pid === null ? undefined : match.avatarByPlayerId?.get(pid)) ?? player?.avatarId;
    const look = (pid === null ? undefined : match.lookByPlayerId?.get(pid)) ?? player?.look;
    // The coin's other face: the seat that lost, so a flip shows both players.
    const loser = pid === null ? undefined : match.view?.players.find((p) => p.id !== pid);
    const loserFace: Face = loser === undefined ? NO_FACE : { id: match.avatarByPlayerId?.get(loser.id) ?? loser.avatarId, look: match.lookByPlayerId?.get(loser.id) ?? loser.look };
    return { winner: toss.winner, name, face: { id: avatarId, look }, loserFace, at: toss.at };
  })();
  /*
   * The coin toss sounds `g.game-start` on both screens as the coin appears. Only in the pregame,
   * only while the coin is in the air, and once a page (`firstSounding`), so
   * coming back to the match screen, a reload or a rejoin does not replay it.
   */
  // The room's hand-off sounded `g.match-start` before this screen existed; the log hears of it once the match is reachable,
  // with what walked the page in (`matchEntry`). An entry with no start sound (Return to game) is its own line.
  useEffect(() => {
    if (!acts) return;
    const entry = matchEntry(match.matchId);
    if (matchStartSounded(match.matchId)) reportSound(match, 'start', [{ role: 'g.match-start' }], entry);
    else if (entry !== undefined) reportClient(match, 'info', { what: 'entry', ...entry });
  }, [match.matchId]);
  const tossAt = coinToss?.at ?? null;
  // The winner's Play/Draw question waits for the coin to land.
  const coinFlipping = useCoinFlipping(tossAt);
  const tossTurn = match.view?.turn ?? 0;
  useEffect(() => {
    if ((!acts && !watcher) || !tossSounds(tossAt, tossTurn, Date.now()) || !firstSounding(`${match.matchId}:toss:${String(tossAt)}`)) return;
    playRole('g.game-start');
    reportSound(match, 'toss', [{ role: 'g.game-start' }]);
    // Once per toss: the turn moving on later must not sound it again.
  }, [tossAt]);
  // The interface sounds this screen raised, folded into the log every half minute and when it closes (`takeUiTally`).
  useEffect(() => {
    takeUiTally(); // the lobby's clicks are not this match's
    if (!acts) return;
    const flush = (): void => {
      const tally = takeUiTally();
      if (Object.keys(tally).length === 0) return;
      reportClient(match, 'sound', { why: 'tally', ...tally, turn: match.view?.turn ?? -1, muted: isMuted() });
    };
    const timer = setInterval(flush, UI_TALLY_EVERY_MS);
    return () => {
      clearInterval(timer);
      flush();
    };
  }, [match.matchId]);
  return { coinToss, coinFlipping };
}

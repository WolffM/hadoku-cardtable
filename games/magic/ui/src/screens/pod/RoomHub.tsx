/*
 * A room's rounds, for a draft pod and a Constructed tournament alike — the
 * operator, 2026-10-23: *"in the top level lobby room i would prefer to just
 * show standings and links to the open rooms. then players can enter their
 * game rooms and perform the game room actions there"* (ruling 8,
 * `docs/planning/tournament-mode-plan.md`).
 *
 * The round, the bracket (each live match a link to its table page,
 * `TablePage.tsx`) and the standings under it; once the pod is done, its podium
 * over them. Who is watching is the chat's to say, not this page's. Nothing
 * here starts a game: the table page does. `children` is the one per-type
 * slot: a draft pod's building phase (who is ready, Edit deck).
 *
 * The leader (or an operator) has End after this round beside the round (the operator, 2026-11-28:
 * *"crown the podium early"*): confirmed, the round in play becomes the last, and the podium comes as
 * soon as its last match ends. The heading then reads the new count, and the button is gone.
 */

import { useState, type ReactNode } from 'react';
import type { RoomTable, TableGame } from '@hadoku/shared';

import { isOperatorViewer, useWhoami } from '@hadoku/game-ui/room/whoami.ts';
import '@hadoku/game-ui/components/Button.css';

import { endAfterRound } from '../tableActions.ts';
import { PodBracket } from './PodBracket.tsx';
import { PodPodium } from './PodPodium.tsx';
import { PodStandings } from './PodStandings.tsx';
import type { PodView } from './wire.ts';
import type { Face } from '@hadoku/game-ui/components/Avatar.tsx';

export interface RoomHubProps {
  roomId: string;
  pod: PodView;
  tables: readonly RoomTable[];
  myMemberId: string | null;
  nameOf: (memberId: string) => string;
  avatarOf: (memberId: string) => Face;
  leaderId: string;
  /** Each table's game (the room body's `tableGames`), for its card. */
  games?: Readonly<Record<string, TableGame>> | undefined;
  children?: ReactNode;
}

export function RoomHub({ roomId, pod, tables, myMemberId, nameOf, avatarOf, leaderId, games, children }: RoomHubProps) {
  const building = pod.phase === 'building';
  // The leader's tools are an operator's too, in any room (`table-actions.ts`'s `isOperator`).
  const operator = isOperatorViewer(useWhoami());
  const leader = operator || (myMemberId !== null && myMemberId === leaderId);
  return (
    <div className="pod__room">
      <div className="pod__rounds" data-testid={building ? 'pod-ready' : pod.phase === 'rounds' ? 'pod-rounds' : 'pod-final'}>
        {pod.phase === 'done' ? (
          <>
            <PodPodium rows={pod.standings} results={pod.results} nameOf={nameOf} avatarOf={avatarOf} myMemberId={myMemberId} />
            <h1>Standings</h1>
          </>
        ) : (
          <div className="pod__round-bar">
            <h2 data-testid="pod-round">
              Round {building ? 1 : pod.round} of {pod.rounds}
            </h2>
            {leader && pod.phase === 'rounds' && pod.round < pod.rounds && <EndAfterRound roomId={roomId} round={pod.round} />}
          </div>
        )}
        {children}
        <PodBracket roomId={roomId} pod={pod} tables={tables} myMemberId={myMemberId} leader={leader} nameOf={nameOf} avatarOf={avatarOf} games={games} />
        {!building && <PodStandings rows={pod.standings} results={pod.results} nameOf={nameOf} avatarOf={avatarOf} myMemberId={myMemberId} dropped={pod.dropped} />}
      </div>
    </div>
  );
}

/** The leader's End after this round, confirmed first: it cannot be taken back. */
function EndAfterRound({ roomId, round }: { roomId: string; round: number }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!confirming)
    return (
      <button type="button" className="ct-action pod__end-early" data-testid="pod-end-early" onClick={() => setConfirming(true)}>
        <span className="ct-action__label">End after this round</span>
      </button>
    );
  return (
    <div className="pod__end-early-confirm" role="group" aria-label="End after this round" data-testid="pod-end-early-confirm">
      <button type="button" className="ct-action" data-testid="pod-end-early-keep" onClick={() => setConfirming(false)}>
        <span className="ct-action__label">Cancel</span>
      </button>
      <button
        type="button"
        className="ct-action ct-action--danger"
        data-testid="pod-end-early-yes"
        onClick={() => {
          void endAfterRound(roomId).then((refused) => {
            setError(refused);
            if (refused === null) setConfirming(false);
          });
        }}
      >
        <span className="ct-action__label">End after round {round}</span>
      </button>
      {error !== null && (
        <p className="ct-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

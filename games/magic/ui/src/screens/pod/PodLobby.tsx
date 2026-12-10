/*
 * A pod's lobby, for a draft room and a Constructed tournament alike: the
 * seat strip (`PodSeats`, with its Sit, AI and Close), my Ready, a refused
 * seat change, and the spectators (game-ui's `SpectatorRow`), whose open slot
 * gives my seat back. `children` is the one per-type
 * input under the strip: a draft's pool picker, Classic's deck chooser.
 *
 * A draft room of more than 8 splits into pods before its draft (`PodSplit`):
 * the leader's button beside Ready, then the pods in the seats' place, Ready
 * locked on, and the leader's Start draft.
 *
 * Seat changes go out one at a time, held here and not drawn: disabling every
 * seat's buttons for the round trip made the whole list blink on each press
 * (the operator, 2026-10-19: *"whenever i click sit here or ai, i notice all
 * the buttons flash"*). A press while one is in flight goes out once it has
 * answered.
 */

import { useRef, useState, type ReactNode } from 'react';

import type { RoomMember } from '../../rooms/api.ts';
import { aiPod, botReplacesPodSeat, closePod, passRoomLeader, removeFromPodSeat, sitPod, splitPod, standPod, startSplitDraft, type PodActionOutcome } from './client.ts';
import { PodSeats } from './PodSeats.tsx';
import { membersHere } from '@hadoku/game-ui/seats/platform.ts';
import { SpectatorRow } from '@hadoku/game-ui/seats/SpectatorRow.tsx';
import { PodSplit, PodSplitAction, standingPods } from './PodSplit.tsx';
import { ReadyToggle } from './ReadyToggle.tsx';
import { podPlayers, type PodView } from './wire.ts';
import { faceOf } from '@hadoku/game-ui/components/Avatar.tsx';
import { SeatsOpenNote, useSeatsShutUntil } from '@hadoku/game-ui/room/seatsOpen.tsx';
import { useLeaderAsk } from '@hadoku/game-ui/rooms/screen/LeaderAsk.tsx';
import { isGuestViewer, isOperatorViewer, useWhoami } from '@hadoku/game-ui/room/whoami.ts';
import { SignInAsk } from '@hadoku/game-ui/room/SignInAsk.tsx';
import '@hadoku/game-ui/components/Button.css';

export interface PodLobbyProps {
  testId: string;
  roomId: string;
  /** `null` for the one frame before the room's own read lands: Ready alone. */
  pod: PodView | null;
  members: RoomMember[];
  /** The room body's `here`: the members in the room now. Absent: every member is. */
  here?: readonly string[] | undefined;
  leaderId: string;
  myMemberId: string | null;
  /** `PodSeats`' own: a Challenge's field is the event's. */
  fieldFixed?: boolean;
  /** When the event this room was made for starts (`RoomView.scheduledFor`): its seats stay shut until shortly before. */
  scheduledFor?: string | null;
  iAmReady: boolean;
  readyDisabled: boolean;
  onReady: (ready: boolean) => void;
  /** Beside Ready: where the room stands (a draft's "Dealing"). */
  note?: ReactNode;
  /** The room is a tournament: a guest in its lobby is asked to sign in, so the results are kept on an account. */
  tournament?: boolean;
  children?: ReactNode;
}

export function PodLobby({ testId, roomId, pod, members, here, leaderId, myMemberId, fieldFixed, scheduledFor = null, iAmReady, readyDisabled, onReady, note, tournament = false, children }: PodLobbyProps) {
  const shutUntil = useSeatsShutUntil(scheduledFor);
  const [seatError, setSeatError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const later = useRef<(() => Promise<PodActionOutcome>)[]>([]);
  const act = (call: () => Promise<PodActionOutcome>): void => {
    if (inFlight.current) {
      later.current.push(call);
      return;
    }
    inFlight.current = true;
    setSeatError(null);
    call()
      .then((r) => {
        if (!r.ok) setSeatError(r.message);
      })
      .finally(() => {
        inFlight.current = false;
        const next = later.current.shift();
        if (next !== undefined) act(next);
      });
  };

  const iLead = myMemberId !== null && myMemberId === leaderId;
  const who = useWhoami();
  const operator = isOperatorViewer(who);
  // Never once the rounds have begun: an account made then would leave the guest's seat behind.
  const askSignIn = tournament && pod?.phase === 'lobby' && isGuestViewer(who);
  const leaderAsk = useLeaderAsk(
    (id) => members.find((m) => m.id === id)?.name,
    (id) => act(() => passRoomLeader(roomId, id)),
  );
  const splitStands = pod !== null && standingPods(pod) !== null;
  // The leader's Split, then Start draft, sit with Ready; once split, every position is locked, Ready included.
  const side = (
    <ReadyToggle
      ready={iAmReady}
      disabled={readyDisabled || splitStands}
      onReady={onReady}
      note={
        <>
          {shutUntil !== null && <SeatsOpenNote opensAt={shutUntil} />}
          {note}
          {askSignIn && <SignInAsk />}
          {pod !== null && (
            <PodSplitAction
              pod={pod}
              members={members}
              leaderId={leaderId}
              myMemberId={myMemberId}
              onSplit={() => act(() => splitPod(roomId))}
              onStart={() => act(() => startSplitDraft(roomId))}
            />
          )}
        </>
      }
    />
  );

  return (
    <section className="lobby__card" data-testid={testId}>
      {pod === null ? (
        side
      ) : (
        <>
          <div className="pod-strip">
            {splitStands ? (
              <PodSplit pod={pod} members={members} myMemberId={myMemberId} />
            ) : (
              <div className="table-side">
                <h3 className="table-side__heading">Players</h3>
                <PodSeats
                  seats={pod.seats}
                  myMemberId={myMemberId}
                  leaderId={leaderId}
                  operator={operator}
                  readyOf={(id) => members.find((m) => m.id === id)?.ready === true}
                  faceOf={(id) => faceOf(members.find((m) => m.id === id))}
                  fieldFixed={fieldFixed}
                  shut={shutUntil !== null}
                  onSit={(seat) => act(() => sitPod(roomId, seat))}
                  onAi={(seat, on) => act(() => aiPod(roomId, seat, on))}
                  onClose={(seat, closed) => act(() => closePod(roomId, seat, closed))}
                  onRemoveMember={(_seat, memberId) => act(() => removeFromPodSeat(roomId, memberId))}
                  onBotReplace={(seat) => act(() => botReplacesPodSeat(roomId, seat))}
                  onMakeLeader={leaderAsk.ask}
                />
              </div>
            )}
            {side}
          </div>
          {seatError !== null && (
            <p className="ct-error" role="alert" data-testid="pod-seat-error">
              {seatError}
            </p>
          )}
          {!splitStands && (
            <SpectatorRow
              under
              spectators={membersHere(members, here, myMemberId).filter((m) => !podPlayers(pod).has(m.id))}
              myId={myMemberId}
              leaderId={leaderId}
              {...(myMemberId !== null && podPlayers(pod).has(myMemberId) ? { onWatch: () => act(() => standPod(roomId)) } : {})}
              {...(iLead ? { onMakeLeader: leaderAsk.ask } : {})}
            />
          )}
        </>
      )}
      {children}
      {leaderAsk.sheet}
    </section>
  );
}

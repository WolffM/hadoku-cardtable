/*
 * The room leader's hand on one drafting seat, drawn on that seat's own face in the pod circle while
 * the draft runs. Drawn for `you.leader` only, exactly as `PodBracket`'s row menu is: both routes also
 * take an operator's word (a wife or admin tier, `authority`'s `override`), which no screen surfaces
 * anywhere today — that is the routes' reach, not this menu's. Until now a mid-draft seat had no control at all: `PodBracket`'s row menu
 * is the rounds' and there are no rows yet, so a drafter who walked away with their tab open held their
 * pod for as long as they liked (the seat-tenure ruling, 2026-11-28: a seat never expires for absence,
 * only a DQ, a drop or the drafter's own Leave ends it, "and then the draft bot takes the seat at once").
 * The two words that ruling needs are here:
 *
 *   Let the bot pick / Hand the seat back — `POST /draft/pick-for` (`DraftSocketHandle.pickFor`), the
 *     seat still theirs, picked for them until they are back. Both acts are offered rather than one
 *     toggle read off a seat: the server is idempotent either way and no wire field carries the state.
 *   DQ <name> — `POST /pod/dq`, the same offer and confirm as a bracket row's (`tableResolve.tsx`), out
 *     of the event for good and their draft seat the bot's from that moment.
 */
import type { ReactNode } from 'react';

import { useConfirmMenu, type ConfirmAct } from '../confirmMenu.tsx';
import { dqPlayer, pickForSeat } from '../tableActions.ts';

export interface DrafterToolsInput {
  roomId: string;
  /** The seat's occupant. */
  memberId: string;
  /** Their name, for the DQ's own offer. */
  name: string;
}

/** The ⋯ and its modal for one drafting seat, or nothing at all for a seat with no occupant. */
export function useDrafterTools({ roomId, memberId, name }: DrafterToolsInput): { more: ReactNode; panel: ReactNode } {
  const acts: ConfirmAct[] = [
    { key: 'pick-for-on', offer: 'Let the bot pick', confirm: 'Let the bot pick', run: () => pickForSeat(roomId, memberId, true) },
    { key: 'pick-for-off', offer: 'Hand the seat back', confirm: 'Hand it back', run: () => pickForSeat(roomId, memberId, false) },
    // A drafter already out of the event is answered `already-dropped` in the modal, same as any refusal.
    { key: 'dq', offer: `DQ ${name}`, confirm: 'DQ', danger: true, run: () => dqPlayer(roomId, memberId) },
  ];
  return useConfirmMenu({ testId: `drafter-${memberId}`, title: name, acts });
}

/** One seat's tools, as `SeatBar` draws them: the ⋯ on the face, the modal beside it. */
export function DrafterTools(input: DrafterToolsInput): ReactNode {
  const { more, panel } = useDrafterTools(input);
  return (
    <>
      {more}
      {panel}
    </>
  );
}

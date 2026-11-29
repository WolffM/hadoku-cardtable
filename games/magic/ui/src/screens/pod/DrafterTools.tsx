/*
 * The room leader's hand on the drafters while a draft runs, in the room's own bar. Drawn for
 * `you.leader` only, exactly as `PodBracket`'s row menu is: both routes also take an operator's word
 * (a wife or admin tier, `authority`'s `override`), which no screen surfaces anywhere today — that is
 * the routes' reach, not this menu's.
 *
 * Until this, a mid-draft pod had no control at all: `PodBracket`'s row menu belongs to the rounds and
 * there are no rows yet, so a drafter who stopped picking held their pod for as long as they liked.
 * That is right for absence — the seat-tenure ruling (the operator, 2026-11-28) says a tournament seat
 * never expires and only a DQ, a drop or the drafter's own Leave ends it, "and then the draft bot takes
 * the seat at once" — but the leader had no way to say any of it except by hand. The words that ruling
 * needs are here:
 *
 *   Let the bot pick / Hand their seat back — `POST /draft/pick-for` (`DraftSocketHandle.pickFor`), the
 *     seat still theirs, picked for them until they are back. Both acts are offered rather than one
 *     toggle read off a seat: the server is idempotent either way and no wire field carries the state.
 *   DQ <name> — `POST /pod/dq`, the same offer and confirm as a bracket row's (`tableResolve.tsx`), out
 *     of the event for good and their draft seat the bot's from that moment.
 *
 * ## Why this is keyed on the drafter and not on their chair
 *
 * The first cut drew a ⋯ on each seat's face in the pod circle, from `SeatBar`'s own `occupant`. It
 * disappeared exactly when it was needed: a drafter whose page closes has their seat vacated after the
 * 5 s disconnect grace, so `occupant` goes null, and a held seat's wire row carries no identity at all —
 * `DraftSeatViewSchema.displayName` is "Presentational only. Never an identity", and `podViewOf` sends
 * `seats: EMPTY_POD_SEATS` once drafting starts. That is the same mistake the old `goneSeats` made, and
 * it is the drafter who left, not the chair, that these acts name: both routes take a `memberId`.
 * `PodView.drafters` carries every drafter's id for the whole draft whether or not anyone is connected,
 * so that is what this reads.
 */
import type { ReactNode } from 'react';

import { useConfirmMenu, type ConfirmAct } from '../confirmMenu.tsx';
import { dqPlayer, pickForSeat } from '../tableActions.ts';

export interface DrafterToolsInput {
  roomId: string;
  /** Every drafter of this room's pods, as `PodView.drafters` has them: ids, connected or not. */
  drafters: readonly string[];
  /** A drafter's display name, for the acts that say who they are about. */
  nameOf: (memberId: string) => string;
  /** Out of the event already (`PodView.dropped`): there is nothing left to DQ them from. */
  dropped?: readonly string[];
}

/** One drafter's acts, in the order a leader reaches for them. */
function actsFor(roomId: string, memberId: string, name: string, dropped: boolean): ConfirmAct[] {
  return [
    { key: `${memberId}-pick-for-on`, group: name, offer: 'Let the bot pick', confirm: 'Let the bot pick', run: () => pickForSeat(roomId, memberId, true) },
    { key: `${memberId}-pick-for-off`, group: name, offer: 'Hand the seat back', confirm: 'Hand it back', run: () => pickForSeat(roomId, memberId, false) },
    ...(dropped ? [] : [{ key: `${memberId}-dq`, group: name, offer: 'DQ', confirm: `DQ ${name}`, danger: true, run: () => dqPlayer(roomId, memberId) }]),
  ];
}

/** The ⋯ and its modal, or nothing at all when nobody is drafting. */
export function useDrafterTools({ roomId, drafters, nameOf, dropped = [] }: DrafterToolsInput): { more: ReactNode; panel: ReactNode } {
  const acts = drafters.flatMap((id) => actsFor(roomId, id, nameOf(id), dropped.includes(id)));
  return useConfirmMenu({ testId: 'drafters', title: 'Drafters', acts });
}

/** The leader's hand on the drafters, as the room's bar draws it. */
export function DrafterTools(input: DrafterToolsInput): ReactNode {
  const { more, panel } = useDrafterTools(input);
  return (
    <>
      {more}
      {panel}
    </>
  );
}

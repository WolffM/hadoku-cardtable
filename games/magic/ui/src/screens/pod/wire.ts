/*
 * `RoomView.pod`'s wire shape — `@hadoku/shared`'s `pod.ts` (lane P, wave 72
 * §P, landed `98f45240`). This file used to carry a hand-restated LOCAL
 * mirror of it, built while that package was still mid-flight and the
 * manager's instruction was to build against fixtures rather than import
 * it; now that P has landed, importing it directly is exactly the one-line
 * swap that file's own header said it would be — nothing downstream in
 * `screens/pod/` changes, because the shapes already agreed field for
 * field (checked by hand against `packages/shared/src/pod.ts` at the time).
 *
 * `POD_SEATS`/`PodSeats`/`PodView`/`PodStandingsRow` are re-exported from
 * here, not imported at each call site, so this stays the one seam between
 * `@hadoku/shared`'s own naming and this screen's.
 */

import { CLOSED_SEAT, isPodAi, POD_MAX_SEATS, POD_SEATS, type PodMember, type PodSeats, type PodStandingsRow, type PodView } from '@hadoku/shared';

export { isPodAi, POD_MAX_SEATS, POD_SEATS };
export type { PodMember, PodSeats, PodStandingsRow, PodView };

/**
 * Whether every seat is filled — a member or the AI — and every seated member ready. A member who never sat
 * is watching, and is not waited on (the operator, 2026-10-19). The server's `startDraft` holds the same gate.
 */
export function podReady(seats: PodSeats | undefined, members: readonly { id: string; ready: boolean }[]): boolean {
  if (seats === undefined || seats.some((s) => s === null)) return false;
  const humans = seatedDrafters(seats);
  return humans.length > 0 && humans.every((id) => members.find((m) => m.id === id)?.ready === true);
}

/** The members in `seats`, in seat order: never an AI or a closed seat. */
export function seatedDrafters(seats: PodSeats): string[] {
  return seats.flatMap((s) => (s === null || isPodAi(s.memberId) || s.memberId === CLOSED_SEAT ? [] : [s.memberId]));
}

/**
 * Whether the draft deals as soon as the room is ready (`podReady`): a room of one pod's drafters. One of more
 * deals from the leader's Split & randomize instead (`PodSplit.tsx`).
 */
export function podDealable(seats: PodSeats | undefined, members: readonly { id: string; ready: boolean }[]): boolean {
  return seats !== undefined && seatedDrafters(seats).length <= POD_SEATS && podReady(seats, members);
}

/**
 * The pod's players, by member id: the members in its seats while it is in its
 * lobby, then its `drafters` — the server sends the seats only in the lobby.
 * Never an AI, of either shape (`isPodAi`): a draft pod's shared bot is never
 * listed in `drafters` to begin with, but a TOURNAMENT pod's own AI entrants
 * (`ai:<seat>`) are — this is the one place that filters them back out.
 */
export function podPlayers(pod: PodView): Set<string> {
  if (pod.phase !== 'lobby') return new Set(pod.drafters.filter((id) => !isPodAi(id)));
  return new Set(seatedDrafters(pod.seats));
}

/**
 * Would leaving the room drop me from its event? The server drops an entrant who leaves while the pod
 * is under way (`lobby.ts`'s `leaving`: drafting, building or the rounds, unless already dropped), and
 * only when the leave says so (`?drop=1`), so nothing but the room's own Leave, asked once more as
 * "Leave tournament", ever does: the top bar there, and Main menu off a game that is over
 * (`GameResultScreen.tsx`'s `stepOut`), only go home.
 */
export function leavingDrops(pod: PodView | null, memberId: string | null): boolean {
  if (pod === null || memberId === null) return false;
  if (pod.phase === 'lobby' || pod.phase === 'done') return false;
  return pod.drafters.includes(memberId) && !(pod.dropped ?? []).includes(memberId);
}

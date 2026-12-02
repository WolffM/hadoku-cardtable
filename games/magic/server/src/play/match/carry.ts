import type { RememberedTrigger } from '@hadoku/shared';

import type { SeatState } from './forge-session.js';

/** What each seat set for itself, kept by a server restart (`jvm.json`), a parked game (`ParkedRecord`) and a Restart turn. */
export interface MatchCarry {
	v: 1;
	seats: (Pick<SeatState, 'fullControl' | 'policy' | 'autoYield' | 'phaseStop'> & { triggerDecisions: RememberedTrigger[] })[];
}

type Seated = { readonly seats: readonly SeatState[] };

export function carryOf(match: Seated): MatchCarry {
	return { v: 1, seats: match.seats.map((s) => ({ fullControl: s.fullControl, policy: s.policy, autoYield: s.autoYield, phaseStop: s.phaseStop, triggerDecisions: [...s.triggerDecisions.values()] })) };
}

/**
 * `carry` onto `match`'s seats, before its first frame: `adopt` is the same engine taken back by the next
 * server, `snapshot` a new one opened on a turn-start snapshot, `spec` a new one from the first turn.
 * Anything that is not a carry (a record from before there was one) carries nothing.
 */
export function takeCarry(match: Seated, carry: unknown, how: 'adopt' | 'snapshot' | 'spec'): void {
	if (typeof carry !== 'object' || carry === null || (carry as MatchCarry).v !== 1 || !Array.isArray((carry as MatchCarry).seats)) return;
	for (const [seat, from] of (carry as MatchCarry).seats.entries()) {
		const to = match.seats[seat];
		if (to === undefined) continue;
		to.fullControl = from.fullControl;
		to.policy = from.policy;
		// Both name turns: they mean the same turns only in a game that goes on from one.
		if (how !== 'spec' || from.phaseStop?.skipTurn === null) to.phaseStop = from.phaseStop;
		if (how !== 'spec') to.autoYield = from.autoYield;
		// Forge holds them by ability: only the engine that was told them still has them.
		if (how === 'adopt') for (const t of from.triggerDecisions) to.triggerDecisions.set(t.key, t);
	}
}

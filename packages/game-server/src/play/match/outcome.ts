export type MatchStatus = 'starting' | 'running' | 'over' | 'failed' | 'stopped';

/** What {@link gameOutcome} reads off a match. */
export interface OutcomeFacts {
	endedAt: number | null;
	winner: string | null;
	winnerSeat: number | null;
	concededBy: number | null;
	/** The seat whose chess clock ran out; its concede is the server's ({@link Match.timedOut}). */
	timedOut?: number | null;
	spec: { seats: readonly { name: string }[] };
}

/**
 * Which seat won, from Forge's `losers` (player ids): with every seat's player id known, the one seat
 * no loser names, if exactly one stands. A two-seat game with only one seat's id known (an AI game: the
 * AI never opens a view) is won by that seat exactly when somebody lost and it was not that seat. Null
 * for anything else: no losers, more or fewer than one seat standing, or a seat it cannot tell.
 */
export function winnerSeatFromLosers(seats: readonly { seat: number; playerId: number | null }[], losers: readonly number[] | undefined): number | null {
	if (losers === undefined || losers.length === 0) return null;
	const known = seats.filter((s) => s.playerId !== null);
	if (known.length === seats.length) {
		const standing = seats.filter((s) => !losers.includes(s.playerId!));
		return standing.length === 1 ? standing[0]!.seat : null;
	}
	if (seats.length !== 2 || known.length !== 1) return null;
	const only = known[0]!;
	return losers.includes(only.playerId!) ? seats.find((s) => s !== only)!.seat : only.seat;
}

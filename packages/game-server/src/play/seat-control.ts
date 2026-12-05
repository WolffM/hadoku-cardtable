/*
 * One driving socket per seat, and it is the newest.
 *
 * Two windows that could both act on one seat would make a mess of the game, so only one may. And
 * an active player never watches their own game, so the window a player opens last is the one they
 * play in: its join takes the seat, and the window it took it from is told `elsewhere` and let go
 * of. That page offers Play here, which is the same join the other way round.
 *
 * The same tab coming back (a socket cut without a close reaching the server, then the tab's own
 * reconnect) takes the place of its own dead socket the same way, and is told nothing: that socket
 * has no page left to tell.
 *
 * This is the rule alone: who drives each seat of each match. Telling a socket its role, closing it
 * and refusing its input are the caller's, which owns the sockets.
 */

/** What a socket is to a match: it drives a seat, it lost its seat to a newer window, or it has no seat. */
export type SeatRole = 'player' | 'elsewhere' | 'watcher';

export interface SeatControl {
	/**
	 * `socketId` (of tab `tab`, or null when unnamed) drives `seat` of `matchId` from now: the socket
	 * it took the seat from, and whether that was the same tab. A caller qualifies `tab` with the
	 * participant, so two accounts' tabs never match.
	 */
	take(matchId: string, seat: number, socketId: string, tab: string | null): { replaced: string | null; sameTab: boolean };
	/** Whether `socketId` drives `seat` now. */
	holds(matchId: string, seat: number, socketId: string): boolean;
	/** The socket driving `seat` now, or null when none does. */
	driver(matchId: string, seat: number): string | null;
	/** `socketId` closed: true when it was driving `seat`, which now has no driver. */
	release(matchId: string, seat: number, socketId: string): boolean;
	/** The match is gone. */
	forget(matchId: string): void;
}

export function createSeatControl(): SeatControl {
	/** Each match's seats, each with its driving socket and that socket's tab. */
	const matches = new Map<string, Map<number, { socketId: string; tab: string | null }>>();
	const driving = (matchId: string, seat: number) => matches.get(matchId)?.get(seat);
	return {
		take(matchId, seat, socketId, tab) {
			const seats = matches.get(matchId) ?? new Map<number, { socketId: string; tab: string | null }>();
			matches.set(matchId, seats);
			const before = seats.get(seat);
			seats.set(seat, { socketId, tab });
			// A socket joining again takes nothing from anyone.
			if (before === undefined || before.socketId === socketId) return { replaced: null, sameTab: false };
			return { replaced: before.socketId, sameTab: tab !== null && before.tab === tab };
		},
		holds: (matchId, seat, socketId) => driving(matchId, seat)?.socketId === socketId,
		driver: (matchId, seat) => driving(matchId, seat)?.socketId ?? null,
		release(matchId, seat, socketId) {
			const seats = matches.get(matchId);
			if (seats?.get(seat)?.socketId !== socketId) return false;
			seats.delete(seat);
			if (seats.size === 0) matches.delete(matchId);
			return true;
		},
		forget(matchId) {
			matches.delete(matchId);
		},
	};
}

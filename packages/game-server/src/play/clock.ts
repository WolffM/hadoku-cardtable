/**
 * The chess clock: each seat's time left in one game (`GAME_CLOCK_MS`,
 * `@hadoku/shared`), spent only while the game is waiting on that seat.
 *
 * Pure arithmetic over the times it is handed — no timers and no wall clock of
 * its own — so `match.ts` decides WHEN a seat is being waited on (its
 * `waitingOnFor`, the fact the other seat's banner already reads) and this file
 * only adds up how long. Several seats can run at once: a mulligan is decided on
 * every side together.
 *
 * What it does not see is what it does not charge: a window the server
 * auto-passes never reaches the seat as a live bar, so it never starts the
 * seat's clock, and sideboarding happens between two matches, while no clock
 * exists. Every game of a series starts from the whole clock.
 */

/**
 * One seat's clock as a screen draws it: `ms` left as of the moment it was read, and whether it is running.
 * `paused`: the room's leader (or an operator) has stopped every clock ({@link ChessClock.pause}); absent otherwise.
 */
export interface ClockReading {
	ms: number;
	running: boolean;
	paused?: true;
}

export class ChessClock {
	/** Each seat's time left, by seat: as many seats as the clock was handed. */
	readonly #left: number[];
	/** When each running seat last started (or was last read), null while it is stopped. */
	readonly #since: (number | null)[];
	/** Every seat held still, whatever the game waits on ({@link pause}). */
	#paused = false;

	constructor(left: readonly number[]) {
		this.#left = left.map((ms) => Math.max(0, ms));
		this.#since = left.map(() => null);
	}

	/** Charge every running seat up to `now`. */
	#settle(now: number): void {
		for (const seat of this.#since.keys()) {
			const since = this.#since[seat];
			if (since === null) continue;
			this.#left[seat] = Math.max(0, this.#left[seat] - Math.max(0, now - since));
			this.#since[seat] = now;
		}
	}

	/**
	 * Which seats the game is waiting on from `now`. True when that changed which seats run. A seat with
	 * nothing left still runs while it is waited on: that is what {@link flagged} and {@link nextFlag}
	 * look for, and a seat stopped at zero would sit at 0:00 and never lose. A seat `running` leaves out is not waited on.
	 */
	set(running: readonly boolean[], now: number): boolean {
		this.#settle(now);
		let moved = false;
		for (const seat of this.#since.keys()) {
			const on = running[seat] === true && !this.#paused;
			if (on === (this.#since[seat] !== null)) continue;
			this.#since[seat] = on ? now : null;
			moved = true;
		}
		return moved;
	}

	/** Stop every seat: the game is over, or the server is letting go of it. */
	stop(now: number): void {
		this.set([], now);
	}

	/**
	 * `ms` more on `seat`'s clock from `now` (the room's leader, or an operator, making good time a
	 * crash or a ruling cost a player). A seat at zero that is still running gets the time too.
	 */
	add(seat: number, ms: number, now: number): void {
		this.#settle(now);
		if (seat >= 0 && seat < this.#left.length) this.#left[seat] += Math.max(0, Math.round(ms));
	}

	/**
	 * Hold every clock still from `now`, or let them run again. While paused {@link set} runs no seat;
	 * the caller's next {@link set} starts the seats the game waits on again once it is let go.
	 */
	pause(paused: boolean, now: number): void {
		this.#settle(now);
		this.#paused = paused;
		if (paused) this.#since.fill(null);
	}

	get paused(): boolean {
		return this.#paused;
	}

	/** Each seat's time left at `now`. */
	left(now: number): number[] {
		this.#settle(now);
		return [...this.#left];
	}

	reading(now: number): ClockReading[] {
		const paused = this.#paused ? { paused: true as const } : {};
		return this.left(now).map((ms, seat) => ({ ms, running: this.#since[seat] !== null, ...paused }));
	}

	/** The running seat whose time runs out first, and in how long from `now`; null while no seat runs. */
	nextFlag(now: number): { seat: number; inMs: number } | null {
		const left = this.left(now);
		let next: { seat: number; inMs: number } | null = null;
		for (const seat of left.keys()) {
			if (this.#since[seat] === null) continue;
			if (next === null || left[seat] < next.inMs) next = { seat, inMs: left[seat] };
		}
		return next;
	}

	/** A seat that ran out of time: running, with nothing left. */
	flagged(now: number): number | null {
		const seat = this.left(now).findIndex((ms, s) => this.#since[s] !== null && ms === 0);
		return seat < 0 ? null : seat;
	}
}

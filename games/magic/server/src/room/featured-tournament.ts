/*
 * The tournament the front page's wildcard opens on (`GET /api/tournaments/featured`): a finished
 * tournament's top three, for a day. Worked out from the stored records alone (`./tournaments.ts`),
 * every time it is asked, so nobody curates it, a restart forgets nothing, and a correction to the file
 * (`cli/tournaments.ts`) is what shows.
 *
 * The seat (the operator, 2026-11-08): *"once a tournament closes it should land on a front-page card.
 * if multiple tournaments close while one is still being displayed, do not allow a new one to supercede
 * the current displayed tournament unless it included more people … if a major with 8+ is currently
 * displaying. it should always be allowed to display the full 7 days until it relinquishes it's seat to
 * another smaller tournament"*:
 *
 *   - A tournament that qualifies takes an empty seat when it ends, and holds it for `FINISHED_TOURNAMENT_SHOWN_MS` from
 *     its end.
 *   - One that ends while the seat is held takes it only with more players than the holder; otherwise
 *     it waits.
 *   - When the holder's time is up, the newest one still waiting takes the seat for what is left of its
 *     own. A result is never shown more than `FINISHED_TOURNAMENT_SHOWN_MS` after it ended.
 *
 * The operator, 2026-11-22, shortened the seat from the 7 days above to 24 hours: *"closed tournament
 * shouldn't show on the rooms page for longer than 24h. Same for the tournament results card on the
 * front page. also lets never show a tournament results card if it only had bot users. at minimum 2
 * human users"* (that last part is `MIN_PEOPLE`, which already held).
 */

import type { Tournament } from '@hadoku/shared';

import { AI_SEAT } from '@hadoku/game-server/room/record';

import { FINISHED_TOURNAMENT_SHOWN_MS, isAiEntrant } from './pods.js';

/** The fewest players for a top three. */
const MIN_PLAYERS = 3;
/** The fewest people: a pod one person played against the AI is practice, not a tournament. */
const MIN_PEOPLE = 2;

const players = (t: Tournament): number => t.standings.length;

/**
 * How many people played: the entrants that are not the AI (`AI_SEAT`, or a tournament's own `ai:<seat>`).
 * Read from the standings rather than `users`, so a record from before userIds were kept counts too.
 */
function peopleIn(t: Tournament): number {
	return t.standings.filter((s) => s.id !== AI_SEAT && !isAiEntrant(s.id)).length;
}

/**
 * Played by at least two people. One person against the AI is practice, and is never shown as a
 * tournament (the operator, 2026-11-08: *"let's make sure we're never showing tournaments with only one
 * player in them"*): not on the Tournaments page, not on the front page.
 */
export function playedByPeople(t: Tournament): boolean {
	return peopleIn(t) >= MIN_PEOPLE;
}

/**
 * Played to its last round (not closed early by its owner), with a top three, by at least two people.
 * A testing room's pod is never recorded at all (`lobby.ts`'s `#archive`).
 */
export function qualifies(t: Tournament): boolean {
	return !t.closed && players(t) >= MIN_PLAYERS && playedByPeople(t);
}

const until = (t: Tournament): number => t.endedAt + FINISHED_TOURNAMENT_SHOWN_MS;

/** The tournament holding the seat at `now`, or `null` when nobody holds it. */
export function featuredTournament(list: readonly Tournament[], now: number): Tournament | null {
	let seat: Tournament | null = null;
	let waiting: Tournament[] = [];
	/** Every seat that is up by `at` hands on, to the newest waiter whose own time is not. */
	const expire = (at: number): void => {
		while (seat !== null && until(seat) <= at) {
			const end = until(seat);
			seat = waiting.findLast((w) => until(w) > end) ?? null;
			waiting = [];
		}
	};
	const ended = list.filter((t) => qualifies(t) && t.endedAt <= now).sort((a, b) => a.endedAt - b.endedAt);
	for (const t of ended) {
		expire(t.endedAt);
		if (seat === null || players(t) > players(seat)) seat = t;
		else waiting.push(t);
	}
	expire(now);
	return seat;
}

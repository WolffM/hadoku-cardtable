/**
 * Whether a finished match moves anyone's rating: the platform's rule, which a game that says
 * nothing gets. The operator, 2026-12-04: *"if bomberman plays 6 player game with 3 real people and
 * 3 bots, that should still get counted"*, and *"the game was allowed to decide"*.
 */
import type { MatchSeatReport } from '@wolffm/prefs-client/games';

/** The accounts the fleet's own automation plays under: never a player. */
export const TEST_IDENTITY = /^wp-/;

/**
 * Rated when at least two seats are signed-in people (`kind: 'user'`) who are not test identities,
 * and no seat is one. A bot or a guest neither counts toward the two nor unrates the match.
 */
export function ratedSeats(seats: readonly Pick<MatchSeatReport, 'kind' | 'displayName'>[], isTest: (name: string) => boolean = (name) => TEST_IDENTITY.test(name)): boolean {
	const users = seats.filter((s) => s.kind === 'user');
	if (users.some((s) => isTest(s.displayName ?? ''))) return false;
	return users.length >= 2;
}

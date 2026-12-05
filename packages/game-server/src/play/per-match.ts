/**
 * What a match socket keeps for each match, one entry per match: letting go of a match drops its
 * entry, and a new epoch empties it, without reading any other match's keys. Every map a match
 * keeps lives in its one entry, so a map added later cannot be left out of either.
 */
export interface MatchKeyedMaps<T> {
	/** `matchId`'s entry, made the first time it is asked for. */
	of(matchId: string): T;
	/** A new epoch: `matchId`'s entry starts afresh, and every other match's is untouched. */
	reset(matchId: string): void;
	/** The match is gone: its entry goes. */
	forget(matchId: string): void;
}

/** One entry per match, each made by `make`. */
export function matchKeyedMaps<T>(make: () => T): MatchKeyedMaps<T> {
	const byMatch = new Map<string, T>();
	return {
		of(matchId) {
			const held = byMatch.get(matchId);
			if (held !== undefined) return held;
			const made = make();
			byMatch.set(matchId, made);
			return made;
		},
		reset(matchId) {
			if (byMatch.has(matchId)) byMatch.set(matchId, make());
		},
		forget(matchId) {
			byMatch.delete(matchId);
		},
	};
}

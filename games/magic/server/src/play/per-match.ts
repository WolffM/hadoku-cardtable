/**
 * The maps play's socket keeps per match, keyed `${matchId}#…`, all made in one place, so letting go
 * of a match clears its entries from every one of them: a map added later cannot be left out.
 */
export function matchKeyedMaps(): { map<V>(): Map<string, V>; forget(matchId: string): void } {
	const all: Map<string, unknown>[] = [];
	return {
		map<V>() {
			const m = new Map<string, V>();
			all.push(m);
			return m;
		},
		forget(matchId) {
			const prefix = `${matchId}#`;
			for (const m of all) for (const key of m.keys()) if (key.startsWith(prefix)) m.delete(key);
		},
	};
}

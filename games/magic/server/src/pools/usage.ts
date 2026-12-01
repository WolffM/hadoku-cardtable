/**
 * How much each cube and set is drafted, for the cube and set listings (`GET /api/pools/cubes`,
 * `GET /api/pools/sets`) to sort by: the server's own draft record (`history/`'s `countBySource()`),
 * read on every listing. It is in memory, so a draft that just ended counts on the next listing.
 */

import type { PoolUsage } from '@hadoku/shared';

/** The slice of the draft record (`history/`'s `DraftRecordStore`) this module reads. */
export interface DraftCounts {
	/** `cube:<id>` | `set:<code>` → drafts completed from it. */
	countBySource(): ReadonlyMap<string, { drafts: number }>;
}

export interface PoolUsageSource {
	/** Every pool a draft was recorded from, by pool key. */
	usage(): ReadonlyMap<string, PoolUsage>;
}

const NO_USAGE: PoolUsage = { drafts: 0 };

export function createPoolUsage(drafts: DraftCounts): PoolUsageSource {
	return { usage: () => new Map(Array.from(drafts.countBySource(), ([key, counted]): [string, PoolUsage] => [key, { drafts: counted.drafts }])) };
}

/** Each listed pool with its usage, {@link NO_USAGE} for one nothing was counted for. */
export function joinUsage<T extends object>(items: readonly T[], keyOf: (item: T) => string, usage: ReadonlyMap<string, PoolUsage>): (T & { usage: PoolUsage })[] {
	return items.map((item) => ({ ...item, usage: usage.get(keyOf(item)) ?? NO_USAGE }));
}

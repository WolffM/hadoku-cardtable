/**
 * A pool's name wherever the server says one: the table routes' refusals, the gate's rules
 * name, a parked match's format. One namer, so a pod's pool, Free pick and an era read the
 * same everywhere; `style` is only how a drafted pool is addressed.
 */

import { FREE_PICK, ROOM_KIND_LABELS } from '@hadoku/shared';
import { draftIdOfPool } from '../room/format-id.js';

/**
 * How a drafted pool reads: `their` in a sentence about another seat ("their own pool from
 * <pod>"), `your` in a verdict shown only to its own drafter ("your pool from <pod>"), `short`
 * where only the kind of pool is wanted ("Draft").
 */
export type PoolLabelStyle = 'their' | 'your' | 'short';

/** The slice of the deck library a name is read from: an era's pool name by its id. */
export interface NamedFormats {
	format(id: string): { pool: { name: string } } | undefined;
}

export function poolLabel(pool: string, library: NamedFormats, style: PoolLabelStyle): string {
	const draftId = draftIdOfPool(pool);
	if (draftId !== null) return style === 'short' ? 'Draft' : `${style === 'their' ? 'their own' : 'your'} pool from ${draftId}`;
	if (pool === FREE_PICK) return ROOM_KIND_LABELS.free;
	return library.format(pool)?.pool.name ?? pool;
}

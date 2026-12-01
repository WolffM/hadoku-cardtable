/*
 * What a match was played as, said once. `MATCH_FORMAT` is the stats `format` match attr's vocabulary
 * beside the library's families (routes.ts' matchStart writes it, `ui/src/stats/` reads it);
 * `ROOM_KIND_LABELS` is what a person reads for each kind of room, and for Free play's pool.
 */

import { FREE_PICK } from './room-modes.ts';

/** A pod's pool, Free play's, and a pool that is neither nor a library era. */
export const MATCH_FORMAT = { draft: 'draft', free: FREE_PICK, unknown: 'unknown' } as const;

export const ROOM_KIND_LABELS = { constructed: 'Constructed', draft: 'Draft pod', free: 'Free play' } as const;

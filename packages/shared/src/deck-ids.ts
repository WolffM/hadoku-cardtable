/*
 * A drafted deck's id, `draft:<podId>`: the id its games are reported under in the match stats, its
 * key in the player's own document (`users/`), and what the Decks page and the stats rows read back.
 * The same string as a drafted POOL's prefix (`DRAFT_POOL_PREFIX`), but a deck, not a pool: built and
 * taken apart only here.
 */

import { z } from 'zod';
import { ROOM_ID_RE } from '@hadoku/platform-wire/room-feed';

import { TournamentFormatSchema } from './pod.ts';

const DRAFTED_DECK_PREFIX = 'draft:';

export const draftedDeckId = (podId: string): string => `${DRAFTED_DECK_PREFIX}${podId}`;

/**
 * The pod a drafted deck's id names, or null when the id is no drafted deck's. It VALIDATES: a pod id
 * is a room id, so anything `ROOM_ID_RE` refuses is no pod and never reaches a lookup as a key.
 */
export function podOfDeckId(id: string): string | null {
  if (!id.startsWith(DRAFTED_DECK_PREFIX)) return null;
  const podId = id.slice(DRAFTED_DECK_PREFIX.length);
  return ROOM_ID_RE.test(podId) ? podId : null;
}

/**
 * `GET /api/decks/drafts?ids=<podId,…>`: for each known pod, every drafted deck from it by its drafter's
 * name now ("Evan Nov 29 Bloomburrow", "… #2", or the name they gave it), the pod's own part of that
 * name for a row that cannot say whose deck it is ("Nov 29 Bloomburrow"), and what it drafted.
 */
export const DraftedDecksResponseSchema = z.strictObject({
  drafts: z.record(
    z.string().regex(ROOM_ID_RE),
    z.strictObject({ name: z.string(), format: TournamentFormatSchema.nullable(), decks: z.record(z.string(), z.string()) }),
  ),
});
export type DraftedDecksResponse = z.infer<typeof DraftedDecksResponseSchema>;

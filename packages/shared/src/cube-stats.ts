/**
 * A cube's card statistics, as `GET /api/cubes/:id/stats` answers them and the stats page's Cubes
 * tab draws them (the operator, 2026-12-30: *"draft statistics (how often drafted, how early
 * drafted, how diverse of deck color combinations did a card appear) and play statistics (played
 * rate, win rate when played, win rate by color)"*). Computed by the server from its own draft and
 * match card records (`games/magic/server/src/stats/cube-stats.ts`).
 *
 * Draft numbers never count a bot's picks. Play numbers count games against Forge's AI and its own
 * decks unless the read asks for none (`bots: false`), which leaves out every game a bot sat in.
 */

import { z } from 'zod';
import { DraftCardSchema } from './draft.ts';

/** A seat's games: won, lost, drawn. The game-stats store's own `OutcomeTotals` shape, so its table and bar draw it. */
export const OutcomeTotalsSchema = z.strictObject({
  games: z.number().int().nonnegative(),
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  draws: z.number().int().nonnegative(),
});

export const CubeCardStatsSchema = z.strictObject({
  name: z.string().min(1),
  /** The card as the cube lists it now; absent for a card the cube has dropped since it was played. */
  card: DraftCardSchema.optional(),
  /** Times a person drafted it, and in how many of the drafts counted. */
  drafted: z.number().int().nonnegative(),
  /** Its average pick within the pack (1 = first pick), over the picks counted; null when never drafted. */
  avgPick: z.number().nullable(),
  /** Times it was a pack's first pick. */
  firstPicks: z.number().int().nonnegative(),
  /** Decks that had it, in the main deck or the sideboard (a drafted deck's sideboard is the rest of its pool). */
  decks: z.number().int().nonnegative(),
  /** Of those, the decks that played it in the main deck. */
  maindecked: z.number().int().nonnegative(),
  /** The colour combinations of the decks that maindecked it (`WU`, `C` for colourless), most first, with how many. */
  combos: z.array(z.tuple([z.string(), z.number().int().positive()])),
  /** Games with it in the main deck. */
  inDeck: OutcomeTotalsSchema,
  /** Games it was played in (cast, or put onto the battlefield). */
  played: OutcomeTotalsSchema,
});
export type CubeCardStats = z.infer<typeof CubeCardStatsSchema>;

export const CubeStatsSchema = z.strictObject({
  cubeId: z.string().min(1),
  name: z.string(),
  bots: z.boolean(),
  /** People's drafts counted: one per person per completed draft. */
  drafts: z.number().int().nonnegative(),
  /** Games counted. */
  games: z.number().int().nonnegative(),
  /** Every deck's games, by its colour combination. */
  colours: z.array(OutcomeTotalsSchema.extend({ value: z.string() })),
  cards: z.array(CubeCardStatsSchema),
});
export type CubeStats = z.infer<typeof CubeStatsSchema>;

/** One cube in the Cubes tab's list: every cube a person has drafted. */
export const CubeStatsEntrySchema = z.strictObject({
  cubeId: z.string().min(1),
  name: z.string(),
  artId: z.string().nullable(),
  /** People's drafts of it, and games played from it. */
  drafts: z.number().int().nonnegative(),
  games: z.number().int().nonnegative(),
  /** The caller imported it. */
  mine: z.boolean(),
});
export type CubeStatsEntry = z.infer<typeof CubeStatsEntrySchema>;

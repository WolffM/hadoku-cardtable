/*
 * A Cube Cobra cube's analysis, as the server hands it to the analysis page (`#/analysis/<id>`).
 *
 * Everything here comes from Cube Cobra and nothing is computed here: the server
 * (`games/magic/server/src/pools/cubecobra-analysis.ts`) keeps a named set of fields from five of
 * Cube Cobra's own answers, and the page (`games/magic/ui/src/cube-analysis/`) does the arithmetic.
 * No field is an image: a card's art is its `scryfallId`, drawn through `/api/art/<id>` like every
 * other card's.
 */
import { z } from 'zod';

/** Where a card files in a cube's colour breakdown: a colour, gold (`M`, hybrid included), colourless (`C`), or a land (`L`). */
export const ANALYSIS_BUCKETS = ['W', 'U', 'B', 'R', 'G', 'M', 'C', 'L'] as const;
export type AnalysisBucket = (typeof ANALYSIS_BUCKETS)[number];

/** A card's one type for the breakdowns, the first of these its type line holds. */
export const ANALYSIS_TYPES = ['Land', 'Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Other'] as const;
export type AnalysisType = (typeof ANALYSIS_TYPES)[number];

/** The first of {@link ANALYSIS_TYPES} the front face's type line holds: an Artifact Creature is a Creature, an Artifact Land a Land. */
export function analysisType(typeLine: string): AnalysisType {
  const front = typeLine.split('//')[0] ?? '';
  return ANALYSIS_TYPES.find((t) => t !== 'Other' && new RegExp(`\\b${t}\\b`).test(front)) ?? 'Other';
}

/** Where a card files: where its cube's owner filed it when they did, else a land, colourless, gold or its one colour. */
export function analysisBucket(colors: readonly string[], typeLine: string, filed: AnalysisBucket | null = null): AnalysisBucket {
  if (filed !== null) return filed;
  if (/\bLand\b/.test(typeLine)) return 'L';
  const own = ANALYSIS_BUCKETS.slice(0, 5).filter((c) => colors.includes(c));
  if (own.length === 0) return 'C';
  if (own.length > 1) return 'M';
  return own[0]!;
}

/** How this cube's own drafts on Cube Cobra treated a card. */
export const CubeDraftRecordSchema = z.strictObject({
  picks: z.number().int().nonnegative(),
  passes: z.number().int().nonnegative(),
  /** The card's Elo within this cube's drafts. */
  elo: z.number(),
  mainboards: z.number().int().nonnegative(),
  sideboards: z.number().int().nonnegative(),
});
export type CubeDraftRecord = z.infer<typeof CubeDraftRecordSchema>;

export const AnalysisCardSchema = z.strictObject({
  name: z.string().min(1),
  oracleId: z.string().min(1),
  scryfallId: z.string().nullable(),
  cmc: z.number().nonnegative(),
  colors: z.array(z.enum(['W', 'U', 'B', 'R', 'G'])),
  /** Its colour identity: the colours in its cost and its text, which is how Cube Cobra files a card that makes another colour's mana as gold. */
  identity: z.array(z.enum(['W', 'U', 'B', 'R', 'G'])),
  bucket: z.enum(ANALYSIS_BUCKETS),
  type: z.enum(ANALYSIS_TYPES),
  typeLine: z.string(),
  rarity: z.string(),
  /** Scryfall's keywords (Flying, Kicker, …). */
  keywords: z.array(z.string()),
  /** Scryfall's oracle tags (removal, ramp, …), which Cube Cobra carries. */
  oracleTags: z.array(z.string()),
  /** The cube owner's own tags on the card. */
  tags: z.array(z.string()),
  /** The colours of mana it makes. */
  produces: z.array(z.string()),
  /** Cube Cobra's Elo for the card across every cube's drafts. */
  elo: z.number().nullable(),
  /** How many cubes on Cube Cobra hold the card. */
  cubeCount: z.number().nullable(),
  /** The share of Cube Cobra's cubes that hold it, as a percentage. */
  popularity: z.number().nullable(),
  priceUsd: z.number().nullable(),
  /** This cube's drafts' record of the card; null when it has none (a new card, or no drafts). */
  draft: CubeDraftRecordSchema.nullable(),
  /** Its place in Cube Cobra's recommended cuts, 0 the first to cut; null when the recommender left it out. */
  cutRank: z.number().int().nonnegative().nullable(),
});
export type AnalysisCard = z.infer<typeof AnalysisCardSchema>;

export const AnalysisArchetypeSchema = z.strictObject({
  label: z.string(),
  /** Its share of the cube's archetype topics, 0 to 1. */
  share: z.number(),
  /** The cards that carry it most, by name. */
  cards: z.array(z.string()),
});
export type AnalysisArchetype = z.infer<typeof AnalysisArchetypeSchema>;

export const AnalysisComboSchema = z.strictObject({
  id: z.string(),
  /** Every card the combo uses, by name. */
  cards: z.array(z.string()),
  /** What it makes: "Infinite mana", "Win the game", … */
  results: z.array(z.string()),
  description: z.string(),
});
export type AnalysisCombo = z.infer<typeof AnalysisComboSchema>;

/** The parts of an analysis that come from their own Cube Cobra answer, and so can each be missing. */
export const ANALYSIS_PARTS = ['drafts', 'cuts', 'archetypes', 'combos'] as const;
export type AnalysisPart = (typeof ANALYSIS_PARTS)[number];

export const CubeAnalysisSchema = z.strictObject({
  /** The id the page was asked for: the cube's short id when it has one. */
  id: z.string(),
  name: z.string(),
  /** How many decks Cube Cobra has from this cube's drafts. */
  decks: z.number().int().nonnegative(),
  fetchedAt: z.number(),
  /** The mainboard, one entry per copy. */
  cards: z.array(AnalysisCardSchema),
  archetypes: z.array(AnalysisArchetypeSchema),
  combos: z.array(AnalysisComboSchema),
  /** The parts Cube Cobra did not answer this time; the page says so rather than show them empty. */
  missing: z.array(z.enum(ANALYSIS_PARTS)),
});
export type CubeAnalysis = z.infer<typeof CubeAnalysisSchema>;

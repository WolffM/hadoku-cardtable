/*
 * What `/api/tables/*` answers (`games/magic/server/src/http/routes.ts`) and a refused start names per seat:
 * the server types its answers with these, and the browser (`games/magic/ui/src/screens/tables.ts`) parses them.
 */

import { z } from 'zod';

import { FormatFamilySchema } from './room-modes.ts';
import { SeriesPhaseSchema } from './room-tables.ts';
import { RulesetDeckSchema } from './ruleset.ts';

const strings = z.array(z.string());

/** One frozen era, or Free pick's row (`source: 'free'`), as `GET /api/tables/formats` lists it. */
export const TableFormatRowSchema = z.object({
  id: z.string(), name: z.string(), effective: z.string(), sets: strings, banned: strings, cardCount: z.number(), source: z.string(),
  /** Which tab this era belongs to. The server sends it; this is never parsed from `name`. */
  family: FormatFamilySchema,
});
export type TableFormatRow = z.infer<typeof TableFormatRowSchema>;

export const DeckLineRowSchema = z.object({
  count: z.number(), name: z.string(),
  /** The set the deck's `.dck` pins: the printing it plays, and so the art it is drawn with. */
  set: z.string().optional(),
});
export type DeckLineRow = z.infer<typeof DeckLineRowSchema>;

/** One library deck, as `GET /api/tables/decks` lists it. */
export const TableDeckRowSchema = z.object({
  id: z.string(), collection: z.string(),
  /**
   * The id of the era its collection was catalogued for. Not `format` + `date`:
   * `date` is the event's and `effective` is when Forge's ruleset began, so the
   * two differ whenever an event came weeks after a release (Legacy 2025: FIN
   * from 2025-06-13, the event 2025-06-30).
   */
  era: z.string(), name: z.string(),
  /**
   * `name`'s two halves as the library records them (`Archetype` and `Pilot`
   * in the deck's own file): what the deck is, and who played it. Absent for
   * nothing — every library deck has both.
   */
  archetype: z.string(), pilot: z.string(),
  format: z.string(), date: z.string(), provenance: z.string(), citation: z.string(),
  main: z.array(DeckLineRowSchema), sideboard: z.array(DeckLineRowSchema),
});
export type TableDeckRow = z.infer<typeof TableDeckRowSchema>;

/**
 * `@hadoku/deck`'s `DeckIssue['kind']`, then `gate.ts`'s `ShapeIssueKind`. Listed, as this package does not
 * depend on `@hadoku/deck`; `gate.test.ts` does not compile if the two differ.
 */
export const DECK_ISSUE_KINDS = [
  'under-minimum-size', 'over-maximum-size', 'sideboard-out-of-range', 'not-in-pool', 'over-the-copy-limit',
  'banned', 'restricted', 'not-a-basic-land', 'more-copies-than-drafted', 'over-points',
  'no-commander', 'illegal-commander', 'banned-as-commander', 'illegal-partners', 'too-many-commanders', 'no-signature-spell', 'outside-identity',
  'illegal-companion', 'breaks-companion',
  'no-metadata', 'unchecked-section', 'ambiguous-character',
] as const;

/** A `DeckIssue` without the parsed card object: what the browser needs. */
export const DeckIssueRowSchema = z.object({
  kind: z.enum(DECK_ISSUE_KINDS), message: z.string(), cardName: z.string().nullable(), count: z.number().nullable(), limit: z.number().nullable(),
});
export type DeckIssueRow = z.infer<typeof DeckIssueRowSchema>;

/** The gate's verdict on one seat's deck, without the `.dck` text that goes to Forge. */
export const VerdictRowSchema = z.object({
  deckName: z.string(),
  /** The rule's display name: `Standard (EMN)`, `your pool from amber-lantern-k7q4`. */
  rulesName: z.string(),
  legal: z.boolean(),
  /** Every fault, in `@hadoku/deck`'s reporting order. Empty means legal. */
  issues: z.array(DeckIssueRowSchema),
  /**
   * Something true about the choice that is not a fault in the deck: a
   * library deck checked against a format other than the one it was built
   * for (`libraryPoolMismatch`). Shown, never refused on.
   */
  note: z.string().nullable(),
});
export type VerdictRow = z.infer<typeof VerdictRowSchema>;

export const DeckRefSchema = z.union([z.object({ library: z.string() }), z.object({ dck: z.string() })]);
export type DeckRef = z.infer<typeof DeckRefSchema>;

/** `deck`, on any arm: a room ruleset's deck part, laid over that arm's own rules. */
export const DeckRulesSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('standard'), format: z.string(), deck: RulesetDeckSchema.optional() }),
  z.object({ kind: z.literal('draft'), draftId: z.string(), deck: RulesetDeckSchema.optional() }),
  z.object({ kind: z.literal('free'), deck: RulesetDeckSchema.optional() }),
]);
export type DeckRules = z.infer<typeof DeckRulesSchema>;

export const SeatChoiceSchema = z.object({ deck: DeckRefSchema, rules: DeckRulesSchema });
export type SeatChoice = z.infer<typeof SeatChoiceSchema>;

/**
 * Your own deck at a room's table, as only you are told it: its name, the
 * pool's words for it, whether it is legal and how many faults it has, and
 * the choice that restores your picker.
 */
export const SeatDeckRowSchema = z.object({ name: z.string(), rulesName: z.string(), legal: z.boolean(), issueCount: z.number(), choice: SeatChoiceSchema });
export type SeatDeckRow = z.infer<typeof SeatDeckRowSchema>;

/**
 * One player at a room's table, as the CALLER is told it.
 *
 * Another player's row is their name and whether they are ready, and nothing
 * of their deck (the operator, 2026-10-21: "don't reveal the deck that someone
 * has picked … just showing whether or not they are ready is good enough").
 * Ready already means a legal deck: the server refuses it without one.
 * `deck` is on your own row only — `null` while your seat has none yet
 * (2026-10-12: sitting is its own act). `avatarId` is absent for a player with no character.
 */
export const TablePlayerRowSchema = z.object({
  seat: z.number(), name: z.string(), avatarId: z.string().optional(), you: z.boolean(), ready: z.boolean(), deck: SeatDeckRowSchema.nullable().optional(),
});
export type TablePlayerRow = z.infer<typeof TablePlayerRowSchema>;

/**
 * What the CALLER is at this table, which the room record cannot say.
 *
 * `leader` is the server's answer to "is the leader me" — `RoomView.leader` is a
 * hashed participant id and no browser can derive its own, so this is the only
 * thing that can tell a screen whether it owns the table's settings. `deck` is
 * the deck you hold in this room, seated here or not (a tournament's entrant
 * holds theirs before any table seats them); `null` for none.
 */
export const TableYouRowSchema = z.object({
  player: z.boolean(),
  leader: z.boolean(),
  deck: SeatDeckRowSchema.nullable().optional(),
  /** The AI's deck the caller picked for this table (`PUT …/ai-deck`), by name; null for Random. */
  aiDeck: z.string().nullable().optional(),
});
export type TableYouRow = z.infer<typeof TableYouRowSchema>;

/** A room's table, as every `/api/tables/rooms/:id…` call answers it. */
export const TableViewRowSchema = z.object({
  /**
   * `locked`: a match is live, or both players are ready — nobody stands up (the operator's ruling, 2026-10-12).
   * `phase`: the table's series phase. `format`: the pool both decks are checked in; `draftId`: the pod behind
   * a drafted pool, null for a frozen era. The server always sends all four; they are optional because the
   * browser's own tests answer tables written before they were declared here.
   */
  room: z.object({
    id: z.string(), name: z.string(), gameType: z.string(), matchId: z.string().nullable(), seats: z.number(),
    locked: z.boolean().optional(), phase: SeriesPhaseSchema.optional(), format: z.string().optional(), draftId: z.string().nullable().optional(),
  }),
  you: TableYouRowSchema,
  players: z.array(TablePlayerRowSchema),
});
export type TableViewRow = z.infer<typeof TableViewRowSchema>;

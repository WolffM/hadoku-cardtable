/**
 * A ruleset: custom deck, game and draft rules, carried by a cube (`CubeSummary.ruleset`) and copied
 * into a room (`RoomSettings.ruleset`) when the cube is chosen (`docs/planning/rulesets-plan.md`).
 *
 * Every deck and game field is optional, and absent means "the format's own rule", so one shape
 * serves a draft room (limited: 40 cards, no copy limit) and a constructed one (60, 4 copies)
 * without a type switch. `null` where a field allows it is an explicit "no limit", which overrides a
 * format that has one.
 *
 * The draft part stores a cube's own formats (Cube Cobra's `formats[]`, mapped by
 * {@link mapCubeCobraFormats}); `@hadoku/draft`'s `format.ts` picks one for a deal. Not carried, on purpose: seeded slots
 * (packs are plain counts) and how a bot burns (the server's policy, not data).
 */
import { z } from 'zod';

/** The most card names a banned or restricted list, or a points table, holds. */
export const RULESET_NAMES_MAX = 2000;
/** The most draft formats one ruleset stores. */
export const DRAFT_FORMATS_MAX = 16;

const cardName = z.string().trim().min(1).max(200);
const count = (min: number, max: number) => z.int().min(min).max(max);

export const RulesetDeckSchema = z.strictObject({
  minMain: count(1, 250).optional(),
  maxMain: count(1, 250).nullable().optional(),
  maxSideboard: count(0, 250).nullable().optional(),
  /** 1 is singleton; `null` is no copy limit. */
  maxCopies: count(1, 250).nullable().optional(),
  banned: z.array(cardName).max(RULESET_NAMES_MAX).optional(),
  restricted: z.array(cardName).max(RULESET_NAMES_MAX).optional(),
  /** Each listed card's points; a deck's total is counted across maindeck and sideboard. */
  points: z
    .record(cardName, count(1, 100))
    .refine((points) => Object.keys(points).length <= RULESET_NAMES_MAX, { error: `points may list at most ${RULESET_NAMES_MAX} cards` })
    .optional(),
  maxPoints: count(0, 1000).nullable().optional(),
  /**
   * The deck has a command zone (Forge's `[Commander]` section) and the game is played as that
   * variant: `commander` is Commander's (a commander or a legal pair, every card within their colours),
   * `oathbreaker` an Oathbreaker and its signature spell. Absent: no command zone.
   */
  command: z.enum(['commander', 'oathbreaker']).optional(),
  /**
   * With a {@link command} zone: a deck without one sits too, checked by the room's own pool as in a
   * room with no command zone, and plays the match with its command zone empty. Absent: every deck
   * brings a command zone. {@link seatDeckRule} is where it is read.
   */
  plainDecks: z.literal(true).optional(),
  /** Cards the deck may play but not lead (Duel Commander's "banned as commander"). */
  bannedAsCommander: z.array(cardName).max(RULESET_NAMES_MAX).optional(),
  /**
   * With a `commander` {@link command} zone: every deck's commander is this card, given by the table and
   * never drafted or built in. The deck is checked as if its command zone held it alone (its colours, the
   * format's size counting it), whatever its own command zone says, and the match deals it to every seat.
   * Unlike `game.sharedCommander`, the rest of the format's deck rules hold. {@link givenCommander} reads it.
   */
  commander: cardName.regex(/^[^\r\n]+$/, { error: 'one card name, on one line' }).optional(),
});
export type RulesetDeck = z.infer<typeof RulesetDeckSchema>;

/** Starting hand size and the mulligan rule come later. */
export const RulesetGameSchema = z.strictObject({
  startingLife: count(1, 999).optional(),
  /**
   * One card every seat starts with in its command zone, as its commander: the table's, beside each
   * deck and never in one, whatever its type or colours. Commander's rules for the card and nothing
   * else of the format: it costs {2} more for each time it was cast from there, and its owner may put
   * it back when it goes to a graveyard, exile, a hand or a library. The deck's size, colours and
   * life stay the room's own (20 where `startingLife` says nothing). Never with `deck.command`, whose
   * command zone is the deck's.
   */
  sharedCommander: cardName.regex(/^[^\r\n]+$/, { error: 'one card name, on one line' }).optional(),
});
export type RulesetGame = z.infer<typeof RulesetGameSchema>;

/** One step of a pack's pass: take `n`, burn `n` (to nobody's pool), the server burns `n` at random, or pass. */
export const DraftStepSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['pick', 'burn', 'burn-random']), n: count(1, 30) }),
  z.strictObject({ kind: z.literal('pass') }),
]);
export type DraftStep = z.infer<typeof DraftStepSchema>;

/** One pack: its size, and its steps; `null` steps is pick 1, pass, until the pack is empty. */
export const DraftPackSchema = z.strictObject({
  size: count(1, 30),
  steps: z.array(DraftStepSchema).max(60).nullable(),
});
export type DraftPack = z.infer<typeof DraftPackSchema>;

export const DraftFormatSchema = z.strictObject({
  title: z.string().trim().min(1).max(80),
  /** The seat counts this format is for, inclusive. */
  seats: z.tuple([count(1, 16), count(1, 16)]).refine(([min, max]) => min <= max, { error: 'seats must be [min, max] with min ≤ max' }),
  packs: z.array(DraftPackSchema).min(1).max(24),
});
export type DraftFormat = z.infer<typeof DraftFormatSchema>;

export const RulesetDraftSchema = z
  .strictObject({
    /** Empty: the room's ordinary draft, its plan's rounds of 15. */
    formats: z.array(DraftFormatSchema).max(DRAFT_FORMATS_MAX),
    /** An index into `formats` that overrides the seat-count rule; `null` lets the seats at the deal choose. */
    choice: z.int().min(0).nullable(),
  })
  .refine((draft) => draft.choice === null || draft.choice < draft.formats.length, { error: 'draft.choice must name one of draft.formats' });
export type RulesetDraft = z.infer<typeof RulesetDraftSchema>;

export const RulesetSchema = z
  .strictObject({
    deck: RulesetDeckSchema,
    game: RulesetGameSchema,
    draft: RulesetDraftSchema,
  })
  .refine((ruleset) => ruleset.deck.command === undefined || ruleset.game.sharedCommander === undefined, {
    path: ['game', 'sharedCommander'],
    error: 'a deck with a command zone of its own cannot be given the table\'s commander too',
  })
  .refine((ruleset) => ruleset.deck.commander === undefined || ruleset.deck.command === 'commander', {
    path: ['deck', 'commander'],
    error: 'the table gives every deck its commander only in a Commander command zone',
  })
  .refine((ruleset) => ruleset.deck.commander === undefined || ruleset.deck.plainDecks === undefined, {
    path: ['deck', 'plainDecks'],
    error: 'with the table giving every deck its commander, no deck sits without one',
  })
  .refine((ruleset) => ruleset.deck.plainDecks === undefined || ruleset.deck.command !== undefined, {
    path: ['deck', 'plainDecks'],
    error: 'decks without a command zone are only seated beside a command zone format',
  });
export type Ruleset = z.infer<typeof RulesetSchema>;

/**
 * What checks one deck at a room's table, by whether it brings a command zone: the ruleset's deck part
 * (`'ruleset'`), the room's pool alone (`'pool'`), or nothing, because the room seats no such deck
 * (`null`). A command zone format checks the decks that have one, and seats a deck without one only
 * with `plainDecks`, by the pool's rules; any other room checks every deck by its deck part, and seats
 * none with a command zone. The one answer the server's gate and the room's deck list both read.
 */
export function seatDeckRule(ruleset: Ruleset | null | undefined, commanded: boolean): 'ruleset' | 'pool' | null {
  // The table gives every deck its commander, so every deck is a command zone deck, whatever its own zone holds.
  if (givenCommander(ruleset?.deck) !== undefined) return 'ruleset';
  const command = ruleset?.deck.command !== undefined;
  if (commanded) return command ? 'ruleset' : null;
  if (!command) return 'ruleset';
  return ruleset?.deck.plainDecks === true ? 'pool' : null;
}

/** The card the table gives every deck as its commander (`deck.commander`), under a Commander command zone; else none. */
export function givenCommander(deck: RulesetDeck | null | undefined): string | undefined {
  return deck?.command === 'commander' ? deck.commander : undefined;
}

/** Which decks a room's tables seat (`seatDeckRule`): those with a command zone, and those without. */
export interface SeatedDecks {
  readonly command: boolean;
  readonly plain: boolean;
  /** The table gives every deck its commander (`givenCommander`): a player's own deck sits whatever its command zone holds. */
  readonly given?: true;
}

export function seatedDecks(ruleset: Ruleset | null | undefined): SeatedDecks {
  // No library deck is built for a Commander table, so the given commander's decks are the players' own, as a command zone's are.
  if (givenCommander(ruleset?.deck) !== undefined) return { command: true, plain: false, given: true };
  return { command: seatDeckRule(ruleset, true) !== null, plain: seatDeckRule(ruleset, false) !== null };
}

/** No custom rule anywhere: every part is the format's own. */
export const DEFAULT_RULESET: Readonly<Ruleset> = Object.freeze({ deck: {}, game: {}, draft: { formats: [], choice: null } });

/** `PUT /api/pools/cubes/:id/ruleset`: the cube's whole ruleset; `null` clears it. */
export const SetCubeRulesetBodySchema = z.strictObject({ ruleset: RulesetSchema.nullable() });

/** The most of a cube's primer an import answers with. */
export const CUBE_PRIMER_MAX_CHARS = 20_000;
/**
 * A Cube Cobra cube's primer as an import or a refresh answers it beside the cube, and never stores:
 * its text, and the rules it states in a form `pools/primer.ts` reads, as suggestions the importer
 * confirms.
 */
export const CubePrimerSchema = z.strictObject({
  text: z.string().max(CUBE_PRIMER_MAX_CHARS),
  startingLife: RulesetGameSchema.shape.startingLife,
  minMain: RulesetDeckSchema.shape.minMain,
});
export type CubePrimer = z.infer<typeof CubePrimerSchema>;

/** A Cube Cobra format the schema cannot hold, by its title (or its index when it has none) and why. */
export interface SkippedFormat {
  readonly title: string;
  readonly reason: string;
}

const CUBE_COBRA_STEP: Readonly<Record<string, DraftStep['kind']>> = { pick: 'pick', trash: 'burn', trashrandom: 'burn-random', pass: 'pass' };
/** "4-8 Player Draft", "2–4 players": a title that states its own seat range. */
const TITLE_SEATS_RE = /(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*players?/i;

const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function cubeCobraStep(raw: unknown): DraftStep | string {
  const step = record(raw);
  const kind = typeof step?.action === 'string' ? CUBE_COBRA_STEP[step.action] : undefined;
  if (kind === undefined) return `step ${JSON.stringify(step?.action ?? raw)} is not pick, trash, trashrandom or pass`;
  if (kind === 'pass') return { kind };
  return { kind, n: step!.amount as number };
}

function cubeCobraPack(raw: unknown): DraftPack | string {
  const pack = record(raw);
  if (pack === null || !Array.isArray(pack.slots)) return 'a pack has no slots';
  if (pack.slots.some((slot) => typeof record(slot)?.filter !== 'string' || (record(slot)!.filter as string).trim() !== '')) {
    return 'a pack seeds a slot with a filter';
  }
  if (pack.steps === null || pack.steps === undefined) return { size: pack.slots.length, steps: null };
  if (!Array.isArray(pack.steps)) return 'a pack’s steps are not a list';
  const steps: DraftStep[] = [];
  for (const raw of pack.steps) {
    const step = cubeCobraStep(raw);
    if (typeof step === 'string') return step;
    steps.push(step);
  }
  return { size: pack.slots.length, steps };
}

/**
 * Cube Cobra's `cubeJSON` `formats[]` as our draft formats, pure. `trash` is a burn, `trashrandom`
 * a random burn, `pass` a pass; a pack's size is its slot count. A format whose steps or slots this
 * schema cannot hold (a seeded slot, an unknown step, a count out of range) is skipped with its
 * reason, never guessed. A format's seat range is the one its title states ("4-8 Player Draft"),
 * else exactly its `defaultSeats`.
 */
export function mapCubeCobraFormats(raw: unknown): { formats: DraftFormat[]; skipped: SkippedFormat[] } {
  const formats: DraftFormat[] = [];
  const skipped: SkippedFormat[] = [];
  if (!Array.isArray(raw)) return { formats, skipped };
  raw.forEach((entry, i) => {
    const format = record(entry);
    const title = typeof format?.title === 'string' && format.title.trim() !== '' ? format.title.trim() : `Format ${i + 1}`;
    const skip = (reason: string): void => void skipped.push({ title, reason });
    if (format === null) return skip('not an object');
    if (formats.length >= DRAFT_FORMATS_MAX) return skip(`more than ${DRAFT_FORMATS_MAX} formats`);
    if (!Array.isArray(format.packs)) return skip('no packs');
    const packs: DraftPack[] = [];
    for (const raw of format.packs) {
      const pack = cubeCobraPack(raw);
      if (typeof pack === 'string') return skip(pack);
      packs.push(pack);
    }
    const range = TITLE_SEATS_RE.exec(title);
    const seats = range !== null ? [Number(range[1]), Number(range[2])] : [format.defaultSeats, format.defaultSeats];
    const parsed = DraftFormatSchema.safeParse({ title: title.slice(0, 80), seats, packs });
    if (!parsed.success) return skip(parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '));
    formats.push(parsed.data);
  });
  return { formats, skipped };
}

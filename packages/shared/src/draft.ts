/*
 * The draft wire envelope, as Zod schemas.
 *
 * This is the contract the engine produces and the UI consumes. It supersedes
 * two placeholders that shipped with deletion conditions written on them:
 * `games/magic/ui/src/draft/types.ts` (which mirrored `@wolffm/rooms-protocol`'s seat
 * vocabulary because the registry could not be authenticated at the time) and
 * `games/magic/ui/src/draft/validate.ts` (a hand-written structural checker standing in
 * for exactly this file).
 *
 * ## Hidden information is a type, not a filter
 *
 * `ViewerView` is a discriminated union whose `spectator` arm is structurally
 * incapable of holding cards, and `DraftSeatView` carries `pickedCount` — a
 * number — rather than the picks. The one place a seat's cards travel is
 * `viewer.pack` / `viewer.pool`: the recipient's own seat, or — the `watcher`
 * arm — the one seat a person holding no seat chose to watch. Leaking a card
 * anywhere else means *adding a field*, not forgetting a filter.
 * `games/magic/ui/src/draft/hiddenInfo.ts` asserts the same property at runtime over
 * whole serialised payloads, because JSON does not typecheck.
 *
 * ## `epoch` is not decoration — see `SeqCursor`
 *
 * Every payload carries `{ epoch, seq }`, which is `@wolffm/rooms-protocol`'s
 * `SeqCursor` by another name, so `classifySeq` can be run over it directly.
 * The original envelope carried `seq` alone. That was a real bug: a sequence
 * number cannot distinguish "I missed events" from "the server restarted and
 * began counting again", and those need opposite responses — catch up versus
 * discard local state and refetch. Without an epoch, a client holding seq 500
 * meeting a restarted server counting from 1 reads every live event as a
 * duplicate and sits there discarding them forever.
 *
 * That second case is precisely our own P6 requirement ("a 45-minute draft
 * survives a server restart"), so the envelope as first committed could not
 * have met the thing it was written for.
 *
 * No images, ever (D13). `DraftCard` has no image field and must never grow one.
 */

import { PoolColorSchema } from '@hadoku/forge-wire';
import { z } from 'zod';
import { formatPath, semanticIssues, type ValidationFailure } from './semantics.ts';

/** Opaque id for one draft. */
export const DraftIdSchema = z.string().min(1);

/**
 * `fk:` / `dev:` / `eph:` — `@wolffm/rooms-protocol`'s tiered identity.
 *
 * Validated by prefix rather than re-implemented: the tier list belongs to that
 * package, and a copy here would drift the first time they add one.
 */
export const ParticipantIdSchema = z
  .string()
  .regex(/^(fk|dev|eph):.+/, 'ParticipantId must carry a fk:/dev:/eph: tier prefix');

/** Index into `seats`. Load-bearing order: the pack passes left, right, left. */
export const SeatIdSchema = z.number().int().nonnegative();

/** Mirrors `rooms-protocol`'s `SeatOccupant`. Bot ids are positional. */
export const SeatOccupantSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), participantId: ParticipantIdSchema }),
  z.object({ kind: z.literal('bot'), botId: z.string().min(1) }),
]);

/** The five colours, WUBRG. Colourless and generic are not colours. */
export const ManaColorSchema = PoolColorSchema.exclude(['C']);

/** Each colour's name, as a mana symbol's title and a sound role write it. */
export const COLOR_NAMES: Readonly<Record<ManaColor, string>> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

export const RaritySchema = z.enum(['common', 'uncommon', 'rare', 'mythic', 'special']);

/** The printed fields every face of a card has — {@link DraftCardSchema} documents them. */
const CardFaceFields = {
  /**
   * Scryfall's own card id, carried ONLY so the browser can derive an image
   * URL for itself — see `games/magic/ui/src/draft/cardImage.ts`.
   *
   * The id, not a URL and not Scryfall's `image_uris` blob. Carrying the id
   * keeps the payload a *reference*: we never copy their image metadata, and
   * our server never learns an image URL, let alone fetches one. D13's rule is
   * "a link, not a host" (`docs/LICENSING.md` §Concrete rules 3), and an id is
   * the smallest thing that can be a link.
   *
   * Optional because the engine does not need it — a draft is playable from
   * text alone, and a card that failed to resolve has no id to carry.
   */
  scryfallId: z.string().uuid().optional(),
  name: z.string().min(1),
  manaCost: z.array(z.string()),
  manaValue: z.number().nonnegative(),
  colors: z.array(ManaColorSchema),
  typeLine: z.string(),
  oracleText: z.string(),
  power: z.string().optional(),
  toughness: z.string().optional(),
  loyalty: z.string().optional(),
  setCode: z.string(),
  collectorNumber: z.string(),
  rarity: RaritySchema,
};

/**
 * One of a card's OTHER faces — a transformed card's back (Etali, Primal Sickness under Etali,
 * Primal Conqueror), a modal double-faced card's, a split card's halves, an adventure — printed the
 * way the card itself is, its own `scryfallId` drawing its own art (`<id>#back` for a two-image
 * card). The inspector's mouse wheel turns an enlarged card to these.
 */
export const CardFaceSchema = z.object({
  ...CardFaceFields,
  /** The card's id, or its back image's (`<id>#back`, `@hadoku/carddata/art`'s `BACK_FACE`) for a two-image card's back face. */
  scryfallId: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(#back)?$/i)
    .optional(),
});

/**
 * A card as the draft table needs it: enough to pick with, nothing more.
 *
 * `manaCost` is a list of symbol *tokens* (`['2','W','W']`, `['X','R']`,
 * `['W/U']`) rather than a rendered string, because we draw our own pips and a
 * renderer needs the pieces. Deliberately not a WotC symbol font.
 */
export const DraftCardSchema = z.object({
  /** Stable within one draft. Distinguishes two copies of the same card. */
  cardId: z.string().min(1),
  ...CardFaceFields,
  /**
   * Scryfall's oracle id: the same for every printing of a card, and how an outside card service
   * (CubeCobra's draftbot) names one. The card's, not a face's, so a face carries none. Optional:
   * a draft stored before it existed, and a card the catalog has no text for, carry none.
   */
  oracleId: z.string().uuid().optional(),
  /** Every face but the one this card shows, in printed order. Absent for a card with one face. */
  faces: z.array(CardFaceSchema).optional(),
  /**
   * A realistic booster's own foil, carried off Forge's `PaperCard.isFoil()`
   * (`games/magic/server/src/play/bridge/PoolService.java`) — `getBoosterPack` can add one of any
   * rarity in place of a common slot card, same as a paper pack. Absent means not foil; a cube
   * or set-cube card never sets it.
   */
  foil: z.boolean().optional(),
});

/**
 * What everyone at the table may know about one seat.
 *
 * `pickedCount` is a count on purpose. Adding `picked: DraftCard[]` here is the
 * exact leak the hidden-information control exists to make impossible.
 *
 * `faceUp` is the one place a seat's cards are public, and only because the
 * card says so: a card drafted face up (`@hadoku/draft`'s `actions.ts`) lies
 * in front of its seat for the whole table to see.
 */
export const DraftSeatViewSchema = z.object({
  id: SeatIdSchema,
  occupant: SeatOccupantSchema.nullable(),
  /** Presentational only. Never an identity. */
  displayName: z.string(),
  /**
   * The watchparty character drawn for the seat: a member's own, or an AI seat's
   * persona. Watchparty's own bound (`sprite: z.string().min(1).max(32)`). Absent
   * for a seat with no character (a draft outside a room, a snapshot from before).
   */
  avatarId: z.string().min(1).max(32).optional(),
  pickedCount: z.number().int().nonnegative(),
  /**
   * How many packs wait behind the one this seat is picking from. Public, like
   * the count beside it: everyone at a table sees the pile, never what is in it.
   * At most `seats.length − 1` — a round deals one pack per seat.
   */
  queueDepth: z.number().int().nonnegative(),
  /**
   * How many cards this seat has burned (a format's burn step): a count, public like `pickedCount`, and
   * never the cards, which travel only on the seat's own and its watcher's `viewer.burned`. Absent for none.
   */
  burnedCount: z.number().int().nonnegative().optional(),
  /** The cards this seat drafted face up and still holds face up, in pick order. Absent for none. */
  faceUp: z.array(DraftCardSchema).optional(),
  /**
   * Whose seat the table is holding while it stands empty: the drafter who dropped, until they return, someone
   * else takes it, or the hold runs out (the server tells the pod each of those). Absent otherwise.
   */
  heldFor: ParticipantIdSchema.optional(),
});

/**
 * The recipient's own slice. The spectator arm carries no cards at all.
 *
 * The watcher arm is a spectator looking over one drafter's shoulder — the
 * operator, 2026-10-20, chose that over a cardless table: the seat they watch,
 * its pack and its picks, read-only. It is a third arm rather than a seat arm
 * because everything that acts on a seat (a pick, the deck builder, a finished
 * pool) reads `kind === 'seat'` and must not act for a watcher.
 */
/**
 * The draft rope on the viewed seat's current pick (wave 83 D3): how long the
 * pick was given, and how much of it was left when the server sent this. A
 * duration, not a time of day, so a browser's clock never decides anything:
 * the client counts down from when the envelope arrived. Absent when the room
 * has no pick timer, or the seat has nothing to pick.
 */
/**
 * One public line of what a card did to the draft: who, a verb, and the cards
 * it made public (a card revealed as it was drafted, a card drafted face up).
 * `detail` finishes the sentence where the cards alone do not.
 */
export const DraftLogEntrySchema = z.object({
  /** 1-based, in order, so a client can tell a new line from one it has. */
  n: z.number().int().positive(),
  seatId: SeatIdSchema,
  verb: z.string().min(1),
  cards: z.array(DraftCardSchema).optional(),
  detail: z.string().optional(),
});

/** A face-up card of the seat's own that it can use now: with its pick (`pick`), or at any time (`now`). */
export const DraftUseSchema = z.object({
  /** The face-up card's `cardId`. */
  with: z.string().min(1),
  name: z.string().min(1),
  when: z.enum(['pick', 'now']),
  /** With `pick`: the use takes a second card from the pack (`PickAction.extra`). */
  extra: z.boolean().optional(),
  /**
   * With `now`: what it may be pointed at; the chosen `key` goes back as the use's `target`.
   * Targets sharing a `group` are chosen in two steps, the group and then the target.
   */
  targets: z.array(z.object({ key: z.string().min(1), label: z.string().min(1), group: z.string().min(1).optional() })).optional(),
  /** With `pick`: what the picked card must be for the use to go with it (`meetsNeed`). Absent for any card. */
  needs: z.enum(['creature']).optional(),
});

/** A question a card asks one seat. Answered with an option's `key` or a card's `cardId`. */
export const DraftAskViewSchema = z.object({
  id: z.number().int().positive(),
  /** The card asking. */
  source: z.string().min(1),
  title: z.string().min(1),
  options: z.array(z.object({ key: z.string().min(1), label: z.string().min(1) })).optional(),
  cards: z.array(DraftCardSchema).optional(),
});

/** Cards a card showed this seat alone. */
export const DraftSeenSchema = z.object({
  n: z.number().int().positive(),
  source: z.string().min(1),
  detail: z.string().optional(),
  cards: z.array(DraftCardSchema),
});

/**
 * The step the pack in front of the viewed seat is at (a format's steps, `RulesetDraft`): keep `n` cards
 * or burn `n`, one act each, `done` of them made. `n` is what the pack can still give: a step asking for
 * more than the pack holds takes what is left. Absent on a round with no steps (pick 1, pass), and when
 * the seat holds no pack.
 */
export const DraftStepViewSchema = z.object({
  kind: z.enum(['pick', 'burn']),
  n: z.number().int().positive(),
  done: z.number().int().nonnegative(),
});

const PickTimerViewSchema = z.object({
  totalMs: z.number().int().positive(),
  msLeft: z.number().int().nonnegative(),
});

export const ViewerViewSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('seat'),
    seatId: SeatIdSchema,
    pack: z.array(DraftCardSchema),
    pool: z.array(DraftCardSchema),
    timer: PickTimerViewSchema.optional(),
    /** The seat's own face-up cards it can use now (`@hadoku/draft`'s `actions/`). Absent for none. */
    uses: z.array(DraftUseSchema).optional(),
    /** The questions open in front of this seat; it picks nothing until they are answered. Absent for none. */
    asks: z.array(DraftAskViewSchema).optional(),
    /** What cards have shown this seat alone, oldest first. Absent for none. */
    seen: z.array(DraftSeenSchema).optional(),
    /**
     * The pack in front of the seat is one it may not look at (Archdemon of
     * Paliano): `pack` is empty and this is how many cards it holds.
     */
    packHidden: z.number().int().positive().optional(),
    step: DraftStepViewSchema.optional(),
    /** The cards this seat burned, in order: in no pool. Absent for none. */
    burned: z.array(DraftCardSchema).optional(),
  }),
  z.object({
    kind: z.literal('watcher'),
    seatId: SeatIdSchema,
    pack: z.array(DraftCardSchema),
    pool: z.array(DraftCardSchema),
    timer: PickTimerViewSchema.optional(),
    step: DraftStepViewSchema.optional(),
    /** The watched seat's burned cards, in order. Absent for none. */
    burned: z.array(DraftCardSchema).optional(),
  }),
  z.object({ kind: z.literal('spectator') }),
]);

/** Pack-pass direction for the current round. */
export const PassDirectionSchema = z.enum(['left', 'right']);

/**
 * One per-recipient draft payload.
 *
 * `epoch` + `seq` together are a `SeqCursor`: see the module header, and
 * `classifySeq` in `@wolffm/rooms-protocol`.
 */
export const DraftViewSchema = z.object({
  draftId: DraftIdSchema,
  /**
   * The draft INCARNATION. Changes when the draft is rebuilt and not otherwise,
   * so a restarted server counting `seq` from 1 again is distinguishable from a
   * gap. Any value works as long as it has that property.
   */
  epoch: z.string().min(1),
  /** Monotonic within an epoch, 1-based — a payload is never seq 0. */
  seq: z.number().int().positive(),
  /** 1-based. */
  packNumber: z.number().int().positive(),
  /**
   * 1-based, within the current pack round: the viewed seat's keeps this round + 1. Seats pick at their
   * own pace, so this is the viewed seat's own; a spectator's is the slowest seat's.
   */
  pickNumber: z.number().int().positive(),
  packCount: z.number().int().positive(),
  /** Cards in a fresh pack of the current round: a format may size each round's packs differently. */
  packSize: z.number().int().positive(),
  /**
   * The cards each seat keeps this round, the "of" of `pickNumber`: fewer than `packSize` when the
   * round's steps burn some. Absent, `packSize`.
   */
  picksPerRound: z.number().int().positive().optional(),
  passDirection: PassDirectionSchema,
  /** Pod size, or null for unbounded. Mirrors `SeatTable.capacity`. */
  capacity: z.number().int().positive().nullable(),
  /** Index === SeatId, same invariant as `rooms-protocol`'s `SeatTable`. */
  seats: z.array(DraftSeatViewSchema),
  /**
   * Seats holding a pack to pick from — "whose turn it is", generalised.
   * Each seat picks at its own pace, so this is normally several seats.
   */
  waitingOn: z.array(SeatIdSchema),
  /** What cards have done to the draft in public, oldest first; the latest lines only. Absent for none. */
  log: z.array(DraftLogEntrySchema).optional(),
  /**
   * Whether the draft is over. A seat's pool size does not say: a card may add picks, take cards away
   * or ask a seat something after its last pick, and a format's burns keep cards out of every pool.
   * Optional only so a payload from an older server still parses.
   */
  complete: z.boolean().optional(),
  viewer: ViewerViewSchema,
});

export type DraftId = z.infer<typeof DraftIdSchema>;
export type ParticipantId = z.infer<typeof ParticipantIdSchema>;
export type SeatId = z.infer<typeof SeatIdSchema>;
export type SeatOccupant = z.infer<typeof SeatOccupantSchema>;
export type ManaColor = z.infer<typeof ManaColorSchema>;
export type Rarity = z.infer<typeof RaritySchema>;
export type DraftCard = z.infer<typeof DraftCardSchema>;
export type CardFace = z.infer<typeof CardFaceSchema>;
export type DraftSeatView = z.infer<typeof DraftSeatViewSchema>;
export type ViewerView = z.infer<typeof ViewerViewSchema>;
export type PassDirection = z.infer<typeof PassDirectionSchema>;
export type DraftView = z.infer<typeof DraftViewSchema>;
export type DraftLogEntry = z.infer<typeof DraftLogEntrySchema>;
export type DraftUse = z.infer<typeof DraftUseSchema>;
export type PickNeed = NonNullable<DraftUse['needs']>;
export type DraftAskView = z.infer<typeof DraftAskViewSchema>;
export type DraftSeen = z.infer<typeof DraftSeenSchema>;
export type DraftStepView = z.infer<typeof DraftStepViewSchema>;

/** Whether a card is what a use needs its pick to be. The server and the seat's own screen ask the same question. */
export function meetsNeed(card: Pick<DraftCard, 'typeLine'>, need: PickNeed | undefined): boolean {
  if (need === undefined) return true;
  // A creature by its front face: the types before the dash.
  return /\bCreature\b/.test(card.typeLine.split(' // ')[0]?.split('—')[0] ?? '');
}

/** The seat arm of a viewer, or null for a spectator or a watcher. */
export function viewerSeat(view: DraftView): Extract<ViewerView, { kind: 'seat' }> | null {
  return view.viewer.kind === 'seat' ? view.viewer : null;
}

/** Label for a seat: the human's name, or the bot's positional id. */
export function seatLabel(seat: DraftSeatView): string {
  if (seat.occupant === null) return `Seat ${seat.id} — empty`;
  return seat.displayName;
}

/** Whether this seat holds a pack to pick from. */
export function isWaiting(view: DraftView, id: SeatId): boolean {
  return view.waitingOn.includes(id);
}

/**
 * Parse an unknown payload, throwing with the offending path.
 *
 * Replaces `games/magic/ui/src/draft/validate.ts`'s `expectDraftView`, which existed
 * only because this schema did not.
 */
export function parseDraftView(raw: unknown, label = 'payload'): DraftView {
  const result = safeParseDraftView(raw);
  if (result.ok) return result.value;
  const detail = result.errors.map((e) => `  ${e.path}: ${e.message}`).join('\n');
  throw new Error(`${label} is not a valid DraftView:\n${detail}`);
}

/**
 * Non-throwing parse, reporting every failure at once.
 *
 * Runs BOTH checks: the structural schema, and `semanticIssues` over the raw
 * input. The second is not optional — Zod strips unknown keys, so a card that
 * grew an `image_uris` parses clean and the D13 violation is silently discarded
 * rather than reported. See `semantics.ts`.
 */
export function safeParseDraftView(
  raw: unknown,
): { ok: true; value: DraftView } | { ok: false; errors: ValidationFailure[] } {
  const structural = DraftViewSchema.safeParse(raw);
  const semantic = semanticIssues(raw);

  const errors: ValidationFailure[] = [];
  if (!structural.success) {
    for (const issue of structural.error.issues) {
      errors.push({ path: formatPath(issue.path as Array<string | number>), message: issue.message });
    }
  }
  errors.push(...semantic);

  if (errors.length > 0) return { ok: false, errors };
  // Safe: no errors means the structural parse succeeded.
  return { ok: true, value: (structural as { data: DraftView }).data };
}

/*
 * ── The deck HTTP contract ────────────────────────────────────────────────
 *
 * `GET /api/drafts/:podId/mine` and `PUT /api/drafts/:podId/deck` — the ONE
 * place a drafter's pool and built deck cross the wire outside the draft
 * socket itself. Stated here, matched by the server route
 * (`games/magic/server/src/http/drafts.ts`), so the UI and the server never drift on
 * the shape.
 *
 *   GET  …/mine   → 200 { pool, deck }            404 — caller drafted no seat
 *   PUT  …/deck   { dck }  → 200 { deck }          400 { issues } — not from your pool
 *
 * A save stores any build of the caller's own pool plus basics, finished or
 * not; deck size is the table's check, at ready and at start, never the save's.
 *
 * `issues` is a flat `string[]` — refusal MESSAGES, not `WireIssue` objects.
 * The editor has nothing to do with a card-shaped issue object beyond
 * displaying its sentence, and `WireIssue` is `games/magic/server/src/http/gate.ts`'s
 * own type, not this package's to mirror.
 */

/** `GET /api/drafts/:podId/mine`. */
export const DraftMineSchema = z.object({
  pool: z.array(DraftCardSchema),
  /** The caller's last saved build, `.dck` text — or null before the first save. */
  deck: z.string().nullable(),
});
export type DraftMine = z.infer<typeof DraftMineSchema>;

/** The longest `.dck` text any route accepts: a save, a table's deck, a match's deck. */
export const MAX_DCK_BYTES = 64 * 1024;

/**
 * `PUT /api/drafts/:podId/deck` body: `{ dck }` and nothing else. The UI checks
 * a save with this before sending it, and the route answers its first refusal.
 */
const DCK_TEXT = `body.dck is .dck text (at most ${MAX_DCK_BYTES} bytes)`;
export const SaveDraftDeckBodySchema = z.strictObject(
  {
    dck: z
      .string({ error: DCK_TEXT })
      .max(MAX_DCK_BYTES, { error: DCK_TEXT })
      .refine((dck) => dck.trim() !== '', { error: DCK_TEXT }),
  },
  { error: 'body is { dck }' },
);
export type SaveDraftDeckBody = z.infer<typeof SaveDraftDeckBodySchema>;

/** `PUT /api/drafts/:podId/deck`, 200: the `.dck` that was saved, byte for byte. */
export const SaveDraftDeckResponseSchema = z.object({ deck: z.string() });
export type SaveDraftDeckResponse = z.infer<typeof SaveDraftDeckResponseSchema>;

/** `PUT /api/drafts/:podId/deck`, 400: a card outside the pool, or a malformed `.dck`. */
export const SaveDraftDeckRefusalSchema = z.object({ issues: z.array(z.string()) });
export type SaveDraftDeckRefusal = z.infer<typeof SaveDraftDeckRefusalSchema>;

/*
 * ── The Decks page ────────────────────────────────────────────────────────
 *
 * Every finished draft is a deck of the drafter's own: the pool it was made
 * from, and the build saved against it. The pod's builder and the Decks page
 * save the same build (`PUT …/drafts/:podId/deck`), so the deck is the pod's,
 * forever — these routes only list it, name it and hide it.
 *
 *   GET    /api/decks              → 200 { decks }
 *   PATCH  /api/decks/:podId       { name } → 200 { deck }   409 — tournament still on
 *   DELETE /api/decks/:podId       → 204                      409 — tournament still on
 */

export const MyDeckSchema = z.object({
  /** The pod it was drafted in, which is also its room's id. */
  id: z.string().min(1),
  name: z.string().min(1),
  cube: z.string(),
  /** When the pod was dealt, epoch ms. */
  createdAt: z.number(),
  pool: z.array(DraftCardSchema),
  deck: z.string().nullable(),
  /** The pod's tournament is over (or its room is gone): it may be renamed and deleted. */
  concluded: z.boolean(),
  /** The cover of the cube it was drafted from, for a tile none of whose cards has art. Absent when the cube has none. */
  coverArtId: z.string().min(1).optional(),
  /** The caller made it theirs: renamed it, starred it, or played it after its tournament ended (`decks.ts`). */
  touched: z.boolean(),
  /** Its tournament still runs: not theirs yet, so no rename, delete or art rule. */
  inTournament: z.boolean(),
  /** When its tournament ended, epoch ms; null while it runs, or when no record kept the time. */
  concludedAt: z.number().nullable(),
});
export type MyDeck = z.infer<typeof MyDeckSchema>;

export const MyDecksSchema = z.object({ decks: z.array(MyDeckSchema) });
export type MyDecks = z.infer<typeof MyDecksSchema>;

export const DECK_NAME_MAX = 60;
export const RenameDeckBodySchema = z.strictObject({ name: z.string().trim().min(1).max(DECK_NAME_MAX) });
export type RenameDeckBody = z.infer<typeof RenameDeckBodySchema>;

export type { ValidationFailure } from './semantics.ts';

/*
 * Room modes — what kind of game a room plays, and for a Constructed room,
 * which of its four modes and that mode's options.
 *
 * `docs/planning/constructed-modes-plan.md` ("Room model"): a room's
 * `gameType` is `constructed-1v1` or `draft` (the UI labels them Constructed /
 * Draft; the wire ids stay so no stored room migrates for a label). A
 * Constructed room's `mode` is `null` until the leader chooses one, and each
 * mode carries its own options:
 *
 *   classic   {}                          format tabs + era, as rooms always were
 *   gauntlet  { family?, era? }           both left out = a random era
 *   random    { pool }                    `full` draws from every family
 *   freeplay  {}                          the whole library and your own decks (`FREE_PICK`)
 *
 * The server (`games/magic/server/src/room/lobby.ts`) stores the pair and the UI
 * (`games/magic/ui/src/rooms/api.ts`) reads it; both bind to THIS file, so the shape
 * is stated once.
 */

import { z } from 'zod';
import type { FormatFamily } from '@hadoku/carddata/formats';

import { isRegisteredGameType, registerGameType } from './game-type-spec.ts';
import { POD_MAX_SEATS } from './pod.ts';

/** A Constructed room's game type: the wire id every reader compares with. */
export const CONSTRUCTED_GAME_TYPE = 'constructed-1v1' as const;
/** Magic's own two game types — still a closed list for `isMagicGameType` and the HTTP create/patch gate, which stay Magic-only. */
export const GAME_TYPES = [CONSTRUCTED_GAME_TYPE, 'draft'] as const;
/**
 * Any game type a `GameTypeSpec` has registered (`game-type-spec.ts`) —
 * open, not a closed union. Magic's own two are registered immediately
 * below, in THIS file rather than a Magic one: `game-type-spec.ts`'s
 * registry is a plain module-level `Map`, populated only by whatever
 * imports actually ran, so registering here — the one file every reader of
 * `GameTypeSchema` necessarily imports — means the registration has always
 * run before anything can call `.safeParse` on it. Registering from
 * `magic-room.ts` instead left the registry empty for a caller that
 * imports some other file in this package directly, bypassing the
 * `index.ts` barrel that happens to import everything (`platform-split.test.ts`
 * caught this as a round-trip failure).
 */
export const GameTypeSchema = z.string().refine(isRegisteredGameType, { error: 'not a registered game type' });
export type GameType = string;

/**
 * Magic's two `GameTypeSpec`s — the facts true of each on their own, with
 * no running server behind them. `seats` is the ROOM's own capacity (one
 * meaning across every registered type); `table.seats` is the smaller
 * group it actually plays a game WITH, when that differs from the room
 * (both of Magic's own types play a Forge match of two, however many sit
 * in the room). `canStart` mirrors `games/magic/server/src/room/lobby.ts`'s own
 * `MIN_OPEN_SEATS` (2, `@hadoku/game-server/room/lobby`): the fewest seats either one is ever started with.
 * Magic's deeper rules (deck legality, a draft's own completion, locked
 * decks, bot play, …) are `GameHooks` in that same file, built in
 * `http/routes.ts` and wired in for every Magic room through `Lobby.useGameHooks`.
 */
registerGameType({
  id: CONSTRUCTED_GAME_TYPE,
  seats: { min: 2, max: 2 },
  table: { seats: 2 },
  ready: true,
  series: { length: 1 },
  canStart: (seated) => (seated >= 2 ? { ok: true } : { ok: false, reason: 'not-enough-players' }),
});
registerGameType({
  id: 'draft',
  // The pod's own room-wide capacity: it opens at `POD_SEATS` and grows one
  // seat at a time to `POD_MAX_SEATS` (`games/magic/server/src/room/lobby.ts`'s
  // `grownSeats`) — Magic's own two types keep that growth unconditionally,
  // never capped by this `max`.
  seats: { min: 2, max: POD_MAX_SEATS },
  // Every ROUND still pairs two at a table, whatever the pod's own size.
  table: { seats: 2 },
  ready: true,
  series: { length: 3 },
  canStart: (seated) => (seated >= 2 ? { ok: true } : { ok: false, reason: 'not-enough-players' }),
});
/**
 * Kept as the literal `'constructed-1v1'`, not widened to `GameType`: it is
 * a valid default for `room-requests.ts`'s own closed `z.enum(GAME_TYPES)`
 * field (the HTTP create/patch gate, still Magic-only), and a literal is a
 * `GameType` everywhere one is wanted, so nothing else narrows.
 */
export const DEFAULT_GAME_TYPE = CONSTRUCTED_GAME_TYPE;

/** A Constructed room's four modes. */
export const CONSTRUCTED_MODES = ['classic', 'gauntlet', 'random', 'freeplay'] as const;
export const ConstructedModeSchema = z.enum(CONSTRUCTED_MODES);
export type ConstructedMode = z.infer<typeof ConstructedModeSchema>;

/** Each mode's name, as every screen and the room's link preview write it. */
export const CONSTRUCTED_MODE_LABELS: Readonly<Record<ConstructedMode, string>> = {
  classic: 'Classic',
  gauntlet: 'Gauntlet',
  random: 'All Random',
  freeplay: 'Free play',
};

/** The modes whose players each choose their own deck from the room's pool: Classic's era, Free play's whole library. */
export function picksOwnDeck(mode: ConstructedMode | null): mode is 'classic' | 'freeplay' {
  return mode === 'classic' || mode === 'freeplay';
}

/**
 * The format families a Gauntlet or an All Random draw may be limited to —
 * `@hadoku/carddata/formats`' `FormatFamily`, restated as values for zod. The
 * `satisfies` pair below refuses to compile if the two ever differ.
 */
export const FORMAT_FAMILIES = ['standard', 'modern', 'legacy', 'vintage'] as const;
export const FormatFamilySchema = z.enum(FORMAT_FAMILIES);
type SameFamilies = [FormatFamily] extends [(typeof FORMAT_FAMILIES)[number]]
  ? [(typeof FORMAT_FAMILIES)[number]] extends [FormatFamily]
    ? true
    : never
  : never;
const familiesAgree: SameFamilies = true;
void familiesAgree;

/** Each family's own name, as a tab, a room's chip and its link preview say it. */
export const FORMAT_FAMILY_LABELS: Readonly<Record<FormatFamily, string>> = {
  standard: 'Standard',
  modern: 'Modern',
  legacy: 'Legacy',
  vintage: 'Vintage',
};

/** A Standard era's id is its bare date; every other family's is `<family>-<date>` (`formatIdOf`). */
const ERA_ID = new RegExp(`^(?:(${FORMAT_FAMILIES.filter((f) => f !== 'standard').join('|')})-)?(\\d{4})-\\d{2}-\\d{2}$`);

/** An era's id as the family and year it names, or null for anything else (Free pick, a pod, a label). */
export function eraOf(id: string): { family: FormatFamily; year: number } | null {
  const m = ERA_ID.exec(id);
  return m === null ? null : { family: (m[1] as FormatFamily | undefined) ?? 'standard', year: Number(m[2]) };
}

/** An era's id as its family's name and its year ("legacy-2011-07-15" → "Legacy 2011"); anything else unchanged. */
export function eraLabel(id: string): string {
  const era = eraOf(id);
  return era === null ? id : `${FORMAT_FAMILY_LABELS[era.family]} ${String(era.year)}`;
}

/**
 * The pool that is no pool: any library deck against any other, whatever era
 * each was built for. Neither a date nor `draft:`-prefixed, so it can never be
 * mistaken for an era or a pod. Its `/formats` row has `source: 'free'`.
 * A room is on it exactly when its mode is Free play (`freeplay`): the server
 * moves the pool with the mode (`room/lobby.ts`'s `setMode`).
 */
export const FREE_PICK = 'free';

/**
 * The newest era whose `family` is `'standard'`, or null when the catalog has
 * none. Compared by `id` as a string, which is safe: a Standard era's id IS its
 * bare `YYYY-MM-DD` date, so lexicographic order is chronological. Never just
 * the last era, because Modern and Legacy eras share the list.
 */
export function newestStandardEra(formats: readonly { readonly id: string; readonly family?: string }[]): string | null {
  let newest: string | null = null;
  for (const f of formats) {
    if (f.id !== FREE_PICK && f.family === 'standard' && (newest === null || f.id > newest)) newest = f.id;
  }
  return newest;
}

/** All Random's pools: one family, or `full` for any of them. */
export const RANDOM_POOLS = ['full', ...FORMAT_FAMILIES] as const;
export const RandomPoolSchema = z.enum(RANDOM_POOLS);
export type RandomPool = z.infer<typeof RandomPoolSchema>;

/** Classic has no options of its own: its format is the room's `format`. */
export const ClassicOptionsSchema = z.object({}).strict();
export type ClassicOptions = z.infer<typeof ClassicOptionsSchema>;

/** Free play has none either: its pool is always `FREE_PICK`, and each player searches it for themselves. */
export const FreeplayOptionsSchema = z.object({}).strict();
export type FreeplayOptions = z.infer<typeof FreeplayOptionsSchema>;

/**
 * A Gauntlet's options: a format family and a year, each left out for the server to draw. A family
 * has at most one era a year, so the two name one era; a year alone is drawn among the families that
 * have an era that year (the operator, 2026-11-10: "if format is random but year is 2015, then it
 * will randomly pick standard/modern/legacy from that year"; Vintage joined the draw on 2026-11-30).
 *
 * Until 2026-11-10 the year was an era's id (`era: 'modern-2012-07-13'`); a stored room still holding
 * one reads as its family and year.
 */
export const GauntletOptionsSchema = z.preprocess(
  fromEraId,
  z
    .object({
      family: FormatFamilySchema.optional(),
      year: z.number().int().min(1990).max(2100).optional(),
    })
    .strict(),
);

/** `{ era }` as the family and year it names; anything else as it is. */
function fromEraId(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || !('era' in raw)) return raw;
  const { era, ...rest } = raw as Record<string, unknown>;
  const named = typeof era === 'string' ? eraOf(era) : null;
  return named === null ? raw : { ...rest, ...named };
}
export type GauntletOptions = z.infer<typeof GauntletOptionsSchema>;

/**
 * `lock` (off by default): every series of an All Random table plays the decks its first deal gave
 * it. Off, each new series deals fresh (the operator, 2026-10-22: "i would not expect it to lock the
 * deck by default … that should be a toggle"); the games of one series always keep their deal.
 */
export const RandomOptionsSchema = z.object({ pool: RandomPoolSchema, lock: z.boolean().optional() }).strict();
export type RandomOptions = z.infer<typeof RandomOptionsSchema>;

/** Each mode's options, by mode. */
export interface ModeOptionsByMode {
  classic: ClassicOptions;
  gauntlet: GauntletOptions;
  random: RandomOptions;
  freeplay: FreeplayOptions;
}
export type ModeOptions = ModeOptionsByMode[ConstructedMode];

/**
 * A mode together with its own options — what `POST /api/rooms` and
 * `PATCH /api/rooms/:id` accept, so options that belong to another mode are
 * refused rather than stored.
 */
export const RoomModeSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('classic'), modeOptions: ClassicOptionsSchema.default({}) }),
  z.object({ mode: z.literal('gauntlet'), modeOptions: GauntletOptionsSchema.default({}) }),
  z.object({ mode: z.literal('random'), modeOptions: RandomOptionsSchema }),
  z.object({ mode: z.literal('freeplay'), modeOptions: FreeplayOptionsSchema.default({}) }),
]);
export type RoomMode = z.infer<typeof RoomModeSchema>;

/** A room's stored pair: no mode chosen yet, or a mode with its options. */
export type RoomModeState = { mode: null; modeOptions: null } | RoomMode;

/**
 * A room's mode as it reads now, from a record written while Free play was Classic's "Free pick"
 * switch (until 2026-11-30): Classic on `FREE_PICK` is Free play. Every other pair is itself.
 */
export function currentMode<M extends RoomModeState>(mode: M, format: string): M | { mode: 'freeplay'; modeOptions: FreeplayOptions } {
  return mode.mode === 'classic' && format === FREE_PICK ? { mode: 'freeplay', modeOptions: {} } : mode;
}

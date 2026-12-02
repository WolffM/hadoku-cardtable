/**
 * What `/api/rooms` accepts: one strict schema per route, with the limits the
 * room screen's form enforces before it sends. Every refusal's text lives on
 * the schema that raises it, because the screen shows `error` as it arrives;
 * the server answers the first one (`http/request.ts`'s `parseBody`).
 *
 * A body field nobody named is refused, never dropped: `{ clientMode }` on a
 * PATCH is a client that meant something this route does not do.
 */

import { z } from 'zod';
import { AVATAR_ID_MAX } from '@hadoku/platform-wire/look';
import { choice, custom, defineRoomSettings, toggle, type SettingsOf } from '@hadoku/platform-wire/room-settings';
import { ROOM_FLOOR_TIERS } from '@hadoku/platform-wire/tiers';
import { isRegisteredGameType } from '@hadoku/platform-wire/game-type-spec';

import { CONSTRUCTED_GAME_TYPE, CONSTRUCTED_MODES, DEFAULT_GAME_TYPE, GAME_TYPES, GameTypeSchema, RoomModeSchema, type RoomMode } from './room-modes.ts';
import { RulesetSchema, type Ruleset } from './ruleset.ts';

export { AVATAR_ID_MAX };
export const ROOM_NAME_MAX = 60;
export const ROOM_PASSWORD_MAX = 200;
/** Watchparty's room id is opaque to us; this only bounds what is hashed. */
export const WATCHPARTY_ROOM_MAX = 200;

/**
 * Which client the room's players sit in front of: our own React table
 * (`builtin`), or Forge's full client streamed from a per-seat container
 * (`streamed`). Chosen at create and never again: the mode decides what the
 * server provisions for a room, so PATCH refuses the field outright.
 */
export const CLIENT_MODES = ['builtin', 'streamed'] as const;
export const ClientModeSchema = z.enum(CLIENT_MODES);
export type ClientMode = z.infer<typeof ClientModeSchema>;
export const DEFAULT_CLIENT_MODE: ClientMode = 'builtin';

/**
 * A room's match settings and the same-shaped per-room toggles that ride with
 * them, declared once as {@link ROOM_SETTINGS}: a PATCH, the room file and the
 * panel each read a field's OWN kind, default and lock from there.
 *
 * `handSmoothing` (on by default): the opening hand is the closer of two to the
 * deck's land ratio, and each mulligan's redraw is weighted toward it —
 * `MatchSpec.handSmoothing`, and Forge's `HandSmoothing` in our fork.
 *
 * `tournament` (off by default, `docs/planning/tournament-mode-plan.md`):
 * a Constructed room plays a Swiss pod of its own mode, the same seats/rounds
 * machinery a `draft` room's pod uses (`room/lobby.ts`'s `PodRecord`). The
 * leader's to flip, and only while the pod is still in its `lobby` phase —
 * once seats lock it is frozen along with everything else about the field.
 *
 * `tournamentDecks` (`'locked'` by default): only meaningful with `tournament`
 * on. `'locked'`: Classic and All Random fix each entrant's deck once (at the
 * lock for Classic/All Random; after a Gauntlet entrant's first match's own
 * draft, for Gauntlet — see `room/lobby.ts`'s locked-deck store) and replay it
 * every round. `'per-round'`: each round deals or re-picks fresh, as a normal
 * table already does.
 *
 * `clock` (`'auto'` by default): the chess clock, {@link GAME_CLOCK_MS} per
 * player for each game, every game of a series starting from the whole of it.
 * `'auto'` is on exactly when the room plays a pod — a tournament, or a draft; `'on'`/`'off'` are the leader's word either
 * way ({@link clockOn}).
 *
 * `clockStart` (`'seated'` by default): when a game's clock may first run. `'ready'`: as soon as
 * the game waits on a seat, after the new-game grace for a player who has not come yet.
 * `'seated'`: no grace, and neither seat's clock runs until both players have been at the table
 * (the operator, 2026-11-28: *"i will manually keep track of when players haven't made their
 * match and give them a game loss"*). Once it has run, absence never stops it.
 *
 * `pickTimer` (off by default): a draft's per-pick timer, the MTR's times by
 * cards left in the pack divided by `speed` (2 is twice as fast). The field declares the speeds
 * a panel offers (`ROOM_SETTINGS.fields.pickTimer.speeds`).
 *
 * `ruleset` (`null` by default: no custom rules): the room's deck, game and draft rules
 * (`ruleset.ts`). Choosing a cube copies the cube's own into it; the leader edits it until the
 * event starts.
 *
 * `draftBots` (`'model'` by default): what the draft's bots pick with. `'model'`
 * is CubeCobra's draft model for every bot; `'pick-order'` is the cube's pick
 * order for every bot; `'split'` gives the model the odd seats and the pick
 * order the even ones, so one pod compares the two. The draft lobby's leader
 * sets it.
 *
 * `botsPlay` (on by default): whether a one-pod draft's bots play its Swiss
 * beside the humans. Off, only the humans are paired and an odd one out takes
 * the bye (the operator, 2026-11-23: *"in the real tournament i want bots to be
 * automatically turned into a bye … it needs to be a room setting"*). A room of
 * several pods pairs its humans alone either way.
 *
 * `deckEdits` (on by default; the operator, 2026-11-29: *"between rounds before entering your next
 * match you are able to edit and resubmit your deck"*): a draft room's rule for the deck you build
 * there. On, you may edit and resubmit it before each of your matches; it takes your seat un-readied
 * until that match's first game, and while a series is under way it waits for your next match
 * (`@hadoku/shared`'s `deckTakesSeat`; between the games of one series only behind
 * `DECK_EDITS_BETWEEN_GAMES`). Off, the deck you play your first game with is your deck for the
 * event, and a resubmission is refused with {@link DECK_EDITS_OFF}. It is the same rule
 * `tournamentDecks` already is for a Constructed tournament's decks (`'per-round'` is on, `'locked'`
 * off), kept as its own field because the two default differently and a room shows exactly one of
 * them: a draft room this one, a Constructed tournament that one.
 *
 * How long a series runs is not a setting: it is the room's game type, mode
 * and `tournament` flag (`room/series.ts`'s `seriesFormatOf`).
 */
/** What a resubmitted deck is told in a room whose `deckEdits` is off, once its player has played a game. */
export const DECK_EDITS_OFF = 'deck edits between matches are off in this room: you play the deck you started with';

export const TOURNAMENT_DECK_POLICIES = ['locked', 'per-round'] as const;
export const TournamentDecksSchema = z.enum(TOURNAMENT_DECK_POLICIES);
export type TournamentDecks = z.infer<typeof TournamentDecksSchema>;

export const CLOCK_SETTINGS = ['auto', 'on', 'off'] as const;
export const ClockSettingSchema = z.enum(CLOCK_SETTINGS);
export type ClockSetting = z.infer<typeof ClockSettingSchema>;
export const CLOCK_STARTS = ['ready', 'seated'] as const;
export const ClockStartSchema = z.enum(CLOCK_STARTS);
export type ClockStart = z.infer<typeof ClockStartSchema>;
/** Each player's time for one game (the operator, 2026-11-07: "20min per game, not 20min per match"). */
export const GAME_CLOCK_MS = 20 * 60_000;

export const PICK_TIMER_SPEED_MIN = 0.25;
export const PICK_TIMER_SPEED_MAX = 4;
export const PickTimerSchema = z.strictObject({
	on: z.boolean(),
	speed: z.number().min(PICK_TIMER_SPEED_MIN).max(PICK_TIMER_SPEED_MAX),
});
export type PickTimer = z.infer<typeof PickTimerSchema>;
/** The speeds a panel offers for the pick timer. */
const PICK_TIMER_SPEEDS = [0.5, 1, 2, 4] as const;

export const DRAFT_BOTS = ['model', 'pick-order', 'split'] as const;
export const DraftBotsSchema = z.enum(DRAFT_BOTS);
export type DraftBots = z.infer<typeof DraftBotsSchema>;

/**
 * Magic's settings, declared the way any game declares its own (`@hadoku/platform-wire/room-settings`):
 * the server stores, validates and locks them from this, and the panel draws its plain rows from it.
 * `event`: frozen with what the room plays (a Ready or a game); `rules`: frozen while a game is in
 * play (`room/lobby.ts`'s `roomLocks`). `matchLength` and `sideboarding` are retired: a room file
 * that still holds them loads, and drops them.
 */
export const ROOM_SETTINGS = defineRoomSettings(
	{
		handSmoothing: toggle(true, { label: 'Hand smoothing', lock: 'rules' }),
		tournament: toggle(false, { label: 'Tournament', lock: 'event' }),
		tournamentDecks: choice(TOURNAMENT_DECK_POLICIES, 'locked', { label: 'Tournament decks', lock: 'event', labels: { locked: 'Locked for the event', 'per-round': 'Re-pick each round' } }),
		clock: choice(CLOCK_SETTINGS, 'auto', { label: 'Chess clock', lock: 'rules', labels: { auto: 'Auto', on: 'On', off: 'Off' } }),
		clockStart: choice(CLOCK_STARTS, 'seated', {
			label: 'Clock start',
			lock: 'rules',
			labels: { ready: 'Clock starts when the match is ready', seated: 'Clock starts when both players are at the table' },
		}),
		pickTimer: {
			...custom(PickTimerSchema, { on: false, speed: 1 }, { label: 'Pick timer', lock: 'rules', must: `must be { on: boolean, speed: ${PICK_TIMER_SPEED_MIN}–${PICK_TIMER_SPEED_MAX} }` }),
			speeds: PICK_TIMER_SPEEDS,
		},
		draftBots: choice(DRAFT_BOTS, 'model', { label: 'Bots', lock: 'rules', labels: { model: 'Model', 'pick-order': 'Pick order', split: 'Split' } }),
		botsPlay: toggle(true, { label: 'Bots play', lock: 'event' }),
		deckEdits: toggle(true, { label: 'Deck edits between matches', lock: 'event' }),
		ruleset: custom<Ruleset | null | undefined>(RulesetSchema.nullable().optional(), null, { label: 'Rules', lock: 'event', must: 'must be a ruleset or null' }),
	},
	{ retired: ['matchLength', 'sideboarding'] },
);

export const RoomSettingsSchema = ROOM_SETTINGS.schema;
type DeclaredSettings = SettingsOf<typeof ROOM_SETTINGS.fields>;
/** `ruleset` may be absent from a settings object written before it: absent is `null`, no custom rules. */
export type RoomSettings = Omit<DeclaredSettings, 'ruleset'> & { ruleset?: Ruleset | null };
const defaults = ROOM_SETTINGS.defaults();
export const DEFAULT_ROOM_SETTINGS: Readonly<RoomSettings> = Object.freeze({ ...defaults, pickTimer: Object.freeze(defaults.pickTimer) });

/** Whether a room's games run the chess clock: `'auto'` is on in a room that plays a pod (a tournament, or a draft). */
export function clockOn(settings: Pick<RoomSettings, 'clock' | 'tournament'>, gameType: string): boolean {
	return settings.clock === 'on' || (settings.clock === 'auto' && (settings.tournament || gameType === 'draft'));
}

/**
 * What makes a room's pool a DRAFTED pool rather than a frozen era.
 *
 * A colon, because a frozen era id is a date and `ROOM_ID_RE` allows no colon —
 * so no pod id and no era id can ever be mistaken for the other, and the
 * discrimination needs no version field.
 */
export const DRAFT_POOL_PREFIX = 'draft:';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A request body: a JSON object naming only the fields its route reads. */
function body<S extends z.ZodRawShape>(shape: S) {
  return z.strictObject(shape, {
    error: (iss) => (iss.code === 'unrecognized_keys' ? `unknown field(s): ${iss.keys.join(', ')}` : 'body must be a JSON object'),
  });
}

const oneOf = (field: string, values: readonly string[]): string => `${field} must be one of: ${values.join(', ')}`;
/**
 * Any game type a `GameTypeSpec` has registered (`@hadoku/platform-wire/game-type-spec`), not Magic's own closed
 * list: a game that registers a spec may open a room exactly as Magic's two types do, with no
 * change here. A game's OWN fields (Magic's `mode`, below) are still refused on a type that is
 * not that game's own — this gate only says the type itself is one the server knows how to seat.
 */
const gameTypeField = z.string({ error: 'gameType must be a string' }).refine(isRegisteredGameType, { error: 'gameType is not a registered game type' });
/**
 * `PATCH /api/rooms/:id`'s own gate stays Magic's closed pair: converting a LIVE room (a table
 * already seated, maybe mid-match) into a type `room/lobby.ts`'s convert path (`setGameType`)
 * was never built for is not this wave's question, unlike creating one fresh. The old
 * `z.enum(GAME_TYPES)` behaviour and its old message, unchanged.
 */
const patchGameTypeField = z.enum(GAME_TYPES, { error: oneOf('gameType', GAME_TYPES) });

/**
 * `undefined`, `null` and `""` all mean "no password": a blank form field is
 * an open room, not an error. The messages never echo the value.
 */
const passwordField = z
  .string({ error: 'password must be a string' })
  .max(ROOM_PASSWORD_MAX, { error: `password must be at most ${ROOM_PASSWORD_MAX} characters` })
  .nullish()
  .transform((v) => (v === null || v === '' ? undefined : v));

/**
 * A constructed room's mode with its options (`RoomModeSchema`): Classic and
 * Gauntlet may leave `modeOptions` out, All Random may not. Options that belong
 * to another mode are refused, never dropped.
 */
function roomMode(mode: unknown, modeOptions: unknown): { ok: true; value: RoomMode } | { ok: false; error: string } {
  if (!(CONSTRUCTED_MODES as readonly unknown[]).includes(mode)) return { ok: false, error: oneOf('mode', CONSTRUCTED_MODES) };
  const parsed = RoomModeSchema.safeParse(modeOptions === undefined ? { mode } : { mode, modeOptions });
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: `modeOptions are not ${String(mode)}'s options` };
}

const refuse = (ctx: z.core.$RefinementCtx, input: unknown, message: string): typeof z.NEVER => {
  ctx.issues.push({ code: 'custom', message, input });
  return z.NEVER;
};

/** `POST /api/rooms`. A mode belongs to a constructed room only. */
export const CreateRoomBodySchema = body({
  name: z
    .string({ error: 'name must be a string' })
    .trim()
    .min(1, { error: `name must be 1–${ROOM_NAME_MAX} characters` })
    .max(ROOM_NAME_MAX, { error: `name must be 1–${ROOM_NAME_MAX} characters` })
    .refine((name) => !CONTROL.test(name), { error: 'name must not contain control characters' }),
  gameType: gameTypeField.default(DEFAULT_GAME_TYPE),
  clientMode: z.enum(CLIENT_MODES, { error: oneOf('clientMode', CLIENT_MODES) }).default(DEFAULT_CLIENT_MODE),
  password: passwordField,
  /** Create room's friends-only switch: the room's own tier floor (`packages/game-server/src/room/tier-floor.ts`). */
  minTier: z.enum(ROOM_FLOOR_TIERS, { error: oneOf('minTier', ROOM_FLOOR_TIERS) }).optional(),
  mode: z.unknown().optional(),
  modeOptions: z.unknown().optional(),
}).transform(({ mode, modeOptions, ...room }, ctx) => {
  if (mode === undefined && modeOptions === undefined) return { ...room, mode: undefined };
  if (room.gameType !== CONSTRUCTED_GAME_TYPE) return refuse(ctx, mode, 'only a constructed room has a mode');
  const parsed = roomMode(mode, modeOptions);
  return parsed.ok ? { ...room, mode: parsed.value } : refuse(ctx, mode, parsed.error);
});
export type CreateRoomBody = z.output<typeof CreateRoomBodySchema>;

/** `POST /api/rooms/:id/join`. No body at all is a join with no password. */
export const JoinRoomBodySchema = body({ password: passwordField }).prefault({});

/** `POST /api/rooms/watchparty`: the watchparty room whose game slot this is. */
export const WatchpartyBindBodySchema = body({
  room: z
    .string({ error: `room must be 1–${WATCHPARTY_ROOM_MAX} characters` })
    .min(1, { error: `room must be 1–${WATCHPARTY_ROOM_MAX} characters` })
    .max(WATCHPARTY_ROOM_MAX, { error: `room must be 1–${WATCHPARTY_ROOM_MAX} characters` })
    .refine((room) => !CONTROL.test(room), { error: 'room must not contain control characters' }),
});

/** `POST /api/rooms/:id/ready`: the caller's own readiness in the room. */
export const ReadyBodySchema = body({ ready: z.boolean({ error: 'ready must be a boolean' }) });

/** A request that carries nothing: leave, close, start, stand, play. No body at all is the same as `{}`. */
export const EmptyBodySchema = body({}).prefault({});

/**
 * A format id is any non-blank string; whether it names a pool the server has
 * is the tables layer's answer (a 409 about the room, not a 400 about the body).
 * A drafted pool is refused at the door: a drafted deck is played in Free play,
 * from "My decks", as its saved `.dck`.
 */
const FormatFieldSchema = z
  .string({ error: 'format must be a format id' })
  .refine((v) => v.trim() !== '', { error: 'format must be a format id' })
  .refine((v) => !v.startsWith(DRAFT_POOL_PREFIX), { error: 'format must be a format id: a drafted deck is played in Free play' });

/**
 * `PATCH /api/rooms/:id`: one field, one mutation. Two fields are refused
 * rather than applied in some order, because each has its own refusal and a
 * body whose halves disagree must not half-land. `modeOptions` rides with `mode`.
 */
export const PatchRoomBodySchema = body({
  gameType: z.unknown().optional(),
  format: z.unknown().optional(),
  settings: z.unknown().optional(),
  mode: z.unknown().optional(),
  modeOptions: z.unknown().optional(),
}).transform(
  (
    o,
    ctx,
  ): { gameType: z.infer<typeof GameTypeSchema> } | { format: string } | { settings: Partial<RoomSettings> } | { mode: RoomMode } => {
    const modeField = o.mode !== undefined || o.modeOptions !== undefined ? true : undefined;
    if ([o.gameType, o.format, o.settings, modeField].filter((v) => v !== undefined).length > 1) {
      return refuse(ctx, o, 'patch one field at a time: gameType, format, settings or mode');
    }
    const first = (r: z.ZodSafeParseError<unknown>): typeof z.NEVER => refuse(ctx, o, r.error.issues[0]?.message ?? 'body is not a room patch');
    if (modeField) {
      const mode = roomMode(o.mode, o.modeOptions);
      return mode.ok ? { mode: mode.value } : refuse(ctx, o.mode, mode.error);
    }
    if (o.settings !== undefined) {
      const settings = ROOM_SETTINGS.parsePatch(o.settings);
      return settings.ok ? { settings: settings.patch } : refuse(ctx, o, settings.error);
    }
    if (o.format !== undefined) {
      const format = FormatFieldSchema.safeParse(o.format);
      return format.success ? { format: format.data } : first(format);
    }
    const gameType = patchGameTypeField.safeParse(o.gameType);
    return gameType.success ? { gameType: gameType.data } : first(gameType);
  },
);
export type PatchRoomBody = z.output<typeof PatchRoomBodySchema>;

/** A Challenge room's field: the event's top 8 as a bracket, or its whole field, Swiss then the cut. */
export const CHALLENGE_FIELDS = ['top8', 'full'] as const;
export type ChallengeField = (typeof CHALLENGE_FIELDS)[number];

/** One catalogued Challenge (`GET /api/rooms/challenges`): a real MTGO event, its final standings and each player's list. */
export interface ChallengeEvent {
  /** The library collection that holds its decks. */
  readonly collection: string;
  readonly name: string;
  readonly date: string;
  readonly format: string;
  /** Final standings, rank 1 first; `deckId` is that player's list in the library. */
  readonly standings: readonly { readonly rank: number; readonly player: string; readonly deckId: string }[];
}

/** `POST /api/rooms/challenge`: a room replaying `collection`, the caller in `player`'s seat. */
export const ChallengeCreateBodySchema = body({
  collection: z.string({ error: 'collection must be a string' }).trim().min(1, { error: 'collection must be a string' }),
  player: z.string({ error: 'player must be a string' }).min(1, { error: 'player must be a string' }),
  field: z.enum(CHALLENGE_FIELDS, { error: oneOf('field', CHALLENGE_FIELDS) }),
});
export type ChallengeCreateBody = z.infer<typeof ChallengeCreateBodySchema>;

/*
 * Tier A — the 16 methods that carry nothing but scalars.
 *
 * Wave 6 lane F's classification (`docs/spikes/itoclient.md`, "Tier A —
 * strings, numbers, booleans and enums only. Browser-ready as-is. 14
 * methods."), plus `clearWeaklySelectable`, which Wave 19 lane B added: it is
 * the other half of `setWeaklySelectable` (`tier-b.ts`), takes no argument at
 * all (ProtocolMethod.java:72) and so belongs here beside `clearSelectables`;
 * and `flashIncorrectAction`, a refusal the seat must see (a click Forge
 * turned away), which takes nothing either.
 * Argument and return types below come from
 * `forge/forge-gui/src/main/java/forge/gamemodes/net/ProtocolMethod.java`, with
 * the parameter NAMES from the interfaces that enum dispatches to —
 * `IGuiGame` for `Mode.SERVER` and `IGameController` for `Mode.CLIENT`
 * (ProtocolMethod.java:104-107).
 *
 * Ten are server→client, six are client→server, and three of the nine block
 * (`showConfirmDialog`, `showOptionDialog`, `showInputDialog`). `envelope.ts`
 * is where blocking is expressed; this file states the payloads.
 *
 * Two of the fourteen are proven end to end over a real socket by Wave 6 item
 * 1 — `message` (fire-and-forget) and `showConfirmDialog` (blocking ask) — and
 * they are the only two shapes in the tier, which is why lane F called it a
 * transcription job.
 *
 * ## Every frame is strict
 *
 * `z.strictObject` throughout, for the reason `@hadoku/shared`'s wire is
 * strict: an unrecognised key is a parse error, not a silently stripped field.
 * A bridge that grows a field nobody agreed to should fail loudly at the seam
 * rather than have it disappear.
 */

import { z } from 'zod';

import { AskSourceSchema, CardRefSchema, JavaByteSchema, NextGameDecisionSchema, PlayerRefSchema, SkinPropSchema } from './refs.ts';

/** `GameLogEntryType` (forge-game/.../game/GameLogEntryType.java:4-22) — 19 constants. */
const GameLogEntryTypeSchema = z.enum([
  'GAME_OUTCOME',
  'MATCH_RESULTS',
  'TURN',
  'MULLIGAN',
  'ANTE',
  'DRAFT',
  'ZONE_CHANGE',
  'PLAYER_CONTROL',
  'DAMAGE',
  'LIFE',
  'LAND',
  'DISCARD',
  'COMBAT',
  'INFORMATION',
  'STACK_RESOLVE',
  'STACK_ADD',
  'EFFECT_REPLACED',
  'MANA',
  'PHASE',
]);

/** The 16 Tier A method names, in `ProtocolMethod` declaration order per direction. */
export const TIER_A_METHODS = [
  // Mode.SERVER
  'afterGameEnd',
  'finishGame',
  'message',
  'showErrorDialog',
  'showConfirmDialog',
  'showOptionDialog',
  'showInputDialog',
  'clearSelectables',
  'clearWeaklySelectable',
  'flashIncorrectAction',
  // Mode.CLIENT
  'useMana',
  'selectButtonOk',
  'selectButtonCancel',
  'concede',
  'requestResync',
  'nextGameDecision',
] as const;

export type TierAMethod = (typeof TIER_A_METHODS)[number];

/* ── Server → client, fire-and-forget (7) ────────────────────────────── */

/** `void afterGameEnd()` — IGuiGame.java:70. */
export const AfterGameEndSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('afterGameEnd'),
});

/**
 * Why a player lost, as Forge decided it: `reason` is `PlayerOutcome.lossState`, a `GameLossReason`
 * name (`Milled`, `LifeReachedZero`, `Poisoned`, `Conceded`, `SpellEffect`, `OpponentWon`, …);
 * `source` is `loseConditionSpell`, the card behind a loss to an effect.
 */
export const LossSchema = z.strictObject({
  player: z.number().int(),
  reason: z.string(),
  source: z.string().optional(),
});
export type Loss = z.infer<typeof LossSchema>;

/** Why the server, not the game, ended a game: `time-limit` is a game called a draw after eight hours. */
export const ENDED_BY = ['time-limit'] as const;
export type EndedBy = (typeof ENDED_BY)[number];

/**
 * `void finishGame()` — IGuiGame.java:100. `losers`: the player ids Forge has lost when the game
 * ended (`Player.hasLost`), and `lost` why each of them did, both added by the bridge, so a screen
 * whose view never caught up with the end still knows who won and how. `endedBy`: the server ended
 * the game itself ({@link ENDED_BY}), added by the server.
 */
export const FinishGameSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('finishGame'),
  losers: z.array(z.number().int()).optional(),
  lost: z.array(LossSchema).optional(),
  endedBy: z.enum(ENDED_BY).optional(),
});

/** `void clearSelectables()` — IGuiGame.java:273. */
export const ClearSelectablesSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('clearSelectables'),
});

/**
 * `void clearWeaklySelectable()` — IGuiGame.java:277.
 *
 * The end of the actionable set `setWeaklySelectable` opened. Sent from
 * `PlayerControllerHuman.clearActionableCards()` (PlayerControllerHuman.java:
 * 1600), which every input that pushed a set calls on stop —
 * `InputPassPriority.onStop` (:70), `InputPayMana.onStop` (:69),
 * `InputAttack` (:101), `InputBlock` (:96).
 */
export const ClearWeaklySelectableSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('clearWeaklySelectable'),
});

/**
 * `void flashIncorrectAction()` — IGuiGame.java:87.
 *
 * Forge turned away what the seat just did: a click whose every ability it
 * would refuse (`InputPassPriority.onCardSelected`). The server sends the same
 * frame when it cancels a payment nothing can pay (`Match.maybeCancelUnpayable`),
 * so neither refusal is silent — with `cause: 'unpayable'`, because it withholds
 * that payment window and the seat could not otherwise tell the two apart.
 */
export const FlashIncorrectActionSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('flashIncorrectAction'),
  cause: z.literal('unpayable').optional(),
});

/**
 * A line of Forge's own game log (`forge-game/.../game/GameLog.java`), as one
 * player may read it: its `GameLogEntryType`, and the cards it names that this
 * player may see, by id, so a name can show that exact card. Ours, not Forge's:
 * the server sends Forge's log through `message` (`games/magic/server/src/play/match.ts`'s
 * `onGameLog`; the bridge's `GameLogForward` words it per player).
 *
 * The rest is what the log panel groups and draws the line by, and every field is
 * public — the same for each player, so none of it can name a hidden card:
 *  - `actor`: the Forge player id of whoever did it.
 *  - `turn`: on a `TURN` line, the turn's number.
 *  - `stack` / `parent`: on a `STACK_ADD` line, the id of the stack item it put
 *    on the stack and of the item it went on top of, which is what it answers.
 *  - `of`: the stack item that was resolving when the line was written, so what a
 *    resolution did sits under the spell that did it.
 *  - `resolves`: on the resolution's own line (`STACK_RESOLVE`), the item it finishes.
 *  - `mana`: on a `STACK_ADD` line, the mana that paid for it (`{G}{G}{U}`).
 *  - `life`: on a `LIFE` line, whose life and from what to what.
 *  - `phase`: the step the game was in (Forge's `PhaseType` name), so combat reads as one block.
 */
export const GameLogLineSchema = z.strictObject({
  type: GameLogEntryTypeSchema,
  cards: z.array(z.strictObject({ id: z.number().int(), name: z.string() })),
  actor: z.number().int().optional(),
  turn: z.number().int().optional(),
  stack: z.number().int().optional(),
  parent: z.number().int().optional(),
  of: z.number().int().optional(),
  resolves: z.number().int().optional(),
  mana: z.string().optional(),
  life: z.strictObject({ player: z.number().int(), from: z.number().int(), to: z.number().int() }).optional(),
  phase: z.string().optional(),
  /** The line's place in the game's log, from 0: what a take-back cuts the log at ({@link MessageSchema}'s `logCut`). */
  n: z.number().int().nonnegative().optional(),
});
export type GameLogLine = z.infer<typeof GameLogLineSchema>;
/** The public half of a log line: what the bridge sends once for every player. */
export type GameLogMeta = Omit<GameLogLine, 'type' | 'cards'>;

/**
 * A die roll, read where Forge tells it (`PlayBridge.java`'s `SeatController.notifyOfValue`): Forge sends
 * the roll only as prose, and the board draws the die. `sides` is null when the roll came from somewhere
 * the bridge cannot read a die's sides off; `results` are Forge's own, in its order (ascending), and
 * `ignored` the rolls it set aside, when any; `source` is the card the roll came from, when this seat
 * may see it.
 */
export const DieRollSchema = z.strictObject({
  player: PlayerRefSchema,
  sides: z.number().int().positive().nullable(),
  results: z.array(z.number().int()).min(1),
  ignored: z.array(z.number().int()).min(1).optional(),
  source: CardRefSchema.nullable(),
});
export type DieRoll = z.infer<typeof DieRollSchema>;

/**
 * A coin flip, read where Forge tells it, as a die roll is (`PlayBridge.java`'s `SeatController.notifyOfValue`):
 * Forge sends a flip only as a word. `outcome` is the face it came up, null when the flip was called by a
 * player whose call the bridge never saw; `won` whether the call was won, null when nobody called it;
 * `source` the card it came from, when this seat may see it.
 */
export const CoinFlipSchema = z.strictObject({
  player: PlayerRefSchema,
  outcome: z.enum(['heads', 'tails']).nullable(),
  won: z.boolean().nullable(),
  source: CardRefSchema.nullable(),
});
export type CoinFlip = z.infer<typeof CoinFlipSchema>;

/**
 * `void message(String message, String title)` — IGuiGame.java:157. `log`, `roll` and `flip` are ours: see
 * {@link GameLogLineSchema}, {@link DieRollSchema}, {@link CoinFlipSchema}. So is `logCut`, with an empty message:
 * an undo took back every log line from that `n` on, and the log drops them.
 */
export const MessageSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('message'),
  message: z.string(),
  title: z.string(),
  log: GameLogLineSchema.optional(),
  roll: DieRollSchema.optional(),
  flip: CoinFlipSchema.optional(),
  logCut: z.number().int().nonnegative().optional(),
});

/**
 * `void showErrorDialog(String message, String title)` — IGuiGame.java:162. `matchEnded` is ours: the
 * server sets it on its own notice that the match cannot continue, and a client reads the end from it,
 * never from the title.
 */
export const ShowErrorDialogSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('showErrorDialog'),
  message: z.string(),
  title: z.string(),
  matchEnded: z.literal(true).optional(),
});

/* ── Server → client, blocking (3) ───────────────────────────────────── */

/**
 * `boolean showConfirmDialog(String message, String title, String yesButtonText,
 * String noButtonText, boolean defaultYes)` — IGuiGame.java:170.
 */
export const ShowConfirmDialogSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('showConfirmDialog'),
  message: z.string(),
  title: z.string(),
  yesButtonText: z.string(),
  noButtonText: z.string(),
  defaultYes: z.boolean(),
});

export const ShowConfirmDialogReplySchema = z.boolean();

/**
 * `int showOptionDialog(String message, String title, FSkinProp icon,
 * List<String> options, int defaultOption)` — IGuiGame.java:172.
 *
 * The reply is an INDEX into `options`. It is not range-checked here: the range
 * depends on the request, and a schema validates one message at a time. A
 * bridge checks it against the ask it is answering — see `envelope.ts`'s note
 * on correlation.
 */
export const ShowOptionDialogSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('showOptionDialog'),
  message: z.string(),
  title: z.string(),
  icon: SkinPropSchema.nullable(),
  options: z.array(z.string()),
  defaultOption: z.number().int(),
});

export const ShowOptionDialogReplySchema = z.number().int();

/**
 * `String showInputDialog(String message, String title, FSkinProp icon,
 * String initialInput, List<String> inputOptions, boolean isNumeric)` —
 * IGuiGame.java:174. The reply is nullable: Forge's dialogs return null on
 * cancel.
 */
export const ShowInputDialogSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('showInputDialog'),
  message: z.string(),
  title: z.string(),
  icon: SkinPropSchema.nullable(),
  initialInput: z.string(),
  inputOptions: z.array(z.string()),
  isNumeric: z.boolean(),
});

export const ShowInputDialogReplySchema = z.string().nullable();

/* ── Client → server (6) ─────────────────────────────────────────────── */
/*
 * All six return void. That is not an accident of this contract — it is
 * ProtocolMethod's own rule, stated in the comment above the CLIENT block
 * (ProtocolMethod.java:84-86): "these should all return void, to avoid awkward
 * situations in which client and server wait for one another's response and
 * block the threads that're supposed to give that response". So there is no
 * client→server ask, only actions.
 */

/** `void useMana(byte color)` — IGameController.java:28. */
export const UseManaSchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('useMana'),
  color: JavaByteSchema,
});

/** `void selectButtonOk()` — IGameController.java:30. */
export const SelectButtonOkSchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('selectButtonOk'),
});

/** `void selectButtonCancel()` — IGameController.java:32. */
export const SelectButtonCancelSchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('selectButtonCancel'),
});

/** `void concede()` — IGameController.java:22. */
export const ConcedeSchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('concede'),
});

/** `void requestResync()` — IGameController.java:56. */
export const RequestResyncSchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('requestResync'),
});

/** `void nextGameDecision(NextGameDecision decision)` — IGameController.java:46. */
export const NextGameDecisionActionSchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('nextGameDecision'),
  decision: NextGameDecisionSchema,
});

/* ── The tier, assembled ─────────────────────────────────────────────── */

/** The 10 server→client Tier A frames. */
export const TIER_A_SERVER_FRAMES = [
  AfterGameEndSchema,
  FinishGameSchema,
  MessageSchema,
  ShowErrorDialogSchema,
  ShowConfirmDialogSchema,
  ShowOptionDialogSchema,
  ShowInputDialogSchema,
  ClearSelectablesSchema,
  ClearWeaklySelectableSchema,
  FlashIncorrectActionSchema,
] as const;

/** The 6 client→server Tier A frames. */
export const TIER_A_CLIENT_FRAMES = [
  UseManaSchema,
  SelectButtonOkSchema,
  SelectButtonCancelSchema,
  ConcedeSchema,
  RequestResyncSchema,
  NextGameDecisionActionSchema,
] as const;

/** Reply payloads for the three blocking Tier A methods, keyed by method. */
export const TIER_A_REPLIES = {
  showConfirmDialog: ShowConfirmDialogReplySchema,
  showOptionDialog: ShowOptionDialogReplySchema,
  showInputDialog: ShowInputDialogReplySchema,
} as const;

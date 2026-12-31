/*
 * @hadoku/forge-wire — the bridge contract.
 *
 * Zod schemas for the Forge `ProtocolMethod`s a browser client actually
 * needs, `REQUIRED_METHODS` (`envelope.ts`; `REQUIRED_METHODS.length` is the
 * count) — Wave 6 lane F's (`docs/spikes/itoclient.md`, item 3), plus the
 * `setWeaklySelectable` / `clearWeaklySelectable` pair Wave 19 lane B added so
 * the board can offer exactly what Forge offers at priority, plus
 * `setHighlighted`, which Wave 22 lane L added for the inputs that offer
 * through neither (the London mulligan is the one that reached the operator):
 *
 *   Tier A — 13 methods, scalars only. Transcription. `tier-a.ts`
 *   Tier B — 17 methods, entity references. `refs.ts` is the id scheme,
 *            `sideboard.ts` is the one method that is not a reference.
 *   Tier C —  3 methods, the state channel. `tier-c.ts`, modelled from and
 *            tested against Wave 7's captured packets. Its events arm is
 *            opaque: the bridge never forwards Forge's events (`PlayBridge.java`,
 *            "What is not forwarded"); the game log carries what a player may read.
 *
 * `envelope.ts` is the transport: channel names, `notify` / `ask` / `act`, the
 * correlation id, the `abort` frame that answers Forge's untimed `ReplyPool`,
 * and the parse helpers.
 *
 * ## Nothing here imports from `forge/`
 *
 * The vendored tree is a 392k-line Java checkout and a git submodule that CI
 * does not even fetch. Every fact in this package came from reading it and is
 * cited file-and-line in a comment; not one line of it is a dependency. The
 * only imports are `zod` and `@hadoku/deck`.
 *
 * ## GPL, not MIT
 *
 * This package consumes Forge's protocol shape, so it is GPL-3.0-or-later like
 * the rest of the repo. D16's MIT carve-out is for `@hadoku/room-ask` alone and
 * does not generalise.
 */

export {
  TrackableIdSchema,
  CardRefSchema,
  PlayerRefSchema,
  SpellAbilityRefSchema,
  StackItemRefSchema,
  GameEntityRefSchema,
  EntityRefSchema,
  cardRef,
  ZONE_TYPES,
  ZoneTypeSchema,
  PHASE_TYPES,
  PhaseTypeSchema,
  TRIGGER_DECISIONS,
  TriggerDecisionSchema,
  EnumConstantNameSchema,
  SkinPropSchema,
  TriggerEventSchema,
  DelayedRevealSchema,
  ChoiceOptionSchema,
  AskSourceSchema,
  JavaByteSchema,
  COMBAT_REFUSALS,
  CombatRefusalSchema,
  type CombatRefusal,
  type AskSource,
  type CardRef,
  type PlayerRef,
  type SpellAbilityRef,
  type StackItemRef,
  type GameEntityRef,
  type EntityRef,
  type ZoneType,
  type PhaseType,
  type TriggerDecision,
  type TriggerEvent,
  type DelayedReveal,
  type ChoiceOption,
} from './refs.ts';

export {
  CardRequestSchema,
  DeckEntrySchema,
  CardPoolSchema,
  asDeckEntry,
  cardRequest,
  flattenEntries,
  type WireCardRequest,
  type WireDeckEntry,
} from './sideboard.ts';
export { oneEachFit, oneEachUnplaced, type OneEachFit, type OneEachType } from './one-each.ts';
export { breaksSearchRule, searchRuleProblems, settlePicks, slotCovers, SLOT_PROBLEM, tickPick, type SlotCover } from './search-rules.ts';
export { applyPacket, CHECKED_ACTS, INPUT_FRAMES, isPriorityPrompt, PRIORITY_PROMPT, STALE_ACT, WINDOW_FRAMES, type ApplyOptions } from './truths.ts';

export {
  TIER_A_METHODS,
  TIER_A_SERVER_FRAMES,
  TIER_A_CLIENT_FRAMES,
  TIER_A_REPLIES,
  FinishGameSchema,
  LossSchema,
  type Loss,
  ClearSelectablesSchema,
  ClearWeaklySelectableSchema,
  FlashIncorrectActionSchema,
  MessageSchema,
  DieRollSchema,
  type DieRoll,
  CoinFlipSchema,
  type CoinFlip,
  GameLogLineSchema,
  type GameLogLine,
  type GameLogMeta,
  ShowErrorDialogSchema,
  ENDED_BY,
  type EndedBy,
  ShowConfirmDialogSchema,
  ShowConfirmDialogReplySchema,
  ShowOptionDialogSchema,
  ShowOptionDialogReplySchema,
  ShowInputDialogSchema,
  ShowInputDialogReplySchema,
  UseManaSchema,
  SelectButtonOkSchema,
  SelectButtonCancelSchema,
  ConcedeSchema,
  type TierAMethod,
} from './tier-a.ts';

export {
  YIELDING,
  type SendYieldUpdate,
  type OfferedAbility,
  type WithheldAbility,
  type ManaFacts,
  PILE_NAMES,
  aiOrderOf,
  type SearchRule,
  PoolColorSchema,
} from './tier-b.ts';

export {
  TIER_C_METHODS,
  TIER_C_SPIKE,
  TIER_C_SERVER_FRAMES,
  TIER_C_REPLIES,
  SetGameViewSchema,
  OpenViewSchema,
  ApplyDeltaSchema,
  StackTargetSpellsSchema,
  StackTriggeredBySchema,
  EffectSourcesSchema,
  PendingTriggersSchema,
  WaitingEffectsSchema,
  TokenSourcesSchema,
  KeywordSourcesSchema,
  CantBlockSchema,
  CanBlockSchema,
  PrintedTypesSchema,
  PrintedPTSchema,
  LifePayingSchema,
  ConditionMetSchema,
  AbilityCostsSchema,
  StateSiblingsSchema,
  DamageSchema,
  DeathCauseSchema,
  DeathsSchema,
  FaceDamageSchema,
  CounteredStackItemsSchema,
  GameStateSchema,
  DeltaPacketSchema,
  ObjectTableSchema,
  TrackedObjectSchema,
  TaggedValueSchema,
  DeltaEventsArmSchema,
  DeltaKeySchema,
  DECLARED_TYPE_SCHEMAS,
  ENUM_PROPERTY_SCHEMAS,
  STATE_PROPERTIES,
  STATE_PROPERTY_COUNT,
  UNOBSERVED_DECLARED_TYPES,
  DELTA_OBJECT_TYPES,
  GAME_VIEW_TYPE_TAG,
  deltaKeyOf,
  deltaKeyType,
  deltaKeyId,
  type TierCMethod,
  type GameState,
  type DeltaPacket,
  type StackTargetSpells,
  type StackTriggeredBy,
  type EffectSources,
  type PendingTriggers,
  type WaitingEffects,
  type TokenSources,
  type KeywordSources,
  type CantBlock,
  type CanBlock,
  type PrintedTypes,
  type PrintedPT,
  type LifePaying,
  type ConditionMet,
  type AbilityCosts,
  type StateSiblings,
  type Damage,
  type DeathCause,
  type Deaths,
  type FaceDamage,
  type CounteredStackItems,
  type ObjectTable,
  type TrackedObject,
  type TaggedValue,
  type StateProperty,
  type DeclaredType,
  type DeltaObjectType,
} from './tier-c.ts';

export {
  DELTA_TYPE,
  deltaKey,
  cardStateKey,
  cardIdOfState,
  tagOf,
  intOf,
  boolOf,
  strOf,
  enumOf,
  idsOf,
  currentFace,
  cardName,
  coreTypes,
  gameOf,
  intMapOf,
  manaPoolOf,
  type PropertyBag,
} from './state.ts';

export {
  FORGE_CHANNEL,
  CallIdSchema,
  REQUIRED_METHODS,
  BLOCKING_METHODS,
  REPLY_SCHEMAS,
  ABORT_REASONS,
  AbortReasonSchema,
  ServerFrameSchema,
  ClientActionSchema,
  ClientReplySchema,
  ClientAbortSchema,
  ClientFrameSchema,
  isBlocking,
  isTierC,
  parseClientFrame,
  parseServerFrame,
  formatPath,
  orThrow,
  safeParseClientFrame,
  safeParseServerEnvelope,
  safeParseServerFrame,
  type RequiredMethod,
  type BlockingMethod,
  type ServerFrame,
  type ClientAction,
  type ClientReply,
  type ClientAbort,
  type ClientFrame,
  type ParseOutcome,
  type WireIssue,
} from './envelope.ts';

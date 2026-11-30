/*
 * Tier B — the 19 methods that carry entity references.
 *
 * Wave 6 lane F (`docs/spikes/itoclient.md`, "Tier B — carry entity
 * references. Needs an id scheme, which Forge already has. 21 methods."), plus
 * `setWeaklySelectable`, which Wave 19 lane B added, plus `setHighlighted`,
 * which Wave 22 lane L added — see below for both. The
 * id scheme is `refs.ts`; this file is the transcription, with argument types
 * from `ProtocolMethod.java` and parameter names from `IGuiGame` /
 * `IGameController`.
 *
 * Sixteen are server→client (ten of them blocking) and three are
 * client→server. Together with Tier A's three, the blocking set is the 13 lane
 * F re-derived independently from `RemoteClientGuiGame`'s `sendAndWait` call
 * sites.
 *
 * ## `setWeaklySelectable` is the set Forge offers at PRIORITY
 *
 * Lane F's 38 did not include it, and that omission is what made the board
 * invent its own affordance: `setSelectables` is sent only by the two SELECTION
 * inputs (`InputSelectTargets.java:68`, `InputSelectEntitiesFromList.java:57`),
 * so outside a selection the client had nothing to go on and offered every card
 * it held. Forge does publish the priority-time answer — it just publishes it
 * through this method (ProtocolMethod.java:71-72, sent by
 * `RemoteClientGuiGame.java:507-516`), computed by
 * `PlayerControllerHuman.pushActionableCards` (:1543-1601) from
 * `AvailableActions.collectActionable` at priority and from
 * `cardHasPlayableManaAbility` during payment, and bracketed by
 * `clearActionableCards()` on every such input's `onStop`.
 *
 * It is gated on `FPref.UI_SHOW_ACTIONABLE_HIGHLIGHTS`, which defaults to
 * `"false"` (ForgePreferences.java:100) — our bridge turns it on
 * (`games/magic/server/src/play/bridge/PlayBridge.java`).
 *
 * ## `setHighlighted` is the set an input has MARKED
 *
 * Wave 22 lane L. It is the third and last entity frame Forge uses to say
 * anything per-card outside a selection, and it was missing: the bridge
 * implemented `setSelectables` and `setWeaklySelectable` and dropped this one,
 * so an input that speaks only through it reached a seat as prose plus a
 * two-button bar and nothing to click. `InputLondonMulligan` is that input —
 * see the note on the client side in `games/magic/ui/src/play/live/match.ts`.
 *
 * Unlike the other two it is INCREMENTAL and two-way: Forge calls it with
 * `true` to mark entities and with `false` to unmark them, one call per
 * change, against a set the GUI keeps
 * (`AbstractGuiGame.java:322-337` holds a `Set<GameEntityView>` and
 * adds/removes). So the wire carries the boolean and the client folds, rather
 * than replacing a set the way `setSelectables` does.
 *
 * Its argument is `Iterable<GameEntityView>`, not `Iterable<CardView>`
 * (IGuiGame.java:265, ProtocolMethod.java:70) — `InputSelectManyBase.java:127`
 * and `InputSelectTargets.java:409` both pass a player through it — so the
 * wire uses `GameEntityRefSchema`, which is exactly CardView-or-PlayerView.
 *
 * ## Two places where the transcription is a decision, not a copy
 *
 * 1. **`sideboard` is not a reference.** It passes two `CardPool`s — cards the
 *    client has never seen, because sideboarding happens between games. It is
 *    the only non-mechanical method in the tier and it gets its own file,
 *    `sideboard.ts`, built on `@hadoku/deck`.
 *
 * 2. **`getChoices` and `order` are generic and carry a render function.**
 *    `<T>` has no wire type and `FSerializableFunction<T, String> display`
 *    cannot cross a socket. Both are projected onto `ChoiceOption`
 *    (`refs.ts`): a key, a pre-rendered label, and the entity the option stands
 *    for when it stands for one. The reply quotes keys back.
 *
 * ## `applyYieldUpdate` is here rather than in Tier A
 *
 * `YieldUpdate` is a sealed interface whose records embed `PlayerView`
 * (YieldUpdate.java:16-58), so it carries references. Its twelve arms are
 * transcribed below. Java's records have no tag field, so the wire adds one
 * (`update`); Java's maps are keyed by `PlayerView` and `FPref`, which are not
 * JSON object keys, so every map is an array of pairs.
 *
 * ## `sendYieldUpdate` is modelled, and is deliberately NOT in the census
 *
 * Wave 24 lane E. `sendYieldUpdate` — the client→server counterpart
 * (ProtocolMethod.java:101 `Mode.CLIENT, Void.TYPE, YieldUpdate.class`,
 * IGameController.java:84-86) — is how a client tells Forge what it wants to
 * stop for. It is the frame the whole yield model travels on, and until wave 24
 * it existed nowhere but this comment.
 *
 * `SendYieldUpdateSchema` is below, beside `ApplyYieldUpdateSchema`, over the
 * same `YieldUpdateSchema`. It is **not** in `TIER_B_METHODS` and **not** in
 * `TIER_B_CLIENT_FRAMES`, because `envelope.test.ts` pins the census, and
 * wave 24 lane E owns neither that file nor `examples.ts`, `index.ts` or
 * `envelope.ts`. Adding it to the union is four edits in three files this
 * lane may not make, so the schema lands here and the wiring is named as the
 * next wave's: `TIER_B_METHODS` 19→20, `TIER_B_CLIENT_FRAMES` 3→4,
 * `CLIENT_FRAME_EXAMPLES.sendYieldUpdate`, the `index.ts` re-export, and
 * `envelope.test.ts`'s three counts. It is not lane F's exclusion any more —
 * it is a file boundary, and the exclusion is recorded rather than quietly
 * widened.
 *
 * It is not a BROWSER frame either way: the server builds one, `triggerDecision`
 * arm only, for the bridge (`Match.setTriggerDecision`, the `forge:trigger-decision`
 * event), so `SendYieldUpdate` types that command and nothing a seat sends.
 */

import { POOL_COLORS } from '@hadoku/deck';
import { z } from 'zod';

import {
  AskSourceSchema,
  CardRefSchema,
  ChoiceOptionSchema,
  DelayedRevealSchema,
  GameEntityRefSchema,
  JavaByteSchema,
  PhaseTypeSchema,
  PlayerRefSchema,
  PrefKeySchema,
  SpellAbilityRefSchema,
  TriggerDecisionSchema,
  TriggerEventSchema,
  ZoneTypeSchema,
} from './refs.ts';
import { CardPoolSchema, DeckEntrySchema } from './sideboard.ts';

/** A mana pool's colours on the wire, WUBRG then colourless (`@hadoku/deck`'s `POOL_COLORS`). */
export const PoolColorSchema = z.enum(POOL_COLORS);

/** The 19 Tier B method names, in `ProtocolMethod` declaration order per direction. */
export const TIER_B_METHODS = [
  // Mode.SERVER
  'showPromptMessage',
  'updateButtons',
  'getAbilityToPlay',
  'assignCombatDamage',
  'assignGenericAmount',
  'confirm',
  'getChoices',
  'order',
  'sideboard',
  'chooseSingleEntityForEffect',
  'chooseEntitiesForEffect',
  'manipulateCardList',
  'setSelectables',
  'setHighlighted',
  'setWeaklySelectable',
  'applyYieldUpdate',
  // Mode.CLIENT
  'selectPlayer',
  'selectCard',
  'selectAbility',
] as const;

export type TierBMethod = (typeof TIER_B_METHODS)[number];

/* ── YieldUpdate — the sealed interface, arm by arm ──────────────────── */

/**
 * `YieldStateSnapshot` (YieldStateSnapshot.java:21-29).
 *
 * Its two `Map<String, TriggerDecision>` fields could be `z.record`, but
 * `Map<PlayerView, EnumSet<PhaseType>>` and `Map<FPref, String>` cannot —
 * a `PlayerView` is not a JSON key. All four are arrays of pairs so the shape
 * is one thing rather than two, and so an unknown key inside one of them is a
 * parse error under `strictObject` rather than a silently accepted entry.
 */
export const YieldStateSnapshotSchema = z.strictObject({
  cardYields: z.array(z.string()),
  abilityYields: z.array(z.string()),
  cardTriggerDecisions: z.array(
    z.strictObject({ key: z.string(), decision: TriggerDecisionSchema }),
  ),
  abilityTriggerDecisions: z.array(
    z.strictObject({ key: z.string(), decision: TriggerDecisionSchema }),
  ),
  autoYieldsDisabled: z.boolean(),
  autoTriggersDisabled: z.boolean(),
  skipPhases: z.array(
    z.strictObject({ player: PlayerRefSchema, phases: z.array(PhaseTypeSchema) }),
  ),
  prefOverrides: z.array(z.strictObject({ pref: PrefKeySchema, value: z.string() })),
});

/** `YieldUpdate` (YieldUpdate.java:16-58) — twelve permitted records, tagged. */
export const YieldUpdateSchema = z.discriminatedUnion('update', [
  z.strictObject({
    update: z.literal('setMarker'),
    phaseOwner: PlayerRefSchema,
    phase: PhaseTypeSchema,
    atOrPastAtClick: z.boolean(),
  }),
  z.strictObject({ update: z.literal('clearMarker'), player: PlayerRefSchema }),
  z.strictObject({
    update: z.literal('stackYield'),
    player: PlayerRefSchema,
    active: z.boolean(),
    respectsInterrupts: z.boolean(),
  }),
  z.strictObject({
    update: z.literal('setAutoPassUntilEndOfTurn'),
    player: PlayerRefSchema,
    active: z.boolean(),
  }),
  z.strictObject({
    update: z.literal('cardAutoYield'),
    cardKey: z.string(),
    active: z.boolean(),
  }),
  z.strictObject({
    update: z.literal('triggerDecision'),
    storageKey: z.string(),
    decision: TriggerDecisionSchema,
  }),
  z.strictObject({ update: z.literal('setDisableYields'), disabled: z.boolean() }),
  z.strictObject({ update: z.literal('setDisableTriggers'), disabled: z.boolean() }),
  z.strictObject({
    update: z.literal('skipPhase'),
    turnPlayer: PlayerRefSchema,
    phase: PhaseTypeSchema,
    skip: z.boolean(),
  }),
  z.strictObject({
    update: z.literal('setYieldPref'),
    pref: PrefKeySchema,
    value: z.string(),
  }),
  z.strictObject({ update: z.literal('seedFromClient'), snapshot: YieldStateSnapshotSchema }),
  z.strictObject({ update: z.literal('clearAbilityOrders') }),
]);

export type YieldUpdate = z.infer<typeof YieldUpdateSchema>;

/* ── Server → client, fire-and-forget (7) ────────────────────────────── */

/** `void showPromptMessage(PlayerView playerView, String message, CardView card)` — IGuiGame.java:77. */
export const ShowPromptMessageSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('showPromptMessage'),
  player: PlayerRefSchema,
  message: z.string(),
  card: CardRefSchema.nullable(),
  /**
   * Ours, wave 52 §S (B): the ability a Yes/No confirm belongs to — Forge's
   * `InputConfirm.sa`, read by the bridge while the game thread is parked on it.
   * A cost confirm (`HumanCostDecision` → `confirmPayment`) and an optional
   * trigger's confirm (`confirmTrigger`) both arrive with `card: null`, so the
   * message alone cannot tell them apart; the ability can. Absent on every other
   * prompt.
   *
   * `cost` is present, and true, on a confirm that asks to pay a part of the cost the ability
   * already has, as it is cast or activated: raised while `HumanCostDecision` decides that part
   * ("Sacrifice Black Lotus?" through `confirmPayment`, "Remove all counters?" on its own). Forge
   * asks an optional additional cost of a spell through the same input with the same ability on it
   * (`GameActionUtil.addExtraKeywordCost`: "Pay for Offspring? {B}"), and that one is a choice: the
   * bridge tells them apart by where Forge asks from (`SeatController.decidingCostOf`).
   *
   * `trigger` is present on an optional trigger's confirm only: `key` is the
   * storage key Forge keeps a remembered answer under (`AutoYieldStore.abilitySuffix`
   * of the wrapper's `yieldKey()`, per ability as Forge's default
   * `UI_AUTO_DECISION_MODE` keeps it), `name` the trigger's host card, `abilityId` the ability it
   * wraps (the one `targetAbility.abilityId` names while its targets are chosen).
   *
   * `search` is present on the "Search {player's} {zones}?" an optional hidden-zone ChangeZone asks
   * before its card choice (`PlayBridge.java`'s `optionalSearch`): the zones searched, whose they
   * are, and whether the card choice after a Yes lets the decider pick nothing.
   */
  confirmAbility: z
    .strictObject({
      hostCard: CardRefSchema,
      abilityId: z.number().int(),
      cost: z.literal(true).optional(),
      trigger: z.strictObject({ key: z.string().min(1), name: z.string(), abilityId: z.number().int().optional() }).optional(),
      search: z.strictObject({ origin: z.array(ZoneTypeSchema).min(1), player: PlayerRefSchema, mayChooseNothing: z.boolean() }).optional(),
    })
    .optional(),
  /**
   * Ours: the trigger or spell copy an open target selection is for (`PlayBridge.java`'s
   * `targetAbility`). `abilityId` is the targeted ability, the same one a "Do you want to …" confirm
   * names on resolution; `trigger` is shared by identical triggers of one card, or by the copies one
   * effect makes of one spell (storm); `more` counts those still to be asked for their targets
   * behind this one; `players` the players this selection accepts, read
   * while it is the open input (absent when unreadable). Absent on every other prompt.
   */
  targetAbility: z
    .strictObject({
      hostCard: CardRefSchema,
      abilityId: z.number().int(),
      trigger: z.string().min(1),
      more: z.number().int().nonnegative(),
      players: z.array(PlayerRefSchema).optional(),
    })
    .optional(),
  /**
   * Ours: what the open selection is choosing (`PlayBridge.java`'s `openSelection`), read while it is
   * the open input — `setSelectables` is sent before it is, so it cannot say. `targets` is true for a
   * target choice, false for any other pick (a cost's sacrifice or discard, a "choose a creature").
   * `aimed`, on a pick that pays for an ability whose targets are already chosen (a creature to tap or
   * a card to exile for a cost, picked after the targets), is what that ability is aimed at. `sacrifice`,
   * on a pick of what to sacrifice — a sacrifice cost of a spell the seat casts or an ability it
   * activates, or an edict it must obey (`PlayBridge.java`'s `sacrificeAsked`) — is the cards it may
   * sacrifice and how many it must. `offBattlefield` — AF397 — is, while `targets` is true, the cards
   * this target choice would send to a graveyard or exile if answered with them as it now stands
   * (`PlayBridge.java`'s `leavesBattlefield`): the ability's own API and params, never a card name —
   * `Destroy` always, `ChangeZone` only when its own `Destination` is `Graveyard` or `Exile`. Most
   * targeted abilities (a bounce, a tap, a counter added) do not set it. `keepOne` — AF397 — is the
   * legend rule's own ask (`ApiType.InternalLegendaryRule`, always offered through THIS selection on
   * our headless server, never the `chooseSingleEntityForEffect` RPC — see the field's own note in
   * `PlayBridge.java`): every legendary of the one name it is asking about, the opposite of
   * `sacrifice` in what answering it does (every card but the one picked goes, not the one picked).
   * Absent on every other prompt.
   */
  selection: z
    .strictObject({
      targets: z.boolean(),
      aimed: z.array(GameEntityRefSchema).optional(),
      sacrifice: z
        .strictObject({
          cards: z.array(CardRefSchema),
          min: z.number().int().nonnegative(),
          max: z.number().int().nonnegative(),
        })
        .optional(),
      offBattlefield: z
        .strictObject({
          cards: z.array(CardRefSchema),
        })
        .optional(),
      keepOne: z
        .strictObject({
          cards: z.array(CardRefSchema),
        })
        .optional(),
    })
    .optional(),
  /**
   * Ours: `message` split into the decision the input asks for (`question`) and the ability text
   * Forge wrote in front of it (`context`), found by the input's own `SpellAbility`
   * (`PlayBridge.java`'s `promptParts`). `input` is which input asked. Absent when the prompt holds
   * no ability text: a priority window, a mulligan, an input with no ability.
   */
  parts: z
    .strictObject({
      question: z.string().min(1),
      context: z.string().min(1),
      input: z.enum(['select', 'target', 'confirm', 'pay']),
    })
    .optional(),
  /**
   * Ours: on the Keep/Mulligan question, where every other player's opening hand stands
   * (`PlayBridge.java`'s `mulligansSoFar`): the mulligans each has taken, and `kept`, the cards in
   * the hand they kept, once they have. A player who has neither answered nor mulliganed is left
   * out. Absent on every other prompt.
   */
  mulligans: z
    .array(
      z.strictObject({
        player: PlayerRefSchema,
        mulligans: z.number().int().nonnegative(),
        kept: z.number().int().nonnegative().optional(),
      }),
    )
    .min(1)
    .optional(),
  /**
   * Ours: the colours in the seat's floating pool a press pays part of the open payment with
   * (`PlayBridge.java`'s `poolPays`), however many ways the pool pays it: {B} of {B}{B}{B} for
   * Doomsday's {B}{B}{B}. A press is Forge's own `useMana`. Absent when no payment is open or the
   * pool pays none of it.
   */
  poolPays: z.array(PoolColorSchema).min(1).optional(),
  /**
   * Ours: {@link poolPays} again, sent only when the pool pays the cost more than one way
   * (`PlayBridge.java`'s `poolHasChoice`): {R} or {G} for {1}. Spending it is then the player's —
   * the server never auto-pays over it — and the pool is highlighted.
   */
  poolChoice: z.array(PoolColorSchema).min(1).optional(),
  /**
   * Ours: a choice of exactly two colours, which Forge asks as a yes/no whose buttons are the
   * colours (`PlayBridge.java`'s `manaColorsAsked`): OK's colour, then Cancel's. The seat's mana ring
   * answers it. Absent for every other prompt.
   */
  manaColors: z.tuple([PoolColorSchema, PoolColorSchema]).optional(),
  /** Ours: {@link ManaMarksSchema}, with `manaColors`. */
  manaMarks: z.lazy(() => ManaMarksSchema).optional(),
});

/**
 * The prompt Forge shows a seat that pressed End Turn: it has passed priority for the rest of the
 * turn (or phase, or stack) and keeps only a Cancel live to take the yield back
 * (`AbstractGuiGame.java:598-604`, `lblYieldingUntilEndOfTurn` / `lblYieldingUntilPhaseFmt` /
 * `lblYieldingUntilStackClears`). Nothing waits on that seat while it shows.
 */
export const YIELDING = /^Yielding until /;

/**
 * `void updateButtons(PlayerView owner, String label1, String label2,
 * boolean enable1, boolean enable2, boolean focus1)` — IGuiGame.java:85.
 */
export const UpdateButtonsSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('updateButtons'),
  owner: PlayerRefSchema,
  label1: z.string(),
  label2: z.string(),
  enable1: z.boolean(),
  enable2: z.boolean(),
  focus1: z.boolean(),
  /**
   * Ours: why Forge would refuse button one if it were pressed now, in its own validator's words —
   * `CombatUtil.validateBlocks` while blocking, `validateAttackers` while attacking
   * (`PlayBridge.java`'s `buttonOneRefusal`). Forge enables that OK whatever the declaration is and
   * checks it only once pressed. Absent when the press would be taken.
   */
  refusal1: z.string().min(1).optional(),
  /**
   * Ours: how much of the owner's floating mana the end of the current step would take, by Forge's own
   * rules for emptying the pool (`PlayBridge.java`'s `manaLostAtStepEnd`): mana a card says stays
   * ("you don't lose this mana as steps and phases end", a colour kept, a pool that doesn't empty) is
   * not counted. Absent when none would be lost.
   */
  manaLost: z.number().int().positive().optional(),
});

/**
 * `void setSelectables(Iterable<CardView> cards, int min, int max)` — IGuiGame.java:272.
 *
 * `players` is the bridge's addition, not Forge's: Forge publishes cards only and
 * checks a player only once it is clicked (`InputSelectTargets.onPlayerSelected`).
 * The bridge runs those same checks for every player when the selection opens and
 * sends the ones that pass. Absent when the bridge could not tell (an input it does
 * not read): then every player stays offered, as before.
 */
export const SetSelectablesSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('setSelectables'),
  cards: z.array(CardRefSchema),
  min: z.number().int().nonnegative(),
  max: z.number().int().nonnegative(),
  players: z.array(PlayerRefSchema).optional(),
});

/**
 * `void setHighlighted(Iterable<GameEntityView> entities, boolean b)` —
 * IGuiGame.java:265, `ProtocolMethod.java:70`.
 *
 * The entities Forge's current input has MARKED. Incremental: `on: true` adds
 * them to the set the GUI keeps, `on: false` removes them
 * (`AbstractGuiGame.java:325-337`). The parameter is named `b` in Forge; the
 * wire calls it `on`, because `b` names nothing.
 *
 * An entity ref, not a card ref: a player can be highlighted
 * (`InputSelectManyBase.java:127`, `InputSelectTargets.java:409` both go
 * through `GameEntityView.get(ge)`).
 */
export const SetHighlightedSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('setHighlighted'),
  entities: z.array(GameEntityRefSchema),
  on: z.boolean(),
});

/**
 * `void setWeaklySelectable(Iterable<CardView> cards)` — IGuiGame.java:276.
 *
 * The cards Forge's CURRENT input will actually do something with. Unlike
 * `setSelectables` it carries no min/max: it is not a selection with a size,
 * it is "these are the cards that are worth clicking".
 *
 * Forge's own iterable is WEIGHTED — a card appears twice when the auto-tap
 * preview also names it (`AbstractGuiGame.java:385-394` counts into a
 * `Multiset`, and the desktop reads the count at `CardPanel.java:326`). The
 * wire keeps the list rather than a set, so the weighting survives if a client
 * ever wants it; our board only asks whether a card is in it.
 */
export const SetWeaklySelectableSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('setWeaklySelectable'),
  cards: z.array(CardRefSchema),
  /**
   * Ours, wave 52 §S: the offered cards with no non-mana play the seat can make
   * now — offered for their mana (a land, a Signet, a man-land whose animation it
   * cannot pay for). Read by the bridge off Forge's abilities and Forge's own
   * affordability test, never card text. Absent when the bridge could not read them.
   */
  manaOnly: z.array(CardRefSchema).optional(),
  /**
   * Ours, wave 52 §S (A): the offered permanents this seat controls with a
   * playable ability whose `ActivationPhases` restriction is met right now —
   * Augur of Skulls in its controller's upkeep. Battlefield only.
   */
  phaseRestricted: z.array(CardRefSchema).optional(),
  /**
   * Ours: the offered permanents this seat controls that are not a creature now and can make
   * themselves one — a man-land, a Vehicle's Crew — and could attack once they have. Battlefield only.
   */
  animates: z.array(CardRefSchema).optional(),
  /**
   * Ours: at another player's Beginning of Combat, the offered permanents this seat controls whose
   * playable ability taps a target creature and can target one of that player's would-be
   * attackers — a Master Decoy before the attack it stops. Battlefield only; empty elsewhere.
   */
  tappers: z.array(CardRefSchema).optional(),
  /**
   * Ours: how many creatures attack in the game's current combat, 0 outside one — read by the
   * bridge off the live game in the same window as the two facts above.
   */
  attackers: z.number().int().nonnegative().optional(),
  /**
   * Ours: each offered permanent of this seat's whose abilities give a choice (a colour, two mana
   * abilities, or at priority a non-mana ability beside its mana), with those abilities as a click's
   * `getAbilityToPlay` carries them (`PlayBridge.java`'s `manaRings`); a non-mana one the source
   * cannot take now is marked `withheld`. The seat draws the source's ring on the press, before
   * anything is sent.
   */
  manaRings: z.array(z.strictObject({ card: CardRefSchema, abilities: z.array(z.lazy(() => OfferedAbilitySchema)) })).optional(),
  /**
   * Ours: the cards this seat holds that an effect forbids it to cast (a
   * `CantBeCast` static — Reflector Mage's effect, Silence's), read by the
   * bridge the way Forge refuses the cast. `source` is the card that made the
   * effect; `duration` is Forge's own `Duration` word, counted from
   * `durationPlayer`, when the static is a temporary effect. Absent when the
   * bridge could not read them.
   */
  /**
   * Ours: this seat's hand cards held back by their cost alone — nothing on them can be taken now,
   * and a spell on them fails only the fork's `AvailableActions.canAfford` (the bridge's
   * `SeatController.heldBackByCost`). What makes "I don't have enough mana for that" true of a
   * click on one. Absent when the bridge could not read it for this window.
   */
  unaffordable: z.array(CardRefSchema).optional(),
  castForbidden: z
    .array(
      z.strictObject({
        card: CardRefSchema,
        source: z.string(),
        duration: z.string().optional(),
        durationPlayer: PlayerRefSchema.optional(),
      }),
    )
    .optional(),
  /**
   * Ours: what continuous effects change about the cards this seat holds, one
   * entry per changed card, the whole hand's list (a card that went back to
   * normal drops out). `cost` is the mana its spell would cost now and `printed`
   * what it costs unchanged, both `ManaCost.serialize`'d like a view's
   * `ManaCost`, with `costBy` naming the cards whose statics changed it
   * (Jace's Sanctum, Thalia). `grants` are the keywords it is given, each as
   * Forge writes it with the card whose static gives it: a flash it may be cast
   * with (Vedalken Orrery), or a keyword it would have once cast (Ral, Crackling
   * Wit's emblem's storm). Absent when the bridge could not read them.
   */
  heldChanges: z
    .array(
      z.strictObject({
        card: CardRefSchema,
        cost: z.string().optional(),
        printed: z.string().optional(),
        costBy: z.array(z.string()).optional(),
        grants: z.array(z.strictObject({ keyword: z.string().min(1), by: z.string() })).min(1).optional(),
      }),
    )
    .optional(),
});

/** `void applyYieldUpdate(YieldUpdate update)` — IGuiGame.java:310. */
export const ApplyYieldUpdateSchema = z.strictObject({
  kind: z.literal('notify'),
  method: z.literal('applyYieldUpdate'),
  update: YieldUpdateSchema,
});

/**
 * `void sendYieldUpdate(YieldUpdate update)` — IGameController.java:84-86,
 * `ProtocolMethod.java:101` (`Mode.CLIENT, Void.TYPE, YieldUpdate.class`).
 *
 * The client→server half of the yield model: the frame a browser sends to tell
 * Forge what it wants to stop for. An `act`, not an `ask` — `Mode.CLIENT`
 * methods return void by Forge's own rule, and `IGameController`'s default
 * implementation routes straight to `applyYieldUpdate` on the receiving
 * controller's `YieldController`.
 *
 * It carries exactly the same twelve-arm payload as its server→client
 * counterpart: the union is Forge's one sealed `YieldUpdate`, and a direction is
 * not a shape. Nothing on this side narrows it — `SeedFromClient` is the arm a
 * client sends and `ClearMarker` is one Forge sends back, but both are legal
 * both ways, and `YieldController.apply` no-ops on a variant it does not expect
 * rather than refusing it (`YieldController.java:359-393`).
 *
 * **Not in `TIER_B_METHODS` or `TIER_B_CLIENT_FRAMES`** — see the module header
 * for why, and for the five edits that put it there.
 */
export const SendYieldUpdateSchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('sendYieldUpdate'),
  update: YieldUpdateSchema,
});

export type SendYieldUpdate = z.infer<typeof SendYieldUpdateSchema>;

/* ── Server → client, blocking (10) ──────────────────────────────────── */

/** Mana letters as the bridge writes them: `WUBRG` and `C`, each colour once or repeated (`"CC"`). */
const ManaLettersSchema = z.string().regex(/^[WUBRGC]*$/);

/**
 * Ours, never Forge's: what an offered MANA ability makes and costs (`PlayBridge.java`'s
 * `manaFacts`), so the seat's mana ring draws every result at the click and answers Forge's colour
 * question that follows from the same pick. Exactly one of `makes` (a fixed result), `choose` (the
 * colours one is picked from, or split among when `combination`) and `reflects` (Forge asks for the
 * colours next).
 */
export const ManaFactsSchema = z.strictObject({
  makes: ManaLettersSchema.optional(),
  choose: ManaLettersSchema.optional(),
  reflects: z.literal(true).optional(),
  amount: z.number().int().nonnegative(),
  combination: z.literal(true).optional(),
  /** Mana paid first, in Forge's notation (`{1}`, `{W/U}`). */
  cost: z.string().min(1).optional(),
  life: z.number().int().positive().optional(),
  /** The counter type removed (`charge`, `mining`, `storage`). */
  counter: z.string().min(1).optional(),
  /** `self`, or the type of permanent sacrificed (`Creature`). */
  sacrifice: z.string().min(1).optional(),
  /** The type of permanent tapped (`Creature`). */
  tapType: z.string().min(1).optional(),
  /** Damage the source deals its controller for the tap. */
  damage: z.number().int().positive().optional(),
  spendOnly: z.enum(['creature', 'other']).optional(),
  /** Inside a payment: none of this ability's mana pays any part of what is owed (Forge's `isAnyPartPayableWith`). */
  paysNothing: z.literal(true).optional(),
});

export type ManaFacts = z.infer<typeof ManaFactsSchema>;

/**
 * Ours: the costs and rules of the mana ability the seat just chose, on the colour question Forge asks
 * next about it (`PlayBridge.java`'s `pickedManaMarks`): City of Brass's 1 damage on each colour.
 */
export const ManaMarksSchema = ManaFactsSchema.pick({ life: true, damage: true, cost: true, counter: true, sacrifice: true, tapType: true, spendOnly: true });

/**
 * An ability as `getAbilityToPlay` carries it: the ref, plus the label Forge's
 * own menu would show.
 *
 * Wave 19 lane B. The picker drew "ability #243" because the state channel
 * carries no `SpellAbilityView` objects at all — Tier C's object types are
 * 0–4, and a spell ability is none of them (`games/magic/ui/src/play/prompts/
 * lookup.ts`'s header records the finding). The label closes that: the bridge
 * sends `SpellAbilityView.toString()` (`SpellAbilityView.java:42-55` →
 * `toUnsuppressedString`), and the picker shows it instead of a number. For an
 * activated ability that is "cost then description" — `{1}, Sacrifice Pyrite
 * Spellbomb: Draw a card.` — but for a spell it is the description alone, so a
 * spell's cost rides beside it in `cost`. The braces stay Forge's notation on the wire; the UI
 * already says them in words (`lookup.ts` `plainRulesText`, because `{T}` is
 * a WotC mark).
 *
 * OPTIONAL, and on this offer's own shape rather than on `SpellAbilityRef`
 * itself, so an offer without labels — a bridge that predates this, the
 * committed fixtures — parses unchanged, and so a ref somewhere else
 * (`selectAbility`, an entity list) still carries identity only. The reply
 * echoes whatever it was offered; the bridge reads `kind` and `id` and
 * nothing else.
 */
export const OfferedAbilitySchema = z.strictObject({
  ...SpellAbilityRefSchema.shape,
  label: z.string().optional(),
  /**
   * Ours, never Forge's: the name of the face the ability is on, when an offer's abilities come from
   * more than one face — an adventure, a modal double-faced card, a split card (`PlayBridge.java`'s
   * `faceAbilities`). The seat draws those faces side by side to pick from.
   */
  face: z.string().optional(),
  /** Ours, never Forge's: this ability plays its card as a land (`PlayBridge.java`'s `landFacts`). */
  playsLand: z.literal(true).optional(),
  /**
   * Ours, never Forge's: what this SPELL costs to cast this way, in Forge's notation (`{3}{B}`,
   * `Pay 1 life, Exile a blue card from your hand`) — `PlayBridge.java`'s `spellCosts`. A spell's
   * label is its description alone, so two ways to cast one card (Baleful Mastery's {3}{B} and
   * {1}{B}) read alike without it. Absent on an ability that is not a spell: its label starts with
   * its cost already.
   */
  cost: z.string().min(1).optional(),
  mana: ManaFactsSchema.optional(),
  /**
   * Ours, and only on a `manaRings` entry's abilities: a non-mana ability the source cannot take now,
   * which the click's own offer will name as `withheld`. Drawn greyed; never a reply.
   */
  withheld: z.literal(true).optional(),
});

export type OfferedAbility = z.infer<typeof OfferedAbilitySchema>;

/**
 * Ours, never Forge's: an ability of the clicked permanent Forge left off an offer, because it cannot be
 * paid or activated now (`PlayBridge.java`'s `withheld`): a planeswalker's loyalty ability, with `at` its
 * place among the card's loyalty abilities, or a land's or another mana source's non-mana ability at
 * priority, with `at` its place among the card's abilities on the battlefield. Drawn greyed beside the
 * offered ones; never a reply.
 */
export const WithheldAbilitySchema = z.strictObject({
  ...SpellAbilityRefSchema.shape,
  label: z.string(),
  at: z.number().int().nonnegative(),
});

export type WithheldAbility = z.infer<typeof WithheldAbilitySchema>;

/**
 * `SpellAbilityView getAbilityToPlay(CardView hostCard,
 * List<SpellAbilityView> abilities, ITriggerEvent triggerEvent)` —
 * IGuiGame.java:147. Reply nullable: no ability chosen.
 */
export const GetAbilityToPlaySchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('getAbilityToPlay'),
  hostCard: CardRefSchema,
  abilities: z.array(OfferedAbilitySchema),
  triggerEvent: TriggerEventSchema.nullable(),
  /**
   * Ours, never Forge's: present when the host card is a land by its current types, with the
   * Forge zone it is in (`Hand`, `Battlefield`, …) — `PlayBridge.java`'s `landFacts`.
   */
  hostLand: z.strictObject({ zone: z.string().min(1) }).optional(),
  withheld: z.array(WithheldAbilitySchema).optional(),
});

export const GetAbilityToPlayReplySchema = OfferedAbilitySchema.nullable();

/**
 * `Map<CardView, Integer> assignCombatDamage(CardView attacker,
 * List<CardView> blockers, int damage, GameEntityView defender,
 * boolean overrideOrder, boolean maySkip)` — IGuiGame.java:149.
 *
 * `defender` is nullable: `PlayerControllerHuman.java:288` guards on
 * `defender != null`. The reply is Forge's `Map<CardView, Integer>` as an array
 * of pairs, for the reason every map here is one — a `CardView` is not a JSON
 * key.
 */
export const AssignCombatDamageSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('assignCombatDamage'),
  attacker: CardRefSchema,
  blockers: z.array(CardRefSchema),
  damage: z.number().int(),
  defender: GameEntityRefSchema.nullable(),
  overrideOrder: z.boolean(),
  maySkip: z.boolean(),
  /**
   * Forge's own combat facts, as its dialog reads them off the views (`VAssignCombatDamage`'s
   * constructor and `getDamageToKill`; the bridge's `combatFacts`): the damage that kills each
   * blocker, in `blockers` order (a planeswalker's loyalty, a battle's defense, 1 against
   * deathtouch); whether damage may go past them to the defender (trample, with a defender); and
   * whether the attacker may divide its damage as it chooses.
   */
  lethal: z.array(z.number().int().nonnegative()),
  trample: z.boolean(),
  divide: z.boolean(),
});

export const AssignCombatDamageReplySchema = z.array(
  z.strictObject({ target: CardRefSchema, amount: z.number().int() }),
);

/**
 * The `Object` key of `assignGenericAmount`'s map.
 *
 * IGuiGame.java:151: "The Object passed should be GameEntityView for most
 * case. Can be Byte for 'generate mana of any combination' effect". The mana
 * case is in fact a `MagicColor.Color` (`PlayerControllerHuman.specifyManaCombo`
 * — Fire-Lit Thicket's {R}{R}/{R}{G}/{G}{G}); the bridge sends its colour mask.
 * Two cases, so two arms, rather than an `unknown` that would accept the third
 * thing nobody meant to send.
 */
export const GenericAmountKeySchema = z.discriminatedUnion('target', [
  z.strictObject({ target: z.literal('entity'), ref: GameEntityRefSchema }),
  z.strictObject({ target: z.literal('manaColor'), color: JavaByteSchema }),
]);

const GenericAmountEntrySchema = z.strictObject({
  key: GenericAmountKeySchema,
  amount: z.number().int(),
});

/**
 * `Map<Object, Integer> assignGenericAmount(CardView effectSource,
 * Map<Object, Integer> target, int amount, boolean atLeastOne,
 * String amountLabel)` — IGuiGame.java:152.
 */
export const AssignGenericAmountSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('assignGenericAmount'),
  effectSource: CardRefSchema,
  target: z.array(GenericAmountEntrySchema),
  amount: z.number().int(),
  atLeastOne: z.boolean(),
  amountLabel: z.string(),
});

export const AssignGenericAmountReplySchema = z.array(GenericAmountEntrySchema);

/**
 * `boolean confirm(CardView c, String question, boolean defaultIsYes,
 * List<String> options)` — IGuiGame.java:179. The card is nullable; Forge's
 * two-argument default passes one through but callers pass null for a
 * cardless question.
 */
export const ConfirmSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('confirm'),
  card: CardRefSchema.nullable(),
  question: z.string(),
  defaultIsYes: z.boolean(),
  options: z.array(z.string()),
});

export const ConfirmReplySchema = z.boolean();

/**
 * Where an order's cards go: `zone`, at its `end`; and `first`, which way the
 * answer's first card lies from the others once they are there — `'top'`: it
 * is the highest of them. The card that ends up next to the rest of the zone
 * is the highest one when they go to the bottom, the lowest when they go on top.
 */
export const OrderDestinationSchema = z.strictObject({
  zone: z.enum(['library', 'graveyard', 'hand', 'exile', 'battlefield']),
  /** Absent for a zone with no ends (a hand, exile, the battlefield). */
  end: z.enum(['top', 'bottom']).optional(),
  first: z.enum(['top', 'bottom']).optional(),
  /** Whose zone, when it is not the asked seat's own (a fateseal's opponent's library). */
  owner: PlayerRefSchema.optional(),
});

/**
 * `<T> List<T> getChoices(String message, int min, int max, List<T> choices,
 * List<T> selected, FSerializableFunction<T, String> display)` —
 * IGuiGame.java:185. See the module header on the `<T>` and `display`
 * projection. The reply is the chosen options' keys.
 *
 * `names` is a card-name ask (`PlayerControllerHuman.chooseSingleCardFace`:
 * Forge's `CardFaceView`s, every face of every card a predicate lets through —
 * 33,659 for Cabal Therapy's "nonland"). It replaces `choices`, which is then
 * empty: each name is its own key, so the reply quotes the chosen name back.
 *
 * `modes` is ours, never Forge's: the bridge sets it on the first of a modal
 * spell's mode questions (`PlayBridge.java`'s `ModeCounts`). Forge asks one
 * mode per `getChoices` (`PlayerControllerHuman.chooseModeForAbility`); `min`
 * and `max` are the modes it will take in all, as `CharmEffect.makeChoices`
 * counted them, and `card` is the spell's own card. `repeat`: a mode may be
 * picked more than once (`CanRepeatModes`). `costs`: each choice's pawprints,
 * in `choices`' order (Season of Loss), and `max` is then the pawprints to
 * spend. The server shows the seat one question picking `min`..`max` (in
 * pawprints when costed) and answers Forge's later mode questions from that
 * reply (`games/magic/server/src/play/modes.ts`).
 *
 * `eachType` is ours too: the bridge sets it on the first card-type question of
 * a `RepeatEach` over card types whose every turn is one optional `ChooseCard`
 * (`PlayBridge.java`'s `eachTypeOf`; Atraxa, Grand Unifier). `cards` is every
 * card a turn could offer, each with the types (of `choices`) it could be
 * picked for; `chosen` is where picked cards go, `rest` where the others go,
 * `text` the ability's own words. The server asks it as one `order`
 * (`games/magic/server/src/play/each-type.ts`) and answers Forge's later type and card
 * questions from that one reply.
 *
 * `affordable` is ours too: on a number ask for a mana X (`PlayBridge.java`'s
 * `numberAsk`, which lists on past Forge's ten numbers and "Other…" entry),
 * the most X the seat can pay, by Forge's own payer.
 *
 * `staysVisible` is ours too, and only on a plain reveal (`min === max ===
 * -1`, `AbstractGuiGame.reveal`'s own shape — `PlayBridge.java`'s
 * `revealStaysAtLibraryTop`): whether every one of `choices` that currently
 * sits in a library will still be a known card at that library's visible top
 * once the resolving ability finishes, read directly off Forge's live state
 * (whose zone destination a `Dig`/`DigUntil`/`RearrangeTopOfLibrary` sends
 * these cards to), not off anything the wire has synced yet. `false` is how
 * Calibrated Blast's own reveal (`RevealedLibraryPosition$ -1`, the bottom)
 * is told apart from Courser of Kruphix's persistent "look at top" (AF403):
 * `games/magic/server/src/play/match.ts`'s `revealMustForceNotice` reads it to mark
 * the envelope `forceNotice` instead of trusting a reveal of cards about to
 * leave the board's only visible position for them. Absent when none of the
 * revealed cards sit in a library at all (a hand, a graveyard search) — the
 * client's own `drawsFaceUp` already has everything it needs there.
 */
export const GetChoicesSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('getChoices'),
  message: z.string(),
  min: z.number().int(),
  max: z.number().int(),
  choices: z.array(ChoiceOptionSchema),
  selected: z.array(z.string()),
  names: z.array(z.string()).optional(),
  modes: z
    .strictObject({
      min: z.number().int(),
      max: z.number().int(),
      card: CardRefSchema,
      repeat: z.literal(true).optional(),
      costs: z.array(z.number().int().positive()).optional(),
    })
    .optional(),
  eachType: z
    .strictObject({
      cards: z.array(z.strictObject({ card: CardRefSchema, name: z.string(), types: z.array(z.string().min(1)).min(1) })).min(1),
      chosen: OrderDestinationSchema,
      rest: OrderDestinationSchema,
      text: z.string().min(1).optional(),
    })
    .optional(),
  affordable: z.number().int().nonnegative().optional(),
  staysVisible: z.boolean().optional(),
  /**
   * Ours, on a plain reveal only: the resolving ability will ask this seat to choose from these cards next
   * (a `Reveal…YouChoose` discard: Thoughtseize, Duress — `PlayBridge.java`'s `revealChoiceFollows`).
   */
  choiceFollows: z.literal(true).optional(),
  /** Ours: the colour of each choice, in order, when the list is colours (`PlayBridge.java`'s `colorsOf`). */
  colors: z.array(PoolColorSchema).min(1).optional(),
  /** Ours: {@link ManaMarksSchema}, with `colors`. */
  manaMarks: z.lazy(() => ManaMarksSchema).optional(),
});

export const GetChoicesReplySchema = z.array(z.string());

/**
 * `<T> OrderResult<T> order(String title, String top, int remainingObjectsMin,
 * int remainingObjectsMax, List<T> sourceChoices, List<T> destChoices,
 * CardView referenceCard, boolean sideboardingMode,
 * boolean showRememberCheckbox)` — IGuiGame.java:234.
 *
 * `OrderResult` is a record, `record OrderResult<T>(List<T> ordered,
 * boolean rememberDecision)` (IGuiGame.java:41), so the reply is that pair with
 * `ordered` as keys.
 *
 * `destination` is ours, never Forge's: where the answer's cards go, read by
 * the bridge (`PlayBridge.java`'s `orderDestination`) from what Forge is
 * doing when it asks — Forge's own caption (`top`, "Closest to top") says only
 * how Forge reads the list, not whether the cards go on top of the library or
 * under it. Absent when the items are not cards moving into a library or a
 * graveyard (a damage order, a trigger order).
 *
 * `rest` is ours too: the server sets it on a scry or a surveil
 * (`games/magic/server/src/play/arrange.ts`), whose items left in `sourceChoices`
 * stay on top of the library in an order Forge asks for in a second `order`.
 * It is where that group goes, and the reply's `rest` is its order — the
 * server answers Forge's second question with it, so the player is asked once. *
 * `locked` is ours too: keys of cards the seat may look at and order with the
 * `rest` group but not move into the answer — a `Dig`'s looked-at cards its
 * `ChangeValid` lets through no further (`games/magic/server/src/play/arrange.ts`).
 *
 * `oneEach` is ours too: the answer holds at most one card of each `type`, a
 * card filling one type it is listed under (`keys`) — "for each card type, you
 * may put a card of that type" (`games/magic/server/src/play/each-type.ts`).
 *
 * `question` is ours too: the action the seat takes, in the card's own words,
 * for an order the server composed from another question (a `Dig`'s,
 * `arrange.ts`'s `digQuestion`). The sheet leads with it.
 */
export const OrderSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('order'),
  title: z.string(),
  top: z.string(),
  remainingObjectsMin: z.number().int(),
  remainingObjectsMax: z.number().int(),
  sourceChoices: z.array(ChoiceOptionSchema),
  destChoices: z.array(ChoiceOptionSchema),
  referenceCard: CardRefSchema.nullable(),
  sideboardingMode: z.boolean(),
  showRememberCheckbox: z.boolean(),
  destination: OrderDestinationSchema.optional(),
  rest: OrderDestinationSchema.optional(),
  locked: z.array(z.string()).optional(),
  oneEach: z.array(z.strictObject({ type: z.string().min(1), keys: z.array(z.string()) })).optional(),
  question: z.string().min(1).optional(),
});

export const OrderReplySchema = z.strictObject({
  ordered: z.array(z.string()),
  rememberDecision: z.boolean(),
  rest: z.array(z.string()).optional(),
});

/**
 * `List<PaperCard> sideboard(CardPool sideboard, CardPool main, String message)` —
 * IGuiGame.java:248. The one non-mechanical method in the tier; see
 * `sideboard.ts` for the pool model and for why the reply is the new MAINDECK
 * and why null is meaningful.
 */
export const SideboardSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('sideboard'),
  sideboard: CardPoolSchema,
  main: CardPoolSchema,
  message: z.string(),
});

export const SideboardReplySchema = z.array(DeckEntrySchema).nullable();

/**
 * `GameEntityView chooseSingleEntityForEffect(String title,
 * List<? extends GameEntityView> optionList, DelayedReveal delayedReveal,
 * boolean isOptional)` — IGuiGame.java:250. Reply nullable, which is what
 * `isOptional` buys.
 */
export const ChooseSingleEntityForEffectSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('chooseSingleEntityForEffect'),
  title: z.string(),
  optionList: z.array(GameEntityRefSchema),
  delayedReveal: DelayedRevealSchema.nullable(),
  isOptional: z.boolean(),
});

export const ChooseSingleEntityForEffectReplySchema = GameEntityRefSchema.nullable();

/**
 * `List<GameEntityView> chooseEntitiesForEffect(String title,
 * List<? extends GameEntityView> optionList, int min, int max,
 * DelayedReveal delayedReveal)` — IGuiGame.java:252.
 *
 * `dig` is ours, never Forge's: set by the bridge (`PlayBridge.java`'s
 * `digZones`) when a `Dig` is asking which of the cards it looked at go to its
 * first zone (`chosen`); the others go to `rest`. The server shows the seat one
 * prompt with both groups (`games/magic/server/src/play/arrange.ts`). `text` is the
 * `Dig`'s own written text (its `SpellDescription`, or its trigger's
 * description), absent when it has none.
 */
/**
 * A rule a SET chosen at once must meet (`ChooseEntitiesForEffectSchema`'s `rules`), ours, never
 * Forge's: set by the bridge (`PlayBridge.java`'s `searchRules`) from the choosing ability's own
 * parameters (a search, a card of each type, a dig). Forge asks again until the set meets every one
 * (`ChosenSet.meets` in the fork); the seat uses them to grey what would break one. Card ids are the
 * offered cards'.
 *
 * - `differentNames` / `differentManaValues` / `differentPowers` / `shareLandType`: `clash` lists the
 *   pairs of offered cards that may not both be chosen.
 * - `totalManaValue` / `totalPower`: the chosen cards' `values` total at most `atMost`.
 * - `cardTypes`: the chosen cards have at least `atLeast` card types among them, or none is chosen.
 * - `exactly`: none, or exactly `count`.
 * - `slots`: one card for each kind (`kinds` names them) — each chosen card holds a slot of its own
 *   among those it is listed in, so no card is chosen for nothing. With `fill` the slots are filled:
 *   `distinct` (a search, a reveal, a dig: each card is found once), as many slots held by different
 *   cards as any offered set could hold, so Dryad Arbor is Guided Passage's creature or its land; else
 *   every slot some card is listed in has a chosen card listed in it, so one card of two kinds answers
 *   both (an artifact creature as Cataclysm's artifact and creature, as its rulings allow).
 */
export const SearchRuleSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.enum(['differentNames', 'differentManaValues', 'differentPowers', 'shareLandType']),
    clash: z.array(z.tuple([z.number().int(), z.number().int()])),
  }),
  z.strictObject({
    kind: z.enum(['totalManaValue', 'totalPower']),
    atMost: z.number().int(),
    values: z.record(z.string(), z.number().int()),
  }),
  z.strictObject({
    kind: z.literal('cardTypes'),
    atLeast: z.number().int(),
    values: z.record(z.string(), z.array(z.string())),
  }),
  z.strictObject({ kind: z.literal('exactly'), count: z.number().int().positive() }),
  z.strictObject({
    kind: z.literal('slots'),
    slots: z.array(z.array(z.number().int())).min(1),
    /** Each slot's kind as the ability names it: a type (`Creature.YouOwn`, `Plains`), a power, a colour pair's letters. */
    kinds: z.array(z.string()),
    fill: z.boolean(),
    /** Each kind a different card (a search finds a card once); false where one permanent may answer every kind it is. */
    distinct: z.boolean(),
  }),
]);

export type SearchRule = z.infer<typeof SearchRuleSchema>;

export const ChooseEntitiesForEffectSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('chooseEntitiesForEffect'),
  title: z.string(),
  optionList: z.array(GameEntityRefSchema),
  min: z.number().int(),
  max: z.number().int(),
  delayedReveal: DelayedRevealSchema.nullable(),
  dig: z.strictObject({ chosen: OrderDestinationSchema, rest: OrderDestinationSchema, text: z.string().min(1).optional() }).optional(),
  rules: z.array(SearchRuleSchema).min(1).optional(),
});

export const ChooseEntitiesForEffectReplySchema = z.array(GameEntityRefSchema);

/**
 * `List<CardView> manipulateCardList(String title, Iterable<CardView> cards,
 * Iterable<CardView> manipulable, boolean toTop, boolean toBottom,
 * boolean toAnywhere)` — IGuiGame.java:255.
 */
export const ManipulateCardListSchema = z.strictObject({
  kind: z.literal('ask'),
  callId: z.string().min(1),
  source: AskSourceSchema.optional(),
  method: z.literal('manipulateCardList'),
  title: z.string(),
  cards: z.array(CardRefSchema),
  manipulable: z.array(CardRefSchema),
  toTop: z.boolean(),
  toBottom: z.boolean(),
  toAnywhere: z.boolean(),
});

export const ManipulateCardListReplySchema = z.array(CardRefSchema);

/* ── Client → server (3) ─────────────────────────────────────────────── */

/** `void selectPlayer(PlayerView playerView, ITriggerEvent triggerEvent)` — IGameController.java:34. */
export const SelectPlayerSchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('selectPlayer'),
  player: PlayerRefSchema,
  triggerEvent: TriggerEventSchema.nullable(),
  /** Ours: the same target for every identical trigger or spell copy still to ask (`targetAbility.more`). The server keeps it; Forge never sees it. */
  sameTarget: z.literal(true).optional(),
});

/**
 * `boolean selectCard(CardView cardView, List<CardView> otherCardViewsToSelect,
 * ITriggerEvent triggerEvent)` — IGameController.java:36.
 *
 * The interface returns `boolean`, but `ProtocolMethod` declares this one
 * `Void.TYPE` (ProtocolMethod.java:90) and CLIENT return values are not checked
 * (ProtocolMethod.java:134-136). So it is an action on the wire, not an ask,
 * and a bridge that waited for a boolean here would wait forever.
 */
export const SelectCardSchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('selectCard'),
  card: CardRefSchema,
  otherCardViewsToSelect: z.array(CardRefSchema),
  triggerEvent: TriggerEventSchema.nullable(),
  /** Ours: as `selectPlayer`'s. */
  sameTarget: z.literal(true).optional(),
  /**
   * Ours: the click answers a selection (Brainstorm's "up to 2 cards"), so the bridge applies it to
   * that selection or not at all — never to whatever input Forge opens next (`PlayBridge.java`'s
   * `MatchContext.selectionClicks`). Forge never sees it.
   */
  forSelection: z.literal(true).optional(),
});

/** `void selectAbility(SpellAbilityView sa)` — IGameController.java:38. */
export const SelectAbilitySchema = z.strictObject({
  kind: z.literal('act'),
  method: z.literal('selectAbility'),
  ability: SpellAbilityRefSchema,
});

/* ── The tier, assembled ─────────────────────────────────────────────── */

/** The 16 server→client Tier B frames. */
export const TIER_B_SERVER_FRAMES = [
  ShowPromptMessageSchema,
  UpdateButtonsSchema,
  GetAbilityToPlaySchema,
  AssignCombatDamageSchema,
  AssignGenericAmountSchema,
  ConfirmSchema,
  GetChoicesSchema,
  OrderSchema,
  SideboardSchema,
  ChooseSingleEntityForEffectSchema,
  ChooseEntitiesForEffectSchema,
  ManipulateCardListSchema,
  SetSelectablesSchema,
  SetHighlightedSchema,
  SetWeaklySelectableSchema,
  ApplyYieldUpdateSchema,
] as const;

/** The 3 client→server Tier B frames. */
export const TIER_B_CLIENT_FRAMES = [
  SelectPlayerSchema,
  SelectCardSchema,
  SelectAbilitySchema,
] as const;

/** Reply payloads for the ten blocking Tier B methods, keyed by method. */
export const TIER_B_REPLIES = {
  getAbilityToPlay: GetAbilityToPlayReplySchema,
  assignCombatDamage: AssignCombatDamageReplySchema,
  assignGenericAmount: AssignGenericAmountReplySchema,
  confirm: ConfirmReplySchema,
  getChoices: GetChoicesReplySchema,
  order: OrderReplySchema,
  sideboard: SideboardReplySchema,
  chooseSingleEntityForEffect: ChooseSingleEntityForEffectReplySchema,
  chooseEntitiesForEffect: ChooseEntitiesForEffectReplySchema,
  manipulateCardList: ManipulateCardListReplySchema,
} as const;

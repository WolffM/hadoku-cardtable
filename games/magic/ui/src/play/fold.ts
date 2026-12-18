/*
 * Fold a stream of Tier C packets into one state — the browser's copy of
 * Forge's client-side tracker.
 *
 * The rules are Forge's own, read from `NetworkGuiGame.applyDelta`
 * (`forge-gui/.../gamemodes/net/NetworkGuiGame.java`), and applied by forge-wire's
 * `applyPacket`, as the server's projector applies them:
 *
 *   1. **`newObjects` REPLACE.** An entry for an object that already exists
 *      clears its property bag and starts again — a `CardView` is replaced by
 *      a new instance (a card that changes zones is a new object in the
 *      engine), and every other type is cleared and reused.
 *   2. **`objectDeltas` MERGE** into an existing object, property by property.
 *   3. **`null` means "back to the default"**, not "unknown":
 *      `TrackableObject.set` removes the key when the value is null. So a null
 *      in a delta deletes the property here, and the reader falls back to the
 *      type's default.
 *   4. **A delta for an object the client never saw is skipped**, exactly as
 *      Forge logs `NOT FOUND for delta application` and moves on. It is not
 *      created from the delta: a delta is a partial bag and would produce an
 *      object with most of its properties missing.
 *
 * `foldPackets` is pure: packets in, a fresh map out. `applyPacket` folds one more
 * packet onto a fold in progress, which is how a live match keeps its state.
 * Nothing here knows what a battlefield is — that is `adapter.ts`.
 */

import { applyPacket as applyWirePacket, type AbilityCosts, type KeywordSources, type PendingTriggers, type PrintedTypes, type StateSiblings, type WaitingEffects } from '@hadoku/forge-wire';

import { isAnnotationKey, type WireObject, type WirePacket } from './wire.ts';

/** Every object the client knows about, by delta key. */
export type WireState = ReadonlyMap<string, WireObject>;

/** A packet with the bridge's state facts beside it (`games/magic/packages/forge-wire`'s `StateSiblingsSchema`), each replacing the last folded. */
export interface FoldablePacket extends WirePacket, StateSiblings {}

/** A permanent's printed card, as `printedTypes` names it: its type line, and whether it is a token. */
export interface PrintedCard {
  readonly type: PrintedTypes[number][1];
  readonly token: boolean;
}

export interface FoldResult {
  state: WireState;
  /** The last packet's `seq` — the cursor a live source resumes from. */
  seq: number;
  /** Deltas addressed to objects never created (rule 4). Counted, not hidden. */
  skippedDeltas: number;
  /**
   * The latest `stackTargetSpells` snapshot folded, as a `fromId → toId` map.
   * It is a full snapshot every time it is sent (never a delta of pairs), so
   * folding it is "replace, when present" — the same rule `newObjects` gets,
   * not `objectDeltas`'s merge. A packet that does not carry the field at all
   * (every packet before this wave, or one built by hand in a test) leaves
   * whatever was already folded untouched; empty before any packet ever
   * carries it.
   */
  stackTargetSpells: ReadonlyMap<number, number>;
  /** The latest `stackTriggeredBy` snapshot folded, as a `stackItemId → card ids` map — replaced when present. */
  stackTriggeredBy: ReadonlyMap<number, readonly number[]>;
  /** The latest `pendingTriggers` snapshot folded — replaced when present, as `stackTargetSpells` is. */
  pendingTriggers: PendingTriggers;
  /** The latest `waitingEffects` snapshot folded — replaced when present, as `stackTargetSpells` is. */
  waitingEffects: WaitingEffects;
  /** The latest `tokenSources` snapshot folded, as a `tokenId → sourceId` map — replaced when present. */
  tokenSources: ReadonlyMap<number, number>;
  /** The latest `keywordSources` snapshot folded, `[cardId, keyword, sourceId]` rows — replaced when present. */
  keywordSources: KeywordSources;
  /** The latest `effectSources` snapshot folded, as an `effectId → sourceId` map — replaced when present. */
  effectSources: ReadonlyMap<number, number>;
  /** The latest `cantBlock` snapshot folded, as a set of card ids — replaced when present. */
  cantBlock: ReadonlySet<number>;
  /** The latest `canBlock` snapshot folded, as an `attackerId → the creatures that may block it` map — replaced when present. */
  canBlock: ReadonlyMap<number, ReadonlySet<number>>;
  /** The latest `printedTypes` snapshot folded, as a `cardId → printed card` map — replaced when present. */
  printedTypes: ReadonlyMap<number, PrintedCard>;
  /** The latest `printedPT` snapshot folded, as a `cardId → printed power and toughness` map — replaced when present. */
  printedPT: ReadonlyMap<number, { power: number; toughness: number }>;
  /**
   * The latest `lifePaying` snapshot folded, as a `playerId → life` map — replaced when present: life committed to an
   * open payment that Forge takes only when the whole cost is paid, drawn off the player's life now.
   */
  lifePaying: ReadonlyMap<number, number>;
  /** The latest `conditionMet` snapshot folded, as a set of card ids — replaced when present: in every zone the board draws, the cards whose condition works there. */
  conditionMet: ReadonlySet<number>;
  /** The latest `abilityCosts` snapshot folded, as a `cardId → its changed ability costs` map — replaced when present. */
  abilityCosts: ReadonlyMap<number, AbilityCosts[number]['costs']>;
}

/** A fold in progress: `FoldResult` with its state open to {@link applyPacket}. */
export type Fold = Omit<FoldResult, 'state'> & { state: Map<string, WireObject> };

/** The bridge's facts a fold keeps beside its state, each replaced whole when a packet carries it. */
export type SideTables = Omit<FoldResult, 'state' | 'seq' | 'skippedDeltas'>;

/** Every side table as it is before any packet carries it. */
function emptySideTables(): SideTables {
  return {
    stackTargetSpells: new Map(),
    stackTriggeredBy: new Map(),
    pendingTriggers: [],
    waitingEffects: [],
    tokenSources: new Map(),
    keywordSources: [],
    effectSources: new Map(),
    cantBlock: new Set(),
    canBlock: new Map(),
    printedTypes: new Map(),
    printedPT: new Map(),
    lifePaying: new Map(),
    conditionMet: new Set(),
    abilityCosts: new Map(),
  };
}

/** The side tables' names, read off their empty values: a new table is added there, and everything that copies them follows. */
export const SIDE_TABLE_KEYS = Object.keys(emptySideTables()) as readonly (keyof SideTables)[];

/** `fold`'s side tables, as they stand: what a held fold and the adapter take of a live match. */
export function sideTables(fold: SideTables): SideTables {
  return Object.fromEntries(SIDE_TABLE_KEYS.map((key) => [key, fold[key]])) as unknown as SideTables;
}

/** Nothing folded yet. */
export function emptyFold(): Fold {
  return { state: new Map(), seq: 0, skippedDeltas: 0, ...emptySideTables() };
}

/**
 * Fold one packet into `fold`, in place. An object the packet does not name keeps its identity, and so
 * does every side table it does not carry: a live source folds each new packet onto what it holds.
 */
export function applyPacket(fold: Fold, packet: FoldablePacket): void {
  if (packet.stackTargetSpells !== undefined) fold.stackTargetSpells = new Map(packet.stackTargetSpells);
  if (packet.stackTriggeredBy !== undefined) {
    const by = new Map<number, number[]>();
    for (const [item, card] of packet.stackTriggeredBy) by.set(item, [...(by.get(item) ?? []), card]);
    fold.stackTriggeredBy = by;
  }
  if (packet.pendingTriggers !== undefined) fold.pendingTriggers = packet.pendingTriggers;
  if (packet.waitingEffects !== undefined) fold.waitingEffects = packet.waitingEffects;
  if (packet.tokenSources !== undefined) fold.tokenSources = new Map(packet.tokenSources);
  if (packet.keywordSources !== undefined) fold.keywordSources = packet.keywordSources;
  if (packet.effectSources !== undefined) fold.effectSources = new Map(packet.effectSources);
  if (packet.cantBlock !== undefined) fold.cantBlock = new Set(packet.cantBlock);
  if (packet.canBlock !== undefined) fold.canBlock = new Map(packet.canBlock.map(([attacker, blockers]) => [attacker, new Set(blockers)]));
  if (packet.printedTypes !== undefined) fold.printedTypes = new Map(packet.printedTypes.map(([id, type, token]) => [id, { type, token }]));
  if (packet.printedPT !== undefined) fold.printedPT = new Map(packet.printedPT.map(([id, power, toughness]) => [id, { power, toughness }]));
  if (packet.lifePaying !== undefined) fold.lifePaying = new Map(packet.lifePaying);
  if (packet.conditionMet !== undefined) fold.conditionMet = new Set(packet.conditionMet);
  if (packet.abilityCosts !== undefined) fold.abilityCosts = new Map(packet.abilityCosts.map((row) => [row.card, row.costs]));
  applyWirePacket(fold.state, packet, {
    skipKey: isAnnotationKey,
    onUnknownDelta: () => {
      fold.skippedDeltas += 1;
    },
  });
  fold.seq = packet.seq;
}

export function foldPackets(packets: readonly FoldablePacket[]): FoldResult {
  const fold = emptyFold();
  for (const packet of packets) applyPacket(fold, packet);
  return fold;
}

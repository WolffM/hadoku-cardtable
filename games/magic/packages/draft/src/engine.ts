/*
 * The cube draft engine.
 *
 * Pure and transport-free: no sockets, no room, no `socket.io`, no
 * `@wolffm/rooms-server`. State plus an action gives new state plus events. The
 * only thing it imports from the room layer is `@wolffm/rooms-protocol`, which
 * is dependency-free data — see "Seats are not ours" below.
 *
 * ## Why a cube draft needs so little of Forge
 *
 * O2 settled that this is reimplemented in TypeScript rather than reusing
 * Forge's `limited/`, and the reason is visible in the shape of this file. The
 * "accumulated correctness" that makes Forge's draft code valuable is
 * *set-booster collation* — rarity slots, foil rates, print sheets — and a cube
 * opens none of it. Across all 94 of Forge's own cube recipes, 91 are
 * `Booster: 15 Any` over a singleton list. A pack is a slice of a shuffled
 * array. There is no oracle to diff against because there is nothing subtle to
 * get wrong.
 *
 * ## Seats are not ours
 *
 * `SeatTable` comes from `@wolffm/rooms-protocol`, which models exactly what a
 * pod needs and whose own header cites this use case: *"in a draft the pack
 * passes left, then right, then left again."* It gives seat-id-as-ordering,
 * seats sticky across reconnect, `kind:'bot'` occupants, `padWithBots` with
 * deterministic positional ids, humans evicting bots, and — since 0.38.111 —
 * reservations with a per-room TTL, so a player who drops mid-draft does not
 * lose their seat to a waiting spectator. Re-deriving any of that here is how
 * the two drift apart.
 *
 * ## Rejections are values
 *
 * An out-of-turn pick, a card that is not in the pack, a pick after the draft
 * ends: all return `{ ok: false, reason }`. None throw. A draft is driven by
 * whatever arrives over a wire, and a wire delivers nonsense routinely; an
 * engine that throws on bad input makes every caller wrap every call.
 */

import {
  createSeatTable,
  occupiedSeats,
  padWithBots,
  seatParticipant,
  type SeatId,
  type SeatTable,
} from '@wolffm/rooms-protocol';
import type { DraftCard, DraftStep, PassDirection } from '@hadoku/shared';
import { meetsNeed, type DraftLogEntry, type DraftSeen, type DraftUse } from '@hadoku/shared';
import { actionsOf, HOOKS } from './actions/index.ts';
import { putPackLast, STEP_MARK, type Draft, type DraftAsk, type PackMark, type PickedEvent, type SeatEffect } from './actions/kit.ts';
import { derive, shuffle, type Rng } from './rng.ts';

/** One pick in {@link DraftState.pickLog}: a pick that took two cards logs both, at one pick number. */
export interface DraftPickEntry {
  cardId: string;
  /** 1-based: the pack number. */
  round: number;
  /** 1-based, within the round: the seat's pick count, as `roundPicks` counts it. */
  pick: number;
  /** How many cards the pack held when the pick was made, the picked card among them. */
  packLeft: number;
}

/** One seat's human occupant, as the caller describes it at creation. */
export interface HumanSeat {
  participantId: string;
  displayName: string;
  /** Their watchparty character, when they have one. */
  avatarId?: string;
  /**
   * The seat this human drafts from: a pod player's chosen place at the table,
   * which is what decides who they pass to and receive from. Absent, the first
   * free seat.
   */
  seat?: SeatId;
}

/** A bot seat as the caller describes it: a pod's AI persona. */
export interface BotSeat {
  name: string;
  avatarId?: string;
}

export interface DraftConfig {
  draftId: string;
  /**
   * The draft INCARNATION — see the envelope's `epoch`. Defaults to the seed,
   * which is right for a draft built once; a restore that replays a different
   * shuffle must pass a new one.
   */
  epoch?: string;
  seed: string;
  /**
   * Every round, already dealt — `[round][seat]`. `@hadoku/draft`'s own
   * `deal()` builds this from a `DraftPlan`; the engine no longer shuffles or
   * slices a pool itself (`docs/planning/draft-pools-plan.md`'s Design: "the
   * engine stops shuffling and slicing; it passes what it is given"). Not
   * mutated — `createDraft` copies each pack before handing it out.
   */
  packs: readonly (readonly DraftCard[])[][];
  /** `NumPlayers` from the recipe. */
  seatCount: number;
  /** How many rounds: `NumPacks`, or a format's packs. */
  packCount: number;
  /** `Booster: N Any`: every round's pack size, unless `rounds` says otherwise. */
  packSize: number;
  /**
   * Each round's pack size and its steps (a cube's format, `format.ts`), round by round. Absent, or
   * a round past its end: `packSize`, and `steps: null`, which is pick 1, pass.
   */
  rounds?: readonly { size: number; steps: readonly DraftStep[] | null }[];
  /** Humans, each in their `seat`, else in the first free seat. Remaining seats are filled with bots. */
  humans: readonly HumanSeat[];
  /** The bots as players, the first bot seat first: a name, and a character when it has one. A seat past the list is `Bot <seat>`. */
  bots?: readonly BotSeat[];
  /** How long a dropped player's seat is held. 0 disables (the package default). */
  reservationTtlMs?: number;
  /**
   * Packs dealt and never opened, by source (`deal.ts`'s `dealSpares`), and
   * each round's source: what a card that adds a booster to the draft adds.
   */
  spares?: Readonly<Record<string, readonly (readonly DraftCard[])[]>>;
  roundSources?: readonly (string | null)[];
}

/**
 * What the engine knows about a pack beside its cards: an id that follows it round the table, who
 * passed it, and, in a round with steps, the step it is at and how many cards of that step are done.
 * Steps belong to the pack, not the seat: they travel with it. Absent, the pack is at its first step.
 */
export interface PackMeta {
  id: number;
  from: SeatId | null;
  step?: number;
  done?: number;
}

export type DraftStatus = 'drafting' | 'complete';

export interface DraftState {
  readonly draftId: string;
  readonly epoch: string;
  readonly seed: string;
  readonly packCount: number;
  readonly packSize: number;
  readonly seatCount: number;
  /** Monotonic within the epoch. Bumped on every state change. */
  seq: number;
  /** 1-based. */
  packNumber: number;
  table: SeatTable;
  displayNames: Record<SeatId, string>;
  /** Each seat's watchparty character, beside its name; a seat without one has no entry. */
  avatarIds: Record<SeatId, string>;
  /**
   * The packs in front of each seat, oldest first. Index === SeatId. The head is
   * the pack the seat picks from; the rest wait behind it. A round deals one
   * pack to every seat, so a queue never holds more than `seatCount` packs: at
   * most `seatCount − 1` waiting.
   */
  queues: DraftCard[][][];
  /** How many picks each seat has made this round. Index === SeatId. */
  roundPicks: number[];
  /** How many cards each seat has drafted this round: a pick that took two counts two. Index === SeatId. */
  roundCards: number[];
  /** What each seat has taken, in pick order. Index === SeatId. */
  pools: DraftCard[][];
  /**
   * Every pick each seat made, as it was made: which card, in which round, at which pick, from a
   * pack of how many. Index === SeatId. `pools` is not this: a card's draft action can swap a card
   * out of a pool or take two at once, so a pool's order says nothing exact about when a card went.
   * The draft record (`history/`) reads it. A draft saved before it existed starts it empty, and one
   * saved mid-draft starts it partway, so a log whose first entry is not round 1's pick 1 is partial.
   */
  pickLog: DraftPickEntry[][];
  /**
   * The `cardId`s each seat drafted face up and still holds face up, in pick
   * order (`actions/`). Index === SeatId. Public, unlike the pool around them.
   */
  faceUp: string[][];
  /** `queues`' own shape, one entry a pack: its id and who passed it. */
  packMeta: PackMeta[][];
  /** The next id handed to a pack or an ask. */
  nextId: number;
  /** What each seat noted for a card name during the draft (Forge's `LimitedPlayer.noted`): the deck's `DraftNotes`. Index === SeatId. */
  notes: Record<string, string[]>[];
  /** What cards have done in public, in order. */
  log: DraftLogEntry[];
  /** What cards have shown each seat alone. Index === SeatId. */
  seen: DraftSeen[][];
  /** The questions open in front of seats. A seat with one picks nothing until it answers. */
  asks: DraftAsk[];
  /** What cards have left on each seat until spent. Index === SeatId. */
  effects: SeatEffect[][];
  /** What cards have left on packs as they passed. */
  packMarks: PackMark[];
  /** Packs dealt and never opened, by source; `roundSources[round]` names a round's. */
  spares: Record<string, DraftCard[][]>;
  roundSources: (string | null)[];
  /** The last pick is made and the families have been told (`FamilyHooks.finishing`); the draft completes once no ask is open. */
  finishing: boolean;
  /** Packs not yet opened, by round then seat. */
  rounds: DraftCard[][][];
  /** Each round's fresh pack size, by round. */
  roundSizes: number[];
  /** Each round's steps, by round; `null` is pick 1, pass. */
  roundSteps: (DraftStep[] | null)[];
  /** The cards each seat burned, in order: in no pool. Index === SeatId. */
  burned: DraftCard[][];
  status: DraftStatus;
}

export type PickRejection =
  | 'draft-complete'
  | 'unknown-seat'
  | 'empty-pack'
  | 'card-not-in-pack'
  | 'use-refused'
  | 'ask-open'
  | 'unknown-ask'
  | 'bad-answer'
  | 'wrong-step';

/**
 * What a pick may carry beside its card: the seat's own face-up cards used with it, a second card for
 * a use that grants one, and what the press meant (`as`): a keep or a burn. An act whose `as` is not
 * the pack's step is refused `wrong-step`; no `as` (a bot, the rope) does whatever the step is.
 */
export interface PickOptions {
  use?: readonly string[];
  extra?: string;
  as?: 'pick' | 'burn';
}

export type DraftEvent =
  | { type: 'picked'; seatId: SeatId; cardId: string; cardName: string }
  | { type: 'burned'; seatId: SeatId; cardId: string; cardName: string }
  | { type: 'answered'; seatId: SeatId; source: string; choice: string }
  | { type: 'used'; seatId: SeatId; cardName: string }
  | { type: 'pack-passed'; from: SeatId; to: SeatId; direction: PassDirection }
  | { type: 'round-started'; packNumber: number; direction: PassDirection }
  | { type: 'draft-complete' };

export type PickResult =
  | { ok: true; state: DraftState; events: DraftEvent[] }
  | { ok: false; reason: PickRejection; state: DraftState };

/** Odd rounds pass left, even rounds right. */
export function directionFor(packNumber: number): PassDirection {
  return packNumber % 2 === 1 ? 'left' : 'right';
}

/** Build a draft. Seats the humans, then pads the rest with bots. */
export function createDraft(config: DraftConfig): DraftState {
  const table = createSeatTable(config.seatCount, {
    reservationTtlMs: config.reservationTtlMs ?? 0,
  });

  const displayNames: Record<SeatId, string> = {};
  const avatarIds: Record<SeatId, string> = {};
  for (const human of config.humans) {
    // A chosen seat is the one they "last held": `seatParticipant` puts them
    // there, and a reconnect brings them back to it.
    if (human.seat !== undefined) table.remembered[human.participantId] = human.seat;
    const id = seatParticipant(table, human.participantId);
    if (id !== null) {
      displayNames[id] = human.displayName;
      if (human.avatarId !== undefined) avatarIds[id] = human.avatarId;
    }
  }
  // Bots take every seat the humans left. `padWithBots` clears and re-fills, so
  // the count is a target: seatCount minus the humans actually seated.
  const humansSeated = occupiedSeats(table).length;
  padWithBots(table, Math.max(0, config.seatCount - humansSeated));
  let bot = 0;
  for (const { id, occupant } of occupiedSeats(table)) {
    if (occupant.kind !== 'bot') continue;
    const persona = config.bots?.[bot++];
    displayNames[id] = persona?.name ?? `Bot ${id}`;
    if (persona?.avatarId !== undefined) avatarIds[id] = persona.avatarId;
  }

  // Copy each pack so the caller's own `DraftCard[][][]` — shared with
  // whatever built it, `@hadoku/draft`'s `deal()` included — is never mutated
  // through engine state.
  const rounds: DraftCard[][][] = config.packs.map((round) => round.map((pack) => pack.slice()));

  const state: DraftState = withDraftDefaults({
    draftId: config.draftId,
    epoch: config.epoch ?? config.seed,
    seed: config.seed,
    packCount: config.packCount,
    packSize: config.packSize,
    seatCount: config.seatCount,
    seq: 1,
    packNumber: 1,
    table,
    displayNames,
    avatarIds,
    queues: dealRound(rounds[0] ?? [], config.seatCount),
    roundPicks: new Array<number>(config.seatCount).fill(0),
    pools: Array.from({ length: config.seatCount }, () => []),
    rounds,
    status: 'drafting' as const,
    spares: Object.fromEntries(Object.entries(config.spares ?? {}).map(([key, packs]) => [key, packs.map((pack) => pack.slice())])),
    roundSources: [...(config.roundSources ?? [])],
    roundSizes: Array.from({ length: config.packCount }, (_, r) => config.rounds?.[r]?.size ?? config.packSize),
    roundSteps: Array.from({ length: config.packCount }, (_, r) => {
      const steps = config.rounds?.[r]?.steps ?? null;
      return steps === null ? null : steps.map((step) => ({ ...step }));
    }),
  });
  openRound(state, []);
  return state;
}

type ActionFields = Pick<
  DraftState,
  | 'faceUp'
  | 'packMeta'
  | 'nextId'
  | 'notes'
  | 'log'
  | 'seen'
  | 'asks'
  | 'effects'
  | 'packMarks'
  | 'spares'
  | 'roundSources'
  | 'finishing'
  | 'roundCards'
  | 'roundSizes'
  | 'roundSteps'
  | 'burned'
  | 'pickLog'
>;

/**
 * The fields cards' draft actions and formats keep, for a state that has none
 * of them yet: a draft being built, or one saved before they existed. A field
 * the state already has is kept.
 */
export function withDraftDefaults<
  S extends { seatCount: number; packCount: number; packSize: number; queues: DraftCard[][][]; roundPicks?: number[] } & Partial<ActionFields>,
>(state: S): S & ActionFields {
  const perSeat = <T>(make: () => T): T[] => Array.from({ length: state.seatCount }, make);
  let nextId = state.nextId ?? 1;
  const packMeta = state.packMeta ?? state.queues.map((q) => q.map(() => ({ id: nextId++, from: null })));
  return {
    ...state,
    faceUp: state.faceUp ?? perSeat(() => []),
    packMeta,
    nextId,
    notes: state.notes ?? perSeat(() => ({})),
    log: state.log ?? [],
    seen: state.seen ?? perSeat(() => []),
    asks: state.asks ?? [],
    effects: state.effects ?? perSeat(() => []),
    packMarks: state.packMarks ?? [],
    spares: state.spares ?? {},
    roundSources: state.roundSources ?? [],
    finishing: state.finishing ?? false,
    // A draft saved before cards were counted took one card a pick.
    roundCards: state.roundCards ?? state.roundPicks?.slice() ?? perSeat(() => 0),
    // A draft saved before formats dealt every round at one size, pick 1, pass.
    roundSizes: state.roundSizes ?? Array.from({ length: state.packCount }, () => state.packSize),
    roundSteps: state.roundSteps ?? Array.from({ length: state.packCount }, () => null),
    burned: state.burned ?? perSeat(() => []),
    pickLog: state.pickLog ?? perSeat(() => []),
  };
}

/** One round's packs, one in front of each seat (a seat dealt none starts with an empty queue). */
function dealRound(packs: readonly DraftCard[][], seatCount: number): DraftCard[][][] {
  return Array.from({ length: seatCount }, (_, s) => {
    const pack = packs[s];
    return pack === undefined || pack.length === 0 ? [] : [pack.slice()];
  });
}

/** The pack a seat picks from now: the head of its queue, or none. */
export function packOf(state: DraftState, seatId: SeatId): DraftCard[] {
  return state.queues[seatId]?.[0] ?? [];
}

/** How many packs wait behind the one a seat is picking from. Public: a count, never the cards. */
export function queueDepth(state: DraftState, seatId: SeatId): number {
  return Math.max(0, (state.queues[seatId]?.length ?? 0) - 1);
}

/** A round's fresh pack size (1-based round; the current one by default). */
export function roundSize(state: DraftState, packNumber: number = state.packNumber): number {
  return state.roundSizes[packNumber - 1] ?? state.packSize;
}

/** A round's steps (1-based round; the current one by default): `null` is pick 1, pass. */
function stepsOf(state: DraftState, packNumber: number = state.packNumber): readonly DraftStep[] | null {
  return state.roundSteps[packNumber - 1] ?? null;
}

/**
 * The cards each seat keeps in a round: a pack's keeps, walked through its steps (a step asking for
 * more than is left takes what is left, and steps that run out go on as pick 1, pass). Every seat
 * holds every place in a pack's journey once a round, so a seat keeps what one pack gives.
 */
export function picksPerRound(state: DraftState, packNumber: number = state.packNumber): number {
  const steps = stepsOf(state, packNumber);
  let left = roundSize(state, packNumber);
  if (steps === null) return left;
  let keeps = 0;
  for (const step of steps) {
    if (step.kind === 'pass') continue;
    const n = Math.min(step.n, left);
    left -= n;
    if (step.kind === 'pick') keeps += n;
  }
  return Math.max(1, keeps + left);
}

/** The seat's keep within the current round, 1-based: the one it makes next. */
export function pickNumberOf(state: DraftState, seatId: SeatId): number {
  return Math.min(picksPerRound(state), (state.roundPicks[seatId] ?? 0) + 1);
}

/** A step a seat acts on: keep or burn `n`, `done` of them made. */
export interface SeatStep {
  kind: 'pick' | 'burn';
  n: number;
  done: number;
}

/**
 * The step of the pack in front of a seat, in a round with steps: keep or burn, how many the pack can
 * still give, and how many are done. Null in a round with no steps, and with no pack in front of it.
 * Past its last step a pack is pick 1, pass.
 */
export function stepOf(state: DraftState, seatId: SeatId): SeatStep | null {
  const steps = stepsOf(state);
  const pack = packOf(state, seatId);
  const meta = state.packMeta[seatId]?.[0];
  if (steps === null || pack.length === 0 || meta === undefined) return null;
  const step = steps[meta.step ?? 0];
  if (step === undefined || step.kind === 'pass' || step.kind === 'burn-random') return { kind: 'pick', n: 1, done: 0 };
  const done = meta.done ?? 0;
  return { kind: step.kind, n: Math.min(step.n, done + pack.length), done };
}

/** The pod's pick: the slowest seat's, which is how far the whole table has got. */
export function podPickNumber(state: DraftState): number {
  if (state.seatCount === 0) return 1;
  return Math.min(...Array.from({ length: state.seatCount }, (_, s) => pickNumberOf(state, s)));
}

/** Seats holding a pack to pick from or a question to answer — each acts at its own pace. */
export function waitingOn(state: DraftState): SeatId[] {
  if (state.status === 'complete') return [];
  const out: SeatId[] = [];
  for (let s = 0; s < state.seatCount; s++) if (packOf(state, s).length > 0 || asksOf(state, s).length > 0) out.push(s);
  return out;
}

/** The questions open in front of a seat, oldest first. */
export function asksOf(state: DraftState, seatId: SeatId): DraftAsk[] {
  return state.asks.filter((a) => a.seatId === seatId);
}

/** The seat may not look at the pack in front of it: its pick is a random card of it. */
export function isBlind(state: DraftState, seatId: SeatId): boolean {
  return HOOKS.some((h) => h.blind?.(state, seatId) === true);
}

/**
 * How many cards the seat's time to act is measured by (`pick-timer.ts`): the
 * pack in front of it, or a whole pack's worth while a question is open.
 */
export function decisionSize(state: DraftState, seatId: SeatId): number {
  return asksOf(state, seatId).length > 0 ? roundSize(state) : packOf(state, seatId).length;
}

/** What tells one of a seat's decisions from its next: its pick, the pack's step, and the question open in front of it. */
export function decisionKey(state: DraftState, seatId: SeatId): string {
  const open = asksOf(state, seatId)[0];
  return `${state.packNumber}:${state.roundPicks[seatId] ?? 0}${stepKey(state, seatId)}${open === undefined ? '' : `:ask${open.id}`}`;
}

/** The pack's place in its steps, in a round that has them: every act on it is a decision of its own. */
function stepKey(state: DraftState, seatId: SeatId): string {
  const meta = state.packMeta[seatId]?.[0];
  if (stepsOf(state) === null || meta === undefined) return '';
  return `:p${meta.id}.${meta.step ?? 0}.${meta.done ?? 0}`;
}

/**
 * Whether a seat has nothing left to do in the draft: the draft is over, or it is the last round and
 * no pack in play will come to the seat for a keep or a burn, and no question is open in front of it.
 * Where a card redirects a pack (`FamilyHooks.passTo`) this cannot foresee it; such a draft says
 * `complete` itself.
 */
export function seatDone(state: DraftState, seatId: SeatId): boolean {
  if (state.status === 'complete') return true;
  if (state.packNumber < state.packCount || asksOf(state, seatId).length > 0) return false;
  for (let holder = 0; holder < state.seatCount; holder++) {
    const queue = state.queues[holder] ?? [];
    for (let i = 0; i < queue.length; i++) {
      if (actsOn(state, holder, queue[i]!.length, state.packMeta[holder]?.[i], seatId)) return false;
    }
  }
  return true;
}

/** Whether `seat` will act on a pack of `cards` now in front of `holder`, walking its steps from where it is. */
function actsOn(state: DraftState, holder: SeatId, cards: number, meta: PackMeta | undefined, seat: SeatId): boolean {
  const steps = stepsOf(state) ?? [];
  let at = meta?.step ?? 0;
  let done = meta?.done ?? 0;
  let left = cards;
  for (let guard = 0; left > 0 && guard < 10_000; guard++) {
    const step = steps[at];
    if (step === undefined) {
      // Pick 1, pass: every seat it reaches takes one.
      if (holder === seat) return true;
      left -= 1;
      holder = receiverOf(state, holder);
      continue;
    }
    at += 1;
    if (step.kind === 'pass') {
      holder = receiverOf(state, holder);
    } else if (step.kind === 'burn-random') {
      left -= Math.min(step.n, left);
    } else {
      if (holder === seat) return true;
      left -= Math.min(step.n - done, left);
    }
    done = 0;
  }
  return false;
}

/**
 * The seat's own face-up cards it can use now: with the pick in front of it, or
 * at any time. None while a question is open in front of it.
 */
export function usesOf(state: DraftState, seatId: SeatId): DraftUse[] {
  if (state.status === 'complete' || asksOf(state, seatId).length > 0) return [];
  const out: DraftUse[] = [];
  const picking = packOf(state, seatId).length > 0 && !isBlind(state, seatId);
  for (const holder of state.pools[seatId] ?? []) {
    if (!(state.faceUp[seatId] ?? []).includes(holder.cardId)) continue;
    const acts = actionsOf(holder.name);
    if (picking && acts.pickUse?.usable(state, seatId, holder) === true) {
      out.push({
        with: holder.cardId,
        name: holder.name,
        when: 'pick',
        ...(acts.pickUse.extra === true ? { extra: true } : {}),
        ...(acts.pickUse.needs === undefined ? {} : { needs: acts.pickUse.needs }),
      });
    }
    if (acts.nowUse?.usable(state, seatId, holder) === true) {
      const targets = acts.nowUse.targets?.(state, seatId);
      out.push({ with: holder.cardId, name: holder.name, when: 'now', ...(targets === undefined ? {} : { targets }) });
    }
  }
  return out;
}

/** The seat a pack goes to from `seatId` this round: left is seat s to s + 1. */
export function receiverOf(state: DraftState, seatId: SeatId): SeatId {
  const n = state.seatCount;
  return directionFor(state.packNumber) === 'left' ? (seatId + 1) % n : (seatId - 1 + n) % n;
}

/**
 * A private copy of the state for one act: handlers change it in place, and a
 * refused act throws it away. The seat table is shared, not copied: the room
 * holds the same one (`room/socket.ts`).
 */
function draftOf(state: DraftState): Draft {
  return { ...structuredClone({ ...state, table: null }), table: state.table };
}

/**
 * Apply one act on the pack in front of a seat: a keep, or a burn on a burn step.
 *
 * Passing is per seat, not per table: the picker takes a card from the head of
 * its queue and, once the pack's step says pass (with no steps, after every
 * pick), the rest of that pack joins the back of its neighbour's queue at once.
 * A burn step's act burns the card instead: it goes to no pool. A seat with nothing in front of it waits; nobody waits for the
 * slowest seat except the seat it passes to. A queue is first-in first-out, so
 * every seat still sees every pack in the same order a lock-step table would
 * deal it — only when changes.
 *
 * A card with a draft action (`actions/`) acts here: the seat's own face-up
 * cards named in `options.use` are used with the pick, a card drafted face up
 * or revealed is made public, and the card's own `drafted` handler runs.
 *
 * Returns a rejection value rather than throwing for every bad input. When the
 * pick empties the last pack of the round the next round opens with the
 * direction reversed, or the draft ends.
 */
export function pick(state: DraftState, seatId: SeatId, cardId: string, options: PickOptions = {}): PickResult {
  if (state.status === 'complete') return { ok: false, reason: 'draft-complete', state };
  if (!Number.isInteger(seatId) || seatId < 0 || seatId >= state.seatCount) {
    return { ok: false, reason: 'unknown-seat', state };
  }
  if (asksOf(state, seatId).length > 0) return { ok: false, reason: 'ask-open', state };
  if (packOf(state, seatId).length === 0) return { ok: false, reason: 'empty-pack', state };

  const step = stepOf(state, seatId);
  const kind = step?.kind ?? 'pick';
  if (options.as !== undefined && options.as !== kind) return { ok: false, reason: 'wrong-step', state };

  const d = draftOf(state);
  const pack = d.queues[seatId]![0]!;
  const meta = d.packMeta[seatId]![0]!;
  const blind = isBlind(d, seatId);
  // A card drafted at random is drafted alone: no face-up card is used with it and no second card is named.
  // A burn is never drafted: nothing is used with it.
  if ((blind || kind === 'burn') && ((options.use?.length ?? 0) > 0 || options.extra !== undefined)) return { ok: false, reason: 'use-refused', state };
  const card = blind
    ? pack[Math.floor(derive(d.seed, 'blind', seatId, d.packNumber, d.roundPicks[seatId] ?? 0, ...stepParts(meta, step)).next() * pack.length)]
    : pack.find((c) => c.cardId === cardId);
  if (card === undefined) return { ok: false, reason: 'card-not-in-pack', state };

  const rest = pack.filter((c) => c !== card);
  const events: DraftEvent[] = [];
  if (kind === 'burn') {
    (d.burned[seatId] ??= []).push(card);
    events.push({ type: 'burned', seatId, cardId: card.cardId, cardName: card.name });
    afterAct(d, seatId, rest, meta, 1, events);
    d.seq += 1;
    settle(d, events);
    return { ok: true, state: d, events };
  }

  const extra = options.extra === undefined ? undefined : rest.find((c) => c.cardId === options.extra);
  if (options.extra !== undefined && extra === undefined) return { ok: false, reason: 'use-refused', state };
  // A second card counts toward the step's keeps: a step with one left has no room for it.
  if (extra !== undefined && step !== null && step.n - step.done < 2) return { ok: false, reason: 'use-refused', state };
  const taken: DraftCard[] = [card];

  const useIds = [...new Set(options.use ?? [])];
  const together = (d.pools[seatId] ?? []).filter((c) => useIds.includes(c.cardId));
  for (const id of useIds) {
    const holder = together.find((c) => c.cardId === id);
    const use = holder === undefined ? undefined : actionsOf(holder.name).pickUse;
    if (holder === undefined || use === undefined || !(d.faceUp[seatId] ?? []).includes(id) || !use.usable(d, seatId, holder)) {
      return { ok: false, reason: 'use-refused', state };
    }
    if (!meetsNeed(card, use.needs)) return { ok: false, reason: 'use-refused', state };
    if (typeof use.apply(d, { seat: seatId, holder, card, extra, taken, rest, packId: meta.id, together }) === 'string') {
      return { ok: false, reason: 'use-refused', state };
    }
    events.push({ type: 'used', seatId, cardName: holder.name });
  }
  // A second card was named and no use took it.
  if (extra !== undefined && rest.includes(extra)) return { ok: false, reason: 'use-refused', state };

  d.pools[seatId] = [...(d.pools[seatId] ?? []), ...taken];
  d.roundPicks[seatId] = (d.roundPicks[seatId] ?? 0) + 1;
  const pickLog = (d.pickLog[seatId] ??= []);
  for (const c of taken) pickLog.push({ cardId: c.cardId, round: d.packNumber, pick: d.roundPicks[seatId], packLeft: pack.length });
  // Every card of the pack that did not stay in it was drafted, wherever a use then sent it.
  const drafted = pack.filter((c) => !rest.includes(c)).length;
  d.roundCards[seatId] = (d.roundCards[seatId] ?? 0) + drafted;
  for (const c of taken) {
    events.push({ type: 'picked', seatId, cardId: c.cardId, cardName: c.name });
    const acts = actionsOf(c.name);
    if (acts.faceUp === true) {
      (d.faceUp[seatId] ??= []).push(c.cardId);
      d.log.push({ n: d.log.length + 1, seatId, verb: 'drafted face up', cards: [c] });
    } else if (acts.reveal === true) {
      d.log.push({ n: d.log.length + 1, seatId, verb: 'revealed', cards: [c] });
    }
  }
  const picked: PickedEvent = { seat: seatId, card, from: meta.from, packId: meta.id, rest, taken };
  for (const hook of HOOKS) hook.picked?.(d, picked);
  for (const c of taken) actionsOf(c.name).drafted?.(d, { seat: seatId, card: c, from: meta.from, packId: meta.id, rest });

  afterAct(d, seatId, rest, meta, Math.max(1, drafted), events);
  d.seq += 1;
  settle(d, events);
  return { ok: true, state: d, events };
}

/** What keys a seeded choice to the act within a step, in a round with steps; nothing in a round without, so it draws as it always did. */
function stepParts(meta: PackMeta, step: SeatStep | null): number[] {
  return step === null ? [] : [meta.id, meta.step ?? 0, step.done];
}

/**
 * The act at the head of a seat's queue is made and `rest` is what is left of the pack. With no steps
 * the pack passes on at once (pick 1, pass). With steps it counts `count` cards toward its step: once
 * the step is done the pack moves to its next one, staying in front of the seat until a pass sends it
 * on (`runSteps`); past its last step it is pick 1, pass.
 */
function afterAct(d: Draft, seat: SeatId, rest: DraftCard[], meta: PackMeta, count: number, events: DraftEvent[]): void {
  d.queues[seat]!.shift();
  d.packMeta[seat]!.shift();
  const steps = stepsOf(d);
  if (steps === null) return passOn(d, seat, rest, meta.id, events);
  const at = meta.step ?? 0;
  const step = steps[at];
  if (step === undefined || step.kind === 'pass' || step.kind === 'burn-random') return passOn(d, seat, rest, meta.id, events, { step: at, done: 0 });
  if (rest.length === 0) return;
  const done = (meta.done ?? 0) + count;
  const next = done >= step.n ? { step: at + 1, done: 0 } : { step: at, done };
  d.queues[seat]!.unshift(rest);
  d.packMeta[seat]!.unshift({ ...meta, ...next });
  runSteps(d, meta.id, events);
}

/** Where a pack is: the seat whose queue holds it, and its place there. Null for a pack a card is holding, or one used up. */
function findPack(d: Draft, packId: number): { seat: SeatId; index: number } | null {
  for (let seat = 0; seat < d.seatCount; seat++) {
    const index = (d.packMeta[seat] ?? []).findIndex((m) => m.id === packId);
    if (index >= 0) return { seat, index };
  }
  return null;
}

/**
 * A pack's steps that need nobody, run from where it stands, wherever they take it: a pass sends it on,
 * and a random burn burns at once, before anyone sees the pack, credited to the seat holding it. Stops
 * at a keep or a burn, which wait for the seat in front of the pack, and at a pack used up.
 */
function runSteps(d: Draft, packId: number, events: DraftEvent[]): void {
  const steps = stepsOf(d);
  if (steps === null) return;
  for (let guard = 0; guard < 1000; guard++) {
    const where = findPack(d, packId);
    if (where === null) return;
    const { seat, index } = where;
    const cards = d.queues[seat]![index]!;
    const meta = d.packMeta[seat]![index]!;
    const at = meta.step ?? 0;
    const step = steps[at];
    if (cards.length === 0) {
      d.queues[seat]!.splice(index, 1);
      d.packMeta[seat]!.splice(index, 1);
      return;
    }
    if (step === undefined || step.kind === 'pick' || step.kind === 'burn') return;
    if (step.kind === 'burn-random') {
      const order = shuffle(cards, derive(d.seed, 'burn-random', packId, at));
      const gone = order.slice(0, step.n);
      for (const card of gone) {
        (d.burned[seat] ??= []).push(card);
        events.push({ type: 'burned', seatId: seat, cardId: card.cardId, cardName: card.name });
      }
      d.queues[seat]![index] = cards.filter((c) => !gone.includes(c));
      d.packMeta[seat]![index] = { ...meta, step: at + 1, done: 0 };
      continue;
    }
    d.queues[seat]!.splice(index, 1);
    d.packMeta[seat]!.splice(index, 1);
    passOn(d, seat, cards, packId, events, { step: at + 1, done: 0 });
  }
}

/** What is left of a pack goes to the next seat's queue, or wherever a card sends it, carrying its place in its steps. */
function passOn(d: Draft, from: SeatId, rest: DraftCard[], packId: number, events: DraftEvent[], at?: { step: number; done: number }): void {
  if (rest.length === 0) return;
  let to = receiverOf(d, from);
  for (const hook of HOOKS) to = hook.passTo?.(d, from, rest, to, packId) ?? to;
  // A card is holding the pack: it is in front of nobody for now. Its place in its steps waits with it.
  if (rest.length === 0) {
    if (at !== undefined) d.packMarks.push({ packId, kind: STEP_MARK, seat: from, data: at });
    return;
  }
  putPackLast(d, to, rest, from, packId, at);
  events.push({ type: 'pack-passed', from, to, direction: directionFor(d.packNumber) });
  if (at !== undefined) runSteps(d, packId, events);
}

/** Every pack of a round just opened runs the steps that need nobody (a random burn, a pass) before anyone sees it. */
function openRound(d: Draft, events: DraftEvent[]): void {
  if (stepsOf(d) === null) return;
  for (const id of d.packMeta.flatMap((metas) => metas.map((m) => m.id))) runSteps(d, id, events);
}

/**
 * After any act: a seat a card stops from drafting passes its packs on whole,
 * and once no seat holds a pack and no question is open the next round opens,
 * or the draft ends.
 *
 * A pack still being passed on whole when the loop's bound runs out has been
 * round the table with no seat able to draft from it (every seat it can reach
 * is stopped): what is left of it is drafted by nobody.
 */
function settle(d: Draft, events: DraftEvent[]): void {
  const stopped = (): SeatId | undefined =>
    Array.from({ length: d.seatCount }, (_, s) => s).find(
      (s) => (d.queues[s]?.[0]?.length ?? 0) > 0 && !d.asks.some((a) => a.seatId === s) && HOOKS.some((h) => h.skips?.(d, s) === true),
    );
  const bound = d.seatCount * roundSize(d) * 4;
  for (let passes = 0; ; passes++) {
    const seat = stopped();
    if (seat === undefined) break;
    const whole = d.queues[seat]!.shift()!;
    const meta = d.packMeta[seat]!.shift()!;
    if (passes >= bound) continue;
    for (const hook of HOOKS) hook.skipped?.(d, seat, whole);
    passOn(d, seat, whole, meta.id, events, stepsOf(d) === null ? undefined : { step: meta.step ?? 0, done: meta.done ?? 0 });
  }
  if (d.queues.some((q) => q.length > 0) || d.asks.length > 0) return;
  if (d.packNumber >= d.packCount && !d.finishing) {
    d.finishing = true;
    for (const hook of HOOKS) hook.finishing?.(d);
    if (d.asks.length > 0) return;
  }
  nextRound(d, events);
  // A round whose packs its own random burns used up before anyone saw them is over as it opens.
  if (d.status !== 'complete' && d.queues.every((q) => q.length === 0) && d.asks.length === 0) settle(d, events);
}

/**
 * Every pack of the round is empty: open the next round, or finish.
 *
 * Separate from `pick` because "the round ended" is a different fact from
 * "a card was taken", and both go on the event list in that order.
 */
function nextRound(d: Draft, events: DraftEvent[]): void {
  const nextPack = d.packNumber + 1;
  d.seq += 1;
  if (nextPack > d.packCount) {
    events.push({ type: 'draft-complete' });
    d.status = 'complete';
    return;
  }
  events.push({ type: 'round-started', packNumber: nextPack, direction: directionFor(nextPack) });
  d.packNumber = nextPack;
  d.queues = dealRound(d.rounds[nextPack - 1] ?? [], d.seatCount);
  d.packMeta = d.queues.map((q) => q.map(() => ({ id: d.nextId++, from: null })));
  d.roundPicks = new Array<number>(d.seatCount).fill(0);
  d.roundCards = new Array<number>(d.seatCount).fill(0);
  openRound(d, events);
}

/**
 * Answer a question a card asked the seat: one of the ask's own options, by
 * `key`, or one of its cards, by `cardId`.
 */
export function answer(state: DraftState, seatId: SeatId, askId: number, choice: string): PickResult {
  if (state.status === 'complete') return { ok: false, reason: 'draft-complete', state };
  const open = state.asks.find((a) => a.id === askId && a.seatId === seatId);
  if (open === undefined) return { ok: false, reason: 'unknown-ask', state };
  const allowed = [...(open.options ?? []).map((o) => o.key), ...(open.cards ?? []).map((c) => c.cardId)];
  if (!allowed.includes(choice)) return { ok: false, reason: 'bad-answer', state };

  const d = draftOf(state);
  const ask = d.asks.find((a) => a.id === askId)!;
  d.asks = d.asks.filter((a) => a !== ask);
  actionsOf(ask.source).answered?.(d, ask, choice);
  const events: DraftEvent[] = [{ type: 'answered', seatId, source: ask.source, choice }];
  d.seq += 1;
  settle(d, events);
  return { ok: true, state: d, events };
}

/** Every question open in front of a seat, answered as a bot or a run-out timer answers it (`DraftAsk.fallback`). */
export function answerDefaults(state: DraftState, seatId: SeatId): { state: DraftState; answered: number } {
  let current = state;
  let answered = 0;
  for (let guard = 0; guard < 64; guard++) {
    const open = asksOf(current, seatId)[0];
    if (open === undefined) break;
    const result = answer(current, seatId, open.id, open.fallback);
    if (!result.ok) break;
    current = result.state;
    answered += 1;
  }
  return { state: current, answered };
}

/** Use one of the seat's own face-up cards outside a pick (`CardActions.nowUse`). */
export function useNow(state: DraftState, seatId: SeatId, withCardId: string, target?: string): PickResult {
  if (state.status === 'complete') return { ok: false, reason: 'draft-complete', state };
  if (!Number.isInteger(seatId) || seatId < 0 || seatId >= state.seatCount) return { ok: false, reason: 'unknown-seat', state };
  if (asksOf(state, seatId).length > 0) return { ok: false, reason: 'ask-open', state };

  const d = draftOf(state);
  const holder = (d.pools[seatId] ?? []).find((c) => c.cardId === withCardId);
  const use = holder === undefined ? undefined : actionsOf(holder.name).nowUse;
  if (holder === undefined || use === undefined || !(d.faceUp[seatId] ?? []).includes(withCardId) || !use.usable(d, seatId, holder)) {
    return { ok: false, reason: 'use-refused', state };
  }
  const targets = use.targets?.(d, seatId);
  if (targets !== undefined && !targets.some((t) => t.key === target)) return { ok: false, reason: 'use-refused', state };
  if (typeof use.apply(d, { seat: seatId, holder, target }) === 'string') return { ok: false, reason: 'use-refused', state };
  const events: DraftEvent[] = [{ type: 'used', seatId, cardName: holder.name }];
  d.seq += 1;
  settle(d, events);
  return { ok: true, state: d, events };
}

/**
 * A draft saved before packs queued: one `packs[seat]` each, a `picked` list of
 * seats that had already taken a card from theirs, and one `pickNumber` for the
 * table. Read as queues: a seat that picked has already passed what was left,
 * so that pack waits behind its neighbour's own.
 */
export function fromLockstep(saved: DraftState | LockstepState): DraftState {
  if (!('packs' in saved) || 'queues' in saved) return saved as DraftState;
  const { packs, picked, pickNumber, ...rest } = saved;
  const base = { ...rest, queues: [], roundPicks: [] } as unknown as DraftState;
  const queues = packs.map((p, s) => (p.length > 0 && !picked.includes(s) ? [p.slice()] : []));
  packs.forEach((p, s) => {
    if (p.length > 0 && picked.includes(s)) queues[receiverOf(base, s)]!.push(p.slice());
  });
  const roundPicks = packs.map((_, s) => pickNumber - 1 + (picked.includes(s) ? 1 : 0));
  return withDraftDefaults({ ...base, queues, roundPicks });
}

/** The saved shape `fromLockstep` reads. */
export type LockstepState = Omit<DraftState, 'queues' | 'roundPicks'> & {
  packs: DraftCard[][];
  picked: SeatId[];
  pickNumber: number;
};

/**
 * The bot seat a player's AI opponent drafted: the seat across the table, or
 * the first bot seat when a person sits there. Null with no bot at the table.
 */
export function botSeatAcross(seat: SeatId, seatCount: number, isBot: (seat: SeatId) => boolean): SeatId | null {
  const across = (seat + Math.floor(seatCount / 2)) % seatCount;
  if (isBot(across)) return across;
  for (let s = 0; s < seatCount; s++) if (isBot(s)) return s;
  return null;
}

/** Whether a seat is held by a bot. */
export function isBotSeat(state: DraftState, seatId: SeatId): boolean {
  const seat = state.table.seats[seatId];
  return seat?.occupant?.kind === 'bot';
}

/** A per-(seat, pack, pick) generator, so bot choices never depend on call order or timing; in a round with steps, per act of the step too. */
export function botRng(state: DraftState, seatId: SeatId): Rng {
  const meta = state.packMeta[seatId]?.[0];
  const step = stepOf(state, seatId);
  return derive(state.seed, 'bot', seatId, state.packNumber, pickNumberOf(state, seatId), ...(meta === undefined ? [] : stepParts(meta, step)));
}

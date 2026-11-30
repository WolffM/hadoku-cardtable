/*
 * A format's steps, driven to the end (wave 134 decision 5): pick n, burn n, burn-random n and pass
 * belong to the pack and travel round the table with it.
 *
 * Bolt Cube's 2-player format is the case that matters: 8 packs of 8, each going pick 1, burn 1,
 * pass, pick 2, burn 2, pass, pick 1, burn-random 1. Each drafter keeps 4 a round (1 + 1 from its own
 * pack, 2 from the other's), 32 over the draft, and every pack loses 4 to burns.
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DraftCard, DraftPlan, DraftStep, PoolSource } from '@hadoku/shared';
import { createDraft, packOf, pick, waitingOn, type DraftState } from './engine.ts';
import { deal } from './deal.ts';
import { runBots } from './bot.ts';

function makePool(size: number): DraftCard[] {
  const colours = ['W', 'U', 'B', 'R', 'G'] as const;
  const rarities = ['common', 'uncommon', 'rare', 'mythic'] as const;
  return Array.from({ length: size }, (_, i) => ({
    cardId: `c${i}`,
    name: `Card ${i}`,
    manaCost: [String(i % 6), colours[i % 5] as string],
    manaValue: (i % 6) + 1,
    colors: [colours[i % 5]],
    typeLine: i % 3 === 0 ? 'Creature — Test' : 'Instant',
    oracleText: `Test card ${i}.`,
    setCode: 'TST',
    collectorNumber: String(i + 1),
    rarity: rarities[i % 4],
  })) as DraftCard[];
}

const SRC: PoolSource = { kind: 'cube', cubeId: 'steps' };
const PLAN: DraftPlan = { rounds: [SRC, SRC, SRC] };

const BOLT_STEPS: DraftStep[] = [
  { kind: 'pick', n: 1 },
  { kind: 'burn', n: 1 },
  { kind: 'pass' },
  { kind: 'pick', n: 2 },
  { kind: 'burn', n: 2 },
  { kind: 'pass' },
  { kind: 'pick', n: 1 },
  { kind: 'burn-random', n: 1 },
];

function draftOf(seed: string, seatCount: number, rounds: { size: number; steps: DraftStep[] | null }[], packSize = 15): DraftState {
  const toDeal = rounds.map((r) => ({ source: SRC, ...r }));
  const packs = deal(PLAN, () => makePool(540), seed, seatCount, toDeal);
  return createDraft({ draftId: `draft:${seed}`, seed, packs, seatCount, packCount: rounds.length, packSize, rounds, humans: [] });
}

const bolt = (seed = 'bolt'): DraftState => draftOf(seed, 2, Array.from({ length: 8 }, () => ({ size: 8, steps: BOLT_STEPS })));

/** Every seat holding a pack acts on its first card, in `order`, until the draft ends. No `as`: the step decides. */
function driveToEnd(start: DraftState, order: (seats: number[]) => number[] = (s) => s): DraftState {
  let state = start;
  for (let guard = 0; guard < 10_000 && state.status !== 'complete'; guard++) {
    const seats = order(waitingOn(state));
    if (seats.length === 0) throw new Error('nobody holds a pack and the draft is not complete');
    for (const seat of seats) {
      const card = packOf(state, seat)[0];
      if (card === undefined) continue;
      const result = pick(state, seat, card.cardId);
      if (!result.ok) throw new Error(`seat ${seat}: ${result.reason}`);
      state = result.state;
    }
  }
  return state;
}

/** The pack a dealt card came from: `deal()` stamps `#round:seat:slot` on every card. */
const packKey = (card: DraftCard): string => card.cardId.split('#')[1]!.split(':').slice(0, 2).join(':');

const ids = (cards: readonly DraftCard[]): string[] => cards.map((c) => c.cardId);

describe('Bolt Cube’s 2-player format: 8 packs of 8, pick, burn, pass', () => {
  it('each seat keeps 32, every pack loses 4 to burns, and nothing is left in any queue', () => {
    const done = driveToEnd(bolt());
    expect(done.pools.map((p) => p.length)).toEqual([32, 32]);
    expect(done.status).toBe('complete');
    expect(done.queues.every((q) => q.length === 0)).toBe(true);
    const burned = done.burned.flat();
    expect(burned).toHaveLength(64);
    const perPack = new Map<string, number>();
    for (const card of burned) perPack.set(packKey(card), (perPack.get(packKey(card)) ?? 0) + 1);
    expect(perPack.size).toBe(16);
    for (const count of perPack.values()) expect(count).toBe(4);
    // A burned card is in no pool, and every dealt card went to exactly one of the two.
    const kept = new Set(done.pools.flat().map((c) => c.cardId));
    for (const card of burned) expect(kept.has(card.cardId)).toBe(false);
    expect(kept.size + burned.length).toBe(2 * 8 * 8);
  });

  it('the opener keeps 1 + 1 of its own pack and 2 of the other’s, and burns as the steps say', () => {
    let state = bolt('one-round');
    const own0 = ids(packOf(state, 0));
    const own1 = ids(packOf(state, 1));
    // Seat 0: pick 1, then burn 1, from its own pack; it has not passed yet.
    state = expectOk(pick(state, 0, own0[0]!));
    expect(ids(packOf(state, 0))).toEqual(own0.slice(1));
    state = expectOk(pick(state, 0, own0[1]!));
    expect(ids(state.burned[0]!)).toEqual([own0[1]]);
    // Its pack has passed to seat 1, behind seat 1's own.
    expect(state.queues[1]!.map(ids)).toEqual([own1, own0.slice(2)]);
    expect(state.pools[0]!.map((c) => c.cardId)).toEqual([own0[0]]);
    // Round one: every seat's keeps are 4.
    while (state.packNumber === 1) {
      const seat = waitingOn(state)[0]!;
      state = expectOk(pick(state, seat, packOf(state, seat)[0]!.cardId));
    }
    expect(state.pools.map((p) => p.length)).toEqual([4, 4]);
    expect(state.burned.map((b) => b.length)).toEqual([4, 4]);
  });

  it('the same seed burns the same random cards, whatever order the seats act in', () => {
    const forward = driveToEnd(bolt('seeded'));
    const backward = driveToEnd(bolt('seeded'), (s) => [...s].reverse());
    expect(backward.burned.map(ids)).toEqual(forward.burned.map(ids));
    expect(backward.pools.map(ids)).toEqual(forward.pools.map(ids));
    const other = driveToEnd(bolt('another'));
    expect(other.burned.map(ids)).not.toEqual(forward.burned.map(ids));
  });

  it('bots draft it to the end too', () => {
    const done = runBots(bolt('bots')).state;
    expect(done.status).toBe('complete');
    expect(done.pools.map((p) => p.length)).toEqual([32, 32]);
    expect(done.burned.map((b) => b.length)).toEqual([32, 32]);
  });
});

describe('a format with no steps', () => {
  it('8 seats on 3 packs of 11 keep 33 each and burn nothing', () => {
    const done = driveToEnd(draftOf('eleven', 8, Array.from({ length: 3 }, () => ({ size: 11, steps: null }))));
    expect(done.status).toBe('complete');
    for (const pool of done.pools) expect(pool).toHaveLength(33);
    expect(done.burned.flat()).toEqual([]);
  });

  it('a steps: null pod drafts byte for byte as it did before steps existed', () => {
    // Pinned on the engine as it stood before steps (wave 134 A1): pools and seq, hand-driven and bot-driven.
    const fingerprint = (s: DraftState): string =>
      createHash('sha256')
        .update(JSON.stringify({ pools: s.pools.map(ids), seq: s.seq, faceUp: s.faceUp, log: s.log }))
        .digest('hex');
    const plain = (seed: string): DraftState => draftOf(seed, 8, Array.from({ length: 3 }, () => ({ size: 15, steps: null })));
    expect({ hand: fingerprint(driveToEnd(plain('null-steps'))), bots: fingerprint(runBots(plain('null-steps-bots')).state) }).toEqual({
      hand: '875e38cec53a3afbb76db7817d764ed18cd11f79f8a8a7df7d893b908c5fc571',
      bots: '7108a63dae2263d5ba0ce985b4ffc0b90e61605ba4cdafc92784013d32ba327b',
    });
  });
});

function expectOk(result: ReturnType<typeof pick>): DraftState {
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.state;
}

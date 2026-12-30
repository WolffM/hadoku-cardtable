import { describe, expect, it, vi } from 'vitest';

import type { Arrangement } from '../arrangement.ts';
import type { BoardCard } from '../board-view.ts';
import { boardFromFixture, PLAY_FIXTURES } from '../fixtures.ts';
import { actionsFor, arrivalGroups, CARD_ACTIONS, pilesOf, sameCardGroups, samePermanent, sameToken, sameTokensAs, stackGroups, withStacked, type CardActionContext } from './actions.ts';

const seed = boardFromFixture(PLAY_FIXTURES[0]!).players.find((p) => p.isViewer)!.battlefield.find((c) => c.id === 8)!;
const PLAYER = 1;

/** A plain 1/1 Soldier token; `over` is what sets this one apart. */
const soldier = (id: number, over: Partial<BoardCard> = {}): BoardCard => ({
  ...seed,
  id,
  card: { ...seed.card, name: 'Soldier', power: '1', toughness: '1' },
  token: true,
  tapped: false,
  damage: 0,
  summoningSick: false,
  counters: [],
  keywords: [],
  abilityText: null,
  attachedCardIds: [],
  attachedToId: null,
  hidden: false,
  ...over,
});
const goblin = (id: number): BoardCard => soldier(id, { card: { ...seed.card, name: 'Goblin', power: '1', toughness: '1' } });

describe('sameToken: Forge’s own rule for which tokens stack, tapped apart', () => {
  const a = soldier(1);
  it('the same token, damaged or not', () => {
    expect(sameToken(a, soldier(2))).toBe(true);
    expect(sameToken(a, soldier(2, { damage: 1 }))).toBe(true);
    expect(sameToken(a, soldier(2, { counters: [{ name: 'P1P1', count: 0 }] })), 'a counter at zero is no counter').toBe(true);
  });

  it.each<[string, Partial<BoardCard>]>([
    ['tapped (the operator, 2026-10-20)', { tapped: true }],
    ['another name', { card: { ...seed.card, name: 'Goblin', power: '1', toughness: '1' } }],
    ['another power and toughness', { card: { ...seed.card, name: 'Soldier', power: '2', toughness: '2' } }],
    ['a counter', { counters: [{ name: 'P1P1', count: 1 }] }],
    ['summoning sickness', { summoningSick: true }],
    ['another text', { abilityText: 'Flying' }],
    ['another keyword', { keywords: ['Haste'] }],
    ['an attachment on it', { attachedCardIds: [99] }],
    ['attached to something', { attachedToId: 99 }],
    ['not a token', { token: false }],
    ['a card this seat cannot see', { hidden: true }],
  ])('not the same: %s', (_, over) => {
    expect(sameToken(a, soldier(2, over))).toBe(false);
    expect(sameToken(soldier(2, over), a)).toBe(false);
  });

  it('collects the card and its twins in the battlefield’s order', () => {
    const field = [soldier(1), goblin(2), soldier(3), soldier(4, { counters: [{ name: 'P1P1', count: 1 }] }), soldier(5), soldier(6, { tapped: true })];
    expect(sameTokensAs(field[2]!, field).map((c) => c.id)).toEqual([1, 3, 5]);
  });
});

const ctxOf = (card: BoardCard | null, battlefield: readonly BoardCard[], piles: number[][]): CardActionContext => ({ card, battlefield, piles, stack: vi.fn() });
const stackAction = CARD_ACTIONS.find((a) => a.id === 'stack-same-tokens')!;
const stackAllAction = CARD_ACTIONS.find((a) => a.id === 'stack-same-cards')!;
/** The token action alone: these cases are about it, whatever else the menu lists. */
const tokenActionsFor = (ctx: CardActionContext) => actionsFor(ctx, [stackAction]);

describe('Stack all of the same tokens', () => {
  const field = [soldier(1), soldier(2), soldier(3), goblin(4)];
  it('is offered while the same tokens are in more than one pile', () => {
    expect(tokenActionsFor(ctxOf(field[0]!, field, [[1], [2], [3], [4]]))).toEqual([stackAction]);
    expect(tokenActionsFor(ctxOf(field[0]!, field, [[1, 2], [3], [4]]))).toEqual([stackAction]);
  });

  it('is not offered once they are one pile, nor on a token with no twin', () => {
    expect(tokenActionsFor(ctxOf(field[0]!, field, [[1, 2, 3], [4]]))).toEqual([]);
    expect(tokenActionsFor(ctxOf(field[3]!, field, [[1], [2], [3], [4]]))).toEqual([]);
  });

  it('gathers every twin onto the card it was opened on', () => {
    const ctx = ctxOf(field[1]!, field, [[1], [2], [3], [4]]);
    stackAction.run(ctx);
    expect(ctx.stack).toHaveBeenCalledWith([{ ids: [1, 2, 3], onto: 2 }]);
  });

  it('stacks the tapped and the untapped each into a pile of its own', () => {
    const mixed = [soldier(1), soldier(2, { tapped: true }), soldier(3), soldier(4, { tapped: true }), soldier(5)];
    const ctx = ctxOf(mixed[2]!, mixed, [[1], [2], [3], [4], [5]]);
    expect(stackGroups(ctx)).toEqual([
      { ids: [1, 3, 5], onto: 3 },
      { ids: [2, 4], onto: 2 },
    ]);
    // Only the state that is still split: the untapped are one pile already.
    expect(stackGroups(ctxOf(mixed[0]!, mixed, [[1, 3, 5], [2], [4]]))).toEqual([{ ids: [2, 4], onto: 2 }]);
    expect(tokenActionsFor(ctxOf(mixed[0]!, mixed, [[1, 3, 5], [2, 4]]))).toEqual([]);
  });

  it('is offered again once an untap splits a pile — not a one-shot', () => {
    // Two piles, one tapped and one untapped; then the untap step untaps them all.
    const piles = [[1, 3], [2, 4]];
    const tapped = [soldier(1), soldier(2, { tapped: true }), soldier(3), soldier(4, { tapped: true })];
    expect(tokenActionsFor(ctxOf(tapped[0]!, tapped, piles))).toEqual([]);
    const untapped = tapped.map((c) => ({ ...c, tapped: false }));
    const ctx = ctxOf(untapped[0]!, untapped, piles);
    expect(tokenActionsFor(ctx)).toEqual([stackAction]);
    stackAction.run(ctx);
    expect(ctx.stack).toHaveBeenCalledWith([{ ids: [1, 2, 3, 4], onto: 1 }]);
  });
});

describe('withStacked: the arrangement’s own stacking, every twin at once', () => {
  const field = [soldier(1), soldier(2), soldier(3), soldier(4), soldier(5), goblin(6)];
  const split: Arrangement = { [`${PLAYER}:front`]: [[1, 2], [3], [6], [4], [5]] };
  const all = [{ ids: [1, 2, 3, 4, 5], onto: 4 }];

  it('one pile, in the column of the pile it was gathered onto; nothing else moves', () => {
    const next = withStacked(field, PLAYER, split, all, 'single');
    expect(pilesOf(field, PLAYER, next, 'single')).toEqual([[6], [4, 1, 2, 3, 5]]);
    // The columns the Soldiers left stay columns — as any stack leaves them — so the Goblin keeps its own.
    expect(next[`${PLAYER}:front`]).toEqual([[], [], [6], [4, 1, 2, 3, 5]]);
  });

  it('keeps a pile already gathered, and changes nothing when there is nothing to gather', () => {
    const together: Arrangement = { [`${PLAYER}:front`]: [[1, 2, 3, 4, 5], [6]] };
    expect(withStacked(field, PLAYER, together, [{ ids: [1, 2, 3, 4, 5], onto: 1 }], 'single')).toBe(together);
  });

  it('works from the default grouping, where every token is its own pile, one group after another', () => {
    const next = withStacked(field, PLAYER, {}, [{ ids: [1, 3, 5], onto: 1 }, { ids: [2, 4], onto: 2 }], 'single');
    expect(pilesOf(field, PLAYER, next, 'single')).toEqual([[1, 3, 5], [2, 4], [6]]);
  });
});

/** A card, not a token: a Mountain unless `over` says otherwise. */
const mountain = (id: number, over: Partial<BoardCard> = {}): BoardCard =>
  soldier(id, { card: { ...seed.card, name: 'Mountain', power: undefined, toughness: undefined }, token: false, ...over });

describe('samePermanent: the token rule, for any permanent', () => {
  it('two untapped Mountains are the same; tapped, a counter or an attachment sets one apart', () => {
    expect(samePermanent(mountain(1), mountain(2))).toBe(true);
    expect(samePermanent(mountain(1), mountain(2, { tapped: true }))).toBe(false);
    expect(samePermanent(mountain(1), mountain(2, { counters: [{ name: 'ICE', count: 1 }] }))).toBe(false);
    expect(samePermanent(mountain(1), mountain(2, { attachedCardIds: [9] }))).toBe(false);
  });

  it('a token is never the same as a card of its name, and sameToken still wants tokens', () => {
    expect(samePermanent(soldier(1), soldier(2, { token: false }))).toBe(false);
    expect(sameToken(mountain(1), mountain(2))).toBe(false);
  });
});

describe('Stack all of the same cards', () => {
  const field = [mountain(1), soldier(2), mountain(3), mountain(4, { tapped: true }), soldier(5), goblin(6), mountain(7, { tapped: true })];

  it('is offered with no card under the pointer, and gathers every set of twins, tapped apart', () => {
    const ctx = ctxOf(null, field, [[1], [2], [3], [4], [5], [6], [7]]);
    expect(actionsFor(ctx)).toEqual([stackAllAction]);
    stackAllAction.run(ctx);
    expect(ctx.stack).toHaveBeenCalledWith([
      { ids: [1, 3], onto: 1 },
      { ids: [2, 5], onto: 2 },
      { ids: [4, 7], onto: 4 },
    ]);
  });

  it('gathers onto the pile that already holds the most of a set', () => {
    expect(sameCardGroups({ battlefield: field, piles: [[1, 3], [2], [6], [4, 7], [5]] })).toEqual([{ ids: [2, 5], onto: 2 }]);
    const lands = [mountain(1), mountain(2), mountain(3), mountain(4)];
    expect(sameCardGroups({ battlefield: lands, piles: [[1], [2, 3], [4]] })).toEqual([{ ids: [1, 2, 3, 4], onto: 2 }]);
  });

  it('is not offered once every set is one pile', () => {
    expect(actionsFor(ctxOf(null, field, [[1, 3], [2, 5], [4, 7], [6]]))).toEqual([]);
  });

  it('follows the token action on a token, which still gathers only its own', () => {
    expect(actionsFor(ctxOf(field[1]!, field, [[1], [2], [3], [4], [5], [6], [7]]))).toEqual([stackAction, stackAllAction]);
  });
});

describe('arrivalGroups: where an arrival goes while "Always stack the same cards" is on', () => {
  it('onto the pile of the first twin already there', () => {
    const field = [mountain(1), mountain(2), goblin(3), mountain(4)];
    expect(arrivalGroups([field[3]!], field, [[1, 2], [3], [4]])).toEqual([{ ids: [4], onto: 1 }]);
  });

  it('an arrival with no twin, or with only a tapped one, stays where it is', () => {
    const field = [mountain(1, { tapped: true }), goblin(2), mountain(3)];
    expect(arrivalGroups([field[2]!], field, [[1], [2], [3]])).toEqual([]);
    expect(arrivalGroups([field[1]!], field, [[1], [2], [3]])).toEqual([]);
  });

  it('three tokens made at once are one pile, on the first of them', () => {
    const field = [goblin(1), soldier(2), soldier(3), soldier(4)];
    expect(arrivalGroups(field.slice(1), field, [[1], [2], [3], [4]])).toEqual([
      { ids: [3], onto: 2 },
      { ids: [4], onto: 2 },
    ]);
  });
});

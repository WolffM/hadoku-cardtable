/**
 * The pending-pick state: what the table shows between clicking a card and the
 * server answering.
 *
 * The rejections are the interesting half. §B.3 says the engine rejects an
 * out-of-turn or unknown pick as a *value*, and these assert the client agrees
 * — a misclick must never throw and must never produce a state that claims a
 * card the payload did not offer.
 */

import { describe, expect, it } from 'vitest';
import { parseDraftView } from '@hadoku/shared';

import burnStep from './fixtures/seat0-burn-step.json';
import { loadFixtures, openingStream } from './fixtures.ts';
import {
  applyPayload,
  decidePayload,
  explainRejection,
  initialState,
  isAwaitingConfirmation,
  isDraftComplete,
  nextTable,
  pick,
  pickBlockedBy,
  useBlockedBy,
  visibleBurned,
  visiblePack,
  visiblePool,
} from './table.ts';
import { viewerSeat, type DraftView } from './types.ts';

const opening = () => initialState(openingStream()[0]);

describe('picking', () => {
  it('moves the clicked card out of the pack and into the pool', () => {
    const before = opening();
    expect(visiblePack(before)).toHaveLength(15);
    expect(visiblePool(before)).toHaveLength(0);

    const target = visiblePack(before)[3];
    const result = pick(before, target.cardId);
    if (!result.ok) throw new Error('a legal pick was rejected');

    expect(visiblePool(result.state)).toHaveLength(1);
    expect(visiblePool(result.state)[0].cardId).toBe(target.cardId);
    expect(isAwaitingConfirmation(result.state)).toBe(true);
  });

  it('a two-card pick shows both cards in the pool, and only with a card the view offers', () => {
    const view = structuredClone(openingStream()[0]);
    const seat = viewerSeat(view);
    if (!seat) throw new Error('expected a seat');
    seat.uses = [{ with: 'payer', name: 'Cogwork Librarian', when: 'pick', extra: true }];
    const before = initialState(view);
    const [a, b] = [seat.pack[0].cardId, seat.pack[1].cardId];

    const result = pick(before, a, { use: ['payer'], extra: b });
    if (!result.ok) throw new Error('a legal two-card pick was rejected');
    expect(visiblePool(result.state).map((c) => c.cardId)).toEqual([a, b]);
    expect(visiblePack(result.state)).toEqual([]);

    // The same card twice, a card not in the pack, and a use the view did not offer.
    expect(pick(before, a, { use: ['payer'], extra: a }).ok).toBe(false);
    expect(pick(before, a, { use: ['payer'], extra: 'elsewhere' }).ok).toBe(false);
    expect(pick(before, a, { use: ['other'], extra: b }).ok).toBe(false);
  });

  it('a use that needs a creature is refused here with any other card, alone or beside a use that needs nothing', () => {
    const view = structuredClone(openingStream()[0]);
    const seat = viewerSeat(view);
    if (!seat) throw new Error('expected a seat');
    seat.pack[0] = { ...seat.pack[0], typeLine: 'Legendary Creature — Human Knight' };
    seat.pack[1] = { ...seat.pack[1], typeLine: 'Instant' };
    seat.pack[2] = { ...seat.pack[2], typeLine: 'Enchantment — Aura // Creature — Spirit' };
    seat.uses = [
      { with: 'noter', name: 'Noble Banneret', when: 'pick', needs: 'creature' },
      { with: 'free', name: 'Smuggler Captain', when: 'pick' },
    ];
    const before = initialState(view);
    const [creature, instant, aura] = [seat.pack[0].cardId, seat.pack[1].cardId, seat.pack[2].cardId];

    expect(useBlockedBy(before, creature, ['noter', 'free'])).toBeNull();
    expect(pick(before, creature, { use: ['noter'] }).ok).toBe(true);
    expect(pick(before, instant, { use: ['noter'] })).toEqual({ ok: false, rejection: { reason: 'use-needs', need: 'creature' } });
    expect(pick(before, instant, { use: ['free', 'noter'] })).toEqual({ ok: false, rejection: { reason: 'use-needs', need: 'creature' } });
    // A creature by its front face only.
    expect(useBlockedBy(before, aura, ['noter'])).toEqual({ reason: 'use-needs', need: 'creature' });
    // Without that use, or with one that needs nothing, the same card is taken.
    expect(pick(before, instant).ok).toBe(true);
    expect(pick(before, instant, { use: ['free'] }).ok).toBe(true);
    expect(explainRejection({ reason: 'use-needs', need: 'creature' })).toBe('Not a creature card.');
  });

  it('nothing is picked while a card\'s question is open', () => {
    const view = structuredClone(openingStream()[0]);
    const seat = viewerSeat(view);
    if (!seat) throw new Error('expected a seat');
    seat.asks = [{ id: 1, source: 'Lore Seeker', title: 'Add a booster pack to the draft?', options: [{ key: 'yes', label: 'Yes' }] }];
    expect(pick(initialState(view), seat.pack[0].cardId)).toEqual({ ok: false, rejection: { reason: 'ask-open' } });
  });

  it('does not invent the next pack — it waits for one', () => {
    const result = pick(opening(), visiblePack(opening())[0].cardId);
    if (!result.ok) throw new Error('a legal pick was rejected');
    // 14 cards are left in that pack, but they are in front of the NEXT seat.
    expect(visiblePack(result.state)).toEqual([]);
  });

  it('leaves the authoritative payload untouched', () => {
    const before = opening();
    const result = pick(before, visiblePack(before)[0].cardId);
    if (!result.ok) throw new Error('a legal pick was rejected');
    expect(result.state.view).toBe(before.view);
    expect(viewerSeat(result.state.view)?.pool).toHaveLength(0);
  });

  it('rejects a card that is not in the pack, as a value', () => {
    const result = pick(opening(), 'draft:fx-open/c999');
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.rejection).toEqual({ reason: 'not-in-pack', cardId: 'draft:fx-open/c999' });
  });

  it('rejects a second pick while the first is in flight', () => {
    const first = pick(opening(), visiblePack(opening())[0].cardId);
    if (!first.ok) throw new Error('a legal pick was rejected');
    const second = pick(first.state, visiblePack(opening())[1].cardId);
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error('unreachable');
    expect(second.rejection.reason).toBe('already-picked');
  });

  it('rejects a pick from a seat that is not on the clock', () => {
    const view = openingStream()[2]; // waitingOn is [0, 2, 5]
    const notWaiting = { ...view, waitingOn: [2, 5] };
    const state = initialState(notWaiting);
    expect(pickBlockedBy(state)).toEqual({ reason: 'not-your-turn', seatId: 0 });
    const result = pick(state, visiblePack(state)[0].cardId);
    expect(result.ok).toBe(false);
  });

  it('rejects any pick from a spectator, and shows them nothing', () => {
    const spectator = loadFixtures().find((v) => v.viewer.kind === 'spectator');
    if (!spectator) throw new Error('expected a spectator fixture');
    const state = initialState(spectator);
    expect(visiblePack(state)).toEqual([]);
    expect(visiblePool(state)).toEqual([]);
    expect(pickBlockedBy(state)).toEqual({ reason: 'spectator' });
    expect(pick(state, 'anything').ok).toBe(false);
  });
});

describe('applying the next payload', () => {
  it('replaces the view wholesale and clears the pending pick', () => {
    const [first, second] = openingStream();
    const pending = pick(initialState(first), visiblePack(initialState(first))[5].cardId);
    if (!pending.ok) throw new Error('a legal pick was rejected');

    const next = applyPayload(pending.state, second);
    expect(next.view.seq).toBe(second.seq);
    expect(isAwaitingConfirmation(next)).toBe(false);
    expect(visiblePool(next)).toHaveLength(1);
    expect(visiblePack(next)).toHaveLength(14);
  });

  it('ignores a stale or replayed payload rather than applying it backwards', () => {
    const [first, second] = openingStream();
    const at2 = applyPayload(initialState(first), second);
    expect(applyPayload(at2, first)).toBe(at2);
    expect(applyPayload(at2, second)).toBe(at2);
  });

  it('switches outright when the draft id changes', () => {
    const [first] = openingStream();
    const other = loadFixtures().find((v) => v.draftId === 'draft:fx-mid');
    if (!other) throw new Error('expected an fx-mid fixture');
    const switched = applyPayload(initialState(first), other);
    expect(switched.view.draftId).toBe('draft:fx-mid');
  });
});

/*
 * The sequencing rules, which are `classifySeq`'s and not this file's.
 *
 * `applyPayload` used to be `if (next.seq <= state.view.seq) return state`, and
 * the first test below is the one that bug could never pass: a server restart
 * keeps the draft id and counts `seq` from 1 again, so a table holding seq 20
 * read every payload of the new incarnation as stale and froze for the rest of
 * the draft. That is precisely the case `epoch` was added to the envelope for
 * (`packages/shared/src/draft.ts`) and precisely our own P6 requirement.
 *
 * These assert the VERDICT as well as the state, because "the view changed" and
 * "the view changed for the right reason" are different facts and only the
 * second one survives a refactor.
 */
describe('classifySeq decides what the table does with a payload', () => {
  const restamp = (view: DraftView, epoch: string, seq: number): DraftView => ({
    ...view,
    epoch,
    seq,
  });

  it('ok — the next payload applies, and asks for nothing', () => {
    const [first, second] = openingStream();
    const decision = decidePayload(initialState(first), second);
    expect(decision.verdict).toBe('ok');
    expect(decision.applied).toBe(true);
    expect(decision.resync).toBe(false);
    expect(decision.state.view.seq).toBe(second.seq);
  });

  it('duplicate — dropped, and NEVER answered with a resync', () => {
    const [first, second] = openingStream();
    const at2 = initialState(second);
    for (const stale of [first, second]) {
      const decision = decidePayload(at2, stale);
      expect(decision.verdict).toBe('duplicate');
      expect(decision.applied).toBe(false);
      expect(decision.resync).toBe(false);
      // Same object, so React re-renders nothing either.
      expect(decision.state).toBe(at2);
    }
  });

  it('gap — dropped and resynced, the same answer the socket driver gives', () => {
    const [first] = openingStream();
    const ahead = restamp(first, first.epoch, first.seq + 8);
    const decision = decidePayload(initialState(first), ahead);
    expect(decision.verdict).toBe('gap');
    expect(decision.applied).toBe(false);
    expect(decision.resync).toBe(true);
    expect(decision.state.view.seq).toBe(first.seq);
  });

  // ── the bug ──────────────────────────────────────────────────────────
  it('epoch-change — a restarted server counting from 1 is NOT stale', () => {
    const [first] = openingStream();
    // The table is deep into a draft…
    const late = initialState(restamp(first, 'fx-epoch-1', 20));
    // …and the server restarts. Same draft id, new incarnation, seq 1.
    const reborn = restamp(first, 'fx-epoch-2', 1);

    const decision = decidePayload(late, reborn);
    expect(decision.verdict).toBe('epoch-change');
    // A seq comparison would have refused this and frozen the screen.
    expect(decision.applied).toBe(true);
    expect(decision.state.view.epoch).toBe('fx-epoch-2');
    expect(decision.state.view.seq).toBe(1);
    // And the caller is told to refetch, because one payload of a new
    // incarnation is not a baseline for the rest of it.
    expect(decision.resync).toBe(true);
  });

  it('applyPayload is decidePayload’s state, for callers with no transport', () => {
    const [first, second] = openingStream();
    const state = initialState(first);
    expect(applyPayload(state, second)).toEqual(decidePayload(state, second).state);
  });

  it('a different draft is not a sequencing question at all', () => {
    const [first] = openingStream();
    const other = loadFixtures().find((v) => v.draftId === 'draft:fx-mid');
    if (!other) throw new Error('expected an fx-mid fixture');
    const decision = decidePayload(initialState(first), other);
    expect(decision.verdict).toBe('other-draft');
    expect(decision.applied).toBe(true);
    expect(decision.resync).toBe(false);
  });
});

/*
 * "The draft is over" — the condition the deck view hangs off.
 */
describe('a finished draft', () => {
  const full = (base: DraftView): DraftView => {
    if (base.viewer.kind !== 'seat') throw new Error('expected a seat fixture');
    const template = base.viewer.pack[0] ?? base.viewer.pool[0];
    if (!template) throw new Error('expected at least one card');
    const pool = Array.from({ length: base.packCount * base.packSize }, (_, i) => ({
      ...template,
      cardId: `done-${i}`,
    }));
    return { ...base, viewer: { ...base.viewer, pack: [], pool } };
  };

  it('is not complete part-way through', () => {
    expect(isDraftComplete(initialState(openingStream()[0]))).toBe(false);
  });

  it('is not complete on a full pool the server has not called the end: a format burns, and a card may add picks', () => {
    const state = initialState(full(openingStream()[0]));
    expect(visiblePool(state)).toHaveLength(45);
    expect(isDraftComplete(state)).toBe(false);
  });

  it('takes the draft\'s own word when it carries one: a full pool with a question still open is not the end', () => {
    const open = full(openingStream()[0]);
    expect(isDraftComplete(initialState({ ...open, complete: false }))).toBe(false);
    expect(isDraftComplete(initialState({ ...openingStream()[0], complete: true }))).toBe(true);
  });

  it('a spectator is never complete — they have no pool to finish', () => {
    const spectator = loadFixtures().find((v) => v.viewer.kind === 'spectator');
    if (!spectator) throw new Error('expected a spectator fixture');
    expect(isDraftComplete(initialState(spectator))).toBe(false);
  });
});

describe('a pick in flight across a newer payload (nextTable)', () => {
  const picked = () => {
    const before = opening();
    const card = visiblePack(before)[3];
    const result = pick(before, card.cardId);
    if (!result.ok) throw new Error('a legal pick was rejected');
    return { state: result.state, card };
  };

  it('stays in flight while the newer payload still shows its card in the pack: the server answered someone else first', () => {
    const { state, card } = picked();
    const other = { ...structuredClone(state.view), seq: state.view.seq + 1 };
    const next = nextTable(state, other);
    expect(next.view.seq).toBe(other.seq);
    expect(next.pending?.cardId).toBe(card.cardId);
    expect(visiblePack(next)).toEqual([]);
    expect(pickBlockedBy(next)).toEqual({ reason: 'already-picked', cardId: card.cardId });
  });

  it('ends once the payload no longer shows the card in the pack, the pick taken', () => {
    const { state, card } = picked();
    const taken = structuredClone(state.view);
    const seat = viewerSeat(taken)!;
    seat.pack = seat.pack.filter((c) => c.cardId !== card.cardId);
    seat.pool = [...seat.pool, card];
    const next = nextTable(state, { ...taken, seq: taken.seq + 1 });
    expect(next.pending).toBeNull();
    expect(visiblePool(next).map((c) => c.cardId)).toEqual([card.cardId]);
  });

  it('ends on another draft or a new incarnation, and with no pick in flight is the payload itself', () => {
    const { state } = picked();
    expect(nextTable(state, { ...structuredClone(state.view), epoch: 'fx-reborn', seq: 1 }).pending).toBeNull();
    const other = loadFixtures().find((v) => v.draftId === 'draft:fx-mid')!;
    expect(nextTable(state, other).pending).toBeNull();
    const [, second] = openingStream();
    expect(nextTable(null, second)).toEqual(initialState(second));
    expect(nextTable(opening(), second)).toEqual(initialState(second));
  });
});

/* ── A format's burn step (wave 134) ─────────────────────────────────── */

describe('a burn step', () => {
  const burnView = (): DraftView => parseDraftView(burnStep, 'seat0-burn-step.json');
  const withStep = (step: { kind: 'pick' | 'burn'; n: number; done: number }): DraftView => {
    const view = burnView();
    if (view.viewer.kind !== 'seat') throw new Error('expected a seat fixture');
    return { ...view, viewer: { ...view.viewer, step } };
  };

  it('shows the seat its burned cards, apart from its pool', () => {
    const state = initialState(burnView());
    expect(visibleBurned(state)).toHaveLength(4);
    expect(visiblePool(state)).toHaveLength(5);
  });

  it('takes a burned card into the burn pile, never the pool', () => {
    const state = initialState(burnView());
    const card = visiblePack(state)[0]!;
    const result = pick(state, card.cardId);
    if (!result.ok) throw new Error('a legal burn was rejected');
    expect(visiblePool(result.state)).toHaveLength(5);
    expect(visibleBurned(result.state).map((c) => c.cardId)).toContain(card.cardId);
    expect(isAwaitingConfirmation(result.state)).toBe(true);
  });

  it('keeps a pick in the pool, and the pack in front of the seat while its step has more to take', () => {
    const state = initialState(withStep({ kind: 'pick', n: 2, done: 0 }));
    const card = visiblePack(state)[0]!;
    const result = pick(state, card.cardId);
    if (!result.ok) throw new Error('a legal pick was rejected');
    expect(visiblePool(result.state).map((c) => c.cardId)).toContain(card.cardId);
    expect(visibleBurned(result.state)).toHaveLength(4);
    expect(visiblePack(result.state)).toHaveLength(visiblePack(state).length - 1);
    expect(visiblePack(result.state).map((c) => c.cardId)).not.toContain(card.cardId);
  });

  it('gives the pack up once the act ends its step: what comes next is the server’s to say', () => {
    const state = initialState(withStep({ kind: 'burn', n: 2, done: 1 }));
    const result = pick(state, visiblePack(state)[0]!.cardId);
    if (!result.ok) throw new Error('a legal burn was rejected');
    expect(visiblePack(result.state)).toHaveLength(0);
  });

  it('shows a watcher the watched seat’s burn pile', () => {
    const view = burnView();
    if (view.viewer.kind !== 'seat') throw new Error('expected a seat fixture');
    const { pack, pool, burned } = view.viewer;
    const watched: DraftView = { ...view, viewer: { kind: 'watcher', seatId: 0, pack, pool, ...(burned === undefined ? {} : { burned }) } };
    expect(visibleBurned(initialState(watched))).toHaveLength(4);
  });
});

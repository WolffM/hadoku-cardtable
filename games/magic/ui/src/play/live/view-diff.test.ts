// @vitest-environment jsdom
/*
 * What changed between two views (`view-diff.ts`): life, damage, what resolved and what arrived from where,
 * Forge's own hits and what left, the other seat's attack; and combat's plan, who rams what and when
 * (`planRams`, `ramEnd`). Pure: every case diffs hand-built views.
 */

import { describe, expect, it } from 'vitest';

import type { BoardCard, BoardPlayer, BoardView, StackEntry } from '../board-view.ts';
import { boardCard, boardPlayer, boardView } from '../board-view.testing.ts';
import { damagePower } from '../motion.ts';
import { contactMs, RAM_STAGGER_MS } from './ram.ts';
import { diffViews, planRams, ramEnd } from './view-diff.ts';

/* ── fixtures: the smallest BoardView/BoardPlayer/BoardCard that typechecks ── */

const card = (id: number, damage: number): BoardCard => boardCard(id, { damage });

const player = (id: number, life: number, opts: Partial<BoardPlayer> = {}): BoardPlayer => boardPlayer(id, { life, ...opts });

const view = (players: BoardPlayer[]): BoardView => boardView(players);

function item(id: number, sourceCardId: number | null): StackEntry {
  return { id, description: '', sourceCardId, sourceName: null, sourceCard: null, controllerName: null, isAbility: true };
}

function withStack(v: BoardView, stack: StackEntry[]): BoardView {
  return { ...v, stack };
}

describe('diffViews', () => {
  it('the first view ever seen diffs to nothing — there is no "before" to compare it against', () => {
    const v = view([player(0, 20), player(1, 20)]);
    expect(diffViews(null, v)).toEqual({ life: [], damage: [], resolved: [], arrivals: [], hits: [], faceHits: [], departures: [], attacks: [], pt: [] });
  });

  it('a life change is reported for the player it happened to, and nobody else', () => {
    const before = view([player(0, 20), player(1, 20)]);
    const after = view([player(0, 17), player(1, 20)]);
    expect(diffViews(before, after)).toEqual({ life: [{ playerId: 0, from: 20, to: 17 }], damage: [], resolved: [], arrivals: [], hits: [], faceHits: [], departures: [], attacks: [], pt: [] });
  });

  it('a damage change on a creature still on a battlefield is reported, keyed by card id and owner', () => {
    const before = view([player(0, 20, { battlefield: [card(7, 0)] }), player(1, 20)]);
    const after = view([player(0, 20, { battlefield: [card(7, 1)] }), player(1, 20)]);
    expect(diffViews(before, after)).toEqual({ life: [], damage: [{ cardId: 7, ownerId: 0, from: 0, to: 1 }], resolved: [], arrivals: [], hits: [], faceHits: [], departures: [], attacks: [], pt: [] });
  });

  it('a creature that leaves the battlefield for a graveyard is a departure', () => {
    const before = view([player(0, 20, { battlefield: [card(7, 3)] }), player(1, 20)]);
    const after = view([player(0, 20, { battlefield: [], graveyard: [card(7, 3)] }), player(1, 20)]);
    expect(diffViews(before, after)).toEqual({ life: [], damage: [], resolved: [], arrivals: [], hits: [], faceHits: [],
      departures: [{ cardId: 7, playerId: 0, to: 'graveyard', toPlayerId: 0, card: card(7, 3), index: 0 }], attacks: [], pt: [] });
  });

  it("the other seat's creatures that start attacking are an attack; the viewer's own, and one already attacking, are not", () => {
    const attacking = (id: number): BoardCard => ({ ...card(id, 0), attacking: true });
    const before = view([player(0, 20, { isViewer: true, battlefield: [card(1, 0)] }), player(1, 20, { battlefield: [card(5, 0), card(6, 0), attacking(7)] })]);
    const after = view([player(0, 20, { isViewer: true, battlefield: [attacking(1)] }), player(1, 20, { battlefield: [attacking(5), card(6, 0), attacking(7)] })]);
    expect(diffViews(before, after).attacks).toEqual([5]);
  });

  it('nothing moving at all diffs to nothing', () => {
    const v = view([player(0, 20, { battlefield: [card(7, 2)] }), player(1, 20)]);
    expect(diffViews(v, v)).toEqual({ life: [], damage: [], resolved: [], arrivals: [], hits: [], faceHits: [], departures: [], attacks: [], pt: [] });
  });
});

describe('diffViews: what a resolution did', () => {
  it('an item gone from the stack is resolved; a token from nowhere is an arrival from the card that made it', () => {
    const before = withStack(view([player(0, 20, { battlefield: [card(7, 0)] }), player(1, 20)]), [item(40, 7)]);
    const zombie = { ...card(50, 0), token: true, createdBy: 7 };
    const after = view([player(0, 20, { battlefield: [card(7, 0), zombie] }), player(1, 20)]);
    const diff = diffViews(before, after);
    expect(diff.resolved.map((i) => i.id)).toEqual([40]);
    expect(diff.arrivals).toEqual([{ cardId: 50, source: 7, origin: 'token', heft: 0 }]);
  });

  it('a card played from a hand the viewer cannot see is not an arrival — the other seat’s landing draws it', () => {
    const before = view([player(0, 20), { ...player(1, 20), handCount: 3, libraryCount: 30 }]);
    const after = view([player(0, 20), { ...player(1, 20, { battlefield: [card(9, 0)] }), handCount: 2, libraryCount: 30 }]);
    expect(diffViews(before, after).arrivals).toEqual([]);
  });

  it('a card a resolution put onto a battlefield out of the viewer’s own hand arrives from that hand (Show and Tell)', () => {
    const elf = card(9, 0);
    const before = withStack(view([{ ...player(0, 20, { isViewer: true }), hand: [elf], handCount: 1 }, player(1, 20)]), [{ ...item(41, 3), isAbility: false }]);
    const after = view([{ ...player(0, 20, { isViewer: true, battlefield: [elf] }), hand: [], handCount: 0 }, player(1, 20)]);
    expect(diffViews(before, after).arrivals).toEqual([{ cardId: 9, source: null, origin: 'hand', fromPlayerId: 0, heft: 0 }]);
  });

  it('a card a resolution put onto a battlefield out of a hand the viewer cannot see arrives from that hand', () => {
    const before = withStack(view([player(0, 20), { ...player(1, 20), handCount: 3, libraryCount: 30 }]), [item(41, 3)]);
    const after = view([player(0, 20), { ...player(1, 20, { battlefield: [card(9, 0)] }), handCount: 2, libraryCount: 30 }]);
    expect(diffViews(before, after).arrivals).toEqual([{ cardId: 9, source: null, origin: 'hand', fromPlayerId: 1, heft: 0 }]);
  });

  it('a land played from the viewer’s own hand resolves nothing and is not an arrival — the play draws it', () => {
    const land = card(9, 0);
    const before = view([{ ...player(0, 20, { isViewer: true }), hand: [land], handCount: 1 }, player(1, 20)]);
    const after = view([{ ...player(0, 20, { isViewer: true, battlefield: [land] }), hand: [], handCount: 0 }, player(1, 20)]);
    expect(diffViews(before, after).arrivals).toEqual([]);
  });

  it('a permanent spell resolving off the stack arrives from its stack item; an ability of the same card does not make one', () => {
    const bears = card(9, 0);
    const spell = { ...item(41, 9), isAbility: false };
    const before = withStack(view([player(0, 20), player(1, 20)]), [spell]);
    const after = view([player(0, 20, { battlefield: [bears] }), player(1, 20)]);
    expect(diffViews(before, after).arrivals).toEqual([{ cardId: 9, source: null, origin: 'stack', stackItemId: 41, heft: 0 }]);
    const ability = withStack(view([player(0, 20, { battlefield: [bears] }), player(1, 20)]), [item(42, 9)]);
    expect(diffViews(ability, after).arrivals, 'already on the battlefield').toEqual([]);
  });

  it('a card a resolution put onto a battlefield off a library’s revealed top is an arrival', () => {
    const top = card(9, 0);
    const before = withStack(view([{ ...player(0, 20), libraryTop: [top], libraryCount: 30 }, player(1, 20)]), [item(41, null)]);
    const after = view([{ ...player(0, 20, { battlefield: [top] }), libraryCount: 29 }, player(1, 20)]);
    expect(diffViews(before, after).arrivals).toEqual([{ cardId: 9, source: null, origin: 'library', fromPlayerId: 0, heft: 0 }]);
  });

  it('a card a resolution put onto a battlefield out of a library arrives from that library (Solemn Simulacrum’s land)', () => {
    const before = withStack(view([{ ...player(0, 20), libraryCount: 30 }, player(1, 20)]), [item(41, 7)]);
    const after = view([{ ...player(0, 20, { battlefield: [card(9, 0)] }), libraryCount: 29 }, player(1, 20)]);
    expect(diffViews(before, after).arrivals).toEqual([{ cardId: 9, source: null, origin: 'library', fromPlayerId: 0, heft: 0 }]);
  });

  it('a card listed in a library before arrives from that library, whoever’s battlefield it lands on', () => {
    const before = withStack(view([{ ...player(0, 20), libraryIds: [5, 6] }, { ...player(1, 20), libraryIds: [9, 8] }]), [item(41, 7)]);
    const after = view([{ ...player(0, 20, { battlefield: [card(9, 0)] }), libraryIds: [5, 6] }, { ...player(1, 20), libraryIds: [8] }]);
    expect(diffViews(before, after).arrivals).toEqual([{ cardId: 9, source: null, origin: 'library', fromPlayerId: 1, heft: 0 }]);
  });

  it('a card a search had set aside out of every list arrives from the library it left (Solemn Simulacrum, the frame after)', () => {
    const before = withStack(view([{ ...player(0, 20), libraryIds: [5] }, player(1, 20)]), [item(41, 7)]);
    const after = view([{ ...player(0, 20, { battlefield: [card(9, 0)] }), libraryIds: [5] }, player(1, 20)]);
    const setAside = new Map([[9, { playerId: 0 }]]);
    expect(diffViews(before, after, setAside).arrivals).toEqual([{ cardId: 9, source: null, origin: 'library', fromPlayerId: 0, heft: 0 }]);
    expect(diffViews(before, after).arrivals, 'without it, from nowhere this board can tell').toEqual([]);
  });

  it('a card out of a library that nothing resolving or making explains is no arrival: a board being set up', () => {
    const before = view([{ ...player(0, 20), libraryIds: [9, 5] }, player(1, 20)]);
    const after = view([{ ...player(0, 20, { battlefield: [card(9, 0)] }), libraryIds: [5] }, player(1, 20)]);
    expect(diffViews(before, after).arrivals).toEqual([]);
  });

  it('a card put onto one battlefield out of the other seat’s library arrives from that library (Bribery)', () => {
    const before = withStack(view([player(0, 20), { ...player(1, 20), libraryCount: 30 }]), [item(41, null)]);
    const after = view([player(0, 20, { battlefield: [card(9, 0)] }), { ...player(1, 20), libraryCount: 29 }]);
    expect(diffViews(before, after).arrivals).toEqual([{ cardId: 9, source: null, origin: 'library', fromPlayerId: 1, heft: 0 }]);
  });

  it('a card from nowhere visible with a maker and no library shrinking still travels from its maker', () => {
    const before = withStack(view([player(0, 20), player(1, 20)]), [item(41, null)]);
    const after = view([player(0, 20, { battlefield: [{ ...card(9, 0), createdBy: 7 }] }), player(1, 20)]);
    expect(diffViews(before, after).arrivals).toEqual([{ cardId: 9, source: 7, origin: 'other', heft: 0 }]);
  });

  it('a board being set up is not an arrival: permanents and tokens no resolution and no maker explain', () => {
    const before = view([{ ...player(0, 20), libraryCount: 0 }, { ...player(1, 20), libraryCount: 0 }]);
    const after = view([
      { ...player(0, 20, { battlefield: [card(9, 0), { ...card(10, 0), token: true }] }), libraryCount: 6 },
      { ...player(1, 20, { battlefield: [card(11, 0)] }), libraryCount: 6 },
    ]);
    expect(diffViews(before, after).arrivals).toEqual([]);
    const shuffledIn = view([{ ...player(0, 20), libraryCount: 40 }, player(1, 20)]);
    const dealt = view([{ ...player(0, 20, { battlefield: [card(9, 0)] }), libraryCount: 33 }, player(1, 20)]);
    expect(diffViews(shuffledIn, dealt).arrivals, 'not even when a library shrank with it').toEqual([]);
  });
});

describe('diffViews: Forge’s own hits and what left the battlefield', () => {
  it('a view’s hits are the ones above the last seq already seen, on a card that was or is on a battlefield', () => {
    const before = { ...view([player(0, 20, { battlefield: [card(7, 0), card(9, 0)] }), player(1, 20)]), hits: [{ seq: 1, cardId: 7, sourceId: 40, amount: 2 }] };
    const after = {
      ...view([player(0, 20, { battlefield: [card(9, 0)], graveyard: [card(7, 0)] }), player(1, 20)]),
      hits: [
        { seq: 1, cardId: 7, sourceId: 40, amount: 2 },
        { seq: 2, cardId: 7, sourceId: 41, amount: 3 },
        { seq: 3, cardId: 9, sourceId: null, amount: 1 },
        { seq: 4, cardId: 99, sourceId: 41, amount: 1 },
      ],
    };
    expect(diffViews(before, after).hits.map((h) => h.seq), 'seq 1 was drawn already; card 99 was never on a battlefield').toEqual([2, 3]);
  });

  it('a permanent that left every battlefield is a departure, wherever it went; one that changed control is not', () => {
    const before = view([player(0, 20, { battlefield: [card(7, 0), card(8, 0), card(9, 0), card(10, 0)] }), player(1, 20)]);
    const after = view([
      { ...player(0, 20, { graveyard: [card(7, 0)] }), exile: [card(8, 0)] },
      player(1, 20, { battlefield: [card(10, 0)] }),
    ]);
    expect(diffViews(before, after).departures.map((d) => [d.cardId, d.to, d.toPlayerId, d.index])).toEqual([
      [7, 'graveyard', 0, 0],
      [8, 'exile', 0, 1],
      [9, 'gone', 0, 2],
    ]);
  });
});

describe('planRams', () => {
  const hit = (seq: number, cardId: number, sourceId: number | null) => ({ seq, cardId, sourceId, amount: 2 });
  const face = (seq: number, playerId: number, sourceId: number | null, combat = true) => ({ seq, playerId, sourceId, amount: 3, combat });
  const anyone = (): boolean => true;

  it('an attacker and its blocker that hit each other meet, at one time, and both hits land as they strike', () => {
    const { rams, hitAt } = planRams([hit(1, 20, 10), hit(2, 10, 20)], [], anyone);
    expect(rams).toEqual([
      { sourceId: 10, kind: 'meet', target: { cardId: 20 }, delayMs: 0, amount: 2, power: damagePower(2) },
      { sourceId: 20, kind: 'meet', target: { cardId: 10 }, delayMs: 0, amount: 2, power: damagePower(2) },
    ]);
    expect([hitAt.get(1), hitAt.get(2)]).toEqual([contactMs('meet'), contactMs('meet')]);
  });

  it('a pair that meets arrives together, at the pace of the heavier blow', () => {
    const { rams, hitAt } = planRams([hit(1, 20, 10), { seq: 2, cardId: 10, sourceId: 20, amount: 5 }], [], anyone);
    expect(rams.map((r) => r.power)).toEqual([damagePower(5), damagePower(5)]);
    expect(hitAt.get(1)).toBe(hitAt.get(2));
  });

  it('an unblocked attacker charges its player; a creature hit by one that is not hit back is struck; each next ram a stagger later', () => {
    const { rams, hitAt } = planRams([hit(1, 20, 11)], [face(2, 1, 10)], anyone);
    expect(rams.map((r) => [r.sourceId, r.kind, r.target, r.delayMs])).toEqual([
      [11, 'strike', { cardId: 20 }, 0],
      [10, 'charge', { playerId: 1 }, RAM_STAGGER_MS],
    ]);
    expect(hitAt.get(1)).toBe(contactMs('strike'));
    expect(hitAt.get(2)).toBe(RAM_STAGGER_MS + contactMs('charge'));
  });

  it('a multi-attack goes in order of strength, the strongest last; ties in the order Forge dealt them; a pair that meets by its heavier', () => {
    const at = (seq: number, sourceId: number, amount: number) => ({ seq, playerId: 1, sourceId, amount, combat: true });
    const { rams, hitAt } = planRams([], [at(1, 10, 5), at(2, 11, 1), at(3, 12, 9), at(4, 13, 3), at(5, 14, 3)], anyone);
    expect(rams.map((r) => [r.sourceId, r.amount, r.delayMs])).toEqual([
      [11, 1, 0],
      [13, 3, RAM_STAGGER_MS],
      [14, 3, 2 * RAM_STAGGER_MS],
      [10, 5, 3 * RAM_STAGGER_MS],
      [12, 9, 4 * RAM_STAGGER_MS],
    ]);
    expect(hitAt.get(3), 'the 9 lands last').toBe(4 * RAM_STAGGER_MS + contactMs('charge'));
    // A 2 that meets a 6 goes as a 6: after a lone 4, before nothing heavier.
    const fight = planRams([{ seq: 1, cardId: 20, sourceId: 10, amount: 2 }, { seq: 2, cardId: 10, sourceId: 20, amount: 6 }], [at(3, 11, 4)], anyone);
    expect(fight.rams.map((r) => [r.sourceId, r.delayMs])).toEqual([
      [11, 0],
      [10, RAM_STAGGER_MS],
      [20, RAM_STAGGER_MS],
    ]);
  });

  it('an attacker that hits a planeswalker or a battle charges it, as it would a player', () => {
    const walker = 30;
    const { rams, hitAt } = planRams([hit(1, walker, 10), hit(2, 20, 11)], [], anyone, (id) => id !== walker);
    expect(rams.map((r) => [r.sourceId, r.kind, r.target])).toEqual([
      [10, 'charge', { cardId: walker }],
      [11, 'strike', { cardId: 20 }],
    ]);
    expect(hitAt.get(1)).toBe(contactMs('charge'));
  });

  it('a trampler rams its blocker, and its damage to the player lands as it strikes', () => {
    const { rams, hitAt } = planRams([hit(1, 20, 10)], [face(2, 1, 10)], anyone);
    expect(rams, 'as hard as its heaviest hit: the 3 to the player').toEqual([{ sourceId: 10, kind: 'strike', target: { cardId: 20 }, delayMs: 0, amount: 3, power: damagePower(3) }]);
    expect(hitAt.get(2)).toBe(contactMs('strike'));
  });

  it('no ram for a hit with no source, a source not drawn on a battlefield, or damage to a player outside combat', () => {
    const { rams, hitAt } = planRams([hit(1, 20, null), hit(2, 21, 99)], [face(3, 1, 10, false)], (id) => id !== 99);
    expect(rams).toEqual([]);
    expect(hitAt.size).toBe(0);
  });
});

describe('ramEnd', () => {
  it('both die: they crumple into each other; only it: blasted away; only the other: it wins; neither: a bounce; a player: a charge', () => {
    expect(ramEnd('meet', true, true)).toBe('crumple');
    expect(ramEnd('meet', true, false)).toBe('blasted');
    expect(ramEnd('meet', false, true)).toBe('win');
    expect(ramEnd('meet', false, false)).toBe('bounce');
    expect(ramEnd('strike', false, true)).toBe('win');
    expect(ramEnd('charge', false, false)).toBe('charge');
  });
});

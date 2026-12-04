/*
 * The classifier alone (`./mistakes.ts`): a pure function of a `BoardView`, a `refusal()` reason and
 * a card id. `match.ts`'s own wiring (storing the result on `match.mistake`, the auto-cancel path's
 * `payingMana` timing) is proved in `match.test.ts` instead — this file is "is the shape right",
 * not "is match.ts plumbed right".
 */
import { describe, expect, it } from 'vitest';

import type { BoardCard, BoardPlayer, BoardView } from '../board-view.ts';
import { COMBAT_REFUSALS } from '@hadoku/forge-wire';

import { mistakeOfClick, MISTAKE_LINES, type MistakeKey } from './mistakes.ts';

function card(id: number, typeLine: string, extra: Partial<BoardCard> = {}): BoardCard {
  return {
    id,
    card: {
      cardId: `c-${id}`,
      name: `Card ${id}`,
      manaCost: [],
      manaValue: 0,
      colors: [],
      typeLine,
      oracleText: '',
      setCode: 'TST',
      collectorNumber: '1',
      rarity: 'common',
    },
    tapped: false,
    summoningSick: false,
    damage: 0,
    counters: [],
    attacking: false,
    blocking: false,
    token: false,
    ...extra,
  };
}

function player(extra: Partial<BoardPlayer> = {}): BoardPlayer {
  return {
    id: 0,
    name: 'Alice',
    life: 20,
    isViewer: true,
    isActive: true,
    hasPriority: true,
    hasLost: false,
    hand: [],
    handCount: 0,
    libraryCount: 0,
    battlefield: [],
    graveyard: [],
    exile: [],
    ...extra,
  };
}

function view(me: BoardPlayer): BoardView {
  return {
    seq: 1,
    title: 't',
    turn: 1,
    phase: 'MAIN1',
    activePlayerId: me.id,
    players: [me, { ...player(), id: 1, isViewer: false, name: 'Bob' }],
    stack: [],
    gameOver: false,
    missingCardIds: [],
  };
}

describe('mistakeOfClick: only the shapes Forge’s own state answers for certain', () => {
  it('a second land press is "land" only once NumLandThisTurn reaches MaxLandPlay', () => {
    const land = card(1, 'Basic Land — Forest');
    const me = player({ hand: [land], numLandThisTurn: 0, maxLandPlay: 1 });
    expect(mistakeOfClick(view(me), 'not-offered', 1)).toBeNull();
    const reached = player({ hand: [land], numLandThisTurn: 1, maxLandPlay: 1 });
    expect(mistakeOfClick(view(reached), 'not-offered', 1)).toBe('land');
  });

  it('is null for a land refusal when the count is not on the view at all (no guessing)', () => {
    const land = card(1, 'Basic Land — Forest');
    const me = player({ hand: [land] });
    expect(mistakeOfClick(view(me), 'not-offered', 1)).toBeNull();
  });

  it('a press on this seat’s OWN hand or battlefield card with no priority is "priority" — "no-input" and "nothing-offered" alike', () => {
    const own = card(7, 'Instant');
    const me = player({ hasPriority: false, hand: [own] });
    expect(mistakeOfClick(view(me), 'no-input', 7)).toBe('priority');
    expect(mistakeOfClick(view(me), 'nothing-offered', 7)).toBe('priority');
  });

  it('is null for "no-input"/"nothing-offered" while the seat DOES have priority — a real gap, not this seat’s mistake', () => {
    const own = card(7, 'Instant');
    const me = player({ hasPriority: true, hand: [own] });
    expect(mistakeOfClick(view(me), 'no-input', 7)).toBeNull();
    expect(mistakeOfClick(view(me), 'nothing-offered', 7)).toBeNull();
  });

  it('AF634: a click on a card in neither this seat’s hand nor battlefield is never "priority" — a view was never an attempt to act', () => {
    const me = player({ hasPriority: false, isActive: false });
    expect(mistakeOfClick(view(me), 'no-input', 42)).toBeNull();
    expect(mistakeOfClick(view(me), 'nothing-offered', 42)).toBeNull();
    expect(mistakeOfClick(view(me), 'not-offered', 42)).toBeNull();
  });

  it('AF634: a click on the opponent’s own battlefield permanent, while this seat waits, is never "priority" (the operator’s own report, a seat clicking the other’s permanents)', () => {
    const theirs = card(42, 'Creature — Bear');
    const me = player({ hasPriority: false, isActive: false });
    const v = view(me);
    const withTheirCard: BoardView = { ...v, players: [me, { ...v.players[1]!, battlefield: [theirs] }] };
    expect(mistakeOfClick(withTheirCard, 'nothing-offered', 42)).toBeNull();
    expect(mistakeOfClick(withTheirCard, 'no-input', 42)).toBeNull();
  });

  it('an attack aim at a summoning-sick creature is "sick" — haste already excluded by the board', () => {
    const sick = card(2, 'Creature — Bear', { summoningSick: true });
    const me = player({ battlefield: [sick] });
    expect(mistakeOfClick(view(me), 'not-offered', 2)).toBe('sick');
    const hasty = card(3, 'Creature — Bear', { summoningSick: false });
    const notSick = player({ battlefield: [hasty] });
    expect(mistakeOfClick(view(notSick), 'not-offered', 3)).toBeNull();
  });

  it('a plain "not-offered" on a nonland, non-sick card says nothing — ambiguous: timing, CantBeCast or no legal target', () => {
    const spell = card(4, 'Instant');
    const me = player({ hand: [spell] });
    expect(mistakeOfClick(view(me), 'not-offered', 4)).toBeNull();
    expect(mistakeOfClick(view(me), 'not-offered', 4, new Set([9])), 'another card named, not this one').toBeNull();
  });

  it('a spell the bridge names as held back by its cost says it: turn 1, no land, a card clicked (the operator, 2026-11-05)', () => {
    const me = player({ hand: [card(4, 'Creature — Bear')] });
    expect(mistakeOfClick(view(me), 'not-offered', 4, new Set([4]))).toBe('mana');
    const waiting = player({ hand: [card(4, 'Instant')], isActive: false, hasPriority: false });
    expect(mistakeOfClick(view(waiting), 'not-offered', 4, new Set([4])), 'with no priority, waiting is the mistake').toBe('priority');
  });

  it('a "not-offered" press on the other seat’s turn, without priority, is "priority" — Forge holds a waiting input there', () => {
    const land = card(5, 'Basic Land — Forest');
    const waiting = player({ hand: [land], isActive: false, hasPriority: false, numLandThisTurn: 0, maxLandPlay: 1 });
    expect(mistakeOfClick(view(waiting), 'not-offered', 5)).toBe('priority');
    const ownTurn = player({ hand: [land], isActive: true, hasPriority: false, numLandThisTurn: 0, maxLandPlay: 1 });
    expect(mistakeOfClick(view(ownTurn), 'not-offered', 5), 'on its own turn (attacks, blocks) it is not this').toBeNull();
  });

  it('every other refusal reason says nothing', () => {
    const me = player();
    for (const reason of ['no-view', 'disconnected', 'spent', 'ask-open', 'not-in-selection', 'not-in-view']) {
      expect(mistakeOfClick(view(me), reason, 1)).toBeNull();
    }
  });

  it('a null view (no match drawn yet) says nothing', () => {
    expect(mistakeOfClick(null, 'not-offered', 1)).toBeNull();
  });

  it('a card id in neither the viewer’s hand nor battlefield says nothing', () => {
    const me = player();
    expect(mistakeOfClick(view(me), 'not-offered', 999)).toBeNull();
  });
});

describe('MISTAKE_LINES: the operator’s own words, one per key, first person', () => {
  it('has exactly the four click keys and one per combat refusal, each a non-empty line', () => {
    const keys: MistakeKey[] = ['land', 'priority', 'sick', 'mana', ...COMBAT_REFUSALS];
    expect(Object.keys(MISTAKE_LINES).sort()).toEqual([...keys].sort());
    for (const k of keys) expect(MISTAKE_LINES[k].length).toBeGreaterThan(0);
  });

  it('is the operator’s wording for "sick", replacing the preview’s own', () => {
    expect(MISTAKE_LINES.sick).toBe('Give that creature a turn to get ready.');
  });

  it('says a refused attack or block in the same plain voice (2026-12-04, the operator)', () => {
    expect(MISTAKE_LINES['must-attack']).toBe('That creature has to attack.');
    expect(MISTAKE_LINES['attack-not-alone']).toBe("That one can't attack alone.");
    expect(MISTAKE_LINES['attack-only-alone']).toBe('That one has to attack alone.');
    expect(MISTAKE_LINES.attack).toBe("That attack isn't allowed.");
    expect(MISTAKE_LINES['must-block']).toBe('That creature has to block.');
    expect(MISTAKE_LINES['block-not-alone']).toBe("That one can't block alone.");
    expect(MISTAKE_LINES['block-too-few']).toBe('That attacker needs more blockers.');
    expect(MISTAKE_LINES['block-too-many']).toBe("That attacker can't take that many blockers.");
    expect(MISTAKE_LINES.block).toBe("That block isn't allowed.");
  });
});

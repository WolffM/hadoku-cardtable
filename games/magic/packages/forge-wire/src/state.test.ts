import { describe, expect, it } from 'vitest';

import { deltaKeyOf } from './tier-c.ts';
import { cardIdOfState, cardName, cardStateKey, coreTypes, currentFace, DELTA_TYPE, deltaKey, gameOf, idsOf, intOf, strOf, type PropertyBag } from './state.ts';

const card = (id: number, props: PropertyBag = {}): [string, PropertyBag] => [deltaKey(DELTA_TYPE.card, id), { _type: DELTA_TYPE.card, _id: id, ...props }];
const face = (cardId: number, ordinal: number, props: PropertyBag): [string, PropertyBag] => [
  cardStateKey(cardId, ordinal),
  { _type: DELTA_TYPE.cardState, _id: cardId * 16 + ordinal, ...props },
];
const cardtype = (core: string[]) => ({ t: 'cardtype', sup: [], core, sub: [], all: false, exc: [] });

describe('delta keys', () => {
  it('is the decimal spelling of makeDeltaKey, and a state id finds its card again', () => {
    expect(deltaKey(DELTA_TYPE.game, 1)).toBe(String(deltaKeyOf(3, 1)));
    expect(cardStateKey(7, 2)).toBe(String(deltaKeyOf(4, 7 * 16 + 2)));
    expect(cardIdOfState(7 * 16 + 2)).toBe(7);
  });
});

describe('readers', () => {
  it('read absent, null and other-tagged values as absent', () => {
    const obj = { a: { t: 'int', v: 3 }, b: null, c: { t: 'str', v: 'x' }, d: { t: 'long', v: 9 } };
    expect(intOf(obj, 'a')).toBe(3);
    expect(intOf(obj, 'd')).toBe(9);
    expect(intOf(obj, 'b')).toBeNull();
    expect(intOf(obj, 'c')).toBeNull();
    expect(strOf(obj, 'c')).toBe('x');
    expect(intOf(undefined, 'a')).toBeNull();
  });

  it('drops Forge’s -1 from an id list', () => {
    expect(idsOf({ L: { t: 'list', v: [{ t: 'int', v: 4 }, { t: 'int', v: -1 }, null] } }, 'L')).toEqual([4]);
  });
});

describe('currentFace and coreTypes', () => {
  it('follow the card’s CurrentState to the face it shows', () => {
    const state = new Map([card(5, { CurrentState: { t: 'int', v: 1 } }), face(5, 0, { Type: cardtype(['Creature']) }), face(5, 1, { Type: cardtype(['Land']) })]);
    expect(currentFace(state, 5)?._id).toBe(5 * 16 + 1);
    expect(coreTypes(state, 5)).toEqual(['Land']);
  });

  it('say null for a face whose type is not known, which is not a face with no types', () => {
    expect(coreTypes(new Map([card(5)]), 5)).toBeNull();
    expect(coreTypes(new Map([card(5), face(5, 0, { Type: cardtype([]) })]), 5)).toEqual([]);
  });
});

describe('cardName', () => {
  const name = (v: string) => ({ Name: { t: 'str', v } });

  it('reads the face the card shows, then the card’s own name', () => {
    const transformed = new Map([card(5, { CurrentState: { t: 'int', v: 1 }, ...name('Front') }), face(5, 0, name('Front')), face(5, 1, name('Back'))]);
    expect(cardName(transformed, 5)).toBe('Back');
    expect(cardName(new Map([card(5, name('Own')), face(5, 0, name(''))]), 5)).toBe('Own');
    expect(cardName(new Map([card(5, name('Own'))]), 5)).toBe('Own');
  });

  it('is null for a card with no view, or no name, even when a face is known', () => {
    expect(cardName(new Map([face(5, 0, name('Front'))]), 5)).toBeNull();
    expect(cardName(new Map([card(5, name('')), face(5, 0, name(''))]), 5)).toBeNull();
    expect(cardName(new Map([card(5)]), 5)).toBeNull();
    expect(cardName(new Map(), 5)).toBeNull();
  });
});

describe('the game object', () => {
  // Forge numbers games per JVM, and a JVM plays many matches: prod recordings' games were 4, 7, 16, 17, never 1.
  it.each([1, 4, 17])('is found whatever id Forge gave game %i, and an empty table has none', (id) => {
    const game = { _type: DELTA_TYPE.game, _id: id, Turn: { t: 'int', v: 3 } };
    const state = new Map<string, PropertyBag & { _type: number }>([card(9), [deltaKey(DELTA_TYPE.game, id), game], card(10)] as [string, PropertyBag & { _type: number }][]);
    expect(gameOf(state)).toBe(game);
    expect(gameOf(new Map())).toBeUndefined();
  });

  it('is found once per table, then read by its key: a lookup per frame does not walk the table', () => {
    const state = new Map<string, PropertyBag & { _type: number }>();
    for (let id = 0; id < 50; id += 1) state.set(...(card(id) as [string, PropertyBag & { _type: number }]));
    state.set(deltaKey(DELTA_TYPE.game, 7), { _type: DELTA_TYPE.game, _id: 7 });
    expect(gameOf(state)?._id).toBe(7);
    let walked = 0;
    const walk = state[Symbol.iterator].bind(state);
    const values = state.values.bind(state);
    const entries = state.entries.bind(state);
    state[Symbol.iterator] = () => ((walked += 1), walk());
    state.values = () => ((walked += 1), values());
    state.entries = () => ((walked += 1), entries());
    for (let i = 0; i < 10; i += 1) expect(gameOf(state)?._id).toBe(7);
    expect(walked).toBe(0);
    // A new game on the same table (a `setGameView` clears it first) is found again.
    state.clear();
    state.set(deltaKey(DELTA_TYPE.game, 8), { _type: DELTA_TYPE.game, _id: 8 });
    expect(gameOf(state)?._id).toBe(8);
  });
});

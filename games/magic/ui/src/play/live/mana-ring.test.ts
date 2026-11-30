/**
 * The mana ring's model against asks shaped as real Forge sent them (runs 42132000056 and
 * 42137472274: a probe suite that clicked 31 kinds of source on a claw), each parsed through the wire schema
 * so the facts the bridge adds are the ones the schema accepts.
 */

import { parseServerFrame, type ManaFacts } from '@hadoku/forge-wire';
import { describe, expect, it } from 'vitest';

import type { AskOf } from '../prompts/types.ts';
import {
  abilityRing,
  answerFromIntent,
  chipLayout,
  colorRing,
  discKeys,
  inOrderOf,
  intentOf,
  intentReply,
  optionForKeys,
  pressRing,
  promptRing,
  ringFor,
  ringLayout,
  tallyDone,
  tallyRing,
  type Mana,
} from './mana-ring.ts';

function offer(abilities: { id: number; label: string; mana?: ManaFacts }[]): AskOf<'getAbilityToPlay'> {
  return parseServerFrame({
    kind: 'ask',
    callId: 'c-1',
    method: 'getAbilityToPlay',
    hostCard: { kind: 'card', id: 87 },
    abilities: abilities.map((a) => ({ kind: 'spellAbility', ...a })),
    triggerEvent: null,
  }) as AskOf<'getAbilityToPlay'>;
}

function colorList(colors: Mana[], min = 1, manaMarks?: Record<string, unknown>): AskOf<'getChoices'> {
  return parseServerFrame({
    kind: 'ask',
    callId: 'c-2',
    method: 'getChoices',
    message: 'Select Mana to Produce',
    min,
    max: 1,
    choices: colors.map((c, i) => ({ key: `c${i}`, label: c, ref: null })),
    selected: [],
    colors,
    ...(manaMarks === undefined ? {} : { manaMarks }),
  }) as AskOf<'getChoices'>;
}

function split(colors: Record<number, number>, amount: number): AskOf<'assignGenericAmount'> {
  return parseServerFrame({
    kind: 'ask',
    callId: 'c-3',
    method: 'assignGenericAmount',
    effectSource: { kind: 'card', id: 88 },
    target: Object.entries(colors).map(([bit, most]) => ({ key: { target: 'manaColor', color: Number(bit) }, amount: most })),
    amount,
    atLeastOne: false,
    amountLabel: 'mana',
  }) as AskOf<'assignGenericAmount'>;
}

const shown = (ring: ReturnType<typeof abilityRing>) => ring?.options.map((o) => o.syms.join('') + (o.times > 1 ? `×${o.times}` : ''));

describe('a source’s abilities draw every result at once', () => {
  it('a dual (Tundra): two abilities, one disc each, nothing carried to a second question', () => {
    const ring = abilityRing(offer([
      { id: 1, label: '{T}: Add {W}.', mana: { makes: 'W', amount: 1 } },
      { id: 2, label: '{T}: Add {U}.', mana: { makes: 'U', amount: 1 } },
    ]));
    expect(shown(ring)).toEqual(['W', 'U']);
    expect(ring?.options.map((o) => o.answer)).toEqual([
      { to: 'ability', ability: expect.objectContaining({ id: 1 }), then: null },
      { to: 'ability', ability: expect.objectContaining({ id: 2 }), then: null },
    ]);
    expect(ring?.cancellable).toBe(true);
  });

  it('a pain land (Adarkar Wastes): {C}, and W or U with 1 damage, each colour carried to Forge’s yes/no', () => {
    const ring = abilityRing(offer([
      { id: 1, label: '{T}: Add {C}.', mana: { makes: 'C', amount: 1 } },
      { id: 2, label: '{T}: Add {W} or {U}. Adarkar Wastes deals 1 damage to you.', mana: { choose: 'WU', amount: 1, damage: 1 } },
    ]));
    expect(shown(ring)).toEqual(['C', 'W', 'U']);
    expect(ring?.options.map((o) => o.marks.damage)).toEqual([undefined, 1, 1]);
    expect(ring?.options.map((o) => (o.answer.to === 'ability' ? o.answer.then : 'x'))).toEqual([null, ['W'], ['U']]);
  });

  it('City of Brass: one ability, five discs, the damage on every one', () => {
    const ring = abilityRing(offer([{ id: 1, label: '{T}: Add one mana of any color.', mana: { choose: 'WUBRG', amount: 1, damage: 1 } }]));
    expect(shown(ring)).toEqual(['W', 'U', 'B', 'R', 'G']);
    expect(ring?.options.every((o) => o.marks.damage === 1)).toBe(true);
  });

  it('a filter land (Mystic Gate): {C}, or WW, WU, UU for {W/U}', () => {
    const ring = abilityRing(offer([
      { id: 1, label: '{T}: Add {C}.', mana: { makes: 'C', amount: 1 } },
      { id: 2, label: '{W/U}, {T}: Add {W}{W}, {W}{U}, or {U}{U}.', mana: { choose: 'WU', amount: 2, combination: true, cost: '{W/U}' } },
    ]));
    expect(shown(ring)).toEqual(['C', 'WW', 'WU', 'UU']);
    expect(ring?.options[2]?.answer).toEqual({ to: 'ability', ability: expect.objectContaining({ id: 2 }), then: ['W', 'U'] });
  });

  it('Cascading Cataracts: a five-mana combination is one disc, built in its own ring next', () => {
    const ring = abilityRing(offer([
      { id: 1, label: '{T}: Add {C}.', mana: { makes: 'C', amount: 1 } },
      { id: 2, label: '{5}, {T}: Add five mana in any combination of colors.', mana: { choose: 'WUBRG', amount: 5, combination: true, cost: '{5}' } },
    ]));
    expect(ring?.options[1]).toMatchObject({ split: 5, syms: ['W', 'U', 'B', 'R', 'G'], answer: { to: 'ability', then: null } });
  });

  it('Lotus Field: three of one colour; Ancient Tomb: a pair of {C}', () => {
    expect(shown(abilityRing(offer([{ id: 1, label: 'x', mana: { choose: 'WUBRG', amount: 3 } }])))).toEqual(['W×3', 'U×3', 'B×3', 'R×3', 'G×3']);
    expect(shown(abilityRing(offer([{ id: 1, label: 'x', mana: { makes: 'C', amount: 2, damage: 2 } }])))).toEqual(['CC']);
  });

  it("Mishra's Factory: its animation is an outer chip, named by Forge's label", () => {
    const ring = abilityRing(offer([
      { id: 1, label: '{T}: Add {C}.', mana: { makes: 'C', amount: 1 } },
      { id: 2, label: "{1}: Mishra's Factory becomes a 2/2 Assembly-Worker artifact creature until end of turn." },
    ]));
    expect(shown(ring)).toEqual(['C']);
    expect(ring?.chips).toEqual([{ key: 'a2', label: expect.stringContaining('Assembly-Worker'), answer: { to: 'ability', ability: expect.objectContaining({ id: 2 }), then: null } }]);
  });

  /*
   * The operator, 2026-11-19: *"the mana circle doesn't work for land cards with multiple special
   * abilities, there's no way to distinguish which special ability is which."* The offer is the one
   * real Forge sent for that land (match m-4040eb536bf4, ask s0-32).
   */
  it('a source with several other abilities is not a ring: its chips would draw alike, so the list of abilities asks', () => {
    const several = offer([
      { id: 10082, label: '{T}: Add {C}.', mana: { makes: 'C', amount: 1 } },
      { id: 10084, label: '{2}, {T}, Sacrifice a token: Draw a card.' },
      { id: 10085, label: '{3}, {T}, Pay 1 life: Create a 1/1 blue Fish creature token.' },
      { id: 10086, label: '{4}, {T}: Create a Treasure token.' },
    ]);
    expect(abilityRing(several), 'Forge\'s question is the generic picker\'s').toBeNull();
    expect(ringFor(several)).toBeNull();
    expect(pressRing(several.abilities), 'and a press opens no ring ahead of it').toBeNull();
    // Inside a payment Forge offers the mana abilities alone: the ring is unchanged there.
    const paying = offer([
      { id: 1, label: '{T}: Add {C}.', mana: { makes: 'C', amount: 1 } },
      { id: 2, label: '{T}: Add {G}. Spend this mana only to cast a creature spell.', mana: { makes: 'G', amount: 1, spendOnly: 'creature' } },
    ]);
    expect(shown(abilityRing(paying))).toHaveLength(2);
  });

  it('costs and rules ride as marks: life, a counter, a sacrifice, a tapped creature, a spending rule', () => {
    const ring = abilityRing(offer([
      { id: 1, label: 'x', mana: { choose: 'WUBRG', amount: 1, life: 1 } },
      { id: 2, label: 'x', mana: { choose: 'W', amount: 1, counter: 'charge', sacrifice: 'self', tapType: 'Creature', spendOnly: 'creature' } },
    ]));
    expect(ring?.options[0]?.marks).toEqual({ life: 1 });
    expect(ring?.options[5]?.marks).toEqual({ counter: 'charge', sacrifice: 'self', tapType: 'Creature', spendOnly: 'creature' });
  });

  it('a reflecting source draws one disc; Forge asks its colours next', () => {
    expect(abilityRing(offer([{ id: 1, label: 'x', mana: { reflects: true, amount: 1 } }]))?.options[0]).toMatchObject({ reflects: true, answer: { then: null } });
  });

  it('an offer with no mana ability is no ring: the generic picker asks', () => {
    expect(abilityRing(offer([{ id: 1, label: 'Fire' }, { id: 2, label: 'Ice' }]))).toBeNull();
  });
});

describe('the colour question that follows', () => {
  it('a list of colours (getChoices) is a ring, and a carried colour answers it', () => {
    const ask = colorList(['W', 'U', 'B', 'R', 'G']);
    expect(colorRing(ask)?.options.map((o) => o.syms[0])).toEqual(['W', 'U', 'B', 'R', 'G']);
    expect(colorRing(ask)?.cancellable).toBe(false);
    expect(answerFromIntent(ask, ['R'])).toEqual({ kind: 'reply', reply: ['c3'] });
    expect(answerFromIntent(ask, ['C'])).toBeNull();
  });

  it('a list that is not colours is no ring', () => {
    const ask = parseServerFrame({ kind: 'ask', callId: 'c', method: 'getChoices', message: 'm', min: 1, max: 1, choices: [{ key: 'c0', label: 'Bear', ref: null }], selected: [] }) as AskOf<'getChoices'>;
    expect(colorRing(ask)).toBeNull();
  });

  it("Forge's two-colour yes/no: OK is the first colour, Cancel the second", () => {
    expect(promptRing(['U', 'R']).options.map((o) => o.answer)).toEqual([{ to: 'button', which: 'ok' }, { to: 'button', which: 'cancel' }]);
    expect(answerFromIntent({ manaColors: ['W', 'U'] }, ['U'])).toEqual({ kind: 'button', which: 'cancel' });
    expect(answerFromIntent({ manaColors: ['W', 'U'] }, ['B'])).toBeNull();
  });

  it('a filter land’s split (assignGenericAmount W ≤2, U ≤2, total 2) is answered by the carried pair', () => {
    const ask = split({ 1: 2, 2: 2 }, 2);
    expect(answerFromIntent(ask, ['W', 'U'])).toEqual({
      kind: 'reply',
      reply: [{ key: { target: 'manaColor', color: 1 }, amount: 1 }, { key: { target: 'manaColor', color: 2 }, amount: 1 }],
    });
    expect(answerFromIntent(ask, ['W', 'W', 'W'])).toBeNull();
  });

  it('a five-mana combination builds one pip at a time and is done at the total', () => {
    const ring = tallyRing(split({ 1: 5, 2: 5, 4: 5, 8: 5, 16: 5 }, 5));
    expect(ring?.options.map((o) => o.syms[0])).toEqual(['W', 'U', 'B', 'R', 'G']);
    const tally = ring!.tally!;
    expect(tallyDone(tally, new Map([['W', 2], ['U', 2]]))).toBe(false);
    expect(tallyDone(tally, new Map([['W', 2], ['U', 3]]))).toBe(true);
    expect(tally.reply(new Map([['W', 2], ['U', 3]])).map((e) => e.amount)).toEqual([2, 3, 0, 0, 0]);
  });
});

describe('what the bridge knows that Forge does not say', () => {
  it("City of Brass's colour list carries its chosen ability's 1 damage on every disc", () => {
    const ring = colorRing(colorList(['W', 'U', 'B', 'R', 'G'], 1, { damage: 1 }));
    expect(ring?.options.map((o) => o.marks.damage)).toEqual([1, 1, 1, 1, 1]);
  });

  it("Forge's two-colour yes/no carries them too", () => {
    expect(promptRing(['W', 'U'], { damage: 1 }).options.map((o) => o.marks.damage)).toEqual([1, 1]);
  });

  it('inside a payment, an ability that pays nothing owed is greyed and no key picks it', () => {
    const ring = abilityRing(offer([
      { id: 1, label: '{T}: Add {U}.', mana: { makes: 'U', amount: 1, paysNothing: true } },
      { id: 2, label: '{T}: Add {G}.', mana: { makes: 'G', amount: 1 } },
    ]))!;
    expect(ring.options.map((o) => o.dim === true)).toEqual([true, false]);
    expect(optionForKeys(ring.options, 'u')).toBeNull();
    expect(optionForKeys(ring.options, '1')).toBeNull();
    expect(optionForKeys(ring.options, 'g')).toEqual({ index: 1 });
  });
});

describe('keys and layout', () => {
  const ring = abilityRing(offer([
    { id: 1, label: 'x', mana: { makes: 'C', amount: 1 } },
    { id: 2, label: 'x', mana: { choose: 'WU', amount: 2, combination: true } },
  ]))!;

  it('a colour letter, a pair in turn, or a digit', () => {
    expect(optionForKeys(ring.options, 'c')).toEqual({ index: 0 });
    expect(optionForKeys(ring.options, 'W')).toBe('pending');
    expect(optionForKeys(ring.options, 'WU')).toEqual({ index: 2 });
    expect(optionForKeys(ring.options, '4')).toEqual({ index: 3 });
    expect(optionForKeys(ring.options, 'B')).toBeNull();
  });

  it('every disc sits on one circle round the click; two sit either side of it', () => {
    const at = ringLayout(ring.options, 42);
    for (const p of at) expect(Math.hypot(p.dx, p.dy)).toBeCloseTo(p.radius);
    const two = ringLayout(abilityRing(offer([{ id: 1, label: 'x', mana: { choose: 'WU', amount: 1 } }]))!.options, 42);
    expect(two.map((p) => Math.round(p.dy))).toEqual([0, 0]);
    expect(Math.sign(two[0]!.dx)).toBe(-Math.sign(two[1]!.dx));
  });

  it('outer chips sit below the ring, outside it', () => {
    for (const c of chipLayout(2, 50, 42)) expect(c.dy).toBeGreaterThan(50);
  });
});

describe('the ring on a press, before Forge asks', () => {
  const tundra = offer([
    { id: 11, label: '{T}: Add {W}.', mana: { makes: 'W', amount: 1 } },
    { id: 12, label: '{T}: Add {U}.', mana: { makes: 'U', amount: 1 } },
  ]);
  const brass = offer([{ id: 21, label: '{T}: Add one mana of any color.', mana: { choose: 'WUBRG', amount: 1, damage: 1 } }]);

  it('is drawn for a choice and never for one result', () => {
    expect(shown(pressRing(tundra.abilities))).toEqual(['W', 'U']);
    expect(shown(pressRing(brass.abilities))).toEqual(['W', 'U', 'B', 'R', 'G']);
    expect(pressRing(offer([{ id: 31, label: '{T}: Add {G}.', mana: { makes: 'G', amount: 1 } }]).abilities)).toBeNull();
  });

  it("a pick answers Forge's ability question by its id, then its colour question by the disc's colour", () => {
    const u = pressRing(tundra.abilities)!.options[1]!.answer;
    const intent = intentOf(u, 87)!;
    expect(intent).toEqual({ colors: [], source: 87, ability: 12 });
    expect(intentReply(tundra, intent)).toEqual({ method: 'getAbilityToPlay', reply: tundra.abilities[1] });
    expect(intentReply(tundra, { ...intent, source: 5 }), 'another source asked').toBeNull();

    const r = intentOf(pressRing(brass.abilities)!.options[3]!.answer, 87)!;
    expect(r).toEqual({ colors: ['R'], source: 87, ability: 21 });
    expect(intentReply(colorList(['W', 'U', 'B', 'R', 'G']), r)).toEqual({ method: 'getChoices', reply: ['c3'] });
  });
});

describe('a press’s ring taken over by Forge’s question', () => {
  it('keys each disc by its mana, so the same colour stays the same disc', () => {
    const press = pressRing(offer([{ id: 21, label: '{T}: Add one mana of any color.', mana: { choose: 'WUBRG', amount: 1, damage: 1 } }]).abilities)!;
    const asked = colorRing(colorList(['W', 'U', 'B', 'R', 'G']))!;
    expect(discKeys(asked.options)).toEqual(discKeys(press.options));
    expect(discKeys(abilityRing(offer([{ id: 1, label: 'a', mana: { makes: 'C', amount: 1 } }, { id: 2, label: 'b', mana: { makes: 'C', amount: 1 } }]))!.options)).toEqual(['C#0', 'C#1']);
  });

  it('keeps the order the press drew its discs in; a disc it never drew goes last', () => {
    const asked = colorRing(colorList(['G', 'R', 'W', 'U', 'B']))!;
    expect(shown(inOrderOf(asked, ['W#0', 'U#0', 'B#0', 'R#0']))).toEqual(['W', 'U', 'B', 'R', 'G']);
  });
});

/*
 * A land with a non-mana ability always shows its choices: one it cannot take now is in its ring,
 * greyed, both on the press (the offer's `manaRings` marks it `withheld`) and on Forge's question
 * (the offer names it in `withheld`, which the bridge sends with the mana alone).
 */
describe('a land’s ability it cannot take now', () => {
  const castle = (withheld: boolean) =>
    parseServerFrame({
      kind: 'ask',
      callId: 'c-9',
      method: 'getAbilityToPlay',
      hostCard: { kind: 'card', id: 87 },
      abilities: [{ kind: 'spellAbility', id: 41, label: '{T}: Add {B}.', mana: { makes: 'B', amount: 1 } }],
      triggerEvent: null,
      ...(withheld ? { withheld: [{ kind: 'spellAbility', id: 42, label: '{1}{B}{B}, {T}: Draw a card.', at: 1 }] } : {}),
    }) as AskOf<'getAbilityToPlay'>;

  it("Forge's question for its mana alone draws the other ability greyed beside it", () => {
    const ring = ringFor(castle(true));
    expect(shown(ring!.ring)).toEqual(['B']);
    expect(ring!.ring.chips).toEqual([{ key: 'a42', label: expect.stringContaining('Draw a card'), dim: true, answer: expect.objectContaining({ to: 'ability' }) }]);
    expect(ring!.ring.chips[0]!.answer, 'the chip carries the ability, never sent').toMatchObject({ ability: { id: 42, withheld: true } });
  });

  it('with nothing withheld its one mana ability is still one ring disc, as before', () => {
    expect(ringFor(castle(false))!.ring.chips).toEqual([]);
  });

  it('the press draws it greyed too, so a land of one mana ability has a ring', () => {
    const marked = parseServerFrame({
      kind: 'notify',
      method: 'setWeaklySelectable',
      cards: [{ kind: 'card', id: 87 }],
      manaRings: [
        {
          card: { kind: 'card', id: 87 },
          abilities: [
            { kind: 'spellAbility', id: 41, label: '{T}: Add {B}.', mana: { makes: 'B', amount: 1 } },
            { kind: 'spellAbility', id: 42, label: '{1}{B}{B}, {T}: Draw a card.', withheld: true },
          ],
        },
      ],
    }) as { manaRings: { abilities: Parameters<typeof pressRing>[0] }[] };
    const ring = pressRing(marked.manaRings[0]!.abilities)!;
    expect(shown(ring)).toEqual(['B']);
    expect(ring.chips.map((c) => [c.key, c.dim])).toEqual([['a42', true]]);
    // A live one is a pick like any chip.
    const live = pressRing(marked.manaRings[0]!.abilities.map(({ withheld: _w, ...a }) => a))!;
    expect(live.chips.map((c) => [c.key, c.dim])).toEqual([['a42', undefined]]);
  });

  it('a walker’s withheld abilities are no ring: the list of abilities asks', () => {
    const karn = parseServerFrame({
      kind: 'ask',
      callId: 'c-10',
      method: 'getAbilityToPlay',
      hostCard: { kind: 'card', id: 90 },
      abilities: [{ kind: 'spellAbility', id: 51, label: '+4: Target player exiles a card from their hand.' }],
      triggerEvent: null,
      withheld: [{ kind: 'spellAbility', id: 52, label: '-3: Exile target permanent.', at: 1 }],
    }) as AskOf<'getAbilityToPlay'>;
    expect(ringFor(karn)).toBeNull();
  });
});

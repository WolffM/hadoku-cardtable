import { describe, expect, it } from 'vitest';

import type { ServerFrame } from '@hadoku/forge-wire';

import { oneAbility, selfAnswer } from './self-answer.ts';

type AbilityAsk = Extract<ServerFrame, { method: 'getAbilityToPlay' }>;

const HOST = { kind: 'card', id: 31 } as const;
const ability = (id: number, label: string): AbilityAsk['abilities'][number] => ({ kind: 'spellAbility', id, label });
const ask = (abilities: AbilityAsk['abilities'], more: Partial<AbilityAsk> = {}): AbilityAsk => ({ kind: 'ask', callId: 's0-1', method: 'getAbilityToPlay', hostCard: HOST, abilities, triggerEvent: null, ...more });

const TRIGGER = ability(900, 'Whenever you cast a noncreature spell, create a 1/1 colorless Servo artifact creature token.');
const PLUS = ability(901, '+1: You lose 1 life.');
const MINUS = { kind: 'spellAbility', id: 902, label: '-3: Each opponent sacrifices a creature.', at: 1 } as const;

describe('a one-ability getAbilityToPlay', () => {
  it('is answered with that ability when the bridge names nothing withheld: a trigger’s ask, whatever its host', () => {
    expect(oneAbility(ask([TRIGGER]))).toEqual(TRIGGER);
    expect(selfAnswer(ask([TRIGGER]))).toEqual({ method: 'getAbilityToPlay', reply: TRIGGER });
  });

  it('is a question beside what the clicked permanent cannot take now: the seat sees the rest greyed', () => {
    expect(oneAbility(ask([PLUS], { withheld: [MINUS] }))).toBeNull();
    expect(selfAnswer(ask([PLUS], { withheld: [MINUS] }))).toBeNull();
    expect(oneAbility(ask([PLUS], { withheld: [] }))).toEqual(PLUS);
  });

  it('is a question with two abilities or none, and from a land card off the battlefield unless it plays the land', () => {
    expect(oneAbility(ask([PLUS, TRIGGER]))).toBeNull();
    expect(oneAbility(ask([]))).toBeNull();
    const cycling = ability(903, 'Cycling {2}');
    expect(oneAbility(ask([cycling], { hostLand: { zone: 'Hand' } }))).toBeNull();
    expect(oneAbility(ask([{ ...cycling, playsLand: true }], { hostLand: { zone: 'Hand' } }))).toEqual({ ...cycling, playsLand: true });
    expect(oneAbility(ask([cycling], { hostLand: { zone: 'Battlefield' } }))).toEqual(cycling);
  });
});

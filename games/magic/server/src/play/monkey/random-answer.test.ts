/*
 * The monkey's random answer is a legal one: what it sends is what the seat's own prompt would let
 * it send. Atraxa's per-type sheet (an `order` with `oneEach`) was answered with two cards for one
 * type, which the server refused and the seat then waited on for five minutes (monkey run
 * 46600330053).
 */
import type { ServerFrame } from '@hadoku/forge-wire';
import { describe, expect, it } from 'vitest';

import { orderProblems } from '../../../../ui/src/play/prompts/rules.ts';
import { eachTypeAsk } from '../each-type.ts';

import { randomAnswer, type LiveAsk } from './random-answer.ts';
import { makeRng } from './rng.ts';

type ChoicesAsk = Extract<ServerFrame, { kind: 'ask'; method: 'getChoices' }>;
type OrderAsk = Extract<LiveAsk, { method: 'order' }>;

const card = (id: number) => ({ kind: 'card' as const, id });

/** Atraxa's first type question as the bridge marks it: ten revealed cards, two of them filling two types. */
const atraxa: ChoicesAsk = {
  kind: 'ask',
  callId: 's0-102',
  method: 'getChoices',
  message: 'Choose a card type',
  min: 1,
  max: 1,
  choices: ['Artifact', 'Creature', 'Enchantment', 'Instant', 'Land', 'Sorcery'].map((label, i) => ({ key: `c${i}`, label, ref: null })),
  selected: [],
  eachType: {
    cards: [
      { card: card(1), name: 'Ornithopter', types: ['Artifact', 'Creature'] },
      { card: card(2), name: 'Sol Ring', types: ['Artifact'] },
      { card: card(3), name: 'Llanowar Elves', types: ['Creature'] },
      { card: card(4), name: 'Grizzly Bears', types: ['Creature'] },
      { card: card(5), name: 'Forest', types: ['Land'] },
      { card: card(6), name: 'Swamp', types: ['Land'] },
      { card: card(7), name: 'Opt', types: ['Instant'] },
      { card: card(8), name: 'Dryad Arbor', types: ['Creature', 'Land'] },
      { card: card(9), name: 'Pacifism', types: ['Enchantment'] },
      { card: card(10), name: 'Divination', types: ['Sorcery'] },
    ],
    chosen: { zone: 'hand' as const },
    rest: { zone: 'library' as const, end: 'bottom' as const, first: 'top' as const },
    text: 'When Atraxa, Grand Unifier enters, reveal the top ten cards of your library. For each card type, you may put a card of that type from among the revealed cards into your hand. Put the rest on the bottom of your library in a random order.',
  },
};

describe('randomAnswer on a per-type sheet', () => {
  const sheet = eachTypeAsk(atraxa) as OrderAsk;

  it('never puts two cards in for one type, over a thousand seeds', () => {
    const refused: string[] = [];
    let filled = 0;
    for (let seed = 1; seed <= 1000; seed += 1) {
      const { result } = randomAnswer(makeRng(seed), sheet) as { result: { ordered: string[]; rememberDecision: boolean; rest?: string[] } };
      const problems = orderProblems(sheet, result);
      if (problems.length > 0) refused.push(`seed ${seed}: ${result.ordered.join(',')} — ${problems.join('; ')}`);
      filled = Math.max(filled, result.ordered.length);
    }
    expect(refused).toEqual([]);
    // Still a random answer over the whole range: some seed fills every type.
    expect(filled).toBe(sheet.oneEach!.length);
  });
});

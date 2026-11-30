/**
 * A spell whose modes may be picked more than once (`modes.repeat`: Mystic Confluence, a Season), as
 * one question: each mode is counted, not ticked, and a Season's pawprints are its budget. Forge asks
 * such a spell one mode at a time; the server asks the seat this once and answers Forge's later
 * questions from the reply (`games/magic/server/src/play/modes.ts`), which names a mode once per pick.
 *
 * Season of Loss reached its player as three separate "Choose a mode" questions with no budget shown,
 * and stopping early meant pressing OK with nothing ticked: here the pawprints spent and left are
 * drawn, a mode's + greys once the pawprints left no longer pay for it, and OK takes any count from
 * `min` up.
 */

import { useState } from 'react';

import { promptText } from './lookup.ts';
import { PromptShell } from './PromptShell.tsx';
import { RulesText } from './RulesText.tsx';
import { assertAnswerable, checkedReply, type AskOf, type PromptProps } from './types.ts';
import './modes-prompt.css';

/** What one question for every mode spends, counts and answers. */
export interface ModeTally {
  /** Each mode's cost: its pawprints, or 1 for a spell that counts modes. */
  readonly costs: readonly number[];
  /** The budget: pawprints, or modes. */
  readonly budget: number;
  readonly min: number;
  readonly pawprints: boolean;
}

export function modeTally(ask: AskOf<'getChoices'>): ModeTally {
  const costs = ask.choices.map((_, i) => ask.modes?.costs?.[i] ?? 1);
  return { costs, budget: ask.max, min: Math.max(0, ask.min), pawprints: ask.modes?.costs !== undefined };
}

export function spentOf(tally: ModeTally, counts: readonly number[]): number {
  return counts.reduce((sum, n, i) => sum + n * tally.costs[i]!, 0);
}

/** Whether one more of mode `i` still fits the budget. */
export function canAdd(tally: ModeTally, counts: readonly number[], i: number): boolean {
  return spentOf(tally, counts) + tally.costs[i]! <= tally.budget;
}

export function modesProblems(tally: ModeTally, counts: readonly number[]): string[] {
  const picked = counts.reduce((a, b) => a + b, 0);
  const problems: string[] = [];
  if (picked < tally.min) problems.push(`choose at least ${tally.min}`);
  if (spentOf(tally, counts) > tally.budget) problems.push(`choose at most ${tally.budget}`);
  return problems;
}

/** The reply: each mode's key once per pick, in the order Forge listed the modes. */
export function modesReply(ask: AskOf<'getChoices'>, counts: readonly number[]): string[] {
  return ask.choices.flatMap((c, i) => Array.from({ length: counts[i] ?? 0 }, () => c.key));
}

function Paws({ n, lit, testId }: { n: number; lit?: number; testId?: string }) {
  return (
    <span className="modes-prompt__paws" data-testid={testId}>
      {Array.from({ length: n }, (_, i) => (
        <i key={i} className="ms ms-paw modes-prompt__paw" data-lit={lit === undefined || i < lit ? '' : undefined} aria-hidden />
      ))}
    </span>
  );
}

export function ModesPrompt({ ask, onAnswer }: PromptProps<'getChoices'>) {
  const tally = modeTally(ask);
  const [counts, setCounts] = useState<number[]>(() => ask.choices.map(() => 0));
  const spent = spentOf(tally, counts);
  const problems = modesProblems(tally, counts);
  const step = (i: number, by: 1 | -1): void => {
    if (by === 1 && !canAdd(tally, counts, i)) return;
    setCounts((now) => now.map((n, j) => (j === i ? Math.max(0, n + by) : n)));
  };
  const submit = (): void => {
    assertAnswerable('getChoices', modesProblems(tally, counts));
    onAnswer(checkedReply('getChoices', modesReply(ask, counts)));
  };
  return (
    <PromptShell method="getChoices" title={promptText(ask.message)} problems={problems} onSubmit={submit}>
      <p className="prompt__hint" data-testid="prompt-bounds" data-spent={spent} data-budget={tally.budget}>
        {tally.pawprints ? <Paws n={tally.budget} lit={spent} testId="prompt-paw-budget" /> : `${spent} / ${tally.budget}`}
      </p>
      <ul className="prompt__list modes-prompt" data-testid="prompt-modes">
        {ask.choices.map((c, i) => (
          <li key={c.key} data-key={c.key} data-count={counts[i]} data-testid="prompt-mode">
            {tally.pawprints && <Paws n={tally.costs[i]!} />}
            <button type="button" className="modes-prompt__text" data-testid="prompt-mode-add" disabled={!canAdd(tally, counts, i)} onClick={() => step(i, 1)}>
              <RulesText text={c.label} />
            </button>
            <span className="modes-prompt__count">
              <button type="button" data-testid="prompt-mode-less" aria-label="One fewer" disabled={counts[i] === 0} onClick={() => step(i, -1)}>
                −
              </button>
              <output data-testid="prompt-mode-count">{counts[i]}</output>
              <button type="button" data-testid="prompt-mode-more" aria-label="One more" disabled={!canAdd(tally, counts, i)} onClick={() => step(i, 1)}>
                +
              </button>
            </span>
          </li>
        ))}
      </ul>
    </PromptShell>
  );
}

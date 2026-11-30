/*
 * Which of a cube's draft formats a pod deals, and the rounds it deals from it.
 *
 * A ruleset's draft part stores a cube's own formats (`RulesetDraft`, mapped from Cube Cobra's
 * `formats[]` at import): each a seat range and a list of packs, every pack a size and its steps. A
 * room copies the ruleset when its cube is chosen; this file turns it and the room's plan into what
 * `deal()` and `createDraft()` take.
 *
 * The plan stays the leader's three sources (`DraftPlan`): what stops being three is the deal. A
 * format's pack `i` draws from `plan.rounds[i % 3]`, and packs of one source share one shuffled copy
 * (`deal.ts`), so no card repeats until the cube runs out. A plan with a realistic round ignores
 * formats: its boosters are Forge's, fetched per plan round before the deal.
 */

import type { DraftFormat, DraftPlan, DraftStep, PoolSource, RulesetDraft } from '@hadoku/shared';
import type { DealRound } from './deal.ts';

/** One round of a deal: where its packs come from, how many cards each holds, and the steps each goes round with (`null`: pick 1, pass). */
export interface FormatRound extends DealRound {
  steps: readonly DraftStep[] | null;
}

/**
 * The format a pod of `seats` drafts: the ruleset's `choice` when it names one, else the first format
 * whose seat range holds the seat count, else none (the ordinary draft). No match is not an error.
 */
export function formatFor(draft: RulesetDraft | null | undefined, seats: number): DraftFormat | null {
  if (draft === null || draft === undefined) return null;
  if (draft.choice !== null) {
    const chosen = draft.formats[draft.choice];
    if (chosen !== undefined) return chosen;
  }
  return draft.formats.find(({ seats: [min, max] }) => seats >= min && seats <= max) ?? null;
}

function isRealistic(src: PoolSource): boolean {
  return src.kind === 'set' && src.style === 'realistic';
}

/**
 * Every round the deal makes: the format's packs, each drawing from the plan's sources in turn, or,
 * with no format or a realistic round in the plan, the plan's own rounds at `defaultSize`, pick 1, pass.
 */
export function formatRoundsOf(plan: DraftPlan, format: DraftFormat | null, defaultSize: number): FormatRound[] {
  if (format === null || plan.rounds.some(isRealistic)) {
    return plan.rounds.map((source) => ({ source, size: defaultSize, steps: null }));
  }
  return format.packs.map((pack, i) => ({ source: plan.rounds[i % plan.rounds.length]!, size: pack.size, steps: pack.steps }));
}

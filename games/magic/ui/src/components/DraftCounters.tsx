/**
 * Pack and pick counters, and the step the pack in front of the seat is at.
 *
 * The pick counter counts keeps: the "of" is the round's keeps per seat (`picksPerRound`), fewer than a
 * pack's cards when a cube's format burns some. On a format's step (`viewer.step`) a mark sits under
 * them: a keep's tick or a burn's flame, and one pip per card the step takes, filled as it is done. No
 * words: the glyph and the pips say it.
 */

import type { DraftView } from '../draft/types.ts';
import { stepOf } from '../draft/table.ts';
import { StepGlyph } from './BurnPile.tsx';

export function DraftCounters({ view }: { view: DraftView }) {
  const step = stepOf(view);
  return (
    <div className="counters" data-testid="counters">
      <div className="counter">
        <span className="counter__label">Pack</span>
        <span className="counter__value" data-testid="pack-number">
          {view.packNumber}
        </span>
        <span className="counter__of">of {view.packCount}</span>
      </div>
      <div className="counter">
        <span className="counter__label">Pick</span>
        <span className="counter__value" data-testid="pick-number">
          {view.pickNumber}
        </span>
        <span className="counter__of">of {view.picksPerRound ?? view.packSize}</span>
      </div>
      {step !== undefined && (
        <div className="counter counter--step" data-testid="draft-step" data-kind={step.kind} data-n={step.n} data-done={step.done} aria-hidden="true">
          <StepGlyph kind={step.kind} />
          <span className="counter__pips">
            {Array.from({ length: step.n }, (_, i) => (
              <span key={i} className="counter__pip" data-filled={i < step.done ? '' : undefined} />
            ))}
          </span>
        </div>
      )}
    </div>
  );
}

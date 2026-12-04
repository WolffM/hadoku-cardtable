/*
 * The turn's steps in order, our words for them, and the portrait phase bar's five segments (Begin,
 * Main, Combat, Main 2, End). The desktop rail (`PhaseRail.tsx`'s `railRows`) draws every step, with
 * combat as one row outside combat; the portrait bar groups them into five. Both read `PHASE_ORDER`, so
 * the two never disagree on which step belongs to which part of the turn, and both name a step by
 * `PHASE_LABEL`.
 *
 * Pure and framework-free: `PhaseRail.tsx` is its only caller.
 */

/** Forge's `PhaseType` constants (`PhaseType.java:16-28`) in turn order, grouped the way a turn is. */
export const PHASE_ORDER: ReadonlyArray<{ phase: string; group: string }> = [
  { phase: 'UNTAP', group: 'begin' },
  { phase: 'UPKEEP', group: 'begin' },
  { phase: 'DRAW', group: 'begin' },
  { phase: 'MAIN1', group: 'main1' },
  { phase: 'COMBAT_BEGIN', group: 'combat' },
  { phase: 'COMBAT_DECLARE_ATTACKERS', group: 'combat' },
  { phase: 'COMBAT_DECLARE_BLOCKERS', group: 'combat' },
  { phase: 'COMBAT_FIRST_STRIKE_DAMAGE', group: 'combat' },
  { phase: 'COMBAT_DAMAGE', group: 'combat' },
  { phase: 'COMBAT_END', group: 'combat' },
  { phase: 'MAIN2', group: 'main2' },
  { phase: 'END_OF_TURN', group: 'end' },
  { phase: 'CLEANUP', group: 'end' },
];

/** Our words for Forge's `PhaseType` constants: the rail's names for its steps. */
export const PHASE_LABEL: Readonly<Record<string, string>> = {
  UNTAP: 'Untap',
  UPKEEP: 'Upkeep',
  DRAW: 'Draw',
  MAIN1: 'Main 1',
  COMBAT_BEGIN: 'Beginning of combat',
  COMBAT_DECLARE_ATTACKERS: 'Declare attackers',
  COMBAT_DECLARE_BLOCKERS: 'Declare blockers',
  COMBAT_FIRST_STRIKE_DAMAGE: 'First-strike damage',
  COMBAT_DAMAGE: 'Combat damage',
  COMBAT_END: 'End of combat',
  MAIN2: 'Main 2',
  END_OF_TURN: 'End step',
  CLEANUP: 'Cleanup',
};

/** The five groups the portrait bar always shows, in turn order — never more, never fewer. */
const SEGMENT_GROUPS = ['begin', 'main1', 'combat', 'main2', 'end'] as const;

export type SegmentGroup = (typeof SEGMENT_GROUPS)[number];

/** Settled 2's own words for the five segments. */
const SEGMENT_LABEL: Readonly<Record<SegmentGroup, string>> = {
  begin: 'Begin',
  main1: 'Main',
  combat: 'Combat',
  main2: 'Main 2',
  end: 'End',
};

/** One of the portrait phase bar's five boxes. */
export interface PhaseSegment {
  group: SegmentGroup;
  /** "Begin" / "Main" / "Combat" / "Main 2" / "End" — Settled 2's words, never Forge's. */
  label: string;
  /** This segment's steps, in turn order: Begin has 3, Main 1, Combat 6, Main 2 1, End 2. */
  steps: readonly string[];
  /** Whether the view's current phase is one of this segment's steps. Exactly one segment is current, or none (an unknown phase, or no view yet). */
  current: boolean;
  /** The current step's own name (`rowLabel`'s), only when this segment is current — Settled 2: "the current one widened to show its step name". */
  stepLabel: string | null;
  /** How many steps this segment has — the tick count Settled 2 asks for ("ticks for its sub-steps"). */
  tickCount: number;
  /** The current step's position within `steps`, or -1 when this segment is not current. */
  tickIndex: number;
}

/**
 * The portrait phase bar's five segments, always in the same order, for the
 * view's current phase (`null` before a view exists). A phase Forge sends
 * that is not one of the thirteen (or no phase yet) leaves every segment
 * `current: false` — the bar shows all five labels and nothing is widened,
 * same honesty `PhaseRail`'s `at < 0` case already keeps for the desktop rail.
 *
 * `rowLabel` is the caller's own step-name function (`PhaseRail.tsx`'s, which
 * reads `PHASE_LABEL`).
 */
export function phaseSegmentsOf(currentPhase: string | null, rowLabel: (phase: string) => string): PhaseSegment[] {
  return SEGMENT_GROUPS.map((group) => {
    const steps = PHASE_ORDER.filter((p) => p.group === group).map((p) => p.phase);
    const tickIndex = currentPhase === null ? -1 : steps.indexOf(currentPhase);
    const current = tickIndex >= 0;
    return {
      group,
      label: SEGMENT_LABEL[group],
      steps,
      current,
      stepLabel: current ? rowLabel(currentPhase as string) : null,
      tickCount: steps.length,
      tickIndex,
    };
  });
}

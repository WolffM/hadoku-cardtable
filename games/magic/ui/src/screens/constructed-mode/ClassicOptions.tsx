/*
 * Classic's options: the room's format (the leader's tabs and year, or the
 * pool as text for everyone else) — one line. Hand smoothing is in the room's
 * Match rules (`MatchRules.tsx`). Classic always plays one era: the whole
 * library is Free play, a mode of its own (`FreePlayPicker.tsx`), which
 * replaced Classic's Free pick switch (2026-11-30).
 *
 * The format tab selector is wave 48 §U's. The row opened the deck card ("Your
 * deck"), moved beside the mode row (the operator, 2026-10-21), and came back
 * to the deck card under its filter row, where Free play's shelves sit (the
 * operator, 2026-12-07). A room that draws no deck card keeps it beside the
 * mode row (`magic-room-ui.tsx`).
 * The year is a slider, not a dropdown of full dates and set names (the
 * operator, 2026-11-02: "lets get rid of the dropdown and just make it a
 * left-to-right slider"). The tabs stay: a year does not name its format, since
 * Standard, Modern, Legacy and Vintage each have an era in most years from 2011 on.
 */

import { useEffect, useState } from 'react';
import { eraLabel } from '@hadoku/shared';

import { YearSlider } from '../../components/YearSlider.tsx';
import { erasOf, FORMAT_TABS, type FormatFamily, type TableFormat } from '../tables.ts';
import { eraStops, FormatTabs } from './FormatTabs.tsx';

function poolLabel(formats: readonly TableFormat[], id: string): string {
  return formats.some((f) => f.id === id) ? eraLabel(id) : id;
}

export function ClassicOptions({
  formats,
  poolId,
  leader,
  disabled,
  onPool,
}: {
  formats: readonly TableFormat[];
  /** The room's pool: an era's id. */
  poolId: string;
  /** Only the leader moves the room; everybody else reads the pool as text. */
  leader: boolean;
  /** A start is in flight or a match is live. */
  disabled: boolean;
  /** Ask the room to move to `poolId`; `settled` runs once it has answered, either way. */
  onPool: (poolId: string, settled: () => void) => void;
}) {
  /**
   * The year the leader last chose, from the moment it is chosen until the room answers: the slider
   * holds it rather than spring back to the room's year for the round trip and then jump forward.
   * A refusal clears it, and the slider is back on what the room is on, beside the room's own words.
   */
  const [asked, setAsked] = useState<string | null>(null);
  const shownPool = asked ?? poolId;
  const ask = (id: string): void => {
    setAsked(id);
    onPool(id, () => setAsked((now) => (now === id ? null : now)));
  };
  /** Which tab the table is on: its era's family. */
  const tabOfPool = formats.find((f) => f.id === shownPool)?.family ?? 'standard';
  /**
   * The LEADER's format tab (operator, 2026-10-05: *"i'll need a tab selector
   * at the top for picking the format as well obviously"*).
   *
   * Opens on the table's own era's family and FOLLOWS it there — the effect
   * below re-syncs whenever the pool moves (every write that moved the room's
   * pool, mine or another browser's) and whenever `tabOfPool` does, which
   * without a pool move is only the catalogue arriving after the room and
   * naming the era's family at last. A tab press moves the room onto that
   * tab's newest year at once (the operator, 2026-10-07: "selecting modern
   * should default the year selection to the first available").
   */
  const [formatTab, setFormatTab] = useState<FormatFamily>(tabOfPool);
  useEffect(() => setFormatTab(tabOfPool), [shownPool, tabOfPool]);

  return (
    <>
      {/* The table's pool: one pool, both seats, checked against the same
          list, across every format family alike (wave 48 §U). The
          LEADER gets the tabs and the year; everybody else reads the same
          pool as text and cannot move it. */}
      {leader && (
        <>
          <FormatTabs
            tabs={FORMAT_TABS}
            value={formatTab}
            disabled={disabled}
            testId="format"
            onChoose={(tab) => {
              setFormatTab(tab);
              const first = erasOf(formats, tab)[0];
              if (first !== undefined && formats.find((f) => f.id === shownPool)?.family !== tab) ask(first.id);
            }}
          />
          <YearSlider
            testId="format"
            label={`${FORMAT_TABS.find((t) => t.id === formatTab)!.label} year`}
            stops={eraStops(erasOf(formats, formatTab))}
            value={shownPool}
            disabled={disabled}
            busy={asked !== null}
            onChange={(id) => {
              if (id !== shownPool) ask(id);
            }}
          />
        </>
      )}
      {!leader && (
        <span className="lobby__pool" data-testid="format-fixed" data-format={poolId} aria-label={`Format: ${poolLabel(formats, poolId)}`}>
          {poolLabel(formats, poolId)}
        </span>
      )}
    </>
  );
}

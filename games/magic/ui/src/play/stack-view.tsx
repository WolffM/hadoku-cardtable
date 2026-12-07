/*
 * The stack on the board: its zone (`StackView`), which draws nothing and says how many items Forge's stack
 * holds, and portrait's read-only list of them (`StackSheet`), identical items grouped into one row
 * (`groupedStack`). Every item itself is drawn by the placed-cards layer (`live/placed.ts`), as a card at a
 * point.
 */

import type { StackEntry } from './board-view.ts';

/**
 * The stack's own zone, drawn as nothing (`board.css` keeps it invisible): the placed-cards layer
 * (`live/placed.ts`) draws every item, both seats', as a card at a point. It is where "is anything on
 * the stack" and "how many" are read: `data-count` is every item Forge's stack holds; `data-carried` is
 * how many of those a played card also stands in for, between its release and the moment `placed.ts`
 * draws it at that point (`placement.ts`'s `carryCastOffStack`), which `e2e/played-card.spec.ts` reads.
 * `data-zone`/`data-owner="table"` make it a zone.
 */
export function StackView({ count, carried }: { count: number; carried: number }) {
  return <section className="stack" aria-label="Stack" data-zone="stack" data-owner="table" data-count={count} data-carried={carried > 0 ? carried : undefined} />;
}

/** One row of {@link StackSheet}: its own display name, and how many stack items share it. */
interface StackRow {
  key: string;
  label: string;
  count: number;
}

/**
 * The stack's items as {@link StackSheet}'s rows: identical items are one row with ×N, as a battlefield
 * pile's copies are (`arrangement.ts`'s `copiesIn`). Two items are one row when both are abilities or
 * both spells, share a source card (or neither has one), and share Forge's stack text: ten untargeted
 * Valakut triggers are one row, and one of them given a target is its own. Top of the stack first, as
 * `items` is.
 */
export function groupedStack(items: readonly StackEntry[]): readonly StackRow[] {
  const order: string[] = [];
  const byKey = new Map<string, StackRow>();
  for (const item of items) {
    const key = `${item.isAbility}:${item.sourceCardId ?? `id:${item.id}`}:${item.description}`;
    const existing = byKey.get(key);
    if (existing !== undefined) {
      existing.count += 1;
      continue;
    }
    byKey.set(key, { key, label: item.sourceName ?? item.description, count: 1 });
    order.push(key);
  }
  return order.map((key) => byKey.get(key)!);
}

/**
 * Portrait's stack list, opened by tapping the stack chip and anchored under that chip. Read-only — there is nothing here to answer, only what is on the stack right
 * now and what is waiting to go on it (`Board`'s `stackShown`), so the list redraws itself on every
 * change without this component doing anything about it.
 */
export function StackSheet({ items, onClose }: { items: readonly StackEntry[]; onClose: () => void }) {
  const groups = groupedStack(items);
  return (
    <div className="stack-sheet" data-testid="stack-sheet" role="dialog" aria-label="Stack">
      <div className="stack-sheet__head">
        <h3 className="stack-sheet__title">Stack</h3>
        <button type="button" className="stack-sheet__close" aria-label="Close" onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <ul className="stack-sheet__rows">
        {groups.map((g) => (
          <li key={g.key} className="stack-sheet__row" data-testid="stack-sheet-row">
            <span className="stack-sheet__name">{g.label}</span>
            {g.count > 1 && (
              <span className="stack-sheet__count" aria-label={`${g.count} copies`}>
                ×{g.count}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

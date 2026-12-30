/*
 * The AI's deck, picked on its open seat (`http/routes.ts`'s `PUT …/ai-deck`, #371): the player's
 * own decks that bring a command zone, Random first — the draw `pickBotDeckText` makes. A refusal
 * is the screen's (`tableWrite`), shown as a refused deck load is; the select reads the table, so
 * it goes back to what the table holds. Sized as the seat's own button (`.pod-seats__action`).
 */
import { useEffect, useState } from 'react';
import { listBuiltDecks, type BuiltDeck } from '../deck/builtDecks.ts';
import './AiDeckPicker.css';

/** Whether a saved deck brings a command zone: a `[Commander]` or `[Oathbreaker]` section, as Forge's. */
export function bringsCommandZone(dck: string): boolean {
  return /^\[(?:Commander|Oathbreaker)\]/m.test(dck);
}

export function AiDeckPicker({
  current,
  disabled,
  onPick,
  list = listBuiltDecks,
}: {
  /** The pick the table holds, by name; null for Random. */
  current: string | null;
  disabled: boolean;
  /** The pick as the table takes it: the deck's `.dck`, or null for Random. */
  onPick: (dck: string | null) => void;
  list?: () => Promise<BuiltDeck[]>;
}) {
  const [offered, setOffered] = useState<BuiltDeck[] | null>(null);
  useEffect(() => {
    let live = true;
    list().then(
      (all) => {
        if (live) setOffered(all.filter((d) => bringsCommandZone(d.dck)));
      },
      () => {
        if (live) setOffered([]);
      },
    );
    return () => {
      live = false;
    };
  }, [list]);
  if (offered === null || offered.length === 0) return null;
  const value = current === null ? '' : (offered.find((d) => d.name === current)?.dck ?? '');
  return (
    <select
      className="pod-seats__action aipick"
      data-testid="ai-deck"
      aria-label="The AI's deck"
      title="The AI's deck"
      value={value}
      disabled={disabled}
      onChange={(e) => onPick(e.target.value === '' ? null : e.target.value)}
    >
      <option value="">Random</option>
      {offered.map((d) => (
        <option key={d.id} value={d.dck}>
          {d.name}
        </option>
      ))}
    </select>
  );
}

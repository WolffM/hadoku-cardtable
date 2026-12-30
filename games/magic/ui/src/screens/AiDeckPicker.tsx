/*
 * The AI's deck, picked on its open seat (`http/routes.ts`'s `PUT …/ai-deck`, #371): the player's
 * own decks that bring a command zone, Random first — the draw `pickBotDeckText` makes. A refusal
 * is the screen's (`tableWrite`), shown as a refused deck load is; the select reads the table, so
 * it goes back to what the table holds. A held pick is always shown, as its own option when no
 * saved deck carries its name (deleted or renamed: the table still plays it), so the select never
 * reads Random while the AI plays something else. Sized as the seat's own button (`.pod-seats__action`).
 */
import { useEffect, useState } from 'react';
import { listBuiltDecks, type BuiltDeck } from '../deck/builtDecks.ts';
import './AiDeckPicker.css';

/** Whether a saved deck brings a command zone: a `[Commander]` or `[Oathbreaker]` section, as Forge's. */
export function bringsCommandZone(dck: string): boolean {
  return /^\[(?:Commander|Oathbreaker)\]/m.test(dck);
}

/** The select's value for a held pick that no offered deck carries: no `.dck` reads as this, nor Random's `''`. */
const HELD = '#held';

export function AiDeckPicker({
  current,
  offer,
  disabled,
  onPick,
  list = listBuiltDecks,
}: {
  /** The pick the table holds, by name; null for Random. */
  current: string | null;
  /** Whether the room seats command decks, so the saved ones are offered; otherwise only Random and the held pick. */
  offer: boolean;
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
  if (offered === null) return null;
  const shown = offer ? offered : [];
  const match = current === null ? undefined : shown.find((d) => d.name === current);
  const held = current !== null && match === undefined;
  if (shown.length === 0 && !held) return null;
  const value = current === null ? '' : (match?.dck ?? HELD);
  return (
    <select
      className="pod-seats__action aipick"
      data-testid="ai-deck"
      aria-label="The AI's deck"
      title="The AI's deck"
      value={value}
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value !== HELD) onPick(e.target.value === '' ? null : e.target.value);
      }}
    >
      <option value="">Random</option>
      {held && <option value={HELD}>{current}</option>}
      {shown.map((d) => (
        <option key={d.id} value={d.dck}>
          {d.name}
        </option>
      ))}
    </select>
  );
}

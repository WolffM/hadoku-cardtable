/*
 * The Library's New deck: an empty deck, as it always opened, or a pasted list
 * (the operator, 2026-11-30: "make it easy to paste decklists").
 *
 * One `Modal`: a text area for the list, Empty deck and Import along its foot.
 * Import reads the list and finds every card in one lookup (`pasteDeck.ts`). A
 * list whose every line was found opens the builder at once; otherwise the
 * lines nothing answered are drawn under the list as fields, each fixed where it
 * is (Enter, or leaving it, asks again), with the count of cards found beside
 * them, and Open goes on with the cards found. Either way the builder opens on
 * `#/decks/new` with the deck's name, main deck and sideboard filled, not yet
 * saved (`newDeck.ts`'s `openNewDeck`).
 */
import { useMemo, useState } from 'react';
import { Icon } from '@wolffm/themes';

import { Modal } from '@hadoku/game-ui/components/Modal.tsx';
import { navigate } from '@hadoku/game-ui/screens/route.ts';
import { uiLength } from '@hadoku/ui-shell/settings';

import { cardLookup, type CardLookup } from './builtDecks.ts';
import { NEW_DECK, NEW_DECK_NAME, openNewDeck } from './newDeck.ts';
import { findPasted, foundCount, missed, pastedDeck, refind, type Pasted, type PastedLine } from './pasteDeck.ts';
import './PasteDeck.css';

/** The text area's placeholder: a list as a deck site exports one. */
const SAMPLE = ['4 Lightning Bolt', '4 Goblin Guide (ZEN) 126', '20 Mountain', '', 'Sideboard', '2 Smash to Smithereens'].join('\n');

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function PasteDeck({ onClose, lookup: givenLookup }: { onClose: () => void; lookup?: CardLookup }) {
  const lookup = useMemo(() => givenLookup ?? cardLookup(), [givenLookup]);
  const [text, setText] = useState('');
  const [pasted, setPasted] = useState<Pasted | null>(null);
  /** A missed line's text as it is being fixed, by its line number. */
  const [edits, setEdits] = useState<ReadonlyMap<number, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const misses = pasted === null ? [] : missed(pasted);
  const found = pasted === null ? 0 : foundCount(pasted);

  const open = (deck: Pasted): void => {
    openNewDeck({ name: deck.name, ...pastedDeck(deck, deck.name ?? NEW_DECK_NAME) });
  };

  const importList = (): void => {
    setBusy(true);
    setError(null);
    findPasted(text, lookup).then(
      (read) => {
        setBusy(false);
        if (read.lines.length === 0) setError('No cards in that list.');
        else if (missed(read).length === 0) open(read);
        else {
          setEdits(new Map());
          setPasted(read);
        }
      },
      (err: unknown) => {
        setBusy(false);
        setError(message(err));
      },
    );
  };

  const fix = (line: PastedLine): void => {
    const next = edits.get(line.at)?.trim();
    if (next === undefined || next === line.text || next === '') return;
    refind(line, next, lookup).then(
      (fixed) => setPasted((p) => (p === null ? p : { ...p, lines: p.lines.map((l) => (l.at === line.at ? fixed : l)) })),
      (err: unknown) => setError(message(err)),
    );
  };

  return (
    <Modal
      title="New deck"
      testId="new-deck"
      wide
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button" data-testid="new-deck-empty" onClick={() => navigate({ kind: 'decks', draftId: NEW_DECK })}>
            Empty deck
          </button>
          <button
            type="button"
            className="button ct-modal__primary"
            data-testid="new-deck-import"
            disabled={busy || text.trim() === '' || (pasted !== null && found === 0)}
            onClick={() => (pasted === null ? importList() : open(pasted))}
          >
            {pasted === null ? 'Import' : 'Open'}
          </button>
        </>
      }
    >
      <textarea
        className="paste-deck__list"
        data-testid="new-deck-list"
        aria-label="deck list"
        placeholder={SAMPLE}
        rows={12}
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setPasted(null);
        }}
      />
      {error !== null && (
        <p className="ct-error" role="alert" data-testid="new-deck-error">
          {error}
        </p>
      )}
      {pasted !== null && misses.length > 0 && (
        <div className="paste-deck__review">
          <span className="paste-deck__found" data-testid="new-deck-found">
            <Icon name="check" size={uiLength('0.9rem')} />
            {found}
          </span>
          <ul className="paste-deck__misses">
            {misses.map((line) => (
              <li key={line.at}>
                <input
                  type="text"
                  data-testid="new-deck-miss"
                  aria-label="card line"
                  aria-invalid="true"
                  spellCheck={false}
                  value={edits.get(line.at) ?? line.text}
                  onChange={(e) => {
                    const value = e.target.value;
                    setEdits((m) => new Map(m).set(line.at, value));
                  }}
                  onBlur={() => fix(line)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    fix(line);
                  }}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}

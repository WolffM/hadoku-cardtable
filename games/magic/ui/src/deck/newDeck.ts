/*
 * `#/decks/new` and what it opens on: a deck built from nothing (`DeckScreen.tsx`'s
 * `BuiltDeckScreen`). Its own module, so the Library's New deck (`PasteDeck.tsx`) can open the
 * builder on a pasted list without bundling the builder into the Library.
 *
 * `handoff` carries one screen's state to the next mount: a new deck's first save remounts the
 * builder at the deck's own id, on the very state it left, and a pasted list opens `#/decks/new`
 * on its cards.
 */
import { FREE_PICK, type DraftCard } from '@hadoku/shared';
import { navigate } from '@hadoku/game-ui/screens/route.ts';

import type { BuiltDeck } from './builtDecks.ts';

/** `#/decks/new`: a deck built from nothing, not yet saved. */
export const NEW_DECK = 'new';

/** What a new deck is called until it is named. */
export const NEW_DECK_NAME = 'New deck';

/** One screen's state, handed to the screen the first save remounts it as, or a pasted deck to `#/decks/new`. */
export interface Handoff {
  /** The deck as stored; null for a deck not saved yet. */
  deck: BuiltDeck | null;
  name: string;
  format: string;
  dck: string;
  faces: readonly DraftCard[];
  query: string;
  results: readonly DraftCard[];
}

/** By the deck id the next screen mounts at; that screen takes its entry and deletes it. */
export const handoff = new Map<string, Handoff>();

/** `#/decks/new`, opened on a deck not saved yet: a pasted list's name, `.dck` and faces. */
export function openNewDeck(deck: { name: string | null; dck: string; faces: readonly DraftCard[] }): void {
  handoff.set(NEW_DECK, { deck: null, name: deck.name ?? NEW_DECK_NAME, format: FREE_PICK, dck: deck.dck, faces: deck.faces, query: '', results: [] });
  navigate({ kind: 'decks', draftId: NEW_DECK });
}

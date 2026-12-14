/*
 * `#/decks/new` and what it opens on: a deck built from nothing (`DeckScreen.tsx`'s
 * `BuiltDeckScreen`). Its own module, so the Library's New deck can open the builder without
 * bundling the builder into the Library.
 *
 * `handoff` carries one screen's state to the next mount: a new deck's first save remounts the
 * builder at the deck's own id, on the very state it left.
 */
import type { DraftCard } from '@hadoku/shared';

import type { BuiltDeck } from './builtDecks.ts';

/** `#/decks/new`: a deck built from nothing, not yet saved. */
export const NEW_DECK = 'new';

/** What a new deck is called until it is named. */
export const NEW_DECK_NAME = 'New deck';

/** One screen's state, handed to the screen the first save remounts it as. */
export interface Handoff {
  /** The deck as stored. */
  deck: BuiltDeck;
  name: string;
  format: string;
  dck: string;
  faces: readonly DraftCard[];
  query: string;
  results: readonly DraftCard[];
  /** What `results` are the list of (its query, format, chips and sort), and whether a full page says there may be more. */
  listed: { key: string; more: boolean };
}

/** By the deck id the next screen mounts at; that screen takes its entry and deletes it. */
export const handoff = new Map<string, Handoff>();


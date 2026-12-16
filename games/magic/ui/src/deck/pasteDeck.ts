/*
 * A pasted deck list, made a deck: its lines read by `@hadoku/carddata/card-list` (the reader the
 * cube import uses too), their names found in one lookup (`builtDecks.ts`'s `CardLookup`), and the
 * cards found written as the `.dck` the builder opens on (`PasteDeck.tsx`, `DeckScreen.tsx`).
 *
 * A line is found or missed as a whole. A missed line keeps its text, so it can be fixed where it is
 * and asked again on its own (`refind`). A basic land is found by its name alone: the builder draws
 * basics from its counters and needs no face for one.
 */
import { readCardList, type ListLine } from '@hadoku/carddata/card-list';
import type { DeckEntry } from '@hadoku/carddata/dck';
import { BASIC_LAND_NAMES, basicLand, cardRequestOf, mergeEntries } from '@hadoku/deck';
import type { DraftCard } from '@hadoku/shared';

import { cardRef } from '@hadoku/carddata/art';

import { dckTextOf } from '../draft/deckFromPool.ts';
import { byNameAlone, emptyBuild } from './build.ts';
import type { CardLookup } from './builtDecks.ts';

/** One line of the paste, and the card it names: a face, `basic` for a basic land, `null` when nothing answered. */
export interface PastedLine extends ListLine {
  readonly card: DraftCard | 'basic' | null;
}

export interface Pasted {
  /** The deck's name, when the paste carried one. */
  readonly name: string | null;
  /** The lines of the deck's boards (main, sideboard, command zone), in the order pasted. */
  readonly lines: readonly PastedLine[];
}

const BASIC_BY_LOWER = new Map(BASIC_LAND_NAMES.map((n) => [n.toLowerCase(), n]));

/** `lines` with their cards: one lookup for every name not a basic. */
async function find(lines: readonly ListLine[], lookup: CardLookup): Promise<PastedLine[]> {
  // Each by its name and the set its line names (`cardRef`): the card as that set printed it, when it did.
  const refs = [...new Set(lines.filter((l) => !BASIC_BY_LOWER.has(l.name.toLowerCase())).map((l) => cardRef(l.name, l.set)))];
  const cards = refs.length === 0 ? [] : await lookup(refs, []);
  const byRef = new Map(refs.map((ref, i) => [ref, cards[i] ?? null]));
  return lines.map((l) => {
    const basic = BASIC_BY_LOWER.get(l.name.toLowerCase());
    return basic !== undefined ? { ...l, name: basic, card: 'basic' } : { ...l, card: byRef.get(cardRef(l.name, l.set)) ?? null };
  });
}

/** The paste's deck lines (a site's "considering" list left out), each with its card. */
export async function findPasted(text: string, lookup: CardLookup): Promise<Pasted> {
  const list = readCardList(text, { deck: true });
  return { name: list.name, lines: await find(list.lines.filter((l) => l.board !== 'maybe'), lookup) };
}

/**
 * A missed line, as fixed in place: read again and asked again on its own. It keeps its place and
 * its board, unless the new text says `SB:`; text that names no card is missed again.
 */
export async function refind(line: PastedLine, text: string, lookup: CardLookup): Promise<PastedLine> {
  const read = readCardList(text).lines[0];
  if (read === undefined) return { ...line, text, card: null };
  const [found] = await find([{ ...read, at: line.at, text, board: read.board === 'sideboard' ? 'sideboard' : line.board }], lookup);
  return found!;
}

/** The lines no card answered. */
export function missed(pasted: Pasted): PastedLine[] {
  return pasted.lines.filter((l) => l.card === null);
}

/** How many cards the found lines hold, copies counted. */
export function foundCount(pasted: Pasted): number {
  return pasted.lines.reduce((n, l) => n + (l.card === null ? 0 : l.count), 0);
}

/** Whether a line named a printing that was found: the set it names printed the card it found. */
function printed(line: PastedLine): boolean {
  return line.set !== null && line.card !== null && line.card !== 'basic' && line.card.setCode.toUpperCase() === line.set;
}

/**
 * The deck the found lines make, as `.dck` text, and the faces its cards are drawn with. A missed
 * line is left out. A line that named a printing keeps it as the deck's own choice of art; any other
 * card goes by its name alone, as one added from the builder's list does (`build.ts`'s `byNameAlone`).
 */
export function pastedDeck(pasted: Pasted, name: string): { dck: string; faces: DraftCard[] } {
  const entries = (board: 'main' | 'sideboard' | 'command'): DeckEntry[] =>
    mergeEntries(
      pasted.lines.flatMap((l) => (l.board !== board || l.card === null ? [] : [{ count: l.count, card: l.card === 'basic' ? basicLand(l.name) : printed(l) ? cardRequestOf(l.card) : byNameAlone(cardRequestOf(l.card)) }])),
    );
  const faces = new Map<string, DraftCard>();
  for (const l of pasted.lines) if (l.card !== null && l.card !== 'basic') faces.set(l.card.name, l.card);
  const command = entries('command');
  return { dck: dckTextOf({ ...emptyBuild(name), main: entries('main'), sideboard: entries('sideboard'), ...(command.length === 0 ? {} : { command }) }), faces: [...faces.values()] };
}

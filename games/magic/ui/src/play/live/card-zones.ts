/*
 * Where every card a view lists is: the one place the board's motion layers ask "which zone is card X in,
 * and whose". A card moving between zones is drawn by the layer that owns where it starts or ends —
 * `departures.ts` off a battlefield, `view-diff.ts`'s arrivals onto one, `placed.ts` off the stack,
 * `pile-flights.ts` between a library and a pile — and each reads the card's two places from here, so a
 * move into a library is one zone to all of them, wherever it came from.
 *
 * A library is a place like any other: every seat gets every library's ids (`BoardPlayer.libraryIds`,
 * never their faces), so a card shuffled or tucked into one is found in it on both screens. A hand the
 * viewer does not see lists only the cards it was shown (`handShown`). The stack lists the cards its
 * spells are (`sourceCardId` of a spell, never an ability's source, which is still where it was).
 */

import type { BoardView } from '../board-view.ts';

/** A zone a card can be in. */
export type CardZone = 'battlefield' | 'stack' | 'graveyard' | 'exile' | 'hand' | 'command' | 'library';

/** Where a card is: its zone, and the player whose zone it is (null for the stack, which is the table's). */
export interface CardPlace {
  readonly zone: CardZone;
  readonly playerId: number | null;
}

/**
 * Every card `view` lists, by id, and where. A card in two lists at once (Forge moves it in one packet and
 * the projection lists it in the other a frame late) is where it is drawn first: a battlefield, the
 * stack, a graveyard, an exile, a hand, a command zone, then a library — the order `departures.ts` always
 * found a card's destination in. Pure.
 */
export function cardPlaces(view: BoardView): Map<number, CardPlace> {
  const out = new Map<number, CardPlace>();
  const put = (id: number, zone: CardZone, playerId: number | null): void => {
    if (!out.has(id)) out.set(id, { zone, playerId });
  };
  for (const p of view.players) for (const c of p.battlefield) put(c.id, 'battlefield', p.id);
  for (const item of view.stack) if (!item.isAbility && item.sourceCardId !== null) put(item.sourceCardId, 'stack', null);
  for (const p of view.players) {
    for (const c of p.graveyard) put(c.id, 'graveyard', p.id);
    for (const c of p.exile) put(c.id, 'exile', p.id);
    for (const c of p.hand ?? []) put(c.id, 'hand', p.id);
    for (const c of p.handShown ?? []) if (c !== null) put(c.id, 'hand', p.id);
    for (const c of p.command ?? []) put(c.id, 'command', p.id);
  }
  for (const p of view.players) {
    for (const c of p.libraryTop ?? []) put(c.id, 'library', p.id);
    for (const id of p.libraryIds ?? []) put(id, 'library', p.id);
  }
  return out;
}

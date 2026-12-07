/*
 * A board view a test builds by hand: a card on the board, a seat and the view around them, each a
 * real `BoardView` value with the plainest defaults, which a case overrides where it says something.
 */
import type { DraftCard } from '@hadoku/shared';
import { draftCard } from '@hadoku/shared/draft-card.testing';

import type { BoardCard, BoardPlayer, BoardView } from './board-view.ts';

/** A vanilla `Creature` named `Card <id>` (`cardId` `c<id>`, no cost), untapped, undamaged, no counters; `over.card` merges into the card, the rest wins. */
export function boardCard(id: number, over: Omit<Partial<BoardCard>, 'card'> & { card?: Partial<DraftCard> } = {}): BoardCard {
  const { card, ...rest } = over;
  return {
    id,
    card: draftCard({ cardId: `c${id}`, name: `Card ${id}`, manaCost: [], manaValue: 0, typeLine: 'Creature', collectorNumber: String(id), ...card }),
    tapped: false,
    summoningSick: false,
    damage: 0,
    counters: [],
    attacking: false,
    blocking: false,
    token: false,
    ...rest,
  };
}

/** Seat `id`, named `P<id>`, at 20 life with every zone empty and the hand unseen: not the viewer, not active, no priority. */
export function boardPlayer(id: number, over: Partial<BoardPlayer> = {}): BoardPlayer {
  return {
    id,
    name: `P${id}`,
    life: 20,
    isViewer: false,
    isActive: false,
    hasPriority: false,
    hasLost: false,
    hand: null,
    handCount: 0,
    libraryCount: 0,
    battlefield: [],
    graveyard: [],
    exile: [],
    ...over,
  };
}

/** Frame 1 of turn 1 with `players`, no phase, nobody active, an empty stack and the game going. */
export function boardView(players: BoardPlayer[], over: Partial<BoardView> = {}): BoardView {
  return { seq: 1, title: 't', turn: 1, phase: null, activePlayerId: null, players, stack: [], gameOver: false, missingCardIds: [], ...over };
}

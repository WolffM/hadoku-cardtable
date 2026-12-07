/*
 * Cogwork Librarian (cardsfolder/c/cogwork_librarian.txt): "Draft CARDNAME
 * face up. As you draft a card, you may draft an additional card from that
 * booster pack. If you do, put CARDNAME into that booster pack."
 */

import { leavePool, say, takeSecond, type Family } from './kit.ts';

export const librarian: Family = {
  cards: {
    'Cogwork Librarian': {
      faceUp: true,
      pickUse: {
        extra: true,
        // Two cards to take: the pick and the second.
        usable: (d, seat) => (d.queues[seat]?.[0]?.length ?? 0) >= 2,
        apply: (d, e) => {
          const refused = takeSecond(e);
          if (typeof refused === 'string') return refused;
          leavePool(d, e.seat, e.holder);
          e.rest.push(e.holder);
          say(d, e.seat, 'put into the pack', { cards: [e.holder] });
        },
      },
    },
  },
};

import type { DraftCard } from '@hadoku/shared';

import { CardBack } from '../components/CardBack.tsx';

/**
 * A card this seat may not see (`BoardCard.hidden`, the stack's `StackEntry.sourceHidden`): its back,
 * at the card's own size. It is a `.card` so the inspector enlarges it like any face, and it carries
 * the tile's own id the same way. One drawing for every place a hidden card stands — a zone and the
 * stack alike.
 */
export function HiddenCard({ card }: { card: DraftCard }) {
  return <CardBack className="card" named={{ cardId: card.cardId, label: card.name }} />;
}

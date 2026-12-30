import { CardBack } from '../components/CardBack.tsx';
import { useFaces } from '../components/CardTile.tsx';
import type { TileCard } from '../components/faceCrop.ts';

/**
 * A card this seat may not see (`BoardCard.hidden`, the stack's `StackEntry.sourceHidden`): its back,
 * at the card's own size. It is a `.card` so the inspector enlarges it like any face, and it carries
 * the tile's own id the same way. One drawing for every place a hidden card stands — a zone and the
 * stack alike. A face-down permanent its controller may look at carries the card under it as its
 * one face (`adapter.ts`'s `underneath`), drawn out of sight like any tile's other faces, and the
 * inspector opens on it.
 */
export function HiddenCard({ card }: { card: TileCard }) {
  const faces = useFaces(card);
  return (
    <>
      <CardBack className="card" named={{ cardId: card.cardId, label: card.name }} faces={faces.key} />
      {faces.drawn}
    </>
  );
}

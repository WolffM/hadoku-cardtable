/**
 * The back of a card, ours and not Magic's (`card-back.css` has why): the one component that draws
 * one, wherever a card lies face down. An opponent's hand, a card held face down under another, a
 * card this seat may not see (`play/HiddenCard.tsx`), a pod's waiting packs, a pack still being
 * dealt and the zone a prompt sends cards into.
 */
import type { CSSProperties } from 'react';

import './card-back.css';

export function CardBack({
  as: Tag = 'span',
  className,
  style,
  faceDown = false,
  named,
  faces,
}: {
  /** `li` in a list of backs (a hidden hand). */
  as?: 'span' | 'li';
  /** The place's own block beside the back's, for its size and position there. */
  className?: string;
  style?: CSSProperties;
  /** A card in play that is face down, not a stand-in for one: marked for a test, hidden from a screen reader. */
  faceDown?: boolean;
  /** A face-down card the inspector enlarges like any face: its tile's id and the words a screen reader says. */
  named?: { cardId: string; label: string };
  /** The name of what is under it, drawn out of sight by `CardTile`'s `useFaces`, for the inspector. */
  faces?: string;
}) {
  const marks =
    named !== undefined
      ? { 'data-card-back': '', 'data-card-id': named.cardId, 'data-faces': faces, role: 'img', 'aria-label': named.label }
      : faceDown
        ? { 'data-card-back': '', 'aria-hidden': true }
        : {};
  return <Tag className={className === undefined ? 'card-back' : `card-back ${className}`} style={style} {...marks} />;
}

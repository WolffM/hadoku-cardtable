/*
 * The mark a player with no avatar is drawn as: our own shapes in an inline `<svg>`, no image and no
 * asset. `Avatar`'s silhouette for a face with no image unless the game registers its own
 * (`registerPlayerMark`), and what a prompt that names a player draws. Its look is
 * `player-mark.css`; `className` is the place it is drawn in.
 */

import './player-mark.css';

export function PlayerMark({ className }: { className?: string | undefined }) {
  return (
    <svg className={className === undefined ? 'player-mark' : `${className} player-mark`} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <circle className="player-mark__plate" cx="24" cy="24" r="22.5" />
      <circle className="player-mark__brow" cx="24" cy="18" r="7.5" />
      <path className="player-mark__bust" d="M10.5 40.5a13.5 13.5 0 0 1 27 0Z" />
    </svg>
  );
}

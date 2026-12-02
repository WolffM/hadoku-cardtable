/*
 * Marks we draw ourselves — shapes in an inline `<svg>`, no image, no asset —
 * shared by the board and the prompts so each is drawn once.
 */

import './marks.css';

/**
 * The mark a player with no avatar is drawn as: our own shapes in an inline
 * `<svg>`, no image and no asset (`seat.tsx`'s `PlayerFace` has the why).
 * A seat's face draws it, and so does a prompt that names a player
 * (`prompts/PromptShell.tsx`'s `promptThumb`). Its look is `marks.css`; `className` is the
 * place it is drawn in.
 */
export function PlayerMark({ className }: { className?: string | undefined }) {
  return (
    <svg className={className === undefined ? 'player-mark' : `${className} player-mark`} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <circle className="player-mark__plate" cx="24" cy="24" r="22.5" />
      <circle className="player-mark__brow" cx="24" cy="18" r="7.5" />
      <path className="player-mark__bust" d="M10.5 40.5a13.5 13.5 0 0 1 27 0Z" />
    </svg>
  );
}

/** A tick: a card picked on the board (`CardOnBoard.tsx`), a recipient given lethal damage (`prompts/AssignPrompts.tsx`). */
export function CheckMark({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M6 10.8 3.2 8 2.3 8.9 6 12.7 14 4.7 13.1 3.7Z" />
    </svg>
  );
}

/**
 * Storm, drawn: a bolt and two smaller copies trailing it, a spell and its echoes. Ours, as geometry
 * like the library mark; the one storm mark, for the storm count and the storm tag alike.
 */
export function StormArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M3.45 7.42 0.5 11.41h1.99l-1.04 3.38 3.9-4.42H3.36l1.13-2.95ZM7.63 4.5 4.06 9.33h2.41l-1.26 4.09 4.72-5.35H7.52l1.37-3.57ZM12.69 1.21 8.35 7.09h2.93l-1.53 4.98 5.75-6.51h-2.94l1.66-4.35Z" />
    </svg>
  );
}

/** An extra turn, drawn: a turn arrow come round on itself. Ours, as geometry like the library mark. */
export function ExtraTurnArt() {
  return (
    <svg className="seat__chip-art" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 2a6 6 0 1 0 5.7 7.9l-1.9-.6A4 4 0 1 1 8 4c1 0 1.9.4 2.6 1L9 6.5h5V1.5l-1.9 1.9A6 6 0 0 0 8 2Z" />
    </svg>
  );
}

/*
 * The zone and seat glyphs, ours, drawn as geometry: no font to miss a glyph, no WotC symbol near any
 * of them. Each is `aria-hidden`; the words are on the control that draws it.
 */
export function HandArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M3 4.5 8.2 2.6l3 8.4-5.2 1.9zM9.5 2.2h3.6v9h-1.5V3.7H9.5z" />
    </svg>
  );
}

/** Three stacked trapezoids (the operator, 2026-10-17). */
export function LibraryArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M4.6 1.6h6.8l2.4 3.4H2.2Z" />
      <path d="M4.6 6.2h6.8l2.4 3.4H2.2Z" />
      <path d="M4.6 10.8h6.8l2.4 3.4H2.2Z" />
    </svg>
  );
}

export function GraveyardArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M4 14V7a4 4 0 0 1 8 0v7z" />
    </svg>
  );
}

/** A ring around a diamond. */
export function ExileArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path fillRule="evenodd" d="M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13Zm0 2a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z" />
      <path d="M8 5.6 10.4 8 8 10.4 5.6 8Z" />
    </svg>
  );
}

export function MonarchArt() {
  return (
    <svg className="seat-chip__designation-art" viewBox="0 0 16 14" aria-hidden="true" focusable="false">
      <path d="M1 3.5 4.6 7 8 1.5 11.4 7 15 3.5 13.6 12H2.4Z" />
    </svg>
  );
}

export function InitiativeArt() {
  return (
    <svg className="seat-chip__designation-art" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 1 14 3.5V8c0 3.4-2.6 6-6 7-3.4-1-6-3.6-6-7V3.5Z" />
    </svg>
  );
}

/*
 * A card's corner marks, drawn once for every place that shows them: the board's `StateMarks`
 * (`Board.tsx`) and, for the copy mark, a card's tile (`../components/CardTile.tsx`), so a copy in a
 * prompt (Heirloom Epic's tap choice, Draft Major #1) reads as the copy it is, exactly as it does on
 * the battlefield. The rules are `card.css`'s `.board-card__mark*`.
 */
import type { BoardCopy } from './board-view.ts';

/** A state that draws as a corner mark. The rest of them draw as themselves. */
export type StateMark = 'sick' | 'cantBlock' | 'copy';

/**
 * The marks, as geometry we drew rather than a typeface that might not have the
 * character. 16×16,
 * currentColor, no image and nothing that could be mistaken for a WotC mark.
 */
const MARK_ART: Readonly<Record<StateMark, string>> = {
  /* A crescent: this one is asleep. */
  sick: 'M10.6 2.2a6 6 0 1 0 3.2 9.9A7 7 0 0 1 10.6 2.2Z',
  /* The shield, hollow and struck through: this one can't be in the way. */
  cantBlock:
    'M8 1.6l5.4 2v4.3c0 3.2-2.3 5.6-5.4 6.5-3.1-.9-5.4-3.3-5.4-6.5V3.6Z M8 3.3L4.2 4.7V7.9c0 2.3 1.6 4.1 3.8 4.8 2.2-.7 3.8-2.5 3.8-4.8V4.7Z M1.4 13.5L13.5 1.4l1.1 1.1L2.5 14.6Z',
  /* Two cards, one over the other: this one is a copy of another. */
  copy: 'M2.5 1H9a1 1 0 0 1 1 1v1.5H4V12H2.5a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1Z M6 4.5h7.5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z',
};

const MARK_WORD: Readonly<Record<StateMark, string>> = {
  sick: 'summoning sick',
  cantBlock: "can't block",
  copy: 'a copy',
};

/** A copy mark's tip: what the card really is, and what it copies (`BoardCard.copyOf`). */
export function copyTip({ name, printed, by }: BoardCopy): string {
  return `${printed ?? 'A copy'}, copying ${name}${by === null ? '' : ` (${by})`}`;
}

/**
 * One corner mark: the picture for the player and its word, visually hidden (`card.css`), for
 * anything that cannot see it. An item of the board's list of marks, or a lone `span` on a tile.
 */
export function CornerMark({ mark, tip, as: Item = 'li' }: { mark: StateMark; tip: string; as?: 'li' | 'span' }) {
  return (
    <Item className="board-card__mark" data-mark={mark} data-tip={tip}>
      <svg className="board-card__mark-art" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d={MARK_ART[mark]} />
      </svg>
      <span className="board-card__mark-word">{MARK_WORD[mark]}</span>
    </Item>
  );
}

/** A copy's mark on its tile, in the corner the board puts it. */
export function TileCopyMark({ copy }: { copy: BoardCopy }) {
  return (
    <span className="board-card__marks">
      <CornerMark mark="copy" tip={copyTip(copy)} as="span" />
    </span>
  );
}

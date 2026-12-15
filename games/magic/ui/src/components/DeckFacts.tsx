/**
 * What every deck screen says about a deck: the room's rules over it (`deckRuleIssues`), its points
 * against a points list's cap (`rulePoints`, `DeckPoints`) and its maindeck's colours
 * (`mainDeckColors`, `DeckColors`). The deck builder (`deck/DeckEditor.tsx`), the room's deck
 * chooser, a deck's peek, tile and table card all draw these, so a deck reads the same everywhere.
 *
 * The rules are `@hadoku/deck`'s, which cites Forge for each; this module only asks them. A room
 * whose cube carries a ruleset hands its deck part in, and the deck is checked as the room's gate
 * checks it (`http/gate.ts`): the rules laid over Limited by `rulesetPool`, then the drafted pool's
 * own two checks.
 *
 * ## The deck's colours
 *
 * Operator, wave 26: *"decks should have their corresponding mana symbols."* The MAINDECK's
 * colours, folded out of the deck's own card list by `@hadoku/deck`'s `foldDeckColors` (shared with
 * the room screen and the server's match stats), never stored, because a deck that remembered its
 * colours could disagree with the cards in it.
 */

import {
  cardKey,
  COLOR_OF_BASIC_LAND,
  deckPointsByCard,
  foldDeckColors,
  formatIssues,
  LIMITED_FORMAT,
  poolIssues,
  rulesetPool,
  type Deck,
  type DeckColor,
  type DeckIssue,
} from '@hadoku/deck';
import type { RulesetDeck } from '@hadoku/shared';

import type { DraftCard } from '../draft/types.ts';
import { ManaPip } from './ManaPip.tsx';
import './deckFacts.css';

/* ── a room's own rules ──────────────────────────────────────────────── */

/**
 * What a room's deck rules say of a drafted deck, exactly as the room's gate asks it
 * (`http/gate.ts`): the rules over Limited, then the pool's checks, which hold whatever the rules say.
 */
export function deckRuleIssues(deck: Deck, rules: RulesetDeck, pool?: Parameters<typeof poolIssues>[1]): DeckIssue[] {
  return [...formatIssues(deck, rulesetPool(LIMITED_FORMAT, rules)), ...poolIssues(deck, pool)];
}

/** A deck's points: its total, and each listed card's share of it, in the deck's order. */
export interface DeckPointsTally {
  total: number;
  cards: ReadonlyArray<{ name: string; points: number }>;
}

/** The deck's points under the rules' list, or null when the rules list none. */
export function rulePoints(deck: Deck, rules: RulesetDeck | undefined): DeckPointsTally | null {
  if (rules?.points === undefined) return null;
  const cards = deckPointsByCard(deck, new Map(Object.entries(rules.points)));
  return { total: cards.reduce((n, card) => n + card.points, 0), cards };
}

/**
 * A deck's points against the rules' cap (none: the total alone), marked when it is over: one cell
 * per point, a run per card, the cap's empty cells after them, and every cell past the cap over.
 */
export function DeckPoints({ points, max, className }: { points: DeckPointsTally; max: number | null | undefined; className: string }) {
  const cap = typeof max === 'number' ? max : null;
  const over = cap !== null && points.total > cap;
  const cells = points.cards.flatMap((card, run) => Array.from({ length: card.points }, () => ({ name: card.name, run })));
  const empty = cap === null ? 0 : Math.max(0, cap - cells.length);
  return (
    <span className={`deck-points ${className}`} data-testid="deck-points" data-over={over ? '' : undefined} title="points">
      <span className="deck-points__cells" aria-hidden="true">
        {cells.map((cell, i) => (
          <span
            key={i}
            className="deck-points__cell"
            data-testid="point-cell"
            data-card={cell.name}
            data-run={cell.run % 2 === 0 ? 'even' : 'odd'}
            data-over={cap !== null && i >= cap ? '' : undefined}
            title={cell.name}
          />
        ))}
        {Array.from({ length: empty }, (_, i) => (
          <span key={`empty${i}`} className="deck-points__cell" data-testid="point-cell" />
        ))}
      </span>
      <strong>{points.total}</strong>
      {cap !== null && `/${cap}`}
    </span>
  );
}

/* ── a deck's colours ────────────────────────────────────────────────── */

/**
 * The MAINDECK's colours — what you are playing, not what you drafted.
 *
 * The maindeck rather than the pool because a limited pool is usually all five
 * colours and saying so tells a builder nothing. Basics count: they are the
 * mana, and a deck whose spells are all Phyrexian is still the colour of its
 * lands.
 */
export function mainDeckColors(
  deck: Deck,
  index: ReadonlyMap<string, DraftCard>,
): DeckColor[] {
  const tokens: string[] = [];
  for (const entry of deck.main) tokens.push(...(index.get(cardKey(entry.card))?.manaCost ?? []));
  for (const entry of deck.basics) {
    const pip = entry.count > 0 ? COLOR_OF_BASIC_LAND[entry.card.name] : undefined;
    if (pip !== undefined) tokens.push(pip);
  }
  return foldDeckColors(tokens);
}

/**
 * A deck's colours, as pips.
 *
 * Each pip is wrapped in a span of OUR own carrying `data-color`, so counting
 * the colours of a deck on screen does not depend on what `ManaPip` renders
 * inside — that is `ManaPip.tsx`'s business and it changed twice this month.
 */
export function DeckColors({
  colors,
  label,
  titled = true,
}: {
  colors: readonly DeckColor[];
  label?: string;
  /** False on a tile whose hover opens the deck's peek: the pips' own tooltips would double it. */
  titled?: boolean;
}) {
  return (
    <span
      className="cost deckcolors"
      data-testid="deck-colors"
      data-colors={colors.join('')}
      aria-label={label ?? `deck colours: ${colors.length === 0 ? 'colourless' : colors.join(' ')}`}
    >
      {colors.map((color) => (
        <span key={color} className="deckcolors__pip" data-color={color}>
          <ManaPip token={color} titled={titled} />
        </span>
      ))}
      {colors.length === 0 && <span className="deckcolors__none">colourless</span>}
    </span>
  );
}

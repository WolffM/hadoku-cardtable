/*
 * The pure half of the deck editor: what a drafted or built deck is on the wire, the moves a deck
 * built from nothing makes, and the land suggestion.
 *
 * ## No rules here
 *
 * The count on screen is `@hadoku/deck`'s `mainDeckSize` against the deck's
 * floor (`LIMITED_MIN_MAIN_DECK_SIZE` for a drafted pool). The verdict is the
 * server's: `POST /api/tables/check` once the build reaches its floor (it is
 * what enables Play), and the room's gate at ready and start. The one
 * exception is a deck built for Canadian Highlander, whose rules are data
 * (`builtRules`) the editor checks with the room gate's own checker.
 *
 * ## One seat shape for a drafted deck
 *
 * `draftedSeat` is the only place a drafted deck becomes a request: the gate's
 * own `{ deck: { dck }, rules: { kind: 'draft', draftId } }`, the arm that
 * checks the text against the CALLER's pool, with the text from `dckTextOf`.
 */

import {
  basicLand,
  BASIC_LAND_OF,
  cardKey,
  cardPoints,
  cardRequestOf,
  CONSTRUCTED_LIMITS,
  copyLimit,
  DECK_COLORS,
  isBasicLand,
  mergeEntries,
  moveToSideboard,
  setBasicLand,
  type Deck,
  type DeckColor,
  type DraftedPrinting,
} from '@hadoku/deck';
import { FREE_PICK, type RulesetDeck } from '@hadoku/shared';
import { CANADIAN_HIGHLANDER, COMMANDER, DUEL_COMMANDER, OATHBREAKER, type CasualFormat } from '@hadoku/carddata/casual-formats';
import { cardRef } from '@hadoku/carddata/art';
import { DEFAULT_ART_INDEX, parseCardRequest, type DeckEntry } from '@hadoku/carddata/dck';

import { dckTextOf } from '../draft/deckFromPool.ts';
import type { DraftCard } from '../draft/types.ts';
import type { SeatChoice, DeckLine } from '../screens/tables.ts';
import type { CardRequest } from '@hadoku/carddata/dck';
import { libraryFace, type NamedCard } from '../screens/libraryPeek.ts';

/** The drafted seat, in the gate's shape: this deck's text, checked against your own pool. */
export function draftedSeat(draftId: string, deck: Deck): SeatChoice {
  return { deck: { dck: dckTextOf(deck) }, rules: { kind: 'draft', draftId } };
}

/** Canadian Highlander's id as a built deck's `format`. */
export const CHL_FORMAT = 'chl';

/**
 * The casual formats a deck is built for, each by the id a built deck stores as its `format`: Canadian
 * Highlander, and the command zone formats (Commander, Duel Commander, Oathbreaker), 1v1 all.
 */
/** Commander's id as a built deck's `format`: a pasted list with a commander opens under it. */
export const COMMANDER_BUILD = 'commander';

export const CASUAL_BUILDS: readonly { id: string; format: CasualFormat }[] = [
  { id: CHL_FORMAT, format: CANADIAN_HIGHLANDER },
  { id: COMMANDER_BUILD, format: COMMANDER },
  { id: 'duel-commander', format: DUEL_COMMANDER },
  { id: 'oathbreaker', format: OATHBREAKER },
];
const casualBuild = (format: string): CasualFormat | undefined => CASUAL_BUILDS.find((b) => b.id === format)?.format;

/**
 * A casual format's deck rules (`@hadoku/carddata/casual-formats`, Forge's own or, for Duel Commander,
 * the format's list) in a ruleset's shape: what a built deck for it is held to, and what a room's preset
 * for it sets.
 */
export function casualRules(format: CasualFormat): RulesetDeck {
  const { banned, restricted, points, bannedAsCommander, ...rest } = format.deck;
  return {
    ...rest,
    banned: [...banned],
    ...(restricted === undefined ? {} : { restricted: [...restricted] }),
    ...(points === undefined ? {} : { points: { ...points } }),
    ...(bannedAsCommander === undefined ? {} : { bannedAsCommander: [...bannedAsCommander] }),
  };
}

const CASUAL_RULES = new Map(CASUAL_BUILDS.map(({ id, format }) => [id, casualRules(format)]));

/** The rules a built deck is held to in the editor: a casual format's own, or none (an era's are the server's). */
export function builtRules(format: string): RulesetDeck | undefined {
  return CASUAL_RULES.get(format);
}

/**
 * A built deck's seat, in the gate's shape: an era's own rules (`standard`, the arm every
 * constructed era uses). "Any card" and the casual formats have none to ask about: Free pick's
 * arm checks nothing but the `.dck` shape, which the room's gate checks at ready anyway, and a
 * casual format's rules are judged in the editor (`builtRules`) until a room with that preset
 * plays the deck. So it is null, and the editor asks nothing.
 */
export function builtSeat(format: string, deck: Deck): SeatChoice | null {
  return format === FREE_PICK || casualBuild(format) !== undefined ? null : { deck: { dck: dckTextOf(deck) }, rules: { kind: 'standard', format } };
}

/** What a built deck's rules say of one card, by name: the copies it may play (0: banned) and one copy's points. */
export interface CardRule {
  copies: number;
  points: number;
}

/**
 * Each card's rule under `rules` (none: the constructed copy limit and no points). A banned card
 * may play no copy and a restricted one one; otherwise the card's own number (`@hadoku/deck`'s
 * `copyLimit`: Relentless Rats, Seven Dwarves) or the rules' copy limit (`null`: any number).
 */
export function cardRuleOf(rules: RulesetDeck | undefined): (name: string) => CardRule {
  const banned = new Set(rules?.banned);
  const restricted = new Set(rules?.restricted);
  const points = new Map(Object.entries(rules?.points ?? {}));
  const limit = rules?.maxCopies === undefined ? CONSTRUCTED_LIMITS.maxCopies : (rules.maxCopies ?? Number.POSITIVE_INFINITY);
  return (name) => ({
    copies: banned.has(name) ? 0 : restricted.has(name) ? 1 : copyLimit(name, limit).limit,
    points: cardPoints(name, points),
  });
}

/**
 * A deck built from nothing: no pool, no sideboard, as many copies as the format allows. Its lines
 * name a printing only where one is chosen for it (`Deck.chosenPrintings`).
 */
export function emptyBuild(name: string): Deck {
  return { name, main: [], sideboard: [], basics: [], chosenPrintings: true };
}

/**
 * A card by its name alone, no printing chosen: how a built deck writes a card added from the list,
 * so its owner's art rules decide its art until the deck chooses one ({@link choosePrinting}).
 */
export function byNameAlone(card: CardRequest): CardRequest {
  return { ...card, set: null, collectorNumber: null, artIndex: DEFAULT_ART_INDEX };
}

/** Every line of a built deck, the command zone first. */
const linesOf = (deck: Deck): readonly DeckEntry[] => [...(deck.command ?? []), ...deck.main, ...deck.sideboard];

/** The card a built deck already plays under `name`, with the printing it chose if it chose one; undefined when it plays none. */
export function heldCard(deck: Deck, name: string): CardRequest | undefined {
  return linesOf(deck).find((e) => e.card.name === name)?.card;
}

/** A printing a deck's line can name: its set, and its collector number in it. */
export interface ChosenPrinting {
  set: string;
  collectorNumber: string | null;
}

/** The printing a built deck chose for the card named `name`, if it chose one. */
export function chosenPrinting(deck: Deck, name: string): ChosenPrinting | undefined {
  const card = heldCard(deck, name);
  return card === undefined || card.set === null ? undefined : { set: card.set, collectorNumber: card.collectorNumber };
}

/**
 * A built deck with every copy of the card named `name` drawn as `printing`: the deck's own art for
 * it, ahead of its owner's art rules. `null` takes the choice back, and the card follows the rules again.
 */
export function choosePrinting(deck: Deck, name: string, printing: ChosenPrinting | null): Deck {
  const as = (entries: readonly DeckEntry[]): DeckEntry[] =>
    mergeEntries(entries.map((e) => (e.card.name !== name ? e : { count: e.count, card: printing === null ? byNameAlone(e.card) : { ...byNameAlone(e.card), ...printing } })));
  return { ...deck, main: as(deck.main), sideboard: as(deck.sideboard), ...(deck.command === undefined ? {} : { command: as(deck.command) }), chosenPrintings: true };
}

/**
 * A deck saved before decks chose their printings, as one that does: every line then named the
 * printing the list showed its card as (`faces`, the same lookup's answer now), chosen by nobody, so
 * such a line goes by its name alone. A line naming any other printing came from a pasted list, and
 * stays the deck's choice. A deck that already says so is returned as it is.
 */
export function withChosenPrintings(deck: Deck, faces: readonly DraftedPrinting[]): Deck {
  if (deck.chosenPrintings === true) return deck;
  const shown = new Map(faces.map((f) => [f.name, cardKey(cardRequestOf(f))]));
  const as = (entries: readonly DeckEntry[]): DeckEntry[] =>
    mergeEntries(entries.map((e) => (e.card.set === null || shown.get(e.card.name) !== cardKey(e.card) ? e : { count: e.count, card: byNameAlone(e.card) })));
  return { ...deck, main: as(deck.main), sideboard: as(deck.sideboard), ...(deck.command === undefined ? {} : { command: as(deck.command) }), chosenPrintings: true };
}

/** Copies of the card named `name` the main deck plays, every printing and the basics counter included. */
export function copiesOf(deck: Deck, name: string): number {
  let n = 0;
  for (const e of [...deck.main, ...deck.basics]) if (e.card.name === name) n += e.count;
  return n;
}

/**
 * One more copy of `card` in a built deck. A basic land is a counter (`setBasicLand`), with no
 * limit; any other card stops at the constructed copy limit, counted by name across printings, so
 * a fifth press does nothing: the same structural rule the drafted editor gets from its pool, here
 * from the format.
 */
export function addCopy(deck: Deck, card: CardRequest, limit: number = CONSTRUCTED_LIMITS.maxCopies): Deck {
  if (isBasicLand(card)) {
    const basic = basicLand(card.name);
    const had = deck.basics.find((e) => cardKey(e.card) === cardKey(basic))?.count ?? 0;
    return setBasicLand(deck, basic, had + 1);
  }
  if (copiesOf(deck, card.name) >= limit) return deck;
  // One printing per card: a copy more of a card the deck plays is that card as the deck has it.
  return { ...deck, main: mergeEntries([...deck.main, { count: 1, card: heldCard(deck, card.name) ?? card }]) };
}

/**
 * A deck with `card` in its command zone: a copy its main deck or its sideboard holds (any printing)
 * moves there, so a drafted pool keeps its count; any other card (a built deck's search) is added. One
 * copy, once: a card already there stays where it is. How many the zone may hold is the rules' to say
 * (`commandIssues`), not this move's.
 */
export function toCommand(deck: Deck, card: CardRequest): Deck {
  const command = deck.command ?? [];
  if (command.some((e) => e.card.name === card.name)) return deck;
  const inMain = deck.main.find((e) => e.card.name === card.name)?.card;
  if (inMain !== undefined) return { ...removeCopy(deck, inMain), command: [...command, { count: 1, card: inMain }] };
  const inSide = deck.sideboard.find((e) => e.card.name === card.name);
  if (inSide !== undefined) {
    const sideboard = deck.sideboard.flatMap((e) => (e !== inSide ? [e] : e.count > 1 ? [{ count: e.count - 1, card: e.card }] : []));
    return { ...deck, sideboard, command: [...command, { count: 1, card: inSide.card }] };
  }
  return { ...deck, command: [...command, { count: 1, card }] };
}

/**
 * The deck as a table that gives every deck its commander plays it (`@hadoku/shared`'s `givenCommander`):
 * that card alone in its command zone, whatever its own held. The server's gate reads a seat the same way
 * (`server/src/http/gate.ts`'s `withCommander`).
 */
export function withCommander(deck: Deck, name: string): Deck {
  return { ...deck, command: [{ count: 1, card: { name, set: null, artIndex: DEFAULT_ART_INDEX, collectorNumber: null, foil: false, backFace: false, flags: null } }] };
}

/**
 * A deck with `card` out of its command zone: into the main deck (up to `limit` copies), into the
 * sideboard (a drafted pool's card goes back to it), or out of the deck (a built deck's).
 */
export function fromCommand(deck: Deck, card: CardRequest, to: 'main' | 'sideboard' | 'out', limit?: number): Deck {
  const key = cardKey(card);
  const held = (deck.command ?? []).find((e) => cardKey(e.card) === key);
  const rest: Deck = { ...deck, command: (deck.command ?? []).filter((e) => e !== held) };
  if (held === undefined || to === 'out') return rest;
  return to === 'main' ? addCopy(rest, held.card, limit) : { ...rest, sideboard: mergeEntries([...rest.sideboard, held]) };
}

/**
 * A deck with `card` as its companion: a sideboard card, so a copy in the deck moves to the sideboard
 * and one from the list is added there; one already in the sideboard (a drafted pool's) is only named.
 * A companion it had before stays in the sideboard, no longer named.
 */
export function toCompanion(deck: Deck, card: CardRequest): Deck {
  if (deck.companion === card.name) return deck;
  const inMain = deck.main.find((e) => e.card.name === card.name)?.card;
  const held = deck.sideboard.some((e) => e.card.name === card.name);
  const placed = held ? deck : inMain !== undefined ? moveToSideboard(deck, inMain) : { ...deck, sideboard: mergeEntries([...deck.sideboard, { count: 1, card }]) };
  return { ...placed, companion: card.name };
}

/**
 * A deck without its companion: the card into the main deck (up to `limit` copies), left in the
 * sideboard as one of its cards (a drafted pool's goes back to it), or out of the deck (a built deck's).
 */
export function fromCompanion(deck: Deck, to: 'main' | 'sideboard' | 'out', limit?: number): Deck {
  const name = deck.companion;
  const { companion: _named, ...rest } = deck;
  const held = deck.sideboard.find((e) => e.card.name === name)?.card;
  if (held === undefined || to === 'sideboard') return rest;
  const out: Deck = { ...rest, sideboard: rest.sideboard.flatMap((e) => (e.card !== held ? [e] : e.count > 1 ? [{ count: e.count - 1, card: e.card }] : [])) };
  return to === 'main' ? addCopy(out, held, limit) : out;
}

/** One fewer copy of `card` in a built deck; the last copy leaves it. */
export function removeCopy(deck: Deck, card: CardRequest): Deck {
  const key = cardKey(card);
  const basic = deck.basics.find((e) => cardKey(e.card) === key);
  if (basic !== undefined) return setBasicLand(deck, card, basic.count - 1);
  return { ...deck, main: deck.main.flatMap((e) => (cardKey(e.card) !== key ? [e] : e.count > 1 ? [{ count: e.count - 1, card: e.card }] : [])) };
}



/**
 * Names as a `sideboard`-mode `DeckEditor` pool — wave 72 §Q.4's "first commit
 * measures what card data the browser has": the wire sends names, and the
 * browser holds a cost per name and the art the server names for it, nothing
 * else — no type line, no oracle text. Each card is drawn the way the room's own
 * deck peek draws it (`libraryFace`), as the printing its list pins. One
 * `DraftCard` per distinct name and set, from anywhere (a drafted sideboard's
 * parsed text, not only a `TableDeck`'s own lines); `DeckEditor`'s own
 * tile-building multiplies it by each entry's count.
 */
export function namedCardPool(cards: Iterable<NamedCard>): DraftCard[] {
  const byRef = new Map<string, NamedCard>();
  for (const card of cards) byRef.set(cardRef(card.name, card.set), card);
  return [...byRef.values()].map((card) => libraryFace(card));
}

export function libraryDeckPool(main: readonly DeckLine[], sideboard: readonly DeckLine[]): DraftCard[] {
  return namedCardPool([...main, ...sideboard]);
}

/**
 * The same two halves, as the `.dck` text `DeckEditor`'s own `savedDeck` load
 * already knows how to open (`deckFromDeckFile(parseDck(text))`) — the one
 * load path for both a drafted save and a library one, rather than a second
 * loader that could read the format differently. `parseCardRequest` is the
 * exact function `parseDck` itself calls per line. Each line keeps the set the
 * library's `.dck` pins, so a sideboarded game plays — and draws — the same
 * printings the first game did. The deck's own name rides along: a sideboarded 75 is the same deck, and the server names a
 * held deck from its text (an unnamed one read "Unnamed deck").
 */
export function libraryDeckText(name: string, main: readonly DeckLine[], sideboard: readonly DeckLine[]): string {
  const entryOf = (line: DeckLine): DeckEntry => ({ count: line.count, card: parseCardRequest(cardRef(line.name, line.set)) });
  const deck: Deck = { name, main: main.map(entryOf), sideboard: sideboard.map(entryOf), basics: [] };
  return dckTextOf(deck);
}

/** Pool cards by the key a deck entry carries, so a row can show cost and type. */
export function cardIndex(pool: readonly DraftCard[]): Map<string, DraftCard> {
  const index = new Map<string, DraftCard>();
  for (const card of pool) index.set(cardKey(cardRequestOf(card)), card);
  return index;
}

export interface MainSummary {
  creatures: number;
  spells: number;
  lands: number;
  /** Coloured pips in the maindeck's costs, per colour: what the basics are for. */
  pips: Record<'W' | 'U' | 'B' | 'R' | 'G', number>;
}

/** What the maindeck is made of — creatures, other spells, lands — and the colours it asks for. */
export function mainSummary(deck: Deck, index: ReadonlyMap<string, DraftCard>): MainSummary {
  const summary: MainSummary = { creatures: 0, spells: 0, lands: 0, pips: { W: 0, U: 0, B: 0, R: 0, G: 0 } };
  for (const entry of deck.main) {
    const card = index.get(cardKey(entry.card));
    const type = card?.typeLine ?? '';
    if (/\bLand\b/.test(type)) summary.lands += entry.count;
    else if (/\bCreature\b/.test(type)) summary.creatures += entry.count;
    else summary.spells += entry.count;
    for (const token of card?.manaCost ?? []) {
      for (const color of DECK_COLORS) {
        if (token.split('/').includes(color)) summary.pips[color] += entry.count;
      }
    }
  }
  for (const entry of deck.basics) summary.lands += entry.count;
  return summary;
}

export type BasicCounts = Record<DeckColor, number>;

/**
 * How many of each basic the maindeck wants — Forge's
 * `DeckgenUtil.suggestBasicLandCount` (`forge-gui/src/main/java/forge/deck/DeckgenUtil.java`),
 * ported with its order and rounding, over the deck WITHOUT its current
 * basics (the editor's Auto replaces them rather than adding to them).
 *
 * Forge's steps: the lands to add are the target size less the main deck; each colour in W, U, B, R, G order takes its rounded share of
 * what is left by its count of pure coloured symbols, at least one if it has
 * any. Forge's last step, a rounding leftover handed to the first colour that
 * got lands, is not ported: the last colour with symbols always takes exactly
 * what is left (its share of the remaining total is the whole of it), so no
 * leftover can reach it.
 *
 * The target is the caller's: the editor's own floor, 40 for a drafted pool.
 * Forge picks it from the non-land count instead (under 30 is 40, over 60 is
 * 100, else 60), which is a constructed rule: a drafted build of 30
 * spells came back padded to 60.
 *
 * Two edges Forge leaves open are closed here: a deck already at or over its
 * target adds nothing (Forge would hand back negative counts), and a deck
 * with no coloured symbols adds nothing (Forge divides by zero).
 */
export function suggestBasics(deck: Deck, index: ReadonlyMap<string, DraftCard>, target: number): BasicCounts {
  const none: BasicCounts = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  let size = 0;
  const shards: BasicCounts = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const entry of deck.main) {
    if (isBasicLand(entry.card)) continue;
    const card = index.get(cardKey(entry.card));
    size += entry.count;
    for (const token of card?.manaCost ?? []) {
      if (token === 'W' || token === 'U' || token === 'B' || token === 'R' || token === 'G') shards[token] += entry.count;
    }
  }
  let toAdd = target - size;
  let total = shards.W + shards.U + shards.B + shards.R + shards.G;
  if (toAdd <= 0 || total === 0) return none;

  const out: BasicCounts = { ...none };
  for (const c of DECK_COLORS) {
    // A colour with no symbols takes none (Forge's share of 0, without its 0/0
    // once every coloured colour has been served); one with any takes at least one.
    const n = shards[c] === 0 ? 0 : Math.max(1, Math.round((toAdd * shards[c]) / total));
    out[c] = n;
    toAdd -= n;
    total -= shards[c];
  }
  return out;
}

/** `deck` with its basics replaced by `suggestBasics`' counts: the editor's Auto, and the deck a drafted pool opens as. */
export function withSuggestedBasics(deck: Deck, index: ReadonlyMap<string, DraftCard>, target: number): Deck {
  const want = suggestBasics(deck, index, target);
  let next = deck;
  for (const c of DECK_COLORS) next = setBasicLand(next, basicLand(BASIC_LAND_OF[c]), want[c]);
  return next;
}

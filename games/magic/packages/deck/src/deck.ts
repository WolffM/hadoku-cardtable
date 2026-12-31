/*
 * The pool → deck model.
 *
 * A draft ends with a pile of cards and a decision: which 40-odd of them are
 * you actually playing. That is all this file models — a `Deck` is a partition
 * of the drafted pool into a maindeck and a sideboard, plus basic lands, which
 * come from outside the pool and are unlimited.
 *
 * There is deliberately NO format legality engine here. Forge has one
 * (`DeckFormat`, forge-core/src/main/java/forge/deck/DeckFormat.java) with
 * colour identity, singleton rules, banned lists and a max-four-copies check,
 * and every one of those is the wrong question for a cube deck. Constructed
 * play asks them, and `format.ts` answers them — against a card pool handed in
 * as an argument, so this file stays the pool→deck model and nothing more.
 * Forge's own answer for limited play is one line:
 *
 *   Limited ( Range.of(40, Integer.MAX_VALUE), null, Integer.MAX_VALUE )
 *     -- DeckFormat.java:47
 *
 * Read left to right: the maindeck must be at least 40 cards, the sideboard is
 * unrestricted (`null` where the other formats carry a 0–15 range), and there
 * is no cap on distinct non-basic cards. `deckIssues` below implements
 * exactly that and nothing else. The real constraint — that you may only play
 * what you drafted — is structural: `newDeck` puts the whole pool in the
 * sideboard and the move functions only ever shuffle cards between the two
 * piles, so a card that was never in the pool has no way in.
 */

import {
  choosesPrintings,
  DEFAULT_ART_INDEX,
  PRINTINGS_CHOSEN,
  PRINTINGS_KEY,
  type CardRequest,
  type DeckEntry,
  type DeckFile,
} from '@hadoku/carddata/dck';

import { DECK_COLORS, type DeckColor } from './colors.ts';

/**
 * Forge: `MagicColor.Constant.BASIC_LANDS` (MagicColor.java:138). Five names,
 * and notably not `Wastes` — Forge treats that one as a normal card.
 */
export const BASIC_LAND_NAMES: readonly string[] = [
  'Plains',
  'Island',
  'Swamp',
  'Mountain',
  'Forest',
];

/** The basic land of each colour: `BASIC_LAND_NAMES` is in WUBRG order. */
export const BASIC_LAND_OF = Object.fromEntries(DECK_COLORS.map((c, i) => [c, BASIC_LAND_NAMES[i]!])) as Readonly<Record<DeckColor, string>>;

/** Each basic land's colour. */
export const COLOR_OF_BASIC_LAND: Readonly<Record<string, DeckColor>> = Object.fromEntries(DECK_COLORS.map((c) => [BASIC_LAND_OF[c], c]));

const BASIC_LAND_SET = new Set(BASIC_LAND_NAMES);

/**
 * Forge: `DeckFormat.Limited`'s main-deck range starts at 40
 * (DeckFormat.java:47). This is the only size rule a cube deck has.
 */
export const LIMITED_MIN_MAIN_DECK_SIZE = 40;

/**
 * A drafted deck under construction.
 *
 * `main` and `sideboard` together are the drafted pool, always. `basics` is
 * separate because basic lands are supplied by the table rather than drafted,
 * so they are not subject to pool accounting and can be changed freely. They
 * are merged into the main section on export.
 */
export interface Deck {
  readonly name: string;
  readonly main: readonly DeckEntry[];
  readonly sideboard: readonly DeckEntry[];
  readonly basics: readonly DeckEntry[];
  /**
   * The command zone of a Commander, Duel Commander or Oathbreaker deck: its commander (or a pair),
   * or its Oathbreaker and signature spell. Forge's `[Commander]` section (`DeckSection.Commander`),
   * which `RegisteredPlayer.forVariants` deals into the command zone at the start. Absent for every
   * other deck.
   */
  readonly command?: readonly DeckEntry[];
  /**
   * The deck's companion (CR 702.139), by name: one of its sideboard cards, which stays in the
   * sideboard, where Forge's `Player.assignCompanion` looks for it. A `.dck` keeps it as
   * {@link COMPANION_KEY}, one of our metadata keys. `companion.ts` checks its condition.
   */
  readonly companion?: string;
  /**
   * A built deck's lines name a printing only where its builder chose one (`@hadoku/carddata`'s
   * `PRINTINGS_KEY`): that printing is the deck's own art, and a line by name alone follows its
   * owner's art rules. Absent for a drafted pool and a library list, whose sets nobody chose.
   */
  readonly chosenPrintings?: true;
}

/**
 * Identity of a card reference, for pool accounting.
 *
 * Forge: `PaperCard.equals` (PaperCard.java:272) compares name, edition,
 * collector number, art index, foil and flags — so two printings of the same
 * card are two different cards, which is what a draft pool needs. `backFace` is
 * ours rather than Forge's (it lives on the image key there, ImageKeys.java:39)
 * and is included so a request survives a round trip through this model.
 */
export function cardKey(card: CardRequest): string {
  // Flag order is not meaningful — `parseRequestFlags` builds a map
  // (CardDb.java:289) — so sort by key to make the comparison order-independent.
  const flags =
    card.flags === null
      ? null
      : Object.entries(card.flags).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // JSON rather than a delimiter join: a set code or collector number can hold
  // anything the format allows, and a separator that could also appear inside a
  // field would make two different cards share a key.
  return JSON.stringify([
    card.name,
    card.set,
    card.artIndex,
    card.collectorNumber,
    card.foil,
    card.backFace,
    flags,
  ]);
}

/** Total cards across a list of entries, summing the per-line counts. */
export function totalCards(entries: readonly DeckEntry[]): number {
  let total = 0;
  for (const entry of entries) total += entry.count;
  return total;
}

/** Cards in the maindeck as it would be exported — picks plus basic lands. */
export function mainDeckSize(deck: Deck): number {
  return totalCards(deck.main) + totalCards(deck.basics);
}

/** Cards in the command zone. */
export function commandSize(deck: Deck): number {
  return totalCards(deck.command ?? []);
}

/**
 * The deck's size as a format counts it: the maindeck and the command zone together, so a
 * Commander deck is 100 (99 and its commander, or 98 and a pair) and an Oathbreaker deck 60 (58, its
 * Oathbreaker and its signature spell). Forge counts the 99 against `Range.is(99)` (DeckFormat.java:78)
 * and the commanders apart; the sum is the same rule, said as the deck count a player reads.
 */
export function deckSize(deck: Deck): number {
  return mainDeckSize(deck) + commandSize(deck);
}

/** Cards left in the sideboard. */
export function sideboardSize(deck: Deck): number {
  return totalCards(deck.sideboard);
}

/** True when this reference names one of Forge's five basic lands. */
export function isBasicLand(card: CardRequest): boolean {
  return BASIC_LAND_SET.has(card.name);
}

/**
 * Start a deck from a drafted pool: everything sideboarded, nothing played.
 *
 * That is how Forge's limited deck editor opens too — the pool is the
 * sideboard and you promote cards out of it.
 */
export function newDeck(name: string, pool: readonly DeckEntry[]): Deck {
  return { name, main: [], sideboard: mergeEntries(pool), basics: [] };
}

/**
 * The drafted pool a deck was built from: maindeck, sideboard and command zone,
 * basics excluded. Invariant under every move, which is what makes "you may only
 * play what you drafted" hold without a validator; a commander is a drafted card
 * like any other.
 */
export function poolOf(deck: Deck): DeckEntry[] {
  return mergeEntries([...deck.main, ...deck.sideboard, ...(deck.command ?? [])]);
}

/** Read one section of a parsed `.dck` as a draft pool. */
export function poolFromDeckFile(file: DeckFile, section = 'main'): readonly DeckEntry[] {
  return file.sections.get(section) ?? [];
}

/** Move copies from the sideboard into the maindeck. */
export function moveToMain(deck: Deck, card: CardRequest, count = 1): Deck {
  const [sideboard, main] = transfer(deck.sideboard, deck.main, card, count, 'sideboard');
  return { ...deck, main, sideboard };
}

/** Move copies from the maindeck back to the sideboard. */
export function moveToSideboard(deck: Deck, card: CardRequest, count = 1): Deck {
  const [main, sideboard] = transfer(deck.main, deck.sideboard, card, count, 'maindeck');
  return { ...deck, main, sideboard };
}

/**
 * Set how many copies of a basic land the deck plays. `count` of 0 removes it.
 *
 * Basics are not drawn from the pool, so this is a set rather than a move, and
 * the count is unbounded — Forge exempts them from every copy limit
 * (`DeckFormat.canHaveAnyNumberOf`, DeckFormat.java:529).
 */
export function setBasicLand(deck: Deck, card: CardRequest, count: number): Deck {
  if (!isBasicLand(card)) {
    throw new Error(`${card.name} is not a basic land; use moveToMain for drafted cards`);
  }
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`basic land count must be a non-negative integer, got ${count}`);
  }
  const key = cardKey(card);
  const basics = deck.basics.filter((e) => cardKey(e.card) !== key);
  if (count > 0) basics.push({ count, card });
  return { ...deck, basics };
}

/**
 * `deck` playing exactly `cards` (one copy each; a card named twice is two copies) and `basics`
 * of each colour: everything else of its pool sideboarded, and only basics the counts name.
 * Built from the same moves as a hand-built deck, so it can only play what the pool holds.
 */
export function playingOnly(deck: Deck, cards: readonly CardRequest[], basics: Readonly<Record<DeckColor, number>>): Deck {
  let next: Deck = { ...deck, main: [], sideboard: mergeEntries([...deck.main, ...deck.sideboard]), basics: [] };
  for (const card of cards) next = moveToMain(next, card);
  for (const c of DECK_COLORS) next = setBasicLand(next, basicLand(BASIC_LAND_OF[c]), basics[c]);
  return next;
}

/**
 * The deck with its companion only while the sideboard still holds it: a move that takes the last copy
 * out (an Auto build picking it, a drag into the deck) leaves the deck without one.
 */
export function keptCompanion(deck: Deck): Deck {
  if (deck.companion === undefined || deck.sideboard.some((e) => e.card.name === deck.companion)) return deck;
  const { companion: _dropped, ...rest } = deck;
  return rest;
}

/**
 * A single thing wrong with a deck, modelled rather than stringified.
 *
 * Forge's own answer here is `DeckFormat.getDeckConformanceProblem`
 * (DeckFormat.java:255), which returns **one** `String` and stops at the first
 * failure. That is enough to grey out a "Play" button and useless to anyone
 * holding a 60-card list that does not pass: it names neither every offending
 * card nor, in the copy-limit case, what the limit was. So we report all of
 * them, and each one carries the card and the numbers a UI needs to render it.
 *
 * `message` is the human-readable line, and `deckProblems` is exactly
 * `deckIssues(...).map(i => i.message)` — the string API is the same strings,
 * not a parallel implementation.
 */
export type DeckIssueKind =
  /** Fewer maindeck cards than the format's floor. */
  | 'under-minimum-size'
  /** More maindeck cards than the format's ceiling, where it has one. */
  | 'over-maximum-size'
  /** A sideboard that is neither empty nor within the format's range. */
  | 'sideboard-out-of-range'
  /** A card that is not in the pool the deck is being validated against. */
  | 'not-in-pool'
  /** More copies of a card than the format allows. */
  | 'over-the-copy-limit'
  /** A card on the format's banned list. */
  | 'banned'
  /** More than one copy of a card on the format's restricted list. */
  | 'restricted'
  /** Something in the basics pile that is not one of Forge's five basic lands. */
  | 'not-a-basic-land'
  /** A Commander or Oathbreaker deck with nothing to lead it (`command.ts`). */
  | 'no-commander'
  /** A command zone card that may not lead the deck, or one the table does not know. */
  | 'illegal-commander'
  /** A card the format lets the deck play but not lead (Duel Commander's list). */
  | 'banned-as-commander'
  /** Two commanders that cannot be partners. */
  | 'illegal-partners'
  /** More cards in the command zone than the format holds. */
  | 'too-many-commanders'
  /** An Oathbreaker with no signature spell. */
  | 'no-signature-spell'
  /** A card outside the commander's colour identity. */
  | 'outside-identity'
  /** A companion the deck cannot have: not a companion, not in the sideboard, or not known (`companion.ts`). */
  | 'illegal-companion'
  /** A card, or the deck as a whole, that does not meet its companion's condition. */
  | 'breaks-companion'
  /** More copies played than the drafted pool actually contained. */
  | 'more-copies-than-drafted'
  /** More points across maindeck and sideboard than the format's cap. */
  | 'over-points';

export interface DeckIssue {
  readonly kind: DeckIssueKind;
  /** One line, suitable for a list item. */
  readonly message: string;
  /** The card at fault, or `null` for whole-deck issues like deck size. */
  readonly card: CardRequest | null;
  /** The card's name, or `null` when `card` is. Grouping key for a UI. */
  readonly cardName: string | null;
  /** How many the deck has: copies of the card, or cards in the section. */
  readonly count: number | null;
  /** What was allowed or required: a copy limit, a floor, a ceiling. */
  readonly limit: number | null;
}

/**
 * Everything wrong with this deck as a **drafted** deck, one issue per fault.
 *
 * The whole list, so there is no doubt about what is NOT checked: deck size
 * against `DeckFormat.Limited`'s floor, that the basics bucket holds only basic
 * lands, and — when you pass the pool the deck was drafted from — that every
 * card played was actually in it. No colours, no singleton rule, no four-copy
 * limit, no banned list. Forge's `DeckFormat.Limited` imposes none of those
 * either (DeckFormat.java:47).
 *
 * Constructed play is the other half and lives in `format.ts`, because it needs
 * something this function does not have: a legal card pool. It takes one as an
 * argument rather than reaching for a format table, which is what lets the pool
 * and the deck library be built independently of each other.
 */
export function deckIssues(deck: Deck, pool?: readonly DeckEntry[]): DeckIssue[] {
  const issues: DeckIssue[] = [];

  const size = mainDeckSize(deck);
  if (size < LIMITED_MIN_MAIN_DECK_SIZE) {
    issues.push({
      kind: 'under-minimum-size',
      message: `maindeck has ${size} cards, needs at least ${LIMITED_MIN_MAIN_DECK_SIZE}`,
      card: null,
      cardName: null,
      count: size,
      limit: LIMITED_MIN_MAIN_DECK_SIZE,
    });
  }

  return [...issues, ...poolIssues(deck, pool)];
}

/**
 * The drafted half of `deckIssues`, without its size floor: the basics pile
 * holds only basic lands and, given the pool, every card played was drafted.
 * A room's ruleset replaces the floor (`formatIssues` over `rulesetPool(
 * LIMITED_FORMAT, …)`); these two hold whatever the rules say.
 */
export function poolIssues(deck: Deck, pool?: readonly DeckEntry[]): DeckIssue[] {
  const issues: DeckIssue[] = [];

  for (const entry of deck.basics) {
    if (!isBasicLand(entry.card)) {
      issues.push({
        kind: 'not-a-basic-land',
        message: `${entry.card.name} is in the basics pile but is not a basic land`,
        card: entry.card,
        cardName: entry.card.name,
        count: entry.count,
        limit: null,
      });
    }
  }

  if (pool !== undefined) {
    const available = new Map<string, number>();
    for (const entry of mergeEntries(pool)) available.set(cardKey(entry.card), entry.count);
    for (const entry of poolOf(deck)) {
      const have = available.get(cardKey(entry.card)) ?? 0;
      if (entry.count > have) {
        issues.push({
          kind: 'more-copies-than-drafted',
          message: `plays ${entry.count}x ${entry.card.name} but drafted ${have}`,
          card: entry.card,
          cardName: entry.card.name,
          count: entry.count,
          limit: have,
        });
      }
    }
  }

  return issues;
}

/**
 * Everything wrong with this deck, as human-readable strings. Empty means
 * playable. The string face of `deckIssues`, kept because it is the shape the
 * rest of the repo already consumes.
 */
export function deckProblems(deck: Deck, pool?: readonly DeckEntry[]): string[] {
  return deckIssues(deck, pool).map((issue) => issue.message);
}

/**
 * The `[metadata]` key naming a deck's companion, one of its sideboard cards (`Deck.companion`). Not
 * one of Forge's keys: `DeckFileHeader` reads the ones it knows and leaves the rest, and Forge finds
 * the companion in the sideboard by itself.
 */
export const COMPANION_KEY = 'companion';

/**
 * Read a parsed `.dck` as a **built** deck rather than as a pool.
 *
 * The inverse of `toDeckFile`, and the opposite of `newDeck`: `newDeck` opens a
 * draft with the whole pool sideboarded, while this reads a deck someone has
 * already built — a prebuilt constructed list, or a draft deck saved and
 * reloaded. Basic lands stay where the file put them, in `main`, because a
 * `.dck` does not distinguish them: `toDeckFile` merges the basics bucket into
 * the main section (and `DeckSerializer` has no separate section for them
 * either, DeckSection.java:11), so there is nothing to split back out.
 */
export function deckFromDeckFile(file: DeckFile, name?: string): Deck {
  return {
    name: name ?? file.name ?? '',
    main: mergeEntries([...(file.sections.get('main') ?? [])]),
    sideboard: mergeEntries([...(file.sections.get('sideboard') ?? [])]),
    basics: [],
    ...(file.sections.has('commander') ? { command: mergeEntries([...file.sections.get('commander')!]) } : {}),
    ...(file.metadata.has(COMPANION_KEY) ? { companion: file.metadata.get(COMPANION_KEY)! } : {}),
    ...(choosesPrintings(file) ? { chosenPrintings: true as const } : {}),
  };
}

/**
 * Render a deck as a `DeckFile`, ready for `writeDck`.
 *
 * Basics are merged into the main section — they are maindeck cards, they just
 * did not come from the pool. An empty sideboard is left out entirely, matching
 * `DeckSerializer.serializeDeck`'s skip of empty sections (DeckSerializer.java:79).
 */
export function toDeckFile(deck: Deck): DeckFile {
  const sections = new Map<string, readonly DeckEntry[]>();
  const main = mergeEntries([...deck.main, ...deck.basics]);
  if (main.length > 0) sections.set('main', main);
  if (deck.sideboard.length > 0) sections.set('sideboard', mergeEntries(deck.sideboard));
  if (deck.command !== undefined && deck.command.length > 0) sections.set('commander', mergeEntries(deck.command));

  return {
    name: deck.name,
    metadata: new Map([
      ['name', deck.name],
      ...(deck.chosenPrintings === true ? [[PRINTINGS_KEY, PRINTINGS_CHOSEN] as const] : []),
      ...(deck.companion === undefined ? [] : [[COMPANION_KEY, deck.companion] as const]),
    ]),
    sections,
  };
}

/**
 * A basic land reference with no printing pinned — `Forest` rather than
 * `Forest|LEA`. Forge accepts a bare name and picks a printing itself
 * (`CardDb.CardRequest.fromString` with no set code, CardDb.java:237), which is
 * the right default for lands the table supplies.
 */
export function basicLand(name: string, set: string | null = null): CardRequest {
  if (!BASIC_LAND_SET.has(name)) {
    throw new Error(`${name} is not one of Forge's basic lands: ${BASIC_LAND_NAMES.join(', ')}`);
  }
  return {
    name,
    set,
    artIndex: DEFAULT_ART_INDEX,
    collectorNumber: null,
    foil: false,
    backFace: false,
    flags: null,
  };
}

/** Collapse repeated references to the same card into one entry, keeping order. */
export function mergeEntries(entries: readonly DeckEntry[]): DeckEntry[] {
  const out: DeckEntry[] = [];
  const at = new Map<string, number>();
  for (const entry of entries) {
    if (entry.count <= 0) continue;
    const key = cardKey(entry.card);
    const index = at.get(key);
    if (index === undefined) {
      at.set(key, out.length);
      out.push({ count: entry.count, card: entry.card });
    } else {
      out[index] = { count: out[index].count + entry.count, card: out[index].card };
    }
  }
  return out;
}

/** Move `count` copies of `card` from one pile to another, or refuse. */
function transfer(
  from: readonly DeckEntry[],
  to: readonly DeckEntry[],
  card: CardRequest,
  count: number,
  fromName: string,
): [DeckEntry[], DeckEntry[]] {
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error(`move count must be a positive integer, got ${count}`);
  }
  const key = cardKey(card);
  const source = from.find((e) => cardKey(e.card) === key);
  if (source === undefined || source.count < count) {
    throw new Error(
      `cannot move ${count}x ${card.name}: the ${fromName} has ${source?.count ?? 0}`,
    );
  }

  const nextFrom: DeckEntry[] = [];
  for (const entry of from) {
    if (cardKey(entry.card) !== key) nextFrom.push(entry);
    else if (entry.count > count) nextFrom.push({ count: entry.count - count, card: entry.card });
  }
  // Keep the moved card's own reference, not the destination's: they compare
  // equal under `cardKey`, so either would do, and this one is what the caller
  // asked for.
  return [nextFrom, mergeEntries([...to, { count, card: source.card }])];
}

/**
 * Every name a pool entry answers to — the full name, and the front face.
 *
 * Scryfall names a double-faced card `Front // Back`. **Forge's `.dck` format,
 * and every decklist a human ever wrote, names the front face alone.** So a
 * pool frozen from Scryfall holds `Huntmaster of the Fells // Ravager of the
 * Fells` while the deck that plays it says `Huntmaster of the Fells`, and a
 * set-membership test on the full name alone calls it `not-in-pool`.
 *
 * That is not a hypothetical: it made **every** Innistrad-era deck illegal —
 * Delver of Secrets, Huntmaster, Garruk Relentless — and was found when the
 * first real Standard decks for that block were added (2026-09-18, PT Dark
 * Ascension). `games/magic/packages/carddata`'s resolver has handled front faces since
 * Wave 2 (`nameKeysFor`, "951 references across the corpus"); the loss happens
 * when a pool is FROZEN into a fixture, which keeps `card.name` and nothing
 * else.
 *
 * Fixed here rather than in the fixture so the pool file stays a plain list of
 * canonical names and the card count keeps meaning what it says.
 */
export function poolNameKeys(name: string): string[] {
  const cut = name.indexOf(' // ');
  return cut === -1 ? [name] : [name, name.slice(0, cut)];
}

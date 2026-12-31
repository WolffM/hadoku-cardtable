/*
 * @hadoku/deck — turning a pool of cards into something you can play or export.
 *
 * Five files, in dependency order:
 *
 *   1. `deck.ts` — the pool → deck model. Maindeck, sideboard, basic lands, and
 *      the two rules a cube deck actually has (40 cards, and you drafted it).
 *      Also `DeckIssue`, the shape every check in this package reports in.
 *   2. `dck-write.ts` — a `.dck` writer, the inverse of `@hadoku/carddata`'s
 *      `parseDck`. Every rule cites the Forge source it came from, same as the
 *      parser does.
 *   3. `format.ts` — constructed legality against a **supplied** card pool:
 *      which cards are not in it, which are banned, which are over the copy
 *      limit, and why. It never looks a format up; the pool is an argument.
 *   4. `prebuilt.ts` — a prebuilt deck: a `.dck` plus the format and date it was
 *      built for, loaded from text, validated against a pool, and written back
 *      byte-identical.
 *   5. `card-order.ts` — what a card list's filter chips and sorts mean, so the
 *      deck builder and the server's card search narrow and order alike.
 *
 * Beside them, `deck-rules.ts` is every way a card bends those rules (its own
 * copy number, a commander's deck size or colours), read from Forge's scripts
 * into `deck-rules.generated.ts`; the size, copy and identity checks and the
 * search all ask it, and none of them names a card.
 *
 * The package is pure string and set work. It has no filesystem access and no
 * node builtins, because it is bundled into the browser: anything that needs a
 * file takes the file's text as an argument instead.
 *
 * That is also why every non-test file here imports `@hadoku/carddata/dck` and
 * not `@hadoku/carddata`. The root barrel re-exports the Scryfall ingest, which
 * is node-only, and pulling it into a DOM-lib program fails to typecheck on
 * `Readable.fromWeb` (`scryfall/bulk.ts:200`, TS2345) — so importing the barrel
 * from here reds `apps/ui`'s typecheck even though nothing in this package ever
 * calls it. The `./dck` subpath is the parser alone and has no node builtins.
 * Test files are node programs and use the barrel freely.
 */

export {
  BASIC_LAND_NAMES,
  BASIC_LAND_OF,
  COLOR_OF_BASIC_LAND,
  LIMITED_MIN_MAIN_DECK_SIZE,
  basicLand,
  cardKey,
  deckFromDeckFile,
  deckIssues,
  deckProblems,
  isBasicLand,
  keptCompanion,
  mainDeckSize,
  mergeEntries,
  moveToMain,
  moveToSideboard,
  playingOnly,
  newDeck,
  poolFromDeckFile,
  poolIssues,
  poolOf,
  setBasicLand,
  sideboardSize,
  commandSize,
  deckSize,
  toDeckFile,
  totalCards,
  type Deck,
  type DeckIssue,
  type DeckIssueKind,
} from './deck.ts';

export { cardRequestOf, poolEntries, type DraftedPrinting } from './draft-pool.ts';

export {
  DckWriteError,
  FORGE_METADATA_KEYS,
  FORGE_SECTION_NAMES,
  composeCardLine,
  composeCardRequest,
  dckSpelling,
  writeDck,
  type ArtIndexPolicy,
  type DckSpelling,
  type EmptySectionPolicy,
  type WriteDckOptions,
} from './dck-write.ts';
export { serializeDraftNotes, withDraftNotes } from './draft-notes.ts';
export { copyLimit } from './deck-rules.ts';
export {
  commandIssues,
  commandZoneSettled,
  type CardFacts,
  type CommandCard,
  type CommandKind,
} from './command.ts';
export { companionCondition, companionIssues, isCompanion } from './companion.ts';

export {
  CONSTRUCTED_LIMITS,
  FREE_FORMAT,
  LIMITED_FORMAT,
  cardPoints,
  deckPoints,
  deckPointsByCard,
  formatIssues,
  formatPoolFromEntries,
  isLegalIn,
  rulesetPool,
  type DeckRuleOverrides,
  type FormatPool,
} from './format.ts';

export {
  DECK_COLORS,
  POOL_COLORS,
  deckColorsByName,
  foldDeckColors,
  manaTokensOf,
  manaValueOf,
  type DeckColor,
} from './colors.ts';

export {
  PREBUILT_DATE_KEY,
  PREBUILT_FORMAT_KEY,
  PrebuiltDeckError,
  loadPrebuiltDeck,
  prebuiltDeck,
  prebuiltIssues,
  prebuiltToDeck,
  writePrebuiltDeck,
  type PrebuiltDeck,
  type PrebuiltDeckOverrides,
} from './prebuilt.ts';

export {
  CARD_TYPES,
  cardTypeOf,
  colorGroupOf,
  COLOR_FILTERS,
  commandZoneFilter,
  COLOR_GROUPS,
  compareCards,
  isCreatureFace,
  isLandFace,
  MV_CAP,
  passesColors,
  passesFilter,
  sortCards,
  SORT_KEYS,
  TYPE_FILTERS,
  ZONE_SEPARATOR,
  type CardFilter,
  type CardType,
  type ColorChip,
  type ColorGroup,
  type OrderedCard,
  type SortKey,
  type TypeFilter,
} from './card-order.ts';

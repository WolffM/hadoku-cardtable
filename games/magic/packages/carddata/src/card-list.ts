/*
 * A pasted card list, read line by line: what a person copies out of a deck
 * site, a client or a file, for a deck (`games/magic/ui/src/deck/PasteDeck.tsx`)
 * or a cube (`games/magic/server/src/pools/cube-list.ts`).
 *
 * Every shape is read by one loop, told apart line by line rather than guessed
 * for the whole text, because pastes mix them (an Arena export with a Forge
 * line typed in, a Moxfield list under a hand-written heading):
 *
 *   - a card line: `Name`, `4 Name`, `4x Name`, `1 Name|SET` (Forge),
 *     `1 Name (SET) 123` with an optional `*F*`/`*E*` finish (Arena, MTGO,
 *     Moxfield), `1x Name (set) 123 [Ramp] ^Have^` (Archidekt: its category
 *     says the board when it is one), `4 [SET:123] Name` (XMage);
 *   - `SB: 2 Name`: one sideboard line (MTGO, XMage, TappedOut);
 *   - a heading: `Deck`, `Main`, `Commander`, `Companion`, `Sideboard`,
 *     `Maybeboard`, `About`, `Tokens`, with or without a `//` or `#` before it
 *     and a `:` or `(15)` after (Arena's sections, Moxfield's, Cube Cobra's
 *     `# mainboard`), or a Forge `[section]`;
 *   - a deck name: `Name=…` under Forge's `[metadata]`, `Name …` under Arena's
 *     `About`, XMage's `NAME:…`;
 *   - comments: `#`, `;` and `//` lines that are not headings.
 *
 * A deck (`{ deck: true }`) also reads MTGO's and MTGGoldfish's unheaded
 * sideboard: one blank line between two runs of cards starts it. More than one
 * such gap is a list grouped by blank lines rather than split, and stays one
 * board. A cube list ignores blank lines.
 *
 * A `Commander` heading's cards, and a Forge `[Commander]` section's, go to
 * the command zone (`command`); a cube list reads them as cards of the cube.
 * Arena lists a companion under `Companion` and again in the
 * sideboard; it is read once, in the sideboard.
 *
 * Browser-safe: no node builtins, only `./dck.ts`, so the deck builder bundles
 * it as `@hadoku/carddata/card-list`.
 */

import { parseCardLine } from './dck.ts';

/** Where a line's cards go. `maybe` is a site's "considering" list: read, and in no deck. */
export type ListBoard = 'main' | 'sideboard' | 'command' | 'maybe';

/** One card line of a list. */
export interface ListLine {
  /** Its line number in the pasted text, from 0. */
  readonly at: number;
  /** The line as pasted, trimmed. */
  readonly text: string;
  readonly board: ListBoard;
  readonly count: number;
  /** The card's name, its printing and finish taken off. */
  readonly name: string;
  /** The set the line named, upper case, or null. */
  readonly set: string | null;
}

export interface CardList {
  /** The deck's own name, when the paste carries one. */
  readonly name: string | null;
  /** Every card line, in the order pasted. */
  readonly lines: readonly ListLine[];
}

export interface CardListOptions {
  /** A deck: a blank line between two runs of cards starts the sideboard (see the header). */
  readonly deck?: boolean;
}

/** `Deck`, `// Sideboard`, `# mainboard`, `Sideboard:`, `Commander (1)`, `SIDEBOARD`. */
const HEADING_RE = /^(?:\/\/|#)?\s*([a-z]+)\s*(?:\(\d+\))?\s*:?$/i;

/** A heading's word, and the board its lines go to; `null` for a section of no cards (`About`, `Tokens`). */
const HEADINGS: ReadonlyMap<string, ListBoard | null> = new Map([
  ['deck', 'main'],
  ['main', 'main'],
  ['mainboard', 'main'],
  ['maindeck', 'main'],
  ['commander', 'command'],
  ['commanders', 'command'],
  ['companion', 'sideboard'],
  ['sideboard', 'sideboard'],
  ['maybeboard', 'maybe'],
  ['considering', 'maybe'],
  ['about', null],
  ['tokens', null],
]);

/** Forge's own sections (`DeckSection.java`) that hold the deck's cards; any other section is read past. */
const FORGE_SECTIONS: ReadonlyMap<string, ListBoard> = new Map([
  ['main', 'main'],
  ['commander', 'command'],
  ['sideboard', 'sideboard'],
]);

/** `SB: 2 Name`. */
const SIDEBOARD_PREFIX_RE = /^SB:\s*/i;

/** `4x Name`, `4 x Name`, `4X Name`: the count Forge's reader takes, with the `x` it does not. */
const COUNT_X_RE = /^(\d+)\s*x\s+/i;

/** XMage's `[SET:123] ` before the name. */
const XMAGE_PRINTING_RE = /^(\d+\s+)?\[([A-Za-z0-9]{2,6}):[^\]]*\]\s+/;

/** Archidekt's trailing `^Have,#37d67a^` labels and `[Ramp,Sideboard]` categories. */
const ARCHIDEKT_LABEL_RE = /\s+\^[^^]*\^$/;
const ARCHIDEKT_CATEGORY_RE = /\s+\[([^\]|]*)\]$/;

/** `Name (SET) 123`, `Name (SET)`, each with an optional `*F*` finish, or the finish alone: what Arena, MTGO and Moxfield append to a name. */
const PRINTING_SUFFIX_RE = /\s+\(([A-Za-z0-9]{2,6})\)(?:\s+\S+)?(?:\s+\*[A-Za-z]+\*)?$|\s+\*[A-Za-z]+\*$/;

/** Arena's `About` section: `Name My Deck`. Forge's `[metadata]`: `Name=My Deck`. XMage: `NAME:My Deck`. */
const ARENA_NAME_RE = /^Name\s+(.+)$/i;
const FORGE_NAME_RE = /^Name\s*=\s*(.*)$/i;
const XMAGE_NAME_RE = /^NAME:\s*(.+)$/;

/** XMage's layout lines, which say how its client draws the deck, not what is in it. */
const XMAGE_LAYOUT_RE = /^LAYOUT\s+(MAIN|SIDEBOARD):/i;

/** A card line's count, name and set, or null when it holds no name. */
function readCard(text: string): { board: ListBoard | null; count: number; name: string; set: string | null } | null {
  let line = text;
  let board: ListBoard | null = null;
  if (SIDEBOARD_PREFIX_RE.test(line)) {
    board = 'sideboard';
    line = line.replace(SIDEBOARD_PREFIX_RE, '');
  }
  line = line.replace(COUNT_X_RE, '$1 ');

  let set: string | null = null;
  const xmage = XMAGE_PRINTING_RE.exec(line);
  if (xmage !== null) {
    set = xmage[2]!;
    line = `${xmage[1] ?? ''}${line.slice(xmage[0].length)}`;
  }

  line = line.replace(ARCHIDEKT_LABEL_RE, '');
  const category = ARCHIDEKT_CATEGORY_RE.exec(line);
  if (category !== null) {
    line = line.slice(0, category.index);
    // `Commander{top}`: the category, and Archidekt's own `{…}` flag on it.
    const words = category[1]!.split(',').map((w) => w.replace(/\{[^}]*\}/g, '').trim().toLowerCase());
    if (words.includes('sideboard')) board = 'sideboard';
    else if (words.includes('commander')) board = 'command';
    else if (words.includes('maybeboard')) board = 'maybe';
  }

  const printing = PRINTING_SUFFIX_RE.exec(line);
  if (printing !== null) {
    set ??= printing[1] ?? null;
    line = line.slice(0, printing.index);
  }

  const entry = parseCardLine(line);
  if (entry === null || entry.count < 1) return null;
  const name = entry.card.name.trim();
  if (name === '') return null;
  return { board, count: entry.count, name, set: (set ?? entry.card.set)?.toUpperCase() ?? null };
}

/** Every card line of a pasted list, with the board each goes to. Never throws. */
export function readCardList(text: string, options: CardListOptions = {}): CardList {
  const out: ListLine[] = [];
  let name: string | null = null;
  /** The board the lines go to: a heading's, or main. `null` inside a section of no cards. */
  let board: ListBoard | null = 'main';
  let forgeMetadata = false;
  let arenaAbout = false;
  /** Whether a heading named a board: then a blank line is only a blank line. */
  let headed = false;
  /** Deck mode, unheaded: blank-line gaps seen after a card, and the lines read after the first. */
  let gaps = 0;
  let pendingGap = false;
  const afterGap: number[] = [];

  const lines = text.split(/\r?\n/);
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!.trim();
    if (line === '') {
      if (out.length > 0) pendingGap = true;
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      const section = line.slice(1, -1).trim().toLowerCase();
      forgeMetadata = section === 'metadata';
      arenaAbout = false;
      board = FORGE_SECTIONS.get(section) ?? null;
      headed = true;
      continue;
    }
    if (forgeMetadata) {
      const named = FORGE_NAME_RE.exec(line);
      if (named !== null && named[1]!.trim() !== '') name = named[1]!.trim();
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading !== null && HEADINGS.has(heading[1]!.toLowerCase())) {
      const word = heading[1]!.toLowerCase();
      board = HEADINGS.get(word)!;
      arenaAbout = word === 'about';
      headed = true;
      pendingGap = false;
      continue;
    }
    if (arenaAbout) {
      const named = ARENA_NAME_RE.exec(line);
      if (named !== null) name = named[1]!.trim();
      continue;
    }
    const xmageName = XMAGE_NAME_RE.exec(line);
    if (xmageName !== null) {
      name = xmageName[1]!.trim();
      continue;
    }
    if (line.startsWith('#') || line.startsWith(';') || line.startsWith('//') || XMAGE_LAYOUT_RE.test(line)) continue;
    if (board === null) continue;

    const card = readCard(line);
    if (card === null) continue;
    if (pendingGap) {
      pendingGap = false;
      gaps += 1;
    }
    if (options.deck === true && !headed && gaps > 0 && card.board === null) afterGap.push(out.length);
    out.push({ at, text: line, board: card.board ?? board, count: card.count, name: card.name, set: card.set });
  }

  // One gap is MTGO's sideboard; more is a list grouped by blank lines.
  if (gaps === 1) for (const i of afterGap) out[i] = { ...out[i]!, board: 'sideboard' };

  return { name, lines: withoutRepeatedCompanion(out, lines) };
}

/** Arena's companion, listed under `Companion` and again in the sideboard: kept once. */
function withoutRepeatedCompanion(read: ListLine[], lines: readonly string[]): ListLine[] {
  const companionAt = new Set<number>();
  let inCompanion = false;
  for (let at = 0; at < lines.length; at++) {
    const heading = HEADING_RE.exec(lines[at]!.trim());
    if (heading !== null && HEADINGS.has(heading[1]!.toLowerCase())) inCompanion = heading[1]!.toLowerCase() === 'companion';
    else if (inCompanion) companionAt.add(at);
  }
  if (companionAt.size === 0) return read;
  const sided = new Set(read.filter((l) => l.board === 'sideboard' && !companionAt.has(l.at)).map((l) => l.name.toLowerCase()));
  return read.filter((l) => !(companionAt.has(l.at) && sided.has(l.name.toLowerCase())));
}

/*
 * Opening a room drawn.
 *
 * The operator, 2026-10-10: *"when creating a room it instantly navigates to
 * the new page before it's ready creating a weird flicker effect. can we make
 * sure the whole page is ready before we navigate users there?"* The room
 * screen's first render had nothing: its title fell back to the room id, its
 * body waited on the room record, the deck picker on the table and the
 * catalogue, and the dropdown narrowed again when the pool's legality sweep
 * landed, and each tile's art when the server said which printing its cards are.
 *
 * So the list reads all of that BEFORE it navigates (`warmRoom`), and the room
 * screen takes it as its initial state (`takeWarmRoom`). The screen still runs
 * every one of its own reads exactly as before: a warm only means
 * the first paint is the finished page, never that a read is skipped for good.
 *
 * One room, taken once. A warm for another room, or one already taken, is
 * never drawn: a stale table from an earlier visit is worse than a load.
 */

import { CONSTRUCTED_GAME_TYPE, magicGame } from '@hadoku/shared';
import {
  legalDecksIn,
  newestFormat,
  tablesClient,
  type LegalSweep,
  type RoomTable,
  type TableDeck,
  type TableFormat,
  type TablesClient,
} from '../screens/tables.ts';
import { primeNamedArt, ruledLines } from '../screens/libraryPeek.ts';
import type { RoomView } from './api.ts';

export interface WarmRoom {
  readonly view: RoomView;
  readonly table: RoomTable;
  /** The formats and decks; absent for a draft room or any other non-Constructed room, none of which hold a deck. */
  readonly catalogue?: { formats: TableFormat[]; decks: TableDeck[] };
  /** The room pool's legality sweep, when its deck picker would ask for one. */
  readonly sweep?: LegalSweep;
}

/** How long the list waits before it navigates anyway, to a page that then loads as before. */
const WARM_TIMEOUT_MS = 4000;

let pending: { roomId: string; warm: WarmRoom } | null = null;

/** What the room screen's first render needs, read while the list is still on screen. */
async function readRoom(view: RoomView, tables: TablesClient): Promise<WarmRoom | null> {
  // Only a Constructed room ever shows a deck picker: a draft holds no deck of its own, and
  // neither does any OTHER registered game type (bomberman, say) — "not a draft" used to stand in
  // for "is Constructed", which wrongly fetched Magic's whole deck catalogue for a non-Magic room.
  const needsCatalogue = view.gameType === CONSTRUCTED_GAME_TYPE;
  const [table, catalogue] = await Promise.all([
    tables.table(view.id),
    needsCatalogue ? Promise.all([tables.formats(), tables.decks()]).then(([formats, decks]) => ({ formats, decks })) : undefined,
  ]);
  // A table the server refused is the screen's to explain, in its own words.
  if (!table.ok) return null;
  if (catalogue === undefined) return { view, table: table.table };
  const { format } = magicGame(view);
  const poolId = format !== '' ? format : newestFormat(catalogue.formats);
  if (poolId === '') return { view, table: table.table, catalogue };
  const sweep = await legalDecksIn(tables, poolId, catalogue.decks);
  // The tiles' art is named by the server, card by card: asked now, the grid draws with it.
  await primeNamedArt(catalogue.decks.filter((d) => sweep.ids.has(d.id)).flatMap((d) => ruledLines(d.main)));
  // A refused sweep is not handed on: the screen asks again and reports it.
  return sweep.error === null ? { view, table: table.table, catalogue, sweep } : { view, table: table.table, catalogue };
}

/**
 * Reads what `view`'s room screen draws first, so navigating there shows the
 * finished page. Resolves within `timeoutMs` whatever the server does: a slow
 * or failed read only means the screen loads the way it always has.
 */
export async function warmRoom(
  view: RoomView,
  tables: TablesClient = tablesClient(),
  timeoutMs: number = WARM_TIMEOUT_MS,
): Promise<void> {
  pending = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  // A failed read is not lost: the screen makes the same read on mount and
  // shows its error there, where it belongs.
  const warm = await Promise.race([readRoom(view, tables).catch(() => null), timeout]);
  clearTimeout(timer);
  if (warm !== null) pending = { roomId: view.id, warm };
}

/** The warm for `roomId`, left for the screen that takes it: the site's room route reads its type from it. */
export function peekWarmRoom(roomId: string): WarmRoom | undefined {
  return pending?.roomId === roomId ? pending.warm : undefined;
}

/** The warm for `roomId`, once. */
export function takeWarmRoom(roomId: string): WarmRoom | undefined {
  const warm = peekWarmRoom(roomId);
  if (warm !== undefined) pending = null;
  return warm;
}

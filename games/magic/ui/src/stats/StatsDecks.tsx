/*
 * The stats page's decks: the Leaderboard's Winning decks, the profile's Decks table, and the
 * filter bar, peek and pips they share. The operator, 2026-10-20: *"'Decks that win' seems like
 * the same thing as 'Decks'. lets just keep decks and also add a filter bar to that one for format,
 * room type, and text filter. also in the rows keep the color icons and make it so the decks can be
 * hovered and their data can be seen as it can be in other places where decks are shown"*. The
 * redesign (2026-11-02) put everyone's best decks back on the Leaderboard and kept the filtered
 * table on each player's profile.
 *
 *   - **The filter bar** is the deck grid's own (`ChipFilterBar`'s chips and
 *     search box), drawn as the page's pills. Format and room are match attrs the store narrows by
 *     (`match.format`); the name search narrows the rows it answered.
 *   - **Room type is the format's other half.** A draft room's tables always
 *     play its pod's pool, reported as format `draft`, and a constructed room
 *     never does (`games/magic/server/src/http/routes.ts`, "A pod's tables play a
 *     DRAFTED pool") — so Constructed is the four constructed formats and Draft
 *     pod is `draft`, for every match ever recorded, with no attr to add.
 *   - **A drafted deck reads the name the server gives it** (`./lookups.ts`, `http/decks.ts`),
 *     for every record: "<drafter> <day> <set or cube>", as their Library names it, on a profile's
 *     table, whose rows are all its player's; the pod's own part ("Nov 29 Bloomburrow") in a match
 *     row, whose seat is already named beside it. Rows that share a deck id are one deck (`mergeDeckRows`).
 *   - **Each row draws the deck's colours** and opens its list on hover with
 *     the room picker's own peek (`DeckPeek`, `usePeekHover`): a library deck
 *     by its catalog id, a drafted one (`draft:<podId>`) from the viewer's own
 *     decks. Another player's drafted deck is theirs to show, so it opens
 *     nothing.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { primeNamedArt, ruledLines } from '../screens/libraryPeek.ts';
import { Icon } from '@wolffm/themes';
import { formatAgo, formatAttr, formatRecord, formatWinRate, StatsCard, WinBar, type RenderAttr, type StatsCache } from '@wolffm/game-stats-ui';
import { winRate, type BreakdownRow, type GameStatsClient, type StatAttrs } from '@wolffm/prefs-client/games';

import { myDecksClient, type MyDecksClient } from '../deck/myDecks.ts';
import type { PeekedDeck } from '../screens/deckChooser.tsx';
import { ChipFilterBar, toggled } from '../screens/DeckFilterBar.tsx';
import { DeckPeek, usePeekHover } from '../screens/DeckPeek.tsx';
import { FREE_PICK, MATCH_FORMAT, podOfDeckId, ROOM_KIND_LABELS } from '@hadoku/shared';
import { FORMAT_TABS, tablesClient, type FormatFamily, type TablesClient } from '../screens/tables.ts';
import { uiLength } from '@hadoku/ui-shell/settings';
import { useLookedUp, useLookup, type DraftName, type StatsLookups } from './lookups.ts';
import { Format } from './Format.tsx';
import { matchAttr, Pips } from './magic.tsx';
import { everyone, loaded, onePlayer } from './source.ts';

export type StatsFormat = FormatFamily | typeof FREE_PICK;
export type StatsRoom = 'constructed' | 'draft';

export interface DeckStatsFilter {
  formats: ReadonlySet<StatsFormat>;
  rooms: ReadonlySet<StatsRoom>;
  text: string;
}

export const NO_STATS_FILTER: DeckStatsFilter = { formats: new Set(), rooms: new Set(), text: '' };

/** The room's format tabs and Free pick: every format a constructed room plays. */
const FORMATS: readonly { id: StatsFormat; label: string }[] = [...FORMAT_TABS, { id: FREE_PICK, label: ROOM_KIND_LABELS.free }];

export const ROOMS: readonly { id: StatsRoom; label: string }[] = (['constructed', 'draft'] as const).map((id) => ({ id, label: ROOM_KIND_LABELS[id] }));

/** The `format` match attr values a filter keeps; undefined keeps every match. */
export function matchFormats(filter: DeckStatsFilter): string[] | undefined {
  if (filter.formats.size > 0) return [...filter.formats];
  if (filter.rooms.size === 0) return undefined;
  // A match whose pool is none of a constructed room's formats reports `unknown` (`routes.ts`'s matchStart): a constructed room's too.
  return [...filter.rooms].flatMap((room) => (room === 'draft' ? [MATCH_FORMAT.draft] : [...FORMATS.map((f) => f.id), MATCH_FORMAT.unknown]));
}

/** The rows whose deck name, as the row draws it, holds the search, ignoring case. */
export function filterDeckRows(rows: readonly BreakdownRow[], text: string, nameOf: (row: BreakdownRow) => string = (row) => row.value): readonly BreakdownRow[] {
  const needle = text.trim().toLowerCase();
  return needle === '' ? rows : rows.filter((row) => nameOf(row).toLowerCase().includes(needle));
}

const deckIdOf = (attrs: StatAttrs | undefined): string | undefined => (typeof attrs?.deckId === 'string' ? attrs.deckId : undefined);

/**
 * Rows that share a deck id are one deck: a drafted deck is reported under its `.dck`'s name, and in
 * wave 132 was reported under its room's, and the store groups by name. Their totals add up; the newest
 * row gives the name, the attrs and when it was last played. A row with no id stays as it is.
 */
export function mergeDeckRows(rows: readonly BreakdownRow[]): BreakdownRow[] {
  const merged: BreakdownRow[] = [];
  const at = new Map<string, number>();
  for (const row of rows) {
    const id = deckIdOf(row.attrs);
    const index = id === undefined ? undefined : at.get(id);
    if (index === undefined) {
      if (id !== undefined) at.set(id, merged.length);
      merged.push(row);
      continue;
    }
    const seen = merged[index]!;
    const newer = (row.lastPlayedAt ?? 0) > (seen.lastPlayedAt ?? 0) ? row : seen;
    merged[index] = {
      ...newer,
      games: seen.games + row.games,
      wins: seen.wins + row.wins,
      losses: seen.losses + row.losses,
      draws: seen.draws + row.draws,
    };
  }
  return merged;
}

/** A drafted deck's pod as the server names it, or undefined for any other deck, or before it answers. */
function draftOf(names: StatsLookups['drafts'] | null, deckId: string | undefined) {
  const podId = deckId === undefined ? null : podOfDeckId(deckId);
  return podId === null ? undefined : (names?.get(podId) ?? undefined);
}

/** A drafted deck's name: `owner`'s deck from the pod when the row is theirs, else the pod's own part. */
const draftedName = (draft: DraftName, owner: string | undefined): string => (owner === undefined ? undefined : draft.decks[owner]) ?? draft.name;

/** A deck row's name as it draws: a drafted deck's as the server names it, else the name it was reported under. */
const shownName = (names: StatsLookups['drafts'] | null, owner: string | undefined) => (row: BreakdownRow): string => {
  const draft = draftOf(names, deckIdOf(row.attrs));
  return draft === undefined ? row.value : draftedName(draft, owner);
};

/**
 * Format chips, room chips and a deck-name search, on the deck grid's own
 * filter row. A format is a constructed one, so the format chips stand down
 * while only Draft pod is chosen, and Draft pod while a format is.
 */
export function DeckStatsFilterBar({ filter, onChange }: { filter: DeckStatsFilter; onChange: (next: DeckStatsFilter) => void }) {
  const draftOnly = filter.rooms.size === 1 && filter.rooms.has('draft');
  return (
    <ChipFilterBar
      testId="stats-deck-filter"
      sets={[
        FORMATS.map(({ id, label }) => ({
          testId: `stats-deck-format-${id}`,
          pressed: filter.formats.has(id),
          disabled: draftOnly,
          onToggle: () => onChange({ ...filter, formats: toggled(filter.formats, id) }),
          label,
        })),
        ROOMS.map(({ id, label }) => ({
          testId: `stats-deck-room-${id}`,
          pressed: filter.rooms.has(id),
          disabled: id === 'draft' && filter.formats.size > 0,
          onToggle: () => onChange({ ...filter, rooms: toggled(filter.rooms, id) }),
          label,
        })),
      ]}
      search={{
        testId: 'stats-deck-text',
        placeholder: 'Deck',
        ariaLabel: 'Deck name',
        value: filter.text,
        onChange: (text) => onChange({ ...filter, text }),
        icon: <Icon name="magnifier" size={uiLength('0.95rem')} />,
      }}
    />
  );
}

/** A deck's list by the id its seat reported, or null when this viewer cannot see it. */
export type DeckLookup = (deckId: string) => Promise<PeekedDeck | null>;

/**
 * The library's lists (`GET /api/decks` of the tables API) and the viewer's
 * own drafted decks (`GET /api/decks` of the Decks page), each read once, on
 * the first hover that needs it.
 */
export function deckLookup(tables: Pick<TablesClient, 'decks'> = tablesClient(), mine: Pick<MyDecksClient, 'list'> = myDecksClient()): DeckLookup {
  let library: ReturnType<TablesClient['decks']> | undefined;
  let drafted: ReturnType<MyDecksClient['list']> | undefined;
  return async (deckId) => {
    // A deck's list reads as the room's picker reads it. The deck chooser is a chunk of its own, and
    // the stats load without it.
    const room = await import('../screens/deckChooser.tsx');
    const podId = podOfDeckId(deckId);
    if (podId !== null) {
      drafted ??= mine.list();
      const d = (await drafted).find((deck) => deck.id === podId);
      if (d === undefined || d.deck === null) return null;
      const deck = room.openDraftedDeck(d.deck, d.id, d.pool);
      await primeNamedArt([...deck.main, ...deck.sideboard, ...deck.basics].map((e) => e.card));
      const option = room.draftedDeckOption(deckId, d.name, deck, d.pool);
      return option.list === undefined ? null : { label: option.label, colors: option.colors, list: option.list };
    }
    library ??= tables.decks();
    const d = (await library).find((deck) => deck.id === deckId);
    if (d === undefined) return null;
    await primeNamedArt(ruledLines([...d.main, ...d.sideboard]));
    return room.libraryDeckPeek(d);
  };
}

interface DeckHover {
  /** The deck whose list is open. */
  open: string | null;
  /** Whether a row of this deck can open a list for this page's viewer. */
  canPeek: (deckId: string) => boolean;
  enter: (deckId: string, el: HTMLElement) => void;
  leave: () => void;
}

const DeckHoverContext = createContext<DeckHover | null>(null);

/**
 * One peek for every deck row on the page, as the picker has one for its grid:
 * it opens beside the row the pointer rests on, and the pointer can move into
 * it. `ownDecks` is false on another player's page, whose drafted decks this
 * viewer has no list of.
 */
export function DeckPeekHost({ lookup, ownDecks, children }: { lookup: DeckLookup; ownDecks: boolean; children: ReactNode }) {
  const hover = usePeekHover<string>();
  const [found, setFound] = useState<ReadonlyMap<string, PeekedDeck | null>>(() => new Map());
  const close = hover.close;

  useEffect(() => {
    const onScroll = (): void => close();
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, [close]);

  const enter = useCallback(
    (deckId: string, el: HTMLElement) => {
      if (!found.has(deckId)) {
        lookup(deckId).then(
          (deck) => setFound((prev) => new Map(prev).set(deckId, deck)),
          (err: unknown) => {
            console.warn('[cardtable] a deck list for the stats page is unavailable', deckId, err);
            setFound((prev) => new Map(prev).set(deckId, null));
          },
        );
      }
      hover.openSoon(deckId, () => {
        if (!el.isConnected) return null;
        const screen = el.closest('[data-testid="stats"]') ?? document.documentElement;
        return { anchor: el.getBoundingClientRect(), bounds: screen.getBoundingClientRect() };
      });
    },
    [found, lookup, hover.openSoon],
  );

  const open = hover.peek;
  const deck = open === null ? undefined : found.get(open.key);
  const shown = deck === undefined || deck === null ? null : (open?.key ?? null);
  const value = useMemo<DeckHover>(
    () => ({ open: shown, canPeek: (deckId) => ownDecks || podOfDeckId(deckId) === null, enter, leave: hover.closeSoon }),
    [shown, ownDecks, enter, hover.closeSoon],
  );

  return (
    <DeckHoverContext.Provider value={value}>
      {children}
      {open !== null && deck !== undefined && deck !== null && (
        <DeckPeek
          id="stats-deck-peek"
          label={deck.label}
          name={deck.name}
          pilot={deck.pilot}
          colors={deck.colors}
          deckStyle={deck.deckStyle}
          list={deck.list}
          anchor={open.anchor}
          bounds={open.bounds}
          onPointerEnter={hover.hold}
          onPointerLeave={hover.closeSoon}
        />
      )}
    </DeckHoverContext.Provider>
  );
}

const colorsOf = (carried: StatAttrs | undefined): string[] => {
  const colors = carried?.colors;
  return Array.isArray(colors) ? colors : [];
};

/**
 * A deck's name, which opens its list on hover, after its colours (a match's seat draws its colours as
 * an attr of their own, so not here). A drafted deck reads its name as the server gives it (`owner`'s,
 * when the row is theirs), then what it drafted: a set's symbol and style, which its name does not say;
 * a cube's chip would only say its name again.
 */
function StatsDeckName({ name, carried, owner, pips = true }: { name: string; carried?: StatAttrs | undefined; owner?: string | undefined; pips?: boolean }) {
  const hover = useContext(DeckHoverContext);
  const deckId = deckIdOf(carried);
  const draft = useLookedUp('drafts', deckId === undefined ? null : podOfDeckId(deckId)) ?? undefined;
  const peekable = hover !== null && deckId !== undefined && hover.canPeek(deckId);
  return (
    <span
      className="ct-stats-deck"
      data-testid="stats-deck"
      data-deck-id={deckId}
      aria-describedby={peekable && hover.open === deckId ? 'stats-deck-peek' : undefined}
      onPointerEnter={
        peekable
          ? (event) => {
              if (event.pointerType !== 'touch') hover.enter(deckId, event.currentTarget);
            }
          : undefined
      }
      onPointerLeave={peekable ? hover.leave : undefined}
    >
      {pips && <Pips colors={colorsOf(carried)} />}
      <span className="ct-stats-deck__name">{draft === undefined ? name : draftedName(draft, owner)}</span>
      {draft?.format != null && draft.format.kind !== 'cube' && <Format format={draft.format} />}
    </span>
  );
}

/**
 * Every attr the page draws. A seat's `colors` is a set and a colour breakdown row is one colour;
 * both draw as pips. A seat's deck draws as its name, its pips being the seat's own `colors`. A match's
 * own attrs draw as its feed's meta line says them (`matchAttr`).
 */
export const renderAttr: RenderAttr = (key, value, carried) => {
  if (key === 'deck' && carried !== undefined) return <StatsDeckName name={String(value)} carried={carried} pips={false} />;
  if (key === 'colors') return <Pips colors={Array.isArray(value) ? value : [String(value)]} />;
  if (key === 'deck') return formatAttr(value);
  return matchAttr(key, value);
};

/**
 * How many rated games a deck needs before it can be called a winner. Two, not five, since the
 * board lists library decks only: on 2026-11-30 none had more than three games.
 */
const WINNING_DECK_GAMES = 2;
/** How many winning decks the Leaderboard lists. */
const WINNING_DECKS = 6;

/**
 * Whether a row is a library deck, the only kind the Leaderboard lists. The operator, 2026-11-30:
 * *"it's useless to show cube decks here because they have no name and can't be viewed. let's
 * change this to only show constructed decks and also make them hoverable"*. A drafted deck opens
 * for its drafter alone, and every seat of a pod reported the same `Cube draft <pod>` name, so
 * both sides of a pod's match landed on one row at exactly 50%. A pasted list has no `deckId` and
 * no list to open. A library deck's `deckId` is its catalog id, which any viewer's hover opens.
 */
const isLibraryDeck = (row: BreakdownRow): boolean => {
  const deckId = deckIdOf(row.attrs);
  return deckId !== undefined && podOfDeckId(deckId) === null;
};

/** Everyone's library decks with enough games behind them, best win rate first, the more played first on a tie. */
export function winningDecks(rows: readonly BreakdownRow[]): BreakdownRow[] {
  return rows
    .filter((r) => isLibraryDeck(r) && r.games >= WINNING_DECK_GAMES)
    .sort((a, b) => winRate(b) - winRate(a) || b.games - a.games)
    .slice(0, WINNING_DECKS);
}

/** The Leaderboard's Winning decks: everyone's rated games with a library deck, a deck to a line, its win rate as a bar, its list on hover. */
export function WinningDecks({ client, cache }: { client: GameStatsClient; cache: StatsCache }) {
  return (
    <StatsCard
      title="Winning decks"
      subtitle={`${WINNING_DECK_GAMES}+ games`}
      {...loaded(everyone.decks(client))}
      cache={cache}
      isEmpty={(b) => winningDecks(b.rows).length === 0}
      testId="stats-winning-decks"
    >
      {(b) => (
        <ol className="ct-windecks">
          {winningDecks(b.rows).map((row) => (
            <li key={row.value} className="ct-windecks__deck" data-testid="stats-winning-deck">
              <span className="ct-windecks__line">
                <StatsDeckName name={row.value} carried={row.attrs} />
                <span className="ct-windecks__pct">{formatWinRate(row)}</span>
              </span>
              <span className="ct-windecks__line">
                <WinBar totals={row} />
                <span className="ct-windecks__games">{`${row.games} games`}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </StatsCard>
  );
}

/**
 * A profile's Decks table: the player's rated games per deck, narrowed by the filter bar above it, most
 * played first. `owner` is the player's name as the stats name them, whose every row is theirs.
 */
export function DecksTable({ client, cache, player, owner }: { client: GameStatsClient; cache: StatsCache; player?: string | undefined; owner: string }) {
  const [filter, setFilter] = useState<DeckStatsFilter>(NO_STATS_FILTER);
  const names = useLookup('drafts');
  const shown = (rows: readonly BreakdownRow[]): BreakdownRow[] => [...filterDeckRows(mergeDeckRows(rows), filter.text, shownName(names, owner))].sort((a, b) => b.games - a.games || winRate(b) - winRate(a));
  const now = Date.now();
  return (
    <div className="ct-decks">
    <StatsCard
      title="Decks"
      actions={<DeckStatsFilterBar filter={filter} onChange={setFilter} />}
      {...loaded(onePlayer.decks(client, player, matchFormats(filter)))}
      cache={cache}
      isEmpty={(b) => shown(b.rows).length === 0}
      flush
      testId="stats-decks"
    >
      {(b) => (
        <div className="ct-stats__scroll">
          <table className="ct-stats__table" data-testid="stats-decks-table">
            <thead>
              <tr>
                <th scope="col">Deck</th>
                <th scope="col" className="ct-stats__num ct-stats__games">
                  Games
                </th>
                <th scope="col" className="ct-stats__num ct-stats__record">
                  W–L
                </th>
                <th scope="col" className="ct-stats__rate">
                  Win rate
                </th>
                <th scope="col" className="ct-stats__num ct-stats__last">
                  Last played
                </th>
              </tr>
            </thead>
            <tbody>
              {shown(b.rows).map((row) => (
                <tr key={row.value}>
                  <td>
                    <StatsDeckName name={row.value} carried={row.attrs} owner={owner} />
                  </td>
                  <td className="ct-stats__num ct-stats__games">{row.games}</td>
                  <td className="ct-stats__num ct-stats__record">{formatRecord(row)}</td>
                  <td className="ct-stats__rate">
                    <span className="ct-winrate">
                      <WinBar totals={row} />
                      <span className="ct-winrate__pct">{formatWinRate(row)}</span>
                    </span>
                  </td>
                  <td className="ct-stats__num ct-stats__last">{row.lastPlayedAt === undefined ? '' : formatAgo(row.lastPlayedAt, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </StatsCard>
    </div>
  );
}

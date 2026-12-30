/*
 * The stats page's Cubes tab (`#/cubes`): every cube people have drafted, and each one's card
 * statistics (`#/cubes/<id>`) — the operator, 2026-12-30: *"a statistics page they can view where
 * they can see draft statistics … and play statistics"*. The server folds them from its own draft
 * and match card records (`games/magic/server/src/http/cube-stats.ts`).
 *
 * Draft numbers never count a bot. Play numbers count games with Forge's AI in them unless the
 * viewer turns bots off, which leaves out every game a bot sat in.
 *
 * Hovering a card's name enlarges it through the board's own inspector, as the deck peek does
 * (`../screens/DeckPeek.tsx`): each name names a hidden `CardTile` by `data-inspect-ids`.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Chips, formatWinRate, StatsCard, useStatsLoad, WinBar, type StatsCache } from '@wolffm/game-stats-ui';
import { Icon } from '@wolffm/themes';
import { CubeStatsEntrySchema, CubeStatsSchema, type CubeCardStats, type CubeStats, type CubeStatsEntry } from '@hadoku/shared';

import { apiUrl, getJson, type Fetch } from '@hadoku/game-ui/http.ts';
import { routeHash } from '@hadoku/game-ui/screens/route.ts';
import { uiLength } from '@hadoku/ui-shell/settings';
import { CardTile } from '../components/CardTile.tsx';
import { ManaCost } from '../components/ManaPip.tsx';
import { CubeArt } from '../draft/CubeArt.tsx';
import { BackLink } from '../screens/BackLink.tsx';
import { mountInspector } from '../play/inspect/index.ts';
import { TopLayer } from '@hadoku/game-ui/topLayer.tsx';
import { Pips } from './magic.tsx';

type Totals = CubeCardStats['inDeck'];

export async function fetchCubeList(fetchImpl?: Fetch): Promise<CubeStatsEntry[]> {
  const res = await getJson(apiUrl('stats/cubes'), fetchImpl);
  if (!res.ok) throw new Error(`Could not load the cubes (${res.status}).`);
  const body = (await res.json()) as unknown;
  return Array.isArray(body) ? body.flatMap((c) => CubeStatsEntrySchema.safeParse(c).data ?? []) : [];
}

export async function fetchCubeStats(cubeId: string, bots: boolean, fetchImpl?: Fetch): Promise<CubeStats> {
  const res = await getJson(apiUrl(`stats/cubes/${encodeURIComponent(cubeId)}${bots ? '' : '?bots=0'}`), fetchImpl);
  if (!res.ok) throw new Error(`Could not load the cube's statistics (${res.status}).`);
  return CubeStatsSchema.parse(await res.json());
}

export interface CubeStatsLoaders {
  list: () => Promise<CubeStatsEntry[]>;
  stats: (cubeId: string, bots: boolean) => Promise<CubeStats>;
}

const LOADERS: CubeStatsLoaders = { list: () => fetchCubeList(), stats: (id, bots) => fetchCubeStats(id, bots) };

export function CubesTab({ cube, cache, loaders = LOADERS }: { cube: string | undefined; cache: StatsCache; loaders?: CubeStatsLoaders }) {
  return cube === undefined ? <CubeList cache={cache} loaders={loaders} /> : <CubeDetail key={cube} cubeId={cube} cache={cache} loaders={loaders} />;
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function CubeList({ cache, loaders }: { cache: StatsCache; loaders: CubeStatsLoaders }) {
  return (
    <StatsCard title="Cubes" load={loaders.list} loadKey="cube-stats:list" cache={cache} isEmpty={(l) => l.length === 0} emptyText="No cube drafted yet" flush testId="cube-stats-list">
      {(list) => (
        <ul className="ct-cubestats__list">
          {list.map((c) => (
            <li key={c.cubeId}>
              <a className="ct-cubestats__cube" href={routeHash({ kind: 'stats', tab: 'cubes', cube: c.cubeId })} data-testid={`cube-stats-open-${c.cubeId}`}>
                <CubeArt artId={c.artId} name={c.name} />
                <span className="ct-cubestats__cubename">{c.name}</span>
                <span className="ct-cubestats__meta">
                  {count(c.drafts, 'draft', 'drafts')} · {count(c.games, 'game', 'games')}
                </span>
                {c.mine && <span className="ct-cubestats__mine">Yours</span>}
              </a>
            </li>
          ))}
        </ul>
      )}
    </StatsCard>
  );
}

type Bots = 'with' | 'without';
const BOTS: readonly { value: Bots; label: string }[] = [
  { value: 'with', label: 'With bots' },
  { value: 'without', label: 'Without bots' },
];

function CubeDetail({ cubeId, cache, loaders }: { cubeId: string; cache: StatsCache; loaders: CubeStatsLoaders }) {
  const [bots, setBots] = useState<Bots>('with');
  const load = useMemo(() => () => loaders.stats(cubeId, bots === 'with'), [loaders, cubeId, bots]);
  const key = `cube-stats:${cubeId}:${bots}`;
  // The same read the cards draw from, through the same cache: the name costs no second request.
  const read = useStatsLoad(load, key, cache);
  return (
    <>
      <h2 className="ct-cubestats__head">
        <BackLink to={{ kind: 'stats', tab: 'cubes' }} label="Cubes" testId="cube-stats-back" />
        <a className="ct-cubestats__page" href={routeHash({ kind: 'library', tab: 'cubes', cubeId })} data-testid="cube-stats-name">
          {read.state === 'ok' ? read.value.name : ''}
        </a>
        <span className="ct-cubestats__bots">
          <Chips label="Bots" options={BOTS} value={bots} onChange={setBots} testId="cube-stats-bots" />
        </span>
      </h2>
      <StatsCard
        title="Colours"
        load={load}
        loadKey={key}
        cache={cache}
        isEmpty={(s) => s.colours.length === 0}
        emptyText="No games yet"
        testId="cube-stats-colours"
      >
        {(s) => <ColourTiles rows={s.colours} />}
      </StatsCard>
      <StatsCard
        title="Cards"
        subtitle={(s: CubeStats) => `${count(s.drafts, 'draft', 'drafts')} · ${count(s.games, 'game', 'games')}`}
        load={load}
        loadKey={key}
        cache={cache}
        isEmpty={(s) => s.cards.length === 0}
        flush
        testId="cube-stats-cards"
      >
        {(s) => <CardTable cards={s.cards} />}
      </StatsCard>
    </>
  );
}

function Rate({ totals }: { totals: Totals }) {
  if (totals.games === 0) return null;
  return (
    <span className="ct-winrate">
      <WinBar totals={totals} />
      <span className="ct-winrate__pct">{formatWinRate(totals)}</span>
      <span className="ct-cubestats__games">{totals.games}</span>
    </span>
  );
}

/** Every colour combination its decks played, most played first: its pips, its win rate and its games. */
function ColourTiles({ rows }: { rows: CubeStats['colours'] }) {
  return (
    <ul className="ct-cubestats__colours" data-testid="cube-stats-colours-list">
      {rows.map((r) => (
        <li key={r.value} className="ct-cubestats__colour" data-testid="cube-stats-colour">
          <Pips colors={r.value === 'C' ? ['C'] : [...r.value]} />
          <Rate totals={r} />
        </li>
      ))}
    </ul>
  );
}

type SortKey = 'name' | 'drafted' | 'avgPick' | 'maindeck' | 'inDeck' | 'played';

const winShare = (t: Totals): number => (t.games === 0 ? -1 : (t.wins + t.draws / 2) / t.games);
const maindeckShare = (c: CubeCardStats): number => (c.decks === 0 ? -1 : c.maindecked / c.decks);

/** Each sort's order, best first; a card the column has no number for sorts last. */
const ORDER: Record<SortKey, (a: CubeCardStats, b: CubeCardStats) => number> = {
  name: (a, b) => a.name.localeCompare(b.name),
  drafted: (a, b) => b.drafted - a.drafted || (a.avgPick ?? Infinity) - (b.avgPick ?? Infinity),
  avgPick: (a, b) => (a.avgPick ?? Infinity) - (b.avgPick ?? Infinity) || b.drafted - a.drafted,
  maindeck: (a, b) => maindeckShare(b) - maindeckShare(a) || b.decks - a.decks,
  inDeck: (a, b) => winShare(b.inDeck) - winShare(a.inDeck) || b.inDeck.games - a.inDeck.games,
  played: (a, b) => winShare(b.played) - winShare(a.played) || b.played.games - a.played.games,
};

const COLUMNS: readonly { key: SortKey; label: string; className?: string }[] = [
  { key: 'name', label: 'Card' },
  { key: 'drafted', label: 'Drafted', className: 'ct-stats__num' },
  { key: 'avgPick', label: 'Avg pick', className: 'ct-stats__num' },
  { key: 'maindeck', label: 'Maindeck', className: 'ct-stats__num' },
];

function CardTable({ cards }: { cards: readonly CubeCardStats[] }) {
  const [sort, setSort] = useState<SortKey>('drafted');
  const [find, setFind] = useState('');
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    return el === null ? undefined : mountInspector(el);
  }, []);
  const faces = useMemo(() => cards.flatMap((c) => (c.card === undefined ? [] : [c.card])), [cards]);
  const faceIds = useMemo(() => new Map(faces.map((face, i) => [face.name, i])), [faces]);
  const wanted = find.trim().toLowerCase();
  const shown = useMemo(() => cards.filter((c) => wanted === '' || c.name.toLowerCase().includes(wanted)).sort(ORDER[sort]), [cards, wanted, sort]);

  const head = (key: SortKey, label: string, className?: string) => (
    <th key={key} scope="col" className={className} aria-sort={sort === key ? (key === 'name' || key === 'avgPick' ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="ct-cubestats__sort" onClick={() => setSort(key)} data-testid={`cube-stats-sort-${key}`}>
        {label}
      </button>
    </th>
  );

  return (
    <div ref={host} className="ct-cubestats__cards">
      <label className="ct-stats__search ct-cubestats__find">
        <Icon name="magnifier" size={uiLength('1rem')} />
        <input type="search" placeholder="Find a card" aria-label="Find a card" value={find} onChange={(e) => setFind(e.target.value)} data-testid="cube-stats-find" />
      </label>
      <div className="ct-stats__scroll">
        <table className="ct-stats__table ct-cubestats__table" data-testid="cube-stats-table">
          <thead>
            <tr>
              {COLUMNS.map((c) => head(c.key, c.label, c.className))}
              <th scope="col">Decks</th>
              {head('inDeck', 'In deck', 'ct-stats__rate')}
              {head('played', 'Played', 'ct-stats__rate')}
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.name} data-testid="cube-stats-card">
                <td className="ct-cubestats__name" data-inspect-ids={faceIds.get(c.name)}>
                  <span>{c.name}</span>
                  {c.card !== undefined && <ManaCost cost={c.card.manaCost} />}
                </td>
                <td className="ct-stats__num">{c.drafted}</td>
                <td className="ct-stats__num">{c.avgPick === null ? '' : c.avgPick.toFixed(1)}</td>
                <td className="ct-stats__num">{c.decks === 0 ? '' : `${c.maindecked}/${c.decks}`}</td>
                <td className="ct-cubestats__combos">
                  {c.combos.slice(0, 3).map(([combo, n]) => (
                    <span key={combo} className="ct-cubestats__combo">
                      <Pips colors={combo === 'C' ? ['C'] : [...combo]} />
                      {n > 1 && <span className="ct-cubestats__times">{n}</span>}
                    </span>
                  ))}
                </td>
                <td className="ct-stats__rate">
                  <Rate totals={c.inDeck} />
                </td>
                <td className="ct-stats__rate">
                  <Rate totals={c.played} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <TopLayer fixed />
      <div hidden>
        {faces.map((face, i) => (
          <div key={face.name} data-card-id={i}>
            <CardTile card={face} />
          </div>
        ))}
      </div>
    </div>
  );
}

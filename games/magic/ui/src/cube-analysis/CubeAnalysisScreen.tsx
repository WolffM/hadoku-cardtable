/*
 * A cube's page: its card list and, for a Cube Cobra cube, its analysis for trimming it.
 *
 * `#/library/cubes/<id>[/<view>]` (`CubePage`) is the page a Cubes tab tile opens, for any cube by
 * its own id. A Cube Cobra cube's is the analysis below, its list read from Cube Cobra like the rest;
 * any other cube (a pasted list, the shortlist) has only its list, as the server holds it. Nothing
 * here edits a cube: a Cube Cobra cube's edits are made on Cube Cobra.
 *
 * `#/analysis/<id>[/<tab>]`: a Cube Cobra cube's analysis, for any cube on Cube Cobra. Edits stay on Cube Cobra;
 * this page reads what Cube Cobra knows (`GET /api/cubecobra/analysis/:id`) and lays it out to
 * choose cuts by: Cube Cobra's own analysis tabs, and a Cuts tab that ranks every card by the keep
 * score (`analysis.ts`) and plans the cuts down to a target size, colour by colour.
 *
 * `#/analysis` with no cube is the box that asks for one, and the imported Cube Cobra cubes.
 * The cards a person marks to cut are kept in this browser, per cube.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { analysisBucket, analysisType, ANALYSIS_BUCKETS, ANALYSIS_TYPES, CubeAnalysisSchema, type AnalysisBucket, type AnalysisCard, type CubeAnalysis, type CubeListing, type DraftCard } from '@hadoku/shared';
import { useChromeShell } from '@hadoku/ui-shell/chrome/shell';
import { apiUrl, bodyOf, getJson, serverMessage, type Fetch } from '@hadoku/game-ui/http.ts';
import { useLoad } from '@hadoku/game-ui/load.ts';
import { navigate, routeHash, type Route } from '@hadoku/game-ui/screens/route.ts';

import { ColorSymbol } from '../components/ColorSymbol.tsx';
import { cardImageUrl } from '../draft/cardImage.ts';
import { poolsClient } from '../rooms/api.ts';
import { HomeHead } from '../screens/HomeHead.tsx';
import {
  asfan,
  byBucket,
  byKeep,
  byType,
  CURVE,
  curveSlot,
  isFixer,
  isNonland,
  mainboardRate,
  matrix,
  mean,
  pickRate,
  cardNamed,
  goldGroup,
  GOLD_GROUPS,
  scoreCards,
  tally,
  trimPlan,
  type ScoredCard,
} from './analysis.ts';
import '@hadoku/game-ui/components/Button.css';
import './CubeAnalysis.css';

const CUBE_COBRA = 'https://cubecobra.com';

export const ANALYSIS_TABS = [
  { tab: 'list', label: 'List' },
  { tab: 'glance', label: 'At a glance' },
  { tab: 'cuts', label: 'Cuts' },
  { tab: 'averages', label: 'Averages' },
  { tab: 'table', label: 'Table' },
  { tab: 'asfans', label: 'Asfans' },
  { tab: 'keywords', label: 'Keywords' },
  { tab: 'combos', label: 'Combos' },
  { tab: 'archetypes', label: 'Archetypes' },
] as const;
type AnalysisTab = (typeof ANALYSIS_TABS)[number]['tab'];

const BUCKET_NAME: Record<AnalysisBucket, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', M: 'Gold', C: 'Colourless', L: 'Land' };
const PART_NAME: Record<CubeAnalysis['missing'][number], string> = { drafts: "this cube's drafts", cuts: 'recommended cuts', archetypes: 'archetypes', combos: 'combos' };

/** `GET /api/cubecobra/analysis/:id`, the analysis or what is wrong; `fetchImpl` is the page's own fetch outside a test. */
export async function fetchAnalysis(cube: string, fresh: boolean, fetchImpl?: Fetch): Promise<CubeAnalysis> {
  const res = await getJson(apiUrl(`cubecobra/analysis/${encodeURIComponent(cube)}${fresh ? '?fresh=1' : ''}`), fetchImpl);
  const body = await bodyOf(res);
  if (!res.ok) throw new Error(serverMessage(body, res.status));
  const parsed = CubeAnalysisSchema.safeParse(body);
  if (!parsed.success) throw new Error('The server sent something that is not a cube analysis.');
  return parsed.data;
}

/** Where each tab of the page is: `#/analysis/<id>/<tab>` unless the page is a Library cube's. */
type TabAddress = (tab: AnalysisTab | undefined) => Route;
const LIBRARY_CUBES: Route = { kind: 'library', tab: 'cubes' };
const BACK_TO_CUBES = { to: LIBRARY_CUBES, label: 'Cubes' };

export function CubeAnalysisScreen({ cube, tab, at, imported }: { cube?: string; tab?: string; at?: TabAddress; imported?: CubeListing }) {
  const shellRef = useChromeShell('fit');
  const [fresh, setFresh] = useState(0);
  const loaded = useLoad(cube === undefined ? null : () => fetchAnalysis(cube, fresh > 0), [cube, fresh]);
  const current: AnalysisTab = ANALYSIS_TABS.find((t) => t.tab === tab)?.tab ?? 'list';
  const analysis = loaded.value;
  const stats = useImportedCube(cube, imported);
  const [tabsRef, stacked] = useStackedTabs();
  const address: TabAddress = at ?? ((t) => (cube === undefined ? { kind: 'cube-analysis' } : { kind: 'cube-analysis', cube, ...(t === undefined ? {} : { tab: t }) }));
  return (
    <div ref={shellRef} className="shell shell--fit cube-analysis" data-testid="cube-analysis">
      <HomeHead
        title={analysis?.name ?? imported?.name ?? 'Cube analysis'}
        {...(imported === undefined ? {} : { back: BACK_TO_CUBES })}
        tools={
          cube !== undefined && (
            <>
              {stats !== null && (
                <a className="cube-analysis__action cube-analysis__headaction ct-action" href={routeHash({ kind: 'stats', tab: 'cubes', cube: stats })} data-testid="cube-analysis-stats">
                  <span className="ct-action__label">Stats</span>
                </a>
              )}
              <a className="cube-analysis__action cube-analysis__headaction ct-action" href={`${CUBE_COBRA}/cube/list/${encodeURIComponent(cube)}`} target="_blank" rel="noreferrer" data-testid="cube-analysis-cubecobra">
                <span className="ct-action__label">Cube Cobra</span>
              </a>
              <button type="button" className="cube-analysis__action cube-analysis__headaction ct-action" disabled={analysis === null && loaded.error === null} onClick={() => setFresh((n) => n + 1)} data-testid="cube-analysis-refresh">
                <span className="ct-action__label">Refresh</span>
              </button>
            </>
          )
        }
      >
        {cube !== undefined && (
          <nav ref={tabsRef} className="cube-analysis__tabs" data-stacked={stacked ? '' : undefined} aria-label="Analysis sections">
            {ANALYSIS_TABS.map((t) => (
              <a
                key={t.tab}
                className="cube-analysis__tab"
                href={routeHash(address(t.tab === 'list' ? undefined : t.tab))}
                aria-current={t.tab === current ? 'page' : undefined}
                data-testid={`cube-analysis-tab-${t.tab}`}
              >
                {t.label}
              </a>
            ))}
          </nav>
        )}
      </HomeHead>
      <main className="cube-analysis__body">
        {cube === undefined && <CubePicker />}
        {loaded.error !== null && (
          <p className="ct-error" role="alert" data-testid="cube-analysis-error">
            {loaded.error}
          </p>
        )}
        {cube !== undefined && analysis === null && loaded.error === null && <p className="cube-analysis__loading" data-testid="cube-analysis-loading" aria-busy="true" />}
        {analysis !== null && <Analysis key={analysis.fetchedAt} analysis={analysis} tab={current} />}
      </main>
    </div>
  );
}

/** Our id for the Cube Cobra cube `cube` when it is imported here and drafted, so its card statistics exist; else null. */
function useImportedCube(cube: string | undefined, known: CubeListing | undefined): string | null {
  const cubes = useLoad(
    cube === undefined || known !== undefined
      ? null
      : () =>
          poolsClient()
            .listCubes()
            .catch((err: unknown) => {
              // The link is a garnish: the analysis stands without it.
              console.warn('[cardtable] the imported cubes are unavailable', err);
              return [];
            }),
    [cube],
  );
  const wanted = cube?.toLowerCase();
  if (known !== undefined) return (known.usage?.drafts ?? 0) > 0 ? known.id : null;
  return cubes.value?.find((c) => c.cubeCobraId?.toLowerCase() === wanted && (c.usage?.drafts ?? 0) > 0)?.id ?? null;
}

/**
 * A Cubes tab tile's page: a Cube Cobra cube's analysis, list first, or any other cube's list.
 * `view` is the analysis tab; a cube with only its list has no other.
 */
export function CubePage({ cubeId, view }: { cubeId: string; view?: string }) {
  const cubes = useLoad(() => poolsClient().listCubes(), []);
  const listing = cubes.value?.find((c) => c.id === cubeId);
  if (listing?.cubeCobraId != null) {
    const ccId = listing.cubeCobraId;
    return <CubeAnalysisScreen cube={ccId} tab={view} imported={listing} at={(t) => ({ kind: 'library', tab: 'cubes', cubeId, ...(t === undefined ? {} : { view: t }) })} />;
  }
  return <StoredCubeScreen cubeId={cubeId} listing={listing ?? null} error={cubes.error ?? (cubes.value !== null && listing === undefined ? 'There is no such cube.' : null)} />;
}

/** The stored cards as the list draws them, filed by the same rules a Cube Cobra cube's are. */
export function listCardsOf(cards: readonly DraftCard[]): ListCard[] {
  return cards.map((c) => ({ name: c.name, scryfallId: c.scryfallId ?? null, cmc: c.manaValue, typeLine: c.typeLine, colors: c.colors, identity: c.colors, bucket: analysisBucket(c.colors, c.typeLine), type: analysisType(c.typeLine) }));
}

/** A cube that is not Cube Cobra's: its list as the server holds it, and nothing to analyse. */
function StoredCubeScreen({ cubeId, listing, error }: { cubeId: string; listing: CubeListing | null; error: string | null }) {
  const shellRef = useChromeShell('fit');
  const cards = useLoad(
    listing === null
      ? null
      : () =>
          poolsClient()
            .cubeCards(cubeId)
            .then((held) => {
              if (held === null) throw new Error("Could not load the cube's cards");
              return held;
            }),
    [cubeId, listing === null],
  );
  const failed = error ?? cards.error;
  return (
    <div ref={shellRef} className="shell shell--fit cube-analysis" data-testid="cube-page">
      <HomeHead
        title={listing?.name ?? 'Cube'}
        back={BACK_TO_CUBES}
        tools={
          listing !== null &&
          (listing.usage?.drafts ?? 0) > 0 && (
            <a className="cube-analysis__action cube-analysis__headaction ct-action" href={routeHash({ kind: 'stats', tab: 'cubes', cube: listing.id })} data-testid="cube-page-stats">
              <span className="ct-action__label">Stats</span>
            </a>
          )
        }
      />
      <main className="cube-analysis__body">
        {failed !== null && (
          <p className="ct-error" role="alert" data-testid="cube-page-error">
            {failed}
          </p>
        )}
        {failed === null && cards.value === null && <p className="cube-analysis__loading" data-testid="cube-page-loading" aria-busy="true" />}
        {cards.value !== null && (
          <PeekHost>
            <CubeList cards={listCardsOf(cards.value)} />
          </PeekHost>
        )}
      </main>
    </div>
  );
}

/** The box that asks which cube, and the Cube Cobra cubes imported here. */
function CubePicker() {
  const [text, setText] = useState('');
  const cubes = useLoad(() => poolsClient().listCubes(), []);
  const imported = (cubes.value ?? []).filter((c) => c.cubeCobraId !== null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const id = cubeCobraIdOf(text);
    if (id !== null) navigate({ kind: 'cube-analysis', cube: id });
  };
  return (
    <section className="cube-analysis__card cube-analysis__picker">
      <form className="cube-analysis__find" onSubmit={submit}>
        <input type="text" placeholder="Cube Cobra link or id" aria-label="Cube Cobra link or id" value={text} onChange={(e) => setText(e.target.value)} data-testid="cube-analysis-input" />
        <button type="submit" className="cube-analysis__action ct-action" disabled={cubeCobraIdOf(text) === null} data-testid="cube-analysis-open">
          <span className="ct-action__label">Analyse</span>
        </button>
      </form>
      {imported.length > 0 && (
        <ul className="cube-analysis__cubes">
          {imported.map((c) => (
            <li key={c.id}>
              <a href={routeHash({ kind: 'cube-analysis', cube: c.cubeCobraId! })} data-testid={`cube-analysis-pick-${c.id}`}>
                {c.name}
              </a>
              <span className="cube-analysis__dim">{c.size}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A cube's id out of any of its Cube Cobra links, or the text itself when it is a bare id; null for neither. */
export function cubeCobraIdOf(text: string): string | null {
  const trimmed = text.trim();
  const path = /\/cube\/(?:api\/cubejson|[a-z]+)\/([^/?#\s]+)/i.exec(trimmed);
  if (path !== null) return decodeURIComponent(path[1]!);
  return trimmed !== '' && !/[\s/]/.test(trimmed) ? trimmed : null;
}

/** A list of cards someone opened from a count: a table's cell, a keyword, a colour. */
interface Picked {
  title: string;
  cards: readonly AnalysisCard[];
}

function Analysis({ analysis, tab }: { analysis: CubeAnalysis; tab: AnalysisTab }) {
  const scored = useMemo(() => scoreCards(analysis.cards, analysis.combos), [analysis]);
  const [picked, setPicked] = useState<Picked | null>(null);
  useEffect(() => setPicked(null), [tab]);
  const keepOf = useMemo(() => new Map(scored.map((s) => [s.card, s.keep])), [scored]);
  const pick = (title: string, cards: readonly AnalysisCard[]) => setPicked({ title, cards });
  return (
    // Keyed by the tab: the card under the pointer goes with the tab it was on, and never says so.
    <PeekHost key={tab}>
      {analysis.missing.length > 0 && (
        <p className="ct-error" role="status" data-testid="cube-analysis-missing">
          Cube Cobra did not answer: {analysis.missing.map((p) => PART_NAME[p]).join(', ')}
        </p>
      )}
      {tab === 'list' && <CubeList cards={analysis.cards} />}
      {tab === 'glance' && <Glance analysis={analysis} onPick={pick} />}
      {tab === 'cuts' && <Cuts analysis={analysis} scored={scored} />}
      {tab === 'averages' && <Averages cards={analysis.cards} />}
      {tab === 'table' && <Tables cards={analysis.cards} onPick={pick} />}
      {tab === 'asfans' && <Asfans cards={analysis.cards} onPick={pick} />}
      {tab === 'keywords' && <Keywords cards={analysis.cards} onPick={pick} />}
      {tab === 'combos' && <Combos analysis={analysis} />}
      {tab === 'archetypes' && <Archetypes analysis={analysis} />}
      {picked !== null && <PickedCards picked={picked} keepOf={keepOf} onClose={() => setPicked(null)} />}
    </PeekHost>
  );
}

/**
 * Whether the head's title, tabs and buttons no longer fit one row, so the tabs take a row of their
 * own. Measured, not a breakpoint: a cube's name can be any length. The tabs' own width is their
 * scroll width, the same in either layout, so stacking never undoes itself.
 */
function useStackedTabs(): [RefObject<HTMLElement | null>, boolean] {
  const ref = useRef<HTMLElement | null>(null);
  const [stacked, setStacked] = useState(false);
  useLayoutEffect(() => {
    const tabs = ref.current;
    const head = tabs?.parentElement;
    if (tabs == null || head == null) return;
    const measure = () => {
      const gap = parseFloat(getComputedStyle(head).columnGap) || 0;
      const others = [...head.children].filter((c) => c !== tabs).reduce((n, c) => n + c.getBoundingClientRect().width + gap, 0);
      setStacked(others + tabs.scrollWidth > head.clientWidth);
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(head);
    for (const c of head.children) seen.observe(c);
    return () => seen.disconnect();
  }, []);
  return [ref, stacked];
}

// ── shared pieces ─────────────────────────────────────────────────────

function Card({ title, children, wide, testId }: { title: string; children: ReactNode; wide?: boolean; testId?: string }) {
  return (
    <section className={wide === true ? 'cube-analysis__card cube-analysis__card--wide' : 'cube-analysis__card'} aria-label={title} data-testid={testId}>
      <h2 className="cube-analysis__title">{title}</h2>
      {children}
    </section>
  );
}

/** A card's name, linking to its page on Cube Cobra. */
function CardName({ card }: { card: AnalysisCard }) {
  const peek = usePeek(card);
  return card.scryfallId === null ? (
    <span>{card.name}</span>
  ) : (
    <a className="cube-analysis__name" href={`${CUBE_COBRA}/tool/card/${card.scryfallId}`} target="_blank" rel="noreferrer" {...peek}>
      {card.name}
    </a>
  );
}

function BucketMark({ bucket }: { bucket: AnalysisBucket }) {
  if (bucket === 'L') return <i className="ms ms-land" role="img" aria-label="land" />;
  return <ColorSymbol symbol={bucket} />;
}

/** A count that opens its cards; a zero is only a dash. */
function Count({ cards, title, onPick, children }: { cards: readonly AnalysisCard[]; title: string; onPick: (title: string, cards: readonly AnalysisCard[]) => void; children?: ReactNode }) {
  if (cards.length === 0) return <span className="cube-analysis__dim">–</span>;
  return (
    <button type="button" className="cube-analysis__count" onClick={() => onPick(title, cards)}>
      {children ?? cards.length}
    </button>
  );
}

function Bar({ value, max }: { value: number; max: number }) {
  return (
    <span className="cube-analysis__bar">
      <span className="cube-analysis__fill" style={{ width: `${max === 0 ? 0 : Math.round((value / max) * 100)}%` }} />
    </span>
  );
}

const pct = (v: number | null): string => (v === null ? '–' : `${Math.round(v * 100)}%`);
const whole = (v: number | null): string => (v === null ? '–' : String(Math.round(v)));
const fixed = (v: number | null, digits = 2): string => (v === null ? '–' : v.toFixed(digits));

function PickedCards({ picked, keepOf, onClose }: { picked: Picked; keepOf: ReadonlyMap<AnalysisCard, number | null>; onClose: () => void }) {
  const cards = [...picked.cards].sort((a, b) => (keepOf.get(a) ?? 2) - (keepOf.get(b) ?? 2) || a.name.localeCompare(b.name));
  return (
    <Card title={`${picked.title} · ${cards.length}`} wide testId="cube-analysis-picked">
      <button type="button" className="cube-analysis__action cube-analysis__close ct-action" onClick={onClose} aria-label="Close">
        <span className="ct-action__label">×</span>
      </button>
      <ul className="cube-analysis__list">
        {cards.map((c, i) => (
          <li key={`${c.oracleId}-${i}`}>
            <BucketMark bucket={c.bucket} />
            <CardName card={c} />
            <span className="cube-analysis__dim">{c.typeLine}</span>
            <span className="cube-analysis__num">{pct(keepOf.get(c) ?? null)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ── At a glance ───────────────────────────────────────────────────────

function Glance({ analysis, onPick }: { analysis: CubeAnalysis; onPick: (title: string, cards: readonly AnalysisCard[]) => void }) {
  const { cards } = analysis;
  const nonland = cards.filter(isNonland);
  const buckets = byBucket(cards);
  const types = byType(cards);
  const curve = CURVE.map((mv) => nonland.filter((c) => curveSlot(c.cmc) === mv));
  const tagged = (tag: string) => cards.filter((c) => c.oracleTags.includes(tag));
  const facts: [string, readonly AnalysisCard[] | null, string][] = [
    ['Cards', cards, String(cards.length)],
    ['Mana value', null, fixed(mean(nonland.map((c) => c.cmc)))],
    ['Elo', null, whole(mean(cards.map((c) => c.elo)))],
    ['Creatures', cards.filter((c) => c.type === 'Creature'), ''],
    ['Removal', tagged('removal'), ''],
    ['Fixing', cards.filter(isFixer), ''],
    ['Combos', null, String(analysis.combos.length)],
    ['Decks', null, String(analysis.decks)],
  ];
  return (
    <div className="cube-analysis__grid">
      <Card title="At a glance" wide testId="cube-analysis-glance">
        <dl className="cube-analysis__facts">
          {facts.map(([label, of, text]) => (
            <div key={label} className="cube-analysis__fact">
              <dt>{label}</dt>
              <dd>{of === null ? text : <Count cards={of} title={label} onPick={onPick} />}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card title="Colours">
        <BarRows rows={buckets.map(([b, of]) => ({ key: b, label: <><BucketMark bucket={b} /> {BUCKET_NAME[b]}</>, title: BUCKET_NAME[b], cards: of }))} onPick={onPick} />
      </Card>
      <Card title="Curve">
        <BarRows rows={curve.map((of, mv) => ({ key: String(mv), label: mv === 7 ? '7+' : String(mv), title: `Mana value ${mv === 7 ? '7+' : mv}`, cards: of }))} onPick={onPick} />
      </Card>
      <Card title="Types">
        <BarRows rows={types.map(([t, of]) => ({ key: t, label: t, title: t, cards: of }))} onPick={onPick} />
      </Card>
      {analysis.archetypes.length > 0 && (
        <Card title="Archetypes">
          <ul className="cube-analysis__rows">
            {analysis.archetypes.slice(0, 8).map((a) => (
              <li key={a.label} className="cube-analysis__row">
                <span>{a.label}</span>
                <Bar value={a.share} max={analysis.archetypes[0]!.share} />
                <span className="cube-analysis__num">{pct(a.share)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function BarRows({ rows, onPick }: { rows: { key: string; label: ReactNode; title: string; cards: readonly AnalysisCard[] }[]; onPick: (title: string, cards: readonly AnalysisCard[]) => void }) {
  const max = Math.max(0, ...rows.map((r) => r.cards.length));
  return (
    <ul className="cube-analysis__rows">
      {rows.map((r) => (
        <li key={r.key} className="cube-analysis__row">
          <span>{r.label}</span>
          <Bar value={r.cards.length} max={max} />
          <span className="cube-analysis__num">
            <Count cards={r.cards} title={r.title} onPick={onPick} />
          </span>
        </li>
      ))}
    </ul>
  );
}

// ── Cuts ──────────────────────────────────────────────────────────────

type SortKey = 'keep' | 'name' | 'cmc' | 'cut' | 'elo' | 'cubeElo' | 'picked' | 'played' | 'cubes';
const COLUMNS: { key: SortKey; label: string; value: (s: ScoredCard) => number | string | null; show: (s: ScoredCard) => string }[] = [
  { key: 'keep', label: 'Keep', value: (s) => s.keep, show: (s) => pct(s.keep) },
  { key: 'cut', label: 'Cut #', value: (s) => s.card.cutRank, show: (s) => (s.card.cutRank === null ? '–' : String(s.card.cutRank + 1)) },
  { key: 'elo', label: 'Elo', value: (s) => s.card.elo, show: (s) => whole(s.card.elo) },
  { key: 'cubeElo', label: 'Cube Elo', value: (s) => s.card.draft?.elo ?? null, show: (s) => whole(s.card.draft?.elo ?? null) },
  { key: 'picked', label: 'Picked', value: (s) => pickRate(s.card.draft), show: (s) => pct(pickRate(s.card.draft)) },
  { key: 'played', label: 'Played', value: (s) => mainboardRate(s.card.draft), show: (s) => pct(mainboardRate(s.card.draft)) },
  { key: 'cubes', label: 'Cubes', value: (s) => s.card.cubeCount, show: (s) => (s.card.cubeCount === null ? '–' : s.card.cubeCount.toLocaleString()) },
];

function compareBy(key: SortKey): (a: ScoredCard, b: ScoredCard) => number {
  if (key === 'keep') return byKeep;
  if (key === 'name') return (a, b) => a.card.name.localeCompare(b.card.name);
  if (key === 'cmc') return (a, b) => a.card.cmc - b.card.cmc || byKeep(a, b);
  const value = COLUMNS.find((c) => c.key === key)!.value;
  return (a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x === y) return byKeep(a, b);
    if (x === null) return 1;
    if (y === null) return -1;
    return (x as number) - (y as number);
  };
}

const marksKey = (id: string) => `cardtable:cube-analysis:marks:${id}`;

/** The cards marked to cut in this browser, by name. */
function useMarks(id: string): [ReadonlySet<string>, (name: string) => void] {
  const [marks, setMarks] = useState<ReadonlySet<string>>(() => {
    try {
      const held: unknown = JSON.parse(localStorage.getItem(marksKey(id)) ?? '[]');
      return new Set(Array.isArray(held) ? held.filter((n): n is string => typeof n === 'string') : []);
    } catch (err) {
      console.warn('[cardtable] the marked cuts could not be read', err);
      return new Set();
    }
  });
  const toggle = (name: string) =>
    setMarks((held) => {
      const next = new Set(held);
      if (!next.delete(name)) next.add(name);
      localStorage.setItem(marksKey(id), JSON.stringify([...next]));
      return next;
    });
  return [marks, toggle];
}

function CopyNames({ names, label, testId }: { names: readonly string[]; label: string; testId: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(names.join('\n')).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      (err: unknown) => console.warn('[cardtable] the clipboard refused the names', err),
    );
  return (
    <button type="button" className="cube-analysis__action ct-action" disabled={names.length === 0} onClick={copy} data-testid={testId} aria-pressed={copied}>
      <span className="ct-action__label">{copied ? 'Copied' : `${label} · ${names.length}`}</span>
    </button>
  );
}

function Cuts({ analysis, scored }: { analysis: CubeAnalysis; scored: readonly ScoredCard[] }) {
  const [target, setTarget] = useState('');
  const [buckets, setBuckets] = useState<ReadonlySet<AnalysisBucket>>(new Set());
  const [type, setType] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; up: boolean }>({ key: 'keep', up: true });
  const [marks, toggleMark] = useMarks(analysis.id);
  const targetSize = /^\d+$/.test(target) ? Number(target) : null;
  const plan = useMemo(() => (targetSize === null ? new Set<number>() : trimPlan(scored, targetSize)), [scored, targetSize]);
  const q = query.trim().toLowerCase();
  const shown = scored
    .filter((s) => (buckets.size === 0 || buckets.has(s.card.bucket)) && (type === '' || s.card.type === type))
    .filter((s) => q === '' || s.card.name.toLowerCase().includes(q) || s.card.tags.some((t) => t.toLowerCase().includes(q)) || s.card.oracleTags.some((t) => t.includes(q)))
    .sort(compareBy(sort.key));
  if (!sort.up) shown.reverse();
  const toggleBucket = (b: AnalysisBucket) =>
    setBuckets((held) => {
      const next = new Set(held);
      if (!next.delete(b)) next.add(b);
      return next;
    });
  const head = (key: SortKey, label: string, num = true) => (
    <th key={key} className={num ? 'cube-analysis__num' : undefined} aria-sort={sort.key === key ? (sort.up ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="cube-analysis__sort" onClick={() => setSort((s) => ({ key, up: s.key === key ? !s.up : true }))} data-testid={`cube-analysis-sort-${key}`}>
        {label}
      </button>
    </th>
  );
  const planNames = scored.filter((s) => plan.has(s.index)).sort(byKeep).map((s) => s.card.name);
  return (
    <Card title="Cuts" wide testId="cube-analysis-cuts">
      <div className="cube-analysis__controls">
        <label className="cube-analysis__target">
          <span>Target</span>
          <input type="number" min={0} inputMode="numeric" placeholder={String(analysis.cards.length)} value={target} onChange={(e) => setTarget(e.target.value)} data-testid="cube-analysis-target" />
        </label>
        <span className="cube-analysis__chips" role="group" aria-label="Colours">
          {ANALYSIS_BUCKETS.map((b) => (
            <button key={b} type="button" className="cube-analysis__chip" aria-pressed={buckets.has(b)} aria-label={BUCKET_NAME[b]} onClick={() => toggleBucket(b)} data-testid={`cube-analysis-bucket-${b}`}>
              <BucketMark bucket={b} />
            </button>
          ))}
        </span>
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type" data-testid="cube-analysis-type">
          <option value="">Every type</option>
          {ANALYSIS_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <input type="search" placeholder="Card or tag" aria-label="Card or tag" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="cube-analysis-search" />
        <span className="cube-analysis__copy">
          {targetSize !== null && <CopyNames names={planNames} label="Copy plan" testId="cube-analysis-copy-plan" />}
          <CopyNames names={[...marks]} label="Copy marked" testId="cube-analysis-copy-marked" />
        </span>
      </div>
      <div className="cube-analysis__scroll">
        <table className="cube-analysis__table cube-analysis__table--cuts">
          <thead>
            <tr>
              <th aria-label="Marked" />
              {head('name', 'Card', false)}
              {head('cmc', 'MV')}
              {COLUMNS.map((c) => head(c.key, c.label))}
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((s) => (
              <tr key={s.index} className={plan.has(s.index) ? 'cube-analysis__planned' : undefined} data-testid={`cube-analysis-row-${s.index}`}>
                <td>
                  <input type="checkbox" checked={marks.has(s.card.name)} onChange={() => toggleMark(s.card.name)} aria-label={`Mark ${s.card.name}`} />
                </td>
                <td>
                  <span className="cube-analysis__cardcell">
                    <BucketMark bucket={s.card.bucket} />
                    <CardName card={s.card} />
                  </span>
                </td>
                <td className="cube-analysis__num">{s.card.cmc}</td>
                {COLUMNS.map((c) => (
                  <td key={c.key} className="cube-analysis__num">
                    {c.show(s)}
                  </td>
                ))}
                <td>
                  <span className="cube-analysis__reasons">
                    {s.reasons.map((r) => (
                      <span key={r.key} className="cube-analysis__reason" data-way={r.weight < 0 ? 'cut' : 'keep'} data-testid={`cube-analysis-reason-${r.key}`}>
                        {r.label}
                      </span>
                    ))}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ── Averages ──────────────────────────────────────────────────────────

function Averages({ cards }: { cards: readonly AnalysisCard[] }) {
  const [by, setBy] = useState<'colour' | 'type'>('colour');
  const groups: [ReactNode, string, readonly AnalysisCard[]][] = [
    ...(by === 'colour' ? byBucket(cards).map(([b, of]): [ReactNode, string, readonly AnalysisCard[]] => [<><BucketMark bucket={b} /> {BUCKET_NAME[b]}</>, b, of]) : byType(cards).map(([t, of]): [ReactNode, string, readonly AnalysisCard[]] => [t, t, of])),
    ['All', 'all', cards],
  ];
  return (
    <Card title="Averages" wide testId="cube-analysis-averages">
      <div className="cube-analysis__controls">
        <span className="cube-analysis__chips" role="group" aria-label="Group by">
          {(['colour', 'type'] as const).map((g) => (
            <button key={g} type="button" className="cube-analysis__chip" aria-pressed={by === g} onClick={() => setBy(g)} data-testid={`cube-analysis-by-${g}`}>
              {g === 'colour' ? 'Colour' : 'Type'}
            </button>
          ))}
        </span>
      </div>
      <div className="cube-analysis__scroll">
        <table className="cube-analysis__table">
          <thead>
            <tr>
              <th />
              {['Cards', 'MV', 'Elo', 'Cube Elo', 'Picked', 'Played', 'Cubes', 'Price'].map((h) => (
                <th key={h} className="cube-analysis__num">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map(([label, key, of]) => (
              <tr key={key}>
                <td>{label}</td>
                <td className="cube-analysis__num">{of.length}</td>
                <td className="cube-analysis__num">{fixed(mean(of.filter(isNonland).map((c) => c.cmc)))}</td>
                <td className="cube-analysis__num">{whole(mean(of.map((c) => c.elo)))}</td>
                <td className="cube-analysis__num">{whole(mean(of.map((c) => c.draft?.elo ?? null)))}</td>
                <td className="cube-analysis__num">{pct(mean(of.map((c) => pickRate(c.draft))))}</td>
                <td className="cube-analysis__num">{pct(mean(of.map((c) => mainboardRate(c.draft))))}</td>
                <td className="cube-analysis__num">{whole(mean(of.map((c) => c.cubeCount)))}</td>
                <td className="cube-analysis__num">{fixed(mean(of.map((c) => c.priceUsd)))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ── Table ─────────────────────────────────────────────────────────────

function Tables({ cards, onPick }: { cards: readonly AnalysisCard[]; onPick: (title: string, cards: readonly AnalysisCard[]) => void }) {
  const types = byType(cards).map(([t]) => t);
  const byTypes = matrix(cards, (c) => c.bucket, (c) => c.type);
  const nonland = cards.filter(isNonland);
  const byCurve = matrix(nonland, (c) => c.bucket, (c) => curveSlot(c.cmc));
  const mvLabel = (mv: number) => (mv === 7 ? '7+' : String(mv));
  return (
    <div className="cube-analysis__grid">
      <Card title="Colour by type" wide testId="cube-analysis-table-types">
        <CrossTable rows={ANALYSIS_BUCKETS} cols={types} cells={byTypes} colLabel={(t) => t} cellTitle={(b, t) => `${BUCKET_NAME[b]} · ${t}`} onPick={onPick} />
      </Card>
      <Card title="Colour by mana value" wide testId="cube-analysis-table-curve">
        <CrossTable rows={ANALYSIS_BUCKETS.filter((b) => b !== 'L')} cols={[...CURVE]} cells={byCurve} colLabel={mvLabel} cellTitle={(b, mv) => `${BUCKET_NAME[b]} · ${mvLabel(mv)}`} onPick={onPick} />
      </Card>
    </div>
  );
}

function CrossTable<C extends string | number>({
  rows,
  cols,
  cells,
  colLabel,
  cellTitle,
  onPick,
}: {
  rows: readonly AnalysisBucket[];
  cols: readonly C[];
  cells: Map<AnalysisBucket, Map<C, AnalysisCard[]>>;
  colLabel: (c: C) => string;
  cellTitle: (r: AnalysisBucket, c: C) => string;
  onPick: (title: string, cards: readonly AnalysisCard[]) => void;
}) {
  const at = (r: AnalysisBucket, c: C) => cells.get(r)?.get(c) ?? [];
  const row = (r: AnalysisBucket) => cols.flatMap((c) => at(r, c));
  const col = (c: C) => rows.flatMap((r) => at(r, c));
  return (
    <div className="cube-analysis__scroll">
      <table className="cube-analysis__table cube-analysis__table--cross">
        <thead>
          <tr>
            <th />
            {cols.map((c) => (
              <th key={c} className="cube-analysis__num">
                {colLabel(c)}
              </th>
            ))}
            <th className="cube-analysis__num">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r}>
              <td>
                <BucketMark bucket={r} /> {BUCKET_NAME[r]}
              </td>
              {cols.map((c) => (
                <td key={c} className="cube-analysis__num">
                  <Count cards={at(r, c)} title={cellTitle(r, c)} onPick={onPick} />
                </td>
              ))}
              <td className="cube-analysis__num cube-analysis__total">
                <Count cards={row(r)} title={BUCKET_NAME[r]} onPick={onPick} />
              </td>
            </tr>
          ))}
          <tr className="cube-analysis__total">
            <td>Total</td>
            {cols.map((c) => (
              <td key={c} className="cube-analysis__num">
                <Count cards={col(c)} title={colLabel(c)} onPick={onPick} />
              </td>
            ))}
            <td className="cube-analysis__num">{rows.reduce((n, r) => n + row(r).length, 0)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ── Asfans ────────────────────────────────────────────────────────────

function Asfans({ cards, onPick }: { cards: readonly AnalysisCard[]; onPick: (title: string, cards: readonly AnalysisCard[]) => void }) {
  const [pack, setPack] = useState('15');
  const packSize = /^\d+$/.test(pack) && Number(pack) > 0 ? Number(pack) : 15;
  const rows = (title: string, groups: [ReactNode, string, readonly AnalysisCard[]][]) => (
    <Card title={title}>
      <ul className="cube-analysis__rows">
        {groups.map(([label, key, of]) => (
          <li key={key} className="cube-analysis__row">
            <span>{label}</span>
            <span className="cube-analysis__num">
              <Count cards={of} title={key} onPick={onPick}>
                {fixed(asfan(of.length, cards.length, packSize))}
              </Count>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
  return (
    <div className="cube-analysis__grid">
      <div className="cube-analysis__controls cube-analysis__controls--wide">
        <label className="cube-analysis__target">
          <span>Pack</span>
          <input type="number" min={1} inputMode="numeric" value={pack} onChange={(e) => setPack(e.target.value)} data-testid="cube-analysis-pack" />
        </label>
      </div>
      {rows('Colours', byBucket(cards).map(([b, of]) => [<><BucketMark bucket={b} /> {BUCKET_NAME[b]}</>, BUCKET_NAME[b], of]))}
      {rows('Types', byType(cards).map(([t, of]) => [t, t, of]))}
      {rows('Roles', tally(cards, (c) => c.oracleTags).slice(0, 20).map(([t, of]) => [t, t, of]))}
      {cards.some((c) => c.tags.length > 0) && rows('Your tags', tally(cards, (c) => c.tags).slice(0, 20).map(([t, of]) => [t, t, of]))}
    </div>
  );
}

// ── Keywords ──────────────────────────────────────────────────────────

function Keywords({ cards, onPick }: { cards: readonly AnalysisCard[]; onPick: (title: string, cards: readonly AnalysisCard[]) => void }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const list = (title: string, labels: (c: AnalysisCard) => readonly string[]) => {
    const all = tally(cards, labels).filter(([label]) => q === '' || label.toLowerCase().includes(q));
    const max = all[0]?.[1].length ?? 0;
    return (
      <Card title={`${title} · ${all.length}`}>
        <ul className="cube-analysis__rows cube-analysis__rows--long">
          {all.map(([label, of]) => (
            <li key={label} className="cube-analysis__row">
              <span>{label}</span>
              <Bar value={of.length} max={max} />
              <span className="cube-analysis__num">
                <Count cards={of} title={label} onPick={onPick} />
              </span>
            </li>
          ))}
        </ul>
      </Card>
    );
  };
  return (
    <div className="cube-analysis__grid">
      <div className="cube-analysis__controls cube-analysis__controls--wide">
        <input type="search" placeholder="Keyword or tag" aria-label="Keyword or tag" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="cube-analysis-keyword-search" />
      </div>
      {list('Keywords', (c) => c.keywords)}
      {list('Roles', (c) => c.oracleTags)}
      {cards.some((c) => c.tags.length > 0) && list('Your tags', (c) => c.tags)}
    </div>
  );
}

// ── Combos ────────────────────────────────────────────────────────────

function Combos({ analysis }: { analysis: CubeAnalysis }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const named = cardNamed(analysis.cards);
  const combos = analysis.combos
    .filter((c) => q === '' || c.cards.some((n) => n.toLowerCase().includes(q)) || c.results.some((r) => r.toLowerCase().includes(q)))
    .sort((a, b) => a.cards.length - b.cards.length || a.cards.join().localeCompare(b.cards.join()));
  return (
    <Card title={`Combos · ${combos.length}`} wide testId="cube-analysis-combos">
      <div className="cube-analysis__controls">
        <input type="search" placeholder="Card or result" aria-label="Card or result" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="cube-analysis-combo-search" />
      </div>
      <ul className="cube-analysis__combos">
        {combos.map((combo) => (
          <li key={combo.id} className="cube-analysis__combo" data-testid={`cube-analysis-combo-${combo.id}`}>
            <span className="cube-analysis__pieces">
              {combo.cards.map((name, i) => (
                <CardPiece key={`${name}-${i}`} name={name} card={named(name)} />
              ))}
            </span>
            <ul className="cube-analysis__results">
              {combo.results.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <a className="cube-analysis__dim" href={`https://commanderspellbook.com/combo/${encodeURIComponent(combo.id)}`} target="_blank" rel="noreferrer">
              Spellbook
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** A card as a combo or an archetype shows it: its picture over its name, or its name alone where it has no picture. */
function CardPiece({ name, card }: { name: string; card: AnalysisCard | undefined }) {
  const [failed, setFailed] = useState(false);
  const url = cardImageUrl(card?.scryfallId ?? undefined);
  return (
    <span className="cube-analysis__piece">
      {url !== null && !failed ? <img className="cube-analysis__image" src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} /> : <span className="cube-analysis__noimage" aria-hidden="true" />}
      {card === undefined ? <span>{name}</span> : <CardName card={card} />}
    </span>
  );
}

// ── Archetypes ────────────────────────────────────────────────────────

function Archetypes({ analysis }: { analysis: CubeAnalysis }) {
  const named = cardNamed(analysis.cards);
  const max = analysis.archetypes[0]?.share ?? 0;
  return (
    <Card title="Archetypes" wide testId="cube-analysis-archetypes">
      <ul className="cube-analysis__archetypes">
        {analysis.archetypes.map((a) => (
          <li key={a.label} className="cube-analysis__archetype">
            <span className="cube-analysis__row">
              <strong>{a.label}</strong>
              <Bar value={a.share} max={max} />
              <span className="cube-analysis__num">{pct(a.share)}</span>
            </span>
            <span className="cube-analysis__strip">
              {a.cards.map((name, i) => (
                <CardPiece key={`${name}-${i}`} name={name} card={named(name)} />
              ))}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ── the card under the pointer ─────────────────────────────────────

/** The preview's size, a card at 244 px wide, and its distance from the pointer. */
const PEEK_WIDTH = 244;
const PEEK_HEIGHT = 340;
const PEEK_GAP = 20;
const EDGE = 8;

/** Where the preview sits for a pointer at `x, y`: right of it, or left where the right has no room, and always inside the window. */
export function peekPlace(x: number, y: number, width: number, height: number): { left: number; top: number } {
  const right = x + PEEK_GAP;
  const left = right + PEEK_WIDTH <= width - EDGE ? right : x - PEEK_GAP - PEEK_WIDTH;
  return { left: Math.max(EDGE, left), top: Math.max(EDGE, Math.min(y - PEEK_HEIGHT / 2, height - PEEK_HEIGHT - EDGE)) };
}

type Peekable = Pick<AnalysisCard, 'name' | 'scryfallId'>;
interface Peek {
  show: (card: Peekable, x: number, y: number) => void;
  hide: () => void;
}
const PeekContext = createContext<Peek | null>(null);

/**
 * Draws the card a name under the pointer names. In the document's body, not the page: the shell is
 * a containing block, so a fixed box inside it sat as far right of the pointer as the shell is from
 * the window's edge.
 */
function PeekHost({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<{ card: Peekable; x: number; y: number } | null>(null);
  const peek = useMemo<Peek>(() => ({ show: (card, x, y) => setShown({ card, x, y }), hide: () => setShown(null) }), []);
  const url = shown === null ? null : cardImageUrl(shown.card.scryfallId ?? undefined);
  return (
    <PeekContext.Provider value={peek}>
      {children}
      {shown !== null &&
        url !== null &&
        createPortal(<img className="cube-analysis__peek" src={url} alt={shown.card.name} onError={peek.hide} style={peekPlace(shown.x, shown.y, window.innerWidth, window.innerHeight)} data-testid="cube-analysis-peek" />, document.body)}
    </PeekContext.Provider>
  );
}

/** The pointer handlers that show `card` while the pointer is over the element; none outside a {@link PeekHost}. */
function usePeek(card: Peekable) {
  const peek = useContext(PeekContext);
  if (peek === null) return {};
  return {
    onPointerEnter: (e: PointerEvent) => peek.show(card, e.clientX, e.clientY),
    onPointerMove: (e: PointerEvent) => peek.show(card, e.clientX, e.clientY),
    onPointerLeave: () => peek.hide(),
  };
}

// ── List ──────────────────────────────────────────────────────────────

/** What the list draws of a card: a Cube Cobra cube's analysis card, or a stored cube's card filed the same way. */
export type ListCard = Pick<AnalysisCard, 'name' | 'scryfallId' | 'cmc' | 'typeLine' | 'bucket' | 'type' | 'colors' | 'identity'>;

/** One column: its colour, and its cards in groups as Cube Cobra's list draws them, each group by mana value, then name. */
export interface ListColumn {
  bucket: AnalysisBucket;
  count: number;
  groups: [string, ListCard[]][];
}

/** A column per colour present; a colour's grouped by type, gold by its colours' names. */
export function listColumns(cards: readonly ListCard[]): ListColumn[] {
  const byMv = (x: ListCard, y: ListCard) => x.cmc - y.cmc || x.name.localeCompare(y.name);
  return ANALYSIS_BUCKETS.flatMap((bucket): ListColumn[] => {
    const of = cards.filter((c) => c.bucket === bucket);
    if (of.length === 0) return [];
    const [order, groupOf] = bucket === 'M' ? [GOLD_GROUPS, goldGroup] : [ANALYSIS_TYPES as readonly string[], (c: ListCard) => c.type];
    const groups = order.flatMap((label): [string, ListCard[]][] => {
      const held = of.filter((c) => groupOf(c) === label).sort(byMv);
      return held.length === 0 ? [] : [[label, held]];
    });
    return [{ bucket, count: of.length, groups }];
  });
}

/**
 * The whole list, read only: a column per colour as Cube Cobra lays a list out, each in its colour
 * and in groups, or every card's picture. A name pointed at shows its card.
 */
function CubeList({ cards }: { cards: readonly ListCard[] }) {
  const [view, setView] = useState<'table' | 'images'>('table');
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const columns = listColumns(q === '' ? cards : cards.filter((c) => c.name.toLowerCase().includes(q) || c.typeLine.toLowerCase().includes(q)));
  return (
    <Card title={`List · ${cards.length}`} wide testId="cube-list">
      <div className="cube-analysis__controls">
        <span className="cube-analysis__chips" role="group" aria-label="View">
          {(['table', 'images'] as const).map((v) => (
            <button key={v} type="button" className="cube-analysis__chip" aria-pressed={view === v} onClick={() => setView(v)} data-testid={`cube-list-view-${v}`}>
              {v === 'table' ? 'Table' : 'Images'}
            </button>
          ))}
        </span>
        <input type="search" placeholder="Card or type" aria-label="Card or type" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="cube-list-search" />
      </div>
      {view === 'table' ? (
        <div className="cube-analysis__scroll">
          <div className="cube-analysis__columns">
            {columns.map((column) => (
              <section key={column.bucket} className="cube-analysis__column" data-bucket={column.bucket} aria-label={BUCKET_NAME[column.bucket]} data-testid={`cube-list-column-${column.bucket}`}>
                <h3 className="cube-analysis__colhead">
                  <BucketMark bucket={column.bucket} /> {BUCKET_NAME[column.bucket]} <span className="cube-analysis__colcount">({column.count})</span>
                </h3>
                {column.groups.map(([label, of]) => (
                  <div key={label} className="cube-analysis__group">
                    <h4 className="cube-analysis__grouphead">
                      {label} <span className="cube-analysis__colcount">({of.length})</span>
                    </h4>
                    <ul className="cube-analysis__entries">
                      {of.map((c, i) => (
                        <ListEntry key={`${c.name}-${i}`} card={c} />
                      ))}
                    </ul>
                  </div>
                ))}
              </section>
            ))}
          </div>
        </div>
      ) : (
        columns.map((column) => (
          <section key={column.bucket} className="cube-analysis__spoiler" aria-label={BUCKET_NAME[column.bucket]}>
            <h3 className="cube-analysis__colhead">
              <BucketMark bucket={column.bucket} /> {BUCKET_NAME[column.bucket]} <span className="cube-analysis__dim">{column.count}</span>
            </h3>
            <div className="cube-analysis__images">
              {column.groups.flatMap(([label, of]) => of.map((c, i) => <SpoilerImage key={`${label}-${c.name}-${i}`} card={c} />))}
            </div>
          </section>
        ))
      )}
    </Card>
  );
}

function ListEntry({ card }: { card: ListCard }) {
  return (
    <li className="cube-analysis__entry" {...usePeek(card)}>
      {card.name}
    </li>
  );
}

/** A card's picture, or its name where it has none or the picture fails. */
function SpoilerImage({ card }: { card: ListCard }) {
  const [failed, setFailed] = useState(false);
  const url = cardImageUrl(card.scryfallId ?? undefined);
  if (url === null || failed) return <span className="cube-analysis__noimage">{card.name}</span>;
  return <img className="cube-analysis__image" src={url} alt={card.name} loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}

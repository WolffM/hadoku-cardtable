/**
 * A Cube Cobra cube's analysis, from Cube Cobra's own answers (the analysis page, `#/analysis/<id>`).
 *
 * Cube Cobra computes its analysis tabs in the browser from what five of its routes answer, every
 * one of them anonymous (verified 2026-12-30 against `SmallMagic` and `LSVCube`):
 *
 *   GET  /cube/api/cubeJSON/<id>   the cube: every mainboard card with Scryfall's details and Cube
 *                                  Cobra's own numbers (`elo`, `pickCount`, `cubeCount`, `popularity`)
 *   GET  /cube/analysis/<id>       the analysis page, whose `window.reactProps` holds `cubeAnalytics`:
 *                                  this cube's own drafts' record of each card, keyed by oracle id
 *   POST /cube/api/cuts            `{ cubeID }` → its recommender's cuts, every card, the first to cut first
 *   POST /cube/api/archetypes      `{ oracles }` → the archetypes the list supports, each with its top cards
 *   POST /cube/api/getcombos       `{ oracles }` → every Commander Spellbook combo the list holds
 *
 * Only the cube itself is required. Each of the other four is its own part: one Cube Cobra fails to
 * answer is named in `missing`, so the page says it is missing instead of drawing it empty.
 *
 * Every field kept is named below. Never a `{...card}` or `{...details}` spread (`cubecobra.ts`'s
 * header has why): Cube Cobra's answers carry image URLs on every card and every combo piece, and
 * none of them reaches a payload. A card's art is its `scryfallId`.
 */
import { ANALYSIS_TYPES, CubeAnalysisSchema, type AnalysisArchetype, type AnalysisBucket, type AnalysisCard, type AnalysisCombo, type AnalysisPart, type AnalysisType, type CubeAnalysis, type CubeDraftRecord } from '@hadoku/shared';

import { CUBE_COBRA_ORIGIN } from './cubecobra.ts';

/** How the module reaches Cube Cobra: a GET or a JSON POST, answering the body as text. Injectable so a test never touches the network. */
export type CubeCobraHttp = (url: string, post?: unknown) => Promise<string>;

/** One ask must not hold a request open for long: the analysis page is the slowest, about a second. */
const TIMEOUT_MS = 20_000;

export const defaultCubeCobraHttp: CubeCobraHttp = async (url, post) => {
	const res = await fetch(url, {
		signal: AbortSignal.timeout(TIMEOUT_MS),
		...(post === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(post) }),
	});
	if (!res.ok) throw new Error(`Cube Cobra answered ${res.status} for ${url}`);
	return res.text();
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s !== '') : []);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

const COLOURS = ['W', 'U', 'B', 'R', 'G'] as const;
type Colour = (typeof COLOURS)[number];

/** Cube Cobra's colour categories, the owner's override first. */
const CATEGORY: Record<string, AnalysisBucket> = {
	White: 'W',
	Blue: 'U',
	Black: 'B',
	Red: 'R',
	Green: 'G',
	Multicolored: 'M',
	Hybrid: 'M',
	Colorless: 'C',
	Lands: 'L',
};

function bucketOf(category: string | null, colors: readonly Colour[], typeLine: string): AnalysisBucket {
	const named = category === null ? undefined : CATEGORY[category];
	if (named !== undefined) return named;
	if (/\bLand\b/.test(typeLine)) return 'L';
	if (colors.length === 0) return 'C';
	if (colors.length > 1) return 'M';
	return colors[0]!;
}

/** The first of {@link ANALYSIS_TYPES} the front face's type line holds: an Artifact Creature is a Creature, an Artifact Land a Land. */
export function typeOf(typeLine: string): AnalysisType {
	const front = typeLine.split('//')[0] ?? '';
	return ANALYSIS_TYPES.find((t) => t !== 'Other' && new RegExp(`\\b${t}\\b`).test(front)) ?? 'Other';
}

/** One mainboard entry, or null for one with no card behind it. `drafts` and `cuts` are keyed by oracle id. */
function projectCard(entry: unknown, drafts: ReadonlyMap<string, CubeDraftRecord>, cuts: ReadonlyMap<string, number>): AnalysisCard | null {
	if (!isObj(entry) || !isObj(entry.details)) return null;
	const d = entry.details;
	const name = str(d.name);
	const oracleId = str(d.oracle_id);
	if (name === null || oracleId === null) return null;
	// The owner's own fields on the cube's card override Scryfall's: a card filed under another colour or mana value.
	const typeLine = str(entry.type_line) ?? str(d.type) ?? '';
	const colorsRaw = Array.isArray(entry.colors) ? entry.colors : d.colors;
	const colors = COLOURS.filter((c) => Array.isArray(colorsRaw) && colorsRaw.includes(c));
	const prices = isObj(d.prices) ? d.prices : {};
	return {
		name,
		oracleId,
		scryfallId: str(d.scryfall_id),
		cmc: num(entry.cmc) ?? num(d.cmc) ?? 0,
		colors,
		bucket: bucketOf(str(entry.colorCategory) ?? str(d.colorcategory), colors, typeLine),
		type: typeOf(typeLine),
		typeLine,
		rarity: str(entry.rarity) ?? str(d.rarity) ?? '',
		keywords: strings(d.keywords),
		oracleTags: strings(d.oracle_tags),
		tags: strings(entry.tags),
		produces: strings(d.produced_mana),
		elo: num(d.elo),
		cubeCount: num(d.cubeCount),
		popularity: num(d.popularity),
		priceUsd: num(prices.usd) ?? num(prices.usd_foil),
		draft: drafts.get(oracleId) ?? null,
		cutRank: cuts.get(oracleId) ?? null,
	};
}

/** The cube's name, its decks and its mainboard entries, from `cubeJSON`. */
export function readCube(raw: unknown): { name: string | null; decks: number; mainboard: unknown[] } {
	if (!isObj(raw)) throw new Error('Cube Cobra answered something that is not a cube');
	const mainboard = isObj(raw.cards) && Array.isArray(raw.cards.mainboard) ? raw.cards.mainboard : [];
	if (mainboard.length === 0) throw new Error('Cube Cobra cube has no mainboard cards');
	return { name: str(raw.name), decks: count(raw.numDecks), mainboard };
}

/**
 * The analysis page's `cubeAnalytics`, by oracle id. The page writes its props as a script
 * (`window.reactProps = {…};`), JSON except for its dates, which it writes as `new Date("…")`.
 */
export function readDraftRecords(html: string): Map<string, CubeDraftRecord> {
	const at = html.indexOf('window.reactProps');
	if (at < 0) throw new Error('the analysis page carries no props');
	const start = html.indexOf('{', at);
	const end = html.indexOf('</script>', start);
	if (start < 0 || end < 0) throw new Error('the analysis page props are not closed');
	const script = html.slice(start, end).trim().replace(/;$/, '').replace(/new Date\(("[^"\\]*")\)/g, '$1');
	const props: unknown = JSON.parse(script);
	const analytics = isObj(props) && isObj(props.cubeAnalytics) ? props.cubeAnalytics : null;
	if (analytics === null || !Array.isArray(analytics.cards)) throw new Error('the analysis page props carry no cube analytics');
	const records = new Map<string, CubeDraftRecord>();
	for (const row of analytics.cards) {
		if (!isObj(row)) continue;
		const oracle = str(row.cardName);
		const elo = num(row.elo);
		if (oracle === null || elo === null) continue;
		records.set(oracle, { picks: count(row.picks), passes: count(row.passes), elo, mainboards: count(row.mainboards), sideboards: count(row.sideboards) });
	}
	return records;
}

/** Each recommended cut's place, by oracle id, the first to cut at 0. */
export function readCuts(raw: unknown): Map<string, number> {
	if (!isObj(raw) || !Array.isArray(raw.cuts)) throw new Error('Cube Cobra answered no cuts');
	const ranks = new Map<string, number>();
	for (const cut of raw.cuts) {
		const oracle = isObj(cut) && isObj(cut.details) ? str(cut.details.oracle_id) : null;
		if (oracle !== null && !ranks.has(oracle)) ranks.set(oracle, ranks.size);
	}
	return ranks;
}

export function readArchetypes(raw: unknown): AnalysisArchetype[] {
	if (!isObj(raw)) throw new Error('Cube Cobra answered no archetypes');
	// `archetypes: null` is Cube Cobra's own "this model has none", which is an answer, and empty.
	if (raw.archetypes === null) return [];
	if (!Array.isArray(raw.archetypes)) throw new Error('Cube Cobra answered no archetypes');
	return raw.archetypes.flatMap((a): AnalysisArchetype[] => {
		if (!isObj(a)) return [];
		const label = str(a.label);
		const share = num(a.share);
		if (label === null || share === null) return [];
		const cards = Array.isArray(a.topCards) ? a.topCards.flatMap((c) => (isObj(c) && str(c.name) !== null ? [str(c.name)!] : [])) : [];
		return [{ label, share, cards }];
	});
}

export function readCombos(raw: unknown): AnalysisCombo[] {
	if (!isObj(raw) || !Array.isArray(raw.combos)) throw new Error('Cube Cobra answered no combos');
	return raw.combos.flatMap((c): AnalysisCombo[] => {
		if (!isObj(c)) return [];
		const id = str(c.id);
		if (id === null) return [];
		const cards = Array.isArray(c.uses) ? c.uses.flatMap((u) => (isObj(u) && isObj(u.card) && str(u.card.name) !== null ? [str(u.card.name)!] : [])) : [];
		const results = Array.isArray(c.produces) ? c.produces.flatMap((p) => (isObj(p) && isObj(p.feature) && str(p.feature.name) !== null ? [str(p.feature.name)!] : [])) : [];
		return cards.length === 0 ? [] : [{ id, cards, results, description: str(c.description) ?? '' }];
	});
}

export interface AnalysisDeps {
	http?: CubeCobraHttp;
	origin?: string;
	now?: () => number;
	/** Told about each part Cube Cobra did not answer, and why. */
	onPartFailed?: (part: AnalysisPart, error: string) => void;
}

/** Ask Cube Cobra for everything about one cube (its short id or its id) and keep what the page reads. */
export async function fetchCubeAnalysis(id: string, deps: AnalysisDeps = {}): Promise<CubeAnalysis> {
	const http = deps.http ?? defaultCubeCobraHttp;
	const origin = deps.origin ?? CUBE_COBRA_ORIGIN;
	const path = encodeURIComponent(id);
	const json = async (url: string, post?: unknown): Promise<unknown> => JSON.parse(await http(url, post));

	// The page and the cuts name the cube; the rest need its oracle ids, so they wait on the cube.
	const cubeAsk = json(`${origin}/cube/api/cubeJSON/${path}`);
	const draftsAsk = http(`${origin}/cube/analysis/${path}`).then(readDraftRecords);
	const cutsAsk = json(`${origin}/cube/api/cuts`, { cubeID: id }).then(readCuts);
	// Nothing awaits these two until the cube is in: keep a refusal from going unhandled meanwhile.
	draftsAsk.catch(() => undefined);
	cutsAsk.catch(() => undefined);

	const cube = readCube(await cubeAsk);
	const oracles = [...new Set(cube.mainboard.flatMap((e) => (isObj(e) && isObj(e.details) && str(e.details.oracle_id) !== null ? [str(e.details.oracle_id)!] : [])))];
	const [drafts, cuts, archetypes, combos] = await Promise.allSettled([
		draftsAsk,
		cutsAsk,
		json(`${origin}/cube/api/archetypes`, { oracles }).then(readArchetypes),
		json(`${origin}/cube/api/getcombos`, { oracles }).then(readCombos),
	]);

	const missing: AnalysisPart[] = [];
	function part<T>(name: AnalysisPart, settled: PromiseSettledResult<T>, none: T): T {
		if (settled.status === 'fulfilled') return settled.value;
		missing.push(name);
		deps.onPartFailed?.(name, settled.reason instanceof Error ? settled.reason.message : String(settled.reason));
		return none;
	}
	const draftRecords = part('drafts', drafts, new Map<string, CubeDraftRecord>());
	const cutRanks = part('cuts', cuts, new Map<string, number>());
	const analysis: CubeAnalysis = {
		id,
		name: cube.name ?? id,
		decks: cube.decks,
		fetchedAt: (deps.now ?? Date.now)(),
		cards: cube.mainboard.flatMap((e) => projectCard(e, draftRecords, cutRanks) ?? []),
		archetypes: part('archetypes', archetypes, []),
		combos: part('combos', combos, []),
		missing,
	};
	// The wire's own schema checks what leaves: a field this file added by mistake fails here, not in a browser.
	return CubeAnalysisSchema.parse(analysis);
}

/** One cube's analysis held a while, so a page reloaded or opened by a second person does not ask Cube Cobra again. */
export const ANALYSIS_TTL_MS = 15 * 60_000;
/** The most cubes held at once. */
const CACHE_MAX = 50;

export interface AnalysisCache {
	/** The analysis, from the cache while it is fresh. `fresh` asks Cube Cobra again regardless. */
	get(id: string, opts?: { fresh?: boolean }): Promise<CubeAnalysis>;
}

export function createAnalysisCache(deps: AnalysisDeps = {}): AnalysisCache {
	const now = deps.now ?? Date.now;
	// A cube asked for twice at once is one ask: the second waits on the first's promise.
	const held = new Map<string, { at: number; analysis: Promise<CubeAnalysis> }>();
	return {
		get(id, opts = {}) {
			const key = id.toLowerCase();
			const hit = held.get(key);
			if (hit !== undefined && opts.fresh !== true && now() - hit.at < ANALYSIS_TTL_MS) return hit.analysis;
			const analysis = fetchCubeAnalysis(id, deps);
			held.delete(key);
			held.set(key, { at: now(), analysis });
			// A failure is not kept: the next ask tries Cube Cobra again.
			analysis.catch(() => {
				if (held.get(key)?.analysis === analysis) held.delete(key);
			});
			while (held.size > CACHE_MAX) held.delete(held.keys().next().value!);
			return analysis;
		},
	};
}

/**
 * `/api/rally` over real HTTP, against the real stores: the shortlist cubes this server ships
 * (`pools/cubes`), a preset store on a temp file, and a sets store whose only stand-in is Forge
 * itself (no jar in a unit run; `pools/sets.test.ts` fakes it the same way).
 *
 * What Rally checks is checked here with Rally's own rules (`@hadoku/shared`'s rally schemas, which
 * copy them): ids, labels, the image hosts, the `{ success, data }` wrapper.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	RallyCardsViewSchema,
	RallyPackViewSchema,
	RallyAboutViewSchema,
	RallySourceSchema,
	RallySuggestionSchema,
	rallyEnvelope,
	type DraftPlan,
	type PoolVerdict,
	type Ruleset,
} from '@hadoku/shared';
import { z } from 'zod';

import { createCubeStore } from '../pools/cubes.ts';
import type { BoosterCard, SetSummary as ForgeSetSummary } from '../pools/forge.ts';
import { createPresetStore } from '../pools/presets.ts';
import type { ArtKeys } from '../pools/art-keys.ts';
import type { CardCatalog } from '../pools/catalog.ts';
import { createSetsStore } from '../pools/sets.ts';
import { attachRally, SYMBOLS_PATH, type RallyDeps } from './rally.ts';
import { rallySymbols, setGlyphs } from './rally-symbols.ts';
import { REPO_ROOT, SHORTLIST_DIR } from '../root.ts';
import { closeListened, listenApp } from '@hadoku/game-server/listen.testing';

const SYMBOLS_DIR = join(REPO_ROOT, 'games', 'magic', 'ui', 'src', 'symbols');
const PAUPER = 'the-pauper-cube-2026-02';
const VINTAGE = 'mtgo-vintage-cube-2025-04';

/** No mirror: every cover is Scryfall's. */
const NO_MIRROR: ArtKeys = { keyFor: () => undefined, settled: async () => undefined };
const EMPTY_CATALOG: CardCatalog = { byName: () => null, byNameInSet: () => null, byPrinting: () => null, isAlchemy: () => false, swap: () => false };

const ALA: ForgeSetSummary = { code: 'ALA', name: 'Shards of Alara', date: '2008-10-03', type: 'Expansion' };
const ARB: ForgeSetSummary = { code: 'ARB', name: 'Alara Reborn', date: '2009-04-30', type: 'Expansion' };

const names = (prefix: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`);

/** Forge's booster: fifteen cards of `code`, a different fifteen for every seed. */
function booster(code: string, seed: string): BoosterCard[] {
	return names(`${code} ${seed}`, 15).map((name, i) => ({ name, set: code, collectorNumber: String(i + 1), foil: i === 14 }));
}

const dirs: string[] = [];

afterEach(async () => {
	await closeListened();
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function setup(
	opts: { jar?: boolean; packRateLimit?: RallyDeps['packRateLimit']; symbolsDir?: string; art?: ArtKeys; rulesets?: Record<string, Ruleset>; refused?: readonly string[]; primers?: Record<string, string>; cubeCobra?: Record<string, string> } = {},
) {
	const dir = await mkdtemp(join(tmpdir(), 'rally-test-'));
	dirs.push(dir);
	const boosters = vi.fn(async (code: string, count: number, seed: string) => Array.from({ length: count }, () => booster(code, seed)));
	const forge = {
		sets: async () => [ARB, ALA],
		setCards: async (code: string) => names(code, 249),
		boosters,
	};
	const store = createCubeStore({ shortlistDir: SHORTLIST_DIR, importDir: join(dir, 'imports'), catalog: EMPTY_CATALOG });
	// A shortlist cube's rules cannot be edited, so a test's ruleset is laid over the listing, as an import's would read.
	const cubes: RallyDeps['cubes'] = {
		list: () =>
			store.list().map((c) => ({
				...c,
				...(opts.rulesets?.[c.id] === undefined ? {} : { ruleset: opts.rulesets[c.id]! }),
				...(opts.refused?.includes(c.id) === true ? { verdict: REFUSED } : {}),
				// A test names the cubes imported from Cube Cobra, and their ids there.
				...(opts.cubeCobra?.[c.id] === undefined ? {} : { origin: 'cubecobra' as const, cubeCobraId: opts.cubeCobra[c.id]! }),
			})),
		cards: (id) => store.cards(id),
		// The store reads a Cube Cobra cube's primer live; a test names the ones Cube Cobra would answer.
		primer: async (id) => opts.primers?.[id] ?? null,
	};
	const setsStore = createSetsStore({ forge, catalog: EMPTY_CATALOG, sampleBoosters: 1, log: () => undefined });
	const sets: RallyDeps['sets'] = {
		list: async () => (await setsStore.list()).map((s) => (opts.refused?.includes(s.code) === true ? { ...s, verdict: REFUSED } : s)),
		nameOf: (code) => setsStore.nameOf(code),
		cardsFor: (code) => setsStore.cardsFor(code),
	};
	const presets = createPresetStore({ path: join(dir, 'presets.json') });

	const app = express();
	const api = express.Router();
	attachRally(api, {
		symbols: rallySymbols(opts.symbolsDir ?? SYMBOLS_DIR),
		art: opts.art ?? NO_MIRROR,
		cubes,
		sets,
		presets,
		boosters: opts.jar === false ? null : forge,
		catalog: EMPTY_CATALOG,
		packRateLimit: opts.packRateLimit ?? null,
		log: () => undefined,
	});
	app.use('/api', api);
	const { base } = await listenApp(app);

	async function get(path: string, as = 'alice'): Promise<{ status: number; headers: Headers; json: unknown }> {
		const res = await fetch(`${base}${path}`, { headers: { 'x-user-id': `dev-${as}`, 'x-user-key': `fk:${as}` } });
		return { status: res.status, headers: res.headers, json: await res.json() };
	}
	async function raw(path: string): Promise<{ status: number; type: string | null; body: Buffer }> {
		const res = await fetch(`${base}${path}`, { headers: { 'x-user-id': 'dev-alice', 'x-user-key': 'fk:alice' } });
		return { status: res.status, type: res.headers.get('content-type'), body: Buffer.from(await res.arrayBuffer()) };
	}
	return { get, raw, presets, boosters };
}

/** A verdict the lobby would refuse: Rally offers the pool all the same. */
const REFUSED: PoolVerdict = { ok: false, unplayable: ['Wrath of Leknif'], missingText: [] };

const SourcesBody = rallyEnvelope(z.strictObject({ sources: z.array(RallySourceSchema), symbols: z.literal(SYMBOLS_PATH) }));
const OptionsBody = rallyEnvelope(z.strictObject({ suggestions: z.array(RallySuggestionSchema).max(8) }));
const CardsBody = rallyEnvelope(RallyCardsViewSchema);
const PackBody = rallyEnvelope(RallyPackViewSchema);
const AboutBody = rallyEnvelope(RallyAboutViewSchema);

function data<T>(schema: z.ZodType<{ success: true; data: T } | { success: false; error: string }>, json: unknown): T {
	const body = schema.parse(json);
	if (!body.success) throw new Error(`expected success, got ${body.error}`);
	return body.data;
}

/** Bolt Cube (DanChan edition) as its Cube Cobra import maps: packs of 10, 11, 11 for 4–8, eight burning packs of 8 for two. */
const BOLT: Ruleset = {
	deck: { minMain: 25 },
	game: {},
	draft: {
		formats: [
			{ title: 'Bolt Cube: 4-8 Player Draft', seats: [4, 8], packs: [10, 11, 11].map((size) => ({ size, steps: null })) },
			{
				title: 'Bolt Cube: 2-Player Draft',
				seats: [2, 2],
				packs: Array.from({ length: 8 }, () => ({ size: 8, steps: [{ kind: 'pick' as const, n: 1 }, { kind: 'burn' as const, n: 1 }, { kind: 'pass' as const }] })),
			},
		],
		choice: null,
	},
};

const SMOKESTACK: Ruleset = { deck: {}, game: { sharedCommander: 'Smokestack' }, draft: { formats: [], choice: null } };

const MIXED: DraftPlan = {
	rounds: [
		{ kind: 'set', code: 'ALA', style: 'realistic' },
		{ kind: 'set', code: 'ALA', style: 'realistic' },
		{ kind: 'set', code: 'ARB', style: 'set-cube' },
	],
};

const THREE: DraftPlan = {
	rounds: [
		{ kind: 'set', code: 'ALA', style: 'realistic' },
		{ kind: 'set', code: 'ARB', style: 'realistic' },
		{ kind: 'cube', cubeId: VINTAGE },
	],
};

/** A set-cube preset of one set, all three rounds — the shape cardtable#'s "Bloomburrow set-cube" bug report was. */
const SET_CUBE_ALA: DraftPlan = {
	rounds: [
		{ kind: 'set', code: 'ALA', style: 'set-cube' },
		{ kind: 'set', code: 'ALA', style: 'set-cube' },
		{ kind: 'set', code: 'ALA', style: 'set-cube' },
	],
};

/** One set, both styles: the cards page joins them (one pool); the pack page, and each line, must not. */
const ALA_BOTH_STYLES: DraftPlan = {
	rounds: [
		{ kind: 'set', code: 'ALA', style: 'realistic' },
		{ kind: 'set', code: 'ALA', style: 'realistic' },
		{ kind: 'set', code: 'ALA', style: 'set-cube' },
	],
};

describe('the set symbols Rally draws beside each line', () => {
	it('reads every set glyph out of Keyrune\'s stylesheet', () => {
		expect(setGlyphs('.ss-tmt:before {\n  content: "\\ea06";\n}\n.ss-duo.ss-tmt::after {\n  content: "\\ea07";\n}\n.ss-blb:before {\n  content: "\\e9f4";\n}')).toEqual([
			['tmt', '\\ea06'],
			['blb', '\\e9f4'],
		]);
	});

	it('serves a stylesheet with a rule per set, naming the font by a path beside it, and the font', async () => {
		const { raw } = await setup();
		const css = await raw(`/${SYMBOLS_PATH}`);
		expect(css.status).toBe(200);
		expect(css.type).toMatch(/^text\/css/);
		const text = css.body.toString('utf8');
		expect(text).toContain('src:url("keyrune.woff2")');
		expect(text).toContain('.rally-line-symbol[data-line="set/tmt" i]::before{content:"\\ea06"}');
		expect(text.match(/data-line="set\//g)?.length).toBeGreaterThan(300);
		const font = await raw('/api/rally/keyrune.woff2');
		expect(font.status).toBe(200);
		expect(font.type).toBe('font/woff2');
		expect(font.body.subarray(0, 4).toString('latin1')).toBe('wOF2');
	});

	it('answers 404 when the symbols cannot be read, and reads them again on the next ask', async () => {
		const { raw } = await setup({ symbolsDir: join(tmpdir(), 'no-such-symbols') });
		expect((await raw(`/${SYMBOLS_PATH}`)).status).toBe(404);
		expect((await raw('/api/rally/keyrune.woff2')).status).toBe(404);
	});
});

describe('GET /api/rally/sources', () => {
	// The operator, 2026-11-05: the row reads "Pack", with the set symbol beside it.
	// The operator, 2026-12-30: presets, sets and cubes as three entries read as one thing three times.
	it('lists the one Drafts catalogue, with only the Pack, and where the set symbols are: the cards pages open from an option\'s lines', async () => {
		const { get } = await setup();
		const { sources } = data(SourcesBody, (await get('/api/rally/sources')).json);
		expect(sources).toEqual([{ kind: 'draft', label: 'Drafts', views: [{ id: 'pack', label: 'Pack' }] }]);
	});
});

describe('the Drafts catalogue', () => {
	it('searches cubes, sets and presets together, each id naming its kind', async () => {
		const { get, presets } = await setup();
		const preset = await presets.create('Alara block', MIXED, 'fk:alice');
		const al = data(OptionsBody, (await get('/api/rally/options/draft?q=al')).json).suggestions;
		// Every "al" here is a prefix match; a tie goes to the preset, then the sets in their own order.
		expect(al.map((s) => s.id)).toEqual([`preset:${preset.id}`, 'set:ARB', 'set:ALA']);
		const pau = data(OptionsBody, (await get('/api/rally/options/draft?q=pau')).json).suggestions;
		expect(pau[0]).toMatchObject({ id: `cube:${PAUPER}`, detail: 'Cube', lines: [{ view: `cube/${PAUPER}/cards` }] });
	});

	// The operator, 2026-12-30: a cube saved as a preset under its own name listed twice, two identical rows.
	it('lists one draft once: a preset drafting a cube that also matched gives way to the cube', async () => {
		const { get, presets } = await setup();
		const pauper = data(OptionsBody, (await get('/api/rally/options/draft?q=pau')).json).suggestions[0]!;
		const cube = { kind: 'cube' as const, cubeId: PAUPER };
		await presets.create(pauper.label, { rounds: [cube, cube, cube] }, 'fk:alice');
		await presets.create(`${pauper.label} again`, { rounds: [cube, cube, cube] }, 'fk:bob');
		const pau = data(OptionsBody, (await get('/api/rally/options/draft?q=pau')).json).suggestions;
		expect(pau.filter((s) => s.label.startsWith(pauper.label)).map((s) => s.id)).toEqual([`cube:${PAUPER}`]);

		// Found by a name only the preset has, the preset is the one result, and two such presets are one.
		// Which of two the same draft survives follows the store's newest-first order, a tie within one ms either way.
		const nights = [
			await presets.create('Friday night', { rounds: [cube, cube, cube] }, 'fk:alice'),
			await presets.create('Friday night two', { rounds: [cube, cube, cube] }, 'fk:bob'),
		].map((p) => `preset:${p.id}`);
		const friday = data(OptionsBody, (await get('/api/rally/options/draft?q=friday')).json).suggestions;
		expect(friday).toHaveLength(1);
		expect(nights).toContain(friday[0]!.id);

		// A preset that leaves cards out is not the same draft.
		const without = await presets.create(`${pauper.label} lite`, { rounds: [cube, cube, cube], without: ['Lightning Bolt'] }, 'fk:alice');
		const lite = data(OptionsBody, (await get('/api/rally/options/draft?q=pau')).json).suggestions;
		expect(lite.map((s) => s.id)).toEqual(expect.arrayContaining([`cube:${PAUPER}`, `preset:${without.id}`]));
	});

	it('ranks a better match of any kind first, and keeps to eight', async () => {
		const { get } = await setup();
		const all = data(OptionsBody, (await get('/api/rally/options/draft?q=')).json).suggestions;
		expect(all).toHaveLength(8);
		const reborn = data(OptionsBody, (await get('/api/rally/options/draft?q=reborn')).json).suggestions;
		expect(reborn.map((s) => s.id)).toEqual(['set:ARB']);
	});

	it("opens a Drafts option's pages as its own kind's, and refuses an id naming no kind", async () => {
		const { get, presets } = await setup();
		const cube = data(CardsBody, (await get(`/api/rally/views/draft/cube:${PAUPER}/cards`)).json);
		expect(cube.groups[0]!.cards.length).toBeGreaterThan(300);
		const preset = await presets.create('Alara block', MIXED, 'fk:alice');
		expect(data(CardsBody, (await get(`/api/rally/views/draft/preset:${preset.id}/cards`)).json).name).toBe('Alara block');
		expect(data(CardsBody, (await get('/api/rally/views/draft/set:ALA/cards')).json).name).toBe('Shards of Alara');
		for (const id of ['ALA', 'deck:ALA', `draft-preset:${preset.id}`]) {
			const res = await get(`/api/rally/views/draft/${id}/cards`);
			expect(res.status, id).toBe(404);
			expect(res.json).toEqual({ success: false, error: 'Cardtable has no such draft.' });
		}
	});

	// The operator, 2026-12-30: "rally should not refuse anything".
	it('offers a cube and a set whatever their verdict, with every card', async () => {
		const { get } = await setup({ refused: [PAUPER, 'ALA'] });
		const pau = data(OptionsBody, (await get('/api/rally/options/draft?q=pau')).json).suggestions;
		expect(pau[0]).toMatchObject({ id: `cube:${PAUPER}` });
		expect(pau[0]!.lines[0]!.about).toBeUndefined();
		const shards = data(OptionsBody, (await get('/api/rally/options/draft?q=shards')).json).suggestions;
		expect(shards.map((s) => s.id)).toEqual(['set:ALA']);
		const whole = data(CardsBody, (await (await setup()).get(`/api/rally/views/cube/${PAUPER}/cards`)).json);
		const view = data(CardsBody, (await get(`/api/rally/views/draft/cube:${PAUPER}/cards`)).json);
		expect(view.groups[0]!.cards).toHaveLength(whole.groups[0]!.cards.length);
	});

	it('the catalogues forms made before Drafts stored still answer', async () => {
		const { get } = await setup();
		const cubes = data(OptionsBody, (await get('/api/rally/options/cube?q=pau')).json).suggestions;
		expect(cubes[0]!.id).toBe(PAUPER);
	});
});

describe('GET /api/rally/views/:kind/:id/about', () => {
	it("gives a cube's rules, the packs a pod of eight drafts and then its deck and game rules, and its primer as Cube Cobra has it", async () => {
		const { get } = await setup({ rulesets: { [VINTAGE]: BOLT, [PAUPER]: SMOKESTACK }, primers: { [VINTAGE]: '# Bolt\n\nStarting life total is 3.' } });
		const bolt = data(AboutBody, (await get(`/api/rally/views/cube/${VINTAGE}/about`)).json);
		expect(bolt.rules).toEqual(['3 packs of 10, 11, 11', 'Decks of at least 25 cards']);
		expect(bolt.primer).toBe('# Bolt\n\nStarting life total is 3.');
		expect(data(AboutBody, (await get(`/api/rally/views/draft/cube:${PAUPER}/about`)).json)).toEqual({ name: expect.any(String), rules: ['Shared commander: Smokestack'], primer: null, links: [] });
	});

	it("links a Cube Cobra cube's list on Cube Cobra; a cube with no Cube Cobra id links nothing", async () => {
		const { get } = await setup({ cubeCobra: { [VINTAGE]: 'vintage cube' } });
		expect(data(AboutBody, (await get(`/api/rally/views/cube/${VINTAGE}/about`)).json).links).toEqual([{ label: 'Cube Cobra', url: 'https://cubecobra.com/cube/list/vintage%20cube' }]);
		expect(data(CardsBody, (await get(`/api/rally/views/draft/cube:${VINTAGE}/cards`)).json).links).toEqual([{ label: 'Cube Cobra', url: 'https://cubecobra.com/cube/list/vintage%20cube' }]);
		expect(data(CardsBody, (await get(`/api/rally/views/cube/${PAUPER}/cards`)).json).links).toEqual([]);
	});

	it("a format's steps are written out when its packs go round other than pick 1, pass", async () => {
		const { get } = await setup({ rulesets: { [VINTAGE]: { ...BOLT, deck: {}, draft: { formats: [BOLT.draft.formats[1]!], choice: 0 } } } });
		expect(data(AboutBody, (await get(`/api/rally/views/cube/${VINTAGE}/about`)).json).rules).toEqual(['8 packs of 8; pick 1, burn 1, pass']);
	});

	it('a set has no rules of its own and no primer', async () => {
		const { get } = await setup();
		expect(data(AboutBody, (await get('/api/rally/views/set/ALA/about')).json)).toEqual({
			name: 'Shards of Alara',
			rules: [],
			primer: null,
			links: [{ label: 'Scryfall', url: 'https://scryfall.com/sets/ala' }],
		});
	});
});

describe('GET /api/rally/options/:kind', () => {
	it('finds a shipped cube by a word of its name: kind Cube, one line of three packs opening its cards, Scryfall art', async () => {
		const { get } = await setup();
		const { suggestions } = data(OptionsBody, (await get('/api/rally/options/cube?q=pau')).json);
		const pauper = suggestions[0]!;
		expect(pauper).toMatchObject({ id: PAUPER, label: expect.stringMatching(/Pauper/), detail: 'Cube' });
		expect(pauper.lines).toEqual([{ text: `3x ${pauper.label} packs`, view: `cube/${PAUPER}/cards` }]);
		expect(pauper.image).toMatch(/^https:\/\/cards\.scryfall\.io\//);
	});

	it("names a cube's about page on its line when it has rules of its own or a primer, and on no other line", async () => {
		const { get, presets } = await setup({ rulesets: { [VINTAGE]: BOLT }, primers: { [PAUPER]: 'Play it slow.' } });
		const cubes = data(OptionsBody, (await get('/api/rally/options/cube?q=')).json).suggestions;
		const bolt = cubes.find((c) => c.id === VINTAGE)!;
		expect(bolt.detail).toBe('Cube');
		expect(bolt.lines).toEqual([{ text: `3x ${bolt.label} packs`, view: `cube/${VINTAGE}/cards`, about: `cube/${VINTAGE}/about` }]);
		expect(cubes.find((c) => c.id === PAUPER)!.lines[0]!.about, 'a primer and no rules').toBe(`cube/${PAUPER}/about`);
		expect(cubes.find((c) => c.id !== VINTAGE && c.id !== PAUPER)!.lines[0]!.about, 'neither').toBeUndefined();
		const cube = { kind: 'cube' as const, cubeId: PAUPER };
		await presets.create('Smokestack', { rounds: [cube, cube, cube] }, 'fk:alice');
		const [preset] = data(OptionsBody, (await get('/api/rally/options/draft-preset?q=smoke')).json).suggestions;
		expect(preset!.lines[0]!.about).toBe(`cube/${PAUPER}/about`);
		const [set] = data(OptionsBody, (await get('/api/rally/options/set?q=shards')).json).suggestions;
		expect(set!.lines[0]!.about).toBeUndefined();
	});


	it('a cover the art mirror holds is our own copy', async () => {
		const key = `${'c'.repeat(64)}.jpg`;
		const { get } = await setup({ art: { keyFor: () => key, settled: async () => undefined } });
		const { suggestions } = data(OptionsBody, (await get('/api/rally/options/cube?q=pau')).json);
		expect(suggestions[0]!.image).toBe(`https://cdn.hadoku.me/${key}`);
	});

	it('ranks a name that starts with the query above one that only contains it', async () => {
		const { get } = await setup();
		const { suggestions } = data(OptionsBody, (await get('/api/rally/options/set?q=al')).json);
		// "Alara Reborn" and "Shards of Alara" both match; the prefix comes first though the list is newest first either way.
		expect(suggestions.map((s) => s.id)).toEqual(['ARB', 'ALA']);
		// 264: the set's 249 plus the 15 names its booster sample adds (`pools/sets.ts`'s `cardsFor`).
		const { suggestions: shards } = data(OptionsBody, (await get('/api/rally/options/set?q=shards')).json);
		expect(shards).toEqual([
			{ id: 'ALA', label: 'Shards of Alara', detail: 'Realistic', image: null, lines: [{ text: '3x Shards of Alara packs', view: 'set/ALA/cards' }] },
		]);
	});

	it('a preset of three sources: a line per source, each opening only that source\'s cards', async () => {
		const { get, presets } = await setup();
		const saved = await presets.create('Three of a kind', THREE, 'fk:alice');
		const { suggestions } = data(OptionsBody, (await get('/api/rally/options/draft-preset?q=three')).json);
		expect(suggestions).toEqual([
			{
				id: saved.id,
				label: 'Three of a kind',
				detail: 'Realistic + Cube',
				image: expect.toSatisfy((url: unknown) => url === null || typeof url === 'string'),
				lines: [
					{ text: '1x Shards of Alara', view: 'set/ALA/cards' },
					{ text: '1x Alara Reborn', view: 'set/ARB/cards' },
					{ text: expect.stringMatching(/^1x .*Vintage/), view: `cube/${VINTAGE}/cards` },
				],
			},
		]);
	});

	it('a preset mixing kinds names each kind; a source drafted twice is one line', async () => {
		const { get, presets } = await setup();
		await presets.create('Alara block', MIXED, 'fk:alice');
		const { suggestions } = data(OptionsBody, (await get('/api/rally/options/draft-preset?q=alara')).json);
		expect(suggestions[0]).toMatchObject({
			label: 'Alara block',
			detail: 'Realistic + Set cube',
			lines: [
				{ text: '2x Shards of Alara packs', view: 'set/ALA/cards' },
				{ text: '1x Alara Reborn', view: 'set/ARB:set-cube/cards' },
			],
		});
	});

	it('every line is one Rally accepts: at most four, 1–80 characters, a view it can open', async () => {
		const { get, presets } = await setup();
		await presets.create('Three of a kind', THREE, 'fk:alice');
		for (const kind of ['cube', 'set', 'draft-preset']) {
			const { suggestions } = data(OptionsBody, (await get(`/api/rally/options/${kind}`)).json);
			expect(suggestions.length).toBeGreaterThan(0);
			for (const s of suggestions) {
				expect(s.lines.length).toBeGreaterThan(0);
				expect(s.lines.length).toBeLessThanOrEqual(4);
				for (const line of s.lines) {
					expect(line.text.length).toBeGreaterThan(0);
					expect(line.text.length).toBeLessThanOrEqual(80);
					expect(line.view).toMatch(/^[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9._:-]{1,64}\/[a-z][a-z0-9-]{0,31}$/);
					expect((await get(`/api/rally/views/${line.view}`)).status).toBe(200);
				}
			}
		}
	});

	it('answers an unknown catalogue with 404 in the wrapper', async () => {
		const { get } = await setup();
		const res = await get('/api/rally/options/decks?q=ab');
		expect(res.status).toBe(404);
		expect(res.json).toMatchObject({ success: false });
	});

	it("a set-cube preset's line view carries the style; realistic's line view stays the bare code", async () => {
		const { get, presets } = await setup();
		await presets.create('Bloomburrow set-cube', SET_CUBE_ALA, 'fk:alice');
		const { suggestions } = data(OptionsBody, (await get('/api/rally/options/draft-preset?q=bloomburrow')).json);
		expect(suggestions[0]!.lines).toEqual([{ text: '3x Shards of Alara packs', view: 'set/ALA:set-cube/cards' }]);
	});

	it('a preset mixing both styles of one set is two lines, one per style, though the cards page still joins them', async () => {
		const { get, presets } = await setup();
		const saved = await presets.create('Alara both styles', ALA_BOTH_STYLES, 'fk:alice');
		const { suggestions } = data(OptionsBody, (await get('/api/rally/options/draft-preset?q=both styles')).json);
		expect(suggestions[0]!.lines).toEqual([
			{ text: '2x Shards of Alara packs', view: 'set/ALA/cards' },
			{ text: '1x Shards of Alara', view: 'set/ALA:set-cube/cards' },
		]);
		// The cards page is unaffected by this fix: a set's two styles still share one pool, one group.
		const view = data(CardsBody, (await get(`/api/rally/views/draft-preset/${saved.id}/cards`)).json);
		expect(view.groups).toHaveLength(1);
	});
});

describe('GET /api/rally/views/:kind/:id/cards', () => {
	it("a cube's three rounds are one list: every card in it", async () => {
		const { get } = await setup();
		const view = data(CardsBody, (await get(`/api/rally/views/cube/${PAUPER}/cards`)).json);
		expect(view.groups).toHaveLength(1);
		expect(view.groups[0]!.label).toBeNull();
		expect(view.groups[0]!.cards.length).toBeGreaterThan(300);
	});

	it("a mixed preset shows each pool once, under the rounds that draft it, less the plan's without", async () => {
		const { get, presets } = await setup();
		const saved = await presets.create('Alara block', { ...MIXED, without: ['ARB 1'] }, 'fk:alice');
		const view = data(CardsBody, (await get(`/api/rally/views/draft-preset/${saved.id}/cards`)).json);
		expect(view.name).toBe('Alara block');
		expect(view.groups.map((g) => g.label)).toEqual(['Rounds 1 and 2 · Shards of Alara', 'Round 3 · Alara Reborn']);
		expect(view.groups[1]!.cards.map((c) => c.name)).not.toContain('ARB 1');
		expect(view.groups[1]!.cards.map((c) => c.name)).toContain('ARB 2');
		// Each set's own list on Scryfall, named, since there are two; a set-cube round links the same list as a realistic one.
		expect(view.links).toEqual([
			{ label: 'Shards of Alara on Scryfall', url: 'https://scryfall.com/sets/ala' },
			{ label: 'Alara Reborn on Scryfall', url: 'https://scryfall.com/sets/arb' },
		]);
	});

	it("a set cube's cards page links the set's list on Scryfall", async () => {
		const { get } = await setup();
		expect(data(CardsBody, (await get('/api/rally/views/set/ALA:set-cube/cards')).json).links).toEqual([{ label: 'Scryfall', url: 'https://scryfall.com/sets/ala' }]);
	});

	it('says plainly that a deleted preset is gone', async () => {
		const { get, presets } = await setup();
		const saved = await presets.create('Gone soon', MIXED, 'fk:alice');
		await presets.remove(saved.id, 'fk:alice');
		const res = await get(`/api/rally/views/draft-preset/${saved.id}/cards`);
		expect(res.status).toBe(404);
		expect(res.json).toEqual({ success: false, error: 'This draft preset has been deleted.' });
	});
});

describe('GET /api/rally/views/:kind/:id/pack', () => {
	it("deals a cube's pack fresh on every load, fifteen of the cube's own cards, never cached", async () => {
		const { get } = await setup();
		const first = await get(`/api/rally/views/cube/${VINTAGE}/pack`);
		expect(first.headers.get('cache-control')).toBe('no-store');
		const a = data(PackBody, first.json);
		const b = data(PackBody, (await get(`/api/rally/views/cube/${VINTAGE}/pack`)).json);
		expect(a.packs).toHaveLength(1);
		expect(a.packs[0]!.cards).toHaveLength(15);
		const pool = new Set(data(CardsBody, (await get(`/api/rally/views/cube/${VINTAGE}/cards`)).json).groups[0]!.cards.map((c) => c.name));
		for (const card of a.packs[0]!.cards) expect(pool.has(card.name)).toBe(true);
		expect(a.packs[0]!.cards.map((c) => c.name)).not.toEqual(b.packs[0]!.cards.map((c) => c.name));
	});

	it("deals the cube's own format for a pod of eight: Bolt Cube's whole pack of 11, not the short first one", async () => {
		const { get } = await setup({ rulesets: { [VINTAGE]: BOLT } });
		for (let i = 0; i < 5; i++) {
			const view = data(PackBody, (await get(`/api/rally/views/cube/${VINTAGE}/pack`)).json);
			expect(view.packs).toHaveLength(1);
			expect(view.packs[0]!.cards).toHaveLength(11);
		}
	});

	it("a preset of the cube three times deals the cube's format too, as its room would", async () => {
		const { get, presets } = await setup({ rulesets: { [VINTAGE]: BOLT } });
		const cube = { kind: 'cube' as const, cubeId: VINTAGE };
		const saved = await presets.create('Bolt', { rounds: [cube, cube, cube] }, 'fk:alice');
		const view = data(PackBody, (await get(`/api/rally/views/draft-preset/${saved.id}/pack`)).json);
		expect(view.packs[0]!.cards).toHaveLength(11);
	});

	it("a cube's format no pod of eight fits deals the ordinary fifteen", async () => {
		const { get } = await setup({ rulesets: { [VINTAGE]: { ...BOLT, draft: { formats: [BOLT.draft.formats[1]!], choice: null } } } });
		const view = data(PackBody, (await get(`/api/rally/views/cube/${VINTAGE}/pack`)).json);
		expect(view.packs[0]!.cards).toHaveLength(15);
	});

	it("opens a set's pack with Forge's own booster, foil and all", async () => {
		const { get, boosters } = await setup();
		const view = data(PackBody, (await get('/api/rally/views/set/ALA/pack')).json);
		expect(view.name).toBe('Shards of Alara');
		expect(view.packs).toHaveLength(1);
		expect(view.packs[0]!.cards).toHaveLength(15);
		expect(view.packs[0]!.cards.some((c) => c.foil === true)).toBe(true);
		expect(boosters).toHaveBeenLastCalledWith('ALA', 1, expect.stringMatching(/^rally:/));
	});

	it('a mixed preset opens one pack per pool, labelled by round', async () => {
		const { get, presets } = await setup();
		const saved = await presets.create('Alara block', MIXED, 'fk:alice');
		const view = data(PackBody, (await get(`/api/rally/views/draft-preset/${saved.id}/pack`)).json);
		expect(view.packs.map((p) => p.label)).toEqual(['Rounds 1 and 2 · Shards of Alara · Realistic', 'Round 3 · Alara Reborn · Set-cube']);
		expect(view.packs[1]!.cards.every((c) => c.name.startsWith('ARB '))).toBe(true);
	});

	it("says a set's pack needs Forge on a server without one", async () => {
		const { get } = await setup({ jar: false });
		const res = await get('/api/rally/views/set/ALA/pack');
		expect(res.status).toBe(503);
		expect(res.json).toMatchObject({ success: false, error: expect.stringMatching(/Forge/) });
	});

	it('limits sample packs per caller', async () => {
		const { get } = await setup({ packRateLimit: { capacity: 1, refillAmount: 1, refillIntervalMs: 60_000 } });
		expect((await get(`/api/rally/views/cube/${PAUPER}/pack`)).status).toBe(200);
		expect((await get(`/api/rally/views/cube/${PAUPER}/pack`)).status).toBe(429);
		expect((await get(`/api/rally/views/cube/${PAUPER}/pack`, 'bob')).status).toBe(200);
	});

	it("deals a set-cube plan for a set's set-cube view id; the bare id still deals Forge's realistic booster", async () => {
		const { get, boosters } = await setup();
		const setCube = data(PackBody, (await get('/api/rally/views/set/ALA:set-cube/pack')).json);
		expect(setCube.name).toBe('Shards of Alara');
		expect(setCube.packs).toHaveLength(1);
		expect(setCube.packs[0]!.cards).toHaveLength(15);
		// The sets store's own playability check also calls `boosters` (seeded `verdict:…`, warmed on the
		// first `list()`); only a `rally:…` seed is this route dealing a realistic pack.
		expect(boosters.mock.calls.some(([, , seed]) => (seed as string).startsWith('rally:'))).toBe(false);

		const realistic = data(PackBody, (await get('/api/rally/views/set/ALA/pack')).json);
		expect(realistic.packs[0]!.cards.some((c) => c.foil === true)).toBe(true);
		expect(boosters).toHaveBeenLastCalledWith('ALA', 1, expect.stringMatching(/^rally:/));
	});

	it('refuses an unknown style suffix the same way as an unknown set', async () => {
		const { get } = await setup();
		const res = await get('/api/rally/views/set/ALA:doubles/pack');
		expect(res.status).toBe(404);
		expect(res.json).toEqual({ success: false, error: 'Cardtable cannot draft this set.' });
	});
});

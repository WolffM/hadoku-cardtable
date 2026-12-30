/**
 * A cube's analysis from Cube Cobra's five answers, against what they really answered for `LSVCube`
 * on 2026-12-30 (`fixtures/cubecobra-analysis-*`, each trimmed to the same ten cards; the cube's
 * cards keep every field and image URL Cube Cobra sends, so the strip itself is under test). Plus
 * `/api/cubecobra/analysis/:id` over real HTTP.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { analysisType, CubeAnalysisSchema } from '@hadoku/shared';
import { closeListened, listenApp } from '@hadoku/game-server/listen.testing';

import { attachCubeAnalysis } from '../http/cube-analysis.ts';
import { ANALYSIS_TTL_MS, createAnalysisCache, fetchCubeAnalysis, readDraftRecords, type CubeCobraHttp } from './cubecobra-analysis.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const fixture = (name: string): Promise<string> => readFile(join(FIXTURES, `cubecobra-analysis-${name}`), 'utf8');

const ORIGIN = 'https://cc.test';

/** Cube Cobra as the fixtures answer it, each ask recorded; `fail` names the routes that answer 500 instead, `404` a cube it has not. */
async function cubeCobra(opts: { fail?: readonly string[]; missingCube?: boolean } = {}) {
	const answers: Record<string, string> = {
		[`GET /cube/api/cubeJSON/LSVCube`]: await fixture('cube.json'),
		[`GET /cube/analysis/LSVCube`]: await fixture('page.html'),
		[`POST /cube/api/cuts`]: await fixture('cuts.json'),
		[`POST /cube/api/archetypes`]: await fixture('archetypes.json'),
		[`POST /cube/api/getcombos`]: await fixture('combos.json'),
	};
	const asked: { route: string; body: unknown }[] = [];
	const http: CubeCobraHttp = async (url, post) => {
		const route = `${post === undefined ? 'GET' : 'POST'} ${url.slice(ORIGIN.length)}`;
		asked.push({ route, body: post });
		if (opts.fail?.some((f) => route.includes(f))) throw new Error(`Cube Cobra answered 500 for ${url}`);
		if (opts.missingCube === true && route.includes('cubeJSON')) throw new Error(`Cube Cobra answered 404 for ${url}`);
		const answer = answers[route];
		if (answer === undefined) throw new Error(`Cube Cobra answered 404 for ${url}`);
		return answer;
	};
	return { http, asked };
}

describe('fetchCubeAnalysis', () => {
	it("keeps each card's numbers from all five answers, joined by oracle id", async () => {
		const { http } = await cubeCobra();
		const analysis = await fetchCubeAnalysis('LSVCube', { http, origin: ORIGIN, now: () => 1 });
		expect(analysis.name).toBe('LSVCube');
		expect(analysis.missing).toEqual([]);
		expect(analysis.cards).toHaveLength(10);
		const karakas = analysis.cards.find((c) => c.name === 'Karakas')!;
		expect(karakas).toMatchObject({ bucket: 'L', type: 'Land', cmc: 0, cutRank: 5 });
		expect(karakas.draft).toMatchObject({ picks: expect.any(Number), passes: expect.any(Number), mainboards: expect.any(Number) });
		expect(karakas.elo).toBeGreaterThan(0);
		expect(karakas.cubeCount).toBeGreaterThan(0);
		// The first of the recommender's cuts is 0, in the order it answered.
		expect(analysis.cards.find((c) => c.cutRank === 0)?.name).toBe('Cecil, Dark Knight');
		expect(analysis.combos).toEqual([expect.objectContaining({ cards: ['Karakas', 'Emrakul, the Aeons Torn'], results: expect.arrayContaining(['Infinite turns']) })]);
		expect(analysis.archetypes).toHaveLength(3);
		expect(analysis.archetypes[0]!.cards.length).toBeGreaterThan(0);
	});

	it("files a card where its cube's owner filed it, over Scryfall's colour", async () => {
		const { http } = await cubeCobra();
		const analysis = await fetchCubeAnalysis('LSVCube', { http, origin: ORIGIN });
		// Cecil is Scryfall's Multicolored; LSV files it under Black.
		expect(analysis.cards.find((c) => c.name === 'Cecil, Dark Knight')?.bucket).toBe('B');
		expect(analysis.cards.find((c) => c.name === 'Life // Death')).toMatchObject({ bucket: 'M', type: 'Sorcery' });
		expect(analysis.cards.find((c) => c.name === 'Emrakul, the Aeons Torn')).toMatchObject({ bucket: 'C', type: 'Creature', cmc: 15 });
	});

	it('carries no image anywhere in what it keeps', async () => {
		const { http } = await cubeCobra();
		const raw = await fixture('cube.json');
		// The fixture does carry them, the way Cube Cobra sends them: otherwise this proves nothing.
		expect(raw).toMatch(/assets\.cubecobra\.com|cards\.scryfall\.io/);
		const text = JSON.stringify(await fetchCubeAnalysis('LSVCube', { http, origin: ORIGIN }));
		expect(text).not.toMatch(/https?:|image|art_crop/i);
	});

	it('asks for the archetypes and combos of the cube’s own oracle ids, and the cuts by its id', async () => {
		const { http, asked } = await cubeCobra();
		await fetchCubeAnalysis('LSVCube', { http, origin: ORIGIN });
		const cube = JSON.parse(await fixture('cube.json')) as { cards: { mainboard: { details: { oracle_id: string } }[] } };
		const oracles = cube.cards.mainboard.map((c) => c.details.oracle_id);
		expect(asked.find((a) => a.route === 'POST /cube/api/getcombos')?.body).toEqual({ oracles });
		expect(asked.find((a) => a.route === 'POST /cube/api/archetypes')?.body).toEqual({ oracles });
		expect(asked.find((a) => a.route === 'POST /cube/api/cuts')?.body).toEqual({ cubeID: 'LSVCube' });
	});

	it('names each part Cube Cobra did not answer, and still answers the rest', async () => {
		const { http } = await cubeCobra({ fail: ['/cube/analysis/', '/cuts', '/getcombos'] });
		const failed: string[] = [];
		const analysis = await fetchCubeAnalysis('LSVCube', { http, origin: ORIGIN, onPartFailed: (part) => failed.push(part) });
		expect(analysis.missing).toEqual(['drafts', 'cuts', 'combos']);
		expect(failed).toEqual(['drafts', 'cuts', 'combos']);
		expect(analysis.cards.every((c) => c.draft === null && c.cutRank === null)).toBe(true);
		expect(analysis.archetypes).toHaveLength(3);
	});

	it('fails when the cube itself does not answer', async () => {
		const { http } = await cubeCobra({ missingCube: true });
		await expect(fetchCubeAnalysis('LSVCube', { http, origin: ORIGIN })).rejects.toThrow(/404/);
	});
});

describe('readDraftRecords', () => {
	it('reads the props script, its new Date(…) and all', async () => {
		const page = await fixture('page.html');
		expect(page).toContain('new Date(');
		const records = readDraftRecords(page);
		expect(records.size).toBe(11);
	});

	it('refuses a page with no props', () => {
		expect(() => readDraftRecords('<html><body>Cube not found</body></html>')).toThrow(/no props/);
	});
});

describe('analysisType', () => {
	it('takes the front face, a land and a creature over the other types', () => {
		expect(analysisType('Artifact Creature — Golem')).toBe('Creature');
		expect(analysisType('Artifact Land')).toBe('Land');
		expect(analysisType('Legendary Enchantment Creature — God')).toBe('Creature');
		expect(analysisType('Instant // Sorcery')).toBe('Instant');
		expect(analysisType('Kindred Instant — Elf')).toBe('Instant');
		expect(analysisType('Conspiracy')).toBe('Other');
	});
});

describe('createAnalysisCache', () => {
	it('asks Cube Cobra once while fresh, again once stale or when asked to', async () => {
		const { http, asked } = await cubeCobra();
		let now = 0;
		const cache = createAnalysisCache({ http, origin: ORIGIN, now: () => now });
		const cubeAsks = () => asked.filter((a) => a.route.includes('cubeJSON')).length;
		await Promise.all([cache.get('LSVCube'), cache.get('lsvcube')]);
		expect(cubeAsks()).toBe(1);
		now = ANALYSIS_TTL_MS - 1;
		await cache.get('LSVCube');
		expect(cubeAsks()).toBe(1);
		await cache.get('LSVCube', { fresh: true });
		expect(cubeAsks()).toBe(2);
		now += ANALYSIS_TTL_MS;
		await cache.get('LSVCube');
		expect(cubeAsks()).toBe(3);
	});

	it('keeps no failure', async () => {
		let down = true;
		const { http: up } = await cubeCobra();
		const http: CubeCobraHttp = (url, post) => (down ? Promise.reject(new Error('Cube Cobra answered 503')) : up(url, post));
		const cache = createAnalysisCache({ http, origin: ORIGIN });
		await expect(cache.get('LSVCube')).rejects.toThrow(/503/);
		down = false;
		await expect(cache.get('LSVCube')).resolves.toMatchObject({ name: 'LSVCube' });
	});
});

describe('GET /api/cubecobra/analysis/:id', () => {
	afterEach(closeListened);

	async function serve(opts: Parameters<typeof cubeCobra>[0] = {}) {
		const { http } = await cubeCobra(opts);
		const app = express();
		const api = express.Router();
		attachCubeAnalysis(api, { cache: createAnalysisCache({ http, origin: ORIGIN }), rateLimit: null, log: () => undefined });
		app.use('/api', api);
		const { base } = await listenApp(app);
		return async (id: string) => {
			const res = await fetch(`${base}/api/cubecobra/analysis/${encodeURIComponent(id)}`);
			return { status: res.status, json: (await res.json()) as unknown };
		};
	}

	it('answers the analysis for an id or any of its links', async () => {
		const get = await serve();
		for (const id of ['LSVCube', 'https://cubecobra.com/cube/list/LSVCube?view=spoiler']) {
			const { status, json } = await get(id);
			expect(status, id).toBe(200);
			expect(CubeAnalysisSchema.parse(json).cards).toHaveLength(10);
		}
	});

	it('answers 404 for a cube Cube Cobra has not, and 400 for something that is no cube', async () => {
		const get = await serve({ missingCube: true });
		expect((await get('LSVCube')).status).toBe(404);
		expect((await get('not a cube at all')).status).toBe(400);
	});
});

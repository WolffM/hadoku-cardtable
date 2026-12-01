/**
 * `pools/usage.ts` and the listings that join it (`GET /api/pools/cubes`, `GET /api/pools/sets`):
 * drafts from the draft record, over real express routes.
 */

import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, describe, expect, it } from 'vitest';

import type { CubeListing, CubeSummary, DraftCard, PoolUsage, SetSummary } from '@hadoku/shared';
import { attachCubeRoutes, type CubeStore } from './cubes.ts';
import { attachSetRoutes, type SetsStore } from './sets.ts';
import { createPoolUsage, type DraftCounts } from './usage.ts';

const drafts = (counts: Record<string, { drafts: number; lastAt: number }>): DraftCounts => ({ countBySource: () => new Map(Object.entries(counts)) });

const summary = (id: string, name: string): CubeSummary => ({
	id,
	name,
	size: 360,
	origin: 'shortlist',
	cubeCobraId: null,
	importedBy: null,
	importedAt: null,
	refreshedAt: null,
	verdict: null,
	artId: null,
});

/** The listing's own store, cut to what `GET /api/pools/cubes` reads. */
const cubeStore = (cubes: CubeSummary[]): CubeStore =>
	({ list: () => cubes, importerUser: () => null, claim: () => undefined, cards: () => [] as DraftCard[] }) as unknown as CubeStore;

const setSummary = (code: string): SetSummary => ({ code, name: code, date: '2020-01-01', type: 'expansion', cards: 250, verdict: null });
const setsStore = (sets: SetSummary[]): SetsStore => ({ list: async () => sets }) as unknown as SetsStore;

const servers: HttpServer[] = [];
afterAll(async () => {
	for (const server of servers.splice(0)) await new Promise<void>((done) => server.close(() => done()));
});

async function serve(attach: (api: express.Router) => void): Promise<string> {
	const app = express();
	const api = express.Router();
	attach(api);
	app.use('/api', api);
	const server = createServer(app);
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	servers.push(server);
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function listCubes(base: string): Promise<{ status: number; body: CubeListing[] }> {
	const res = await fetch(`${base}/api/pools/cubes`, { headers: { 'x-user-id': 'dev-alice', 'x-user-key': 'fk:alice' } });
	return { status: res.status, body: (await res.json()) as CubeListing[] };
}

const usageOf = (list: readonly { id?: string; code?: string; usage?: PoolUsage }[], key: string): PoolUsage | undefined => list.find((c) => (c.id ?? c.code) === key)?.usage;

describe('GET /api/pools/cubes joins usage', () => {
	it('answers every cube with its drafts from the draft record, and nothing else', async () => {
		const usage = createPoolUsage(drafts({ 'cube:cube-x': { drafts: 3, lastAt: 9_000 } }));
		const base = await serve((api) =>
			attachCubeRoutes(api, { store: cubeStore([summary('cube-x', 'Cube X'), summary('cube-y', 'Cube Y')]), people: { resolve: async () => new Map() }, check: async () => ({ ok: true, cards: 0 }), usage, log: () => undefined }),
		);
		const { status, body } = await listCubes(base);
		expect(status).toBe(200);
		expect(usageOf(body, 'cube-x')).toEqual({ drafts: 3 });
		// Every cube carries usage, drafted or not: the bar sorts on it.
		expect(usageOf(body, 'cube-y')).toEqual({ drafts: 0 });
	});

	it('reads drafts afresh on every listing, so a draft that just ended counts', () => {
		const counts = { 'cube:cube-x': { drafts: 1, lastAt: 10 } };
		const usage = createPoolUsage(drafts(counts));
		expect(usage.usage().get('cube:cube-x')).toEqual({ drafts: 1 });
		counts['cube:cube-x'] = { drafts: 2, lastAt: 20 };
		expect(usage.usage().get('cube:cube-x')).toEqual({ drafts: 2 });
	});
});

describe('GET /api/pools/sets joins usage', () => {
	it('answers each set with its drafts', async () => {
		const usage = createPoolUsage(drafts({ 'set:ISD': { drafts: 2, lastAt: 40 } }));
		const base = await serve((api) => attachSetRoutes(api, { store: setsStore([setSummary('ISD'), setSummary('ALA')]), usage, log: () => undefined }));
		const body = (await (await fetch(`${base}/api/pools/sets`)).json()) as SetSummary[];
		expect(usageOf(body, 'ISD')).toEqual({ drafts: 2 });
		expect(usageOf(body, 'ALA')).toEqual({ drafts: 0 });
	});
});

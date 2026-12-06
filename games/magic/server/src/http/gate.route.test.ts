/**
 * `POST /api/tables/check` with a ruleset's deck part, against a REAL express app mounted the way
 * `index.ts` mounts it (`edgeProvenance`, `requireMinTier`, `/api` with `express.json()`, then
 * `attachTables`). The ruleset is Canadian Highlander's, read from Forge's own format file
 * (`@hadoku/carddata/formats`' `CANADIAN_HIGHLANDER`), on Free pick, which alone has no rules: a
 * 100-card singleton deck is refused at 11 points and accepted at 10.
 *
 * The decks are synthetic: cards from Forge's points list and Islands.
 */

import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CANADIAN_HIGHLANDER } from '@hadoku/carddata/formats';
import * as edge from '@hadoku/game-server/edge-auth';
import { edgeHeaders } from '@hadoku/game-server/edge-headers.testing';

import { openLobby } from '../room/lobby.ts';
import { loadTablesLibrary } from './library.ts';
import * as routes from './routes.ts';
import { REPO_ROOT } from '../root.ts';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
});

const library = loadTablesLibrary(REPO_ROOT, undefined, { pools: 'later' });

// The room registry is required: tables with no rooms to read do not compile.
// @ts-expect-error rooms is required
const _noRooms: Parameters<typeof routes.attachTables>[1] = { library, draftRooms: null, log: () => {} };

let base = '';
let server: HttpServer | null = null;
let dir = '';

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cardtable-gate-route-'));
	const app = express();
	app.use(edge.edgeProvenance);
	app.use(edge.requireMinTier);
	const api = express.Router();
	api.use(express.json({ limit: '1mb' }));
	routes.attachTables(api, { library, draftRooms: null, rooms: await openLobby({ dir }), log: () => {} });
	app.use('/api', api);
	server = createServer(app);
	await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
	await new Promise<void>((done) => (server === null ? done() : server.close(() => done())));
	await rm(dir, { recursive: true, force: true });
});

async function check(body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
	const res = await fetch(`${base}/api/tables/check`, {
		method: 'POST',
		headers: { ...edgeHeaders('alice'), 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** A 100-card singleton deck: `spells` once each, the rest Islands. */
function highlander(spells: readonly string[]): string {
	return ['[metadata]', 'Name=Highlander', '[main]', ...spells.map((n) => `1 ${n}`), `${100 - spells.length} Island`, ''].join('\n');
}

const TEN = ['Black Lotus', 'Sol Ring'];
const ELEVEN = [...TEN, 'Psychic Frog'];
const chl = (dck: string) => ({ deck: { dck }, rules: { kind: 'free', deck: CANADIAN_HIGHLANDER.deck } });

describe('POST /api/tables/check, Free play’s pool with the Canadian Highlander preset', () => {
	it('the preset prices the cards as Forge does', () => {
		expect(ELEVEN.map((n) => CANADIAN_HIGHLANDER.deck.points[n])).toEqual([7, 3, 1]);
	});

	it('refuses an 11-point 100-card singleton deck as over-points', async () => {
		const res = await check(chl(highlander(ELEVEN)));
		expect(res.status).toBe(200);
		expect(res.json).toMatchObject({
			rulesName: 'Free play',
			legal: false,
			issues: [{ kind: 'over-points', message: '11 points, the limit is 10', cardName: null, count: 11, limit: 10 }],
		});
	});

	it('accepts the same deck at 10 points', async () => {
		const res = await check(chl(highlander(TEN)));
		expect(res.status).toBe(200);
		expect(res.json).toMatchObject({ rulesName: 'Free play', legal: true, issues: [] });
	});

	it('refuses a second copy and a short deck by the preset, and a banned card by Vintage\'s list', async () => {
		const res = await check(chl(highlander([...TEN, 'Sol Ring', 'Shahrazad']).replace(/^\d+ Island$/m, '50 Island')));
		expect((res.json.issues as { kind: string; cardName: string | null }[]).map((i) => [i.kind, i.cardName])).toEqual([
			['under-minimum-size', null],
			['over-the-copy-limit', 'Sol Ring'],
			['banned', 'Shahrazad'],
			['over-points', null],
		]);
	});

	it('without a ruleset, Free pick still plays that deck', async () => {
		const res = await check({ deck: { dck: highlander(ELEVEN) }, rules: { kind: 'free' } });
		expect(res.json).toMatchObject({ legal: true, issues: [] });
	});

	it('refuses a deck part the ruleset schema refuses, naming the field', async () => {
		const res = await check({ deck: { dck: highlander(TEN) }, rules: { kind: 'free', deck: { maxPoints: -1 } } });
		expect(res.status).toBe(400);
		expect(String(res.json.error)).toMatch(/^body\.rules\.deck: /);
		const extra = await check({ deck: { dck: highlander(TEN) }, rules: { kind: 'free', format: 'x' } });
		expect(extra).toEqual({ status: 400, json: { error: 'body.rules: unknown field format' } });
	});
});

/**
 * Acceptance 2 (`docs/planning/wave73-2026-10-21.md`): a Cube Cobra import,
 * proven without the internet — the committed, trimmed fixture
 * (`fixtures/lsvcube-sample.json`, name + `scryfall_id` only, verified live
 * against `LSVCube` 2026-10-21) stands in for the network response via an
 * injected `fetchJson`. Checks:
 *
 *   - the stored file has no image field;
 *   - refresh overwrites it;
 *   - delete by a non-importer is refused 403.
 *
 * Plus `createCubeStore` directly, for the refusals and the ordering HTTP
 * alone would make slow and indirect to assert.
 */

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import type { CubeListing, CubeSummary, DraftCard, PoolVerdict } from '@hadoku/shared';
import { draftCard } from '@hadoku/shared/draft-card.testing';
import type { RateLimitConfig } from '@wolffm/rooms-server';
import { HttpRefusal } from '@hadoku/game-server/http/request';
import { attachCubeRoutes, createCubeStore, type CubeStore } from './cubes.ts';
import type { CardCatalog } from './catalog.ts';
import { httpCall } from '@hadoku/game-server/http-call.testing';
import { closeListened, listenApp } from '@hadoku/game-server/listen.testing';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = join(HERE, 'fixtures', 'lsvcube-sample.json');

// w74 §G widened `CardCatalog` with `byPrinting`/`swap`; this file's own stand-in
// just needs to keep typechecking — none of these tests exercise either method.
const EMPTY_CATALOG: CardCatalog = { byName: () => null, byPrinting: () => null, byNameInSet: () => null, isAlchemy: () => false, swap: () => false };

const shortlistCard = (name: string): DraftCard => draftCard({ cardId: `sl-${name}`, name, typeLine: 'Land', setCode: 'LEA' });

const OK_CHECK = async (cards: readonly DraftCard[]): Promise<PoolVerdict> => ({ ok: true, cards: cards.length });

const dirs: string[] = [];

afterEach(async () => {
	vi.restoreAllMocks();
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function makeDirs(): Promise<{ shortlistDir: string; importDir: string }> {
	const shortlistDir = await mkdtemp(join(tmpdir(), 'cubes-shortlist-'));
	const importDir = await mkdtemp(join(tmpdir(), 'cubes-import-'));
	dirs.push(shortlistDir, importDir);
	await mkdir(shortlistDir, { recursive: true });
	await writeFile(
		join(shortlistDir, 'demo-cube.json'),
		JSON.stringify({ cube: 'Demo Cube', size: 2, cards: [shortlistCard('Forest'), shortlistCard('Island')] }),
		'utf8',
	);
	return { shortlistDir, importDir };
}

async function readFixture(): Promise<unknown> {
	return JSON.parse(await readFile(FIXTURE_PATH, 'utf8'));
}

describe('createCubeStore', () => {
	it('lists the shortlist (file order) when there are no imports', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		expect(store.list()).toEqual([expect.objectContaining({ id: 'demo-cube', origin: 'shortlist', size: 2 })]);
	});

	it('cards() answers null for an id it does not know', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		expect(store.cards('not-a-cube')).toBeNull();
	});

	it('a shortlist cube with no cube-art.json entry (or no art file at all) lists artId: null, never a crash', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, cubeArtPath: join(shortlistDir, 'does-not-exist.json') });
		expect(store.list()).toEqual([expect.objectContaining({ id: 'demo-cube', artId: null })]);
	});

	it('resolves a shortlist cube’s artId from cube-art.json’s name, to that card’s OWN scryfallId among its cards', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const artPath = join(shortlistDir, 'cube-art.json');
		await writeFile(artPath, JSON.stringify({ 'demo-cube': 'Island' }), 'utf8');
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, cubeArtPath: artPath });
		const summary = store.list().find((s) => s.id === 'demo-cube');
		// `shortlistCard` gives every card no scryfallId at all (it is not DraftCard's concern here) — null is correct, not a guess.
		expect(summary?.artId).toBeNull();
	});

	it('resolves to the real scryfallId once the named card actually carries one', async () => {
		const shortlistDir = await mkdtemp(join(tmpdir(), 'cubes-shortlist-'));
		const importDir = await mkdtemp(join(tmpdir(), 'cubes-import-'));
		dirs.push(shortlistDir, importDir);
		const withArt: DraftCard = { ...shortlistCard('Black Lotus'), scryfallId: '4a2e428c-dd25-484c-bbc8-2d6ce10ef42c' };
		await writeFile(join(shortlistDir, 'power-cube.json'), JSON.stringify({ cube: 'Power Cube', size: 1, cards: [withArt] }), 'utf8');
		const artPath = join(shortlistDir, 'cube-art.json');
		await writeFile(artPath, JSON.stringify({ 'power-cube': 'Black Lotus' }), 'utf8');
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, cubeArtPath: artPath });
		expect(store.list()).toEqual([expect.objectContaining({ id: 'power-cube', artId: '4a2e428c-dd25-484c-bbc8-2d6ce10ef42c' })]);
	});

	it('an imported cube’s artId comes from Cube Cobra’s own cubeJSON, round-trips through a reload, and a refresh replaces it', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixtureWithArt = { ...(await readFixture() as Record<string, unknown>), image: { id: '4e117771-5a8b-4812-b487-32ba34b7f724' } };
		const storeA = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixtureWithArt });
		const summary = await storeA.importLink('https://cubecobra.com/cube/overview/lsv-cube-fixture', 'fk:alice');
		expect(summary.artId).toBe('4e117771-5a8b-4812-b487-32ba34b7f724');

		// Reload: the persisted file carries artId forward.
		const storeB = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		expect(storeB.list()).toEqual(expect.arrayContaining([expect.objectContaining({ id: summary.id, artId: '4e117771-5a8b-4812-b487-32ba34b7f724' })]));

		// Refresh with a DIFFERENT image.id replaces it, same as name/size already do.
		const refreshed = { ...(await readFixture() as Record<string, unknown>), image: { id: '0b1a46ab-95cb-4c24-924f-fc2afd4fcac7' } };
		const storeC = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => refreshed });
		const afterRefresh = await storeC.refresh(summary.id, 'fk:bob');
		expect(afterRefresh.artId).toBe('0b1a46ab-95cb-4c24-924f-fc2afd4fcac7');
	});

	it('imports the committed fixture: name + scryfallId only reach cards(), and the stored file has no image field', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = await readFixture();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixture });

		const summary = await store.importLink('https://cubecobra.com/cube/overview/lsv-cube-fixture', 'fk:alice');
		expect(summary.origin).toBe('cubecobra');
		expect(summary.id).toBe('cc-lsv-cube-fixture');
		expect(summary.size).toBe(36);
		expect(summary.importedBy).toBe('fk:alice');

		const cards = store.cards(summary.id);
		expect(cards).toHaveLength(36);
		expect(cards?.[0]?.name).toBe('Giver of Runes');

		const onDisk = JSON.parse(await readFile(join(importDir, `${summary.id}.json`), 'utf8')) as { cards: unknown[] };
		expect(onDisk.cards).toHaveLength(36);
		for (const card of onDisk.cards) {
			expect(Object.keys(card as Record<string, unknown>).sort()).toEqual(['name', 'scryfallId']);
		}
		const serialised = JSON.stringify(onDisk);
		expect(serialised).not.toMatch(/image|art_crop|thumbnail|picture/i);
	});

	it('refresh overwrites the stored snapshot', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixtureA = (await readFixture()) as { name: string; cards: { mainboard: unknown[] } };
		let current: unknown = fixtureA;
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => current });

		const imported = await store.importLink('lsv-cube-fixture', 'fk:alice');
		expect(imported.size).toBe(36);

		const fixtureB = { name: 'LSV Cube (refreshed)', cards: { mainboard: fixtureA.cards.mainboard.slice(0, 5) } };
		current = fixtureB;
		const refreshed = await store.refresh(imported.id, 'fk:bob');
		expect(refreshed.id).toBe(imported.id);
		expect(refreshed.name).toBe('LSV Cube (refreshed)');
		expect(refreshed.size).toBe(5);
		expect(refreshed.refreshedAt).not.toBeNull();

		const onDisk = JSON.parse(await readFile(join(importDir, `${imported.id}.json`), 'utf8')) as { cards: unknown[]; name: string };
		expect(onDisk.cards).toHaveLength(5);
		expect(onDisk.name).toBe('LSV Cube (refreshed)');
		expect(store.cards(imported.id)).toHaveLength(5);
	});

	it('remove refuses a non-importer with a typed 403, and never silently no-ops', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = await readFixture();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixture });
		const imported = await store.importLink('lsv-cube-fixture', 'fk:alice');

		expect(() => store.remove(imported.id, 'fk:bob')).toThrow(HttpRefusal);
		let caught: unknown = null;
		try {
			store.remove(imported.id, 'fk:bob');
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(HttpRefusal);
		expect((caught as HttpRefusal).status).toBe(403);
		// Still there — the refusal did not silently no-op.
		expect(store.cards(imported.id)).not.toBeNull();

		store.remove(imported.id, 'fk:alice');
		expect(store.cards(imported.id)).toBeNull();
	});

	it('remove refuses a shortlist cube with 400, and an unknown id with 404', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		expect(() => store.remove('demo-cube', 'fk:anyone')).toThrow(HttpRefusal);
		let shortlistCaught: unknown = null;
		try {
			store.remove('demo-cube', 'fk:anyone');
		} catch (err) {
			shortlistCaught = err;
		}
		expect((shortlistCaught as HttpRefusal).status).toBe(400);

		let unknownCaught: unknown = null;
		try {
			store.remove('does-not-exist', 'fk:anyone');
		} catch (err) {
			unknownCaught = err;
		}
		expect((unknownCaught as HttpRefusal).status).toBe(404);
	});

	it('list() puts imports before the shortlist, newest import first', async () => {
		// Two import files written directly with controlled `importedAt` stamps —
		// no real-time wait: a wall-clock sleep between two `importLink` calls
		// would assert an ordering this test cannot actually control.
		const { shortlistDir, importDir } = await makeDirs();
		const older = { id: 'cc-older', name: 'Older', cubeCobraId: 'older', importedBy: 'fk:alice', importedAt: '2026-01-01T00:00:00.000Z', refreshedAt: null, verdict: null, cards: [{ name: 'Forest', scryfallId: null }] };
		const newer = { id: 'cc-newer', name: 'Newer', cubeCobraId: 'newer', importedBy: 'fk:bob', importedAt: '2026-06-01T00:00:00.000Z', refreshedAt: null, verdict: null, cards: [{ name: 'Island', scryfallId: null }] };
		await writeFile(join(importDir, `${older.id}.json`), JSON.stringify(older), 'utf8');
		await writeFile(join(importDir, `${newer.id}.json`), JSON.stringify(newer), 'utf8');

		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const ids = store.list().map((c) => c.id);
		expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));
		expect(ids.indexOf(older.id)).toBeLessThan(ids.indexOf('demo-cube'));
	});

	it('a card the catalog cannot resolve is still counted, with an empty typeLine', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = await readFixture();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixture });
		const summary = await store.importLink('lsv-cube-fixture', 'fk:alice');
		const cards = store.cards(summary.id);
		expect(cards).toHaveLength(36);
		for (const card of cards ?? []) expect(card.typeLine).toBe('');
	});

	it('leaves an Alchemy card out of an imported cube (the operator, 2026-11-01: no Alchemy in Cardtable)', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = await readFixture();
		const plain = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixture });
		const banned = plain.cards((await plain.importLink('lsv-cube-fixture', 'fk:alice')).id)![0]!.name;
		const store = createCubeStore({ shortlistDir, importDir: `${importDir}-alchemy`, catalog: { ...EMPTY_CATALOG, isAlchemy: (name) => name === banned }, fetchJson: async () => fixture });
		dirs.push(`${importDir}-alchemy`);
		const summary = await store.importLink('lsv-cube-fixture', 'fk:alice');
		const names = store.cards(summary.id)?.map((c) => c.name) ?? [];
		expect(names).toHaveLength(35);
		expect(names).not.toContain(banned);
	});

	it('persists an imported cube across a restart (reloads importDir at construction)', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = await readFixture();
		const storeA = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixture });
		const imported = await storeA.importLink('lsv-cube-fixture', 'fk:alice');

		const storeB = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const summaries = storeB.list();
		expect(summaries.some((s) => s.id === imported.id && s.size === 36)).toBe(true);
	});
});

describe('attachCubeRoutes', () => {

	afterAll(closeListened);

	async function openApp(store: CubeStore, importRateLimit?: RateLimitConfig): Promise<string> {
		const app = express();
		const api = express.Router();
		attachCubeRoutes(api, { store, check: OK_CHECK, people: PEOPLE, log: () => undefined, ...(importRateLimit ? { importRateLimit } : {}) });
		app.use('/api', api);
		return (await listenApp(app)).base;
	}

	/** The accounts `call` signs requests as (`dev-<who>`), by the names they go by now. Carol's account is gone. */
	const NAMES: Record<string, string> = { 'dev-alice': 'Alice', 'dev-bob': 'Bob' };
	const PEOPLE = {
		resolve: async (ids: readonly string[]) => new Map(ids.flatMap((id) => (NAMES[id] === undefined ? [] : [[id, { name: NAMES[id]!, sprite: null, look: {} }] as const]))),
	};

	const call = (base: string, method: string, path: string, as: string, body?: unknown) =>
		httpCall<unknown>(base, method, path, { as: null, body, headers: { 'x-user-id': `dev-${as}`, 'x-user-key': `fk:${as}` } });

	it('imports over HTTP, attaching a verdict, and GET lists it first', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = await readFixture();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixture });
		const base = await openApp(store);

		const imported = await call(base, 'POST', '/api/pools/cubes/import', 'alice', { link: 'lsv-cube-fixture' });
		expect(imported.status).toBe(201);
		const summary = imported.body as CubeSummary;
		expect(summary.size).toBe(36);
		expect(summary.verdict).toEqual({ ok: true, cards: 36 });

		const list = await call(base, 'GET', '/api/pools/cubes', 'alice');
		expect(list.status).toBe(200);
		const ids = (list.body as CubeSummary[]).map((c) => c.id);
		expect(ids[0]).toBe(summary.id);
		expect(ids).toContain('demo-cube');
	});

	it('refuses a bad link with 400', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const base = await openApp(store);
		const res = await call(base, 'POST', '/api/pools/cubes/import', 'alice', { link: 'https://example.com/not/cubecobra at all' });
		expect(res.status).toBe(400);
	});

	it('refuses a failed fetch with 400, and the cube is not saved', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({
			shortlistDir,
			importDir,
			catalog: EMPTY_CATALOG,
			fetchJson: async () => {
				throw new Error('ECONNREFUSED');
			},
		});
		const base = await openApp(store);
		const res = await call(base, 'POST', '/api/pools/cubes/import', 'alice', { link: 'lsv-cube-fixture' });
		expect(res.status).toBe(400);
		const list = await call(base, 'GET', '/api/pools/cubes', 'alice');
		expect((list.body as CubeSummary[]).some((c) => c.origin === 'cubecobra')).toBe(false);
	});

	it('imports a pasted list under its name, checked, and it is still there after a restart', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const texts: Record<string, DraftCard> = {
			Forest: { ...shortlistCard('Forest'), scryfallId: '0c3dc1d6-3a09-4b9a-a8b5-5b1d1a3a7f10' },
			'Life // Death': shortlistCard('Life // Death'),
		};
		const known: CardCatalog = { ...EMPTY_CATALOG, byName: (name) => texts[name] ?? null };
		const store = createCubeStore({ shortlistDir, importDir, catalog: known });
		const base = await openApp(store);

		const imported = await call(base, 'POST', '/api/pools/cubes/import', 'alice', { name: 'Kitchen table', list: '2 Forest\n1x Zzyzzyva (ZZZ) 1\n# a comment\n1 Life/Death' });
		expect(imported.status).toBe(201);
		const summary = imported.body as CubeSummary;
		expect(summary).toMatchObject({ name: 'Kitchen table', size: 4, origin: 'list', cubeCobraId: null, importedBy: expect.stringMatching(/^fk:/), verdict: { ok: true, cards: 4 } });
		expect(summary.id).toMatch(/^list-[0-9a-f]{8}$/);
		expect(summary.artId, 'the first card the catalog knows').toBe('0c3dc1d6-3a09-4b9a-a8b5-5b1d1a3a7f10');

		const cards = (await call(base, 'GET', `/api/pools/cubes/${summary.id}/cards`, 'bob')).body as DraftCard[];
		expect(cards.map((c) => c.name), "MTGO's one-slash split card is the catalog's own").toEqual(['Forest', 'Forest', 'Zzyzzyva', 'Life // Death']);
		expect(cards[2]!.typeLine, 'a name the catalog does not know is kept, with no text').toBe('');

		// The verdict is in the file before the answer is sent.
		expect(JSON.parse(await readFile(join(importDir, `${summary.id}.json`), 'utf8')).verdict).toEqual({ ok: true, cards: 4 });
		const reopened = createCubeStore({ shortlistDir, importDir, catalog: known });
		expect(reopened.list()[0]).toEqual(store.list()[0]);
		expect(reopened.cards(summary.id)?.map((c) => c.name)).toEqual(['Forest', 'Forest', 'Zzyzzyva', 'Life // Death']);

		const refresh = await call(base, 'POST', `/api/pools/cubes/${summary.id}/refresh`, 'alice');
		expect(refresh.status, 'a list has nothing to refresh from').toBe(400);
		expect((await call(base, 'DELETE', `/api/pools/cubes/${summary.id}`, 'bob')).status).toBe(403);
		expect((await call(base, 'DELETE', `/api/pools/cubes/${summary.id}`, 'alice')).status).toBe(204);
	});

	it('shows a cube with its importer’s name as it is now, and as the viewer’s own only to its importer', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const base = await openApp(store);

		const imported = (await call(base, 'POST', '/api/pools/cubes/import', 'alice', { name: 'Hers', list: 'Forest' })).body as CubeListing;
		expect(imported).toMatchObject({ importerName: 'Alice', mine: true });
		const saved = JSON.parse(await readFile(join(importDir, `${imported.id}.json`), 'utf8')) as Record<string, unknown>;
		expect(saved.importedByUser, 'the account is kept').toBe('dev-alice');
		expect(JSON.stringify(saved), 'and no name is').not.toContain('Alice');

		const bobs = (await call(base, 'GET', '/api/pools/cubes', 'bob')).body as CubeListing[];
		expect(bobs.find((c) => c.id === imported.id)).toMatchObject({ importerName: 'Alice', mine: false });
		expect(bobs.find((c) => c.id === 'demo-cube')).toMatchObject({ importerName: null, mine: false });
		expect(JSON.stringify(bobs), 'the account never reaches the wire').not.toContain('dev-alice');

		NAMES['dev-alice'] = 'Alicia';
		const renamed = (await call(base, 'GET', '/api/pools/cubes', 'alice')).body as CubeListing[];
		expect(renamed.find((c) => c.id === imported.id)).toMatchObject({ importerName: 'Alicia', mine: true });
		NAMES['dev-alice'] = 'Alice';

		const gone = (await call(base, 'POST', '/api/pools/cubes/import', 'carol', { name: 'Theirs', list: 'Island' })).body as CubeListing;
		expect(gone, 'an account the lookup does not know is nobody, not an id').toMatchObject({ importerName: null, mine: true });
	});

	it('an import from before accounts were kept is named once its importer lists the cubes', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const base = await openApp(store);
		// The id `call` gives alice, read off a cube she imports; then an old file under the same id.
		const hers = (await call(base, 'POST', '/api/pools/cubes/import', 'alice', { name: 'New', list: 'Forest' })).body as CubeListing;
		const old = { id: 'cc-old', name: 'Old', cubeCobraId: 'old', importedBy: hers.importedBy, importedAt: '2026-01-01T00:00:00.000Z', refreshedAt: null, verdict: null, cards: [{ name: 'Island', scryfallId: null }] };
		await writeFile(join(importDir, 'cc-old.json'), JSON.stringify(old), 'utf8');
		const reopenedStore = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const reopened = await openApp(reopenedStore);

		const before = (await call(reopened, 'GET', '/api/pools/cubes', 'bob')).body as CubeListing[];
		expect(before.find((c) => c.id === 'cc-old')).toMatchObject({ importerName: null, mine: false });
		const own = (await call(reopened, 'GET', '/api/pools/cubes', 'alice')).body as CubeListing[];
		expect(own.find((c) => c.id === 'cc-old')).toMatchObject({ importerName: 'Alice', mine: true });
		const after = (await call(reopened, 'GET', '/api/pools/cubes', 'bob')).body as CubeListing[];
		expect(after.find((c) => c.id === 'cc-old')).toMatchObject({ importerName: 'Alice', mine: false });
		await reopenedStore.settled();
		expect(JSON.parse(await readFile(join(importDir, 'cc-old.json'), 'utf8')).importedByUser).toBe('dev-alice');
	});

	it('refuses a list with no card in it, a list with no name, and a body that is neither', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const base = await openApp(createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG }));
		expect((await call(base, 'POST', '/api/pools/cubes/import', 'alice', { name: 'Empty', list: '# nothing\n' })).status).toBe(400);
		expect((await call(base, 'POST', '/api/pools/cubes/import', 'alice', { name: '  ', list: 'Forest' })).status).toBe(400);
		expect((await call(base, 'POST', '/api/pools/cubes/import', 'alice', { link: 'x', list: 'Forest' })).status).toBe(400);
		expect((await call(base, 'GET', '/api/pools/cubes', 'alice')).body).toHaveLength(1);
	});

	it('limits imports per caller', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const base = await openApp(createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG }), { capacity: 1, refillAmount: 1, refillIntervalMs: 60_000 });
		const body = { name: 'One', list: 'Forest' };
		expect((await call(base, 'POST', '/api/pools/cubes/import', 'alice', body)).status).toBe(201);
		expect((await call(base, 'POST', '/api/pools/cubes/import', 'alice', body)).status).toBe(429);
		expect((await call(base, 'POST', '/api/pools/cubes/import', 'bob', body)).status, 'another caller has their own').toBe(201);
	});

	it('refresh overwrites, over HTTP', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixtureA = (await readFixture()) as { name: string; cards: { mainboard: unknown[] } };
		let current: unknown = fixtureA;
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => current });
		const base = await openApp(store);

		const imported = (await call(base, 'POST', '/api/pools/cubes/import', 'alice', { link: 'lsv-cube-fixture' })).body as CubeSummary;
		current = { name: 'Refreshed', cards: { mainboard: fixtureA.cards.mainboard.slice(0, 4) } };
		const refreshed = await call(base, 'POST', `/api/pools/cubes/${imported.id}/refresh`, 'bob');
		expect(refreshed.status).toBe(200);
		expect((refreshed.body as CubeSummary).size).toBe(4);
	});

	it('delete by a non-importer is refused 403; the importer succeeds', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = await readFixture();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixture });
		const base = await openApp(store);

		const imported = (await call(base, 'POST', '/api/pools/cubes/import', 'alice', { link: 'lsv-cube-fixture' })).body as CubeSummary;

		const refusedDelete = await call(base, 'DELETE', `/api/pools/cubes/${imported.id}`, 'bob');
		expect(refusedDelete.status).toBe(403);

		const stillThere = await call(base, 'GET', '/api/pools/cubes', 'alice');
		expect((stillThere.body as CubeSummary[]).some((c) => c.id === imported.id)).toBe(true);

		const okDelete = await call(base, 'DELETE', `/api/pools/cubes/${imported.id}`, 'alice');
		expect(okDelete.status).toBe(204);

		const gone = await call(base, 'GET', '/api/pools/cubes', 'alice');
		expect((gone.body as CubeSummary[]).some((c) => c.id === imported.id)).toBe(false);
	});

	it('delete of a shortlist cube is refused 400', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const base = await openApp(store);
		const res = await call(base, 'DELETE', '/api/pools/cubes/demo-cube', 'alice');
		expect(res.status).toBe(400);
	});

	it('refresh/delete of an unknown id is 404', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const base = await openApp(store);
		expect((await call(base, 'POST', '/api/pools/cubes/nope/refresh', 'alice')).status).toBe(404);
		expect((await call(base, 'DELETE', '/api/pools/cubes/nope', 'alice')).status).toBe(404);
	});

	it("GET :id/cards answers the cube's cards — lane B preloads a plan's art from this before the deal", async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const base = await openApp(store);
		const res = await call(base, 'GET', '/api/pools/cubes/demo-cube/cards', 'alice');
		expect(res.status).toBe(200);
		const cards = res.body as DraftCard[];
		expect(cards).toHaveLength(2);
		expect(cards.map((c) => c.name).sort()).toEqual(['Forest', 'Island']);
	});

	it("GET :id/arts answers a few of the cube's own cards' art ids, without the cards", async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const base = await openApp(store);
		const own = new Set(store.cards('demo-cube')!.map((c) => c.scryfallId).filter((id) => id !== undefined));
		const res = await call(base, 'GET', '/api/pools/cubes/demo-cube/arts?n=3', 'alice');
		expect(res.status).toBe(200);
		const { arts } = res.body as { arts: string[] };
		expect(arts.length).toBe(Math.min(3, own.size));
		for (const id of arts) expect(own.has(id)).toBe(true);
		expect((await call(base, 'GET', '/api/pools/cubes/nope/arts', 'alice')).status).toBe(404);
	});

	it("GET :id/cards serializes a cube's cards once per version: the same bytes and ETag again, 304 on a match, new ones after a refresh", async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = (await readFixture()) as { name: string; cards: { mainboard: unknown[] } };
		let current: unknown = fixture;
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => current });
		const base = await openApp(store);
		const { id } = (await call(base, 'POST', '/api/pools/cubes/import', 'alice', { link: 'lsv-cube-fixture' })).body as CubeSummary;
		const url = `${base}/api/pools/cubes/${id}/cards`;
		const headers = { 'x-user-id': 'dev-alice', 'x-user-key': 'fk:alice' };
		const stringify = vi.spyOn(JSON, 'stringify');
		/** How many times this cube's current card list has been serialized. */
		const serialized = (): number => stringify.mock.calls.filter(([value]) => value === store.cards(id)).length;

		const first = await fetch(url, { headers });
		const body = await first.text();
		const etag = first.headers.get('etag');
		expect([first.status, (JSON.parse(body) as DraftCard[]).length, etag]).toEqual([200, 36, expect.any(String)]);
		const second = await fetch(url, { headers });
		expect([second.status, await second.text(), second.headers.get('etag')]).toEqual([200, body, etag]);
		// A browser's revalidation: undici's fetch adds `cache-control: no-cache` to a conditional request otherwise.
		const revalidate = { ...headers, 'if-none-match': etag!, 'cache-control': 'max-age=0' };
		const unchanged = await fetch(url, { headers: revalidate });
		expect(unchanged.status).toBe(304);
		expect(serialized()).toBe(1);

		current = { name: 'Refreshed', cards: { mainboard: fixture.cards.mainboard.slice(0, 4) } };
		expect((await call(base, 'POST', `/api/pools/cubes/${id}/refresh`, 'bob')).status).toBe(200);
		const refreshed = await fetch(url, { headers: revalidate });
		expect(refreshed.status).toBe(200);
		expect(refreshed.headers.get('etag')).not.toBe(etag);
		expect(((await refreshed.json()) as DraftCard[]).length).toBe(4);
		expect(serialized()).toBe(1);

		expect((await call(base, 'DELETE', `/api/pools/cubes/${id}`, 'alice')).status).toBe(204);
		expect((await fetch(url, { headers })).status).toBe(404);
	});

	it('GET :id/cards is 404 for an unknown id', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG });
		const base = await openApp(store);
		const res = await call(base, 'GET', '/api/pools/cubes/nope/cards', 'alice');
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: expect.any(String) });
	});
});

describe('the real committed shortlist, against the real committed cube-art.json (AF305 §B)', () => {
	// Not a temp fixture: the actual `pools/cubes/*.json` and `pools/cube-art.json`
	// this app ships. Guards against drift between them — a card-art.json entry
	// whose name no longer matches any card in its cube (a rename, a cube
	// regenerated by build-pool) silently resolves to `null` otherwise, which is
	// exactly the "every card shows its placeholder" bug AF305's screenshot
	// review found (that one traced to the SCREENSHOT SCRIPT blocking
	// cards.scryfall.io, not to this resolution — confirmed by curling the real
	// `GET /api/pools/cubes` through the real play stack and by an unblocked
	// browser's network tab, both verified 2026-10-22 — but nothing short of
	// this test proves the real files stay matched as either one is edited).
	const REAL_SHORTLIST_DIR = resolve(HERE, '..', '..', 'pools', 'cubes');
	const REAL_ART_PATH = resolve(HERE, '..', '..', 'pools', 'cube-art.json');

	it('every shortlist cube resolves a real artId — none fall back to null', async () => {
		const importDir = await mkdtemp(join(tmpdir(), 'cubes-import-'));
		dirs.push(importDir);
		const store = createCubeStore({ shortlistDir: REAL_SHORTLIST_DIR, importDir, catalog: EMPTY_CATALOG, cubeArtPath: REAL_ART_PATH });
		const shortlisted = store.list().filter((c) => c.origin === 'shortlist');
		expect(shortlisted.length, 'the real shortlist is not empty').toBeGreaterThan(0);
		const missing = shortlisted.filter((c) => c.artId === null).map((c) => c.id);
		expect(missing, 'every shortlist cube resolves an artId from cube-art.json').toEqual([]);
	});

	it('cube-art.json names a real card in EVERY cube it maps — no stale entry silently resolves to nothing', async () => {
		const artNames = JSON.parse(readFileSync(REAL_ART_PATH, 'utf8')) as Record<string, string>;
		const importDir = await mkdtemp(join(tmpdir(), 'cubes-import-'));
		dirs.push(importDir);
		const store = createCubeStore({ shortlistDir: REAL_SHORTLIST_DIR, importDir, catalog: EMPTY_CATALOG, cubeArtPath: REAL_ART_PATH });
		const byId = new Map(store.list().map((c) => [c.id, c]));
		const broken = Object.keys(artNames).filter((id) => byId.get(id)?.artId == null);
		expect(broken, 'every cube-art.json id names a real cube, and its card is still in that cube').toEqual([]);
	});

	it('the MTGO Vintage Cube 2025-12 is on the shortlist whole, its six Omenpaths cards dealt as their om1 printings', async () => {
		const importDir = await mkdtemp(join(tmpdir(), 'cubes-import-'));
		dirs.push(importDir);
		const store = createCubeStore({ shortlistDir: REAL_SHORTLIST_DIR, importDir, catalog: EMPTY_CATALOG, cubeArtPath: REAL_ART_PATH });
		expect(store.list().find((c) => c.id === 'mtgo-vintage-cube-2025-12')).toMatchObject({ origin: 'shortlist', name: 'MTGO Vintage Cube 2025-12', size: 540 });
		const cards = store.cards('mtgo-vintage-cube-2025-12') ?? [];
		expect(cards).toHaveLength(540);
		const om1 = (name: string, collectorNumber: string) => expect.objectContaining({ name, setCode: 'OM1', collectorNumber });
		expect(cards).toEqual(
			expect.arrayContaining([
				om1('Spectacular Spider-Man', '1'),
				om1('Norman Osborn // Green Goblin', '30'),
				om1('Hobgoblin, Mantled Marauder', '77'),
				om1('Sandman, Shifting Scoundrel', '113'),
				om1('Carnage, Crimson Chaos', '133'),
				om1('Spider-Woman, Stunning Savior', '145'),
			]),
		);
	});
});

describe('account erase in the imported cubes', () => {
	it('credits a cube its importer imported to the placeholder, on disk too, and finds none the second time', async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = await readFixture();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixture });
		const summary = await store.importLink('https://cubecobra.com/cube/overview/lsv-cube-fixture', 'fk:alice', 'uid-alice');
		expect(store.importerUser(summary.id)).toBe('uid-alice');

		expect(await store.anonymise(new Set(['fk:alice', 'uid-alice']), 'erased:0a1b2c3d')).toBe(1);
		expect(store.importerUser(summary.id), 'the account goes with the id').toBeNull();
		expect(store.list().find((c) => c.id === summary.id)?.importedBy).toBe('erased:0a1b2c3d');
		const onDisk = JSON.parse(await readFile(join(importDir, `${summary.id}.json`), 'utf8')) as { importedBy: string };
		expect(onDisk.importedBy).toBe('erased:0a1b2c3d');
		expect(await store.anonymise(new Set(['fk:alice', 'uid-alice']), 'erased:ffffffff')).toBe(0);
	});
});

describe('account merge in the imported cubes', () => {
	it("makes a cube the merged-away account imported the kept account's, by id and by account, on disk too", async () => {
		const { shortlistDir, importDir } = await makeDirs();
		const fixture = await readFixture();
		const store = createCubeStore({ shortlistDir, importDir, catalog: EMPTY_CATALOG, fetchJson: async () => fixture });
		const summary = await store.importLink('https://cubecobra.com/cube/overview/lsv-cube-fixture', 'fk:alice', 'uid-alice');
		const renames = new Map([
			['fk:alice', 'fk:kept'],
			['uid-alice', 'uid-kept'],
		]);

		expect(await store.merge(renames)).toBe(1);
		expect(store.importerUser(summary.id)).toBe('uid-kept');
		expect(store.list().find((c) => c.id === summary.id)?.importedBy).toBe('fk:kept');
		const onDisk = JSON.parse(await readFile(join(importDir, `${summary.id}.json`), 'utf8')) as { importedBy: string; importedByUser: string };
		expect(onDisk).toMatchObject({ importedBy: 'fk:kept', importedByUser: 'uid-kept' });
		expect(await store.merge(renames)).toBe(0);
	});
});

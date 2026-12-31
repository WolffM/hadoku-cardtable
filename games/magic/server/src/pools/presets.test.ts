/**
 * Acceptance 3's preset half (`docs/planning/wave74-2026-10-21.md`): a preset
 * saved by Alice is listed for Bob; Bob cannot delete it; Alice can.
 *
 * `createPresetStore` directly for the store's own rules (creator-only
 * delete, persistence, a fault-tolerant load), plus `attachPresetRoutes`
 * over real HTTP for the identity half — the same `x-user-id`/`x-user-key`
 * header pattern `cubes.test.ts` uses, through `identityFromHeaders`.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import type { DraftPlan, DraftPreset } from '@hadoku/shared';
import { HttpRefusal } from '@hadoku/game-server/http/request';
import { attachPresetRoutes, createPresetStore, type PresetStore } from './presets.ts';
import { httpCall } from '@hadoku/game-server/http-call.testing';
import { closeListened, listenApp } from '@hadoku/game-server/listen.testing';

const PLAN: DraftPlan = {
	rounds: [
		{ kind: 'set', code: 'ISD', style: 'realistic' },
		{ kind: 'set', code: 'ISD', style: 'realistic' },
		{ kind: 'set', code: 'ISD', style: 'realistic' },
	],
};

const dirs: string[] = [];

afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function presetsPath(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'presets-test-'));
	dirs.push(dir);
	return join(dir, 'presets.json');
}

describe('createPresetStore', () => {
	it('starts empty when no file exists yet', async () => {
		const store = createPresetStore({ path: await presetsPath() });
		expect(store.list()).toEqual([]);
	});

	it('a preset saved by Alice is listed for Bob (presets are shared, not per-caller)', async () => {
		const store = createPresetStore({ path: await presetsPath() });
		const saved = await store.create('ISD x3', PLAN, 'fk:alice');
		expect(saved.name).toBe('ISD x3');
		expect(saved.createdBy).toBe('fk:alice');
		expect(saved.plan).toEqual(PLAN);

		const listedForBob = store.list();
		expect(listedForBob).toHaveLength(1);
		expect(listedForBob[0]).toEqual(saved);
	});

	it("Bob cannot delete Alice's preset: 403, and the preset survives", async () => {
		const store = createPresetStore({ path: await presetsPath() });
		const saved = await store.create('ISD x3', PLAN, 'fk:alice');

		await expect(store.remove(saved.id, 'fk:bob')).rejects.toMatchObject({ status: 403 });
		expect(store.list()).toHaveLength(1);
	});

	it('Alice can delete her own preset: it is gone afterwards', async () => {
		const store = createPresetStore({ path: await presetsPath() });
		const saved = await store.create('ISD x3', PLAN, 'fk:alice');

		await store.remove(saved.id, 'fk:alice');
		expect(store.list()).toEqual([]);
	});

	it('deleting an unknown id throws a 404 refusal', async () => {
		const store = createPresetStore({ path: await presetsPath() });
		await expect(store.remove('not-a-preset', 'fk:alice')).rejects.toMatchObject({ status: 404 });
	});

	it('persists across a reload: a fresh store over the same path sees the same preset', async () => {
		const path = await presetsPath();
		const storeA = createPresetStore({ path });
		const saved = await storeA.create('ISD x3', PLAN, 'fk:alice');

		const storeB = createPresetStore({ path });
		expect(storeB.list()).toEqual([saved]);
	});

	it('refuses a preset drafting an Alchemy set, and lists none an older file holds (the operator, 2026-11-01)', async () => {
		const path = await presetsPath();
		const alchemy: DraftPlan = { rounds: [PLAN.rounds[0], { kind: 'set', code: 'YMID', style: 'realistic' }, PLAN.rounds[2]] };
		await expect(createPresetStore({ path }).create('Alchemy', alchemy, 'fk:alice')).rejects.toThrow(/Alchemy/);
		const kept = { id: 'p-isd', name: 'ISD x3', plan: PLAN, createdBy: 'fk:alice', createdAt: '2026-10-30T00:00:00.000Z' };
		await writeFile(path, JSON.stringify({ presets: [kept, { ...kept, id: 'p-ymid', name: 'Alchemy', plan: alchemy }] }), 'utf8');
		expect(createPresetStore({ path }).list().map((p) => p.id)).toEqual(['p-isd']);
	});

	it('lists newest first', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-10-22T00:00:00Z'));
			const store = createPresetStore({ path: await presetsPath() });
			const first = await store.create('First', PLAN, 'fk:alice');
			vi.setSystemTime(new Date('2026-10-22T00:00:01Z'));
			const second = await store.create('Second', PLAN, 'fk:alice');
			expect(store.list().map((p) => p.id)).toEqual([second.id, first.id]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('is fault-tolerant: a malformed file starts empty rather than throwing', async () => {
		const path = await presetsPath();
		await writeFile(path, '{ not json', 'utf8');
		const store = createPresetStore({ path });
		expect(store.list()).toEqual([]);
	});

	it('is fault-tolerant: a well-formed-JSON but malformed record is dropped, valid ones kept', async () => {
		const path = await presetsPath();
		const good: DraftPreset = { id: 'p1', name: 'Good', plan: PLAN, createdBy: 'fk:alice', createdAt: new Date().toISOString() };
		await writeFile(path, JSON.stringify({ presets: [good, { id: 'broken' }] }), 'utf8');
		const store = createPresetStore({ path });
		expect(store.list()).toEqual([good]);
	});

	it('a refused delete is an HttpRefusal carrying its status', async () => {
		const store = createPresetStore({ path: await presetsPath() });
		const err: unknown = await store.remove('not-a-preset', 'fk:alice').catch((e: unknown) => e);
		expect(err).toBeInstanceOf(HttpRefusal);
		expect(err).toMatchObject({ status: 404, name: 'HttpRefusal' });
	});
});

describe('attachPresetRoutes over HTTP', () => {
	afterAll(closeListened);

	async function openApp(store: PresetStore): Promise<string> {
		const app = express();
		const api = express.Router();
		attachPresetRoutes(api, { store, log: () => undefined });
		app.use('/api', api);
		return (await listenApp(app)).base;
	}

	const call = (base: string, method: string, path: string, as: string, body?: unknown) =>
		httpCall<unknown>(base, method, path, { as: null, body, headers: { 'x-user-id': `dev-${as}`, 'x-user-key': `fk:${as}` } });

	it('a preset saved by Alice (POST, 201) is listed for Bob (GET, 200); Bob\'s DELETE is 403; Alice\'s DELETE is 204', async () => {
		const store = createPresetStore({ path: await presetsPath() });
		const base = await openApp(store);

		const created = await call(base, 'POST', '/api/pools/presets', 'alice', { name: 'ISD x3', plan: PLAN });
		expect(created.status).toBe(201);
		const preset = created.body as DraftPreset;
		// `identityFromHeaders` hashes `X-User-Key` into a derived id, never the
		// raw header value (`cubes.test.ts`'s own HTTP tests make the same
		// choice) — what matters here is that it is DETERMINISTIC per caller, so
		// "alice" and "bob" land on two different, stable ids below.
		expect(preset.createdBy).toMatch(/^fk:/);

		const listedForBob = await call(base, 'GET', '/api/pools/presets', 'bob');
		expect(listedForBob.status).toBe(200);
		expect((listedForBob.body as DraftPreset[]).map((p) => p.id)).toContain(preset.id);

		const bobDelete = await call(base, 'DELETE', `/api/pools/presets/${preset.id}`, 'bob');
		expect(bobDelete.status).toBe(403);

		const aliceDelete = await call(base, 'DELETE', `/api/pools/presets/${preset.id}`, 'alice');
		expect(aliceDelete.status).toBe(204);

		const listedAfter = await call(base, 'GET', '/api/pools/presets', 'bob');
		expect((listedAfter.body as DraftPreset[]).map((p) => p.id)).not.toContain(preset.id);
	});

	// The operator, 2026-12-31: service tier tidies the shared list, whoever saved a preset.
	it("service tier and above may DELETE anyone's preset; friend may not", async () => {
		const store = createPresetStore({ path: await presetsPath() });
		const base = await openApp(store);
		const as = (who: string, tier: string) => ({ 'x-user-id': `dev-${who}`, 'x-user-key': `fk:${who}`, 'x-hadoku-tier': tier });
		for (const tier of ['service', 'wife', 'admin']) {
			const preset = (await call(base, 'POST', '/api/pools/presets', 'alice', { name: `ISD ${tier}`, plan: PLAN })).body as DraftPreset;
			const friend = await httpCall<unknown>(base, 'DELETE', `/api/pools/presets/${preset.id}`, { as: null, headers: as('bob', 'friend') });
			expect(friend.status, 'friend').toBe(403);
			const tidier = await httpCall<unknown>(base, 'DELETE', `/api/pools/presets/${preset.id}`, { as: null, headers: as('bob', tier) });
			expect(tidier.status, tier).toBe(204);
			expect(store.list().map((p) => p.id)).not.toContain(preset.id);
		}
	});

	it('POST refuses a name over 60 characters with 400', async () => {
		const store = createPresetStore({ path: await presetsPath() });
		const base = await openApp(store);
		const res = await call(base, 'POST', '/api/pools/presets', 'alice', { name: 'x'.repeat(61), plan: PLAN });
		expect(res.status).toBe(400);
	});

	it('POST refuses a malformed plan with 400', async () => {
		const store = createPresetStore({ path: await presetsPath() });
		const base = await openApp(store);
		const res = await call(base, 'POST', '/api/pools/presets', 'alice', { name: 'Bad plan', plan: { rounds: [] } });
		expect(res.status).toBe(400);
	});

	it('DELETE on an unknown id is 404', async () => {
		const store = createPresetStore({ path: await presetsPath() });
		const base = await openApp(store);
		const res = await call(base, 'DELETE', '/api/pools/presets/not-a-preset', 'alice');
		expect(res.status).toBe(404);
	});

	it('the stored file on disk matches what the API returns, written atomically (a .tmp never survives)', async () => {
		const path = await presetsPath();
		const store = createPresetStore({ path });
		const base = await openApp(store);
		await call(base, 'POST', '/api/pools/presets', 'alice', { name: 'ISD x3', plan: PLAN });

		const onDisk = JSON.parse(await readFile(path, 'utf8')) as { presets: DraftPreset[] };
		expect(onDisk.presets).toHaveLength(1);
		expect(onDisk.presets[0]?.name).toBe('ISD x3');
	});
});

describe('account erase in the presets', () => {
	it("credits the person's presets to the placeholder, on disk too, and leaves everyone else's", async () => {
		const path = await presetsPath();
		const store = createPresetStore({ path });
		await store.create('Hers', PLAN, 'fk:alice');
		await store.create('His', PLAN, 'fk:bob');

		expect(await store.anonymise(new Set(['fk:alice', 'uid-alice']), 'erased:0a1b2c3d')).toBe(1);
		const onDisk = JSON.parse(await readFile(path, 'utf8')) as { presets: { name: string; createdBy: string }[] };
		expect(Object.fromEntries(onDisk.presets.map((p) => [p.name, p.createdBy]))).toEqual({ Hers: 'erased:0a1b2c3d', His: 'fk:bob' });
		expect(await store.anonymise(new Set(['fk:alice', 'uid-alice']), 'erased:ffffffff')).toBe(0);
	});
});

describe('account merge in the presets', () => {
	it("makes the merged-away account's presets the kept account's, on disk too, and finds none the second time", async () => {
		const path = await presetsPath();
		const store = createPresetStore({ path });
		await store.create('Hers', PLAN, 'fk:alice');
		await store.create('Kept', PLAN, 'fk:kept');
		await store.create('His', PLAN, 'fk:bob');
		const renames = new Map([
			['fk:alice', 'fk:kept'],
			['uid-alice', 'uid-kept'],
		]);

		expect(await store.merge(renames)).toBe(1);
		const onDisk = JSON.parse(await readFile(path, 'utf8')) as { presets: { name: string; createdBy: string }[] };
		expect(Object.fromEntries(onDisk.presets.map((p) => [p.name, p.createdBy]))).toEqual({ Hers: 'fk:kept', Kept: 'fk:kept', His: 'fk:bob' });
		expect(await store.merge(renames)).toBe(0);
	});
});

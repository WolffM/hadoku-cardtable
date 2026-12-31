/**
 * A cube's rules and its printings: a Cube Cobra import keeps the cube's draft formats as its
 * ruleset and answers its primer's suggestions without storing the primer; a refresh replaces the
 * formats only; the importer and admins edit the ruleset, nobody else; and every card is dealt as
 * the cube's own printing. Proven against the synthetic `fixtures/cubecobra-formats.json`.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

import type { CubeListing, DraftCard, PoolVerdict, Ruleset } from '@hadoku/shared';
import { draftCard } from '@hadoku/shared/draft-card.testing';
import { attachCubeRoutes, createCubeStore, type CubeStore } from './cubes.ts';
import type { CardCatalog } from './catalog.ts';
import { httpCall } from '@hadoku/game-server/http-call.testing';
import { closeListened, listenApp } from '@hadoku/game-server/listen.testing';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'cubecobra-formats.json');

function card(name: string, setCode: string, collectorNumber: string, scryfallId: string): DraftCard {
	return draftCard({ cardId: `x-${name}`, scryfallId, name, typeLine: 'Instant', setCode, collectorNumber });
}

/** Every card's oldest printing by name, and the fixture's own printings by set and number: the catalog's two answers. */
const OLDEST: Record<string, DraftCard> = {
	Counterspell: card('Counterspell', 'LEA', '54', '0df55e3f-14de-46ef-b6b1-616618724d9e'),
	'Llanowar Elves': card('Llanowar Elves', 'LEA', '210', 'd4f1cc9e-4f99-4c26-ac1b-8ef069fa8ceb'),
	'Lightning Bolt': card('Lightning Bolt', 'LEA', '161', 'd573ef03-4730-45aa-93dd-e45ac1dbaf4a'),
	'Swords to Plowshares': card('Swords to Plowshares', 'LEA', '40', '386ea9eb-abc1-4862-aa2d-8fb808d79490'),
};
const PRINTED: Record<string, DraftCard> = {
	'FDC:61': card('Counterspell', 'FDC', '61', '83390164-f00b-4be1-9cec-5de088c9debc'),
	'FDC:213': card('Llanowar Elves', 'FDC', '213', '5368ce20-0970-4630-8c46-439db2231a39'),
	'SLC:114': card('Lightning Bolt', 'SLC', '114', '35187d28-3d8c-4120-8421-f5b1cb7c76b5'),
	'TRC:429': card('Swords to Plowshares', 'TRC', '429', '4645eebf-c9fc-4ee7-b646-61dc1205b4b0'),
};
const CATALOG: CardCatalog = {
	byName: (name) => OLDEST[name] ?? null,
	byPrinting: (set, number) => PRINTED[`${set.toUpperCase()}:${number}`] ?? null,
	byNameInSet: () => null,
	isAlchemy: () => false,
	swap: () => false,
};
const OK_CHECK = async (cards: readonly DraftCard[]): Promise<PoolVerdict> => ({ ok: true, cards: cards.length });

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
afterAll(closeListened);

async function storeOf(fetched: () => unknown): Promise<{ store: CubeStore; importDir: string; shortlistDir: string }> {
	const shortlistDir = await mkdtemp(join(tmpdir(), 'cubes-rules-shortlist-'));
	const importDir = await mkdtemp(join(tmpdir(), 'cubes-rules-import-'));
	dirs.push(shortlistDir, importDir);
	await writeFile(join(shortlistDir, 'demo-cube.json'), JSON.stringify({ cube: 'Demo Cube', size: 1, cards: [OLDEST.Counterspell] }), 'utf8');
	return { store: createCubeStore({ shortlistDir, importDir, catalog: CATALOG, fetchJson: async () => fetched() }), importDir, shortlistDir };
}

async function fixture(): Promise<Record<string, unknown>> {
	return JSON.parse(await readFile(FIXTURE, 'utf8')) as Record<string, unknown>;
}

async function openApp(store: CubeStore): Promise<string> {
	const app = express();
	const api = express.Router();
	attachCubeRoutes(api, { store, check: OK_CHECK, people: { resolve: async () => new Map() }, log: () => undefined, importRateLimit: null });
	app.use('/api', api);
	return (await listenApp(app)).base;
}

const call = (base: string, method: string, path: string, as: string, body?: unknown, tier = 'friend') =>
	httpCall<unknown>(base, method, path, { as: null, body, headers: { 'x-user-id': `dev-${as}`, 'x-user-key': `fk:${as}`, 'x-hadoku-tier': tier } });

const EDITED: Ruleset = { deck: { minMain: 30, maxCopies: 1 }, game: { startingLife: 7 }, draft: { formats: [], choice: null } };

describe('a Cube Cobra cube’s rules', () => {
	it('reads the primer live for Rally, once an hour, never for a pasted list or the shortlist, and tries again after a failure', async () => {
		const raw = await fixture();
		let reads = 0;
		let down = false;
		const { store } = await storeOf(() => {
			reads += 1;
			return raw;
		});
		const cube = await store.importLink('rules-fixture', 'alice');
		reads = 0;
		const text = await store.primer(cube.id);
		expect(text).toContain('House rules');
		expect(await store.primer(cube.id)).toBe(text);
		expect(reads, 'the second ask is answered from memory').toBe(1);

		const pasted = await store.importList('Pasted', 'Counterspell', 'alice');
		expect(await store.primer(pasted.id)).toBeNull();
		expect(await store.primer('demo-cube')).toBeNull();
		expect(reads).toBe(1);


		const { store: flaky } = await storeOf(() => {
			if (down) throw new Error('Cube Cobra is down');
			return raw;
		});
		const held = await flaky.importLink('rules-fixture', 'alice');
		down = true;
		expect(await flaky.primer(held.id), 'Cube Cobra down').toBeNull();
		down = false;
		expect(await flaky.primer(held.id), 'a failed read is not held').toContain('House rules');
	});

	it('stores the formats it can hold, answers the primer’s suggestions, and never stores the primer', async () => {
		const raw = await fixture();
		const { store, importDir } = await storeOf(() => raw);
		const base = await openApp(store);

		const imported = await call(base, 'POST', '/api/pools/cubes/import', 'alice', { link: 'rules-fixture' });
		expect(imported.status).toBe(201);
		const listing = imported.body as CubeListing & { primer: { text: string; startingLife?: number; minMain?: number } };
		expect(listing.ruleset).toEqual({
			deck: {},
			game: {},
			draft: {
				formats: [
					{ title: 'Table of 3-6 Player Draft', seats: [3, 6], packs: [{ size: 9, steps: null }, { size: 10, steps: null }, { size: 10, steps: null }] },
					{
						title: 'Head to head',
						seats: [2, 2],
						packs: [{ size: 6, steps: [{ kind: 'pick', n: 1 }, { kind: 'burn', n: 1 }, { kind: 'pass' }, { kind: 'pick', n: 2 }, { kind: 'burn-random', n: 2 }] }],
					},
				],
				choice: null,
			},
		});
		expect(listing.primer).toMatchObject({ startingLife: 7, minMain: 30 });
		expect(listing.primer.text).toContain('House rules');
		expect(listing.canEdit).toBe(true);

		const onDisk = await readFile(join(importDir, `${listing.id}.json`), 'utf8');
		expect(JSON.parse(onDisk).ruleset).toEqual(listing.ruleset);
		expect(onDisk, 'the primer is answered, never stored').not.toContain('House rules');
		const listed = (await call(base, 'GET', '/api/pools/cubes', 'bob')).body as CubeListing[];
		expect(listed.find((c) => c.id === listing.id)).toMatchObject({ ruleset: listing.ruleset, canEdit: false });
		expect(listed.find((c) => c.id === 'demo-cube')).toMatchObject({ ruleset: null, canEdit: false });
	});

	it('lets the importer and an admin edit the ruleset, refuses anyone else with 403, and a refresh keeps the edit', async () => {
		let raw = await fixture();
		const { store, importDir, shortlistDir } = await storeOf(() => raw);
		const base = await openApp(store);
		const id = ((await call(base, 'POST', '/api/pools/cubes/import', 'alice', { link: 'rules-fixture' })).body as CubeListing).id;

		const bob = await call(base, 'PUT', `/api/pools/cubes/${id}/ruleset`, 'bob', { ruleset: EDITED });
		expect(bob.status).toBe(403);
		expect((await call(base, 'PUT', `/api/pools/cubes/${id}/ruleset`, 'alice', { ruleset: { ...EDITED, game: { startingLife: 0 } } })).status).toBe(400);
		expect((await call(base, 'PUT', '/api/pools/cubes/demo-cube/ruleset', 'alice', { ruleset: EDITED }, 'admin')).status).toBe(400);
		expect((await call(base, 'PUT', '/api/pools/cubes/cc-nope/ruleset', 'alice', { ruleset: EDITED })).status).toBe(404);

		const alice = await call(base, 'PUT', `/api/pools/cubes/${id}/ruleset`, 'alice', { ruleset: EDITED });
		expect(alice.status).toBe(200);
		expect(alice.body).toMatchObject({ ruleset: EDITED, canEdit: true });
		const admin = await call(base, 'PUT', `/api/pools/cubes/${id}/ruleset`, 'carol', { ruleset: { ...EDITED, game: { startingLife: 5 } } }, 'admin');
		expect(admin.status).toBe(200);
		expect(admin.body).toMatchObject({ canEdit: true, mine: false });

		// A refresh brings one format back: the formats are replaced, the deck and game parts kept.
		raw = { ...raw, formats: [(raw.formats as unknown[])[1]] };
		const refreshed = (await call(base, 'POST', `/api/pools/cubes/${id}/refresh`, 'bob')).body as CubeListing;
		expect(refreshed.ruleset).toEqual({ deck: EDITED.deck, game: { startingLife: 5 }, draft: { formats: [expect.objectContaining({ title: 'Head to head' })], choice: null } });

		// And it survives a restart.
		const reopened = createCubeStore({ shortlistDir, importDir, catalog: CATALOG });
		expect(reopened.list().find((c) => c.id === id)?.ruleset).toEqual(refreshed.ruleset);
	});

	it('reads an import file from before rulesets as no ruleset', async () => {
		const { store, importDir, shortlistDir } = await storeOf(async () => fixture());
		const summary = await store.importLink('rules-fixture', 'fk:alice');
		const path = join(importDir, `${summary.id}.json`);
		const { ruleset: _dropped, ...old } = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
		await writeFile(path, JSON.stringify(old), 'utf8');
		expect(createCubeStore({ shortlistDir, importDir, catalog: CATALOG }).list()[0]).toMatchObject({ id: summary.id, ruleset: null });
	});
});

describe('a cube’s printings', () => {
	it('deals every card as the cube’s own printing, never the oldest by name', async () => {
		const raw = await fixture();
		const { store, importDir, shortlistDir } = await storeOf(() => raw);
		const summary = await store.importLink('rules-fixture', 'fk:alice');
		const dealt = (cards: readonly DraftCard[] | null): string[] => (cards ?? []).map((c) => `${c.name} ${c.setCode}:${c.collectorNumber} ${c.scryfallId}`);
		const expected = Object.values(PRINTED).map((c) => `${c.name} ${c.setCode}:${c.collectorNumber} ${c.scryfallId}`);
		expect(dealt(store.cards(summary.id))).toEqual(expected);

		const saved = JSON.parse(await readFile(join(importDir, `${summary.id}.json`), 'utf8')) as { cards: Record<string, unknown>[] };
		expect(saved.cards[0]).toEqual({ name: 'Counterspell', scryfallId: '83390164-f00b-4be1-9cec-5de088c9debc', set: 'fdc', collectorNumber: '61' });
		expect(dealt(createCubeStore({ shortlistDir, importDir, catalog: CATALOG }).cards(summary.id)), 'after a restart too').toEqual(expected);
	});

	it('falls back to the card by name when the catalog files the printing under another card', async () => {
		const raw = await fixture();
		const mainboard = (raw.cards as { mainboard: { details: Record<string, string> }[] }).mainboard;
		mainboard[0]!.details = { ...mainboard[0]!.details, set: 'slc', collector_number: '114' };
		const { store } = await storeOf(() => raw);
		const summary = await store.importLink('rules-fixture', 'fk:alice');
		expect(store.cards(summary.id)?.[0]).toMatchObject({ name: 'Counterspell', setCode: 'LEA', collectorNumber: '54' });
	});

	it('deals a card Cube Cobra names by its printed name as the printing’s own card', async () => {
		const raw = await fixture();
		const mainboard = (raw.cards as { mainboard: { details: Record<string, string> }[] }).mainboard;
		// FCA's Fatal Push is printed "Battle at the Big Bridge"; the catalog knows the card only as Fatal Push.
		mainboard[0]!.details = { ...mainboard[0]!.details, name: 'Battle at the Big Bridge' };
		const { store } = await storeOf(() => raw);
		const summary = await store.importLink('rules-fixture', 'fk:alice');
		expect(store.cards(summary.id)?.[0]).toMatchObject({ name: 'Counterspell', setCode: 'FDC', collectorNumber: '61', typeLine: 'Instant' });
	});
});

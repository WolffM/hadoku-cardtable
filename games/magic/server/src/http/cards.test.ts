// @reads e2e/fixtures/sets-catalog.json
/**
 * `/api/cards/search`, `/api/cards/named` and `/api/cards/printings` over real HTTP, against a real catalog file: one
 * `build-catalog` writes from Scryfall-shaped cards (`buildCatalog`, the same code the nightly
 * refresh runs), loaded by `loadCardCatalog` as the server loads it. Plus the e2e stack's committed
 * catalog, which predates printing dates, to show an older file still answers.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCardIndex, buildCatalog } from '@hadoku/carddata';
import type { GameplayCard } from '@hadoku/carddata';
import { DraftCardSchema } from '@hadoku/shared';
import { z } from 'zod';

import { loadCardCatalog, printingsOf, searchCatalog, type CardCatalog } from '../pools/catalog.ts';
import artTable from '../play/art-ids.json' with { type: 'json' };
import { attachCards, NAMED_MAX, type CardsDeps } from './cards.ts';
import { closeListened, listenApp } from '@hadoku/game-server/listen.testing';

const dirs: string[] = [];

afterEach(async () => {
	await closeListened();
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

let n = 0;
/** A Scryfall card as `cards.jsonl` holds it, cut to what the catalog reads. */
function card(name: string, set: string, collector: string, releasedAt: string, extra: Record<string, unknown> = {}): GameplayCard {
	n += 1;
	return {
		id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
		name,
		lang: 'en',
		layout: 'normal',
		set,
		set_name: `Name of ${set}`,
		set_type: 'expansion',
		collector_number: collector,
		released_at: releasedAt,
		type_line: 'Instant',
		oracle_text: '',
		mana_cost: '{R}',
		cmc: 1,
		colors: ['R'],
		rarity: 'common',
		games: ['paper'],
		artist: `Artist of ${set}`,
		...extra,
	} as GameplayCard;
}

const BOLT_M10 = card('Lightning Bolt', 'm10', '146', '2009-07-17');
const BOLT_LEA = card('Lightning Bolt', 'lea', '161', '1993-08-05', { artist: 'Christopher Rush' });
const BOLT_2ED = card('Lightning Bolt', '2ed', '162', '1993-12-01');
const BOLT_DIGITAL = card('Lightning Bolt', 'prm', '35932', '1990-01-01', { digital: true, games: ['mtgo'] });
const BOLT_ARENA = card('Lightning Bolt', 'sta', '42', '1991-01-01', { games: ['arena'] });
const BOLT_ALCHEMY = card('Lightning Bolt', 'ymid', '44', '1989-01-01', { digital: true, games: ['arena'], set_type: 'alchemy' });
const HELIX = card('Lightning Helix', 'rav', '213', '2005-10-07');
const CHAIN = card('Chain Lightning', 'leg', '137', '1994-06-01', { type_line: 'Sorcery' });
const BOLT_TOKEN = card('Lightning Elemental Token', 'tm10', '5', '2009-07-17', { type_line: 'Token Creature — Elemental' });
const PLANE = card('Lightning Plane', 'hop', '9', '2009-09-04', { type_line: 'Plane — Lightningland' });
const SHOCK = card('Shock', 'm10', '158', '2009-07-17');

const CORPUS = [BOLT_M10, BOLT_LEA, BOLT_2ED, BOLT_DIGITAL, BOLT_ARENA, BOLT_ALCHEMY, HELIX, CHAIN, BOLT_TOKEN, PLANE, SHOCK];

async function catalogOf(cards: readonly GameplayCard[]): Promise<CardCatalog> {
	const dir = await mkdtemp(join(tmpdir(), 'cards-test-'));
	dirs.push(dir);
	const path = join(dir, 'cards.json');
	await writeFile(path, `${JSON.stringify(buildCatalog(buildCardIndex(cards)))}\n`);
	return loadCardCatalog(path);
}

async function serve(deps: CardsDeps) {
	const app = express();
	const api = express.Router();
	attachCards(api, { log: () => undefined, ...deps });
	app.use('/api', api);
	const { base } = await listenApp(app);
	return async (path: string, as = 'alice', body?: unknown): Promise<{ status: number; json: unknown }> => {
		const headers = { 'x-user-id': `dev-${as}`, 'x-user-key': `fk:${as}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) };
		const res = await fetch(`${base}${path}`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
		return { status: res.status, json: await res.json() };
	};
}

const SearchBody = z.strictObject({ cards: z.array(DraftCardSchema) });
const NamedBody = z.strictObject({ cards: z.array(DraftCardSchema.nullable()) });
const FIXTURE_CATALOG = resolve(import.meta.dirname, '../../../../../e2e/fixtures/sets-catalog.json');
const PrintingsBody = z.strictObject({
	name: z.string(),
	printings: z.array(z.strictObject({ scryfallId: z.string(), set: z.string(), collectorNumber: z.string(), releasedAt: z.string().nullable(), artist: z.string().nullable(), setName: z.string().nullable() })),
});

describe('GET /api/cards/printings', () => {
	it('a card\'s paper printings, oldest first: no digital-only, Arena-only or Alchemy printing', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		const res = await get('/api/cards/printings?name=lightning%20bolt');
		expect(res.status).toBe(200);
		const body = PrintingsBody.parse(res.json);
		expect(body.name).toBe('Lightning Bolt');
		expect(body.printings).toEqual([
			{ scryfallId: BOLT_LEA.id, set: 'LEA', collectorNumber: '161', releasedAt: '1993-08-05', artist: 'Christopher Rush', setName: 'Name of lea' },
			{ scryfallId: BOLT_2ED.id, set: '2ED', collectorNumber: '162', releasedAt: '1993-12-01', artist: 'Artist of 2ed', setName: 'Name of 2ed' },
			{ scryfallId: BOLT_M10.id, set: 'M10', collectorNumber: '146', releasedAt: '2009-07-17', artist: 'Artist of m10', setName: 'Name of m10' },
		]);
	});

	it('a name nobody printed is a 404; a missing or empty name a 400', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		expect((await get('/api/cards/printings?name=Not%20A%20Card')).status).toBe(404);
		expect((await get('/api/cards/printings')).status).toBe(400);
		expect((await get('/api/cards/printings?name=%20')).status).toBe(400);
		expect((await get('/api/cards/printings?name=a&name=b')).status).toBe(400);
	});

	it('a catalog built before printings carried dates still answers, undated, by set and number', () => {
		const old = loadCardCatalog(FIXTURE_CATALOG);
		const plains = printingsOf(old, 'Plains');
		expect(plains?.printings.length).toBeGreaterThan(1);
		expect(plains?.printings.every((p) => p.releasedAt === null && p.artist === null)).toBe(true);
		const ala = plains!.printings.filter((p) => p.set === 'ALA').map((p) => Number(p.collectorNumber));
		expect(ala).toEqual([...ala].sort((a, b) => a - b));
	});

	it("a token's key answers that token's printings from the art table, its default row first, each once, dated by its set", async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		const res = await get('/api/cards/printings?name=t:b_2_2_zombie');
		expect(res.status).toBe(200);
		const body = PrintingsBody.parse(res.json);
		const rows = Object.entries((artTable as { ids: Record<string, string> }).ids).filter(([key]) => key === 't:b_2_2_zombie' || key.startsWith('t:b_2_2_zombie|'));
		expect(body.name).toBe('Zombie');
		expect(body.printings[0]!.scryfallId).toBe((artTable as { ids: Record<string, string> }).ids['t:b_2_2_zombie']);
		expect(new Set(body.printings.map((p) => p.scryfallId))).toEqual(new Set(rows.map(([, id]) => id)));
		expect(body.printings).toHaveLength(new Set(rows.map(([, id]) => id)).size);
		expect(body.printings.slice(1).every((p) => p.set !== '')).toBe(true);
		// Dated by its set, where the catalog has a card of that set: this corpus prints M10 alone of the Zombie's sets.
		const dated = body.printings.filter((p) => p.releasedAt !== null);
		expect(dated.map((p) => [p.set, p.releasedAt])).toEqual([['M10', '2009-07-17']]);
		expect((await get('/api/cards/printings?name=t:not_a_token')).status).toBe(404);
	});

	it('a stand-in catalog, not loaded from a file, has no printings and finds nothing', () => {
		const standIn: CardCatalog = { byName: () => null, byNameInSet: () => null, byPrinting: () => null, isAlchemy: () => false, swap: () => false };
		expect(printingsOf(standIn, 'Lightning Bolt')).toBeNull();
		expect(searchCatalog(standIn, 'bolt')).toEqual([]);
	});
});

describe('GET /api/cards/search', () => {
	it('name prefix first, then substring, each by name; tokens and planes never', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		const res = await get('/api/cards/search?q=Lightning');
		expect(res.status).toBe(200);
		expect(SearchBody.parse(res.json).cards.map((c) => c.name)).toEqual(['Lightning Bolt', 'Lightning Helix', 'Chain Lightning']);
		expect(SearchBody.parse((await get('/api/cards/search?q=BOLT')).json).cards.map((c) => c.name)).toEqual(['Lightning Bolt']);
	});

	it('limit caps the answer, and a prefix match outranks a substring one even past the limit', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		expect(SearchBody.parse((await get('/api/cards/search?q=lightning&limit=1')).json).cards.map((c) => c.name)).toEqual(['Lightning Bolt']);
		// "Chain Lightning" sorts before both prefix matches but is only a substring match.
		expect(SearchBody.parse((await get('/api/cards/search?q=lightning&limit=2')).json).cards.map((c) => c.name)).toEqual(['Lightning Bolt', 'Lightning Helix']);
	});

	it('sets narrows it to an era, each card as the first listed set printed it', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		const m10 = SearchBody.parse((await get('/api/cards/search?q=l&sets=M10')).json).cards;
		expect(m10.map((c) => [c.name, c.setCode, c.scryfallId])).toEqual([['Lightning Bolt', 'M10', BOLT_M10.id]]);
		const old = SearchBody.parse((await get('/api/cards/search?q=lightning&sets=2ed,LEG')).json).cards;
		expect(old.map((c) => [c.name, c.setCode])).toEqual([['Lightning Bolt', '2ED'], ['Chain Lightning', 'LEG']]);
	});

	it('tokens=1 adds the tokens it finds after the cards, a third of the page at most; unasked or in an era, none', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		const search = async (query: string) => SearchBody.parse((await get(`/api/cards/search?${query}`)).json).cards;
		const zombies = await search('q=zombie&tokens=1&limit=12');
		expect(zombies).toHaveLength(4);
		expect(zombies.every((c) => /^t:[a-z0-9_]+$/.test(c.cardId) && c.scryfallId !== undefined && c.typeLine.startsWith('Token '))).toBe(true);
		expect(zombies.map((c) => c.name)).toContain('Zombie');
		expect(zombies.find((c) => c.cardId === 't:b_2_2_zombie')).toMatchObject({ name: 'Zombie', typeLine: 'Token Creature — Zombie', power: '2', toughness: '2' });
		// A token that is no creature reads as what it is.
		expect((await search('q=treasure&tokens=1')).find((c) => c.cardId === 't:c_a_treasure_sac')).toMatchObject({ name: 'Treasure', typeLine: 'Token Artifact — Treasure' });
		// The cards come first and keep the page's limit.
		const page = await search('q=lightning&tokens=1&limit=4');
		expect(page.map((c) => c.name).slice(0, 3)).toEqual(['Lightning Bolt', 'Lightning Helix', 'Chain Lightning']);
		expect(page).toHaveLength(4);
		expect((await search('q=lightning&tokens=1&limit=1')).map((c) => c.name)).toEqual(['Lightning Bolt']);
		expect(await search('q=zombie')).toEqual([]);
		expect(await search('q=zombie&tokens=1&sets=M10')).toEqual([]);
	});

	it('refuses a missing query, a bad limit, a bad set list and a bad token flag', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		for (const path of ['/api/cards/search', '/api/cards/search?q=', '/api/cards/search?q=a&limit=0', '/api/cards/search?q=a&limit=101', '/api/cards/search?q=a&limit=1.5', '/api/cards/search?q=a&sets=M10,<x>', '/api/cards/search?q=a&tokens=yes']) {
			expect((await get(path)).status, path).toBe(400);
		}
	});

	it('is limited per caller: a burst past the limit is a 429, and another caller is not held by it', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: { capacity: 2, refillAmount: 1, refillIntervalMs: 60_000 } });
		expect((await get('/api/cards/search?q=bolt')).status).toBe(200);
		expect((await get('/api/cards/printings?name=Shock')).status).toBe(200);
		expect((await get('/api/cards/search?q=bolt')).status).toBe(200);
		expect((await get('/api/cards/search?q=bolt')).status).toBe(429);
		expect((await get('/api/cards/search?q=bolt', 'bob')).status).toBe(200);
	});
});

describe('GET /api/cards/search with a sort: the builder\'s list, a page at a time', () => {
	const BEARS = card('Grizzly Bears', 'lea', '200', '1993-08-05', { type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2, colors: ['G'] });
	const CHARM = card('Boros Charm', 'gtc', '148', '2013-02-01', { mana_cost: '{R}{W}', cmc: 2, colors: ['R', 'W'] });
	const WASTELAND = card('Wasteland', 'tmp', '330', '1997-10-14', { type_line: 'Land', mana_cost: '', cmc: 0, colors: [] });
	const BROWSE = [...CORPUS, BEARS, CHARM, WASTELAND];
	const names = async (get: Awaited<ReturnType<typeof serve>>, query: string) => {
		const res = await get(`/api/cards/search?${query}`);
		expect(res.status, query).toBe(200);
		return SearchBody.parse(res.json).cards.map((c) => c.name);
	};

	it('an empty q is every deck card, in the sort\'s order: by mana value, then colour, then name', async () => {
		const get = await serve({ catalog: await catalogOf(BROWSE), rateLimit: null });
		expect(await names(get, 'sort=mv')).toEqual(['Wasteland', 'Chain Lightning', 'Lightning Bolt', 'Lightning Helix', 'Shock', 'Grizzly Bears', 'Boros Charm']);
		expect(await names(get, 'q=&sort=color')).toEqual(['Chain Lightning', 'Lightning Bolt', 'Lightning Helix', 'Shock', 'Grizzly Bears', 'Boros Charm', 'Wasteland']);
		expect(await names(get, 'sort=type')).toEqual(['Grizzly Bears', 'Lightning Bolt', 'Lightning Helix', 'Shock', 'Boros Charm', 'Chain Lightning', 'Wasteland']);
	});

	it("narrows by the builder's chips: a type, a mana value, colours", async () => {
		const get = await serve({ catalog: await catalogOf(BROWSE), rateLimit: null });
		expect(await names(get, 'sort=mv&type=creature')).toEqual(['Grizzly Bears']);
		expect(await names(get, 'sort=mv&type=spell&mv=2')).toEqual(['Boros Charm']);
		expect(await names(get, 'sort=mv&type=land')).toEqual(['Wasteland']);
		expect(await names(get, 'sort=mv&colors=G')).toEqual(['Grizzly Bears']);
		expect(await names(get, 'sort=mv&colors=M')).toEqual(['Boros Charm']);
		expect(await names(get, 'sort=mv&colors=CG')).toEqual(['Wasteland', 'Grizzly Bears']);
	});

	it("narrows to what a command zone's deck may play: its colours, and what its own rules let in", async () => {
		const DAXIVER = card('Daxiver, Izzet Electromancer', 'eoc', '1', '2025-08-01', {
			type_line: 'Legendary Creature — Goblin Wizard',
			mana_cost: '{1}{U}{R}',
			cmc: 3,
			colors: ['U', 'R'],
			power: '2',
			toughness: '4',
			oracle_text: 'Rulebreaker — If Daxiver, Izzet Electromancer is your commander, you may include instant and sorcery cards of any color in your deck regardless of color identity.',
		});
		const HADRAN = card('Hadran, Naya Sunseeder', 'eoc', '2', '2025-08-01', { type_line: 'Legendary Creature — Cat Warrior', mana_cost: '{1}{R}{G}', cmc: 3, colors: ['R', 'G'], power: '2', toughness: '2' });
		const get = await serve({ catalog: await catalogOf([...BROWSE, DAXIVER, HADRAN]), rateLimit: null });
		// Within Hadran's colours, red and green (this fixture's Lightning Helix is mono-red); its own rule
		// (power 4 or greater) lets none of the others in.
		expect(await names(get, `sort=mv&zone=${encodeURIComponent('Hadran, Naya Sunseeder')}`)).toEqual(['Wasteland', 'Chain Lightning', 'Lightning Bolt', 'Lightning Helix', 'Shock', 'Grizzly Bears', 'Hadran, Naya Sunseeder']);
		// Daxiver is blue and red, and lets in every instant and sorcery: white Boros Charm too, not green Grizzly Bears.
		expect(await names(get, `sort=mv&zone=${encodeURIComponent('Daxiver, Izzet Electromancer')}`)).toEqual(['Wasteland', 'Chain Lightning', 'Lightning Bolt', 'Lightning Helix', 'Shock', 'Boros Charm', 'Daxiver, Izzet Electromancer']);
		for (const zone of ['No Such Card', 'Shock|Shock|Shock', '', 'Shock|']) {
			expect((await get(`/api/cards/search?sort=mv&zone=${encodeURIComponent(zone)}`)).status, zone).toBe(400);
		}
	});

	it('pages continue one another, and q keeps every card containing it, in the same order', async () => {
		const get = await serve({ catalog: await catalogOf(BROWSE), rateLimit: null });
		const all = await names(get, 'sort=mv');
		const pages = [...(await names(get, 'sort=mv&limit=3')), ...(await names(get, 'sort=mv&limit=3&offset=3')), ...(await names(get, 'sort=mv&limit=3&offset=6'))];
		expect(pages).toEqual(all);
		expect(await names(get, 'sort=mv&offset=99')).toEqual([]);
		expect(await names(get, 'q=lightning&sort=mv')).toEqual(['Chain Lightning', 'Lightning Bolt', 'Lightning Helix']);
		expect(await names(get, 'q=lightning&sort=mv&sets=M10')).toEqual(['Lightning Bolt']);
	});

	it('refuses a bad sort, offset, type, mana value or colour, and tokens with a sort', async () => {
		const get = await serve({ catalog: await catalogOf(BROWSE), rateLimit: null });
		for (const query of ['sort=name', 'sort=mv&offset=-1', 'sort=mv&offset=1.5', 'sort=mv&type=artifact', 'sort=mv&mv=7', 'sort=mv&mv=x', 'sort=mv&colors=X', 'sort=mv&tokens=1', 'sort=mv&type=land&type=spell']) {
			expect((await get(`/api/cards/search?${query}`)).status, query).toBe(400);
		}
	});
});

describe('POST /api/cards/named', () => {
	const named = (get: Awaited<ReturnType<typeof serve>>, body: unknown, as?: string) => get('/api/cards/named', as, body);

	it('each name its card, in the order asked, any case; null for a name that is no deck card', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		const res = await named(get, { names: ['shock', 'Lightning Bolt', 'Not A Card', 'Lightning Plane', 'Lightning Elemental Token'] });
		expect(res.status).toBe(200);
		expect(NamedBody.parse(res.json).cards.map((c) => c?.name ?? null)).toEqual(['Shock', 'Lightning Bolt', null, null, null]);
	});

	it('sets answers each card as the first listed set printed it, else as the catalog keeps it', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		const cards = NamedBody.parse((await named(get, { names: ['Lightning Bolt', 'Lightning Helix'], sets: ['LEG', '2ED'] })).json).cards;
		expect(cards.map((c) => [c?.name, c?.setCode])).toEqual([
			['Lightning Bolt', '2ED'],
			['Lightning Helix', 'RAV'],
		]);
	});

	it("a name with the set its own line names is that card as that set printed it, ahead of sets; a set that never printed it changes nothing", async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		const cards = NamedBody.parse((await named(get, { names: ['Lightning Bolt|LEA', 'lightning bolt|lea', 'Lightning Bolt|RAV', 'Lightning Bolt'], sets: ['2ED'] })).json).cards;
		expect(cards.map((c) => [c?.name, c?.setCode, c?.collectorNumber])).toEqual([
			['Lightning Bolt', 'LEA', '161'],
			['Lightning Bolt', 'LEA', '161'],
			['Lightning Bolt', '2ED', '162'],
			['Lightning Bolt', '2ED', '162'],
		]);
	});

	it("a two-faced card by its front, and MTGO's slash spelling of one", async () => {
		const get = await serve({ catalog: loadCardCatalog(FIXTURE_CATALOG), rateLimit: null });
		const cards = NamedBody.parse((await named(get, { names: ['Delver of Secrets', 'Delver of Secrets/Insectile Aberration', 'Delver of Secrets // Insectile Aberration'] })).json).cards;
		expect(cards.map((c) => c?.name)).toEqual(Array(3).fill('Delver of Secrets // Insectile Aberration'));
	});

	it('refuses a body that is not a list of names, too many names, or a bad set', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: null });
		for (const body of [{}, { names: 'Shock' }, { names: [''] }, { names: [7] }, { names: Array(NAMED_MAX + 1).fill('Shock') }, { names: ['Shock'], sets: ['<x>'] }, { names: ['Shock'], extra: 1 }]) {
			expect((await named(get, body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
		}
		expect((await named(get, { names: Array(NAMED_MAX).fill('Shock') })).status).toBe(200);
	});

	it('is one ask however many names, limited per caller', async () => {
		const get = await serve({ catalog: await catalogOf(CORPUS), rateLimit: { capacity: 1, refillAmount: 1, refillIntervalMs: 60_000 } });
		expect((await named(get, { names: Array(100).fill('Shock') })).status).toBe(200);
		expect((await named(get, { names: ['Shock'] })).status).toBe(429);
		expect((await named(get, { names: ['Shock'] }, 'bob')).status).toBe(200);
	});
});

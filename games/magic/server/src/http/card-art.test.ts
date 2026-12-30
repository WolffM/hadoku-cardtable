// @reads e2e/fixtures/sets-catalog.json
import { resolve } from 'node:path';
import express from 'express';
import { CDN_BASE, SCRYFALL_IMAGE_BASE } from '@hadoku/carddata/art';
import { listenApp } from '@hadoku/game-server/listen.testing';
import { describe, expect, it } from 'vitest';

import { loadCardCatalog } from '../pools/catalog.js';
import { createArtIds } from '../play/art-ids.js';
import type { ArtKeys } from '../pools/art-keys.js';
import { artLocation, attachCardArt, namedArt, ownArt } from './card-art.js';

const ART = createArtIds(loadCardCatalog(resolve(import.meta.dirname, '../../../../../e2e/fixtures/sets-catalog.json')));

describe('the art of a card known only by its name', () => {
	it('is the id the server would stamp, with the faces drawn as its back; a name with none is left out', () => {
		expect(namedArt(['Akrasan Squire', 'Civilized Scholar', 'Not A Card Anyone Printed', 'Akrasan Squire'], ART)).toEqual({
			'Akrasan Squire': { scryfallId: '59fdc045-b938-4321-aec3-51685cbbaa52' },
			'Civilized Scholar': { scryfallId: '7bf864db-4754-433d-9d77-6695f78f6c09', backs: ['Homicidal Brute'] },
		});
	});

	it('a card asked for by name and set is the printing that set names, keyed by what was asked', () => {
		const art = namedArt(['Plains|ALA', 'Plains', 'Akrasan Squire|ALA'], ART);
		expect(art['Plains|ALA']).toEqual(ART.card('Plains', 'ALA'));
		expect(art['Plains|ALA']).not.toEqual(art.Plains);
		// A card only the catalog knows, found by its set there.
		expect(art['Akrasan Squire|ALA']).toEqual({ scryfallId: '59fdc045-b938-4321-aec3-51685cbbaa52' });
	});
});

describe("one exact printing, and a card of the caller's own", () => {
	// The fixture prints Maha twice in Bloomburrow: its own frame (100) and a second collector number (289).
	const MAHA = 'Maha, Its Feathers Night';
	const [FRAME, OTHER] = ['cf3320ec-c4e8-405a-982d-e009c58c9e21', 'bfd53428-56c3-4c99-828d-665e3c2d15a8'];

	it("a collector number after the set names one printing of it: what a built deck's chosen line is asked by", () => {
		const art = namedArt([`${MAHA}|BLB`, `${MAHA}|BLB|289`, `${MAHA}|BLB|100`, `${MAHA}|BLB|999`], ART);
		expect(art[`${MAHA}|BLB`]).toEqual({ scryfallId: FRAME });
		expect(art[`${MAHA}|BLB|289`]).toEqual({ scryfallId: OTHER });
		expect(art[`${MAHA}|BLB|100`]).toEqual({ scryfallId: FRAME });
		// A number the set does not hold: the set's own printing.
		expect(art[`${MAHA}|BLB|999`]).toEqual({ scryfallId: FRAME });
	});

	it("mine= answers a card by its owner's rules, else its default, beside art; with no rules reader, every default", async () => {
		const catalog = loadCardCatalog(resolve(import.meta.dirname, '../../../../../e2e/fixtures/sets-catalog.json'));
		const keys: ArtKeys = { keyFor: () => undefined, settled: async () => undefined };
		const ask = async (own: Parameters<typeof attachCardArt>[1]['own']): Promise<unknown> => {
			const api = express.Router();
			attachCardArt(api, { art: ART, keys, ...(own === undefined ? {} : { own }) });
			const { server, base } = await listenApp(express().use('/api', api));
			try {
				return await (await fetch(`${base}/api/cards/art?n=Plains&mine=${encodeURIComponent(MAHA)}&mine=Akrasan%20Squire&mine=Not%20A%20Card`)).json();
			} finally {
				server.close();
			}
		};
		const defaults = { art: { Plains: ART.card('Plains') }, mine: { [MAHA]: { scryfallId: FRAME }, 'Akrasan Squire': { scryfallId: '59fdc045-b938-4321-aec3-51685cbbaa52' } } };
		expect(await ask(undefined)).toEqual(defaults);
		expect(await ask({ catalog, rules: async () => undefined })).toEqual(defaults);
		// A pick for Maha; the Squire has none, and "oldest" is off.
		expect(await ask({ catalog, rules: async () => ({ oldest: false, picks: { [MAHA.toLowerCase()]: OTHER } }) })).toEqual({ ...defaults, mine: { ...defaults.mine, [MAHA]: { scryfallId: OTHER } } });
		// A pick is by name: it draws the card whatever printing the line names.
		expect(ownArt([`${MAHA}|BLB|100`, 'Plains|ALA', 'Not A Card|ALA'], ART, (name) => (name === MAHA ? OTHER : undefined))).toEqual({
			[`${MAHA}|BLB|100`]: { scryfallId: OTHER },
			// No rule for it: the printing its line names, not the card's default.
			'Plains|ALA': ART.card('Plains', 'ALA'),
		});
		expect(ART.card('Plains', 'ALA')).not.toEqual(ART.card('Plains'));
		// A reader that fails is a caller with no rules, never a failed page.
		expect(await ask({ catalog, rules: async () => Promise.reject(new Error('disk')) })).toEqual(defaults);
	});
});

describe('GET /api/art/<id>: where every card image comes from', () => {
	const ID = '59fdc045-b938-4321-aec3-51685cbbaa52';
	const KEY = `${'e'.repeat(64)}.jpg`;
	const keys: ArtKeys = { keyFor: (id) => (id === ID || id === `${ID}#back` ? KEY : undefined), settled: async () => undefined };

	async function get(path: string): Promise<Response> {
		const api = express.Router();
		attachCardArt(api, { art: ART, keys });
		const app = express().use('/api', api);
		const { server, base } = await listenApp(app);
		try {
			return await fetch(`${base}${path}`, { redirect: 'manual' });
		} finally {
			server.close();
		}
	}

	it('sends a mirrored card to our CDN copy, front and back, cached a day', async () => {
		for (const path of [`/api/art/${ID}`, `/api/art/${ID}/back`]) {
			const res = await get(path);
			expect([res.status, res.headers.get('location'), res.headers.get('cache-control')]).toEqual([302, `https://cdn.hadoku.me/${KEY}`, 'private, max-age=86400']);
		}
	});

	it("sends a card the mirror lacks, or a size it does not copy, to Scryfall's image", async () => {
		const other = '7bf864db-4754-433d-9d77-6695f78f6c09';
		expect((await get(`/api/art/${other}/back`)).headers.get('location')).toBe(`https://cards.scryfall.io/normal/back/7/b/${other}.jpg`);
		expect((await get(`/api/art/${ID}?size=small`)).headers.get('location')).toBe(`https://cards.scryfall.io/thumb/front/5/9/${ID}.webp`);
	});

	it('sends our own token art to its one CDN copy at every size, since Scryfall has none of it', () => {
		const TOKEN = 'cccccccc-0000-4000-8000-000000000001';
		const keys: ArtKeys = { keyFor: (id) => (id === TOKEN || id === ID ? KEY : undefined), settled: async () => undefined };
		for (const size of ['small', 'normal', 'large'] as const) expect(artLocation(TOKEN, size, keys, new Set([TOKEN])), size).toBe(`https://cdn.hadoku.me/${KEY}`);
		expect(artLocation(ID, 'small', keys, new Set([TOKEN])), 'a mirrored card at another size').toBe(`https://cards.scryfall.io/thumb/front/5/9/${ID}.webp`);
	});

	it('only ever sends a browser to our CDN or Scryfall, never to our own origin', async () => {
		const allowed = new Set([CDN_BASE, SCRYFALL_IMAGE_BASE]);
		for (const path of [`/api/art/${ID}`, `/api/art/${ID}/back`, `/api/art/${ID}?size=large`, '/api/art/7bf864db-4754-433d-9d77-6695f78f6c09']) {
			const location = (await get(path)).headers.get('location') as string;
			expect(allowed.has(new URL(location).origin), location).toBe(true);
		}
	});

	it('answers 404 for anything that is not a card id or a size', async () => {
		expect((await get('/api/art/not-an-id')).status).toBe(404);
		expect((await get(`/api/art/${ID}?size=huge`)).status).toBe(404);
	});
});

// @reads e2e/fixtures/w121c-corpus/cards.jsonl
describe('GET /api/art/<id>/artist: an id no committed table covers (AF632)', () => {
	const CORPUS = resolve(import.meta.dirname, '../../../../../e2e/fixtures/w121c-corpus');
	const keys: ArtKeys = { keyFor: () => undefined, settled: async () => undefined };

	async function get(path: string): Promise<Response> {
		const api = express.Router();
		attachCardArt(api, { art: ART, keys, corpusDir: () => CORPUS });
		const app = express().use('/api', api);
		const { server, base } = await listenApp(app);
		try {
			return await fetch(`${base}${path}`);
		} finally {
			server.close();
		}
	}

	it("answers from the live corpus a constructed deck's card the committed table never covered", async () => {
		// Dragonologist's chip drew no art — never in any cube, so never in `art-artists.json`
		// — even though `art-ids.ts` resolves its id fine (`play/art-ids.test.ts`). This id is that
		// resolved id, from the fixture corpus standing in for the host's.
		const res = await get('/api/art/8810ebb4-9e51-46f0-a54a-a0b4d77b762a/artist');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ artist: 'Fixture Artist C' });
	});

	it("a back face's own artist, when the faces were drawn by different hands", async () => {
		const front = await get('/api/art/7bf864db-4754-433d-9d77-6695f78f6c09/artist');
		expect(await front.json()).toEqual({ artist: 'Fixture Artist B' });
		const back = await get('/api/art/7bf864db-4754-433d-9d77-6695f78f6c09/back/artist');
		expect(await back.json()).toEqual({ artist: 'Fixture Artist Back' });
	});

	it('404s for an id the corpus has no printing of, and for anything that is not an id', async () => {
		expect((await get('/api/art/00000000-0000-4000-8000-000000000000/artist')).status).toBe(404);
		expect((await get('/api/art/not-an-id/artist')).status).toBe(404);
	});

	it('caches the corpus read across requests, and answers the same for two at once', async () => {
		const [a, b] = await Promise.all([get('/api/art/59fdc045-b938-4321-aec3-51685cbbaa52/artist'), get('/api/art/59fdc045-b938-4321-aec3-51685cbbaa52/artist')]);
		expect(await a.json()).toEqual({ artist: 'Fixture Artist A' });
		expect(await b.json()).toEqual({ artist: 'Fixture Artist A' });
	});
});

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
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CANADIAN_HIGHLANDER, COMMANDER, DUEL_COMMANDER } from '@hadoku/carddata/formats';
import type { DraftCard } from '@hadoku/shared';
import * as edge from '@hadoku/game-server/edge-auth';
import { edgeHeaders } from '@hadoku/game-server/edge-headers.testing';

import { openLobby } from '../room/lobby.ts';
import { loadTablesLibrary } from './library.ts';
import * as routes from './routes.ts';
import { REPO_ROOT } from '../root.ts';
import { closeListened, listenApp } from '@hadoku/game-server/listen.testing';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
});

const library = loadTablesLibrary(REPO_ROOT, undefined, { pools: 'later' });

/** The catalog's text for the cards the Commander checks below name, as the server's catalog has them. */
const card = (name: string, manaCost: string[], colors: DraftCard['colors'], typeLine: string, oracleText: string): DraftCard =>
	({ cardId: name.toLowerCase(), name, manaCost, manaValue: manaCost.length, colors, typeLine, oracleText, setCode: 'TST', collectorNumber: '1', rarity: 'rare' });
const CARDS = new Map<string, DraftCard>(
	[
		card("Kraum, Ludevic's Opus", ['3', 'U', 'R'], ['U', 'R'], 'Legendary Creature — Zombie Horror', 'Flying, haste\nPartner (You can have two commanders if both have partner.)'),
		card('Tymna the Weaver', ['1', 'W', 'B'], ['W', 'B'], 'Legendary Creature — Human Cleric', 'Lifelink\nPartner (You can have two commanders if both have partner.)'),
		card('Edgar Markov', ['3', 'R', 'W', 'B'], ['R', 'W', 'B'], 'Legendary Creature — Vampire Knight', 'Eminence — Whenever you cast another Vampire spell, if Edgar Markov is in the command zone or on the battlefield, create a 1/1 black Vampire creature token.'),
		card('Lightning Bolt', ['R'], ['R'], 'Instant', 'Lightning Bolt deals 3 damage to any target.'),
		card('Llanowar Elves', ['G'], ['G'], 'Creature — Elf Druid', '{T}: Add {G}.'),
		card('Island', [], [], 'Basic Land — Island', '({T}: Add {U}.)'),
	].map((c) => [c.name, c]),
);

// The room registry is required: tables with no rooms to read do not compile.
// @ts-expect-error rooms is required
const _noRooms: Parameters<typeof routes.attachTables>[1] = { library, draftRooms: null, log: () => {} };

let base = '';
let dir = '';

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), 'cardtable-gate-route-'));
	const app = express();
	app.use(edge.edgeProvenance);
	app.use(edge.requireMinTier);
	const api = express.Router();
	api.use(express.json({ limit: '1mb' }));
	routes.attachTables(api, { library, draftRooms: null, rooms: await openLobby({ dir }), log: () => {}, cards: (name) => CARDS.get(name) ?? null });
	app.use('/api', api);
	({ base } = await listenApp(app));
});

afterAll(async () => {
	await closeListened();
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

/** A Commander deck: `command` in its command zone, `spells` once each, the rest Islands, 100 in all. */
function commanderDeck(command: readonly string[], spells: readonly string[]): string {
	return ['[metadata]', 'Name=Commander', '[Commander]', ...command.map((n) => `1 ${n}`), '[Main]', ...spells.map((n) => `1 ${n}`), `${100 - command.length - spells.length} Island`, ''].join('\n');
}

describe('POST /api/tables/check, Free play with a command zone format', () => {
	const rules = (deck: typeof COMMANDER.deck) => ({ kind: 'free', deck: { ...deck, banned: [...deck.banned], ...(deck.bannedAsCommander === undefined ? {} : { bannedAsCommander: [...deck.bannedAsCommander] }) } });

	it("takes two partners and a deck inside their colours, its [Commander] section counted and checked rather than refused", async () => {
		const res = await check({ deck: { dck: commanderDeck(["Kraum, Ludevic's Opus", 'Tymna the Weaver'], ['Lightning Bolt']) }, rules: rules(COMMANDER.deck) });
		expect(res.json).toMatchObject({ legal: true, issues: [] });
	});

	it('refuses a card outside the commander\'s colours, a missing commander, and the same [Commander] section where the rules have no command zone', async () => {
		const off = await check({ deck: { dck: commanderDeck(["Kraum, Ludevic's Opus", 'Tymna the Weaver'], ['Llanowar Elves']) }, rules: rules(COMMANDER.deck) });
		expect((off.json.issues as { kind: string; cardName: string | null }[]).map((i) => [i.kind, i.cardName])).toEqual([['outside-identity', 'Llanowar Elves']]);
		const none = await check({ deck: { dck: commanderDeck([], ['Lightning Bolt']) }, rules: rules(COMMANDER.deck) });
		expect((none.json.issues as { kind: string }[]).map((i) => i.kind)).toEqual(['no-commander']);
		const plain = await check({ deck: { dck: commanderDeck(['Tymna the Weaver'], []) }, rules: { kind: 'free' } });
		expect((plain.json.issues as { kind: string }[]).map((i) => i.kind)).toEqual(['unchecked-section']);
	});

	it("refuses Duel Commander's banned-as-commander card as the commander", async () => {
		const res = await check({ deck: { dck: commanderDeck(['Edgar Markov'], []) }, rules: rules(DUEL_COMMANDER.deck) });
		expect((res.json.issues as { kind: string; cardName: string | null }[]).map((i) => [i.kind, i.cardName])).toEqual([['banned-as-commander', 'Edgar Markov']]);
	});
});

describe('POST /api/tables/check, Free play’s pool with the Canadian Highlander preset', () => {
	it('the preset prices the cards as Forge does', () => {
		expect(ELEVEN.map((n) => CANADIAN_HIGHLANDER.deck.points?.[n])).toEqual([7, 3, 1]);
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

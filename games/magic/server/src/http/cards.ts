/*
 * The card catalog, asked by name (wave 125 §B, the contract in `docs/planning/wave125-2026-11-23.md`):
 *
 * GET /api/cards/search?q=<text>&sets=<CODE,CODE>&limit=<≤100>&tokens=1 → `{ cards: DraftCard[] }`
 *
 *   The deck builder's search: every card whose name starts with `q`, then every card whose name
 *   contains it, each group by name (`pools/catalog.ts`'s `searchCatalog`). Alchemy is never in the
 *   catalog, and no plane, scheme, token or other card no deck holds is answered. `sets` (Scryfall
 *   codes, an era's list) narrows it to the cards printed in one of them, each as that set printed it.
 *   `tokens=1` is the Library's art picker: with no era, the tokens `q` finds
 *   (`play/token-art.ts`, each `cardId` its `t:<tokenscript>`) follow the cards, at most
 *   {@link TOKEN_SHARE_MAX} and a third of the page, and the cards fill the rest.
 *
 *   With `sort=<type|mv|color|pick>` it is the builder's card list a page at a time instead
 *   (`browseCatalog`): `q` may be empty (every card), every match containing it, in that sort's
 *   order, narrowed by the builder's chips (`type=<creature|spell|land>`, `mv=<0…6>`, `colors=` some
 *   of `WUBRGMC`) and a commander's colours (`identity=` some of `WUBRG`, empty for a colourless
 *   commander's: every card whose colour identity is within them), `offset=<n>` matches in. No tokens.
 *
 * GET /api/cards/printings?name=<card name> → `{ name, printings: [{ scryfallId, set, collectorNumber, releasedAt, artist, setName }] }`
 *
 *   A card's paper printings with art, oldest first (`printingsOf`): the art picker's choices, and
 *   `printings[0]` is what "always use oldest art" means. 404 for a name the catalog does not know.
 *   A token's key (`t:<tokenscript>`) answers that token's printings, its default first, each dated by
 *   its set's day (null where the catalog cannot date the set): the earliest is its oldest art.
 *
 * POST /api/cards/named `{ names: string[], sets?: string[] }` → `{ cards: (DraftCard | null)[] }`
 *
 *   A pasted deck list's cards in one ask (`cardsNamed`), and a saved deck's faces when it opens:
 *   each name's card in the order asked, as the first of `sets` printed it when one did, else as the
 *   catalog keeps it; `null` for a name that is no deck card. At most {@link NAMED_MAX} names.
 *   A name may carry the set its own line names (`Name|SET`, `cardRef`): that card as that set
 *   printed it when it did, before `sets`. A pasted list's printings are found so.
 *
 * All three answer from memory, but a search walks every card name, and one is sent per keystroke: each
 * is limited per caller (`perCallerLimit`) like every costly act. Member-gated like every `/api` route.
 */
import express, { type Request, type Response, type Router } from 'express';
import type { RateLimitConfig } from '@wolffm/rooms-server';
import { parseBody, perCallerLimit } from '@hadoku/game-server/http/request';
import { refuse } from '@hadoku/game-server/http/room-core';
import { jsonLogger } from '@hadoku/service-kernel/log';
import { z } from 'zod';

import { COLOR_FILTERS, commandZoneFilter, MV_CAP, SORT_KEYS, TYPE_FILTERS, ZONE_SEPARATOR, type CardFilter, type ColorChip, type SortKey, type TypeFilter } from '@hadoku/deck';
import { browseCatalog, cardsNamed, printingsOf, searchCatalog, SEARCH_DEFAULT, SEARCH_MAX, type CardCatalog } from '../pools/catalog.js';
import { datedTokenPrintings, searchTokens, setDayOf, TOKEN_ART_KEY, tokenName } from '../play/token-art.js';

export interface CardsDeps {
	catalog: CardCatalog;
	/** Overrides {@link CARDS_RATE_LIMIT}; `null` is none (the e2e stacks). */
	rateLimit?: RateLimitConfig | null;
	log?: (entry: Record<string, unknown>) => void;
}

/** A burst of 60 asks, then four a second: someone typing a name, not a script walking the catalog. */
export const CARDS_RATE_LIMIT: RateLimitConfig = { capacity: 60, refillAmount: 4, refillIntervalMs: 1_000 };

/** The longest query or card name a route reads. */
const TEXT_MAX = 200;
/** The most tokens one search page holds. */
export const TOKEN_SHARE_MAX = 8;
/** The most names one `named` ask holds: a 100-card deck and its sideboard, each line its own name, with room to spare. */
export const NAMED_MAX = 250;
/** The most sets one era names. */
const SETS_MAX = 300;
const SET_CODE = /^[A-Za-z0-9]{2,8}$/;

const NamedBodySchema = z.strictObject({
	names: z.array(z.string().trim().min(1).max(TEXT_MAX), { error: `names is a list of card names, each 1 to ${TEXT_MAX} characters` }).max(NAMED_MAX, { error: `at most ${NAMED_MAX} names in one ask` }),
	sets: z.array(z.string().regex(SET_CODE), { error: 'sets is a list of set codes' }).max(SETS_MAX, { error: `at most ${SETS_MAX} sets` }).optional(),
});

/** A single query-string value, or null for an absent or repeated one. */
function one(value: unknown): string | null {
	return typeof value === 'string' ? value : null;
}

/** The furthest a browse pages in: more cards than the catalog holds. */
const OFFSET_MAX = 100_000;

/** The most cards a command zone holds: a commander and its partner, or an Oathbreaker and its signature spell. */
const ZONE_MAX = 2;

/** A browse's chips and offset from the query string, or what is wrong with them. */
function browseOf(query: Request['query'], catalog: CardCatalog): { filter: CardFilter; offset: number } | string {
	const offsetText = query.offset === undefined ? '0' : one(query.offset);
	if (offsetText === null || !/^\d+$/.test(offsetText) || Number(offsetText) > OFFSET_MAX) return `offset is a whole number from 0 to ${OFFSET_MAX}`;
	const type = query.type === undefined ? null : one(query.type);
	if (type !== null && !TYPE_FILTERS.includes(type as TypeFilter)) return `type is one of ${TYPE_FILTERS.join(', ')}, or absent`;
	if (query.type !== undefined && type === null) return 'type is one value';
	const mvText = query.mv === undefined ? null : one(query.mv);
	if (query.mv !== undefined && (mvText === null || !/^\d+$/.test(mvText) || Number(mvText) > MV_CAP)) return `mv is a whole number from 0 to ${MV_CAP}, or absent`;
	const colorsText = query.colors === undefined ? '' : one(query.colors);
	const colors = [...(colorsText ?? '')];
	if (colorsText === null || colors.some((c) => !COLOR_FILTERS.includes(c as ColorChip))) return `colors is some of ${COLOR_FILTERS.join('')}, or absent`;
	const zoneText = query.zone === undefined ? undefined : one(query.zone);
	const zoneNames = zoneText === undefined || zoneText === null ? [] : zoneText.split(ZONE_SEPARATOR);
	const zoneUsage = `zone is the command zone's 1 to ${ZONE_MAX} card names, each 1 to ${TEXT_MAX} characters, joined by ${ZONE_SEPARATOR}, or absent`;
	if (zoneText === null || zoneNames.length > ZONE_MAX || zoneNames.some((n) => n.trim() === '' || n.length > TEXT_MAX)) return zoneUsage;
	const zoneCards = cardsNamed(catalog, zoneNames, { sets: [] });
	const unknown = zoneNames.filter((_, i) => zoneCards[i] === null);
	if (unknown.length > 0) return `zone names a card this table does not know: ${unknown.join(', ')}`;
	return {
		filter: {
			colors: new Set(colors as ColorChip[]),
			type: type as TypeFilter | null,
			mv: mvText === null ? null : Number(mvText),
			...(zoneText === undefined ? {} : { commandZone: commandZoneFilter(zoneCards.flatMap((c) => (c === null ? [] : [c]))) }),
		},
		offset: Number(offsetText),
	};
}

export function attachCards(api: Router, deps: CardsDeps): void {
	const log = deps.log ?? jsonLogger('cardtable-cards');
	const cfg = deps.rateLimit === undefined ? CARDS_RATE_LIMIT : deps.rateLimit;
	const searchLimit = perCallerLimit(cfg, 'too many card searches; wait a little and try again', {
		act: 'cards-search',
		onRefused: () => log({ evt: 'cards-search-limited' }),
	});
	const namedLimit = perCallerLimit(cfg, 'too many card lookups; wait a little and try again', {
		act: 'cards-named',
		onRefused: () => log({ evt: 'cards-named-limited' }),
	});
	const printingsLimit = perCallerLimit(cfg, 'too many printing lookups; wait a little and try again', {
		act: 'cards-printings',
		onRefused: () => log({ evt: 'cards-printings-limited' }),
	});

	api.get('/cards/search', (req: Request, res: Response) => {
		const sortRaw = req.query.sort === undefined ? undefined : one(req.query.sort);
		if (sortRaw !== undefined && !SORT_KEYS.includes(sortRaw as SortKey)) return refuse(res, 400, `sort is one of ${SORT_KEYS.join(', ')}, or absent`);
		const sort = sortRaw as SortKey | undefined;
		const q = req.query.q === undefined && sort !== undefined ? '' : one(req.query.q);
		if (q === null || (sort === undefined && q.trim() === '') || q.length > TEXT_MAX) {
			return refuse(res, 400, `q is the text to search for, 1 to ${TEXT_MAX} characters (or empty, with a sort)`);
		}
		const limitRaw = req.query.limit;
		let limit: number | undefined;
		if (limitRaw !== undefined) {
			const text = one(limitRaw);
			limit = text === null || !/^\d+$/.test(text) ? NaN : Number(text);
			if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_MAX) return refuse(res, 400, `limit is a whole number from 1 to ${SEARCH_MAX}`);
		}
		let sets: string[] | undefined;
		if (req.query.sets !== undefined) {
			const text = one(req.query.sets);
			sets = text === null ? [] : text.split(',').map((s) => s.trim()).filter((s) => s !== '');
			if (text === null || sets.length > SETS_MAX || sets.some((s) => !SET_CODE.test(s))) return refuse(res, 400, `sets is a comma-separated list of at most ${SETS_MAX} set codes`);
		}
		const tokens = one(req.query.tokens);
		if (req.query.tokens !== undefined && tokens !== '1') return refuse(res, 400, 'tokens is 1, or absent');
		if (sort !== undefined) {
			if (req.query.tokens !== undefined) return refuse(res, 400, 'tokens is not with a sort');
			const browse = browseOf(req.query, deps.catalog);
			if (typeof browse === 'string') return refuse(res, 400, browse);
			if (!searchLimit(req, res)) return;
			res.json({ cards: browseCatalog(deps.catalog, q, { ...(sets === undefined ? {} : { sets }), ...(limit === undefined ? {} : { limit }), sort, ...browse }) });
			return;
		}
		if (!searchLimit(req, res)) return;
		const page = limit ?? SEARCH_DEFAULT;
		const found = tokens === '1' && (sets === undefined || sets.length === 0) ? searchTokens(q, Math.min(TOKEN_SHARE_MAX, Math.floor(page / 3))) : [];
		res.json({ cards: [...searchCatalog(deps.catalog, q, { ...(sets === undefined ? {} : { sets }), limit: page - found.length }), ...found] });
	});

	api.post('/cards/named', express.json({ limit: '64kb' }), (req: Request, res: Response) => {
		const body = parseBody(NamedBodySchema, req, res);
		if (body === null) return;
		if (!namedLimit(req, res)) return;
		res.json({ cards: cardsNamed(deps.catalog, body.names, { sets: body.sets ?? [] }) });
	});

	api.get('/cards/printings', (req: Request, res: Response) => {
		const name = one(req.query.name);
		if (name === null || name.trim() === '' || name.length > TEXT_MAX) return refuse(res, 400, `name is a card name, 1 to ${TEXT_MAX} characters`);
		if (!printingsLimit(req, res)) return;
		if (TOKEN_ART_KEY.test(name)) {
			const printings = datedTokenPrintings(name, setDayOf(deps.catalog));
			if (printings === null) return refuse(res, 404, 'no token by that key');
			res.json({ name: tokenName(name), printings });
			return;
		}
		const found = printingsOf(deps.catalog, name);
		if (found === null) return refuse(res, 404, 'no card by that name');
		res.json(found);
	});
}

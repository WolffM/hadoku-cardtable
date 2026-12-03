/*
 * The card catalog, asked by name (wave 125 §B, the contract in `docs/planning/wave125-2026-11-23.md`):
 *
 * GET /api/cards/search?q=<text>&sets=<CODE,CODE>&limit=<≤100>&tokens=<1> → `{ cards: DraftCard[] }`
 *
 *   The deck builder's search: every card whose name starts with `q`, then every card whose name
 *   contains it, each group by name (`pools/catalog.ts`'s `searchCatalog`). Alchemy is never in the
 *   catalog, and no plane, scheme, token or other card no deck holds is answered. `sets` (Scryfall
 *   codes, an era's list) narrows it to the cards printed in one of them, each as that set printed it.
 *   `tokens=1` is the one exception to that sentence and the only way to get one: it appends token
 *   ART (`t:<script>` ids from `play/art-ids.ts`) after the cards, for the art picker that has a use
 *   for them. Nothing else changes — a deck never holds a token, so an unasked search answers as
 *   above, and `sets` still excludes tokens because a token is no era's printing.
 *
 * GET /api/cards/printings?name=<card name> → `{ name, printings: [{ scryfallId, set, collectorNumber, releasedAt, artist }] }`
 *
 *   A card's paper printings with art, oldest first (`printingsOf`): the art picker's choices, and
 *   `printings[0]` is what "always use oldest art" means. 404 for a name the catalog does not know.
 *
 * POST /api/cards/named `{ names: string[], sets?: string[] }` → `{ cards: (DraftCard | null)[] }`
 *
 *   A pasted deck list's cards in one ask (`cardsNamed`), and a saved deck's faces when it opens:
 *   each name's card in the order asked, as the first of `sets` printed it when one did, else as the
 *   catalog keeps it; `null` for a name that is no deck card. At most {@link NAMED_MAX} names.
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

import { cardsNamed, printingsOf, searchCatalog, SEARCH_MAX, type CardCatalog } from '../pools/catalog.js';
import { tokenPrintings, tokenSearch } from '../play/art-ids.js';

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
/** The card search's own page size (`catalog.ts` keeps its copy private). */
const SEARCH_DEFAULT = 40;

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
		const q = one(req.query.q);
		if (q === null || q.trim() === '' || q.length > TEXT_MAX) return refuse(res, 400, `q is the text to search for, 1 to ${TEXT_MAX} characters`);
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
		if (!searchLimit(req, res)) return;
		const cap = limit ?? SEARCH_DEFAULT;
		// Tokens are OPT-IN (`tokens=1`). Without it the route answers cards only,
		// exactly as it did before this feature: the deck builder asks the same
		// route for name completion and must never see a token, and every other
		// consumer expects main's contract — "tokens and planes never". When opted
		// in and NO era narrows the search (a token is every era's), tokens take a
		// RESERVED share of the page — a third, at least one, at most eight —
		// rather than the leftovers: the cards answer with fewer results so both
		// share the page, and a full card page can never push every token off the
		// end (appending after a complete page and slicing was exactly that bug,
		// twice: once by slice, once by shortfall).
		const wantsTokens = one(req.query.tokens) === '1';
		const tokenShare = wantsTokens && (sets === undefined || sets.length === 0)
			? Math.min(Math.max(Math.floor(cap / 3), 1), 8)
			: 0;
		const cards = searchCatalog(deps.catalog, q, { ...(sets === undefined ? {} : { sets }), limit: cap - tokenShare });
		const tokens = tokenShare > 0 ? tokenSearch(q, tokenShare) : [];
		res.json({ cards: [...cards, ...tokens] });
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
		// A tokenscript (`t:b_2_2_zombie`) is asked exactly the way a card name is —
		// the same picker, the same strip — and answers from the art table's token
		// rows rather than the catalog, whose NOT_A_DECK_CARD keeps token cards out.
		// The set code on each row is the table's own (Forge's), the name given back
		// is the script itself: the picker never reads it as a card name.
		if (name.startsWith('t:')) {
			const script = name.trim().toLowerCase();
			const rows = tokenPrintings(script);
			if (rows === null || rows.length === 0) {
				res.status(404).json({ error: 'no token by that script' });
				return;
			}
			const withBare = rows[0]?.set === '' ? rows : [...rows];
			// The bare row (the table's default) first, as `printings[0]` is what
			// "always use oldest art" reads; the set variants follow in table order.
			res.json({ name: script, printings: withBare });
			return;
		}
		const found = printingsOf(deps.catalog, name);
		if (found === null) return refuse(res, 404, 'no card by that name');
		res.json(found);
	});
}

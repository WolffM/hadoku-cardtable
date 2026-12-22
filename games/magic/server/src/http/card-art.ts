/*
 * GET /api/art/<scryfallId>[/back][?size=small|large] → 302 to the image: where every card image a
 * browser draws comes from. Our own copy on `cdn.hadoku.me` when the art mirror holds one
 * (`pools/art-keys.ts`; it copies the `normal` size), Scryfall's image otherwise — so the server
 * alone decides a card's image, and repointing one is a data edit here, never a browser rebuild.
 * The redirect is cached by the browser a day: a repoint reaches a returning player within one.
 *
 * GET /api/art/<scryfallId>[/back]/artist → `{ artist: string }`, or 404 for an id nothing credits.
 * The ability chip and the deck chooser's tiles show art with no card frame around it, so Scryfall's
 * image guidelines ask that they carry the artist themselves — most of the time from the committed,
 * cube-and-library-pool table `useArtist` loads once and reads instantly (`draft/art-artists.json`,
 * built by `scripts/art/build-art-artists.ts`). That table is built to cover the bundled cube and the
 * committed `art-ids.json` rows; a CONSTRUCTED deck can name any card ever printed (e.g.
 * Dragonologist, then Betor, Kin to All — neither in any cube), and a table built to cover every
 * card a constructed deck might name would be most of Scryfall, which defeats the point of it being
 * a small, lazy, bundled chunk. So an id the committed table does not know falls back to this route,
 * which answers live from the same Scryfall corpus (`cards.jsonl`) the catalog's own daily refresh
 * already keeps current (`pools/refresh.ts`) and `build-art-artists.ts` reads offline — read once,
 * cached in memory, and re-read only when the file's own mtime moves. `AbilityChip.tsx` asks here
 * only once the committed table has answered "no" for an id, never before, and never for an id that
 * has none at all (an emblem, an effect, a token the art index gave no id to).
 *
 * GET /api/cards/art?n=<ref>&n=<ref>… → `{ art: { [ref]: { scryfallId, backs? } } }`
 *
 * The art of a card a browser knows only by its name and the set its list pins (`cardRef`:
 * `Name|SET`, or a bare name; `printingRef`'s `Name|SET|123` for the one printing a built deck chose) — a library deck's line, a basic land, a list read back from its
 * `.dck` text — decided where every other card's is (`play/art-ids.ts`), so a deck's card here is
 * the same printing the board draws it as, and the
 * browser holds no table of its own to look a name up in. `backs` names the faces drawn as the
 * card's back image (`<id>#back`). A name with no art is left out. Member-gated like every `/api`
 * route; a lookup in memory, so it needs no per-caller limit beyond the cap on names.
 *
 * `&mine=<ref>` asks for a card of a deck the CALLER plays, and answers beside `art` as
 * `mine: { [ref]: … }`: the printing their own art rules draw it as (their pick, then "always use
 * oldest art": `play/art-pins.ts`'s `ruledPrinting`, the reading a match's start makes), else the
 * printing the ref names, else the card's default. What the deck builder, a deck's tile and its
 * peek draw a line its deck chose no printing for as, so the deck on screen is the deck the match
 * will draw. A caller with no account, or no rules, gets the ref's own printing.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Request, Response, Router } from 'express';
import { refuse } from '@hadoku/game-server/http/room-core';
import { corpusDir } from '@hadoku/carddata/corpus-dir';
import { BACK_FACE, cdnUrlFor, ownTokenArt, parseCardRef, resolveArtUrl, SCRYFALL_ID_PATTERN, type ArtImageSize, type ArtManifestFile } from '@hadoku/carddata/art';

import type { ArtKeys } from '../pools/art-keys.js';
import type { CatalogLike } from '../pools/catalog.js';
import type { ArtIds } from '../play/art-ids.js';
import artManifest from '../play/art-manifest.json' with { type: 'json' };
import { ruledPrinting } from '../play/art-pins.js';
import type { ArtRules } from '../users/index.js';

/** The most cards one request answers: a 75 has fewer distinct ones. */
const MAX_NAMES = 200;

const SIZES: readonly ArtImageSize[] = ['small', 'normal', 'large'];

/** One `cards.jsonl` line, narrowed to what an artist is decided from — the same shape `scripts/art/build-art-artists.ts` reads. */
interface CorpusPrinting {
	id?: unknown;
	artist?: unknown;
	card_faces?: readonly { artist?: unknown }[];
}

/** A face's artist: its own when the faces were drawn by different hands, else the card's — `scripts/art/build-art-artists.ts`'s `artistOf`, the only other reader of this field. */
function artistOfPrinting(printing: CorpusPrinting, back: boolean): string | null {
	const face = printing.card_faces?.[back ? 1 : 0]?.artist;
	const artist = typeof face === 'string' ? face : typeof printing.artist === 'string' ? printing.artist : undefined;
	return artist ?? null;
}

interface ArtistIndexState {
	readonly mtimeMs: number;
	readonly byId: ReadonlyMap<string, string>;
}

let artistIndexState: ArtistIndexState | null = null;
let artistIndexLoading: Promise<ArtistIndexState> | null = null;

/** Read `cards.jsonl` once into an id → artist map (front and `<id>#back` keys), reusing the cached one while the file's mtime has not moved. */
async function loadArtistIndex(cardsPath: string): Promise<ArtistIndexState> {
	const mtimeMs = (await stat(cardsPath)).mtimeMs;
	if (artistIndexState !== null && artistIndexState.mtimeMs === mtimeMs) return artistIndexState;
	const byId = new Map<string, string>();
	const lines = createInterface({ input: createReadStream(cardsPath, { encoding: 'utf8' }), crlfDelay: Infinity });
	for await (const line of lines) {
		if (line.length === 0) continue;
		let printing: CorpusPrinting;
		try {
			printing = JSON.parse(line) as CorpusPrinting;
		} catch {
			continue;
		}
		if (typeof printing.id !== 'string') continue;
		const front = artistOfPrinting(printing, false);
		if (front !== null) byId.set(printing.id, front);
		const back = artistOfPrinting(printing, true);
		if (back !== null) byId.set(`${printing.id}${BACK_FACE}`, back);
	}
	const state: ArtistIndexState = { mtimeMs, byId };
	artistIndexState = state;
	return state;
}

/** The artist of `id` (an art id: a Scryfall id, or one carrying {@link BACK_FACE}), from the live corpus; `undefined` for an id the corpus has no printing of. `corpus` is the directory holding `cards.jsonl` — a test's own fixture, never the host's (`corpusDir()` in production). */
async function liveArtist(id: string, corpus: string): Promise<string | undefined> {
	let state: ArtistIndexState;
	try {
		artistIndexLoading ??= loadArtistIndex(join(corpus, 'cards.jsonl')).finally(() => {
			artistIndexLoading = null;
		});
		state = await artistIndexLoading;
	} catch {
		artistIndexLoading = null;
		return undefined;
	}
	return state.byId.get(id);
}

/** The ids of our own token art (`art-manifest.json`'s `token` rows): Scryfall has no image of any size for them. */
const OWN_TOKEN_IDS = new Set(ownTokenArt((artManifest as ArtManifestFile).entries).values());

/**
 * Where `/api/art/<id>` sends a browser: our copy of the image, else Scryfall's; null for an id that is
 * no card's. The mirror copies the `normal` size only, so another size is Scryfall's, except for our own
 * token art, which exists in one size and is that at every size asked.
 */
export function artLocation(scryfallId: string, size: ArtImageSize, keys: ArtKeys, ownIds: ReadonlySet<string> = OWN_TOKEN_IDS): string | null {
	const key = size === 'normal' || ownIds.has(scryfallId) ? keys.keyFor(scryfallId) : undefined;
	return key === undefined ? resolveArtUrl(scryfallId, {}, { size }) : cdnUrlFor(key);
}

export interface CardArtDeps {
	art: ArtIds;
	keys: ArtKeys;
	corpusDir?: () => string;
	/** The caller's art rules and the catalog their picks are checked against: what `mine=` is answered from. Absent: `mine=` answers each card's default. */
	own?: { catalog: CatalogLike; rules: (req: Request) => Promise<ArtRules | undefined> };
}

export function attachCardArt(api: Router, deps: CardArtDeps): void {
	const corpus = deps.corpusDir ?? corpusDir;
	const image = (back: boolean) => (req: Request, res: Response) => {
		const id = String(req.params.id ?? '');
		const size = (typeof req.query.size === 'string' ? req.query.size : 'normal') as ArtImageSize;
		const location = SCRYFALL_ID_PATTERN.test(id) && SIZES.includes(size) ? artLocation(back ? `${id}${BACK_FACE}` : id, size, deps.keys) : null;
		if (location === null) {
			res.status(404).end();
			return;
		}
		res.set('Cache-Control', 'private, max-age=86400').redirect(302, location);
	};
	api.get('/art/:id', image(false));
	api.get('/art/:id/back', image(true));

	const artist = (back: boolean) => (req: Request, res: Response) => {
		const id = String(req.params.id ?? '');
		if (!SCRYFALL_ID_PATTERN.test(id)) {
			res.status(404).end();
			return;
		}
		void liveArtist(back ? `${id}${BACK_FACE}` : id, corpus())
			.then((found) => {
				if (found === undefined) {
					res.status(404).end();
					return;
				}
				res.set('Cache-Control', 'public, max-age=86400').json({ artist: found });
			})
			.catch(() => res.status(404).end());
	};
	api.get('/art/:id/artist', artist(false));
	api.get('/art/:id/back/artist', artist(true));

	api.get('/cards/art', (req: Request, res: Response) => {
		const names = [req.query.n].flat().filter((n): n is string => typeof n === 'string' && n.trim() !== '');
		const mine = [req.query.mine].flat().filter((n): n is string => typeof n === 'string' && n.trim() !== '');
		if (names.length + mine.length > MAX_NAMES) return refuse(res, 400, `at most ${MAX_NAMES} names`);
		const art = namedArt(names, deps.art);
		if (mine.length === 0) {
			res.json({ art });
			return;
		}
		const own = deps.own;
		void (own === undefined ? Promise.resolve(undefined) : own.rules(req).catch(() => undefined)).then((rules) => {
			res.json({ art, mine: ownArt(mine, deps.art, rules === undefined || own === undefined ? null : (name) => ruledPrinting(rules, own.catalog, name)) });
		});
	});
}

/**
 * Each card ref's art as its owner's rules draw it (`ruled`, by name; null: no rules), else the
 * printing the ref names, else its default: what a match draws a line of a deck that chose no
 * printing for it as. Keyed by what was asked; a ref with no art is left out.
 */
export function ownArt(refs: Iterable<string>, art: ArtIds, ruled: ((name: string) => string | undefined) | null): Record<string, { scryfallId: string; backs?: string[] }> {
	const out: Record<string, { scryfallId: string; backs?: string[] }> = {};
	for (const ref of new Set(refs)) {
		const { name, set, collector } = parseCardRef(ref);
		const scryfallId = ruled?.(name) ?? art.card(name, set, collector)?.scryfallId;
		if (scryfallId === undefined) continue;
		const backs = art.backs(name, set);
		out[ref] = { scryfallId, ...(backs.length === 0 ? {} : { backs }) };
	}
	return out;
}

/** Each card ref's art, and the faces drawn as its back image; a ref with none is left out. */
export function namedArt(refs: Iterable<string>, art: ArtIds): Record<string, { scryfallId: string; backs?: string[] }> {
	const out: Record<string, { scryfallId: string; backs?: string[] }> = {};
	for (const ref of new Set(refs)) {
		const { name, set, collector } = parseCardRef(ref);
		const found = art.card(name, set, collector);
		if (found === undefined) continue;
		const backs = art.backs(name, set);
		out[ref] = { ...found, ...(backs.length === 0 ? {} : { backs }) };
	}
	return out;
}

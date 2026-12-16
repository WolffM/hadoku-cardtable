/*
 * Token art a player can pick: the Library's picker finds a token by its name or type
 * (`GET /api/cards/search?tokens=1`), opens its printings (`GET /api/cards/printings?name=t:<script>`),
 * and a pick is kept with the player's art rules (`PUT /api/me/art`'s `tokenPicks`). At match start
 * `art-pins.ts` turns the picks into the seat's pins, and `art-ids.ts` draws the seat's tokens by them.
 *
 * A token is named by its tokenscript, `t:<script>` ({@link TOKEN_ART_KEY}), never by its name:
 * Forge calls a deathtouch and a lifelink Wurm both "Phyrexian Wurm Token", and a token's `ImageKey`
 * names its script (`t:c_3_3_a_phyrexian_wurm_deathtouch|2XM|29|1`). Its printings are the art
 * table's own rows for that script (`art-ids.json`, `t:<script>` then `t:<script>|<SET>`), indexed
 * once by script when this module loads. Its words (name, type line, P/T) are the tokenscript's, from
 * `token-index.json` (`scripts/art/build-token-index.ts`); a token with no art row is not offered.
 *
 * A match carries only the token pins it can draw: a token one of its decks' cards makes, as
 * `related.json` lists them (Forge's own `TokenScript$` lines, then Scryfall's `all_parts`).
 */
import { SCRYFALL_ID_PATTERN } from '@hadoku/carddata/art';
import { parseDck } from '@hadoku/carddata/dck';
import { toScryfallSetCode } from '@hadoku/carddata/set-codes';
import type { DraftCard } from '@hadoku/shared';

import { setReleasedAt, type CatalogLike } from '../pools/catalog.js';

import table from './art-ids.json' with { type: 'json' };
import tokenIndex from './token-index.json' with { type: 'json' };
import related from '../../../ui/src/draft/related.json' with { type: 'json' };

/** A token's key: `t:` and its tokenscript's file name. What a token pick is stored under, and a token pin. */
export const TOKEN_ART_KEY = /^t:[a-z0-9_]{1,120}$/;

/** One printing of a token, as the picker's strip draws it (`pools/catalog.ts`'s `CardPrinting`). */
export interface TokenPrinting {
	scryfallId: string;
	/** The art table's set code (Forge's); empty for a default row no set row shares. */
	set: string;
	collectorNumber: string;
	/** The day its set was released, where a caller dated it ({@link datedTokenPrintings}); a token's row carries none. */
	releasedAt: string | null;
	artist: null;
	/** A token's set is Forge's code, which the catalog's Scryfall names do not key. */
	setName: null;
}

/** Each token's printings, by its key: its default row first, then its set rows in table order. */
const PRINTINGS: ReadonlyMap<string, readonly TokenPrinting[]> = (() => {
	const bare = new Map<string, string>();
	const bySet = new Map<string, { scryfallId: string; set: string }[]>();
	for (const [row, id] of Object.entries((table as { ids: Record<string, string> }).ids)) {
		if (!row.startsWith('t:') || !SCRYFALL_ID_PATTERN.test(id)) continue;
		const bar = row.indexOf('|');
		if (bar < 0) bare.set(row, id);
		else {
			const key = row.slice(0, bar);
			const rows = bySet.get(key) ?? [];
			rows.push({ scryfallId: id, set: row.slice(bar + 1) });
			bySet.set(key, rows);
		}
	}
	const out = new Map<string, TokenPrinting[]>();
	for (const key of new Set([...bare.keys(), ...bySet.keys()])) {
		const sets = bySet.get(key) ?? [];
		const first = bare.get(key) ?? sets[0]!.scryfallId;
		const rows = [{ scryfallId: first, set: sets.find((s) => s.scryfallId === first)?.set ?? '' }, ...sets.filter((s) => s.scryfallId !== first)];
		const seen = new Set<string>();
		out.set(
			key,
			rows.filter((r) => !seen.has(r.scryfallId) && seen.add(r.scryfallId)).map((r) => ({ ...r, collectorNumber: '', releasedAt: null, artist: null, setName: null })),
		);
	}
	return out;
})();

interface Token {
	key: string;
	name: string;
	typeLine: string;
	pt: string | undefined;
	lowerName: string;
	lowerType: string;
}

/** Every token with art, by name. */
const TOKENS: readonly Token[] = Object.entries((tokenIndex as { tokens: Record<string, string[]> }).tokens)
	.map(([script, [name, typeLine, pt]]) => ({ key: `t:${script}`, name, typeLine, pt, lowerName: name.toLowerCase(), lowerType: typeLine.toLowerCase() }))
	.filter((t) => PRINTINGS.has(t.key))
	.sort((a, b) => (a.lowerName === b.lowerName ? (a.key < b.key ? -1 : 1) : a.lowerName < b.lowerName ? -1 : 1));
const BY_KEY = new Map(TOKENS.map((t) => [t.key, t]));

/** A token's printings, its default first; null for a key that is no token with art. */
export function tokenPrintings(key: string): readonly TokenPrinting[] | null {
	return BY_KEY.has(key) ? PRINTINGS.get(key)! : null;
}

/** {@link tokenPrintings}, each dated by its set's day: what the picker's strip marks the oldest from. */
export function datedTokenPrintings(key: string, dayOf: SetDay): TokenPrinting[] | null {
	return tokenPrintings(key)?.map((p) => ({ ...p, releasedAt: p.set === '' ? null : dayOf(p.set) })) ?? null;
}

/** Whether `scryfallId` is one of the printings of the token `key` names. */
export function isTokenPrinting(key: string, scryfallId: string): boolean {
	return tokenPrintings(key)?.some((p) => p.scryfallId === scryfallId) ?? false;
}

/** A token's name, as its tokenscript gives it without " Token"; undefined for a key that is no token with art. */
export function tokenName(key: string): string | undefined {
	return BY_KEY.get(key)?.name;
}

/** A token as a card the picker's grid draws: its key as its `cardId`, its default printing as its art. */
function tokenCard(t: Token): DraftCard {
	const [power, toughness] = t.pt?.split('/') ?? [];
	return {
		cardId: t.key,
		scryfallId: PRINTINGS.get(t.key)![0]!.scryfallId,
		name: t.name,
		manaCost: [],
		manaValue: 0,
		colors: [],
		typeLine: t.typeLine,
		oracleText: '',
		...(power === undefined || toughness === undefined ? {} : { power, toughness }),
		setCode: '',
		collectorNumber: '',
		rarity: 'common',
	};
}

/**
 * The tokens `query` finds, at most `limit`: those whose name starts with it, then those whose name
 * holds it, then those whose type line does ("zombie" finds a Zombie Army; "treasure" a Treasure).
 * Case-insensitive, each group by name.
 */
export function searchTokens(query: string, limit: number): DraftCard[] {
	const q = query.trim().toLowerCase();
	if (q === '' || limit < 1) return [];
	const groups: Token[][] = [[], [], []];
	for (const t of TOKENS) {
		const at = t.lowerName.indexOf(q);
		if (at === 0) groups[0]!.push(t);
		else if (at > 0) groups[1]!.push(t);
		else if (t.lowerType.includes(q)) groups[2]!.push(t);
	}
	return groups.flat().slice(0, limit).map(tokenCard);
}

const RELATED = related as unknown as { parts: { name: string; kind: string }[]; cards: Record<string, number[]> };

/** The names (lower case) of the tokens these decks' cards make, as `related.json` lists them. */
export function tokensMadeBy(decks: readonly (string | null)[]): Set<string> {
	const out = new Set<string>();
	for (const deck of decks) {
		if (deck === null) continue;
		for (const entries of parseDck(deck).sections.values()) {
			for (const { card } of entries) {
				for (const i of RELATED.cards[card.name.split(' // ')[0]!] ?? []) {
					const part = RELATED.parts[i];
					if (part?.kind === 'token') out.add(part.name.toLowerCase());
				}
			}
		}
	}
	return out;
}

/** The day a set (Forge's code, as a token's printing names it) was released, or null: what "oldest" is read from. */
export type SetDay = (set: string) => string | null;

/** {@link SetDay} over the card catalog: the day the set's first card was released there. */
export function setDayOf(catalog: CatalogLike): SetDay {
	return (set) => setReleasedAt(catalog, toScryfallSetCode(set) ?? set);
}

/**
 * A token's oldest printing: the one whose set was released first. A token's rows carry no date of
 * their own, so its set's day stands for it; a printing with no set, or a set `dayOf` cannot date,
 * is never the oldest. Undefined when no printing can be dated.
 */
export function oldestTokenPrinting(key: string, dayOf: SetDay): TokenPrinting | undefined {
	let oldest: { printing: TokenPrinting; day: string } | undefined;
	for (const printing of datedTokenPrintings(key, dayOf) ?? []) {
		const day = printing.releasedAt;
		if (day !== null && (oldest === undefined || day < oldest.day)) oldest = { printing, day };
	}
	return oldest?.printing;
}

/**
 * The token pins a seat draws from its player's rules, for the tokens whose name is in `made`
 * ({@link tokensMadeBy} over the match's decks): the player's pick of a token with art, when it is
 * one of that token's printings; else, under "always use oldest art" (`oldest`, a set's day), its
 * oldest printing. A token has no deck line, so nothing else decides it.
 */
export function tokenPins(picks: Readonly<Record<string, string>>, made: ReadonlySet<string>, oldest: SetDay | null = null): Record<string, string> {
	const pins: Record<string, string> = {};
	for (const t of TOKENS) {
		if (!made.has(t.lowerName)) continue;
		const pick = picks[t.key];
		const id = pick !== undefined && isTokenPrinting(t.key, pick) ? pick : oldest === null ? undefined : oldestTokenPrinting(t.key, oldest)?.scryfallId;
		if (id !== undefined) pins[t.key] = id;
	}
	return pins;
}

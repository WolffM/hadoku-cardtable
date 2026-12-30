/*
 * The tokenscripts a card makes (`t:<script>`), by the card's name: what a match's art preload
 * (`art.ts`) warms for its tokens, so a token enters the battlefield with its art on the first frame
 * instead of its text tile first (operator, 2026-12-30: *"it's ugly when we show the artless token
 * for a fraction of a second"*).
 *
 * `related.json` names a card's tokens by name and art id, never by script (`scripts/art/build-related.ts`),
 * and a name alone is no script: Forge has 35 Elementals. So a token is found by its art id first —
 * the id `build-related.ts` took from a `t:<script>` row of `art-ids.json` — and only a token whose id
 * no row names (one Scryfall's `all_parts` added, or one nobody printed) is found by its name, and
 * then only while the name is narrow enough ({@link NAME_MATCH_LIMIT}) to be worth warming whole.
 */
import table from './art-ids.json' with { type: 'json' };
import tokenIndex from './token-index.json' with { type: 'json' };
import related from '../../../ui/src/draft/related.json' with { type: 'json' };

/** A token found only by its name is warmed under every script of that name, up to this many; past it, none. */
export const NAME_MATCH_LIMIT = 5;

const RELATED = related as unknown as { parts: { id?: string; name: string; kind: string }[]; cards: Record<string, number[]> };

/** Every `t:<script>` row's art id → the scripts it draws, bare rows and set rows alike. */
const SCRIPTS_BY_ID: ReadonlyMap<string, readonly string[]> = (() => {
	const out = new Map<string, string[]>();
	for (const [row, id] of Object.entries((table as { ids: Record<string, string> }).ids)) {
		if (!row.startsWith('t:')) continue;
		const key = row.split('|')[0]!;
		const keys = out.get(id) ?? [];
		if (!keys.includes(key)) keys.push(key);
		out.set(id, keys);
	}
	return out;
})();

/** Every tokenscript, by its name in lower case, art or none: a token nobody printed is drawn by our own art. */
const SCRIPTS_BY_NAME: ReadonlyMap<string, readonly string[]> = (() => {
	const out = new Map<string, string[]>();
	for (const [script, [name]] of Object.entries((tokenIndex as { tokens: Record<string, string[]> }).tokens)) {
		const lower = name!.toLowerCase();
		out.set(lower, [...(out.get(lower) ?? []), `t:${script}`]);
	}
	return out;
})();

/** The tokenscripts (`t:<script>`) the card named `name` makes, by its front face's name; empty for a card that makes none. */
export function tokenKeysMadeBy(name: string): string[] {
	const keys = new Set<string>();
	for (const i of RELATED.cards[name.split(' // ')[0]!] ?? []) {
		const part = RELATED.parts[i];
		if (part?.kind !== 'token') continue;
		const byId = part.id === undefined ? undefined : SCRIPTS_BY_ID.get(part.id);
		const byName = SCRIPTS_BY_NAME.get(part.name.toLowerCase()) ?? [];
		for (const key of byId ?? (byName.length <= NAME_MATCH_LIMIT ? byName : [])) keys.add(key);
	}
	return [...keys];
}

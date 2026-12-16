/*
 * A seat's art pins: which printing each of its cards is drawn as, decided once at match start from
 * its player's art rules (`users/document.ts`'s `art`: a hand pick per card name, and "always use
 * oldest art"), and written into the match spec (`ForgeSeatSpec.artPins`) so the recording's header
 * carries them and a replay draws what the match drew. `art-ids.ts` reads them for the faces each
 * seat OWNS; the operator's order of 2026-12-14 and rulings of 12-15
 * (`docs/planning/deckbuilding-formats-plan.md` §4):
 *
 *   1. a drafted or cube deck: its drafted printing, for good (not only while its tournament runs):
 *      the seat gets no card pins. A copy of one is a built deck, and follows the rest;
 *   2. the deck's own choice: a line that names a set, in a deck whose lines name one only where its
 *      builder chose it (`@hadoku/carddata/dck`'s `choosesPrintings`): no pin, the line decides
 *      (`art-ids.ts` draws a deck's card as its line names it);
 *   3. otherwise the player's hand pick for the card;
 *   4. then "always use oldest art", when on: the card's oldest paper printing (`printingsOf`'s first);
 *   5. then the default printing (no pin: `art-ids.ts` decides as it always did).
 *
 * A deck that does not say its printings were chosen (a library list, the Gauntlet's, a precon, a
 * deck saved before the key) names a set on every line, chosen by nobody: the player's rules apply
 * to every card of it, as they did before decks chose.
 *
 * A pick is honoured only when it IS a printing of that card (`printingsOf`), so a document can
 * never draw one card as another's picture. An AI seat, a seat with no player or no deck, a player
 * with no rules: no pins.
 *
 * A token has no deck line, so its player's rules alone decide it (`token-art.ts`'s `tokenPins`): the
 * pick (`tokenPicks`, keyed `t:<script>`), checked against that token's own printings, then under
 * "oldest" the printing whose set was released first. Only for a token one of the match's decks
 * makes, so a match and its recording carry the pins it can draw and none of the rest. A drafted
 * deck's seat pins none, as it pins no card.
 *
 * It never delays a start. The documents are read in-process off local disk (`UserStore.get`) while
 * the JVM boots; {@link pinArtAtStart} gives the read {@link ART_PINS_BUDGET_MS}, and a document that
 * fails or is not read by then is default art for that seat, logged once. Pins that arrive after
 * the first face was drawn are dropped too (`art-ids.ts`'s seal), so a board never changes its art
 * mid-game.
 */
import { choosesPrintings, parseDck } from '@hadoku/carddata/dck';
import type { JsonLog } from '@hadoku/service-kernel/log';

import { printingsOf, type CatalogLike } from '../pools/catalog.js';
import type { ArtRules, MagicUserStore } from '../users/index.js';
import { normaliseName } from '@hadoku/carddata';
import { artPinKey, artPinsSealed } from './art-ids.js';
import { setDayOf, tokenPins, tokensMadeBy } from './token-art.js';
import type { ArtPins, ForgeSeatSpec } from './forge-spec.js';

/** One seat, as the start path knows it. */
export interface ArtPinSeat {
	/** The seated player's account, or null for the AI and an unheld seat. */
	userId: string | null;
	/** Its `.dck` text, or null for a random precon. */
	deck: string | null;
	/** A drafted or cube deck: its drafted printings are locked, during its tournament and after. */
	locked: boolean;
}

/** A person's art rules, read in-process (`UserStore.get(userId)` then `.art`); undefined when they have none. */
export type ArtRulesReader = (userId: string) => Promise<ArtRules | undefined>;

/** The reader over the per-person store (`magicUserStore()` in the server): a person's `art`, read in-process. */
export function artRulesOf(store: Pick<MagicUserStore, 'get'>): ArtRulesReader {
	return async (userId) => (await store.get(userId)).art;
}

export interface ArtPinsDeps {
	read: ArtRulesReader;
	catalog: CatalogLike | null;
	/** How long a document may take before its seat starts with default art. Default {@link ART_PINS_BUDGET_MS}. */
	budgetMs?: number;
	log?: JsonLog;
	now?: () => number;
}

/**
 * The read's whole allowance. Far under a JVM's boot (seconds: the window between a match's start
 * and its first face), and far over a local JSON read (well under a millisecond each; the report
 * that landed this has the measured p50/p95).
 */
export const ART_PINS_BUDGET_MS = 1_000;

const TIMED_OUT = Symbol('timed-out');

/**
 * The printing a player's rules draw a card of theirs as, by its name alone (steps 3 and 4 of the
 * header's order): their hand pick when it is a printing of that card, else its oldest paper printing
 * under "always use oldest art". Undefined: the rules say nothing, and the default printing stands.
 * The one reading of the rules: a match's pins and the menus' lookup (`http/card-art.ts`) both ask it.
 */
export function ruledPrinting(rules: ArtRules, catalog: CatalogLike, name: string): string | undefined {
	const printings = printingsOf(catalog, name)?.printings;
	if (printings === undefined || printings.length === 0) return undefined;
	const pick = rules.picks[artPinKey(catalog, name)] ?? rules.picks[normaliseName(name)];
	const picked = pick === undefined ? undefined : printings.find((p) => p.scryfallId === pick);
	return picked?.scryfallId ?? (rules.oldest ? printings[0]!.scryfallId : undefined);
}

/** What a deck's lines say of each card name, once each: whether a line names its set. */
function deckNames(deck: string): { chosen: boolean; names: Map<string, { set: boolean }> } {
	const file = parseDck(deck);
	const names = new Map<string, { set: boolean }>();
	for (const entries of file.sections.values()) {
		for (const { card } of entries) names.set(card.name, { set: (names.get(card.name)?.set ?? false) || card.set !== null });
	}
	return { chosen: choosesPrintings(file), names };
}

/**
 * One seat's pins from its player's rules, in the order of the header, then its tokens' for those in
 * `made` (the names of the tokens the match's decks make, `tokensMadeBy`); undefined when nothing is
 * pinned.
 */
export function pinsFor(deck: string, rules: ArtRules, catalog: CatalogLike | null, made: ReadonlySet<string> = tokensMadeBy([deck])): ArtPins | undefined {
	if (catalog === null) return undefined;
	const pins: Record<string, string> = tokenPins(rules.tokenPicks ?? {}, made, rules.oldest ? setDayOf(catalog) : null);
	const { chosen, names } = deckNames(deck);
	for (const [name, line] of names) {
		if (chosen && line.set) continue;
		const key = artPinKey(catalog, name);
		if (key in pins) continue;
		const id = ruledPrinting(rules, catalog, name);
		if (id !== undefined) pins[key] = id;
	}
	return Object.keys(pins).length === 0 ? undefined : pins;
}

/** Each seat's pins, by seat; a seat whose document fails or is not read within the budget gets none, logged once. */
export async function resolveArtPins(seats: readonly ArtPinSeat[], deps: ArtPinsDeps): Promise<(ArtPins | undefined)[]> {
	const log = deps.log ?? (() => undefined);
	const budget = deps.budgetMs ?? ART_PINS_BUDGET_MS;
	// Any seat's card can make a token another seat owns (Beast Within): every deck counts.
	const made = tokensMadeBy(seats.map((s) => s.deck));
	let timer: NodeJS.Timeout | undefined;
	const deadline = new Promise<typeof TIMED_OUT>((done) => {
		timer = setTimeout(() => done(TIMED_OUT), budget);
		timer.unref();
	});
	try {
		return await Promise.all(
			seats.map(async (seat, at): Promise<ArtPins | undefined> => {
				if (seat.locked || seat.userId === null || seat.deck === null) return undefined;
				let rules: ArtRules | undefined | typeof TIMED_OUT;
				try {
					rules = await Promise.race([deps.read(seat.userId), deadline]);
				} catch (err) {
					log({ evt: 'art-pins-default', seat: at, reason: 'unreadable', detail: (err as Error).message });
					return undefined;
				}
				if (rules === TIMED_OUT) {
					log({ evt: 'art-pins-default', seat: at, reason: 'timeout', budgetMs: budget });
					return undefined;
				}
				return rules === undefined ? undefined : pinsFor(seat.deck, rules, deps.catalog, made);
			}),
		);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Write each seat's pins into the spec's own seats, in place, unless a face has been drawn from them
 * already (then nothing is written and the match keeps its default art). True when written.
 */
export function applyArtPins(seats: ForgeSeatSpec[], pins: readonly (ArtPins | undefined)[]): boolean {
	if (artPinsSealed(seats)) return false;
	for (const [at, seat] of seats.entries()) {
		const own = pins[at];
		if (own !== undefined) seat.artPins = own;
	}
	return true;
}

/**
 * The start path's one call: resolve the seats' pins and write them into `spec`, while the JVM
 * boots. Never throws and never awaited by a start. Logs how long it took, and whether it came in
 * before the first face.
 */
export async function pinArtAtStart(matchId: string, spec: { seats: ForgeSeatSpec[] }, seats: readonly ArtPinSeat[], deps: ArtPinsDeps): Promise<void> {
	const log = deps.log ?? (() => undefined);
	const now = deps.now ?? (() => performance.now());
	const started = now();
	try {
		const pins = await resolveArtPins(seats, deps);
		const pinned = pins.map((p) => (p === undefined ? 0 : Object.keys(p).length));
		if (pinned.every((count) => count === 0)) return;
		const applied = applyArtPins(spec.seats, pins);
		log({ evt: applied ? 'art-pins' : 'art-pins-late', matchId, pinned, ms: Math.round((now() - started) * 100) / 100 });
	} catch (err) {
		log({ evt: 'art-pins-failed', matchId, detail: (err as Error).message });
	}
}

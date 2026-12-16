/**
 * A seat's art pins (`art-pins.ts`): the settled order (a tournament-locked drafted deck → its own
 * printing; else a hand pick → "always oldest" → the default), resolved from documents in the real
 * per-person store on a temp dir and a real catalog file `build-catalog` wrote from Scryfall-shaped
 * cards, and what the match's art then draws (`art-ids.ts`), owner by owner.
 */

import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDirs } from '@hadoku/game-server/temp-dirs.testing';
import { buildCardIndex, buildCatalog, normaliseName, type GameplayCard } from '@hadoku/carddata';

import { loadCardCatalog, type CardCatalog } from '../pools/catalog.ts';
import { createMagicUserStore, type MagicUserStore } from '../users/index.ts';
import { artPinKey, createArtIds } from './art-ids.ts';
import { applyArtPins, artRulesOf, pinArtAtStart, resolveArtPins, type ArtPinSeat, type ArtRulesReader } from './art-pins.ts';
import type { HostEvents, MatchHost, MatchHostFactory } from '@hadoku/game-server/play/match-host';
import { ACTIONS_SUFFIX, PUBLIC_SUFFIX } from '@hadoku/game-server/play/recording/retention';
import type { BridgeCommand, BridgeLine } from './bridge-protocol.ts';
import type { ForgeMatchSpec, ForgeSeatSpec } from './forge-spec.ts';
import { createRecorder } from './recording/recorder.ts';
import { oldestTokenPrinting, setDayOf, tokenPrintings } from './token-art.ts';
import { toScryfallSetCode } from '@hadoku/carddata/set-codes';

const tempDir = tempDirs('art-pins-test-');

let n = 0;
function card(name: string, set: string, collector: string, releasedAt: string, extra: Record<string, unknown> = {}): GameplayCard & { id: string } {
	n += 1;
	return {
		id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
		name, lang: 'en', layout: 'normal', set, set_name: set, set_type: 'expansion', collector_number: collector, released_at: releasedAt,
		type_line: 'Instant', oracle_text: '', mana_cost: '{R}', cmc: 1, colors: ['R'], rarity: 'common', games: ['paper'], artist: 'Someone',
		...extra,
	} as GameplayCard & { id: string };
}

const BOLT_M10 = card('Lightning Bolt', 'm10', '146', '2009-07-17');
const BOLT_LEA = card('Lightning Bolt', 'lea', '161', '1993-08-05');
const BOLT_M11 = card('Lightning Bolt', 'm11', '149', '2010-07-16');
const SHOCK_M10 = card('Shock', 'm10', '158', '2009-07-17');
const SHOCK_10E = card('Shock', '10e', '237', '2007-07-13');
const DELVER_ISD = card('Delver of Secrets // Insectile Aberration', 'isd', '51', '2011-09-30', {
	layout: 'transform', type_line: 'Creature — Human Wizard // Creature — Human Insect',
	card_faces: [{ name: 'Delver of Secrets', type_line: 'Creature — Human Wizard', mana_cost: '{U}' }, { name: 'Insectile Aberration', type_line: 'Creature — Human Insect', mana_cost: '' }],
});
const DELVER_MID = card('Delver of Secrets // Insectile Aberration', 'mid', '47', '2021-09-24', { layout: 'transform', type_line: DELVER_ISD.type_line, card_faces: DELVER_ISD.card_faces });

async function catalogOf(cards: readonly GameplayCard[]): Promise<CardCatalog> {
	const path = join(await tempDir(), 'cards.json');
	await writeFile(path, JSON.stringify(buildCatalog(buildCardIndex(cards))));
	return loadCardCatalog(path);
}

const DECK = '[main]\n4 Lightning Bolt|M10\n4 Shock|M10\n4 Delver of Secrets|ISD\n';

async function setup() {
	const catalog = await catalogOf([BOLT_M10, BOLT_LEA, BOLT_M11, SHOCK_M10, SHOCK_10E, DELVER_ISD, DELVER_MID]);
	const store: MagicUserStore = createMagicUserStore(join(await tempDir(), 'users'), () => undefined);
	const read = artRulesOf(store);
	return { catalog, store, read };
}

/** Bolt as the match draws it with no pins at all (the committed table's `Lightning Bolt|M10` row). */
function defaultBolt(catalog: CardCatalog): string {
	const id = createArtIds(catalog, [DECK, DECK]).face({ name: 'Lightning Bolt', set: 'M10' })?.scryfallId;
	expect(id).toBeDefined();
	expect(id).not.toBe(BOLT_LEA.id);
	return id!;
}

const seat = (userId: string | null, locked = false, deck: string | null = DECK): ArtPinSeat => ({ userId, deck, locked });

describe('resolving a seat\'s pins: the settled order', () => {
	it('a hand pick beats "always oldest"; oldest covers every card the player did not pick', async () => {
		const { catalog, store, read } = await setup();
		await store.update('alice', (doc) => {
			doc.art = { oldest: true, picks: { 'lightning bolt': BOLT_M11.id } };
		});
		const [pins] = await resolveArtPins([seat('alice')], { read, catalog });
		expect(pins).toEqual({
			'lightning bolt': BOLT_M11.id,
			shock: SHOCK_10E.id,
			'delver of secrets // insectile aberration': DELVER_ISD.id,
		});
	});

	it('a pick alone, with oldest off: only the picked card is pinned', async () => {
		const { catalog, store, read } = await setup();
		await store.update('alice', (doc) => {
			doc.art = { oldest: false, picks: { 'lightning bolt': BOLT_LEA.id } };
		});
		expect(await resolveArtPins([seat('alice')], { read, catalog })).toEqual([{ 'lightning bolt': BOLT_LEA.id }]);
	});

	it('a drafted deck ignores both the pick and oldest', async () => {
		const { catalog, store, read } = await setup();
		await store.update('alice', (doc) => {
			doc.art = { oldest: true, picks: { 'lightning bolt': BOLT_LEA.id } };
		});
		expect(await resolveArtPins([seat('alice', true)], { read, catalog })).toEqual([undefined]);
	});

	it("a deck that says its printings were chosen: a line naming a set is the deck's own art, ahead of the pick and of oldest; a line by name alone follows the player's rules", async () => {
		const { catalog, store, read } = await setup();
		await store.update('alice', (doc) => {
			doc.art = { oldest: true, picks: { 'lightning bolt': BOLT_M11.id, shock: SHOCK_M10.id } };
		});
		const chosen = '[metadata]\nName=Burn\nprintings=chosen\n[main]\n4 Lightning Bolt|M10\n4 Shock\n4 Delver of Secrets\n';
		const [pins] = await resolveArtPins([seat('alice', false, chosen)], { read, catalog });
		// Bolt's line chose M10: no pin, so the line decides. Shock is picked; Delver falls to oldest.
		expect(pins).toEqual({ shock: SHOCK_M10.id, 'delver of secrets // insectile aberration': DELVER_ISD.id });
		const art = createArtIds(catalog, [chosen], [{ artPins: pins! }]);
		expect(art.face({ name: 'Lightning Bolt', set: 'M10', seat: 0 })?.scryfallId).toBe(defaultBolt(catalog));
		// The same lines in a deck that does not say so (a library list): chosen by nobody, the rules apply to all.
		const [plain] = await resolveArtPins([seat('alice', false, chosen.replace('printings=chosen\n', ''))], { read, catalog });
		expect(plain?.['lightning bolt']).toBe(BOLT_M11.id);
	});

	it("a pick that is not a printing of the card is never honoured: another card's picture cannot stand in", async () => {
		const { catalog, store, read } = await setup();
		await store.update('alice', (doc) => {
			doc.art = { oldest: false, picks: { 'lightning bolt': SHOCK_M10.id, shock: 'not-an-id' } };
		});
		expect(await resolveArtPins([seat('alice')], { read, catalog })).toEqual([undefined]);
	});

	it("a two-faced card picked by its front's name is pinned under its whole name, which the board's faces look up", async () => {
		const { catalog, store, read } = await setup();
		await store.update('alice', (doc) => {
			doc.art = { oldest: false, picks: { 'delver of secrets': DELVER_MID.id } };
		});
		const [pins] = await resolveArtPins([seat('alice')], { read, catalog });
		expect(pins).toEqual({ 'delver of secrets // insectile aberration': DELVER_MID.id });
		const art = createArtIds(catalog, [DECK], [{ artPins: pins! }]);
		expect(art.face({ name: 'Delver of Secrets', set: 'ISD', seat: 0 })?.scryfallId).toBe(DELVER_MID.id);
		expect(art.face({ name: 'Insectile Aberration', set: 'ISD', front: 'Delver of Secrets', seat: 0 })?.scryfallId).toBe(`${DELVER_MID.id}#back`);
	});

	it('the AI, an unheld seat, a precon and a player with no rules have no pins', async () => {
		const { catalog, read } = await setup();
		expect(await resolveArtPins([seat(null), seat('nobody-yet'), seat('alice', false, null)], { read, catalog })).toEqual([undefined, undefined, undefined]);
	});

	it('a document that cannot be read is default art for that seat, logged once; the other seat keeps its pins', async () => {
		const { catalog, store } = await setup();
		await store.update('bob', (doc) => {
			doc.art = { oldest: true, picks: {} };
		});
		const logs: Record<string, unknown>[] = [];
		const read: ArtRulesReader = async (userId) => {
			if (userId === 'alice') throw new Error('EIO');
			return (await store.get(userId)).art;
		};
		const pins = await resolveArtPins([seat('alice'), seat('bob')], { read, catalog, log: (e) => logs.push(e) });
		expect(pins[0]).toBeUndefined();
		expect(pins[1]?.['lightning bolt']).toBe(BOLT_LEA.id);
		expect(logs).toEqual([{ evt: 'art-pins-default', seat: 0, reason: 'unreadable', detail: 'EIO' }]);
	});

	it('a document not read within the budget is default art for that seat, logged once', async () => {
		const { catalog, store } = await setup();
		await store.update('bob', (doc) => {
			doc.art = { oldest: true, picks: {} };
		});
		const logs: Record<string, unknown>[] = [];
		const read: ArtRulesReader = (userId) => (userId === 'alice' ? new Promise(() => undefined) : store.get(userId).then((d) => d.art));
		const pins = await resolveArtPins([seat('alice'), seat('bob')], { read, catalog, budgetMs: 50, log: (e) => logs.push(e) });
		expect(pins[0]).toBeUndefined();
		expect(pins[1]?.shock).toBe(SHOCK_10E.id);
		expect(logs).toEqual([{ evt: 'art-pins-default', seat: 0, reason: 'timeout', budgetMs: 50 }]);
	});
});

describe('what the match draws with the pins', () => {
	it("a pin's key is the catalog's own normaliseName, which art-ids.ts writes out rather than import", () => {
		for (const name of ['  Lightning Bolt ', 'Lim-Dûl the Necromancer', 'DELVER OF SECRETS // Insectile Aberration']) expect(artPinKey(null, name)).toBe(normaliseName(name));
	});

	it("an opponent's pins never touch your cards: each seat's Bolt is drawn by its own owner's pin", async () => {
		const { catalog } = await setup();
		const seats: ForgeSeatSpec[] = [
			{ name: 'A', ai: false, deck: DECK, artPins: { 'lightning bolt': BOLT_LEA.id } },
			{ name: 'B', ai: false, deck: DECK },
		];
		const plain = defaultBolt(catalog);
		const art = createArtIds(catalog, seats.map((s) => s.deck), seats);
		expect(art.face({ name: 'Lightning Bolt', set: 'M10', seat: 0 })?.scryfallId).toBe(BOLT_LEA.id);
		expect(art.face({ name: 'Lightning Bolt', set: 'M10', seat: 1 })?.scryfallId).toBe(plain);
		expect(art.face({ name: 'Lightning Bolt', set: 'M10' })?.scryfallId, 'a face nobody owns reads no pin').toBe(plain);
		expect(art.card('Lightning Bolt', 'M10')?.scryfallId, 'a lookup by name alone reads no pin').toBe(plain);
		expect(art.images('Lightning Bolt', 'M10'), 'the preload warms both').toEqual([plain, BOLT_LEA.id]);
	});

	it('pins written while the JVM boots are drawn; pins that arrive after the first face are dropped, never half-applied', async () => {
		const { catalog, store, read } = await setup();
		await store.update('alice', (doc) => {
			doc.art = { oldest: false, picks: { 'lightning bolt': BOLT_LEA.id } };
		});
		const early: { seats: ForgeSeatSpec[] } = { seats: [{ name: 'A', ai: false, deck: DECK }, { name: 'B', ai: true, deck: DECK }] };
		const earlyArt = createArtIds(catalog, [DECK, DECK], early.seats);
		const logs: Record<string, unknown>[] = [];
		await pinArtAtStart('m-early', early, [seat('alice'), seat(null)], { read, catalog, log: (e) => logs.push(e) });
		expect(early.seats[0]!.artPins).toEqual({ 'lightning bolt': BOLT_LEA.id });
		expect(earlyArt.face({ name: 'Lightning Bolt', set: 'M10', seat: 0 })?.scryfallId).toBe(BOLT_LEA.id);
		expect(logs).toMatchObject([{ evt: 'art-pins', matchId: 'm-early', pinned: [1, 0] }]);

		const late: { seats: ForgeSeatSpec[] } = { seats: [{ name: 'A', ai: false, deck: DECK }, { name: 'B', ai: true, deck: DECK }] };
		const lateArt = createArtIds(catalog, [DECK, DECK], late.seats);
		expect(lateArt.face({ name: 'Lightning Bolt', set: 'M10', seat: 0 })?.scryfallId).toBe(defaultBolt(catalog));
		logs.length = 0;
		await pinArtAtStart('m-late', late, [seat('alice'), seat(null)], { read, catalog, log: (e) => logs.push(e) });
		expect(late.seats[0]!.artPins, 'nothing written into a spec whose faces are drawn').toBeUndefined();
		expect(lateArt.face({ name: 'Lightning Bolt', set: 'M10', seat: 0 })?.scryfallId).toBe(defaultBolt(catalog));
		expect(logs).toMatchObject([{ evt: 'art-pins-late', matchId: 'm-late' }]);
		expect(applyArtPins(late.seats, [{ 'lightning bolt': BOLT_LEA.id }])).toBe(false);
	});
});

describe('token pins', () => {
	/** Dragon Fodder makes two 1/1 Goblins (`related.json`); nothing in {@link DECK} makes a token. */
	const FODDER = '[main]\n4 Dragon Fodder\n4 Lightning Bolt|M10\n';
	const GOBLIN = 't:r_1_1_goblin';
	const goblins = tokenPrintings(GOBLIN)!.map((p) => p.scryfallId);
	const zombies = tokenPrintings('t:b_2_2_zombie')!.map((p) => p.scryfallId);

	it("a token pick is pinned at match start when a deck in the match makes that token and the pick is one of that token's printings", async () => {
		const { catalog, store, read } = await setup();
		await store.update('alice', (doc) => {
			// No deck here makes a Zombie.
			doc.art = { oldest: false, picks: {}, tokenPicks: { [GOBLIN]: goblins[1]!, 't:b_2_2_zombie': zombies[1]! } };
		});
		await store.update('bob', (doc) => {
			// A Zombie's printing is no Goblin's.
			doc.art = { oldest: false, picks: {}, tokenPicks: { [GOBLIN]: zombies[1]! } };
		});
		const spec: { seats: ForgeSeatSpec[] } = { seats: [{ name: 'A', ai: false, deck: FODDER }, { name: 'B', ai: false, deck: FODDER }] };
		await pinArtAtStart('m-tokens', spec, [seat('alice', false, FODDER), seat('bob', false, FODDER)], { read, catalog });
		expect(spec.seats.map((s) => s.artPins)).toEqual([{ [GOBLIN]: goblins[1] }, undefined]);
		// The other seat's card can make your token (Beast Within): any deck in the match counts.
		expect(await resolveArtPins([seat('alice'), seat(null, false, FODDER)], { read, catalog })).toEqual([{ [GOBLIN]: goblins[1] }, undefined]);
		// No deck makes a Goblin: no pin. A drafted deck: none at all.
		expect(await resolveArtPins([seat('alice'), seat(null)], { read, catalog })).toEqual([undefined, undefined]);
		expect(await resolveArtPins([seat('alice', true, FODDER)], { read, catalog })).toEqual([undefined]);
	});

	it("the board draws a seat's own token by its pin, keyed by the script its image key names; another seat's token, and a face nobody owns, as the table's row", () => {
		const goblin = { name: 'Goblin Token', set: 'M10', imageKey: `${GOBLIN}|M10|1` };
		const plain = createArtIds(null).face(goblin)?.scryfallId;
		expect(plain).toBeDefined();
		const pick = goblins.find((id) => id !== plain)!;
		const art = createArtIds(null, [], [{ artPins: { [GOBLIN]: pick } }, {}]);
		expect(art.face({ ...goblin, seat: 0 })?.scryfallId).toBe(pick);
		expect(art.face({ ...goblin, seat: 1 })?.scryfallId).toBe(plain);
		expect(art.face(goblin)?.scryfallId).toBe(plain);
		// The pin is the token's, keyed by its script: a face with no token image key never reads it.
		expect(art.face({ name: 'Goblin Token', set: 'M10', seat: 0 })?.scryfallId).not.toBe(pick);
	});
});

describe('a token under "always use oldest art"', () => {
	const FODDER = '[main]\n4 Dragon Fodder\n';
	const GOBLIN = 't:r_1_1_goblin';

	it("is drawn as the printing whose set was released first; a pick still comes before it, and oldest off pins nothing", async () => {
		const sets = [...new Set(tokenPrintings(GOBLIN)!.map((p) => p.set).filter((s) => s !== ''))];
		expect(sets.length).toBeGreaterThan(1);
		// One card in each of two of the Goblin's sets dates them: the second listed is the older.
		const [newer, older] = sets as [string, string];
		const scry = (set: string): string => (toScryfallSetCode(set) ?? set).toLowerCase();
		const catalog = await catalogOf([card('Shock', scry(newer), '1', '2015-01-01'), card('Lightning Bolt', scry(older), '1', '1999-01-01')]);
		const store: MagicUserStore = createMagicUserStore(join(await tempDir(), 'users'), () => undefined);
		const read = artRulesOf(store);
		const oldest = tokenPrintings(GOBLIN)!.find((p) => p.set === older)!.scryfallId;
		expect(oldestTokenPrinting(GOBLIN, setDayOf(catalog))?.scryfallId).toBe(oldest);

		await store.update('alice', (doc) => {
			doc.art = { oldest: true, picks: {} };
		});
		expect((await resolveArtPins([seat('alice', false, FODDER)], { read, catalog }))[0]?.[GOBLIN]).toBe(oldest);
		const picked = tokenPrintings(GOBLIN)!.find((p) => p.scryfallId !== oldest)!.scryfallId;
		await store.update('alice', (doc) => {
			doc.art = { oldest: true, picks: {}, tokenPicks: { [GOBLIN]: picked } };
		});
		expect((await resolveArtPins([seat('alice', false, FODDER)], { read, catalog }))[0]?.[GOBLIN]).toBe(picked);
		await store.update('alice', (doc) => {
			doc.art = { oldest: false, picks: {} };
		});
		expect(await resolveArtPins([seat('alice', false, FODDER)], { read, catalog })).toEqual([undefined]);
	});
});

describe('the recording carries the pins', () => {
	it("pins written after the JVM was asked for land in the action log's header and the public header's preload", async () => {
		const { catalog } = await setup();
		const dir = await tempDir();
		let events: HostEvents<BridgeLine, BridgeCommand> | null = null;
		const inner = ((_id, _spec, e) => {
			events = e;
			return { send: () => undefined, stop: () => undefined } satisfies MatchHost<BridgeCommand>;
		}) as MatchHostFactory<BridgeLine, BridgeCommand>;
		inner.close = () => undefined;
		inner.room = () => 'none';
		const recorder = createRecorder({ dir, identity: { pin: null, bridge: 'b', server: 's' }, roomOf: () => 'r', deckCosts: () => ({}), catalog, log: () => undefined });
		const spec: ForgeMatchSpec = { seed: 1, seats: [{ name: 'A', ai: false, deck: DECK }, { name: 'B', ai: false, deck: DECK }] };
		recorder.host(inner)('m-pins', spec, { line: () => undefined, exit: () => undefined } as unknown as HostEvents<BridgeLine, BridgeCommand>);
		// As `pinArtAtStart` does, while the JVM boots: on the spec's own seats.
		expect(applyArtPins(spec.seats, [{ 'lightning bolt': BOLT_LEA.id }, undefined])).toBe(true);
		events!.exit('stopped');
		const actions = join(dir, `m-pins${ACTIONS_SUFFIX}`);
		const pub = join(dir, `m-pins${PUBLIC_SUFFIX}`);
		await recorder.idle();
		expect(existsSync(actions) && existsSync(pub)).toBe(true);
		const first = (path: string) => JSON.parse(gunzipSync(readFileSync(path)).toString('utf8').split('\n')[0]!) as { spec: ForgeMatchSpec; game: { art: string[] } };
		expect(first(actions).spec.seats.map((s) => s.artPins)).toEqual([{ 'lightning bolt': BOLT_LEA.id }, undefined]);
		expect(first(actions).spec.seats.map((s) => s.name), 'still anonymous').toEqual(['Player 1', 'Player 2']);
		expect(first(pub).game.art).toContain(BOLT_LEA.id);
	});
});

/**
 * The draft arm of the deck gate, with basic lands in the deck.
 *
 * A drafted pool is not a deck until you add lands, and the lands come from
 * the table, not the pool. Before Wave 13 D the gate read a drafted deck's
 * `.dck` back with its basics in `main` and counted them against the drafted
 * pool, so every drafted deck with lands was refused — "plays 17x Island but
 * drafted 0". These tests pin the exemption and its edges: basics are exempt
 * from the POOL check and from nothing else, and the Standard arm is untouched.
 *
 * The pool and the deck are `gate-fixture.ts`'s. `gate.jvm.test.ts` hands the
 * accepted text to a real Forge.
 */

import { describe, expect, expectTypeOf, it } from 'vitest';
import { parseDck, type CardRequest } from '@hadoku/carddata/dck';
import { BASIC_LAND_NAMES, basicLand, deckFromDeckFile, deckIssues, isBasicLand, poolEntries, type DeckIssue } from '@hadoku/deck';
import { FREE_PICK, VerdictRowSchema, type DeckIssueRow } from '@hadoku/shared';

import { DRAFT, POOL, POWER_2012, UW_DELVER, ctx, drafted, draftedDeckText, library } from './gate-fixture.js';
import { checkSeat, publicVerdict, refusalLine, splitBasicLands, type SeatVerdict, type ShapeIssueKind } from './gate.js';
import { poolLabel } from '../pools/pool-label.js';
import { draftPoolId } from '../room/format-id.js';

/** Put `line` at the top of the main section, as a hand-edited file would. */
function withMain(text: string, line: string): string {
	const at = text.search(/^\[main\]$/im);
	const end = text.indexOf('\n', at) + 1;
	return `${text.slice(0, end)}${line}\n${text.slice(end)}`;
}

describe('a drafted deck with basic lands', () => {
	it('the pool really is 45 drafted cards and no basics', () => {
		expect(POOL).toHaveLength(45);
		expect(POOL.some((c) => BASIC_LAND_NAMES.includes(c.name))).toBe(false);
	});

	it('plays every two-faced card of the cube, each under the name the pool holds', () => {
		const twoFaced = POOL.filter((c) => c.name.includes(' // ')).map((c) => c.name);
		expect(twoFaced).toHaveLength(18);
		const main = (parseDck(draftedDeckText()).sections.get('main') ?? []).map((e) => e.card.name);
		expect(twoFaced.filter((name) => !main.includes(name))).toEqual([]);
	});

	it('is legal with 17 Islands, and the text checked is the text sent', () => {
		const text = draftedDeckText();
		expect(text).toMatch(/^17 Island$/m);
		const v = checkSeat(drafted(text), ctx) as SeatVerdict;
		expect(v).toMatchObject({
			deckName: `Cube draft ${DRAFT}`,
			rulesName: `your pool from ${DRAFT}`,
			legal: true,
			issues: [],
			note: null,
		});
		expect(v.text).toBe(text);
	});

	it('still refuses a non-basic the caller did not draft, by name', () => {
		const v = checkSeat(drafted(withMain(draftedDeckText(), '1 Black Lotus|LEA')), ctx) as SeatVerdict;
		expect(v.legal).toBe(false);
		expect(v.issues).toEqual([
			{ kind: 'more-copies-than-drafted', message: 'plays 1x Black Lotus but drafted 0', cardName: 'Black Lotus', count: 1, limit: 0 },
		]);
		expect(refusalLine(0, v)).toBe(
			`Seat 1's deck "Cube draft ${DRAFT}" is not legal in your pool from ${DRAFT}: plays 1x Black Lotus but drafted 0`,
		);
	});

	it('exempts only Forge\'s five: an undrafted land outside them is pool-checked', () => {
		const v = checkSeat(drafted(withMain(draftedDeckText(), '1 Wastes')), ctx) as SeatVerdict;
		expect(v.legal).toBe(false);
		expect(v.issues.map((i) => [i.kind, i.cardName])).toEqual([['more-copies-than-drafted', 'Wastes']]);
	});

	it('does not let the lands count twice or vanish: a 23-card deck plus 17 Islands is 40', () => {
		const deck = splitBasicLands(deckFromDeckFile(parseDck(draftedDeckText())));
		expect(deck.basics.map((e) => [e.count, e.card.name])).toEqual([[17, 'Island']]);
		expect(deck.main.some((e) => isBasicLand(e.card))).toBe(false);
		expect(deck.main.reduce((n, e) => n + e.count, 0)).toBe(23);
		// And one Island short is under the floor, so the lands are counted as maindeck.
		const short = checkSeat(drafted(draftedDeckText().replace(/^17 Island$/m, '16 Island')), ctx) as SeatVerdict;
		expect(short.issues.map((i) => i.message)).toEqual(['maindeck has 39 cards, needs at least 40']);
	});

	it('still refuses a non-basic in the basics pile', () => {
		const deck = splitBasicLands(deckFromDeckFile(parseDck(draftedDeckText())));
		const notABasic: CardRequest = { ...basicLand('Island'), name: 'Tolarian Academy' };
		const issues = deckIssues({ ...deck, basics: [...deck.basics, { count: 1, card: notABasic }] }, poolEntries(POOL));
		expect(issues.map((i) => [i.kind, i.message])).toEqual([
			['not-a-basic-land', 'Tolarian Academy is in the basics pile but is not a basic land'],
		]);
	});
});

describe('the Standard arm is unchanged', () => {
	it('still refuses a land that is not in the format pool', () => {
		const base = library.deck(UW_DELVER)?.text ?? '';
		const standard = (dck: string) => ({ deck: { dck }, rules: { kind: 'standard' as const, format: POWER_2012 } });
		expect((checkSeat(standard(base), ctx) as SeatVerdict).legal).toBe(true);
		const v = checkSeat(standard(withMain(base, '4 Hallowed Fountain|RTR')), ctx) as SeatVerdict;
		expect(v.legal).toBe(false);
		expect(v.issues.map((i) => [i.kind, i.cardName])).toContainEqual(['not-in-pool', 'Hallowed Fountain']);
	});
});

describe("a drafted deck's DraftNotes", () => {
	const noted = { 'Garbage Fire': ['2', '5'], 'Paliano, the High City': ['white,blue,black'] };
	const withNotes = { ...ctx, draftPool: () => ({ ok: true as const, pool: POOL, notes: noted }) };
	const LINE = 'DraftNotes=Garbage Fire:2,5 | Paliano, the High City:white,blue,black';

	it('are written into the text that goes to Forge, from the draft and not from the file', () => {
		const text = draftedDeckText();
		const v = checkSeat(drafted(text), withNotes) as SeatVerdict;
		expect(v.legal).toBe(true);
		expect(v.text.split('\n').filter((l) => /^draftnotes/i.test(l))).toEqual([LINE]);
		expect(v.text.replace(`${LINE}\n`, '')).toBe(text);
		// Checked again, as a saved deck is before every match: the same text.
		expect((checkSeat(drafted(v.text), withNotes) as SeatVerdict).text).toBe(v.text);

		const forged = text.replace('[metadata]\n', '[metadata]\nDraftNotes=Garbage Fire:99\n');
		expect((checkSeat(drafted(forged), withNotes) as SeatVerdict).text).toBe(v.text);
		expect((checkSeat(drafted(forged), ctx) as SeatVerdict).text).toBe(text);
	});

	it('leave a deck with nothing noted byte for byte as it came', () => {
		const text = draftedDeckText();
		expect((checkSeat(drafted(text), ctx) as SeatVerdict).text).toBe(text);
	});
});

describe("a room ruleset's deck part, on each arm", () => {
	it('the draft arm: the ruleset replaces Limited\'s floor, and the pool check still holds', () => {
		const short = draftedDeckText().replace(/^17 Island$/m, '2 Island');
		const rules = (deck?: object) => ({ deck: { dck: short }, rules: { kind: 'draft' as const, draftId: DRAFT, ...(deck === undefined ? {} : { deck }) } });
		expect((checkSeat(rules(), ctx) as SeatVerdict).issues.map((i) => i.message)).toEqual(['maindeck has 25 cards, needs at least 40']);
		expect(checkSeat(rules({ minMain: 25 }), ctx)).toMatchObject({ legal: true, issues: [] });
		const undrafted = { deck: { dck: withMain(short, '1 Black Lotus|LEA') }, rules: { kind: 'draft' as const, draftId: DRAFT, deck: { minMain: 25 } } };
		expect((checkSeat(undrafted, ctx) as SeatVerdict).issues.map((i) => [i.kind, i.cardName])).toEqual([['more-copies-than-drafted', 'Black Lotus']]);
	});

	it('the draft arm: points count the drafted deck', () => {
		const first = POOL[0]?.name ?? '';
		const v = checkSeat({ deck: { dck: draftedDeckText() }, rules: { kind: 'draft', draftId: DRAFT, deck: { points: { [first]: 2 }, maxPoints: 1 } } }, ctx) as SeatVerdict;
		expect(v.issues.map((i) => [i.kind, i.count, i.limit])).toEqual([['over-points', 2, 1]]);
	});

	it('the standard arm: a ruleset ban is laid over the era\'s own pool', () => {
		const base = library.deck(UW_DELVER)?.text ?? '';
		const first = parseDck(base).sections.get('main')?.find((e) => !isBasicLand(e.card))?.card.name ?? '';
		const v = checkSeat({ deck: { dck: base }, rules: { kind: 'standard', format: POWER_2012, deck: { banned: [first] } } }, ctx) as SeatVerdict;
		expect(v.issues.map((i) => [i.kind, i.cardName])).toEqual([['banned', first]]);
	});
});

describe('the rules a verdict names, in the one pool namer\'s words', () => {
	const base = () => library.deck(UW_DELVER)?.text ?? '';

	it('the standard arm names the era', () => {
		const v = checkSeat({ deck: { dck: base() }, rules: { kind: 'standard', format: POWER_2012 } }, ctx) as SeatVerdict;
		expect(v.rulesName).toBe('Standard (M13)');
		expect(v.rulesName).toBe(poolLabel(POWER_2012, library, 'your'));
	});

	it('the free arm names Free play', () => {
		const v = checkSeat({ deck: { dck: base() }, rules: { kind: 'free' } }, ctx) as SeatVerdict;
		expect(v.rulesName).toBe('Free play');
		expect(v.rulesName).toBe(poolLabel(FREE_PICK, library, 'your'));
	});

	it('the draft arm addresses the drafter\'s own pool', () => {
		const v = checkSeat(drafted(draftedDeckText()), ctx) as SeatVerdict;
		expect(v.rulesName).toBe(`your pool from ${DRAFT}`);
		expect(v.rulesName).toBe(poolLabel(draftPoolId(DRAFT), library, 'your'));
	});
});

describe('the verdict the browser is sent', () => {
	it('is the wire\'s verdict row, faults and all, and carries no .dck text', () => {
		const v = checkSeat(drafted(withMain(draftedDeckText(), '1 Black Lotus|LEA')), ctx) as SeatVerdict;
		expect(v.issues.length).toBeGreaterThan(0);
		const sent = JSON.parse(JSON.stringify(publicVerdict(v))) as unknown;
		expect(VerdictRowSchema.parse(sent)).toEqual(sent);
		expect(sent).not.toHaveProperty('text');
	});

	it('names exactly the issue kinds of the deck validator and the .dck shape check (a compile-time check)', () => {
		expectTypeOf<DeckIssueRow['kind']>().toEqualTypeOf<DeckIssue['kind'] | ShapeIssueKind>();
	});
});

describe("a drafted deck's command zone", () => {
	const commanderRoom = (dck: string) => ({ deck: { dck }, rules: { kind: 'draft' as const, draftId: DRAFT, deck: { command: 'commander' as const } } });
	/** The fixture deck with `line` as its command zone. */
	const led = (line: string): string => draftedDeckText().replace(/^\[main\]$/im, `[Commander]\n${line}\n[Main]`);

	it('is drafted cards too: a commander nobody drafted is refused by name', () => {
		const v = checkSeat(commanderRoom(led('1 Black Lotus|LEA')), ctx) as SeatVerdict;
		expect(v.issues.map((i) => [i.kind, i.cardName])).toContainEqual(['more-copies-than-drafted', 'Black Lotus']);
	});

	it('counts a drafted card once wherever it is: moved to the command zone it is one, in both places it is two', () => {
		const text = draftedDeckText();
		const line = text.split('\n').find((l) => /^1 /.test(l) && !isBasicLand(parseDck(`[Main]\n${l}`).sections.get('main')![0]!.card))!;
		const name = parseDck(`[Main]\n${line}`).sections.get('main')![0]!.card.name;
		const moved = led(line).split('\n').filter((l, i, all) => l !== line || all.indexOf(l) === i).join('\n');
		expect((checkSeat(commanderRoom(moved), ctx) as SeatVerdict).issues.filter((i) => i.kind === 'more-copies-than-drafted')).toEqual([]);
		const twice = checkSeat(commanderRoom(led(line)), ctx) as SeatVerdict;
		expect(twice.issues.map((i) => [i.kind, i.cardName])).toContainEqual(['more-copies-than-drafted', name]);
	});
});

describe("a commander the table gives every deck (`deck.commander`)", () => {
	/** A legendary creature of the colours given, which no pool holds. */
	const leader = (name: string, colors: string[]) => ({ name, typeLine: 'Legendary Creature — Human', colors, manaCost: colors, oracleText: '' });
	const RAINBOW = leader('Rainbow Leader', ['W', 'U', 'B', 'R', 'G']);
	const RED = leader('Red Leader', ['R']);
	const facts = (name: string) =>
		name === RAINBOW.name ? RAINBOW : name === RED.name ? RED : name === 'Island' ? { name, typeLine: 'Basic Land — Island', colors: [], oracleText: '' } : POOL.find((c) => c.name === name);
	const given = { ...ctx, cardFacts: facts };
	const seat = (commander: string) => ({ deck: { dck: draftedDeckText() }, rules: { kind: 'draft' as const, draftId: DRAFT, deck: { command: 'commander' as const, commander } } });

	it("in a draft: the drafted deck plays it, undrafted, counted in the deck's size", () => {
		const v = checkSeat(seat(RAINBOW.name), given) as SeatVerdict;
		expect(v.issues).toEqual([]);
		expect(v.legal).toBe(true);
		const exact = checkSeat({ ...seat(RAINBOW.name), rules: { ...seat(RAINBOW.name).rules, deck: { command: 'commander' as const, commander: RAINBOW.name, minMain: 41, maxMain: 41 } } }, given) as SeatVerdict;
		expect(exact.issues, '40 drafted and basic cards and the given commander').toEqual([]);
	});

	it("in a draft: every card is checked inside its colours", () => {
		const v = checkSeat(seat(RED.name), given) as SeatVerdict;
		expect(v.legal).toBe(false);
		expect(v.issues.some((i) => i.kind === 'outside-identity' && i.cardName === 'Island')).toBe(true);
	});

	it("on the free arm: a deck with no command zone of its own sits with it, and a deck's own commander is not the one checked", () => {
		const plain = '[metadata]\nName=Islands\n[Main]\n40 Island\n';
		const free = (dck: string, commander: string) => ({ deck: { dck }, rules: { kind: 'free' as const, deck: { command: 'commander' as const, commander } } });
		expect((checkSeat(free(plain, RAINBOW.name), given) as SeatVerdict).issues).toEqual([]);
		const own = '[metadata]\nName=Red\n[Commander]\n1 Red Leader\n[Main]\n40 Island\n';
		expect((checkSeat(free(own, RAINBOW.name), given) as SeatVerdict).legal).toBe(true);
		expect((checkSeat(free(plain, RED.name), given) as SeatVerdict).issues.map((i) => i.kind)).toContain('outside-identity');
	});
});

describe("a deck's companion (`companion=` in its metadata)", () => {
	const LURRUS = {
		name: 'Lurrus of the Dream-Den',
		typeLine: 'Legendary Creature — Cat Nightmare',
		colors: ['W', 'B'],
		manaCost: ['1', 'W/B', 'W/B'],
		manaValue: 3,
		oracleText: 'Companion — Each permanent card in your starting deck has mana value 2 or less. (If this card is your chosen companion, you may put it into your hand from outside the game for {3} as a sorcery.)\nLifelink',
	};
	const SMOKESTACK = { name: 'Smokestack', typeLine: 'Artifact', colors: [], manaCost: ['4'], manaValue: 4, oracleText: 'At the beginning of your upkeep, you may put a soot counter on Smokestack.' };
	const facts = (name: string) => (name === LURRUS.name ? LURRUS : name === SMOKESTACK.name ? SMOKESTACK : name === 'Plains' ? { name, typeLine: 'Basic Land — Plains', colors: [], oracleText: '', manaValue: 0 } : undefined);
	const known = { ...ctx, cardFacts: facts };
	const deck = (main: string) => `[metadata]\nName=Lurrus\ncompanion=${LURRUS.name}\n[Main]\n${main}\n[Sideboard]\n1 ${LURRUS.name}\n`;
	const free = (dck: string, commander?: string) => ({
		deck: { dck },
		rules: commander === undefined ? { kind: 'free' as const } : { kind: 'free' as const, deck: { command: 'commander' as const, commander } },
	});

	it('sits when the starting deck meets its condition, and is refused by the card that breaks it', () => {
		expect((checkSeat(free(deck('40 Plains')), known) as SeatVerdict).legal).toBe(true);
		const broken = checkSeat(free(deck('39 Plains\n1 Smokestack')), known) as SeatVerdict;
		expect(broken.legal).toBe(false);
		expect(broken.issues.map((i) => [i.kind, i.cardName])).toEqual([['breaks-companion', 'Smokestack']]);
	});

	it("counts the table's commander in the starting deck (CR 903.5): Smokestack leads, so Lurrus is refused", () => {
		const v = checkSeat(free(deck('40 Plains'), SMOKESTACK.name), known) as SeatVerdict;
		expect(v.issues.map((i) => [i.kind, i.cardName])).toContainEqual(['breaks-companion', 'Smokestack']);
	});
});

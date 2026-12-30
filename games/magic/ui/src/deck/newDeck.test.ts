// @vitest-environment jsdom
/*
 * A deck built from nothing (wave 125 §D): `build.ts`'s moves, and `#/decks/new` →
 * `#/decks/built:<uuid>` end to end over stub stores — the format's list before anything is typed,
 * narrowed by the search and the chips, add by search, the sideboard toggle, counts above 1,
 * basics, name, save, reopen, delete; and Canadian Highlander, the one format with its rules in view
 * (points on the results, the meter's cells, one of each, banned cards, the count against 100).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DraftCard } from '@hadoku/shared';
import { choosesPrintings, parseDck } from '@hadoku/carddata/dck';
import { basicLand, cardRequestOf, deckFromDeckFile, mainDeckSize, passesFilter, sortCards, type Deck } from '@hadoku/deck';

import poolData from '../draft/pool.json';
import { serveNamedArt } from '../play/art.testing.ts';
import { currentRoute } from '@hadoku/game-ui/screens/route.ts';
import type { Fetch } from '@hadoku/game-ui/http.ts';
import { tablesClient, type TableFormat, type Verdict } from '../screens/tables.ts';
import { DeckScreen } from '../screens/DeckScreen.tsx';
import { addCopy, builtSeat, byNameAlone, CHL_FORMAT, choosePrinting, chosenPrinting, copiesOf, emptyBuild, removeCopy, withChosenPrintings } from './build.ts';
import type { ArtClient, ArtRules, CardPrinting } from './artRules.ts';
import { dckTextOf } from '../draft/deckFromPool.ts';
import { dragCard } from './dragMove.testing.ts';
import { BROWSE_PAGE, BUILT_PREFIX, type BrowsePage, type BuiltDeck, type BuiltDecksClient, type CardBrowse, type CardLookup } from './builtDecks.ts';

beforeEach(serveNamedArt);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  globalThis.location.hash = '';
});

const CARDS: DraftCard[] = (poolData as { cards: DraftCard[] }).cards.slice(0, 30).map((c, i) => ({ ...c, cardId: `cat:${i}` }));
const isLand = (c: DraftCard): boolean => /\bLand\b/.test(c.typeLine);
const SPELL = CARDS.find((c) => !isLand(c))!;
/** Canadian Highlander's points cards (3, 5, 2, 3) and a card it bans, drawn as a pool spell under their names. */
const CHL_CARDS: DraftCard[] = ['Sol Ring', 'Mana Crypt', 'Mystical Tutor', 'Tinker', 'Chaos Orb'].map((name, i) => ({ ...SPELL, name, cardId: `chl:${i}` }));
/** Two partner commanders, a card in their colours and one outside them, as the catalog has them. */
const PARTNER = 'Partner (You can have two commanders if both have partner.)';
const COMMAND_CARDS: DraftCard[] = (
  [
    { name: "Kraum, Ludevic's Opus", typeLine: 'Legendary Creature — Zombie Horror', manaCost: ['3', 'U', 'R'], colors: ['U', 'R'], manaValue: 5, oracleText: `Flying, haste\nWhenever an opponent casts their second spell each turn, draw a card.\n${PARTNER}` },
    { name: 'Tymna the Weaver', typeLine: 'Legendary Creature — Human Cleric', manaCost: ['1', 'W', 'B'], colors: ['W', 'B'], manaValue: 3, oracleText: `Lifelink\nAt the beginning of each of your postcombat main phases, you may pay X life, where X is the number of opponents that were dealt combat damage this turn. If you do, draw X cards.\n${PARTNER}` },
    { name: 'Lightning Bolt', typeLine: 'Instant', manaCost: ['R'], colors: ['R'], manaValue: 1, oracleText: 'Lightning Bolt deals 3 damage to any target.' },
    { name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid', manaCost: ['G'], colors: ['G'], manaValue: 1, oracleText: '{T}: Add {G}.' },
  ] satisfies Partial<DraftCard>[]
).map((card, i) => ({ ...SPELL, ...card, cardId: `cmd:${i}` }));
const ALL = [...CARDS, ...CHL_CARDS, ...COMMAND_CARDS];

const ERA: TableFormat = { id: '2010-07-16', name: 'Standard (M11)', effective: '2010-07-16', sets: [SPELL.setCode], banned: [], cardCount: 1, source: 'standard', family: 'standard' };
const FREE: TableFormat = { ...ERA, id: 'free', name: 'Free pick', sets: [], source: 'free' };

/* ── the pure half ── */

describe('build.ts — a deck from nothing', () => {
  const bolt = cardRequestOf(SPELL);
  const otherPrinting = { ...bolt, set: 'XXX', collectorNumber: '9' };

  it('adds copies up to four, counted by name across printings', () => {
    let deck: Deck = emptyBuild('');
    for (let i = 0; i < 3; i += 1) deck = addCopy(deck, bolt);
    deck = addCopy(deck, otherPrinting);
    expect(copiesOf(deck, SPELL.name)).toBe(4);
    expect(addCopy(deck, bolt)).toBe(deck);
    expect(addCopy(deck, otherPrinting)).toBe(deck);
  });

  it('adds any number of a basic, into the basics counter', () => {
    let deck: Deck = emptyBuild('');
    for (let i = 0; i < 9; i += 1) deck = addCopy(deck, { ...basicLand('Mountain'), set: 'M10' });
    expect(deck.main).toEqual([]);
    expect(deck.basics).toEqual([{ count: 9, card: basicLand('Mountain') }]);
  });

  it('removes one copy at a time, the last taking the line', () => {
    let deck = addCopy(addCopy(emptyBuild(''), bolt), bolt);
    deck = addCopy(deck, basicLand('Island'));
    deck = removeCopy(deck, bolt);
    expect(copiesOf(deck, SPELL.name)).toBe(1);
    deck = removeCopy(removeCopy(deck, bolt), basicLand('Island'));
    expect(mainDeckSize(deck)).toBe(0);
  });

  it("a deck's own art: a chosen printing is written on every copy of the card, a copy added later takes it, and the choice can be taken back", () => {
    const plain = byNameAlone(bolt);
    let deck = addCopy(addCopy(emptyBuild(''), plain), plain);
    expect(chosenPrinting(deck, SPELL.name)).toBeUndefined();
    deck = choosePrinting(deck, SPELL.name, { set: 'XXX', collectorNumber: '9' });
    expect(deck.main).toEqual([{ count: 2, card: otherPrinting }]);
    expect(chosenPrinting(deck, SPELL.name)).toEqual({ set: 'XXX', collectorNumber: '9' });
    // The list's card is by name alone; the deck's printing of it is the one a new copy is.
    deck = addCopy(deck, plain);
    expect(deck.main).toEqual([{ count: 3, card: otherPrinting }]);
    expect(choosePrinting(deck, SPELL.name, null).main).toEqual([{ count: 3, card: plain }]);
  });

  it('a deck saved before decks chose printings: a line naming the printing the list showed goes by name alone, any other printing stays its choice', () => {
    const SIDE = CARDS.find((c) => !isLand(c) && c.name !== SPELL.name)!;
    const pasted = { ...cardRequestOf(SIDE), set: 'XXX', collectorNumber: '9' };
    const old: Deck = { name: 'Old', main: [{ count: 4, card: bolt }], sideboard: [{ count: 2, card: pasted }], basics: [] };
    expect(choosesPrintings(parseDck(dckTextOf(old)))).toBe(false);
    const opened = withChosenPrintings(old, [SPELL, SIDE]);
    expect(opened.main).toEqual([{ count: 4, card: byNameAlone(bolt) }]);
    expect(opened.sideboard).toEqual([{ count: 2, card: pasted }]);
    expect(choosesPrintings(parseDck(dckTextOf(opened)))).toBe(true);
    // Once it says so, its lines are read as they are: a chosen printing equal to the list's stays chosen.
    const chosen: Deck = { ...emptyBuild('New'), main: [{ count: 1, card: bolt }] };
    expect(withChosenPrintings(chosen, [SPELL])).toBe(chosen);
  });

  it("asks the gate about an era's rules, and about nothing for Any card", () => {
    expect(builtSeat(ERA.id, emptyBuild('X'))?.rules).toEqual({ kind: 'standard', format: ERA.id });
    expect(builtSeat('free', emptyBuild('X'))).toBeNull();
    expect(builtSeat(CHL_FORMAT, emptyBuild('X'))).toBeNull();
  });
});

/* ── the screen ── */

function stubTables() {
  const checks: Array<{ rules: unknown }> = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const verdict: Verdict = { deckName: 'X', rulesName: 'Free pick', legal: true, issues: [], note: null };
  const fetchImpl: Fetch = async (url, init) => {
    if (url.endsWith('/tables/formats')) return json(200, { formats: [FREE, ERA] });
    if (url.endsWith('/tables/check')) {
      checks.push(JSON.parse(String(init?.body)) as { rules: unknown });
      return json(200, verdict);
    }
    return json(404, { error: 'not found' });
  };
  return { checks, client: tablesClient(fetchImpl, `/t${Math.random()}/`) };
}

function stubBuilt(): BuiltDecksClient & { decks: Map<string, BuiltDeck> } {
  const decks = new Map<string, BuiltDeck>();
  let clock = 0;
  let n = 0;
  return {
    decks,
    list: async () => [...decks.values()],
    save: async ({ id = `${BUILT_PREFIX}u${(n += 1)}`, name, format, dck }) => {
      clock += 1;
      const deck = { id, name, format, dck, createdAt: decks.get(id)?.createdAt ?? clock, updatedAt: clock };
      decks.set(id, deck);
      return { ok: true, deck };
    },
    remove: async (id) => (decks.delete(id) ? { ok: true } : { ok: false, message: 'no such built deck' }),
  };
}

/** The server's browse over `ALL`, by the same chips and sorts (`@hadoku/deck`), a page at a time. */
function stubBrowse(): CardBrowse & { asked: Array<{ q: string; sets: readonly string[]; page: BrowsePage }> } {
  const asked: Array<{ q: string; sets: readonly string[]; page: BrowsePage }> = [];
  const browse = async (q: string, sets: readonly string[], page: BrowsePage) => {
    asked.push({ q, sets, page });
    const lower = q.toLowerCase();
    const found = ALL.filter((c) => c.name.toLowerCase().includes(lower) && (sets.length === 0 || sets.includes(c.setCode)) && passesFilter(c, page.filter));
    return sortCards(found, page.sort, (c) => c).slice(page.offset, page.offset + BROWSE_PAGE);
  };
  return Object.assign(browse, { asked });
}

function stubLookup(): CardLookup & { asked: Array<{ names: readonly string[]; sets: readonly string[] }> } {
  const asked: Array<{ names: readonly string[]; sets: readonly string[] }> = [];
  const lookup = async (names: readonly string[], sets: readonly string[]) => {
    asked.push({ names, sets });
    return names.map((n) => ALL.find((c) => c.name.toLowerCase() === n.toLowerCase()) ?? null);
  };
  return Object.assign(lookup, { asked });
}

const results = (): HTMLElement[] => screen.queryAllByTestId('search-result');
const resultNamed = (name: string): HTMLElement => results().find((r) => r.dataset['name'] === name)!;
const count = (): number => Number(screen.getByTestId('main-count').textContent);

describe('#/decks/new', () => {
  const props = (draftId: string, built: BuiltDecksClient, browse: CardBrowse, tables = stubTables(), lookup: CardLookup = stubLookup()) => ({
    draftId,
    standalone: true,
    client: tables.client,
    built,
    browse,
    lookup,
    checkDelayMs: 0,
    saveDelayMs: 0,
  });

  it("lists the format's cards before anything is typed, narrows them by the search, and adds by search, four copies at most, kept once the search moves on", async () => {
    const search = stubBrowse();
    render(createElement(DeckScreen, props('new', stubBuilt(), search)));
    await screen.findByTestId('deck-editor');
    expect(count()).toBe(0);
    expect(screen.queryByTestId('built-delete')).toBeNull();
    await waitFor(() => expect(results()).toHaveLength(ALL.length));
    expect(search.asked.at(-1)).toEqual({ q: '', sets: [], page: { sort: 'mv', filter: { colors: new Set(), type: null, mv: null, pointed: false }, offset: 0 } });
    expect(results().map((r) => r.dataset['name'])).toEqual(sortCards(ALL, 'mv', (c) => c).map((c) => c.name));

    // The format's tabs: Free play first chosen, then a family, which takes its newest era and draws its years.
    expect(screen.getByTestId('built-format-tab-free').getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByTestId('built-year')).toBeNull();
    fireEvent.click(await screen.findByTestId('built-format-tab-standard'));
    expect(screen.queryByTestId('built-format-tab-modern')).toBeNull();
    expect(screen.getByTestId('built-format').dataset['format']).toBe(ERA.id);
    expect(screen.getByTestId('built-format-tab-standard').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('built-year-year').getAttribute('aria-valuetext')).toBe('2010');
    fireEvent.change(screen.getByTestId('card-search'), { target: { value: SPELL.name.slice(0, 4) } });
    await waitFor(() => expect(search.asked.at(-1)).toMatchObject({ q: SPELL.name.slice(0, 4), sets: ERA.sets }));
    await waitFor(() => expect(results().every((r) => r.dataset['name']!.toLowerCase().includes(SPELL.name.slice(0, 4).toLowerCase()))).toBe(true));

    for (let i = 0; i < 5; i += 1) fireEvent.click(within(resultNamed(SPELL.name)).getByTestId('card'));
    expect(count()).toBe(4);
    expect(within(resultNamed(SPELL.name)).getByTestId('result-count').textContent).toBe('×4');

    fireEvent.change(screen.getByTestId('card-search'), { target: { value: '' } });
    await waitFor(() => expect(results().length).toBeGreaterThan(1));
    expect(count()).toBe(4);
    fireEvent.click(within(screen.getByTestId('main-grid')).getAllByTestId('card')[0]!);
    expect(count()).toBe(3);
  });

  it("asks the server by the chips and the sort, and the sideboard toggle puts the deck's sideboard in the list's place", async () => {
    const search = stubBrowse();
    render(createElement(DeckScreen, props('new', stubBuilt(), search)));
    await screen.findByTestId('deck-editor');
    await waitFor(() => expect(results()).toHaveLength(ALL.length));
    fireEvent.click(screen.getByTestId('type-land'));
    await waitFor(() => expect(search.asked.at(-1)!.page.filter.type).toBe('land'));
    await waitFor(() => expect(results()).toHaveLength(ALL.filter(isLand).length));
    fireEvent.click(screen.getByTestId('mv-2'));
    await waitFor(() => expect(search.asked.at(-1)!.page.filter).toMatchObject({ type: 'land', mv: 2 }));

    fireEvent.click(screen.getByTestId('show-sideboard'));
    expect(screen.getByTestId('show-sideboard').getAttribute('aria-pressed')).toBe('true');
    expect(results()).toHaveLength(0);
    fireEvent.change(screen.getByTestId('card-search'), { target: { value: SPELL.name } });
    expect(screen.getByTestId('show-sideboard').getAttribute('aria-pressed')).toBe('false');
  });

  it('names and saves a new deck, moves to its id, and the remounted screen opens on the same deck and saves its moves', async () => {
    const built = stubBuilt();
    const search = stubBrowse();
    render(createElement(DeckScreen, props('new', built, search)));
    await screen.findByTestId('deck-editor');
    fireEvent.change(screen.getByTestId('card-search'), { target: { value: SPELL.name } });
    await waitFor(() => expect(results().length).toBeGreaterThan(0));
    fireEvent.click(within(resultNamed(SPELL.name)).getByTestId('card'));
    for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByTestId('basic-Mountain-more'));
    expect(count()).toBe(4);

    fireEvent.change(screen.getByTestId('built-name'), { target: { value: 'Mono Test' } });
    fireEvent.click(screen.getByTestId('built-save'));
    await waitFor(() => expect(built.decks.size).toBe(1));
    const saved = [...built.decks.values()][0]!;
    expect(saved).toMatchObject({ name: 'Mono Test', format: 'free' });
    const deck = deckFromDeckFile(parseDck(saved.dck));
    expect(deck.name).toBe('Mono Test');
    expect(mainDeckSize(deck)).toBe(4);
    expect(currentRoute()).toEqual({ kind: 'decks', draftId: saved.id });

    cleanup();
    search.asked.length = 0;
    render(createElement(DeckScreen, props(saved.id, built, search)));
    await screen.findByTestId('deck-editor');
    expect(count()).toBe(4);
    expect(search.asked).toEqual([]);
    expect((screen.getByTestId('built-name') as HTMLInputElement).value).toBe('Mono Test');
    fireEvent.click(screen.getByTestId('basic-Mountain-more'));
    await waitFor(() => expect(mainDeckSize(deckFromDeckFile(parseDck(built.decks.get(saved.id)!.dck)))).toBe(5));
    expect(deckFromDeckFile(parseDck(built.decks.get(saved.id)!.dck)).name).toBe('Mono Test');
  });

  it("opens a stored deck cold with its cards' faces found in one lookup, sideboard too, and deletes it on the second press", async () => {
    const built = stubBuilt();
    const search = stubBrowse();
    const lookup = stubLookup();
    const SIDE = CARDS.find((c) => !isLand(c) && c.name !== SPELL.name)!;
    let deck = addCopy(addCopy(emptyBuild('Stored'), cardRequestOf(SPELL)), basicLand('Plains'));
    deck = { ...addCopy(deck, cardRequestOf(SPELL)), sideboard: [{ count: 2, card: cardRequestOf(SIDE) }] };
    const stored = await built.save({ name: 'Stored', format: 'free', dck: dckTextOf(deck) });
    if (!stored.ok) throw new Error(stored.message);
    render(createElement(DeckScreen, props(stored.deck.id, built, search, stubTables(), lookup)));
    await screen.findByTestId('deck-editor');
    expect(count()).toBe(3);
    expect(lookup.asked).toEqual([{ names: [SPELL.name, SIDE.name], sets: [] }]);
    await waitFor(() => expect(search.asked).toHaveLength(1));
    expect(search.asked[0]).toMatchObject({ q: '', page: { offset: 0 } });
    expect(screen.queryByTestId('side-count')).toBeNull();
    fireEvent.click(screen.getByTestId('show-sideboard'));
    expect(screen.getByTestId('side-count').textContent).toBe('2');
    const names = within(screen.getByTestId('main-grid'))
      .getAllByTestId('card')
      .map((f) => f.closest('[data-name]')?.getAttribute('data-name'));
    expect(names).toContain(SPELL.name);

    fireEvent.click(screen.getByTestId('built-delete'));
    expect(built.decks.size).toBe(1);
    fireEvent.click(screen.getByTestId('built-delete'));
    await waitFor(() => expect(built.decks.size).toBe(0));
    await waitFor(() => expect(currentRoute()).toEqual({ kind: 'decks' }));
  });

  it("a card added from the list is saved by its name alone; its art picker chooses this deck's printing, takes it back, and picks for all my decks", async () => {
    const built = stubBuilt();
    const printing = (scryfallId: string, set: string, collectorNumber: string, releasedAt: string): CardPrinting => ({ scryfallId, set, collectorNumber, releasedAt, artist: 'Someone', setName: null });
    const OLD = printing('00000000-0000-4000-8000-000000000001', 'LEA', '161', '1993-08-05');
    const NEW = printing('00000000-0000-4000-8000-000000000002', 'M10', '146', '2009-07-17');
    const puts: ArtRules[] = [];
    let rules: ArtRules = { oldest: false, picks: {} };
    const art: ArtClient = {
      getArt: async () => rules,
      putArt: async (next) => {
        puts.push(next);
        rules = next;
        return { ok: true, rules };
      },
      printings: async () => [OLD, NEW],
    };
    render(createElement(DeckScreen, { ...props('new', built, stubBrowse()), art }));
    await screen.findByTestId('deck-editor');
    fireEvent.change(screen.getByTestId('card-search'), { target: { value: SPELL.name } });
    await waitFor(() => expect(results().length).toBeGreaterThan(0));
    fireEvent.click(within(resultNamed(SPELL.name)).getByTestId('card'));
    fireEvent.click(within(resultNamed(SPELL.name)).getByTestId('card'));
    // The list's cards have no art picker: a deck's card does.
    expect(within(resultNamed(SPELL.name)).queryByTestId('card-art')).toBeNull();
    fireEvent.change(screen.getByTestId('built-name'), { target: { value: 'Art' } });
    fireEvent.click(screen.getByTestId('built-save'));
    await waitFor(() => expect(built.decks.size).toBe(1));
    const id = [...built.decks.keys()][0]!;
    const line = () => {
      const file = parseDck(built.decks.get(id)!.dck);
      expect(choosesPrintings(file)).toBe(true);
      const { card, count } = deckFromDeckFile(file).main[0]!;
      return [count, card.name, card.set, card.collectorNumber];
    };
    expect(line()).toEqual([2, SPELL.name, null, null]);

    // The saved deck, opened at its own id: its moves save themselves.
    cleanup();
    render(createElement(DeckScreen, { ...props(id, built, stubBrowse()), art }));
    await screen.findByTestId('deck-editor');
    fireEvent.click(within(screen.getByTestId('main-grid')).getAllByTestId('card-art')[0]!);
    const picker = await screen.findByTestId('deck-art');
    const printings = (): HTMLElement[] => within(picker).getAllByTestId('deck-art-printing');
    await waitFor(() => expect(printings()).toHaveLength(2));
    expect(printings().map((p) => p.getAttribute('aria-pressed'))).toEqual(['false', 'false']);
    expect(printings()[0]!.hasAttribute('data-oldest')).toBe(true);

    // This deck: both copies are written as the printing pressed.
    fireEvent.click(printings()[0]!);
    await waitFor(() => expect(line()).toEqual([2, SPELL.name, 'LEA', '161']));
    expect(printings().map((p) => p.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    // Pressed again: the choice is taken back, and the card goes by its name alone.
    fireEvent.click(printings()[0]!);
    await waitFor(() => expect(line()).toEqual([2, SPELL.name, null, null]));

    // All my decks: the player's own art for the card, and the deck's line is left as it is.
    fireEvent.click(within(picker).getByTestId('deck-art-scope-tab-all'));
    fireEvent.click(printings()[1]!);
    await waitFor(() => expect(puts).toEqual([{ oldest: false, picks: { [SPELL.name.toLowerCase()]: NEW.scryfallId } }]));
    await waitFor(() => expect(printings().map((p) => p.getAttribute('aria-pressed'))).toEqual(['false', 'true']));
    expect(line()).toEqual([2, SPELL.name, null, null]);
    fireEvent.click(screen.getByTestId('deck-art-backdrop'));
  });

  it("asks the gate about a full deck under its era's rules, and the meter carries the answer; Any card asks nothing", async () => {
    const tables = stubTables();
    const built = stubBuilt();
    const dck = '[metadata]\nName=Islands\n[Main]\n60 Island\n';
    const inEra = await built.save({ name: 'Islands', format: ERA.id, dck });
    const anyCard = await built.save({ name: 'Islands', format: 'free', dck });
    if (!inEra.ok || !anyCard.ok) throw new Error('save refused');
    render(createElement(DeckScreen, props(inEra.deck.id, built, stubBrowse(), tables)));
    await screen.findByTestId('deck-editor');
    expect(count()).toBe(60);
    await waitFor(() => expect(screen.getByTestId('deck-meter').dataset['verdict']).toBe('legal'));
    expect(tables.checks.at(-1)!.rules).toEqual({ kind: 'standard', format: ERA.id });

    cleanup();
    tables.checks.length = 0;
    render(createElement(DeckScreen, props(anyCard.deck.id, built, stubBrowse(), tables)));
    await screen.findByTestId('deck-editor');
    expect(count()).toBe(60);
    expect(screen.getByTestId('deck-meter').dataset['verdict']).toBeUndefined();
    expect(tables.checks).toEqual([]);
    expect(screen.queryByTestId('deck-fault')).toBeNull();
  });

  it('builds Canadian Highlander: points on the tiles, ten cells to the cap, one of each, banned cards refused, against 100', async () => {
    const search = stubBrowse();
    const tables = stubTables();
    render(createElement(DeckScreen, props('new', stubBuilt(), search, tables)));
    await screen.findByTestId('deck-editor');
    fireEvent.click(screen.getByTestId('built-format-tab-chl'));
    const find = async (name: string): Promise<HTMLElement> => {
      fireEvent.change(screen.getByTestId('card-search'), { target: { value: name } });
      await waitFor(() => expect(results().some((r) => r.dataset['name'] === name)).toBe(true));
      return resultNamed(name);
    };
    const points = (): HTMLElement => screen.getByTestId('deck-points');
    const cells = (): HTMLElement[] => within(points()).queryAllByTestId('point-cell');

    const sol = await find('Sol Ring');
    expect(search.asked.at(-1)).toMatchObject({ q: 'Sol Ring', sets: [] });
    expect(within(sol).getByTestId('card-points').textContent).toBe('3');
    expect(points().textContent).toBe('0/10');
    expect(cells()).toHaveLength(10);
    fireEvent.click(within(sol).getByTestId('card'));
    fireEvent.click(within(resultNamed('Sol Ring')).getByTestId('card'));
    expect(within(resultNamed('Sol Ring')).getByTestId('result-count').textContent).toBe('×1');
    expect(count()).toBe(1);

    fireEvent.click(within(await find('Mana Crypt')).getByTestId('card'));
    fireEvent.click(within(await find('Mystical Tutor')).getByTestId('card'));
    expect(points().textContent).toBe('10/10');
    expect(points().hasAttribute('data-over')).toBe(false);
    expect(cells().map((c) => c.dataset['card'])).toEqual([...Array(3).fill('Sol Ring'), ...Array(5).fill('Mana Crypt'), ...Array(2).fill('Mystical Tutor')]);
    expect(cells().some((c) => c.hasAttribute('data-over'))).toBe(false);
    expect(screen.queryByTestId('deck-rules')).toBeNull();

    const tinker = await find('Tinker');
    expect(within(tinker).getByTestId('card-points').hasAttribute('data-over')).toBe(true);
    fireEvent.click(within(tinker).getByTestId('card'));
    const pileCoins = within(screen.getByTestId('main-grid')).getAllByTestId('card-points');
    expect(pileCoins.map((c) => c.textContent).sort()).toEqual(['2', '3', '3', '5']);
    expect(pileCoins.some((c) => c.hasAttribute('data-over'))).toBe(false);
    expect(points().textContent).toBe('13/10');
    expect(points().hasAttribute('data-over')).toBe(true);
    expect(cells()).toHaveLength(13);
    expect(cells().filter((c) => c.hasAttribute('data-over'))).toHaveLength(3);
    expect(screen.getByTestId('deck-rules').textContent).toBe('13 points, the limit is 10');

    const orb = await find('Chaos Orb');
    expect(orb.hasAttribute('data-banned')).toBe(true);
    fireEvent.click(within(orb).getByTestId('card'));
    expect(within(resultNamed('Chaos Orb')).queryByTestId('result-count')).toBeNull();

    fireEvent.change(screen.getByTestId('card-search'), { target: { value: 'r' } });
    await waitFor(() => expect(results().length).toBeGreaterThan(CHL_CARDS.length));
    expect(results().every((r) => within(r).queryByTestId('card-points') !== null)).toBe(false);
    fireEvent.click(screen.getByTestId('pointed-only'));
    // The rules' own list, asked by name: every pointed card whose name holds the search, wherever a page of the browse stopped.
    await waitFor(() => expect(results().map((r) => r.dataset['name']).sort()).toEqual(['Mana Crypt', 'Mystical Tutor', 'Sol Ring', 'Tinker']));
    expect(screen.getByTestId('pointed-only').textContent).toBe('P');

    expect(count()).toBe(4);
    expect(screen.getByTestId('deck-meter').textContent).toBe('4/100');
    expect(tables.checks).toEqual([]);

    fireEvent.click(screen.getByTestId('built-format-tab-free'));
    expect(screen.queryByTestId('pointed-only')).toBeNull();
    await waitFor(() => expect(results().length).toBeGreaterThan(CHL_CARDS.length));
    expect(screen.queryByTestId('card-points')).toBeNull();
  });

  it('judges a full Canadian Highlander deck by its own rules, asking the gate nothing', async () => {
    const tables = stubTables();
    const built = stubBuilt();
    const legal = await built.save({ name: 'Ten', format: CHL_FORMAT, dck: '[metadata]\nName=Ten\n[Main]\n1 Sol Ring\n1 Mana Crypt\n1 Mystical Tutor\n97 Island\n' });
    const over = await built.save({ name: 'Thirteen', format: CHL_FORMAT, dck: '[metadata]\nName=Thirteen\n[Main]\n1 Sol Ring\n1 Mana Crypt\n1 Mystical Tutor\n1 Tinker\n96 Island\n' });
    if (!legal.ok || !over.ok) throw new Error('save refused');
    render(createElement(DeckScreen, props(legal.deck.id, built, stubBrowse(), tables)));
    await screen.findByTestId('deck-editor');
    expect(count()).toBe(100);
    expect(screen.getByTestId('built-format-tab-chl').getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(screen.getByTestId('deck-meter').dataset['verdict']).toBe('legal'));

    cleanup();
    render(createElement(DeckScreen, props(over.deck.id, built, stubBrowse(), tables)));
    await screen.findByTestId('deck-editor');
    expect(count()).toBe(100);
    await waitFor(() => expect(screen.getByTestId('deck-meter').dataset['verdict']).toBe('illegal'));
    expect(screen.getByTestId('deck-rules').textContent).toBe('13 points, the limit is 10');
    expect(tables.checks).toEqual([]);
  });

  it('builds Commander: a card dragged onto the command zone leads, partners lead together, the list keeps to their colours, against 100', async () => {
    const search = stubBrowse();
    const tables = stubTables();
    render(createElement(DeckScreen, props('new', stubBuilt(), search, tables)));
    await screen.findByTestId('deck-editor');
    expect(screen.queryByTestId('command-pile')).toBeNull();
    fireEvent.click(screen.getByTestId('built-format-tab-commander'));
    const zone = (): HTMLElement => screen.getByTestId('command-pile');
    const inZone = (): string[] => within(zone()).queryAllByTestId('card').map((c) => c.closest<HTMLElement>('[data-name]')!.dataset['name']!);
    const listed = (): string[] => results().map((r) => r.dataset['name']!);
    const find = async (name: string): Promise<HTMLElement> => {
      fireEvent.change(screen.getByTestId('card-search'), { target: { value: name } });
      await waitFor(() => expect(listed()).toContain(name));
      return within(resultNamed(name)).getByTestId('card');
    };
    expect(inZone()).toEqual([]);
    expect(screen.getByTestId('deck-meter').textContent).toBe('0/100');
    expect(screen.getByTestId('deck-rules').textContent).toBe('the command zone has no commander');

    dragCard(await find("Kraum, Ludevic's Opus"), zone());
    expect(inZone()).toEqual(["Kraum, Ludevic's Opus"]);
    expect(count()).toBe(1);
    expect(screen.queryByTestId('deck-rules')).toBeNull();

    // A partner leads alone, so the list waits for a second before it keeps to their colours.
    expect(search.asked.at(-1)!.page.filter.commandZone).toBeUndefined();
    dragCard(await find('Tymna the Weaver'), zone());
    expect(inZone()).toEqual(["Kraum, Ludevic's Opus", 'Tymna the Weaver']);
    expect(count()).toBe(2);
    expect(screen.queryByTestId('deck-rules')).toBeNull();
    fireEvent.change(screen.getByTestId('card-search'), { target: { value: '' } });
    await waitFor(() => expect(listed()).toContain('Lightning Bolt'));
    expect(search.asked.at(-1)!.page.filter.commandZone!.names).toEqual(["Kraum, Ludevic's Opus", 'Tymna the Weaver']);
    expect(listed()).not.toContain('Llanowar Elves');

    // Pressed, a commander leaves the deck; dragged onto the deck, it is one of its 99.
    fireEvent.click(within(zone()).getAllByTestId('card')[0]!);
    expect(inZone()).toEqual(['Tymna the Weaver']);
    dragCard(within(zone()).getByTestId('card'), screen.getByTestId('deck-area'));
    expect(inZone()).toEqual([]);
    expect(count()).toBe(1);
    expect(within(screen.getByTestId('main-grid')).getAllByTestId('card')).toHaveLength(1);
    expect(screen.getByTestId('deck-rules').textContent).toBe('the command zone has no commander');
    expect(tables.checks).toEqual([]);
  });

  it('opens a stored Commander deck with its commander in the zone, and judges a card outside its colours', async () => {
    const built = stubBuilt();
    const saved = await built.save({ name: 'Kraum', format: 'commander', dck: "[metadata]\nName=Kraum\n[Commander]\n1 Kraum, Ludevic's Opus\n[Main]\n1 Lightning Bolt\n1 Llanowar Elves\n97 Island\n" });
    if (!saved.ok) throw new Error('save refused');
    render(createElement(DeckScreen, props(saved.deck.id, built, stubBrowse())));
    await screen.findByTestId('deck-editor');
    expect(screen.getByTestId('built-format-tab-commander').getAttribute('aria-selected')).toBe('true');
    expect(within(screen.getByTestId('command-pile')).getAllByTestId('card')).toHaveLength(1);
    expect(count()).toBe(100);
    await waitFor(() => expect(screen.getByTestId('deck-meter').dataset['verdict']).toBe('illegal'));
    expect(screen.getByTestId('deck-rules').textContent).toBe("Llanowar Elves is outside the commander's colours");
  });

  it('says so for a built deck that is not there', async () => {
    render(createElement(DeckScreen, { draftId: `${BUILT_PREFIX}gone`, standalone: true, client: stubTables().client, built: stubBuilt(), browse: stubBrowse(), lookup: stubLookup() }));
    expect((await screen.findByTestId('built-missing')).textContent).toContain('No such deck');
  });
});

// @vitest-environment jsdom
/*
 * New deck's pasted list: `pasteDeck.ts` over a stub lookup, then the whole flow on `#/decks/new` —
 * Import, paste in the dialog, fix a missed line in place, Open, and the same screen with the main
 * deck and sideboard filled, saved as one deck.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DraftCard } from '@hadoku/shared';
import { parseCardRef } from '@hadoku/carddata/art';
import { choosesPrintings, parseDck } from '@hadoku/carddata/dck';
import { basicLand, deckFromDeckFile, mainDeckSize, sideboardSize } from '@hadoku/deck';

import poolData from '../draft/pool.json';
import { serveNamedArt } from '../play/art.testing.ts';
import type { Fetch } from '@hadoku/game-ui/http.ts';
import { tablesClient } from '../screens/tables.ts';
import { DeckScreen } from '../screens/DeckScreen.tsx';
import { BUILT_PREFIX, type BuiltDeck, type BuiltDecksClient, type CardLookup } from './builtDecks.ts';
import { NEW_DECK } from './newDeck.ts';
import { findPasted, foundCount, missed, pastedDeck, refind } from './pasteDeck.ts';

beforeEach(serveNamedArt);

afterEach(() => {
  cleanup();
  globalThis.location.hash = '';
});

const CARDS: DraftCard[] = (poolData as { cards: DraftCard[] }).cards;
const spells = [...new Map(CARDS.filter((c) => !/\bLand\b/.test(c.typeLine)).map((c) => [c.name, c])).values()];
const [A, B, C] = [spells[0]!, spells[1]!, spells[2]!];

function stubLookup(): CardLookup & { asked: string[][] } {
  const asked: string[][] = [];
  const lookup = async (names: readonly string[]) => {
    asked.push([...names]);
    // As the server answers: a name may carry the set its line names (`Name|SET`), which is that card's printing when the set printed it.
    return names.map((n) => CARDS.find((c) => c.name.toLowerCase() === parseCardRef(n).name.toLowerCase()) ?? null);
  };
  return Object.assign(lookup, { asked });
}

/** An Arena export of the pool's cards, with one name misspelt and a name in About. */
const ARENA = ['About', 'Name Pasted Pool', '', 'Deck', `4 ${A.name} (${A.setCode}) 1`, `3 ${B.name.slice(0, -1)} (XXX) 9`, '17 Mountain (ZNR) 381', '', 'Sideboard', `2 ${C.name}`].join('\n');

describe('pasteDeck.ts', () => {
  it('finds every name in one lookup, basics by name alone, and says which lines nothing answered', async () => {
    const lookup = stubLookup();
    const pasted = await findPasted(ARENA, lookup);
    expect(lookup.asked).toEqual([[`${A.name}|${A.setCode.toUpperCase()}`, `${B.name.slice(0, -1)}|XXX`, C.name]]);
    expect(pasted.name).toBe('Pasted Pool');
    expect(missed(pasted).map((l) => l.text)).toEqual([`3 ${B.name.slice(0, -1)} (XXX) 9`]);
    expect(foundCount(pasted)).toBe(4 + 17 + 2);
  });

  it('a missed line fixed in place keeps its board; SB: in the new text moves it to the sideboard', async () => {
    const lookup = stubLookup();
    const pasted = await findPasted(ARENA, lookup);
    const miss = missed(pasted)[0]!;
    const fixed = await refind(miss, `3 ${B.name}`, lookup);
    expect([fixed.at, fixed.board, fixed.count, (fixed.card as DraftCard).name]).toEqual([miss.at, 'main', 3, B.name]);
    expect((await refind(miss, `SB: 1 ${B.name}`, lookup)).board).toBe('sideboard');
    expect((await refind(miss, 'Still Not A Card', lookup)).card).toBeNull();
  });

  it('writes the found lines as one deck: main, basics and sideboard, a missed line left out', async () => {
    const pasted = await findPasted(ARENA, stubLookup());
    const { dck, faces } = pastedDeck(pasted, 'Pasted Pool');
    const deck = deckFromDeckFile(parseDck(dck));
    expect(deck.name).toBe('Pasted Pool');
    expect(deck.main.map((e) => [e.count, e.card.name])).toEqual([
      [4, A.name],
      [17, 'Mountain'],
    ]);
    expect(deck.main[1]!.card).toEqual(basicLand('Mountain'));
    expect(deck.sideboard.map((e) => [e.count, e.card.name])).toEqual([[2, C.name]]);
    expect(faces.map((f) => f.name)).toEqual([A.name, C.name]);
  });

  it("a line that names a printing keeps it as the deck's own art; a line that names none goes by its name alone", async () => {
    const pasted = await findPasted(ARENA, stubLookup());
    const file = parseDck(pastedDeck(pasted, 'Pasted Pool').dck);
    expect(choosesPrintings(file)).toBe(true);
    const deck = deckFromDeckFile(file);
    // A's line named A's own set: the printing found is the one it asked for.
    expect([deck.main[0]!.card.set, deck.main[0]!.card.collectorNumber]).toEqual([A.setCode, A.collectorNumber]);
    expect([deck.sideboard[0]!.card.set, deck.sideboard[0]!.card.collectorNumber]).toEqual([null, null]);
    // A set that did not print the card is no printing of it: the card is found, by its name alone.
    const other = await findPasted(`Deck\n2 ${C.name} (XXX) 4`, stubLookup());
    expect(deckFromDeckFile(parseDck(pastedDeck(other, 'x').dck)).main[0]!.card.set).toBeNull();
  });
});

/* ── the flow ── */

function stubBuilt(): BuiltDecksClient & { decks: Map<string, BuiltDeck> } {
  const decks = new Map<string, BuiltDeck>();
  let n = 0;
  return {
    decks,
    list: async () => [...decks.values()],
    save: async ({ id = `${BUILT_PREFIX}u${(n += 1)}`, name, format, dck }) => {
      const deck = { id, name, format, dck, createdAt: n, updatedAt: n };
      decks.set(id, deck);
      return { ok: true, deck };
    },
    remove: async () => ({ ok: true }),
  };
}

function stubTables() {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl: Fetch = async (url) => (url.endsWith('/tables/formats') ? json(200, { formats: [] }) : json(404, { error: 'not found' }));
  return tablesClient(fetchImpl, `/t${Math.random()}/`);
}

describe('New deck → Import → the builder', () => {
  const openNew = (lookup: CardLookup, built = stubBuilt()) => {
    render(createElement(DeckScreen, { draftId: NEW_DECK, standalone: true, client: stubTables(), built, browse: async () => [], lookup, checkDelayMs: 0, saveDelayMs: 0 }));
    return built;
  };

  it('a list with a missed line: the line fixed in place, Open, and the same screen holds the main deck and sideboard in place of what was there, ready to save', async () => {
    const lookup = stubLookup();
    const built = openNew(lookup);
    await screen.findByTestId('deck-editor');
    for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByTestId('basic-Plains-more'));
    expect(screen.getByTestId('main-count').textContent).toBe('3');

    fireEvent.click(screen.getByTestId('built-import'));
    fireEvent.change(screen.getByTestId('new-deck-list'), { target: { value: ARENA } });
    fireEvent.click(screen.getByTestId('new-deck-import'));

    const miss = await screen.findByTestId('new-deck-miss');
    expect((miss as HTMLInputElement).value).toBe(`3 ${B.name.slice(0, -1)} (XXX) 9`);
    expect(screen.getByTestId('new-deck-found').textContent).toBe('23');
    expect(screen.getByTestId('new-deck-import').textContent).toBe('Open');

    fireEvent.change(miss, { target: { value: `3 ${B.name} (XXX) 9` } });
    fireEvent.keyDown(miss, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByTestId('new-deck-miss')).toBeNull());
    fireEvent.click(screen.getByTestId('new-deck-import'));

    expect(screen.queryByTestId('new-deck')).toBeNull();
    expect(screen.getByTestId('main-count').textContent).toBe('24');
    expect(screen.getByTestId('side-count').textContent).toBe('2');
    expect((screen.getByTestId('built-name') as HTMLInputElement).value).toBe('Pasted Pool');
    expect(screen.getAllByTestId('card').filter((el) => el.closest('[data-testid="side-grid"]') !== null)).toHaveLength(2);

    // Saved as it was pasted, with no move in between: the Plains pressed before are gone.
    fireEvent.click(screen.getByTestId('built-save'));
    await waitFor(() => expect(built.decks.size).toBe(1));
    const saved = deckFromDeckFile(parseDck([...built.decks.values()][0]!.dck));
    expect([saved.name, mainDeckSize(saved), sideboardSize(saved)]).toEqual(['Pasted Pool', 24, 2]);
    expect([...saved.main, ...saved.basics].map((e) => e.card.name)).not.toContain('Plains');
  });

  it('a list whose every line is found fills the builder at once', async () => {
    openNew(stubLookup());
    await screen.findByTestId('deck-editor');
    fireEvent.click(screen.getByTestId('built-import'));
    fireEvent.change(screen.getByTestId('new-deck-list'), { target: { value: `4 ${A.name}\n20 Island` } });
    fireEvent.click(screen.getByTestId('new-deck-import'));
    await waitFor(() => expect(screen.queryByTestId('new-deck')).toBeNull());
    expect(screen.getByTestId('main-count').textContent).toBe('24');
    expect((screen.getByTestId('built-name') as HTMLInputElement).value).toBe('New deck');
  });

  it('a list with a Commander heading opens as a Commander deck, its commander in the command zone', async () => {
    openNew(stubLookup());
    await screen.findByTestId('deck-editor');
    fireEvent.click(screen.getByTestId('built-import'));
    fireEvent.change(screen.getByTestId('new-deck-list'), { target: { value: `Commander\n1 ${A.name}\n\nDeck\n20 Island` } });
    fireEvent.click(screen.getByTestId('new-deck-import'));
    await waitFor(() => expect(screen.queryByTestId('new-deck')).toBeNull());
    expect(screen.getByTestId('built-format-tab-commander').getAttribute('aria-selected')).toBe('true');
    expect(within(screen.getByTestId('command-pile')).getAllByTestId('card')).toHaveLength(1);
    expect(screen.getByTestId('main-count').textContent).toBe('21');
  });

  it('says so for a list with no cards in it, and closing leaves the builder as it was', async () => {
    openNew(stubLookup());
    await screen.findByTestId('deck-editor');
    fireEvent.click(screen.getByTestId('built-import'));
    expect((screen.getByTestId('new-deck-import') as HTMLButtonElement).disabled, 'nothing pasted, nothing to import').toBe(true);
    fireEvent.change(screen.getByTestId('new-deck-list'), { target: { value: '// nothing\nSideboard\n' } });
    fireEvent.click(screen.getByTestId('new-deck-import'));
    expect((await screen.findByTestId('new-deck-error')).textContent).toBe('No cards in that list.');
    fireEvent.click(screen.getByTestId('new-deck-close'));
    expect(screen.queryByTestId('new-deck')).toBeNull();
    expect(screen.getByTestId('main-count').textContent).toBe('0');
  });

  it('a saved deck offers no Import', async () => {
    const built = stubBuilt();
    const stored = await built.save({ name: 'Stored', format: 'free', dck: '[metadata]\nName=Stored\n[Main]\n20 Island\n' });
    if (!stored.ok) throw new Error(stored.message);
    render(createElement(DeckScreen, { draftId: stored.deck.id, standalone: true, client: stubTables(), built, browse: async () => [], lookup: stubLookup(), checkDelayMs: 0, saveDelayMs: 0 }));
    await screen.findByTestId('deck-editor');
    expect(screen.getByTestId('built-delete')).toBeTruthy();
    expect(screen.queryByTestId('built-import')).toBeNull();
  });
});

// @vitest-environment jsdom
/*
 * A room whose rules give every deck its commander (`deck.commander`): the builder draws that card alone
 * in the command zone, nobody's to move, counts it in the deck, and holds the deck to its colours once the
 * catalog has said what they are, as the server's gate does (`server/src/http/gate.ts`'s `withCommander`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import poolData from '../draft/pool.json';
import type { DraftCard } from '../draft/types.ts';
import { serveNamedArt } from '../play/art.testing.ts';
import { DeckEditor } from './DeckEditor.tsx';
import type { CardLookup } from './builtDecks.ts';

beforeEach(serveNamedArt);
afterEach(cleanup);

const POOL = (poolData as { cards: DraftCard[] }).cards;
const named = (name: string): DraftCard => POOL.find((c) => c.name === name)!;
const GREEN = named('Basking Rootwalla');
const RED = named('Blazing Rootwalla');
const LEADER = named('Bristly Bill, Spine Sower');

const zone = (): HTMLElement => screen.getByTestId('command-pile');
const inZone = (): string[] => within(zone()).queryAllByTestId('card').map((c) => c.closest<HTMLElement>('[data-name]')!.dataset['name']!);

function editor(main: readonly DraftCard[]) {
  const lookup = vi.fn<CardLookup>(async (names) => names.map((n) => (n === LEADER.name ? LEADER : null)));
  const savedDeck = `[metadata]\nName=Given\n[Main]\n${main.map((c) => `1 ${c.name}`).join('\n')}\n`;
  render(createElement(DeckEditor, { mode: 'limited', draftId: 'd-given', pool: main, savedDeck, rules: { command: 'commander', commander: LEADER.name, minMain: 3 }, seatOf: () => null, lookup }));
  return { lookup };
}

describe("the commander a room gives every deck", () => {
  it('is drawn alone in the command zone, asked of the catalog once, and counted in the deck', async () => {
    const { lookup } = editor([GREEN]);
    expect(inZone()).toEqual([LEADER.name]);
    expect(Number(screen.getByTestId('main-count').textContent)).toBe(2);
    await waitFor(() => expect(lookup).toHaveBeenCalledWith([LEADER.name], []));
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('is nobody to move: pressed, it stays', () => {
    editor([GREEN]);
    fireEvent.click(within(zone()).getByTestId('card'));
    expect(inZone()).toEqual([LEADER.name]);
  });

  it("holds the deck to its colours once the catalog has answered: a green deck under a green leader, not a red card", async () => {
    editor([GREEN, RED]);
    await waitFor(() => expect(screen.getByTestId('deck-rules').textContent).toContain(`${RED.name} is outside the commander's colours`));
    expect(screen.getByTestId('deck-rules').textContent).not.toContain(GREEN.name);
  });
});

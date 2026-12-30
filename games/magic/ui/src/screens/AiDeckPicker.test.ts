// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { BuiltDeck } from '../deck/builtDecks.ts';
import { AiDeckPicker, bringsCommandZone } from './AiDeckPicker.tsx';

const EZURI = '[metadata]\nName=Ezuri Elves\n[Commander]\n1 Ezuri, Renegade Leader\n[Main]\n99 Forest\n';
const TIVIT = '[metadata]\nName=Tivit\n[Commander]\n1 Tivit, Seller of Secrets\n[Main]\n99 Plains\n';
const SIXTY = '[metadata]\nName=Jund\n[Main]\n36 Swamp\n24 Mountain\n[Sideboard]\n1 X\n';
const deck = (id: string, name: string, dck: string): BuiltDeck => ({ id, name, format: 'commander', dck, createdAt: 0, updatedAt: 0 });

afterEach(cleanup);

describe('AiDeckPicker', () => {
  it("offers Random and the saved decks that bring a command zone, never a 60-card one, with the table's pick selected", async () => {
    const list = async () => [deck('a', 'Ezuri Elves', EZURI), deck('b', 'Jund', SIXTY), deck('c', 'Tivit', TIVIT)];
    render(createElement(AiDeckPicker, { current: 'Tivit', offer: true, disabled: false, onPick: () => undefined, list }));
    const select = (await screen.findByTestId('ai-deck')) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Random', 'Ezuri Elves', 'Tivit']);
    expect(select.value).toBe(TIVIT);
  });

  it("picks the deck's .dck, and Random as null", async () => {
    const onPick = vi.fn();
    render(createElement(AiDeckPicker, { current: null, offer: true, disabled: false, onPick, list: async () => [deck('a', 'Ezuri Elves', EZURI)] }));
    const select = (await screen.findByTestId('ai-deck')) as HTMLSelectElement;
    expect(select.value).toBe('');
    fireEvent.change(select, { target: { value: EZURI } });
    expect(onPick).toHaveBeenLastCalledWith(EZURI);
    fireEvent.change(select, { target: { value: '' } });
    expect(onPick).toHaveBeenLastCalledWith(null);
  });

  it('renders nothing before the decks are read, and nothing when none brings a command zone', async () => {
    let read = false;
    const list = async () => {
      read = true;
      return [deck('b', 'Jund', SIXTY)];
    };
    const { container } = render(createElement(AiDeckPicker, { current: null, offer: true, disabled: false, onPick: () => undefined, list }));
    expect(container.querySelector('[data-testid="ai-deck"]')).toBeNull();
    await vi.waitFor(() => expect(read).toBe(true));
    expect(container.querySelector('[data-testid="ai-deck"]')).toBeNull();
  });

  it('shows a held pick no saved deck carries by its own name, never as Random, and Random still clears it', async () => {
    const onPick = vi.fn();
    render(createElement(AiDeckPicker, { current: 'Old Krenko', offer: true, disabled: false, onPick, list: async () => [deck('a', 'Ezuri Elves', EZURI)] }));
    const select = (await screen.findByTestId('ai-deck')) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Random', 'Old Krenko', 'Ezuri Elves']);
    expect(select.selectedOptions[0]!.textContent).toBe('Old Krenko');
    fireEvent.change(select, { target: { value: '' } });
    expect(onPick).toHaveBeenLastCalledWith(null);
  });

  it('shows a held pick when no saved deck brings a command zone at all', async () => {
    render(createElement(AiDeckPicker, { current: 'Ezuri Elves', offer: true, disabled: false, onPick: () => undefined, list: async () => [] }));
    const select = (await screen.findByTestId('ai-deck')) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Random', 'Ezuri Elves']);
  });

  it('where the room seats no command decks, offers only Random beside the held pick, and nothing once it is Random', async () => {
    const onPick = vi.fn();
    const list = async () => [deck('a', 'Ezuri Elves', EZURI), deck('c', 'Tivit', TIVIT)];
    const { container, rerender } = render(createElement(AiDeckPicker, { current: 'Ezuri Elves', offer: false, disabled: false, onPick, list }));
    const select = (await screen.findByTestId('ai-deck')) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Random', 'Ezuri Elves']);
    fireEvent.change(select, { target: { value: '' } });
    expect(onPick).toHaveBeenLastCalledWith(null);
    rerender(createElement(AiDeckPicker, { current: null, offer: false, disabled: false, onPick, list }));
    expect(container.querySelector('[data-testid="ai-deck"]')).toBeNull();
  });

  it('reads the sections that bring a command zone as Forge does', () => {
    expect(bringsCommandZone(EZURI)).toBe(true);
    expect(bringsCommandZone('[Oathbreaker]\n1 Teferi\n[Signature Spell]\n1 X\n')).toBe(true);
    expect(bringsCommandZone(SIXTY)).toBe(false);
  });
});

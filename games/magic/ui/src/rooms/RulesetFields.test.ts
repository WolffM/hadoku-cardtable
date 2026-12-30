// @vitest-environment jsdom
/*
 * A ruleset's draft formats as one choice (decision 13 of wave 134): a "by seats" row first, then a
 * row per stored format. Choosing writes `draft.choice` (`null` for by seats); it locks with the rest.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { Ruleset } from '@hadoku/shared';
import { draftCard } from '@hadoku/shared/draft-card.testing';

import { RulesetDialog, rulesetOf, rulesetText } from './RulesetFields.tsx';

afterEach(cleanup);

const BOLT: Ruleset = {
  deck: { minMain: 25 },
  game: { startingLife: 3 },
  draft: {
    formats: [
      { title: '4-8 Player Draft', seats: [4, 8], packs: [{ size: 11, steps: null }, { size: 11, steps: null }, { size: 11, steps: null }] },
      {
        title: '2 Player Draft',
        seats: [2, 2],
        packs: Array.from({ length: 8 }, () => ({
          size: 8,
          steps: [
            { kind: 'pick' as const, n: 1 },
            { kind: 'burn' as const, n: 1 },
            { kind: 'pass' as const },
            { kind: 'pick' as const, n: 2 },
            { kind: 'burn' as const, n: 2 },
            { kind: 'pass' as const },
            { kind: 'pick' as const, n: 1 },
            { kind: 'burn-random' as const, n: 1 },
          ],
        })),
      },
    ],
    choice: null,
  },
};

/** The catalog as far as these tests ask it: every card whose name contains the text. */
const CATALOG = ['Smokestack', 'Atraxa, Grand Unifier', 'Atraxa, Praetors\' Voice', 'Black Lotus'];
const search = vi.fn(async (q: string) =>
  CATALOG.filter((name) => name.toLowerCase().includes(q.toLowerCase())).map((name, i) => draftCard({ cardId: `c${i}`, name, typeLine: 'Legendary Creature' })),
);

function dialog(initial: Ruleset | null, over: { disabled?: boolean; commandZone?: boolean } = {}) {
  const onSave = vi.fn();
  render(createElement(RulesetDialog, { title: 'Rules', testId: 'rules', initial, onSave, onClose: vi.fn(), search, ...over }));
  return { onSave };
}

/** Types into a picker and takes the match named `name` from its list. */
async function pickCard(testId: string, typed: string, name: string): Promise<void> {
  fireEvent.change(screen.getByTestId(testId), { target: { value: typed } });
  const option = await screen.findByText(name, { selector: `[data-testid="${testId}-option"] *` });
  fireEvent.mouseDown(option.closest('[role="option"]')!);
}

const radio = (testId: string): HTMLInputElement => screen.getByTestId(testId) as HTMLInputElement;

describe('the format choice', () => {
  it('lists "by seats" first, then each stored format, with by seats chosen while the ruleset names none', () => {
    dialog(BOLT);
    const rows = within(screen.getByTestId('ruleset-formats')).getAllByRole('radio');
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(['ruleset-choice-seats', 'ruleset-choice-0', 'ruleset-choice-1']);
    expect(radio('ruleset-choice-seats').checked).toBe(true);
    expect(radio('ruleset-choice-1').checked).toBe(false);
  });

  it('reads a stored choice back as the chosen row', () => {
    dialog({ ...BOLT, draft: { ...BOLT.draft, choice: 1 } });
    expect(radio('ruleset-choice-1').checked).toBe(true);
    expect(radio('ruleset-choice-seats').checked).toBe(false);
  });

  it('saves the chosen format as draft.choice, and by seats as null', () => {
    const { onSave } = dialog(BOLT);
    fireEvent.click(radio('ruleset-choice-1'));
    fireEvent.click(screen.getByTestId('rules-save'));
    expect(onSave).toHaveBeenLastCalledWith({ ...BOLT, draft: { ...BOLT.draft, choice: 1 } });

    cleanup();
    const again = dialog({ ...BOLT, draft: { ...BOLT.draft, choice: 0 } });
    fireEvent.click(radio('ruleset-choice-seats'));
    fireEvent.click(screen.getByTestId('rules-save'));
    expect(again.onSave).toHaveBeenLastCalledWith(BOLT);
  });

  it('shows each format by its title, seat range, packs as size × count, and its steps as glyphs', () => {
    dialog(BOLT);
    const two = screen.getByTestId('ruleset-format-1');
    expect(two.textContent).toContain('2 Player Draft');
    expect(within(two).getByTestId('ruleset-format-seats').textContent).toBe('2');
    expect(within(two).getByTestId('ruleset-format-packs').textContent).toBe('8 × 8');
    const steps = within(two).getAllByTestId('ruleset-step');
    expect(steps.map((s) => `${s.getAttribute('data-kind')}${s.getAttribute('data-n') ?? ''}`)).toEqual(['pick1', 'burn1', 'pass', 'pick2', 'burn2', 'pass', 'pick1', 'burn-random1']);
    const four = screen.getByTestId('ruleset-format-0');
    expect(within(four).getByTestId('ruleset-format-seats').textContent).toBe('4–8');
    expect(within(four).getByTestId('ruleset-format-packs').textContent).toBe('11 × 3');
    expect(within(four).queryAllByTestId('ruleset-step'), 'pick 1, pass draws no steps').toHaveLength(0);
  });

  it('draws the by-seats row as a glyph, with no sentence', () => {
    dialog(BOLT);
    expect(screen.getByTestId('ruleset-format-by-seats').textContent?.trim()).toBe('');
  });

  it('locks with the rest of the ruleset', () => {
    dialog(BOLT, { disabled: true });
    for (const r of within(screen.getByTestId('ruleset-formats')).getAllByRole('radio')) expect((r as HTMLInputElement).disabled).toBe(true);
  });

  it('draws no choice for a ruleset with no formats', () => {
    dialog({ deck: {}, game: {}, draft: { formats: [], choice: null } });
    expect(screen.queryByTestId('ruleset-formats')).toBeNull();
  });

  it('keeps the choice through the text round trip', () => {
    const chosen = { ...BOLT, draft: { ...BOLT.draft, choice: 1 } };
    const out = rulesetOf(rulesetText(chosen), chosen);
    expect(out.ok && out.ruleset.draft.choice).toBe(1);
  });
});

describe('the command zone and its presets', () => {
  const saved = (onSave: ReturnType<typeof vi.fn>): Ruleset => {
    fireEvent.click(screen.getByTestId('rules-save'));
    return onSave.mock.lastCall![0] as Ruleset;
  };

  it('Duel Commander sets its deck rules, its banned-as-commander list and 20 life; Commander clears the life to Forge\'s 40', () => {
    const { onSave } = dialog({ ...BOLT, game: { startingLife: 30 } });
    fireEvent.click(screen.getByTestId('ruleset-preset-duel-commander'));
    expect(screen.getByTestId('ruleset-command-tab-commander').getAttribute('aria-selected')).toBe('true');
    const duel = saved(onSave);
    expect(duel.deck).toMatchObject({ minMain: 100, maxMain: 100, maxCopies: 1, command: 'commander' });
    expect(duel.deck.bannedAsCommander).toContain('Edgar Markov');
    expect(duel.game).toEqual({ startingLife: 20 });

    fireEvent.click(screen.getByTestId('ruleset-preset-commander'));
    const commander = saved(onSave);
    expect(commander.deck.command).toBe('commander');
    expect(commander.deck.bannedAsCommander).toBeUndefined();
    expect(commander.game).toEqual({});
  });

  it('Canadian Highlander keeps the life the room set, and has no command zone', () => {
    const { onSave } = dialog({ ...BOLT, deck: { command: 'oathbreaker' }, game: { startingLife: 30 } });
    fireEvent.click(screen.getByTestId('ruleset-preset-chl'));
    const chl = saved(onSave);
    expect(chl.deck.command).toBeUndefined();
    expect(chl.deck.maxPoints).toBe(10);
    expect(chl.game).toEqual({ startingLife: 30 });
  });

  it('chooses the command zone by hand, and keeps it through the text round trip', () => {
    const { onSave } = dialog(BOLT);
    expect(screen.getByTestId('ruleset-command-tab-none').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByTestId('ruleset-command-tab-oathbreaker'));
    const ruleset = saved(onSave);
    expect(ruleset.deck.command).toBe('oathbreaker');
    expect(rulesetOf(rulesetText(ruleset), ruleset)).toEqual({ ok: true, ruleset });
  });

  it('seats decks with no commander beside a command zone, kept through a command preset and the round trip, gone with the zone', () => {
    const { onSave } = dialog(BOLT);
    expect(screen.queryByTestId('ruleset-plainDecks'), 'no command zone, nothing to sit beside').toBeNull();
    fireEvent.click(screen.getByTestId('ruleset-command-tab-commander'));
    fireEvent.click(screen.getByTestId('ruleset-plainDecks'));
    expect(screen.getByTestId('ruleset-plainDecks').getAttribute('aria-pressed')).toBe('true');
    const mixed = saved(onSave);
    expect(mixed.deck).toMatchObject({ command: 'commander', plainDecks: true });
    expect(rulesetOf(rulesetText(mixed), mixed)).toEqual({ ok: true, ruleset: mixed });

    fireEvent.click(screen.getByTestId('ruleset-preset-duel-commander'));
    expect(saved(onSave).deck).toMatchObject({ command: 'commander', plainDecks: true });

    fireEvent.click(screen.getByTestId('ruleset-command-tab-none'));
    expect(screen.queryByTestId('ruleset-plainDecks')).toBeNull();
    expect(saved(onSave).deck.plainDecks).toBeUndefined();
  });

  it("names the table's commander from the catalog, keeps it through the round trip and a preset with no command zone, and gives it up for a deck's own", async () => {
    const { onSave } = dialog(BOLT);
    const field = (): HTMLInputElement | null => screen.queryByTestId('ruleset-sharedCommander') as HTMLInputElement | null;
    await pickCard('ruleset-sharedCommander', 'smoke', 'Smokestack');
    expect(field()!.value).toBe('Smokestack');
    const shared = saved(onSave);
    expect(shared.game).toEqual({ startingLife: 3, sharedCommander: 'Smokestack' });
    expect(rulesetOf(rulesetText(shared), shared)).toEqual({ ok: true, ruleset: shared });

    fireEvent.click(screen.getByTestId('ruleset-preset-chl'));
    expect(saved(onSave).game).toEqual({ startingLife: 3, sharedCommander: 'Smokestack' });

    fireEvent.click(screen.getByTestId('ruleset-command-tab-commander'));
    expect(field(), 'a deck with its own command zone has no table commander to name').toBeNull();
    expect(saved(onSave)).toMatchObject({ deck: { command: 'commander' }, game: { startingLife: 3 } });

    fireEvent.click(screen.getByTestId('ruleset-command-tab-none'));
    expect(field()!.value).toBe('');
  });

  it("names every deck's commander under a Commander zone, in place of decks with none, kept by Commander's presets and gone with the zone", async () => {
    const { onSave } = dialog(BOLT);
    const field = (): HTMLInputElement | null => screen.queryByTestId('ruleset-commander') as HTMLInputElement | null;
    expect(field(), 'no command zone, no commander to give').toBeNull();
    fireEvent.click(screen.getByTestId('ruleset-command-tab-oathbreaker'));
    expect(field(), "an Oathbreaker's zone is not a commander's").toBeNull();

    fireEvent.click(screen.getByTestId('ruleset-preset-commander'));
    fireEvent.click(screen.getByTestId('ruleset-plainDecks'));
    await pickCard('ruleset-commander', 'atraxa', "Atraxa, Praetors' Voice");
    expect(screen.queryByTestId('ruleset-plainDecks'), 'every deck has the given commander').toBeNull();
    const given = saved(onSave);
    expect(given.deck).toMatchObject({ command: 'commander', commander: "Atraxa, Praetors' Voice", minMain: 100 });
    expect(given.deck.plainDecks).toBeUndefined();
    expect(rulesetOf(rulesetText(given), given)).toEqual({ ok: true, ruleset: given });

    fireEvent.click(screen.getByTestId('ruleset-preset-duel-commander'));
    expect(saved(onSave).deck.commander).toBe("Atraxa, Praetors' Voice");
    expect(screen.getByTestId('ruleset-preset-duel-commander').getAttribute('aria-pressed')).toBe('true');

    for (const off of ['ruleset-preset-oathbreaker', 'ruleset-preset-chl', 'ruleset-preset-default', 'ruleset-command-tab-none']) {
      fireEvent.click(screen.getByTestId('ruleset-preset-commander'));
      await pickCard('ruleset-commander', 'atraxa', "Atraxa, Praetors' Voice");
      fireEvent.click(screen.getByTestId(off));
      expect(saved(onSave).deck.commander, off).toBeUndefined();
    }
  });

  it('takes the table commander away when its box is emptied', () => {
    const { onSave } = dialog({ ...BOLT, game: { sharedCommander: 'Smokestack' } });
    fireEvent.change(screen.getByTestId('ruleset-sharedCommander'), { target: { value: '' } });
    expect(saved(onSave).game).toEqual({});
  });

  it('adds a card found by name to a list, once', async () => {
    const { onSave } = dialog(BOLT);
    await pickCard('ruleset-banned-add', 'lotus', 'Black Lotus');
    await pickCard('ruleset-banned-add', 'lotus', 'Black Lotus');
    expect((screen.getByTestId('ruleset-banned') as HTMLTextAreaElement).value).toBe('Black Lotus');
    expect(saved(onSave).deck.banned).toEqual(['Black Lotus']);
  });

  it('draws the preset the fields hold pressed, and none once a field moves off it', () => {
    dialog(BOLT);
    const pressed = (): string[] => screen.getAllByTestId(/^ruleset-preset-/).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-testid')!);
    expect(pressed()).toEqual([]);
    fireEvent.click(screen.getByTestId('ruleset-preset-duel-commander'));
    expect(pressed()).toEqual(['ruleset-preset-duel-commander']);
    fireEvent.change(screen.getByTestId('ruleset-startingLife'), { target: { value: '25' } });
    expect(pressed()).toEqual([]);
  });

  it('lists Default first, and pressing it after a preset takes the format back off, keeping the table commander and the draft choice', () => {
    const { onSave } = dialog({ ...BOLT, game: { startingLife: 3, sharedCommander: 'Smokestack' }, draft: { ...BOLT.draft, choice: 1 } });
    const presets = screen.getAllByTestId(/^ruleset-preset-/).map((b) => b.getAttribute('data-testid'));
    expect(presets[0]).toBe('ruleset-preset-default');
    expect(screen.getByTestId('ruleset-preset-default').getAttribute('aria-pressed'), 'a minimum deck and a life are set').toBe('false');

    fireEvent.click(screen.getByTestId('ruleset-preset-chl'));
    fireEvent.click(screen.getByTestId('ruleset-preset-default'));
    expect(screen.getByTestId('ruleset-preset-default').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('ruleset-preset-chl').getAttribute('aria-pressed')).toBe('false');
    expect(saved(onSave)).toEqual({ deck: {}, game: { sharedCommander: 'Smokestack' }, draft: { ...BOLT.draft, choice: 1 } });

    fireEvent.click(screen.getByTestId('ruleset-preset-oathbreaker'));
    fireEvent.click(screen.getByTestId('ruleset-command-tab-commander'));
    fireEvent.click(screen.getByTestId('ruleset-plainDecks'));
    fireEvent.click(screen.getByTestId('ruleset-preset-default'));
    expect(screen.getByTestId('ruleset-command-tab-none').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('ruleset-sharedCommander'), 'with no command zone the table commander can be named again').toBeTruthy();
    expect(saved(onSave)).toEqual({ deck: {}, game: {}, draft: { ...BOLT.draft, choice: 1 } });
  });

  it('offers no command zone where the decks are dealt from the library, unless the rules already set one', () => {
    dialog(BOLT, { commandZone: false });
    expect(screen.queryByTestId('ruleset-command')).toBeNull();
    expect(screen.getAllByTestId(/^ruleset-preset-/).map((b) => b.getAttribute('data-testid'))).toEqual(['ruleset-preset-default', 'ruleset-preset-chl']);

    cleanup();
    dialog({ ...BOLT, deck: { command: 'commander' } }, { commandZone: false });
    expect(screen.getByTestId('ruleset-command-tab-commander').getAttribute('aria-selected')).toBe('true');
  });
});

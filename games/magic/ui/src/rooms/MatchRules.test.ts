// @vitest-environment jsdom
/*
 * The room's Match rules: a Room settings button (it names no rule) and a
 * popover holding the switches and a tournament's deck policy — the leader edits, everybody else
 * reads them disabled.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { FREE_PICK } from '@hadoku/shared';

import { MatchRules } from './MatchRules.tsx';
import { toggledFreePick } from '../screens/constructed-mode/ClassicOptions.tsx';
import type { TableFormat } from '../screens/tables.ts';

afterEach(cleanup);

function props(over: Partial<Parameters<typeof MatchRules>[0]> = {}) {
  return {
    leader: true,
    disabled: false,
    handSmoothing: { on: true, onToggle: vi.fn() },
    freePick: { on: false, onToggle: vi.fn() },
    ...over,
  };
}

const open = () => fireEvent.click(screen.getByTestId('match-rules'));

describe('MatchRules', () => {
  it('is a plain Room settings button carrying no summary of what is on, and draws its switches only once opened', () => {
    render(createElement(MatchRules, props({ tournamentDecks: { value: 'locked', locked: false, onChange: vi.fn() } })));
    expect(screen.getByTestId('match-rules').textContent).toBe('Room settings');
    expect(screen.queryByTestId('hand-smoothing')).toBeNull();
    open();
    expect(screen.getByTestId('hand-smoothing').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('free-pick').getAttribute('aria-pressed')).toBe('false');
    expect((screen.getByTestId('tournament-decks-locked') as HTMLInputElement).checked).toBe(true);
  });

  it('a row is its label beside its switch — direct siblings, so the popover’s own grid can line every switch up (item 2)', () => {
    render(createElement(MatchRules, props()));
    open();
    const list = screen.getByTestId('match-rules-popover').querySelector('.room-settings__list');
    expect(list?.children.length, 'two cells per rule: a label, then its switch').toBe(4);
    expect(list?.children[0]?.textContent).toBe('Hand smoothing');
    expect(list?.children[1]).toBe(screen.getByTestId('hand-smoothing'));
    expect(screen.getByTestId('hand-smoothing').textContent).toBe('On');
    expect(screen.getByTestId('free-pick').textContent).toBe('Off');
  });

  it('a switch pressed is the caller’s to apply; a deck policy chosen likewise', () => {
    const onChange = vi.fn();
    const p = props({ tournamentDecks: { value: 'locked', locked: false, onChange } });
    render(createElement(MatchRules, p));
    open();
    fireEvent.click(screen.getByTestId('free-pick'));
    expect(p.freePick.onToggle).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId('tournament-decks-per-round'));
    expect(onChange).toHaveBeenCalledWith('per-round');
  });

  it('draws only the rules that apply: no tournament, no deck policy', () => {
    render(createElement(MatchRules, props()));
    open();
    expect(screen.queryByTestId('tournament-decks')).toBeNull();
  });

  it('All Random’s Lock decks is a rule like the others', () => {
    const lockDecks = { on: true, onToggle: vi.fn() };
    render(createElement(MatchRules, { leader: true, disabled: false, lockDecks }));
    expect(screen.getByTestId('match-rules').textContent).toBe('Room settings');
    open();
    expect(screen.queryByTestId('hand-smoothing')).toBeNull();
    fireEvent.click(screen.getByTestId('random-lock'));
    expect(lockDecks.onToggle).toHaveBeenCalledOnce();
  });

  it('draws nothing when no rule applies to the room', () => {
    render(createElement(MatchRules, { leader: true, disabled: false }));
    expect(screen.queryByTestId('match-rules')).toBeNull();
  });

  it('everybody but the leader opens the same popover and reads it, disabled', () => {
    render(createElement(MatchRules, props({ leader: false, tournamentDecks: { value: 'per-round', locked: false, onChange: vi.fn() } })));
    open();
    expect((screen.getByTestId('hand-smoothing') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('free-pick') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('tournament-decks-per-round') as HTMLInputElement).disabled).toBe(true);
  });

  it('the deck policy locks with the seats, whoever is looking', () => {
    render(createElement(MatchRules, props({ tournamentDecks: { value: 'locked', locked: true, onChange: vi.fn() } })));
    open();
    expect((screen.getByTestId('tournament-decks-locked') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('hand-smoothing') as HTMLButtonElement).disabled).toBe(false);
  });

  describe('the room’s rules', () => {
    const rules = { deck: { minMain: 30 }, game: {}, draft: { formats: [], choice: null } };

    it('the leader edits them in the ruleset editor, and Save is the caller’s to apply', () => {
      const onChange = vi.fn();
      render(createElement(MatchRules, props({ ruleset: { value: rules, locked: false, onChange } })));
      open();
      fireEvent.click(screen.getByTestId('room-ruleset'));
      fireEvent.change(screen.getByTestId('ruleset-startingLife'), { target: { value: '25' } });
      fireEvent.click(screen.getByTestId('room-rules-save'));
      expect(onChange).toHaveBeenCalledWith({ ...rules, game: { startingLife: 25 } });
      expect(screen.queryByTestId('room-rules')).toBeNull();
    });

    it('once the event starts the row is locked: everybody reads the rules, nobody saves them', () => {
      render(createElement(MatchRules, props({ ruleset: { value: rules, locked: true, onChange: vi.fn() } })));
      open();
      expect(screen.getByText('Rules').getAttribute('data-locked')).toBe('true');
      fireEvent.click(screen.getByTestId('room-ruleset'));
      expect((screen.getByTestId('ruleset-minMain') as HTMLInputElement).disabled).toBe(true);
      expect(screen.queryByTestId('room-rules-save')).toBeNull();
    });
  });

  // Every room type opens the same popover: a draft room's rope, clock and bots sit beside its hand smoothing.
  describe('a draft room', () => {
    const draft = (over: Partial<Parameters<typeof MatchRules>[0]> = {}) => ({
      leader: true,
      disabled: false,
      handSmoothing: { on: true, onToggle: vi.fn() },
      clock: { on: true, onToggle: vi.fn() },
      pickTimer: { value: { on: false, speed: 1 }, onChange: vi.fn() },
      draftBots: { value: 'model' as const, onChange: vi.fn() },
      ...over,
    });

    it('draws its rules as rows of the one list, in the Room settings popover', () => {
      render(createElement(MatchRules, draft()));
      open();
      const labels = [...screen.getByTestId('match-rules-popover').querySelectorAll('.room-settings__label')].map((el) => el.textContent);
      expect(labels).toEqual(['Hand smoothing', 'Chess clock', 'Pick timer', 'Bots']);
    });

    it("the leader switches the pick timer on and picks its speed; the room's setting is what is drawn", () => {
      const p = draft();
      const { rerender } = render(createElement(MatchRules, p));
      open();
      expect(screen.getByTestId('pick-timer').getAttribute('aria-pressed')).toBe('false');
      expect(screen.queryByTestId('pick-timer-speed')).toBeNull();
      fireEvent.click(screen.getByTestId('pick-timer'));
      expect(p.pickTimer.onChange).toHaveBeenLastCalledWith({ on: true, speed: 1 });

      rerender(createElement(MatchRules, { ...p, pickTimer: { ...p.pickTimer, value: { on: true, speed: 1 } } }));
      expect((screen.getByTestId('pick-timer-speed-1') as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getByTestId('pick-timer-speed-4'));
      expect(p.pickTimer.onChange).toHaveBeenLastCalledWith({ on: true, speed: 4 });
    });

    // The operator, 2026-11-07: "make sure i am able to selectively had pick timer and play timer seperately."
    it('the chess clock switches apart from the pick timer, either way round', () => {
      for (const clockOn of [true, false]) {
        for (const on of [true, false]) {
          cleanup();
          const p = draft({ clock: { on: clockOn, onToggle: vi.fn() }, pickTimer: { value: { on, speed: 1 }, onChange: vi.fn() } });
          render(createElement(MatchRules, p));
          open();
          expect(screen.getByTestId('chess-clock').getAttribute('aria-pressed')).toBe(String(clockOn));
          expect(screen.getByTestId('pick-timer').getAttribute('aria-pressed')).toBe(String(on));
          fireEvent.click(screen.getByTestId('chess-clock'));
          expect(p.clock!.onToggle).toHaveBeenCalledOnce();
          expect(p.pickTimer!.onChange).not.toHaveBeenCalled();
        }
      }
    });

    // The operator, 2026-11-28: the clock starts when the match is ready, or when both players are at the table.
    it("the leader picks when the clock starts, a row drawn only while the clock is on; the room's setting is what is drawn", () => {
      const onChange = vi.fn();
      const p = draft({ clock: { on: true, onToggle: vi.fn() }, clockStart: { value: 'seated', onChange } });
      const { rerender } = render(createElement(MatchRules, p));
      open();
      expect((screen.getByTestId('clock-start-seated') as HTMLInputElement).checked).toBe(true);
      expect(screen.getByText('Clock starts when both players are at the table')).toBeTruthy();
      fireEvent.click(screen.getByTestId('clock-start-ready'));
      expect(onChange).toHaveBeenLastCalledWith('ready');
      rerender(createElement(MatchRules, { ...p, clockStart: { value: 'ready', onChange } }));
      expect((screen.getByTestId('clock-start-ready') as HTMLInputElement).checked).toBe(true);
      rerender(createElement(MatchRules, { ...p, clock: { on: false, onToggle: vi.fn() } }));
      expect(screen.queryByTestId('clock-start-ready')).toBeNull();
    });

    it("the leader picks what the bots draft with; the room's setting is what is drawn", () => {
      const p = draft();
      const { rerender } = render(createElement(MatchRules, p));
      open();
      expect((screen.getByTestId('draft-bots-model') as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getByTestId('draft-bots-pick-order'));
      expect(p.draftBots.onChange).toHaveBeenLastCalledWith('pick-order');
      rerender(createElement(MatchRules, { ...p, draftBots: { ...p.draftBots, value: 'split' } }));
      expect((screen.getByTestId('draft-bots-split') as HTMLInputElement).checked).toBe(true);
    });

    it('a member who is not the leader reads every draft rule, disabled', () => {
      render(createElement(MatchRules, draft({ leader: false, pickTimer: { value: { on: true, speed: 2 }, onChange: vi.fn() } })));
      open();
      expect((screen.getByTestId('pick-timer') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId('pick-timer-speed-2') as HTMLInputElement).checked).toBe(true);
      expect((screen.getByTestId('pick-timer-speed-2') as HTMLInputElement).disabled).toBe(true);
      expect((screen.getByTestId('chess-clock') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId('draft-bots-model') as HTMLInputElement).disabled).toBe(true);
    });
  });
});

describe('toggledFreePick', () => {
  const formats = [
    { id: 'ZNR', family: 'standard' },
    { id: 'M21', family: 'standard' },
    { id: 'MH2', family: 'modern' },
  ] as unknown as TableFormat[];

  it('on: the whole library, browsed from the format the table was on', () => {
    expect(toggledFreePick(formats, 'MH2', { family: 'standard', era: '' })).toEqual({ pool: FREE_PICK, browse: { family: 'modern', era: '' } });
  });

  it('off: the era being browsed, else that format’s first', () => {
    expect(toggledFreePick(formats, FREE_PICK, { family: 'standard', era: 'M21' })).toEqual({ pool: 'M21' });
    expect(toggledFreePick(formats, FREE_PICK, { family: 'modern', era: '' })).toEqual({ pool: 'MH2' });
  });
});

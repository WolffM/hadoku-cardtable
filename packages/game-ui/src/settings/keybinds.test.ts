// @vitest-environment jsdom
/*
 * A game's key map: chords named the same way when a key is chosen and when it is pressed, a saved choice
 * over each action's defaults, one action a chord; and the Gameplay tab's keys, which save the player's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const store = vi.hoisted(() => ({ prefs: null as Record<string, unknown> | null, saved: [] as Record<string, unknown>[] }));
vi.mock('@wolffm/prefs-client/react', () => ({
  usePrefs: () => ({
    prefs: store.prefs,
    save: (patch: Record<string, unknown>) => {
      store.saved.push(patch);
      return Promise.resolve();
    },
    loading: false,
    error: null,
  }),
}));

import { actionOf, chordOf, defaultKeys, keyMapOf, rebind, type KeyAction } from './keybinds.ts';
import { CARDTABLE_SETTINGS_TABS, registerSettings, type SettingsParts } from './Settings.tsx';

const ACTIONS: readonly KeyAction<'go' | 'back' | 'undo'>[] = [
  { id: 'go', label: 'Go', keys: ['Space', 'Enter'] },
  { id: 'back', label: 'Back', keys: [] },
  { id: 'undo', label: 'Undo', keys: ['Ctrl+Z'] },
];

const key = (k: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) => ({ key: k, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

afterEach(() => {
  cleanup();
  store.prefs = null;
  store.saved = [];
});

describe('chords', () => {
  it('names a key with its modifiers, a letter in capitals and the space bar as Space', () => {
    expect(chordOf(key(' '))).toBe('Space');
    expect(chordOf(key('Enter'))).toBe('Enter');
    expect(chordOf(key('z', { ctrlKey: true }))).toBe('Ctrl+Z');
    expect(chordOf(key('A', { shiftKey: true }))).toBe('Shift+A');
    expect(chordOf(key('Escape', { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true }))).toBe('Ctrl+Alt+Shift+Meta+Escape');
  });

  it('a modifier alone is no chord', () => {
    for (const k of ['Control', 'Shift', 'Alt', 'Meta', 'Dead', '']) expect(chordOf(key(k, { ctrlKey: k === 'Control' }))).toBeNull();
  });
});

describe('the key map', () => {
  it('a saved choice over each action’s defaults; anything else saved is ignored', () => {
    expect(keyMapOf(ACTIONS, undefined)).toEqual(defaultKeys(ACTIONS));
    expect(keyMapOf(ACTIONS, { back: ['Escape'], undo: [], retired: ['X'], go: 'Space' })).toEqual({ go: ['Space', 'Enter'], back: ['Escape'], undo: [] });
    expect(keyMapOf(ACTIONS, { go: [1] }).go, 'not a list of keys').toEqual(['Space', 'Enter']);
  });

  it('a chord two actions claim stays with the first', () => {
    expect(keyMapOf(ACTIONS, { back: ['Enter'] })).toEqual({ go: ['Space', 'Enter'], back: [], undo: ['Ctrl+Z'] });
  });

  it('rebinding takes the chord from whoever had it; clearing leaves the action no key', () => {
    const map = rebind(defaultKeys(ACTIONS), 'back', 'Space');
    expect(map).toEqual({ go: ['Enter'], back: ['Space'], undo: ['Ctrl+Z'] });
    expect(actionOf(map, 'Space')).toBe('back');
    expect(actionOf(map, 'Ctrl+Z')).toBe('undo');
    expect(actionOf(map, 'X')).toBeNull();
    expect(rebind(map, 'undo', null).undo).toEqual([]);
  });
});

describe('the Gameplay tab’s keys', () => {
  function drawGameplay(keys?: readonly KeyAction[]): void {
    const parts: SettingsParts = { Game: () => null, Sound: () => null, prefs: () => ({}) as never, defaultScale: 1, onScaled: () => undefined, ...(keys === undefined ? {} : { keys }) };
    registerSettings(parts);
    render(createElement(() => CARDTABLE_SETTINGS_TABS.find((t) => t.id === 'game')!.render()));
  }

  it('a game with no key map draws no keys', () => {
    drawGameplay();
    expect(screen.queryByTestId('settings-keys')).toBeNull();
  });

  it('shows each action’s keys, and the next key pressed after choosing one is its one key', () => {
    store.prefs = { keys: { back: ['Escape'] } };
    drawGameplay(ACTIONS);
    expect(screen.getByTestId('settings-key-go').textContent).toBe('Space · Enter');
    expect(screen.getByTestId('settings-key-back').textContent).toBe('Escape');
    const undo = screen.getByTestId('settings-key-undo');
    fireEvent.click(undo);
    expect(undo.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(undo, { key: 'Shift' });
    fireEvent.keyDown(undo, { key: 'Tab' });
    expect(store.saved, 'a modifier alone chooses nothing, and Tab moves on').toEqual([]);
    fireEvent.keyDown(undo, { key: 'Enter' });
    expect(store.saved).toEqual([{ keys: { go: ['Space'], back: ['Escape'], undo: ['Enter'] } }]);
    expect(undo.getAttribute('aria-pressed')).toBe('false');
  });

  it('a key pressed on a row not being chosen is the button’s own; clear and reset save', () => {
    drawGameplay(ACTIONS);
    fireEvent.keyDown(screen.getByTestId('settings-key-go'), { key: 'x' });
    expect(store.saved).toEqual([]);
    expect((screen.getByTestId('settings-key-back-clear') as HTMLButtonElement).disabled, 'nothing to clear').toBe(true);
    fireEvent.click(screen.getByTestId('settings-key-undo-clear'));
    fireEvent.click(screen.getByTestId('settings-keys-reset'));
    expect(store.saved).toEqual([{ keys: { go: ['Space', 'Enter'], back: [], undo: [] } }, { keys: {} }]);
  });
});

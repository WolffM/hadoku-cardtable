// @vitest-environment jsdom
/*
 * What a game that hands in less gets: no Gameplay section, no Gameplay tab; no Sound section, game-ui's own,
 * its tracks named as they are unless the game hands in `trackName`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@wolffm/prefs-client/react', () => import('./prefs-stub.testing.ts'));

import { PAGE_TOOLBAR } from '../chrome/pageToolbar.tsx';
import { setRolePlayer, setScreenMusic, setTrackNames } from '../sound/index.ts';
import { prefsStub } from './prefs-stub.testing.ts';
import { CardtableSettings, registerSettings, settingsTabs, type SettingsParts } from './Settings.tsx';

const BARE: SettingsParts = { prefs: () => ({}) as never, defaultScale: 1, onScaled: () => undefined };

afterEach(() => {
  cleanup();
  prefsStub.reset();
  setRolePlayer(null);
});

describe('a game that hands in no Gameplay and no Sound section', () => {
  it('draws Display, Motion and Sound, and has no Gameplay tab', () => {
    registerSettings(BARE);
    const { container } = render(createElement(CardtableSettings));
    expect([...container.querySelectorAll('legend')].map((legend) => legend.textContent)).toEqual(['Display', 'Motion', 'Sound']);
    expect(settingsTabs().map((tab) => tab.label)).toEqual(['Display', 'Sound']);
    expect(screen.getByTestId('settings-sound-on')).toBeTruthy();
  });

  it('names the playing track as it is, and through `trackName` when the game hands one in', () => {
    setRolePlayer({ play: () => undefined, loop() {}, nowPlaying: () => ({ role: 'music.lobby', file: 'music-a/take-1.ogg' }) });
    setTrackNames({ 'music-a/take-1.ogg': 'UB · deep current' });
    setScreenMusic('music.lobby');
    const soundTab = () => createElement(() => settingsTabs().find((tab) => tab.id === 'sound')!.render());
    registerSettings(BARE);
    render(soundTab());
    expect(screen.getByTestId('settings-music-track').textContent).toBe('UB · deep current');
    cleanup();
    registerSettings({ ...BARE, trackName: (name) => name.replace(/^UB · /, '') });
    render(soundTab());
    expect(screen.getByTestId('settings-music-track').textContent).toBe('deep current');
  });
});

describe('the page toolbar’s settings', () => {
  it('are `settingsTabs()`’s once a game registers: Gameplay when it hands in `Game`, none when not', () => {
    const tabs = () => (typeof PAGE_TOOLBAR.settings === 'object' ? PAGE_TOOLBAR.settings.appTabs : undefined)?.map((tab) => tab.id);
    registerSettings({ ...BARE, Game: () => null });
    expect(tabs()).toEqual(['game', 'display', 'sound']);
    registerSettings(BARE);
    expect(tabs()).toEqual(['display', 'sound']);
  });
});

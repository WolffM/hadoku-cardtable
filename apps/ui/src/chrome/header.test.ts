// @vitest-environment jsdom
/*
 * The two things wave 21 §A promised about the header, driven rather than
 * described.
 *
 * 1. The title is the CATALOGUE's name for this app, not a literal in this
 *    repo. `__HADOKU_APP_NAME__` is a vite `define` filled from
 *    `@wolffm/catalogue` at config time (`app-name.ts`, mirrored in the root
 *    `vitest.config.ts` — without that mirror the constant is a bare
 *    ReferenceError and the header renders NOTHING, which surfaces as an
 *    unrelated-looking "unable to find element").
 * 2. It is a real LINK home. The operator, 2026-09-26: *"'Card Table' at the
 *    top should be clickable and bring you back to the entry page."* An
 *    `onClick` on a heading would satisfy a click and nothing else, so what is
 *    asserted is the anchor: queried BY ROLE, which is the same thing a
 *    keyboard or a screen reader resolves, and carrying `href="#/"`.
 *
 * `.test.ts`, not `.test.tsx`, and `createElement` instead of JSX — the root
 * vitest config globs `apps/*\/src/**\/*.test.ts` and a `.tsx` test is not
 * collected (`screens/lobby.test.ts` explains the same constraint). The
 * `@vitest-environment jsdom` pragma has to be line 1 or `environment` stays
 * `node` and every DOM call throws.
 *
 * This renders the REAL `App`, because the header is authored there — that is
 * the fleet's convention and the place its audit reads it
 * (`check-header-fleet.mjs`, `appHeaderTitle`). A test that mounted `AppChrome`
 * with a header of its own would prove nothing about what ships.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@wolffm/prefs-client', async () => ({
  whoami: () =>
    Promise.resolve({ userId: 'u-test', userType: 'friend' as const, name: 'Test Friend' }),
  // A client with nothing saved: the app connects its sound settings to it on mount.
  createPrefsClient: (await import('@hadoku/ui-shell/prefs/testing')).createFakePrefs().createPrefsClient,
}));
// The gear's game section reads the saved preferences; nothing here is about them.
vi.mock('@wolffm/prefs-client/react', () => import('@hadoku/game-ui/settings/prefs-stub.testing.ts'));

import { prefsStub } from '@hadoku/game-ui/settings/prefs-stub.testing.ts';
import { App } from '../App.tsx';
import { currentRoute } from '@hadoku/game-ui/screens/route.ts';
import { DISCORD_INVITE_URL, GITHUB_REPO_URL } from '@hadoku/game-ui/chrome/HeaderLinks.tsx';

afterEach(() => {
  cleanup();
  prefsStub.reset();
  vi.restoreAllMocks();
});

describe('the standard child-app header', () => {
  it('titles the app from the catalogue, not from a literal in this repo', () => {
    render(createElement(App));

    // The fallback `?? APP_ID` in `app-name.ts` is a lowercase id, visibly
    // wrong on purpose — a catalogue release that does not know this app yet.
    // If that is what we are rendering, the name is not coming from the
    // catalogue and this test has to say so rather than pass on a string match.
    expect(__HADOKU_APP_NAME__).not.toBe('cardtable');

    const title = screen.getByRole('link', { name: __HADOKU_APP_NAME__ });
    expect(title.textContent).toBe(__HADOKU_APP_NAME__);

    // Inside the fleet header's own title box, which is what `AppHeader` wraps a
    // node title in — so this is the header's title and not some other link
    // that happens to read the same.
    expect(title.closest('.app-header__title')).not.toBeNull();
  });

  it('makes the title a real link to the entry page', () => {
    render(createElement(App));

    const title = screen.getByRole('link', { name: __HADOKU_APP_NAME__ });
    expect(title.tagName).toBe('A');
    expect(title.getAttribute('href')).toBe('#/');

    // The heading stays INSIDE the link — the shape `AppHeader`'s node title is
    // documented for, and what keeps the page with an <h1> at all.
    expect(title.querySelector('h1')?.textContent).toBe(__HADOKU_APP_NAME__);
  });

  it("goes home from a room's own page, whose address is a path, not a hash", async () => {
    // A room lives at `room/<id>`, and `#/` names nothing, so on that address the link's own
    // hash leaves the route on the room: pressing it must navigate, not merely rewrite the hash.
    history.replaceState(null, '', `${import.meta.env.BASE_URL}room/r-home`);
    try {
      render(createElement(App));
      expect(currentRoute()).toEqual({ kind: 'room', roomId: 'r-home' });

      fireEvent.click(screen.getByRole('link', { name: __HADOKU_APP_NAME__ }));

      await vi.waitFor(() => expect(currentRoute()).toEqual({ kind: 'lobby' }));
      expect(location.pathname).toBe(import.meta.env.BASE_URL);
    } finally {
      history.replaceState(null, '', import.meta.env.BASE_URL);
    }
  });
});

describe('the Discord link', () => {
  it('sits in the header actions, before the theme picker, and opens the invite in a new tab', () => {
    render(createElement(App));

    const link = screen.getByRole('link', { name: 'Discord' });
    expect(link.getAttribute('href')).toBe(DISCORD_INVITE_URL);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    const actions = link.closest('.app-header__actions');
    expect(actions?.firstElementChild).toBe(link);
  });
});

describe('the GitHub link', () => {
  it('sits right after the Discord link and opens the repo in a new tab', () => {
    render(createElement(App));

    const link = screen.getByRole('link', { name: 'GitHub' });
    expect(link.getAttribute('href')).toBe(GITHUB_REPO_URL);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.previousElementSibling).toBe(screen.getByRole('link', { name: 'Discord' }));
  });
});

/*
 * 2026-10-30: the operator made the fleet's popout the one place for settings
 * (after 2026-10-10 had moved the game's out of it). Since task-ui-components 4.22
 * the popout is tabbed, and the game's sections are tabs of their own after the
 * site's (2026-10-31: *"let's organize our settings by tabs"*). No screen draws a
 * gear of its own.
 */
describe('the game’s settings are in the header’s popout', () => {
  it('as tabs of their own after the site’s, each holding its sections, and the screen draws no second gear', () => {
    render(createElement(App));
    expect(screen.queryByTestId('settings-gear')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'User settings' }));
    const popout = document.querySelector('.settings-popout__panel');
    expect(popout, 'the fleet’s popout opened').not.toBeNull();
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs.slice(-3), 'the game’s tabs, last').toEqual(['Gameplay', 'Display', 'Sound']);
    expect(tabs, 'no catch-all App tab').not.toContain('App');
    expect(screen.getByRole('tab', { name: 'Gameplay' }).getAttribute('aria-selected'), 'nothing remembered: the game’s first tab').toBe('true');
    for (const [tab, sections] of [
      ['Gameplay', ['settings-game', 'settings-experimental', 'settings-keys']],
      ['Display', ['settings-display', 'settings-motion']],
      ['Sound', ['settings-sound']],
    ] as const) {
      fireEvent.click(screen.getByRole('tab', { name: tab }));
      const panel = screen.getByRole('tabpanel');
      expect(popout!.contains(panel), `${tab}: inside the popout`).toBe(true);
      expect([...panel.querySelectorAll('fieldset')].map((f) => f.dataset.testid), tab).toEqual(sections);
    }
  });
});

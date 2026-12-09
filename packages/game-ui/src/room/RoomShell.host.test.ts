// @vitest-environment jsdom
/*
 * RoomShell as cardtable hosts it: the room's own origin, the viewer's tier, the chat column, the
 * room key and its refusals, the content's one mount, and the page's theme.
 *
 * The interesting cases are the ones where the room does NOT appear: a table
 * that will not draw because chat is unavailable is an outage, and a room key
 * we guessed is two unrelated groups sharing a chat.
 *
 * The exception is the theme. There, dropping a value is the bug: `RoomChrome`
 * reads a falsy `theme` prop as "consult my own store, then hard-code `dark`",
 * so a name we refuse to forward becomes an actively wrong `dark` chrome beside
 * a light page — the split-theme bug. `watchpartyTheme`'s comment in
 * `RoomShell.tsx` quotes the shipped code that makes that true.
 *
 * A file of its own beside `RoomShell.test.ts`, which stands in for the chrome
 * differently: a file takes one factory per module. `.test.ts`, not `.test.tsx`,
 * and `createElement` instead of JSX — the root vitest config globs
 * `packages/*\/src/**\/*.test.ts` and a `.tsx` test is not collected. jsdom,
 * because the chrome renders.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement, useLayoutEffect, useRef, type ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

import { withoutComments } from '../css-source.testing.ts';

/*
 * A theme name this install's `Theme` union does not contain.
 *
 * The scenario it stands in for is real and not hypothetical: `watchparty-ui`
 * takes `@wolffm/themes` as a plain dependency (`^5.8.5`), not a peer, so a
 * host outside that range resolves a second nested copy and two distinct
 * unions exist. `THEMES` is asserted below rather than eyeballed, so this stays
 * honest if a future `@wolffm/themes` ships an `aurora` family.
 *
 * `vi.hoisted`, because `vi.mock` factories are hoisted above every import and
 * a plain `const` would be out of scope inside one.
 */
const { UNKNOWN_THEME, viewer } = vi.hoisted(() => ({
  UNKNOWN_THEME: 'aurora-dusk',
  /** The tier whoami answers with; a spec sets it before rendering. */
  viewer: { tier: 'friend' as 'friend' | 'guest' },
}));

vi.mock('@wolffm/prefs-client', () => ({
  whoami: () =>
    Promise.resolve({ userId: 'u-test', userType: viewer.tier, name: 'Test Friend' }),
}));

vi.mock('@wolffm/watchparty-ui/room-chrome.css', () => ({}));

vi.mock('@wolffm/watchparty-ui/room-chrome', () => ({
  /*
   * Stands in for the real component, reproducing its shipped fallback rather
   * than testing watchparty's code: a truthy `theme` prop is honoured
   * VERBATIM and unvalidated, and only a FALSY one reaches the
   * store-then-`dark` path. `theme || 'dark'` is that branch exactly;
   * `theme ?? 'dark'` would not be, because it would let `''` through as a
   * theme the real chrome would reject.
   */
  RoomChrome: ({
    theme,
    userType,
    serverOrigin,
    roomOrigin,
    collapsible,
    children,
  }: {
    theme?: string;
    userType?: string;
    serverOrigin?: string;
    roomOrigin?: string;
    collapsible?: boolean;
    children: ReactNode;
  }) =>
    // The real chrome's own content column, so the host's rules for its child are tested against it.
    createElement(
      'div',
      { 'data-testid': 'room-chrome', 'data-theme': theme || 'dark', 'data-user-type': userType, 'data-server-origin': serverOrigin, 'data-room-origin': roomOrigin, 'data-collapsible': String(collapsible ?? true) },
      createElement('div', { className: 'wp-room-chrome-frame__content' }, children),
    ),
}));

/*
 * The page's theme, forced to a name outside the union. Spreads the real module
 * so `THEMES` below is the shipped list and not a fixture — the assertion that
 * `UNKNOWN_THEME` is genuinely unknown has to be made against the real union to
 * mean anything.
 */
vi.mock('@wolffm/themes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@wolffm/themes')>()),
  useHadokuTheme: () => ({ theme: UNKNOWN_THEME }),
}));

// The vi.mock calls above are hoisted above these imports by vitest's
// transform, so the mocked modules are in place before RoomShell loads them.
import { THEMES } from '@wolffm/themes';

import { RoomShell, appOrigin, roomKeyFor, watchpartyTheme } from './RoomShell.tsx';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  viewer.tier = 'friend';
});

/*
 * The room is cardtable's: the chrome's whole room socket goes to `roomOrigin`, this app's own
 * origin, and only the characters' art still comes from watchparty's `serverOrigin`.
 */
describe('roomOrigin (the room served by cardtable)', () => {
  it('passes this app’s own origin as the room’s, never watchparty’s', async () => {
    render(createElement(RoomShell, { roomId: 'm-test', children: createElement('div', null, 'content') }));
    const chrome = await waitFor(() => screen.getByTestId('room-chrome'));
    const { serverOrigin, roomOrigin } = chrome.dataset;
    expect(roomOrigin).toBe(appOrigin());
    expect(roomOrigin).not.toBe(serverOrigin);
    expect(roomOrigin).not.toMatch(/\/watchparty$/);
  });
});

describe('the viewer\'s tier', () => {
  /*
   * The chrome reads `public` as signed out: no display name for chat (`Md()` in
   * `dist/chunks/index-*.js`, 0.45.13) and a sign-in redirect on hadoku.me. A
   * guest is signed in, so the chrome must hear `guest`, which it ranks itself.
   */
  it('reaches the chrome as the tier whoami answered, a guest included', async () => {
    viewer.tier = 'guest';
    render(createElement(RoomShell, { roomId: 'm-test', children: createElement('div', null, 'content') }));
    await waitFor(() => expect(screen.getByTestId('room-chrome').dataset.userType).toBe('guest'));
  });
});

/* The chat hides and shows the same way on every screen of a room: the chrome's own Hide chat is never turned off. */
describe('the chat column', () => {
  it('is collapsible whatever the room is showing', async () => {
    render(createElement(RoomShell, { roomId: 'r-0123456789ab', children: createElement('div', null, 'the lobby') }));
    await waitFor(() => expect(screen.getByTestId('room-chrome').dataset.collapsible).toBe('true'));
  });
});

describe('the room key for a pod or match', () => {
  it('prefixes ids watchparty will accept without provisioning', () => {
    expect(roomKeyFor('m-090bf01ba811')).toBe('cardtable-m-090bf01ba811');
    expect(roomKeyFor('e2e-two-friends')).toBe('cardtable-e2e-two-friends');
  });

  it('refuses rather than coerces, so two ids cannot collapse into one room', () => {
    // Uppercase is the live hazard: lowercasing "AB" and "ab" would put two
    // unrelated groups in one room, each reading the other's chat.
    expect(roomKeyFor('M-090BF01BA811')).toBeNull();
    expect(roomKeyFor('pod_1')).toBeNull();
    expect(roomKeyFor('pod 1')).toBeNull();
    expect(roomKeyFor('')).toBeNull();
  });

  it('refuses an id past watchparty\'s 40-character bound', () => {
    expect(roomKeyFor('a'.repeat(40))).toBe(`cardtable-${'a'.repeat(40)}`);
    expect(roomKeyFor('a'.repeat(41))).toBeNull();
  });
});

describe('the content of a room', () => {
  it('mounts once, inside the chrome — never alone first and again when whoami answers', async () => {
    // Recorded at commit (a layout effect), so by the time the chrome is in the
    // DOM every mount that has happened is counted — a content drawn alone first
    // and again inside the chrome reads two, the first of them outside.
    const mounts: boolean[] = [];
    function Content() {
      const ref = useRef<HTMLDivElement>(null);
      useLayoutEffect(() => {
        mounts.push(ref.current?.closest('[data-testid="room-chrome"]') != null);
      }, []);
      return createElement('div', { ref, 'data-testid': 'content' });
    }

    render(createElement(RoomShell, { roomId: 'm-test', children: createElement(Content) }));
    await waitFor(() => screen.getByTestId('room-chrome'));

    expect(mounts).toEqual([true]);
  });

  // A joiner's room screen is drawn before its join, with no chat (the site's `App.tsx` gates the
  // room id on `useJoined`), and the chrome wraps it once the join lands. Remounted there, it
  // dropped the joiner's open Room settings and connected its draft socket twice.
  it('stays mounted when the chrome wraps it after the join, and when it goes again', async () => {
    let mounts = 0;
    let unmounts = 0;
    function Content() {
      useLayoutEffect(() => {
        mounts += 1;
        return () => {
          unmounts += 1;
        };
      }, []);
      return createElement('div', { 'data-testid': 'content' });
    }
    const content = createElement(Content);

    const view = render(createElement(RoomShell, { roomId: null, children: content }));
    expect(screen.getByTestId('content')).toBeTruthy();
    view.rerender(createElement(RoomShell, { roomId: 'r-cube', children: content }));
    await waitFor(() => expect(screen.getByTestId('room-chrome').contains(screen.getByTestId('content'))).toBe(true));
    view.rerender(createElement(RoomShell, { roomId: null, children: content }));
    expect(screen.queryByTestId('room-chrome')).toBeNull();
    expect(screen.getByTestId('content')).toBeTruthy();

    expect({ mounts, unmounts }).toEqual({ mounts: 1, unmounts: 0 });
  });

  // A portal's two nodes between the chrome and the screen stop `chrome.css`'s rules for a
  // content's own child from reaching it — a phone's Gauntlet board kept the shell's padding and
  // clipped its pool names. Every such rule is read from the sheet.
  it('is still what the chrome styles as its content’s own child, bare and inside the chrome', async () => {
    const sheet = withoutComments(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/ui-shell/src/chrome/chrome.css'), 'utf8'));
    const childRules = [...sheet.matchAll(/([^{}]+)\{/g)]
      .map((m) => m[1]!.trim())
      .filter((list) => /(?:cardtable-chrome|wp-room-chrome-frame)__content > (?:\*|\.shell)/.test(list) && !list.startsWith('@'));
    expect(childRules.length, 'the sheet still has its content-child rules').toBeGreaterThanOrEqual(3);
    const screenEl = createElement('div', { className: 'shell shell--fit', 'data-testid': 'fit-screen' });

    const outer = document.createElement('div');
    outer.className = 'cardtable-chrome__content';
    document.body.append(outer);
    const view = render(createElement(RoomShell, { roomId: null, children: screenEl }), { container: outer });
    const bare = screen.getByTestId('fit-screen');
    for (const list of childRules.filter((l) => l.includes('cardtable-chrome__content'))) expect(bare.matches(list), `bare: ${list}`).toBe(true);

    view.rerender(createElement(RoomShell, { roomId: 'r-cube', children: screenEl }));
    await waitFor(() => expect(screen.getByTestId('room-chrome').contains(bare)).toBe(true));
    expect(screen.getByTestId('fit-screen'), 'the same element').toBe(bare);
    for (const list of childRules.filter((l) => l.includes('wp-room-chrome-frame__content'))) expect(bare.matches(list), `in the chrome: ${list}`).toBe(true);
    outer.remove();
  });
});

/*
 * The runtime half of passing the page's theme through. The compile-time half is `watchpartyTheme`'s
 * `Theme` return type, with no `| undefined`: a re-added `?? undefined` body
 * stops typechecking. But `Theme` is erased at runtime, so nothing in the types
 * says the function does not *also* drop the value some other way — a re-added
 * `THEMES.includes(...)` filter that returned `'dark'` instead of `undefined`
 * would compile happily and reinstate the bug. These two assert the behaviour.
 *
 * A test that pins the page theme at `'light'` does not cover this: `'light'`
 * IS in `THEMES`, so the old filter returned `'light'` too, and such a test is
 * green either way.
 */
describe('a host theme outside the chrome union still reaches the chrome', () => {
  it('returns an unrecognised theme name rather than dropping it', () => {
    // The premise, asserted rather than assumed: this name really is outside
    // the union `watchpartyTheme` claims to return.
    expect(THEMES as readonly string[]).not.toContain(UNKNOWN_THEME);

    const passed = watchpartyTheme(UNKNOWN_THEME);

    expect(passed).toBe(UNKNOWN_THEME);
    // Named separately because `undefined` is the one value that cannot be
    // ignored downstream: it is what sends the chrome to its own `dark`.
    expect(passed).not.toBeUndefined();
    // And not silently substituted either — a filter that fell back to a
    // *valid* theme would satisfy the type and still be the bug.
    expect(THEMES as readonly string[]).not.toContain(passed);
  });

  it('renders the chrome with that name on data-theme, not its own dark default', async () => {
    render(
      createElement(RoomShell, {
        roomId: 'm-test',
        children: createElement('div', null, 'content'),
      }),
    );

    // whoami is a promise, so the chrome appears on a later tick.
    const roomChrome = await waitFor(() => screen.getByTestId('room-chrome'));

    expect(roomChrome.getAttribute('data-theme')).toBe(UNKNOWN_THEME);
    // Spelled out because `dark` is the specific wrong answer the shipped
    // chrome produces for a falsy prop, and the split-theme bug was exactly a
    // `dark` chrome beside a light page.
    expect(roomChrome.getAttribute('data-theme')).not.toBe('dark');
  });
});

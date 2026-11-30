/*
 * The app's chrome: everything above the screens, and the boundary anything that replaces it has
 * to honour. It is deliberately thin: everything it renders belongs to the platform. `App.tsx`
 * authors the fleet's `<AppHeader>` (with the game's settings tabs in its gear, through `appTabs`)
 * and this file slots it in INSIDE `HadokuThemeRoot`, the one place it is themeable. `main.tsx`
 * mounts and nothing else; screens own themselves.
 *
 * ## What it guarantees to whatever it wraps
 *
 * 1. **The theme tokens are defined and resolved.** `--color-*` and `--hdk-*` exist by the time a
 *    child paints, and `data-theme` is on <html> AND mirrored onto `.cardtable-chrome`, so a
 *    descendant resolves light/dark from either. This is the one channel between chrome and
 *    screens; there is no theme value on any prop.
 * 2. **`color-scheme` matches the theme**, via `data-dark-theme` on the container, so native
 *    controls and scrollbars are not the wrong half.
 * 3. **One content region, and it grows.** `.cardtable-chrome__content` is a column flex item with
 *    `min-height: 0`, and its direct child gets `flex: 1 1 auto; min-height: 0` (`chrome.css`). A
 *    screen may assume the viewport minus the header and may scroll inside it.
 * 4. **`window.matchMedia` exists** before any child effect runs (`ensureMatchMedia()`, at module
 *    load; `matchMedia.ts` has the upstream bug it absorbs).
 * 5. **Exactly one chrome per page.** Watchparty's store and socket are module singletons; a second
 *    `RoomChrome` shares and then tears down the first one's connection.
 *
 * A screen may assume its own props and the CSS tokens above, nothing else: no chrome context, no
 * global this file sets. When a screen needs the viewer or the theme, it takes it as a prop from
 * `App.tsx` (which reads `useWhoami()` once) or reads `data-theme` in CSS.
 *
 * A replacement wrapper must also bring the two seams `chrome.css` carries: the island rules (the
 * draft table and its neighbours paint from the table's own dark palette, and a light theme's ink
 * must not reach them) and the header's edge buffer and title-link rules.
 *
 * Theming is not ours: `<HadokuThemeRoot>` owns the theme, its persistence and the picker. There
 * is no local `useTheme` in this repo and there must never be one (eight apps each hand-copied
 * one and drifted).
 */

import { useRef, type ReactNode, type RefObject } from 'react';
import { HadokuThemeRoot, useHadokuTheme } from '@wolffm/themes';
import { ensureMatchMedia } from './matchMedia.ts';
import './chrome.css';
import './trim.css';

// Before anything from @wolffm/themes runs an effect: one of them calls
// `window.matchMedia` unguarded. See `matchMedia.ts` for why that is ours to
// absorb and what removes this again.
ensureMatchMedia();

export interface AppChromeProps {
  /** The shared header, as `App` authored it. Rendered inside the theme root. */
  header: ReactNode;
  children: ReactNode;
}

export function AppChrome({ header, children }: AppChromeProps) {
  // The provider mirrors `data-theme` onto this container as well as <html>,
  // which is what lets the chrome be themed even when something above it owns
  // the document.
  const containerRef = useRef<HTMLElement>(null);
  return (
    <HadokuThemeRoot containerRef={containerRef}>
      <ChromeInner containerRef={containerRef} header={header}>
        {children}
      </ChromeInner>
    </HadokuThemeRoot>
  );
}

function ChromeInner({
  containerRef,
  header,
  children,
}: AppChromeProps & { containerRef: RefObject<HTMLElement | null> }) {
  // From the provider above. There is one implementation of this in the fleet
  // and this app is now a consumer of it rather than a fork of it.
  const { isDarkTheme } = useHadokuTheme();

  return (
    <main
      ref={containerRef}
      className="cardtable-chrome"
      data-dark-theme={isDarkTheme ? 'true' : 'false'}
    >
      {header}
      <div className="cardtable-chrome__content">{children}</div>
    </main>
  );
}

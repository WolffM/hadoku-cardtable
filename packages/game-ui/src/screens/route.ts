/*
 * Hash routing, and the two pure functions the app's links are built out of.
 *
 * ## Why the hash and not the path, except for a room
 *
 * The app is served under `hadoku.me/cardtable/` behind the member gate, by a
 * server that SPA-falls-back every path (`apps/server/src/index.ts`). Either
 * scheme would therefore *work*. The hash wins because it needs no server
 * change at all, no base-prefix arithmetic in the client, and no router
 * dependency: a `hashchange` listener plus a switch is the whole mechanism, and
 * every route is the same document.
 *
 * A room's own page is the exception: its address is the PATH
 * `/cardtable/room/<roomId>`. A link pasted into Discord unfurls from what the
 * edge can see, and a browser never sends the hash (the operator, 2026-11-08:
 * the address bar is the invite link). So the edge reads the room from the path
 * and shows its preview (`games/magic/server/src/http/preview.ts`). `#/room/<id>` still
 * opens it, and is moved to the path (`canonicalAddress`). Its tables, and every
 * other route, stay in the hash.
 *
 * ## The routes
 *
 *   `#/`                 the lobby — the list of rooms, and the only front door
 *   `room/<roomId>`      a room, at that PATH: who is here, readiness, and the game it is for; once rounds start, the hub
 *   `#/room/<roomId>/table/<tableId>`  one match of a room's rounds: who plays it, where it stands and the way in
 *   `#/room/<roomId>/table/<tableId>/<step>`  a step of that table that takes the whole screen (the game's own word, `sideboard`)
 *   `#/draft/<draftId>`  LEGACY — redirects to `#/room/<draftId>`. See below.
 *   `#/deck/<draftId>`   the deck built out of that draft's pool
 *   `#/play`             constructed: pick a format and a deck, start a match
 *   `#/match/<matchId>`  a match: the invite link for the other seat, and the board
 *   `#/replay/<matchId>` a recorded match, through the transport bar (wave 77 §B) — no invite, nothing to join
 *   `#/sounds`           the sound builder (wave 50) — friend tier and above; editing is admin-only
 *   `#/sounds/sandbox`   the sound sandbox — scenarios played through the mixer, friend tier and above
 *   `#/sounds/music`     the match-music review — compare, pick and submit, friend tier and above
 *   `#/ui`               the trim composer (`settings/TrimScreen.tsx`) — admin only, linked from nowhere
 *   `#/stats`            the stats page's Leaderboard: the rankings, winning decks, colours, everyone's matches
 *   `#/profile`          the stats page's Your profile: your rating, unfinished games, matches, decks, colours
 *   `#/stats/<name>`     another player's profile, by registry name
 *   `#/tournaments`      the stats page's Tournaments tab: every past pod's standings
 *   `#/cubes`            the stats page's Cubes tab: every cube people have drafted
 *   `#/cubes/<id>`       one cube's card statistics: drafts, decks and games, card by card
 *   `#/library`          the Library's Decks tab: every deck you built or drafted (wave 125)
 *   `#/library/cube/<name>`  the Decks tab, narrowed to the decks drafted from that cube
 *   `#/library/cubes`    the Cubes tab: every cube, and the imported ones refreshed, deleted, imported (AF305 §B)
 *   `#/library/cubes/<id>[/<view>]`  one cube's page, by its id: its card list, and a Cube Cobra cube's analysis
 *   `#/library/cards`    the Cards tab
 *   `#/analysis`         a Cube Cobra cube's analysis, for trimming it: the box that asks which cube
 *   `#/analysis/<id>[/<tab>]`  that cube's analysis (a Cube Cobra short id or id), on one of its tabs
 *   `#/decks`            LEGACY — the Library's Decks tab (`Screen.tsx` moves it)
 *   `#/decks/<draftId>`  that deck in the editor, outside any game
 *   `#/inventory`        LEGACY — the Library's Cubes tab (`Screen.tsx` moves it)
 *   `#/embed/<catalogue>/<id>/<view>`  one Rally pick option's page, chromeless, for Rally's frame (`rally/RallyEmbed.tsx`, cardtable#24)
 *
 * An unrecognised hash is the lobby. That is deliberate: a mistyped invite link
 * lands on the room list, which offers a way in, rather than on an error page
 * that offers nothing.
 *
 * ## `#/draft/<id>` is a legacy alias, and that is all it is
 *
 * Wave 23 made a draft a room: the room list is the one front door, the server
 * mints the id, and `#/room/<id>` is what an invite link says. The client used
 * to mint `adjective-noun-suffix` pod ids here and hand them out in links, so
 * those links exist in people's chat windows. `parseRoute` and `routeHash` keep
 * the draft route so `App.tsx` can redirect it to `#/room/<draftId>` — the draft
 * id and the room id are now one id, so the redirect is the whole translation.
 * A link to a pod id that was never a room lands on the room screen's own "no
 * such room", which is the honest answer. `DeckScreen`'s "back to the pod" goes
 * through the same alias for the same reason.
 *
 * Nothing mints an id here any more, and nothing parses a pasted link: the join
 * box those served is gone with the pod section (`LobbyScreen.tsx`).
 *
 * ## Everything here that can be pure, is
 *
 * `parseRoute`, `routeHash`, `routeAddress`, `routeUrl` and `canonicalAddress`
 * take their inputs as arguments and touch no globals, so the interesting behaviour — what a mangled hash means,
 * what an invite URL looks like under the `/cardtable/` prefix — is testable
 * without a DOM. The browser half is `./router.ts`'s, shared by every game: only it and
 * `appLocation` know `window` exists — and `routeInMemory` is how the embed
 * (D21) tells it the address bar is not the app's.
 */

import { appBase } from '../http.ts';
import { registered } from '../registered.ts';
import { createHashRouter } from './router.ts';

/** Whether `#/embed/<catalogue>/<id>/<view>` is one of the game's pages; any other is the lobby. */
const embedAddress = registered<(catalogue: string, view: string) => boolean>('embed address');
export const registerEmbedAddress = embedAddress.set;

/** The Library's tabs beside its Decks tab, which is the one with no name in the address. */
export type LibraryTab = 'cubes' | 'cards';
const LIBRARY_TABS: readonly string[] = ['cubes', 'cards'] satisfies readonly LibraryTab[];

/** Where the app is. The single source of truth for what gets rendered. */
export type Route =
  | { kind: 'lobby' }
  /** LEGACY. `App.tsx` redirects it to `room`; nothing renders it. See the header. */
  | { kind: 'draft'; draftId: string }
  | { kind: 'deck'; draftId: string }
  | { kind: 'play' }
  | { kind: 'match'; matchId: string }
  /** A recorded match, played back through the transport bar (wave 77 §B). */
  | { kind: 'replay'; matchId: string }
  /**
   * `tableId` is one table of the room's rounds (`screens/room/TablePage.tsx`); absent is the room itself.
   * `step` is a full-screen step of that table, named by its game.
   */
  | { kind: 'room'; roomId: string; tableId?: string; step?: string }
  /** Friend tier and above: each screen renders nothing until the server's `/api/sounds` answers (`canView`). */
  | { kind: 'sounds' }
  | { kind: 'sounds-sandbox' }
  | { kind: 'sounds-music' }
  | { kind: 'ui' }
  /** The stats page (`stats/StatsPage.tsx`): no `tab` is its Leaderboard; `player`, a registry name, is that player's profile. */
  | { kind: 'stats'; tab?: 'profile' | 'tournaments'; player?: never; cube?: never }
  | { kind: 'stats'; player: string; tab?: never; cube?: never }
  /** The stats page's Cubes tab: every drafted cube, or with `cube` (a cube id) that cube's card statistics. */
  | { kind: 'stats'; tab: 'cubes'; cube?: string; player?: never }
  /** `draftId` opens that deck in the editor; absent is LEGACY, the Library's Decks tab. */
  | { kind: 'decks'; draftId?: string }
  /** LEGACY: the Library's Cubes tab. */
  | { kind: 'inventory' }
  /** The Library: no `tab` is its Decks tab, `cube` narrows that tab to the decks drafted from the cube of that name. */
  | { kind: 'library'; tab?: LibraryTab; cube?: never; cubeId?: never; view?: never }
  | { kind: 'library'; cube: string; tab?: never; cubeId?: never; view?: never }
  /** One cube's page from the Cubes tab: `cubeId` is the cube's own id, `view` one of the page's tabs, absent its first. */
  | { kind: 'library'; tab: 'cubes'; cubeId: string; view?: string; cube?: never }
  /** A Rally pick option's page in Rally's frame: no header, no room (cardtable#24). */
  | { kind: 'rally-embed'; catalogue: string; id: string; view: string }
  /** A Cube Cobra cube's analysis: `cube` is its Cube Cobra id, absent the box that asks for one; `tab` one of the page's tabs, absent its first. */
  | { kind: 'cube-analysis'; cube?: string; tab?: string };

/**
 * `#/room/r-1a2b3c` → `{ kind: 'room', roomId: 'r-1a2b3c' }`.
 *
 * Tolerant on the way in — a missing `#`, a missing leading `/`, a trailing
 * `/`, and percent-encoding are all accepted — because this parses a string a
 * person may have typed or an app may have mangled. Strict about the result:
 * an empty draft id is not a draft route, it is the lobby.
 */
export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (path === '') return { kind: 'lobby' };
  if (path === 'play') return { kind: 'play' };
  if (path === 'sounds') return { kind: 'sounds' };
  if (path === 'sounds/sandbox') return { kind: 'sounds-sandbox' };
  if (path === 'sounds/music') return { kind: 'sounds-music' };
  if (path === 'ui') return { kind: 'ui' };
  if (path === 'stats') return { kind: 'stats' };
  if (path === 'profile') return { kind: 'stats', tab: 'profile' };
  if (path === 'tournaments') return { kind: 'stats', tab: 'tournaments' };
  if (path === 'cubes') return { kind: 'stats', tab: 'cubes' };
  if (path === 'decks') return { kind: 'decks' };
  if (path === 'inventory') return { kind: 'inventory' };
  if (path === 'library') return { kind: 'library' };
  if (path === 'analysis') return { kind: 'cube-analysis' };

  const parts = path.split('/');
  if (parts[0] === 'library') {
    if (parts.length === 2 && LIBRARY_TABS.includes(parts[1]!)) return { kind: 'library', tab: parts[1] as LibraryTab };
    if ((parts.length === 3 || parts.length === 4) && parts[1] === 'cubes') {
      const cubeId = decodeSegment(parts[2]!);
      if (cubeId === '') return { kind: 'library', tab: 'cubes' };
      const view = parts[3];
      return view !== undefined && TABLE_STEP.test(view) ? { kind: 'library', tab: 'cubes', cubeId, view } : { kind: 'library', tab: 'cubes', cubeId };
    }
    const cube = parts.length === 3 && parts[1] === 'cube' ? decodeSegment(parts[2]!) : '';
    return cube === '' ? { kind: 'library' } : { kind: 'library', cube };
  }
  if (parts[0] === 'analysis' && parts.length <= 3) {
    const cube = decodeSegment(parts[1]!);
    if (cube === '') return { kind: 'cube-analysis' };
    const tab = parts[2];
    return tab !== undefined && TABLE_STEP.test(tab) ? { kind: 'cube-analysis', cube, tab } : { kind: 'cube-analysis', cube };
  }
  if (parts.length === 4 && parts[0] === 'embed') {
    const [catalogue, view] = [parts[1]!, parts[3]!];
    const id = decodeSegment(parts[2]!);
    return embedAddress.get()(catalogue, view) && id !== '' ? { kind: 'rally-embed', catalogue, id, view } : { kind: 'lobby' };
  }
  if ((parts.length === 4 || parts.length === 5) && parts[0] === 'room' && parts[2] === 'table') {
    const [roomId, tableId] = [decodeSegment(parts[1]!), decodeSegment(parts[3]!)];
    if (roomId === '') return { kind: 'lobby' };
    if (tableId === '') return { kind: 'room', roomId };
    const step = parts[4];
    return step !== undefined && TABLE_STEP.test(step) ? { kind: 'room', roomId, tableId, step } : { kind: 'room', roomId, tableId };
  }
  if (parts.length !== 2) return { kind: 'lobby' };
  const [head, raw] = parts;
  const id = decodeSegment(raw);
  if (id === '') return { kind: 'lobby' };
  switch (head) {
    case 'draft':
      return { kind: 'draft', draftId: id };
    case 'deck':
      return { kind: 'deck', draftId: id };
    case 'match':
      return { kind: 'match', matchId: id };
    case 'replay':
      return { kind: 'replay', matchId: id };
    case 'room':
      return { kind: 'room', roomId: id };
    case 'stats':
      return { kind: 'stats', player: id };
    case 'cubes':
      return { kind: 'stats', tab: 'cubes', cube: id };
    case 'decks':
      return { kind: 'decks', draftId: id };
    default:
      return { kind: 'lobby' };
  }
}

/**
 * A malformed percent-escape throws out of `decodeURIComponent`. A pasted link
 * is exactly where one comes from, so the raw segment is the answer rather than
 * a crash.
 */
function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

/** The inverse of `parseRoute`. Round-trips, and that is asserted. */
export function routeHash(route: Route): string {
  switch (route.kind) {
    case 'lobby':
      return '#/';
    case 'sounds':
      return '#/sounds';
    case 'sounds-sandbox':
      return '#/sounds/sandbox';
    case 'sounds-music':
      return '#/sounds/music';
    case 'ui':
      return '#/ui';
    case 'draft':
      return `#/draft/${encodeURIComponent(route.draftId)}`;
    case 'deck':
      return `#/deck/${encodeURIComponent(route.draftId)}`;
    case 'play':
      return '#/play';
    case 'match':
      return `#/match/${encodeURIComponent(route.matchId)}`;
    case 'replay':
      return `#/replay/${encodeURIComponent(route.matchId)}`;
    case 'room':
      return `#/room/${encodeURIComponent(route.roomId)}${route.tableId === undefined ? '' : `/table/${encodeURIComponent(route.tableId)}${route.step === undefined ? '' : `/${route.step}`}`}`;
    case 'stats':
      if (route.player !== undefined) return `#/stats/${encodeURIComponent(route.player)}`;
      if (route.tab === 'cubes' && route.cube !== undefined) return `#/cubes/${encodeURIComponent(route.cube)}`;
      return route.tab === undefined ? '#/stats' : `#/${route.tab}`;
    case 'decks':
      return route.draftId === undefined ? '#/decks' : `#/decks/${encodeURIComponent(route.draftId)}`;
    case 'inventory':
      return '#/inventory';
    case 'library':
      if (route.cube !== undefined) return `#/library/cube/${encodeURIComponent(route.cube)}`;
      if (route.cubeId !== undefined) return `#/library/cubes/${encodeURIComponent(route.cubeId)}${route.view === undefined ? '' : `/${route.view}`}`;
      return route.tab === undefined ? '#/library' : `#/library/${route.tab}`;
    case 'cube-analysis':
      if (route.cube === undefined) return '#/analysis';
      return `#/analysis/${encodeURIComponent(route.cube)}${route.tab === undefined ? '' : `/${route.tab}`}`;
    case 'rally-embed':
      return `#/embed/${route.catalogue}/${encodeURIComponent(route.id)}/${route.view}`;
  }
}

/** A table's step in an address: a plain word. */
const TABLE_STEP = /^[a-z][a-z-]*$/;

/** A room's own page, not one of its tables: the one route whose address is a path. */
function roomPage(route: Route): string | null {
  return route.kind === 'room' && route.tableId === undefined ? route.roomId : null;
}

/** Whether a hash names anything: `#` and `#/` are the same as none. */
function hasHash(hash: string): boolean {
  return hash.replace(/^#\/?/, '') !== '';
}

/**
 * Where a route lives under `base`, as `{ path, hash }`: a room's page at the path `room/<id>`,
 * everything else at `base` with its hash, the lobby with none.
 */
export function routeAddress(route: Route, base: string): { path: string; hash: string } {
  const room = roomPage(route);
  if (room !== null) return { path: `${base}room/${encodeURIComponent(room)}`, hash: '' };
  return { path: base, hash: route.kind === 'lobby' ? '' : routeHash(route) };
}

/**
 * The link you send a friend: the route's own address, on the app's base.
 *
 * Built from `origin` + `base` rather than from `href`, because `href` carries
 * whatever path and hash it is already on. Takes both as arguments so the
 * `/cardtable/` prefix case is a test and not a deployment surprise.
 */
export function routeUrl(route: Route, location: { origin: string; pathname: string }): string {
  const { path, hash } = routeAddress(route, location.pathname);
  return `${location.origin}${path}${hash}`;
}

/** The route the address bar names under `base`: its hash when it has one, else its path. */
export function locationRoute(location: { pathname: string; hash: string }, base: string): Route {
  if (hasHash(location.hash)) return parseRoute(location.hash);
  return parseRoute(location.pathname.startsWith(base) ? location.pathname.slice(base.length) : '');
}

/**
 * The address this page should be on, or null when it already is.
 *
 * The server answers any path under the prefix with the app, so a page can be on a path that
 * is not its route's (`/cardtable/sounds/music`), and a hash navigation keeps that stray path.
 * A route named by the hash keeps its hash verbatim (a `#cam=` knob included) on the base, unless
 * it is a room's page, which moves to its path. A route named only by the path moves to its own
 * address. The query stays.
 */
export function canonicalAddress(
  location: { pathname: string; search: string; hash: string },
  base: string,
): string | null {
  const route = locationRoute(location, base);
  const want = roomPage(route) !== null || !hasHash(location.hash) ? routeAddress(route, base) : { path: base, hash: location.hash };
  const next = `${want.path}${location.search}${want.hash}`;
  return next === `${location.pathname}${location.search}${location.hash}` ? null : next;
}

/* ── the browser half: `./router.ts`, with a room's page at its path ── */

/**
 * Embedded in a watchparty room (D21) the URL is watchparty's: a hash written there would rewrite
 * THEIR page's route and land in their history. So the embed holds its route in memory
 * (`routeInMemory`), and `navigate` / `useRoute` read and write that rather than the address bar.
 */
const router = createHashRouter<Route>({
  parse: parseRoute,
  toHash: routeHash,
  paths: { toAddress: routeAddress, fromLocation: locationRoute, canonical: canonicalAddress },
});

export const {
  useRoute,
  currentRoute,
  routeInMemory,
  /** Puts this page on its route's own address, before anything reads the route and after each move. */
  canonicalize: canonicalizeAddress,
  /** Where this page was before the route it is on (`./router.ts`): a screen's way back. */
  cameFrom,
} = router;

/**
 * Go somewhere: a history entry standalone (`replace` swaps the current one, for a screen that
 * forwards on its own), the in-memory route embedded.
 */
export const navigate: (route: Route, options?: { replace?: boolean }) => void = router.navigate;

/** The page an invite link is built on: the app's own base, standalone or embedded (`routeUrl`). */
export function appLocation(): { origin: string; pathname: string } {
  return { origin: globalThis.location?.origin ?? '', pathname: appBase() };
}

/*
 * The switch from a route to the screen that draws it — shared by the
 * standalone app (`App.tsx`, inside its header and watchparty's room chrome)
 * and the watchparty embed (`embed/EmbedApp.tsx`, inside neither). The routes
 * themselves are listed in `App.tsx`'s header and `route.ts`.
 */

import { Suspense, useEffect } from 'react';

import { lazyComponent } from '@hadoku/game-ui/lazy.ts';
import { warmMatchesFrom } from '@hadoku/magic-ui/play/live/matchStart.ts';
import { navigate, useRoute, type Route } from '@hadoku/game-ui/screens/route.ts';
import type { DraftTransport } from '@hadoku/magic-ui/draft/socket.ts';

/*
 * Every screen but the lobby is a chunk of its own (`../lazy.ts`), loaded the first time its route
 * draws. The lobby is the front door and draws with the page. The two a player opens next, a room
 * and its match, are warmed once the page is idle ({@link preloadLikelyScreens}).
 *
 * The ORDER of the lines below is the cascade's: each screen's sheets sit in the one stylesheet
 * where its import is written, a lazy one included (`../../stylesheet.ts`), so the lobby's import
 * stays between the screens and `screens.css` comes after them all, as it always has.
 */
// `#/room/<id>` reads the room's type first; Magic's room screen is its chunk, and `#/play`'s.
import { ConstructedScreen, RoomRoute } from './RoomRoute.tsx';
const DeckScreen = lazyComponent(() => import('@hadoku/magic-ui/screens/DeckScreen.tsx').then((m) => m.DeckScreen));
const LibraryScreen = lazyComponent(() => import('@hadoku/magic-ui/screens/LibraryScreen.tsx').then((m) => m.LibraryScreen));
const CubeAnalysisScreen = lazyComponent(() => import('@hadoku/magic-ui/cube-analysis/CubeAnalysisScreen.tsx').then((m) => m.CubeAnalysisScreen));
const CubePage = lazyComponent(() => import('@hadoku/magic-ui/cube-analysis/CubeAnalysisScreen.tsx').then((m) => m.CubePage));
import { LobbyScreen } from './LobbyScreen.tsx';
// The trophy beside the lobby's gear warms the stats page's chunk, so the page drawn here is the trophy's own.
import { StatsPage } from '@hadoku/magic-ui/stats/StatsButton.tsx';
const matchScreen = () => import('@hadoku/magic-ui/screens/MatchScreen.tsx');
const MatchScreen = lazyComponent(() => matchScreen().then((m) => m.MatchScreen));
const MusicReview = lazyComponent(() => import('@hadoku/magic-ui/screens/MusicReview.tsx').then((m) => m.MusicReview));
const ReplayScreen = lazyComponent(() => import('@hadoku/magic-ui/replay/ReplayScreen.tsx').then((m) => m.ReplayScreen));
const RallyEmbed = lazyComponent(() => import('@hadoku/magic-ui/rally/RallyEmbed.tsx').then((m) => m.RallyEmbed));
const SoundBuilder = lazyComponent(() => import('@hadoku/magic-ui/screens/SoundBuilder.tsx').then((m) => m.SoundBuilder));
const SoundSandbox = lazyComponent(() => import('@hadoku/magic-ui/screens/SoundSandbox.tsx').then((m) => m.SoundSandbox));
const TrimScreen = lazyComponent(() => import('@hadoku/game-ui/settings/TrimScreen.tsx').then((m) => m.TrimScreen));
import '@hadoku/magic-ui/screens/screens.css';

// A room opens its new match before it hands the page over, with the match screen's own opener.
warmMatchesFrom(() => matchScreen().then((m) => m.matchOpener));

/** Load a room's screen and its match's ahead of the press that opens them. The page calls this once it has drawn. */
export function preloadLikelyScreens(): void {
  void ConstructedScreen.preload();
  void MatchScreen.preload();
}

export interface ScreenProps {
  /** Tests pass a stub socket. Production passes nothing. */
  transport?: () => DraftTransport;
}

/**
 * `#/draft/<id>` → `#/room/<id>`, and nothing on screen in between.
 *
 * A draft id and its room id are one id now, so the whole translation is the
 * redirect. It is an effect rather than a render-time `navigate` because
 * navigating during render mutates `location` and notifies subscribers while
 * React is rendering them; the effect fires immediately after the empty commit,
 * so nothing flashes.
 *
 * A pod id that was never a room lands on the room screen's own "no such room".
 * That is the honest answer: the pod it named was in a server's memory and is
 * gone, and pretending otherwise would deal an empty table.
 */
function LegacyDraftRedirect({ draftId }: { draftId: string }) {
  useEffect(() => {
    navigate({ kind: 'room', roomId: draftId });
  }, [draftId]);
  return null;
}

/**
 * `#/decks` and `#/inventory`, the Library's tabs before it was one page (wave 125), moved to their
 * tab in place: a back button never lands on the old address only to be sent forward again.
 */
function LibraryRedirect({ to }: { to: Route & { kind: 'library' } }) {
  useEffect(() => {
    navigate(to, { replace: true });
  }, [to]);
  return null;
}
const DECKS_TAB: Route & { kind: 'library' } = { kind: 'library' };
const CUBES_TAB: Route & { kind: 'library' } = { kind: 'library', tab: 'cubes' };

/** Nothing in the screen's place while its chunk loads: the chrome around it is already drawn. */
export function Screen(props: ScreenProps) {
  return (
    <Suspense fallback={null}>
      <RouteScreen {...props} />
    </Suspense>
  );
}

function RouteScreen({ transport }: ScreenProps) {
  const route = useRoute();

  switch (route.kind) {
    case 'sounds':
      return <SoundBuilder />;
    case 'sounds-sandbox':
      return <SoundSandbox />;
    case 'sounds-music':
      return <MusicReview />;
    case 'ui':
      return <TrimScreen />;
    case 'draft':
      return <LegacyDraftRedirect draftId={route.draftId} />;
    case 'deck':
      return <DeckScreen draftId={route.draftId} />;
    case 'play':
      return <ConstructedScreen />;
    case 'match':
      return <MatchScreen matchId={route.matchId} />;
    case 'replay':
      return <ReplayScreen matchId={route.matchId} />;
    case 'room':
      return <RoomRoute roomId={route.roomId} tableId={route.tableId} step={route.step} makeTransport={transport} />;
    case 'lobby':
      return <LobbyScreen />;
    case 'stats':
      return <StatsPage tab={route.tab} player={route.player} cube={route.cube} />;
    case 'decks':
      return route.draftId === undefined ? <LibraryRedirect to={DECKS_TAB} /> : <DeckScreen key={route.draftId} draftId={route.draftId} standalone />;
    case 'inventory':
      return <LibraryRedirect to={CUBES_TAB} />;
    case 'library':
      if (route.cubeId !== undefined) return <CubePage key={route.cubeId} cubeId={route.cubeId} view={route.view} />;
      return <LibraryScreen tab={route.tab} cube={route.cube} />;
    case 'cube-analysis':
      return <CubeAnalysisScreen key={route.cube ?? ''} cube={route.cube} tab={route.tab} />;
    case 'rally-embed':
      return <RallyEmbed key={`${route.catalogue}/${route.id}/${route.view}`} catalogue={route.catalogue} id={route.id} view={route.view} />;
  }
}

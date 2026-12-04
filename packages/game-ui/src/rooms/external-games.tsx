/*
 * The client half of the games this site hosts besides its own — configuration, not code, per the
 * operator's 2026-11-16 ruling ("no bomberman code in cardtable"). Registers ONE room UI for every
 * room type nothing registered by name: its `game` slot reads the server's list (`./hosted-games.ts`)
 * and draws a `BundleSlot` loading the room's game's own bundle (over the relay, for a relay game).
 * The bundle's `setLive` reaches the room screen as `onLive`, and its `close()` is the room's own
 * leave.
 *
 * The list is the server's, not this file's: what a deployment hosts is what it lists, so a page
 * never draws a game its server does not host (prod never draws the e2e toy), and a game the list
 * gains needs no change here. While the list loads, or for a type it does not hold, the slot draws
 * nothing. Registered at module scope, once, the moment this module is imported.
 */

import { BundleSlot } from './BundleSlot.tsx';
import { registerHostedGameRoomUi, type GameSetupProps } from './game-setup.ts';
import { loadHostedGames } from './hosted-games.ts';
import { useLoad } from '../load.ts';

function HostedGameSlot(p: GameSetupProps) {
  const games = useLoad(() => loadHostedGames(), []).value;
  const game = games?.find((g) => g.id === p.view?.gameType);
  if (game === undefined) return null;
  return <BundleSlot src={game.embedSrc} view={p.view} me={p.me} relay={game.relay} onLive={p.onLive} onClose={p.leave} />;
}

registerHostedGameRoomUi({ game: (p) => <HostedGameSlot {...p} /> });

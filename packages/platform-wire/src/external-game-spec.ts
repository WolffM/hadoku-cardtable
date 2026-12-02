/**
 * An external game as a room type: what the host decided about it (its id, whether it runs on the
 * relay, its tier floor) together with what the game says about itself in its `manifest.json`
 * (`external-game-manifest.ts`: its seat range and seat hold). The host's half
 * never comes from the manifest, so a game cannot widen who may play it.
 *
 * The site builds every hosted external game's spec through this (`apps/server/src/plugins/external-games.ts`),
 * and a test that needs a relay room type builds one the same way rather than re-typing the fields.
 */
import type { ExternalGameManifest } from './external-game-manifest.ts';
import type { GameTypeSpec } from './game-type-spec.ts';
import type { RoomFloorTier } from './tiers.ts';

/** The host's own half of an external game. */
export interface HostedGame {
	id: string;
	/** `'relay'`: its match is cardtable's relay. Absent: the game plays on its own server, and the room has no match behind it. */
	runtime?: 'relay';
	minTier?: RoomFloorTier;
}

export function externalGameSpec(game: HostedGame, manifest: ExternalGameManifest): GameTypeSpec {
	return {
		id: game.id,
		...(game.runtime === undefined ? {} : { runtime: game.runtime }),
		seatRejoinGraceMs: manifest.seatRejoinGraceMs,
		...(game.minTier === undefined ? {} : { minTier: game.minTier }),
		seats: manifest.seats,
	};
}

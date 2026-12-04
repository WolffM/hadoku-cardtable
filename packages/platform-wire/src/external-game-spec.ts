/**
 * An external game as a room type: what the host decided about it (its id, whether it runs on the
 * relay, its tier floor, where its bundle is) together with what the game says about itself in its
 * `manifest.json` (`external-game-manifest.ts`: its name, seat range and seat hold). The host's half
 * never comes from the manifest, so a game cannot widen who may play it.
 *
 * A host keeps its half as data, one `ExternalGameConfigSchema` entry per game, and builds each
 * game's spec through `externalGameSpec`; a test that needs a relay room type builds one the same
 * way rather than re-typing the fields. What it tells a browser about each game it hosts is a
 * `HostedGameEntrySchema`.
 */
import { z } from 'zod';

import { externalGameManifest, type ExternalGameManifest } from './external-game-manifest.ts';
import type { GameTypeSpec } from './game-type-spec.ts';
import { ROOM_FLOOR_TIERS } from './tiers.ts';

const hostedGameFields = {
	/** The room's wire `gameType`. */
	id: z.string().min(1),
	/** `'relay'`: its match is the host's relay. Absent: the game plays on its own server, and the room has no match behind it. */
	runtime: z.literal('relay').optional(),
	/** Every room of the game is above the app's floor: hidden from and refused to anyone below it. */
	minTier: z.enum(ROOM_FLOOR_TIERS).optional(),
};

/**
 * One game a host may host, as its list file holds it. Strict: a field the host does not read is a
 * mistake in the file, refused rather than ignored.
 */
export const ExternalGameConfigSchema = z.strictObject({
	...hostedGameFields,
	/** The same-origin path a browser loads the game's bundle from; its `manifest.json` is beside it. */
	embedSrc: z.string().startsWith('/'),
	/** A fixture that proves the mechanism rather than any real game: hosted only where a host asks for its fixtures too. */
	e2eOnly: z.boolean().optional(),
	/** A fixture's manifest, since no publisher serves one for it. A real game's is always its own file. */
	manifest: externalGameManifest.optional(),
});
export type ExternalGameConfig = z.output<typeof ExternalGameConfigSchema>;

/** The host's own half of an external game. */
export type HostedGame = Pick<ExternalGameConfig, keyof typeof hostedGameFields>;

/** A hosted game as a browser is told of it: its name, its bundle, and what the create form needs to know. */
export const HostedGameEntrySchema = z.object({
	id: z.string(),
	/** The name the game's manifest gives. */
	label: z.string(),
	embedSrc: z.string(),
	/** Its match runs on the host's relay, so its bundle gets a channel there. */
	relay: z.boolean(),
	/** Every room of it is friends-only already. */
	friendsOnly: z.boolean(),
});
export type HostedGameEntry = z.output<typeof HostedGameEntrySchema>;

export function externalGameSpec(game: HostedGame, manifest: ExternalGameManifest): GameTypeSpec {
	return {
		id: game.id,
		...(game.runtime === undefined ? {} : { runtime: game.runtime }),
		seatRejoinGraceMs: manifest.seatRejoinGraceMs,
		...(game.minTier === undefined ? {} : { minTier: game.minTier }),
		seats: manifest.seats,
	};
}

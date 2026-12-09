/**
 * What a room site's plugins share whatever its game (`SiteState`). A game's site extends it with
 * its own fields (Magic's `Cardtable`); the site's own plugins are typed on `SiteState` alone
 * (`SitePlugin`), so none of them reaches a game's field.
 */
import type { JsonLog } from '@hadoku/service-kernel/log';
import type { GamePlugin } from '@hadoku/service-kernel/server';

import type { ForgetfulPeople } from './people.js';
import type { PlatformRoomView, RoomCreateInput, RoomLobby } from './room/lobby.js';
import type { ServedRooms } from './room/serve.js';
import type { attachRoomFeed } from './room/watching.js';
import type { KeyBook } from './stats/keys.js';

export interface SiteState {
	/** This instance's checkout: prod and PPE each have one. */
	readonly repoRoot: string;
	/** ArchiveBot's settings, the deployment's own integration. With no secret, nothing is sent to it. */
	archivebot: { secret: string; url: string };
	roomsLog: JsonLog;
	lobby: RoomLobby<PlatformRoomView, RoomCreateInput>;
	people: ForgetfulPeople;
	/** The chrome's room socket: chat, and who is in each room now. */
	servedRoom: ServedRooms;
	roomFeed: ReturnType<typeof attachRoomFeed>;
	roomClosed: (roomId: string, matches: readonly string[]) => void;
	roomForfeited: (roomId: string, tableId: string, loser: string, matches: readonly string[]) => void;
	/** Each friend's key by participant id, which a finished match's stats report names its players by. */
	statsKeys: KeyBook;
}

export type SitePlugin = GamePlugin<Record<never, never>, SiteState>;

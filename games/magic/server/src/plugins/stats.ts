/**
 * Match stats' keys, and the stats themselves. Every api request and every play-socket handshake
 * leaves its player's key in an in-memory book, so a finished room match can name BOTH players to
 * the game-stats store by their own keys (the store resolves and discards them). See src/stats/.
 */
import type { Request, Response } from 'express';
import { jsonLogger } from '@hadoku/service-kernel/log';
import { CONFIG } from '@hadoku/game-server/config';
import { tierOf, userIdOf } from '@hadoku/game-server/edge-auth';
import { statsReporterFor } from '@hadoku/game-server/stats/reporter';
import { createKeyBook, createMatchStats } from '../stats/index.js';
import { magicUserStore } from '../users/index.js';
import { matchCardStore } from '../history/index.js';
import type { CardtablePlugin } from './state.js';

export const statsPlugin: CardtablePlugin = {
	name: 'stats',
	phase: 'stores',
	setup(ctx) {
		const { state, api } = ctx;
		state.statsKeys = createKeyBook();
		api.use(state.statsKeys.remember);
		api.get('/whoami', (req: Request, res: Response) => {
			// Handed straight through from the edge, post-sanitize: the first thing to curl when wiring
			// the tunnel up, since it proves provenance end to end.
			res.json({ userId: userIdOf(req), tier: tierOf(req) });
		});

		// A finished room match is reported with this server's service key; without one, nothing is
		// recorded. Its start is read from the room and the match at game over (`tables.matchStart`),
		// so a match taken back after a restart is reported too. Built before the lobby, which reports
		// every series result (`onSeriesEnd`) from its first sweep on.
		const statsLog = jsonLogger('cardtable-stats');
		// The userId the room keeps for a seat's member, one who has since left the room too.
		const userOf = (roomId: string, memberId: string): string | null =>
			[...state.lobby.usersOf(roomId), ...state.lobby.departedOf(roomId)].find((u) => u.memberId === memberId)?.userId ?? null;
		state.matchStats = createMatchStats({
			keys: state.statsKeys,
			log: statsLog,
			startOf: (match) => state.tables.matchStart(match),
			// "Last played", in each player's own document (`users/`), by the userId the room keeps for the seat.
			played: { users: magicUserStore(), userOf },
			// Every seat's deck and played cards, for the cube card statistics (`history/matches.ts`).
			cards: { store: matchCardStore(), userOf },
			reporter: statsReporterFor(CONFIG, 'CARDTABLE_SERVICE_KEY', 'cardtable', statsLog),
		});
		return {
			erase: [
				{
					what: 'statsKeys',
					erase: (p) => state.statsKeys.forget(p.participantId),
					// Nothing moves: the key is the merged-away account's own credential, which the edge is
					// closing. The kept account's stats post under its own key, learned on its next request.
					merge: () => 0,
				},
			],
		};
	},
};

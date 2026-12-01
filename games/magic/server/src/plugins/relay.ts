/**
 * The relay runtime's socket route. Thin by design — the logic lives in
 * `play/relay-socket.ts`, which `play/relay-rooms.ts` wires to the running
 * server's own `io` and to `ctx.state.lobby`'s relay rooms, here at boot —
 * `room/lobby.ts` calls the hook but never imports `relay-match.ts` itself,
 * which would close an import cycle back to `match.ts`'s `HostedMatch` (see
 * `Lobby.onRelayRoomOpened`'s own doc for the full cycle). `roomsPlugin` (which builds `state.lobby`) runs
 * well before this plugin in the site's `PLUGINS` order (`apps/server/src/plugins/index.ts`), so
 * the hook is always set before any room can be created.
 *
 * A relay match the leader ends (`{ t: 'over', winners }`) is reported to the game-stats store under
 * the ROOM's game type (Bomberman's rooms post as `bomberman`, an outside game's as its own id), with
 * this server's service key and each seat's key from the stats key book (`relayOutcomeReport`). A
 * testing room's match, a match every seat walked out of, and a lone player's are not reported.
 */
import { randomUUID } from 'node:crypto';
import { gameTypeSpec } from '@hadoku/shared';
import { jsonLogger } from '@hadoku/service-kernel/log';
import { CONFIG } from '@hadoku/game-server/config';
import { gateSocketIo } from '@hadoku/game-server/gate';
import { leaderSeatOf, wireRelayRooms } from '@hadoku/game-server/play/relay-rooms';
import { relayOutcomeReport } from '@hadoku/game-server/stats/relay-results';
import { createStatsReporter, type StatsReporter } from '@hadoku/game-server/stats/reporter';
import type { CardtablePlugin } from './state.js';

export const relayPlugin: CardtablePlugin = {
	name: 'relay',
	phase: 'sockets',
	setup(ctx) {
		const log = (entry: Record<string, unknown>): void => ctx.state.roomsLog(entry);
		const { lobby, statsKeys } = ctx.state;
		const statsLog = jsonLogger('cardtable-relay-stats');
		const reporters = new Map<string, StatsReporter>();
		const reporterFor = (gameId: string): StatsReporter => {
			let reporter = reporters.get(gameId);
			if (reporter === undefined) {
				reporter = createStatsReporter({ gameId, serviceKey: CONFIG.serviceKey, serviceKeyEnvVar: 'CARDTABLE_SERVICE_KEY', baseUrl: CONFIG.statsBaseUrl, log: statsLog });
				reporters.set(gameId, reporter);
			}
			return reporter;
		};
		const relay = wireRelayRooms(lobby, ctx.io, {
			minTier: CONFIG.minTier,
			// This app's own gate (`../gate.ts`), never `attachRelay`'s generic default, which reads no
			// app's env: cardtable's bare-local hatch (`CARDTABLE_INSECURE_NO_EDGE_AUTH`) is in it.
			gate: { gateSocketIo },
			log,
			leaderSeat: (roomId) => leaderSeatOf(lobby, roomId),
			// A dropped seat is held for its game type's grace (bomberman's: its own server's seat hold).
			seatRejoinGraceMs: (gameType) => gameTypeSpec(gameType)?.seatRejoinGraceMs,
			onEnded: (roomId, outcome) => {
				const room = lobby.get(roomId);
				if (outcome === null || room === undefined || room.testing) return;
				const report = relayOutcomeReport({
					room,
					userKeys: { get: (participantId) => statsKeys.keyOf(participantId) ?? undefined },
					winners: outcome.winners,
					// The relay match lives under the room's id, round after round: each report needs its own.
					matchId: randomUUID(),
					roomId,
					endedAt: Date.now(),
				});
				if (report === null) {
					statsLog({ evt: 'stats-skipped', roomId, gameType: room.gameType, reason: 'fewer-than-two-seated' });
					return;
				}
				reporterFor(room.gameType).report(report);
			},
		});
		return {
			shutdown: () => {
				relay.close();
				for (const reporter of reporters.values()) void reporter.idle();
			},
		};
	},
};

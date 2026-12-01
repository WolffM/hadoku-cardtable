/**
 * A lobby whose rooms are each their own relay match: a room opened puts its match in the registry, a
 * room closed takes it out, and the match socket admits as the room does. What differs per server is passed.
 */
import type { Server as SocketIOServer } from 'socket.io';

import type { PlatformRoomView, RoomCreateInput, RoomLobby } from '../room/lobby.js';
import { roomAdmits } from '../room/tier-floor.js';
import { attachRelay, type RelayDeps, type RelayHandle } from './relay-socket.js';
import { relayMatches } from './runtimes/relay-match.js';

export type RelayRoomsLobby = Pick<RoomLobby<PlatformRoomView, RoomCreateInput>, 'onChange' | 'onRelayRoomOpened' | 'get' | 'isMember' | 'gameSeatOf'>;

export interface RelayRoomsOptions extends Pick<RelayDeps, 'minTier' | 'gate' | 'onEnded'> {
	log: (entry: Record<string, unknown>) => void;
	/** The seat whose `{ t: 'over' }` ends the room's match, read on every `over`. */
	leaderSeat(roomId: string): number | null;
	/** How long a dropped seat is held, by the room's game type. Absent: never left on its own. */
	seatRejoinGraceMs?(gameType: string): number | undefined;
}

/** The seat the room's leader holds, or null. */
export function leaderSeatOf(lobby: Pick<RelayRoomsLobby, 'get' | 'gameSeatOf'>, roomId: string): number | null {
	const leader = lobby.get(roomId)?.leader;
	return leader === undefined ? null : lobby.gameSeatOf(roomId, leader);
}

export function wireRelayRooms(lobby: RelayRoomsLobby, io: SocketIOServer, opts: RelayRoomsOptions): RelayHandle {
	lobby.onChange((roomId) => {
		if (lobby.get(roomId) === undefined) relayMatches.forget(roomId);
	});
	lobby.onRelayRoomOpened((roomId, seatCount, gameType) => {
		relayMatches.register(roomId, seatCount, {
			log: opts.log,
			roomSeatOf: (participantId) => lobby.gameSeatOf(roomId, participantId),
			leaderSeat: () => opts.leaderSeat(roomId),
			seatRejoinGraceMs: opts.seatRejoinGraceMs?.(gameType),
		});
	});
	return attachRelay(io, {
		...opts,
		rosterOf: (matchId) => relayMatches.get(matchId),
		admits: (matchId, participantId, tier) => roomAdmits(lobby.get(matchId), lobby.isMember(matchId, participantId), tier),
	});
}

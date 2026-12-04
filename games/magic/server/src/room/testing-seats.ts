/**
 * For tests that arrange a room's seats or tables themselves. `Lobby.join` and `Lobby.create` seat
 * a newcomer (`#autoSeat`), so a test that sits people at chosen seats starts from `standAll`; a room
 * gets a table beyond its first only from a pod's round, so a test about several tables takes one
 * from `openSecondTable` instead of playing a pod to its pairings.
 */

import { mintTableId } from '@hadoku/game-server/room/provisioning';

import type { Lobby } from './lobby.ts';
import type { RoomRecord, TableRecord } from './lobby-codec.ts';
import { magicView } from './magic-view.ts';
import { seriesRoomOf } from './pods.ts';
import { newSeries } from './series.ts';

export function standAll(lobby: Lobby, roomId: string): void {
	const room = magicView(lobby.get(roomId));
	if (room === undefined) throw new Error(`no Magic room ${roomId}`);
	for (const member of room.members) {
		lobby.standSeat(roomId, member.id);
		for (const table of room.tables) lobby.stand(roomId, table.id, member.id);
	}
}

/** Appends an empty, `seating` table to the Magic room `roomId`, stored as a pod's round stores one, and answers its id. */
export function openSecondTable(lobby: Lobby, roomId: string): string {
	// The core's own record and its write, which the lobby keeps to itself.
	const records = lobby as unknown as { room(roomId: string): RoomRecord | undefined; persist(room: RoomRecord): void };
	const room = records.room(roomId);
	if (room === undefined) throw new Error(`no room ${roomId}`);
	const table: TableRecord = {
		id: mintTableId(room.game.tables.map((t) => t.id)),
		seats: [null, null],
		ready: [false, false],
		matchId: null,
		series: newSeries(seriesRoomOf(room), [null, null], 'seating'),
	};
	room.game.tables = [...room.game.tables, table];
	records.persist(room);
	return table.id;
}

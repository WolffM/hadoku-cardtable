/**
 * The room kit (`@hadoku/game-server/room/lobby.testing`) over Magic's `Lobby`: a room Magic plays
 * comes back as Magic's view, with its first table's id, and a 1v1 table is two players seated in
 * one call. Every refusal throws, as the kit's own does.
 */

import { expect } from 'vitest';
import type { Caller } from '@hadoku/game-server/room/caller';
import { createdRoom as madeRoom, seatedRoom as joinedRoom, type MadeRoom } from '@hadoku/game-server/room/lobby.testing';

import type { Lobby, MagicRoomView, RoomView } from './lobby.ts';
import { magicView } from './magic-view.ts';

/** A Magic room as made: its view, its id and its first table's id. */
export interface MadeMagicRoom extends MadeRoom<MagicRoomView> {
	tableId: string;
}

type CreateInput = Parameters<Lobby['create']>[1];

function asMagic(made: MadeRoom<RoomView>): MadeMagicRoom {
	const room = magicView(made.room);
	if (room === undefined) throw new Error(`${made.room.gameType} is no game Magic plays`);
	return { room, id: made.id, tableId: room.tables[0]!.id };
}

/** `owner` makes a room Magic plays; throws the refusal's reason. */
export function createdRoom(lobby: Lobby, owner: Caller, input: CreateInput): MadeMagicRoom {
	return asMagic(madeRoom(lobby, owner, input));
}

/** {@link createdRoom}, then each of `joiners` joins it; throws a refused join's reason. */
export function seatedRoom(lobby: Lobby, owner: Caller, input: CreateInput, ...joiners: Caller[]): MadeMagicRoom {
	return asMagic(joinedRoom(lobby, owner, input, ...joiners));
}

/** A 1v1 room `owner` made and `opponent` joined, the two of them sitting at its one table. */
export function seatedTable(lobby: Lobby, owner: Caller, opponent: Caller): { lobby: Lobby; id: string; tableId: string } {
	const { id, tableId } = seatedRoom(lobby, owner, { name: 'Kitchen table', gameType: 'constructed-1v1', clientMode: 'builtin' }, opponent);
	expect(lobby.sit(id, tableId, owner.id) && lobby.sit(id, tableId, opponent.id)).toBe(true);
	// `RoomView.seats` is `gameSeatsOf`'s non-pod branch — the table's own occupants, not a
	// second, disconnected lineup — so it reads the same as the table's players.
	expect(magicView(lobby.get(id))?.tables[0]?.players.map((p) => p.memberId)).toEqual([owner.id, opponent.id]);
	expect(lobby.get(id)?.seats).toEqual([owner.id, opponent.id]);
	return { lobby, id, tableId };
}

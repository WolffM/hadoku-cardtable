/**
 * A room as a test needs one: made, and joined by whoever else the test seats. A refusal throws
 * its reason, so a test that wants a room never spells out the refused branch itself. Typed over
 * the create and join every lobby has, so the platform's `RoomLobby` and a game's own lobby both
 * pass. The publish build drops `*.testing.*` files (scripts/publish/build.ts TEST_FILE).
 */

import type { Caller } from './caller.ts';

type Refused = { ok: false; reason: string };

/** The create and join a room test calls on any game's lobby. */
export interface RoomMaker<V extends { id: string }, I> {
	create(caller: Caller, input: I): { ok: true; room: V } | Refused;
	join(roomId: string, caller: Caller, password?: string): { ok: true; room: V } | Refused;
}

/** The room's view as it was made, and its id. */
export interface MadeRoom<V> {
	room: V;
	id: string;
}

/** `owner` makes a room from `input`; throws the refusal's reason. */
export function createdRoom<V extends { id: string }, I>(lobby: Pick<RoomMaker<V, I>, 'create'>, owner: Caller, input: NoInfer<I>): MadeRoom<V> {
	const made = lobby.create(owner, input);
	if (!made.ok) throw new Error(`create refused: ${made.reason}`);
	return { room: made.room, id: made.room.id };
}

/** {@link createdRoom}, then each of `joiners` joins it in turn; throws a refused join's reason. */
export function seatedRoom<V extends { id: string }, I>(lobby: RoomMaker<V, I>, owner: Caller, input: NoInfer<I>, ...joiners: Caller[]): MadeRoom<V> {
	const made = createdRoom(lobby, owner, input);
	for (const joiner of joiners) {
		const joined = lobby.join(made.id, joiner);
		if (!joined.ok) throw new Error(`join refused for ${joiner.id}: ${joined.reason}`);
	}
	return made;
}

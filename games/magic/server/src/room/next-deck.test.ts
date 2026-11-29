/**
 * `Lobby.nextDeck`: the deck a member sits down with at their room's next table, which the room
 * shows them as their own (the operator's playtest, 2026-11-28: no way to see your own deck in the
 * lobby). A locked tournament's snapshot, a draft pod's saved build, else what the seat holds; and
 * nothing for anyone who is not in the room.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { roundNamesOf } from './plan.ts';
import { openLobby, type Lobby } from './lobby.ts';
import type { GameHooks } from './pods.ts';
import { standAll } from './testing-seats.ts';

const dirs: string[] = [];
afterAll(async () => {
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function lobbyOf(hooks: GameHooks): Promise<Lobby> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-next-deck-'));
	dirs.push(dir);
	const lobby = await openLobby({ dir, now: () => 1_800_000_000_000 });
	lobby.useGameType('constructed-1v1', hooks);
	lobby.useGameType('draft', hooks);
	return lobby;
}

const member = (n: number) => ({ id: `fk:${String(n).repeat(16).slice(0, 16)}`, name: `user-${n}`, userId: null });
const [ALICE, BOB, CAROL] = [member(1), member(2), member(3)];

function hooks(built: ReadonlySet<string> = new Set()): GameHooks {
	return {
		draftComplete: () => true,
		built: (_podId, memberId) => built.has(memberId),
		seatState: (podId, memberId) => (built.has(memberId) ? { builtIn: podId, by: memberId } : null),
		holdsSeriesDeck: () => true,
		roundNamesOf: (plan) => roundNamesOf(plan, (source) => (source.kind === 'cube' ? source.cubeId : source.code)),
		hasLegalSeatDeck: () => true,
		currentTournamentDeck: (_roomId, entrant) => ({ lockedFor: entrant }),
		seatTournamentDeck: () => {},
	};
}

describe('Lobby.nextDeck', () => {
	it('a locked tournament: each entrant’s own snapshot, from the lock on, whatever their seat holds after', async () => {
		const lobby = await lobbyOf(hooks());
		const made = lobby.create(ALICE, { name: 'locked', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'classic', modeOptions: {} } });
		if (!made.ok) throw new Error(made.reason);
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		expect(lobby.setSettings(id, ALICE.id, { tournament: true, tournamentDecks: 'locked' }).ok).toBe(true);
		standAll(lobby, id);
		[ALICE, BOB].forEach((p, seat) => expect(lobby.sitSeat(id, p.id, seat).ok).toBe(true));
		lobby.startDraft(id, ALICE.id);
		expect(lobby.get(id)?.game?.pod?.phase, 'the field locked').toBe('rounds');
		lobby.setPlayerState(id, ALICE.id, { held: 'a round’s table' });
		expect(lobby.nextDeck(id, ALICE.id)).toEqual({ deck: { lockedFor: ALICE.id } });
		expect(lobby.nextDeck(id, BOB.id)).toEqual({ deck: { lockedFor: BOB.id } });
		expect(lobby.nextDeck(id, CAROL.id), 'not in the room: nothing').toBeNull();
	});

	it('a per-round tournament or a plain table: what the seat holds now', async () => {
		const lobby = await lobbyOf(hooks());
		const made = lobby.create(ALICE, { name: 'plain', gameType: 'constructed-1v1', clientMode: 'builtin', mode: { mode: 'classic', modeOptions: {} } });
		if (!made.ok) throw new Error(made.reason);
		const id = made.room.id;
		expect(lobby.nextDeck(id, ALICE.id), 'nothing loaded').toBeNull();
		lobby.setPlayerState(id, ALICE.id, { held: 'mine' });
		expect(lobby.nextDeck(id, ALICE.id)).toEqual({ state: { held: 'mine' } });
		expect(lobby.setSettings(id, ALICE.id, { tournament: true, tournamentDecks: 'per-round' }).ok).toBe(true);
		expect(lobby.nextDeck(id, ALICE.id)).toEqual({ state: { held: 'mine' } });
	});

	it('a draft pod: the build its next table seats, once there is one, and never another drafter’s', async () => {
		const built = new Set<string>();
		const lobby = await lobbyOf(hooks(built));
		const made = lobby.create(ALICE, { name: 'pod', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error(made.reason);
		const id = made.room.id;
		expect(lobby.join(id, BOB).ok).toBe(true);
		lobby.setPlayerState(id, ALICE.id, { held: 'a stale seat' });
		expect(lobby.nextDeck(id, ALICE.id), 'nothing built yet: not a stale seat either').toBeNull();
		built.add(ALICE.id);
		expect(lobby.nextDeck(id, ALICE.id)).toEqual({ state: { builtIn: id, by: ALICE.id } });
		expect(lobby.nextDeck(id, BOB.id)).toBeNull();
	});
});

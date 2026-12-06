/**
 * The toy game as a server-run game: its match socket codec (`../../match-socket.ts`'s
 * `MatchSocketGame`) and the runtime `startRelayGame({ runtime })` boots it with. Every input
 * scores a point for the seat that sent it, and the end goes to every socket of the match.
 */

import type { MatchSpec } from '../../match-host.js';
import type { HostedRestore } from '../../match-registry.js';
import { WATCHER, type FoundMatch, type MatchSocketContext, type MatchSocketGame, type Read } from '../../match-socket.js';
import { inProcessHost } from '../../runtimes/in-process.js';
import type { RelayRoomView } from '../../../relay-game.js';
import type { StartView } from '../../../room/starts.js';
import { toyAdapter } from './adapter.js';
import { ToyMatch } from './match.js';
import { toyEngine } from './rules.js';

export const TOY_EVENTS = {
	join: 'toy:join',
	resync: 'toy:resync',
	role: 'toy:role',
	build: 'toy:build',
	serverToClient: 'toy:s2c',
	clientToServer: 'toy:c2s',
	restartTurn: 'toy:take-back',
	restartState: 'toy:take-back-state',
};

export const TOY_GONE = 'That toy match is gone.';

const isObject = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null;
const matchIdOf = (raw: unknown): string | null => (isObject(raw) && typeof raw.matchId === 'string' && raw.matchId !== '' ? raw.matchId : null);

/** What is kept of a toy match once it is let go of. */
export type ToyEnded = FoundMatch & { winner: number | null };

export const toyGame: MatchSocketGame<ToyMatch, MatchSpec, never, { matchId: string }, ToyEnded> = {
	events: TOY_EVENTS,
	readRequest: (raw) => {
		const matchId = matchIdOf(raw);
		if (matchId === null) return { ok: false, error: 'malformed' };
		const tabId = isObject(raw) && typeof raw.tabId === 'string' ? raw.tabId : undefined;
		return { ok: true, value: { matchId, ...(tabId === undefined ? {} : { tabId }) } };
	},
	parseStart: () => ({ ok: true, spec: { seats: [{ ai: false, name: 'A' }, { ai: false, name: 'B' }] } }),
	snapshot: (m, seat) => ({ matchId: m.id, seat }),
	watcherSnapshot: (m) => ({ matchId: m.id, watching: true }),
	readInput: (raw): Read<{ matchId: string }> => {
		const matchId = matchIdOf(raw);
		return matchId === null ? { ok: false, facts: {} } : { ok: true, value: { matchId } };
	},
	// Every input scores a point for the seat that sent it; the point that ends the game tells every socket who won.
	fromClient: (m, seat, _input, { ctx }) => {
		const before = m.status;
		m.act({ t: 'score', seat: seat as 0 | 1 });
		if (before === 'running' && m.status === 'over') ctx.toMatch(m, TOY_EVENTS.serverToClient, { kind: 'over', winners: m.winners });
	},
	readTakeBack: () => ({ ok: false, facts: {} }),
	seatsSeenBy: (m) => m.seats.map((_s, seat) => ({ seat })),
	goneWords: (failure) => (failure === undefined ? TOY_GONE : `ended: ${failure}`),
};

/** The toy match a room's Start opens: its two seats are the room's first two, named for who sits there. */
export const toyRuntime = {
	game: toyGame,
	make: (id: string, spec: MatchSpec, kit: { ctx: MatchSocketContext<ToyMatch>; log(entry: Record<string, unknown>): void; restartTurn(): void; ended(): void }, restore?: HostedRestore): ToyMatch => {
		const { ctx, ...hooks } = kit;
		const match: ToyMatch = new ToyMatch(
			id,
			spec,
			{
				...hooks,
				host: inProcessHost(toyEngine()),
				restoreSpec: toyAdapter.restoreSpec,
				ownerOnline: ctx.online,
				emit: (seat, frame) => ctx.toSeat(match, seat, TOY_EVENTS.serverToClient, frame),
				emitWatchers: (frame) => ctx.toSeat(match, WATCHER, TOY_EVENTS.serverToClient, frame),
			},
			restore,
		);
		return match;
	},
	ended: (m: ToyMatch): ToyEnded => ({ id: m.id, status: m.status, failure: m.failure, winner: m.winners?.[0] ?? null, seats: m.seats.map((s) => ({ owner: s.owner })) }),
	specOf: (room: RelayRoomView, _start: StartView): MatchSpec => ({
		seats: [0, 1].map((seat) => ({ ai: (room.aiSeats[seat] ?? null) !== null, name: room.members.find((m) => m.id === room.seats[seat])?.name ?? `Seat ${seat + 1}` })),
	}),
};

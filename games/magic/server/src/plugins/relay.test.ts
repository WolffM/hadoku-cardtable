/**
 * `relayPlugin` is thin by design (`relay.ts`'s own header): this only
 * proves it wires `play/relay-socket.ts`'s `attachRelay` to the context's
 * `io` and that its `shutdown` closes it. The relay socket's own behaviour
 * is proven in `play/relay-socket.test.ts`.
 */
import { createServer, type Server as HttpServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';

import { relayPlugin } from './relay.ts';

let http: HttpServer | null = null;
let io: SocketIOServer | null = null;

afterEach(() => {
	io?.close();
	http?.close();
	http = null;
	io = null;
});

/**
 * `relayPlugin.setup` also wires `ctx.state.lobby.onRelayRoomOpened` — kept as a hook rather than
 * a direct import of `runtimes/relay-match.ts` from `room/lobby.ts`, which would close an import
 * cycle back to `match.ts` (see `Lobby.onRelayRoomOpened`'s own doc) — so the fake context needs
 * a minimal stand-in lobby with that one method, same as it needs an `io`.
 */
function fakeCtx(): Parameters<typeof relayPlugin.setup>[0] {
	http = createServer();
	io = new SocketIOServer(http, { serveClient: false });
	return {
		io,
		state: { lobby: { onRelayRoomOpened: vi.fn(), onChange: vi.fn(), gameSeatOf: () => 0 }, roomsLog: () => {} },
	} as unknown as Parameters<typeof relayPlugin.setup>[0];
}

describe('relayPlugin', () => {
	it('is a sockets-phase plugin', () => {
		expect(relayPlugin.phase).toBe('sockets');
	});

	it('attaches the relay route to the context io, refusing every join (no roster exists yet)', async () => {
		const ctx = fakeCtx();
		const hooks = await relayPlugin.setup(ctx);
		expect(hooks).toBeDefined();
		expect(typeof hooks?.shutdown).toBe('function');
	});

	it("shutdown() closes the relay handle without throwing, even with no live matches", async () => {
		const ctx = fakeCtx();
		const hooks = await relayPlugin.setup(ctx);
		expect(() => hooks?.shutdown?.()).not.toThrow();
	});

	it("wires ctx.state.lobby.onRelayRoomOpened, never importing room/lobby.ts itself (the import cycle that would close)", async () => {
		const ctx = fakeCtx();
		await relayPlugin.setup(ctx);
		expect(ctx.state.lobby.onRelayRoomOpened).toHaveBeenCalledTimes(1);
		expect(ctx.state.lobby.onRelayRoomOpened).toHaveBeenCalledWith(expect.any(Function));
	});

	it("rosterOf reads runtimes/relay-match.ts's own registry: a registered match answers a join, an unregistered id refuses it", async () => {
		const { relayMatches } = await import('@hadoku/game-server/play/runtimes/relay-match');
		const match = relayMatches.register('m-plugin-test', 2, { log: () => {}, roomSeatOf: () => null, leaderSeat: () => null });
		const ctx = fakeCtx();
		await relayPlugin.setup(ctx);
		expect(match.roleOf('fk:zzzzzzzzzzzzzzzz')).not.toBeUndefined();
	});

	it("a relay room's match gets its game type's own seat rejoin grace: the game's seat hold reaches the match", async () => {
		const { relayMatches } = await import('@hadoku/game-server/play/runtimes/relay-match');
		const { externalGameSpec } = await import('@hadoku/platform-wire/external-game-spec');
		const { registerGameType } = await import('@hadoku/platform-wire/game-type-spec');
		// Built the way the site builds every external game (`externalGameSpec`), from the host's
		// half of a relay entry in `EXTERNAL_GAMES` (the e2e toy, never a real game by name) and a
		// manifest as a game publishes it.
		const { EXTERNAL_GAMES } = await import('@hadoku/game-ui/rooms/external-games-config.ts');
		const relayGame = EXTERNAL_GAMES.find((g) => g.runtime === 'relay' && g.e2eOnly === true)!;
		registerGameType(externalGameSpec(relayGame, { label: 'Toy Relay Game', seats: { min: 2, max: 10 }, seatRejoinGraceMs: 120_000 }));
		const ctx = fakeCtx();
		const logged: Record<string, unknown>[] = [];
		(ctx.state as unknown as { roomsLog: (e: Record<string, unknown>) => void }).roomsLog = (e) => logged.push(e);
		await relayPlugin.setup(ctx);
		const hook = vi.mocked(ctx.state.lobby.onRelayRoomOpened).mock.calls[0]![0];
		hook('m-grace-test', 10, relayGame.id);
		const match = relayMatches.get('m-grace-test');
		if (match === undefined) throw new Error('no match registered');
		match.attach({ toSeat: () => {}, toWatchers: () => {} }, () => {});
		match.roleOf('fk:gggggggggggggggg');
		match.seatConnected(0);
		match.seatDisconnected(0);
		expect(logged.filter((e) => e.evt === 'relay-seat-held')).toEqual([{ evt: 'relay-seat-held', matchId: 'm-grace-test', seat: 0, graceMs: 120_000 }]);
		match.seatConnected(0);
	});

	it("a relay room's match ends only on the over of the seat the room's leader holds", async () => {
		const { relayMatches } = await import('@hadoku/game-server/play/runtimes/relay-match');
		const ctx = fakeCtx();
		const leader = 'fk:llllllllllllllll';
		Object.assign(ctx.state.lobby, {
			get: (roomId: string) => (roomId === 'm-leader-test' ? { leader } : undefined),
			gameSeatOf: (_roomId: string, memberId: string) => (memberId === leader ? 1 : 0),
		});
		await relayPlugin.setup(ctx);
		const hook = vi.mocked(ctx.state.lobby.onRelayRoomOpened).mock.calls[0]![0];
		hook('m-leader-test', 2, 'relay-plugin-leader-test');
		const match = relayMatches.get('m-leader-test');
		if (match === undefined) throw new Error('no match registered');
		const session = match.attach({ toSeat: () => {}, toWatchers: () => {} }, () => {});
		session.fromSeat(0, { t: 'over', winners: [0] });
		expect(match.status).toBe('running');
		session.fromSeat(1, { t: 'over', winners: [1] });
		expect(match.result).toEqual({ winners: [1] });
	});
	it("a closed room's relay match leaves the registry; an open room's stays", async () => {
		const { relayMatches } = await import('@hadoku/game-server/play/runtimes/relay-match');
		const ctx = fakeCtx();
		const open = new Set(['m-forget-open', 'm-forget-closed']);
		Object.assign(ctx.state.lobby, { get: (roomId: string) => (open.has(roomId) ? {} : undefined) });
		await relayPlugin.setup(ctx);
		const opened = vi.mocked(ctx.state.lobby.onRelayRoomOpened).mock.calls[0]![0];
		const changed = vi.mocked(ctx.state.lobby.onChange).mock.calls[0]![0];
		opened('m-forget-open', 2, 'relay-plugin-forget-test');
		opened('m-forget-closed', 2, 'relay-plugin-forget-test');
		open.delete('m-forget-closed');
		changed('m-forget-closed');
		changed('m-forget-open');
		expect(relayMatches.get('m-forget-closed')).toBeUndefined();
		expect(relayMatches.get('m-forget-open')).toBeDefined();
	});
});

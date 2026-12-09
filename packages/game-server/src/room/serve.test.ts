/**
 * `attachServedRoom`, generic over the game: a real socket.io server, real `socket.io-client`
 * connections to the `/room` namespace, a real `RoomLobby` (on `plainRoomType`, the shape a game
 * with nothing of its own — bomberman's — plays on) over a temp directory, a plain
 * `PresenceTracker` and the real account lookup (`createPeople`) over a stand-in prefs-api.
 * Who may join is a safety control, so it is proved against a server that ran the check.
 *
 * The fixture lobby is `RoomLobby` on `plainRoomType`, straight from this package, not Magic's
 * `FileLobby`: this file proves the room socket works for a game that is NOT Magic.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';
import type { Socket as ClientSocket } from 'socket.io-client';
import { FileRoomStore } from '@wolffm/rooms-server/store';
import { PresenceTracker } from '@wolffm/rooms-server';
import { participantHandle } from '@wolffm/rooms-protocol';
import { ROOM_ID_RE } from '@hadoku/platform-wire/room-feed';
import { edgeHeaders } from '../edge-headers.testing.ts';
import * as gateMod from '../gate.ts';
import * as peopleMod from '../people.ts';
import { installTelemetry, type TelemetryContext } from '../telemetry.ts';
import { MAX_TIMER_DELAY_MS } from '../timers.js';
import * as identityMod from './identity.ts';
import * as lobbyMod from './lobby.ts';
import { seatedRoom } from './lobby.testing.ts';
import { plainRoomType } from './room-type.ts';
import * as serveMod from './serve.ts';
import { closeListened, listenApp, testSocket } from '../listen.testing.ts';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
});

const APP_ID = 'w119s-test';

/** The durable id a socket connecting with `edgeHeaders(userKey)` mints. */
function participantIdFor(userKey: string): string {
	return identityMod.identityFromHeaders(edgeHeaders(userKey) as unknown as Parameters<typeof identityMod.identityFromHeaders>[0], 'unused');
}

/* ── Harness ─────────────────────────────────────────────────────────── */

type TestLobby = InstanceType<typeof lobbyMod.RoomLobby<import('./lobby.ts').PlatformRoomView, import('./lobby.ts').RoomCreateInput>>;

interface Harness {
	port: number;
	lobby: TestLobby;
	/** An open room, and a password-locked one, both owned by `owner`. */
	roomId: string;
	lockedRoomId: string;
	presence: PresenceTracker<string>;
	people: ReturnType<typeof import('../people.ts').createPeople>;
	/** What the stand-in prefs-api says each account is called, by userId; change it to rename someone. */
	names: Map<string, string>;
	served: Awaited<ReturnType<typeof import('./serve.ts').attachServedRoom>>;
	/** Every `onRoster` call, by room. */
	rosterChanges: string[];
	/** What the served room logged, `room.refused` among it. */
	events: Array<{ event: string; fields: Record<string, unknown> }>;
	close: () => Promise<void>;
}

/** The one match this server's `isMatch` knows: a game no room holds. */
const LIVE_MATCH = 'm-0123456789ab';

const dirs: string[] = [];

async function boot(): Promise<Harness> {
	const lobbyDir = await mkdtemp(join(tmpdir(), 'w119s-room-test-lobby-'));
	const chatDir = await mkdtemp(join(tmpdir(), 'w119s-room-test-chat-'));
	dirs.push(lobbyDir, chatDir);
	const gameType = 'toy-game';
	const lobby: TestLobby = new lobbyMod.RoomLobby({
		store: new FileRoomStore(lobbyDir),
		now: () => Date.now(),
		log: () => undefined,
		typeOf: (t) => (t === gameType ? plainRoomType({ seats: 2, max: 4 }) : undefined),
		watchpartyRoom: { name: 'wp', gameType },
	});
	await lobby.open();
	const owner = { id: participantIdFor('owner'), name: 'owner', userId: null };
	const made = lobby.create(owner, { name: 'served room', gameType });
	const locked = lobby.create(owner, { name: 'locked room', gameType, password: 'pw' });
	if (!made.ok || !locked.ok) throw new Error('the lobby refused to create the rooms');
	const names = new Map<string, string>();
	const people = peopleMod.createPeople({
		baseUrl: 'https://prefs.test',
		serviceKey: 'k',
		log: () => undefined,
		fetch: async (_url, init) => {
			const { userIds } = JSON.parse(String(init?.body)) as { userIds: string[] };
			const avatars = Object.fromEntries(userIds.map((id) => [id, { source: 'sprite', name: names.get(id) ?? null }]));
			return new Response(JSON.stringify({ avatars }), { status: 200, headers: { 'Content-Type': 'application/json' } });
		},
	});
	const presence = new PresenceTracker<string>({ idleMs: 60_000, graceMs: 0 });

	const http = createServer();
	const io = new SocketIOServer(http, { serveClient: false });
	gateMod.gateSocketIo(io, { minTier: 'friend', surface: 'draft-socket' });
	const events: Array<{ event: string; fields: Record<string, unknown> }> = [];
	const rosterChanges: string[] = [];
	const served = await serveMod.attachServedRoom(io, {
		lobby,
		presence,
		people,
		isMatch: (id) => id === LIVE_MATCH,
		minTier: 'friend',
		stateDir: () => chatDir,
		appId: APP_ID,
		roomIdRe: ROOM_ID_RE,
		onEvent: (_level, event, fields) => events.push({ event, fields }),
		onRoster: (roomId) => rosterChanges.push(roomId),
	});
	return {
		port: (await listenApp(http)).port,
		lobby,
		roomId: made.room.id,
		lockedRoomId: locked.room.id,
		presence,
		people,
		names,
		served,
		events,
		rosterChanges,
		close: async () => {
			served.close();
			io.close();
			await new Promise<void>((done) => http.close(() => done()));
		},
	};
}

interface Peer {
	socket: ClientSocket;
	snapshots: number;
	historyEvents: number;
	/** The lines of the last `chat_history`, as the chrome reads them. */
	history: Array<Record<string, unknown>>;
	presence: Array<Array<Record<string, unknown>>>;
	broadcasts: Array<Record<string, unknown>>;
	errors: Array<{ code?: string; message?: string }>;
}

/** Connects to `/room` with `headers` and sends `join` for `roomKey`. */
function joinRoom(port: number, headers: Record<string, string>, roomKey: string, extra: Record<string, unknown> = {}): Promise<Peer> {
	return new Promise((resolve, reject) => {
		const socket = testSocket(port, { namespace: '/room', path: '/socket.io/', transports: ['polling'], headers });
		const peer: Peer = { socket, snapshots: 0, historyEvents: 0, history: [], presence: [], broadcasts: [], errors: [] };
		socket.on('snapshot', () => (peer.snapshots += 1));
		socket.on('chat_history', (p: { messages: Array<Record<string, unknown>> }) => {
			peer.historyEvents += 1;
			peer.history = p.messages;
		});
		socket.on('presence', (p: { users: Array<Record<string, unknown>> }) => peer.presence.push(p.users));
		socket.on('chat_broadcast', (payload: Record<string, unknown>) => peer.broadcasts.push(payload));
		socket.on('error', (payload: { code?: string; message?: string }) => peer.errors.push(payload));
		socket.on('connect', () => {
			socket.emit('join', { room_key: roomKey, ...extra });
			resolve(peer);
		});
		socket.on('connect_error', (err) => reject(err));
	});
}

/** Connects to `/room` with `headers` and resolves with whether the HANDSHAKE itself succeeded
 *  or was refused — never sends `join`, so this is `gateRoomHandshake`'s own refusal, not `admit`'s. */
function connectAttempt(port: number, headers: Record<string, string>): Promise<{ outcome: 'connected' | 'refused'; message?: string }> {
	return new Promise((resolve) => {
		const socket = testSocket(port, { namespace: '/room', path: '/socket.io/', transports: ['polling'], headers });
		socket.on('connect', () => resolve({ outcome: 'connected' }));
		socket.on('connect_error', (err) => resolve({ outcome: 'refused', message: err.message }));
	});
}

const lastRoster = (peer: Peer): Array<Record<string, unknown>> => peer.presence.at(-1) ?? [];

afterEach(closeListened);

afterAll(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/* ── placeOfKey ──────────────────────────────────────────────────────── */

describe('placeOfKey', () => {
	const room = { id: 'r-abc', locked: false, members: [] as { id: string; name: string }[] };
	const lobby = {
		get: (id: string) => (id === 'r-abc' ? room : undefined),
		// The room remembers a table and a match it has moved on from.
		subPlaceOf: (id: string, rest: string) => id === 'r-abc' && (rest === 't-1' || rest === 'm-past'),
	};
	const place = (key: string) => serveMod.placeOfKey(lobby, (id) => id === 'm-1', APP_ID, key, ROOM_ID_RE);

	it('a room’s own key is that room', () => {
		expect(place(`${APP_ID}-r-abc`)).toEqual({ served: 'r-abc', roomId: 'r-abc', kind: 'room' });
	});

	it('a table’s key is served as itself and belongs to its room', () => {
		expect(place(`${APP_ID}-r-abc-t-1`)).toEqual({ served: 'r-abc-t-1', roomId: 'r-abc', kind: 'table' });
	});

	it('a room’s key with a match it played, when the screen’s copy no longer names that table, is the room’s table chat', () => {
		expect(place(`${APP_ID}-r-abc-m-past`)).toEqual({ served: 'r-abc-m-past', roomId: 'r-abc', kind: 'table' });
	});

	it('a match no room holds is served by its own id', () => {
		expect(place(`${APP_ID}-m-1`)).toEqual({ served: 'm-1', roomId: null, kind: 'match' });
	});

	it('is null for another app’s key, a room or match nobody has, a table the room lacks, or an id ROOM_ID_RE refuses', () => {
		expect(place('some-other-app-r-abc')).toBeNull();
		expect(place(`${APP_ID}-r-zzz`)).toBeNull();
		expect(place(`${APP_ID}-m-2`)).toBeNull();
		expect(place(`${APP_ID}-r-abc-t-9`)).toBeNull();
		expect(place(`${APP_ID}-r-abc-m-elsewhere`)).toBeNull();
		expect(place(`${APP_ID}-R-ABC`)).toBeNull();
		expect(place(`${APP_ID}-`)).toBeNull();
	});
});

/* ── Against a real server ───────────────────────────────────────────── */

describe('attachServedRoom', () => {
	it('two members join, see each other on the roster, chat, and the line is kept', async () => {
		const h = await boot();
		try {
			h.lobby.join(h.roomId, { id: participantIdFor('alice'), name: 'alice', userId: 'user-alice' });
			h.lobby.join(h.roomId, { id: participantIdFor('carol'), name: 'carol', userId: 'user-carol' });
			const key = `${APP_ID}-${h.roomId}`;
			const alice = await joinRoom(h.port, edgeHeaders('alice'), key);
			const carol = await joinRoom(h.port, edgeHeaders('carol'), key);
			await vi.waitFor(() => expect(lastRoster(alice).map((u) => u.name).sort()).toEqual(['alice', 'carol']));
			expect(alice.snapshots).toBe(1);
			alice.socket.emit('chat_send', { text: 'hello from alice' });
			await vi.waitFor(() => expect(carol.broadcasts.some((b) => b.text === 'hello from alice')).toBe(true));
			expect((await h.served.chat.store.recentMessages(h.roomId)).some((m) => m.text === 'hello from alice')).toBe(true);
			expect([alice.errors, carol.errors]).toEqual([[], []]);
		} finally {
			await h.close();
		}
	});

	it('`here` names who has a room connection now, never a member who only joined once, and says when it changes', async () => {
		const h = await boot();
		try {
			const [aliceId, carolId] = [participantIdFor('alice'), participantIdFor('carol')];
			h.lobby.join(h.roomId, { id: aliceId, name: 'alice', userId: 'user-alice' });
			h.lobby.join(h.roomId, { id: carolId, name: 'carol', userId: 'user-carol' });
			// Both are members; neither has a screen on the room.
			expect([...h.served.here(h.roomId)]).toEqual([]);
			const key = `${APP_ID}-${h.roomId}`;
			const alice = await joinRoom(h.port, edgeHeaders('alice'), key);
			await vi.waitFor(() => expect([...h.served.here(h.roomId)]).toEqual([aliceId]));
			expect(h.rosterChanges).toEqual([h.roomId]);
			// Her second tab is still one person, and closing one of the two leaves her here.
			const again = await joinRoom(h.port, edgeHeaders('alice'), key);
			await vi.waitFor(() => expect(h.rosterChanges).toHaveLength(2));
			again.socket.disconnect();
			await vi.waitFor(() => expect(h.rosterChanges).toHaveLength(3));
			expect([...h.served.here(h.roomId)]).toEqual([aliceId]);
			alice.socket.disconnect();
			await vi.waitFor(() => expect(h.rosterChanges).toHaveLength(4));
			expect([...h.served.here(h.roomId)]).toEqual([]);
			// The other room never heard of any of it.
			expect([...h.served.here(h.lockedRoomId)]).toEqual([]);
		} finally {
			await h.close();
		}
	});

	it('a room connection is its person’s connection on the ONE tracker it was handed', async () => {
		const h = await boot();
		try {
			const aliceId = participantIdFor('alice');
			h.lobby.join(h.roomId, { id: aliceId, name: 'alice', userId: 'user-alice' });
			const alice = await joinRoom(h.port, edgeHeaders('alice'), `${APP_ID}-${h.roomId}`);
			await vi.waitFor(() => expect(alice.snapshots).toBe(1));
			expect(h.presence.keyOf(alice.socket.id!)).toBe(aliceId);
			// Her second tab is the same person: one key online, two connections of it.
			const again = await joinRoom(h.port, edgeHeaders('alice'), `${APP_ID}-${h.roomId}`);
			await vi.waitFor(() => expect(again.snapshots).toBe(1));
			expect(h.presence.keyOf(again.socket.id!)).toBe(aliceId);
			alice.socket.disconnect();
			await vi.waitFor(() => expect(h.presence.keyOf(alice.socket.id ?? '')).toBeUndefined());
			expect(h.presence.isOnline(aliceId)).toBe(true);
		} finally {
			await h.close();
		}
	});

	it('a non-member at the floor is refused a locked room: no snapshot, no history, and their line reaches nobody', async () => {
		const h = await boot();
		try {
			const key = `${APP_ID}-${h.lockedRoomId}`;
			const alice = await joinRoom(h.port, edgeHeaders('owner'), key);
			await vi.waitFor(() => expect(alice.historyEvents).toBe(1));
			const bob = await joinRoom(h.port, edgeHeaders('bob'), key);
			await vi.waitFor(() => expect(bob.errors[0]?.code).toBe('auth/forbidden'));
			bob.socket.emit('chat_send', { text: 'bob should never be heard' });
			await vi.waitFor(() => expect(bob.errors.length).toBeGreaterThan(1));
			expect([bob.snapshots, bob.historyEvents, alice.broadcasts]).toEqual([0, 0, []]);
			expect(h.events.find((e) => e.event === 'room.refused')?.fields).toMatchObject({ room_key: key, gate: 'not-member' });
			expect((await h.served.chat.store.recentMessages(h.lockedRoomId)).some((m) => m.text === 'bob should never be heard')).toBe(false);
		} finally {
			await h.close();
		}
	});

	it("a friends-only room admits no one the edge names below friend — not even a member of it; a friend outside it is admitted, since it has no password", async () => {
		const h = await boot();
		try {
			const owner = { id: participantIdFor('owner'), name: 'owner', userId: null };
			// Mia joined while she was a friend; the edge names her a member now.
			const { id } = seatedRoom(h.lobby, owner, { name: 'friends', gameType: 'toy-game', minTier: 'friend' }, { id: participantIdFor('mia'), name: 'mia', userId: null });
			const key = `${APP_ID}-${id}`;
			const mia = await joinRoom(h.port, edgeHeaders('mia', 'member'), key);
			const fran = await joinRoom(h.port, edgeHeaders('fran'), key);
			await vi.waitFor(() => expect(mia.errors[0]?.code).toBe('auth/forbidden'));
			await vi.waitFor(() => expect(fran.snapshots).toBe(1));
			expect(mia.snapshots).toBe(0);
		} finally {
			await h.close();
		}
	});

	it('a below-floor tier never reaches connection at all — refused at the handshake, even as a member; a key for a room nobody has connects fine and is refused only at join', async () => {
		const h = await boot();
		try {
			h.lobby.join(h.roomId, { id: participantIdFor('anon'), name: 'anon', userId: null });
			const anon = await connectAttempt(h.port, edgeHeaders('anon', 'public'));
			expect(anon.outcome).toBe('refused');
			const lost = await joinRoom(h.port, edgeHeaders('alice'), `${APP_ID}-r-doesnotexist00`);
			await vi.waitFor(() => expect(lost.errors[0]?.code).toBe('auth/forbidden'));
			expect(lost.snapshots).toBe(0);
			// The handshake gate logs its own refusal (no room_key: it refuses before any `join` is read).
			expect(h.events.find((e) => e.event === 'room.refused' && e.fields.gate === 'tier')).toBeTruthy();
			// `admit`'s own refusal still says which key and which gate.
			const refused = h.events.filter((e) => e.event === 'room.refused' && e.fields.room_key !== undefined).map((e) => [e.fields.room_key, e.fields.gate]);
			expect(refused).toEqual([[`${APP_ID}-r-doesnotexist00`, 'no-place']]);
		} finally {
			await h.close();
		}
	});

	it('a headerless connect — no edge headers at all — is refused at the handshake the same way a forged below-floor tier is (bm1-BS)', async () => {
		const h = await boot();
		try {
			const headerless = await connectAttempt(h.port, {});
			expect(headerless.outcome).toBe('refused');
		} finally {
			await h.close();
		}
	});

	it('an open room’s chat and a match no room holds admit anyone at the floor, since anyone may watch the match; a locked room admits nobody outside it', async () => {
		const h = await boot();
		try {
			const passerby = await joinRoom(h.port, edgeHeaders('gale'), `${APP_ID}-${h.roomId}`);
			const crowd = await joinRoom(h.port, edgeHeaders('frank'), `${APP_ID}-${LIVE_MATCH}`);
			const knocker = await joinRoom(h.port, edgeHeaders('hal'), `${APP_ID}-${h.lockedRoomId}`);
			await vi.waitFor(() => expect([passerby.snapshots, crowd.snapshots]).toEqual([1, 1]));
			await vi.waitFor(() => expect(knocker.errors[0]?.code).toBe('auth/forbidden'));
			expect(knocker.snapshots).toBe(0);
		} finally {
			await h.close();
		}
	});

	it('the account names the member, and a rename reaches the lobby and the other player’s roster with nobody rejoining', async () => {
		const h = await boot();
		try {
			const aliceId = participantIdFor('alice');
			h.lobby.join(h.roomId, { id: aliceId, name: 'header-alice', userId: 'user-alice' });
			h.lobby.join(h.roomId, { id: participantIdFor('carol'), name: 'carol', userId: 'user-carol' });
			h.names.set('user-alice', 'Ari');
			const key = `${APP_ID}-${h.roomId}`;
			const alice = await joinRoom(h.port, edgeHeaders('alice'), key);
			const carol = await joinRoom(h.port, edgeHeaders('carol'), key);
			const nameOfAlice = (): string | undefined => h.lobby.get(h.roomId)?.members.find((m) => m.id === aliceId)?.name;
			await vi.waitFor(() => expect(nameOfAlice()).toBe('Ari'));

			// Renamed in the fleet: the gear fires `hadoku:name`, and the chrome says so.
			h.names.set('user-alice', 'Ariadne');
			alice.socket.emit('identity_update', { name: 'Ariadne' });
			await vi.waitFor(() => expect(nameOfAlice()).toBe('Ariadne'));
			await vi.waitFor(() => expect(lastRoster(carol).map((u) => u.name)).toContain('Ariadne'));
		} finally {
			await h.close();
		}
	});

	it('a rename the account lookup writes onto a member (`applyPerson`) is the one name: the lobby row, the served room’s name for them and their next chat line', async () => {
		const h = await boot();
		try {
			const aliceId = participantIdFor('alice');
			h.lobby.join(h.roomId, { id: aliceId, name: 'header-alice', userId: 'user-alice' });
			h.lobby.join(h.roomId, { id: participantIdFor('carol'), name: 'carol', userId: 'user-carol' });
			h.names.set('user-alice', 'Ari');
			const key = `${APP_ID}-${h.roomId}`;
			const alice = await joinRoom(h.port, edgeHeaders('alice'), key);
			const carol = await joinRoom(h.port, edgeHeaders('carol'), key);
			const rowOfAlice = (): string | undefined => h.lobby.get(h.roomId)?.members.find((m) => m.id === aliceId)?.name;
			await vi.waitFor(() => expect([rowOfAlice(), h.served.member(alice.socket.id!)?.name]).toEqual(['Ari', 'Ari']));

			// Renamed in the fleet and written onto her row by the account lookup (`attachPeople`'s path), with no word from her screen.
			h.names.set('user-alice', 'Ariadne');
			const person = (await h.people.resolve(['user-alice'], { fresh: true })).get('user-alice')!;
			peopleMod.applyPerson(h.lobby, h.roomId, aliceId, person);
			// The lobby row: the room list's roster, and the seat (Magic's `playersOf` hands this row to `seated` verbatim).
			expect.soft(rowOfAlice(), 'the lobby row').toBe('Ariadne');
			expect.soft(h.served.member(alice.socket.id!)?.name, 'the served room’s member').toBe('Ariadne');
			alice.socket.emit('chat_send', { text: 'renamed' });
			await vi.waitFor(() => expect(carol.broadcasts.some((b) => b.text === 'renamed')).toBe(true));
			expect(carol.broadcasts.find((b) => b.text === 'renamed')?.name, 'her next chat line').toBe('Ariadne');
		} finally {
			await h.close();
		}
	});

	it('history names an author and a reactor who have left by their accounts, not "Someone"', async () => {
		const h = await boot();
		try {
			for (const who of ['alice', 'carol', 'dave']) h.lobby.join(h.roomId, { id: participantIdFor(who), name: `lobby-${who}`, userId: `user-${who}` });
			// Their accounts' names, as prefs-api answers them.
			h.names.set('user-alice', 'Alice Account');
			h.names.set('user-carol', 'Carol Account');
			const key = `${APP_ID}-${h.roomId}`;
			const alice = await joinRoom(h.port, edgeHeaders('alice'), key);
			const carol = await joinRoom(h.port, edgeHeaders('carol'), key);
			alice.socket.emit('chat_send', { text: 'gg' });
			await vi.waitFor(() => expect(carol.broadcasts.some((b) => b.text === 'gg')).toBe(true));
			const line = carol.broadcasts.find((b) => b.text === 'gg')!;
			// Carol never says anything: only her reaction records her account.
			carol.socket.emit('chat_react', { id: line.id, emoji: String.fromCodePoint(0x1f44d), on: true });
			await vi.waitFor(async () => expect((await h.served.chat.store.recentMessages(h.roomId)).find((m) => m.id === line.id)?.reactions).toHaveLength(1));
			alice.socket.disconnect();
			carol.socket.disconnect();
			await vi.waitFor(() => expect(h.served.members(h.roomId)).toEqual([]));

			// Nobody here can name them now: only the account lookup can.
			const dave = await joinRoom(h.port, edgeHeaders('dave'), key);
			await vi.waitFor(() => expect(dave.historyEvents).toBe(1));
			const seen = dave.history.find((m) => m.id === line.id);
			expect(seen).toMatchObject({ name: 'Alice Account', reactor_names: { [participantHandle(participantIdFor('carol'))]: 'Carol Account' } });
			// The account ids themselves never reach the wire.
			expect(JSON.stringify(dave.history)).not.toMatch(/user-(alice|carol)/);
		} finally {
			await h.close();
		}
	});

	it('one person’s lines, reactions and renames are rate limited at watchparty’s values, and their second tab shares the budget', async () => {
		const reports: Array<[string, TelemetryContext]> = [];
		installTelemetry((event, context) => reports.push([event, context]));
		const h = await boot();
		try {
			h.lobby.join(h.roomId, { id: participantIdFor('alice'), name: 'alice', userId: 'user-alice' });
			h.lobby.join(h.roomId, { id: participantIdFor('carol'), name: 'carol', userId: 'user-carol' });
			const key = `${APP_ID}-${h.roomId}`;
			const alice = await joinRoom(h.port, edgeHeaders('alice'), key);
			const tab = await joinRoom(h.port, edgeHeaders('alice'), key);
			const carol = await joinRoom(h.port, edgeHeaders('carol'), key);
			await vi.waitFor(() => expect([alice, tab, carol].map((p) => p.historyEvents)).toEqual([1, 1, 1]));
			const refused = (message: string): number => [...alice.errors, ...tab.errors].filter((e) => e.code === 'rate/limited' && e.message === message).length;

			// Four lines within a second, two from each tab: three are heard, the fourth reaches nobody.
			for (const [peer, n] of [[alice, 1], [alice, 2], [tab, 3], [tab, 4]] as const) peer.socket.emit('chat_send', { text: `flood ${n}` });
			await vi.waitFor(() => expect(refused('chat rate limit')).toBe(1));
			await vi.waitFor(() => expect(carol.broadcasts.filter((b) => String(b.text).startsWith('flood '))).toHaveLength(3));
			expect((await h.served.chat.store.recentMessages(h.roomId)).filter((m) => m.text.startsWith('flood '))).toHaveLength(3);

			// Nine reactions within two seconds: the ninth is refused.
			const line = carol.broadcasts.find((b) => String(b.text).startsWith('flood '))!;
			for (let i = 0; i < 9; i++) (i % 2 === 0 ? alice : tab).socket.emit('chat_react', { id: line.id, emoji: String.fromCodePoint(0x1f44d), on: true });
			await vi.waitFor(() => expect(refused('reaction rate limit')).toBe(1));

			// Six identity updates within ten seconds: the sixth is dropped.
			for (let i = 0; i < 6; i++) (i % 2 === 0 ? alice : tab).socket.emit('identity_update', { avatar: true });
			await vi.waitFor(() => expect(h.events.filter((e) => e.event === 'identity.rate_limit')).toHaveLength(1));

			const limited = reports.filter(([event]) => event === 'rate-limited').map(([, context]) => [context.act, context.userId]);
			expect(limited).toEqual([
				['room-chat', 'user-alice'],
				['room-react', 'user-alice'],
				['room-rename', 'user-alice'],
			]);
			expect(carol.errors).toEqual([]);
		} finally {
			installTelemetry(() => {});
			await h.close();
		}
	});
});

/*
 * A closed room's chat is kept for `CHAT_RETENTION_MS` and then wiped. The store schedules that
 * wipe with `setTimeout(…, roomLifeMs())` (`@hadoku/rooms-server`'s `chat/history.js`'s
 * `clearRoomChat`), and Node clamps any delay past a 32-bit signed int TO 1 ms — so handing it the
 * full 90 days wiped a closed room's chat on the spot, with a `TimeoutOverflowWarning` per room on
 * stderr (four or five per boot in prod). Retention itself is enforced at boot by
 * `loadFromDisk(CHAT_RETENTION_MS)`, which is why nobody noticed the wipes.
 */
describe('a closed room’s chat wipe', () => {
	it('is scheduled at a delay a timer actually keeps, not one Node clamps to 1 ms', () => {
		expect(serveMod.CHAT_RETENTION_MS, 'the retention `loadFromDisk` prunes by is still 90 days').toBe(90 * 24 * 60 * 60 * 1000);
		expect(serveMod.CHAT_RETENTION_MS, 'and is longer than any timer can hold').toBeGreaterThan(MAX_TIMER_DELAY_MS);
		expect(serveMod.CHAT_WIPE_DELAY_MS).toBeGreaterThan(0);
		expect(serveMod.CHAT_WIPE_DELAY_MS, 'so the delay handed to the store is capped').toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
	});

	it('does not happen a minute after a room closes', () => {
		vi.useFakeTimers();
		try {
			let wiped = false;
			const t = setTimeout(() => {
				wiped = true;
			}, serveMod.CHAT_WIPE_DELAY_MS);
			vi.advanceTimersByTime(60_000);
			expect(wiped).toBe(false);
			clearTimeout(t);
		} finally {
			vi.useRealTimers();
		}
	});
});

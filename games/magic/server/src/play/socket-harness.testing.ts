/**
 * The play socket over real sockets, against a real Forge JVM: an express app behind the edge's own
 * middleware with `attachPlay` on a socket.io server, and real `socket.io-client` peers. A suite sets
 * `EDGE_AUTH_SECRET` in a `vi.hoisted` block before it imports this.
 */

import express from 'express';
import { createServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import type { Socket as ClientSocket } from 'socket.io-client';
import { edgeProvenance, requireMinTier } from '@hadoku/game-server/edge-auth';
import { edgeHeaders } from '@hadoku/game-server/edge-headers.testing';
import { closeListened, listenApp, testSocket } from '@hadoku/game-server/listen.testing';
import type { JvmPoolOptions } from '@hadoku/game-server/play/host';
import type { JvmHostConfig } from '@hadoku/game-server/play/local-jvm';

import { deck, forgeJvmHostFactory, plainAnswer } from './scenario.ts';
import { attachPlay, type PlayDeps, type PlayHandle } from './socket.ts';

export interface Harness {
	port: number;
	handle: PlayHandle;
	/** The JVM pool the play server starts its matches in. */
	factory: ReturnType<typeof forgeJvmHostFactory>;
	/** Every line the play socket logged, unless the suite passed its own `log`. */
	logs: Record<string, unknown>[];
	/** Disconnects every peer this file connected (a suite holds one harness at a time), then closes the server. */
	close: () => Promise<void>;
}

/** How {@link boot} builds its JVM pool: `perJvm` overrides the config's, and the pool logs to `log`. */
export type BootHost = Pick<JvmPoolOptions, 'warm' | 'log'> & { perJvm?: number };

/**
 * A play server at the friend floor on a loopback port. Its matches run on a fresh JVM each unless
 * `host` asks for a warm pool, as production keeps.
 */
export async function boot(config: JvmHostConfig, deps: Omit<PlayDeps, 'minTier' | 'host'> = {}, { warm = false, perJvm, log }: BootHost = {}): Promise<Harness> {
	const app = express();
	app.use(edgeProvenance);
	app.use(requireMinTier);
	const api = express.Router();
	app.use('/api', api);
	const http = createServer(app);
	const io = new SocketIOServer(http, { serveClient: false });
	const logs: Record<string, unknown>[] = [];
	const factory = forgeJvmHostFactory(perJvm === undefined ? config : { ...config, perJvm }, { warm, log });
	const handle = attachPlay(io, api, { minTier: 'friend', host: factory, log: (e) => logs.push(e), ...deps });
	// The server is handed in, so it stays this harness's to close: `closeListened` only disconnects the peers.
	const { port } = await listenApp(http);
	return {
		port,
		handle,
		factory,
		logs,
		close: async () => {
			await closeListened();
			handle.close();
			io.close();
			await new Promise<void>((done) => http.close(() => done()));
		},
	};
}

export interface Peer {
	socket: ClientSocket;
	/** Every `forge:s2c` envelope, as received. */
	frames: unknown[];
	/** Every ack, as received. */
	acks: unknown[];
	/** The asks this peer has answered, by call id. */
	answered: Set<string>;
	request(event: 'forge:join' | 'forge:resync', payload: unknown, timeoutMs?: number): Promise<unknown>;
	send(payload: unknown): void;
}

/** A browser on the play socket, over polling, with the edge's `headers`. */
export function connect(port: number, headers: Record<string, string>): Promise<Peer> {
	return new Promise((done, fail) => {
		const socket = testSocket(port, { transports: ['polling'], headers });
		const peer: Peer = {
			socket,
			frames: [],
			acks: [],
			answered: new Set(),
			request: async (event, payload, timeoutMs = 5000) => {
				const ack: unknown = await socket.timeout(timeoutMs).emitWithAck(event, payload);
				peer.acks.push(ack);
				return ack;
			},
			send: (payload) => socket.emit('forge:c2s', payload),
		};
		socket.on('forge:s2c', (payload: unknown) => peer.frames.push(payload));
		socket.on('connect', () => done(peer));
		socket.on('connect_error', (err) => fail(err));
	});
}

/** One frame a seat was sent, as its join's ack holds it and as `forge:s2c` carries it. */
export interface Frame {
	kind: string;
	method: string;
	[k: string]: unknown;
}

/** A seat joined to a match: the frames its join's ack carried (a rejoin's re-sent marks among them), then every one sent after. */
export interface JoinedSeat {
	socket: ClientSocket;
	readonly frames: Frame[];
	playerId: number;
}

/** `user`'s browser, connected with the edge's headers and joined to `matchId`. */
export async function joinMatch(port: number, user: string, matchId: string): Promise<JoinedSeat> {
	const peer = await connect(port, edgeHeaders(user));
	const ack = (await peer.request('forge:join', { matchId }, 20_000)) as { playerId: number; frames: Frame[] };
	return {
		socket: peer.socket,
		get frames() {
			return [...ack.frames, ...peer.frames.map((e) => (e as { frame: Frame }).frame)];
		},
		playerId: ack.playerId,
	};
}

/** Sixty cards, half Mountain and half Memnite: a game with nothing in it but land drops and free casts. */
export const memniteDeck = (name: string): string => deck(name, ['30 Mountain', '30 Memnite']);

/** The latest frame of `method`. */
export const lastFrame = (frames: readonly Frame[], method: string): Frame | undefined => frames.findLast((f) => f.method === method);

/**
 * Answer every ask this peer has not answered yet with `scenario.ts`'s `plainAnswer`, never a
 * `selectCard`/`selectButtonOk` act of our own, except one matching `skip` (the thing a test wants
 * to observe, not answer away).
 */
export function answerAsks(peer: Peer, matchId: string, skip: (frame: Record<string, unknown>) => boolean = () => false): void {
	for (const f of peer.frames) {
		const frame = (f as { frame?: Record<string, unknown> }).frame;
		if (frame === undefined || frame.kind !== 'ask') continue;
		const callId = frame.callId as string;
		if (peer.answered.has(callId) || skip(frame)) continue;
		peer.answered.add(callId);
		peer.send({ matchId, frame: { kind: 'reply', callId, method: frame.method, result: plainAnswer(frame) } });
	}
}

/**
 * Press OK on every mulligan / keep-hand prompt for each of `peers`, never on a live priority window.
 * `handled` holds the last frame each press answered, so one prompt is pressed once.
 */
export function keepHands(peers: readonly Peer[], matchId: string, handled: Set<unknown>): void {
	for (const peer of peers) {
		const last = peer.frames.at(-1);
		if (last === undefined || handled.has(last)) continue;
		const promptFrame = [...peer.frames].reverse().find((f) => (f as { frame?: Record<string, unknown> }).frame?.method === 'showPromptMessage') as
			| { frame: { message: string } }
			| undefined;
		const buttonFrame = [...peer.frames].reverse().find((f) => (f as { frame?: Record<string, unknown> }).frame?.method === 'updateButtons') as
			| { frame: { enable1: boolean } }
			| undefined;
		if (promptFrame === undefined || buttonFrame === undefined) continue;
		if (promptFrame.frame.message.startsWith('Priority:')) continue;
		if (buttonFrame.frame.enable1 !== true) continue;
		handled.add(last);
		peer.send({ matchId, frame: { kind: 'act', method: 'selectButtonOk' } });
	}
}

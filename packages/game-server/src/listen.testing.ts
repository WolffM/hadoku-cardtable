/**
 * A server test's real server and real socket, each in one call: an app listening on a free
 * loopback port, and a socket.io client that neither shares a manager nor reconnects. A file
 * hands {@link closeListened} to its `afterEach` or `afterAll`, and everything the kit opened in
 * that file is closed. The publish build drops `*.testing.*` files (scripts/publish/build.ts TEST_FILE).
 */

import { createServer, Server, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type ManagerOptions, type Socket as ClientSocket, type SocketOptions } from 'socket.io-client';

/** A server listening on loopback: the server itself, its port, and `http://127.0.0.1:<port>`. */
export interface Listened {
	server: Server;
	port: number;
	base: string;
}

const servers = new Set<Server>();
const sockets = new Set<ClientSocket>();

/**
 * Listens `app` on `127.0.0.1:0`. A handler or an express app gets a server of the kit's own, which
 * {@link closeListened} closes. A server handed in (one carrying socket.io, say) stays the caller's to close.
 */
export async function listenApp(app?: RequestListener | Server): Promise<Listened> {
	const server = app instanceof Server ? app : createServer(app);
	if (server !== app) servers.add(server);
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	const { port } = server.address() as AddressInfo;
	return { server, port, base: `http://127.0.0.1:${port}` };
}

/** What {@link testSocket} takes: socket.io's own options, with the handshake's headers as `headers`. */
export type TestSocketOptions = Partial<ManagerOptions & SocketOptions> & { headers?: Record<string, string>; namespace?: string };

/** A socket.io client to `at` (a base URL or a loopback port), on a manager of its own, that never reconnects. */
export function testSocket(at: string | number, { headers, namespace = '', ...options }: TestSocketOptions = {}): ClientSocket {
	const base = typeof at === 'number' ? `http://127.0.0.1:${at}` : at;
	const socket = ioClient(`${base}${namespace}`, { forceNew: true, reconnection: false, ...(headers === undefined ? {} : { extraHeaders: headers }), ...options });
	sockets.add(socket);
	return socket;
}

/** Disconnects every socket the kit opened in this file, then closes every server it made, a request still open on one included. */
export async function closeListened(): Promise<void> {
	for (const socket of sockets) socket.disconnect();
	sockets.clear();
	const open = [...servers].filter((server) => server.listening);
	servers.clear();
	await Promise.all(
		open.map(
			(server) =>
				new Promise<void>((done) => {
					server.close(() => done());
					server.closeAllConnections();
				}),
		),
	);
}

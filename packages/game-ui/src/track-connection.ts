/* One socket's connection, as the facts a connection banner is drawn from (`./components/connection-state.ts`). The caller joins
 * once at the start (socket.io holds an emit until the connection opens) and again in `onRejoin`, on every connect after the first. */

import { watchRestart } from './restart-notice.ts';

export type TrackedConnection = ReturnType<typeof trackConnection>;

export function trackConnection(transport: Parameters<typeof watchRestart>[0], { onRejoin }: { onRejoin?: () => void } = {}) {
	const listeners = new Set<() => void>();
	const tell = (): void => listeners.forEach((fn) => fn());
	const state = {
		connected: false,
		everConnected: false,
		/** Dropped by a planned restart, inside its quiet window (`./restart-notice.ts`). */
		serverUpdating: false,
		/** 1 for the caller's first join, one more for each rejoin. */
		joins: 1,
		/** The latest connect came back from a planned restart's drop (`watchRestart`'s `back`), until the next drop. */
		backFromRestart: false,
		/** Why the socket last dropped, as socket.io said it (`transport close`, `ping timeout`, …); null before any drop. */
		dropReason: null as string | null,
		/** Told after every change, the rejoin already sent. Returns the unsubscribe. */
		subscribe(fn: () => void): () => void {
			listeners.add(fn);
			return () => void listeners.delete(fn);
		},
	};
	// Registered first, so a connect or a drop has settled `updating` before its own handler below
	// tells anyone; only the quiet window running out is told from here.
	watchRestart(transport, (updating, back) => {
		state.serverUpdating = updating;
		if (back) state.backFromRestart = true;
		if (!state.connected && !back) tell();
	});
	transport.on('connect', () => {
		const rejoin = state.everConnected;
		state.connected = state.everConnected = true;
		if (rejoin) {
			state.joins += 1;
			onRejoin?.();
		}
		tell();
	});
	transport.on('disconnect', (reason?: unknown) => {
		state.connected = false;
		state.backFromRestart = false;
		state.dropReason = String(reason);
		tell();
	});
	return state;
}

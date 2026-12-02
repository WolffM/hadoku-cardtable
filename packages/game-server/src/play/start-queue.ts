/**
 * Match starts, held back while JVMs boot.
 *
 * A JVM boots in ~10 s alone, but boots share the box's CPU: ten started at once on a claw under
 * CI load took 44.7–52.4 s each (hosting test C7, `docs/planning/hosting-test-plan.md`), the
 * slowest within 8 s of the start timeout. A failover onto the claws is exactly that burst. Since
 * many matches share one JVM (`host.ts`), what costs a boot is a JVM, not a match. So every start
 * goes through here, wrapped around the host factory in `socket.ts`'s `attachPlay` — room starts,
 * rematches, tournament tables, vs-AI and the dev routes all reach Forge through
 * `MatchRegistry.create` → that one factory:
 *
 * - **A start that needs no boot goes at once**: a warm JVM with room starts it now, and one still
 *   booting with room starts it the moment it is warm (`room()`).
 * - **A start that would launch a JVM waits while `limit` JVMs are booting already** (`booting()`).
 *   The pool's own warm JVM boots among them.
 * - **A start no host may take waits too** (`room()` is `full`: placement found no eligible host,
 *   `placement/coordinator.ts`), until the factory's room changes.
 * - **The rest wait in order**, and each is told its place (`StartEvents.queued`) whenever it
 *   moves; `Match` keeps it for `GET /play/queue`. A waiting start's host is a stand-in that holds
 *   what the match asks of it until the real one exists.
 * - **The start timeout counts from the placement** (`StartEvents.booting`), not from the request:
 *   time in the queue is not Forge failing to start.
 *
 * A factory that says nothing about room (a test's replay host) boots nothing, and every start
 * goes at once. Re-attach (`attach`) is not a start and passes straight through, as does
 * everything else on the factory.
 */

import { positiveInt } from './engine-runtime.js';
import { DeferredHost } from './deferred-host.js';
import type { HostEvents, MatchHost, MatchHostFactory, MatchSpec } from './match-host.js';

/**
 * JVMs booting at once before a start that needs another waits. A lone boot on a claw under CI
 * load took 7.8–10.5 s and ten together ~50 s, so two keeps one well inside the 60 s start timeout
 * while still overlapping the I/O-bound part of a boot.
 */
export const COLD_STARTS = 2;

/** `CARDTABLE_PLAY_COLD_STARTS`, a whole number ≥ 1; anything else is the default. */
export function coldStartsFrom(env: NodeJS.ProcessEnv = process.env): number {
	return positiveInt(env.CARDTABLE_PLAY_COLD_STARTS, COLD_STARTS);
}

/** What a start is told beyond a host's own events. Both optional: a host that boots at once says neither. */
export interface StartEvents<L extends { t: string }, C extends { t: string }> extends HostEvents<L, C> {
	/** Waiting for a boot slot, at this 1-based place. Said again each time the place changes. */
	queued?(place: number): void;
	/** The match is being placed now: the start timeout runs from here. */
	booting?(): void;
	/** The factory threw for a start that had waited: the same failure a start that never waited throws to its caller. */
	unstartable?(err: Error): void;
}

interface Waiting<L extends { t: string }, C extends { t: string }> {
	matchId: string;
	spec: MatchSpec;
	events: StartEvents<L, C>;
	/** Its host until its JVM is asked for. */
	host: DeferredHost<C>;
	/** Never booted: the queue was dropped, or it was stopped while waiting. Said once. */
	drop(reason: string): void;
	place: number;
	since: number;
}

export type QueuedFactory<L extends { t: string }, C extends { t: string }> = MatchHostFactory<L, C> & {
	/** JVMs booting now, and starts waiting, for diagnostics and tests. */
	queue(): { booting: number; waiting: number };
};

export function queueColdStarts<L extends { t: string }, C extends { t: string }>(
	factory: MatchHostFactory<L, C>,
	limit: number,
	log: (entry: Record<string, unknown>) => void,
): QueuedFactory<L, C> {
	const waiting: Waiting<L, C>[] = [];
	const booting = (): number => factory.booting?.() ?? 0;
	/** A start may go now: some host may take it, and it needs no boot or another boot fits. */
	const free = (): boolean => {
		const room = factory.room?.() ?? 'warm';
		return room !== 'full' && (room !== 'none' || booting() < limit);
	};
	let pumping = false;

	/** Place this match now. Throws what the factory throws. */
	function begin(matchId: string, spec: MatchSpec, events: StartEvents<L, C>, waitedMs: number | null): MatchHost<C> {
		log({ evt: 'start-booting', matchId, room: factory.room?.() ?? 'warm', booting: booting(), ...(waitedMs === null ? {} : { waitedMs }) });
		events.booting?.();
		return factory(matchId, spec, events);
	}

	/** Start every waiter that may go, in order. Re-entered by a placement's own room change: once is enough. */
	function pump(): void {
		if (pumping) return;
		pumping = true;
		try {
			while (waiting.length > 0 && free()) {
				const next = waiting.shift()!;
				let host: MatchHost<C>;
				try {
					host = begin(next.matchId, next.spec, next.events, Date.now() - next.since);
				} catch (err) {
					next.events.unstartable?.(err as Error);
					next.drop(`Forge could not be started: ${(err as Error).message}`);
					continue;
				}
				next.host.become(host);
			}
		} finally {
			pumping = false;
		}
		for (const [i, w] of waiting.entries()) {
			if (w.place === i + 1) continue;
			w.place = i + 1;
			w.events.queued?.(w.place);
		}
	}

	function dropAll(reason: string): void {
		for (const w of waiting.splice(0)) w.drop(reason);
	}

	const queued = ((matchId: string, spec: MatchSpec, events: StartEvents<L, C>): MatchHost<C> => {
		if (waiting.length === 0 && free()) return begin(matchId, spec, events, null);
		let gone = false;
		const drop = (reason: string): void => {
			if (gone) return;
			gone = true;
			events.exit(reason);
		};
		const entry: Waiting<L, C> = {
			matchId,
			spec,
			events,
			drop,
			place: 0,
			since: Date.now(),
			host: new DeferredHost<C>(null, () => {
				if (gone) return;
				const i = waiting.indexOf(entry);
				if (i >= 0) waiting.splice(i, 1);
				pump();
				// A host's exit always comes after `stop` returns; so does this one.
				queueMicrotask(() => drop('stopped before its JVM started'));
			}),
		};
		waiting.push(entry);
		log({ evt: 'start-queued', matchId, place: waiting.length, booting: booting(), limit });
		pump();
		return entry.host;
	}) as QueuedFactory<L, C>;

	factory.watchRoom?.(pump);

	queued.queue = () => ({ booting: booting(), waiting: waiting.length });
	if (factory.room !== undefined) queued.room = () => factory.room!();
	if (factory.booting !== undefined) queued.booting = () => factory.booting!();
	if (factory.orphans !== undefined) queued.orphans = () => factory.orphans!();
	if (factory.attach !== undefined) queued.attach = (record, events) => factory.attach!(record, events);
	queued.close = () => {
		dropAll('the server is closing');
		factory.close?.();
	};
	if (factory.handOverAll !== undefined) {
		queued.handOverAll = () => {
			dropAll('the server is restarting');
			factory.handOverAll!();
		};
	}
	if (factory.reapOnExit !== undefined) queued.reapOnExit = () => factory.reapOnExit!();
	return queued;
}

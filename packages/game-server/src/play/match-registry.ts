/**
 * The server's hosted matches by id, and a small record of each it has let go of. The registry makes
 * a match (the game's `make`) and starts it, takes back one an earlier server left running (`adopt`),
 * starts one again on a new engine when its host is lost (`restore`), and leaves every live one
 * running for the next server when this one goes down (`handOver`).
 *
 * A match reaches out only while the registry holds it for its id. A restore puts a new match under
 * the old one's id, and the old one's engine can still say things on its way out: none of it may reach
 * a seat, and its ending must not let go of the match that replaced it.
 *
 * Generic over the match, its spec and what is kept once it ends. What only the game knows rides on
 * the `on*` hooks: Magic's (`play/match.ts`'s `createMatchRegistry`) carries each seat's settings
 * across, hands a restored game what the old one had shown, and counts its bot games in the ceiling.
 */

import { randomBytes } from 'node:crypto';
import type { ParticipantId } from '@wolffm/rooms-protocol';

import { MAX_CONCURRENT_MATCHES } from './host.js';
import type { HostEvents, MatchHost, MatchRecord, MatchSpec, TurnSnapshot } from './match-host.js';
import type { HostedMatch } from './match/hosted.js';
import type { ShellSeat } from './match/shell.js';

type Msg = { t: string };
type Hosted = HostedMatch<Msg, Msg>;

/** What a match is built with when it is not new: who holds each seat, when it started, and where its game and clock stand. */
export interface HostedRestore {
	epoch: string | null;
	owners: (string | null)[];
	startedAt: number;
	snapshot?: TurnSnapshot | null;
	checkpoint?: unknown;
	clockMs?: [number, number];
	clockPaused?: boolean;
	clockSeated?: boolean;
}

/** A game resumed from a parked match: who holds each seat, the turn-start snapshot it opens on, and each seat's clock. */
export interface HostedResume {
	owners: readonly (string | null)[];
	snapshot: TurnSnapshot;
	clockMs?: [number, number];
}

/** What {@link HostedRegistry.restore} did: back to its checkpoint (`turn`: the turn, when that is a turn-start snapshot), or a fresh game from its spec. */
export interface HostedRestored<M> {
	match: M;
	from: 'snapshot' | 'spec';
	turn: number | null;
}

export type EndedSeat = Pick<ShellSeat, 'seat' | 'ai' | 'owner' | 'playerId'>;

/**
 * What every record of an ended match holds: its id, how it ended and who held each seat. Nothing of
 * its play: the histories and asks a long game held go with the match. A game's own record adds what
 * its readers still ask after the game.
 */
export class EndedBase<S extends EndedSeat = EndedSeat> {
	readonly id: string;
	readonly status: 'stopped' | 'failed';
	readonly failure: string | null;
	readonly seats: readonly S[];

	constructor(match: Hosted, seats: readonly S[]) {
		this.id = match.id;
		this.status = match.status === 'failed' ? 'failed' : 'stopped';
		this.failure = match.failure;
		this.seats = seats;
	}

	seatOf(participantId: ParticipantId): number | null {
		return this.seats.find((s) => s.owner === participantId)?.seat ?? null;
	}

	/** Nothing is under way. */
	live(): null {
		return null;
	}

	/** It is over: there is nothing left to enter. */
	entered(): boolean[] {
		return this.seats.map(() => true);
	}
}

/** The hooks the registry itself hands every match: start again from the latest checkpoint, and let go of it. */
export interface RegistryHooks {
	restartTurn(): void;
	ended(): void;
}

/** A game's hooks as its match calls them: the registry names the match. */
export type BoundHooks<H, K extends keyof H> = { [P in K]-?: NonNullable<H[P]> extends (m: never, ...args: infer A) => unknown ? (...args: A) => void : never };

export interface HostedRegistryDeps<M extends Hosted, Spec extends MatchSpec, Ended, From extends HostedResume, H, K extends keyof H> {
	/** Builds the game's match, handed its bound hooks and the registry's own. Nothing starts here. */
	make(id: string, spec: Spec, hooks: BoundHooks<H, K> & RegistryHooks, restore?: HostedRestore): M;
	/** Where the game's hooks are read, each when it is called, with its match first. */
	hooks: H;
	/** The hooks of {@link hooks} a match is handed. */
	hookNames: readonly K[];
	newId(): string;
	/** What is kept of a match once the registry lets go of it ({@link HostedRegistry.find}). */
	ended(match: M): Ended;
	/** How many ended records are kept: the newest. */
	endedKept: number;
	/** How long a failed match stays held, and restorable, before it is let go of. */
	overGraceMs: number;
	/** The server's one match ceiling ({@link HostedRegistry.full}). Default `MAX_CONCURRENT_MATCHES`. */
	maxMatches?: number;
	/** The places in the ceiling something other than a match holds now. */
	extraPlaces?(): number;
	/** The re-attach half of the host. Absent on a host whose engines die with the server. */
	attach?(record: MatchRecord, events: HostEvents<Msg, Msg>): MatchHost<Msg>;
	log(entry: Record<string, unknown>): void;
	/** The registry let go of `match`: whatever was kept for it elsewhere can go too. */
	freed?(match: M): void;
	now?: () => number;
	/** A new match is in the registry and has not started. */
	onCreated?(match: M, from: From | undefined): void;
	/** A match taken back is in the registry: told before its engine's replay and again after it. */
	onAdopted?(match: M, record: MatchRecord): void;
	/** `next` replaces `old` under its id, before `old` is stopped and before `next` starts. */
	onRestored?(old: M, next: M, from: 'snapshot' | 'spec'): void;
}

export interface HostedRegistry<M, Spec, Ended, From> {
	/**
	 * A new match, under a new id. `from`: a game resumed from a parked match's turn-start snapshot,
	 * opening on that board with its seats already held by `from.owners` and its clock where it was left.
	 */
	create(spec: Spec, from?: From): M;
	/** A match the registry holds: from its create until it ends ({@link find} has the rest). */
	get(id: string): M | undefined;
	/**
	 * What the registry still knows of a match: the match while it holds it, and once it has let go of
	 * it, its ended record. Let go of when it is stopped (by a stop, or past its finished game's grace),
	 * or `overGraceMs` after it failed: the window a failed match is still restorable in and its seats
	 * can still read why it ended. Only the newest `endedKept` records are kept.
	 */
	find(id: string): M | Ended | undefined;
	/** Matches that hold an engine: starting, running, or over but not yet stopped. */
	active(): M[];
	stopAll(): void;
	/**
	 * The server's one match ceiling when it is reached, else null: matches starting or running each
	 * hold a place, and so does whatever `extraPlaces` counts. A finished match keeps its engine for its
	 * grace and holds none.
	 */
	full(): number | null;
	/**
	 * Take back a match an earlier server left running. Its engine is still playing; the host replays
	 * its stream into the new match before this returns, so the match comes back with its epoch, its
	 * seats' owners and every seat's history and cursor. Null when the host cannot re-attach.
	 */
	adopt(record: MatchRecord): M | null;
	/**
	 * Start this match again on a new engine when the one it ran on is lost: from its latest
	 * checkpoint, or, with none yet, as a fresh game from its own spec. The match keeps its id, its
	 * seats' owners and its start time, and gets a new epoch, so every seat's client discards what it
	 * holds and resyncs. The old match is stopped and from here on says nothing. Null when there is no
	 * such match.
	 */
	restore(id: string): HostedRestored<M> | null;
	/**
	 * The server is going down: leave every match that holds an engine running for the next server.
	 * Returns the matches handed over and the ones that could NOT be, which the caller owes an
	 * explanation and a stop.
	 */
	handOver(): { handed: M[]; ending: M[] };
}

export function createHostedRegistry<M extends Hosted, Spec extends MatchSpec, Ended, From extends HostedResume = HostedResume, H = Record<string, never>, K extends keyof H = never>(
	deps: HostedRegistryDeps<M, Spec, Ended, From, H, K>,
): HostedRegistry<M, Spec, Ended, From> {
	const matches = new Map<string, M>();
	/** Oldest first, so the first key is the one to evict. */
	const ended = new Map<string, Ended>();
	const now = deps.now ?? Date.now;
	const free = (m: M): void => {
		if (matches.get(m.id) !== m) return;
		matches.delete(m.id);
		ended.delete(m.id);
		ended.set(m.id, deps.ended(m));
		for (const id of ended.keys()) {
			if (ended.size <= deps.endedKept) break;
			ended.delete(id);
		}
		deps.log({ evt: 'match-freed', matchId: m.id, status: m.status });
		deps.freed?.(m);
	};
	const active = (): M[] => [...matches.values()].filter((m) => m.status === 'starting' || m.status === 'running' || m.status === 'over');
	const build = (id: string, spec: Spec, restore?: HostedRestore): M => {
		let match: M | undefined;
		const when =
			<A extends unknown[]>(f: (m: M, ...args: A) => void) =>
			(...args: A): void => {
				const m = match;
				if (m !== undefined && matches.get(id) === m) f(m, ...args);
			};
		const bound = Object.fromEntries(
			deps.hookNames.map((name) => [name, when((m, ...args: unknown[]) => (deps.hooks[name] as ((...a: unknown[]) => void) | undefined)?.call(deps.hooks, m, ...args))]),
		) as unknown as BoundHooks<H, K>;
		match = deps.make(
			id,
			spec,
			{
				...bound,
				restartTurn: when(() => {
					registry.restore(id);
				}),
				// A failed match stays restorable, and its seats can still read why, for the grace a finished one keeps its board.
				ended: when((m) => {
					if (m.status !== 'failed') {
						free(m);
						return;
					}
					setTimeout(() => free(m), deps.overGraceMs).unref();
				}),
			},
			restore,
		);
		return match;
	};
	const registry: HostedRegistry<M, Spec, Ended, From> = {
		create(spec, from) {
			const id = deps.newId();
			// `spec` goes through unchanged: with `from` given, `restore.checkpoint` is `HostedMatch`'s cue to run it through its `restoreSpec`.
			const match = build(
				id,
				spec,
				from === undefined
					? undefined
					: { epoch: null, owners: [...from.owners], startedAt: now(), snapshot: from.snapshot, checkpoint: from.snapshot, ...(from.clockMs === undefined ? {} : { clockMs: from.clockMs }) },
			);
			matches.set(id, match);
			ended.delete(id);
			deps.onCreated?.(match, from);
			match.start();
			return match;
		},
		get: (id) => matches.get(id),
		find: (id) => matches.get(id) ?? ended.get(id),
		active,
		stopAll() {
			for (const m of matches.values()) m.stop();
		},
		full() {
			const max = deps.maxMatches ?? MAX_CONCURRENT_MATCHES;
			const playing = active().filter((m) => m.status === 'starting' || m.status === 'running').length + (deps.extraPlaces?.() ?? 0);
			return playing >= max ? max : null;
		},
		adopt(record) {
			const attach = deps.attach;
			if (attach === undefined) return null;
			const match = build(record.matchId, record.spec as Spec, {
				epoch: record.epoch,
				owners: record.owners,
				startedAt: Date.parse(record.startedAt),
				snapshot: record.snapshot ?? null,
				...(record.clockMs === undefined ? {} : { clockMs: record.clockMs }),
				...(record.clockPaused === true ? { clockPaused: true } : {}),
				...(record.clockSeated === true ? { clockSeated: true } : {}),
			});
			matches.set(record.matchId, match);
			ended.delete(record.matchId);
			deps.onAdopted?.(match, record);
			match.resume((events) => attach(record, events));
			deps.onAdopted?.(match, record);
			return match;
		},
		restore(id) {
			const old = matches.get(id);
			if (old === undefined) return null;
			const snapshot = old.latestSnapshot;
			// A turn-start snapshot when the game writes one, else its own checkpoint.
			const checkpoint = snapshot ?? old.latestCheckpoint;
			const from = checkpoint === null ? 'spec' : 'snapshot';
			// Never the old epoch's spelling, `${id}:${startedAt}`, even within its millisecond.
			const epoch = `${id}:${now()}:${randomBytes(4).toString('hex')}`;
			const clockMs = old.clockLeft();
			const match = build(id, old.spec as Spec, {
				epoch,
				owners: old.owners(),
				startedAt: old.startedAt,
				snapshot,
				...(checkpoint === null ? {} : { checkpoint }),
				...(clockMs === null ? {} : { clockMs, ...(old.clockPaused ? { clockPaused: true } : {}), ...(old.clockSeated ? { clockSeated: true } : {}) }),
			});
			matches.set(id, match);
			deps.onRestored?.(old, match, from);
			old.stop();
			for (const s of old.seats) if (s.here) match.seatConnected(s.seat);
			deps.log({ evt: 'match-restored', matchId: id, from, ...(snapshot === null ? {} : { turn: snapshot.turn }), fromEpoch: old.epoch, epoch: match.epoch, oldStatus: old.status });
			match.start();
			return { match, from, turn: snapshot?.turn ?? null };
		},
		handOver() {
			const handed: M[] = [];
			const ending: M[] = [];
			for (const m of active()) (m.handOver() ? handed : ending).push(m);
			return { handed, ending };
		},
	};
	return registry;
}

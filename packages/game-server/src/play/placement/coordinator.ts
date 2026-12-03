/**
 * The coordinator's placement across hosts: claws first, hokon as the backstop.
 *
 * `CARDTABLE_PLAY_HOSTS=claws` puts this in front of `host.ts`'s JVM pools; `local` (the default)
 * leaves today's one local pool alone. It is a `MatchHostFactory<L, C>` like the pool it wraps, so
 * `match.ts`, `start-queue.ts` and the recorder see no difference.
 *
 * - **Hosts.** One `jvmHostFactory` pool per claw, over that claw's agent (`remote/`), with its
 *   records and streams under `<workDir>-claws/<node>`, so the local boot sweep of `workDir` never
 *   reads them (the pool removes each JVM's there itself; a failed claw's, set aside, go at a boot
 *   past `ORPHAN_MAX_MS`). One local pool on hokon, the backstop, with no warm JVM. The claws are the nodes
 *   fleet-manager reports with a hosting slice (`fleet.ts`), read every `FLEET_POLL_MS`.
 * - **Placement<L, C>** is `rules.ts`: the six bars, then the slices we asked for (`inUse`: the first
 *   `demand` usable claws, in `HOST_ORDER`), spread by free room with the faster core breaking
 *   ties; any other claw once those are full; hokon only when no claw can take the match
 *   (fleet-manager's backstop rule). With nowhere to go `room()` answers `full` and the start
 *   waits in `start-queue.ts`, and the Capacity alert fires.
 * - **The hosting contract** (`docs/HOSTING_CONTRACT.md`, `audit.ts`): every poll checks
 *   fleet-manager's reports against `hosting.json`. A violation that holds `CONTRACT_HOLD_MS` opens
 *   `contract:<key>` with one ⚠️, resolved once it is kept again; a short notice is posted once.
 * - **Slices.** Every poll that read fleet status asks fleet-manager for `demandStep`'s count of
 *   slices, with the order to end them in (`fleet.ts` `demand`); its converger declares and ends
 *   them while our registered `hosting.json` says `placement.auto`, and only plans otherwise.
 * - **Failover** (forge-hosting-plan §5; the ruling: always, with no second chance). A JVM lost
 *   on a claw, its agent's heartbeat lost for the fencing window, or a match-level `fatal` fails the
 *   CLAW: it is quarantined, every match it held is restored elsewhere (`Restorer`, called BEFORE
 *   the old match is told it ended), and whatever still runs there is killed. A match that never
 *   started is simply placed again, and one whose game is over is ended, never played again. Lines
 *   from a moved match's old host are dropped. One alert lists every match. A quarantined claw
 *   rejoins once fleet-manager has reported it healthy since AND a canary match passes on it. A JVM
 *   its agent fenced (this server was silent past the window) fails no claw: its matches move, and
 *   no JVM taken back from the earlier server takes a new match. A quarantined claw's alert stays
 *   open until it recovers; a host still in service (a fenced claw, hokon) says each incident once.
 *   A claw that lost its heartbeat with no match on it is quarantined the same way but paged only
 *   if it is still out `HB_PAGE_AFTER_MS` later; one back sooner is a log line, not a message.
 * - **Planned moves.** A hosting end or reboot notice stops placement on the claw at once
 *   (`NOTICE_HORIZON_MS`); from `MOVE_AHEAD_MS` before the event each remaining match moves at its
 *   next turn start (the snapshot line). A reboot under way keeps it stopped until fleet-manager
 *   lifts the drain; the link it drops is quarantined and canaried, not paged. A JVM whose heap wants
 *   recycling takes no new match and retires once empty.
 * - **AI degraded.** Each `cutoff` a host's bridges report (`host.ts`, "AI cutoffs") fails its `ai`
 *   bar for `AI_CUTOFF_WINDOW_MS` and opens `ai:<host>` with one alert; the health tick resolves it
 *   once the window is clean. Nothing moves: the host only stops taking new matches.
 * - **The draft bot service** (`draftbot.ts`) runs on the first two usable claws, chosen again at
 *   every health tick; its memory counts in their slices, so they take fewer JVMs where it matters.
 * - **Restarts.** On the way down every agent is told to hold its JVMs for `restartGraceMs` past
 *   the fencing window; the next coordinator connects, re-attaches and replays them. An unclean
 *   death sends no hold, and the agents fence at the window.
 */

import { readdirSync, rmSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { jvmHostFactory, type AiCutoff, type JvmHostFactory, MAX_CONCURRENT_MATCHES, ORPHAN_MAX_MS } from '../host.js';
import { isLifecycle, type HostEvents, type MatchHost, type MatchHostFactory, type MatchRecord, type MatchSpec, type ReapResult, PLAYED_OUT } from '../match-host.js';
import { DeferredHost } from '../deferred-host.js';
import { MATCHES_PER_JVM, JVM_HEAP_MB, type JvmHostConfig } from '../local-jvm.js';
import type { JvmLauncher } from '../jvm-transport.js';
import { allSilent, type AgentClient } from '../remote/client.js';
import { FENCE_MS, HEARTBEAT_MS, sliceNeedMb } from '@hadoku/host-wire';
import type { Alerts } from './alerts.js';
import { SECTION, contractViolations, type Violation } from './audit.js';
import { CONTRACT, type HostingContract } from './contract.js';
import { STATUS_MAX_AGE_S, type FleetDemand, type FleetNode, type FleetSource, type FleetStatus } from './fleet.js';
import {
	AI_CUTOFF_WINDOW_MS,
	BACKSTOP_IDLE,
	DEMAND_IDLE,
	MOVE_AHEAD_MS,
	aiBar,
	hostRank,
	inUse,
	backstopStep,
	bars,
	demandStep,
	eligible,
	jvmsThatFit,
	nextEvent,
	rankClaws,
	readForce,
	rebootOf,
	type Bar,
	type BackstopState,
	type DemandState,
} from './rules.js';

export const FLEET_POLL_MS = 60_000;
/** Agent health (heartbeat freshness, heap recycling) is read this often. */
export const HEALTH_TICK_MS = HEARTBEAT_MS;
/** A heartbeat older than this fails the agent bar (the fencing window fails the claw). */
export const HEARTBEAT_FRESH_MS = 3 * HEARTBEAT_MS;
/** How long agents hold their JVMs, past the fencing window, for the next coordinator. */
export const RESTART_GRACE_MS = 90_000;
/** How early a slice's removal may come before the end time fleet-manager showed us. */
export const RELEASE_SLACK_MS = 60_000;
/**
 * A contract violation pages only once it has held this long: one converger pass (5 min), so a
 * declare or an end in flight is never one.
 */
export const CONTRACT_HOLD_MS = 5 * 60_000;
/** How late our reads can see a notice: a poll, plus the status copy's age. */
export const NOTICE_SLACK_MS = FLEET_POLL_MS + STATUS_MAX_AGE_S * 1000;
/** A canary that failed is tried again after this. */
export const CANARY_RETRY_MS = 5 * 60_000;
/**
 * A claw that lost its heartbeat with no match on it pages only if it is still quarantined this
 * long after. A CI job on the claw starving its agent for ~10 s (claw-9, 2026-12-03 00:49Z and
 * 01:33Z) costs no player anything and is back within minutes; one that stays out is worth a look.
 */
export const HB_PAGE_AFTER_MS = 10 * 60_000;
export const CANARY_TIMEOUT_MS = 120_000;
/** hokon's JVMs as the backstop: an emergency, not a host. */
export const BACKSTOP_JVMS = 1;

/** What a snapshot restore cannot bring back (`match.ts` `restoredSpec` has the full list). */
const SNAPSHOT_LOSES = 'back to the start of the turn: until-end-of-turn effects, the stack and pending triggers are gone';

/** The parts of an agent link placement reads. */
export type AgentLink = Pick<AgentClient, 'lost' | 'health' | 'onLost' | 'hold' | 'close' | 'silentMs' | 'send' | 'call'>;

export interface ClawConnection {
	client: AgentLink;
	launcher: JvmLauncher;
	/**
	 * Settles once the agent holds this server's runtime (`connectRemoteHost`), which the link does
	 * not wait for; a rejection is a pin it cannot be given. Absent: it already does.
	 */
	runtime?: Promise<unknown>;
	/** Settles with the draft bot artifact's sha once the agent holds it. Absent: it holds none. */
	draftbot?: Promise<string>;
}

export type RestoreOutcome = { from: 'snapshot'; turn: number } | { from: 'spec' };

/**
 * Starts a match again elsewhere, keeping its id and seats: `MatchRegistry.restore` (from its
 * latest turn-start snapshot, or from its spec before the first one). Null when it cannot. It
 * places through this factory, which no longer offers the failed host.
 */
export interface Restorer {
	restore(matchId: string): RestoreOutcome | null;
	/** Its game is over: a failover ends it rather than playing it again. */
	over(matchId: string): boolean;
}

/** The cause an agent gives when it fenced: this server was silent, which says nothing about the claw. */
const FENCED = 'fenced:';

/** Proves a claw can host again: null when it passed, else why not. */
export type Canary<L extends { t: string }, C extends { t: string }> = (node: string, pool: JvmHostFactory<L, C>) => Promise<string | null>;

export interface PlacementOptions<L extends { t: string }, C extends { t: string }> {
	config: JvmHostConfig;
	fleet: FleetSource;
	/**
	 * Connect to the agent on `node`, at the port fleet-manager declared for its slice (null when none
	 * is declared: the agent's own default), and give it this server's runtime (`connectRemoteHost`).
	 */
	connect(node: string, port: number | null): Promise<ClawConnection>;
	alerts: Alerts;
	/** hokon's launcher. Default: this machine's (`localJvmLauncher`, with its boot sweep). */
	backstopLauncher?: JvmLauncher;
	backstopJvms?: number;
	canary?: Canary<L, C>;
	/** The hosting contract. Default `hosting.json`'s (`contract.ts`). */
	contract?: HostingContract;
	/** The operator's backstop force file (`rules.ts` `readForce`). */
	forceFile?: string;
	restartGraceMs?: number;
	pollMs?: number;
	/** False in tests: they call `poll` and `tick` themselves. */
	timers?: boolean;
	now?: () => number;
	log?: (entry: Record<string, unknown>) => void;
	/** The draft bot service placement runs on the claws, built by the game that has one (`draftbot.ts`'s `ClawDraftbots`). */
	draftbots(deps: { alerts: Alerts; now: () => number; log: (entry: Record<string, unknown>) => void }): DraftbotPlacement;
}

interface Host<L extends { t: string }, C extends { t: string }> {
	readonly name: string;
	readonly kind: 'claw' | 'backstop';
	pool: JvmHostFactory<L, C> | null;
	link: ClawConnection | null;
	connecting: boolean;
	agentError: string | null;
	fleet: FleetNode | null;
	maxJvms: number;
	quarantine: {
		cause: string;
		at: number;
		canary: string | null;
		nextCanary: number;
		canaryRunning: boolean;
		/** A heartbeat loss's alert, held until the quarantine has lasted `HB_PAGE_AFTER_MS`; null once posted or for any other cause. */
		page: string | null;
	} | null;
	/** Set while its matches are being moved off, so the kills that follow are not a second failure. */
	failing: boolean;
	/** Planned moves armed for its next event. */
	moving: string | null;
	/** When Forge cut an AI decision short on it, oldest first, within `AI_CUTOFF_WINDOW_MS`. */
	cutoffs: number[];
	/** Since when it has not been usable (`DemandClaw`); null while it is. */
	unusableSince: number | null;
	/**
	 * When the slice the converger is ending at our asking ends, held here once seen. The removal
	 * that follows the end erases both the `until` and the `ending` entry from the next reads, and
	 * the agent's link can drop after those reads: this is what still knows it was a release.
	 */
	releaseAt: number | null;
	/** The draft bot artifact its agent holds, or why not. */
	draftbot: { sha: string | null; error: string | null };
	/** Its slice's memory, as fleet-manager first declared it. */
	memoryMb: number;
}

/** One match on one host, as this layer knows it. */
interface Placed<L extends { t: string }, C extends { t: string }> {
	readonly id: string;
	readonly spec: MatchSpec;
	readonly events: HostEvents<L, C>;
	readonly host: Host<L, C>;
	/** What `Match` holds: the host it talks to, which a start placed again (it failed before it was `ready`) swaps underneath it. */
	face: DeferredHost<C> | null;
	/** Forge said `ready`: the match has been shown to its seats, so it can only be restored. */
	ready: boolean;
	/** Moved elsewhere: everything its old host still says is dropped. */
	moved: boolean;
	moveAtTurnStart: boolean;
}

interface Moved {
	matchId: string;
	to: string | null;
	how: string;
	ms: number;
	/** Its game was over: ended, neither moved nor lost. */
	ended?: boolean;
}

export interface HostView {
	name: string;
	kind: 'claw' | 'backstop';
	eligible: boolean;
	bars: Bar[];
	free: number;
	maxJvms: number;
	jvms: { hostId: string; warm: boolean; draining: boolean; matches: string[] }[];
	matches: string[];
	quarantine: { cause: string; since: string; canary: string | null } | null;
	nextEvent: { at: string; what: string } | null;
	health: AgentLink['health'];
}

export interface HostsView {
	mode: 'claws';
	fleet: { readAt: string | null; fresh: boolean };
	/** What we last asked fleet-manager for, and its converger's answer. */
	slices: { asked: number | null; releaseOrder: string[]; converger: FleetDemand | null };
	backstop: BackstopState & { forcedUntil: string | null };
	/** Where fleet-manager is not keeping our hosting contract now, and since when. */
	contract: (Violation & { since: string; paged: boolean })[];
	hosts: HostView[];
	/** The claws chosen to run the draft bot, and those passed over while it fails there. */
	draftbot: { chosen: string[]; failing: string[] };
	alerts: { key: string; at: string; text: string }[];
}

/** The one call `room/draftbot.ts`'s `Draftbot` declares; `ClawDraftbots` satisfies it structurally. */
export interface DraftbotAdvisor {
	batchDraft(inputs: { pack: string[]; pool: string[] }[], signal: AbortSignal): Promise<{ oracle: string; rating: number }[][]>;
}

/** One connected claw, as placement sees it at a tick. */
export interface DraftbotClaw {
	name: string;
	client: Pick<AgentClient, 'lost' | 'health' | 'send' | 'call'>;
	/** It may run it: not quarantined, not failing. */
	usable: boolean;
	/** The draft bot artifact it holds; null until pushed. */
	sha: string | null;
	/** Why it holds none, when the push failed. */
	error: string | null;
}

/** The draft bot service as placement drives it: which claws run it, and the claws to choose from at each tick. */
export interface DraftbotPlacement extends DraftbotAdvisor {
	/** Whether `claw` is chosen to run it: its slice reserves the room. */
	runsOn(claw: string): boolean;
	view(): { chosen: string[]; failing: string[] };
	/** Every health tick, with every connected claw in placement order. */
	step(claws: DraftbotClaw[]): void;
}

export type Placement<L extends { t: string }, C extends { t: string }> = MatchHostFactory<L, C> &
	Omit<JvmHostFactory<L, C>, 'room'> & {
	room(): 'warm' | 'booting' | 'none' | 'full';
	/** The registry's restore, once it exists (it is built after the factory). */
	restoreWith(restorer: Restorer): void;
	/** Read fleet status, connect, recover, arm planned moves, step the backstop. */
	poll(): Promise<void>;
	/** Read agent health: heartbeat freshness and heap recycling. */
	tick(): void;
	hosts(): HostsView;
	/** The first poll and its connects: what `orphans` waits for. */
	ready: Promise<void>;
	/** The draft bot service on the claws: what the draft rooms ask for bot picks. */
	draftbot: DraftbotAdvisor;
};

/** A start-to-first-frame canary: a human seat and an AI seat with random precons, stopped at once. */
export function frameCanary<L extends { t: string }, C extends { t: string }>(timeoutMs = CANARY_TIMEOUT_MS): Canary<L, C> {
	const spec: MatchSpec = { seats: [{ name: 'canary', ai: false }, { name: 'canary-ai', ai: true }], seed: 1 };
	return (_node, pool) =>
		new Promise((resolve) => {
			let done = false;
			let host: MatchHost<C> | null = null;
			const finish = (why: string | null): void => {
				if (done) return;
				done = true;
				clearTimeout(timer);
				host?.stop();
				resolve(why);
			};
			const timer = setTimeout(() => finish(`no frame within ${timeoutMs / 1000} s`), timeoutMs);
			timer.unref();
			try {
				host = pool(`m-canary${randomBytes(4).toString('hex')}`, spec, {
					line: (l) => {
						if (l.t === 'frame') finish(null);
						else if (isLifecycle(l) && l.t === 'fatal') finish(`fatal: ${l.message}`);
					},
					exit: (reason) => finish(`ended before its first frame: ${reason}`),
					log: () => {},
				});
			} catch (err) {
				finish(`could not start: ${(err as Error).message}`);
			}
		});
}

/**
 * A failed claw's records (`setAside`) are only kept out of its next pool's way; once older than a
 * JVM may be orphaned, nothing could take any of them back. Removed at boot: they sit in tmpfs.
 */
function sweepSetAside(clawsDir: string, at: number, log: (e: Record<string, unknown>) => void): void {
	let names: string[];
	try {
		names = readdirSync(clawsDir);
	} catch {
		return;
	}
	const removed: string[] = [];
	for (const name of names) {
		const asideAt = Number(/\.failed-(\d+)$/.exec(name)?.[1]);
		if (!(at - asideAt > ORPHAN_MAX_MS)) continue;
		try {
			rmSync(join(clawsDir, name), { recursive: true, force: true });
			removed.push(name);
		} catch (err) {
			log({ evt: 'claw-records-remove-failed', dir: name, error: (err as Error).message });
		}
	}
	if (removed.length > 0) log({ evt: 'claw-records-swept', removed });
}

export function placement<L extends { t: string }, C extends { t: string }>(opts: PlacementOptions<L, C>): Placement<L, C> {
	const now = opts.now ?? Date.now;
	const log = opts.log ?? (() => {});
	const config = opts.config;
	const perJvm = config.perJvm ?? MATCHES_PER_JVM;
	const xmxMb = config.xmxMb ?? JVM_HEAP_MB;
	const graceMs = opts.restartGraceMs ?? RESTART_GRACE_MS;
	const canary = opts.canary ?? frameCanary<L, C>();
	const alerts = opts.alerts;
	const contract = opts.contract ?? CONTRACT;
	const clawsDir = `${config.workDir}-claws`;
	sweepSetAside(clawsDir, now(), log);

	const hosts = new Map<string, Host<L, C>>();
	const placed = new Map<string, Placed<L, C>>();
	const orphanHost = new Map<string, Host<L, C>>();
	const roomWatchers: (() => void)[] = [];
	/** Matches that failed once with a match-level `fatal` and still play, moved: a second one is the match's fault. */
	const fatalBefore = new Set<string>();
	let restorer: Restorer | null = null;
	let backstop: BackstopState = BACKSTOP_IDLE;
	let fleetReadAt: number | null = null;
	let fleetFresh = false;
	let closing = false;
	let polling: Promise<void> | null = null;
	let demand: DemandState = DEMAND_IDLE;
	let releaseOrder: string[] = [];
	let converger: FleetDemand | null = null;
	/** A start found no host since the last poll while hokon was promoted: the emergency claw's cue. */
	let hokonShort = false;
	/** The contract violations seen, by key: since when, and whether they have paged. */
	const violations = new Map<string, { v: Violation; since: number; paged: boolean }>();
	/**
	 * When each notice that takes a slice of ours away was first read; null for one already there at
	 * the first read, whose lead cannot be known.
	 */
	const noticesSeen = new Map<string, number | null>();
	let firstRead = true;
	/** Set while a restore runs: the factory never places onto the host being failed. */
	let exceptHost: Host<L, C> | null = null;
	/** What a host still in service lost this tick, said as one incident (`matchFailed`). */
	const failedTogether = new Map<Host<L, C>, Moved[]>();
	/** A failed claw's records on their way aside (`setAside`), by claw. */
	const settingAside = new Map<string, Promise<void>>();
	const timers: NodeJS.Timeout[] = [];
	const draftbots = opts.draftbots({ alerts, now, log });

	const notifyRoom = (): void => {
		for (const l of roomWatchers) l();
	};

	function newHost(name: string, kind: Host<L, C>['kind'], maxJvms: number): Host<L, C> {
		const host: Host<L, C> = {
			name,
			kind,
			pool: null,
			link: null,
			connecting: false,
			agentError: null,
			fleet: null,
			maxJvms,
			quarantine: null,
			failing: false,
			moving: null,
			cutoffs: [],
			unusableSince: null,
			releaseAt: null,
			draftbot: { sha: null, error: null },
			memoryMb: 0,
		};
		hosts.set(name, host);
		return host;
	}

	function makePool(host: Host<L, C>, launcher: JvmLauncher | undefined, workDir: string, warm: boolean): JvmHostFactory<L, C> {
		const pool = jvmHostFactory<L, C>(
			{ ...config, workDir },
			{ ...(launcher === undefined ? {} : { launcher }), warm, maxJvms: () => host.maxJvms, onCutoff: (c) => aiCutoff(host, c), log: (e) => log({ ...e, host: host.name }) },
		);
		pool.watchRoom?.(notifyRoom);
		return pool;
	}

	const hokon = newHost('hokon', 'backstop', opts.backstopJvms ?? BACKSTOP_JVMS);
	hokon.pool = makePool(hokon, opts.backstopLauncher, config.workDir, false);

	const claws = (): Host<L, C>[] => [...hosts.values()].filter((h) => h.kind === 'claw');

	/** Matches a host can still take: room in its JVMs, and room for JVMs it does not run yet. */
	function free(host: Host<L, C>): number {
		if (host.pool === null) return 0;
		const jvms = host.pool.jvms();
		// A restore waiting in a JVM for its old copy to stop holds a place there too (`host.ts`, `held`).
		const inJvms = jvms.filter((j) => !j.draining).reduce((n, j) => n + Math.max(0, perJvm - j.matches.length - j.waiting.length), 0);
		return inJvms + Math.max(0, host.maxJvms - jvms.length) * perJvm;
	}

	/** AI cutoffs on `host` within `AI_CUTOFF_WINDOW_MS`, forgetting older ones. */
	function recentCutoffs(host: Host<L, C>): number {
		const since = now() - AI_CUTOFF_WINDOW_MS;
		while (host.cutoffs.length > 0 && host.cutoffs[0]! <= since) host.cutoffs.shift();
		return host.cutoffs.length;
	}

	function barsOf(host: Host<L, C>): Bar[] {
		if (host.kind === 'backstop') {
			const room = free(host);
			return [
				{ bar: 'backstop', ok: backstop.promoted, why: backstop.promoted ? '' : `the backstop is not promoted (${backstop.why})` },
				{ bar: 'room', ok: room > 0, why: room > 0 ? '' : 'full' },
				aiBar(recentCutoffs(host)),
			];
		}
		const silentMs = host.link?.client.lost === null ? host.link.client.silentMs() : null;
		return bars(
			{
				node: host.name,
				fleet: host.fleet,
				agent: { connected: host.link !== null && host.link.client.lost === null, silentMs, error: host.agentError },
				quarantine: host.quarantine === null ? null : `failed: ${host.quarantine.cause}${host.quarantine.canary === null ? '' : `; canary: ${host.quarantine.canary}`}`,
				room: { free: free(host), why: host.pool === null ? 'no JVM pool' : host.maxJvms === 0 ? 'the slice holds no JVM of this size' : null },
				aiCutoffs: recentCutoffs(host),
			},
			now(),
			HEARTBEAT_FRESH_MS,
		);
	}

	/** The claws placement fills first: the first `demand` usable claws ahead of hokon (`inUse`). */
	function inUseNow(): Set<string> {
		const usableClaws = claws()
			.filter((h) => h.fleet?.hosting != null && usable(h))
			.map((h) => h.name);
		return new Set(inUse(usableClaws, demand.slices ?? contract.min));
	}

	/**
	 * The best host for a new match now, never `except`: the slices we asked for, spread; then any
	 * other claw, in `HOST_ORDER`; then hokon, which no claw being able to take it promotes.
	 */
	function pick(except: Host<L, C> | null = null): Host<L, C> | null {
		const open = claws().filter((h) => h !== except && eligible(barsOf(h)));
		const first = inUseNow();
		const spread = rankClaws(open.filter((h) => first.has(h.name)).map((h) => ({ node: h.name, free: free(h), host: h })))[0];
		if (spread !== undefined) return spread.host;
		const spare = [...open].sort((a, b) => hostRank(a.name) - hostRank(b.name) || free(b) - free(a))[0];
		if (spare !== undefined) return spare;
		// No claw can take it: fleet-manager's rule promotes hokon now, for this start.
		if (!backstop.promoted) stepBackstop();
		return hokon !== except && eligible(barsOf(hokon)) ? hokon : null;
	}


	function whyNone(): string {
		const parts = claws().map((h) => `${h.name}: ${barsOf(h).filter((b) => !b.ok).map((b) => `${b.bar} (${b.why})`).join(', ') || 'eligible'}`);
		const ai = aiBar(recentCutoffs(hokon));
		parts.push(`hokon: ${backstop.promoted ? (free(hokon) > 0 ? 'promoted' : 'promoted but full') : `not promoted (${backstop.why})`}${ai.ok ? '' : `, ai (${ai.why})`}`);
		return parts.join('; ');
	}

	/**
	 * Forge cut an AI decision short on `host` (forge-hosting-plan §4.2, "Live quality is watched"):
	 * it fails the `ai` bar at once, and opens `ai:<host>` with one alert. `tick` resolves it once
	 * `AI_CUTOFF_WINDOW_MS` passes without another. Live matches stay where they are.
	 */
	function aiCutoff(host: Host<L, C>, cutoff: AiCutoff): void {
		host.cutoffs.push(now());
		const recent = recentCutoffs(host);
		log({ evt: 'host-ai-cutoff', host: host.name, jvm: cutoff.hostId, matchId: cutoff.matchId, where: cutoff.where, recent });
		const bar = aiBar(recent);
		if (closing || bar.ok) return;
		const key = `ai:${host.name}`;
		if (!alerts.isOpen(key)) {
			const what = `${cutoff.matchId ?? `JVM ${cutoff.hostId}`}${cutoff.where === null ? '' : `, in ${cutoff.where}`}`;
			alerts.fire(
				key,
				`⚠️ AI degraded: ${host.name} — Forge cut an AI decision short (${what}), so its AI is playing its best guess, not its best move. It takes no new match until ${AI_CUTOFF_WINDOW_MS / 60_000} min pass without one.`,
			);
		}
		if (host.kind === 'claw') stepBackstop();
		notifyRoom();
	}

	/** Close `ai:<host>` for every host whose window is clean again. */
	function aiClean(): void {
		for (const host of hosts.values()) {
			const key = `ai:${host.name}`;
			if (alerts.isOpen(key) && recentCutoffs(host) === 0) {
				alerts.resolve(key, `AI clean: ${host.name} — no AI decision cut short for ${AI_CUTOFF_WINDOW_MS / 60_000} min`);
				log({ evt: 'host-ai-clean', host: host.name });
			}
		}
	}

	function capacityShort(): void {
		if (backstop.promoted) hokonShort = true;
		if (alerts.isOpen('capacity') || closing) return;
		const next = backstop.promoted ? 'the next poll asks for one more' : 'hokon steps in before another slice is asked for';
		const fleet =
			converger === null
				? ''
				: ` fleet-manager has ${converger.declared.length} declared for us; ${converger.auto ? next : "its converger only plans (no placement.auto), so declaring another is the operator's call"}.`;
		alerts.fire('capacity', `⚠️ Capacity: a Forge match is waiting for a host. ${whyNone()}.${fleet}`);
	}

	function matchesOn(host: Host<L, C>): number {
		let n = 0;
		for (const p of placed.values()) if (p.host === host) n += 1;
		return n;
	}

	/** Usable, as `DemandClaw` means it: every bar but room and AI quality holds. */
	function usable(host: Host<L, C>): boolean {
		return barsOf(host).every((b) => b.ok || b.bar === 'room' || b.bar === 'ai');
	}

	/** Ask fleet-manager for this poll's count of slices: its converger's answer, or null. */
	async function askSlices(): Promise<FleetDemand | null> {
		// A slice the converger is already ending is on its way out at our own asking: it is neither
		// serving nor broken, so it never counts as usable nor gets a replacement. Counting its end
		// notice as "unusable" asked for a replacement 10 min after asking to release it (2026-10-28
		// 23:33 → 23:47), and the converger ended claw-9 and declared claw-5 instead.
		const ending = new Set(converger?.ending ?? []);
		const declared = claws().filter((h) => h.fleet?.hosting != null && !ending.has(h.name));
		for (const h of declared) {
			if (usable(h)) h.unusableSince = null;
			else h.unusableSince ??= now();
		}
		const capacities = declared.map((h) => h.maxJvms * perJvm).filter((n) => n > 0);
		const step = demandStep(demand, {
			claws: declared.map((h) => ({ node: h.name, usable: h.unusableSince === null, unusableSince: h.unusableSince, live: matchesOn(h) })),
			perSlice: capacities.length === 0 ? perJvm : Math.max(...capacities),
			ceiling: MAX_CONCURRENT_MATCHES,
			limits: { min: contract.min, max: contract.max },
			backstop: backstop.promoted,
			short: hokonShort,
			now: now(),
		});
		hokonShort = false;
		if (step.slices !== demand.slices || step.releaseOrder.join() !== releaseOrder.join()) {
			log({ evt: 'slice-demand', slices: step.slices, was: demand.slices, releaseOrder: step.releaseOrder, live: placed.size });
		}
		demand = step.state;
		releaseOrder = step.releaseOrder;
		const answer = await opts.fleet.demand(step.slices, step.releaseOrder).catch(() => null);
		if (answer === null) return null;
		if (answer.actions.length > 0) log({ evt: 'slice-converger', auto: answer.auto, live: answer.live, actions: answer.actions, blocked: answer.blocked });
		converger = answer;
		noteReleases();
		return answer;
	}

	/**
	 * Check fleet-manager's reports against the contract (`audit.ts`). A violation pages once it has
	 * held `CONTRACT_HOLD_MS`, and resolves when it is kept again.
	 */
	function auditContract(status: FleetStatus, answer: FleetDemand): void {
		const seen = new Set<string>();
		for (const v of contractViolations(contract, status, answer, now())) {
			seen.add(v.key);
			const held = violations.get(v.key) ?? { v, since: now(), paged: false };
			held.v = v;
			violations.set(v.key, held);
			if (held.paged || now() - held.since < CONTRACT_HOLD_MS) continue;
			held.paged = true;
			log({ evt: 'contract-violation', key: v.key, clause: v.clause, node: v.node, what: v.what, since: new Date(held.since).toISOString() });
			alerts.fire(`contract:${v.key}`, `⚠️ Hosting contract: ${v.what}. docs/HOSTING_CONTRACT.md §${SECTION[v.clause]}.`);
		}
		for (const [key, held] of violations) {
			if (seen.has(key)) continue;
			violations.delete(key);
			if (!held.paged) continue;
			log({ evt: 'contract-kept', key });
			alerts.resolve(`contract:${key}`, `Hosting contract kept again: ${held.v.what}`);
		}
	}

	/**
	 * §5: a slice end, or a reboot of a node holding one of ours, announced less than our notice
	 * ahead. Judged from when a notice first reached our reads, less what our reads can lag
	 * (`NOTICE_SLACK_MS`); a notice already there at the first read is never judged.
	 */
	function auditNotices(status: FleetStatus): void {
		const minMs = contract.noticeMin * 60_000;
		for (const n of status.nodes) {
			if (n.hosting === null) continue;
			for (const x of n.notices) {
				const takesSlice = (x.kind === 'reboot' && x.event === 'starts') || (x.kind === 'hosting' && x.event === 'ends' && x.shrinkTo === undefined);
				const at = Date.parse(x.at);
				if (!takesSlice || !Number.isFinite(at)) continue;
				const key = `${n.node}|${x.kind}|${x.event}|${x.at}`;
				if (noticesSeen.has(key)) continue;
				const first = firstRead ? null : now();
				noticesSeen.set(key, first);
				if (first === null || at - first >= minMs - NOTICE_SLACK_MS) continue;
				const lead = Math.max(0, Math.round((at - first) / 60_000));
				const what = `${n.node}'s ${x.event} (${x.kind}) at ${x.at} was announced ${lead} min ahead, under our ${contract.noticeMin} min`;
				log({ evt: 'contract-violation', key: `notice:${key}`, clause: 'notice', node: n.node, what });
				alerts.note(`contract:notice:${key}`, `⚠️ Hosting contract: ${what}. docs/HOSTING_CONTRACT.md §${SECTION.notice}.`);
			}
		}
		firstRead = false;
		for (const [key] of noticesSeen) {
			const at = Date.parse(key.slice(key.lastIndexOf('|') + 1));
			if (at < now() - 3600_000) noticesSeen.delete(key);
		}
	}

	/**
	 * Hold each ending slice's end. Drop it only on positive evidence the end was taken back
	 * (`--keep`): declared, not ending, the slice still there and no end announced. A slice that is
	 * simply gone from the reads is the removal, and keeps it.
	 */
	function noteReleases(): void {
		if (converger === null) return;
		for (const host of claws()) {
			const end = nextEvent(host.fleet);
			if (converger.ending.includes(host.name) && end !== null) host.releaseAt = end.at;
			else if (!converger.ending.includes(host.name) && converger.declared.includes(host.name) && host.fleet?.hosting != null && end === null) host.releaseAt = null;
		}
	}

	/* ── Matches ── */

	function wrap(p: Placed<L, C>): HostEvents<L, C> {
		return {
			line: (l: L) => {
				if (p.moved) return;
				if (l.t === 'ready') p.ready = true;
				if (isLifecycle(l) && l.t === 'fatal' && p.ready && !closing) {
					// The match never sees this line, so where it threw is logged here or nowhere: the JVM's
					// stderr goes with its run directory once the exit is in.
					log({ evt: 'match-fatal', matchId: p.id, host: p.host.name, message: l.message, ...(l.frames === undefined ? {} : { frames: l.frames }) });
					matchFailed(p, `a match failed on it: ${l.message}`);
					return;
				}
				p.events.line(l);
				if (l.t === 'snapshot' && p.moveAtTurnStart) plannedMove(p);
			},
			exit: (reason) => {
				if (p.moved) return;
				if (closing || reason === 'stopped' || reason === PLAYED_OUT) {
					// No copy of it placed since (a restore keeps the id): the match is over.
					if (placed.get(p.id) === p) {
						placed.delete(p.id);
						fatalBefore.delete(p.id);
					}
					p.events.exit(reason);
					return;
				}
				matchFailed(p, reason);
			},
			log: (e) => p.events.log(e),
			...(p.events.replayed === undefined ? {} : { replayed: p.events.replayed.bind(p.events) }),
		};
	}

	/** Throws what the host's pool throws, naming the host: a refusal says where it was tried. */
	function placeOn(host: Host<L, C>, matchId: string, spec: MatchSpec, events: HostEvents<L, C>, face: DeferredHost<C> | null = null): MatchHost<C> {
		if (host.pool === null) throw new Error(`${host.name} has no JVM pool`);
		const p: Placed<L, C> = { id: matchId, spec, events, host, face, ready: false, moved: false, moveAtTurnStart: false };
		let target: MatchHost<C>;
		try {
			target = host.pool(matchId, spec, wrap(p));
		} catch (err) {
			throw new Error(`${host.name} could not take ${matchId}: ${(err as Error).message}`, { cause: err });
		}
		if (face === null) p.face = new DeferredHost<C>(target);
		else face.become(target);
		placed.set(matchId, p);
		events.log({ evt: 'match-host', matchId, host: host.name });
		if (alerts.isOpen('capacity')) alerts.resolve('capacity', 'Capacity: Forge matches are being placed again');
		return p.face!;
	}

	/**
	 * A match's host said it failed. On a claw that is the claw's failure, unless its agent fenced the
	 * JVM because this server was silent: then the claw stays in service and may take the match back,
	 * as hokon stays in service when a match fails on it. A JVM taken back from the earlier server sat
	 * through the same silence on its own agent's clock, so none takes a new match (2026-10-28: a
	 * restore placed into claw-8's taken-back JVM 28 ms before claw-8 fenced it too). The matches a
	 * host lost in one tick (a JVM's exit) are one incident.
	 */
	function matchFailed(p: Placed<L, C>, cause: string): void {
		const fatal = cause.startsWith('a match failed on it');
		if (fatal && fatalBefore.has(p.id)) {
			// It failed the same way on the host it was moved to: the match is the common factor.
			log({ evt: 'match-fatal-again', matchId: p.id, host: p.host.name, cause });
			const lost = move(p, cause, p.host, 'it failed again after a move, so the match, not the host, is the likely fault');
			// Already over: said once, with no incident to hold open for it.
			alerts.note(`lost:${p.id}`, `🚨 Match lost: ${p.id} on ${p.host.name}: ${cause}; ${lost.how}.`);
			return;
		}
		if (fatal) fatalBefore.add(p.id);
		const fenced = cause.startsWith(FENCED);
		if (!fenced && p.host.kind === 'claw') {
			failClaw(p.host, cause);
			return;
		}
		for (const h of fenced ? hosts.values() : []) {
			for (const j of h.pool?.jvms() ?? []) if (j.adopted) h.pool?.drain(j.hostId, `a JVM taken back from the earlier server was fenced: ${cause}`);
		}
		const host = p.host;
		const result = move(p, cause, host, null, fenced ? null : host);
		const together = failedTogether.get(host) ?? [];
		if (together.length === 0) {
			failedTogether.set(host, together);
			queueMicrotask(() => {
				failedTogether.delete(host);
				failedOver(host, cause, fenced ? 'fenced-over' : 'backstop-failed-over', together);
			});
		}
		together.push(result);
	}

	/**
	 * Restore `p` elsewhere, then fail the old match: in that order, so the seats never see the end
	 * of a match that is coming back.
	 */
	function move(p: Placed<L, C>, cause: string, from: Host<L, C>, refuse: string | null = null, except: Host<L, C> | null = from): Moved {
		p.moved = true;
		if (placed.get(p.id) === p) placed.delete(p.id);
		const t0 = now();
		let why = refuse;
		let how = '';
		if (why === null && p.ready && restorer?.over(p.id) === true) {
			// A finished game played again from its last turn start would be a game nobody is in.
			const ms = now() - t0;
			how = 'ended: its game was already over';
			p.events.log({ evt: 'match-ended', matchId: p.id, from: from.name, cause, how, ms });
			fatalBefore.delete(p.id);
			p.events.exit(`its game was over, and its host failed: ${cause}`);
			return { matchId: p.id, to: null, how, ms, ended: true };
		}
		if (why === null && !p.ready) {
			// Nothing of it has reached a seat yet: the same start, on another host.
			const to = pick(except);
			if (to === null) why = 'no host can take it';
			else {
				try {
					placeOn(to, p.id, p.spec, p.events, p.face);
					how = 'placed again (it had not started)';
				} catch (err) {
					why = `it could not be placed: ${(err as Error).message}`;
				}
			}
		} else if (why === null) {
			if (restorer === null) why = 'this server cannot restore a match';
			else if (pick(except) === null) why = 'no host can take it';
			else {
				exceptHost = except;
				try {
					const outcome = restorer.restore(p.id);
					if (outcome === null) why = 'it could not be restored';
					else how = outcome.from === 'snapshot' ? `restored at the start of turn ${outcome.turn}` : 'restarted from its spec: a new game, same seats';
				} catch (err) {
					why = `its restore failed: ${(err as Error).message}`;
				} finally {
					exceptHost = null;
				}
			}
		}
		const ms = now() - t0;
		if (why !== null) fatalBefore.delete(p.id);
		const to = why === null ? (placed.get(p.id)?.host.name ?? 'the start queue') : null;
		p.events.log({ evt: why === null ? 'match-moved' : 'match-lost', matchId: p.id, from: from.name, to, cause, ...(why === null ? { how } : { why }), ms });
		// Placed<L, C> again, the same `Match` goes on through its swapped face; restored, the old one ends.
		if (why !== null || p.ready) p.events.exit(why === null ? `moved to ${to}: ${cause}` : `the match was lost: ${cause}, and ${why}`);
		return { matchId: p.id, to, how: why ?? how, ms };
	}

	function failClaw(host: Host<L, C>, cause: string): void {
		if (host.failing) return;
		host.failing = true;
		const t0 = now();
		quarantine(host, cause);
		// Losing the last claw promotes hokon before anything is moved, so the moves can use it.
		stepBackstop();
		const victims = [...placed.values()].filter((p) => p.host === host && !p.moved);
		const results = victims.map((p) => move(p, cause, host));
		detach(host, cause);
		failedOver(host, cause, 'claw-failed-over', results, { ms: now() - t0 });
		host.failing = false;
		notifyRoom();
	}

	/**
	 * One incident's matches, logged and said in one alert. A quarantined claw's incident stays open
	 * until its canary passes (`recover`): a later loss there is the same incident. A host still in
	 * service (a fenced claw, hokon) has nothing to recover from, so its incident is over once said,
	 * and the next one is said too.
	 */
	function failedOver(host: Host<L, C>, cause: string, evt: string, results: Moved[], extra: Record<string, unknown> = {}): void {
		const moved = results.filter((r) => r.to !== null);
		const lost = results.filter((r) => r.to === null && r.ended !== true);
		log({ evt, host: host.name, cause, moved, lost, ended: results.filter((r) => r.ended === true), ...extra });
		const open = host.quarantine !== null;
		const say = (key: string, text: string): void => void (open ? alerts.fire(key, text) : alerts.note(key, text));
		const fenced = cause.startsWith(FENCED);
		const where = open
			? ` ${host.name} is quarantined until fleet-manager reports it healthy and a canary match passes on it.`
			: fenced
				? ' This server was silent, not the claw: it stays in service.'
				: '';
		if (moved.length > 0 || (open && lost.length === 0)) {
			const list = moved.map((r) => `${r.matchId} → ${r.to} (${r.how}, ${r.ms} ms)`).join('; ');
			const snap = moved.some((r) => r.how.startsWith('restored')) ? ` A restore is ${SNAPSHOT_LOSES}.` : '';
			say(`failover:${host.name}`, `${fenced ? '🔁 Fenced' : '🚨 Failover'}: ${host.name} — ${cause}. Moved ${moved.length}: ${list || 'none'}.${snap}${where}`);
		}
		if (lost.length > 0) say(`lost:${host.name}`, `🚨 Match lost: ${lost.length} on ${host.name} — ${cause}: ${lost.map((r) => `${r.matchId} (${r.how})`).join('; ')}.${where}`);
	}

	function quarantine(host: Host<L, C>, cause: string): void {
		if (host.kind !== 'claw') return;
		host.quarantine ??= { cause, at: now(), canary: null, nextCanary: 0, canaryRunning: false, page: null };
		log({ evt: 'claw-quarantined', host: host.name, cause });
	}

	/** Let go of everything on a failed claw: kill what still runs, keep its records out of the next pool's way. */
	function detach(host: Host<L, C>, cause: string): void {
		const pool = host.pool;
		host.pool = null;
		pool?.abandon(cause);
		setAside(host);
		if (host.link !== null && host.link.client.lost !== null) host.link = null;
	}

	/**
	 * Move a failed claw's records aside, off the event loop: a sync rename on hokon's contended
	 * btrfs held the loop up to 1.6 s in the middle of a claw's loss. Its next pool writes where they
	 * were, so it is not made until the move is done (`connectClaw`, `recover`).
	 */
	function setAside(host: Host<L, C>): void {
		const dir = join(clawsDir, host.name);
		const moved = (settingAside.get(host.name) ?? Promise.resolve())
			.then(() => rename(dir, `${dir}.failed-${now()}`))
			.catch((err: unknown) => {
				if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log({ evt: 'claw-records-kept', host: host.name, error: (err as Error).message });
			})
			.finally(() => {
				if (settingAside.get(host.name) === moved) settingAside.delete(host.name);
			});
		settingAside.set(host.name, moved);
	}

	function plannedMove(p: Placed<L, C>): void {
		if (p.moved || restorer === null) return;
		const from = p.host;
		if (pick(from) === null) {
			log({ evt: 'planned-move-waiting', matchId: p.id, host: from.name, why: 'no host can take it now' });
			return;
		}
		p.moved = true;
		if (placed.get(p.id) === p) placed.delete(p.id);
		exceptHost = from;
		let outcome: RestoreOutcome | null;
		try {
			outcome = restorer.restore(p.id);
		} catch (err) {
			log({ evt: 'planned-move-failed', matchId: p.id, host: from.name, error: (err as Error).message });
			outcome = null;
		} finally {
			exceptHost = null;
		}
		log({ evt: 'planned-move', matchId: p.id, from: from.name, to: placed.get(p.id)?.host.name ?? null, outcome, why: from.moving });
		if (outcome === null) {
			p.moved = false;
			placed.set(p.id, p);
		}
	}

	/* ── Hosts ── */

	/** JVMs its slice holds, by the agent's fit rule, beside the draft bot when it runs it. */
	function fitJvms(host: Host<L, C>): number {
		const draftbot = draftbots.runsOn(host.name);
		return jvmsThatFit(host.memoryMb, xmxMb, (xs) => sliceNeedMb(xs, draftbot));
	}

	function ensureClaw(node: FleetNode): Host<L, C> {
		const existing = hosts.get(node.node);
		if (existing !== undefined) return existing;
		const host = newHost(node.node, 'claw', 0);
		host.memoryMb = node.hosting?.declared?.memoryMb ?? 0;
		host.maxJvms = fitJvms(host);
		return host;
	}

	/** The draft bot's claws, chosen again; each claw's JVM count follows. */
	function stepDraftbots(): void {
		draftbots.step(
			claws()
				.filter((h) => h.link !== null && h.link.client.lost === null)
				.sort((a, b) => hostRank(a.name) - hostRank(b.name))
				.map((h) => ({ name: h.name, client: (h.link as ClawConnection).client, usable: h.quarantine === null && !h.failing, sha: h.draftbot.sha, error: h.draftbot.error })),
		);
		for (const h of claws()) h.maxJvms = fitJvms(h);
	}

	async function connectClaw(host: Host<L, C>): Promise<void> {
		host.connecting = true;
		try {
			await settingAside.get(host.name);
			const conn = await opts.connect(host.name, host.fleet?.hosting?.declared?.port || null);
			if (closing) {
				conn.client.close();
				return;
			}
			host.link = conn;
			host.agentError = null;
			host.draftbot = { sha: null, error: null };
			conn.draftbot?.then(
				(sha) => {
					if (host.link === conn) host.draftbot = { sha, error: null };
				},
				(err: unknown) => {
					if (host.link === conn) host.draftbot = { sha: null, error: (err as Error).message };
				},
			);
			conn.client.onLost((reason) => agentLost(host, conn, reason));
			host.pool = makePool(host, conn.launcher, join(clawsDir, host.name), true);
			log({ evt: 'claw-connected', host: host.name, maxJvms: host.maxJvms });
			// The JVMs it already runs are adopted now; a new one waits for the runtime, and a
			// claw that cannot be given it takes no match (`rules.ts`, the agent bar).
			void (conn.runtime ?? Promise.resolve()).then(
				() => {
					if (host.link === conn) alerts.resolve(`pin:${host.name}`, `Pin servable on ${host.name} again`);
				},
				(err: unknown) => {
					if (host.link !== conn) return;
					host.agentError = (err as Error).message;
					log({ evt: 'claw-runtime-failed', host: host.name, error: host.agentError });
					alerts.fire(`pin:${host.name}`, `⚠️ Pin not servable: ${host.agentError}`);
					notifyRoom();
				},
			);
		} catch (err) {
			host.agentError = (err as Error).message;
			log({ evt: 'claw-connect-failed', host: host.name, error: host.agentError });
			if ((err as Error).name === 'PinNotServable') alerts.fire(`pin:${host.name}`, `⚠️ Pin not servable: ${host.agentError}`);
		} finally {
			host.connecting = false;
		}
	}

	function agentLost(host: Host<L, C>, conn: ClawConnection, reason: string): void {
		if (host.link !== conn) return;
		host.link = null;
		if (closing) return;
		const reboot = rebootOf(host.fleet, now());
		const forReboot = reboot?.underway === true;
		// Every JVM's exit came first (`AgentClient.lose`): a claw with matches has failed over already.
		const live = [...placed.values()].some((p) => p.host === host && !p.moved);
		if (live) {
			failClaw(host, reason);
			return;
		}
		// A slice the converger was ending at our asking, past its end: the lost link is its removal.
		// Paging it as a fault (claw-9 23:51, claw-5 00:39 on 2026-10-28) cried wolf twice in a night,
		// and again at claw-5 07:45Z on 2026-11-01, when the removal had already reached our reads.
		if (host.releaseAt !== null && host.releaseAt <= now() + RELEASE_SLACK_MS) {
			const endedAt = new Date(host.releaseAt).toISOString();
			host.releaseAt = null;
			detach(host, reason);
			log({ evt: 'claw-released', host: host.name, endedAt, reason });
			notifyRoom();
			return;
		}
		const hadPool = host.pool !== null;
		const fresh = host.quarantine === null;
		quarantine(host, reason);
		detach(host, reason);
		// fleet-manager's announced reboot, under way: the lost link is the reboot. It still earns its
		// way back by a canary, but paging it as a fault (claw-8 21:49Z on 2026-11-03) cried wolf.
		if (forReboot) log({ evt: 'claw-rebooting', host: host.name, reason, windowEnds: reboot?.until == null ? null : new Date(reboot.until).toISOString() });
		else if (hadPool && fresh && host.quarantine !== null) {
			// No match was on it: only a claw still out after `HB_PAGE_AFTER_MS` is paged (`pageLongQuarantines`).
			host.quarantine.page = `⚠️ Claw heartbeat lost: ${host.name} — ${reason}. No match was on it, and it is still quarantined ${HB_PAGE_AFTER_MS / 60_000} min later, waiting on a healthy status and a canary.`;
			log({ evt: 'claw-heartbeat-lost', host: host.name, reason, pagesAfterMs: HB_PAGE_AFTER_MS });
		}
		stepBackstop();
		notifyRoom();
	}

	function pageLongQuarantines(): void {
		for (const host of claws()) {
			const q = host.quarantine;
			if (q === null || q.page === null || now() - q.at < HB_PAGE_AFTER_MS) continue;
			alerts.fire(`hb:${host.name}`, q.canary === null ? q.page : `${q.page} Last canary: ${q.canary}.`);
			q.page = null;
		}
	}

	async function recover(host: Host<L, C>): Promise<void> {
		const q = host.quarantine;
		if (q === null || q.canaryRunning || now() < q.nextCanary) return;
		const f = host.fleet;
		// Healthy since the failure, by a status read after it.
		if (fleetReadAt === null || fleetReadAt <= q.at || f === null || !f.reachable || f.hosting?.state !== 'guaranteed') return;
		if (host.link === null || host.link.client.lost !== null) return;
		q.canaryRunning = true;
		await settingAside.get(host.name);
		if (host.quarantine !== q || host.link === null || host.link.client.lost !== null) {
			q.canaryRunning = false;
			return;
		}
		host.pool ??= makePool(host, host.link.launcher, join(clawsDir, host.name), true);
		const why = await canary(host.name, host.pool).catch((err: unknown) => `threw: ${(err as Error).message}`);
		q.canaryRunning = false;
		if (host.quarantine !== q) return;
		if (why !== null) {
			q.canary = why;
			q.nextCanary = now() + CANARY_RETRY_MS;
			log({ evt: 'canary-failed', host: host.name, why });
			return;
		}
		host.quarantine = null;
		log({ evt: 'claw-recovered', host: host.name, after: q.cause });
		const words = `Recovered: ${host.name} passed its canary and takes matches again`;
		for (const key of [`failover:${host.name}`, `lost:${host.name}`, `hb:${host.name}`]) alerts.resolve(key, words);
		notifyRoom();
	}

	/**
	 * One backstop step, fleet-manager's rule (`rules.ts` `backstopStep`): at every poll, and at
	 * once whenever a claw stops taking matches or a start finds no host.
	 */
	function stepBackstop(fresh = true): void {
		const linked = claws().filter((h) => h.link !== null && h.link.client.lost === null);
		const step = backstopStep(backstop, {
			fresh: fresh && fleetReadAt !== null,
			eligible: claws().filter((h) => eligible(barsOf(h))).length,
			forced: opts.forceFile === undefined ? false : readForce(opts.forceFile, now()) !== null,
			shared: linked.length >= 2 && allSilent(linked.map((h) => h.link!.client.silentMs())),
		});
		backstop = step.state;
		if (step.change === 'promote') {
			const none = whyNone();
			log({ evt: 'backstop-promoted', why: backstop.why, whyNone: none });
			alerts.fire('backstop', `🔺 hokon promoted to the Forge backstop: ${backstop.why}. ${none}.`);
		} else if (step.change === 'demote') {
			log({ evt: 'backstop-demoted', why: backstop.why });
			alerts.resolve('backstop', `🔻 hokon stood down as the Forge backstop: ${backstop.why}. Its live matches finish there.`, '');
		}
	}

	async function pollOnce(): Promise<void> {
		const status = await opts.fleet.status().catch(() => null);
		fleetFresh = status !== null;
		if (status !== null) {
			fleetReadAt = status.at;
			for (const node of status.nodes) {
				if (node.hosting === null && !hosts.has(node.node)) continue;
				ensureClaw(node).fleet = node;
			}
			noteReleases();
		}
		await Promise.all(
			claws()
				.filter((h) => h.link === null && !h.connecting && h.fleet?.reachable === true && h.fleet.hosting?.state === 'guaranteed')
				.map((h) => connectClaw(h)),
		);
		for (const host of claws()) {
			const event = nextEvent(host.fleet);
			if (event === null || event.at - now() > MOVE_AHEAD_MS) continue;
			host.moving = `${event.what} at ${new Date(event.at).toISOString()}`;
			for (const p of placed.values()) {
				if (p.host !== host || p.moveAtTurnStart) continue;
				p.moveAtTurnStart = true;
				p.events.log({ evt: 'planned-move-armed', matchId: p.id, host: host.name, why: host.moving });
			}
		}
		stepBackstop(fleetFresh);
		if (status !== null) {
			auditNotices(status);
			const answer = await askSlices();
			if (answer !== null) auditContract(status, answer);
		}
		await Promise.all(claws().map((h) => recover(h)));
		pageLongQuarantines();
		notifyRoom();
	}

	const factory = ((matchId: string, spec: MatchSpec, events: HostEvents<L, C>): MatchHost<C> => {
		const host = pick(exceptHost);
		if (host === null) {
			capacityShort();
			throw new Error(`no Forge host can take a match now (${whyNone()})`);
		}
		return placeOn(host, matchId, spec, events);
	}) as Placement<L, C>;

	factory.restoreWith = (r) => {
		restorer = r;
	};

	factory.poll = () => {
		polling ??= pollOnce().finally(() => {
			polling = null;
		});
		return polling;
	};

	factory.tick = () => {
		for (const host of claws()) {
			const health = host.link?.client.health;
			if (host.pool === null || health == null) continue;
			for (const j of health.jvms) if (j.recycleWanted) host.pool.drain(j.hostId, 'its heap after GC is past the recycle share');
		}
		aiClean();
		stepDraftbots();
		notifyRoom();
	};

	factory.room = () => {
		const host = pick(exceptHost);
		if (host === null) {
			capacityShort();
			return 'full';
		}
		return host.pool?.room() ?? 'none';
	};
	factory.booting = () => [...hosts.values()].reduce((n, h) => n + (h.pool?.booting() ?? 0), 0);
	factory.watchRoom = (listener) => {
		roomWatchers.push(listener);
	};
	factory.jvms = () => [...hosts.values()].flatMap((h) => h.pool?.jvms() ?? []);
	factory.drain = (hostId, why) => {
		for (const h of hosts.values()) h.pool?.drain(hostId, why);
	};
	factory.abandon = (why) => {
		for (const h of hosts.values()) h.pool?.abandon(why);
	};

	factory.draftbot = draftbots;
	factory.ready = factory.poll();

	factory.orphans = async () => {
		await factory.ready;
		const all: MatchRecord[] = [];
		for (const host of hosts.values()) {
			for (const record of (await host.pool?.orphans()) ?? []) {
				orphanHost.set(record.matchId, host);
				all.push(record);
			}
		}
		return all.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
	};

	factory.attach = (record, events) => {
		const host = orphanHost.get(record.matchId);
		if (host === undefined || host.pool === null) throw new Error(`there is no orphan match ${record.matchId} to attach to`);
		orphanHost.delete(record.matchId);
		const p: Placed<L, C> = { id: record.matchId, spec: record.spec, events, host, face: null, ready: true, moved: false, moveAtTurnStart: false };
		p.face = new DeferredHost<C>(host.pool.attach(record, wrap(p)));
		placed.set(record.matchId, p);
		return p.face;
	};

	factory.handOverAll = () => [...hosts.values()].flatMap((h) => h.pool?.handOverAll() ?? []);

	factory.close = () => {
		closing = true;
		for (const t of timers.splice(0)) clearInterval(t);
		for (const h of hosts.values()) h.pool?.close();
	};

	/**
	 * Going down: every agent holds its JVMs for the next coordinator, the pools let go of what was
	 * handed over and kill the rest, and the links close (which flushes the hold).
	 */
	factory.reapOnExit = (): ReapResult => {
		factory.close();
		const result: ReapResult = { killed: [], kept: [], left: [] };
		for (const h of claws()) h.link?.client.hold(graceMs);
		for (const h of hosts.values()) {
			if (h.pool === null) continue;
			const r = h.pool.reapOnExit();
			result.killed.push(...r.killed);
			result.kept.push(...r.kept);
			result.left.push(...r.left);
		}
		for (const h of claws()) h.link?.client.close();
		log({ evt: 'placement-down', graceMs, holdUntilMs: FENCE_MS + graceMs, ...result });
		return result;
	};

	factory.hosts = (): HostsView => {
		const force = opts.forceFile === undefined ? null : readForce(opts.forceFile, now());
		return {
			mode: 'claws',
			fleet: { readAt: fleetReadAt === null ? null : new Date(fleetReadAt).toISOString(), fresh: fleetFresh },
			slices: { asked: demand.slices, releaseOrder, converger },
			backstop: { ...backstop, forcedUntil: force === null ? null : new Date(force.until).toISOString() },
			contract: [...violations.values()].map((v) => ({ ...v.v, since: new Date(v.since).toISOString(), paged: v.paged })),
			draftbot: draftbots.view(),
			hosts: [...hosts.values()].map((h) => {
				const b = barsOf(h);
				const event = nextEvent(h.fleet);
				return {
					name: h.name,
					kind: h.kind,
					eligible: eligible(b),
					bars: b,
					free: free(h),
					maxJvms: h.maxJvms,
					jvms: h.pool?.jvms() ?? [],
					matches: [...placed.values()].filter((p) => p.host === h).map((p) => p.id),
					quarantine: h.quarantine === null ? null : { cause: h.quarantine.cause, since: new Date(h.quarantine.at).toISOString(), canary: h.quarantine.canary },
					nextEvent: event === null ? null : { at: new Date(event.at).toISOString(), what: event.what },
					health: h.link?.client.health ?? null,
				};
			}),
			alerts: alerts.open().map((a) => ({ key: a.key, at: new Date(a.at).toISOString(), text: a.text })),
		};
	};

	if (opts.timers !== false) {
		const poll = setInterval(() => void factory.poll(), opts.pollMs ?? FLEET_POLL_MS);
		const tick = setInterval(() => factory.tick(), HEALTH_TICK_MS);
		poll.unref();
		tick.unref();
		timers.push(poll, tick);
	}

	return factory;
}

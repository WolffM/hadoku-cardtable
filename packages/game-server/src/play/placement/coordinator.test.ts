/**
 * The coordinator in front of one claw that runs one JVM: a Restart turn's restore, which keeps the
 * match's id, is placed while its old copy still runs on that claw. A scripted launcher stands in for
 * the claw's JVM, a fake link for its agent, a fake fleet for fleet-manager.
 */

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import type { HostEvents, MatchHost, MatchSpec } from '../match-host.js';
import type { JvmHostConfig } from '../local-jvm.js';
import type { JvmLauncher, JvmTransport } from '../jvm-transport.js';
import { Alerts } from './alerts.js';
import { CONTRACT } from './contract.js';
import { placement, type AgentLink, type DraftbotPlacement, type Placement } from './coordinator.js';
import type { FleetDemand, FleetNode, FleetSource, FleetStatus } from './fleet.js';

type Line = { t: string } & Record<string, unknown>;
type Command = { t: string } & Record<string, unknown>;

const scratch = mkdtempSync(join(tmpdir(), 'cardtable-coordinator-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ID = 'm-0000000000a1';
const SPEC: MatchSpec = { seats: [{ name: 'Seat 1', ai: false }, { name: 'Seat 2', ai: true }] };
const SLICE = { cgroup: null, delegated: false, memoryMaxMb: 4096, memoryCurrentMb: null, memoryEvents: {}, cpuStat: {}, cpus: 4 };

interface Jvm {
	hostId: string;
	sent: { t: string; match?: string; config?: { matchId: string } }[];
	say(line: object): void;
	/** It exits, saying why: what its pool hears from the transport. */
	die(reason: string): void;
}

interface Rec extends HostEvents<Line, Command> {
	lines: Line[];
	exits: string[];
	logs: Record<string, unknown>[];
}

function rec(): Rec {
	const r: Rec = { lines: [], exits: [], logs: [], line: (l) => r.lines.push(l), exit: (why) => r.exits.push(why), log: (e) => r.logs.push(e) };
	return r;
}

/** One claw, `claw-9`, whose slice holds one JVM; hokon's backstop launcher is never asked for one. With `claw: false` the fleet has none, and hokon takes every match. */
async function oneClaw(
	port = 7621,
	workDir = mkdtempSync(join(scratch, 'runs-')),
	{ claw = true } = {},
): Promise<{ p: Placement<Line, Command>; jvms: Jvm[]; backstop: Jvm[]; logs: Record<string, unknown>[]; posted: string[]; connects: [string, number | null][] }> {
	const jvms: Jvm[] = [];
	const backstop: Jvm[] = [];
	const launcherOf = (into: Jvm[]): JvmLauncher => ({
		launch(hostId) {
			let onLine: (line: string) => void = () => undefined;
			let onExit: (reason: string) => void = () => undefined;
			const jvm: Jvm = { hostId, sent: [], say: (line) => onLine(JSON.stringify(line)), die: (reason) => onExit(reason) };
			into.push(jvm);
			const transport: JvmTransport = {
				hostId,
				send: (line) => jvm.sent.push(JSON.parse(line) as Jvm['sent'][number]),
				onLine: (l) => (onLine = l),
				onExit: (l) => (onExit = l),
				kill: () => undefined,
				release: () => undefined,
			};
			return transport;
		},
		running: () => Promise.resolve([]),
		attach: () => {
			throw new Error('nothing to attach');
		},
	});
	const link: AgentLink = {
		lost: null,
		health: { at: 0, jvms: [], slice: SLICE, draftbot: null },
		onLost: () => undefined,
		hold: () => undefined,
		close: () => undefined,
		silentMs: () => 0,
		send: () => undefined,
		call: () => Promise.reject(new Error('no agent behind a fake link')),
	};
	const node: FleetNode = {
		node: 'claw-9',
		reachable: true,
		ok: true,
		findings: [],
		notices: [],
		hosting: { state: 'guaranteed', declared: { memoryMb: 4096, cores: 4, port }, observed: { agent: 'listening' }, until: null },
	};
	const fleet: FleetSource = {
		status: () => Promise.resolve({ at: Date.now(), nodes: claw ? [node] : [] } satisfies FleetStatus),
		demand: (slices) =>
			Promise.resolve({
				auto: true,
				live: true,
				declared: ['claw-9'],
				ending: [],
				actions: [],
				blocked: [],
				demanded: slices,
				serving: ['claw-9'],
				unplaceable: [],
				declaredMb: { 'claw-9': 4096 },
				minNodes: null,
				servingUnits: null,
			} satisfies FleetDemand),
	};
	const draftbots: DraftbotPlacement = {
		batchDraft: () => Promise.reject(new Error('no draft bot here')),
		runsOn: () => false,
		view: () => ({ chosen: [], failing: [] }),
		step: () => undefined,
	};
	const logs: Record<string, unknown>[] = [];
	const posted: string[] = [];
	const connects: [string, number | null][] = [];
	const config: JvmHostConfig = {
		java: 'unused',
		jar: 'unused.jar',
		res: join(scratch, 'res'),
		workDir,
		jvmOpts: [],
		bridgeSource: 'BRIDGE',
		bridgeCache: join(scratch, 'bridge-cache'),
		stopGraceMs: 1000,
		warmJvm: true,
		perJvm: 25,
		// (4096 - agent reserve) fits one JVM of 2500 MB and its overhead, not two: one JVM on the claw, as on prod's.
		xmxMb: 2500,
	};
	const p = placement<Line, Command>({
		config,
		contract: { ...CONTRACT, min: 1 },
		draftbots: () => draftbots,
		fleet,
		connect: (name, at) => {
			connects.push([name, at]);
			return Promise.resolve({ client: link, launcher: launcherOf(jvms) });
		},
		alerts: new Alerts({ sink: { post: (text) => (posted.push(text), Promise.resolve()) }, log: (e) => logs.push(e) }),
		backstopLauncher: launcherOf(backstop),
		canary: () => Promise.resolve(null),
		timers: false,
		log: (e) => logs.push(e),
	});
	await p.ready;
	for (const j of jvms) j.say({ t: 'warm', bootMs: 1, match: j.hostId });
	return { p, jvms, backstop, logs, posted, connects };
}

const starts = (jvm: Jvm): string[] => jvm.sent.filter((c) => c.t === 'start').map((c) => c.config!.matchId);

describe('a Restart turn on a claw that runs one JVM', () => {
	it('is placed on the claw still stopping its old copy, waits for it, and comes back there; twice in a row', async () => {
		const { p, jvms, backstop } = await oneClaw();
		expect(p.hosts().hosts.find((h) => h.name === 'claw-9')).toMatchObject({ eligible: true, maxJvms: 1 });
		let face: MatchHost<Command> = p(ID, SPEC, rec());
		const [jvm] = jvms;
		jvm!.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: ID });
		for (const round of [1, 2]) {
			// `MatchRegistry.restore`: the old copy is told to stop, and the new one, same id, is started at once.
			face.stop();
			const next = rec();
			face = p(ID, SPEC, next);
			expect(starts(jvm!), `round ${round}: waits for the old copy`).toHaveLength(round);
			jvm!.say({ t: 'stopped', match: ID });
			expect(starts(jvm!), `round ${round}: started once it is gone`).toHaveLength(round + 1);
			jvm!.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: ID });
			expect(next.lines.map((l) => l.t), `round ${round}`).toEqual(['ready']);
			expect(next.exits).toEqual([]);
		}
		expect(jvms, 'no second JVM, and no JVM on hokon').toHaveLength(1);
		expect(backstop).toEqual([]);
		expect(p.hosts().hosts.find((h) => h.name === 'claw-9')?.quarantine).toBeNull();
	});

	it('a refusal names the host it tried, and says what holds it rather than "full"', async () => {
		const { p, jvms } = await oneClaw();
		p(ID, SPEC, rec());
		const hostId = jvms[0]!.hostId;
		expect(() => p(ID, SPEC, rec())).toThrow(
			`claw-9 could not take ${ID}: no Forge JVM here can take ${ID}: ${hostId} still runs its old copy, which was not asked to stop; 1 of 1 JVMs running`,
		);
	});
});

describe("a claw's agent link", () => {
	// A claw that already runs fleet-manager's agent on 7621 holds that port on every address, so a
	// second agent there (a test's scratch claw) listens on another and the fleet declares which.
	it('connects on the port fleet-manager declared for the slice', async () => {
		const { connects } = await oneClaw(17621);
		expect(connects).toEqual([['claw-9', 17621]]);
	});
});

describe("a claw's records at boot", () => {
	it('a lost claw\'s records set aside longer ago than a JVM may be orphaned are gone; newer ones and live claws\' stay', async () => {
		const workDir = mkdtempSync(join(scratch, 'runs-'));
		const claws = `${workDir}-claws`;
		const old = `claw-8.failed-${Date.now() - 13 * 3600_000}`;
		const recent = `claw-8.failed-${Date.now() - 3600_000}`;
		for (const d of [old, recent, 'claw-8']) {
			mkdirSync(join(claws, d, 'h-00000000000a'), { recursive: true });
			writeFileSync(join(claws, d, 'h-00000000000a', 'm-0000000000a9.jsonl'), '{"t":"ready"}\n');
		}
		await oneClaw(7621, workDir);
		expect(readdirSync(claws).sort()).toEqual(['claw-8', recent, 'claw-9'].sort());
	});
});

describe('a host that stays in service', () => {
	const ID2 = 'm-0000000000a2';
	const FENCED = 'fenced: no word from the coordinator for 11 s (window 10 s)';
	/** Every microtask has run: an incident's matches are said together, once the tick that lost them is over. */
	const settle = (): Promise<void> => new Promise((r) => setImmediate(r));
	const lostPosts = (posted: string[]): string[] => posted.filter((t) => t.startsWith('🚨 Match lost'));

	// prod 2026-11-27 06:07Z: a fenced loss on claw-10 opened `lost:claw-10`, and nothing closed it
	// until the claw failed for another reason 33 min later; every loss there in between was held.
	it('a fenced claw is not quarantined, so its second fenced loss is said like its first', async () => {
		const { p, jvms, posted } = await oneClaw();
		p(ID, SPEC, rec());
		jvms[0]!.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: ID });
		jvms[0]!.die(FENCED);
		await settle();
		expect(lostPosts(posted)).toHaveLength(1);
		expect(p.hosts().hosts.find((h) => h.name === 'claw-9')?.quarantine).toBeNull();

		const next = jvms.find((j) => j !== jvms[0])!;
		next.say({ t: 'warm', bootMs: 1, match: next.hostId });
		p(ID2, SPEC, rec());
		expect(starts(next), 'the claw takes the next match').toEqual([ID2]);
		next.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: ID2 });
		next.die(FENCED);
		await settle();
		expect(lostPosts(posted)).toHaveLength(2);
		expect(lostPosts(posted)[1]).toContain(`: ${ID2} (this server cannot restore a match).`);
	});

	it('hokon is never quarantined, so a second match lost on it is said like the first', async () => {
		const { p, backstop, posted } = await oneClaw(7621, mkdtempSync(join(scratch, 'runs-')), { claw: false });
		for (const [n, id] of [ID, ID2].entries()) {
			p(id, SPEC, rec());
			const jvm = backstop[n]!;
			jvm.say({ t: 'warm', bootMs: 1, match: jvm.hostId });
			expect(starts(jvm), `${id} is on hokon`).toEqual([id]);
			jvm.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: id });
			jvm.die('the JVM exited with code 137');
			await settle();
			expect(lostPosts(posted), `${id}'s loss is said`).toHaveLength(n + 1);
		}
		expect(lostPosts(posted)[1]).toBe(`🚨 Match lost: 1 on hokon — the JVM exited with code 137: ${ID2} (this server cannot restore a match).`);
	});
});

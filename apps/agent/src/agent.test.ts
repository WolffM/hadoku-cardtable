/**
 * The agent and the coordinator's remote launcher over a real socket, with a
 * stand-in `java` (a shell script that says `warm` and echoes its stdin), so
 * no JDK or Forge is needed. The real-jar run is `scripts/agent/local-e2e.ts`.
 */

import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { pushDraftbot, pushRuntime, type PackedRuntime } from '@hadoku/game-server/play/remote/artifacts';
import { AgentClient, WATCH_STALL_MS } from '@hadoku/game-server/play/remote/client';
import { RemoteJvmLauncher } from '@hadoku/game-server/play/remote/launcher';
import type { JvmTransport } from '@hadoku/game-server/play/jvm-transport';
import { AGENT_FENCE_MS, DRAFTBOT_MB, DRAFTBOT_PATH, EMPTY_SHA, FENCE_MS, RELAY_PROTOCOL, SHARED_HOLD_MS, sha256Hex, signRequest, type DraftbotHealth } from '@hadoku/host-wire';
import { Agent } from './agent.ts';
import { DraftbotService } from './draftbot.ts';
import { Cgroups } from './cgroups.ts';
import { HeartbeatWatch } from './heartbeat-watch.ts';
import type { Log } from './jvm.ts';
import { procStartTicks } from './jvm.ts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const cleanup: (() => unknown)[] = [];
/**
 * Every fake JVM appends its pid here. The agent launches JVMs `detached` on an O_RDWR fifo, so a
 * fake one (`exec cat`) never sees EOF and outlives the test run: it has to be killed by pid.
 */
const fakeJvmPids = join(mkdtempSync(join(tmpdir(), 'agent-test-pids-')), 'pids');
function killFakeJvms(): void {
	if (!existsSync(fakeJvmPids)) return;
	for (const pid of readFileSync(fakeJvmPids, 'utf8').split('\n').filter(Boolean).map(Number)) {
		try {
			process.kill(pid, 'SIGKILL');
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
		}
	}
	rmSync(fakeJvmPids);
}
afterEach(async () => {
	killFakeJvms();
	for (const c of cleanup.splice(0).reverse()) await c();
});
afterAll(() => rmSync(join(fakeJvmPids, '..'), { recursive: true, force: true }));

function scratch(): string {
	const d = mkdtempSync(join(tmpdir(), 'agent-test-'));
	cleanup.push(() => rmSync(d, { recursive: true, force: true }));
	return d;
}

function tgz(src: string, name: string): { file: string; sha: string } {
	const file = join(src, `${name}.tgz`);
	spawnSync('tar', ['-czf', file, '-C', src, name]);
	return { file, sha: sha256Hex(readFileSync(file)) };
}

/** A JDK whose `java` is a script: by default `warm`, then every stdin line back. */
function fakeRuntime(java = `#!/bin/sh\necho $$ >> '${fakeJvmPids}'\necho '{"t":"warm"}'\nexec cat\n`): PackedRuntime {
	const src = scratch();
	mkdirSync(join(src, 'jdk', 'bin'), { recursive: true });
	writeFileSync(join(src, 'jdk', 'bin', 'java'), java);
	chmodSync(join(src, 'jdk', 'bin', 'java'), 0o755);
	for (const d of ['res', 'bridge']) {
		mkdirSync(join(src, d));
		writeFileSync(join(src, d, 'x'), d);
	}
	writeFileSync(join(src, 'forge.jar'), 'jar');
	return {
		files: { jdk: tgz(src, 'jdk'), res: tgz(src, 'res'), bridge: tgz(src, 'bridge'), jar: { file: join(src, 'forge.jar'), sha: sha256Hex('jar') } },
		main: 'PlayBridge',
	};
}

/**
 * The draft bot service as an artifact: its `scripts/run.sh` runs a stand-in on `$PORT` that answers
 * `/healthcheck` to anyone and `/batchdraft` only with the agent's secret, rating each pack in order.
 * It refuses to run with `NODE_ENV` set, as the real one must never see `production`.
 */
function fakeDraftbot(): { file: string; sha: string } {
	const src = scratch();
	mkdirSync(join(src, 'draftbot', 'scripts'), { recursive: true });
	writeFileSync(join(src, 'draftbot', 'scripts', 'run.sh'), '#!/bin/sh\nexec node "$(dirname "$0")/../server.mjs"\n');
	chmodSync(join(src, 'draftbot', 'scripts', 'run.sh'), 0o755);
	writeFileSync(
		join(src, 'draftbot', 'server.mjs'),
		`import { createServer } from 'node:http';
if (process.env.NODE_ENV !== undefined) process.exit(3);
createServer((req, res) => {
	if (req.url === '/healthcheck') return res.end('OK');
	if (req.headers['x-internal-token'] !== process.env.RECOMMENDER_SHARED_SECRET) { res.statusCode = 401; return res.end('{"success":false,"message":"Unauthorized"}'); }
	let body = '';
	req.on('data', (c) => (body += c));
	req.on('end', () => {
		const { inputs } = JSON.parse(body);
		res.setHeader('content-type', 'application/json');
		res.end(JSON.stringify({ success: true, results: inputs.map((i) => i.pack.map((oracle, k) => ({ oracle, rating: 1 - k / 10 }))) }));
	});
}).listen(Number(process.env.PORT), '127.0.0.1');
`,
	);
	mkdirSync(join(src, 'draftbot', 'packages', 'recommenderService', 'model'), { recursive: true });
	writeFileSync(join(src, 'draftbot', 'packages', 'recommenderService', 'model', 'indexToOracleMap.json'), JSON.stringify(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [i, `o${i}`]))));
	return tgz(src, 'draftbot');
}

/**
 * A cgroup tree as fleet-manager delegates it, in a plain directory. `startedInAgentSubgroup`
 * simulates `DelegateSubgroup=agent` (asked for,
 * docs/requests/2026-11-12-fleet-manager-agent-delegate-subgroup.md): systemd itself has already
 * placed this process's main pid into `<unit>/agent/` by the time `Cgroups` reads `/proc/self/cgroup`,
 * rather than this code finding it there and moving itself in.
 */
function fakeCgroups(sliceMb = 4096, opts: { startedInAgentSubgroup?: boolean } = {}): { root: string; ownCgroupFile: string; service: string } {
	const root = scratch();
	const unit = '/hosting.slice/hosting-cardtable.slice/cardtable-agent.service';
	mkdirSync(join(root, unit), { recursive: true });
	writeFileSync(join(root, unit, '..', 'memory.max'), String(sliceMb * 1024 * 1024));
	writeFileSync(join(root, unit, '..', 'cpu.max'), '400000 100000');
	writeFileSync(join(root, unit, '..', 'memory.events'), 'low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\n');
	const ownCgroupFile = join(root, 'self-cgroup');
	if (opts.startedInAgentSubgroup) {
		mkdirSync(join(root, unit, 'agent'), { recursive: true });
		writeFileSync(ownCgroupFile, `0::${unit}/agent\n`);
	} else {
		writeFileSync(ownCgroupFile, `0::${unit}\n`);
	}
	return { root, ownCgroupFile, service: join(root, unit) };
}

/**
 * cgroup v2's "no internal process" rule, exactly as far as systemd's placement of a unit's new
 * main process cares: it can only succeed while the unit's OWN `subtree_control` is empty. Reads
 * either representation the tests ever write there — a real kernel's bare controller name
 * ("memory") or this fake tree's own literal echo of the last write ("+memory"/"-memory") — as
 * "something is granted" unless every token is a `-`-prefixed retraction.
 */
function systemdCanPlaceMain(unit: string): boolean {
	let raw: string;
	try {
		raw = readFileSync(join(unit, 'cgroup.subtree_control'), 'utf8').trim();
	} catch {
		return true; // never written: nothing granted.
	}
	return raw
		.split(' ')
		.filter(Boolean)
		.every((t) => t.startsWith('-'));
}

const clock = { t: Date.now() };
const now = (): number => clock.t;

async function startAgent(home: string, cg = fakeCgroups(), fenceMs: number | 'default' = 10_000, log: Log = () => {}): Promise<{ agent: Agent; port: number; cg: typeof cg }> {
	const agent = new Agent({
		home,
		port: 0,
		host: '127.0.0.1',
		publicKey,
		version: 'test',
		...(fenceMs === 'default' ? {} : { fenceMs }),
		heartbeatMs: 100,
		cgroupRoot: cg.root,
		ownCgroupFile: cg.ownCgroupFile,
		now,
		log,
		extra: (cgroups, extraLog, extraNow) => new DraftbotService(home, cgroups, extraLog, extraNow),
	});
	const port = await agent.listen();
	// A graceful stop: its heard, hold and JVM records are written off the loop, and one still in flight
	// when its home is removed lands in it mid-removal (ENOTEMPTY, ci.yml run 49158590692 on claw-9).
	cleanup.push(() => agent.shutdown('test'));
	return { agent, port, cg };
}

async function coordinator(port: number, runtime: PackedRuntime): Promise<{ client: AgentClient; launcher: RemoteJvmLauncher }> {
	const client = new AgentClient({ url: `http://127.0.0.1:${port}`, key: privateKey, heartbeatMs: 100, now });
	cleanup.push(() => client.close());
	const pushed = await pushRuntime(client, runtime);
	await client.connect();
	return { client, launcher: new RemoteJvmLauncher(client, pushed) };
}

function collect(t: JvmTransport): { lines: string[]; exit: Promise<string> } {
	const lines: string[] = [];
	t.onLine((l) => lines.push(l));
	const exit = new Promise<string>((resolve) => t.onExit(resolve));
	return { lines, exit };
}

async function until(what: string, ok: () => boolean, timeout = 5000): Promise<void> {
	await vi.waitFor(
		() => {
			if (!ok()) throw new Error(`not yet: ${what}`);
		},
		{ timeout, interval: 20 },
	);
}

const pidAlive = (pid: number): boolean => procStartTicks(pid) !== null;
/** Set the moment `tick` fences, before the kill lands. */
const fenced = (agent: Agent): boolean => (agent as unknown as { fenced: boolean }).fenced;

function rawGet(port: number, path: string, headers: Record<string, string>): Promise<number> {
	return new Promise((resolve, reject) => {
		const req = request({ host: '127.0.0.1', port, path, headers }, (res) => {
			res.resume();
			resolve(res.statusCode ?? 0);
		});
		req.on('upgrade', (res, socket) => {
			socket.destroy();
			resolve(101);
		});
		req.on('error', reject);
		req.end();
	});
}

describe('host agent', () => {
	it('refuses unsigned, replayed and stale requests over loopback, and an unsigned relay', async () => {
		const { port } = await startAgent(scratch());
		expect(await rawGet(port, '/status', {})).toBe(401);
		const signed = { ...signRequest(privateKey, 'GET', '/status', EMPTY_SHA, now()) };
		expect(await rawGet(port, '/status', signed)).toBe(200);
		expect(await rawGet(port, '/status', signed)).toBe(401);
		expect(await rawGet(port, '/status', { ...signRequest(privateKey, 'GET', '/status', EMPTY_SHA, now() - 60_000) })).toBe(401);
		const relay = { connection: 'Upgrade', upgrade: RELAY_PROTOCOL };
		expect(await rawGet(port, '/relay', relay)).toBe(401);
		expect(await rawGet(port, '/relay', { ...relay, ...signRequest(privateKey, 'GET', '/relay', EMPTY_SHA, now()) })).toBe(101);
	});

	it('refuses a blob whose bytes are not its name', async () => {
		const { port } = await startAgent(scratch());
		const client = new AgentClient({ url: `http://127.0.0.1:${port}`, key: privateKey, now });
		const dir = scratch();
		writeFileSync(join(dir, 'jar'), 'not what was promised');
		await expect(client.call('PUT', `/blob/${sha256Hex('jar')}`, { file: join(dir, 'jar'), sha: sha256Hex('jar') })).rejects.toThrow(/500 blob hashed to/);
	});

	it('launches a JVM in its own leaf cgroup, relays both ways, and kills it on request', async () => {
		const { port, cg } = await startAgent(scratch());
		const { launcher } = await coordinator(port, fakeRuntime());
		const t = launcher.launch('h1', { xmxMb: 1000 });
		const { lines, exit } = collect(t);
		await until('warm', () => lines.length === 1);
		expect(lines).toEqual(['{"t":"warm"}']);
		t.send('{"t":"start","match":"m1"}');
		await until('echo', () => lines.length === 2);
		expect(lines[1]).toBe('{"t":"start","match":"m1"}');
		const pid = Number(readFileSync(join(cg.service, 'run-h1', 'cgroup.procs'), 'utf8'));
		expect(pidAlive(pid)).toBe(true);
		t.kill();
		expect(await exit).toBe('killed by the coordinator');
		expect(pidAlive(pid)).toBe(false);
	});

	it("names a JVM's exit by what it said about itself, not by Forge's log chatter", async () => {
		const { port } = await startAgent(scratch());
		const stderr = [
			'01:00:00 [INFO ] GameProtocolHandler: Received: GuiGameEvent 1: openView (1 args)',
			'Exception in thread "Game" java.lang.IllegalStateException: boom',
			'\tat forge.game.Game.run(Game.java:42)',
			'[bridge] the game thread failed',
			...Array.from({ length: 8 }, (_, i) => `01:00:0${i} [INFO ] NetworkGuiGame: [DeltaSync] === END seq=${i} ===`),
		];
		const java = `#!/bin/sh\necho '{"t":"warm"}'\ncat >&2 <<'EOF'\n${stderr.join('\n')}\nEOF\nexit 1\n`;
		const { launcher } = await coordinator(port, fakeRuntime(java));
		const { exit } = collect(launcher.launch('h1', { xmxMb: 1000 }));
		expect(await exit).toBe('exited (code 1, signal none): Exception in thread "Game" java.lang.IllegalStateException: boom at forge.game.Game.run(Game.java:42) | [bridge] the game thread failed');
	});

	it('refuses a launch that would not fit the slice', async () => {
		const { port } = await startAgent(scratch());
		const { launcher } = await coordinator(port, fakeRuntime());
		const a = collect(launcher.launch('a', { xmxMb: 2000 }));
		await until('a warm', () => a.lines.length === 1);
		// 100 + (2000 + 400) + (1600 + 400) = 4500 MB > 4096
		const b = collect(launcher.launch('b', { xmxMb: 1600 }));
		expect(await b.exit).toMatch(/^refused: does not fit: 4500 MB needed .* in a 4096 MB slice$/);
	});

	it('fences: kills every JVM once the coordinator has been silent past the window, and not before', async () => {
		const { agent, port } = await startAgent(scratch());
		const { client, launcher } = await coordinator(port, fakeRuntime());
		const t = collect(launcher.launch('h1', { xmxMb: 1000 }));
		await until('warm', () => t.lines.length === 1);
		const pid = agent.jvms.get('h1')!.pid;
		client.close();
		await until('relay closed', () => !(agent as unknown as { session: unknown }).session);
		clock.t += 9_000;
		agent.tick();
		expect(pidAlive(pid)).toBe(true);
		clock.t += 2_000;
		agent.tick();
		await until('killed', () => !pidAlive(pid));
		const exitRecord = join(agent.jvms.get('h1')!.dir, 'exit.json');
		// Written off the loop once the agent sees the exit: `exited` is true before it is in place.
		await until('exit recorded', () => existsSync(exitRecord));
		expect(JSON.parse(readFileSync(exitRecord, 'utf8')).reason).toMatch(/^fenced: no word from the coordinator for 11 s \(window 10 s\)$/);
	});

	it('by default rides out a coordinator that goes quiet for longer than the coordinator waits on a shared silence, and fences after (hokon stalls, 2026-11-27)', async () => {
		expect(AGENT_FENCE_MS).toBeGreaterThan(SHARED_HOLD_MS + FENCE_MS);
		const { agent, port } = await startAgent(scratch(), fakeCgroups(), 'default');
		const { client, launcher } = await coordinator(port, fakeRuntime());
		const t = collect(launcher.launch('h1', { xmxMb: 1000 }));
		await until('warm', () => t.lines.length === 1);
		const pid = agent.jvms.get('h1')!.pid;
		client.close();
		await until('relay closed', () => !(agent as unknown as { session: unknown }).session);
		// hokon's longest stall on 11-27 was 17 s; a whole-network one waits out SHARED_HOLD_MS.
		clock.t += SHARED_HOLD_MS + FENCE_MS;
		agent.tick();
		expect(fenced(agent)).toBe(false);
		expect(pidAlive(pid)).toBe(true);
		clock.t += AGENT_FENCE_MS - SHARED_HOLD_MS - FENCE_MS + 1000;
		agent.tick();
		await until('killed', () => !pidAlive(pid));
		// exit.json is written off the loop once the agent sees the exit, which can trail the process dying.
		const exitRecord = join(agent.jvms.get('h1')!.dir, 'exit.json');
		await until('exit recorded', () => existsSync(exitRecord));
		expect(JSON.parse(readFileSync(exitRecord, 'utf8')).reason).toBe(`fenced: no word from the coordinator for ${AGENT_FENCE_MS / 1000 + 1} s (window ${AGENT_FENCE_MS / 1000} s)`);
	});

	it('holds its JVMs past the window for a coordinator that said it is restarting, across its own restart, until the next coordinator', async () => {
		const home = scratch();
		const cg = fakeCgroups();
		const first = await startAgent(home, cg);
		const c = await coordinator(first.port, fakeRuntime());
		const transport = c.launcher.launch('h1', { xmxMb: 1000 });
		const t = collect(transport);
		await until('warm', () => t.lines.length === 1);
		const pid = first.agent.jvms.get('h1')!.pid;
		c.client.hold(90_000);
		transport.release();
		c.client.close();
		await until('relay closed', () => !(first.agent as unknown as { session: unknown }).session);
		// Past the window, inside the hold: kept, by this agent and by a restarted one.
		clock.t += 60_000;
		first.agent.tick();
		expect(fenced(first.agent)).toBe(false);
		await first.agent.shutdown('SIGTERM');
		const logged: { what: string; data?: Record<string, unknown> }[] = [];
		const second = await startAgent(home, cg, undefined, (what, data) => void logged.push({ what, data }));
		clock.t += 39_000;
		second.agent.tick();
		expect(fenced(second.agent)).toBe(false);
		expect(pidAlive(pid)).toBe(true);
		// The next coordinator ends the hold: once it goes silent without a word, the window alone counts.
		const c2 = await coordinator(second.port, fakeRuntime());
		await until('relay open', () => (second.agent as unknown as { session: unknown }).session !== null);
		// How long the claw went without a coordinator, not what was left of the hold.
		expect(logged.find((l) => l.what === 'hold-ended')?.data?.heldMs).toBe(99_000);
		c2.client.close();
		await until('relay closed', () => !(second.agent as unknown as { session: unknown }).session);
		clock.t += 11_000;
		second.agent.tick();
		await until('killed', () => !pidAlive(pid));
	});

	it('a hold past its own cap still fences: the coordinator that never comes back', async () => {
		const { agent, port } = await startAgent(scratch());
		const { client, launcher } = await coordinator(port, fakeRuntime());
		const t = collect(launcher.launch('h1', { xmxMb: 1000 }));
		await until('warm', () => t.lines.length === 1);
		const pid = agent.jvms.get('h1')!.pid;
		client.hold(24 * 60 * 60_000);
		client.close();
		await until('relay closed', () => !(agent as unknown as { session: unknown }).session);
		clock.t += 10_000 + 5 * 60_000 - 1000;
		agent.tick();
		expect(fenced(agent)).toBe(false);
		clock.t += 2000;
		agent.tick();
		await until('killed', () => !pidAlive(pid));
	});

	it('does not reset the fencing clock when it restarts', async () => {
		const home = scratch();
		const cg = fakeCgroups();
		const first = await startAgent(home, cg);
		const c = await coordinator(first.port, fakeRuntime());
		const t = collect(c.launcher.launch('h1', { xmxMb: 1000 }));
		await until('warm', () => t.lines.length === 1);
		const pid = first.agent.jvms.get('h1')!.pid;
		c.client.close();
		await first.agent.shutdown('SIGTERM');
		clock.t += 6_000;
		const second = await startAgent(home, cg);
		second.agent.tick();
		expect(pidAlive(pid)).toBe(true);
		clock.t += 5_000;
		second.agent.tick();
		await until('killed', () => !pidAlive(pid));
	});

	it('logs a late heartbeat with its gap, the loop delay, its build time and the bytes queued on the socket', async () => {
		const logged: { what: string; data: Record<string, unknown> }[] = [];
		const { port } = await startAgent(scratch(), fakeCgroups(), 10_000, (what, data = {}) => void logged.push({ what, data }));
		const { client } = await coordinator(port, fakeRuntime());
		const late = (): Record<string, unknown> | undefined => logged.find((l) => l.what === 'heartbeat-late')?.data;
		await until('a heartbeat', () => client.health !== null);
		const first = client.health;
		await until('the next heartbeat', () => client.health !== first);
		expect(late()).toBeUndefined();
		clock.t += 7_000; // the agent's clock says seven seconds passed between two heartbeats
		await until('heartbeat-late', () => late() !== undefined);
		expect(late()).toMatchObject({ gapMs: 7_000, buildMs: 0, queuedBytes: expect.any(Number) });
		expect(late()?.loopMaxMs).toEqual(expect.any(Number));
	});

	it('the coordinator fails the claw over when heartbeats stop for the window', async () => {
		const { agent, port } = await startAgent(scratch());
		const { client, launcher } = await coordinator(port, fakeRuntime());
		const t = collect(launcher.launch('h1', { xmxMb: 1000 }));
		await until('warm', () => t.lines.length === 1);
		agent.close(); // the agent goes silent
		// The silence goes by the way a live server sees it, a watch tick at a time: one jump past
		// WATCH_STALL_MS reads as this process stalling, which restarts the window instead of losing the claw.
		for (let silent = 0; silent <= 10_000; silent += WATCH_STALL_MS - 1) {
			clock.t += WATCH_STALL_MS - 1;
			client.watch();
		}
		expect(await t.exit).toMatch(/^agent heartbeat lost for 1[0-2] s/);
		expect(client.lost).not.toBeNull();
	});

	it('survives its own restart: adopts the live JVM from its leaf, and replays what it printed meanwhile', async () => {
		const home = scratch();
		const cg = fakeCgroups();
		const first = await startAgent(home, cg);
		const c1 = await coordinator(first.port, fakeRuntime());
		const tr1 = c1.launcher.launch('h1', { xmxMb: 1000 });
		const t1 = collect(tr1);
		await until('warm', () => t1.lines.length === 1);
		t1.lines.length = 0;
		const pid = first.agent.jvms.get('h1')!.pid;
		// The coordinator lets go to take the JVM back later; then the agent restarts.
		tr1.release();
		await until('release recorded', () => JSON.parse(readFileSync(join(home, 'jvms', 'h1', 'jvm.json'), 'utf8')).acked === '{"t":"warm"}\n'.length);
		c1.client.close();
		await first.agent.shutdown('SIGTERM');
		// While no agent runs, the JVM keeps printing into its file.
		writeFileSync(join(home, 'jvms', 'h1', 'in.fifo'), '{"t":"while-away"}\n', { flag: 'a' });
		await until('printed while away', () => readFileSync(join(home, 'jvms', 'h1', 'out.jsonl'), 'utf8').includes('while-away'));

		const second = await startAgent(home, cg);
		expect(second.agent.jvms.get('h1')?.pid).toBe(pid);
		expect(second.agent.jvms.get('h1')?.exited).toBe(false);
		expect(second.agent.cgroups.liveLeaves().get('h1')).toEqual([pid]);
		const c2 = await coordinator(second.port, fakeRuntime());
		expect(await c2.launcher.running()).toEqual(['h1']);
		const t2 = c2.launcher.attach('h1');
		const got = collect(t2);
		await until('replayed', () => got.lines.length === 1);
		expect(got.lines).toEqual(['{"t":"while-away"}']);
		t2.send('{"t":"after"}');
		await until('live again', () => got.lines.length === 2);
		t2.kill();
		expect(await got.exit).toBe('killed by the coordinator');
		await until('forgotten', () => !existsSync(join(home, 'jvms', 'h1')));
	});
});

/** Module scope: used by both the draft bot describe below and the graceful-shutdown test. */
async function withDraftbot(cg = fakeCgroups(), log: Log = () => {}): Promise<{ agent: Agent; client: AgentClient; launcher: RemoteJvmLauncher; sha: string; cg: typeof cg }> {
	const { agent, port } = await startAgent(scratch(), cg, undefined, log);
	const { client, launcher } = await coordinator(port, fakeRuntime());
	// The clock stands still in these tests, and a second `GET /status` at the same instant is a replay.
	clock.t += 1;
	const sha = await pushDraftbot(client, fakeDraftbot());
	return { agent, client, launcher, sha, cg };
}

describe('the draft bot service on the agent', () => {
	const draftbotOf = (client: AgentClient): DraftbotHealth | null => client.health?.draftbot ?? null;

	it('runs it in its own capped leaf when asked, and proxies a signed call to it with its secret', async () => {
		const logged: { what: string; data?: Record<string, unknown> }[] = [];
		const { client, sha, cg } = await withDraftbot(fakeCgroups(), (what, data) => void logged.push({ what, data }));
		await expect(client.call('POST', DRAFTBOT_PATH, { inputs: [] })).rejects.toThrow(/503 the draft bot is not running here/);
		client.send({ op: 'draftbot', sha });
		await until('up', () => draftbotOf(client)?.state === 'up', 10_000);
		const pid = draftbotOf(client)!.pid!;
		// Under `caps/`, not directly under the unit: a leaf the unit's own subtree_control grants
		// to forever, never retracted, is exactly what a canary restart found refused claw-10.
		expect(Number(readFileSync(join(cg.service, 'caps', 'draftbot', 'cgroup.procs'), 'utf8'))).toBe(pid);
		expect(Number(readFileSync(join(cg.service, 'caps', 'draftbot', 'memory.max'), 'utf8'))).toBe(DRAFTBOT_MB * 1024 * 1024);
		expect(readFileSync(join(cg.service, 'caps', 'cgroup.subtree_control'), 'utf8')).toBe('+memory');
		// The unit's own subtree_control holds the grant only one level — just enough for `caps/` to
		// use it — and stays otherwise so a restart is never refused while the draft bot is up.
		expect(readFileSync(join(cg.service, 'cgroup.subtree_control'), 'utf8')).toBe('+memory');
		// Up only after one pod's call, from the model's own vocabulary, warmed it.
		expect(logged.find((l) => l.what === 'draftbot-up')?.data).toMatchObject({ sha, warmMs: expect.any(Number) });
		const answer = await client.call<{ success: boolean; results: { oracle: string; rating: number }[][] }>('POST', DRAFTBOT_PATH, { inputs: [{ pack: ['a', 'b'], pool: [] }, { pack: ['c'], pool: ['a'] }] });
		expect(answer).toEqual({ success: true, results: [[{ oracle: 'a', rating: 1 }, { oracle: 'b', rating: 0.9 }], [{ oracle: 'c', rating: 1 }]] });
	});

	it('starts it again when it dies, and stops it when asked for none', async () => {
		const { client, sha, cg } = await withDraftbot();
		client.send({ op: 'draftbot', sha });
		await until('up', () => draftbotOf(client)?.state === 'up', 10_000);
		const first = draftbotOf(client)!.pid!;
		process.kill(first, 'SIGKILL');
		await until('down', () => draftbotOf(client)?.state !== 'up');
		await until('up again', () => draftbotOf(client)?.state === 'up' && draftbotOf(client)?.pid !== first, 10_000);
		expect(draftbotOf(client)).toMatchObject({ sha, restarts: 1, error: null });
		const second = draftbotOf(client)!.pid!;
		client.send({ op: 'draftbot', sha: null });
		await until('stopped', () => draftbotOf(client) === null && !pidAlive(second));
		// Nothing is capped any more, so the grant the draft bot needed is retracted all the way back
		// to the unit's own subtree_control — the exact state a restart must find to succeed (a
		// canary restart on claw-10 found it stuck at "+memory" forever instead).
		expect(readFileSync(join(cg.service, 'caps', 'cgroup.subtree_control'), 'utf8')).toBe('-memory');
		expect(readFileSync(join(cg.service, 'cgroup.subtree_control'), 'utf8')).toBe('-memory');
	});

	it('refuses one it does not hold, and one the slice has no room for beside its JVMs', async () => {
		const unknown = 'f'.repeat(64);
		const a = await withDraftbot();
		a.client.send({ op: 'draftbot', sha: unknown });
		await until('refused', () => draftbotOf(a.client)?.state === 'refused');
		expect(draftbotOf(a.client)?.error).toBe(`draftbot ${unknown} is not installed`);

		// 100 + (2000 + 400) + 1536 = 4036 MB fits 4096; 100 + (2100 + 400) + 1536 = 4136 MB does not.
		const b = await withDraftbot();
		const jvm = collect(b.launcher.launch('h1', { xmxMb: 2100 }));
		await until('warm', () => jvm.lines.length === 1);
		b.client.send({ op: 'draftbot', sha: b.sha });
		await until('refused', () => draftbotOf(b.client)?.state === 'refused');
		expect(draftbotOf(b.client)?.error).toBe('does not fit: 4136 MB needed (its 1536 MB beside the JVMs here) in a 4096 MB slice');
	});

	it('counts its memory against every launch while it runs', async () => {
		const { client, launcher, sha } = await withDraftbot();
		client.send({ op: 'draftbot', sha });
		await until('up', () => draftbotOf(client)?.state === 'up', 10_000);
		// 100 + 1536 + (2100 + 400) = 4136 MB > 4096
		const t = collect(launcher.launch('h1', { xmxMb: 2100 }));
		expect(await t.exit).toBe('refused: does not fit: 4136 MB needed (each JVM -Xmx + 400 MB, agent 100 MB, draft bot 1536 MB) in a 4096 MB slice');
	});

	it('kills what an earlier agent left running: it is stateless, and waits to be asked again', async () => {
		const home = scratch();
		const left = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
		cleanup.push(() => left.kill('SIGKILL'));
		writeFileSync(join(home, 'draftbot.pid'), JSON.stringify({ pid: left.pid, startTicks: procStartTicks(left.pid!) }));
		const logged: string[] = [];
		new DraftbotService(home, new Cgroups(null), (what) => void logged.push(what));
		await until('killed', () => !pidAlive(left.pid!));
		expect(logged).toEqual(['draftbot-leftover']);
		expect(existsSync(join(home, 'draftbot.pid'))).toBe(false);
	});
});

describe("the unit's cgroup cleanup and retraction", () => {
	/**
	 * claw-8/9's exact shape, measured 2026-11-12: the unit's own `subtree_control` stuck at
	 * "+memory" (an earlier agent enabled it for the draft bot and never retracted it), a live JVM
	 * leaf beside it, and the draft bot's leaf directly under the unit — before `caps/` existed. A
	 * canary restart found this refuses every later restart ("Device or resource busy"), old build
	 * included.
	 */
	it('kills the legacy capped leaf and clears the stuck grant on start, without touching a live JVM leaf', async () => {
		const cg = fakeCgroups();
		writeFileSync(join(cg.service, 'cgroup.subtree_control'), '+memory');
		const jvm = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
		cleanup.push(() => jvm.kill('SIGKILL'));
		mkdirSync(join(cg.service, 'run-h1'), { recursive: true });
		writeFileSync(join(cg.service, 'run-h1', 'cgroup.procs'), String(jvm.pid!));
		const bot = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
		cleanup.push(() => bot.kill('SIGKILL'));
		mkdirSync(join(cg.service, 'draftbot'), { recursive: true });
		writeFileSync(join(cg.service, 'draftbot', 'memory.max'), String(DRAFTBOT_MB * 1024 * 1024));
		writeFileSync(join(cg.service, 'draftbot', 'cgroup.procs'), String(bot.pid!));

		const logged: { what: string; data?: Record<string, unknown> }[] = [];
		const cgroups = new Cgroups(cg.root, cg.ownCgroupFile, (what, data) => void logged.push({ what, data }));

		expect(logged.find((l) => l.what === 'cgroup-migrated')).toBeDefined();
		await until('the legacy draft bot killed', () => !pidAlive(bot.pid!));
		expect(pidAlive(jvm.pid!)).toBe(true);
		expect(cgroups.liveLeaves().get('h1')).toEqual([jvm.pid!]);
		expect(readFileSync(join(cg.service, 'cgroup.subtree_control'), 'utf8')).toBe('-memory');
	});

	it("starts clean when there is nothing to migrate (claw-10's shape today)", () => {
		const cg = fakeCgroups();
		const logged: string[] = [];
		new Cgroups(cg.root, cg.ownCgroupFile, (what) => void logged.push(what));
		expect(logged).not.toContain('cgroup-migrated');
		expect(readFileSync(join(cg.service, 'cgroup.subtree_control'), 'utf8')).toBe('-memory');
	});

	it('resolves the unit correctly when it starts already inside the agent subgroup (DelegateSubgroup=agent)', async () => {
		const cg = fakeCgroups(4096, { startedInAgentSubgroup: true });
		const { agent, client, launcher, sha } = await withDraftbot(cg);
		expect(agent.cgroups.service).toBe(cg.service);
		const jvm = collect(launcher.launch('h1', { xmxMb: 1000 }));
		await until('warm', () => jvm.lines.length === 1);
		client.send({ op: 'draftbot', sha });
		await until('up', () => client.health?.draftbot?.state === 'up', 10_000);
		expect(readFileSync(join(cg.service, 'caps', 'draftbot', 'cgroup.procs'), 'utf8')).toBe(String(client.health!.draftbot!.pid));
		expect(agent.cgroups.liveLeaves().get('h1')).toEqual([agent.jvms.get('h1')!.pid]);
	});

	/**
	 * The precondition the real bug needs: the draft bot capped AND up, so the unit's own
	 * `subtree_control` is necessarily non-empty (every ancestor must carry the grant for `caps/` to
	 * offer `memory` downward — see this file's own doc comment). `caps/` alone never clears this
	 * while the draft bot runs; only a graceful shutdown does, by stopping it first.
	 */
	it('a graceful shutdown clears the grant before exit, so the next restart is never refused — and never touches a live JVM leaf', async () => {
		const { agent, client, launcher, sha, cg } = await withDraftbot();
		client.send({ op: 'draftbot', sha });
		await until('up', () => client.health?.draftbot?.state === 'up', 10_000);
		const jvm = collect(launcher.launch('h1', { xmxMb: 1000 }));
		await until('warm', () => jvm.lines.length === 1);
		const jvmPid = agent.jvms.get('h1')!.pid;
		// The exact precondition a canary restart hit: the draft bot is capped and up.
		expect(systemdCanPlaceMain(cg.service)).toBe(false);

		await agent.shutdown('SIGTERM');

		expect(systemdCanPlaceMain(cg.service)).toBe(true);
		expect(pidAlive(jvmPid)).toBe(true);
		expect(agent.cgroups.liveLeaves().get('h1')).toEqual([jvmPid]);
	});
});

/**
 * A claw disk CI saturates (claw-9, 2026-12): every journal wait on a file whose name matches `slow`
 * takes `SLOW_DISK_MS` and holds the thread that asked, as ext4 holds it while the commit carrying
 * CI's data is written: the flush (`fsyncSync`), and, unless `flushOnly`, the create of its temporary
 * file and the rename over it, both of which wait when the journal blocks they touch are in that
 * commit (sampled on claw-9's agent: `ext4_create` → `jbd2_journal_get_write_access`). A flush
 * through the thread pool (`FileHandle.sync`) waits there, and the loop goes on. The agent's
 * heartbeat timer runs on that loop, so the loop's worst delay, by the agent's own
 * `HeartbeatWatch`, is how late a heartbeat went out.
 */
const SLOW_DISK_MS = 1000;
type DiskWait = { op: 'flush' | 'create' | 'rename'; file: string; onLoop: boolean };

/** The disk's wait, on the thread that asked for it. */
const blockThisThread = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** The disk's wait on another thread, as libuv's pool waits for a `FileHandle.sync`; resolves when it ends. */
const blockAnotherThread = (ms: number): Promise<void> =>
	new Promise((resolve, reject) => {
		new Worker(`Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms})`, { eval: true }).once('exit', () => resolve()).once('error', reject);
	});

async function onSlowDisk(slow: RegExp, act: () => Promise<void>, opts: { flushOnly?: boolean } = {}): Promise<{ loopMaxMs: number; waits: DiskWait[] }> {
	const waits: DiskWait[] = [];
	const base = (path: string): string => path.split('/').pop()!;
	const nameOf = (fd: number): string => base(readlinkSync(`/proc/self/fd/${fd}`));
	const onLoop = (op: DiskWait['op'], file: string): void => {
		waits.push({ op, file, onLoop: true });
		blockThisThread(SLOW_DISK_MS);
	};
	const real = { fsyncSync: fs.fsyncSync, openSync: fs.openSync, renameSync: fs.renameSync };
	const probe = await open(import.meta.filename, 'r');
	const handles = Object.getPrototypeOf(probe) as { sync(this: { fd: number }): Promise<void> };
	await probe.close();
	const sync = handles.sync;
	Object.assign(fs, {
		fsyncSync: (fd: number) => {
			if (slow.test(nameOf(fd))) onLoop('flush', nameOf(fd));
			return real.fsyncSync(fd);
		},
		...(opts.flushOnly
			? {}
			: {
					openSync: (path: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode) => {
						if (slow.test(base(String(path))) && flags === 'w') onLoop('create', base(String(path)));
						return real.openSync(path, flags ?? 'r', mode);
					},
					renameSync: (from: fs.PathLike, to: fs.PathLike) => {
						if (slow.test(base(String(to)))) onLoop('rename', base(String(to)));
						return real.renameSync(from, to);
					},
				}),
	});
	syncBuiltinESMExports();
	handles.sync = async function (this: { fd: number }) {
		const file = nameOf(this.fd);
		if (!slow.test(file)) return sync.call(this);
		waits.push({ op: 'flush', file, onLoop: false });
		await blockAnotherThread(SLOW_DISK_MS);
	};
	const watch = new HeartbeatWatch(100, Date.now);
	try {
		watch.beat();
		await act();
		return { loopMaxMs: watch.loopMaxMs(), waits };
	} finally {
		watch.stop();
		Object.assign(fs, real);
		syncBuiltinESMExports();
		handles.sync = sync;
	}
}

describe('on a claw disk that takes a second for a journal commit, the heartbeat still goes out on time', () => {
	const ON_TIME = SLOW_DISK_MS / 2;
	const WAIT = 10_000;

	it('the coordinator-heard clock', { timeout: 30_000 }, async () => {
		const home = scratch();
		const { port } = await startAgent(home);
		await coordinator(port, fakeRuntime());
		const heard = join(home, 'coordinator-heard');
		await until('heard on disk', () => existsSync(heard), WAIT);
		const { loopMaxMs, waits } = await onSlowDisk(/^coordinator-heard/, async () => {
			clock.t += 1500;
			await until('heard again', () => readFileSync(heard, 'utf8') === String(clock.t), WAIT);
		});
		expect(waits.filter((w) => w.onLoop)).toEqual([]);
		expect(loopMaxMs).toBeLessThan(ON_TIME);
	});

	it("a restarting coordinator's hold", { timeout: 30_000 }, async () => {
		const home = scratch();
		const { port } = await startAgent(home);
		const { client } = await coordinator(port, fakeRuntime());
		const hold = join(home, 'coordinator-hold');
		const { loopMaxMs, waits } = await onSlowDisk(/^coordinator-hold/, async () => {
			client.hold(90_000);
			await until('hold on disk', () => existsSync(hold) && Number(readFileSync(hold, 'utf8')) > 0, WAIT);
		});
		expect(waits.filter((w) => w.onLoop)).toEqual([]);
		expect(loopMaxMs).toBeLessThan(ON_TIME);
	});

	// Not off the loop: the launch writes its record with the rest of the run directory, so a JVM
	// never runs unrecorded. Only its flush is gone.
	it("a JVM's run record at launch, not flushed", { timeout: 30_000 }, async () => {
		const home = scratch();
		const { port } = await startAgent(home);
		const { launcher } = await coordinator(port, fakeRuntime());
		const { loopMaxMs, waits } = await onSlowDisk(/^jvm\.json/, async () => {
			const t = collect(launcher.launch('h1', { xmxMb: 1000 }));
			await until('warm', () => t.lines.length === 1, WAIT);
		}, { flushOnly: true });
		expect(existsSync(join(home, 'jvms', 'h1', 'jvm.json'))).toBe(true);
		expect(waits.filter((w) => w.onLoop)).toEqual([]);
		expect(loopMaxMs).toBeLessThan(ON_TIME);
	});

	it("a JVM's run record as the coordinator acknowledges its lines", { timeout: 30_000 }, async () => {
		const home = scratch();
		const { port } = await startAgent(home);
		const { launcher } = await coordinator(port, fakeRuntime());
		const transport = launcher.launch('h1', { xmxMb: 1000 });
		const t = collect(transport);
		await until('warm', () => t.lines.length === 1, WAIT);
		const record = join(home, 'jvms', 'h1', 'jvm.json');
		const acked = (): number => (JSON.parse(readFileSync(record, 'utf8')) as { acked: number }).acked;
		await until('warm acknowledged', () => acked() > 0, WAIT);
		const before = acked();
		const { loopMaxMs, waits } = await onSlowDisk(/^jvm\.json/, async () => {
			transport.send('{"t":"start","match":"m1"}');
			await until('echo', () => t.lines.length === 2, WAIT);
			await until('echo acknowledged', () => acked() > before, WAIT);
		});
		expect(waits.filter((w) => w.onLoop)).toEqual([]);
		expect(loopMaxMs).toBeLessThan(ON_TIME);
	});

	it("a JVM's exit record", { timeout: 30_000 }, async () => {
		const home = scratch();
		const { agent, port } = await startAgent(home);
		const { launcher } = await coordinator(port, fakeRuntime());
		const transport = launcher.launch('h1', { xmxMb: 1000 });
		const t = collect(transport);
		await until('warm', () => t.lines.length === 1, WAIT);
		// Let go first: a coordinator that hears the exit forgets the JVM, and its run directory with it.
		const jvm = agent.jvms.get('h1')!;
		transport.release();
		await until('released', () => !jvm.attached, WAIT);
		const exitRecord = join(home, 'jvms', 'h1', 'exit.json');
		const { loopMaxMs, waits } = await onSlowDisk(/^exit\.json/, async () => {
			jvm.kill('killed by the test');
			await until('exit recorded', () => existsSync(exitRecord), WAIT);
		});
		expect(JSON.parse(readFileSync(exitRecord, 'utf8'))).toMatchObject({ reason: 'killed by the test' });
		expect(waits.filter((w) => w.onLoop)).toEqual([]);
		expect(loopMaxMs).toBeLessThan(ON_TIME);
	});

	it('the artifact manifest, which is still flushed, off the loop', { timeout: 30_000 }, async () => {
		const home = scratch();
		const { port } = await startAgent(home);
		const { loopMaxMs, waits } = await onSlowDisk(/^artifacts\.json/, async () => {
			await coordinator(port, fakeRuntime());
		});
		expect(waits.filter((w) => w.onLoop)).toEqual([]);
		// Every install flushed it: artifacts outlive a reboot.
		expect(waits.filter((w) => w.op === 'flush').length).toBeGreaterThanOrEqual(4);
		expect(loopMaxMs).toBeLessThan(ON_TIME);
	});
});

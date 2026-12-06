/**
 * The coordinator — placement into shared JVMs, routing by match id, a JVM's death failing every
 * match on it, the warm JVM, re-attach per JVM, going down — against `fixtures/fake-bridge.mjs`,
 * a real child process speaking the `--host` bridge's line protocol. CI has no Java; the same
 * paths against a real Forge JVM are the jar suites (`multi-match`, `liveness`, `match`, …).
 */

import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
	JVM_RECORD_FILE,
	MATCH_STOP_MS,
	ORPHAN_MAX_MS,
	WARM_MAX_FAILURES,
	jvmHostFactory as jvmHostFactoryGeneric,
	readJvmRecord,
	streamFile,
	type AiCutoff,
	type JvmHostFactory,
} from '@hadoku/game-server/play/host';
import type { HostEvents, MatchHost, ReapResult } from '@hadoku/game-server/play/match-host';
import { bridgeDiagnostics } from '@hadoku/game-server/play/diagnostics';
import type { BridgeCommand, BridgeLine } from './bridge-protocol.js';
import type { ForgeMatchSpec } from './forge-spec.js';
import type { JvmLauncher, JvmTransport } from '@hadoku/game-server/play/jvm-transport';
import { queueColdStarts } from '@hadoku/game-server/play/start-queue';
import { waitUntil } from '@hadoku/game-server/wait-until.testing';
import { LAUNCH_RECORD_FILE, readLaunchRecord, BRIDGE_JVM_FLAGS, CRASH_RECORDS_KEPT, CRASH_RECORD_FILES, CRASH_RECORD_MAX_AGE_MS, BRIDGE_CACHE_MAX_AGE_MS, bridgeLaunch, liveJvmCount, sweepRunDirs, type JvmHostConfig } from '@hadoku/game-server/play/local-jvm';

/** Every test here proves against Forge's own line and command types. */
function jvmHostFactory(config: JvmHostConfig, options?: Parameters<typeof jvmHostFactoryGeneric>[1]): JvmHostFactory<BridgeLine, BridgeCommand> {
	return jvmHostFactoryGeneric<BridgeLine, BridgeCommand>(config, options);
}

const FAKE = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-bridge.mjs');
// A slow case's own budget, which must never undercut CI's (vitest.config.ts):
// 20 s here, 60 s on a shared CI runner where the default is already 30 s.
const SLOW_TIMEOUT = process.env.CI ? 60_000 : 20_000;

const scratch = mkdtempSync(join(tmpdir(), 'cardtable-host-test-'));

// The pool runs `<java> <jvm flags> -cp <classes>:<jar> BRIDGE --host <hostId>`; this
// "java" drops everything up to the main and runs the fake with the rest.
// It says so on stderr first, so a crash record has something of its own to keep.
const java = join(scratch, 'java');
writeFileSync(
	java,
	`#!/bin/sh\nargv="$*"\nwhile [ "$1" != "BRIDGE" ]; do shift; done\nshift\necho "fake-bridge stderr: $*" >&2\necho "fake-java argv: $argv" >&2\nexec "${process.execPath}" "${FAKE}" "$@"\n`,
);
chmodSync(java, 0o755);
// The `javac` beside it "compiles" the bridge: it writes the class file `bridgeLaunch` looks for.
writeFileSync(join(scratch, 'javac'), '#!/bin/sh\nwhile [ "$1" != "-d" ]; do shift; done\ntouch "$2/BRIDGE.class"\n');
chmodSync(join(scratch, 'javac'), 0o755);
mkdirSync(join(scratch, 'bridge'));
writeFileSync(join(scratch, 'bridge', 'BRIDGE.java'), 'class BRIDGE {}');
writeFileSync(join(scratch, 'forge.jar'), '');

const config: JvmHostConfig = {
	java,
	jar: join(scratch, 'forge.jar'),
	// Forge's res/, symlinked into every run dir. It holds the marker below, so
	// a cleanup that followed the symlink instead of unlinking it is caught.
	res: join(scratch, 'res'),
	workDir: join(scratch, 'runs'),
	jvmOpts: [],
	bridgeSource: join(scratch, 'bridge', 'BRIDGE.java'),
	bridgeCache: join(scratch, 'bridge-cache'),
	stopGraceMs: 1000,
	warmJvm: true,
	perJvm: 2,
};

mkdirSync(config.res);
const RES_MARKER = join(config.res, 'cardsfolder.marker');
writeFileSync(RES_MARKER, 'Forge res — never deleted through a run dir');

const SPEC: ForgeMatchSpec = { seats: [{ name: 'Seat 1', ai: false, deck: null }, { name: 'Seat 2', ai: false, deck: null }] };

/** `host.ts`'s liveness check period (not exported): the pool looks at a JVM's silence this often. */
const LIVENESS_CHECK_MS = 1000;

interface Recorder extends HostEvents<BridgeLine, BridgeCommand> {
	lines: BridgeLine[];
	exits: string[];
	logs: Record<string, unknown>[];
}

function recorder(): Recorder {
	const r: Recorder = {
		lines: [],
		exits: [],
		logs: [],
		line: (l) => r.lines.push(l),
		exit: (reason) => r.exits.push(reason),
		log: (e) => r.logs.push(e),
	};
	return r;
}

const ready = (r: Recorder): boolean => r.lines.some((l) => l.t === 'ready');

const pools: JvmHostFactory<BridgeLine, BridgeCommand>[] = [];
const hosts: MatchHost<BridgeCommand>[] = [];

/** `close()` retires only idle JVMs — a JVM keeps its matches — so each test's matches are stopped here. */
function track(host: MatchHost<BridgeCommand>): MatchHost<BridgeCommand> {
	hosts.push(host);
	return host;
}

/** The pid and run directory of a JVM this pool launched, from its log. */
function spawned(log: Record<string, unknown>[], hostId: string): { pid: number; run: string } {
	const l = log.find((e) => e.evt === 'jvm-spawned' && e.id === hostId) as { pid: number; run: string } | undefined;
	if (l === undefined) throw new Error(`no jvm-spawned for ${hostId}`);
	return l;
}

/** Alive and not a zombie: the question `local-jvm.ts` and `e2e/play.spec.ts` both ask of `/proc`. */
function running(pid: number): boolean {
	try {
		return !readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z ');
	} catch {
		return false;
	}
}

afterEach(async () => {
	for (const h of hosts.splice(0)) h.stop();
	for (const p of pools.splice(0)) p.close();
	delete process.env.FAKE_BRIDGE_MODE;
	delete process.env.FAKE_BRIDGE_DEAF_STOP;
	await waitUntil(() => liveJvmCount() === 0, 'every child to exit', 10_000);
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('placement: matches share a JVM, up to perJvm each', () => {
	it('places matches into the warm JVM until it is full, routes each line to its own match, and keeps a JVM with room booted behind it', async () => {
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory(config, { log: (e) => poolLog.push(e) });
		pools.push(pool);
		await waitUntil(() => pool.room() === 'warm', 'the warm JVM', 10_000);
		const first = pool.jvms()[0]!.hostId;

		const [a, b] = [recorder(), recorder()];
		const hostA = track(pool('m-000000000001', SPEC, a));
		const hostB = track(pool('m-000000000002', SPEC, b));
		await waitUntil(() => ready(a) && ready(b), 'both ready', 10_000);
		expect([a, b].map((r) => r.logs.find((l) => l.evt === 'match-placed')?.hostId)).toEqual([first, first]);
		// Full at perJvm = 2: another JVM was launched behind it.
		await waitUntil(() => pool.room() === 'warm' && pool.jvms().length === 2, 'the next warm JVM', 10_000);
		expect(liveJvmCount()).toBe(2);

		// Each command reaches its own match, and each answer comes back to it alone.
		hostA.send({ t: 'act', seat: 0, frame: { kind: 'act', method: 'selectButtonOk' } as never });
		await waitUntil(() => a.lines.some((l) => l.t === 'rejected' && l.message === 'echo'), "A's echo", 10_000);
		await new Promise((r) => setTimeout(r, 100));
		expect(b.lines.map((l) => l.t)).toEqual(['ready']);
		expect(poolLog.filter((l) => l.evt === 'bridge-wrong-match' || l.evt === 'bridge-noise')).toEqual([]);

		// A match's exit is its own `stopped`; the other plays on in the same JVM.
		hostB.stop();
		await waitUntil(() => b.exits.length > 0, "B's stop", 10_000);
		expect(b.exits).toEqual(['stopped']);
		expect(a.exits).toEqual([]);
		expect(pool.jvms().find((j) => j.hostId === first)?.matches).toEqual(['m-000000000001']);
		expect(readJvmRecord(join(config.workDir, first))?.matches.map((m) => m.matchId)).toEqual(['m-000000000001']);
	});

	it('places into a JVM still booting rather than launching a second, and says so through room()', async () => {
		const pool = jvmHostFactory(config, { log: () => undefined });
		pools.push(pool);
		await pool.orphans();
		expect(pool.room()).toBe('booting');
		expect(pool.booting()).toBe(1);
		const events = recorder();
		track(pool('m-000000000003', SPEC, events));
		await waitUntil(() => ready(events), 'ready', 10_000);
		expect(events.logs.find((l) => l.evt === 'match-placed')).toMatchObject({ warm: false, matches: 1 });
		expect(liveJvmCount()).toBe(1);
	});

	it('with no warm JVM wanted, a match launches its own, and the JVM is retired when its last match ends', async () => {
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory(config, { warm: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		expect(pool.room()).toBe('none');
		const events = recorder();
		const host = pool('m-000000000004', SPEC, events);
		await waitUntil(() => ready(events), 'ready', 10_000);
		expect(liveJvmCount()).toBe(1);
		host.stop();
		await waitUntil(() => liveJvmCount() === 0, 'the empty JVM to be retired', 10_000);
		expect(events.exits).toEqual(['stopped']);
		expect(poolLog.find((l) => l.evt === 'jvm-retired')?.why).toBe('no match left, and no JVM is kept warm');
		// Asked to go, and went: a clean end, so its directory is gone.
		expect(poolLog.some((l) => l.evt === 'run-dir-removed')).toBe(true);
	});

	it('refuses a match when every JVM is full at maxJvms, and leaves nothing behind', async () => {
		const pool = jvmHostFactory({ ...config, perJvm: 1 }, { maxJvms: 1, log: () => undefined });
		pools.push(pool);
		const events = recorder();
		track(pool('m-000000000005', SPEC, events));
		await waitUntil(() => ready(events), 'ready', 10_000);
		expect(pool.room()).toBe('none');
		expect(() => pool('m-000000000006', SPEC, recorder())).toThrow(/every Forge JVM is full \(1 of 1, 1 matches each\)/);
		expect(liveJvmCount()).toBe(1);
	});

	it('a start the bridge refuses ends that match alone, with the bridge\'s words', async () => {
		process.env.FAKE_BRIDGE_MODE = 'refuse';
		const pool = jvmHostFactory(config, { warm: false, log: () => undefined });
		pools.push(pool);
		const events = recorder();
		pool('m-000000000007', SPEC, events);
		await waitUntil(() => events.exits.length > 0, 'the refusal', 10_000);
		expect(events.lines).toEqual([{ t: 'fatal', message: 'Forge refused the match: java.lang.IllegalArgumentException: no deck' }]);
		expect(events.exits).toEqual(['Forge failed: Forge refused the match: java.lang.IllegalArgumentException: no deck']);
	});

	it("an AI cutoff is the pool's: handed to onCutoff with its match (or none), logged, never forwarded or kept in a stream", async () => {
		const poolLog: Record<string, unknown>[] = [];
		const cutoffs: AiCutoff[] = [];
		const pool = jvmHostFactory(config, { warm: false, log: (e) => poolLog.push(e), onCutoff: (c) => cutoffs.push(c) });
		pools.push(pool);
		const [a, b] = [recorder(), recorder()];
		const hostA = track(pool('m-00000000000c', SPEC, a));
		track(pool('m-00000000000d', SPEC, b));
		await waitUntil(() => ready(a) && ready(b), 'both ready', 10_000);
		const jvm = pool.jvms()[0]!.hostId;

		hostA.send({ t: 'act', seat: 0, frame: { kind: 'act', method: 'cutoff' } as never });
		await waitUntil(() => cutoffs.length === 2, 'both cutoffs', 10_000);
		expect(cutoffs).toEqual([
			{ hostId: jvm, matchId: 'm-00000000000c', where: 'AiController.chooseSpellAbilityToPlayFromList' },
			{ hostId: jvm, matchId: null, where: null },
		]);
		expect(a.logs.filter((l) => l.evt === 'ai-cutoff')).toEqual([{ evt: 'ai-cutoff', id: jvm, matchId: 'm-00000000000c', where: 'AiController.chooseSpellAbilityToPlayFromList' }]);
		expect(poolLog.filter((l) => l.evt === 'ai-cutoff')).toEqual([{ evt: 'ai-cutoff', id: jvm, matchId: null, where: null }]);
		expect([...a.lines, ...b.lines].map((l) => l.t)).toEqual(['ready', 'ready']);
		expect(readFileSync(streamFile(join(config.workDir, jvm), 'm-00000000000c'), 'utf8')).not.toContain('"t":"cutoff"');
		expect(poolLog.filter((l) => l.evt === 'bridge-wrong-match' || l.evt === 'bridge-noise' || l.evt === 'bridge-host-line')).toEqual([]);
	});

	it('a match whose stop is never answered is let go after matchStopMs; its JVM keeps its other matches', async () => {
		expect(MATCH_STOP_MS).toBeGreaterThan(10_000);
		process.env.FAKE_BRIDGE_DEAF_STOP = '1';
		const pool = jvmHostFactory(config, { warm: false, matchStopMs: 300, log: () => undefined });
		pools.push(pool);
		const [a, b] = [recorder(), recorder()];
		const host = pool('m-000000000008', SPEC, a);
		track(pool('m-000000000009', SPEC, b));
		await waitUntil(() => ready(a) && ready(b), 'ready', 10_000);
		host.stop();
		await new Promise((r) => setTimeout(r, 100));
		expect(a.exits).toEqual([]);
		await waitUntil(() => a.exits.length > 0, 'the stop to be given up on', 10_000);
		expect(a.exits).toEqual(['stopped']);
		expect(a.logs.find((l) => l.evt === 'match-stop-unanswered')).toMatchObject({ matchId: 'm-000000000008', afterMs: 300 });
		expect(pool.jvms()[0]?.matches).toEqual(['m-000000000009']);
		expect(b.exits).toEqual([]);
		pool.reapOnExit();
	});
});

describe('a JVM that dies fails every match on it', () => {
	it("SIGKILLed: every match on it exits with the JVM's reason, and the death is logged as a lost JVM", async () => {
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory(config, { warm: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		const [a, b] = [recorder(), recorder()];
		pool('m-000000000011', SPEC, a);
		pool('m-000000000012', SPEC, b);
		await waitUntil(() => ready(a) && ready(b), 'both ready', 10_000);
		const hostId = pool.jvms()[0]!.hostId;
		process.kill(spawned(poolLog, hostId).pid, 'SIGKILL');
		await waitUntil(() => a.exits.length > 0 && b.exits.length > 0, 'both exits', 10_000);
		for (const r of [a, b]) expect(r.exits[0]).toMatch(/^the JVM exited \(code null, signal SIGKILL\); see .+bridge\.stderr\.txt$/);
		expect(poolLog.find((l) => l.evt === 'jvm-lost')).toMatchObject({ level: 'error', id: hostId, matches: ['m-000000000011', 'm-000000000012'] });
		// A crash: the record stays, pruned, with every match's decks in its jvm.json.
		const run = spawned(poolLog, hostId).run;
		await waitUntil(() => existsSync(join(run, 'crash.json')), 'the crash record', 10_000);
		expect(readdirSync(run).sort()).toEqual([...CRASH_RECORD_FILES].sort());
		expect(readJvmRecord(run)?.matches.map((m) => m.matchId)).toEqual(['m-000000000011', 'm-000000000012']);
		expect(readFileSync(join(run, 'bridge.stderr.txt'), 'utf8')).toMatch(/^fake-bridge stderr: --host h-/);
		expect(existsSync(RES_MARKER)).toBe(true);
	});

	it(`JVMs that die booting are retried, and after ${WARM_MAX_FAILURES} in a row none is kept warm; a match still launches its own`, async () => {
		process.env.FAKE_BRIDGE_MODE = 'die';
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory(config, { warmRetryMs: 20, log: (e) => poolLog.push(e) });
		pools.push(pool);
		await waitUntil(() => poolLog.some((l) => l.evt === 'warm-disabled'), 'the pool to give up', 10_000);
		expect(poolLog.filter((l) => l.evt === 'jvm-boot-failed')).toHaveLength(WARM_MAX_FAILURES);
		expect(pool.room()).toBe('none');

		delete process.env.FAKE_BRIDGE_MODE;
		const events = recorder();
		track(pool('m-000000000013', SPEC, events));
		await waitUntil(() => ready(events), 'ready', 10_000);
	});
});

// hosting-test-plan H2/C2: a SIGSTOPped bridge kept its match `running` for 3+ minutes.
describe('liveness: a JVM that stops saying anything is killed, and every match on it told why', () => {
	afterEach(() => {
		delete process.env.FAKE_BRIDGE_ALIVE_MS;
	});

	it('a JVM that keeps saying alive is left alone; the same JVM SIGSTOPped is killed within the window, through the exit path', async () => {
		process.env.FAKE_BRIDGE_ALIVE_MS = '100';
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, unresponsiveMs: 1500 }, { warm: false, sweep: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		const [a, b] = [recorder(), recorder()];
		pool('m-0000000000f1', SPEC, a);
		pool('m-0000000000f2', SPEC, b);
		await waitUntil(() => ready(a) && ready(b), 'ready', 10_000);
		const hostId = pool.jvms()[0]!.hostId;
		await new Promise((r) => setTimeout(r, 2500));
		expect(a.exits).toEqual([]);
		// Liveness is never a match's line, never kept for a replay, and never noise.
		expect(a.lines.map((l) => l.t)).toEqual(['ready']);
		expect(readFileSync(streamFile(join(config.workDir, hostId), 'm-0000000000f1'), 'utf8')).not.toContain('alive');
		expect(poolLog.filter((l) => l.evt === 'bridge-noise' || l.evt === 'bridge-wrong-match' || l.evt === 'bridge-host-line')).toEqual([]);

		const { pid, run } = spawned(poolLog, hostId);
		process.kill(pid, 'SIGSTOP');
		await waitUntil(() => a.exits.length > 0 && b.exits.length > 0, 'the stopped JVM to be failed', 10_000);
		for (const r of [a, b]) expect(r.exits[0]).toMatch(/^the JVM stopped answering \(nothing from it for \d+ s\), so it was killed$/);
		const unresponsive = poolLog.find((l) => l.evt === 'jvm-unresponsive');
		expect(unresponsive).toMatchObject({ id: hostId, matches: ['m-0000000000f1', 'm-0000000000f2'] });
		// The window is the pool's, on its own clock: killed once the silence reaches `unresponsiveMs`, at
		// a check, and a check more than three periods late restarts the silence instead (`host.ts`'s
		// `watchLiveness`: this process stalled, not the JVM). Timed from here, a runner stalled past
		// that guard read the kill as late though every bound was met.
		expect(unresponsive?.silentMs).toBeGreaterThanOrEqual(1500);
		expect(unresponsive?.silentMs).toBeLessThan(1500 + 3 * LIVENESS_CHECK_MS);
		expect(liveJvmCount()).toBe(0);
		// Killed without being asked to go: a crash, so its record is kept like any other.
		expect(existsSync(join(run, 'crash.json'))).toBe(true);
		// Its own windows add to 7 s past the boot (2.5 s alive, then up to 1.5 s + 3 checks to be
		// failed), past vitest's 5 s default: a loaded host timed it out with every bound still met.
	}, 20_000);
});

describe('the JVM\'s flags', () => {
	// hosting-test-plan H7 (a JVM out of heap never exited) and H3 (Forge dropped its own loopback
	// clients after a 45 s pause and the match never moved again).
	it('launches every bridge JVM to exit on OutOfMemoryError, with Forge\'s client timeout far past any pause and a heap cap, before the operator\'s own flags', async () => {
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, xmxMb: 3072, jvmOpts: ['-Dforge.net.heartbeatTimeout=2', '-Xmx4g'] }, { warm: false, sweep: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		const events = recorder();
		track(pool('m-0000000000f7', SPEC, events));
		await waitUntil(() => ready(events), 'ready', 10_000);
		const { run } = spawned(poolLog, pool.jvms()[0]!.hostId);
		const argv = readFileSync(join(run, 'bridge.stderr.txt'), 'utf8').split('\n').find((l) => l.startsWith('fake-java argv: ')) ?? '';
		expect(argv).toContain(' -XX:+ExitOnOutOfMemoryError ');
		// An idle JVM's heap shrinks back to its live set, which stays paged in.
		expect(argv).toMatch(/ -XX:G1PeriodicGCInterval=[1-9]\d* /);
		const timeouts = [...argv.matchAll(/-Dforge\.net\.heartbeatTimeout=(\d+)/g)].map((m) => Number(m[1]));
		// Ours first and far past UNRESPONSIVE_MS (which ends a stopped JVM long before); a later flag of the operator's wins.
		expect(timeouts).toEqual([86_400, 2]);
		expect([...argv.matchAll(/-Xmx(\w+)/g)].map((m) => m[1])).toEqual(['3072m', '4g']);
		expect(argv).toMatch(/ --host h-[0-9a-f]{12}$/);
		expect(BRIDGE_JVM_FLAGS).toContain('-XX:+ExitOnOutOfMemoryError');
	});
});

describe('the bridge is compiled once per version, not in every JVM', () => {
	// A JDK's bin/: a `java` nobody runs here, and a `javac` that does what the
	// real one is asked to — write `<main>.class` into `-d`, `<main>` being
	// whatever source file it was actually handed (the last argument, same
	// position `-sourcepath`'s dir is NOT — this fixture is used with more than
	// one bridge source to prove two mains get their own cache directory) —
	// and counts its runs.
	function fixture(javac: 'works' | 'fails' | 'absent') {
		const root = mkdtempSync(join(scratch, 'bridge-'));
		const bin = join(root, 'bin');
		mkdirSync(bin);
		writeFileSync(join(bin, 'java'), '#!/bin/sh\n');
		const runs = join(root, 'javac-runs');
		if (javac !== 'absent') {
			const body =
				javac === 'works'
					? `echo run >> "${runs}"\nwhile [ "$1" != "-d" ]; do shift; done\ndir="$2"\nfor a in "$@"; do src="$a"; done\nname=$(basename "$src" .java)\necho compiled > "$dir/$name.class"\n`
					: `echo run >> "${runs}"\necho "Bridge.java:1: error: not a statement" >&2\nexit 1\n`;
			writeFileSync(join(bin, 'javac'), `#!/bin/sh\n${body}`);
			chmodSync(join(bin, 'javac'), 0o755);
		}
		const bridgeSource = join(root, 'Bridge.java');
		writeFileSync(bridgeSource, 'class Bridge {}');
		const jar = join(root, 'forge.jar');
		writeFileSync(jar, 'jar');
		const logs: Record<string, unknown>[] = [];
		const cfg: JvmHostConfig = { ...config, java: join(bin, 'java'), jar, bridgeSource, bridgeCache: join(root, 'cache') };
		const javacRuns = (): number => (existsSync(runs) ? readFileSync(runs, 'utf8').trim().split('\n').length : 0);
		return { cfg, logs, javacRuns, launch: () => bridgeLaunch(cfg, (e) => logs.push(e)) };
	}

	it('compiles on the first launch and launches the classes from then on', () => {
		const f = fixture('works');
		const first = f.launch();
		const [dir] = readdirSync(f.cfg.bridgeCache);
		expect(first.args).toEqual(['-cp', `${join(f.cfg.bridgeCache, dir as string)}:${f.cfg.jar}`, 'Bridge']);
		expect(f.logs.map((l) => l.evt)).toEqual(['bridge-compiled']);
		expect(f.launch()).toEqual(first);
		expect(f.javacRuns()).toBe(1);
		// Nothing half-made is left beside it.
		expect(readdirSync(f.cfg.bridgeCache)).toEqual([dir]);
	});

	it('an edited bridge is a different version: compiled again, into its own directory', () => {
		const f = fixture('works');
		const before = f.launch();
		writeFileSync(f.cfg.bridgeSource, 'class Bridge { int edited; }');
		const after = f.launch();
		expect(after.args[1]).not.toBe(before.args[1]);
		expect(f.javacRuns()).toBe(2);
	});

	/**
	 * `-sourcepath` (the flag this JVM's fake javac is handed, same as the real
	 * one) lets `javac` pull in ANY `.java` file beside the one named on the
	 * command line — `PoolService.java` referencing `PlayBridge.forgeCardName`
	 * is exactly this. So the version has to cover every sibling, not just the
	 * one file `bridgeLaunch` was asked to compile: an edit to a sibling that is
	 * actually referenced, with the referencing file unchanged, must still be a
	 * different compile — otherwise the cache would keep serving a stale class
	 * for the referenced file under the referencing file's unchanged key.
	 */
	it("an edited SIBLING .java changes the key too, even though Bridge.java itself did not change", () => {
		const f = fixture('works');
		const sibling = join(dirname(f.cfg.bridgeSource), 'Sibling.java');
		writeFileSync(sibling, 'class Sibling {}');
		const before = f.launch();
		writeFileSync(sibling, 'class Sibling { int edited; }');
		const after = f.launch();
		expect(after.args[1]).not.toBe(before.args[1]);
		expect(f.javacRuns()).toBe(2);
	});

	/**
	 * Two mains sharing a directory would let a reader that finds ITS main's
	 * class already there be looking at a directory another process is still
	 * mid-write on for the OTHER main (the bug a bare `cpSync` merge — tried
	 * and reverted — would have reintroduced on the exact path a match
	 * launches through). Each main gets its own directory instead, even when
	 * every `.java` file beside them (so `bridgeVersion`) is identical.
	 */
	it('PlayBridge and PoolService (two different mains, same siblings) get their own cache directories', () => {
		const f = fixture('works');
		const other = join(dirname(f.cfg.bridgeSource), 'Other.java');
		writeFileSync(other, 'class Other {}');
		const bridge = f.launch();
		const otherLaunch = bridgeLaunch({ ...f.cfg, bridgeSource: other }, (e) => f.logs.push(e));
		expect(otherLaunch.args).toEqual(['-cp', otherLaunch.args[1], 'Other']);
		expect(otherLaunch.args[1]).not.toBe(bridge.args[1]);
		// Both directories exist at once, each with only its own main's class —
		// never one main's directory missing or half-holding the other's.
		expect(readdirSync(f.cfg.bridgeCache)).toHaveLength(2);
	});

	it("a compile that fails is refused with javac's own words, and nothing is source-launched", () => {
		const f = fixture('fails');
		expect(() => f.launch()).toThrow(/not a statement/);
		expect(f.logs).toHaveLength(1);
		expect(f.logs[0]).toMatchObject({ evt: 'bridge-compile-failed' });
		expect(f.logs[0]?.error).toContain('not a statement');
		expect(readdirSync(f.cfg.bridgeCache)).toEqual([]);
	});

	it('no javac beside java is refused before anything is attempted', () => {
		const f = fixture('absent');
		expect(() => f.launch()).toThrow(/no javac/);
		expect(f.logs).toEqual([expect.objectContaining({ evt: 'bridge-compile-failed', error: expect.stringContaining('no javac') })]);
		expect(f.javacRuns()).toBe(0);
		expect(existsSync(f.cfg.bridgeCache)).toBe(false);
	});

	it('a launch that cannot compile its bridge fails as a JVM that could not be started, and the pool throws nothing of its own', async () => {
		const f = fixture('absent');
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory(f.cfg, { warm: true, sweep: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		await waitUntil(() => poolLog.some((l) => l.evt === 'jvm-launch-failed'), 'the warm launch to fail', 10_000);
		expect(poolLog.find((l) => l.evt === 'jvm-launch-failed')?.error).toMatch(/^the JVM could not be started: the bridge does not compile: no javac/);
		expect(() => pool('m-0000000000c1', SPEC, recorder())).toThrow(/^the JVM could not be started: the bridge does not compile: no javac/);
		expect(pool.jvms()).toEqual([]);
		expect(poolLog.filter((l) => l.evt === 'jvm-spawned')).toEqual([]);
	});

	it('a version nobody has launched for BRIDGE_CACHE_MAX_AGE_MS goes when the next one is compiled; a recent one stays', () => {
		const f = fixture('works');
		const old = f.launch().args[1]?.split(':')[0] as string;
		writeFileSync(f.cfg.bridgeSource, 'class Bridge { int recent; }');
		const recent = f.launch().args[1]?.split(':')[0] as string;
		const stale = new Date(Date.now() - BRIDGE_CACHE_MAX_AGE_MS - 60_000);
		utimesSync(old, stale, stale);
		writeFileSync(f.cfg.bridgeSource, 'class Bridge { int newest; }');
		const newest = f.launch().args[1]?.split(':')[0] as string;
		expect(existsSync(old)).toBe(false);
		expect(existsSync(recent)).toBe(true);
		expect(existsSync(newest)).toBe(true);
	});
});

describe('the run directory', () => {
	it("a retired JVM's directory is gone — and Forge's res behind its symlink is untouched — with what the bridge said about itself logged first", async () => {
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory(config, { warm: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		const events = recorder();
		const host = pool('m-000000000021', SPEC, events);
		await waitUntil(() => ready(events), 'ready', 10_000);
		const hostId = pool.jvms()[0]!.hostId;
		const { run } = spawned(poolLog, hostId);
		expect(readLaunchRecord(run)).toMatchObject({ hostId, pid: spawned(poolLog, hostId).pid });
		appendFileSync(join(run, 'bridge.stderr.txt'), '[bridge] showPromptMessage: parts could not be read (java.lang.NullPointerException); the prompt goes without it\n');

		host.stop();
		await waitUntil(() => poolLog.some((l) => l.evt === 'run-dir-removed'), 'the run dir to be settled', 10_000);
		expect(poolLog.find((l) => l.evt === 'bridge-diagnostics')).toMatchObject({
			id: hostId,
			lines: [{ line: '[bridge] showPromptMessage: parts could not be read (java.lang.NullPointerException); the prompt goes without it', count: 1 }],
		});
		expect(existsSync(run)).toBe(false);
		expect(existsSync(RES_MARKER)).toBe(true);
	});

	it('close() retires the idle warm JVM and leaves nothing behind', async () => {
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory(config, { log: (e) => poolLog.push(e) });
		await waitUntil(() => pool.room() === 'warm', 'the warm JVM', 10_000);
		const { run } = spawned(poolLog, pool.jvms()[0]!.hostId);
		pool.close();
		await waitUntil(() => poolLog.some((l) => l.evt === 'run-dir-removed'), 'its dir to be settled', 10_000);
		expect(existsSync(run)).toBe(false);
	});

	it('an idle JVM is retired after idleMs when another has room, but the last one with room stays warm', async () => {
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, perJvm: 1 }, { idleMs: 200, log: (e) => poolLog.push(e) });
		pools.push(pool);
		const events = recorder();
		const host = pool('m-000000000022', SPEC, events);
		await waitUntil(() => ready(events) && pool.room() === 'warm', 'the match and a warm JVM behind it', 10_000);
		expect(pool.jvms()).toHaveLength(2);
		host.stop();
		// Its JVM is empty and the warm one has room: one of the two goes, the other stays.
		await waitUntil(() => poolLog.some((l) => l.evt === 'jvm-retired'), 'an idle JVM to be retired', 10_000);
		await new Promise((r) => setTimeout(r, 600));
		expect(pool.jvms()).toHaveLength(1);
		expect(pool.room()).toBe('warm');
	});
});

describe('bridgeDiagnostics', () => {
	it('keeps every [bridge] line and each throwable with its first frame, once each with a count, in first-seen order', () => {
		const stderr = [
			'Read cards: 33752 files',
			'[bridge] askSource: could not read the running replacements (java.util.ConcurrentModificationException)',
			'java.util.ConcurrentModificationException',
			'\tat java.base/java.util.ArrayList$Itr.next(ArrayList.java:1095)',
			'\tat forge.game.zone.MagicStack.iterator(MagicStack.java:1)',
			'[bridge] askSource: could not read the running replacements (java.util.ConcurrentModificationException)',
			'Exception in thread "seat-0-ui" java.lang.NullPointerException: Cannot invoke "x"',
			'\tat forge.player.PlayerControllerHuman.confirm(PlayerControllerHuman.java:12)',
			'an ordinary line',
		].join('\n');
		expect(bridgeDiagnostics(stderr)).toEqual([
			{ line: '[bridge] askSource: could not read the running replacements (java.util.ConcurrentModificationException)', count: 2 },
			{ line: 'java.util.ConcurrentModificationException at java.base/java.util.ArrayList$Itr.next(ArrayList.java:1095)', count: 1 },
			{ line: 'Exception in thread "seat-0-ui" java.lang.NullPointerException: Cannot invoke "x" at forge.player.PlayerControllerHuman.confirm(PlayerControllerHuman.java:12)', count: 1 },
		]);
	});

	it('keeps a bounded number of distinct lines, still counting the ones it kept', () => {
		const stderr = Array.from({ length: 100 }, (_, i) => `[bridge] read ${i % 60} failed`).join('\n');
		const kept = bridgeDiagnostics(stderr);
		expect(kept).toHaveLength(40);
		expect(kept[0]).toEqual({ line: '[bridge] read 0 failed', count: 2 });
	});
});

describe('the boot sweep — against a fixture work dir, never the real one', () => {
	const DAY = 24 * 60 * 60 * 1000;

	/** A run dir as `stageRunDir` leaves one, dated `ageMs` ago. */
	function staged(root: string, name: string, ageMs: number, crashAt?: number): string {
		const dir = join(root, name);
		mkdirSync(join(dir, 'user', 'decks'), { recursive: true });
		symlinkSync(config.res, join(dir, 'res'));
		writeFileSync(join(dir, 'bridge.stderr.txt'), `stderr of ${name}\n`);
		if (crashAt !== undefined) writeFileSync(join(dir, 'crash.json'), JSON.stringify({ id: name, at: new Date(crashAt).toISOString() }));
		const t = new Date(Date.now() - ageMs);
		utimesSync(dir, t, t);
		return dir;
	}

	/** A live run dir: a process standing in it, and `file` naming `pid` (that process, unless patched). */
	async function squatted(root: string, name: string, file: string, record: (pid: number) => Record<string, unknown>): Promise<{ dir: string; pid: number; kill(): void }> {
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true });
		const squatter = spawn('sleep', ['30'], { cwd: dir, stdio: 'ignore' });
		await waitUntil(() => squatter.pid !== undefined, 'the squatter', 10_000);
		const pid = squatter.pid as number;
		writeFileSync(join(dir, file), JSON.stringify(record(pid)));
		return { dir, pid, kill: () => squatter.kill('SIGKILL') };
	}

	it('removes dead run dirs, and spares a live one, a fresh one, crash records within the bound, and anything not ours', async () => {
		const root = mkdtempSync(join(scratch, 'sweep-'));
		const now = Date.now();
		const dead = staged(root, 'h-aaaaaaaaaaaa', DAY);
		const live = staged(root, 'h-cccccccccccc', DAY);
		const fresh = staged(root, 'h-dddddddddddd', 0);
		const crash = staged(root, 'h-eeeeeeeeeeee', DAY, now - DAY);
		const stale = staged(root, 'h-ffffffffffff', 8 * DAY, now - 8 * DAY);
		const notOurs = join(root, 'keep-me');
		mkdirSync(notOurs);
		utimesSync(notOurs, new Date(now - DAY), new Date(now - DAY));
		const notADir = join(root, 'h-0123456789ab');
		writeFileSync(notADir, 'a file with a run-dir name');

		// A real process standing in the live dir, as a JVM stands in its run dir.
		const squatter = spawn('sleep', ['30'], { cwd: live, stdio: 'ignore' });
		await waitUntil(() => squatter.pid !== undefined, 'the squatter', 10_000);
		try {
			const swept = sweepRunDirs(root, now);
			expect(swept.skipped).toBeUndefined();
			expect(swept.removed.sort()).toEqual(['h-aaaaaaaaaaaa']);
			expect(swept.live).toEqual(['h-cccccccccccc']);
			// Standing there, but with no launch record naming it: spared, not claimed.
			expect(swept.running).toEqual([]);
			expect(swept.fresh).toEqual(['h-dddddddddddd']);
			expect(swept.crashes).toEqual({ kept: ['h-eeeeeeeeeeee'], removed: ['h-ffffffffffff'] });
		} finally {
			squatter.kill('SIGKILL');
		}
		expect([dead, stale].map(existsSync)).toEqual([false, false]);
		expect([live, fresh, crash, notOurs, notADir].map(existsSync)).toEqual([true, true, true, true, true]);
		expect(readFileSync(join(crash, 'bridge.stderr.txt'), 'utf8')).toBe('stderr of h-eeeeeeeeeeee\n');
		expect(existsSync(RES_MARKER)).toBe(true);
	});

	it(`keeps the newest ${CRASH_RECORDS_KEPT} crash records and removes the rest`, () => {
		const root = mkdtempSync(join(scratch, 'sweep-'));
		const now = Date.now();
		const names = Array.from({ length: CRASH_RECORDS_KEPT + 2 }, (_, i) => `h-${i.toString(16).padStart(12, '0')}`);
		// h-…00 is the newest; the last two are the oldest, still inside the age bound.
		names.forEach((n, i) => staged(root, n, DAY, now - (i + 1) * (CRASH_RECORD_MAX_AGE_MS / 100)));
		const swept = sweepRunDirs(root, now);
		expect(swept.crashes.kept).toEqual(names.slice(0, CRASH_RECORDS_KEPT));
		expect(swept.crashes.removed).toEqual(names.slice(CRASH_RECORDS_KEPT));
		expect(readdirSync(root).sort()).toEqual(names.slice(0, CRASH_RECORDS_KEPT));
	});

	it('runs when the pool is made, and logs what it did', () => {
		const root = mkdtempSync(join(scratch, 'sweep-'));
		const dead = staged(root, 'h-aaaaaaaaaaaa', DAY);
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, workDir: root }, { warm: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		expect(existsSync(dead)).toBe(false);
		expect(poolLog.find((l) => l.evt === 'run-dirs-swept')).toMatchObject({ workDir: root, removed: 1, live: [], fresh: [] });
	});

	it('finds a live JVM of ours by the pid its launch record names', async () => {
		const root = mkdtempSync(join(scratch, 'ident-'));
		const s = await squatted(root, 'h-00000000c001', LAUNCH_RECORD_FILE, (pid) => ({ hostId: 'h-00000000c001', pid, startedAt: new Date().toISOString() }));
		try {
			const swept = sweepRunDirs(root);
			expect(swept.live).toEqual(['h-00000000c001']);
			expect(swept.running).toMatchObject([{ hostId: 'h-00000000c001', pid: s.pid }]);
			expect(existsSync(s.dir)).toBe(true);
		} finally {
			s.kill();
		}
	});

	it("leaves a live directory alone when its record names a DIFFERENT process — it may be another server's", async () => {
		const root = mkdtempSync(join(scratch, 'ident-'));
		const s = await squatted(root, 'h-00000000c004', LAUNCH_RECORD_FILE, () => ({ hostId: 'h-00000000c004', pid: 999_999_999 }));
		try {
			const swept = sweepRunDirs(root);
			expect(swept.live).toEqual(['h-00000000c004']);
			expect(swept.running).toEqual([]);
			expect(existsSync(s.dir)).toBe(true);
		} finally {
			s.kill();
		}
	});
});

/* ── A match that outlives its server (Wave 22 §E) ───────────────────── */

describe('a JVM that outlives the process that started it', () => {
	/** `tsx`, because `host.ts` uses parameter properties and node cannot strip those. */
	const TSX_CLI = createRequire(import.meta.url).resolve('tsx/cli');
	const HOST = pathToFileURL(createRequire(import.meta.url).resolve('@hadoku/game-server/play/host')).href;

	/**
	 * A whole other server, in its own process: it starts two matches in one JVM, waits for both
	 * `ready`s, and then DIES without stopping them — the shape of a `pm2 restart` with no handler,
	 * or of a SIGKILL. What it leaves behind is the only thing the next process gets: a run
	 * directory, two fifos, `launch.json`, `jvm.json`, a stream per match, and a JVM still running.
	 */
	const maker = join(scratch, 'other-server.mts');
	writeFileSync(
		maker,
		[
			`import { jvmHostFactory } from ${JSON.stringify(HOST)};`,
			'const args = JSON.parse(process.argv[2]);',
			'const pool = jvmHostFactory(args.config, { warm: false, sweep: false, log: () => undefined });',
			'let readies = 0;',
			'for (const matchId of args.matchIds) {',
			'  const host = pool(matchId, args.spec, {',
			"    line: (l) => { if (l.t === 'ready' && ++readies === args.matchIds.length) { process.stdout.write('READY\\n'); setTimeout(() => process.exit(0), 50); } },",
			'    exit: () => undefined,',
			'    log: () => undefined,',
			'  });',
			"  host.remember({ epoch: `${matchId}:1`, owners: ['p-alice', 'p-bob'] });",
			'}',
			'',
		].join('\n'),
	);

	/** Run that other server to completion. Returns the work dir it left behind and its JVM. */
	async function otherServer(matchIds: string[]): Promise<{ workDir: string; hostId: string; pid: number }> {
		const workDir = mkdtempSync(join(scratch, 'outlive-'));
		const child = spawn(process.execPath, [TSX_CLI, maker, JSON.stringify({ config: { ...config, workDir }, matchIds, spec: SPEC })], {
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let out = '';
		let err = '';
		child.stdout.on('data', (d: Buffer) => (out += d.toString()));
		child.stderr.on('data', (d: Buffer) => (err += d.toString()));
		const code = await new Promise<number | null>((done) => child.on('exit', (c) => done(c)));
		if (code !== 0 || !out.includes('READY')) throw new Error(`the other server did not reach ready (code ${code}): ${err || out}`);
		const hostId = readdirSync(workDir).find((d) => d.startsWith('h-')) as string;
		const pid = readLaunchRecord(join(workDir, hostId))?.pid as number;
		strays.push(pid);
		return { workDir, hostId, pid };
	}

	const strays: number[] = [];
	afterEach(() => {
		for (const pid of strays.splice(0)) {
			try {
				process.kill(pid, 'SIGKILL');
			} catch {
				// Already gone, which is what we wanted.
			}
		}
	});

	it('is still running after that process is gone, and names itself and every match on it on disk', async () => {
		const { workDir, hostId, pid } = await otherServer(['m-0000000000a1', 'm-0000000000a2']);
		expect(running(pid)).toBe(true);
		expect(readlinkSync(`/proc/${pid}/cwd`)).toBe(join(workDir, hostId));
		const record = readJvmRecord(join(workDir, hostId));
		expect(record).toMatchObject({
			hostId,
			matches: [
				{ matchId: 'm-0000000000a1', epoch: 'm-0000000000a1:1', owners: ['p-alice', 'p-bob'], spec: SPEC },
				{ matchId: 'm-0000000000a2', epoch: 'm-0000000000a2:1', owners: ['p-alice', 'p-bob'], spec: SPEC },
			],
		});
		// And everything a replay needs is beside it, one stream per match.
		expect(readFileSync(streamFile(join(workDir, hostId), 'm-0000000000a1'), 'utf8')).toContain('"ready"');
	}, 30_000);

	it('is taken back by the next pool: every match on it offered, replayed into its new match, and still answering what we send', async () => {
		const { workDir, hostId } = await otherServer(['m-0000000000a3', 'm-0000000000a4']);
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, workDir }, { warm: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		expect(poolLog.find((l) => l.evt === 'run-dirs-swept')).toMatchObject({ live: [hostId], running: [hostId], removed: 0 });
		const offered = await pool.orphans();
		expect(offered.map((o) => [o.matchId, o.hostId, o.epoch])).toEqual([
			['m-0000000000a3', hostId, 'm-0000000000a3:1'],
			['m-0000000000a4', hostId, 'm-0000000000a4:1'],
		]);

		const [a, b] = [recorder(), recorder()];
		const hostA = track(pool.attach(offered[0]!, a));
		track(pool.attach(offered[1]!, b));
		// The replay handed each new match what the dead server had read for it.
		expect(a.lines.map((l) => l.t)).toEqual(['ready']);
		expect(a.logs.find((l) => l.evt === 'match-resumed')).toMatchObject({ matchId: 'm-0000000000a3', hostId, replayed: 1 });
		expect(() => pool.attach(offered[0]!, recorder())).toThrow(/no orphan match m-0000000000a3/);

		// And the transport works in the other direction too, over the re-opened fifos, to that match alone.
		hostA.send({ t: 'act', seat: 0, frame: { kind: 'act', method: 'selectButtonOk' } });
		await waitUntil(() => a.lines.some((l) => l.t === 'rejected'), 'the echo from the re-attached JVM', 10_000);
		expect(a.lines.filter((l) => l.t === 'rejected')).toMatchObject([{ message: 'echo', command: 'act' }]);
		expect(b.lines.map((l) => l.t)).toEqual(['ready']);
		// Lines and commands keep going to each match's stream, so it survives the next restart too.
		expect(readFileSync(streamFile(join(workDir, hostId), 'm-0000000000a3'), 'utf8')).toContain('"echo"');
	}, 30_000);

	it('a JVM orphaned past ORPHAN_MAX_MS is retired at boot, not offered', async () => {
		const { workDir, hostId, pid } = await otherServer(['m-0000000000a5']);
		const record = readJvmRecord(join(workDir, hostId))!;
		writeFileSync(join(workDir, hostId, JVM_RECORD_FILE), JSON.stringify({ ...record, orphanedAt: new Date(Date.now() - ORPHAN_MAX_MS - 1).toISOString() }));
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, workDir }, { warm: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		expect(await pool.orphans()).toEqual([]);
		expect(poolLog.find((l) => l.evt === 'jvm-retired')?.why).toMatch(/past ORPHAN_MAX_MS$/);
		await waitUntil(() => !running(pid), 'the expired JVM to go', 10_000);
	}, 30_000);
});

describe('handing matches over on the way out', () => {
	it('lets go of a JVM without killing it, and a second pool takes every match on it back', async () => {
		const workDir = mkdtempSync(join(scratch, 'handover-'));
		const poolLog: Record<string, unknown>[] = [];
		const first = jvmHostFactory({ ...config, workDir }, { warm: false, log: (e) => poolLog.push(e) });
		pools.push(first);
		const [a, b] = [recorder(), recorder()];
		const hostA = first('m-0000000000b1', SPEC, a);
		first('m-0000000000b2', SPEC, b);
		await waitUntil(() => ready(a) && ready(b), 'ready', 10_000);
		hostA.send({ t: 'act', seat: 0, frame: { kind: 'act', method: 'selectButtonOk' } });
		await waitUntil(() => a.lines.some((l) => l.t === 'rejected'), 'the echo', 10_000);
		const hostId = first.jvms()[0]!.hostId;
		const { pid } = spawned(poolLog, hostId);

		expect(first.handOverAll()).toEqual(['m-0000000000b1', 'm-0000000000b2']);
		expect(liveJvmCount()).toBe(0);
		// Handed over, not stopped: it is still playing, and its record says when.
		expect(running(pid)).toBe(true);
		expect(readJvmRecord(join(workDir, hostId))?.orphanedAt).toEqual(expect.any(String));
		expect(poolLog.find((l) => l.evt === 'jvm-handed-over')).toMatchObject({ id: hostId, pid });

		const second = jvmHostFactory({ ...config, workDir }, { warm: false, log: () => undefined });
		pools.push(second);
		const back = await second.orphans();
		expect(back.map((o) => o.matchId)).toEqual(['m-0000000000b1', 'm-0000000000b2']);
		const resumed = recorder();
		track(second.attach(back[0]!, resumed));
		track(second.attach(back[1]!, recorder()));
		// The stream keeps each line as the bridge wrote it; the replay hands it over as it was handed live.
		expect(resumed.lines.map((l) => l.t)).toEqual(['ready', 'rejected']);
		expect(resumed.lines).toEqual(a.lines);
	}, SLOW_TIMEOUT);

	it('a pool that takes a JVM with room back boots no second one beside it', async () => {
		const workDir = mkdtempSync(join(scratch, 'handover-warm-'));
		const first = jvmHostFactory({ ...config, workDir }, { warm: false, log: () => undefined });
		pools.push(first);
		const events = recorder();
		first('m-0000000000b3', SPEC, events);
		await waitUntil(() => ready(events), 'ready', 10_000);
		first.handOverAll();

		const poolLog: Record<string, unknown>[] = [];
		const second = jvmHostFactory({ ...config, workDir }, { log: (e) => poolLog.push(e) });
		pools.push(second);
		const back = await second.orphans();
		track(second.attach(back[0]!, recorder()));
		expect(poolLog.filter((l) => l.evt === 'jvm-spawned')).toEqual([]);
		expect(second.room()).toBe('warm');
	}, SLOW_TIMEOUT);
});

/*
 * ── Going down: what must die before we do (Wave 22, lane U) ─────────────
 *
 * A JVM holding a handed-over match outlives its server on purpose. Everything else has to be
 * gone before the server is. Both halves are asserted off the SAME `reapOnExit()` call on the
 * SAME pool, so a pass cannot be a mix-up about which JVM is which.
 */
describe('going down: what must die before we do', () => {
	/**
	 * A stand-in for a bridge that will not go quietly — which, on a deploy's timescale, is what
	 * the real one measurably IS (lane U: `{"t":"stop"}` → gone in 9355 ms, SIGTERM 4322 ms,
	 * SIGKILL 0 ms, pm2 SIGKILLing the server after 1.6 s). It ignores every line and SIGTERM, so
	 * only an insisting shutdown ends it.
	 */
	const javaDeaf = join(scratch, 'java-deaf');
	writeFileSync(javaDeaf, `#!/bin/sh\nexec "${process.execPath}" -e 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'\n`);
	chmodSync(javaDeaf, 0o755);

	const strays: number[] = [];
	afterEach(() => {
		for (const pid of strays.splice(0)) {
			try {
				process.kill(pid, 'SIGKILL');
			} catch {
				// Already gone, which is what we wanted.
			}
		}
	});

	interface Deaf {
		host: MatchHost<BridgeCommand>;
		hostId: string;
		pid: number;
		run: string;
	}

	/** One match on a JVM of its own that answers nothing. It never says `ready`; it only exists. */
	async function deafMatch(pool: JvmHostFactory<BridgeLine, BridgeCommand>, poolLog: Record<string, unknown>[], matchId: string): Promise<Deaf> {
		const host = pool(matchId, SPEC, recorder());
		const hostId = pool.jvms().find((j) => j.matches.includes(matchId))!.hostId;
		const { pid, run } = spawned(poolLog, hostId);
		strays.push(pid);
		// `/bin/sh` execs into it, so wait until the process that holds the pid is the one
		// standing in the run dir — which is what the kill confirms against.
		await waitUntil(() => {
			try {
				return readlinkSync(`/proc/${pid}/cwd`) === run;
			} catch {
				return false;
			}
		}, `${matchId}'s JVM to be standing in its run dir`, 10_000);
		return { host, hostId, pid, run };
	}

	/**
	 * Exactly what `PlayHandle.shutdown` does, in its order: hand over the match that can outlive
	 * us, ask the one that cannot to stop, close — and then reap.
	 */
	async function shutdownWith(): Promise<{ handed: Deaf; ended: Deaf; reaped: ReapResult }> {
		const workDir = mkdtempSync(join(scratch, 'reap-'));
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, java: javaDeaf, workDir, perJvm: 1 }, { warm: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		const handed = await deafMatch(pool, poolLog, 'm-0000000000c2');
		const ended = await deafMatch(pool, poolLog, 'm-0000000000c1');
		handed.host.remember?.({ epoch: 'e-1', owners: ['p-alice', 'p-bob'] });
		expect(handed.host.handOver?.()).toBe(true);
		ended.host.stop();
		pool.close();
		// Asked, and still there: a polite stop is not a guarantee, which is the whole reason the
		// step below exists.
		expect(running(ended.pid)).toBe(true);
		return { handed, ended, reaped: pool.reapOnExit() };
	}

	it('a JVM with no handed-over match is gone once the shutdown path has run — asking is not enough', async () => {
		const { ended, reaped } = await shutdownWith();
		expect(reaped.killed).toEqual([ended.hostId]);
		expect(reaped.left).toEqual([]);
		expect(running(ended.pid)).toBe(false);
		// Asked to go and then killed: a clean end, so no successor is offered a finished game.
		expect(existsSync(ended.run)).toBe(false);
	}, SLOW_TIMEOUT);

	it('a JVM with a HANDED-OVER match is still alive after that same reap, standing in its run dir with its orphanedAt', async () => {
		const { handed, reaped } = await shutdownWith();
		expect(reaped.kept).toEqual([handed.hostId]);
		expect(running(handed.pid)).toBe(true);
		// Re-attachable, asked the way the sweep asks it.
		expect(readlinkSync(`/proc/${handed.pid}/cwd`)).toBe(handed.run);
		expect(readLaunchRecord(handed.run)?.pid).toBe(handed.pid);
		const record = readJvmRecord(handed.run)!;
		expect(record.orphanedAt).toEqual(expect.any(String));
		expect(record.matches).toMatchObject([{ matchId: 'm-0000000000c2', epoch: 'e-1', owners: ['p-alice', 'p-bob'] }]);
	}, SLOW_TIMEOUT);

	it('refuses to signal a pid that is not the process standing in that run dir, and says the JVM was LEFT', async () => {
		const workDir = mkdtempSync(join(scratch, 'reap-guard-'));
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, java: javaDeaf, workDir }, { warm: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		const jvm = await deafMatch(pool, poolLog, 'm-0000000000c3');

		// Move the directory and that pid is standing somewhere else — which is exactly what a
		// RECYCLED pid looks like, and the one case where signalling it would kill a stranger.
		renameSync(jvm.run, `${jvm.run}-moved`);
		expect(pool.reapOnExit()).toMatchObject({ killed: [], left: [jvm.hostId] });
		expect(running(jvm.pid)).toBe(true);
		expect(poolLog.filter((l) => l.evt === 'jvm-reap-refused').map((l) => l.pid)).toEqual([jvm.pid]);

		// Put it back and the same call ends it: the refusal is about identity, not about giving
		// up, and `reapOnExit` is idempotent.
		renameSync(`${jvm.run}-moved`, jvm.run);
		expect(pool.reapOnExit()).toMatchObject({ killed: [jvm.hostId], left: [] });
		expect(running(jvm.pid)).toBe(false);
	}, SLOW_TIMEOUT);

	it('reaps the idle warm JVM too, even after close() asked it to go — it holds no game and must not outlive us', async () => {
		const workDir = mkdtempSync(join(scratch, 'reap-warm-'));
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, java: javaDeaf, workDir }, { log: (e) => poolLog.push(e) });
		pools.push(pool);
		await pool.orphans();
		const hostId = pool.jvms()[0]!.hostId;
		const { pid, run } = spawned(poolLog, hostId);
		strays.push(pid);
		await waitUntil(() => running(pid), 'the warm JVM to be running', 10_000);

		pool.close();
		// A real idle JVM takes ~314 ms to `halt(0)`; this one never will.
		expect(running(pid)).toBe(true);
		expect(pool.reapOnExit().killed).toEqual([hostId]);
		expect(running(pid)).toBe(false);
		expect(existsSync(run)).toBe(false);
	}, SLOW_TIMEOUT);
});

interface ScriptedJvm {
	sent: string[];
	say(line: object): void;
	die(reason: string): void;
	/** With `deferredBoot`: the boot begins now (a remote launch, once its runtime has reached the claw). */
	boot(): void;
}

/**
 * A launcher with no JVM behind it: the coordinator's half alone, line by line. `deferredBoot`: a
 * launch does not boot until `boot()`, as a claw's does while the runtime is still being installed.
 */
function scriptedLauncher(opts: { deferredBoot?: boolean } = {}): { launcher: JvmLauncher; jvms: Map<string, ScriptedJvm> } {
	const jvms = new Map<string, ScriptedJvm>();
	return {
		jvms,
		launcher: {
			launch(hostId) {
				let onLine: (line: string) => void = () => undefined;
				let onExit: (reason: string) => void = () => undefined;
				let onBoot: () => void = () => undefined;
				const sent: string[] = [];
				jvms.set(hostId, { sent, say: (line) => onLine(JSON.stringify(line)), die: (reason) => onExit(reason), boot: () => onBoot() });
				const transport: JvmTransport = {
					hostId,
					send: (line) => sent.push(line),
					onLine: (l) => (onLine = l),
					onExit: (l) => (onExit = l),
					kill: () => onExit('killed'),
					release: () => undefined,
					...(opts.deferredBoot === true ? { onBooting: (l: () => void) => (onBoot = l) } : {}),
				};
				return transport;
			},
			running: () => Promise.resolve([]),
			attach: () => {
				throw new Error('nothing to attach');
			},
		},
	};
}

describe('routing, against a scripted launcher', () => {
	// The fire drill, 2026-11-28: on a cold scratch claw the coordinator packed and pushed the JDK, jar and res for
	// 37 s before the agent launched the JVM, and the silence watch, counting from the launch request, killed it
	// 3 s into its boot (`jvm-unresponsive` silentMs 40530). A new pin on prod's claws is the same first boot.
	it("a JVM is timed for silence from when its boot begins, not from the launch request: a claw's install is not the JVM going quiet", async () => {
		vi.useFakeTimers();
		try {
			const { launcher, jvms } = scriptedLauncher({ deferredBoot: true });
			const logs: Record<string, unknown>[] = [];
			const workDir = mkdtempSync(join(scratch, 'scripted-'));
			const pool = jvmHostFactory({ ...config, workDir, unresponsiveMs: 40_000 }, { warm: false, launcher, log: (e) => logs.push(e) });
			pool('m-0000000000e2', SPEC, recorder());
			const [hostId] = [...jvms.keys()];
			await vi.advanceTimersByTimeAsync(37_000);
			jvms.get(hostId!)!.boot();
			await vi.advanceTimersByTimeAsync(10_000);
			expect(logs.filter((e) => e.evt === 'jvm-unresponsive'), 'not killed while its runtime was on its way').toEqual([]);
			// Booted, it is watched as any JVM: silent past the window, it is killed.
			await vi.advanceTimersByTimeAsync(35_000);
			expect(logs.filter((e) => e.evt === 'jvm-unresponsive')).toMatchObject([{ id: hostId }]);
		} finally {
			vi.useRealTimers();
		}
	});

	// The start-queue jar suite on a claw: 8 starts at 2 per JVM had 4 JVMs booting at once, past the
	// queue's limit of 2, because every booting JVM that filled made the pool launch a warm one behind it.
	it('a burst through the start queue never has more JVMs booting than the queue allows', () => {
		const { launcher, jvms } = scriptedLauncher();
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const pool = jvmHostFactory({ ...config, workDir, perJvm: 2 }, { launcher, log: () => undefined });
		const queue = queueColdStarts(pool, 2, () => undefined);
		let peak = 0;
		const sample = (): void => {
			peak = Math.max(peak, pool.booting());
		};
		pool.watchRoom(sample);
		for (let i = 0; i < 8; i++) {
			queue(`m-${i.toString(16).padStart(12, '0')}`, SPEC, recorder());
			sample();
		}
		// Boot every JVM in turn, as they would come up; the queue moves on each.
		for (let round = 0; round < 8; round++) {
			for (const [hostId, j] of jvms) if (pool.jvms().some((x) => x.hostId === hostId && !x.warm)) j.say({ t: 'warm', bootMs: 1, match: hostId });
			sample();
		}
		expect(peak).toBeLessThanOrEqual(2);
		expect(queue.queue().waiting).toBe(0);
		expect(pool.jvms().flatMap((j) => j.matches)).toHaveLength(8);
	});

	it('an abandoned JVM\'s late lines are dropped: nothing is written into the records its claw has moved aside', () => {
		const { launcher, jvms } = scriptedLauncher();
		// A remote kill is asked of the agent; the JVM's exit comes back later, and lines can come first.
		const slowKill: JvmLauncher = { ...launcher, launch: (hostId, opts) => ({ ...launcher.launch(hostId, opts), kill: () => undefined }) };
		const logs: Record<string, unknown>[] = [];
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const pool = jvmHostFactory({ ...config, workDir }, { warm: false, launcher: slowKill, log: (e) => logs.push(e) });
		const r = recorder();
		pool('m-0000000000e1', SPEC, { ...r, log: (e) => logs.push(e) });
		const [hostId] = [...jvms.keys()];
		jvms.get(hostId!)!.say({ t: 'warm', bootMs: 1, match: hostId });
		pool.abandon('the claw failed');
		// The coordinator's `detach` moves the claw's records aside once its pool is abandoned.
		renameSync(workDir, `${workDir}.failed`);
		jvms.get(hostId!)!.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: 'm-0000000000e1' });
		expect(logs.filter((e) => e.evt === 'match-degraded')).toEqual([]);
		expect(r.lines).toEqual([]);
	});

	it("every match's start carries the configured AI level (CARDTABLE_AI_FLAT_MC), and its placement says which", () => {
		const { launcher, jvms } = scriptedLauncher();
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const pool = jvmHostFactory({ ...config, workDir, perJvm: 2, aiFlatMc: 'lite' }, { warm: false, launcher });
		const [a, b] = [recorder(), recorder()];
		pool('m-0000000000e1', SPEC, a);
		pool('m-0000000000e2', SPEC, b);
		const sent = [...jvms.values()].flatMap((j) => j.sent.map((line) => JSON.parse(line) as { t: string; config?: { matchId: string; aiFlatMc?: string } }));
		expect(sent.filter((c) => c.t === 'start').map((c) => [c.config?.matchId, c.config?.aiFlatMc])).toEqual([
			['m-0000000000e1', 'lite'],
			['m-0000000000e2', 'lite'],
		]);
		expect(a.logs.find((e) => e.evt === 'match-placed')).toMatchObject({ aiFlatMc: 'lite' });
		pool.close();
	});

	it('each line goes to the match it names; a line for no match here is logged and dropped; a JVM\'s death fails only its own matches', () => {
		const { launcher, jvms } = scriptedLauncher();
		const poolLog: Record<string, unknown>[] = [];
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const pool = jvmHostFactory({ ...config, workDir, perJvm: 2 }, { warm: false, launcher, log: (e) => poolLog.push(e) });
		const [a, b, c] = [recorder(), recorder(), recorder()];
		pool('m-0000000000d1', SPEC, a);
		pool('m-0000000000d2', SPEC, b);
		pool('m-0000000000d3', SPEC, c);
		const [one, two] = [...jvms.keys()];
		expect(pool.jvms().map((j) => j.matches)).toEqual([['m-0000000000d1', 'm-0000000000d2'], ['m-0000000000d3']]);
		// The start line names the host; its config names the match first.
		expect(JSON.parse(jvms.get(one!)!.sent[0]!)).toMatchObject({ t: 'start', match: one, config: { matchId: 'm-0000000000d1' } });
		expect(jvms.get(one!)!.sent[0]).toMatch(/^\{"t":"start","config":\{"matchId":"m-0000000000d1"/);
		// No level configured: the AI a person plays thinks as it always did.
		expect(JSON.parse(jvms.get(one!)!.sent[0]!).config.aiFlatMc).toBe('off');

		jvms.get(one!)!.say({ t: 'warm', bootMs: 1, match: one });
		jvms.get(one!)!.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: 'm-0000000000d2' });
		jvms.get(one!)!.say({ t: 'frame', seat: 0, frame: {}, match: 'm-0000000000d3' });
		expect(a.lines).toEqual([]);
		expect(b.lines).toEqual([{ t: 'ready', forgePort: 1, bootMs: 1, seats: [] }]);
		// d3 is not on that JVM: its line is not d3's.
		expect(c.lines).toEqual([]);
		expect(poolLog.find((l) => l.evt === 'bridge-wrong-match')).toMatchObject({ id: one, got: 'm-0000000000d3' });

		jvms.get(one!)!.die('the claw went away');
		expect([a.exits, b.exits, c.exits]).toEqual([['the claw went away'], ['the claw went away'], []]);
		expect(poolLog.find((l) => l.evt === 'jvm-lost')).toMatchObject({ id: one, reason: 'the claw went away', matches: ['m-0000000000d1', 'm-0000000000d2'] });
		expect(pool.jvms().map((j) => j.hostId)).toEqual([two]);
	});

	it('a match asked to stop leaves the JVM record at once: a JVM killed on the way out must not offer it to the next server', () => {
		const { launcher, jvms } = scriptedLauncher();
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const pool = jvmHostFactory({ ...config, workDir, perJvm: 2 }, { warm: false, launcher, log: () => undefined });
		const stopping = pool('m-0000000000d6', SPEC, recorder());
		pool('m-0000000000d7', SPEC, recorder());
		const [hostId] = [...jvms.keys()];
		stopping.stop();
		expect(readJvmRecord(join(workDir, hostId!))!.matches.map((m) => m.matchId)).toEqual(['m-0000000000d7']);
	});

	it("jvm.json holds a match's Forge state once, though remember() hands it as both its snapshot and its checkpoint; both read back", () => {
		const { launcher, jvms } = scriptedLauncher();
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const pool = jvmHostFactory({ ...config, workDir }, { warm: false, launcher, log: () => undefined });
		const host = pool('m-0000000000c6', SPEC, recorder());
		const [hostId] = [...jvms.keys()];
		const snap = { turn: 3, state: 'turn=3\nactiveplayer=p1\nunique-state-marker', rng: 7 };
		host.remember?.({ epoch: 'e-6', owners: ['p-a', 'p-b'], checkpoint: snap, snapshot: snap });
		const text = readFileSync(join(workDir, hostId!, JVM_RECORD_FILE), 'utf8');
		expect(text.split('unique-state-marker')).toHaveLength(2);
		const [m] = readJvmRecord(join(workDir, hostId!))!.matches;
		expect([m!.snapshot, m!.checkpoint]).toEqual([snap, snap]);
		pool.close();
	});

	it("a match's stream goes when the match ends; a handed-over match's stays for the next server", () => {
		const { launcher, jvms } = scriptedLauncher();
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const pool = jvmHostFactory({ ...config, workDir, perJvm: 2 }, { warm: false, launcher, log: () => undefined });
		const ending = pool('m-0000000000c1', SPEC, recorder());
		const handed = pool('m-0000000000c2', SPEC, recorder());
		const [hostId] = [...jvms.keys()];
		const jvm = jvms.get(hostId!)!;
		jvm.say({ t: 'warm', bootMs: 1, match: hostId });
		for (const id of ['m-0000000000c1', 'm-0000000000c2']) jvm.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: id });
		const [endingStream, handedStream] = ['m-0000000000c1', 'm-0000000000c2'].map((id) => streamFile(join(workDir, hostId!), id));
		expect([endingStream, handedStream].map(existsSync)).toEqual([true, true]);
		ending.stop();
		jvm.say({ t: 'stopped', match: 'm-0000000000c1' });
		expect(existsSync(endingStream)).toBe(false);
		handed.remember?.({ epoch: 'e-2', owners: ['p-a', 'p-b'] });
		expect(handed.handOver?.()).toBe(true);
		pool.handOverAll();
		expect(existsSync(handedStream)).toBe(true);
	});

	it("a JVM whose launcher does not settle its directory (a claw's mirror) leaves none behind when it exits; a local launcher's is its own to settle", () => {
		const { launcher, jvms } = scriptedLauncher();
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const pool = jvmHostFactory({ ...config, workDir }, { warm: false, launcher, log: () => undefined });
		pool('m-0000000000c3', SPEC, recorder());
		const [hostId] = [...jvms.keys()];
		jvms.get(hostId!)!.say({ t: 'warm', bootMs: 1, match: hostId });
		jvms.get(hostId!)!.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: 'm-0000000000c3' });
		expect(existsSync(join(workDir, hostId!, JVM_RECORD_FILE))).toBe(true);
		jvms.get(hostId!)!.die('the claw went away');
		expect(existsSync(join(workDir, hostId!))).toBe(false);

		const settled = scriptedLauncher();
		const kept = mkdtempSync(join(scratch, 'scripted-'));
		const local = jvmHostFactory({ ...config, workDir: kept }, { warm: false, launcher: { ...settled.launcher, settlesRunDirs: true }, log: () => undefined });
		local('m-0000000000c4', SPEC, recorder());
		const [localId] = [...settled.jvms.keys()];
		settled.jvms.get(localId!)!.die('crashed');
		expect(existsSync(join(kept, localId!, JVM_RECORD_FILE))).toBe(true);
	});

	it("a claw's mirror dirs that no running JVM claims are gone once discovery answers; a running one's and anything not ours stay", async () => {
		const { launcher } = scriptedLauncher();
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const [dead, deadNamed, live] = ['h-00000000dead', 'h-0000000dead2', 'h-00000000a11e'];
		for (const id of [dead, deadNamed, live]) mkdirSync(join(workDir, id));
		writeFileSync(join(workDir, dead, JVM_RECORD_FILE), JSON.stringify({ hostId: dead, startedAt: new Date().toISOString(), matches: [] }));
		writeFileSync(streamFile(join(workDir, deadNamed), 'm-0000000000c5'), '{"t":"ready"}\n');
		writeFileSync(join(workDir, deadNamed, JVM_RECORD_FILE), JSON.stringify({ hostId: deadNamed, startedAt: new Date().toISOString(), matches: [{ matchId: 'm-0000000000c5', spec: SPEC }] }));
		mkdirSync(join(workDir, 'not-ours'));
		const logs: Record<string, unknown>[] = [];
		const pool = jvmHostFactory(
			{ ...config, workDir },
			{ warm: false, launcher: { ...launcher, running: () => Promise.resolve([live]), attach: (hostId) => launcher.launch(hostId, { xmxMb: 1 }) }, log: (e) => logs.push(e) },
		);
		await pool.orphans();
		expect(readdirSync(workDir).sort()).toEqual([live, 'not-ours']);
		expect(logs.find((e) => e.evt === 'jvm-mirrors-swept')).toMatchObject({ removed: [dead, deadNamed].sort() });
		pool.close();
	});

	it('a JVM let go on the way out names only the matches it handed over: one being stopped is not taken back', () => {
		const { launcher, jvms } = scriptedLauncher();
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const pool = jvmHostFactory({ ...config, workDir, perJvm: 2 }, { warm: false, launcher, log: () => undefined });
		const handed = pool('m-0000000000d4', SPEC, recorder());
		const ending = pool('m-0000000000d5', SPEC, recorder());
		const [hostId] = [...jvms.keys()];
		jvms.get(hostId!)!.say({ t: 'warm', bootMs: 1, match: hostId });
		handed.remember?.({ epoch: 'e-4', owners: ['p-a', 'p-b'] });
		expect(handed.handOver?.()).toBe(true);
		ending.stop();
		expect(ending.handOver?.()).toBe(false);
		expect(pool.reapOnExit()).toEqual({ killed: [], kept: [hostId], left: [] });
		const record = readJvmRecord(join(workDir, hostId!))!;
		expect(record.orphanedAt).toEqual(expect.any(String));
		expect(record.matches.map((m) => [m.matchId, m.epoch])).toEqual([['m-0000000000d4', 'e-4']]);
	});
});

/**
 * A restored match keeps its id (`MatchRegistry.restore`): it is placed the moment its old copy is
 * asked to stop, while that copy still runs. A claw runs one JVM, so the only JVM with room can be
 * the one still holding the old copy (a tournament's Restart turn, 23:45:25Z and 01:48:01Z: "every
 * Forge JVM is full (1 of 1, 25 matches each)" 23 ms after the restore, with 24 slots free in it).
 */
describe('a restored match beside its old copy, against a scripted launcher', () => {
	const ID = 'm-0000000000f1';
	const one = (perJvm = 25) => {
		const { launcher, jvms } = scriptedLauncher();
		const workDir = mkdtempSync(join(scratch, 'scripted-'));
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, workDir, perJvm }, { warm: false, maxJvms: 1, launcher, log: (e) => poolLog.push(e) });
		const old = recorder();
		const oldHost = pool(ID, SPEC, old);
		const [hostId] = [...jvms.keys()];
		const jvm = jvms.get(hostId!)!;
		jvm.say({ t: 'warm', bootMs: 1, match: hostId });
		jvm.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: ID });
		const starts = (): string[] => jvm.sent.map((s) => JSON.parse(s) as { t: string; config?: { matchId: string } }).filter((c) => c.t === 'start').map((c) => c.config!.matchId);
		return { pool, poolLog, old, oldHost, hostId: hostId!, jvm, workDir, starts };
	};

	it('waits in the one JVM for the old copy to stop, then starts there: no refusal, no line crossed between the two', () => {
		const t = one();
		t.oldHost.stop();
		const fresh = recorder();
		const host = t.pool(ID, SPEC, fresh);
		expect(t.starts(), 'not started beside its old copy: the JVM routes by id').toEqual([ID]);
		expect(fresh.logs.find((l) => l.evt === 'match-placed')).toMatchObject({ hostId: t.hostId, behind: 'its old copy, being stopped' });
		// A command for the new match before it starts would reach the old copy: it waits with the start.
		host.send({ t: 'act', seat: 0, frame: { kind: 'act', method: 'selectButtonOk' } as never });
		expect(t.jvm.sent.filter((s) => s.includes('"t":"act"'))).toEqual([]);
		// The old copy's last lines are its own.
		t.jvm.say({ t: 'frame', seat: 0, frame: {}, match: ID });
		expect(t.old.lines.map((l) => l.t)).toEqual(['ready', 'frame']);
		expect(fresh.lines).toEqual([]);
		expect(t.pool.jvms()).toMatchObject([{ hostId: t.hostId, matches: [ID], waiting: [ID] }]);

		t.jvm.say({ t: 'stopped', match: ID });
		expect(t.old.exits).toEqual(['stopped']);
		expect(t.starts(), 'started once the old copy is gone').toEqual([ID, ID]);
		const sent = t.jvm.sent.map((s) => JSON.parse(s) as { t: string });
		expect(sent.slice(-2).map((c) => c.t), 'its held command goes after its start').toEqual(['start', 'act']);
		t.jvm.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: ID });
		expect(fresh.lines.map((l) => l.t)).toEqual(['ready']);
		expect(fresh.exits).toEqual([]);
		expect(readJvmRecord(join(t.workDir, t.hostId))!.matches.map((m) => m.matchId)).toEqual([ID]);
		expect(t.pool.jvms()).toMatchObject([{ hostId: t.hostId, matches: [ID], waiting: [] }]);
		expect(fresh.logs.find((l) => l.evt === 'match-start-released')).toMatchObject({ matchId: ID, hostId: t.hostId });
	});

	it('twice in a row: each restore waits for the copy before it, and the last one plays', () => {
		const t = one();
		t.oldHost.stop();
		const second = recorder();
		const secondHost = t.pool(ID, SPEC, second);
		t.jvm.say({ t: 'stopped', match: ID });
		t.jvm.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: ID });
		secondHost.stop();
		const third = recorder();
		t.pool(ID, SPEC, third);
		expect(t.starts()).toEqual([ID, ID]);
		t.jvm.say({ t: 'stopped', match: ID });
		expect(second.exits).toEqual(['stopped']);
		expect(t.starts()).toEqual([ID, ID, ID]);
		t.jvm.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: ID });
		expect(third.lines.map((l) => l.t)).toEqual(['ready']);
	});

	it("the restore's stream is its own: the old copy's ending removes the old stream before the restore writes one, and a waiting start stopped early removes nothing", () => {
		const t = one();
		const stream = streamFile(join(t.workDir, t.hostId), ID);
		expect(readFileSync(stream, 'utf8')).toContain('"ready"');
		t.oldHost.stop();
		const early = t.pool(ID, SPEC, recorder());
		early.stop();
		expect(existsSync(stream), 'the old copy still runs: its stream stays').toBe(true);
		t.pool(ID, SPEC, recorder());
		t.jvm.say({ t: 'stopped', match: ID });
		expect(existsSync(stream)).toBe(false);
		t.jvm.say({ t: 'ready', forgePort: 1, bootMs: 1, seats: [], match: ID });
		expect(readFileSync(stream, 'utf8').trim().split('\n')).toHaveLength(1);
	});

	it('a waiting start stopped before it began ends alone: the old copy is not told twice, and nothing starts', () => {
		const t = one();
		t.oldHost.stop();
		const fresh = recorder();
		const host = t.pool(ID, SPEC, fresh);
		const stops = (): number => t.jvm.sent.filter((s) => s.includes('"t":"stop"')).length;
		expect(stops()).toBe(1);
		host.stop();
		expect(fresh.exits).toEqual(['stopped']);
		expect(stops(), 'its stop is not sent: the JVM would read it as the old copy\'s').toBe(1);
		expect(host.handOver?.()).toBe(false);
		t.jvm.say({ t: 'stopped', match: ID });
		expect(t.old.exits).toEqual(['stopped']);
		expect(t.starts()).toEqual([ID]);
	});

	it('a JVM that dies under both fails both, each once', () => {
		const t = one();
		t.oldHost.stop();
		const fresh = recorder();
		t.pool(ID, SPEC, fresh);
		t.jvm.die('the claw went away');
		expect(t.old.exits).toEqual(['stopped']);
		expect(fresh.exits).toEqual(['the claw went away']);
	});

	it('an old copy still running (not being stopped) is refused in words that name the JVM, never "full"', () => {
		const t = one();
		expect(() => t.pool(ID, SPEC, recorder())).toThrow(
			new RegExp(`^no Forge JVM here can take ${ID}: ${t.hostId} still runs its old copy, which was not asked to stop; 1 of 1 JVMs running$`),
		);
	});

	it('a JVM that is genuinely full is still "full"', () => {
		const t = one(1);
		t.oldHost.stop();
		expect(() => t.pool('m-0000000000f2', SPEC, recorder())).toThrow(/^every Forge JVM is full \(1 of 1, 1 matches each\)$/);
	});
});

/**
 * hosting-test-plan C6, H4 and H5, on a filesystem that is really full: a small tmpfs mounted
 * in a user + mount namespace of its own (`unshare -rm`, no root), held open by a `sleep` and
 * reached from here through `/proc/<that pid>/root`. Nothing outside the namespace sees it.
 */
const canUnshare = spawnSync('unshare', ['-rm', 'true']).status === 0;
describe.skipIf(!canUnshare)(`a full disk${canUnshare ? '' : ' — SKIPPED: unshare -rm (an unprivileged user namespace) is not available here'}`, () => {
	let holder: ReturnType<typeof spawn> | null = null;
	let workDir = '';
	const filler = (): string => join(workDir, '..', 'filler');

	beforeAll(async () => {
		const mount = mkdtempSync(join(scratch, 'full-'));
		holder = spawn('unshare', ['-rm', 'sh', '-c', `mount -t tmpfs -o size=1m tmpfs ${mount} && echo mounted && exec sleep 600`], { stdio: ['ignore', 'pipe', 'inherit'] });
		await new Promise<void>((done, fail) => {
			holder?.stdout?.on('data', (d: Buffer) => d.toString().includes('mounted') && done());
			holder?.on('exit', (code) => fail(new Error(`unshare exited ${code}`)));
		});
		workDir = join(`/proc/${holder.pid}/root`, mount, 'runs');
		mkdirSync(workDir);
	});
	afterAll(() => {
		holder?.kill('SIGKILL');
	});
	afterEach(() => rmSync(filler(), { force: true }));

	/** Fill the filesystem to the last byte. */
	function fill(): void {
		const chunk = Buffer.alloc(4096);
		const fd = openSync(filler(), 'a');
		try {
			for (;;) writeSync(fd, chunk);
		} catch (err) {
			expect((err as NodeJS.ErrnoException).code).toBe('ENOSPC');
		} finally {
			closeSync(fd);
		}
	}

	it('a record rewrite that does not fit leaves the old record whole and degrades the match it lost; a stream that breaks degrades its match; handover is refused in words', async () => {
		const pool = jvmHostFactory({ ...config, workDir }, { warm: false, sweep: false });
		pools.push(pool);
		const [a, b] = [recorder(), recorder()];
		const hostA = track(pool('m-0000000000e1', SPEC, a));
		const hostB = track(pool('m-0000000000e2', SPEC, b));
		await waitUntil(() => ready(a) && ready(b), 'ready', 10_000);
		const dir = join(workDir, pool.jvms()[0]!.hostId);
		expect(readJvmRecord(dir)?.matches.map((m) => m.matchId)).toEqual(['m-0000000000e1', 'm-0000000000e2']);

		fill();
		// Bigger than the page the old record held: an in-place rewrite truncates, then cannot finish.
		hostA.remember?.({ epoch: 'e'.repeat(6000), owners: [null, null] });
		expect(readJvmRecord(dir)?.matches.map((m) => [m.matchId, m.epoch])).toEqual([
			['m-0000000000e1', null],
			['m-0000000000e2', null],
		]);
		expect(a.logs.find((l) => l.evt === 'match-degraded')).toMatchObject({ level: 'error', matchId: 'm-0000000000e1' });
		expect(a.logs.find((l) => l.evt === 'match-degraded')?.why).toMatch(/^its record could not be written \(ENOSPC/);

		// More than the stream's last page has left, so the append needs a page the disk does not have.
		hostB.send({ t: 'reply', seat: 0, callId: 'c-1', result: 'r'.repeat(8000) });
		expect(b.logs.find((l) => l.evt === 'match-degraded')?.why).toMatch(/^its stream could not be written \(ENOSPC/);
		expect(existsSync(streamFile(dir, 'm-0000000000e2'))).toBe(false);
		// The matches still play in this process.
		await waitUntil(() => b.lines.some((l) => l.t === 'rejected' && l.message === 'echo'), 'the echo', 10_000);

		expect(hostA.handOver?.()).toBe(false);
		expect(hostB.handOver?.()).toBe(false);
		expect(b.logs.find((l) => l.evt === 'jvm-handover-refused')?.why).toMatch(/^this match cannot be kept across a restart: its stream could not be written \(ENOSPC/);
	});

	it('a start that needs a JVM that does not fit throws, and leaves no half-staged run directory and no JVM', async () => {
		const pool = jvmHostFactory({ ...config, workDir }, { warm: false, sweep: false });
		pools.push(pool);
		fill();
		expect(() => pool('m-0000000000e3', SPEC, recorder())).toThrow(/ENOSPC/);
		expect(readdirSync(workDir)).toEqual([]);
		expect(liveJvmCount()).toBe(0);
	});

	it('a warm JVM that cannot be launched onto a full disk does not throw out of the pool; it counts as a failed boot', async () => {
		fill();
		const poolLog: Record<string, unknown>[] = [];
		const pool = jvmHostFactory({ ...config, workDir }, { sweep: false, log: (e) => poolLog.push(e) });
		pools.push(pool);
		await pool.orphans();
		expect(poolLog.find((l) => l.evt === 'jvm-launch-failed')?.error).toMatch(/ENOSPC/);
		expect(liveJvmCount()).toBe(0);
	});
});

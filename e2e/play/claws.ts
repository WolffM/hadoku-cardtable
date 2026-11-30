/**
 * A scratch claw fleet for a play stack (`CARDTABLE_PLAY_HOSTS=claws`): host agents this run starts
 * itself, each on its own loopback address (127.0.0.2, 127.0.0.3 …) standing in for claws, and
 * fleet-manager's CLI replaced by `scripts/stress/hosting/fake-fleet.mjs` over a state file this run
 * edits. Each agent listens on a free port that the fake fleet declares for its slice, never the
 * fleet's 7621: a claw that serves prod's Forge already runs fleet-manager's agent on `*:7621`, which
 * holds that port on every loopback address too. The agents are built from this checkout with a fresh key (`deploy.sh keygen`
 * and `build`), so no production agent would ever answer this coordinator, nor it them.
 *
 * Only for a box that is not production's (a claw under a lease drain): every agent and JVM is this
 * run's own, found by its home directory, and killed only by the pids read from there.
 *
 *   const claws = await startClaws({ count: 2 });
 *   const stack = await startPlayStack(forge, { env: claws.env });
 *   … claws.agents[0].kill('SIGKILL') …
 *   await claws.stop();
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const FAKE_FLEET = join(ROOT, 'scripts', 'stress', 'hosting', 'fake-fleet.mjs');

export interface ClawAgent {
  /** The node name the coordinator places on: the agent's own loopback address. */
  node: string;
  home: string;
  log: string;
  pid(): number | null;
  /** The JVMs this agent launched, by their working directory under its home. */
  jvmPids(): number[];
  start(): void;
  kill(signal: NodeJS.Signals): void;
  /** Fill its home's filesystem (only when started with `diskMb`): every byte left, in one file. */
  fillDisk(): void;
  freeDisk(): void;
}

export interface Claws {
  agents: ClawAgent[];
  /** The server variables that put a stack on these claws. */
  env: Record<string, string>;
  /** fleet-manager's view of one node, as the coordinator's next poll reads it. */
  setReachable(node: string, reachable: boolean): void;
  stop(): Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A port nothing on this box holds on `host`, wildcard listeners included: the kernel's pick for port 0. */
function freePort(host: string): Promise<number> {
  return new Promise((ok, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, host, () => {
      const addr = probe.address();
      probe.close(() => (typeof addr === 'object' && addr !== null ? ok(addr.port) : fail(new Error(`no port on ${host}`))));
    });
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Every process whose working directory is under `dir`. */
function pidsUnder(dir: string): number[] {
  const out: number[] = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      if (readlinkSync(`/proc/${entry}/cwd`).startsWith(dir)) out.push(Number(entry));
    } catch {
      // gone, or not ours to read
    }
  }
  return out;
}

/** A tmpfs of `mb` MB mounted on `dir` (sudo), for a disk to fill; `unmount` takes it away. */
export function mountTmpfs(dir: string, mb: number): { unmount(): void } {
  mkdirSync(dir, { recursive: true });
  execFileSync('sudo', ['-n', 'mount', '-t', 'tmpfs', '-o', `size=${mb}m,uid=${process.getuid?.() ?? 1000},gid=${process.getgid?.() ?? 1000}`, 'tmpfs', dir]);
  return { unmount: () => execFileSync('sudo', ['-n', 'umount', '-l', dir]) };
}

/** Fill the filesystem `dir` is on: all but a block in one file, then the rest until it refuses (ENOSPC is the point). */
export function fillDisk(dir: string): void {
  const avail = (): string => execFileSync('df', ['--output=avail', '-B1', dir], { encoding: 'utf8' }).split('\n')[1]?.trim() ?? '0';
  const free = Number(avail());
  execFileSync('fallocate', ['-l', String(Math.max(0, free - (1 << 20))), join(dir, 'fill')]);
  try {
    execFileSync('dd', ['if=/dev/zero', `of=${join(dir, 'fill2')}`, 'bs=4k'], { stdio: 'ignore' });
  } catch {
    // dd ends on ENOSPC: the disk is full
  }
  console.log(`[claws] ${dir}: filled ${free} bytes, ${avail()} left`);
}

export function freeDisk(dir: string): void {
  execFileSync('rm', ['-f', join(dir, 'fill'), join(dir, 'fill2')]);
}

export async function startClaws(opts: { count?: number; diskMb?: Record<number, number>; fenceMs?: number } = {}): Promise<Claws> {
  const count = opts.count ?? 2;
  const dir = mkdtempSync(join(process.env.CARDTABLE_E2E_CLAWS_DIR ?? tmpdir(), 'claws-'));
  const deploy = join(ROOT, 'scripts', 'agent', 'deploy.sh');
  execFileSync('bash', [deploy, 'keygen', join(dir, 'keys')], { stdio: 'ignore' });
  execFileSync('bash', [deploy, 'build', join(dir, 'build')], {
    env: { ...process.env, AGENT_KEY_FILE: join(dir, 'keys', 'signing.key'), NODE22: process.execPath, FLEET: '/dev/null' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const key = readFileSync(join(dir, 'keys', 'signing.key'), 'utf8').trim();
  const stateFile = join(dir, 'fleet.json');
  const nodes: { node: string; reachable: boolean; memoryMb: number; port: number }[] = [];
  for (let i = 0; i < count; i++) {
    const node = `127.0.0.${i + 2}`;
    nodes.push({ node, reachable: true, memoryMb: 6000, port: await freePort(node) });
  }
  const writeState = (): void => writeFileSync(stateFile, JSON.stringify({ nodes }));
  writeState();
  const mounted: { unmount(): void }[] = [];

  const agents: ClawAgent[] = nodes.map(({ node, port }, i) => {
    const home = join(dir, node);
    const log = join(dir, `${node}.log`);
    mkdirSync(home, { recursive: true });
    const diskMb = opts.diskMb?.[i];
    if (diskMb !== undefined) mounted.push(mountTmpfs(home, diskMb));
    let proc: ChildProcess | null = null;
    return {
      node,
      home,
      log,
      pid: () => (proc !== null && proc.exitCode === null && proc.signalCode === null ? (proc.pid ?? null) : null),
      jvmPids: () => pidsUnder(home).filter((p) => p !== proc?.pid),
      start() {
        proc = spawn(process.execPath, [join(dir, 'build', 'run')], {
          cwd: home,
          stdio: ['ignore', openSync(log, 'a'), openSync(log, 'a')],
          env: {
            PATH: process.env.PATH ?? '',
            HOME: process.env.HOME ?? '',
            CARDTABLE_AGENT_PORT: String(port),
            CARDTABLE_AGENT_LISTEN: node,
            CARDTABLE_AGENT_HOME: home,
            CARDTABLE_AGENT_NO_CGROUPS: '1',
            CARDTABLE_AGENT_MEMORY_MB: '6000',
            ...(opts.fenceMs === undefined ? {} : { CARDTABLE_AGENT_FENCE_MS: String(opts.fenceMs) }),
          },
        });
        console.log(`[claws] agent ${node} pid ${String(proc.pid)} (log ${log})`);
      },
      kill(signal) {
        const pid = proc?.pid;
        if (pid !== undefined && alive(pid)) process.kill(pid, signal);
      },
      fillDisk: () => fillDisk(home),
      freeDisk: () => freeDisk(home),
    };
  });
  for (const a of agents) a.start();
  // Listening before the stack's first poll connects. Its own `listening` line, not any line with
  // "listen" in it: an agent that could not bind dies printing `listen EADDRINUSE`.
  const listening = (a: ClawAgent): boolean => existsSync(a.log) && readFileSync(a.log, 'utf8').includes('"what":"listening"');
  for (let i = 0; i < 100 && !agents.every(listening); i++) await sleep(100);
  const deaf = agents.filter((a) => !listening(a));
  if (deaf.length > 0) {
    const why = deaf.map((a) => `${a.node}: ${existsSync(a.log) ? readFileSync(a.log, 'utf8').trim().split('\n').slice(-3).join(' | ') : 'no log'}`).join('; ');
    for (const a of agents) a.kill('SIGKILL');
    throw new Error(`scratch claw agent(s) never listened: ${why}`);
  }

  return {
    agents,
    env: {
      CARDTABLE_PLAY_HOSTS: 'claws',
      CARDTABLE_FLEET_CLI: FAKE_FLEET,
      FAKE_FLEET_STATE: stateFile,
      CARDTABLE_AGENT_SIGNING_KEY: key,
      CARDTABLE_BACKSTOP_FORCE_FILE: join(dir, 'backstop-force.json'),
    },
    setReachable(node, reachable) {
      const n = nodes.find((x) => x.node === node);
      if (n !== undefined) n.reachable = reachable;
      writeState();
    },
    async stop() {
      for (const a of agents) {
        a.kill('SIGCONT');
        a.kill('SIGKILL');
        for (const pid of a.jvmPids()) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // already gone
          }
        }
      }
      await sleep(500);
      for (const m of mounted) m.unmount();
    },
  };
}

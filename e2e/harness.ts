/**
 * The e2e harness: the REAL built server, behind a stand-in for the edge.
 *
 * Playwright starts this as its `webServer`. It is plain Node (24 strips the
 * types), with no dependency outside the standard library.
 *
 *   browser ──► 127.0.0.1:EDGE_PORT/cardtable/*   edge.ts — strip the prefix,
 *                                                 stamp the identity headers
 *           ──► 127.0.0.1:SERVER_PORT             apps/server/dist/index.js
 *
 * ## Why there is an edge in a local test at all
 *
 * The app is built for `hadoku.me/cardtable/` and its server is handed ROOT
 * paths, because the edge strips the prefix (`apps/server/src/index.ts`,
 * `base-path.ts`). A browser pointed straight at the server asks for
 * `/cardtable/assets/…` and gets `index.html` back. So the test needs the
 * prefix stripped, and something has to put the friend identity on every
 * request, the socket handshake included.
 *
 * ## The friend gate is NOT weakened
 *
 * The server runs with a real `EDGE_AUTH_SECRET` — random, minted per run,
 * known only to this process and the stand-in edge — and WITHOUT
 * `CARDTABLE_INSECURE_NO_EDGE_AUTH`. It believes identity headers only when the
 * secret checks out, exactly as in production. A context the edge does not
 * know gets nothing stamped, and the server's own floor 404s it; the spec
 * asserts that as its first test.
 *
 * The dev hatch would not even have worked: it grants every header-less caller
 * the same `local-dev` id, so two browser contexts would have been ONE
 * participant, and a two-person draft would have been a one-person draft that
 * looked like it passed.
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPrefsRowsStandIn } from '../games/magic/server/src/http/prefsRowsStandIn.ts';
import { PREFS_MOUNT, startEdge } from './edge.ts';
import { assertProductionBundle } from './fit-pages.ts';
import { STREAM_BASE_PORT, STREAM_NAME_PREFIX, STREAM_PORT_MAX } from './streamNamespace.ts';
import { EDGE_PORT, FRIENDS, SERVER_PORT } from './identities.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SERVER_JS = resolve(ROOT, 'apps/server/dist/index.js');
const BUILT_WEB_DIR = resolve(ROOT, 'apps/ui/dist');
const RUN_DIR = resolve(HERE, '.run');
/**
 * This stack's own draft pods, wiped per run the same way `play/harness.ts`'s
 * `PLAY_ROOMS_DIR` already is. Left at the server's own default
 * (`CARDTABLE_LOG_DIR`'s own `../data/drafts`) this and `play/harness.ts`'s
 * stack resolved to the SAME path — both log dirs sit one level under this
 * same `.run` — so a play stack booted while this server was still up would
 * restore pods THIS server wrote, same as `PLAY_ROOMS_DIR`'s own header
 * explains for the rooms dir it already guards against.
 */
const DRAFTS_DIR = resolve(RUN_DIR, 'drafts');
/** This stack's match recordings, wiped per run for the same reason as `play/harness.ts`'s `PLAY_RECORDINGS_DIR`. */
const RECORDINGS_DIR = resolve(RUN_DIR, 'recordings');

function die(message: string): never {
  console.error(`[e2e-harness] ${message}`);
  process.exit(1);
}

if (!existsSync(SERVER_JS) || !existsSync(resolve(BUILT_WEB_DIR, 'index.html'))) {
  die(
    `no built app: need ${SERVER_JS} and ${BUILT_WEB_DIR}/index.html. ` +
      'Build first: `pnpm --filter @hadoku/ui build && pnpm --filter @hadoku/server build`.',
  );
}
// What every spec times and drives is what ships: React's production build.
try {
  assertProductionBundle(BUILT_WEB_DIR);
} catch (e) {
  die((e as Error).message);
}

/*
 * The bundle is served from a COPY, for two reasons.
 *
 * 1. A run must not change under itself: `vite build` empties `dist/` first,
 *    so anything rebuilding the UI mid-run would 404 the page half-way through
 *    a draft.
 * 2. express's `sendFile`/`static` (via `send`) refuse any path with a
 *    dot-directory in it and answer 404 — and an agent worktree lives under
 *    `.claude/worktrees/`. The server then reports `/health` 200 while serving
 *    `Not Found` for every page. Production serves from a path with no dot
 *    segment, so this is a property of where a checkout sits, not of the app;
 *    it is still worth knowing that /health cannot see it.
 */
const WEB_DIR = mkdtempSync(join(tmpdir(), 'cardtable-e2e-web-'));
// Registered HERE rather than beside `shutdown()` below, because the very next
// line can `die()` and every `die()` is a `process.exit(1)`.
//
// `shutdown()` already removed WEB_DIR, but only from SIGTERM and SIGINT. Every
// other way this process ends — all six `die()` call sites, an uncaught throw,
// or simply running to completion — left the directory behind, which is how 366
// `cardtable-e2e-web-*` directories reached /tmp on the host by 2026-09-28 (part of
// a 421,879-entry pile that made `du -sm /tmp/*` fail with E2BIG). 'exit' covers
// all of those, fires after `shutdown()`'s own removal, and `force: true` makes
// the second pass a no-op.
process.on('exit', () => {
  try {
    rmSync(WEB_DIR, { recursive: true, force: true });
  } catch {
    // best effort — a temp dir that will not delete is not worth a red run
  }
});
if (WEB_DIR.split('/').some((seg) => seg.startsWith('.'))) {
  die(`the temp dir ${WEB_DIR} has a dot segment too; set TMPDIR to a path without one`);
}
cpSync(BUILT_WEB_DIR, WEB_DIR, { recursive: true });

mkdirSync(RUN_DIR, { recursive: true });
const serverLog = createWriteStream(resolve(RUN_DIR, 'server.jsonl'), { flags: 'w' });

// An empty store, every run — see `DRAFTS_DIR`'s own comment.
rmSync(DRAFTS_DIR, { recursive: true, force: true });
mkdirSync(DRAFTS_DIR, { recursive: true });
rmSync(RECORDINGS_DIR, { recursive: true, force: true });
mkdirSync(RECORDINGS_DIR, { recursive: true });

const secret = randomBytes(24).toString('hex');

/**
 * What `scripts/stream/container.sh` reads to find the Forge it mounts and the image it runs, taken
 * from the runner's env under the script's own STREAM_ names. `CARDTABLE_FORGE_RES` itself stays off
 * this server: it plays no Forge (see "Deliberately absent" below), only the container does.
 */
function streamContainerEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  const res = env.CARDTABLE_STREAM_FORGE_RES ?? env.CARDTABLE_FORGE_RES;
  if (res !== undefined) out.CARDTABLE_STREAM_FORGE_RES = res;
  if (env.CARDTABLE_STREAM_FORGE_JAR !== undefined) out.CARDTABLE_STREAM_FORGE_JAR = env.CARDTABLE_STREAM_FORGE_JAR;
  if (env.CARDTABLE_STREAM_IMAGE !== undefined) out.CARDTABLE_STREAM_IMAGE = env.CARDTABLE_STREAM_IMAGE;
  return out;
}

const server = spawn(process.execPath, [SERVER_JS], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    NODE_ENV: 'production',
    CARDTABLE_PORT: String(SERVER_PORT),
    CARDTABLE_HOST: '127.0.0.1',
    // A new room opens on the newest Standard era, not a random one: specs read a fresh room's pool.
    CARDTABLE_NEW_ROOM_FORMAT: 'newest',
    CARDTABLE_WEB_DIR: WEB_DIR,
    // People's prefs rows go to the edge's stand-in (below), never to hadoku.me.
    CARDTABLE_PREFS_BASE_URL: `http://127.0.0.1:${EDGE_PORT}${PREFS_MOUNT}`,
    // People's looks (`people.ts`) from the same stand-in, which a spec dresses through `e2e/looks.ts`.
    CARDTABLE_E2E_PEOPLE_STAND_IN: '1',
    CARDTABLE_LOG_DIR: resolve(RUN_DIR, 'logs'),
    CARDTABLE_DRAFTS_DIR: DRAFTS_DIR,
    CARDTABLE_RECORDINGS_DIR: RECORDINGS_DIR,
    EDGE_AUTH_SECRET: secret,
    // One test identity makes every room and starts every match of a run (`config.ts`).
    // Production's floor: every player is at least a guest, and the server's own seal says so too.
    CARDTABLE_MIN_TIER: 'guest',
    CARDTABLE_E2E_NO_RATE_LIMITS: '1',
    // ── This server may only ever touch ITS OWN containers ──────────────────
    // Every cardtable boot runs `sweepOrphans()`, which removes every container
    // matching its name prefix that its own `live` map does not own. That is
    // correct for reclaiming what a restart left behind — and lethal across two
    // servers, because this harness runs on the machine that also runs
    // PRODUCTION cardtable. Sharing the default prefix, this server's boot
    // sweep would delete a real player's streamed room mid-match, and
    // production's next restart would delete this one's containers mid-test.
    // A distinct prefix makes each server's sweep blind to the other's, in both
    // directions; `scripts/stream/container.sh` reads the same variable, so the
    // script and the server cannot disagree about what is ours.
    CARDTABLE_STREAM_NAME_PREFIX: STREAM_NAME_PREFIX,
    // Clear of production's 6100-6199 and of the bench's 6080-6081, so two
    // servers provisioning at once cannot race for a port either.
    CARDTABLE_ROOM_STREAM_PORT: String(STREAM_BASE_PORT),
    // `container.sh` guards the port window a second time, behind the server's
    // constant. Both ends have to move together or every provision is refused.
    CARDTABLE_STREAM_PORT_MIN: String(STREAM_BASE_PORT),
    CARDTABLE_STREAM_PORT_MAX: String(STREAM_PORT_MAX),
    // The Forge a streamed room's container mounts, and its image. `streamed-live.spec.ts` asks
    // `container.sh check` in the RUNNER's env before it provisions; the server's own `container.sh up`
    // runs in THIS env, so whatever the check saw has to reach it, or the check passes and every
    // provision is refused with "no Forge res" at the checkout's own, empty, `forge/`.
    ...streamContainerEnv(process.env),
    // Deliberately absent: CARDTABLE_INSECURE_NO_EDGE_AUTH, CARDTABLE_FORGE_JAR,
    // CARDTABLE_PLAY_PROBE. This is the production posture, minus Forge, which
    // a draft does not touch. `CARDTABLE_PLAY_SEED` was here too, and that was
    // the wave 20 bug: this server cannot start a Forge match, so the seed it
    // carried seeded nothing. It belongs on the one server that can — see
    // `play/harness.ts`.
    //
    // ONE deliberate deviation from that posture: this server has no jar, so
    // `room/plan.ts`'s own rule ("no jar never passes by default") would
    // refuse every draft's plan forever — `draft.spec`'s "two friends draft a
    // whole pod" never deals (CI run 39715510788). `play/harness.ts`'s server
    // HAS a jar and must keep running the real check, so this flag is set
    // only here, never there. `config.ts` pins that production's own config
    // never reads this var, and `index.ts` warns loudly at boot when it does.
    CARDTABLE_E2E_UNCHECKED_POOLS: '1',
    // Off: this server would otherwise run `createCatalogRefresh` at boot
    // against the shared `~/.local/share/cardtable/scryfall` cache — a real
    // Scryfall download, every e2e run, on whatever host CI schedules it on
    // (wave 74 §E, after a lane's own manual boot left a `.partial` file
    // there). Production is the only server this stays on for.
    CARDTABLE_CATALOG_REFRESH: '0',
    // The committed fixture catalog, as `play/harness.ts`'s stack reads (`PLAY_CATALOG`), never the
    // host's own `~/.local/share/cardtable/catalog/cards.json`: the real one on hokon, none on a claw,
    // so the same spec would deal against a different catalog on each.
    CARDTABLE_CATALOG: resolve(HERE, 'fixtures', 'sets-catalog.json'),
    // Bots take a turn every 100 ms rather than production's 1.2 s: a spec drives
    // 45 picks a drafter, and at production's pace the bots, not the product,
    // would be what it waits on. Still a clock, so packs queue as they do live.
    CARDTABLE_DRAFT_BOT_PICK_MS: '100',
  },
});

server.stdout.pipe(serverLog);
server.stderr.on('data', (chunk: Buffer) => {
  serverLog.write(chunk);
  process.stderr.write(chunk);
});
server.on('exit', (code, signal) => {
  die(`server exited (code ${String(code)}, signal ${String(signal)})`);
});

/** `/health` must be 200 — a 503 means the bundle would render blank. */
async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 30_000;
  let last = 'no answer';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/health`);
      const body = await res.text();
      if (res.status === 200) return;
      last = `${res.status} ${body}`;
      if (res.status === 503) die(`server is up but degraded: ${body}`);
    } catch (err) {
      last = String(err);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  die(`server never became healthy: ${last}`);
}

await waitForHealth();
// prefs-api's people's rows (music reviews), on the edge. The server holds no service key here, so the
// stand-in expects none: the stats specs need `stats-disabled`, and `sounds.test.ts` proves the key is sent.
const prefs = createPrefsRowsStandIn({
  app: 'cardtable',
  serviceKey: '',
  userOfKey: (key) => Object.values(FRIENDS).find((f) => f.key === key)?.userId ?? null,
  nameOf: (userId) => Object.values(FRIENDS).find((f) => f.userId === userId)?.name ?? null,
});
const edge = await startEdge({ port: EDGE_PORT, upstreamPort: SERVER_PORT, secret, prefs, vendorDir: resolve(RUN_DIR, 'vendor') });
console.log(`[e2e-harness] server :${SERVER_PORT}, edge :${EDGE_PORT} — ready`);

function shutdown(): void {
  server.removeAllListeners('exit');
  server.kill('SIGTERM');
  edge.close();
  serverLog.end();
  rmSync(WEB_DIR, { recursive: true, force: true });
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

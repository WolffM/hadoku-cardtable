// Loaded before every unit file (root `vitest.config.ts` `setupFiles`): the shell's app id, which
// `main.tsx` and `embed/index.tsx` set before anything renders, and what every test starts and ends
// on, each below with why.
import fs from 'node:fs';
import { open } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { setImmediate } from 'node:timers';

import { forgetSoundedForTests } from '@hadoku/game-ui/sound/once.ts';
import { configureShell } from '@hadoku/ui-shell/app-id';
import { configure } from '@testing-library/dom';
import { afterEach, beforeAll, beforeEach, expect } from 'vitest';

import { APP_ID } from '../app-name.ts';

configureShell({ appId: APP_ID });

// Under test, flushing a file to disk costs nothing. A durable write (a room or draft snapshot, a
// user, the claw agent's manifest) syncs before its rename so it survives a power cut, which no test
// can observe; what it costs is the disk's time, on the test's clock. At +300 ms a sync, a stalled
// claw disk's, seven store and agent tests ran past 5 s (hadoku-cardtable#303, #277). The writers
// keep calling it, so a spy on `fsyncSync` still sees every call, and the rename that makes a write
// atomic is untouched. Patched here, before any test file loads, so every writer gets it.
const flushed = (_fd: number, done: fs.NoParamCallback): void => process.nextTick(done, null);
Object.assign(fs, { fsyncSync: () => undefined, fdatasyncSync: () => undefined, fsync: flushed, fdatasync: flushed });
syncBuiltinESMExports();
const anyHandle = await open(import.meta.filename, 'r');
const handleProto = Object.getPrototypeOf(anyHandle) as { sync(): Promise<void>; datasync(): Promise<void> };
await anyHandle.close();
handleProto.sync = async () => undefined;
handleProto.datasync = async () => undefined;

// A one-shot cue sounds once a page (`once.ts`); every test is a page of its own.
beforeEach(forgetSoundedForTests);

/** A test of the site's UI or of a game's (`games/<name>/ui`). */
const UI_TEST = /\/(apps\/ui|games\/[^/]+\/ui)\/src\//;

// Every UI test, the site's and Magic's (`games/magic/ui`), sees the game wired as the app wires it (`./composition.tsx`). Imported once the test file
// has been, so the parts registered are the ones its own `vi.mock`s replaced. A file that replaced a
// registering module outright (a factory with no `register…`) has opted out of that part, and of the ones after it:
// `play/live/matchStart.test.ts` (route.ts, sound/index.ts) and `screens/gauntlet/sounds.test.ts` (sound/index.ts).
beforeAll(async () => {
  if (!UI_TEST.test(expect.getState().testPath ?? '')) return;
  try {
    (await import('./composition.tsx')).composeGame();
  } catch (error) {
    if (!/^\[vitest\] No "register\w+" export is defined on the .* mock/.test(String((error as Error).message))) throw error;
  }
});

// Every UI test starts with no card's art known, asked of a server that knows none: a card asked
// for by its name (`GET cards/art`, `screens/libraryPeek.ts`) is otherwise asked of jsdom's own
// `fetch`, which cannot read a relative URL, and the cache is module-wide, so one test's answers
// would be the next one's. A test about art answers it with `resetNamedArtForTests` itself.
beforeEach(async () => {
  if (!UI_TEST.test(expect.getState().testPath ?? '')) return;
  (await import('@hadoku/magic-ui/screens/libraryPeek.ts')).resetNamedArtForTests(async () => new Response(JSON.stringify({ art: {}, mine: {} })));
});

// testing-library's `waitFor` default of 1 s is a hang detector locally and a
// load detector there — the same frame-timing case that reddened the deploy gate
// twice on d460e2d (2026-10-08) was green in 421 ms locally. Under CI the wait is
// five seconds; a test that passes its own `{ timeout }` keeps it.
configure({ asyncUtilTimeout: process.env.CI ? 5_000 : 1_000 });

// Every test ends on an event-loop turn. Vitest runs a file's tests as one chain
// of promises, and a file of synchronous renders never yields a macrotask between
// them, so a reply from the main thread to anything the worker asked mid-file —
// a module a component imports lazily, the runner's own task updates — sits
// unread until the file ends. Its 60 s RPC timer is read first: Board.test.ts
// ran 64 s on a CI runner and threw 13 unhandled `Timeout calling "fetch"` (the lazy
// artist table) and `"onTaskUpdate"` errors after every test passed (0b7196e,
// 2026-10-12). `node:timers` is the real setImmediate, not a test's fake one.
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

// A server test's room and draft writes land off the event loop, through the process's one
// writer (`packages/game-server/src/persist/snapshot-writer.ts`, which keeps it under this key):
// every test ends with them landed, so a file's `afterAll` never deletes a directory mid-write.
// Read by its key, not imported: a UI test loads no server code.
const SNAPSHOT_WRITER = Symbol.for('hadoku.game-server.snapshotWriter');
afterEach(async () => {
  await (globalThis as { [SNAPSHOT_WRITER]?: { idle(): Promise<void> } })[SNAPSHOT_WRITER]?.idle();
});

// Every test starts on the app's own page. A room's page is a PATH (`screens/route.ts`), which a
// test's `location.hash = ''` would not reset, so one test's room would be the next one's start.
beforeEach(() => {
  if (typeof history !== 'undefined') history.replaceState(null, '', '/');
});

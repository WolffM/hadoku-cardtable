# tests-e2e: refactor findings

Scope: `e2e/` (461 entries, ~81k lines at top level) and every `*.test.ts(x)` / `*.jvm.test.ts` (598 unit,
155 JVM) in the scan checkout at d4a29b555. Nothing was run. Baselines read: `jscpd-tests/jscpd-report.json`
(398 clones), `knip.txt`, `scripts/ci/jvm-seconds.json`. All line numbers are in the scan checkout.
"net lines" is test code unless it says non-test; no finding changes product code except where noted.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| TE-1 | util | every Forge e2e spec, e.g. `e2e/af61-phyrexian.spec.ts:23-29,…finally`; helper `e2e/play/harness.ts:635` | The same 7-line frame around every Forge test: `test.skip(!forge.ok, …)`, `if (!forge.ok) return;`, `const stack = await startPlayStack(forge)`, `try {`, `} finally {`, `await stack.stop()`, `}` (plus `seated?.alice/bob.context.close()` in 102 of them) | `test.skip(!forge.ok, forge.ok ? '' : forge.reason)` ×569 in 357 files; `if (!forge.ok) return;` ×571; `startPlayStack(forge)` ×570 bare + 9 with env; `stack.stop()` ×584; `seated?.alice.context.close()` ×102. No `test.extend` exists anywhere in `e2e/` | One Playwright fixture in `e2e/play/harness.ts` (`forgeTest = test.extend<{ stack: PlayStack }>`; skip-with-reason in the fixture, `stop()` in teardown, an option for `env`), and a `seated` teardown helper. Codemod the 357 files | ≈ −3,900 test (≈7 × 565 tests, + 2 × 102 closes) | med: a codemod over 357 specs needs a full Forge run (`full=true`) to prove; teardown order (contexts before `stack.stop`) must be kept | verified (pattern); likely (exact count after variants) |
| TE-2 | dup | `packages/game-server/src/telemetry.test.ts:51-143,189-251`; `base-path.test.ts:52-117`; `busy.test.ts:39-81` vs `packages/service-kernel/src/{telemetry/telemetry,http/base-path,lifecycle/busy}.test.ts` | After the w93 kernel move, game-server's tests still re-test kernel functions: `firstSeen` is imported straight from `@hadoku/service-kernel/telemetry` (`telemetry.test.ts:9`) and tested case for case with the kernel's; `checkBasePath`/`checkBundle`/`probeIndex` straight from `@hadoku/service-kernel/http` (`base-path.test.ts:18`); `isLocalProbe` is a bare re-export (`busy.ts:26`) | jscpd: 142 lines telemetry, 54 base-path, 19 busy; identical `it()` titles (listing in §TE-2) | Keep only what the adapter adds: one `monitoringSink` test that it stamps `service: 'cardtable'` and names `CARDTABLE_SERVICE_KEY`, `diagnosticPage`/`isEmbedEntry` naming, `busyReport`. Move the 3 base-path cases the kernel lacks (sendIndex-agreement, two favicon cases) into the kernel's test, delete the rest | ≈ −230 test (−260 here, +30 in kernel) | low | verified |
| TE-3 | dup | 10 specs define `battlefieldNamed` (`e2e/ww-creature-state.spec.ts:33`, `af70-flyer-sway:35`, `ax-atraxa:33`, `ch-choice-tags:28`, `em-emblems:107`, `fx-effects:100`, `kw-granted-tags:42`, `st-narset-effect:31`, `w70-damage-pt:60`, `af413-weight:108`); 6 redefine `offeredNamed` (`drag:66`, `w51-control-box:75`, `w56-numbers:55`, `w63-yield:34`, `w69-perf:42`, `w70-damage-pt:78`); 5 `handCardNamed` (`arrows:48`, `w49-counterspell:47`, `w53-prompt-words:53`, `w60-waiting:32`, `w62-condescend:38`); 4 `ownNamed` (`ee-thicket:32`, `must-attack:31`, `w53-type-pill:32`, `w64-river:37`); 3 `handIds` (`drag:74`, `hc-hand-click:29`, `presence:547`) | Local copies of helpers `e2e/play/board.ts` already exports (`offeredNamed:184`, `offeredCard:193`, `handCardNamed:1062`, `ownNamed:1076`) and `play/hand-frames.ts:184` (`handIds`) | Read both copies: `drag`'s `offeredNamed` and `arrows`'s `handCardNamed` are byte-identical to board.ts; the `w51/w56/w63/w70` `offeredNamed` are `offeredCard(page, name, { zone: 'hand', timeout: 30_000 })`; `battlefieldNamed` is 16 identical lines ×10 (em-emblems adds apostrophe folding) with no shared copy. This is most of jscpd's `ww-creature-state` cluster | Import from board.ts; add one `battlefieldNamed(page, owner, name)` (with the apostrophe fold) to board.ts | ≈ −300 test | low | verified |
| TE-4 | perf | `games/magic/server/src/play/scenario.ts:400,460-463,630-633`; 116 JVM suites import it | Every `startScenario` builds its own `jvmHostFactory(config, { warm: false })`, and `stop()` kills that JVM and waits for `liveJvmCount() === 0`. So each scenario pays a cold JVM boot + Forge resource load, serially (`--fileParallelism=false`, `forge.yml:866`) | ≈242 `startScenario`/`jvmHostConfig` calls in JVM suites; `mana-sources.jvm.test.ts` (141 claw-s) boots 6+ JVMs, one per row (`:198,219,249,277,311,341`); production hosts `MATCHES_PER_JVM = 25` matches per JVM (`packages/game-server/src/play/local-jvm.ts:220`). Total forge-jvm weight 2,365 claw-8 s over 123 timed suites | One host factory per file (or per worker) shared by every `startScenario`; `stop()` stops the match, not the JVM; only suites that test JVM death (`liveness`, `h12-host-fatal`, `h16-stranger`, `match-slots`) keep their own. Measure first: the `[jvm-…]` spawn→ready time in a suite's host log × scenarios per shard | ≈ −10 non-test; time: unknown until measured | med: matches would share a JVM as in prod; a leaked thread from one scenario could now affect the next | likely |
| TE-5 | dup | 21 JVM suites define `waitUntil` (e.g. `match-slots.jvm.test.ts:88`, `h12-host-fatal.jvm.test.ts:36`, `socket-thoughtseize.jvm.test.ts:198`, full list §TE-5); 9 unit tests too (`play/host.test.ts:92`, `play/socket.test.ts:246`, `room/socket.test.ts:313`, `room/tournament-sim.test.ts:286`, `history/drafts.test.ts:93`, `play/parked.test.ts:81`, `game-server/.../relay-socket.test.ts:165`, `room/session.test.ts:111`, `game-ui/.../relay-channel.test.ts:70`) | `scenario.ts:250` already exports `waitUntil(p, label, ms, dump?)`; vitest 3 has `vi.waitFor` (already used in 10 files) | Read: the copies differ only in poll interval (25 vs 50 ms) and an optional `detail: () => string` | JVM: widen `scenario.ts`'s 4th arg to `Scenario \| (() => string)` and import it. Unit: `vi.waitFor` | ≈ −200 test, +2 | low | verified |
| TE-6 | truth | `e2e/harness.ts:200-217` (no `CARDTABLE_CATALOG`) vs `e2e/play/harness.ts:162,700`; `games/magic/server/src/config.ts:139` | The draft-spec server (`webServer`) leaves `CARDTABLE_CATALOG` unset, so it reads the host's `~/.local/share/cardtable/catalog/cards.json`: the real catalog on hokon, nothing on a claw. The play harness pins the committed fixture `e2e/fixtures/sets-catalog.json` for exactly this reason (its comment, `:153-161`) | Read both env blocks; the two harnesses already disagree here (and on `CARDTABLE_DRAFT_BOT_PICK_MS`'s override). ~12 env vars are written twice | Set `CARDTABLE_CATALOG: PLAY_CATALOG` in `e2e/harness.ts`; better, one `serverEnv()` both harnesses spread | +1 (fix); −15 with shared env | low | verified (env); likely (that a draft spec's result depends on it) |
| TE-7 | dup | `e2e/w90b-ready-ring.spec.ts` (156) vs `.phone.spec.ts` (209); `e2e/w90d-gauntlet-board.spec.ts` (163) vs `.phone.spec.ts` (152) | Whole-file copies per viewport, and they have ALREADY diverged: the phone copy got `waitForSettledSeats` (`w90b…phone.spec.ts:119-149`, fixing CI 41428988383 / 41431333605) and the desktop copy did not | jscpd 103 + 63 lines; `diff` of the pair is viewport, a `noSideways`, `.tap()` vs `.click()` and log tags | Do what `w90a-chat-before-join.ts` / `two-arrows.ts` / `mana-floating.ts` already do: one scenario module, two ≤20-line specs passing the viewport | ≈ −250 test | low (applies the phone fix to desktop too) | verified |
| TE-8 | truth | 17 literal copies of the room settings defaults in `apps/ui/src/rooms/rooms.test.ts`, `games/magic/server/src/http/rooms.test.ts`, `room/lobby.test.ts`, `ui/src/front/{RoomSeats,roomCard,roomFilters,wildcardItems}.test.ts`, `ui/src/rooms/{RoomList,warm}.test.ts`, `ui/src/screens/constructed.test.ts` | `{ handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: {…}, draftBots: 'model', botsPlay: true, deckEdits: true }` mirrors `DEFAULT_ROOM_SETTINGS` (`packages/shared/src/room-requests.ts:155`) by hand | All 17 agree today; adding a setting means editing 17 test literals (and the `roomFilters/roomCard/wildcardItems` `room()` factory is itself a 52-line jscpd clone ×3) | `{ ...DEFAULT_ROOM_SETTINGS }` in fixtures; keep one literal pin in `room-requests`'s own test. Share the `room()/pod()/table()` factory of the `front/*` tests in one test-support file | ≈ −130 test | low | verified |
| TE-9 | util | 27 unit tests: `process.env.EDGE_AUTH_SECRET = EDGE_SECRET; delete …INSECURE_NO_EDGE_AUTH; vi.resetModules(); xMod = await import(…)` (e.g. `games/magic/server/src/gate.test.ts:47`, `http/drafts.test.ts:57`, `http/events.test.ts:35`); 37 files hand-build `x-edge-auth` headers (78 sites) | The kernel's edge auth reads the secret at module load (`packages/game-server/src/kernel.ts` → `edgeAuth`), so every server test re-imports its modules dynamically after setting env | 26 of 27 use the same `'test-edge-auth-secret'` | `test.env.EDGE_AUTH_SECRET` in `vitest.config.ts` (the gate test keeps its own), static imports, and one `edgeHeaders(user, tier)` test helper in `@hadoku/game-server` (platform, no Magic) | ≈ −250 test | low-med: a test that relies on module re-import for isolation must keep `resetModules` | likely |
| TE-10 | dup | `e2e/room-hub.spec.ts:64-89`, `e2e/table-resolve.spec.ts:40-58` vs `e2e/play/tournament.ts:17,104,110` | Local `routeRealIdentity` (byte-identical, its own comment cites the other file as the source), `sitPickReady` (inlined `sit+pickDeck+ready`), `concedeToResult` (identical) | Read all three | Import from `play/tournament.ts` | ≈ −45 test | low | verified |
| TE-11 | paths | `e2e/play/browser.ts:62` (`openFriend`) vs local `open()`/`join()` in `cm-room-modes:29`, `room-mode:74`, `streamed-live:122`, `w48-format-tabs:38`, `w50-sound-builder:154`, `w88f-deck-grid:35`, `seat-tenure:41`, `pod-leaver-tools:42`, `draft-timer-midway:38`, `draft:166`, `w83b-draft-rope:61`, `draft-bots:17` | Two ways to open a signed-in browser: `openFriend` (cookie, prefs, Fast Mode, capture, trace) and ~13 local copies of cookie + `keepPrefsLocal` + ws capture. 38 spec files set `SESSION_COOKIE` by hand. `seat-tenure`/`pod-leaver-tools`/`draft-timer-midway` share ~55 more lines (`views`, `seatOf`, `pickedAt`, `ownPool`, `pickOne`; jscpd 66+27) | Read `seat-tenure:41-78` vs `pod-leaver-tools:42-78` (diff: one inlined arrow) | `openFriend` takes `{ fastMode?: false }`; the draft-view readers go in `podSeats.ts` | ≈ −200 test | low-med (a draft spec that must NOT be in Fast Mode needs the option) | likely |
| TE-12 | paths | text-matched priority passes: `af66-combat-priority:55,72`, `box-aim:47`, `combat-stop:63`, `end-step-stop:56`, `float-their-turn:58`, `af60-priority-cue:57`, `click-aim:114`, `modal-arrows:77`, `af50-combat-damage:212` vs `nextPhaseLive` (`e2e/play/board.ts:158`, 32 uses in 18 specs) / `holdsLiveWindow:1097` | Two ways to wait for and pass priority: regex over Forge's prompt string (`/^Priority:/` ×25, `/^Priority/` ×8, plus a phase regex) and the state locator board.ts documents as the replacement | The same `if (/^Priority:/.test(line) && /Main phase, (pre|post)combat/i.test(line) && (await enabledOk(p).count()) > 0) await clickOnce(…)` line in 6 specs | One `passPriorityIn(page, phase)` in board.ts on `nextPhaseLive` + the turn rail's phase (`play/combat.ts`'s `phaseOf`); the memory rule "drivers press by state, not text" | ≈ −40 test | med (driver loops are where e2e flakes live; prove the touched specs ×3) | likely |
| TE-13 | perf | `e2e/play/harness.ts:647-651,878` | Each Forge test's `startPlayStack` copies the whole built UI bundle (`cpSync(apps/ui/dist → tmp)`) and deletes it at stop: ~570 copies per full run, on top of a server spawn + warm JVM per test | The copy's two reasons (README "What runs") were a concurrent `vite build` and `send`'s dot-dir refusal; the second is gone (TE-14). A lane once could not delete a 403 MB lane-scratch dir of these (memory `e2e-tmpdir-no-dot-segment`) | One copy per Playwright run (the webServer harness already makes one, `e2e/harness.ts:118`) shared read-only by every stack. Measure: `du -sh apps/ui/dist` and the `[play-stack] up in … prepare N` line (`e2e/play/harness.ts:905`) in a forge-e2e log | ≈ −5; time: `prepare` ms × 570 | low | likely |
| TE-14 | dead | `e2e/harness.ts:116-117`, `e2e/play/harness.ts:648-650`, `e2e/README.md` ("works around `send`") | The "temp dir has a dot segment; set TMPDIR" refusals guard a failure that no longer exists: `sendIndex` now serves with `{ root: dirname }` (`packages/service-kernel/src/http/index.ts:223`) and statics via `express.static` (`server/server.ts:270`), and the kernel's own test proves a dotted tree serves (`service-kernel/src/http/base-path.test.ts:46,60`) | The guard is why lanes cannot use `~/.cache/lane-*` as TMPDIR (memory `e2e-tmpdir-no-dot-segment`) | Delete both guards and the README sentence | ≈ −8 | low (prove one e2e under a dotted TMPDIR) | likely |
| TE-15 | dup | `e2e/combat-perf.spec.ts:136-184` vs `e2e/w121d-frame-rate.spec.ts:46-89` (and `threadsOf` again in `e2e/perf/threads.ts:155`) | `Threads`, `threadsOf`, `selfByName`, `topOf` copied verbatim between two trace specs | jscpd 42+10 lines; read both | Move into `e2e/play/perf-trace.ts` (both already import it) | ≈ −50 test | low | verified |
| TE-16 | dup | `games/magic/server/src/play/socket-thoughtseize.jvm.test.ts:37-147` vs `socket-two-mana-pass.jvm.test.ts:33-129` (and `match-slots.jvm.test.ts:33-118` vs `reload.jvm.test.ts:40-112`) | Copied socket harness: `beforeAll` env/resetModules, `boot()` (express + edge + socket.io + `attachPlay`, 32 lines each), `edgeHeaders`, `connect()`/`Peer`; 8 test files attach `attachPlay` with their own harness | jscpd 107 + 70 lines | One `play/testing/socket-harness.ts` (Magic, next to `scenario.ts`) | ≈ −180 test, +60 | low | verified |
| TE-17 | dup | `e2e/w90c-touch.ts:60-75` (`swipe`) vs `e2e/play/phone.ts:184-205` (`touchDrag`/`swipe`); `e2e/play/w32.ts:355` (`touchDrag`, same name, different signature) | Three CDP touch-drag implementations; `w90c-touch`'s `swipe` is `phone.ts`'s plus a `settleMs` | `Input.dispatchTouchEvent` hand-rolled in 6 files | `w90c-touch` imports `phone.ts`'s `swipe`; rename `w32.ts`'s to `touchDragTraced` built on `phone.ts`'s | ≈ −20 test | low | verified |
| TE-18 | truth | `e2e/package.json:9,10` | The `node --test` checker file list is written twice (`test` and `test:checker`); `e2e/promo/frame-list.test.ts` is in neither and runs nowhere (no workflow names it; needs `ffmpeg`, knip "unlisted binary") | Read package.json; `git grep frame-list` | `test` calls `test:checker`; either add frame-list where ffmpeg exists or mark it a manual rig check in its header (it already says "node --test e2e/promo/frame-list.test.ts") | −1 | low | verified |

## TE-1: the Forge test frame

Every jar-gated spec repeats the gate and the teardown by hand. Typical (`e2e/af61-phyrexian.spec.ts`):

```ts
const forge = forgeAvailability();
const titled = makeTitled(forge);
test(titled('…'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  let seated: ScenarioMatch | null = null;
  try { … } finally {
    await seated?.alice.context.close();
    await seated?.bob.context.close();
    await stack.stop();
  }
});
```

A fixture (`forgeTest('…', async ({ browser, stack }) => …)` with `test.use({ stackEnv: … })` for the 9
callers that pass env) moves the skip, the start and the stop out of 565 bodies and removes one indent
level from each. `makeTitled` stays (CI judges a skip by its title: `scripts/ci/e2e-rerun.test.ts:53`), so
the fixture must keep the same skip reason. `play.spec.ts:2035`'s `stack.stop({ reap: false })` is the one
caller that stops differently and keeps its own frame. This is the largest test-line cut available, but it
touches every Forge spec: land it as one mechanical commit with its own full Forge run, never inside a
behaviour lane.

## TE-2: game-server tests that re-test the kernel

| game-server test | kernel test it duplicates | why it is a duplicate |
|---|---|---|
| `telemetry.test.ts:51-143` `monitoringSink` (5 cases) | `telemetry/telemetry.test.ts:49-162` (same 5 titles) | the adapter only adds `service`/`serviceKeyEnvVar` (`telemetry.ts:59-61`) |
| `telemetry.test.ts:189-251` `firstSeen` (2 cases) | `telemetry.test.ts:202-252` | `firstSeen` imported from the kernel itself (`:9`) |
| `base-path.test.ts:52-117` `reading is not serving`, `checkBundle` | `http/base-path.test.ts:40-76` | functions imported from `@hadoku/service-kernel/http` (`:18`) |
| `busy.test.ts:39-53` `isLocalProbe` | `lifecycle/busy.test.ts:7-21` (same 3 titles) | `busy.ts:26` re-exports the kernel's |
| `busy.test.ts:55-81` `busyHandler over real HTTP` | `lifecycle/busy.test.ts:32-58` | same three cases; only `busyReport` is cardtable's and it has its own block |

Not duplicates, keep: `telemetry.test.ts:153` (reports hosting `Alerts`, cardtable composition),
`:253-302` (cardtable's `perCallerLimit` binding), `base-path.test.ts:119-135`, `busy.test.ts:15-37`,
`http/client-events.test.ts` (binds cardtable's `PageEventSchema`, its cases are cardtable's),
`usage-capacity.test.ts` (binds `ART_REDIRECTS`, `attachUsage`).

## TE-4: one JVM per scenario

`scenario.ts:457-463` says why the JVM is killed rather than stopped cleanly (4.4 s clean stop); it does not
say why a JVM per scenario. Production's host already places up to 25 matches in one JVM and routes by
match id, so the jar supports it. Before changing anything, measure on a claw: for one heavy suite
(`mana-sources`, `chosen-sets`, `scenario-start`) the time from `startScenario` to `whenRunning` with a fresh
JVM vs a second match in an already-booted one. If boot is most of it, a per-file shared factory cuts
the JVM shard time by roughly (scenarios − 1) × boot. Suites that assert on JVM count or kill the JVM keep
the current behaviour. The e2e side has the same shape (a server and a warm JVM per test via
`startPlayStack`), larger and riskier; the `[play-stack] up in … server healthy …, warm JVM up …` line
(`e2e/play/harness.ts:905`) is the number to collect first.

## TE-5: the 21 JVM `waitUntil` copies

`library-match:51`, `art-pins:49`, `auto:103`, `h12-host-fatal:36`, `h16-stranger:41`,
`hand-smoothing:57`, `liveness:47`, `match-slots:88`, `match:78`, `mulligan-cap:29`, `mulligan:56`,
`multi-match:45`, `phyrexian:43`, `recording/rebuild:60`, `recording/recorder:37`, `reload:98`, `seed:51`,
`socket-thoughtseize:198`, `socket-two-mana-pass:129`, `start-queue:69`, `w71-chooser:65` (all under
`games/magic/server/src/play/` except `http/library-match`).

## Checked and NOT a finding

- **Skipped/dead specs.** None. The 569 `test.skip(!forge.ok, …)` are the jar gate CI asserts on
  (`scripts/ci/e2e-rerun.test.ts:53`); the only other skips are `streamed-live.spec.ts:184,303` (Docker
  availability) and `w128a-restart-one-claw.spec.ts:76` (never on hokon). No `test.fixme`/`describe.skip`/
  `it.skip` in the tree; JVM suites use `describe.skipIf(!available.ok)`, the same gate.
- **knip's e2e "unused files"**: `e2e/promo/*.promo.ts`, `e2e/tour/*` have their own
  `playwright.config.ts`; `e2e/make-fixture.ts`, `e2e/play/make-fixture.ts`, `e2e/fixtures/build-sets-catalog.ts`
  are CLI scripts named in their own headers and in `e2e/README.md`. **knip's e2e "unused exports"**
  (`askingNow`, `castWatch`, `ringCentre`, `totalCpuPerS`, `reapJvms`, …): every one is used inside its own
  file; they are over-exported, not dead. Dropping `export` saves nothing.
- **Wave specs that look superseded but are not**: `w79b-stack` (six-deep stack faces + arrows) vs
  `w87b-stack` (arrow hop length, brackets at 1920×1080) vs `wresolve-chain` (resolution pacing): different
  assertions, shared setup only. `rt-restart-turn` vs `w128a-restart-one-claw`: the second is the one-claw
  restore path. `combat-perf` vs `w121d-frame-rate`: different measurements (only the helpers in TE-15 are
  copies). `af64-mulligan-order` vs `mulligan-others`, `admin-tools` vs `w83c-leader-tools`: setup clones
  only (covered by TE-11's helpers), different claims.
- **JVM pairs**: `scenario-countered-counterspell` vs `scenario-w46-b-counterspell` (resolution vs the stack
  item's targets, the header says so); `w65-yield-wire` vs `yield` (wire frame vs prompt text, deliberate);
  `sanctum-worldbreaker` vs `worldbreaker` (two cards, shared driver lines only). `two-mana-pass` +
  `socket-two-mana-pass` are wave-35 regression chases that may now be covered by `mana-sources`/`auto`, but
  I did not prove the overlap: suspect, not listed.
- **`library-match.jvm.test.ts` (258 claw-s, the slowest)**: already `[nightly]`-gated (`:86`).
- **`jvm-seconds.json` lacks 32 of 155 suites**: by design, `jvm-shards.ts:27` weights a missing file.
- **Long fixed sleeps** (500 literal `waitForTimeout`s, ~594 s if each ran once): the long ones
  (`pod-leaver-tools:131` 8 s, `w81-replay:202` 8 s, `w69-reveal:135` 6 s, the 3 s family) are negative holds
  ("nothing happens for N s") or measurement windows (`fly-jump:254` 25 s). A poll cannot replace a
  negative hold; not listed. The short ones (16–300 ms) sit inside drivers; TE-12 removes some.
- **`e2e/harness.ts` vs `e2e/play/harness.ts`** as two server-start paths: they serve different projects
  (one webServer for draft specs, a stack per Forge test) and must stay two; only the env block (TE-6) and
  `waitForHealth` are worth sharing.
- **`http/client-events.test.ts` vs the kernel's**: jscpd flags 23 lines of express harness, but the cases
  test cardtable's schema binding.

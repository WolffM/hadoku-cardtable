# big-tests: refactor findings

Scope: the 31 test files of `big-files.txt` (every `.test.ts`/`.spec.ts` over 1,000 lines, `e2e/play/board.ts`, and
`scripts/stress/tournament/fire-drill.spec.ts`). Read in the clean checkout `refactor-scan-2` (detached at e0b1c4dae);
every line number is that tree's. Nothing was run. The timings come from the CI logs of the last three green `ci.yml`
runs on main: 46707842467 (e0b1c4dae), 46686574217 and 46674113099 (`gh api …/jobs/<id>/logs`, the `✓ <file> (N tests) <ms>`
lines). Already planned, so not re-proposed here: TE-1…TE-18 and w141's lanes A–D. A row says so where it touches one of them.

"net lines" counts test code (`*.test.*`, `*.testing.ts`, `e2e/**`, `scripts/stress/**`) unless it says non-test.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| BT-1 | split | `games/magic/ui/src/play/live/LiveBoard.test.ts:372-399` (`liveBoard()`), whole file (6,947 lines, 50 describes, 324 tests as run) | **The deploy gate waits on this one file.** `check` needs `unit (1/2)` and `unit (2/2)` (`ci.yml:257`). In all three runs `unit (2/2)` was the slower shard, and LiveBoard.test.ts ran for nearly all of it. vitest runs one file on one worker, so the shard's other three workers sit idle while it finishes | LiveBoard.test **240 / 311 / 522 s** against shard 2/2 Duration **243 / 315 / 527 s**. Shard 1/2 took 205 / 158 / 447 s. Per test: p50 704 ms, p90 1,196 ms (run 46707842467), flat across describes. Every test pays `liveBoard()`: a socket.io replay server, the whole fixture replayed, and `LiveBoard` mounted **before** the frames, so it renders once per frame. `gestures.test.ts:167-171` already moved its mount after delivery: *"those 27 renders were three quarters of this setup"* | (a) Mount `LiveBoard` after `stats.applied` reaches `frames.length`, as `gestureBoard()` does. 0 lines; measure it on one ci.yml run. (b) Split by subject into six files of 43–56 tests each, plus `LiveBoard.testing.ts` (helpers `:372-446`, `:1543-1572`, `:3637-3700`). Ranges: **prompts** 447-1442 · **controls** 1443-2916 · **turn** 2917-4117 · **result** 4118-5122 · **waiting** 5123-6028 · **decisions** 6029-6948. The five `vi.mock` blocks (`:121-326`) are hoisted per file, so each part keeps only the mocks its describes use. Precedent: `LiveBoard.w136.test.ts` | (a) 0; (b) +250 to +600 (repeated imports and mocks). The growth buys gate time: shard 2/2 falls to roughly gestures' 119–251 s, and the gate to whichever shard is slower | low (pure move; titles kept) | verified (timings); likely (gain from a) |
| BT-2 | split | `games/magic/ui/src/play/live/gestures/gestures.test.ts` (5,095 lines, 28 describes, 224 tests; no `vi.mock`) | The second-longest unit file, on the same shard as BT-1. It becomes shard 2/2's long pole once BT-1 lands | 118.8 / 251.3 / 150.3 s in the three runs, ≈ 530 ms a test | Four files plus `gestures.testing.ts` (preamble `:1-359`: `gestureBoard`, `deliver`, the frame builders, `cardEl`/`faceEl`/`boxAt`…): **drag** 360-1328 (45 tests) · **combat** 1329-2843 (66) · **cast** 2844-3675 (35) · **played** 3676-5096 (70). With no module mocks, a part costs only its imports | ≈ +120 (imports ×4) | low | verified |
| BT-3 | split | `games/magic/ui/src/play/Board.test.ts` (6,720 lines, 67 describes, 347 tests); `games/magic/ui/src/play/fixtures.ts:81-84` | Shard 1/2's longest file. Each `renderBoard()` with no view (`:124-127`, 314 calls, 86 more explicit `boardFromFixture`) parses and folds the whole fixture again (`expectWirePackets` + `foldPackets`) | 92.6 / 117.3 / 68.5 s; shard 1/2 205 / 447 / 158 s (the matrix test and `apps/server/src/index.test.ts` are its other long files) | Four files plus `Board.testing.ts` (`:1-249`: one `vi.mock` `:77`, `renderBoard`, `stubBox`, `layOut`, `dragCard`): **render** 250-2062 (84) · **drag** 2063-3104 + 4683-5611 (101) · **cards** 3105-4682 (87) · **marks** 5612-6721 (67). Separately, measure a module-level memo of the folded fixture view (cloned per call) before keeping it | +150 | low | verified (split); suspect (memo gain, unmeasured) |
| BT-4 | dup | 121 `*.jvm.test.ts` files, e.g. `play/restore.jvm.test.ts:25,128,132,179,…` (23 returns), `play/auto.jvm.test.ts:222,226,612,1004,1333` | **TE-1's frame, on the JVM side, which TE-1 does not cover.** Every jar suite hand-writes the gate three times over: `const title = available.ok ? '<name>' : \`<name> — SKIPPED: ${available.reason}\``, then `describe.skipIf(!available.ok)(title, …)`, then `if (!available.ok) return;` inside every test, only to narrow the type for `available.config` | `git grep -c`: 259 `if (!available.ok) return;` in 121 files; 146 title ternaries (125 of them 3 lines long); 161 `describe.skipIf(!available.ok)` in 157 files; 277 `available.config` uses. 130 of 145 titles are exactly `${name} — SKIPPED: ${reason}`; 15 shorten the skipped spelling only | One `forgeDescribe(name, (config) => { … })` in `play/scenario.ts` (testSupport). It writes the same title, does the `skipIf`, and hands the body a narrowed `config`. Codemod: drop the title const and every `if (!available.ok) return;`, and `available.config` becomes `config` on the same line. `judge-jvm-report.sh` pins by full name and its lists are empty. With the jar present, every name is unchanged | ≈ −640 test, +12 | low-med: one mechanical commit, proven by one full forge-jvm run (`full=true`) | verified (counts) |
| BT-5 | dup | `LiveBoard.test.ts:647,1587,5841` (`buttonFrames` ×3; its own comment at `:1586` says it is "repeated here"), `:2276,2547-2553,2661,2672,2855,3227,3229,3656,5146,5381,5774,6031,6033,6272,6577`; `gestures.test.ts:194-291` (11 builders); `live/match.test.ts:886-993,2740,3424,3659` (13); `server/play/auto.test.ts:389,399,539,2249`; `server/play/match.test.ts:733,2984,2994,4252,4368`; `live/pace.test.ts:664,665,1267`; `LiveBoard.w136.test.ts:61`; `stats/stats.test.ts:235`; `recording/position.test.ts:20` | Forge's notify frames (`showPromptMessage`, `updateButtons`, `setSelectables`, `setWeaklySelectable`, `setHighlighted`, an `applyDelta` packet, the phase delta) are rebuilt by about 58 local builders. The copies differ only in owner id, labels and `focus1`. Inline literals: 269 `showPromptMessage` in 75 test files | Read: gestures' `prompt` and `selectables` are character for character match.test's; its `actionable` lacks match.test's `manaOnly`. The three LiveBoard `buttonFrames` differ only in `parseFrames` vs `map(parseServerFrame)` and one optional `manaLost` | `games/magic/packages/forge-wire/src/frames.testing.ts` (Magic; `*.testing.ts` is left out of publish, `scripts/publish/build.ts:31`): `promptFrame(msg, { player, card })`, `buttonsFrame({ owner, label1='OK', label2='Cancel', enable1, enable2, focus1, manaLost })`, `selectablesFrame`, `weaklyFrame(ids, manaOnly?)`, `highlightFrame`, `deltaFrame(seq, objectDeltas)`, `phaseDelta(seq, phase, turn)`. Raw objects; UI callers parse. Delete the local builders; inline literals are optional follow-up | ≈ −250 (builders only) | low | verified (sites); likely (net) |
| BT-6 | dup | `server/play/match.test.ts:65-131` vs `server/play/auto.test.ts:643-738`; 31 more `createMatchRegistry({…})` in match.test.ts (`:234,286,320,349,1708,1719,1778,1805,1908,1926,1964,2293,2434,4932,5387,5423,5497,5521,5641,5704,5731,5822,5897,5910,5928,5962`, …) | Two copies of the Match unit harness: `Harness`, `harness()` (a replay factory, a registry with `overGraceMs: 60_000`, emit into `sent`), `envelopesFor`/`frames`, `OPENING`, `OWN_CARD` and a 25-line `castOwn` that are the same ask and the same reply. match.test.ts then hand-builds the registry 31 more times to pass one extra dep (`seatAvatar`, `seatLook`, `seatsChanged`, `now`, `actSilenceMs`, `formatNames`, `ownerOnline`…) | Read both copies. `castOwn` differs only in how it pushes (`push()` vs `h.host.push`). `createMatchRegistry(` appears 32 times in match.test.ts | `play/match.testing.ts`: `harness(deps?: Partial<MatchDeps>, spec?: Partial<MatchSpec>)` returns `{ match, host, sent, logs, stops }`, plus `envelopesFor`, `OPENING`, `OWN_CARD`, `castOwn`. Both files import it. The per-describe harnesses (`avatarHarness`, `waitingHarness`, `table`, `running`) become one-line calls. `restart-known`, `parked` and `window-facts` may adopt it later | ≈ −180 | low | verified (copies); likely (net) |
| BT-7 | split | `server/play/placement/placement.test.ts` (1,665 lines); `server/play/host.test.ts` (1,491) + `play/fixtures/fake-bridge.mjs`; fake launchers `host.test.ts:1010-1052`, `placement.test.ts:65-109`, `packages/game-server/src/play/placement/coordinator.test.ts:53-71` | **The platform's hosting code is mostly tested from inside Magic.** placement.test.ts imports its subjects from `@hadoku/game-server/play/placement/{coordinator,alerts,audit,contract,fleet,rules}`. Its only Magic code is `ClawDraftbots` (`:22`, wired at `:243`) and the Bridge types (`:14`). host.test.ts tests `@hadoku/game-server/play/{host,local-jvm,jvm-transport,start-queue,diagnostics}` and touches Magic through types alone (`:31-32,78`); `fake-bridge.mjs` "plays no Magic" (its header). The platform's own placement test is 208 lines. Three hand-rolled fake `JvmLauncher`s do the same job | placement and host are what a second game hosts on (platform vision). `game-adapter.test.ts:20-24` already declares a toy line type with `alive/warm/ready/stopped`. host.test runs 58/58 on CI, the full-disk block included | Move host.test.ts and fake-bridge.mjs to `packages/game-server/src/play/`, typed on the toy line. Split placement.test: the draftbot cases (`failover` `:1222-1236` and the rig's `draftbots:` at `:243`) stay in Magic; the rest move with a no-op `DraftbotPlacement`. One `jvm-transport.testing.ts` fake launcher (options `deferredBoot`, `running`) replaces the three. No GPL headers to strip: Magic server files carry none (`git grep SPDX` = 0) | ≈ −60 (launchers); the move itself is ±0 | med: a placement rig that loses `ClawDraftbots` must still exercise the draftbot slice in Magic | verified (imports); likely (clean cut) |
| BT-8 | dup | `scripts/stress/tournament/fire-drill.spec.ts:185-421` vs `e2e/tourney-blb.spec.ts:246-570` | fire-drill is a fork of tourney-blb's pod player: `capturePack`, `openPlayer`, `topColours`, `choosePick`, `draft`, `build`, `look`, `stopHands`, `concede`. **The copies have already diverged.** Only tourney-blb carries the load fixes: 90 s timeouts (`:273-276`), `pickFromPack` instead of a raw click (`:345`), and the open Concede sheet (`:547-552`). fire-drill is also typechecked by nothing: `e2e/tsconfig.json:17` includes only e2e's own dirs, and the root `typecheck` covers packages only | Read both copies. `look` (27 vs 31 lines) and `draft` (30 vs 28) differ only in the fixes above; `stopHands` is byte-identical. All of fire-drill's and the hosting specs' relative imports still resolve today (checked) | `e2e/play/pod-player.ts`: the player type, `capturePack(page, wire?)`, `openPlayer`, `topColours`, `choosePick(p, pack, lean?)`, `draft(p, { upTo, stop })`, `look`, `stopHands`, `concede`. Both specs import it, and fire-drill's copy-into-e2e recipe still works. Add `scripts/stress/**/*.spec.ts` to a typechecked tsconfig (paths resolved against `e2e/`), or keep these specs as thin entry files | ≈ −180 | low (fire-drill is a manual rig; tourney-blb is proved on a claw) | verified |
| BT-9 | dup | 12 byte-identical `tempDir()`: `room/lobby.test.ts:137`, `http/rooms.test.ts:96`, `http/drafts.test.ts:82`, `http/sounds.test.ts:52`, `play/art-pins.test.ts:30`, `play/runtimes/relay-match.test.ts:398`, `room/{game-type-spec:54,lobby-ledger:24,multi-pod:34,pods:28,w83d-tournament-break:33}.test.ts`, `apps/server/src/plugins/external-games.test.ts:92` | `const dirs = []`, a 5-line `tempDir()` (`mkdtemp` + push) and a 3-line `afterAll` rm, differing only in the prefix | Read all 12. Class: 390 `mkdtemp` in 118 test files, 79 `rm(dir, { recursive: true, force: true })` in 52 | `packages/service-kernel/src/testing/temp-dirs.testing.ts` (platform, MIT): `const tempDir = tempDirs('cardtable-lobby-test-')`, which registers its own `afterAll`. The 12 first, the rest when touched | −90 (the 12) | low | verified (12); likely (class) |
| BT-10 | dup | `e2e/table-fit.spec.ts:631-675` vs `e2e/play/enter.ts:44-83` (`seatBoth`, `enterMatch`) | table-fit's `enterMatch` (94 lines) inlines `seatBoth` step for step: create the room, choose the pool, pick both decks, ready alice. It adds `summary.choice`, one screenshot between the two readies, and its own seat/zone waits | Read both | `seatBoth` returns `{ roomUrl, choice }`. table-fit calls it, takes its screenshot, readies bob, and keeps its sampler waits | −35 | low (one spec, ×1 claw proof) | verified |
| BT-11 | dup | `server/play/visibility.test.ts:282-642` (15 one-fact describes) | Each fact's test rebuilds the same fixture by hand | 18 × `const raw = fold(fixtureFrames())`, 12 copies of the same `ids(pid, zone)` arrow, 5 copies of the empty `applyDelta` packet, 43 `as Extract<StateFrame, …>` casts | A `beforeAll` fixture `{ gameView, onField, inTheirHand }` and `project(viewer, method, payload)`, which returns the narrowed frame | −90 | low | verified |
| BT-12 | dup | `server/http/rooms.test.ts:1537-1557` (ready), `:1669-1684` (leave), `:1790-1821` (start, own `refused` helper) | The "non-member gets the same 404 as a missing room and a malformed id" oracle check, written out per member-only route | Read the three | One `it.each` over `[method, path, body]` that asserts status, byte-identical text, `NO_MATCH` and nothing written | −30 | low | verified |
| BT-13 | dup | `styled()` at `LiveBoard.test.ts:1551`, `Board.test.ts:1238`, `screens/constructed.test.ts:154`; CSS comment strip and rule parsing at ~25 sites (`LiveBoard.test.ts:1508,1560,3595`, `Board.test.ts:1215,2460,2473,5377`, `numbers.test.ts:1583`, `placed.test.ts:1143`, `CoinToss.test.ts:29`, `tempo.test.ts:201`, …) | The same 6-line "put this CSS on the document, read the cascade" helper three times, differing only in the sheet. The same `/\/\*[\s\S]*?\*\//g` strip, then a hand rule split, about 25 times | Read the three `styled()` | `packages/game-ui/src/css-source.testing.ts`: `styled(css)`, `readSheet(dir, name)` (comments stripped), `declarations(css, selector)` | −40 | low | verified |
| BT-14 | dup | `type Box` + `rect(b)` + a `board()` that stubs `getBoundingClientRect` from a map: `live/{numbers:220-246,placed:130-153,presence:50-79,tempo:214-215,pt-impact:114-118,gestures/hand:29-38}.test.ts`; 34 hand-written fake DOMRects (`toJSON: () =>`) in 26 test files | One fake-layout pattern six times over | Read numbers/placed/presence: identical `Box`, `rect` and mount-and-stub loop; only the HTML and boxes differ | `packages/game-ui/src/fake-layout.testing.ts`: `fakeRect(box)` and `stubLayout(html, boxes)` returning `{ canvas }` | −40 | low | verified |
| BT-15 | dup | `const jvmHostFactory = (config, options) => jvmHostFactoryGeneric<BridgeLine, BridgeCommand>(…)` in 14 jar suites (`http/gate.jvm:14`, `play/{ai-cutoff:30,art-pins:43,auto:86,botgames:18,liveness:36,match:62,mulligan:42,seed:41,starting-life:35,w71-chooser:54}.jvm`, `play/placement/canary.jvm:11`, `play/recording/{rebuild:35,recorder:24}.jvm`) + `play/host.test.ts:38` | Fifteen copies of a Magic-typed alias, left by the platform move. In 10 of them an `import` follows the const (e.g. `auto.jvm.test.ts:86-87`), a codemod scar | `git grep` | One export, `forgeJvmHostFactory`, beside `jvmHostFactory` in `play/index.ts` (or in `scenario.ts`, which is testSupport and adds no non-test line) | −14 test, +0/+1 non-test | low | verified |
| BT-16 | dup | `e2e/draft.spec.ts:259-273` (`received`, `views`, `latestView`), `e2e/w83b-draft-rope.spec.ts:82-86` (`views`), `e2e/w69-librarytop.spec.ts:98` (`received`) | **An addendum to w141 B (TE-11).** B moves `views`/`received` out of seat-tenure, pod-leaver-tools and draft-timer-midway into `podSeats.ts` but misses these three. draft.spec's `received` reads every capture with no `dir === 'in'` filter; check that `draftEnvelopes` drops outbound ones before sharing it | Read all five | Use B's new `podSeats.ts` readers. draft.spec is already in B's lane for its opener | −15 | low | verified |

## BT-1 to BT-3: why only three of 31 are splits for speed

Unit CI runs vitest with `--shard=i/2` and 4 workers per shard. A file is the unit of parallelism, so a split helps only a
file that sets a shard's length. Measured per file, from the same three runs:

| file | s (run 1 / 2 / 3) | verdict |
|---|---|---|
| LiveBoard.test.ts | 240 / 522 / 311 | **long pole of 2/2, = the gate** |
| gestures.test.ts | 119 / 251 / 150 | split (next pole of 2/2) |
| Board.test.ts | 93 / 117 / 68 | split (pole of 1/2 with the matrix test) |
| tables.test, live/match.test, constructed.test, play/socket.test, host.test | 13–27 | no |
| deck.test, room/socket.test, match.test, rooms.test (http), placed, rooms.test (ui), auto.test, lobby.test, draftRooms, choices, numbers, presence, pace, visibility, adapter, placement | 0.4–18 | no |

So lobby.test (5,381 lines, 2–5 s), match.test (6,204 lines, 7–10 s), auto.test and the rest are not splits for speed. They
could be split for reading (lobby.test: rooms/formats/sweep 208-1063, series 1597-2148, seats 2149-2913, pods 2914-3849,
tournament 4025-4760, leader tools 4994-5245), but the brief asks for deletions, and those splits add lines. Listed here and
not as rows.

Order: BT-1(a) first. It changes no lines, and if the mount-after-delivery gain matches gestures' "three quarters", it may
cut the gate alone. Then the BT-1(b) split, then BT-2, then BT-3.

## BT-4: the frame

Today every jar suite repeats this, and its tests repeat the return:

```ts
const title = available.ok
	? 'restore from a turn-start snapshot, against real Forge'
	: `restore from a turn-start snapshot, against real Forge — SKIPPED: ${available.reason}`;
describe.skipIf(!available.ok)(title, () => {
	it('…', async () => {
		if (!available.ok) return;
		const s = await startScenario(available.config, …);
```

With the helper in `scenario.ts`:

```ts
forgeDescribe('restore from a turn-start snapshot, against real Forge', (config) => {
	it('…', async () => {
		const s = await startScenario(config, …);
```

The `[nightly]` suites keep their own `nightly` gate inside the body. A file with two describes (`restore.jvm.test.ts:128,543`)
calls the helper twice.

## BT-7: what moves and what stays

- **host.test.ts.** Everything moves, with `fake-bridge.mjs`. `SPEC` becomes a plain `MatchSpec`, and `Recorder` uses the
  toy line type. Two tests to read before moving: `the JVM's flags` (`:358`, `BRIDGE_JVM_FLAGS`, a platform export) and
  `bridge is compiled once per version` (`:382`). Both test `local-jvm.ts`.
- **placement.test.ts.** It moves except the draftbot slice. `rig()` (`:193-283`) takes `draftbots` as an option: the platform
  copy passes a no-op, and Magic keeps a short `placement-draftbot.test.ts` that wires `ClawDraftbots`.
- A second game then gets its hosting proof from the platform package, with no Magic in it.

## Checked and NOT a finding

- **Skips.** No `it.skip`, `todo`, `fixme` or `.only` in any of the 31. Conditional skips:
  - `table-fit` ×5, `play.spec` ×1, `draft.spec` ×2, `fire-drill` ×1: the jar gate (TE-1).
  - `auto.jvm`, `restore.jvm`: `describe.skipIf(!available.ok)`, true on every forge-jvm run (BT-4 is about the boilerplate,
    not the gate).
  - `host.test.ts:1408` `a full disk`: `skipIf(!canUnshare)` does run on the claws. 58/58 passed in all three runs, and the
    title carries no `SKIPPED`.
- **lobby.test.ts's 60 `if (!x.ok) return;`.** Each follows an `expect(x.ok).toBe(true)` (`:762` and `:983` have theirs a few
  lines up, at `:749` and `:979`), so none passes vacuously.
- **Guards on deleted features.** `Board.test.ts:250` (turn bar) and `LiveBoard.test.ts:1443` (Leave) stop a deleted control
  from coming back. They are kept on purpose.
- **`auto.testing.ts`** (`decideStop`, `isOwnMainPhaseEntry`). Thin readers of `judgeStop`/`readPromptFacts`, used by
  auto.test and auto.jvm. Not a copy of production logic.
- **Same titles in two files, different layers.** Kept:
  - "never puts one byte of the other seat": `play/socket.test` (wire) vs `visibility.test` (projector).
  - "never releases a seat while its table has a live match": `room/socket.test` (socket) vs `lobby.test` (Lobby).
  - "refuses to move the pool while a draft is running": `rooms.test` (HTTP) vs `lobby.test`.
  - `tables.test.ts:784` vs `:2649` "behind the friend floor": two different routes.
  - `adapter.test.ts:1451,1470,1489`: three different facts. Table-drivable for −10; too small to list.
- **`restore.jvm.test.ts`, 218 claw-8 s.** The second-slowest jar suite. forge-jvm packs files into 900 s shards by measured
  seconds (`jvm-shards.ts:63`), so splitting it moves no shard's end. Its cost is one JVM per scenario, which is TE-4's
  probe.
- **`e2e/play/board.ts` (1,369 lines).** A helper module with 62 functions and no tests. w141 A adds `battlefieldNamed` and
  `handIds` there. Its `enterMatch` is a re-export of `enter.ts` (`:48`), not a copy.
- **`constructed.test.ts`'s `stubServer`** (`:373-719`). A 350-line fake of the room HTTP routes, and a drift risk against
  `http/rooms.ts`. No second copy found, and nothing ties it to the real schemas. Not listed without a measured drift.
- **Covered elsewhere:**
  - `edgeHeaders` in tables/play-socket/room-socket/rooms tests: TE-9 / w141 C.
  - `waitUntil` in play/socket, room/socket, host, auto.jvm: TE-5 / w141 C+D.
  - The socket harness in play/socket.test: TE-16 (w141 C, which lists `play/socket.test` among the `attachPlay` boots).
  - Room-settings literals in lobby, constructed and apps/ui rooms tests: TE-8 / w141 B.
  - `draft.spec`'s opener: TE-11 / w141 B.
  - `table-fit`'s `touchDrag` rename: TE-17 / w141 A.
- **A wrong path in a queued draft.** `wave140-draft.md:348` names `packages/game-server/src/play/host.test.ts` as a read-only
  guard. No such file exists; the file is `games/magic/server/src/play/host.test.ts`.
- **Unit CI collects every `*.jvm.test.ts` only to skip it.** That is 76–83 skipped files per shard, under vitest's
  `include` (`vitest.config.ts:25`). Their collect cost is not in the log, so this is unmeasured. Not listed.

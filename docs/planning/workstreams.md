# Workstreams — hadoku-cardtable

> The `.png` screenshots this file names were removed from the repository on
> 2026-10-11; the written descriptions stand on their own.

**The tracker owns this file.** Managers and sub-agents report; the tracker
records. Every row carries the evidence it was checked against, not the doc that
claimed it.

**2026-10-03 (late) — code-quality retrospective; wave 38 is consolidation plus w37's carry-over.**
The operator asked whether waves 32–37 have been adding duplicate code and cruft. **Yes:**
`docs/planning/retro-code-quality-2026-10-03.md` has the evidence, every item spot-checked by the
tracker. In three days the repo added 92k lines and deleted 28k. Product source grew +6.6k against docs
+26.6k (0 deleted). Duplicates include:
- the yes/no question (4 components, two of them exported as `ConfirmPrompt`);
- two drag systems with different slop values;
- the own-lands filter on both server and browser;
- ask shortcuts in 4 places;
- 16 e2e helper names copied 44 times.

Separately, none of the 32 jar suites run in CI.
**w37 verified from its closing note** (`ad3d84f`):
- E `aa0c340` and A `ceeffab` are on main; server 0.32.2 is deployed.
- forge-e2e on `ad3d84f`: `check` green, forge-e2e red. The reds are the three flakes w37 routed to w38,
  not the scenario race.

**Wave 38 (`docs/planning/wave38-2026-10-03.md`):** 8 items, 4 lanes.
- **E** fixes the e2e flakes: §E2, Choose X, the R4Qi59 mulligan stall, table-fit.
- **H** leaves one copy of each e2e helper.
- **J** makes the jar suites a real signal: `auto.jvm` and Q12 green, the suites in CI, `arrow.spec`
  in the forge-e2e list.
- **U** builds one yes/no pop-up and finishes T4 (the bar's OK no longer reads `Keep`).

No engine change. The decode-race measurement, the auto-pass consolidation and the land filter go to
w39 (engine, its own wave); the drag unification and the e2e regroup go to w40.
**Operator decisions, 2026-10-03:**
- **Redeploy is gated on CI** (`5cd53a4`). It runs on CI completing on main, and deploys only if the
  run is green, its sha is still main's head (mgmt-api deploys main's head, not the dispatched sha), and
  a non-docs path changed since the last dispatch. `workflow_dispatch` is the operator's ungated
  override. Verified by running the `decide` script against the live API in three cases: docs-only →
  skip; stale sha → skip; servable changes → deploy. actionlint is clean on the file. The first real
  gated dispatch is still unobserved.
- **Evidence PNGs are no longer committed** (`5cd53a4`, the `!docs/**/*.png` exception removed). The 60
  already tracked stay.
- The w38 manager was told both by message after dispatch.
- Still open: archive this file.

**2026-10-03 — tracker's own fixes after w36 (Fable session), newest first.**
The operator handed the three open play-test items to the tracker directly;
`docs/planning/playtest-ledger.md` has the rows.

- **T12 shipped `812dea1`** (UI 0.32.1, deployed 20:23 UTC): Secluded Glen's reveal
  no longer cancelled by w36's click-armed cast. R13 e2e 10/10 locally after.
- **T3 shipped `f7ad0b8`** (server 0.32.1, pm2 restart 20:39:11 UTC): the Declare
  Attackers stop is the declaration; the empty priority window after it auto-passes
  (`StopPolicy.attackStopIsTheDeclaration`). Real-Forge case in
  `scenario-combat.jvm.test.ts`; mutation-tested both ways.
- **T11 measured, no change**: the board fits beside the chat at its 640 px max
  (table 576 px at 1280×800; 6 cards a row). Numbers in the ledger row.
- **CI `forge-e2e` is red on every push today and the cause is NOT reproducible
  locally**: `32ed75b` R13+§E1, `812dea1` R13+T1, `f7ad0b8` Q7, `bac5e97` R4+T8 (+Q10,
  a real T3 fallout: its helper waited for the very stop T3 removes — re-aimed).
  Each red is a scenario spec failing its first "the seat is offered its card"
  precondition. The page's `unknown-match` text in the snapshots is NOT the cause:
  it is taken after `stack.stop()` runs in the test's own `finally`. From the
  per-stack logs pulled off the runner by hand (`bac5e97`'s run): the match is
  normal — Forge ready, two seats claimed, no JVM exit — then Forge raises the
  first priority prompt of turn 1 about a second after the seat's socket handover
  (`left` → `spectator-promoted`; every page connects twice) and the server never
  answers it: no `auto-passed`, no relay, for the whole timeout. A passing stack
  answers the same prompt within milliseconds. Correlation, not proof: the failing
  test is the one with the most leaked browser contexts in its stretch (26 and 20
  stale pages reconnecting to the new stack); a synthetic repro with 24 stale
  pages passed 6/6 locally, so that is hygiene, not the fix. Locally the same
  start passes 12/12 (~7.3 s). **Shipped:** per-stack server logs
  (`play-server-<stack>.jsonl`), the failing JVM's run dir kept in CI
  (`CARDTABLE_E2E_WORK_DIRS_KEPT=96`), an on-failure artifact
  (`forge-e2e-evidence-<attempt>`, `include-hidden-files` — the first one
  carried only the report), a host-load line, a wait for the fixed e2e ports,
  `startPlayStack` closing every context an earlier test left open, and a
  `stop-decided` trace of EVERY stop decision with its facts, probe mode only
  (the harness's servers) — a kept stop used to leave no line. **Read from `fba269b`'s
  artifact (4 reds: table-fit, R7, T8, T1; host load 12.8 — a game was running on
  the CI host):** the two 159 s lone-spell stacks each park on **seat 1's own
  scripted MAIN1 priority with an EMPTY actionable set** (`stop-decided seat 1
  priority MAIN1 myTurn sources 0 → kept`, Forge `Turn 1, MAIN1, Active=Bob`,
  then no frame for 150 s); the passing neighbour's first priority is seat 0's
  MAIN1 (`Active=Alice`) and Memnite is offered. R7's 53 s stack: seat 0's MAIN1
  with `sources 0` and Lightning Bolt in the scripted hand. That is the
  scenario-start race `PlayBridge.java`'s own `refreshActionable` comment calls
  intermittent — Forge's `cachedActionableCards`, computed before the start-game
  hook replaces the hand, reaching the first priority window. (An earlier line
  here said the active seat differed between a passing and a failing run; that
  compared different specs and is retracted: passing `lone-spell` stacks `eQkqXQ`
  and `YsVAFC` have the same `Active=Bob`, with sources 1.) Not a product bug a player meets (scenarios are
  e2e-only); every red today was a scenario precondition. **Wave 37 (`docs/planning/wave37-2026-10-03.md`, scaffolded 2026-10-03):** make scenario application deterministic in the bridge (apply, then
  force a fresh priority input rather than a cache null), and have
  `startScenarioMatch` assert the applied state (`activeplayer`, the scripted
  hand on the board) before any spec polls `offered` — a precondition that fails
  by name, not a 150 s timeout. `check` is red only for
  watchparty-ui 0.40.5's unguarded `ResizeObserver` (watchparty #148, theirs).

Last swept: 2026-09-16. **Wave 5 LANDED — all four lanes, one push, deployed.**
`20346e1`+`2e88af1`+`9a99fa3` H · `a530349` F · `0465c08` G · `fcf8c13` E, plus
the manager's lockfile commit `5cc9773`. CI green on `5cc9773`; the redeploy
dispatched and `hadoku_site`'s receiving run succeeded 7 s later. Branch `w5`
and its worktree are gone.

**The room layer exists.** PR-3's P3–P6 are implemented, not just specified: a
socket server with per-seat emit behind the friend gate, an MIT clean-room ask
registry, room persistence with a service participant, and a client socket
driver that is a **third** source beside the in-process engine and the fixtures.
`pnpm check` on `main`: **28 files, 473 tests, exit 0** (Wave 3 closed at 15/242).

**What is NOT proven: two browsers drafting one pod.** Every lane says so and
none of them claimed it. It is the one thing PR-2 exists for, it needs two
friend-authenticated browser sessions, and it is now the top of the queue.

**Wave 4 also landed** — `b4a024b` A · `e0ccd0e` C · `541d2a9` B · `b2917ac` D,
CI green — and **its closing notes were never recorded here.** The rows below
are Wave 5's. What is verifiable about W4 from artifacts is in this pass's
ledger; the rest needs its own closeout.

**This header had not moved since Wave 2** even though Wave 3's closing ledger
was already in the file, and a 39-line block appeared twice. Both corrected in
this pass.

Previously: 2026-09-14. **Wave 2 LANDED — four lanes of five.** `df716ef` D ·
`e5102de`+`62b1e64`+`169cb9c` E · `ae5a076` A · `1a7a2f4` C, each pushed
separately with **CI green on every one**. Branch `w2` and its worktree are
gone; `forge/` verified pristine at `2cd497c` throughout.

**Lane B was never dispatched.** *(Historical — superseded. P1 is closed, the
engine shipped in Wave 3 and `packages/shared` now carries both the draft
envelope and the wire envelope. Kept for the record of what Wave 2 cost.)*
Operator item **P1** (`NODE_AUTH_TOKEN`
unset → `E401`) is its gate and is still open, so the pure draft engine and the
Zod wire schema — the heart of PR-2 — did not get built. `packages/shared` is
still empty. **This is the single thing standing between here and a playable
draft**, and it is a one-line shell fix.

The wave's other headline: **the board's own numbers were wrong in five places**
and the lanes caught them. `ProtocolMethod` is **60**, not 62. `15 Any` is
**91** recipes, not 92. The cube corpus is **49,345** lines over **388** set
codes, not 47,315 over 375 — and the tracker reproduced *why* the old number
was wrong (below). All corrected in place, with the evidence in "Verified this
pass".

Previously: 2026-09-12. **Wave 1 LANDED** — all five lanes verified and merged
to `main` (`e359649` E, `5b41cc1` A, `81583ae` D, `7db43ca` C, `9f6f953` B, plus
the tracker commit). Branch `w1` and its worktree are gone. The wave's headline:
**D7 is settled NO-GO** — Forge does not compile to WASM GC, so P4 is a React
client and D6's iframe payload has to be built.

**SHA note:** the tracker rewrote history after the wave (to strip AI-attribution
trailers and swap a real email for the noreply address, both required by
`~/.claude/AGENTS.md`; nothing had been pushed). Every SHA below is the
**post-rewrite** one and resolves in `main`. The manager's own closing note cites
pre-rewrite SHAs that no longer exist.

Rows below carry Wave 1 evidence, plus the 2026-09-14 re-verification.

## What this project is for

Friends draft a cube in a browser and play the decks, behind the friend gate at
`hadoku.me/cardtable/`. Forge supplies the rules engine; the watchparty room
layer supplies everything above a match; **Forge's UI renders inside the room's
central canvas slot** (D6).

## Programmes, in dependency order

**The product goal, in the operator's words (2026-09-16):** *"i also want to
allow playing constructed with prebuilt decks — the goal here is to recreate
standard formats from years past."* That reframes the roadmap: **PR-4, the rules
engine, is now critical path**, because constructed play is not possible without
it. PR-5 is new and exists to serve it.

| # | Programme | State |
| --- | --- | --- |
| **PR-9** | **Platform** — make this repo a general tool for future games: the scaffolding, networking, rooms and accounts are kept, and a new game brings its own engine, data and UI. The operator, 2026-11-06: *"we are likely to want to make new games with new UI, but want to retain the power of the scaffolding, networking, user management, and other stuff"*; on rooms: *"watchparty and cardtable really should share essentially all the same code here"* | **Phases 1–5 done, the Magic move done, the platform published (verified 2026-11-16 at 00a4c4c77).** The fence is clean: `baseline.json` has no platform→magic edges and an empty tangled list (w110). Magic lives in `games/magic/{server,ui,packages}` (w109, w111, w112, w116u, w117), and `apps/{server,ui}` are thin site roots. Rooms run on the platform lobby with game hooks (w113v–w115). The seven MIT packages publish from `publish-kernel.yml`, six of them to npmjs as `@hadoku/*` (2026-11-16). hadoku_site `templates/game` is built on them (w118t), and the land/release tooling is `packages/devkit` (w118d). Open: w118t's seven "still cardtable-shaped" items, devkit on the publish list, and the dated drops. See the w109–w118 section at the end |
| **PR-8** | **Presentation** — sound, motion, board and UI art. The operator, 2026-09-27: *"one of the most important parts of this project is getting the graphics/audio to be upgraded. thats a huge part of the appeal, otherwise all we've done is create magic online with slight improvements"* | **NEW, and the operator's stated priority after w25**: *"i would prefer to not be debugging the game functionality for much longer."* See the presentation section below for what exists, what does not, and the three decisions that gate it |
| **PR-7** | **The outer shell** — adopt hadoku_site's `templates/game` and delete our hand-written wrapper in favour of it | **SCHEDULED: the wave immediately after the game client.** Operator, 2026-09-20. Not before — the shell wraps the client, and the client is the unproven half |
| **PR-6** | **The game client** — a real Forge UI in the browser, speaking through our bridge | **IN PROGRESS. W19 landed the QOL wave**: static canvas with player faces, only-Forge-offered clickability + drag + targeter, stops only where a legal action exists with payment said out loud, art ids for every card and stack item. The operator's bar — *"i would not even call this alpha playable yet"* — was the brief; their re-test is the remaining proof |
| **PR-5** | **Constructed** — historical Standard pools, prebuilt decks, format validation. The operator's stated goal. | **Wave 6 lanes C/D** lay the data track; play needs PR-4 |
| **PR-1** | **Ground truth** — toolchain, card data, and the WASM go/no-go that decides the UI strategy | **done** (Wave 1) |
| **PR-2** | **Draft** — pure draft engine, cube import, draft UI. Playable with friends. | **built end to end, unproven with two people.** Engine (W3), card art (W4) and a live socket (W5) all land; `DraftScreen` renders from fixtures, the in-process engine, or a server. **"Playable with friends" is not ticked** until two browsers draft one pod — see the queue |
| **PR-3** | **Room module** — our P3–P6 contributions to `@wolffm/rooms-protocol` / `-server` (**renamed**: `@wolffm/rooms` never shipped) | **implemented Wave 5, locally.** Designs W1, delivered to watchparty W2/W3, built here W5. Upstream still ships **none** of P4–P6, so ours are our own packages consuming their primitives — `@wolffm/rooms-server@0.38.111` is `RoomRegistry` + seating + emit + rate limiting + `collectGC` and nothing else. The socket wiring is ours |
| **PR-4** | **Play** — WS/JSON bridge at `IToClient`, headless Forge, the embedded client | **spiked and de-risked** (D). Forge runs headless; 38 of 60 protocol methods required; jUPnP is a config flag. Not greenfield — a 3,919-line headless net harness already exists in-tree |

## Draft Major #1 follow-up programme (2026-11-29/30): 52 items + 3 asks + the 216-finding refactor sweep, waves 128–135

The first many-player event (room r-f7a9fa976da4, 8 drafters, 3 Swiss rounds, 28 matches) ran 3 h 18 min;
the host held (peak 4 matches, 0 edge 5xx, no failover). 52 items came out of the logs, the players'
Discord and the operator. The evidence (with player account ids, so kept out of this public repo) is
`~/.cache/cardtable-manager/major1/` on hokon: `REPORT.md`, `ITEMS.md` (#1–#52), three findings files.
Every item below was checked against `origin/main` 3c6336485 on 2026-11-30 (only `room/lobby.ts`
had moved since the deployed tree the findings read).

| wave | what | items | status |
| --- | --- | --- | --- |
| **w128** | restart placement · auto-yield keeps blocks · deck edits between matches (setting, on) + empty-slot start · permanent leader | #1 #7 #8 · #4 · #12 #11 · #10 | landed, all four on PPE by 06:45Z 2026-11-30 (B 8882e10ce, D 9b2dacac4, A 496d4e086, C 87b60a496; claw-port harness fix 178f9274d); awaiting operator ✅. Notes `~/.cache/cardtable-manager/w128-closing.md` |
| **w129** (single session) | Forge: target-dependent cost reductions (Dire Downdraft) · auto-pay keeps hand castable | #2 · #3 | landed: pin 147a3cd1 (e44787d4d), AF738 AF739, PPE on 8bcdb30b9; awaiting operator ✅. Notes `~/.cache/cardtable-manager/w129-closing.md` |
| **w130** | sweep bugs + deletion (was w137 + w138): A server play memory (game id 1 assumed, per-seat tallies, watcher history, match ceiling) · B host and placement (streams never swept, user keys kept, >2-seat re-attach) + platform shims · C rooms (sync fsync, feed re-reads, `/pod/*` routes) + codec shims · D CI selector, catalog, reconnect reset + spikes, generated copies, docs truth | 12 bugs + 42 deletions, `docs/planning/wave130-2026-11-30.md` | lanes A–D landed and on PPE by 15:22Z 2026-11-30 (A ebe610e5f, B 989dce1f6, C 08b6dd41a, D 28246a63a; −120k lines, −117k of it spikes and generated copies); B2 a0fcf2b83 and C2 01148a983 (setting up open seats spends no seat-op limit: the first full Forge run caught C's regression) landed; final full Forge run 46461377122 is the tracker's. Carried: PF-7's other half (the ping carries the changed table: needs `@wolffm/rooms-protocol`, w132) · knip unused exports 46 → 50 (w135) · ST-15 rest, `scripts/agent/*` outside every tsconfig (w135) · MP-16 and the stale references (w131) |
| **w131** | board, spectators and front page (was w131 + w132): prompt visibility · confirm hotkey · incoming-arrow colour · stack hover · petal regression · set-symbol alignment · Firefox 140 · "+1/+1" · spectator combat arrows · draft-spectator sideboard · Back lands on front page · featured-match hover · spectator telemetry · imprint chips · non-mana land choices · pop-out log · fan-mode edges; measure first: clicks swallowed while blocking/targeting, Season of Loss and Heirloom Epic prompts | #21 #22 #25 #27 #29–#32 · #33–#37 #23 #24 #26 #28 · #9 #5 #6 | landed: all four lanes on PPE by 18:27Z 2026-11-30 (A 5f0290fee, B 637e4a28e, C 8ea45e87e, D ec6a435de), 2 h 46 min; look review artifact https://claude.ai/artifact/W2LEwSXVjMc6ULuspXPxNh (landed first, operator reviews after); #28 and #34 handed to w133; #27 #35 not reproduced (guards landed); the rest → w136. Notes `~/.cache/cardtable-manager/w131-closing.md` |
| **w132** | rooms, stats and replays (was w130 + w134): match opens before players are at it · result-screen Menu leaves mid-tournament · room-join bell · held indicator · room cards count drafters · Dungeon bot games · "Most played" sort · issue #116 · stats rows name the room and the format · a Watch link on every kept replay and your past games (a lane in hadoku_site's `@hadoku/game-stats-ui`) · rebuild an expired stream on its own jar | #13–#20 · #53 #54 #55 | landed: B 35cfc037c, C 3d0603334/99f54cf68, D in hadoku_site (game-stats-ui 0.1.18), A a14663284…98fbf018b on PPE de4b4a096 (2026-11-30 ~22:20Z, past its stop after two load refusals); look review https://claude.ai/artifact/NLcCmV5jz8kHetYm6yoGhV; gate.ts swap + Rules row → w134; notes `~/.cache/cardtable-manager/w132-closing.md` |
| **w133** | draft, deckbuilding and Rulesets I (was w133 + w135): one sort/filter · double-click pick · draggable divider · type counts · pool usable while waiting · cube's chosen art · ruleset schema + room settings · deck rules with points (Canadian Highlander from Forge's format file) · starting life · cube import/edit with primer suggestions | #38–#43 · #44 #56 | landed: all four lanes on PPE by 19:39Z 2026-11-30 (last 0fb14bde0, PPE 5dc9ae8f0), incl. #28 and #34 handed from w131; look review artifact https://claude.ai/artifact/LnmaCEC3NygW7D1DbBXVn3; deferred hunks → w134. Notes `~/.cache/cardtable-manager/w133-closing.md` |
| **w136** | board II (from w131's notes): non-mana land choices · Season of Loss modes and paw budget · Heirloom Epic tells a copy from its original · decision window centred · keybinds in general · board perf (PF-22, PF-23, view identity) · portrait listener leak · e2e press race, ratchets on every land, two flaky specs | #24 #5 #6 #21 #22 | landed: all four lanes on PPE 457b94f52 (2026-11-30 22:39Z); land.sh claws mode faff2422b; look review https://claude.ai/artifact/8UknzPme12WzLqZBfKWWTT; keys-settings patch → w135 B. Its C f3fcd32bf opens a decision centred over the stack and an open pile view (it intercepts the target pick, and no inspector on hover): w36:307, w59-stack:99, w67-piles:127, w69-facedown:84 red on both attempts in full run 46537388279 shard 6 and on 70083933a (claw run 46561590829). Fixed by hotfix e686dfaee + eb03a9b4c: a centred question stands clear of the stack, an open pile view or deck list, and the cards it offers. Proof: RED on base ci 46563659522; claw forge 46564024612 green; in the v0.87.0 candidate 4dcfc8af0. The LiveBoard.test 'Resolve {name}?' timeout (main ci 46568942283) was claw load: green on repeat 46570524610; the harness's untilMatch has no deadline, fixed in w137 A. The w135 wave-end full run 46569143589 had 3 reds, each named: prompt-bar:120 a regression from the hotfix eb03a9b4c (a centred question re-placed mid-pick), fixed 126e27f85 + 0ed108018; w134d-bolt-cube:136 its fixture held draft-matters cards, fixed 9000a4da0; tourney-blb 9p leavers was claw overload (claw-8 at load 10–15 on 8 cores, 3 of 9 drafts' /mine fetches reached the server in 20 s; on claw-4 at load 3–5 all nine pressed in < 2 s): the spec's pages get 90 s for actions as for navigation, 2c918924b (green 46585018967; claw-8's worst case not reproduced, a watch). Bolt cube had nine draft-matters cards, not three (9000a4da0). Landing these found `cubes.test.ts`' ENOTEMPTY: import/refresh answered before the playability write finished, which could restore a deleted cube's file; fixed 8f766437d. All on PPE 2c918924b. Notes `~/.cache/cardtable-manager/w136-closing.md` |
| **w134** | Rulesets II (was w136): draft engine with N packs, per-pack sizes, pick/burn steps, bot burns; Bolt Cube's 2-player burn draft end to end | #57 | landed A, B, C + D stops 1–2 on PPE ebb090b33 (23:24Z); burn-draft look approved by the operator (https://claude.ai/artifact/YPTGMVFYVs9qrX5kcbyWTc); D stop 3 (room rules hunks, rules-row lock, Bolt Cube e2e) carried on verify/w134-d3 → w135 A. Its cf0421bd8 left a pod-view recursion that kills the server on Play with a saved drafted deck (PPE only, not in v0.86.0): fixed by hotfix 4b8e85313 + df7a1fd6c (on PPE df7a1fd6c, 2026-12-01; claw ci 46541498443, forge 46541503089 3/3). Notes `~/.cache/cardtable-manager/w134-closing.md` |
| **w135** | carry-overs, then consolidation I: w134 D stop 3 (room rules end to end, Bolt Cube e2e), burn pile in view, key rebinding settings, one room-route guard, one atomic write, one JSON read/write, dead PoolUsage paging | 92 sweep rows | landed: A, B, C, D on PPE 20683bcbf (03:31Z 2026-12-01), 2 h 24 m wall-clock. Evidence: A RED-on-base 5/6512, mutation 3→3. B: 13-spec claw confirmation 37/37 (forge 46561841198). C −126 non-test lines, 22 mutations caught. D −352, 3 mutations caught. Look review https://claude.ai/artifact/HEdmAC62Wrh3arWFf35u2r; wave-end full Forge run 46569143589 (the tracker's). Notes `~/.cache/cardtable-manager/w135-closing.md`. `docs/planning/wave135-2026-12-01.md`; queue N+1→w137 (MS-5 moved on), the rest N+2…N+6 (the 357-spec codemod last, alone) |
| **w137** | consolidation II, server seams: A UI carry-overs + #6 copy mark on prompt tiles · B server seams I (MS-4, MS-12, PL-48, MS-46) · C server seams II (forge-wire truths MS-19/20/21, MU-27; recording MS-31/32/48) · D hygiene, monkey and seeds (MU-3 rest, MS-11, MP-12) | #6 + sweep rows | landed: A f9fc60905 (+ art e50711092), D 732250408, C 95ed1076e, B 5f99a4b32, all on PPE by 09:18Z 2026-12-01, 2 h 08 min. Non-test: A ≈ +45 (feature), B −144, C −16, D −82. Verified by the tracker: every quoted RED, mutation and GREEN run's conclusion and head matched (15 runs), all commits on main, PPE 5f99a4b32. Look (after the fact): https://claude.ai/artifact/H8hupbCiVZEzFfkfWsPzwj. B's JVM socket suites on its final head: forge 46617032256. Full run 46615068503 (tracker follows). Notes `~/.cache/cardtable-manager/w137-closing.md`; wave file's Closing notes d892b030d |
| **w138** | platform seams and hot paths: A MS-5 (Match's 21 forwarders + 2 getters go) · B hosting seams (PL-42, PL-44, PL-14 rest, PL-27) · C hot paths (PF-5, PF-11, MS-36, PF-10, MP-5; MP-10 measured) · D relay and devkit seams (PL-40, PL-41, PL-45, MP-18, MP-17) | sweep rows | landed: B 4ba235093, C f2ba161b0, D 36cbd7078, A 6016238fc, all on PPE by 13:22Z 2026-12-01, 3 h 43 min (the forge queue set the pace: w137's full run and hotfix proofs held the jdk claws). Non-test: A −101, B −21, C −18, D −11. Verified by the tracker: 11 quoted RED/mutation/GREEN runs matched, all commits on main, PPE 6016238fc; game-server 0.1.202 removed `writeFileAtomic` from local-jvm and D removed `diagnosticPage` / made attachPage's `name` required: no repo outside cardtable imports any of them (checked). Full run 46654433088 (tracker follows). Notes `~/.cache/cardtable-manager/w138-closing.md` |
| **w139** | UI and shared truth: A room screen and `useLoad` (MU-1 17 sites, MU-14) · B table and parse wire (ST-1, ST-12) · C platform base, storage, tiers (PL-36, PL-47, ST-13, ST-14) · D Magic truths and the corpus loader (ST-7, ST-10, ST-11, ST-17, MS-23, MP-9) | sweep rows | landed: C 6212ef257, D 7d88b23a5, A ac2a6faa1, B 48f88039a, all on PPE 48f88039a by 20:07Z 2026-12-01; 6 h 22 min (lane A went silent with its final head pushed and never run; the manager idled 4.5 h until the tracker read the branch, now a protocol rule). Net non-test −193; mutation reds A 8, B 22, C 73, D 13. Leftovers: four MU-1 effects unconverted without a reason, library.ts WireDeckLine, the publish-kernel surface report, D's generator diff run; closing note `~/.cache/cardtable-manager/w139-closing.md` |
| **w140** | platform truths and the kernel: A a game-server that knows no game (PL-4 five bindings, PL-34, PL-33; the release announcement as a site plugin, GS-13) · B rooms and requests (PL-13, PL-30, PL-37, PL-46) · C JVM and stats truths (PL-28 guard, ST-9, PL-31) · D knip and scripts/agent | sweep rows | landed: D 6d6f859a0…f0203e106, C 25ebf3749/0ea202e41, A 4215dbb51…a9e2641a4, B 7ecdb5c9b…5e981df88, all on PPE d8a95c358 by 23:18Z 2026-12-01, 2 h 35 min. Non-test: A −87, B −64, C −12, D +17 (wave −146); 11 mutations, 11 red. Verified by the tracker: game-server's announce/capacity/base-path/busy gone, no `statsBaseUrl`, one `playWorkDir` (local-jvm.ts:238), one `headerValue` (auth/index.ts:177); 18 verify refs deleted. Full run 46768587288 on 431822233 (tracker follows; it gates v0.89.0). Notes `~/.cache/cardtable-manager/w140-closing.md` |
| **w141** | tests I (shared helpers): A board helpers (TE-3, TE-12) · B openers, twins, room fixtures (TE-6, TE-7, TE-8, BT-16) · C server test harness (TE-9, TE-16, TE-5 half) · D waits, guards, measurements (TE-5 half, TE-14, TE-4 measured) | sweep rows | landed: D a345f20d5, C a9dcb5796, B ecbeaf2a0, A a03638588, all on PPE a03638588 by 02:07Z 2026-12-02, 2 h 26 min. Tests −1,693 net over 130 files, non-test ±0. Verified by the tracker: `function waitUntil` 33 → 3 definitions, one `battlefieldNamed` (e2e/play/board.ts), `edgeHeaders`/`TEST_EDGE_SECRET` in game-server's edge-headers.testing.ts; verify refs gone. Full run 46792679466 on a03638588 (tracker follows). Queued from it: TE-4 one JVM per test file (≈ 14.9 min), w132a-first-game-carry's copies, an `openFriend` origin pin, the five other attachPlay boots, streamed-live unproven (no docker on claws). Notes `~/.cache/cardtable-manager/w141-closing.md` |
| **w142** | sweep leftovers: A era and game-type truths (MS-9/ST-3, ST-4/MU-25, MS-49) · B platform lists (PL-5, PL-43, PL-51) · C MP-10 follow-up + MS-36 re-measure · D the copy-mark tip + MONKEY.md | sweep rows | landed: D b2a211a38, A cb07d80a6, B c6d631372, all on PPE c6d631372 by 04:04Z 2026-12-02, 1 h 40 min. Non-test: A −14, B −59, D +1. C did not land (its binding target missed): the envelope-only parse brought the live parse to 33.8 % of step 1's, against ≤ 10 %, because decision 8 parses each seat's first frame (45 % of parse time); 'every 16th, not the first' measured 3.3 % (head kept on `verify/w142-c`). MS-36 closes measured (checkWaitingOn p50 15–73 µs, p95 66–519 µs). Mutations: A 3, B 1 commit (5 tests + lint), C 2, D 1, each red. Verified by the tracker: 3 commits on main, PPE c6d631372, main ci green on all three, `formatEraLabel`/`eraTitle` 0 hits, `Modal.panelClassName`; verify measure refs deleted. Full run 46807174126 on c6d631372 (tracker follows). Notes `~/.cache/cardtable-manager/w142-closing.md` |
| **w143** | restart and replay parity: A one watcher channel (PS-2, PS-3) · B restarts carry the same state (PS-5, PS-6, PS-1) · C ways into a room's match (PC-2, PC-8, PS-7; PC-1 pinned) · D role and source on the client (PC-4/5/6, PC-7) | sweep II rows | landed: B 08f73d5b7, D bd7318bcc, A c3076011c (PS-2) + b8232a97e (a PS-3 slice: one log hold), C 69c16140a, all on PPE b8232a97e by 07:08Z 2026-12-02, 2 h 47 min. Non-test: A −12, B −20, C +13 (bug-fix cap +15), D −14. Mutations caught: A 2 runs (6 + 2 red), B 1, C 2 runs (4 mutations), D 1. PS-7 was real (a reloaded screen got pre-restart card positions; fixed in socket.ts on an epoch move); PC-2's 'carried back into the match' did not reproduce in a plain room (spec kept as a guard). Verified by the tracker: 5 commits on main, ci green on each, PPE b8232a97e, `watcher-gate.ts` and `watcherFramesFrom` gone, verify refs gone. Full run 46830255704 on b8232a97e (tracker follows). Notes `~/.cache/cardtable-manager/w143-closing.md` |
| **w144** | motion edges: every animation through `ui-shell/src/motion` (MO-1, MO-2, MO-4, MO-9, BL-4, BL-7/8, End Turn's glow off the main thread) | sweep II rows | landed: C 4b0fddc20, A 5fc2457da (kit first), B b8f1d780b, D b88149c5d (measurement + docs; its `::after` glow reverted under the brief's landing rule), all on PPE b88149c5d by 10:17Z 2026-12-02, 2 h 53 min. Non-test: A −4 (−111 after the kit), B −16, C −88, D 0. Verified by the tracker: commits on main, ci green on each, PPE b88149c5d, raw `requestAnimationFrame(` in game UI source only in `frame-watch.ts`; verify refs gone. Full run 46859686540 on b88149c5d (tracker follows). Notes `~/.cache/cardtable-manager/w144-closing.md` |
| **w145** | platform room screen: a non-Magic room drawn by game-ui's PlatformRoomScreen (GU-1, GU-3, GU-4), the 1v1 table's seats as SeatList (BC-28, BC-8), the draft says 'updating' through a deploy (GU-5 + BC-1), the plain room type in game-server (GS-4) | sweep II rows | landed: D 14b716659 (hostedRoomType), A dab0c78b4 + a83da65a0 + f0943e2b3 (useRoomJoin, PlatformRoomScreen, SeatList slots), B 1f29c1c2f (Magic's room screen on the kit; `gameRoomUiFor(` 0 hits), all on PPE by 13:08Z 2026-12-02, 2 h 38 min. Non-test: A+B −10 (A +279, B −289), D −40. C held at the hard stop: its draft 'updating' phase makes `pre-pod-state`'s round flow red likelier (2 of 15 cells on its head, 0 of 12 on base); work kept on `verify/w145-c-r`, follow-up in flight (tracker). Full run 46895263685 on f8507bfe7 (tracker follows). Notes `~/.cache/cardtable-manager/w145-closing.md` |
| **w146** | server dedupe: A one refuse helper · B Magic's lobby surface declared once (BR-7/5/13/14, routes.ts) · C the deck catalog derives ids (BR-3) · D the Tier C spike deleted + Forge priority/sibling reads once (BR-1, BE-3/12/4) | sweep II rows | landed: A 6db2b0d6c + 569c405b4 (`refuse()` in room-core), C de2ce8c97 (catalog derives power-summer ids), B 690af2bdc (Magic's Lobby is FileLobby's own type; the 40-name Pick goes), D 0d83fa4f5 (the Tier C spike's code goes), all on main by 16:30Z 2026-12-02, 2 h 21 min. Verified by the tracker: commits on main, main ci green on 0d83fa4f5 (690af2bdc's own run cancelled by the next push), `scripts/spike/tierc/src` gone, `refuse` at room-core.ts:253; verify refs gone. Full run 46926157108 on 2b35021e6 (tracker follows). Notes `~/.cache/cardtable-manager/w146-closing.md` |
| **w147** | server platform seams + UI splits: A contracts in their own files (GS-3, BR-25a, BR-24) · B one audit path, one embed 404 (GS-5, GS-1's `/embed`) · C Board's model out of Board.tsx (BC-3 phase 1) · D the match store's lists written once (BL-1 rest, BL-3, BC-4, BL-6) | sweep II rows | landed: C 7f69d27ff (Board's model in five modules), D b83924095 (the match store's lists once), B 832e803f0 (operator seat acts post admin-act; attachPage answers a missing /embed), A 9a4bbf57b (game-type spec in platform-wire, room/format-id.ts, match-host), all on PPE 9a4bbf57b by 19:24Z 2026-12-02, 2 h 18 min (forge proofs queued ~1.5 h behind full runs and GitHub's Actions outage 16:26–19:13Z). Non-test −177 (A −62, B +8 feature, C −4, D −119). Full run 46951573320 on `verify/w147-full` = 9a4bbf57b (tracker follows; the w145 draft-lobby reds are expected in it). Notes `~/.cache/cardtable-manager/w147-closing.md` |
| **w148** | UI splits II: A LiveBoard's seams (BC-6 steps 1–8, BC-2) · B Board's components (BC-3 phase 2 + BC-16/17, CS-4) · C the deck screens' sheets (CS-6) | sweep II rows | landed: C e2bdff9ee (the deck screens' sheets), A eab80f9af (LiveBoard is the live table's composition), B 28b73b35c (Board's components out of Board.tsx), all on PPE 28b73b35c by 00:4xZ 2026-12-03. Non-test −76 (A −65, B −12, C +1). The manager's session and pane died at ~20:59Z mid-wave; the tracker resumed it from its transcript (pane %64) and it carried the lanes on from their pushed heads. Full run 47005816366 on `verify/w148-full` (tracker follows). Notes `~/.cache/cardtable-manager/w148-closing.md` |
| **w149** | engine: A the bridge in Java (BE-1/5/6/9, BE-2 Java half, BE-10 phase A: six nested classes to their own files, SeatGui only if clean by 2 h) · B the wire (BE-2 TS half, BE-5 docs) · C the bridge as a directory (digest over every .java, no JEP 330 fallback, BE-8, BE-13) | sweep II rows | landed: B 8a4d29057 (forge-wire carries what the wire carries; census 34), C eb3903629 (the bridge is a directory; an uncompilable bridge fails the build), A c2d70e14c (one launch mode, one ready/fatal line, one liveHuman(); six nested classes in their own files, javap-diff proved), all on PPE c2d70e14c 2026-12-03. Non-test: B −178, A −148 (target ≤ −150; manager landed it, the shortfall is live docs kept, tracker accepts). SeatGui did not move (call-6 gate missed): queued with phase B. Full run 47029633166 on `verify/w149-full` = 28cfed411 (tracker follows). Notes `~/.cache/cardtable-manager/w149-closing.md` |
| **w150** | tests before TE-1: A one jar gate (BT-4 forgeDescribe + BT-15) · B one frame kit and one Match harness (BT-5, BT-6) · C the pod player and room openers (BT-8, BT-10) · D the unit gate by measured seconds | sweep II rows | **landed + verified** 12-03: C 95982fc4f, D bae93a97a, B 608d86d22, A 70c78b327 (all on PPE by 07:10Z, 3 h 28 min); closing notes in `docs/planning/wave150-2026-12-01.md` (14731ab2b); full run 47056595153 on f754c1d48: jvm 4/4, e2e 9/10, the one red room-hub:63 (below) |
| **w151** | UI and site leftovers: A the view model (BC-5, BL-2) · B the site kit (BR-28, GS-2, GS-1's rest) · C the draft screen (BC-10, BC-20, BC-21) | sweep II rows | **landed + verified** 12-03: A 4b6e23c6f (non-test −16), C 20346b0c6 (−94), B 8f448ebdc (−3), on PPE 13:27Z, 2 h 07 min, 3 lanes in parallel; closing notes in the wave file (42034d2e0); tracker re-ran one claim per lane (4 non-test `adapter.ts` importers, `lobby.ts` exports no room-type name, `RoomSpectators.tsx` gone); GS-1 measured +3, not forced; C kept PackSkeleton in DraftScreen (css-ownership rule B), so RallyEmbed still imports it |
| **w152** | engine, phase B: A the bridge in Java (SeatGui to its own file, phase A2 BridgeJson/BoardFacts, PoolService's header) · B the frame parse and the name reader (MP-10 every 16th, BE-7 `cardName`) · C measure and prove (BE-15 counted, rebuild-reveals jvm case, T0 sampler) | w149 queue, sweep II | **landed + verified** 12-03: B 18646c017, C 7dca5dc11, A 2cbb32545 (SeatGui) + 4c2b6e83d (A2), on PPE 15:31Z, 1 h 51 min, 3 lanes in parallel; closing notes in the wave file (d5e4ecb69), 9 mutations all red; PlayBridge.java 6,730 → 1,451 lines, javap-proved no bytecode change; BE-15 closed by measurement (231 windows, 1 phase disagreement: the prompt stays read, its doc says why); tracker re-ran one claim per lane; full run 47136824110 on 4c2b6e83d: 16 of 17 jobs green (jvm 4/4, e2e 9/10); e2e 3 red on claw-9 starvation, not code: 40 tests passed, then from 18:11Z every stack failed to boot (40× 'never became healthy', 6× 'warm JVM not warm within 60 s', boot times climbing to 32 s at load 11), and its re-run on claw-9 died at the first boot (load 14–17); **re-proved** by 47195326977: all 12 of its first-listed casualties passed on other claws |
| **w153** | UI: A the sheets (CS-2, CS-3, CS-5, BC-13's sheet half) · B a pile split's names (AF745) · C the view model's truths (BC-18's rest, BC-19's UI half, BC-22, BC-23, the UI `cardName` readers) | sweep II rows, AF745 | **landed + verified** 12-03: A e9a8945a5 (6 commits, in prod v0.91.0), B 03e82cdeb (AF745, awaiting operator ✅), C 903b094d5; on PPE 19:05Z; ≈ 2 h 36 min, 3 lanes in parallel; closing notes in the wave file (6f852b899); 11 mutations, 10 red and 1 skipped with its reason; tracker re-ran net non-test (A −6, B +27, C −74), the done-when greps and the no-trailer check; full run 47195326977 on d685faf5c: 14 of 16 jobs green (jvm 4/4, e2e 9/10); both reds claw-9 starvation, not code: e2e 5's 13 failures are all stack starts (14× warm JVM not warm in 60 s, 8× never healthy, 4× API timeouts; boots to 48 s vs 12 s), and e2e-nightly's one red `w90e-editor.phone:14` ran out of its 120 s wall-clock draft deadline at 2.1 min (56.8 s on the previous nightly, no draft change between); 4 flaky, each green on its re-run (`token-art:65`, `kw-granted-tags:78`, `drag:67`, `mistake-bubbles:50`); e2e 5's specs re-proved by the post-w154 full run |
| **w154** | engine and tests: A SeatGui phase B (PromptFacts hoist, chain split gated) · B AF744 exile chips + BT-11 · C BE-11 forge-session split · D TE-4 one JVM per jar file, server/test `cardName` readers, the w150 CI queue | w150/w151/w152 queues, sweep II, AF744 | **landed + verified** 12-03/04: C 880fdac29 (forge-session.ts 1,661 lines, four modules), A a9a2c57f3 (43 statics to PromptFacts.java, javap 0 problems over 843 members; SeatGui 4,252 → 3,616), D 5fb9269dd (one JVM per jar file: D-1's 14 files 1,585 → 1,296 s; unit CI collects no jar suite, 830 → 668 files; `scripts/ci` typechecked); on PPE 23:53Z; 3 h 21 min, 4 lanes in parallel; closing notes 550c4286e; every mutation red, incl. B's mut3b 47233896507 (Gonti); tracker re-ran line counts, statics, the ci.yml exclusion, the suite reap and the no-trailer check. B (AF744) blocked at the 4 h stop on the live Food Chain jar case; a fixer finished it: a8cbec7a7..5bc67e4b9 (the live case activates Food Chain at priority and picks the Bears for its cost, in its own match: the suite's shared match was stopped by `scenario.ts`'s afterEach after its first case; reds 47198134838, 47216428011, 47225277479, 47226186595 each named in its commits), land check 47257719436, main ci 47258883996, PPE 5bc67e4b9 03:29Z, GREEN 47241387983 on 5f2f31976, mutation 47236260514 red on the loaded and the live case, ci 47246798378; release note `(@thyeggman)`; `w154-b*` refs and claims gone; awaiting operator ✅. Full run 47235446599 on 550c4286e is the tracker's (it measures TE-4) |
| **w155** | UI: A the live table's decisions (BC-6 phase 2, BC-12, BC-26; BC-11, BC-27's LiveBoard half, BC-24's match.ts doc) · B two test kits (BT-13, BT-14) · C the match's sheets say why (CS-9 for live/phase-rail/action-bar/result/seat/zones, CS-14) · D the board's and cards' sheets say why (CS-9 for board/card/card-badges/face/screens, CS-10; CS-8/13/15) | sweep II rows, w153 A's comment queue | **landed + verified** 12-04: C e14d20815 (CS-9 history 0 on six sheets, CS-14), D 4d64ab0d9 (CS-9 five sheets, CS-10, CS-8/13/15), B b5e34fdf1 (two kits, adoption guard; test net −25 against ≤ −40, non-test 0: landed on the manager's call, accepted), A 1c51fcb92 (`decisionsOf`, one `AskSheet`, `reportClient` the one envelope writer; non-test −132); on PPE 03:19Z; 2 h 41 min, 4 lanes in parallel; closing note `~/.cache/cardtable-manager/w155-closing.md`; every RED, final and land run read by the manager; mutations red except A mut3 (log toggle pointerdown, unpinned) and B mut3 on `tempo.test.ts` (queued); tracker re-checked all 20 commits on main, no trailers, A's one writer, B's one `toJSON` fake, `--can-act-glow` once, no w155 worktree/branch/claim left; call 6 (D's five sheets into `sheet-history.test.ts`) landing by the tracker |
| **w156** | engine and tests: A SeatGui's chain (`SeatGuiFrames` → `SeatGuiOffers` → `SeatGui`, link-gated) · B one `Scenario.player/life` accessor for 17 reads in 16 jar suites, five `id * 16` reads, registry cite · C the era-filter, Black Lotus and Gauntlet unit cases · D tests III server half (BT-9, BT-12) | w154 queue, CI rows | **landed + verified** 12-04: D 664111647 (one `tempDirs()` for 14 copies, BT-12's it.each), B bb63738d4 (`Scenario.player/life(seat, of)`, the five `id * 16` reads, registry cite, `jvm-seconds.json` 158 → 162 refit from 47235446599), A 539dfec63 (`SeatGuiFrames` ← `SeatGuiOffers` ← `SeatGui`, javap 860 members 0 problems; SeatGui 3,616 → 1,418), C 5081fe8ed (era filter 11.4 s → < 0.3 s, Black Lotus 2.2 → 0.42 s, Gauntlet AI seat no longer drawn open while the Gauntlet loads: a product fix, release note); on PPE 05:44Z; 2 h 11 min, 4 lanes (C idle ≈ 70 min after its last run until the stall watch); non-test +13; every planned mutation red (A 3, B 1, C 4, D 2); closing notes 690ebc17e; tracker re-checked all 9 commits on main, no trailers, the three classes, `120_000` and `id * 16` gone, 162 keys, PPE, no w156 worktree/branch/claim. Full run 47277091821 on 690ebc17e is the tracker's |
| **w157** | UI: A the room screen (Gauntlet Ready enabled before its read, BC-7, BT-13's last sites) · B CS-9 over the last 33 Magic sheets, the guard walks every sheet, CS-7's Magic half · C CS-9 in `LiveBoard.tsx` and `match.ts`, a code-history guard · D the view model's last rows (BC-18, BC-25, BC-27, BC-15's last, `holdCards` doc, w155's two unpinned mutations) | w155/w156 queues, sweep II | **landed + verified** 12-04: A c8f0baec0 (Gauntlet Ready waits for the room's own Gauntlet read; one table write, one room write), C 6b8ba609a (`code-history.test.ts` holds `LiveBoard.tsx` and `match.ts`), D 2edc83385 (the view model carries only what is drawn), B b1ec9b279 (the sheets guard walks every Magic sheet less the two vendored font packs). All on PPE b1ec9b279 08:44Z, main ci 47298539123 green; 12 mutations each red on its one named case; no trailers; no worktree, verify branch or claim left. 2 h 31 min dispatch → last on PPE; D and B waited 07:23–08:13Z on a fleet stranding: the dispatcher ages a run from its start, and a run past the 1 h ceiling missed its 10-min recovery turns (one global clock). Fixed in fleet-manager#207, live 08:43Z. Still open, #208: past the hour a run gets one placement try per 10 min; `gh run cancel` + `gh run rerun --failed` unsticks it. Call 8 (one history rule for both guards, `history-comments.testing.ts`): tracker, landed 83fcb63cb (claw check 47300390192). Post-w156 full run 47277091821 (690ebc17e): **all green** (10 forge-e2e + 4 forge-jvm + judge, attempt 2 after the stranding). Closing notes in the wave file. |
| **w158** | engine (a jar wave): A Food Chain's mana (the fork's `AvailableActions` prices a cost-scaled source at 0; six cards) + BE-14's fork accessors, gated · B the bridge's stale cites (103 files) and a stale-cite guard · C `scripts/**` typecheck, `intoReplacedGame`, `jvm-seconds.json` refit | Food Chain row, w156 queue, BE-14 | **closed 12-04 10:05Z, verified** (1 h 16 min): C 071656561 (every `scripts/` TS file typechecked; `intoReplacedGame` presses through `pressUntilCarried`; `jvm-seconds.json` refit from 47277091821) and B 7a0f94426 (bridge cites name the file each member is in; the bridge's comments say why; a stale-cite guard in `bridge-source.test.ts`) on PPE 7a0f94426, main ci green. **A blocked, pin not moved:** the fork fix (WolffM/forge `cardtable/w158-cost-mana` 217a88b4829, +88) makes Forge offer Food Chain, but the server's `auto.ts` `noWayToPay` counts each highlighted source as one mana and auto-cancels the payment. Only the measurement landed (d5830d058, FORGE_ANALYSIS). Food Chain queues whole (fork pin + the `auto.ts` half; patches in `~/.cache/cardtable-manager/w158-a-queued/`; Priest of Yawgmoth needs its art row); none of the six cards is in any of our cubes. BE-14 queues whole. **Pre-tournament e2e pass on PPE's code, green 12-04:** full run 47313384853 on 57c78bc75 (= PPE's 7a0f94426 + docs): 10/10 forge-e2e, 4/4 forge-jvm, judge and e2e-nightly all success. The fire drill 47313452951 on claw-9 (5.4 min, 30 tests, 0 failed): every runbook step worked as written through two Swiss rounds. Its one `n`, the lossy-turn refusal, can't arise on a Bloomburrow board; `restore.jvm.test` proves that path, and the plain Restart turn came back in 7 s. Release candidate: 7a0f94426, pending one operator match vs the AI on PPE and /cutrelease. |
| **sweep III** | refactor sweep III (operator 12-04: generic tool to build and host new games; dead, duplicate and large code): 7 read-only scans, 113 findings (`docs/planning/refactor-2026-12-04/`) | sweep II leftovers | **scanned 12-04**; waves w159–w165 proposed in its README. **Ruled 12-04:** GPL→MIT is a standing rule for our own Forge-free, Magic-free code (authorship check first, which unblocks BL-16, GS-8, CS-1, PS-9 and BT-7); the game decides what is rated (Magic's rule unchanged); the newest tab drives a seat for every game; release first (v0.91.1). **Ruled 12-04, second round:** Magic rates with 2+ real people (bots don't block rating); the leader stays the leader unless they pass it, in bomberman, watchparty and cardtable (watchparty's rooms-server change running as a watchparty session, pane %140; cardtable drops its reversal after); hosted bundles get the motion and sound switches (NU-7); own-server games get no cardtable seats (HG-3a); hosted games stay behind Experimental; no chat joined/left lines; built decks get a Delete control that must not break replays (DC-8); delete BR-6, DC-4, DC-6, DC-7, DU-14; keep the Challenge room (DC-5, still being built) and the soak scripts (DC-14); deck tables to a lazy chunk first (LS-7a). These fold into w160/w161 when drafted | tracker |
| **w159** | sweep III's first wave: A the format histories one snapshot per line (≈ −160k generated), the cube-rankings generator path, the catalog's era names inline · B room correctness: a hosted room's Reset, chat/reaction/rename limits, join and seat-op limits through `perCallerLimit` · C the unit gate as four shards, one `plainAnswer` for the jar suites | sweep III | **closed and verified 12-04** (tracker): A 0c75560ca–2ac327047 (history tables 161,262 → 1,059 lines, same exports), B landed 21:51Z with its chat-limit note (d3e42aa84), C 4575d7ee7 (four unit shards; slowest shard on main's first three runs 348/275/311 s against 386–538 s before; five-run watch open). Net non-test −153. PPE carried e62618447 at 22:41Z. Notes: `docs/planning/wave159-2026-12-04.md`, `~/.cache/cardtable-manager/w159-closing.md`. Queued out: Vintage history drift (committed table not made at the pin; `~/.cache/lane-w159-a/vintage-drift.diff`), B's per-person identity limit against watchparty's per-socket one (a ≥3-tab spec could drop a rename) | tracker |
| **w160** | sweep III: A the hosted-games list as data (HG-1, HG-5, DC-6) · B hosted rooms on the server (NS-2 `ratedSeats` and Magic's 2+ people, HG-3a, HG-4) · C the room wire and refusals (DU-5, NS-4/5, DU-11 gated on watchparty) · D one trouble-report route (DU-3), deletions BR-6, DC-7, DU-14 | sweep III, rulings 12-04 | **closed and verified 12-05** (tracker): C bb0a5181a–6b1c66c97 (one refusal table per route, platform room schemas, the lead stays by rooms-server's passLead), A 7ac342f30–bd5644179 (hosted-games list as site data; card names its game), B 99dd1c144 + 200c3dd1e (a round rates with 2+ signed-in people, the game may say otherwise; own-server games get no seats), D 9703d2056–7a37d4cac (one trouble-report route; BR-6, DC-7, DU-14 deleted). Net non-test −181. PPE carried 7a37d4cac at 01:44Z; main CI green. HG-4 queued (call 7). Notes: `docs/planning/wave160-2026-12-04.md`, `~/.cache/cardtable-manager/w160-closing.md`. Queued out: the Classic-entrant deck list (row below), DU-5b, the wave's own queue | tracker |
| **Classic entrant deck list** | a Classic tournament entrant not seated at the room's 1v1 table who opens the room by link is shown no deck list, and the deck PUT answers them 409 (`magic-room-ui.tsx` `full`/`spectating` against the table's 2 seats → `picking` false). On prod since ≥ 11-14; a 3+ person constructed tournament would lock out every entrant past two | w160 D's e2e, forge 47448713072, 47449843585 | **landed and verified 12-05** 161b6ff2c (RED spec, forge 47464622477) + 7b50c0043 (Lobby.tournamentFieldOpen: an open Classic field holds every entrant's deck on the member, with no 1v1 seat; the table view gains you.deck; spectating = no pod seat). Proofs ci 47465836497, forge 47465094785 + 47468840145 (token-art's in-game red green on re-run), land check 47469966038; PPE 7b50c004 at 03:05Z; release note `2026-12-05-tournament-entrant-deck.md`. Notes `~/.cache/cardtable-manager/classic-entrant-closing.md` | tracker |
| **w161** | sweep III: A the site's `RoomRoute` and the platform room screen (NU-1, NU-8's Close) · B what a hosted bundle is told (NU-4 reconnect banner, NU-7 switches, NU-12) · C decks and time (DC-8's replay-safety proof, LS-7a deck tables' chunk, DU-13) | sweep III, rulings 12-04 | **closed 12-05 ~05:10Z, verified** (2 h 05 min, 3 lanes in parallel): B e724376d6 (hosted bundle's reconnect banner, `ctx.prefs`, one connection tracker), A 87177d2a6–c702ab6e7 (`#/room/<id>` reads the type once; the platform room screen with the leader's Close and room sounds; one AskButton), C d966b7340–7e3e0ac34 (one m:ss, standings read 59.6 s as 1:00; deck cost/style tables in their own chunks, entry 534.6→400.3 kB; DC-8 a built deck deleted mid-match keeps its match, replay and report, proven by a jar e2e). Main ci 47478588818, 47480735053, 47480797714 success; PPE /health 7e3e0ac34. Every lane RED-first with job-logged mutations (A 4/4, B 5/5, C 5/5). Net non-test +120 (A +48, B +88, C −16), allowed by the wave's call 12. Notes 2026-12-05-hosted-game-connection.md, -standings-time.md. Bomberman's `ctx.prefs` ask filed as hadoku-bomberman#51. Queued: a built deck never gets a last-played stamp (`routes.ts:2269-2284`); stale names (`apps/ui/src/test-setup.ts:24`, `unit-seconds.json`); a hosted room's first paint unmeasured; LU-1 + LU-7/BC-9 and NU-4 for `match.ts` → w162; HG-2 + GU-8, NU-8b, CS-1/NU-6, DU-13b. Note `~/.cache/cardtable-manager/w161-closing.md` | tracker |
| **w162** | sweep III, the splits: A LS-3 `routes.ts` (2,313 → ≈1,400) + a built deck's last-played stamp + DU-5b · B LU-2 `match.ts` (4,404 → ≈2,350, no import cycle) + NU-4 · C LU-1 + LU-7/BC-9 `RoomTableScreen` (latest-wins, write queue, streamed seats to game-ui) · D LS-5 server comments + the code-history guard + the replay tail race | sweep III; w161 queue; replay tail race row | **closed 12-05 07:16Z, verified** (1 h 44 min, 4 lanes in parallel): C f50181cdc–8b3a1a924 (one room read loop and the write queue in game-ui; RoomTableScreen split into Magic hooks), A 1065fb5a1–f3606dedb (`routes.ts` 2,313 → 1,333 over four `table-*.ts`; a built deck says when it was last played, RED-first; a non-member's table read answers NO_MATCH), B 3643e0df1–83a30a8c2 (`match.ts` 4,404 → 2,754: types, transport, reports, payment and combat readers in their own modules, with a check against import cycles; `trackConnection`), D 941b90745–150a89835 (the replay tail race fixed RED-first: the end line counts each seat's live asks and the rebuild waits for them; server history comments say why; the code-history guard holds the split files). Main ci green on every head; PPE /health 150a89835. Net non-test −319 (A +16, B +20, C −39, D −316). Queued: LU-2b (`match.ts`'s combat and payment presses, 2,754 vs 2,500 target); B's five re-exports from `match.ts`; 16 stale cites in unowned files (the closing note lists them); C's two untested read-loop race edges; streamed-live self-skips on the claws; the Clue race (spec half now, client `inputLive` half RED-first). Note `~/.cache/cardtable-manager/w162-closing.md` | tracker |
| **w163** | sweep III, server-run games: A NS-1 the match socket into game-server (+ LS-17/BR-19; BR-26 closes) · B NS-1 the match registry (+ GS-14) · C LS-2/DU-10 one tab drives a seat in every game (`seat-control.ts` lands first for A) · D DU-6 one seeded random in platform-wire | sweep III; operator 12-04 (newest tab drives) | **closed 12-05 ~09:56Z, verified** (2 h 36 min, 4 lanes): C-seam 8b28f2083, D 2fa226b9a–33e217cc0 (one seeded hash/PRNG/shuffle/pick in platform-wire, every output pinned unchanged), C 5bc015c4e–111ef8817 (newest tab drives a seat in relay games; the hosted slot's taken cover with Play here; release note), B c351e49d4–7e4245c9b (game-server's match registry; GameAdapter gone), A 01fd55187–2365a9911 (the match socket in game-server, `attachMatchSocket`; Magic's `socket.ts` is the Forge layer; per-match maps one entry each). Main ci green on every head; PPE /health a938983e1 (w163 + the spent-input fix). Net non-test +41. Mutations 17/19 red; queued pins: `match.test.ts` headless adopt (B, survived), `socket.test.ts` no seat-departing on takeover (A M4), `match-music.test.ts` value pin. Queued: stale GameAdapter/pickRandom cites (closing note lists them), `mix.ts` createMixPlanner on Math.random, NS-9, NS-1c + one registry type, GS-9, NS-6/7/8. Bomberman #52. **Release-candidate pass on 225eb9521 (= PPE a938983e1 + docs), green 12-05:** full run 47507525311: forge-e2e 10/10 (708 of 708 jar specs passed, 0 flaky, 0 skipped), forge-jvm 4/4, judge, e2e-nightly (135 + 29 passed) all success; fire drill 47507532796 (8-seat BLB pod, 3.9 min, 1 passed, 0 skipped). **Released as v0.92.0 12-06 07:14Z** (496b99dce = the candidate + PR #309's printing-strip filter + the notes; release.yml 47621781107): prod /health 496b99dce, Discord: v0.91.1's credits deleted, v0.92.0's notes posted, new credits posted. #309's pending note waits for the next release. Note `~/.cache/cardtable-manager/w163-closing.md` | tracker |
| **w164** | sweep III, the motion and input kit: A the effects to ui-shell (A-seam `motion/box.ts` first) · B the input kit, tile layout and shared hands to game-ui · C the frame watch and pointer presence (docs, history guard; lands last) · D the platform's own paint + `createMixPlanner` off Math.random | sweep III; `docs/planning/wave164-2026-12-05.md` | **closed 12-06 10:10Z, verified** (2 h 54 min, 4 lanes): A-seam 0521d0d96 (ui-shell `motion/box.ts`), D 0d0a26aa2 (the platform's own paint; `createMixPlanner` off Math.random), B e4f7cc3b8 (game-ui's input kit, tile layout, shared hands), A f035aa0cf (effects in ui-shell `effects/`), C 6269de09a (frame watch + pointer presence in game-ui; guide, GAME_AUTHORS, history guard). PPE /health 6269de09a. Net non-test +57 (drafted −140…+35; every lane under its refuse line); `presence.ts` 1,513 vs < 1,470, accepted. Authorship: every moved file the operator's only. Main red ×3 on jit-claw-9 (parked.test 47623131772 before the wave, played.test 47629431439, draftRooms.test 47635028053 at a 10 s budget): claw-9 starvation, evidence on fleet-manager#129; the two 1 s budgets go to w165 B. Full Forge run 47638960304 on 542faebfc running. Queued: `marquee.ts` Rect import, a `crash.test` exact-layout pin, ≈ 90 history comments, stale cites (motion baseline, unit-seconds, telemetry.ts:37, work-meter, combat-perf:24), the error line's text-safe danger ink (needs a release note). w165 dispatched 12-06 ~10:45Z on 542faebfc, pane %180. Note `~/.cache/cardtable-manager/w164-closing.md` | tracker |
| **w165** | sweep III, the test kits: A the live board's (`connectReplay`, `deliver`, `stubMatchTransport`) · B the match and HTTP kits (`waitUntil`, `httpCall` in game-server, w163's two pins, the claw-9 budgets) · C the room kit (`createdRoom`/`seatedRoom`) · D the jar suites' readers and every stale cite | sweep III; `docs/planning/wave165-2026-12-05.md` | **closed 12-06 11:49Z, verified** (1 h 14 min, 4 lanes; tracker: 20 commits, operator identity only, 0 AI trailers; non-test change comment lines only, −1): D 99f1229c8, C 165594e9a, A c0120027d, B d050af03c; notes 029ba1d5d. Test lines A −148, B −20, C −260, D −158 = −586 (drafted −610…−810). B landed above its −60 refuse line (pins +14, the claw-9 item +10, httpCall −32 against −90…−130): **accepted by the tracker**, the pins and the claw-9 fix are worth more than the lines. Mutations A 3/3, B 5/5, C 3/3, D 3/4: `offeredTo` ignoring the clear survives (no suite reads offers after a seat's input closes), pin queued for the jar wave. B found parked.test's real knob was `rejoinGraceMs`, not `joinWaitMs` (main red 47623131772); the next claw-9 run on parked/played settles it. Row 18 (cross-kit adoption: B's `waitUntil` for C's two files, C's `createdRoom` for B's seven) is unblocked, the tracker's. Full Forge run on main's head after 47638960304. | tracker |
| **w166** | sweep III, the live board and the server's leftovers: A the match driver (the bar's spent-input refusal RED-first, `match.ts`'s re-exports) · B LU-6 `LiveBoard.tsx`'s hooks (long pole) · C NU-5b the arrows to ui-shell + BL-17 presence anchors · D NS-6/7/8 the relay kit for bomberman | sweep III; `docs/planning/wave166-2026-12-06.md` | **closed 12-06 14:54Z, verified** (2 h 35 min, 4 lanes; tracker: 26 commits, operator identity only, 0 AI trailers): A 7297dda40 (the bar refuses a press on a spent input, RED-first; `match.ts` re-exports nothing), D 3461e7f51 (relay kit: per-account store, usage/client events, the room in results, NO_MATCH; game-server 0.1.280), C ed2403a0e (arrows to ui-shell effects, `presence-anchor.ts`), B 4eff44e68 (LiveBoard's seven hooks, game-ui pop-out window); notes 9eb981537. Non-test A −17, D +30, C +27, B +78 = +118, every lane under its refuse line. LiveBoard 2,115 → 1,514 (target < 1,500: `questionTopOf` stays where LiveBoard.test imports it), presence 1,513 → 1,278 (target < 1,230 assumed a 1,470 base): both accepted. Mutations A 3/3, B 8/9 (two hooks swapped reddens nothing: the order holds by a ref read lazily), C 4/4, D 4/4. Filed hadoku-bomberman#53 (adopt 0.1.280: delete StartingPicks and room-mode, re-key starting-picks.json to userId). Follow-ups (GAME_AUTHORS arrows, the selector routing `presence-anchor.ts`) landed by the tracker. Queued: A's spurious payment-input spend with LU-2b; `gestures/arrow.ts`'s dated quote in `followStack`; LU-2b + BL-16's rest + BL-21; NS-1c + registry type + NS-9 + GS-9; BL-17's relays half; MO-3; `PageEventSchema.page` as the game's own. Full runs: 47638960304 (w164's code) green, one flake named (reveal-over's stale target wait → w167 A); 47649567358 (w165's code) one jvm red named (Forge shows one input twice when its queue changes twice before the EDT shows it, `InputProxy.java:56-78`; qt-prompt-parts counted re-shows) and fixed in db18caf48 (proof 47662472740); 47664404375 (w166's code, 9eb981537): one e2e red, `w69-hidden.spec.ts:135` (shard 7, jit-claw-9 carrying five shards of the run): the first hover on a tucked Hideaway card opens no inspector, and the job's own re-run failed the same way. **Not reproduced alone**: seven single-spec dispatches pass with all four inspectors open, at D 3461e7f51, C ed2403a0e, B's 5th, 7th, 9th and last commits and at 9eb981537 itself (47678333714, 47678335805, 47679301635, 47679304476, 47679306770, 47680623286, 47680625876); no inspector, hover or prefs code changed in the range. **Cause not named.** Watch w167's full run; on a repeat, the next wave's first commit measures the inspector at the hover (`current`, `quiet`, `buttons`, the point hit). | tracker |
| **w167** | sweep III, the e2e kit: A board readers (DU-24 `decisionOk` drift first) · B entry, pass and API helpers (DU-27/23/22) · C prompt drives, twins, a warn-only lint guard (DU-21/33) · D one HTTP/socket test harness (DU-20 + row 19, long pole) | sweep III; `docs/planning/wave167-2026-12-06.md` | **closed 12-06 ~18:10Z, verified** (≈ 3 h, 4 lanes; tracker: 19 lane commits, operator identity only, 0 AI trailers): D 3a223ef2e (one `listen.testing` for a server test's server and socket; the room kit's `createdRoom`/`seatedRoom` and `waitUntil` adopted first, row 19 on), B 0cf5134a0 (entry, pass and API helpers: `play/pass.ts`, `play/api.ts`, `enterMatch`), A 39432cb6a (board readers, `decisionOk({ enabled })`, `makeTitled`, every target press through `clickTarget` at the 7 sites), C cc5f03cc9 (prompt drives, twins, the `e2e-kit/one-copy` lint guard, warn); notes bbc65099f; PPE on cc5f03cc9. Net test −791 (A −38, B −177, D −341, C −235), every lane past its refuse line; non-test +18 (C's eslint.config.js, ≤ +20). Mutations: B 3/3, A 1/2 red + 1 read: `decisionOk`'s `enabled` makes no adopter red (→ w169). Follow-ups: the selector classifies `eslint.config.js` as lint only (9a95b84ed). Row 20: promote C's guard to error after 7 quiet days (0 warnings at land 12-06). Queued: e2e kit II (rows 10–13), DU-29, row 19's other listen shapes, Magic `http/{me,replays,sounds}`'s `call()` → w169; the jar wave (rows 16, 18); promo/tour copies (row 15). **Pre-tournament pass done**: fire drill 47683556149 green (5.3 min; one expected MISS, no lossy turn on a BLB board on this pin, refusal proven by restore.jvm.test); full run 47683469369 on bbc65099f green, 0 red. `w69-hidden.spec.ts:135` passed (shard 7, jit-claw-8, all four inspector lines): no repeat, still unnamed, still watched. One flake named in part: `table-fit.spec.ts:697` (shard 2) "alice, you: the front row holds no land", passed on the re-run. The driver asked for the back row (first-run hands log: "play land Krosan Verge", `clickCard(id, 'back')`), but the release went out at the front row's centre (caster landing fromY 465, against 577 for the other lands), hit Compulsion there (`click-swallowed` by lift-release) and the client placed it front, correctly for that point. The driver's measured `[data-arrange-slot="back"]` box was one row off at that instant; why is not named. → w169: `clickHandCard` checks the point is inside the slot it asked for before releasing, and logs the slot's box when not. | tracker |
| **w168** | sweep III, the live board's presses and the server-run games: A LU-2b `presses.ts` + w166 A's payment-input spend (RED-first) + BL-16's rest `stack-registry.ts` + BL-21 (long pole) · B NS-1c a server-run game through the relay kit, one registry type (long pole) · C NS-9 N-seat clock and outcome + GS-9 a v:3 recording header with an old-file decoder · D w164's UI leftovers (error-line ink RED-first, crash pin, history lines, stale cites, the history guard) | sweep III; `docs/planning/wave168-2026-12-06.md` | **closed 12-06 22:36Z, verified** (3 h 22 min to the last land, 4 lanes, each its own sub-agent on the session model; tracker: 19 lane commits, operator identity only, 0 AI trailers): C 7e2269e34 (the platform's clock and outcome count N seats, Magic two-seat at its read; the public recording header v:3 with one decoder for v:2 and v:3; the erase reads a v:3 seat), A ff436539e (a payment's input is spent only by what stops it, RED-first; the presses to `presses.ts`, the stack registry to `stack-registry.ts`; a stack drag paints once a frame), B df2ae3bf3 (`startRelayGame({ runtime })`: the toy game played end to end through the relay kit; `MatchSocketRegistry` a Pick of `HostedRegistry`), D d8c10314f (the error line's ink reads in every theme, RED-first; the crash layout pinned; 100 history lines → 4 test titles; the code-history guard holds 11 more files); notes 45f8afe02. PPE on d8c10314f 22:21:48Z, bundle ok; main ci.yml green on 7e2269e34, df2ae3bf3, d8c10314f. Non-test A +38, B +122, C +24, D −43 = +141 (drafted +110 to +250), every lane under its refuse line. Mutations A 6/6 (A-m re-aimed: mana-ring survived 6/6, af141-mox-opal red), B 3/3, C 5/5, D 3/3. Two release notes (payment-press, error-line-ink). Old replays proven from artifacts (v:2 fixtures unedited, 47696020517; C-1 47694132720). Follow-ups landed by the tracker: the selector's placement family takes `presses.ts` and `stack-registry.ts`, the timing tables and the motion baseline select nothing, `one-defender-click.spec.ts:7` cites `presses.ts` (5ae4ea875). Queued: the actions header v:3 (C's commit 5, `rebuild.jvm.test.ts:290-293`) → w170 A; B's room body naming its match after zero → w171 B; `placed.test.ts:486`'s weakened read → w171 C; `numbers.test.ts:821`'s title carries a match id → w171 A. Full run 47708600481 on d8c10314f: **green**, three specs red on the first try and green on the retry, each named from the evidence: (1) `external-game-room.spec.ts:70` "alice hears bob" is a **product race**: a seat that opens the relay channel before its room join lands joins as a watcher (`relay-joined seat:null` 9 ms before `seat-auto`), the channel is never re-joined when the seat arrives (`BundleSlot.tsx:200` re-runs on `[isRelay, view?.id]` only; `relay-socket.ts` fixes the role at join), and its sends are refused (`relay-send-refused reason:watcher`); a cold invite link can hit it → w171 B, RED-first, release note. (2) `w143b-restart-keeps-settings.spec.ts:25` is a **driver race**: the spec restarts the server on the button's optimistic `aria-pressed` before the server logged `full-control` (the failing stack log has none; the green retry's came 77 ms before shutdown) → w171 B, the spec waits for the server's `full-control on`. (3) `chips-clickable.spec.ts:146` repeats run 46807174126's failure box for box (chip 117×117@416,344 over card 97×136@334,211, one frame mid-glide): the chip's slide clips a clickable card's corner although `placed.ts`'s crossing check should have drawn it in place; which input was wrong (`avoid` or the chip's keep-clear) is not in the evidence → w171 C, a `tile-layout` unit case with this geometry first, then the fix. | tracker |
| **w169** | sweep III, the e2e kit II: A the board tail (`boardCard` at 150 sites), `decisionOk`'s `enabled` proved by a product mutation, the warn-only guard, `clickHandCard`'s release inside its slot (tracker's addition) · B `play/concede.ts` (lands alone first) and DU-29 `createScenarioMatch` (long pole) · C `readRoom` and `signIn` · D `listenApp`'s other shapes and `httpCall` `headers` for me/replays/sounds | sweep III; `docs/planning/wave169-2026-12-06.md` | **closed 12-07 02:12Z, verified** (3 h 16 min to the last land, 4 lanes on the session model; tracker: 16 lane commits + notes c0741b1ea, operator identity only, 0 AI trailers; PPE on 2c51ccf50, bundle ok; main ci.yml green on every land): B kit 3a2347e86 (`play/concede.ts`), D fa384ae3d/fbb602556/35ec2360d (six hand listens through `listenApp`; `httpCall` carries headers, me/replays/sounds call it; two whole-reply compares granted to D), B 13ee3b298/1defcb1eb (concede in one call across 34 specs; DU-29 `createScenarioMatch`), C abc43cc6e…3530b4add (`readRoom`, `signIn` in 24 specs, seven `routeRealIdentity` copies, `concedeToResult` through `concede`), A b01d4df1e/4f3256abe/83d5b3b6a/2c51ccf50 (`boardCard` at 138 sites in 51 specs; `decisionOk`'s `enabled` kept, A-m red at all four adopters; `clickHandCard` releases inside its slot, by `elementsFromPoint`; the inline board-card guard, warn). Net test −129, non-test +20 (board.ts +16, eslint +4); every refuse line held. Mutations A 3/3, B 3/3, C 3/3, D 2/2. No release note. Found: DU-29's mutation is caught by `art-in-every-match.spec.ts:73`, not af64; `/draft.spec.ts` also matches `perf/draft.spec.ts`; ≈12 non-Forge specs now import `play/browser.ts`. Full run on its head 47734816504 (c0741b1ea): every jvm shard and 9 of 10 e2e shards green, so `scenario.ts`'s and `board.ts`'s importers are proven. Two reds, each named: `external-game-room.spec.ts:209` red on both tries is the relay seat that joined as a watcher (`relay-joined seat:null`, then no `relay-seat-held` on close), fixed outside the waves (see its row); `token-art.spec.ts:65` red once is test design: the random bot deck revealed Chancellor of the Annex, which countered Dragon Fodder (`ask-unanswerable "nothing can pay {1}"`, "Send countered spell to Graveyard"); w169's slot check is not involved, since no `row` is passed → w171 B. Queued: the guard to `error` after 7 quiet days from 12-07 02:06Z (row 12); the match-URL regex; `openFriend`'s literal; promo/tour cookies and tail sites. | tracker |
| **w170** | sweep III, the jar wave: A the action log's header v:3 with a v:2/v:3 decoder, the recording tests' setup, the tail race as a real-Forge pin, measured (long pole) · B the jvm socket harness on `listenApp`/`testSocket`, `start-queue` through `boot`, LS-16 · C `Scenario.card` in the jar suites a–m · D `Scenario.card` n–z + the cleared-offer pin in `w69-offers` | sweep III; `docs/planning/wave170-2026-12-07.md` | **closed 12-07 04:51Z, verified** (2 h 17 min dispatch to last PPE; 4 lanes on the session model; tracker: 16 lane commits + notes 5c4218000, operator identity only, 0 AI trailers; PPE on 8a5b0be47, bundle ok; main ci.yml green on every land). D b37c162ad..d8d631edc (offeredTo pinned on a clear in real Forge; n–z read through `Scenario.card`), C 029615bb9/e4b51fc7e (a–m), B e738f6140..950075f32 (the socket harness on `listenApp`/`testSocket`, `start-queue` through `boot`, the join pair in the harness, LS-16), A 8e5e9b0bb..8a5b0be47 (the action log's header v:3 with `game`; `readActionsHeader` reads v:3, v:2 and v:1, since v:1 logs are on disk; `recorderFor`/`recordingIn`; the Goblin Guide rebuild named as the tail race's real-Forge pin, the new case dropped as vacuous). Net non-test +18, test −99; every refuse line held. Mutations A 4/4, B 3/3, C 3/3, D 2/2. Landing order as proved, D → C → B → A. No release note. Flaky unit tests outside the wave: `tables.test.ts:1794`, `draftRooms.test.ts:828`, each green on the next run; diagnosis running. Full run on main's head with w170 and the relay fix: 47753219468 (8c5082dd9) **green, no retries**: every jvm shard (the 76 jar suites C and D touched, B's 11, A's 3) and all ten e2e shards, `external-game-room` and `relay-fixture` included. The flaky units were named: `tables.test.ts:1794` was a whole-reply compare meeting w169 D's `headers` (the `Date` header, by the second), and `draftRooms.test.ts:828` was a 2 s real-clock hold outlived by a 2016 ms snapshot write. Both fixed outside the waves: e4451ce68 (the suite's `call` answers status and body, after all 18 `http-call` importers were checked) and 43bd69d38 (`Date` frozen from release to restore; the mutation reds with the original signature). | tracker |
| **relay seat joins as a watcher** | in an experimental (relay) room, a seat whose page opened the relay channel before its room join landed stayed a watcher: its sends were refused (`relay-send-refused reason:watcher`) and closing its page held no seat. A cold invite link can hit it. `BundleSlot.tsx` re-joined only on `[isRelay, view?.id]`, and `relay-socket.ts` fixed the role at join | full run 47708600481 `external-game-room.spec.ts:70` (red once), 47734816504 `:209` (red twice) | **fixed** 12-07 outside the waves (a single fix session, the files in no wave's list): RED ede54f86d, fix 8c5082dd9 (the channel joins again when the viewer is seated; the server moves a re-joined socket off the watcher list; the spec counts only a seated `relay-joined`); release note `2026-12-07-relay-seat-join`. Mutation (keep it a watcher) red. `relay-fixture.spec.ts` red once in the fix's forge run ("Resulting promise was garbage collected"), not the fix's (its log shows the channel never joined, so the new re-join code never ran; main's control run reproduced the original bug in both relay specs and not this error); unexplained, under watch. Full run 47753219468 on the fix: both specs green first time | tracker |
| **w171** | sweep III: A MO-3 one tempo for the effects kit (long pole) · B a server-run room names its match + the restart spec's server wait + token-art's countered Fodder · C BL-17's stack relays to `stack-relays.ts`, the gesture history lines, `placed.test` strict again + the chip-glide geometry case, measured first · D the replays route into game-server (GPL→MIT after the authorship check) | sweep III; `docs/planning/wave171-2026-12-07.md` | **closed 12-07 08:49Z, verified** (≈3 h 55 min dispatch to last PPE; 4 lanes on the session model; tracker: 24 commits incl. notes 4c86908db, operator identity only, 0 AI trailers; PPE on 84435506d, bundle ok; main ci.yml green on every land). B 377afbcd9..7511b2634 (a server-run room's body names its match while it starts or runs, and the feed says so; the guide's sentence; the restart spec waits for the server's `full-control on`; token-art keeps two Fodders), D 45a576e81..72476ff3c (the replays route in game-server with `served`/`row`/`bodyVersion` hooks, Magic's `attachReplays` a wrapper, GPL→MIT after the authorship check), C ebccab476..a4a167e6e (`installStackRelays` in `stack-relays.ts`; `placed.test`'s read strict again; history lines → reasons; the guard holds 12 more files; the chip glide measured: `slideCrosses` calls that path a crossing, so the input is the suspect, not reproduced), A de4ba6bdc..84435506d (MO-3: every recipe takes the view's context and returns a Running, the view directs each on its own clock; pins equal at tempo 1 and 2, so no release note; look 47755568408 vs 47760940816). Net non-test A −37, B +18, C −26, D +40 = −5; mutations A 5/5, B 3/3, C 5/5, D 3/3; nothing cut. Follow-ups landed by the tracker: the selector's replays family and `stack-relays.ts` in the placement guard (measured: both selected only the smoke set before), `GAME_AUTHORS.md`'s replays bullet, three stale cites (28e4f8af2). Queued: the guard to hold `recoil.ts`, `pt-impact.ts`, `gestures/cast.ts` → w173 (A owns two); token-art's countered branch is unexercised (watch); the chip glide stays a watch with C's candidate input. Full run on its head 47785610797 (4c86908db): **green, no retries** (MO-3's done-when). | tracker |
| **New deck → the builder; Import at its top** | operator 12-07: "when creating a deck it should immediately bring you to the new deck screen. then to get the decklist import, there should be an import button at the top" | ask | **landed** 12-07 outside the waves: specs 0ab81b9bf, change ea9962ae3 (PPE 07:53Z). New deck navigates to `#/decks/new`; Import (`built-import`) in the builder's top bar opens the paste modal and fills the same screen (no remount through `handoff`; the last-remembered move is cleared, so Save after Import saves the paste); no Import on a saved deck (a replaced list is not a remembered move, so Save would lie). forge 47760887770 4/4, mutation red at `deck-paste.spec.ts:55`. Release note `2026-12-07-new-deck-import` | tracker |
| **Classic's format row with the decks** | operator 12-07: "please use the one where the year selector and format selector are at the bottom. free play has it correct below the player list" | ask | **landed** fe8b93359 + da078854e (the phone spec scrolls to the slider), on PPE 15:05Z: Classic's format tabs and year slider sit in the deck card under the filter row, as Free play's shelves do; a leader with no deck panel (or a tournament table page) keeps them in the top card. Proven by ci.yml and the claws' room/phone specs; look from the claws (Classic beside Free play) checked by the tracker; release note `classic-format-row`. | tracker |
| **a player's handle and production match ids in code comments** | the public-repo rule; w171 C's note: a playtester's handle in 17 code files, and quoted production match ids beside it | w171 closing | **landed** 67e6257dc (comment lines and one test title only; ci.yml 47786835740): the handle → "a player" in 20 places in 15 files, 64 real production match ids dropped from comments; `look-then-move.jvm.test.ts` by w172 C. Left: ids from CI runs and sweeps, placeholders, ids inside test titles (≈11) and fixture data. Queued: a second handle in `hw-hideaway`, `hidden-offers`, `choose-player-and-cast-cost` comments (no wave owns them; after w173) | tracker |
| **w172** | sweep III, the e2e kit III and the jar scenario's own reads: A `castAndPassUntil` throws on its deadline + one `MATCH_URL`/`matchIdOf` for 49 regex copies + the guard (long pole) · B one sign-in (`openFriend`, promo, tour) + the e2e tsconfig takes `tour/` + `lg-gamelog`'s read race + `name-search`'s budget · C `scenario.ts`'s own reads and `stackEmpty` across the jar suites | sweep III; `docs/planning/wave172-2026-12-07.md` | **closed 12-07 12:10Z, verified** (2 h 41 min dispatch to last PPE; 3 lanes on the session model; tracker: 15 commits incl. notes 55ceee492, operator identity only, 0 AI trailers; PPE on bb3b06707, bundle ok; main ci.yml green on every land). A ecdd3fd77, d1343a5e2..bb3b06707 (`castAndPassUntil` throws on its deadline with what the board said: A-r0 on the base passed a never-true wait silently, which is the gap; `MATCH_URL`/`matchIdOf` for every match address; the guard names a hand copy, warn from 12-07 12:03Z), B 5741d20ce..6cc430d0f (the e2e typecheck reaches `tour/`; one sign-in through `signIn`; the promo/tour tail; `lg-gamelog` polls until bob's draw-step line lands; `name-search`'s budget is the best of three), C 74d055e6a..50cb54f2b + art rows 9c4656ae6 (`scenario.ts`'s reads through `card`; `stackEmpty` across the jar suites; a player's handle and a guest name out of its comments). Net test −21, non-test +4 (the lint selector). Mutations A 3 + the guard's warning, B 3/3, C 3/3. Found: `board.ts:48`'s `enterMatch` export sits inside `tapCardView`'s span, so an `enterMatch` edit selects every `board.ts` importer (selector); a `stackEmpty` mutation is caught only by full-control sites (`scenario-countered-fizzle:108`). Full run on its head 47818720862: **green, no retries** (the backstop for `openFriend`'s ≈140 other users and the e2e tsconfig). | tracker |
| **w173** | sweep III, the motion seams after MO-3: A the board's host seams (MO-10's six test-only reduced settings, `landCastGhost` on the view's context, MO-6's board half, the guard holds `recoil`/`pt-impact`/`cast`) (long pole) · B the kit's `lasting` and `fromClock` (lands first; `shownFor` rebuilt on `lasting`), MO-6's effects half, Reveal's 280 ms once · C Magic's motion in CSS (MO-5 one house curve token, MO-8's restarts, the clock/podium pulse) + the coin and gauntlet on `fromClock` | sweep III; `docs/planning/wave173-2026-12-07.md` | **closed 12-07 15:40Z, verified** (2 h 50 min dispatch to last PPE; 3 lanes on the session model; tracker: 16 commits incl. notes 7dbd98d47, operator identity only, 0 AI trailers; PPE on 8d850e251, bundle ok; main ci.yml green on every land). B's seam 2e569ce25 (`lasting(ms, end?)` and `fromClock` in the motion kit), B c8894083c..0e70dd0fb (the rope and the flyers join their clocks through `fromClock`; `shownFor` is `lasting` plus its element's removal; Reveal writes `--reveal-ms` from `REVEAL_MS`; the motion plan's "still open" rewritten), C 345152fb5..a3621dcb3 (`--ease-house` for 15 declarations in 7 sheets; the refusal shake and the editor's landing one keyframe each; the grace and the glow one pulse; the coin and the gauntlet on `fromClock`), A aac1c8f81..8d850e251 (Card motion off reaches each board layer from the switch, no seam passed; `landCastGhost` takes the view's `MotionContext`; the guard holds `recoil.ts`, `pt-impact.ts`, `gestures/cast.ts`; the board's waits end on the kit's shapes). Net non-test A −20, B +24 (the seam), C −2 = +2; mutations A 5 (4 in the named case, 1 caught by presence.test:1414), B 5/5, C 5/5; nothing cut; no release note (looks like for like, artifact 7R391QWqBuGAMZs85auCnx). Manager's own error: forge.yml peaked at 4 in flight (per-lane caps summed to 4); w174's handoff says the caps must sum to ≤3. Queued: the crash's +50 ms padding (pinned by `numbers.test.ts:1809`) and `rope.ts`'s test-only `burnElapsedAt` → w175; `GAME_AUTHORS.md` bullet for `lasting`/`fromClock` (tracker); presence.spec:132's cursor settle (one flaky, re-run green; watch). Full run on its head 47857128558: **1 red, cause named, not w173's**: `tourney-blb.spec.ts:782`, a stand-in taken down by the safety clock. The match log: the leaver conceded, the winner's driver played a land 850 ms later (its bar still live), the game ended 60 ms after that; the loser's screen stood a stand-in up from the placement echo, and nothing in `presence.ts` ends a wait when the game ends (only spell/home/drawn/placement/dispose or its clocks), so it hung over the result for 15 s. w173's `presence.ts` diff touched only the motion read. Fix: row "a stand-in outlives the game". Every other shard green; `no-alchemy.spec.ts:38` one API timeout, retry green (watch). | tracker |
| **w174** | sweep III, the unit-test kits and the dead code: A the UI test kits (DU-31's prefs stub and nine adopters, NU-11's two platform tests to game-ui GPL→MIT, DU-19's Magic UI builders on B's kit) · B the draft-card kit `@hadoku/shared/draft-card.testing` (lands first, alone) + its draft/server/shared adopters + DU-30's binding tests · C the dead code and the truth pass (DC-2's four presence shims, DC-10's six dead names, LS-20's seat lookup, DU-17's take, LU-14/LS-11/NU-13/LS-19/LU-15 cites, LS-5's rest, a second playtester's handle) (long pole) · D the platform's queues and writers (DU-12 `serialQueue`/`keyedQueue` for five stores, DU-7 the kernel's atomic writer + its two hand copies, host-wire's temp name, DU-17's file hash) | sweep III; `docs/planning/wave174-2026-12-07.md` | **closed 12-07 17:58Z, verified** (≈2 h dispatch to last PPE, despite the host-wide session restart at ≈16:07Z that killed all four lanes and the kit's land: the manager resumed each from a run-list brief and finished the land by hand; 4 lanes on the session model; tracker: 19 commits incl. notes 39bbbb149, operator identity only, 0 AI trailers; PPE on b5a08fb97, bundle ok; main ci.yml green on every land). B ef97fcc65 (the kit, alone), e08e9a74e..854e9b882 (the draft package's, server's and shared's cards and pools on the kit; the per-user flood case in the kernel's suite), A 667b1ecb2..6c6a15cef (one prefs-react stub, nine adopters; the trim and floating-chat tests in game-ui, GPL→MIT after the authorship check; the Magic UI's draft cards on the kit), C ca1da8681..05eff3aec (presence refuses `owner`, `over`, `handRows`, a whole-board `arranging`; six unread exports gone; one seat lookup, one second-card take; cites; the second playtester's handle out of the code; five more files under the guard), D fa0ab215a..b5a08fb97 (`serialQueue`/`keyedQueue` in the kernel's state, five stores on them; host-wire's `hashFile` for the catalog compare; one atomic writer in a service, host-wire's temp per write). Manager re-cut: `http/sounds.test.ts` to D (it pinned a failed write leaving its temp, which DU-7 removes; title and assertion changed). Manager error: ci.yml peaked at 7 (per-lane caps summed to 8); w175's handoff says the caps must sum to ≤ 6. For the tracker: stale `finishedSeatOf` comments at `drafts.test.ts:326`, `w134b-finished.test.ts:3`; `seat-state.ts:288,293` cite `./` for `../`; test files sit outside the layer fence (`scan.ts:49`); the unit-seconds refit; `GAME_AUTHORS.md` bullets for `serialQueue`/`keyedQueue` (and w173's `lasting`/`fromClock`). Full run on its head: 47886373415 running (every jvm suite: the kernel's state reaches every service). | tracker |
| **w175** | sweep III, the board splits after the motion seams: A the gesture layer (`install.ts` → `park.ts`, `tap-sweep.ts`; `gestures.test.ts` in three and a kit; the guard) (long pole) · B the numbers layer (`numbers.ts` → `view-diff.ts`, `apply` in five; `entries.ts`'s `toEnd` cancellable, RED by its new behaviour) · C the board's components (`Board.tsx` → `zones.tsx`, `stack-view.tsx`; `CardOnBoard.tsx` → `CardBadges.tsx`; `Board.test.ts` in three and a kit) (long pole) · D the board's test kit `board-view.testing.ts` (lands first, alone) + five adopters + LU-14's symbol cites | sweep III; `docs/planning/wave175-2026-12-07.md` | **closed 12-07 ~22:20Z, verified** (≈ 4 h incl. ≈ 75 min of GitHub's Actions outage, counted external; 4 lanes; tracker: 30 commits on dc0978eb3..28b683689, operator identity only + 4 bot auto-updates, 0 AI trailers; every lane commit's files inside own{A,B,C,D} (only the wave file outside: the notes)). Kit ad3107ca2 → C e10fec827..5fb3386a6 → A d4c1fbb09..d18ca5101 → D ce6f95a3d..b0436f313 → B d3ccbb4cf..6d79f5f8f → C's follow-ups c6ec43e69..8b2ebb396 (the drag source guard reads C's three files; a held-P/T case written when that mutation first survived) → A's view-diff guard 0eef797aa. PPE on 0eef797aa 21:58:58Z (now ce14a14c9); main CI 47926600668 green. Integration at hour 1 (verify/w175-int, 16 picks) ci 47896293501 green. Mutations 15/15 red (tracker re-read the mut branches: A 47894092094, B 47896110209, D 47896180389, C 47898729728 failure; A's kit-teardown mutation reds by hanging the shard, no named case). Net non-test +96 (drafted +65–145); test ≈ +26. Split counts conserved (gestures 225 = 87+66+72; Board.test 336 = 130+109+97). No release note (no page, frame or pace changed). Left over (notes): the unit-seconds refit; `LiveBoard.test.ts` 360.6 s on a claw, at the packer's per-file limit; stale cites outside every lane; three outage phantom runs listed queued that refuse cancel (ci 47899855897, 47900049513, forge 47900110551). Full run after it: 47933551889. Notes in the wave file and `~/.cache/cardtable-manager/w175-closing.md` | tracker |
| **a stand-in outlives the game** | the full run after w173 (47857128558, `tourney-blb.spec.ts:782`); cause in the w173 row | CI | **landed and verified 12-07**: f9fd3f96b (RED, ci 47882491435: 1 failed on `presence.test.ts:1883`) + bb88443d3 (a game's end ends the wait as `'game-over'` via the host's `over: () => match.over`, freeing the column; a placement after the end stands nothing up). Mutation: only the game-over line removed, ci 47882730268 red on the same case; restored 47882724597 green (2695, presence.test 76/76). Forge proof 47883892535 (24 passed), land check 47886947062, main check 47893471684; PPE on bb88443d3 19:57:38Z (held 42 min by the Actions outage). Release note `2026-12-07-stand-in-at-game-over.md`. 8 lines across 4 files. Found: the opponent's cursor and pointer-follow back linger ≈ 6 s after game end (queued) | tracker |
| **watches 12-07** | the full runs and the flaky feed | CI | `table-fit.spec.ts:697` "the front row holds no land" (12-06, retry green): the driver's land (card 34) sat in the front row at the first read; `clickHandCard` measures the back slot once, then clicks its centre, and the client placed at the release, so the candidate is a reflow between the read and the click (not reproduced; fix if it recurs: re-measure right before the click). `no-alchemy.spec.ts:38`: one 20 s API timeout in a 53-min shard on claw-9 (first seen). · post-w174 full run 47886373415 on 39bbbb149 **green**, 17/17; one flaky, `w89a-portrait-board.phone.spec.ts:49` (161–162: the hand's edge cues unchanged 150 ms after `scrollLeft = scrollWidth`): the lane cues re-measure only on the `scroll` event (`portrait.ts` `usePortraitLanes` → `measureEdgeCue`) and the spec waits a fixed 150 ms at four places (159/182/189/198), which a starved claw frame misses; first on main (47808141055's was a mutation branch). Fix queued: `expect.poll` on `laneCues` · GitHub Actions major outage 12-07 ≈19:06–19:57Z: startup_failures (main's ci 47900182862 on a42989927) and hadoku_site made no run for repository_dispatch, so PPE sat on f766f2201; external | tracker |
| **queued 12-07** | from the stand-in fix, the full runs and the operator | tracker | queued: (1) the opponent's cursor and pointer-follow back are not taken down at game end (≈ 6 s; `presence.ts` family, as the stand-in); (2) `w89a-portrait-board.phone.spec.ts`: `expect.poll` on `laneCues` at its four fixed 150 ms waits; (3) the operator, 12-07: a tournament is a lobby mode with a bracket, constructed or draft, and differs from a draft room only in saving its results to stats; no e2e found that proves a tournament room's results reach stats and a plain draft room's do not: write it (the question "constructed or draft?" is retired); (4) w175's leftovers: the unit-seconds refit, `LiveBoard.test.ts` at the packer's per-file limit (360.6 s), the stale cites outside every lane | tracker |
| **w176** | the queued bugs and the tests tail: A the opponent's pointer, arrow and held back taken down at game end (RED-first) + w89a's fixed waits → polls · B a per-report stats line and the proof that a tournament's results are kept as a tournament (the Tournaments page) and a draft room's games feed the Draft rating · C `LiveBoard.test.ts` split, the unit refit, the sleep waiver · D DU-32's rect stubs (21 in 10 files), the crash's +50 ms, `burnElapsedAt`, w175's stale cites | queued 12-07; w175 closing; sweep III; `docs/planning/wave176-2026-12-08.md` | **closed 12-09 00:35Z, verified** (3 h 47 min wall, 89 min of it the claw outage, counted external; 4 lanes on the session model; tracker: 13 lane commits + the art hook bdf1a2320 + notes 00477c41e, operator identity only, 0 AI trailers; every lane diff inside own{A..D} by `comm`; PPE on bdf1a2320, bundle ok; main CI 48196118598 and Forge 48196118594 green on it). B 842445b51 e68093bb6 (one stats-report line per reported match and series; the e2e proves a tournament's result reaches the stats and the Tournaments page and a practice pod's only the Draft rating) → C ada443f5f..57612aebe (`LiveBoard.test.ts` in three over a kit; the shard guard keeps the two heaviest files apart) → D 22ac47bb5..71cab4693 (the crash element goes when its motion ends; `burnElapsedAt` gone; the rect stubs through the kit; cites) → A d8094f19d..7b03b8158 (RED-first: a game's end takes the opponent's presence off the board; w89a polls what it reads). Mutations A 4/4, B 3/3, C 3/3, D 3/3. Integration ci 48167453525 green. Cut: C's unit refit (fit says 2 shards; tracker holds 4 → w177 D), C's e2e refit (no full run held the picker case). Found: `unit-seconds.ts` throws since vitest 4.1.12, `land-art-rows.sh` commits note-only diffs, redeploy's decide counts tests/e2e as servable (all → w177 D). Fleet-CI proof: D's publish (48192281711) shipped ui-shell only and judged the other six `equal` (report mode). Full run after it: 48199124066. Notes in the wave file and `~/.cache/cardtable-manager/w176-closing.md` | tracker |
| **12-08: the post-w175 run, testing rooms, the picker, fleet CI** | the full run after w175, the operator's review and the fleet CI audit | tracker | Post-w175 full run 47933551889 on 28b683689 **green** 17/17; four flaky, all on jit-claw-9 at 00:24–00:26Z (two e2e shards and a ci `static` on one claw): the play server never healthy (`xn-copies:47`, `w79b-chip:75`), a warm JVM not warm in 60 s (`face-off-fit.phone:27`), a 20 s POST timeout (`wlife-life-chunks:27`). Cause: claw-9 starved; filed with fleet-manager as a placement question (hadoku-fleet-manager#255). Main ci 47933822234 on 68afaca23 red: the runner got a shutdown signal mid-job (the fleet stopped it); not code, next commit green. **AF747** testing rooms for AF744/AF745 landed (8c0d62ac8, e0b8e281e; RED 47928330065, GREEN 47933741284). **AF748** the scenario picker landed (operator 12-07: testing rooms must be fast): an admin opens any of the 397 shipped scenarios as a board room against the AI, no deploy; 1235acc6a RED 47959027036, d48fa9ad9 + f530b6ab6 GREEN 47959098462, mutations (admin gate 47959137356, allowlist 47960732947) red, main CI 47968302971, PPE seeded 02:13:30Z. A review board is now one `.state` file. Leftovers: `tr-board-state-room` e2e +4.5 s; one shared picker table. Release **v0.93.0** cut 12-08 (notes ffe9a39fe). **Fleet CI:** the operator approved all nine recommendations of the 12-07 audit and asked that every change reach every repo; hadoku_site rolls out the fleet half (umbrella hadoku_site#623, publish-gate enforce #796, after C1–C3 and cardtable's C2); cardtable's rows (kernel ranges, kernel publish after green CI, measured timeouts, redeploy never cancelled, forge-monkey reporting, the fleet runner form, a per-run group for land proofs) are a single lane. The bump-coalescing question is answered by it (keep the 30-min debounce, re-measure after). Next: w176 (the queued bugs and the tests tail) and w177 (the hosting wave) drafted | tracker |
| **12-08: fleet CI rows, the claw outage** | cardtable's rows of the fleet CI standard; the gateway reset | tracker | **Fleet CI, cardtable rows landed + verified:** 769f74065 (kernel publishes from green CI via `workflow_run` + decide; `^` ranges incl. siblings; the hand-off reads the gate's version), 0a40c69ee, 7474e87c0 (C7 never cancel a deploy, C9 forge-monkey reports, timeouts from measured p95: static 15, unit 25), aa2c28b6f, 4a6352139 (C10 runner form, Q9 per-run proof group, PR-only cancel); runs 48153911477 48155446106 48156930707 48156930711 green; npm game-server 0.1.315 has caret deps. The fleet half is hadoku_site's (its `docs/planning/fleet-ci-standard-2026-12-08.md` §6, 10dd95bce; policy warnings 168 → 29). **Publish-gate enforce for cardtable waits** on hadoku_site's follow-up `publish-gate-fleet-enforce` (due 12-11); then `mode: enforce` in `publish-kernel.yml` is ours. Watch: forge-monkey's first report. **Claw outage 22:05–23:34Z:** the home gateway reset into its mesh mode and the garage bridge lost its uplink, taking seven claws off the LAN (same as 11-30); the operator turned the mesh off and every claw was back on its pinned address 23:34Z; cardtable CI was unplaceable meanwhile (w176 counted it external). The gateway's reservation table is the operator's to re-check | tracker |
| **w177** | the hosting wave + CI tooling: A HG-4 the relay plugin is the site's (key book to game-server, MIT), `SeatInfoWithSprite` gone · B HG-2 any front offers the hosted games + DU-9 the list is rooms-client's (long pole) · C NU-8b the leader's question on game-ui's `Modal` · D DC-11 one tournament fact (readers first; the field goes after the next `/cutrelease`), DU-16 five `useLoad`s, then the CI tooling w176 found (vitest-4 `unit-seconds.ts` + refit at 4 shards, the art hook skips note-only diffs, redeploy on the fleet `deploy-decide` action ignoring tests/e2e) | sweep III; w176 closing; fleet CI standard; `docs/planning/wave177-2026-12-08.md` | **closed 12-09 ≈03:35Z, verified** (2 h 33 min wall; 4 lanes on the session model; tracker: 13 lane commits + notes ed0b988f2, operator identity only, 0 AI trailers; every lane diff inside own{A..D} by `comm`; PPE on f5b3626a0, bundle ok; main CI 48219710504 and Forge 48219710601 green). C 3def25192 (the Pass leader question is game-ui's `Modal`; release note) → D ce131cb75..7bf38f9ea (the Library's lock pinned; `concluded` is the one tournament fact; five `useLoad`s; `unit-seconds.ts` reads vitest 4 (RED bdbcdf629 first); the art hook skips note-only diffs; **PPE redeploys through the fleet `deploy-decide` action ignoring tests/e2e**: proven, Redeploy 48220165808 on the e2e-only c8f097da0 printed "no deploy: nothing servable changed" and dispatched nothing) → A 4422f5485..4c296ed7f (the relay plugin is a site `SitePlugin`; the key book is game-server's, MIT; `SeatInfo` is the protocol's) → B f5b3626a0 (HG-2: `RoomFront` reads and offers the hosted games; release note). Mutations A 4/4, B 2/2, C 3/3, D 3/3. Integration ci 48206458754 green. **Not done, queued to w179:** DU-9 (needs `LobbyScreen.tsx` and apps/ui tests beyond B's list; patch kept), `table.ts` → shared `DraftStepView` (not exported by shared's barrel), the unit refit (the fit says 2 shards; w179 measures check's critical path and decides). Full run after it: 48221856610. Notes in the wave file and `~/.cache/cardtable-manager/w177-closing.md` | tracker |
| **12-09: the jar-less nightly, the scheduled reds** | the post-w176 full run and the two scheduled runs before it | tracker | Post-w176 full run 48199124066 on 00477c41e: every forge-e2e and forge-jvm shard green; **e2e-nightly red**: Playwright refused `tr-board-state-room.spec.ts` for three identical "SKIPPED: …" titles (two boards declared in a loop) when no jar is set; red since 8c0d62ac8 (12-07) and unwatched in the 12-07 and 12-08 scheduled runs. Fixed c8f097da0 (each skip title names its case, as `table-fit.spec.ts`'s do). Scheduled reds, causes named from evidence, all test bugs, all green in 48199124066, queued to w179: `restart-frozen-board.spec.ts:27` reads a 100 ms-sampled timeline right after its poll passes (twice, claw-4 at load ≈ 10–12 on 8 cores); `scenario-tr-board-states.jvm.test.ts:377`'s label parses prompt text for turn/phase (the game logic passed); `draft-flow.spec.ts:159` searches 6 packs for a 1-in-8 card the bots take. The 12-08 nightly's 22:08Z shard deaths: the claw outage | tracker |
| **w178** | the bridge wave (sweep III's Forge rows; no pin moves): A the wire's dead `afterGameEnd` frame (DC-9, both halves in one commit), forge-wire's 40 unread re-exports (LS-12), the bridge's small copies (LS-20 and DC-16 Java halves, LS-5's `tier-b.ts` rest) · B `BridgeGui.java` split into `EffectJournal` and `GameLogForward` (LS-8) · C the `CARDTABLE_PLAY_STOP_POLICY` hatch deleted (DC-4), `auto.ts` in three (LS-18) (long pole) | sweep III; `docs/planning/wave178-2026-12-09.md` | **closed 12-09 05:48Z, verified** (1 h 55 min wall; 3 lanes on the session model; tracker: 11 lane commits + notes 4a3df91ee, operator identity only, 0 AI trailers; A and C inside own{A,C} by `comm`, B inside ownB plus three comment-only cite edits the manager declared (`board-view.ts`, `match-types.ts`, `numbers.ts`: `BridgeGui.java` → `EffectJournal.java`); PPE on f239742e2, bundle ok; main CI and Forge green on f239742e2). B 5fedf1268..e83feedcf (`BridgeGui.java` 1,495 → 646 lines, `EffectJournal.java` and `GameLogForward.java` top-level) → A e22c00475..ea07dfd5e (`afterGameEnd` neither sent nor modelled; forge-wire's root re-exports the 8 names read; one reflective read per payment field; `tier-b.ts` cites say why) → C ce9df6130..f239742e2 (the stop-policy env hatch gone; `auto.ts` 763 lines beside `stop-policy.ts` and `prompt-facts.ts`). Mutations A 3/4 (the owed-letters case stayed green: a test gap, nothing pins Forge filling a chosen ability's colour from the owed letters), B 3/3, C 3/3. Integration ci 48228829007 green. Non-test net −61. Found: the selector's auto-pass rule maps `auto.ts` only (→ w179 C); stale "in auto.ts" cites outside C's list, `tier-b.ts` into `code-history.test.ts`, the name-bound nesting guard in `bridge-source.test.ts`, the owed-letters case (queued). Full run after it: 48239698554. Notes in the wave file and `~/.cache/cardtable-manager/w178-closing.md` | tracker |
| **12-09: the post-w177 run, a runner that lost its server** | the full run after w177 and a red job with every step green | tracker | Post-w177 full run 48221856610 on ed0b988f2 **green** (11 e2e, 4 jvm, e2e-nightly, judge). w178's forge.yml 48225600603: `forge-e2e (1)` passed 17/17 and every step succeeded by 04:23:10Z, then GitHub marked the job failed at 04:47Z, "the self-hosted runner lost communication with the server". The runner was a JIT runner minted for another run's job; all forge.yml jobs carry the same labels, so two runs of it take each other's runners (harmless in itself: the mirror-image runner finished normally). fleet-manager measured from claw-9's journal: nothing on the fleet reaped or killed it; the runner's own Worker hung ≈25 min after the job's last step and then logged "Abandoned" (six such over 7 days, claw-8 and claw-9; too few for a pattern; fleet-manager will keep the previous mint's `_diag` so the next one can be read). `forge-jvm (1)` was not stranded: it was minted eight runners and other queued forge jobs took each in the post-outage backlog (≈28 runs); w178 lane C cancelled the run at 05:14Z under the handoff's one-hour rule and re-dispatched. Not code. A per-run lane label would stop the swap; not taken (the swap does no harm, and the runner form is the fleet standard's) | tracker |
| **12-09: the post-w178 run** | the full run after w178 | tracker | Post-w178 full run 48239698554 on 4a3df91ee: every forge-e2e shard green, forge-jvm 1–3 green, **forge-jvm (4) red, one case**: `scenario-tr-board-states.jvm.test.ts:377` tr-fof-piles, the label bug already named (the game passed; the label read `turn undefined AI, null` for `turn 1 seat 0, Main phase, precombat`); w179 A fixes it. `judge forge-jvm` red follows from it (the report then differs from the pinned lists). Two specs failed once and passed on retry, causes from the evidence: (1) `chips-clickable.spec.ts:146`, bob's screen, the same box as every earlier sighting (chip 117×117@416,344 over card 97×136@334,211, one frame mid-glide; claw-4 at load ≈ 10 on 8 cores). Open since w171 C showed `slideCrosses` counts that path a crossing, so one of its inputs is wrong; queued: log the chip's keep-clear and `avoid` set on the frame of a peer cover, then fix. (2) `af62-brain-freeze.spec.ts:111`, three target questions for two: after the server answered copies 133 and 132 by "Same target for all" (`same-target` more 1, more 0, both withheld), Forge re-showed copy 132's "Select target player" with no input behind it 11 ms later, and the server forwarded it (wire seq 101, Cancel live). A **product bug**: an answered copy's prompt reaches the seat. Queued, RED-first: a prompt with no live input after a withheld same-target answer never reaches the wire | tracker |
| **w179** | the test bugs, w177's leftovers and the sweep III tail: A the three scheduled reds (`restart-frozen-board`, `scenario-tr-board-states` labels, `draft-flow` search) · B DU-9 the list is rooms-client's · C four unit shards held (call 4: two would outlast `static`) + the refit, the selector split into `scripts/ci/selector/*` with a CLI test, the auto-pass rule over w178's `auto.ts` split · D 133 frame pushes → `push()`, `makeTitled` everywhere, `DraftStepView` from shared's barrel | sweep III; w177/w178 closing; `docs/planning/wave179-2026-12-09.md` | **closed 12-09 07:42Z, verified** (1 h 45 min wall; 4 lanes on the session model; tracker: 17 lane commits + notes c12fd5c5d, operator identity only, 0 AI trailers; every lane diff inside own{A..D} by `comm`; PPE on 31296c223, bundle ok (A test-only, decide "no deploy"); main CI and Forge green on d9331d7b2). D 62708ad92..74aba3a0f (`DraftStepView` from shared's barrel; every single-frame match push through `push()`; six titles `makeTitled`'s; two adoption guards) → C 5948c02c2..0e3c96d76 (the selector CLI pinned by a test; four unit shards held; the refit; `selector/{guards,graph,keys,reach}.ts`; `versionBumpOnly` gone) → B 2ab067b98 31296c223 (DU-9: `RoomFront` reads the list through rooms-client's `useRoomList` on the page's pings; the bomberman request, routed 12-09) → A f497c5292..d9331d7b2 (the three scheduled reds: restart-frozen-board waits on its own samples, tr-fof-piles labels from the game object, draft-flow's Dredger from a planned cube). Mutations A 2 red + 1 green as required, B 4/4, C 4/4, D 3/3. Integration ci 48245489291 green. Non-test net +19 (C's split +42). The tracker's auto-pass regex addition was **not applied and is withdrawn**: the selector already reaches `stop-policy.ts` and `prompt-facts.ts` through `auto.ts`'s imports (tracker re-ran the CLI: stop-policy 12 specs, prompt-facts 7, auto 7, the five auto-pass specs in each; none select everything); C pins today's selection. First forge.yml after C (48250049368) printed a selection. Found, queued: forge.yml:452's stale `universe` cite; DU-32's multi-line frame pushes (80 calls) and six named title exceptions; decide counts `scripts/ci/**` as servable (C's land redeployed PPE; a fleet deploy-decide ignore glob). Full run after it: 48256362324. Notes in the wave file and `~/.cache/cardtable-manager/w179-closing.md` | tracker |
| **w180** | the storm copy's echo and the chip glide, plus the cites, guards and CI tables: A an answered storm copy's target prompt never reaches the seat (RED-first, a class fix) + DU-32's multi-line frame pushes (long pole) · B the chip glide across a peer-clickable card (diagnostic first, then the fix) · C the stale `auto.ts` cites, `tier-b.ts` into the history scan, the nesting guard by shape, the owed-letters jvm case · D `scripts/ci/**` not servable, forge.yml's `universe` cite, `forge-bundle`'s JDK case from PATH (quiet), the e2e refit, the six titles | w178/w179 closing; the post-w178 full run; sweep III; `docs/planning/wave180-2026-12-09.md` | **closed 12-09 10:10Z, verified** (≈1 h 57 min wall; 4 lanes on the session model; tracker: 16 lane commits + notes 9066d0357, 0 AI trailers; every lane diff inside own{A..D} by `comm`; PPE on 09109c704, bundle ok; main CI and Forge green on 09109c704). D 0a31ac80f..956a377a6 (`scripts/ci/**` deploys nothing: decide on 956a377a6 printed "no deploy: nothing servable changed since 31296c2 (16 file(s), none of them served)"; forge.yml's `universe` cite; `forge-bundle`'s JDK case from `javac` on PATH, quiet: ran 7/7 on claw-2, claw-6, claw-10, claw-4/8/9 not yet seen; the refit, eleven shards; DU-32's six titles through `makeTitled`, no named exception left) → A 8f7919b4a..b77500f6d (RED-first: the replay red on the base, ci 48259469738; an answered window Forge shows again with no input stays off the seat's wire, its bar too; every "Waiting for…"/"Yielding…" input-less prompt still flows; every frame batch through `pushFrames`; DU-32 closed) → C 9de935821..d827d57f3 (the stop-policy cites name their file, kept by a guard; the nesting guard names every nested type; owed colours pinned in real Forge, `owed-colours.jvm`) → B 2c9b92fec..09109c704 (each placed chip says what it kept clear of; a slide in flight is re-tested against what is clickable now). Mutations A 4/4, B 2/2, C 3/3 (the 4th was the cut half), D 3/3. Non-test net +52 (forecast +20 to +60). Cut: C's `tier-b.ts` into the history scan (five "Wave N lane X" comments first; → w181 D then A). Found, queued: `cast-hidden.jvm.test.ts:54` cites `auto.ts:1098` past the file's end (→ w181 D); a reconnect right after an answered window resends `s.prompt`/`s.buttons` as Forge last sent them (A's note; unmeasured: does it resend the echo?); `e2e-seconds.json` keeps a row for a deleted spec. Watch in the full run: af62's census line, chips-clickable's yields/avoid marks on a red, `owed-colours.jvm` (green on its 4th attempt). Two pending release notes (storm-copy-question, chip-glide). Full run after it: 48279154603. Notes in the wave file and `~/.cache/cardtable-manager/w180-closing.md` | tracker |
| **Forge sync + Food Chain** | the fork fast-forwarded to upstream Forge (343 upstream commits since the 11-08 base, our 96 rebased on top, a ledger like `forge-upstream-sync-2026-11-08.md`), plus Food Chain whole (fork 217a88b4829 + `auto.ts`'s `noWayToPay` half), one pin | Food Chain row, operator 12-04 | **landed and verified 12-05** 88c93153d (02:22Z), pin bf4bce78725 (jar sha256 743a6940…a3c8, 33,857,632 bytes, installed); PPE /health 88c93153d at 02:29Z, a clean restart on the new jar (bootMs 6473, 184 sets). Brings: upstream Forge to its master; Food Chain + Priest of Yawgmoth; a refused attack/block speaks why in the mistake bubble (tooltip gone); cascade/discover show the offered card again (soleAffectedCard). Full run 47447553485's reds each named (closing note); boot A/B on claw-5 21.6 s median both pins. Queued: Lang says "spell" for inZoneStack (next pin), the eval thread's extra draw tied to a commit, withDiceAtZero upstream, a several-card confirm UI. Notes `docs/planning/forge-upstream-sync-2026-12-04.md`, `~/.cache/cardtable-manager/forge-sync-1204-closing.md`. **Pre-tournament pass on 88c93153d, green 12-05:** full run 47467923701, 10/10 forge-e2e, 4/4 forge-jvm, judge and e2e-nightly success; fire drill 47467986581 1 passed (4.0 min, 30 tests, 0 failed). Its one retry, `w70-clue.spec.ts:34` (passed on re-run), is named: a spec race, not the pin. After the land play the spec's `isOffered` read the previous priority's highlight, clicked the Clue 27 ms before the new priority arrived, and the bridge dropped the click as `stale` (made on an input Forge had moved past); nothing else reached the server for 19 s. Queued as the Clue-race row. 7b50c0043 (Classic entrant) and w161 B came after, each proved by its own claw runs; PPE e724376d6. | tracker |
| **Spent-input clicks + an outdated nightly spec** | a press made after the seat's own act spent its input, before Forge's next one, is sent on the spent input and dropped `stale` with no sign. Met twice in full runs: `w70-clue` (47467923701, 27 ms window) and `stacking.spec.ts:142` (47493492709, 360 ms, tapping land 109 right after 108). Prod: 29 stale drops in ≈8,000 clicks since 11-11. Plus `wyear-gauntlet-start.spec.ts` red in e2e-nightly (47493492709): since w161 A, RoomRoute reads the room before mounting Magic's screen, so the order it forces can't happen; spec to rewrite to the new invariant | full run 47493492709 on 316e0ef8a (post-w162): 10/10 forge-e2e, 4/4 forge-jvm, judge green; the two reds above named | **landed and verified 12-05 ~10:00Z**: c3c5aee47 (the Gauntlet spec asserts today's order; forge 47504039333 ×3 green) and e2cb54cbd RED → a64f289e1 → a938983e1 (a press after the seat's own answered ability waits for Forge's next input and goes out there if still offered; ci RED 47504478164, GREEN 47504480082; forge 47504509623 w70-clue + stacking + w59-stack ×3, 33/33; main check 47506524987). PPE /health a938983e1. Note 2026-12-05-quick-clicks.md. Queued: the bar's buttons are not gated on a spent input (never seen in logs); watch prod's `stale` drops after the next release. Closing `~/.cache/cardtable-manager/spent-input-closing.md` | tracker |
| **replay tail race** | a stopped match whose last act opens an ask without changing the board can be rebuilt without that ask's frames: the reveal notice never closes and the cards the ask showed are missing (board and winner unaffected). Cause, likely: `rebuild.ts:376-380` breaks once the board matches, before the act's ask lands (the bridge writes `applied` before the click runs, `SeatController.java:558`), and `told` (`rebuild.ts:470`) drops what follows. Fix: the action log's end line carries each seat's live ask count (`recorder.ts`, `writer.ts`), and the rebuild waits for it before holding. Pass rate 8/9 since 7dca5dc11 | full Forge run 47408917043 (b3d86798c), `rebuild.jvm.test.ts:412`, judge-jvm red; green nightly 47399082783 | **fixed** in w162 D: RED 941b90745, fix 36ca9c49c (the action log's end line counts each seat's live asks; the rebuild waits for them). Nightly jvm green 12-04, 12-05, 12-06 (47399082783, 47554201971, 47685094838). Closed 12-06 by the tracker on w170's drafter's re-measure. The real-Forge pin is the existing Goblin Guide case (`rebuild.jvm.test.ts:430`): red with the fix reverted (w170 A-m 47739915558); w170 dropped its new Thoughtseize case as vacuous | tracker |
| **12-09: the post-w179 run** | the full run after w179 | tracker | Post-w179 full run 48256362324 on c12fd5c5d: **all 19 jobs green, no retries in the report**; forge-jvm (4) green again after w179 A's tr-fof-piles label fix | tracker |
| **w181** | the last sweep III lanes: A LU-2 the live match's connection (send queue, join/retry/resync, snapshot buffer, sequence rules) into `match-connection.ts`, no import cycle (long pole) · B LU-16 `prompts.css` into ten sheets in rule order + GU-6 the player mark and GU-7 the Sound tab as game-ui defaults · C DU-15's cardtable half: the Forge-present check once per layer (5 YAML steps go, 3 TS copies become one) + the nine setup-pnpm `nvmrc` steps (setup-pnpm@v1 f56e927 reads `.nvmrc`, hadoku_site, 12-09) · D DC-16's devDep (`@wolffm/watchparty-ui`), the bridge's `SeatGuiOffers.java:569` and `visibility.test.ts` cites, `tier-b.ts`'s history comments, `cast-hidden.jvm.test.ts:54` | w180 closing; sweep III; `docs/planning/wave181-2026-12-09.md` | **closed 12-09 12:12Z, verified** (1 h 48 min wall; 4 lanes on the session model; tracker: 14 lane commits + notes 0d56b3800, 0 AI trailers; every lane diff inside own{A..D} by `comm`; PPE on d284b1fed, bundle ok; main CI and Forge green on d284b1fed). D 8fe5bb36c (the devDep gone, its mock's cases in game-ui; `SeatGuiOffers.java:569`, `visibility.test.ts`, `tier-b.ts` and `cast-hidden.jvm.test.ts` cites) → A 2b1e6b416 (`match-connection.ts`; `tier-b.ts` in the history scan) → C debc49aca (the Forge-present check once per layer; the nine setup-pnpm `nvmrc` steps gone, `update-wolffm.yml`'s kept; publish jobs print "node from .nvmrc: 24") → B d284b1fed (`prompts.css` in ten sheets; the player mark and the Sound tab as game-ui defaults). Mutations A 5/5, B 4/4, C 2/2, D 2/2. Non-test net +30 (C −44). C's `publish-kernel.yml` edit republished all seven kernel packages (48296311302; that file is in `decide.ts`'s EVERY_PACKAGE, as designed); the earlier "publish: no" on the same sha (48295172272) was a workflow_run from an older CI run, checked out at main's head: no disagreement. **Sweep III's lane work is done**; left: NU-9's rest and GU-2 (operator: is every new game a bundle?), LS-15 (design), DU-1/DU-34 (watchparty), NS-3b (operator). Found, queued: stale cites `L/pace.ts:76,191`, `L/status.ts:60`, `PlayOrDrawPrompt.test.ts:105`, `ui-shell sound.test.ts:5`, `pod/client.test.ts:4`; `App.tsx`/pageToolbar onto `settingsTabs()`; `AbilityChip.test.ts:53`'s 1000 ms waitFor (1064 ms on a loaded claw-9); forge-sweep/forge-pvp not yet run since C's edit. Full run after it: 48300695333. Notes in the wave file and `~/.cache/cardtable-manager/w181-closing.md` | tracker |
| **12-09: the post-w180 run** | the full run after w180 | tracker | Post-w180 full run 48279154603 on 9066d0357: **all 19 jobs green, 0 flaky in every shard**; `owed-colours.jvm` green first try (14.8 s); af62's census: 8 input-less prompts, all "Waiting for …", 0 withheld as echo | tracker |
| **12-09: the 12-08 forge-monkey red** | the nightly monkey (48144516052, cca7989cb) | tracker | **Red named: the monkey's own findings, not infra.** It exits 1 on any flag (`monkey/cli.ts:170`); 6 flags in 414 matches: **5 click-refused in 2 matches** (seat 0's answer refused in a window where Seat 1 holds priority, after Mox Diamond/Wasteland/Undo and after City of Traitors) and **1 no-finish** (`POST /api/play/matches` refused: the JVM exited code 3; its `bridge.stderr.txt` is not in the artifact). Also **27 `crashed` with no reason in the report** (`run-match.ts:375` labels a server-ended, not-over match crashed; 16 on 12-07, green): a reporter gap. All three → the next wave | → w182 A/B |
| **w182** | the monkey's findings and the reconnect: A a spell a mana undo leaves lit is refused when clicked (5 of 5 `click-refused` flags; RED-first in real Forge; the side named with Forge file:line; a fork cause goes to the jar wave as its first row, no workaround) (long pole) · B why a monkey match crashed: the server's end reason in every runner's report, crashes grouped by it, an exited JVM's stderr tail in the report, no new flag (the dead `ended && !over` guard in monkey, pvp and sweep) · C a reconnect is shown what the wire showed (the answered echo comes back through `s.prompt`/`s.buttons`; RED-first, a class fix) · D w181's tail: five stale cites, the coin title, `settingsTabs()` for `App.tsx` and pageToolbar, AbilityChip's wait, the deleted spec's seconds row | the 12-08 monkey red; w181 closing; `docs/planning/wave182-2026-12-09.md` | **closed 12-09 14:26Z, verified** (≈1 h 46 min wall; 4 lanes on the session model; tracker: 10 lane commits + notes c2f5c7ac2, 0 AI trailers; every lane diff inside own{A..D} by `comm`; PPE on ea6b27296 (an auto-update on top of every lane), bundle ok; main CI and Forge green on c8a26b44e). D a6c0985bc (five cites, the coin title, `settingsTabs()`, AbilityChip waits for the artist table, the deleted spec's seconds row) → B c73feaa34 (the server's end reason in every runner, crashes grouped by it, an exited JVM's stderr in the report; the dead `ended && !over` guard gone) → C 1e915a645 (a reconnect is shown what the wire showed; RED on main first) → A c8a26b44e (**docs only: the side is the fork's** — `AvailableActions.canAfford` prices a player's click with the AI payer; case on `verify/w182-a-red` → w183). Mutations per the notes. Non-test net +53 (B +45, its refuse line). B-monkey had no crash: the heap question waits on the next nightly's `exitedJvms`. **Found: B-pvp 48309317643 red, a product bug** — Restart turn restored p1's 30 as 20: `GameState.setupPlayerState` sets life through `Player.setLife` → `gainLife`, refused by Sunspine Lynx already back on p0's battlefield (tracker's reading, w183 B proves it RED-first). Full run after it: 48325147659. Notes in the wave file and `~/.cache/cardtable-manager/w182-closing.md` | tracker |
| **w183** | a jar wave, one pin move: A a spell priced by what a player may tap (the fork's `canAfford` used the AI payer: Ancient Tomb or a painland at low life, Talismans, {5}-filter lands), the bridge's unpayable mark on the same price, the undo highlight (cut first), owns `cardtable/w183` and the gitlink (long pole) · B a restored life total is set, not gained or lost (restores and scenario starts), every other restored field listed · C Forge's word "spell" in target prompts (`w53-prompt-words.spec.ts`), the eval thread's extra draw (time-boxed, cut first) · D BE-14: public fork accessors for the bridge's 44 reflective reads and 9 reflection calls, a guard against new reflection | w182 closing; forge-pvp 48309317643; the jar queue; `docs/planning/wave183-2026-12-09.md` | **dispatched 12-09** (manager `.claude/worktrees/w183-manager`, branch `w183`); one land, the pin first, after the jar is built on a claw; integration at 2 h 45 with what is verified | **closed and verified 12-09** (land dfc996246, notes 3834820c6): the pin moved once, bf4bce787 → 524828d56 (`cardtable/w183`), one land of 10 commits, every lane commit inside its own list, no trailers; mutations red then green per lane (A 2/2, B, C, D per the notes); repo non-test −204, fork +143 −9; PPE /health ok on dfc996246 with jars/524828d5….jar (no forge.jar fallback); hokon's jar installed 16:19Z, so the next /cutrelease has it. 3 pending release notes. Queued from the notes: the restart race (a stopped copy's `finishGame` reaching the restarted seat, seen once at restore.jvm:1087 in int-1), the AI's own payment leading with a {5} mana ability, `GameSnapshot.java:180` still restoring life through `setLife`, the stale `canAfford` comments (SeatGui.java:307, SeatGuiFrames.java:138), MyRandom on a live game thread (unmeasured). Full run on the new pin: 48362600321 |
| **12-09: the post-w182 run** | the full run after w182 | tracker | Post-w182 full run 48325147659 on c2f5c7ac2 (the old pin): **all 19 jobs green, 0 failed and 0 flaky in all 11 e2e shards**. | tracker |
| **12-09: the post-w183 run** | the full run after w183 (the new pin 524828d56) | tracker | Post-w183 full run 48362600321 on 3834820c6: **success, 0 failed and 0 flaky in every e2e shard**; `restore.jvm` green (int-1's restart race did not recur). | tracker |
| **w184** | no jar, three lanes: A a stopped Forge copy is quiet (the restart race: a match's lines end at its `stopped`, every line through `MatchContext`, a guard; RED by a `late-finish` fault) (long pole) · B a reload is shown only the selection its wire carried, and finding 5 measured (a scenario start's ETB replacement across seats; a red goes to the jar queue) · C the forge-bundle JDK case fails instead of skipping (75 unit jobs on every claw, 0 skips), the stale `canAfford` comments, the MyRandom fact. Jar queue kept: the AI's {5} ability, Auto declining AI-declined sources, `GameSnapshot` life, `affordableX` on the AI payer, Food Chain's Auto | w183 closing; `docs/planning/wave184-2026-12-09.md` | **closed and verified 12-09** (notes 6a11f8412; 2 h 01): C 991d81f95 24a2dcb2b, B 4d9544bb3 855bc76df, A ec7a274ff f6374c9e1 b7076407d, every lane commit inside its own list, no trailers, `forge` untouched; PPE /health ok on b7076407d, main CI and Forge green on it; mutations A 3/3 (+ a fault-off control green), B 2/2, C 1/1. A's fault moved into `startHosted`'s finally (Forge skipped the delayed `finishGame` 2 of 2); the late lines include the old copy's gameover. Jar queue +2: finding 5 REDs in real Forge (seat 0's Containment Priest exiles seat 1's Bears at scenario start; RED kept on `verify/w184-b-start`, `GameState.java:1431`), `affordableX` on the AI payer. Full run 48392766189 | tracker |

> **2026-11-30 21:30Z, operator:** one wave at a time from here, and nothing heavy on hokon (proofs on the claws; cardtable excluded from hokon in the fleet manifest, hadoku_site a4b501fa7). w134 and w136 finish side by side; w135 starts after both.
| — | PL-39: the claw agent's run dir from one game-server function, as a two-step with a fleet-manager agent rollout (add `runtime.files`, confirm every claw reads it, drop `forgePreferences`) | | queued (from w138's draft) |
| — | PL-4's rest: game-server's stream gate and `CONFIG` out of the platform (w140 takes the five bindings only) | | queued (from w140's draft) |
| — | w140 leftovers: stale comments naming the old announce wiring (magic config.ts:14-21, plugins/state.ts:51-55, game-server config.ts:25, http/discord.ts:7); agent.test.ts:4 names `local-e2e.mjs` (it is .ts); knip's unused exported types (47); scripts/agent never executed after its type fixes (claw-acceptance under a drain); streamed-live e2e self-skips on the claws (no docker); PPE's release announce tries and fails (`fetch failed` ×64 each boot) where the brief said it skips; PL-13's other 4 lobby interfaces (B's note has why) | | queued (w142/w145 drafter folds them) |
| — | full run 46768587288 on 431822233: `rebuild.jvm.test.ts` nightly red (live board digested before the stop's concede, plus a held seat reported on its post-concede board) | | **fixed** 3baa796ce (forge 46791315694 19/19 with NIGHTLY, red-on-old 46791319532 1/19 on the one-seat stub); its other reds claw-8 (shutdown, 3880 s timeout) |
| — | watch: claw-9 memory pressure under three concurrent forge-e2e jobs (21:51–22:20Z 12-01: JVM SIGKILL, every play server 'never became healthy'; full run 46748903935's three claw-9 shards) · jit-claw-8 hangs ci unit 2/2 and forge-e2e shards to their timeout (w140 ×3, 46748903935 ×2) | | watch (fleet's) |
| — | a prompt tile's copy mark has `data-tip` but no hover tooltip: `tip/index.ts` only finds marks inside `.board-card` | | landed b2a211a38 (w142 D) |
| — | recording: concedes always logged, a stopped game with an open ask rebuilds, player names normalised in board text (the real-game refusal was Duress's stack text) | | landed de795807b (spec 41d977477), on PPE; main's full-selection Forge run 46686574233 green. Watch: a display name that is a card-text word gets a false refusal |
| — | MP-10 follow-up (frame validation on the live path): re-cut the sampler to every 16th state frame, not each seat's first (3.3 % of full parse, w142 C's policy run 46800671377), then the forge `only=both` proof on `verify/w142-c`'s rebased head · MP-5's RSS | | **landed** 18646c017 (w152 B: a live state frame is parsed whole on a seat's 16th, 32nd, … of each method); MP-5's RSS stays queued → the tracker |
| — | watch: match.test.ts 'never hands a frame for one seat to the other' saw 22 emits vs 20 once (w138 B's mutation run 46624734320), unattributed | | watch |
| — | w142 leftovers: a leaf `packages/shared/src/era.ts` so `e2e/play/pool.ts` drops its own era regex without widening the Forge selector (importing room-modes.ts selected 380 of 381 specs) · `rooms.testing.ts:42`'s bare `'constructed-1v1'` · a two-styles case in `DraftLobby.test.ts` (the sameSource mutation passed it) · `RadioCards.css:4`'s stale `.rooms__create` comment · `shownTip` copied twice (w136b, w137a) → `e2e/play/board.ts` · bomberman's create dialog after the game-ui publish (RoomFrontProps lost three props) · the 31 bare `'draft'` comparisons | | queued |
| — | `scripts/ci/select-forge-tests.test.ts` historical replays have a 60 s per-test timeout and take 72 s on a loaded claw (refused w142 B's first land and first ci on jit-claw-2, and hit w141 A): a margin in the test, not claw noise | | gone: 312852d28, feb9094ae, 447320fb3 fixed the cause; the file takes 9.8–15.7 s in the three newest main runs (w150 drafter, 12-02) |
| — | w143 leftovers: the rest of PS-3 (a `Channel` interface with `SeatState extends Channel`, one `post`/`snapshotOf`, a `learnShown` loop) with its socket half and PS-8 · a rebuild.jvm case on a deck that reveals (Goblin Guide) · comments naming the deleted `openNewMatch` (`GameResultScreen.tsx:15,18,441,554,788`, `TableSideboard.tsx:113`) · a browser check of full control through a parked resume (pk-park-resume presses nothing) · parked-resume knowledge, PC-3 (from the wave file) | | queued |
| — | product gap: in a plain room a leader's reset leaves both players on a table page with no door; they go back to the Lobby and Ready again (w143 C) | | queued (needs a ruling on what a reset should show) |
| — | full run 46807174126 on c6d631372 (w142): green on attempt 2; attempt 1's two reds were claw-8 runners losing contact at 05:39Z (fleet-manager#191, 4th sighting). w141's 46792679466: both reds claw-8 slowdowns (13 min and 38.7 min tests, run timeouts), covered by the newer green run. Watch: `chips-clickable.spec.ts:146` flaky once on claw-8 | | done / watch |
| — | full run 46830255704 on b8232a97e (w143): `rebuild.jvm` nightly red was a rebuild bug (a stopped match's watchers are told nothing after the stop, but the rebuild sent its trailing log lines and named a winner) | | **fixed** fd6ca12a1 + 8f8fc7b57 (RED 46854713842, nightly ×3 green 46855292136); its forge-e2e (4) red was claw-8 (room-hub 21.3 min, cancelled): the four specs green on main 46853880770 (jit-claw-9) |
| — | w144 leftovers: Reveal's `--reveal-ms` (paint.test.ts refuses a var its component writes inline) · a `data-shimmer` clear-vs-`getAnimations()` claw spec · D's split ×3 on a quiet claw · stale comments `prompts.css:930`, `gestures/hand.css:9-10` · MO-3, MO-5–MO-8, MO-10, `match-clock-grace` ≡ `podium-glow` | | queued |
| — | operator look call: End Turn's swell keeps a style pass on its `transform`; the compositor `::after` glow (69338662d, −28 % main-thread, same look) is ready if wanted (perf catalogue P32) | | operator |
| — | w145 leftovers: C's re-land after naming what walks a drafter into game 2 alone after a mid-round restart · `pod/PodSeats.css:8` names `PlayerRow` · `rooms/external-games.tsx:8-9` says Magic's types register from magic-room-ui.tsx (false since BC-28) · DraftScreen's empty-pack note says 'Reconnecting — seat held.' while updating | | C in flight (tracker); rest queued |
| — | CI: select-forge-tests replays re-derived each file's facts per spec (108 s CPU over 22 cases) | | **fixed** 312852d28 + feb9094ae + 447320fb3: the file 18–20 s on loaded claws (was 51–171 s), selections byte-identical |
| — | CI: socket.test Q6 (avatar mid-match) waited on a seats count a grace-delayed roster tell could satisfy | | **fixed** f8507bfe7 |
| — | CI: forge-e2e shards split by file count ran 26–64 min against a ~64 min cap (shard 8 51–64 every run); 46859686540 shard 4 cut off (claw-9 under load) | | in flight (tracker): shards packed by measured seconds (`scripts/ci/shards.ts`, `e2e-seconds.json`), 10 shards of ~37 claw-4 min; proof full run 46891229232 |
| — | watch: `af68-unpayable-offer.spec.ts:32` flaky once (a card cast with no red mana: 'card 102 was cast') in 46859686540 | | watch |
| — | w145 C re-landed 22300ff2d..7489a7034 (draft says 'updating' through a deploy). The hold's premise was wrong: `pre-pod-state`'s round-flow red is on main too (1 of 36 cells; C's head 0 of the last 27). Named so far: a player's own `game-result-enter` handler fires without the driver pressing it (103 ms after another seat's press; once twice for one press); not whether the click is trusted | | queued: an `isTrusted`/raw-mouse probe on main until a stray press shows (real click → harness/Playwright; synthetic → our code) |
| — | w146 leftovers: `py/catalog_check.py`'s regexes for the `powerSummer(` form · `http/README.md:139` shows `attachTables` without `rooms` · `match.test.ts:3674` names the deleted `TURN_OWNER` · `PlayBridge.java` comment names the deleted `scripts/spike/tierc/src` | | queued |
| — | CI: forge-e2e shards by measured seconds | | **landed** aef432c11 (+ devkit run lookup 2b35021e6): proof run 46891229232's ten shards 27–43 min (was 26–65) |
| — | PPE stuck one deploy behind 16:30–17:05Z: GitHub delivered `workflow_run` and our repository_dispatch late or not at all (CI 7489a7034 green 16:55, no redeploy run by 17:03; the 16:42 dispatch made no hadoku_site run) | | tracker dispatched redeploy.yml by hand 17:03Z (46931159628) |
| — | w145-b 1f29c1c2f drew a draft room's lobby before the player's join was sent (lobby +1518 ms, join +1648 ms): ~10 draft/pod specs red 'not found among the room's own members' since b88149c5d | | landed 3d7ee4453 (#133, fleet CI-autofix session; proof 46953793239 green); shipped in v0.90.0 |
| — | GitHub Actions major outage 16:26–19:13Z 12-02: run listings lagged, workflow_run/repository_dispatch late or lost; PPE stuck on 0d83fa4f5 until a hand redeploy at 19:13Z | | done (PPE eff3ab2cb 19:16Z, 9a4bbf57b 19:57Z) |
| — | v0.90.0 released 2026-12-02 22:19Z at 4e5fc272f (notes 3a64440b2; release.yml 46983430924; credits replaced 22:19:40Z) | | done |
| — | player report (@rhomancer, 12-03 00:0xZ on v0.90.0): no AI opponent in a constructed single-match Classic or Gauntlet room | | not a bug: Classic's AI waits for a legal deck (same gate since v0.88; claw run 47008045934 reproduces the player's clicks; the player chose no deck; no Gauntlet room in any log). Gap queued: no UI e2e presses Gauntlet's AI. Open for the operator: make Classic's AI live before a deck (pulse the deck picker) or leave it |
| — | token art picks (PR #129 taken over; #129 and #60 closed with comments) | | landed 4ee9a6227, de3d8a268, f3b19c16f; on PPE f3b19c16f; release note credits the contributor. Left: picked tokens unlisted with an empty search; printing-strip layout fixes from the PR (rows collapsing with hundreds of printings) queued |
| — | #122 reopened by the fleet coordinator: closes after the 12-03/04/05 nightlies have no shard ≥ 60 min and no deadline cancel; any ≥ 60 min adds a packing margin | | watching (hadoku_site follow-ups, due 12-05) |
| — | w148 full run 47005816366 red: e2e 6 + jvm 2 (claw-9), jvm 3 (claw-8), e2e 10 w81-replay:296 (claw-4) | | named: e2e 6 + jvm 2 claw-9 starvation 01:19–01:54Z (proofs 47027262601, 47027265905 green; fleet-manager#129); e2e 10 the w81 watcher read the whole page and matched 'Connecting' in v0.90.0's patch notes, **fixed** f1909f281 (watches the featured slot; proof 47029961046, mutant 47030009615 red on a real Connecting); jvm 3 the bridge `freePort()` bind race (BindException), fixer landing (RED 47030682853, green 47030686402) |
| — | w149 full run 47029633166 on c2d70e14c red: jvm 2, e2e 8, e2e 10; flaky e2e 2 | | named: jvm 2 liveness.jvm:123,145 expected `/PlayBridge/` as the throw-site frame, but w149-a moved BridgeGui/SeatController into their own files, **fixed** in w150-a 70c78b327 (matches any bridge class, read from the directory); e2e 10 the same w81 watcher (fixed f1909f281); e2e 8 `w83d-tournament-break:78` one seat entered game 2 with no press (server log: its of-match request 0.5 s after the match was made, before either click) — not reproduced in 16 instrumented claw runs (47045549778 ×2, 47052588518 ×10), no code path found, history clean since 11-17: **unexplained, watch** (re-run with a click/of-match recorder if it reds again); 12-03: the same self-entry as room-hub:63 in 47056595153, fixer fix-hub on both; flaky e2e 2 `two-arrows:13` a drag-cast of Inquisition of Kozilek drew 2 arrows at the player in one frame on attempt 1, a real race: fixer in flight. Shards all < 60 min (e2e max 56, jvm max 50) |
| — | CI: `games/magic/ui/src/screens/constructed.test.ts` times out under claw load (cases ~100 ms → 30 s, file 237–773 s vs 43–56 s): reddened main's ci 47044055964 on f1909f281, land check 47042508119, 47032252393 and 8+ w150 runs; same ci a server match.test 'per-recipient emission' length 29 vs 27 | | **fixed**: constructed.test 05908f197 (a real 10 ms interval starved an awaited act(); the feed pings only while the test waits); match.test f11dcb552 (the per-recipient case built its match on the real clock, so the withheld pair's STUCK_WINDOW_MS timer re-sent it to seat 1; built on a fake clock) |
| — | player report (@thyeggman, 12-03 05:27Z on v0.90.0): (1) a Phyrexian-mana creature can't be cast without the mana to pay the whole cost; (2) Food Chain-style exilers shouldn't wear the exiled-by overlay; (3) a pile split's screen seemed to predict the bot's pick | | (1) **landed** 1dc187cf8 spec + ed7106c8a fix (AF743: the unpayable check ignored mana already floating; RED 47051206767 2/2, GREEN 47051221870, land check 47092667627); (2) AF744 **landed** 5bc67e4b9 (`BoardFacts.java` sends no keeper for a card its exiler never reads; see w154), awaiting operator ✅; (3) AF745 open, wording: name the zones Pile 1/Pile 2 |
| — | full run 47056595153 on f754c1d48 (w150) red: e2e 7 room-hub.spec.ts:63 at :179 (claw-9): alice's `game-result-enter` detached mid-click and her page was already on game 2's board | | fixer fix-hub: a seat walked into game 2 with no press, the same shape as w83d:78 (47029633166); both w83d seats entered 4 ms apart in a green run, so it is common and usually masked; about 60 instrumented claw runs (47090346292, 47096437920: 79 offered entries, every one a real click) never reproduced it, no code path found: **unexplained, watch**; the `enterMatch` caller recorder **landed** 339428312 + e33eca87b (RED 47142570469, GREEN 47142811560, room-hub 47142817927): each match's first entry logs `entry` (caller), `entryEvent`, `entryTrusted`, `entryTarget`, `entryRoute` on its `why:"start"` client line; a real press is `door-*` + `click` + trusted. After a red: `grep -h '"evt":"client"' play-server-*.jsonl | grep -E '"why":"start"|"what":"entry"'`. Shards < 60 min (e2e max 50, jvm max 35) |
| — | w150 queue (D, A, B): refresh `unit-seconds.json` after 3 main ci runs on a post-70c78b327 tree; the unit-CI jar-suite exclusion (~11 s/shard); ci.yml's stale "split by file" comment above `unit`; `scripts/ci/*.test.ts` apparently not typechecked; tests III (BT-9, 11–14), TE-4; after TE-1: the sheets lane CS-2/3/5 + BC-6 phase 2 | | queued |
| — | freePort regression test (PlayBridge `holdPort()` f754c1d48 has no test that a second pick cannot take a held port); `draftbot.ts:274` pick-then-bind; two-arrows snap mystery (a chosen target stops reading as offered under the pointer: stale `hover.node`, `seat.tsx:105–116`) | | queued |
| — | waves drafted and queued: sweep II (`docs/planning/refactor-2026-12-01/README.md`) through w150 landed; **TE-1 landed** 12-03 11:03Z as one session (cce609de3 forgeTest fixture + selector + 6 specs, f806ba118 codemod: `test.skip(!forge.ok` 605→15, `forgeTest(` 0→604 in 382 files, test net −4215, non-test +2 comments; passed-title diff vs 47056595153 0 unexplained over 8 of 10 e2e shards of 47063219022, its own tourney-blb red fixed before land; post-land full run 47092301992 on f806ba118 is the tracker's); **w151** UI and site leftovers (A view model BC-5 + BL-2, B site kit BR-28 + GS-2 + GS-1 rest, C draft screen BC-10/20/21) and **w152** engine phase B, drafts confirmed 12-03 (`~/.cache/cardtable-manager/wave15{1,2}-draft.md`, all calls taken); w151, w152 and w153 landed 12-03; **w154 dispatched**; next: BC-6 phase 2 leads a UI wave, tests III (BT-9/12/14), BE-14 a jar wave | | queued |
| — | w152 queue: phase B (SeatGui's chain split, the PromptFacts hoist; A2's statics map `~/.cache/lane-w152-a/mover.py --statics` and the javap suite are re-runnable); BE-11 (forge-session split, unblocked); the other name readers onto `cardName` (`adapter.ts` `strOf(…'Name')`, `prompts/lookup.ts`, `scenario.ts`, `e2e/play/isolation.ts`, 3 jvm-suite `nameOf`s); ≈ 250 'PlayBridge.java's x' cites; C-1 on C's final head; t0 `listeners` during a hosted match; BE-14 (jar wave); AF744 now lands in SeatGui/BoardFacts | | queued |
| — | full run 47092301992 on f806ba118 (TE-1's landed head): green, every shard < 60 min; one flaky `w89h-finger-drags.phone:118` (the second tap 'never reached Forge') | | **fixed** f255f5c06: spec timing; the board draws a block 6–24 ms before Forge re-offers the blocker (measured in 24 of 24 timelines, 47126983377), and `undoBlock`'s press found nothing offered and sent nothing silently; it now waits for the offer and fails when nothing was pressed (35/35 47130331861). Also a looks question: on the phone layout the focus scrim dims even offered and attacking cards (`.board[data-focus]::after`) |
| — | claw capacity 12-03 14:15Z: forge-capable claws down to claw-4 (claw-8 and claw-9 drained for `fleet bootcamp --prove`); w152's manager cancelled scheduled full run 47103058467 and superseded 47094587198 (both covered by 47136824110) | | noted; fleet-manager's |
| — | CI: `games/magic/ui/src/screens/constructed.test.ts` 'a Gauntlet against the AI draws the AI in its seat between games…' red `expected false to be true` on claw-10 twice in a day: w153's closing-notes land 47183945014 and fix-tokart's land check 47181673248; neither touched the file; 05908f197 was the last fix of its feed timing | | open, unowned: read both runs' logs, then a fixer |
| — | testing rooms (operator 12-03, AF746): close the 12 unused 11-01 rooms (7 board rooms, Constructed 1v1, Constructed tournament per-round, Gauntlet tournament + round 2, Constructed tournament round 2; none used by a person since 11-09 per prod's log) and add `Testing: Board — Nonbasic lands` (Tundra; Sunbaked Canyon; Glacial Fortress; Castle Locthwain; Mishra's Factory; Hallowed Fountain + a second Castle in hand) | | **landed** 36a06f60e (seed + `tr-lands`, jar 47216618487 9/9 green, e2e 47196732070 green) and 3c7833acf (the seed retires any testing room it no longer names, stopping its matches; dry run on prod's store: exactly these 12, 9 kept, the ordinary room untouched); PPE seeded the lands room 23:01Z and retired exactly the 12 at 00:03Z; prod at the next release, on its first boot |
| — | player report (@rhomancer, 12-03 on v0.91.0): the Library's printing tiles for a token with many printings (Zombie, 66) collapse to their name bar; "re-analyze my PR to see what was missed" | | **landed**: 2a7e71e7d `grid-auto-rows: max-content` (the line PR #129 had and the rebuild missed) and, on the operator's ask, a2cc9c098 the rest of #129's strip (fixed 140 px tracks, `calc(100dvh - 220px)`, `scrollbar-gutter: stable`, `object-fit: contain`), e2e 47206760671: 66 and 13 tiles all 192×138 art; on PPE; release note pending; prod at the next release |
| — | CI: `games/magic/server/src/http/tables.test.ts` 'checkSeat answers the era filter for every deck and every era' takes 14–20 s on main and 139 s under claw-2 load (timeout 120 s): refused fix-retire's first land 47223845927 | | open: the case is heavy by itself; cut its work or split it, don't raise the timeout |
| — | `scenario.ts` has no public player accessor for an AI seat (it is never told its id): `blb-cards.jvm.test.ts` and `scenario-tr-board-states.jvm.test.ts` each keep a `life()` that finds it as 'the one player that is not the viewer', as `scenario.ts`'s private `playerIdOf` does | | queued after w154 (scenario.ts is w154 D's) |
| — | Food Chain can't pay for a creature spell at priority: with Food Chain the only mana, a click on a creature in hand is refused (`flashIncorrectAction`, AF744 fixer's run 47226186595, highlight offered only Food Chain); the fork's `InputPassPriority.onCardSelected` filters through `AvailableActions.offered`, which prices the spell with the AI's mana payer | | **unverified** (mechanism read from one run's highlight and refusal; the payer path not traced); a player must activate it first and float the mana. Measure first: a jar case that clicks the creature with Food Chain the only source |
| — | full Forge run 47235446599 on 550c4286e (post-w154, measures TE-4) | | **judged** 12-04: one red, `pre-pod-state.spec.ts:241` (eight drafters, claw-9, run once, isolation spec): a test-helper race, not the product and not claw load. `enterFromTablePage` (`e2e/play/board.ts:1332`) races an uncancelled `enter.click` against `waitForURL`; alice was carried into round 1 and the leftover click pressed game 2's `game-result-enter` ≈0.3 s after it appeared (server log `entry: door-enter`, `entryTarget: game-result-enter`), so `pressIntoGame2` never saw the gate (30 s timeout). Same race on claw-4 in 46571975776. Product path clean (handover re-adopted 3 matches, game 2 started, door offered). **Fixed** 8288b4c10 (page-only `e2e/enter-from-table-page.spec.ts`, red first) + 35e16c4b0 (`pressUntilCarried`: each press bounded to 1 s and awaited, for `enterFromTablePage` and the same race in `admin-tools.spec.ts:79` and `w83c-leader-tools.spec.ts:89`): RED 47263065610 (fresh link pressed once; byte-identical spec, so it is the mutation too), new spec ×3 47263176559 green, forge.yml selection 47263184849 28 files / 48 tests green incl. the eight-drafter cell, land 47267193445, main ci 47268164292. Left: `intoReplacedGame` (`board.ts:1359`) awaits an `enter.click()` the carry can overtake: it cannot press after its step, but it would hang it; queued. TE-4: 171 jar suites booted 154 JVMs (128 one, 39 none; restore-snapshot 17, Karn 4, seat settings 3, scenario start 2); forge-jvm shards 24–31 min, all green |
| — | w156 queue: the Gauntlet room's `ready-toggle` is enabled while its own read is pending (`canReady` defaults the phase to `'options'`), the class C fixed for the seat; `jvm-seconds.json` lacks `exile-keepers.jvm` and `scenario-harness`'s new AI case (≈ +4 s), `jvm-shards.ts`'s header date; the ≈ 250 `PlayBridge.java`'s cites; BE-14; moved SeatGui blocks keep old cites | | queued |
| — | w155 queue: A mut3 unpinned (no `LiveBoard.test.ts` case pointerdowns the log toggle with the log open); B mut3 leaves `tempo.test.ts` green (its `stubLayout` is inert: drop it or read a position); CS-9's rest (`portrait.css`, `Board.tsx`, `LiveBoard.tsx` outside A's blocks, `match.ts`, the unowned sheets); CS-11 (unblocked: `styled()` in the kit), CS-12, CS-7; BT-13's last sites (`constructed.test.ts`, `css-truths.test.ts` adopt the kit); BC-18's last rows, BC-7/9/24's `magic-room-ui.tsx` half, BC-15, BC-25, BC-27's Board/adapter/DraftScreen half | | queued for the next UI wave |
| — | w154 queue: A's chain split (gate missed; the lane's scan: 8 members up a link, ≈ 20 privates widen, two `super.` calls); five `id * 16` reads (`hand-smoothing.jvm:98`, `rooms.jvm:47,50`, `token-art.jvm:74`, `token-copy.jvm:73`); `match/registry.ts:74`'s `(w120 §K)` cite; `jvm-seconds.json` from the post-w154 full run; the other `scripts/**` dirs' typecheck; `adapter.ts`'s `holdCards` doc once AF744 lands; ≈ 250 "`PlayBridge.java`'s `x`" cites; BT-9/12/14 (tests III), BT-13; BE-14 (jar wave); `library.test.ts` Black Lotus case times out at 30 s on claw-2, `stats/played.test.ts` waitFor on claw-9 | | queued |
| — | w151 queue: `GameResultScreen.tsx`'s `openNewMatch` comments (:12,15,483,596,836); comments naming moved symbols as adapter.ts's (`LiveBoard.tsx:472`, `phase-segments.ts:15`, `CardTile.css:243`/`.tsx:145`, `forge-session.ts:3550`, `match-wire.ts:463`, `e2e/w54-blockers.spec.ts:11`, `e2e/w60-relations.spec.ts:8`); `numbers.ts:1116` `sourceOnBoard`; CLAUDE.md and `discord-events.ts:25` say PPE has no ArchiveBot secret, but PPE's log shows `release-credits … fetch failed` (re-measure); the next `publish-kernel` moves `room/lobby` names to `room/room-type`; PackSkeleton/DraftSkeleton out of DraftScreen wait on css-ownership; the sheets lane (CS-2/3/5) + BC-6 phase 2, BC-18/19/22/23, `manaCostTokens` → forge-wire; the enterMatch recorder | | queued |
| — | placement alerts: a fenced claw's and hokon's losses posted once then held silent (BR-2) | | landed 28319eceb, on PPE; RED 46711650505, mutation 46719313126 |
| — | a server restart forgot what reveals showed (PS-4) | | single session in flight (tracker) |
| — | LiveBoard.test.ts mounts after the fixture replay (BT-1a): the file is ~29% faster on one claw | | landed ea18e64ec; the gate's shard time not yet shown to move |
| — | watch: two unit shard 2/2 hangs at the 25-min timeout on jit-claw-8 (~18:2xZ 12-01) | | watch; file on fleet-manager if it repeats |
| — | watch: claw-2 filled its 3.9 GB tmpfs `/tmp` during main ci 46735055970 (ENOSPC on a play recording) and the replay-seek CPU test read 28.6 ms against 0–4 ms on every other claw; transient, /tmp back to 1% | | watch; a test writing recordings under /tmp is the suspect |
| — | operator: relicense five own-authored, Forge-free pieces GPL→MIT for other games (BL-16, GS-8, CS-1, PS-9, BT-7); the leader add/remove-table routes, keep or delete (BR-6) | | operator |
| — | measure: one drafter's connection churn (#51) | | unplaced |
| — | operator: account merges (#45–#47), guest fragility before events (#48); watches: RSS growth (#49), the 11-29 daily-run failure and 12:05Z 502 burst (#50); no-money line in chat (#52) | | operator / watch |

Asks after the event (2026-11-30): #53 stats rows name the room and the format; #54 stats link every kept replay and
show your past games; #55 older replays rebuilt on their own jar; #56/#57 custom rulesets (operator: *"editable when the
cube is imported and then when its selected the rules are changable in a room as well"*). Replay retention went from
7 days to a year (action logs 90 days → two years) on 2026-11-30, ahead of w132 (was w134), so no more replays expire meanwhile.
One player's stats row (3–13), asked about by the operator, was checked and is right: it counts games, R2 was an award with no games played.

Refactor sweep (2026-11-30, operator-requested): seven read-only agents, 216 findings with file:line evidence,
one claim per report re-checked by the tracker. `docs/planning/refactor-sweep-2026-11-30.md` maps every finding to a
wave. The seven decisions it raised were settled at the tracker's recommendations (operator, 2026-11-30: *"continue,
dont wait for my approval"*): keep MS-1 and PL-2; delete MS-2, MU-21, PL-11, PL-16; leave PL-52 to a look wave.

Consolidated 2026-11-30 (operator: *"do we really have 11 waves lined up? … any way to consolidate a few of these?"*):
twelve planned waves became six by merging waves that own the same files (bugs with the deletions in those files;
board with spectators; rooms with stats; draft screen with Rulesets I; the three consolidation/test waves). Each merged
wave is past the 8-item guideline; most of its rows are small, and the 4-lane, 4-hour limits still hold.

Operator rulings from the event (settled): leader is permanent; auto-yield never passes declare blockers;
deck edits between matches are a room setting, on by default; auto-pay quietly keeps hand cards castable;
cube drafts show the cube's chosen printing; fan mode shows the neighbouring cards' edges; one sort/filter
for draft and deckbuilding; double-click to confirm a pick. Fix order: restart race → Downdraft → deck
edits → auto-pay → the rest.

## History programme: self-hosted game stats and room history (approved 2026-11-23)

The operator: history leaves D1 for dataplatform's managed Postgres; bomberman moves too; prefs and settings stay in prefs-api.

| item | owner | state | evidence |
| --- | --- | --- | --- |
| Managed Postgres as a tenant resource | hadoku-dataplatform-81 | **done** ad26587+9e11ee2, `dataplatform-pg` online :5432 (tracker checked); live cross-tenant isolation passed both ways; backup restored 0 mismatches. OPEN (operator): fstab line, monitoring/watchdog entry | request + reply `docs/requests/DATAPLATFORM_MANAGED_POSTGRES*.md` |
| services/game-stats (same `_games` contract, mount /game-stats) + `prefs-client/rooms` | hadoku-site-75 | game-stats tenant onboarded 05:32Z 2026-11-24 (operator approved), 7 tables migrated, hadoku_site 6320dfb68; next: wire dark, D1 copy + count check. Earlier: step 2 done 933517dd0; D1 rehearsal into scratch PG17 379 matches/1005 seats/45 ratings, 237 counts equal; 42 reads x 3 viewers identical; prefs-client 1.2.0 `./rooms` publishing. Next: deploy dark once dataplatform L2+L5 land | reply cb086ded7; design hadoku_site 7c6c4471d; D1 2026-11-23: cardtable 292 matches/584 seats, bomberman 87/421, 45 ratings |
| cardtable: declare `game-stats-report` in `.access-lists.json` | tracker | waits on site step 5 (dark deploy) | — |
| cardtable: wire `recordRoomEvents` (open/join/role/leave/close) | next cardtable session | waits on site step 3 (rooms client published) | — |
| cardtable: prefs-client bump at cutover | tracker | waits on site step 7 | — |
| Retire D1 game tables | operator | after the count check is shown | — |
| cardtable w127: draft record (stateDir JSONL, becomes a room-history event later), match attrs `source`/`cube`/`set`/`draftId`/`event`, cube+set usage and favourites, the sort/filter bar | tracker | **A, B, C landed (prod v0.78.0); D landed `3984f50e1` 2026-11-25, PPE ✓, prod ✓ v0.79.0 (`b5ff0aae0`). CLOSED.** D's proof shard 42/42 (run 45512096107); its e2e-nightly red was pod-fit page.goto timeouts at load ~170, reproduced on main in an interleaved A/B (main 3 timeouts, D 0 in rounds 3–4). Prod backfill WRITTEN 2026-11-25 on the operator's go: 22 records in `~/srv-data/cardtable/history/drafts.jsonl` (all `backfilled`), prod restarted via mgmt-api, the store counts 22 (BLB 4, MTGO Vintage 3, Hypercube 2, Powered Vintage 2, …). Open: a swept room is not recorded as abandoned (lobby.sweep has no close hook) | `docs/planning/wave127-2026-11-23.md`; measured 2026-11-23: no draft record exists (`room/socket.ts:391`), match `pool` names no cube (`http/routes.ts:2521`), 22 complete drafts on prod to backfill |

## Wave 91 (platform phase 1) — scaffolded 2026-11-06

`docs/planning/wave91-2026-11-06.md`, branch `w91`, worktree `.claude/worktrees/w91-manager`. It has three lanes,
and none of them changes anything a player sees:
- **A** — the layer map (`scripts/layers/layers.json`), a boundary ratchet in `check`, and D26: MIT by default,
  GPL only where Forge requires it.
- **B** — delete the CheerpJ socket `play/browser/` and room-store's unused halves, then relicense room-store MIT.
- **C** — one handshake gate in place of four copies.

The operator's rulings it rests on (2026-11-06):
- the next game's client could be anything, so there is no card kit;
- the licence is "whatever is least restrictive";
- Magic gets its own clean layer;
- the streamed desktop stays as a platform runtime;
- bomberman is the second game, playable in cardtable rooms (a later phase).

| lane | state | evidence |
| --- | --- | --- |
| A | scaffolded | — |
| B | scaffolded | — |
| C | scaffolded | — |

## Waves 84, 85, 87, 88 and Z — eleven single sessions dispatched overnight (2026-10-31)

`docs/planning/waves84-88-2026-10-31.md`. Operator: brackets are one field-wide Swiss, ≤3 rounds, no cut, tiebreakers decide; events per their 10-30 answers; trailer cut 2 feedback (promo handoff). Trailer cut 3 (H) after 87+88 reach PPE.

| session | worktree / branch | status | evidence |
| --- | --- | --- | --- |
| 84a pairing (field Swiss, ≤3 rounds, total tiebreak order) | removed | **landed + verified** `dfc749cdb` (AF461) + export `7c6cd84a8`; PPE ✓ | claw 41171674025 ✓, CI 41177485851 ✓; 6 mutation families red; unverified: a live 9+-human tournament to round 3 |
| 84b multi-pod rooms (one list, Split & randomize, locked seats, Start draft, row reveal) | removed | **landed + verified** server half `2981b8190`, look half `74c9d467f` (AF472), operator: "land it"; PPE ✓ 3cce1f92d | claw 41245371459 ✓ (11 specs), CI 41249196201 ✓ (tracker re-read); seeded split logged room-pods-split; a split drafter leaving clears the split |
| 85a front page (Calendar|Polls, calendar list, wildcard gallery, replay-card bugs) | removed | **landed + verified** `0b039256e` (AF468) after the operator's "clean, ship it."; roomCard POD_MAX_SEATS fix earlier `f3c29abba`; PPE ✓ | claw 41219493994 ✓, CI 41238275887 ✓ (tracker re-read); replay starts at the deal, frames the near hand, draws the held card face up only in replays |
| 85b events + Rally (full tournament settings, room as truth, forms) | removed | **landed + verified** `a486b8bb2` (AF462); PPE ✓, /api/events + /api/events/forms 200 live | claw ×3 41173179700, CI 41175716310 ✓; dialog stills `~/.cache/cardtable-manager/w85b-stills/`; unverified: a real event-signup@1 form end to end; follow-up: delete 'casual' (done by w85a) |
| 87a the punch (wind-up, weight, varied arcs, weakest-first strikes) | removed | **landed + verified** `16e7b25ce` (AF473), operator: "perfect, ship it"; PPE ✓ 16e7b25ce | claw 41248096534 ✓ (7/7), CI 41250311903 ✓, redeploy 41250891647 ✓ (tracker re-read); RAM_STAGGER_MS 280 is the knob if heavy attackers overlap |
| 87b stack arrows (spread, origin, bow toward target) | removed | **landed + verified** `6bc5e4e6e` (AF471), operator: "land it. go."; PPE ✓ 6bc5e4e6 | claw 41242508741 ✓ (8 specs), CI 41246196724 ✓, redeploy 41246715675 ✓ (tracker re-read); origin top-centre 25% down, bow side by head direction; w70-valakut excluded (confirm race, own ticket) |
| 87c prompt chrome (same-target, waiting bar) | removed | **landed + verified** `4a9d77405` (AF466 same-target box, AF467 waiting pop), operator: "87c - looks good."; PPE ✓ 17:19Z | proof 41220086902 ✓, CI 41223060816 ✓ (tracker re-read); the pop names no spell whose cast is still hidden |
| 88d creature sounds | removed | code **landed + verified** `669092827` (AF463), slots fall back to today's sounds; **the operator places the takes** https://claude.ai/artifact/CHJdgbQQTNeAbb6xN6QSFi (89 candidates in #/sounds) | CI 41178268237 ✓, PPE ✓ |
| 88e table card (hub mini cards) | removed | **landed + verified** `0213fa14c` (AF464), operator chose A (match strip); also fixed main's tournament-gauntlet red from the clock | proof 41176370988 19 passed, CI 41178776162 ✓, PPE ✓ |
| 88f deck grid era switch | removed | **landed + verified** `8151c8b6d` (AF469), operator: "approved, land it."; PPE ✓ (ec1cfa75) | claw 41238409084 ✓, CI 41239972307 ✓, redeploy 41240677770 ✓ (tracker re-read); boxes stay, content fades, a slow list waits under same-count outlines |
| wplace Forge host priority (claw-8 → claw-9 → hokon → claw-5) | removed | **landed + verified** `e7d00ccf6` (AF470), server 0.32.503; PPE ✓ b2afecc9 | CI 41240365368 ✓ (tracker re-read); 9/9 mutations killed; idle 3 slices = boot re-pinned the declared count; prod gets it at the next release; re-register with placement.order waits on fleet-manager's publish; agent deploy.sh fleet default moved too (`f17e0df40`) |
| wsame same-target popup flash + w70-valakut confirm race (cut 3 review) | removed | **landed + verified** `f41073fbf` (AF474); PPE ✓ a337548a | claw 41330444531 ✓ (5 specs ×3, w70 'deal' forwarded 0×), CI 41331728811 ✓ (tracker re-read); one withholding mechanism for every server-answered input; no real-browser check on PPE |
| wperf main-thread stalls in big animations (cut 3 review) | removed | **landed + verified** `f34d1db97` (AF475); PPE ✓ f34d1db9 | claw 41333105974 ✓ (25 specs), CI 41334107613 ✓ (tracker re-read); cause :hover inside :has() restyling the board per node; GPU re-film Blasphemous long frames 35→2, worst 187→65 ms, forced layout 1032→11 ms; open: snapshot shift() telemetry read still forces layout |
| wsheet answered Valakut target sheet reappearing | removed | **landed + verified** `912cbc21` (AF476); PPE ✓ | claw 41336892934 ✓ (15/15, drawn again 0), CI ✓ (tracker re-read); clearSelectables drops the answered prompt's state |
| wavatar seat avatar after a deploy (R12 regression, w32 red) | removed | **landed + verified** `f22c5f5b5` / `4be6d065` (AF477); PPE ✓ | claw 41340176034 ✓ (w32/embed/draft/w72-pod ×3, 63 passed), CI 41342999846 ✓ (tracker re-read); feed `heard` re-asserts the avatar, feed watch renames from X-User-Name, nothing persisted; no real two-browser deploy check |
| wripple big-hit look: no crack on player hits, avatar recoil (cut 3/4 review) | removed | **landed + verified** `88aa09269` (AF478), operator: "looks good, we can ship it"; PPE ✓ e9834802 | claw 41352873156 ✓ (13), CI 41354123694 ✓ (tracker re-read); cracks 0 per blow, recoil on the crash frame, 1.5→12 px by weight; impact rings kept (operator likes them) |
| wcut4 decision cards fit their question; trailer-rig crossfade (cut 4 review) | removed | **landed + verified** `faf3ec3df` (AF479), operator: "decision card rework looks good, ship it"; PPE ✓ 8bc82c023 | claw 41353670981 ✓ (16), CI ✓ (tracker re-read); combat card 509→204 px; the deck-hover / Gauntlet / DFC-flip fades were the promo rig's minterpolate blend (AF480, fix on branch wcut4-rig for promo-clips), no app change |
| wwatch spectator switch sides, no auto-swap, Watching pill between the avatars | removed | **landed + verified** `ad53799cf` (AF481), operator: "both look good, ship it"; PPE ✓ d09e228c | claw 41356439288 ✓ (13), CI 41359124161 ✓ (tracker re-read); front card alone follows the turn; replay screen is a spectator view |
| wresolve chains resolve one at a time (300 ms); damage visuals and P/T wait for the hit | removed | **landed + verified** `cdee933b6` (AF482, AF483), operator: "both look good, ship it"; PPE ✓ cdee933b | claw 41356551176 ✓ (25), CI 41359799863 ✓ after a re-run (index.test boot 26 s + Firefox front-scroll-perf telemetry timeout on loaded runners; neither touches the change) (tracker re-read); open: other-seat OK drains now 300 ms (600 needs a server signal); bob lags ~4 s behind big trigger placement |
| wperf2 Thopter loop slowing per loop: flyers off the compositor + endless rAF | removed | **landed + verified** `90a8be08e` (AF484); CI ✓, PPE ✓ | claw 41359417049 ✓ (45); GPU re-film: six loops 110.6 → 46 s, long frames 272 → 30, rAF skip 63.4 → 5.5 s, click gaps flat; open: per-flyer sampling while drawing (one carrier per flyer in Board.tsx) |
| wrally2 Rally pick catalogues round 2 (#24) | removed | **landed + verified** items 1+4 `ba4f2bc00`, items 2+3 `bbb0ec8e1`; operator confirmed the approval was theirs ("yes the rally approval was mine"); PPE ✓ | CI 41357778085 ✓, 41366713761 ✓; #24 comments posted |
| wbots bots wear random characters from all 23 (was Sage past the 8th) | removed | **landed + verified** `8175ad6e1` (AF487); PPE ✓ 579cb9a15 | claw 41371233039 ✓ (51), CI 41373020377 ✓, redeploy ✓ (tracker re-read); seeded per room+seat, stored in podAi, no repeat while a face is free; humans keep watchparty's order |
| wzoom front page grew as the UI scale landed late; first-visit cases; idle-preload gallery art | removed | **done, verified:** item 1 `d51bfde71`; item 2 dropped by the operator ("complicates things"); item 3 `2ca8d4ffd` (proof 41389666179, CI 41390522416 green, on PPE) | operator 2026-11-01 |
| wfan draft fan view: full width, circle/page info into the builder row, follows browser zoom | removed | **done, verified:** approved; landed `0597f9ff7` (specs `5a9ca961b`, proof 41378124008), on PPE | operator 2026-11-01 |
| wlife life changes land as whole chunks, no countdown | removed | **done, verified:** approved; AF489 `881c22ab0` (specs `ee548166e`), proof 41393444673, CI 41394467520 green, on PPE; unverified: spectator/replay live, reduced-motion fade unit-only | operator 2026-11-01 |
| wmill milling animation, library to graveyard | removed | **done, verified:** approved; AF490 `0d68c3b7f` (`adc7eb884` specs, `78e928ead`), proof 41394581219, CI 41396695756 green, on PPE | operator 2026-11-01 |
| wpt P/T change impact (comet edge glint, odometer pill); P/T pill always shown | removed | **done, verified:** 4 look cuts, operator picked the comet; AF492 `c120e9d75` (specs `d2f09a9a5`), proof 41405706135, CI 41408236399 green, on PPE | operator 2026-11-01 |
| wflash deck picker flashes dark twice on a year/format switch (promo cut 5) | removed | **done, verified:** approved (artifact 94v9pe1erWMnfde6Yqc5X4 v3); AF491 `81fc79f6b`..`520b7514b`, proof 41404763110, CI 41406551833 green, on PPE. Left: a far-year jump waits for its art (old grid held); set-symbol row width shifts the grid (unruled) | operator via promo-ed 2026-11-02 |
| wperf3 draft pod 1 s frame on open; Valakut ten-trigger burst (promo cut 5/6) | removed | **done, verified, partial:** AF496 draft opens with no frame >50 ms on hokon (`038a799c4`..`1d8881a8c`, proof 41422604594); AF497 Valakut one shared beat look (`418d49179`, proof 41426408164), long frames 9→5 on claw-8, but ~100 ms frames remain (each trigger ~55–70 ms: React re-render ⅓, beat DOM reads ⅓). Next lever is structural (coalesce messages per frame or memoise board subtrees), not started. Both on PPE | operator via promo-ed 2026-11-02 |
| wtrans Gauntlet transition from pick/ban into choosing a deck | removed | **done:** operator picked A Glide; `c04e7fc9a`, on PPE and prod | operator, trailer cut 7 review 2026-11-02 |
| Gauntlet readied over the API: a page POSTed /api/play/matches during ban/pick (409, red 'Try again') | — | **done:** `05a1ee6de` (a room asks for no match before its page has read the room record) | wtrans |
| wyear Classic: a year slider (drag, click, ‹ › nudge) replaces the format/year dropdown | removed | **done:** operator approved C; `7938ed7be`, spec clock fix `2d5885ebe`; on prod | operator, trailer cut 7 review 2026-11-02 |
| wchips ability chips keep off clickable cards, both seats' | removed | **done, verified:** AF505 `3550f4a8b` `588a905c7` `7c48e19ac` `be8ea6d6b`; proof 41538595017; relay-off probe 41531092839 red as intended; CI 41545890582 green; on PPE | operator, trailer cut 7 review |
| wdrag either player drags any stack item; both-drag pull between two hands | removed | **done:** `9333377ca` (+spec `75e670ece`); on prod | operator, trailer cut 7 review 2026-11-02 |
| wflaky test flakes from wall-clock timing | removed | **done:** AF504 `708957dfd`, AF508 `75a531f19`, AF514 boot seed after listen `34bbce6e1`, AF515 scroll-watch `7808e0873`; main green c57ac362d (41571522747), on PPE | operator 2026-11-02 |
| flake: wperf3-draft-open timed a wall-clock frame against a wall-clock CPU factor; on claw-9 they drifted apart (2 of 5 reds on 2026-11-04 were this spec; the other 3 were gallery-arrow-centre and the year slider, before their own fixes 7b38e66d3 / 2d5885ebe) | wflake3 | **done, verified:** AF549 `24d065545`, asserts the longest main-thread task's CPU time against a CPU-clock workload; claw 41954658840 ×10 340 passed; main CI 41957110919 green. **Residual risk:** DraftScreen's mount is 164–179 ms of CPU on claw-9 (margin 1.3–1.5×); if it reddens, the product fix is SeatBar useMeasures' sync re-render (~25%), look-gated | wflake3-closing.md |
| flake: embed.test.ts 'binds the watchparty room…' times out at 1 s locally on the lazily loaded table screen's cold import since the lazy-screens split (f8f1afe50); CI's 5 s passes | — | open, unowned (found by wperf4) | wperf4 |
| proof selection gap: forge.yml's path-selected proof for 9c306ac0b (park and resume, changed play/match.ts) did not run match-slots.jvm.test.ts, so a stale spec read reached main and reddened every full run; the jvm path map should pick suites by the files they import | — | open (hadoku-cardtable-f5's finding) | f5 |
| claw-1 excluded from cardtable jobs (spinning laptop HDD, 40 ms fsync) — hadoku_site 9f68796c0; lift when it gets an SSD | — | done 2026-11-03 | fleet-manager |
| wlobbyfit lobby-fit red since c81f70b42 | removed? | **done:** AF503 `7fdeea9d9` (spec `92c1765f8`); bisect 81fc79f6b green / ae94f5e82 red (wflash crossfade mounts a tile under a resting pointer → peek; contain:layout made .shell--fit the fixed containing block); class fix OverPage portal; proof 41530518587; CI pending 41539363464 | w90-manager report |
| wtourney tournament rooms: Swiss bracket from the 10-23 canvas, podium, plain standings (tie-breakers behind a button), watchers off the hub, roomLocks | removed | **done, verified:** AF510 `c9ff7bdbc` test rooms, `e0c2d920f`, AF516/AF517 `486b18212`; proofs 41553468667 41556127413 41571881108; CI 41573024747 green; on PPE. PPE rooms r-3f8d353354ff (finished), r-286e70f00d91 (round 2) | operator 2026-11-02 |
| **Phone game UI (wave 89 portrait) landed** — 86 commits, `8e2a3946d`, AF536–AF548; proofs: full 41936466858, phone 41949195549, main CI 41951172488 (attempt 2 green), PPE /health on 8e2a3946d 02:14Z; look v7 https://claude.ai/artifact/Ng2xwbAZEUbPdMKZvTAiRo | wportrait | done, verified | operator approved v6 2026-11-04 |
| w54 / AF548: a second tap on an assigned blocker didn't undo on a phone — Chrome spent the tap's click stopping a fling left by the drag's lift | wportrait | **done, verified:** `8e5df4d9d` (gestures/install.ts cancels touchmove for taken drags); claw 41955139431 23/23; main CI 41956106295; PPE 8e5df4d9d 02:45Z; release note pending (2026-11-05-tap-after-a-flick), awaiting ✅ | wportrait-closing.md |
| **v0.89.0 released to prod 2026-12-02** (release run 46777160139, sha `37e2a1307`, notes check 46774052942; prod /health 37e2a1307 at 00:18Z; Discord: v0.88.1 credits deleted, v0.89.0 notes + credits posted, from w140 A's site announce plugin). Contains w137–w140. Last full run 46748903935 on 681258a53: 5 e2e shards red, all claw-9 memory pressure / claw-8 hang (named); full run 46768587288 on 431822233 still to follow | — | done | operator /cutrelease, "ship it" |
| **v0.49.0 released to prod 2026-11-05** (release run 42089551825, sha `0ba8405ac`, notes check 42086626920; Discord posted 19:00Z) | — | done | operator /cutrelease |
| ownseat (newest window takes the seat; old one 'elsewhere' with Play here; featured skips your own match; 'spectator' role removed) | hadoku-cardtable-0f | **done, verified:** `fa1d7a7a1` (cherry-pick of 4b7e64b35); proof 42084752615 (11 specs: w31, rejoin-same-tab, watcher, fp-featured, … 27+31 passed); main CI on 473a1c667 green, PPE 473a1c667; release note pending (2026-11-05-your-game-follows-you) | operator: land when green |
| **v0.48.0 released to prod 2026-11-05** (release run 41955086556, sha `a3a25ae3f`, notes check 41953958456; contains the phone UI; Discord posted 02:25Z) | — | done | operator: cut once the phone UI lands |
| **v0.47.0 released to prod 2026-11-03** (release run 41735051161, sha `7420c9ec9`, contains PPE `4d2fd2c7e`; Discord posted 22:57Z) | — | done | operator /cutrelease |
| wscry scry card flashed on the scrier's board before the Top/Bottom window (every scry since e1e12ebdc 10-11) | `.claude/worktrees/wscry` | **done:** AF527 `b0df6f46f`, server lookHold chains the look grant with its prompt; proofs 41619281399 41619717625 41620688701 | full Forge 41604622647 |
| a player seated in a match must never reach that match's watcher (all hands) view; watcher view itself unchanged (operator 2026-11-05; only matches they are seated in) | wnopeek | **done, verified:** one hole — Bo3/rematch replays served mid-series; AF550 `875d349a3` (+spec `b866c4542`), proof 42083794756 (w71-bo3 2 passed), CI 42085324204; join/resync, Spectators row, pods/tournaments, live replays, HTTP, featured all sound with regression tests (wnopeek-closing.md); shipped v0.49.0 | operator |
| wperf4 perf fixes F1–F7c | removed | **done:** AF522–526 (`1ba6a3396`, `9fff6802c`, `085799d80`); F5/F8 never ruled (recommend drop); F6b's branch wperf4-f6b no longer exists anywhere — gone unless re-asked | operator 2026-11-02 |
| tournament: an entrant who left the room shows as a raw id in the bracket and standings (rooms store no names, R12) — resolve names through the avatar/user resolve API | — | open (wtourney closing note) | wtourney |
| wtempo per-turn animation tempo: repeats speed up to a cap; one spell = one instance | removed | **done:** operator kept F7c curve + shrinking gap; `5a5c81139`, AF row `bfa37480d`; on prod | operator, trailer cut 7 review 2026-11-02 |
| wgrid draft grid mode shares fan mode's page layout | removed | **done:** `ef93acb8a`; on prod | operator, trailer cut 7 review 2026-11-02 |
| walchemy no Alchemy sets/cards/mentions anywhere | removed | **landed + verified** `20b38c79` (AF486); PPE ✓ | Forge 41368686925 ✓, CI ✓ (tracker re-read); rule in carddata/alchemy.ts applied at buildCardIndex: −775 cards, −1403 printings, sets 192→178; source of the operator's line was wrally2's PackView bullet (A-Falcon Abomination, A-Shipwreck Sifters in MID); prod at next release |
| wpeek deck-peek hover lost to a post-commit effect (CI 41358378234 flake) | removed | **landed + verified** `028a65ee8` (AF485); PPE ✓ b0f6136a | CI 41362188971 ✓ (tracker re-read); product race: DeckChooser closed the hover from a useEffect a task after the tiles drew; peek now keyed by deck value, decided in render; deterministic repro red 5/5 |
| z boot stall | removed | **landed + verified** `afc19eaba` (AF465): era pools load lazily, rest warm after listen; PPE listens in 709 ms | claws ×3 + cold-pool test; CI 41178776162 ✓ |
| wfloor hosting floor 2 + two-poll hokon promotion + whyNone (operator approved 2026-10-31 via fleet-manager) | removed | **landed + verified** `4551366d5` (AF460); PPE `82db6877` 05:39Z; fleet re-registered slices.min 2 at 05:32Z | CI 41171897945 ✓ (tracker re-read), placement.test 47/47, 8 mutations killed; behaviour change for the operator: the last claw's AI cutoff alone no longer promotes hokon (only with a waiting start); 10 s fence confirmed fixed by b68cc034 with a new test |
| H trailer cut 3+ | removed | **superseded:** operator 2026-11-03 wants media clips only — 33 clips + manifest in ~/.cache/cardtable-manager/trailer-clips/ (main 81bb83743, code on origin/promo-clips-cut8 `eab6e1b1e`) | operator |

## Wave 83 (tournament core) — COMPLETE 2026-10-31, all five lanes landed + verified

`docs/planning/wave83-2026-10-30.md`. The operator's first-public-release tournament list. Settled: 20 min/player/match clock, match loss at zero; MTR Appendix B pick rope, configurable, bot pick on timeout; leader DQ + reset game (leader is the admin); members-only, anyone may join.

| lane | worktree / branch | status | evidence |
| --- | --- | --- | --- |
| A chess clock | removed | **landed + verified** `a19839ebf` (AF459), operator approved round 2 in-session ("approved, land it") after round-1 changes (no state text; mirrored order enemy time·life·profile / my profile·life·time; wider gap); PPE `a19839eb` 03:56Z | CI 41166011743 ✓, claw ×3 41167840613 forge-e2e 3 passed (tracker dispatched; the run's e2e-nightly job failed separately, harness never healthy); 20 min/player/series, flag-fall = series loss via lobby #forfeit |
| B draft rope | removed | **landed + verified** `a8c5f5abb`, operator approved in-session ("animation looks great, make sure you're only using colors from the theme system. otherwise you can ship it."); PPE `e791dbae` 20:04Z | red 41113367221, ×3 41114271155, draft regression 41114351580, CI 41117867791 (tracker re-read all four); rope CSS uses only var(--warn)/var(--danger) (tracker grep); MTR Appendix B table, ½×–4× speed, bot pick on timeout |
| C leader tools (DQ, reset) | removed | **landed + verified** `efcd2cb24` spec, `541ce27cd`, `b64c1aa0c` (AF458); PPE `e791dbae` 20:04Z; awaiting operator ✅ | CI 41117867791 ✓, claw ×3 41117944474 ✓, tournament family 41117947483 ✓ (tracker re-read); one #forfeit for self-drop/DQ/leave; leaver's game conceded → opponent on Victory; w83d's 3 leave cases flipped to `it`; 9 mutations each red; e2e red-on-main local only (no claw id); unverified: a Gauntlet tournament's reset; DQ byes count toward natural-bye rotation (pairing.ts, wave 84) |
| D tournament break-it e2e | removed | **landed + verified** `66b6a5a75` (tests only) | 22 unit + 3 real-Forge e2e; claw ×3 41114124519 ✓, CI 41116612003 ✓ (tracker re-read); 15-case ledger in `~/.cache/cardtable-manager/w83d-closing.md`: one cause found (leaving mid-round stranded the round / lost the match / kept the leaver paired) → C fixed it; everything else passed (reconnect 122 s, restart mid-round, 5–8 entrants, byes ×1200 fields, full ties, leader leaving, simultaneous/duplicate results, SIGKILLed JVM, forced-draw 1-1) |
| E rate limits, music-review gate, D1 licensing docs | removed | **landed + verified** `53e24e355` specs, `446dbabd2` fix (AF457), `8d25176d8` D24; PPE `e4996697` 19:31Z | CI 41114257923 ✓ (tracker re-read); limits rooms 10 then 1/min, events 5 then 1/5 min, match starts 20 then 1/30 s, each 429 red→green; member gets 403 on music review; 5 mutations each red; AGENTS/NOTICE/LICENSING carry D24. Not done: CARDTABLE_MIN_TIER=member flip (hadoku_site wrapper, PPE first, operator's call); a real 429 through the edge unverified |
| follow-up: a board kept following its room on the result screen (w83 C's reset follow) → aa-polling red in scheduled full Forge runs from ca723d9c6 | — | fix `755d933ca` proving (41168790346) | — |
| 84 brackets at any size (multi-pod, field Swiss, rounds, tiebreak robustness for >16) | — | queued after 83 | — |
| 85 events + front page (Create event: Tournament w/ full settings or Form via Rally; calendar = scrolling event list, room is source of truth; Upcoming → Calendar/Polls gallery; wildcard manual gallery w/ priority+random default) | — | queued after 83; Rally lane in hadoku-rally | — |
| 86 Majors flag + leaderboard podium + avatar medals | — | request written 2026-11-01: `docs/requests/HADOKU_SITE_MAJORS_PODIUM_MEDALS.md` (WolffM/hadoku_site#507); cardtable's half (tournament reports, medal on avatars) waits on its shapes | — |
| linked accounts (Discord/Steam) + uploaded avatars | — | hadoku_site prefs layer, then watchparty; cardtable hands-off | — |

## Wave 82 (idle rooms, 8 h forced draw) dispatched as one single session (2026-10-29)

`docs/planning/wave82-2026-10-29.md`. Operator: non-tournament rooms close after 8 h idle, never with a game in progress; a game in progress over 8 h is forced to a draw (every room) and players go back to their room.

| lane | worktree / branch | status | evidence |
| --- | --- | --- | --- |
| idle rooms + 8 h forced draw | removed | **landed + verified** `2ec9d504c` (AF456), PPE `3279a88d` 23:39Z; awaiting operator ✅ | red on main 40970291512/40970855120, green 40970294150/40970858272/40970307209, CI 40973664415 (tracker re-read all six); real Forge caught setGameOver(Draw) naming every player a winner (fixed with intentionalDraw); 5 mutations each red; probe-only POST /api/play/sweep behind CARDTABLE_PLAY_PROBE, unset on prod and PPE (tracker checked); stills `~/.cache/cardtable-manager/w82/`; unverified: no real 8 h game drawn yet — watch for evt draw-forced after release; a replay rebuilt from actions won't end in the draw |

## Wave 81 (replays rebuilt) dispatched as one single session (2026-10-28)

`docs/planning/wave81-2026-10-28.md`. Operator: "the replay feature just doesn't really work at all". Cause read from code: the player fakes a socket and seeks by forcing resyncs (`replayTransport.ts:217`); the only e2e replays a turn-1 concede.

| lane | worktree / branch | status | evidence |
| --- | --- | --- | --- |
| replays: fold-based player, both hands, preload + cache, real e2e; part 2 the 540 active-player corner, flip every turn, recorded cursor, default + temporary capture regions | removed | **landed + verified**: part 1 `31c45cd40` `9a34ac8be` (AF450), part 2 `c4d84e1b4` (AF452), test fix `18291bcfc`; PPE `e909f4a8` 19:16Z; both approved by the operator | cause: per-pixel scrubber seeks forced 4 resyncs → MAX_RESYNCS guard; red 40833802381 → green 40833919696; part 2 claw 40934598527 ✓, w81-replay ×3 40939877046 ✓ after a test-only flip-read fix (tracker re-read). Old v1 recordings not offered; cursor values from e2e timings (no prod recording has one yet). Note `~/.cache/cardtable-manager/w81-closing.md` |

## Wave 80 (steady glow) dispatched as three single sessions (2026-10-28)

`docs/planning/wave80-2026-10-28.md`. Operator, 2026-10-28: cards flash not-clickable between phases. AF101's `offer-hold.ts` holds only after a card click and ends on a phase move; measure a normal game first.

| lane | worktree / branch | status | evidence |
| --- | --- | --- | --- |
| steady glow through phases | removed | **landed + verified** `a30a8cca9` (AF449) after operator approval 2026-10-29, PPE `0bd3bf8f` 18:14Z; awaiting operator ✅ | red on main 12–21 flashes, green ×3 0 flashes; CI 40927867925 ✓ (tracker re-read); note `~/.cache/cardtable-manager/w80a-closing.md` |
| Frontline Medic's orange glow (which mark, then the class) | removed | **landed** `00934b030` (AF439), PPE `ba47b15d` restarted 06:53Z; awaiting operator ✅ | the condition rim, not can-act: prod `m-…` frames 36–44 lit Sage's Medic while Hadoku attacked; `condition-met.jvm` red on unchanged code → green; claw 40829096583 ✓, CI 40830865443 ✓ (tracker re-read both); mutation 1/1 reverted-fails 1/1 restored-passes; unverified in a browser; 35 other Attack/Block presence scripts darkened by grep, not played (closing note `~/.cache/cardtable-manager/w80b-closing.md`) |
| unlock on an animation's last 10% | `.claude/worktrees/w80c` / `w80c` | built + proven on head 30f8397e4, **awaiting operator approval** https://claude.ai/artifact/HZHgXzyxivyknijPtcBfgC | red on main 40835149779, green ×3 40841046825, timing set 40841050123 (tracker re-read all three); UNLOCK_AT→1 mutation 8 red |
| spellsHeld has no bound: a view that jumps past a resolving spell's beat holds it out of its graveyard forever (found by w81, in `placed.ts`/`Board.tsx`) | — | queued: after w79b + w79c land | w81 works around it by remounting per seek |
| w67-counter's "face where the back stood" check compares against the last SAMPLED back frame: dropped frames on a loaded claw read 4.12 px > 4 px (40837318083); compare to the glide's target (found by w79b, a test change) | — | queued | w79b frame records: face at the back's rest point 916,468 in both runs |
| departure copies and floating numbers are removed by timers that run up to a long frame ahead of their CSS animation (a number 117 ms early, a death copy 254 ms early on a loaded runner; on main too — found by w80c) | — | queued: after w80c lands | `numbers.ts` `letGo`, the departure copy's timer |
| the server forwards `setWeaklySelectable` for priority windows it then withholds (`apps/server/src/play/match.ts` `decideWindow`): on the opponent's turn the browser lights them for a frame or two (found by w80a; its spec prints `withheld-lit`) | — | queued: after w80a lands | — |
| release a permanent anywhere → next board space | removed | **landed + verified** `cdf83829c` (AF448), PPE `6f84a866` restarted 09:07Z; awaiting operator ✅ | spec red on base (Memnite over bob's board floated home), green 3/3 locally with video; claw 40843087945 ✓, CI 40846221391 ✓ (tracker re-read); 2 mutations each red; `drag.spec`'s "land over the stack stays in hand" case deleted (it pinned the retired rule); video only seen as a contact sheet (`~/.cache/cardtable-manager/w80d-video/`). Note `~/.cache/cardtable-manager/w80d-closing.md` |

## Wave 79 (trailer cut 1 feedback) dispatched as four single sessions (2026-10-28)

`docs/planning/wave79-2026-10-28.md`. Operator review of promo cut 1 (session hadoku-cardtable-e1).

| lane | worktree / branch | status | evidence |
| --- | --- | --- | --- |
| A one arrival path (2a–c) | `.claude/worktrees/w79a` (closing) | **landed + verified** `99e6723b6` spec, `b70752fac` fix (AF445), PPE `4d0663da` restarted 08:29Z; awaiting operator ✅ | measured on base: the stand-in carried the hand card's offer (2a), shrank into its slot then hang-dropped again (2b, three landings), `shake()`'s `translate` on `.board` re-parented the fixed ghost +32/+85 px (2c). Now one `.board-entry` stand-in from the stack's box to touch-down, both screens. Claw 40838798284 video ✓, CI 40840530324 ✓ (tracker re-read); 3 mutations each red; non-test diff net 0 (+140/−140); open: switch `followStackCard` to B's `stackBoxOf` (whoever lands second); fx-effects Sorin +1 red once locally, cause not established. Note `~/.cache/cardtable-manager/w79a-closing.md` |
| B the stack (1, 8, face-down spell) | `.claude/worktrees/w79b` / `w79b-stack-room` | **B1 landed + verified** `876597754` spec, `225fd4af8` fix (AF446 chip, AF447 face-down), `5a887df79` stackBoxOf swap (w79a's follower deleted); PPE `c67cc955` 08:44Z; **B2 (item 8) awaiting operator approval** https://claude.ai/artifact/Egn4otkYowjvcP3i7PTcAa on `origin/w79b-stack-room` 64b20f303 | chip lived 575–816 ms with no art for ~480 ms on base; backs seen for Dispel/Negate/Counterspell on base; CI 40843486994 ✓ (tracker re-read). Claw 40837318083 is RED overall (w67-counter 4.12 px, measured as dropped frames, re-run 40838347385 2/2) — the note cites it for the chip/stack specs, which passed inside it. Unverified: one chip-lifetime red 1/3 on B1 alone, cause unknown (settle: w79b-chip --repeat-each=10). Note `~/.cache/cardtable-manager/w79b-closing.md` |
| C deaths (11a–c) | `.claude/worktrees/w79c` (closing) | **landed + verified** `45b6606b4` spec, `03c17e162` fix (AF444), PPE `18960210` restarted 08:02Z; awaiting operator ✅ | cause measured, not the flying: Forge sends the wipe as two views ~50 ms apart; the second view's places indexed against an already-shrunk row (11a), got no hits so died at once (11b), uncovered the angels' stand-ins (11c). Claw 40837099724 ×3 with video ✓, CI 40838688326 ✓ (tracker re-read); 6 unit mutations each fail; unverified: Board `holds` past DEPARTURE_MAX_MS has no unit test; edited `numbers.ts` with w79b's written consent. Note `~/.cache/cardtable-manager/w79c-closing.md` |
| D room → table → match (5, 12, 12a, 12b) | removed | **landed + verified** `1131c3643`..`17653537f` (AF440–443), PPE `5b688f38` restarted 07:17Z; awaiting operator ✅ | claw 40832236897 ✓ with video (tracker re-read); boot spec red on base `[-]`→`(connecting)` 170 ms–1.1 s, green after; mutation 1/1; 12 = e2e edge sprites, not product; unverified: prod latency (settle from the match log after a real Ready); closing note in `wave79-2026-10-28.md` |
| E draft visuals (13, 13b) | `.claude/worktrees/w79e` / `w79e` | dispatched 2026-10-29; artifact first | — |
| F front-page replay, omniscient (3) | — | superseded by wave 81 | — |
| trailer v2 re-shoot | `promo-clips` (e1) | waits on A–F | cut 1 https://claude.ai/artifact/RTwUZ5jEHvJRnHXoZ7r6bF |

Main red at dispatch: `aa-polling.spec.ts` since `7c101ad42` (front wildcard), owner the `apps/ui/src/front/` claim holder.

## Waves 70, 71 and 72 (draft pods) landed and were re-verified by the tracker (2026-10-17)

The operator's plan and rulings: `docs/planning/draft-pods-plan.md`. Each wave's per-lane notes are in its wave file.

| wave | wall clock | lanes | tracker re-ran | mutation (tracker's own) |
| --- | --- | --- | --- | --- |
| w71 room core | 1 h 55 m | D tables+series, E chooser, F pairing, G strip+chat | 379/379 across the lanes' suites | recordGameResult → always `done`: 2/189 fail, restored 189/189 |
| w70 draft glue | 3 h 06 m | A editor, B draft screens, C pod store | 319/319 | `?? completedSeatOf(...)` removed: 1/41 fail, restored 41/41 |
| w72 pods on screen | 3 h 32 m | P pod rounds + eager series, Q 1v1 series + sideboard step, R pod screens + G's regressions | 764/764 (including R16 on hokon, red there before Q §0) | round advance → return: 1/206 fail, restored 206/206 |

Deployed: ui 0.32.314 / server 0.32.209 (deploy tree `aefb4c0f`, restarted 16:12:55Z, `/health` healthy). Ledger rows
AF136–AF138 carry the acceptance videos; only the operator writes ✅.

**Reds found and named during the programme:**
- **w71 G, two regressions** (fixed in w72 R `3b331877`): the strip sat under the watcher's line (w71-boards on run
  39027167776), and the chat chrome mounted after the board's first layout. The board measured 1216 → 896 px in 15–60 ms.
  bs-batterskull was bisected on claw-9: green at D (39031259828), red at G (39031261626). Its placement half was another
  session's fix (`56b046cb`, AF134).
- **R16 result-screen tests** were red on hokon, green on CI, from `e9b3649d` (another session). test-setup's
  `asyncUtilTimeout` is 1 s off CI and 5 s on CI, against `END_UNSHOWN_MS` = 2 s. The tests now advance fake timers
  (w72 Q `43ed9273`); no timeout was raised.
- **w72-sideboard red on main 7582f2b2** ("a fresh Forge match, not game 1 again"): the spec waited for any match url.
  Fixed in `cffa7c77`; proof run 39047373363 is green.
- **af69-searing-blaze** (w72 notes, AF135): another session's path; ×3 green on 8d225b54.

**Left over, next draft wave:**
- the `cardRequestOf` dedupe (`apps/server/src/http/draftPool.ts` vs `apps/ui/src/draft/deckFromPool.ts` → `@hadoku/deck`);
- `screens/pod/wire.ts` folds into its two callers;
- draftRooms' synchronous file store wants a sync API in `@hadoku/room-store`;
- the AI opponent for a bye (operator ruling 3: "keep the option open");
- a cube picker (one hard-coded cube).

**Unverified, needs the operator:**
- a real chat message across boards (the e2e harness has no watchparty backend);
- a production restart with a live pod (`ls apps/server/data/drafts`, deploy, `GET /api/drafts/<pod>/mine`).

## 2026-09-30 — deck screen feedback shipped direct; main was red after w30, now green

**Shipped direct, no wave** (operator feedback on the deck picker): Ready and
Random moved to a bar above the deck list; the chosen deck's duplicate colour
row, the "source" link and the era note (*"deck … is built for Standard (AVR) …
but the pool supplied is Standard (M13)"*) are gone. `7bba643`, `@hadoku/ui`
0.26.1. Attribution for each list stays in its `.dck` (`Source URL`) and
`decks/README.md`. Guards in `apps/ui/src/screens/constructed.test.ts`; reverted,
2 of 72 fail, restored, 72 pass.

**Main was red after w30 and after my push, for two separate reasons**, both
fixed. CI run `36757749433` on `eaa3898`: `check` success, `forge-e2e` success;
the deploy tree is at `eaa3898`.

- **`forge-e2e` was already red on w30's own head `517185d`.** W30 made the single
  board the default, and that board has no `[data-board-row]`. `e2e/table-fit.spec.ts`
  reads those rows (the drag-between-rows check and the crowd probe), and nobody
  owned it this wave. **This was my wave file's fault**: my pin check grepped
  `*.test.ts` and never `e2e/*.spec.ts`. The w30 manager's "CI passed" claim was
  wrong. Fix `eaa3898`: both tests switch to the four lanes through the settings
  panel, the way a player does. The live game is played on the default single
  board up to mid-game first, so the frame sampler still covers the default
  (13 turns, about 900 frames per player, no breaches, locally with the jar).
  **Not covered:** the crowd probe still measures only the four-lane layout. A
  crowded *single* board has no e2e fit check. That is w31 work.
- **`check` went red on my `7bba643`.** `e2e/room-mode.spec.ts` asserted zero
  off-host requests. With Random out of the list, the deck rows render in time,
  and their card art requests `cdn.hadoku.me` / `cards.scryfall.io` before the
  test ends. A/B: `517185d` passes, `7bba643` fails, and the same 19 URLs appear
  on the old layout given 1.5 s. Fix `9404976`: card-art hosts are excused, the
  same way `draft.spec` has always done it. Mutation: an injected fetch to
  `example.invalid` still fails the test.

**W30's closing note is still unverified lane by lane.** Only the CI claim was
checked, and it was false. Worktree `.claude/worktrees/w30-manager` still exists
and is left alone.

## 2026-09-30 — "a second browser saw me as a new user": watchparty's, with two cardtable halves

**Identity is correct end to end.** In watchparty's log both of the operator's
browsers resolve to `fk:6c0ce5…` at `account` tier. Cardtable's two seats in
`m-…` are the operator (admin, `de5c2a05…`) and a friend (Heiter,
friend tier, `8b45ae86…`). The "3 online" was the operator counted twice, and
one of the two rows had been renamed **Himmel** (herald's default name).
Watchparty's defect is filed as a handoff:
`docs/requests/WATCHPARTY_SAME_ACCOUNT_TWO_CONNECTIONS.md`. The `sprite_taken`
retry replaces a custom name with a character default and saves it to the
account's prefs at `user` scope. **Revised after the operator ruled** that two
browsers ARE two roster entries (*"it does make sense that multiple browsers
would be treated as separate entities"*), so the "one row per person" and
"share the sprite" asks were dropped.

**Cardtable's half, for w31. Found in the same investigation; neither is filed
upstream:**

- **`POST /<matchId>/identity` 404s for every player at match start** (prod log,
  18:23:21 and 18:23:45, both players). The avatar assert is sent with the
  match id where the room id belongs (`r-c09f459cf6a3`), so a match URL never
  sets an avatar.
- **`apps/ui/src/room/avatar.ts` reads the chosen avatar only from this
  browser's prefs cache** (`selectedAvatarId`). A browser that has never opened
  the watchparty chrome shows no avatar. It should read the account's prefs.
- **Bump `@wolffm/watchparty-ui` past 0.39.8** once watchparty publishes the fix.

### A second browser on a held seat is a spectator (w31, top of the play lane)

Operator, 2026-09-30: *"it would be really messy if two clients were capable
of performing game actions. if i join on a new browser it shouldn't let me
participate in game actions and just have it joined as a spectator."*

**Today it can act.** `m-…`, prod log: seat 0 `joined` at 19:41:25
from the operator's second browser (`fresh: false`) while the first was still
connected. Every seat action in `apps/server/src/play/socket.ts` is gated only on
`joined.get(match.id)` (`clientToServer`, `fullControl`, `stopPreference`), and
`match.claim` hands a returning participant its seat. So each connection is a
full controller.

**The design, checked against the code:**

- **Viewing needs no change.** Frames already reach every socket in the seat's
  room, so a second browser gets the seat's own view. It is the same person,
  so showing their own hand is not a leak.
- **One controlling socket per seat.** The first connection to claim a seat
  controls it. A later connection for the same seat, while the controller is
  still connected, joins as a **spectator**. The server refuses its
  `clientToServer`, `fullControl` and `stopPreference`, and logs
  `c2s-spectator`. The server is the enforcement; the UI only explains it.
- **Promotion on disconnect.** When the controlling socket disconnects, the
  longest-connected spectator socket for that seat becomes the controller. The
  seat's asks are re-sent to it (`resendAfterSnapshot`), and it is told on a
  new event.

  This is **also the refresh path**, and it has to be tested as such. A refresh
  can open the new socket before the old one's `disconnect` lands (the reason
  `disconnectGraceMs` exists), so the refreshed tab spectates for a moment and
  is then promoted. A refresh must never leave a player locked out of their
  own seat.
- **The UI:**
  - a spectator banner ("Watching: this seat is being played in another
    window");
  - no prompt, action bar, drag or concede is actionable;
  - hover and zoom still work.

  The mode must lift on promotion without a reload.
- **Done-when:**
  - server tests for: refused actions; promotion; the refresh race (new socket
    joins before the old one leaves); a spectator whose controller never
    leaves stays refused;
  - an e2e with two contexts on one key: the second one's controls are inert,
    and closing the first promotes it;
  - mutation counts for each guard.
- **Out of scope unless asked:** the draft. Two browsers can both pick for one
  drafter today: `pick` is gated on `seatOf(room.seats, participantId)`
  (`apps/server/src/room/socket.ts:388`), the person and not the connection.
  The same bug, in the room layer. Ask the operator before
  widening the rule to it.

## 2026-09-30 — every deploy kills every live match; the hand-over has never worked in prod

Operator: *"why can I still join `#/match/m-…` if the match is
gone?"* and *"why are 'hi there' and 'hi there2' still showing up?"*

**Root cause, reproduced in isolation.** pm2 runs cardtable with `treekill: true`,
so on every restart it signals the whole parent-pid tree, and the match JVM,
though `detached` + `unref()`'d, is still a child of the server until it exits.
Wave 22's hand-over (`host.ts:120-200`) is sound and its half works
(`match-handed-over` logged), but the new process finds no live JVM. Six
hand-overs since 2026-09-27, **zero** adoptions. Experiment: same process shape
under a private `PM2_HOME`; the stand-in child dies with `treekill: true` and
survives with `false`. Filed as
`docs/requests/HADOKU_SITE_CARDTABLE_TREEKILL.md` (one line in hadoku_site's
`ecosystem.config.cjs`). **Open until hadoku_site deploys it and a match is
shown surviving a restart.**

**My push caused the match the operator was in to die.** The `0553bb8` dependency
bump changed `package.json`, so it redeployed, and the restart killed the live
match `m-…` at 21:06:09 (created 21:04:49). Until the fix above
lands, **a push that redeploys cardtable ends every game in progress**.
Check `pm2` / the match log before pushing anything outside `docs/**` and
`*.md`, and ask when someone is playing.

**Two cardtable-side findings, for w31:**

- **"Can still join a gone match."** The URL's hash route attempts the join,
  the server answers `match-gone`, and the UI still leaves the person on a
  match page. Needs its own look at what `LiveBoard` renders for `match-gone`
  (`LiveBoard.tsx:345,380`) and whether the route should bounce to the room.
- **Stale rooms with stored members.** `lobby.ts` restores rooms on boot with
  `matchId: null` (correct) and forgets them after `ROOM_IDLE_MS` = 12 h. The
  list shows a room's **stored** members ("Hadoku, Bella"), not who is connected,
  so a dead table looks alive with an **Enter** button for half a day. Options
  to put to the operator: show presence, not membership; or drop a room whose
  members have all been absent for N minutes.

## 2026-09-30 — main's `check` is red on one slow runner, not on code

`check` failed on `ded7f8d` and `dd0c2a9` (the latter carries the 0.39.20
dependency bump) and passed on `97628be` and `eaa3898`, with identical code
between them. **Both failures, and three re-runs of `dd0c2a9`, ran on
`warm-claw-5-hadoku-cardtable` and took 311 to 334 s; every job on `warm-claw-8` or
the JIT claw took about 143 s and passed.** On claw-5 the same five or six
tests in `constructed.test.ts` (and one in `LiveBoard.test.ts`) hit vitest's 5 s
timeout. Locally the slowest test in that file takes 176 ms and all 72 pass.

- **Not proven:** that the bump is clean on CI. Locally it is: `pnpm check`
  green (2805 passed) and `room-mode` and `draft` e2e green on the new bundle.
  `dd0c2a9`'s `forge-e2e` passed. Settle it by a green `check` on a healthy claw.
- **One forge-e2e failure is unexplained.** `97628be`'s `forge-e2e` failed at
  `twoLegalDecks` (`table-fit.spec.ts:454`) parsing a body of `not found`, and
  passed on every neighbour. No cause found in the log; do not close it as a flake.
- **For the fleet owner:** claw-5 is running at under half speed. Nothing in
  this repo should be loosened to fit it. A 5 s cliff is still worth a look in
  its own right if the runner turns out to be fine.

**Every reported item is also tracked in `docs/planning/playtest-ledger.md`**,
with how many times it
has been asked, what shipped, and a column for the operator's own ✅/❌ after a real
game. Only the operator marks an item verified.

## Wave 34 landed and was re-verified by the tracker (2026-10-02)

`0.30.0`, `f62ee46..0af9761`, deployed 04:54 UTC (restart after the build), CI green on both jobs. The
tracker's bot commit (`f62ee46`, Play vs Forge AI) landed under it and survived the rebase.

**Re-run by the tracker on the deployed commit:** `pnpm check` 3194 passed; `library-resolve.jvm` 1/1;
`library-match.jvm` 9/9 (a real match per era); `scenario-order.jvm` (Q8) 2/2; `choose-x.jvm` 1/1;
D's loader mutated back to a directory scan fails 2 of 3, restored 3/3; per-era deck counts
12/4/8/12/12/12/12/12/12.

**What the notes did not catch:**

- **`scenario-ability-repeat.jvm` (the Full Control fix's own test) fails intermittently: 2 of 4,
  then 3 of 6 in the tracker's runs.** Not the fix: Ponder is asked once (`stackAsks=1`) every time.
  The failing runs show the test pressed OK once and the seat still sits at "Stack: 1 to Resolve",
  OK enabled. A local retry of the press after 3 s passed 6/6, one run needing the retry. **A first
  OK press after casting can be swallowed** (seen in 4 of 12 runs), the same shape as Q12's root
  cause (Forge's buttons arrive before its input is live). Proven at the server level only; a person
  in a browser may or may not hit it. Wave 35.
- **The combat-rail e2e failed once in three full CI-set runs** (rail grew 18.7 px against a
  required 20; 5 of 5 alone). Flaky in the full run, not a lane regression.
- **L13's "max = mana available" is not met** (the manager said so): Forge offers 0-9 + Other for a
  mana X and sends no mana figure. Needs a bridge field or the operator's ruling.
- **The library swapped three decks for their alternates** (mtgtop8 "Unknown Card" exports), and
  **2014 now has no combo deck.**

## Wave 33 landed and was re-verified by the tracker (2026-10-02)

`0.29.0`, pushed as `48481dc..24d0cc9`; redeploy 22:59:08-22:59:44 UTC, bundles built 22:59:46-48, pm2
restarted 22:59:48 (after the build); `CARDTABLE_PLAY_PROBE` is **unset** in every server process and the
served bundle carries the `scenario-needs-probe` refusal. CI green on `24d0cc9` and, after a re-run, on
`491743d`. **Re-run by the tracker on the pinned Forge `res`:** `pnpm check` (2998 passed); eight real-Forge
suites (blockers, endturn, priority, five `scenario-*`) all pass; **CI's exact spec set (`play`, `table-fit`,
`w31`, `w32`, `w33`) three times, 22 of 22 each, 3.7-3.9 min, no skipped titles.** The two tests that failed
3 of 5 in w32 are stable.

- **Two reds on later docs commits were not product failures.** `2857942`: `check` timed out on `jit-claw-5`
  (the slow claw). `491743d`: `forge-e2e` was refused by the CI throttle (host free memory 1.8 GB against the
  8 GB limit, from leftover wave JVMs); re-run green once memory was free. Four more leaked CI spare JVMs
  (cwd deleted) were cleared.
- **The manager's "older card scripts" claim is wrong, and the stale path was the tracker's instruction.**
  The `res` directories are byte-identical (zero differing paths); the fork commits differ only in two Java
  files. No local verification was invalidated. `docs/WAVE_WORKTREE.md` is corrected.
- **Not exercised by any test:** Q8 (the ordering ask); the Choose X slider; poison counters beyond a
  screenshot; L's rail fix (no e2e fails when it is reverted).
- **A real bug found by E, for wave 34:** with **Full Control on** and an opponent's spell on the stack,
  clicking your own instant to respond does nothing (`e-findings.md` §E1). Also Ponder's follow-up asks are
  sometimes auto-answered (§E2), and the energy line clips at 1280x800.

## Wave 33 planned (2026-10-01): a game a test can set up

`docs/planning/wave33-2026-10-01.md`, not yet dispatched. Operator rulings 2026-10-01 on w32's
two behaviour changes: *"i'm fine with those changes"* (own spells no longer hold priority; the
single layout is always two tiers). Lanes: S (a probe-gated scenario harness over Forge's own
`GameState`, plus real-Forge scenario tests), B (Q18, the ring hook, poison counters), G (the
picker's OK, the Choose X slider, the auto-target arrow), L (the rail's row heights), E (scenario
specs that cannot pass vacuously, the two flaky tests made deterministic, and w31/w32/w33 specs
added to CI's `forge-e2e`). Deck-library integration is wave 34, after the operator reviews the
selection.

## Wave 32 landed and was re-verified by the tracker (2026-10-01)

`0.28.0`, `c185cd8`; CI green on both jobs. **Re-run by the tracker** on the deployed commit: `pnpm check`
(2951 passed); `endturn`, `blockers`, `priority` real-Forge suites 3 of 3 each; the Q12 fix reverted fails
`blockers.jvm` on the missing "Select creatures to block" prompt and restored passes; `table-fit`, `play`,
`arrow`, `w32` specs pass with the jar, no skipped titles.

**What the manager's note understated or left out:**

- **Two e2e tests are flaky, and neither runs in CI.** `w31.spec.ts` "combat is one rail step…" failed **3 of 5**
  runs (out-of-combat rail rows measured 17.5 px against 15.4 px in combat, tolerance 2) and "concede ends the
  game" failed **3 of 5** (it waits for a `concede-refused` log line; the server's guard is in the right order, so
  the race is in what the test observes). The manager called the concede one "failed once". `forge-e2e` runs only
  `play.spec` and `table-fit.spec`, so neither `w31.spec` nor `w32.spec` is a gate.
- **Q7 and Q10 passed vacuously** (the e2e monitor never met a stack ask or a blockers window), **Q14 and Q8 were
  never driven against real Forge**, and no test asserts the active-avatar ring (Q1).
- **Behaviour changes decided inside lanes, not by the operator:** your own spell no longer holds priority (Q17);
  the single layout is now always two tiers, so boards of six or fewer permanents have smaller cards (Q4).
- **`@wolffm/watchparty-ui` and `rooms-*` moved to 0.40.0 in production** via the bot's auto-update (`2b0534d`),
  after w32. The prefs-cache key lane R's avatar read depends on is unchanged in 0.40.0 (checked).

**What makes a scripted scenario possible:** the bridge is a single-file Java program we own
(`PlayBridge.java`, run by the source launcher, no build step) and Forge's own `GameState` loader (the one its
puzzle mode uses) takes a text file of life totals, hands and battlefields. The bridge returns `null` for
`getGamestate()` today. Applying a state at match start, behind the probe flag, would let e2e drive Q7, Q10, Q14,
Q8, Q18 and a Ponder resolution deterministically instead of hoping a random game reaches them.

## Operator play test C, 2026-10-01 — seventeen items (Q1–Q17), on the w31 build

Played on `0.27.0` (match `m-…`, created 04:46 UTC, after the 03:17
deploy). **w31 landed** (`4a56d60`, CI green on both jobs; the jar installed by the
operator; `3e7e2856…`). Planned as **wave 32** (`docs/planning/wave32-2026-10-01.md`,
not yet dispatched). The operator asked whether any of this was already queued: the
column says.

| Q | item | was it queued? | found |
| --- | --- | --- | --- |
| 1 | drop "0 Nobody"; show "Start"; ring the active player's avatar | **new** (a follow-up to w31 P1) | `whoseTurn` returns `nobody` at turn 0 (`LiveBoard.tsx:764`) |
| 2 | opponent's hand the same card size, mirrored | **new** | |
| 3 | phase names centred, not bulleted; rail grows in combat | **follow-up on w31 P1** | w31 collapsed the six steps but left the rail's height at the six-step size |
| 4 | default placement (lands back row, rest front); free drag; our own ghost and snap indicator | **queued** (P11, "leads w32"); second ask | placement is new; the HTML5 drag is `draggable`/`dataTransfer` in `Board.tsx`. Third ask. |
| 5 | skipped phases should not crawl | **new** | **root cause:** the log shows each skipped step passed ~205 ms apart; Forge's own `PlayerControllerHuman` sleeps `phasesDelay` unless `YIELD_SKIP_PHASE_DELAY` is true. One preference in `host.ts`. |
| 6 | an avatar change does not reach the game | **new, related to P3b** | the avatar is told to the match once, at its start |
| 7 | Mana Leak: arrow to a stack item; shortcut when one target | **new** (related to the first list's item 8) | |
| 8 | "Select order for simultaneous abilities" only in full control | **new** | `getGui().order(...)`; `rules.ts`'s `autoAnswer` has no rule for it |
| 9 | one column: avatar, counts, graveyard the rest; opponent mirrored | **follow-up on w31 P2, and a REVERSAL of w26 §A.2** | w26 put the piles level with the hand on the operator's own drawing; the column is two cells (`board.css:470`, `:730`) |
| 10 | no Declare Blockers stop if the defender has no creatures | **new** | default `stopOnTheirTurn` is `['COMBAT_DECLARE_BLOCKERS']` unconditionally; w28 refused condition-driven stops, see D1 |
| 11 | arrow snaps to 8 points on the card edge | **new** | |
| 12 | could not assign blockers at all | **queued** (the first list's 15: blocker arrows and highlight) | **not diagnosed:** the log shows four `auto-passed Declare Blockers Step` for seat 0 and no blocker prompt. Summoning sickness does not stop a block. Reproduce first. |
| 13 | P/T bottom-right | **queued** (the first list's 14); **second ask** | |
| 14 | click or box-select attackers to pull them back | **new** | |
| 15 | settings into the header menu; explain Cancel; layout is mine only | **new** | **my wave-30 claim was wrong:** `ConnectedSettings@4.8.4` has a `children` slot and `AppHeader` forwards it |
| 16 | card labels under popovers | **queued** (the first list's 10, z-order); **second ask** | |
| 17 | holding priority on my own spells | **queued** (the first list's 12, second half) | `passStackWindows` is true (`auto.ts:328`), so not that |

**Operator rulings, 2026-10-01** (answers to the tracker's three defaults): **Q10**
confirmed, *"no creatures, no block"*. **Q5** is scoped: the skip is *"only when 'end
turn' is clicked"* and the resolve pause stays (so not the global Forge preference the
tracker first proposed). **Q9**: *"honestly it's just a guess. take whatever space the
avatar and the hand/deck counts need, and give the rest to the graveyard"*, so the
80% figure is dropped.

**Q18, reported 2026-10-01 while w32 was running:** a stack *ability* (Glint Hawk Idol's
trigger) draws as clickable. Root cause: `StackItem` (`Board.tsx:1858`) treats an entry as
selectable when `selectable.has(item.sourceCardId)`, and an ability's `sourceCardId` is the
permanent on the board, which Forge offers for its own activation; the click is
`onSelectCard(sourceId)`, so clicking the stack entry does what clicking the card does.
Queued for w33 (lane B's file; a dispatched wave is not edited). The w32 manager was sent an
information-only note because lane G's Q7 (stack items as arrow targets) hits the same
collision.

**Also found this pass:** `treekill` is still `true` (a redeploy still ends live
games; `/health/busy` now exists to check first). CI's `check` fails on
`warm-claw-5` only; `317bd92` (`/health/busy`, not ours) failed there too.

## Operator play test B, 2026-09-30 — twelve items (P1–P12), each checked against the code

Planned as **wave 31** (`docs/planning/wave31-2026-09-30.md`, not yet dispatched).
Verified before planning; the "found" column is what the check turned up.

| P | item | status | found |
| --- | --- | --- | --- |
| 1 | collapse combat phases outside combat (asked twice) | **open** → w31 L | `PHASE_ORDER` already groups the six steps as `combat`; the rail just never collapses them. The first ask is on no board or wave file. |
| 2 | card/deck count layout; graveyard ≥ 75% of the left column | **open** → w31 A | w30 made the piles 1.5 : 1 (60%), which still bisects the column |
| 3 | life under the avatar; names not `Seat N`; drop `(you)` | **open** → w31 A + S | `Seat 1`/`Seat 2` are hardcoded as the Forge player names (`socket.ts:295,300`) and the room's names never reach the match |
| 3b | only one avatar shows in game | **open** → w31 R, partly blocked on watchparty | the avatar assert **404s for every player** (the match route passes the match id where the lobby room id belongs), and the avatar is read only from this browser's prefs cache. An unset avatar's auto-assigned sprite is on nothing cardtable can read. |
| 4 | game colours don't follow the theme | **open** → w31 R | root cause: `styles.css` defines `--bg/--ink/--line/--accent` with fixed dark values while `@wolffm/themes` publishes `--color-*`. Only ~18 literals exist in the play CSS. |
| 5 | delete Regroup | **open** → w31 A | still at `Board.tsx:1830` |
| 6 | page boundary; outer black border | **open** → w31 L + A | border confirmed at `board.css:874-875`; frame rules are in `live.css:94-185`. The chat aside's edge may not be ours to move. |
| 7 | mulligan asks keep again after putting a card back | **found, Forge's order** → w31 F | w30 fixed why the hand was dead; it did not touch the order. `LondonMulligan.mulliganDraw()` tucks before the next keep prompt. The rules order is decide, then bottom. |
| 8 | Gitaxian Probe unplayable at zero mana | **open, probable cause** → w31 F | clickability is `AvailableActions.canAfford` using the AI's `canPayManaCost`; whether it counts Phyrexian life payment is **unverified** (lane reproduces first) |
| 9 | stack height; Ponder text unreadable | **open** → w31 A | `.stack__what` is 12px in an `overflow-y: auto` box inside a fixed `--mid-h` band; the canvas-static rule constrains the fix |
| 10 | reload with a decision open soft-locks | **open, cause found** → w31 S | an open *ask* survives a reload and is covered by e2e; a *selection* does not: `resendAfterSnapshot` never re-sends it and the client nulls it. |
| 11 | drag is too hard, doesn't animate | **open, deferred to w32 (default D1)** | HTML5 DnD in `Board.tsx`'s arranging plus `gestures/`; `Board.tsx` is lane A's file this wave |
| 12 | the log has its own hover display | **open** → w31 L | `live__log-peek` at `LiveBoard.tsx:665-676` beside the document-level inspector |

Also in w31: the **spectator rule** (a second browser on a held seat watches) and the
carried **P18** (concede after game over), **P20** (sound icon) and **stale rooms**.

## Operator play test, 2026-09-30 — eighteen items, three already in flight

Recorded the moment they arrived, because w29 is RUNNING and a wave in flight is
not mine to edit ([[dispatched-wave-is-not-mine-to-edit]]). Nothing here goes
into w29; it is w30's queue and beyond.

### Already being fixed in w29 — do not re-queue

- **6 (partly) and 17 — the arrow.** *"arrow snapping is getting better, but it's
  still not working correctly"*, and *"kessig wolf-run arrow is default pointing
  at my character portrait? that doesn't even make any sense it's not a valid
  target."* w29 §A item 17 is exactly this: an arrow must not default to a player
  portrait, and a card being played moves to a staging area with the arrow
  starting there. Item 6's *"the effect didn't even pop up at all on the screen,
  just the arrow… i can't even see what i'm doing"* is the same staging-area
  change seen from the other side.
- **7 — avatars.** *"avatars are still not showing? i guess thats part of w29."*
  Correct: w29 §B carries the field the last three hops and §A draws it.

### 2 and 12 are not bugs. They are a trade wave 28 made on purpose.

*"i played a land and clicked 'end turn' and the phase counter stopped at endstep…
it always waits on opponent at endstep now, that wasn't happening before and it's
not a desired behavior"*, and *"whenever i play any card it seems to put it on the
stack and i hold priority?"*

`DEFAULT_STOP_POLICY.stopOnTheirTurn` is now `['COMBAT_DECLARE_BLOCKERS',
'END_OF_TURN']` (`auto.ts:305`), and the lane wrote down why: with
`skipNonStopPhases: 'always'` — which is what item 5 asked for — **an empty
`stopOnTheirTurn` gives the seat no window on the opponent's turn at all, so a
held instant could never be cast.** Declare-blockers and the end step were chosen
as those windows.

So items 5 and 2 pull in opposite directions and the tension is real:

| | wants |
| --- | --- |
| item 5 (2026-09-28) | stop stopping everywhere; a stop that fires *because* something is castable leaks what is in my hand |
| item 2 (2026-09-30) | do not wait on the opponent at end step |

Satisfying both means stops are neither automatic nor condition-driven, which
leaves one shape: **the player arms priority deliberately.** Forge already models
it (`setAutoPassUntilEndOfTurn`, and `YieldController` is what `toYieldUpdates`
already speaks). No leak, because arming it is a choice; no nagging, because it
is off by default. **DECIDED, 2026-09-30, by the operator:** *"i see, you leave room at the endstep
to avoid giving information but also give someone a chance to play cards. i think
by default this should be off, but can be turned on in settings (always stop at
endstep). same place that we should allow the board config to show differently.
full control mode lets you get this anyway."*

So:

1. **`END_OF_TURN` leaves the default `stopOnTheirTurn`.** The opponent's turn
   passes unless the player asks otherwise. The operator accepts the consequence
   and named the existing escape: full control already gives you every stop.
2. **A SETTINGS SURFACE, holding at least two preferences**, and this is the
   larger half of the decision — the operator has now asked for the thing the
   tracker proposed when waves started feeling endless: *a preference you flip
   instead of a wave the tracker runs.*
   - *Always stop at end step* — default **off**.
   - *Board layout* — single undivided board (the new default, item 11) vs the
     type-separated rows (demoted to the alternate).
3. The mechanism under both already exists and must not be rebuilt: wave 28 §E
   built the **per-seat `StopPolicy`**, and wave 27 §C built the hatch that
   selects one from outside the process. What is missing is a player-facing
   control and somewhere to persist it. `@wolffm/prefs-client` is already an
   `apps/ui` dependency and is the fleet's preference service — prefer it over
   `localStorage`, which does not survive a different browser.

**This makes wave 30 a coherent wave rather than a pile**: the board rework (item
11), the stop default (item 2), and the settings surface that owns both.

`passStackWindows` is still `true` (`auto.ts:313`), so item 12's "I hold
priority" is NOT that field. Candidates for whoever takes it: the stop at your own
MAIN phase firing again after a cast resolves, or the staging/stack UI making a
passed window look held. Diagnose before fixing.

### 11 — the board separators. Asked at least three times; already committed to w30.

*"i asked for a different board ui several times already. it's still the weird
'type-seperated' board that you built many waves ago. i said this should be an
alternate ui and the real ui should just be a single board, no seperators."*

This is the same item as 2026-09-28's item 3 (*"we need a front and back layout…
selectable from the menu, in case users want to switch to the alternate view
(which is the current view)"*). The board groups permanents into `BOARD_ROWS`
(`lands`, `artifacts`, `creatures`, `other`) and the operator wants **one
undivided surface as the default, with the type-separated view demoted to an
option.** The tracker deferred it twice, each time with a file-ownership reason,
and w29's file already commits it: *"it is wave 30's play lane, alone."* That
commitment stands and this is now the third ask on the record.

### The rest — play-surface polish, for w30 and beyond

| # | item | note |
| --- | --- | --- |
| 1 | mulligan is broken: after clicking mulligan the only live button is `Auto`; the hand should light up to pick a card to bottom | **Functional, not polish** — a London mulligan the player cannot complete. Wave 22 §L already fixed a version of this (`mulliganHand` in `match.ts`); check whether it regressed |
| 3 | a picker's `OK` / `Clear choice` should sit BELOW the selector panel, not at the bottom of a scroll | *"i have to scroll all the way to the bottom to click 'ok'"*. Applies to every selector, not just Rampant Growth |
| 4 | poison/infect counters are shown nowhere (the portrait did read 11 at game end) | Player counters, not card counters — a different place from wave 28's state layer |
| 5 | delete the `Leave` button; `Concede` is enough | |
| 8 | an auto-targeted effect still needs its arrow while it is on the stack | Fiend Hunter auto-targeted the only legal target and drew nothing |
| 9 | the graveyard is still double-stacked; make it single | `.seat__piles` splits `2fr / 1fr` |
| 10 | z-order: cards on board → effects on cards → popup modals | A `2 charges` marker drew over an open card selector |
| 13 | `Choose X` is a radio list; make it a drag left/right, **capped at the mana actually available** | The cap is the interesting half — it is a number only Forge can answer |
| 14 | draw changed power/toughness bottom-right, over where it normally sits | |
| 15 | in declare-blockers, draw an arrow from each attacker; blockers did not highlight blue | |
| 16 | delete the `Call Back` button | It is Forge's own `lblCallBack` / `InputAttack.canCallBackAttackers()` — it un-declares attackers. Removing it removes that ability; the operator has asked for it anyway |
| 18 | conceding was possible after the game had already ended | |
| 20 | the `sound on` control should be an icon, not the words | Wave 27 §F's mute. It is in `apps/ui/src/rooms/`, **not** the play surface, so it is not capped by the play lane and can ride any wave |

*(No item 19 was sent; the numbering is the operator's.)*

## Verified this pass (2026-09-29 — tracker, closing Wave 28)

Four lanes landed, **0.24.0**, CI `check` ✓ and `forge-e2e` ✓ on main's head.
Deploy real: the redeploy for `db2966e` finished 06:40:54Z and the bundle was
built eight seconds later, `/health` reports `bundle: ok`, and the process
restarted after it. Worktree and branch gone; the only live JVM is production's
warm spare. **Tracker's own `pnpm check`: 2759 passed / 22 skipped.**

- **Item 15 shipped, and the tracker's expectation was wrong.** The amendment
  (`fa963e2`) was written after the operator started the manager, and both the
  operator and the tracker assumed it would not be read. It was: it is on main as
  `8337bfe`, lane A's commit is titled *"a card's state is drawn…"*, and the seven
  `chips.push(...)` strings are gone from `Board.tsx`, replaced by a drawn state
  layer in `card.css` with `data-tapped` on the card. The rule
  ([[dispatched-wave-is-not-mine-to-edit]]) stands — it was luck, not method.
- **The manager caught a regression all four lanes missed.** Item 10 turned the
  seat counts into symbols, moving the digits into an `aria-hidden` span, and two
  places still scraped them as page text — one reported *"the opening hand was
  never dealt"* for a board that had dealt it. Verified fixed and pinned:
  `play.spec.ts:986` reads the `aria-label`, and `Board.test.ts:146` asserts it is
  `library 46`, so it cannot drift silently again.
- **The manager also got a diagnosis wrong and §A corrected it**, which is the
  behaviour the protocol wants: `retryLand` already guarded the phase at `:177`;
  the real defect was `atOwnMain` parsing Forge's prompt message, which can lag
  its own buttons.

### Item 4 is not done, and the wave file is why

The avatar reaches the table view and the room roster and stops there.
`adapter.ts:320` carries `avatarId?: string` and `apps/ui/src/room/avatar.ts`
resolves it, but `PlayerFace` still draws its generated bust. The manager traced
the remaining hop and §D confirmed it independently: `routes.ts` (§D) →
`play/socket.ts` (§B) → `play/match.ts` (§B) → `adapter.ts` (§A) — **three of
those four files were not §A's**, so the hand-off this wave file ordered lanes
around could never have happened inside it. Carried to w29 with the join key in
`docs/planning/wave28-evidence/D-avatar-field.md` §2.

### The planner note: waves are slow because of how the TRACKER cuts them

The manager measured its own clock at the operator's request — *"this process is
way too slow… i've had that issue several times already"* — and wrote
`docs/planning/wave28-evidence/manager-why-waves-run-long.md`. The findings are
about wave PLANNING, not tests, and they are recorded here because they are the
tracker's to fix:

- **Test execution was 10–20 minutes of a ~110-minute wave**; roughly 80% was
  agents reading, reasoning and editing. Making tests faster buys a rounding
  error. The instinct goes to the wrong lever.
- **§A took 42 minutes and started at minute 55.** Dispatched at t=0 beside the
  others it would have committed before §B did — **~55 minutes instead of 110+,
  for identical work and identical verification.**
- **"B before A" gated 100% of §A to protect ~10% of it** (four jvm test files).
  Order the TASK, not the LANE: *"§A does its jvm re-aim after §B reports;
  everything else starts now."*
- **"D before A" bought nothing**, because the dependency did not exist — see
  item 4 above. A dependency asserted in a wave file is a claim, and the tracker
  did not grep it.
- **Lane sizing was argued correctly and concluded backwards.** "The play UI
  cannot be split across lanes" is true; "therefore put eleven items in it" does
  not follow. If a surface can only be one lane, that lane IS the wave — so cap
  its item count. Three items per wave, more often, beats eleven in one.
- **Every "prove it by re-running" needs its own run budget in the same
  sentence.** The brief capped flake reproduction at three runs and said nothing
  about attribution runs, which then cost ~15 minutes of JVM clock — for the
  wave's single most valuable artifact (§B re-running each moved suite with its
  change reverted in place, to prove causation rather than assume it).

All six are now a tracker memory, and **w29 is cut to them**: every lane
dispatched at t=0, dependencies written as tasks, and the play surface capped.

## Queued for Wave 29 — three items that arrived after w28 was dispatched

**Recorded here because a visual instruction that stays in conversation gets
lost.** The "tab system" was said three times and never became a board row; that
is not happening again. All three land in `apps/ui/src/play/`, which w28's §A
owns, so none of them could have been added safely once that wave was running.

**15. A card's state is drawn, not written.** Operator, 2026-09-28: *"+1/+1 looks
really ugly, we need a better way to show that. actually all the text you
have written on the card looks ugly, we need to find a way to handle all of that
with effects."*

It is one function — `Board.tsx:889-897` turns seven states into STRINGS and
drops them on a ~70px tile, over real art:

```
if (entry.tapped) chips.push('tapped');
if (entry.summoningSick) chips.push('summoning sick');
if (entry.attacking) chips.push('attacking');
if (entry.blocking) chips.push('blocking');
if (entry.damage > 0 && boardPT(entry) === null) chips.push(`${entry.damage} damage`);
if (entry.token) chips.push('token');
for (const c of entry.counters) chips.push(`${c.count} ${c.name}`);
```

Three have conventional answers and are not open questions: **tapped rotates the
card** (which merges with w28's item 6, "creatures should tap when they are
attacking"), **damage is red on the P/T badge** (`boardPT` already half does it),
and **counters are a badge with a number** rather than `1 +1/+1`. Summoning sick,
blocking and token are a design job with real constraints: legible at ~70px, and
distinguishable from the SELECTION and ATTACK-INTENT outlines the gesture layer
already draws — so not a fourth outline colour, and preferably a different
channel (fill, tilt, desaturation, corner mark) so no viewer is told two things
in one hue.

**Art is not the problem, and this must not break it.** Card art DOES render in
the deployed app: the CSP allows `https://cards.scryfall.io`, `art-ids.json`
covers these cards (`Celestial Colonnade|WWK`, `Jace, the Mind Sculptor|WWK`,
`Slagstorm|MBS`, `Tragic Slip|DKA` all resolve), and `CardTile` falls back to the
text tile only when an image FAILS. The wave-27 evidence screenshot looks artless
because `e2e/play/browser.ts:43` aborts every off-loopback request on purpose —
**the tracker read that screenshot as evidence about the product and it was
evidence about the harness.** Any evidence screenshot for this item must be taken
with art loading or it proves nothing.

**16. An active conditional ability should show it.** Operator: *"things like
morbid should be visible when they are active. the 'orange glow' from hearthstone
was always nice for when cards special effects were active."*

**Two different things wear this coat, and only one is buildable today.**

- *"This card can do something right now"* — buildable. The wire carries
  `HasAvailableActions` and `CanPlay` (both `BooleanType`, `tier-c.ts:483,486`),
  and Forge's actionable set already reaches us as `setWeaklySelectable`. A glow
  driven by those is most of the visual effect the operator is describing.
- *"Morbid's condition is currently met"* — **not established, and the lane must
  check before promising it.** Nothing obviously on the wire says a specific
  conditional ability's condition is satisfied; the nearest candidates are
  `OverlayText` and `MarkerText` (`tier-c.ts:373-374`, real `CardView` getters).
  If Forge does not tell us, **computing it ourselves is implementing rules**,
  which this repo does not do — the answer would then be a bridge change, not a
  UI one. Ship the achievable glow; report on the other with evidence.

**17. The targeting arrow starts in the wrong place.** Operator: *"the arrow
drawing is very wonky, by default it points at player portraits which doesnt make
sense at all. when playing a card, it should get put in the 'decision area' and
the arrow should draw from there, at least thats whenever i'm playing a card that
has an arrow that needs drawing."*

Two changes: an arrow must not default to a player portrait as its target, and a
card being played should move to a staging area with the arrow originating there.
The staging area is close to the question panel w27 §B gave a fixed home, so
these want designing together rather than as two independent tweaks.
`gestures/arrow.ts` draws it; `e2e/arrow.spec.ts` measures its endpoints against
both cards' boxes and will need re-aiming.

### Tracker process note: do not edit a dispatched wave

Item 15 was written into `w28`'s wave file **after the operator had already
started the manager**, so it is in that branch's history (`fa963e2`) and almost
certainly was not read. Nothing was unpicked — rewriting history under a live
agent is worse than a stale docs commit riding along — but the rule is now
explicit: **once handed over, the worktree is the manager's.** New items go to
the next wave's file, which is what this section is.

## Verified this pass (2026-09-28 — tracker, closing Wave 27)

Six lanes, all landed, one push, **0.23.0**. CI on main's head: `check` ✓ and
`forge-e2e` ✓. Deploy real — bundle built 13:49:06.138, process started 13:49:08,
two seconds later. Worktree and branch gone. **Tracker's own `pnpm check` on
main: 2692 passed / 22 skipped**, run in a worktree with the corrected
`node_modules` layout, so it is a real check of `packages/**` too.

### Lane E is the wave's best work: there was no probe race

Wave 26 handed over *"the `play.spec.ts` probe race, undiagnosed"* and the
tracker carried it as a defect. It is not a race, and E proved it with counts
rather than argument (`docs/planning/wave27-probe-race.md`): **20 runs on an idle
host, 0 red; 15 runs beside 16 CPU burners, 10 red, always the same line**
(`expect(boardAfter).toBe(boardBefore)`). The probe never lost a race in 26
measured matches with 26 distinct match ids. What was actually there: two spec
defects, a floating promise that ate the error so the reported line was not the
line that failed, and a board equality that was comparing the MOUSE. Both fixed.

This is the third time on this host that contention has been reported as a
product bug — the tracker did it twice at wave 25's close. **Under load, suspect
the host before the code**, and say how many runs and under what condition.

### Five defects in MY wave file — four the manager found, one it did not

1. **`parity.test.ts` was in no lane's row** though §A necessarily moves the
   markup it pins, so the manager re-recorded it (`f724fea`).
2. **§B.4 demanded a screenshot with no path**, and
3. **§E demanded written evidence with no path** — so both landed in tmpfs and
   the manager had to rescue them into `docs/planning/wave27-evidence/`
   (`bffbdb4`). My own skill says a handoff pointing at a scratchpad has not
   handed off; I wrote two of them.
4. **§D.2 asserted that the vendored font CSS also claims `.pip`. It does not** —
   both files are `.ms`/`.ss` with zero `.pip`. A lane was told a false premise
   about its own subject.
5. **§A specified work wave 24 had already shipped.** The operator's placement
   model — snap to the next free slot, stack with an offset on a drop onto a card
   — is `dropOnCard` and `withMove` in `Board.tsx`, landed in `3db801c` and in
   the tree before wave 27 began: a drop on a card's top or bottom third stacks
   it, the middle reorders, a new permanent joins the end of its row, and
   attachments survive the move. Lane A was right to ship only the fit, and
   nobody recorded that the rest was already done. **The operator asked three
   times because they could not USE it** — cards were crushed unreadable at the
   real table width — which is exactly what §A did fix.

Four commands would have caught all of these and they are now a tracker memory:
what else pins each owned file, what generates each generated file, grep every
factual claim before asserting it, and name a repo path for every artifact a
done-when demands. Plus the habit none of them covers: confirm the work is not
already done.

### The manager's own finding, recorded because the next wave inherits it

It put `pnpm check` behind `build.lock` — the same lock as builds and the 40–57 s
e2e runs — though a check writes no shared artifact. Eleven full checks queued
behind one another for nothing, and every one came back red from other lanes'
mid-edits anyway. Its own prescription, which the next wave file should carry: a
separate `check.lock`, scoped suites per lane, **one** authoritative full check by
the manager, and an explicit run budget on any lane told to chase a flake.

### Leftovers

- `styles.css`'s `.pip--unknown` comment pointed at `/tmp/claude-1000/w27/D-pip`;
  re-pointed at the committed probe in this commit. `.pip--unknown` itself stays
  on purpose — it is the fallback for a token no font has a glyph for, and D kept
  it after measuring computed-style equivalence in a browser.
- `docs/planning/wave27-probe-race.md` §0 still cites `/tmp` lock paths in its
  reproduction commands. Harmless (they are lock files, recreated on use), noted
  so nobody reads it as a dead artifact path.

## Verified this pass (2026-09-28 — tracker, closing Wave 26)

Six lanes, all landed, one push, **0.22.0**. Deploy tree at `f544238`, bundle
built 08:49:40Z and pm2 restarted 08:49:42Z (restarts 2→3 — the restart followed
the install); CI on main's head: `check` ✓ and `forge-e2e` ✓; worktree and branch
gone. The wave also cleared a red already sitting on main (`LiveBoard.test.ts`,
`'Turn 11'` vs `'Turn 14'`).

- **`pnpm check` re-run by the tracker: 2638 passed / 22 skipped**, matching the
  manager exactly — and run against a **corrected** worktree (see the scaffolding
  finding below), so it is the first wave whose check the tracker can actually
  vouch for.
- **Lane E's jar-gated claims re-run one file at a time**: `board-play.jvm.test.ts`
  1/1 and `flow.jvm.test.ts` 7/7. CI never runs these, so this is the only
  independent check they get. **The click-a-land proof is back** — E built the
  per-seat `StopPolicy` `auto.ts` had listed as missing rather than deleting or
  weakening the test, which is what the lane was asked for.
- **Per-lane headlines re-checked in source**: A — `adapter.ts` reads `'Mana'`;
  B — `.board__bar` is gone from `Board.tsx` and `live-status` renders only in
  the five no-board states (`statusText` returns null for a live match, so a live
  board says nothing — the instruction honoured, with the degraded-state
  messaging kept); C — 14 `ms-` class sites in `ManaPip.tsx`; D — the nine pools
  now carry `colors` (1319 entries) and `manaCost` (1581) as maps beside an
  unchanged `cards` list; F — the room layer knows about drafted pools.
- **The committed screenshot is clean.** `docs/planning/wave26-question-panel-1280x800.png`
  is the repo's first PNG; `.gitignore:41`'s `!docs/**/*.png` has always allowed
  it and `*.png` still refuses one anywhere else (tested). Viewed it: the board
  draws cards as TEXT TILES, so it carries no card art, and the image-boundary
  gate runs against `apps/ui/dist` which a docs file never reaches.

### Two tracker errors this wave, both mine

**1. The wave file named the wrong generator, and that caused the only protocol
violation.** §D's row gave lane D `games/magic/packages/carddata/src/cli/build-pool.ts`. The
pools are generated by `games/magic/packages/deck/src/library/build-pool-fixture.ts` — which
each fixture says in its own `$comment` and `command` fields. D needed
`games/magic/packages/deck/src/library/pool-fixture.ts` and did not own it. **This is the
wave-16 lesson exactly** — "intersect every lane's file list AND check each lane
has the files it NEEDS" — and I did the intersection but spot-checked only the
lanes I guessed were risky. The check to add: for every file a lane is told to
CHANGE, confirm from the artifact itself what produces it.

**2. Worktree `node_modules` symlinks made every lane's check vacuous for
`packages/**`, and I have been scaffolding it that way since wave 18.** pnpm's
workspace links are relative (`@hadoku/carddata -> ../../../../games/magic/packages/carddata`),
so symlinking `apps/ui/node_modules` to the main checkout resolves them from the
MAIN CHECKOUT — the deploy tree. Measured: an edit to a worktree's
`games/magic/packages/carddata/src/index.ts` is invisible through
`apps/ui/node_modules/@hadoku/carddata`, whose realpath is the deploy tree. So a
green worktree check proved nothing about a `packages/**` change, and silently
tested against whatever the deploy tree held. Fixed scaffold and the one-line
verification (`realpath` must land inside the worktree) are in the tracker's
memory; no wave shipped a defect through it, but nine waves could have.

### A third error, in the layout spec rather than the wave file

`board-layout-2026-09-27.md` was drawn on a 1280×800 canvas as if the whole width
were the table. It is not: the app's room chrome takes a ~320px chat column, so
the table gets ~960 at that viewport. The lanes applied the operator's
percentages to the table, which is the sensible reading, but the drawing implied
more room than exists and the result is cramped. Visible in the committed
screenshot at 1280×800: the control labels truncate to **"Full c…"** and
**"Conc…"** at the 112px width the operator drew, and at least one battlefield
row compresses its cards until their names overlap and are unreadable. **The
blocking wants re-drawing against the real table width**, not against the page.

### Found while closing: a cancelled CI run leaks Forge JVMs

Two orphaned bridge JVMs were alive on the host at close, 11h34m old, holding
380 MB, reparented to systemd, with their run directories already deleted —
`…/actions-runner-hadoku-cardtable/_work/…/e2e/.run/play-work/stack-RWQANz/spare-*`.
One stack directory, two spares, so this is one run that died rather than every
run leaking: the harness reaps in `afterAll`, which does not run when the job is
killed, and the runner then wipes the workspace out from under live processes.
Killed by the tracker. **Worth checking after any cancelled `forge-e2e` run**, and
worth a boot sweep on the runner if it happens twice — the pool already has one
(`sweepOrphans`), it simply never runs there.

### Hand-backs, carried forward

- `styles.css` still holds the pre-D20 `.pip` section (16 rules) that C's shim
  now duplicates — delete it and the shim collapses.
- `Board.tsx:756` still rewrites `{T}` to the literal word `TAP` in rules text,
  while `ManaPip` now knows `T: 'tap'` and `CardTile` renders `ms-tap`. One
  replace to remove.
- The cost map wants serialising so the room screen's deck dropdown can show
  colours (D shipped it for `DeckView` and `DeckBuilder` only).
- The `play.spec.ts` probe race is undiagnosed.
- **Nothing can set a seat strict from outside**, which is why §B could not
  screenshot a live payment. E built the per-seat policy; a route or env to
  select it is the missing half.

## Verified this pass (2026-09-27 — tracker, closing Wave 25)

Six lanes, all landed, `f83b300..82ceea1`, one push. **Verified from artifacts.**

- **Deploy is real, not merely published.** The redeploy for `82ceea1` finished
  `2026-09-28T04:00:36Z` and the process restarted 13 s later at 21:00:49; the
  deploy tree carries `82ceea1` and both apps at **0.21.0**.
- **CI run 36375912499** on main's own head: `check` success, `forge-e2e` success.
- **`pnpm check` re-run by the tracker: 2577 passed / 22 skipped**, matching the
  manager's number exactly (baseline 2496/20).
- **Teardown confirmed**: w25 worktree gone, branch `w25` deleted, `forge/` still
  registered in the deploy tree, no leaked JVMs (the one live bridge is
  production's own warm spare).
- **Every lane's headline re-checked in source by the tracker**: A — `PUT …/deck`
  400s a body carrying `rules` with a message naming who owns the format, and
  `you.leader` is per-caller; B — `constructed.test.ts` has both "gives the
  LEADER a control that moves it" and "gives a NON-leader no pool control at
  all"; C — the cluster is 288×**102** (was ×153) with grid areas
  `ok/cancel` + `leave/full/conc` and no says or log row, the rail is
  `right: 2px` and the step name flipped to `right: calc(100% + 4px)`; D — see
  below; E — the hand takes `arranging.dropInto(e, 'hand')`; F —
  `promptCardTile(forgeId, name, setCode, label?)` separates identity from
  display, documented against the `Mox Opal (130)` case.

### The mutation counts the note did not carry — one held, one did not

The wave file required "reverted: N of M fail; restored: M pass" with real counts
for §D. The closing note carried none, so the tracker ran them:

- **The unpayable-cost cancel arm is guarded.** `decideCancel` forced to
  `return null` → **4 of 131 fail** in `auto.test.ts`; restored → **131 pass**.
- **Item 3's silence is guarded — my first answer here was wrong.** I mutated
  `match.ts` to re-add `this.say(s, \`auto-passed ${phase}\`)` and ran
  `match.test.ts`: 60 passed, so I recorded the guard as missing. It is not.
  The guard lives in `auto.test.ts` — *"passes a stop with nothing to do, presses
  OK exactly once, and says NOTHING (item 3)"* asserts `says(h, 0)` is empty —
  and against THAT suite the same mutant gives **1 of 133 fail; restored, 133
  pass**. The lesson is mine: a mutation test proves nothing about the suite you
  did not run, and "which suite owns this behaviour" is a question to answer
  before mutating, not after.

### Two claimed reds that were the tracker's own contention

Running all seven `*.jvm.test.ts` in one `vitest run` starts a Forge JVM per file
in parallel. `flow.jvm.test.ts` came back 7-skipped with a setup timeout and
`prompts.jvm.test.ts` failed its LEAK CHECK. Re-run one at a time: **flow 7/7
passed, prompts 3/3 passed.** Both reds were contention. The two most alarming
signatures in this repo are a leak failure and an `until` timeout, and both were
mine — the durable lesson is saved, and the manager's jar-gated claim stands.

### Accepted deviation: §C kept `live-says`

The wave file said `live-says` goes. C **moved** it into the collapsed log panel
and kept the test id, because it is the only place Forge's own message text is
readable and `e2e/play.spec.ts` — another lane's file — finds it by that name.
The element is always in the DOM and merely `hidden`, so the corner no longer
shows prose and a cross-lane spec still works. Better than the brief; recorded
rather than counted as a miss.

### Left over, and why each is not a failure

- **Item 6 (Galvanic Blast) ships unclosed, correctly.** D measured it against a
  real Forge instead of guessing: `readPromptFacts` read the `{R}` window as
  `sources: [16, 57]` resolving to `["Island", "Mountain"]`, so the guard that
  returned null is the SOURCE COUNT. Forge's payment-mode actionable set is every
  card in five zones with ANY playable mana ability
  (`PlayerControllerHuman.java:1533-1535`), so an Island is offered while `{R}`
  is being paid — and **nothing on this wire tells "one Mountain and one Island
  for {R}" apart from "two Mountains for {R}"**. Deciding an Island cannot pay red
  is a rule, and this file implements none. D added the policy value that would
  close it (`PaymentPreference: 'forgeAuto'`, press Auto whenever Forge's Auto is
  live) and deliberately did not default it. **That default is an operator
  decision**, and it is the difference between item 6 closing on a one-line flip
  and waiting for the bridge work.
- **Draft-then-play-a-human has no path at all.** Confirmed: a room's pool is a
  `FormatId`, a human match must start from a room (`routes.ts:731`), and a
  drafted pool cannot be named as a room's format. A's change — mandated by the
  wave file — removed the server affordance that could have carried it. **It cost
  no working feature** (the UI only ever posted `{ room }`, and the deck dropdown
  only ever offered library decks), but for a project whose first line is *"cube
  drafting + Magic play for a private friend group"* this is the headline gap.
  It wants a room pool that can name a drafted pool.
- **The turn bar and the `Seat 1, live.` status line are still there.** Not a
  wave-25 miss — the wave file never mandated their removal; the operator's
  blocking (`board-layout-2026-09-27.md`) did, and that is the next wave.

## The board's blocking, and the lesson about visual instructions

**`docs/planning/board-layout-2026-09-27.md` is the operator's own layout**, made
by dragging the real regions on a 1280×800 canvas
(https://claude.ai/artifact/YVxEMT7bfxyK6zcgdcivDN, saved in that artifact's
store at `layout/current`). It is a spec to implement: a left column per seat
with the portrait above the graveyard, four rows with the hands outermost, and
the stack, the question panel, the phase rail and the controls as overlays over
the right end of the board. The turn bar and the `Seat 1, live.` status line are
deleted. Cards snap to the next free slot and stack with an offset when dropped
on each other. **Ordering: wave 25 lands first; this is the wave after**, and
that file lists which of wave 25's lanes are steps toward it and which two of its
decisions it supersedes.

**The lesson, recorded because it cost four rounds.** The operator asked three
separate times for the board's card layout not to be *"this sort of tab system"*,
and it never became a board row — so it was never in a wave, and each time it was
answered with a guess in prose. A visual instruction is not a remark; it is an
item, and it goes on the board the first time it is said. The fix that finally
worked was to stop describing and hand over a canvas, which settled in one round
what four rounds of words had not: the tab system is `ZoneShell`'s labelled
panel.

## Presentation (PR-8) — what exists, what doesn't, what gates it

**D20, 2026-09-27: the symbols are not ours.** Operator: *"naw we're not drawing
our own"*, supplying `keyrune-master.zip` and `mana-master.zip`. Recorded in
`docs/LICENSING.md` §3.2 with what each licence actually says — the two packs are
NOT the same position, and the difference is worth knowing:

| pack | covers | licence | position |
| --- | --- | --- | --- |
| **Keyrune** 434 glyphs, `keyrune.woff2` 144 KB | set symbols; all **12** codes our nine eras need (`AVR DKA ISD M11 M12 M13 MBS NPH ROE SOM WWK ZEN`) | glyphs **GPL 3.0**, font **OFL 1.1**, © Andrew Gioia | **strong** — glyphs *redrawn by hand*, distributed under a stated nominative-use rationale citing WotC's own WPN policy, and GPL-3.0 matches this repo's own licence |
| **Mana** 308 glyphs, `mana.woff2` 187 KB | every token `ManaPip` parses: `W U B R G C S X`, 0–20, tap, hybrid `ms-wu`, twobrid `ms-2w`, Phyrexian `ms-bp`/`ms-wup` | font **OFL 1.1**, CSS **MIT** | **weaker** — its README says *"all mana, tap, and card type symbol images are copyright Wizards of the Coast"*. The OFL covers the wrapper; the artwork is attributed upstream |

Better than the route it replaced either way: the alternative was
`svgs.scryfall.io`, which is WotC's own files with no grant to us at all.

Three things checked so the build has no surprises:

- **The image gate needs no change.** `scripts/d13-gate.sh` matches
  `(jpe?g|png|webp|gif|avif)`; a `woff2` is neither an image file nor a
  `data:image/…` URI. Both fonts pass as they stand.
- **`.gitignore` does not block fonts** (`*.jpg`, `*.png`, `cards/` only), so
  the two `woff2` can be committed. 331 KB for both, whole. Only 12 of
  Keyrune's 434 glyphs are ever used, so **subsetting is an obvious follow-up**
  — not a blocker, and it costs a `fonttools` build step.
- **Do not ship `mplantin`.** The Mana pack bundles a Plantin-alike text face;
  Plantin is Monotype's, it is a separate and worse question, and we need none
  of it.

`ManaPip.tsx` keeps its token parser — `W/U` → hybrid, `2/W` → twobrid, `B/P` →
Phyrexian — which maps 1:1 onto the font's `ms-` classes. Only what it RENDERS
changes: a class instead of a letter. The seam that made this a small job is the
one the file already had.

**Still open, and still the operator's:** the two zips sit untracked at
`temp/` (8 MB). The tracker did not delete them; the build lane extracts the two
`woff2` it needs and `temp/` is the operator's to clear.

Measured 2026-09-27, not assumed:

- **Sound: nothing exists.** `Audio`, `AudioContext`, `playSound`, `.mp3`, `.ogg`
  return zero hits across `apps/ui/src` and `packages`. Greenfield, which is the
  good news — there is no legacy audio layer to unpick. The operator's list: UI
  sounds for hover, drag and button select, and by implication the game's own
  events.
- **Arrows: half exist.** `gestures/arrow.ts` draws the targeter while a pointer
  drags, and `e2e/arrow.spec.ts` measures its endpoints against both cards'
  boxes. What does not exist is an arrow driven by a GAME EVENT — a spell
  resolving onto its target, damage — which reads off the wire rather than the
  pointer. That is an extension, not a new capability.
- **Card effects: nothing exists.** No distortion, no transform on a card when
  something happens to it. `card.css` is a static face.
- **Board and UI art: nothing exists**, and `ManaPip` is a CSS gradient standing
  where a drawn symbol goes (`styles.css:572-577`).

Three decisions gate the programme, and none is a code question:

1. **Where sound files live.** `.gitignore` refuses `*.jpg` and `*.png` but says
   nothing about `*.mp3`, `*.ogg` or `*.wav` — that is an accident of the D15
   image rule, not a decision. The same argument applies (bundle weight, and art
   being re-sourceable), so the answer is almost certainly `cdn.hadoku.me`
   alongside the art, with a lookup like `games/magic/packages/carddata/src/art` has.
2. **One seam, or twelve call sites.** Card art survived because it has exactly
   one resolver and one `<img>`. Sound needs the same discipline before the first
   `new Audio()` is written, or it will end up scattered through every component
   that wants a click.
3. **The trademark line is a deliverable, not a footnote.** No mana symbols, set
   symbols, tap symbol, card frames or wordmark — CLAUDE.md, and it is one of the
   four things holding the licensing posture up. So a drawn symbol set is itself
   a piece of work to commission or generate, not a detail of some other lane.

Also open, and relevant: **`apps/ui/src/draft/art-manifest.json` has zero
entries**, so every card in the app resolves to `cards.scryfall.io` today. The
lookup layer is built and correct; nothing has been put in it.

## Board

Status: `todo` · `wave-N` · `blocked` · `done` · `watch`

### PR-1 Ground truth

| Item | Status | Owner | Evidence checked |
| --- | --- | --- | --- |
| pnpm workspace, tsconfig, lint, vitest, CI | **done** | A `5b41cc1` | clean-clone `pnpm install --frozen-lockfile` **exit 0**, `pnpm check` **exit 0**. Gate mutation-tested: typecheck→2, lint→1, test→1, all restored to 0 |
| Maven user-local install | **done** | B `9f6f953` | Maven 3.9.16 → `~/.local/opt`, SHA-512 verified, no sudo |
| JDK user-local install | **done** | B `9f6f953` | **new row.** `openjdk-21-jre` has no `javac`; Temurin 21 → `~/.local/opt`. D14 amended |
| Stock `mvn install` of Forge passes | **done** | B `9f6f953` | `-pl forge-core,forge-game -am -DskipTests` exit 0, **13.2 s warm / 27 s cold** |
| Sentry stubbed out of engine | **done** | B `9f6f953` | overlay under `scripts/spike/`, NOT a patch to `forge/`; 2 stub classes, 5 members |
| **`forge-core`+`forge-game` → WASM GC (go/no-go)** | **done — NO-GO** | B `9f6f953` | 30 missing classlib APIs, no artifact. Manager reproduced: `run.sh wasm` exit 1. **D7 settled.** Root cause: TeaVM ships 0 classes in `java.util.concurrent.locks`; Guava `LocalCache$Segment` extends `ReentrantLock`; `Game.java:97` builds an `EventBus` |
| JVM headless engine runs a real interaction | **done** | B `9f6f953` | **new row.** 33,752 card scripts, 95,746 printings in 1.6 s; Glorious Anthem → Grizzly Bears 3/3, no `forge-gui`/`forge-ai`. Manager re-ran: exit 0 |
| Scryfall terms verified | **done** | C `7db43ca` | **The 403 was a phantom.** Manager re-ran: no UA/Accept → **400** quoting Scryfall's own rule; honest UA+Accept → **200**; `server: cloudflare`. It was bot-filtering of the fetching tool's egress, not policy |
| Card data ingest | **done** | C `7db43ca` | `pnpm --filter @hadoku/carddata sync` ran against live bulk data: 38,740 cards, 0 skipped, exit 0. Zero runtime deps |

### PR-2 Draft

| Item | Status | Owner | Evidence checked |
| --- | --- | --- | --- |
| Import Forge's `.draft` recipes (94) | **done** | A `ae5a076` | All 94 in `drafts/`. Tracker re-ran `cmp` on the 94 **committed git blobs** vs source: **0 differing**, and **2 blobs still CRLF** — `drafts/.gitattributes` (`*.draft -text`) is what preserves that; the root `* text=auto eol=lf` would have silently rewritten them. 8th key `CustomRankings` parsed too (`CustomLimited.java:123`) |
| Card resolution: `Name\|SET` → real card | **done** | A `ae5a076` | **49,337 of 49,345 resolved (99.984%); 93 of 95 cubes at 100%.** Tiers: 989 name+set+collector, 48,274 name+set, 74 name-only. The **8** failures are Scryfall data gaps (2 Arena `A-` rebalanced, 6 unspoiled), returned as values, never guessed. `games/magic/packages/carddata/reports/cube-resolution.json` is the committed artifact and `resolve.test.ts` gates it |
| Two-faced cards written by front face alone | **done** | A `ae5a076` | **new row.** **942 references** write `Delver of Secrets` where Scryfall's `name` is `Delver of Secrets // Insectile Aberration`. Without front-face matching only **12 of 95** cubes resolve. This was the lane's real technical risk, and it was invisible in the planning numbers |
| Forge→Scryfall set-code translation | **done** | A `ae5a076` | **new row.** **26 of 388** set codes genuinely need translating, over 679 card lines; Forge's own `ScryfallCode` table (679 edition files → 760 keys) supplies them. `set-codes.generated.ts` |
| Import Forge's cube lists | **done** | C `7db43ca` | **95, not 96.** `res/cube/` = **95** `.dck`, all imported byte-identical (`diff -rq` clean). The 96 came from `res/draft/`, which has 96 *entries* = 94 `.draft` + a `rankings/` **directory** + `rankings_cubecobra.txt`. **Corrected 2026-09-14:** the board said "1 `.rankings` file"; `ls -F` shows `rankings/` is a directory. A `.dck` parser + 29 tests ship with it |
| **Pure draft engine (no transport)** | **DONE** | `2658ddf` | `@hadoku/draft`. Seeded + deterministic (`Math.random` banned; bot rngs keyed by seed+seat+pack+pick, so a human picking in a different order cannot change bot behaviour). Rejections are values, never throws. Seats consumed from `@wolffm/rooms-protocol@0.38.111` **including the W3 seat reservations**, wired at a 120 s TTL. 26 engine tests + 4 against Forge's **real** cube lists; a real 540-card Vintage Cube drafts to completion, 360 unique cards, 0 duplicates. Replay mutation-tested: non-determinism in the rng fails 2 tests |
| ~~superseded engine row~~ | — | — | **Lane B was never dispatched.** Gate `npm view @wolffm/rooms-protocol version` → **E401**; `NODE_AUTH_TOKEN` **unset**. The wave plan's own instruction was "if that returns E401, do not dispatch B", and the manager followed it rather than working around the credential. O2 settled TS; the design stands untouched. **Wave 3, the moment P1 clears** |
| ~~Wire schema (Zod, `packages/shared`)~~ | ~~BLOCKED — not built~~ **superseded: built in W3, extended in W5** | — | **new row.** Same gate as the engine — it was lane B's other half. `packages/shared` is still an empty directory. Lane C's fixtures are written against the §B.5 **prose** envelope instead, so the schema has a contract to satisfy the day it exists |
| Pack generation rules | **not built** (lane B) | — | **The "no oracle" risk does not apply to cubes.** Across all 94 `.draft` recipes: **91 are `Booster: 15 Any`** (corrected from 92 — 90 clean + 1 with trailing whitespace, which is what a naive `uniq -c` misses), plus `16 Any`, `9 Any`, and **exactly 1** rarity-slot recipe. 93/94 `Singleton:True`, 93/94 3 packs × 8 players |
| Draft UI in the canvas slot | **done** | C `1a7a2f4` | `@hadoku/ui` renders a pack fanned for picking, the pool grouped by mana value, pack/pick counters, `seq`, and a seat bar — from **5 committed fixtures**, 63 tests. No socket, no room chrome, no `@wolffm/watchparty-ui` (greppped in the **diff**, exit 1). Cards drawn by us: zero `<img>`, zero `url()`, pips are our own circles, `{T}` renders as the word TAP |
| **Hidden-information split holds** | **done** | C `1a7a2f4` | **new row.** The spectator payload is **1,077 bytes**, `viewer:{"kind":"spectator"}`, no pack and no pool. Tracker diffed it against the seat-3 payload's 30 card names: **0 leaked**. Mutation-tested — injecting seat 3's 19-card pool fails the suite (exit 1) |
| **B↔C integration check** | **outstanding** | tracker | **new row.** §C's done-when is half-open: "`apps/ui`'s fixtures parse under lane B's Zod schema" cannot run while B does not exist. When B lands, run its schema over `apps/ui/src/draft/fixtures/*.json`. **Per the wave plan a failure there is a lane C bug, not a B bug** |
| `.dck` export | **done** | B `a766665` | `@hadoku/deck` — pool→deck model + a Forge `.dck` **writer**, 1,408 lines, round-tripped over **all 95 cubes**: 79 byte-identical once header casing is restored, 92 identical modulo the losses `parseDck` itself imposes, and the 3 that differ each mix `Name\|SET` and `Name\|SET\|1` in one file — which **Forge's own `CardRequest` cannot represent either**. Zero external deps |
| ~~**Pure draft engine (no transport)**~~ | ~~BLOCKED — 2nd wave~~ **superseded: shipped `2658ddf`, see the DONE row above** | — | **Lane A never dispatched, again.** Same gate, same E401, same unset `NODE_AUTH_TOKEN`. The manager obeyed the wave's own "do not dispatch on E401" instruction both times, which is correct and is why the hole is clean rather than papered over |
| ~~**Wire schema (Zod, `packages/shared`)**~~ | ~~BLOCKED — 2nd wave~~ **superseded** | — | **2026-09-16: `packages/shared/src` holds `draft.ts`, `wire.ts`, `semantics.ts`, `index.ts` and `wire.test.ts`.** Originally: `packages/shared/src` is still `.gitkeep`. It was lane A's other half |
| **Envelope needs an `epoch` (W4)** | **DONE** | `2658ddf` | Envelope carries `{epoch, seq}` — a `rooms-protocol` `SeqCursor`, so `classifySeq` runs over it directly. All five fixtures updated |
| ~~superseded W4 row~~ | — | — | Tracker-found. Lane A's step 7 carries it; A did not run, so the five fixtures still have `seq` and no `epoch` |
| Wire the UI to a live engine | **DONE** | `2658ddf` | The app boots into a **live draft**; the 5 fixtures became the regression net behind a source switch. `types.ts`'s mirror and `validate.ts`'s hand-rolled checker both had explicit deletion conditions — both met, both deleted, module paths kept as re-exports so 12 importers did not move. **Played in a browser:** picked Mana Drain from the opening pack, packs passed, pick 2 of 15 arrived with 14 cards, seq 17 |
| **B↔C integration check** | **DONE** | `2658ddf` | Wave 2's outstanding item. All five committed fixtures validate under the schema, asserted in `engine.test.ts` and `fixtures.test.ts` |
| ~~47 of 540 cube cards do not resolve~~ | **FIXED — and it was never the set codes** | us | **The tracker's diagnosis was wrong.** Every failing card had a *known* Forge code that translated fine — `isKnownForgeSetCode` true, `toScryfallSetCode` non-null for all of them. The real cause: we synced `oracle_cards`, which carries **one** printing per card, and for 41 of these Scryfall's chosen representative is a **digital-only** printing, which the resolver correctly refuses. Lion's Eye Diamond, Mox Diamond, Bazaar of Baghdad, Cabal Ritual — ordinary paper cards with a digital representative. Switching the default to `default_cards` (every printing, 78 MB vs 24 MB) takes it to **534/540**. The remaining **6 are genuinely absent from Scryfall**: all `OM1` / "Through the Omenpaths", a Forge `Type=Online` set. 534 is the ceiling from this data source, not a bug |
| **A third source: a real socket** | **done** | H `2e88af1`, E `fcf8c13` | `App.tsx` offers `live` · `fixtures` · `socket`, and `DraftScreen`'s props did **not** change to add it — the interchangeability the fixture lane was built for, spent as intended. `live` and `fixtures` still work untouched (21 + 15 tests, neither file edited) |
| **Two browsers drafting one pod** | **NOT VERIFIED** | — | The done-when of both §E.6 and §H.5, and the point of PR-2. No lane claimed it; a test runner cannot. Settle by opening `https://hadoku.me/cardtable/` in two friend-authenticated contexts, Source → "Server", same draft id, pick in one and watch the other, then refresh one mid-draft |
| **Demo pool is committed (232 K)** | **done** | `2658ddf` | **new row.** `apps/ui/src/draft/pool.json` so the UI builds from a clean clone without a Scryfall sync. Gameplay text only: 13 named fields, **no image field, no URL anywhere**. `build-pool` refuses to write a pool that fails that check. The first version of that control fired on **"Phantasmal Image"** and **"Nissa's Pilgr*image*"** — it scanned free text; it now scans field names and URL shapes |

### PR-3 Room module

| Item | Status | Owner | Evidence checked |
| --- | --- | --- | --- |
| P0 stable `ParticipantId` | **done (theirs)** | watchparty | **`@wolffm/rooms-protocol@0.38.109`**, `participantId.d.ts`. Three tiers `fk:`/`dev:`/`eph:`, digests not credentials. Read out of the published tarball |
| P1 seats/roles | **done (theirs)** | watchparty | `seats.d.ts`. `SeatId` **is** the order; sticky across reconnect; `kind:'bot'` + `padWithBots` with positional `bot:<n>` ids; humans evict bots; `capacity`. Its own header cites *"in a draft the pack passes left, then right, then left again"* |
| P2 carve + publish `0.x` | **done (core)** | watchparty | **`0.38.109`**, three packages, verified with `gh auth token`. **`@wolffm/rooms` never shipped — renamed `@wolffm/rooms-protocol`** (still E404 under the old name, which is what made this look blocked). `rooms-protocol` is zero-dep; `rooms-server` peers `socket.io` |
| P3 per-recipient emit — **design** | **done** | D `81583ae` | `docs/requests/P3_PER_RECIPIENT_EMIT.md`. Carries a **correction to their own §4** — see D11 |
| P5 service participant — **design** | **done** | D `81583ae` | `docs/requests/P5_SERVICE_PARTICIPANT.md`, five-state lifecycle |
| P6 persistence — **design** | **done** | D `81583ae` | `docs/requests/P6_PERSISTENCE.md`, `RoomStore` in-memory by default |
| P4 ask/correlation — **clean-room spec** | **done** | E `e359649` | `docs/requests/P4_ASK_REGISTRY.md`. Firewall held: fresh agent, contamination grep over the doc returns nothing. Read-list is self-reported |
| **Deliver P3–P6 to hadoku-watchparty** | **done, but STALE and unpushed** | E `fd584664` | Delivered on branch **`cardtable-w2-requests`** in their repo — 5 files under `docs/requests/`, their `main` untouched, no PR (per the brief). **Two caveats, both live:** the branch has **no upstream** (never pushed), and it was written against `0.38.109` while they shipped `0.38.110` **mid-wave**. Needs a re-read and a rebase off `98610f42` before it is sent |
| P3 trimmed against shipped code | **done** | E `169cb9c` | Four asks deleted as already-shipped. The line that forced it, verbatim at `rooms-server/src/emit.ts:19`: `/** Droppable, EARLIEST FIRST. An event in neither list is never dropped. */` — plus `thresholdBytes:16`, `highPriority:18`, `lowPriorityOrder:20`. What survives: per-participant `seq`, the shed-envelope rule, fail-closed projections |
| **P3 — socket server + per-seat emit** | **done** | E `fcf8c13` | `apps/server/src/room/**`. `socket.io` on the existing express app; `io.engine.use(edgeProvenance)` then an `io.use` tier check, so the socket inherits the friend gate with **no second auth scheme**. Per-recipient payloads via `emitPerRecipient`; `broadcastToRoom` is not reachable from that file. 44 tests. **Tracker drove the BUILT bundle with a real socket.io-client:** no headers, forged `X-Hadoku-Tier: admin`, and forged `friend` all → REFUSED (`not found`); forged `friend` is refused because `EDGE_AUTH_SECRET` unset ⇒ `sanitizeHeaders` fails closed |
| **P4 — ask registry (MIT, clean room)** | **done** | F `a530349` | `packages/room-ask/**`, 23 tests, all seventeen of `P4_ASK_REGISTRY.md` §4's A-1…A-17 plus three for its own decisions. `"license": "MIT"` with its own `LICENSE` and a clean-room header on all six sources — the one carve-out in a GPL repo. Firewall: fresh agent, contamination grep for Forge vocabulary returns only the licence headers. Read-list self-reported, as with the spec |
| **P5 service participant + P6 persistence** | **done** | G `0465c08` | `packages/room-store/**`, 69 tests over 6 files, in-memory by default. Five-state service lifecycle (`lost` entered by the room's clock, not the peer); `RoomStore` with snapshot/restore, quarantine, and a **real** `SIGTERM` test that forks a child process rather than mocking the signal |
| **Client socket driver** | **done** | H `2e88af1` | `apps/ui/src/draft/socket.ts`, 28 tests. `classifySeq` on every inbound envelope; `duplicate` drops and **never** resyncs. `live` and `fixtures` untouched and still selectable — socket is a **third** source, not a replacement |
| **Wire envelope** | **done** | H `20346e1` | `packages/shared/src/wire.ts`, 20 tests. One socket.io event name per **direction** carrying a tagged union, so there is one handler per direction and no unvalidated entry point. Client→server schemas are `z.strictObject`: a browser supplying `participantId` is a parse **error**, not a stripped field |
| **`@hadoku/room-ask` — declined by watchparty** | **needs an operator decision** | us | Built because the operator asked for the full P3–P6 set, and because PR-4 play will need it. **A draft pick is an event, not an ask** — the wave file says so. Nothing imports it today |
| ~~**`emitPerRecipient` missing (W1)**~~ | **CLOSED — they fixed it** | watchparty | **Closed 2026-09-14.** Their `e58e3005` *"give SKIP its function, and ship the reconnect contract (W1, W2)"*. Verified in their source: `emit.ts:121 export function emitPerRecipient`, plus `emitToRole:148`, at **`0.38.110`**. The sentinel now has something to pass it to. Lane E reported the defect; they had already fixed it by the time the wave closed |
| ~~**`@wolffm/rooms-client` (W2)**~~ | **CLOSED — they shipped the contract we asked for** | watchparty | **Closed 2026-09-14.** We agreed with the deferral and asked instead for the reconnect/resync/identity-reassert **contract** in the zero-dep `rooms-protocol`. It exists: `rooms-protocol/src/resync.ts` exports `SeqCursor`, `classifySeq`, `missedCount`, `needsResync`, `RosterIdentity`, `IdentityReassert`, `resolveIdentityReassert`, re-exported from `index.ts:15`. **This is what P6's "survive a restart and a refresh" binds to** |
| ~~**Envelope needs an `epoch` (W4)**~~ | **CLOSED — see the PR-2 row** | us | **new row, ours not theirs.** Found reading `rooms-protocol@0.38.110` as its first consumer. `SeqCursor` is `{epoch, seq}`; all five committed fixtures carry `seq` and **no `epoch`**, so they cannot use `classifySeq`. The epoch separates "missed events" from "server restarted and recounted" — opposite responses, and the second **is** P6's restart case. Their `resync.d.ts` header says `lastEventSeq` is stamped only on watchparty's control events and an app wanting gap detection stamps its own cursor |
| **`SKIP` arm doesn't constrain (W5)** | **watch — possibly moving** | watchparty | **2026-09-14:** an untracked `apps/server/test/emit-payload-types.test-d.ts` sits beside a modified `emit.ts` in their `rooms-resv` worktree. Uncommitted; not shipped. |
| ~~superseded W5 row~~ | — | — | **new row.** `emitPerRecipient`'s `build` returns `unknown \| typeof SKIP`, and `unknown` absorbs the union — tsc 5.9.3 resolves it to plain `unknown`, so the SKIP arm type-checks nothing. Cosmetic today. Raised with the seat answer |
| **`ClientMeta.socketId` is one string (W3)** | **open upstream; we guard it locally** | watchparty | **Re-reproduced 2026-09-16 against the shipped `0.38.111`** — unchanged. Wave 5 lane E takes option (c), the host-side guard: after `leaveRoom`, if `clientByParticipant` still finds a live client for that id, `seatParticipant` returns them to the remembered seat. Mutation-tested — delete the guard and 3 tests fail, the socket-level one as `expected null to be +0`. See the Watches entry. **Every other `rooms-server` consumer still has this bug.** Originally: **found by lane E reading their source rather than their docs.** P3 §3.2 asked for `sockets: Set<string>`; what shipped is `state.ts:16 socketId: string`. On a refresh, `leaveRoom` can unseat a participant who is already back on a live socket. E reproduced it against their real `seats.ts` — the participant ends `spectator` with their seat empty. Closes when they confirm the ordering or take one of the three fixes |
| CI must use `HADOKU_NPM_READ_TOKEN` | **no longer vacuous — one caveat** | A `5b41cc1`, W5 | **Re-checked 2026-09-16.** `gh secret list` is **non-empty** (`HADOKU_NPM_READ_TOKEN`, `HADOKU_SITE_TOKEN`), and the repo now genuinely depends on `@wolffm/rooms-protocol` **and** `@wolffm/rooms-server`, so the path is no longer structurally dead. CI green on `5cc9773` installed 307 packages with `scope: @wolffm`. **Caveat, and it is this repo's own trap:** the runner is self-hosted and warm (`reused 299`), so a cached store can satisfy the install without ever hitting the registry. Settle with a cold runner or `pnpm store prune` before install |

### PR-4 Play

| Item | Status | Owner | Evidence checked |
| --- | --- | --- | --- |
| `case "server":` headless mode | **spiked — viable** | D `df716ef` | **Forge runs headless.** `SimulateMatch` played a full AI-vs-AI game to a damage win on turn 12, exit 0, no display, no X server, no network; actual output in `docs/spikes/headless-server.md`. `case "server":` itself reaches its arm headless and exits 0 — **the scaffolding works, only the body is missing.** Build: `mvn -B install -pl forge-gui-desktop -am -DskipTests`, 69 s cold / 15.9 s warm |
| **A headless net harness already exists in-tree** | **found** | D `df716ef` | **new row, nobody had budgeted for this.** `forge-gui-desktop/src/test/java/forge/net/` is **3,919 lines**: `HeadlessNetworkGuiGame`, `HeadlessNetworkClient`, `HeadlessGuiDesktop`, a `MultiProcessGameExecutor`, and an integration test that calls `FServerManager.startServer(port)`. **PR-4 is not greenfield** |
| `ProtocolMethod` surface | **measured** | D `df716ef` | **60 methods, not 62** — tracker re-derived independently from the enum: **45 SERVER / 15 CLIENT**. **38 required at the w1 measurement** (29 s→c + 9 c→s), 20 not, **2 dead** — superseded: forge-wire now models **40** (w19 lane B re-derived; see `games/magic/packages/forge-wire`) (`setRememberedActions`, `nextRememberedAction` are not on `IGuiGame` at all). **For a browser *draft* client: 0 of 60** — `ProtocolMethod` is the *match* protocol and has no draft methods, which independently corroborates O2 |
| WS/JSON `IToClient` | todo | us | `IRemote` is 3 methods; `IToClient` is empty (D9: required in every branch) |
| ~~gdx-teavm embed payload~~ **or** React client | **decided: React** | us | D7 NO-GO. ~14 prompt components over a board renderer. D6's iframe payload does **not** already exist |
| Disable jUPnP | **answered: config, not code** | D `df716ef` | `FServerManager.java:230-274` — `mapNatPort()` runs only when the `UPnP` pref is `ALWAYS`, so `UPnP=NEVER` in `server.preferences` means jUPnP is never constructed. **No fork change needed.** The trap is the shipped `ASK` default: it calls `SOptionPane.showOptionDialog`, a blocking modal a headless server cannot answer |
| `FSerializableFunction` on the wire | **answered: real but narrow** | D `df716ef` | `one` never crosses the wire (it resolves locally to `getChoices`). `getChoices` serializes the lambda as a `SerializedLambda` no JS client can reconstitute — **but the server holds both the choices and the lambda**, so rendering labels server-side and sending strings loses nothing. That is the fix `WireClassFilter.java:45` already names |
| ~~**Strip upstream's Sentry DSN in the fork**~~ | **done** | us `1f19a230` | **Stale row, corrected 2026-09-18 — this landed with the fork and the board never caught up.** Verified in the *compiled artifact*, not the checkout: no `sentry` string in `forge/view/Main.class` inside the installed jar. Checking the source would not have been enough, since a stale incremental build can carry the old class |
| ~~**A drafted deck with basic lands cannot be played**~~ | **done** | D `8cda565` | **Closed 2026-09-19.** `splitBasicLands` moves basics out of `main` before the pool check, using `isBasicLand` (Forge's own five) and no second list. Tracker mutation-tested: neutering the split fails **5** tests, restored 77 pass — including *"exempts only Forge's five: an undrafted land outside them is pool-checked"*, which is what stops a Celestial Colonnade riding in. ~~Cannot be played~~ | **new row 2026-09-19, found by Wave 12 lane B.** `deckFromDeckFile` returns `basics: []` and leaves basics in `main` (`deck.ts:311`); `poolOf` is main+sideboard (`deck.ts:138`); the draft arm (`gate.ts:346`) counts every `Island` against the drafted pool → *"plays 17x Island but drafted 0"*. `deckIssues` has no basic-land exemption on the pool arm. Confirmed by execution, not reading. **The fix is already in-repo**: `isBasicLand`/`BASIC_LAND_NAMES` (`deck.ts:119`,`:40`) — split basics out of main before `deckIssues`. Lane B correctly declined it: `apps/server/src/http/**` was owned by nobody |
| **Forge jar built and installed in production** | **done** | tracker | `~/.local/share/cardtable/forge.jar`, sha256 `4935b266bce3f098…`, clean-built from pin `2ad70eb4` off-tree in `~/.cache/w7b-forge`. `java -jar … server --help` prints our `DedicatedServer` usage. After an mgmt-api restart: `jvm-spawned` + `spare-warm bootMs:3828`, and `index.ts:239`'s `play: no Forge` warning is **absent** — so `POST /api/play/matches` no longer 503s. Rebuild procedure (required on every pin move, `clean` mandatory): `docs/FORGE_JAR.md` |
| ~~Match run dirs are never cleaned up~~ | **done** | C `0f19af4` | **Closed 2026-09-19.** A finished match's dir is removed, a crash keeps `bridge.stderr.txt` + `config.json` + `crash.json` (newest 20, none older than 7 days), and boot sweeps what earlier servers left. Tracker mutation-tested: disabling the clean-end `rmSync` fails 2 of 14, restored 14/14. Live: production holds **1** dir, down from 174. ~~Never cleaned up~~ | **new row 2026-09-18.** `host.ts:274` `rmSync`s a run dir before creating it, never after the match ends; each match gets a fresh id, so `/tmp/cardtable-play/` grows without bound (78 dirs / 16 MB in one day, ~205 KB per match). `/tmp` is tmpfs, so it is RAM — 13 G free and a reboot clears it, hence low. Fix belongs on the existing `stop()`/`overGrace` path |

### PR-6 The game client

| Item | Status | Owner | Evidence checked |
| --- | --- | --- | --- |
| Streamed Forge — the second frontend — live in prod | **done (interim form)** | tracker `5301813` | `/cardtable/stream/<n>/**` proxies HTTP and websockets to the stream containers, both halves behind the friend gate: HTTP below `requireMinTier`, the upgrade half re-applying the floor by hand (404, never 403). Verified from artifacts: 12/12 stream tests including live-socket refusals the bench never had; `pnpm check` green; full e2e 6/6 including the real Forge match; CI run `35681372480` success; prod boot log `streamed Forge LIVE — 2 container(s)`; raw upgrade probe against `:9008` answers `404 not found` (the gate, not a hang). Containers recreated fresh and prepped (`Not Now`, window 1280×800). **Interim limits, on purpose:** one container is one session; a two-player match is started by hand through Forge's own Online lobby; the switch is `~/.local/share/cardtable/stream/STREAMS` on disk. Still unverified: a friend's click-through the edge — the operator holds the links |
| CheerpJ as a delivery route | **dead** | operator, D19 | Licence forbids self-hosting the runtime, the page needs a CSP carve-out, the tab holds ~1.4 GiB, and the operator chose our own UI as the primary route. Staging deleted with w17 lane D and not restored with the stream route |

## Waves 3, 4, 5 — all LANDED

`docs/planning/wave3-2026-09-14.md` · `wave4-2026-09-16.md` · `wave5-2026-09-16.md`

### Wave 3 (as planned) · `docs/planning/wave3-2026-09-14.md`

Five lanes, finishing PR-2. **A** draft engine + Zod schema (gated on P1) ·
**B** deck build + `.dck` export · **C** the stale facts in `CLAUDE.md` and
three docs · **D** deliver P3–P6 + the W3 seat answer, in their repo ·
**E** wire the UI to a live engine (after A).

Two operator decisions settled 2026-09-14 and written into the wave:
**W3 → we want reservation-with-TTL**, not the socket Set (it is the only one
of the two that survives a network blip or a server restart, which is what P6
actually requires); and **`cardtable-w2-requests` → rebase, re-read against
`0.38.110`, push**.

### Wave 4 · `docs/planning/wave4-2026-09-16.md` — card art moves to our CDN

Four lanes, all landed, CI green on `b2917ac`. **A** art-source indirection
(`games/magic/packages/carddata/src/art/**` + `art-manifest.json`) · **B** the CDN upload
CLI · **C** the UI consuming the art source · **D** the rules rewritten
(`docs/LICENSING.md`, `CLAUDE.md`, `DECISIONS.md`, `NOTICE.md`, `ci.yml`).

The headline is **D15, which supersedes D13's image clause**: card art lives on
`cdn.hadoku.me`, image bytes still never enter the repo, and **our own origin
never serves an image**. `scripts/d13-gate.sh` replaced the inline CI gate.
Ran **concurrently with Wave 5** in a separate worktree; the two overlapped on
exactly `apps/ui/package.json` and `pnpm-lock.yaml`, both resolved at W5's
rebase.

**Its closing notes were never recorded on this board.** What the tracker can
verify from artifacts is in the 2026-09-16 ledger; a proper W4 closeout is owed.

### Wave 5 · `docs/planning/wave5-2026-09-16.md` — the room layer, P3–P6

Four lanes, all landed, one push, deployed. **E** socket server + room ·
**F** ask registry (clean room, MIT) · **G** service participant + persistence ·
**H** wire schema + client socket driver. Full ledger in the 2026-09-16
"Verified this pass" section below.

### What's next — the queue after Wave 5

| # | Item | Why it is next |
| --- | --- | --- |
| 1 | **Two browsers drafting one pod** | The only thing PR-2 exists for and the one claim no lane could make. Needs two friend-authenticated sessions, not a test runner |
| 2 | **Wave 4 closeout** | Its notes never reached this board |
| 3 | **Wire P6 into `apps/server`** | `@hadoku/room-store` exists and nothing imports it. Today a restart loses every draft — lane E runs **no GC** and keeps rooms for the process lifetime, which is a slow leak with no persistence under it |
| 4 | **`CLAUDE.md:101`** | Still says "Maven ✗" against an installed Maven 3.9.16 |
| 5 | **`KEY_SERVICE_CARDTABLE`** | Every redeploy reports nothing, silently, and passes |

### Superseded — the shape before it was planned

Not planned in detail and **not scaffolded** (that needs approval). What Wave 2
left determines it:

| Lane | Owns | Why |
| --- | --- | --- |
| **B (re-run)** | `games/magic/packages/draft/**`, `packages/shared/**` | The engine + Zod schema Wave 2 could not build. **Gated on P1** — this lane is the whole reason P1 matters. Its brief in `wave2-2026-09-14.md` §B is still accurate and can be reused verbatim |
| **B↔C integration** | tracker, no files | Run B's schema over `apps/ui/src/draft/fixtures/*.json`. A failure is a **lane C** bug |
| **Deliver P3–P6, take 2** | `docs/requests/**` + a branch in watchparty | Re-read against `0.38.110`, drop what `e58e3005` answered (W1, W2), keep W3, rebase off `98610f42`, and **actually push it** |
| **Doc debt** | `CLAUDE.md` | The three stale facts. Wave 2 couldn't touch it — owned by nobody — and three separate lanes tripped over it |

The ordering that matters: **B before the integration check**, and B before
anything in PR-4, because the wire schema is what `IToClient` will carry.

### Found 2026-09-16 — the watchparty UI package cannot be composed with

The operator's expectation is reasonable and does not work today: *"my
expectation is that we import a package from watchparty for the ui."*

`@wolffm/watchparty-ui@0.38.115`, read from the published tarball, exports
**exactly three things** — `createWatchpartyRouter`, `mount`, `unmount`. It is a
**whole-app mount**: `mount(el)` puts the entire watchparty application into a
DOM node. There is no room shell, roster, chat or canvas-slot component to
compose with, and **0 `.d.ts` files ship** despite `types: "./dist/index.d.ts"`
being declared, so a TypeScript consumer gets nothing.

It is built for hadoku_site to mount watchparty at `/watchparty/`, not for a
second app to borrow its chrome. Wave 6 lane E asks them for composable exports
and reports the types defect; lane A builds our own shell behind a seam meanwhile
so nothing blocks. **Do not plan any wave on the assumption that this import
works.**

### Found 2026-09-16 — D6 and the deployed shape have been contradicting each other

**D6** says the draft UI renders inside the room's central canvas slot with
watchparty's chrome around it. **What is deployed** is a standalone loopback-UI
tunnel app at `/cardtable/` with its own server and its own chrome — the shape
hadoku_site's own agent chose when it onboarded us, and which is live and
working. Nobody reconciled the two; the tracker never put a row on the board for
either, which is why three waves went by without it surfacing.

The operator has now settled it: **cardtable is its own app and imports room UI
as a package.** That is neither of the two readings above and is compatible with
the deployed shape. D6's canvas-slot framing survives as the *layout* intent;
its "iframe payload inside watchparty" mechanism does not. **Needs a decision
entry — see O7.**

## Operator's list — only they can do these

| # | Item | Why it's theirs |
| --- | --- | --- |
| ~~**O8**~~ | **CLOSED 2026-09-18 — hadoku_site landed it.** `services/mgmt-api/src/deploy/deploy-executor.ts` now runs `syncSubmodules` after `git reset --hard origin/<branch>` and before `stopService`, only when `.gitmodules` exists (`git submodule sync --recursive && git submodule update --init --recursive --depth 1`, 10-min timeout, no `--force`). Test at `src/tests/deploy-submodules.test.ts`, 4 cases, mutation-tested (removing `update` fails 2 of 4). **Still unverified live:** nobody has fetched a non-tip sha at `--depth 1` for `forge` yet, so the first deploy after the *next* pin move is the real test. Settle it with `git -C ~/repos/hadoku-cardtable status --porcelain` printing nothing, and the deploy log showing `Synced submodules to the recorded pins`. ~~The deploy tree's submodule drifts on every pin move.~~ `deploy-config.json`'s cardtable entry runs `pnpm install && pnpm build` and mgmt-api's `git pull` does not touch submodules, so `forge/` goes ` M` each time the pin moves and a future pull can refuse outright. Harmless today (nothing builds or serves `forge/`). Durable fix is a `git submodule update --init` in hadoku_site's deploy step; the stopgap is `git -C /home/hadoku/repos/hadoku-cardtable submodule update --init forge`. | hadoku_site |
| **O9** | **Send the room-chrome request, or decide we are not asking.** `docs/requests/WATCHPARTY_ROOM_CHROME.md` is written and unsent. It asks watchparty for `RoomChrome` at 0.39.0, which commits cardtable to their release schedule for its room UI. Sending it is cheap; depending on it is not. Related: `packages/room-ask` has **no consumer** and this wave gave it none — hand it to watchparty (offered in §6 of the request) or delete it here. A package with no consumer and no owner is a liability. | Decision |
| **O10** | **D15 needs one more sentence: does "our own origin" mean the cardtable app server, or all of `hadoku.me`?** Lane D found watchparty's sprites load from `hadoku.me/watchparty/…`. Under the narrow reading we are fine and always were; under the broad reading, importing their room chrome would breach D15 on their assets, not ours. `scripts/d13-gate.sh` currently enforces the narrow reading. The rule should say which it means before a lane has to guess. | Decision |
| **O7** | **D6 needs superseding.** It specifies the UI as an iframe payload inside a watchparty room; production is a standalone app and the operator has now settled on "our own app, importing their room UI as a package". The layout intent survives, the mechanism does not. Nothing in `DECISIONS.md` records the new shape. | Decision log |
| **O5** | **D2 says "rules out: an MIT room layer living in this repo" — and `packages/room-ask` is now exactly that.** The code side is careful (SPDX, own `LICENSE`, clean-room so it is not a Forge derivative) and the licences are coherent: MIT so P4 can go upstream to watchparty's MIT packages, GPL for `room-store` which is ours. But `docs/DECISIONS.md` mentions `room-ask` **zero** times. Either amend D2 with the carve-out, or move the package to watchparty. A rule contradicted without a record is one that flips back. | Decision log |
| **O6** | **The CDN upload has never run** — `art-manifest.json` has 0 entries and all art still comes from Scryfall via fallback. `pnpm --filter @hadoku/carddata upload-art` needs a **friend-tier credential** that is not on this host. Lane B refused to invent an auth path, correctly. One credential turns a working pipeline into live art. | Credential |
| ~~O1~~ | ~~fork `Card-Forge/forge`~~ — **resolved 2026-09-11: deferred.** A plain clone already syncs upstream (`origin` *is* upstream); a fork only buys somewhere to push our Forge commits, a submodule URL, and the ability to PR `case "server"` back. None needed until the first line of Java, and lane B explicitly writes none. **Repo creation DONE 2026-09-14** — `WolffM/hadoku-cardtable` exists, private, created 07:26, `main` pushed, CI green. Only the *fork* half remains deferred. | |
| ~~**P1**~~ | **CLOSED 2026-09-16 — it is in the profile.** `~/.bashrc:166` exports `NODE_AUTH_TOKEN` (and again at `:167` — a duplicate export, harmless, worth tidying). `npm view @wolffm/rooms-protocol version` → **`0.38.115`**, exit 0. The bare-env control still 401s (`env -u NODE_AUTH_TOKEN npm view` → exit 1), which is what makes the export load-bearing rather than cosmetic. Note it is a **static `gho_` token in a dotfile**, not `$(gh auth token)`, so it will expire on its own schedule. ~~Export `NODE_AUTH_TOKEN`~~ — `~/.npmrc` reads `_authToken=${NODE_AUTH_TOKEN}` and the variable is unset, so npm sends the literal placeholder and gets `E401`. Not a rotation: `NODE_AUTH_TOKEN=$(gh auth token) npm view @wolffm/rooms-protocol version` → a version. **STILL OPEN — re-checked 2026-09-14 after Wave 2: the variable is unset and the bare `npm view` still returns E401.** ⚠️ **This already cost a lane.** Wave 2 shipped four lanes of five; lane B — the pure draft engine *and* the Zod wire schema, i.e. the middle of PR-2 — was never dispatched because of it. **Blocks Wave 3's first lane.** Put it in the shell profile. | Shell env |
| ~~**P2**~~ | **CLOSED — and it was already closed before Wave 5 started.** `gh secret list -R WolffM/hadoku-cardtable` on 2026-09-16 returns `HADOKU_NPM_READ_TOKEN` and `HADOKU_SITE_TOKEN`; the former was already dated 2026-09-15 when the Wave 5 manager first looked, and was re-seeded 2026-09-16T08:01Z. **The board carried "still empty" for two passes after it stopped being true.** ~~Set `HADOKU_NPM_READ_TOKEN` on the repo~~ — ~~`gh secret list` re-checked 2026-09-14: **still empty**.~~ CI's green runs are still vacuous: Wave 2 added no `@wolffm/*` dependency (because B never ran), so the token path has **still** never executed. The first lane that depends on `@wolffm/rooms-protocol` is where a cold runner surfaces the 403. | Repo secret |
| ~~**P3**~~ | **CLOSED 2026-09-14 — delivered.** `origin/cardtable-w2-requests` at `ccfeab46`, upstream set, rebased to 0 behind their `main`, re-read against `0.38.110`, carrying the seat answer. ~~Decide what to do with `cardtable-w2-requests` in `hadoku-watchparty`~~ — our P3–P6 delivery is committed there on a branch with **no upstream**, and it is already stale: they shipped `0.38.110` mid-wave and answered W1 and W2 in `e58e3005`. Either push/PR it after a rebase + re-read, or drop it and re-derive against `0.38.110`. **Nothing reaches them until someone pushes.** | Their repo; ours to send |
| ~~O2~~ | ~~P1 draft: reimplement in TS vs. reuse Forge's `limited/`~~ — **RESOLVED 2026-09-14: reimplement in TS.** | **Live and now decidable — the spike is in, and it changed the terms.** The "free draft engine *and* UI in the iframe" branch is **dead** (D7 NO-GO). But lane B proved the other half: `forge-core`+`forge-game` run headless on the JVM in 1.6 s and resolve real card interactions, so reusing `limited/` **server-side** is viable in a way nobody had evidence for before. So the trade is now: TS reimplementation (JVM-free P1, but pack collation/rarity/foil is accumulated correctness with no oracle but Forge — the D4 objection stands) vs. a JVM draft service (correct by construction, but P1 now carries a JVM and O3 arrives early). **Resolved.** The JVM branch lost on evidence gathered at planning time: `BoosterDraft.java` lives in **`forge-gui`** — precisely the module Wave 1's headless proof excluded — and carries 17 `SGuiChoose`/`SOptionPane` call sites plus the `FModel` singleton. Meanwhile the "accumulated correctness, no oracle" objection turned out to be about **set-booster collation**, which a cube never opens: **91** of 94 recipes are `Booster: 15 Any` (the planner said 92; lane A's count is the right one), 93/94 singleton, exactly 1 uses rarity slots. Reuse would cost `forge-gui` + a JVM to buy a pick/pass loop. **Revisit only for set/block draft or sealed**, where `BoosterGenerator` genuinely earns its keep. |
| ~~**P4**~~ | **CLOSED 2026-09-25 — seeded.** `gh secret list -R WolffM/hadoku-cardtable` shows `KEY_SERVICE_CARDTABLE` dated 2026-09-25T16:02:48Z, so `redeploy.yml`'s `report-job` has a service key and cardtable's redeploys reach monitoring-api. ~~Seed `KEY_SERVICE_CARDTABLE` on the repo, or decide cardtable does not report.~~ `gh secret list` has no such secret, so `redeploy.yml`'s `report-job` gets an empty `service-key`. It does not fail — `report-job@v1` guards it and emits `##[warning]service key unset — cardtable:redeploy outcome not reported`, observed verbatim on Wave 5's own redeploy of `5cc9773` **and** on the tracker's push of `a1cf214`. So every cardtable redeploy is green and monitoring-api never hears about it. Seed from an up-to-date hadoku_site checkout: `python3 scripts/administration.py github-secrets child-repos`. | Repo secret |
| **P5** | **Tidy the duplicate `NODE_AUTH_TOKEN` export** — `~/.bashrc` exports it twice (`:166` and `:167`). Harmless today; the second silently wins, so a future rotation that edits only one line will look like it did nothing. It is also a **static `gho_` token in a dotfile** rather than `$(gh auth token)`, so it expires on its own schedule. | Shell profile |
| O3 | One JVM per match vs. one hosting many | defer to PR-4, but decide before the service-participant lifecycle. **Arrives sooner if O2 goes the JVM way.** |
| ~~O4~~ | ~~Does the spike block Wave 2?~~ | **Resolved 2026-09-12: moot.** The spike ran and finished inside Wave 1. |

## Found by the fleet (2026-09-21): the header-fleet audit, and a nightly restart

hadoku_site's nightly `ci:header-fleet` audit paged @here at 13:09 UTC on two
cardtable gaps. It runs locally —
`node ~/repos/hadoku-fleet-manager/scripts/check-header-fleet.mjs` — across all
16 fleet repos, and **cardtable was the only one with findings**, so every fix
can be verified by re-running it.

### `no-update-flow` — FIXED, `b22e846`

cardtable had no `.github/workflows/update-wolffm.yml`, so no `@wolffm/*`
release after onboarding would ever reach it. Added from `templates/ui-app`.
Re-running the audit: **2 findings → 1.**

The template was wrong for this repo in two ways, both reported back to
hadoku_site as possible template fixes:
- **cardtable tracks `.npmrc`.** The template writes a literal token into it,
  leaving a secret one `git add` from a commit and making every no-update run
  fail. Replaced with `setup-pnpm@v1`, as `ci.yml` already uses.
- **It is an eleven-manifest workspace.** The template stages only the root
  `package.json`, which would commit a lockfile out of step with the manifests.

### `no-app-header` — FIXED, `b287fe2` (2026-09-22)

hadoku_site landed the catalogue entry (098737eb, then published as
`@wolffm/catalogue@1.0.2`): **cardtable → "Card Table"**, social, tier friend,
icon "layers". Our half then shipped as one commit:

- `apps/ui/app-name.ts` — the app's one identifier (`cardtable`), display name
  looked up via `labelFor`, so repo and catalogue cannot disagree.
- `__HADOKU_APP_NAME__` defined in vite and the root vitest config; index.html's
  title is the same token, rewritten at build. Tab and header are one string.
- `<AppHeader>` authored at the `App.tsx` root (where the audit reads it) and
  slotted into `AppChrome` so it still renders inside `HadokuThemeRoot`.

**Verified:** the fleet audit reads `OK — 16 repos, no drift` (tracker ran it);
the deployed tree at `b287fe2` carries `<title>Card Table</title>` and the
string in the bundle; CI fetched the new dep on the claws green.

**A finding raised while shipping it, and fully retracted after hadoku_site ran
it to ground: there was never a token problem.** The vault item, our repo's
GitHub-secret copy, and mgmt-api's LIVE env are all healthy — the 401s my
probes reported came from reading `/proc/<pid>/environ` and pm2's stored env,
which are EXEC-TIME snapshots: `bw.ts` mirrors the vault into the live
`process.env` after boot, and `pm2 restart` reuses the stored environment, so
several services carry months-old token fossils there that nothing reads.
**Nothing ever 401'd in a deploy**; the pre-warm was right for the window it
covered and harmless. The fossil cleanup (a fleet-wide delete+start at a quiet
time) is flagged to the operator by hadoku_site — not ours. The missing
`wolffm_published` dispatch for catalogue 1.0.2 was likewise not an incident:
site-published packages propagate on the daily 13:00 UTC fan-out by design.

### The service restarts at 08:00 UTC, every day

cardtable is one of ten wrappers `pm2:wrapper-key-rotation` restarts daily at
**08:00 UTC — 01:00 Pacific**. What survives:

| | survives the restart? |
| --- | --- |
| lobby rooms | **yes** — `room-store`, on disk |
| draft pods | **no** — in-memory (`draftRooms.ts:79-86`: rooms live for the process) |
| live matches | **no** — child JVMs die with the server |

Low collision for a friend group at 1 a.m., but it is a restart to **design
for, not rely on the timing of**. And it matters to the frontend plan below: a
seat surviving a *client* swap (a page reload) is a different guarantee from a
match surviving a *server* restart. The first is w18's; the second nobody has
yet.

## Found while closing Wave 20 — two e2e defects, one of them host-wide

**Docker had run out of network address pools on hokon.** Every streamed room
creates its own docker network, and removing a container does not remove the
network it sat on — so one leaked per e2e run from 2026-09-18 onward. At 22
leaked `cardtable-e2e-room-*` networks docker began refusing to create any
new one: `all predefined address pools have been fully subnetted`. That fails
provisioning for **every service on the machine**, not only cardtable, and it
is invisible to a container census, which is exactly what the spec had.

Cleared by the tracker (22 removed, bench untouched — `cardtable-lab` still
has its 2 containers), and closed at the source: `streamed-live.spec.ts`'s
teardown now reaps networks by the harness's own prefix and asserts none
remain. Proven: network count 9 before a run, 9 after, streamed room green.

**`e2e/play.spec.ts` proved item 5 by luck.** It hunts a castable spell to
show one resolves with nobody pressing a button — and the game was never
seeded, so the shuffle decided whether the proof was reachable at all. (And
stayed unseeded after this wave "fixed" it, for the reason the wave 22 section
below now records.) CI drew
a hand where Forge offered nothing but two lands (`casts: []`, `everOffered:
["Plains", "Celestial Colonnade"]`) and the wave's headline proof went red on
a dependency-bump commit that could not have touched it.

`MatchSpec.seed` already existed for this — *"seeds Forge's shuffles and the
precon pick, for a repeatable test run"* — and `bridgeConfig` already spread
it to the JVM, but **nothing on the product path ever set it**, so only
`jvm.test.ts` (which builds a spec by hand) could ask for one. The product
path now reads `CARDTABLE_PLAY_SEED`, unset everywhere but the harness, which
pins `e2e/playSeed.ts`. Mutation-tested: dropping the spread fails 1 of 16.

**Seeding alone was not enough, and the first seed made it worse.** Seed
20260925 produced a game where Forge never offered alice a castable spell at
all — so the check failed deterministically, locally and in CI both, which is
how the second half of this was found. Two things fixed it:

1. **The assertion now says only what it can prove.** A spell cast that does
   NOT resolve unattended is a real failure. A game that never offers a
   castable spell is reported loudly (`[play] UNPROVEN: …`) and not failed —
   because a proof whose precondition the shuffle grants is a proof that fails
   on luck. The BEHAVIOUR's proof of record is `auto.test.ts`, which decides
   every captured priority window deterministically and is mutation-tested
   (2 of 76).
2. **Seed 7.** ~~Casts Squadron Hawk and resolves it with no button press,
   verified over repeated runs.~~ That was two lucky deals: the seed was set on
   the OTHER e2e server, the one that cannot start Forge, so nothing was seeded
   until 2026-09-27. The seed does fix the deal — measured, mutation-tested, see
   the wave 22 section below — and seed 7 now deterministically casts Preordain
   and resolves Day of Judgment unattended, once the drag loop plays its lands.

### Open: `board-play.jvm.test.ts` times out at 120 s

Found running the jar-gated suites locally (they never run in CI):
*"a land and Raging Goblin by clicking: not done in 120 s"*. Lane B's closing
note recorded this suite passing during the wave, so it either regressed after
it or belongs to the same class as the play.spec finding — a real match not
reaching the state a test waits for. **Unverified either way.** Settle it with
`CARDTABLE_FORGE_JAR`/`_RES` + a scratch `CARDTABLE_PLAY_WORK_DIR` and
`pnpm vitest run apps/ui/src/play/live/board-play.jvm.test.ts`; if it is the
same class, it wants the same treatment — a seeded game and an assertion that
cannot fail on the shuffle.

### The `LiveBoard.test.ts` flake, and what it was not

Run `36140099030` failed on `expected 'Turn 13' to be 'Turn 14'`. Reran green
on the same sha, passes locally 5+ times including under 3x core load — so
the diagnosis (the helper waits on the LAST frame's render rather than on
delivery) is **plausible and unproven**, and the board says so. Hardened by
waiting on `stats.applied` first. If `Turn 13` returns, the wait is not the
cause and the replay server's send path is next.

**A process note for the tracker, earned here:** while verifying I ran a local
`pnpm e2e` and CPU-load tests that overlapped a CI `forge-e2e` job on this
same machine — the exact collision `ci-runner-shares-e2e-ports` warns about. It
was not the cause this time (the quiet-host rerun failed identically), but it
cost a round of diagnosis. Check `gh run list` before AND after starting a
local e2e, not only before.

## Verified this pass (2026-09-27 — tracker, closing Wave 22)

**Landed to `fee59ea`, apps 0.18.0.** Both CI jobs green, health 200, deploy
confirmed, worktree and branch gone. Tracker's own `pnpm check` green; lane
lists had been re-intersected at `ad6dc0f` before dispatch.

**The wave found and fixed a regression it had itself introduced**, and said
so rather than hiding it: lane E's hand-over removed the old
`process.on('exit')` SIGKILL, which had been brutally killing live matches —
correct to remove — but it had ALSO been the only thing reaping FINISHED ones,
so every completed game leaked a ~1 GB JVM until the next boot. Worse
precisely because this wave makes restarts rarer. Lane S found it, lane U
closed it. **Verified live by the tracker:** four `forge.jar` processes on the
host, and all four are legitimate — one warm spare (child of the server) and
two inside the friend-demo bench containers, up 5 days. No orphans.

### CLOSED 2026-09-27: the seed does fix the deal. It was set on the wrong server.

**Settled by measurement**, which is what both earlier entries here lacked. Two
cold matches on seed 20260918, through the real bridge against the real Forge
build on this host, put both libraries in the same order —
`apps/server/src/play/seed.jvm.test.ts`, and mutation-tested: with
`MyRandom.setRandom` skipped in `PlayBridge.startMatch` the two permutations
differ and the test fails.

**The actual bug:** wave 20 set `CARDTABLE_PLAY_SEED` on `e2e/harness.ts`'s
server — the one started deliberately *without* `CARDTABLE_FORGE_JAR`, which
therefore cannot start a Forge match at all. `play.spec.ts` runs against a
second server of its own (`e2e/play/harness.ts`), and that is the process the
variable had to be on. So no e2e match was ever seeded and every run dealt a
fresh shuffle, while the spec's comments said otherwise. Fixed by moving it, one
line.

**Both previous entries on this were wrong, in opposite directions**, and both
came from reading code rather than running it:

- Wave 20 recorded *"seed 7, which casts Squadron Hawk … verified over repeated
  runs"* — two lucky deals on an unseeded game.
- Wave 22's close recorded that the bridge never applies the seed, because
  `MyRandom.setRandom` appears in `SimulateMatch.java:89`. It also appears in
  `PlayBridge.java:1487`, and always has. That correction was itself wrong and
  is withdrawn.

**What the fixed deal then exposed**, first seeded run: `play.spec.ts` failed
with *"dragged 26x spell and none of them moved"*. Seed 7 deals alice six lands
and one Preordain, and the drag loop played exactly ONE land and then spent its
whole budget on a card she could not pay for. The gesture was never broken; the
loop was not playing her mana out. It drags a land whenever one is offered now —
Forge allows one a turn — and the spec is green in 40 s instead of 3.2 min, with
Preordain dragged, cast, and Day of Judgment resolving unattended at turn 9. The
spell half of that check had only ever passed on deals that handed it a one-mana
play in the opening hand, which is the same luck one level in.

Each silent drag now records the card and Forge's own prompt line, because the
bare count read exactly like a broken affordance and was not one.

### Follow-ups the wave deliberately did not take — all on the board now

| finding | why it matters |
| --- | --- |
| `resendAfterSnapshot` re-sends says + prompt + buttons but **not `setSelectables`** (`match.ts:485-493`) | a refresh mid-selection leaves a seat holding a prompt it cannot answer. **Pre-existing and found independently twice** — that is the signal it is real |
| `transport.ts:198-200` comment falsified by lane R; `:156-159` documents `MatchSnapshot.cursor` as a reading the server header explicitly warns against | a wrong explanation is worse than none — it is what the next lane will trust |
| `routes.ts` `legalIn[]` does 49 round trips per era | the era filter lane B just shipped rides on this |
| `bot.ts:142-143`, `engine.ts:215,:244` unguarded casts | same family as the `view.ts:38` crash lane H fixed |
| E's match-gone sentence is not rendered anywhere yet | the words exist; nothing shows them |

### On the runtimes, and the manager's own account

Lane R spent 84 minutes on two lines, *"mostly permission-denial churn"* —
worth fixing, and it is a harness cost rather than a lane failure. Lane S's
147 minutes bought the CI blocker and the JVM leak, which is a fair trade;
the manager's own proposal — cap the e2e lane's runs and report earlier —
is the right correction, since **7 real Forge matches is the floor** for that
lane and floors should be stated before dispatch, not discovered.

## Verified this pass (2026-09-25 — tracker, closing Wave 20)

**Landed `9ce3602..dc48e84`, ten commits, one push.** apps 0.16.0, CI run
`36108056554` green on BOTH jobs. Worktree removed, branch gone. Main has
since moved to `f823837` on two bot dependency bumps, which is what the
13:18Z restart is — not wave work.

**The closing note was three lines** — no per-lane notes, no mutation counts,
no unverified list — so everything below is the tracker's own run, not a
re-reading of prose.

| claim | how it was checked |
| --- | --- |
| the gate | tracker's `pnpm check` at both `dc48e84` and `f823837`: exit 0 |
| the wave's e2e proofs | tracker ran `play.spec.ts` + `table-fit.spec.ts` + `room-mode.spec.ts` at the wave head: **5 passed**, the fit log showing the new grouped rows (`lands 9 | artifacts 2 | creatures 8 | other 1`) |
| **#7 a turn is never auto-passed** | **mutation by the tracker**: removing `isOwnMainPhaseEntry`'s guard → **2 failed / 74**; restored → 76/76 |
| **#4/#6 one legal reply is no question** | **mutation by the tracker**: disabling the single-ability arm → **3 failed / 135**; restored → 138 passed |
| #5 the stack resolves | `auto.test.ts`'s captured-window table decides each real Forge frame: own-main-idle stops, own-main-stack-not-empty passes, both sides of the resolve |
| #3 status pills | `PlayerRow` renders `StatusPill` with shape AND colour (tick/cross/ring) — not colour alone |
| #10/#11 grouping, drag, anchors | `data-board-row` (lands/artifacts/creatures/other), drag on the viewer's own battlefield only, faces at the two ends |
| #12/#8 prompts are cards | the tutor is a grid of `CardTile`s with art ids; the manipulate prompt takes a `DragEvent` |
| #13 the inspector | `play/inspect/` exists with its own tests |
| #2 one theme | **diagnosed live, not guessed**: the chrome resolves its own default from its own store (`'dark'` when nothing loaded) while the page resolved `light` — measured, then removed by passing our theme through |

**#1, the GUID roster, is correctly still open.** watchparty accepted the ask
and their `name` prop has not shipped (`@wolffm/watchparty-ui@0.39.5` here,
no `name` in its `room-chrome.d.ts`), so lane E's one-liner waited exactly as
the wave file instructed. Their contract is settled: precedence is
custom name > our prop > auto identity, absent = no change.

### Found while verifying: CI is flaky in `LiveBoard.test.ts`, and main was red

Run `36140099030` (the bot's bump, `f823837`) failed BOTH jobs on
`expected 'Turn 13' to be 'Turn 14'`. Not a product bug: the same sha passes
on rerun (tracker re-ran it — `check` and `forge-e2e` both success), and the
file passes locally 5+ times including under 3× core load.

The race is real even though it was not reproducible: `liveBoard()` hands
every fixture frame to the socket in one loop and then waits only on the LAST
frame's RENDERED effect, so a slow drain exhausts the `waitFor` window with
the board on an earlier turn. Hardened by waiting on `stats.applied` —
delivery — before asserting what delivery renders.

**Unproven, and stated as such:** the hardening was never observed to fix a
failure, because the failure was never reproduced locally. What would settle
it is time: if `Turn 13` appears again after this, the diagnosis is wrong and
the next look should be at the replay server's send path, not the wait.

### Left over for track R

`fullControl` still absent from the snapshot (a refresh draws the toggle off);
arrow geometry still unverified in a real browser; combat still not driven by
drag anywhere; quest-precon art still excluded.

**Closed while verifying:** `KEY_SERVICE_CARDTABLE` is now seeded
(`gh secret list`, 2026-09-25T16:02Z) — **P4 on the operator's list is done**,
so cardtable's redeploys now report to monitoring instead of warning.

## Verified this pass (2026-09-25 — tracker, closing Wave 19)

**Landed `3c1a052..4899a14`, eight commits, one push.** Deployed tree at
`4899a14`, apps 0.15.0 / forge-wire 0.3.0 / carddata 0.2.0, pm2 restart
23:26:30Z, CI `check` + `forge-e2e` both success.

**Verified by the tracker, from artifacts and by re-running:**

| claim | how |
| --- | --- |
| the gate | tracker's own `pnpm check` at `4899a14`: exit 0 |
| the wave's own e2e proofs | tracker re-ran `play.spec.ts` + `table-fit.spec.ts`: 4 passed, incl. *"the canvas is static as the stack fills"* at both sizes |
| only-Forge-offered clickability | **mutation re-run by the tracker**: restoring the everything-glows fallback → 2 failed / 42; restored → 44/44 |
| Preordain fixed at the origin | `host.ts:370` sets `UI_SELECT_FROM_CARD_DISPLAYS: 'false'` — the wire had carried all 53 library refs (2 manipulable, names did NOT cross: no hidden-info leak), so the fix belongs where the pref is written, not in a component filter |
| every card an art id | `art-ids.json`: 2145 rows, all uuid-shaped, no host or URL anywhere; `d13-gate.sh --self-test` 9/9 |

**The manager re-cut the lanes before dispatch, and was right to:** the wave
file's "#1 is one line" diagnosis was incomplete — `setSelectables` only
arrives from the two selection inputs, so removing the fallback alone would
have shipped a dead board. B gained `forge-wire/**` and `PlayBridge.java`
(from C) and built `setWeaklySelectable`, a real mechanism, where the wave
file assumed a deletion. The lesson for wave files: a diagnosis naming one
line is a hypothesis about the fix's SIZE, not its shape.

**Left over (fold into track R):**

- `fullControl` is not in the match snapshot — a refresh draws the toggle off
  (declared in `match.ts`).
- Arrow geometry unverified in a real browser (jsdom zeroes boxes; snap
  targets asserted, coordinates not). Combat is not driven by drag anywhere.
- Blank art can still appear for quest-precon cards (a no-deck match draws a
  random Forge precon; 12,722 printings deliberately excluded from the table).
  Which room type produced the operator's blank hand is unasked — ask them.

**Landed with the close (same push):** room members are now their display
name, never their id — the edge injects `X-User-Name` (hadoku_site `78667246`,
verified on their origin/main with a green workers deploy) and `callerOf` uses
it, falling back to `'friend'`. The e2e identities carry a name deliberately
unequal to the id so ids-as-names cannot pass again. The operator's
*"come on man. GUIDs for names? hideous."* is the row's reason to exist.

## Streamed rooms, actually driven (2026-09-24 — tracker, after the wave)

**The wave shipped a streamed room that could not work, and every gate was
green.** Nothing had ever driven the feature against a live container: the
allocator's tests run `container.sh` in dry-run, and `room-mode.spec.ts` aborts
`/stream/**` so CI stays green without docker. The first test that let the
probe through (`e2e/streamed-live.spec.ts`, `d6dcfe8`) found three defects
stacked, any one of which made it useless to a person:

| defect | what a player would have seen |
| --- | --- |
| the seat pointed at the container's ROOT, which websockify answers with a **directory listing** — no `noVNC` marker, so the reachability probe said "unreachable" forever | "Waiting for the stream" for ever, on a healthy container |
| `proxyHttp` **spliced sockets** instead of parsing: it wrote the request by hand and piped the upstream socket into `res.socket`, around express. Survives one request on a fresh connection (how the bench is used, and why it looked fine); a browser pulling noVNC's dozen assets over keep-alive got 502 on all of them | a noVNC page whose JavaScript 502s — a black seat, no actionable error |
| the e2e harness shared **production's container namespace**, and every cardtable boot runs `sweepOrphans()`, which kills every container matching its prefix that its own live map does not own | `pnpm e2e` deleting a real player's room mid-match, and production's next restart deleting the test's containers mid-run |

The third was observed, not theorised: a hand-made `cardtable-room-*` container
was gone within two minutes, reclaimed by production's boot sweep after an
unrelated key-swap restart. The prefix is now env-settable and the harness
claims `cardtable-e2e-room-*` on ports 6300+ (`e2e/streamNamespace.ts`).

**Now proven, by two real browsers against real containers:** noVNC reports
`Connected (unencrypted)` and paints a **1280x800** desktop in **both** seats;
the friend gate still answers **404** to an unauthenticated caller *with a live
container behind it* — the moment a tier check is most dangerous; a **builtin
room starts no container at all**; and a `docker ps -a` census either side of
the suite shows the host exactly as it was found. The spec skips itself, with
the reason named, where docker is absent or its socket is not ours.

**Two CI reds fixed on top (`ae8d607`):** the new spec's teardown shelled
`docker` even when both tests had skipped, which reds the claws (docker
installed, socket not permitted) — reproduced with a refusing `docker` stub,
now 2 skipped / exit 0. And `deck.test.ts`'s two heaviest cases have an
explicit 20 s budget: ~0.4 s here, they timed out at the 5 s default on a
contended claw (run `36032980118`) and passed on rerun, so they were reddening
main on changes that cannot touch them. Nothing skipped or weakened.

**Deployed and verified:** `ae8d607`, `/health` 200, and the friend-demo
bench's `vnc.html` **and its JavaScript** both 200 through the fixed proxy —
the bench was served by the same spliced hop, so it benefits too.

**Still unproven, and only the operator can:** a human playing a streamed room
end to end — two people, Forge's own lobby, a real match.

## Verified this pass (2026-09-24 — tracker, closing Wave 18)

**Landed `ab93919..f42be96`, five commits, linear, one push.** `main` and the
served tree both at `f42be96`. Worktree removed, branch `w18` gone, the forge
submodule still registered (` 2ad70eb…`).

**Verified from artifacts, not prose:**

| claim | how it was checked |
| --- | --- |
| gate green | tracker re-ran it at `f42be96` in a detached worktree: **1965 passed / 8 skipped, exit 0** — matches the note exactly (was 1910 before the wave) |
| the real Forge match ran | CI run `35937434745` **jobs**: `forge-e2e` success AND `check` success. The claws job self-skips the Forge specs, so only the hokon job proves the match — it ran |
| the tier gate on the new room-keyed route | **mutation-tested by the tracker**: neutering `passesFloor`'s comparison → **3 failed / 22 passed**; restored → **25 passed** |
| deploy is completion | served tree `/home/hadoku/repos/hadoku-cardtable` at `f42be96`, both packages `0.13.0`, `dist/index.js` rebuilt 00:14:10Z carrying `clientMode` (14×) and `cardtable-room` (3×), `container.sh` shipped `-rwxr-xr-x`, `/health` 200 `bundle: ok`, and production's own log line reports both forms live: `"evt":"stream-attached","streams":2,"rooms":true` |
| the friend demo survived | `cardtable-lab-0/1` up 2 days across the whole wave, `STREAMS`=2, both `vnc.html` 200, and a raw upgrade to `/stream/0/websockify` still answers the gate's `404` |
| the wave created no containers | `docker ps -aq` census either side of the tracker's full gate run: 9 before, 9 after, no diff. The allocator's tests drive `container.sh` in `CARDTABLE_STREAM_DRY_RUN` mode |

### Found: an e2e can start real containers on this host — OPEN, and it never reached the closing note

A sub-agent recorded this in project memory mid-wave; the manager's report does
not mention it, so it is recorded here as the board's item.
`stream/alloc.ts`'s `findContainerScript()` resolves `scripts/stream/container.sh`
by walking up from `apps/server/dist/`, so the allocator is **live under the e2e
harness**, and `e2e/harness.ts` sets no `CARDTABLE_STREAM_DRY_RUN`. A GET of
`/stream/<roomKey>/<seat>/` for a streamed room would therefore `docker run` a
real ~1.25 GiB container **on the machine that also runs production and the
bench**.

Nothing does that today: `e2e/room-mode.spec.ts` aborts `**/stream/**` in the
browser. **The guard is in the spec, not the harness** — so it protects exactly
one test, and the next streamed-room e2e walks into it.

**Settles it:** add `CARDTABLE_STREAM_DRY_RUN: '1'` to `e2e/harness.ts`'s spawn
env, then confirm with a `docker ps -a` census either side of `pnpm e2e` — and
check what the route answers under dry-run, since the allocation then succeeds
with no container behind it. Untested as of w18. Small enough to fold into the
next wave.

### Two wave-file bugs, both the tracker's

Recorded because the lane-cutting rule is the thing that keeps parallel lanes
safe, and it failed twice in one wave even after a mechanical re-cut:

1. **§B told lane B to use `onRoomDelete`, which was not reachable from B's
   files.** The re-cut had already removed the A→B seam and pointed B at
   `lobby`/`draftRooms` in its own `index.ts`; §B's prose kept a stale
   instruction the file list did not support.
2. **`apps/ui/package.json` was in no lane's row.** C and D both changed
   `apps/ui`, so the version bump belonged to neither; the manager took it
   itself (`f42be96`) rather than widening a lane — the right call.

**Rule for the next wave file:** intersecting the lane lists is not enough.
Every *instruction* in a lane's brief must name only files in that lane's row —
check the prose against the row, not just row against row. And **every
package.json a wave will bump needs an owner**, named in the table.

### The handoff named the wrong deploy tree — corrected

The handoff sent the manager to
`/home/hadoku/actions-runner-hadoku-cardtable/_work/…` as "the deployed tree".
That is the **CI runner's workspace**. Production serves from the main checkout,
`/home/hadoku/repos/hadoku-cardtable` — confirmed authoritatively from the
running process: the node listening on 9008 has cwd
`…/repos/hadoku-cardtable/apps/server` and runs that tree's `dist/index.js`.
The manager ignored the handoff and verified the right tree. The existing
memory note already said this; the handoff contradicted it.

## Verified this pass (2026-09-21 — tracker, closing Wave 16)

Landed `1a4081b..0117283`. `forge/` pristine. Gate re-run here: `pnpm check`
exit 0, **1,871 passing / 7 skipped** (baseline 1,855). CI green on `0117283`.

### The latency argument that decided the route has evaporated

The operator chose CheerpJ on *"saves us ~150ms"*. That came from a **49.5 ms
floor** — one Swing component, which Wave 15 itself labelled *"an upper bound
on Forge, never a prediction of it"*.

Lane B measured real Forge: **146.7 ms median** to canvas, 163.8 ms composited,
n = 117 over three cold boots on a quiet host (load 2.3–3.9), p95 209.5.
**Three times the floor.**

Against streamed Forge's real UI measured the same way in a browser — 46.9 ms —
CheerpJ is now **~100 ms slower locally**, and the crossover is exact:

| player RTT | streamed (46.9 + 2×RTT) | CheerpJ (146.7, no RTT) | faster |
| --- | --- | --- | --- |
| 10 ms | 66.9 ms | 146.7 ms | **streaming** |
| 25 ms | 96.9 ms | 146.7 ms | **streaming** |
| **50 ms** | **146.9 ms** | **146.7 ms** | **dead even** |
| 100 ms | 246.9 ms | 146.7 ms | **CheerpJ** |

**Friends on the same continent would find streaming snappier.** This is an
operator decision to re-take, and the tracker flagged it rather than letting a
route ride on a number that moved.

**What has NOT changed is the reason the operator gave FIRST**, and it is the
stronger one: streaming bypasses the watchparty netcode — the objection that
killed "friends run Forge desktop" — and spends 1.26 GiB plus half a core of
**our** host per player, against 1.43 GiB in the player's own tab.

### Lane B's real finding is not the number

**Clicking a card in Forge's hand changes exactly zero pixels** — measured six
times by full-canvas diff across three boots. Forge's Card Detail and Card
Picture panels are driven by **mouse-over**. So the measured event is the
pointer *arriving*, not the button going down.

Which means **a press→pixel figure for a card in hand does not exist**, and
every refusal Wave 15 recorded under "THE NUMBER WAS NOT TAKEN" was the rig
correctly declining to invent one. A lane that had wanted a number could have
produced one by watching the wrong region and never known.

### Lane A's result is a negative, and it is worth more than a pass

20/20 cold boots now reach the home screen. But the lane **killed its own
theory**: the stall is not an IndexedDB quota — it is inside CheerpJ, upstream
of IndexedDB. And it said plainly that **its own mutation test had no power**,
naming the 175-unpack experiment that would settle it.

A lane reporting "my evidence does not support my fix as strongly as it looks"
is the behaviour this project has been short of, given its history with checks
that cannot fail.

### Found: CI has NEVER run the Forge match e2e

`play.spec.ts:411` is `test.skip(!forge.ok, …)`, and **`.github/workflows/ci.yml`
sets no `CARDTABLE_FORGE_JAR`** (verified — no mention anywhere in the file). So
green CI is **3 of 4** e2e tests, and the one it skips is the only test that
exercises a real child JVM.

Pre-existing, announced rather than silent, and **the tracker has been quoting
"CI green" across many waves without knowing it.** Now in memory as
`ci-skips-the-forge-e2e`.

### The wave file had a bug, and it was the tracker's

The manager re-cut `apps/server/package.json` from lane C to lane D before
dispatch, because D's 0.39.4 upgrade could not typecheck without it. **Correct,
and the tracker's error**: the lane file lists were intersected for *overlap*
and came back clean, but intersection cannot catch a file a lane **needs and
was not given**. Both checks are required; only one was run.

### Protocol deviations, both disclosed and both right

- **Sub-agents did not commit.** Four agents racing HEAD on one branch is worse
  than the protocol's letter; the manager committed each lane after verifying
  it.
- **Run data was moved out of `~/.cache`** into `boot/out/` and
  `firstpaint/out/` with derived TSVs — *"the wave's two numbers should not live
  only in a directory named cache."* Agreed, and it is why this close could
  check them.

### Still open

- **Starting a purely local game builds a Netty server, and epoll is not
  there.** One more patch; the blocker was not previously known to be on that
  path.
- Lane A's 175-unpack experiment, to give its fix real evidence.
- CI's missing Forge e2e.

## Verified this pass (2026-09-20 — tracker, closing Wave 15)

**Forge's real match UI paints in a browser.** The tracker opened
`~/.cache/w15d-firstpaint/shots/measure-hand.png` and confirmed it: Forge's own
desktop chrome, two battlefields at 20 life, a seven-card hand with card art
(Satyr Wayfinder, Returned Centaur ×2, Swamp, Forest), the Prompt panel reading
*"Ault, you are going first!"* with live **Keep / Mulligan** buttons. Reached by
**four small patches over stock Forge**.

`forge/` pristine (`2ad70eb4`, unchanged). Gate re-run here: `pnpm check`
exit 0, **1,855 passing / 7 skipped**.

### The number the operator asked for does not exist, and the manager said so

§0 required *"a click-to-pixel figure taken the same way streaming's was"*. It
was not produced, because a boot-reliability bug in the `res/` unpack fails
about half of runs. **The manager reported that plainly rather than inventing a
figure**, which is the right call and the reason the rest of this is worth
trusting.

### The tracker's own 65 ms was wrong, and the tracker propagated it

`docs/spikes/streaming.md`'s headline — *"65 ms of click-to-pixel on this
host"* — is **~50 ms of deliberate harness button-hold plus ~13.6 ms of real
work**. `rfb-latency.py` holds the button 50 ms and starts its clock at the
press; a browser acts on the press, so **a real player never pays that 50 ms**.

Independently reproduced by lane D. **The tracker quoted 65 ms as streaming's
bar repeatedly across Wave 14 and Wave 15 planning**, including in the wave file
that set this lane's gate. The comparison it implied — CheerpJ needing to beat
65 ms — was never the right test.

`streaming.md` is owned by no lane and **still carries the uncorrected
headline**. Fixing it is a tracker action, not a lane's.

### The real comparison, at the player's screen

| | streamed Forge | Forge under CheerpJ |
| --- | --- | --- |
| event→pixel, composited | 49.7 ms (real Forge) | 49.5 ms (**a floor** — one component, so real Forge is slower) |
| per cold cache | 0 | **19.19 MB** from a third party we cannot self-host |
| memory | **1.26 GiB on OUR host, per player** | **1.43 GiB in the PLAYER's tab** |
| the player's network | **2 × RTT on every click** — up with the click, back with the pixels. ~150–200 ms over the internet | **0** for anything the UI answers locally; 1 × RTT + ~6 ms only when game state moves |

**Latency does not decide this.** On loopback they are level; over the internet
the asymmetry is enormous and runs CheerpJ's way, because streaming pays an RTT
on *every click* while CheerpJ pays one only when the game state actually moves.

**What decides it is cost and risk.** Streaming spends 1.26 GiB and half a core
of *our* host per player and gives up the room layer entirely. CheerpJ spends a
**1.43 GiB browser tab**, a 19.19 MB third-party download, and ~12 s of boot —
with no fallback if `cjrtnc.leaningtech.com` goes away. The 1.43 GiB is new and
is a real ask of a laptop; it belongs in front of the operator beside the
download.

### Two debts this wave created

1. **Lane C's endpoint is landed, tested and UNREACHABLE.** Verified:
   `apps/server/src/play/browser/` exists with its own tests, and nothing in
   `apps/server/src/index.ts` references it. Two lines in a file no lane owned.
   Correct protocol, real debt — and a browser client cannot reach the server
   until it lands.
2. **`streaming.md` still says 65 ms.** Above.

### What this changes about the route

Wave 14 called CheerpJ *GO-WITH-COST* gated on an unrun probe. Wave 15 leaves it
**not a research risk** — an engineering cost with a known shape. The remaining
blocker is not latency and not architecture: it is that the `res/` unpack fails
about half the time on boot.

## SCHEDULED — the wave AFTER the game client: `templates/game` adoption

**Operator decision, 2026-09-20:** *"lets make sure that we work through their
new template after we're done testing the inner functionality. make sure thats
recorded as the objective for the next wave, after we're done with the game
client itself."*

So the order is settled and is not a judgement call for a later session:

1. **Now — the game client.** The browser-side Forge route: CheerpJ's transport
   (lane B item 1, unblocked by the natives probe), and/or the remaining
   `forge-gui-mobile` cuts. Prove the inner functionality works.
2. **Then — this.** Adopt hadoku_site's `templates/game` outer shell and
   **delete our own wrapper code in favour of it.** The operator's framing:
   *"we will need to take this seriously and remove all our custom outside
   wrapper code for it instead."*

That ordering is deliberate. The template is the shell; the client is what goes
inside it. Adopting the shell first would mean re-doing the adoption around
whatever the client turns out to need — and the client is the part that is
still unproven.

**Scope note for whoever runs it:** the operator said *remove* our custom
wrapper code, not wrap the template around it. The four deletions below are the
floor, not the ceiling — `apps/ui/src/chrome/**` (Wave 14 lane D, written by
hand because no template existed yet) is a candidate too, and should be checked
against what the template ships rather than kept by default.

Source:
`/home/hadoku/srv/hadoku_site/docs/requests/CARDTABLE_GAME_TEMPLATE_ADOPTION.md`.
Recorded with what the tracker verified independently, because every line
reference in it checks out.

**Their headline: we do not hydrate the template.** *"You already are it,
written by hand, a version behind."* Re-hydrating would scaffold a fresh app
next to a repo carrying a draft engine, a JVM bridge and a forge vendor tree.
They are explicitly not proposing it, and are not asking for a timeline.

### A security finding about OUR production, which they fixed

`injectUserId` was not only how the server learns who is calling. It is **the
only thing that strips a client-supplied `X-User-Id`** — `proxyRequest` deletes
that header inside `if (injectUserId)` and nowhere else. Verified in their
source (`workers/edge-router/src/proxy.ts:272-273`).

So before 2026-09-19 the edge forwarded whatever `X-User-Id` a caller invented,
**under a valid `X-Edge-Auth` seal telling our server to believe it**. Anyone
who could reach `hadoku.me/cardtable` could assert another player's identity.
The `anon` display name we reported was the mild, visible half of the same bug.

`injectUserId: true` is now on the cardtable mount
(`edge-router/src/index.ts:1577`, verified). **Live confirmation still
outstanding** — the server log's last entries predate their deploy and the
tracker cannot mint an authenticated request; the next real page load settles
it. Rooms already persisted with `anon` keep it; nothing backfills.

### UPDATED 2026-09-20 — target is **0.39.4**, and two new items

hadoku_site revised the doc mid-w15. The tracker checked all three against our
code: **none of it changes Wave 15**, which is the CheerpJ client and does not
touch the room layer. All three are for the w16 adoption.

**1. Go to 0.39.4**, not 0.39.3.

**2. `seatRows` — we do NOT have this bug, and the reason matters.** Their
warning is that a screen drawing a pod's seats from `room.seats` renders
arrivals rather than pod size, so a four-seat room with two players shows two
rows. Ours come from the engine: `games/magic/packages/draft/src/view.ts:54` is
`Array.from({ length: state.seatCount }, …)`, with `capacity` carried
separately, so a pod of 8 always renders 8.

**The interaction to watch in w16:** their deletion #2 asks us to drop
`room.seats = state.table` (`draftRooms.ts:230`) in favour of `RoomRegistry`'s
seat-table factory. That aliasing is *precisely* what keeps our seating
full-size and single-sourced — `draftRooms.ts:14-21` explains why two tables
would be two answers to "which seat is Alice in". Taking the deletion without
routing the engine's table through the factory would introduce the very bug
`seatRows` warns about. **Do the deletion and the `seatRows` adoption
together, or neither.**

**3. `onRoomDelete` — only bites once we start deleting rooms, which we
deliberately do not.** `draftRooms.ts:79-86` records the decision: `collectGC`
reaps a room whose `clients.size` is 0, which for a forty-five-minute draft is
every room the moment a blip lands on the last connected player. So rooms live
for the life of the process — *"a slow leak and a much smaller one than
destroying a game in progress."*

What we would leak **if** w16 enables GC: the `vacating` timers
(`draftRooms.ts:130`, `:407`) and, for play rooms, the match's JVM handle.
`onRoomDelete` is the hook for exactly that. So the order in w16 is: adopt the
hook **first**, then consider enabling GC — never the reverse, and the
"no GC" decision should be re-taken explicitly rather than inherited by
accident from a package default.

### Four deletions, gated on upgrading 0.38.115 → **0.39.4**

All three packages are published at **0.39.3** (checked). **All four targets
exist at the lines they name** (checked):

| our file | delete | replaced by |
| --- | --- | --- |
| `room/draftRooms.ts:378` | the re-seat guard `seatParticipant(room.seats, …)` | `leaveRoom` now drops the client first |
| `room/draftRooms.ts:230` | `room.seats = state.table` | `RoomRegistry`'s seat-table factory |
| `room/identity.ts:35` | the whole `createHash` digest | `createParticipantIdDeriver(domain)` |
| `room/identity.ts:132` | `participantHandle` | `@wolffm/rooms-protocol` |

**They adopted our domain scheme** — `hadoku.cardtable.participant.v1` produces
the same ids, so this is a cleanup, not a re-identification. Two shapes changed
and will not typecheck silently: the deriver returns `{ id, tier }`, not a bare
id; and per-tier separation is enforced inside the package, so there is nowhere
to pass a second domain string.

### The trap in it, which this project has now hit six times

> *"Whatever currently pins your re-seat guard now passes because the PACKAGE
> does it. That reads as coverage and is not."*

**A test that goes quiet rather than red.** It is only observable with **both**
`seatHoldMs: 0` and `disconnectGraceMs: 0`, where a seat is empty, unreserved,
and the next arrival takes it while its owner is still connected on another
tab. Under shipped defaults the grace and the reservation each hide it.

**Re-aim that test; do not delete it.** Their
`templates/game/apps/server/test/rooms.test.ts` runs a second server configured
that way for exactly this.

### Do NOT delete our disconnect grace

Watchparty deliberately did not take it and they were right: it covers the
other ordering — a refresh drops the old socket ~36 ms **before** the new one
joins, so there is nothing live to find at close time. That is Wave 11's own
finding, independently arrived at. If it ever goes upstream they would take the
API from ours rather than invent a second.

### They guessed we share the `sendFile` trap. Half right — and their fix is better

`res.sendFile(absolutePath)` 404s from any dot-directory, because `send`
applies its dotfiles rule to the whole path. We **found this in Wave 11** and
**detected** it: `checkBundle` mounts the real `sendIndex` on a throwaway
loopback server and `/health` says `degraded` if it 404s
(`apps/server/src/base-path.ts:18-36`).

Detecting is not fixing. Their one-liner —
`res.sendFile('index.html', { root: CONFIG.webDir })` — makes the app **work**
from a worktree instead of honestly reporting that it cannot. Worth taking.

### Shared fate we did not have before

`MAX_EPHEMERAL_ROOMS` (800) is now **one pool across every namespace**, so a
second game app shares it with our draft rooms. Measured headroom is 1600 rooms
/ 6400 sockets at 10% of a core, and a per-namespace cap is on offer if a draft
night ever meets a runaway neighbour. Also: `EPHEMERAL_ROOM_NAMESPACES`
**replaces** the default, so `cardtable` must stay in the list when the next app
is added — their wrapper now states it explicitly rather than relying on the
default.

## Verified this pass (2026-09-20 — tracker, closing Wave 14)

Landed `b597510..1aaf108`. **`forge/` is pristine** — submodule unchanged, no
`target/` dirs, D2 holds. **The three spikes changed zero product code**, which
I checked by diffing `apps/` and `packages/` across each: empty. Gate re-run
here: `pnpm check` exit 0, 1,841 passing.

### The answer to the question the wave asked

| lane | verdict | the number that carries it |
| --- | --- | --- |
| A — TeaVM on the client | **NO-GO**, but not where D7 died | the **view layer links clean: 0 missing APIs, a 493 KB artifact** |
| B — CheerpJ | **GO-WITH-COST** — contingent | the whole GO rests on one probe **never exercised** |
| C — streaming | **WORKS** | 1.26 GiB, 0.5 core, ~1 Mbit/s, **65 ms click-to-pixel** |

**Lane A is the important result and "NO-GO" undersells it.** D7 could not
produce an artifact at all. Lane A produced a real 493 KB one for
`GameView`/`CardView`/`PlayerView`/`Tracker` and the 214-property
`TrackableProperty` — **the half that is actually on the wire** — with zero
missing APIs on both WASM GC and JS. `java.util.concurrent.locks`, D7's killer,
is **not** on the client's path except through a dev-mode snapshot that is dead
when `GameView.getGame()` is null and a quest-draft bracket behind the win/lose
screen. Forge's outbound half costs 3 APIs, none of them `java.util.concurrent`.

What actually blocks it: `forge-gui-mobile` is a whole product — quest,
adventure, gauntlet, deck editor, a server-hosting singleton — reachable in a
few hops from the match screen, and TeaVM's whole-program analysis links all of
it. Cutting **eight named edges** takes 53 missing APIs → **11**, measured, and
removes `forge.game.Game` from every chain. The lane's own caveat, inherited
correctly from D7: *fixing all 53 only gets you to the next link error*, because
these entry points call each protocol method once with null arguments.

**Lane B corrected my brief.** I wrote *"targets `forge-gui-desktop`
essentially unmodified"*; it does not — the stock jar boots, reaches
`SplashFrame`, and dies on networking and the filesystem, both needing fork
changes. The verdict is GO-WITH-COST because all three fixes are local and
named to the line, not research. **But its own "NOT verified" section says the
entire GO depends on CheerpJ's `natives` JS-interop path, which was never
exercised.** That is not a GO yet; it is a GO gated on one afternoon's probe.

**Lane C built the thing.** A real Magic match, real Forge UI, card art and
all, rendering in Chrome — for less RAM than a browser tab and 65 ms of
click-to-pixel measured on this host. And it is still the wrong default for the
reason the operator already gave: the match stops travelling through our
netcode, which reduces the watchparty room layer to chat around a video feed.
The lane says so itself rather than selling it.

### Lane D shipped, correctly — and with no tests

`HadokuThemeRoot` + `AppHeader`, no local theme hook (the template's
capitalised rule, honoured). 450 lines of product code and **zero test files**;
`AppChrome` has no test at all.

**That is a flaw in the wave file, not the lane.** §D's done-when asked that
"the theme picker works and persists across a reload" without demanding a test
that proves it, so the lane met the letter. The claim that persistence works is
currently unverified by anything that runs.

### Found: `@wolffm/themes@5.8.5` calls `matchMedia` unguarded

`prefersDark()` guards it; the effect that follows the OS light/dark switch does
not — `dist/useTheme.js:216` is a bare
`window.matchMedia('(prefers-color-scheme: dark)')` inside a `useEffect`. jsdom
has never implemented it, so mounting `AppChrome` threw in **26** existing
tests. Lane D shipped a feature-detected polyfill
(`apps/ui/src/chrome/matchMedia.ts`) and documented it as upstream's bug. It is
not a test-only concern: any embedder without the API takes the same throw in a
real browser. **Worth reporting to the themes owner.**

### CI has been QUEUED for 15 minutes, and the host is why

Load average **44.51 on 12 cores** — a manually started
`dataplatform.cli media perceptual --workers 4` is saturating hokon, which is
also the CI runner. The manager reported one unreproducible e2e red (a Forge
match spec blowing a 300 s wall-clock budget at turn 4, then passing three times
at ~38 s under higher load) and blamed this. **The load corroborates it**, and
`e2e/**` is byte-identical to what was green, so no lane introduced it. The
tracker has NOT re-run `pnpm e2e` for the same reason — a timing-budgeted test
on a 3.7× oversubscribed host measures the host.

## Previously verified (2026-09-19 — tracker, closing Wave 13)

Landed in one push, `e08bb68..06006f4`. Gate re-run by the tracker: **1,836
passed / 6 skipped**, exit 0 — up from 1,775. Deploy tree at `06006f4`, PM2
restarted **after** the install (21:57:36.675Z start, 21:57:36.803Z complete),
warm JVM at 6.5 s, `/health` healthy. `/api/rooms` answers **404 to anon**, so
the friend gate bites on the new surface.

| lane | commit | verdict |
| --- | --- | --- |
| A | `9577740` | rooms, list, passwords — **mutation-tested by the tracker** |
| B | `2c4a253` | front page is the room list |
| C | `d6396de` + `d0d07d8` | in-room 1v1 — **the old two-deck path is closed, verified** |
| D | `8cda565` + `9a784f8` | basics exempt — **mutation-tested by the tracker** |
| E | `06006f4` | **unplanned lane**, see below |
| wave | `509b086`, `8c089bc` | the files no lane owned |

### Lane D — the bug that made the draft half unplayable

Mutation-tested here, not accepted: neutering `splitBasicLands` in `gate.ts`
fails **5** tests, restored 77 pass. The five names show the edges were
actually thought about, not just the happy path:

- *is legal with 17 Islands, and the text checked is the text sent*
- *still refuses a non-basic the caller did not draft, by name*
- **exempts only Forge's five: an undrafted land outside them is pool-checked**
- *does not let the lands count twice or vanish: 23 + 17 Islands is 40*
- *still refuses a non-basic in the basics pile*

The third is the one that matters. A blanket "lands are fine" would have let a
Celestial Colonnade ride in as a land; the exemption is `isBasicLand` —
Forge's own five from `MagicColor.java:138` — and no second list.

### Lane A — the password is built as privacy, as specified

scrypt with a per-room random salt, `timingSafeEqual`, and the salt and hash in
a **private map off the room record**, so a room cannot be serialised with its
secret by accident.

Mutation-tested: changing the wrong-password response from 404 to 403 fails
**4** tests, including *"answers a wrong password and a missing room with the
SAME bytes"* — the anti-enumeration property. There is also a test that greps
the captured **log**, not just the body, for the password, its hash and its
salt.

### Lane C — the shape the operator rejected is actually closed

`routes.ts:622`: a body naming two decks with `opponent: 'human'` gets **422**
with *"a match against a person starts from a room"*, and `h.specs` is empty so
Forge never launches. The AI arm stays, correctly — the AI's deck is nobody
else's choice. The test notes the default opponent is `'human'`, so the shape
is closed even when the field is omitted.

The manager removed the deck builder's "against a friend" radio in the wave
commit, out of lane, and was right to: C's gate now refuses exactly that body,
so leaving the control would have shipped a button that returns 422.

### Protocol deviations, both disclosed, both acceptable

1. **Sub-agents did not commit.** The manager committed every lane itself via a
   per-lane temp `GIT_INDEX_FILE`, because the tracker's handoff prompt told it
   to commit each lane. That contradicts the wave file, which says implementers
   commit. **The handoff prompt was the tracker's error, not the manager's.**
   It verified each lane's commit in isolation in a throwaway worktree, which
   is a stronger check than the shared tree gives.
2. **One red intermediate commit.** `2c4a253` (B) alone reds a `constructed.test.ts`
   case that is lane C's file, fixed by C's next commit. Disclosed **in B's own
   commit message**, which is where a bisector meets it. Cost is a bisect
   landing on one red commit; the alternative was ordering B after C for a test
   neither wholly owns.

### Lane E was not in the wave file

`06006f4` rewrites `e2e/play.spec.ts` (+444) and `harness.ts` so the play e2e
starts **from a room**, each friend loading their own deck. `e2e/**` was listed
as owned by NOBODY, so this is an unowned-file edit rather than a lane
collision, and it is the right work — without it the browser suite would still
drive the flow the wave deleted. **Recorded because the tracker did not plan
it**, and an unplanned fifth lane is the kind of thing that is fine once and a
process problem if it becomes normal.

### Found: room persistence lives INSIDE the clone (new, low, latent)

`index.ts:238` resolves the store to `apps/server/data/rooms`. It survives a
deploy today — `data/` is gitignored (`.gitignore:24`) and the deploy runs
`git reset --hard` but **no `git clean -fdx`**, and reset leaves gitignored
files alone. Verified in hadoku_site's `deploy-executor.ts`.

It is still fragile, and it contradicts the pattern this fleet already settled:
the Forge jar was deliberately put at `~/.local/share/cardtable/` because, in
hadoku_site's words, *"it sits outside the clone, so no deploy's stash or reset
can touch it."* Rooms and their passwords now depend on nobody ever adding a
`git clean` to a deploy step — a completely ordinary thing to add. Moving it
under `~/.local/share/cardtable/rooms` is a one-line change to the same
`CARDTABLE_ROOMS_DIR` default that already exists.

## Previously verified (2026-09-19 — tracker, the match-hang bug)

**Every production match hung at Turn 0, and the browser suite was green
throughout.** The operator found it by trying to play: both seats claimed, an
empty table, nothing to click.

### The bug

Forge opens a match with `showPromptMessage` + `updateButtons` — the coin toss.
Neither is a blocking `ask`: no `callId`, no reply schema, nothing for
`currentAsk` to return. `LiveBoard` drew only `asks`, so there was nothing on
the page to answer with, and Forge parks forever waiting. `Turn 0 / hand 0 /
library 60` was the CORRECT state: the toss happens before opening hands are
dealt, so the board was right about everything except the one thing you could
act on.

**The server was never at fault.** `match.ts` already stored both frames per
seat and `resendAfterSnapshot` replayed them on join. The client folded them
into the state channel and drew nothing. Diagnosed from Forge's own stderr in
the live run dir (`GuiGameEvent 12: updateButtons`, `13: showPromptMessage`)
against a seat whose browser rendered neither.

Fixed in `LiveBoard` + `live/match.ts` (`8137132`): `LiveMatch` carries
`prompt`/`buttons`, `pressButton` sends the act, a disabled button refuses the
click, and pressing one disables the bar until Forge sends a fresh one —
otherwise a stale bar answers the NEXT question, which is worse than drawing
nothing.

### The seventh green gate that did nothing — and this one was load-bearing

`e2e/play/hands.ts` opens a second socket per friend to press these buttons.
Its own header says so: *"TEST SCAFFOLDING for a product gap: the buttons the
board does not have"*. The spec recorded the gap as `uiAloneAtStart` —
`controlsOnPage 0, promptOnPage 0, turnOnPage "Turn 0"` — which is a precise
description of the operator's screenshot, written by our own suite, and passed
anyway.

**The tracker reported that suite as "two friends play one Forge match" and
told the operator production was ready. That was wrong**, and it was wrong
because "4 passed" was read instead of what the test did.

`e89a78c` fixes the test: whichever seat holds the ENABLED bar must answer by
clicking its own page, and the click must move the game (Forge deals opening
hands only once the toss is answered, so a library still at 60 means nothing
happened). Which seat wins the toss varies by seed — bob on one run, alice on
the next — so it finds the decider rather than assuming.

Mutation-tested against a real Forge, both directions:

| board | result |
| --- | --- |
| pre-fix | **FAILS** — *"neither board drew Forge's button bar — the match cannot be started by a human"* |
| restored | passes — *"alice answered the opening prompt on their own board"*, 1 passed (32.8s) |

`controlsOnPage` moved **0 → 2**.

### A third instance of the same shape, in the tracker's own verification

The first mutation run **passed** with the broken board. Cause:
`VAR=x cmd1 && cmd2` exports to `cmd1` only, so Playwright ran without
`CARDTABLE_FORGE_JAR`, **skipped** the test, and exited 0. A skip reads as a
pass. Three instances in one session — the scaffolding, `| head; echo $?`, and
this — all of them a green signal proving nothing.

### Still open: the board cannot click CARDS

`hands.ts` remains, narrowed to what it is still needed for. A human can now
start a match and answer prompts; they **cannot play a land or cast a spell**
through the UI. Nothing covers that for a human, and it is the next lane —
the last thing between the operator and an actual game.

### Not verified: production itself

The fix is verified against the BUILT BUNDLE of the deployed commit, in two
real Chromium contexts. The Chrome extension is not connected, so the tracker
could not drive an authenticated production session. That is strictly less than
a production test and is not being reported as one.

## Previously verified (2026-09-19 — tracker, closing Wave 12)

Landed in one push, `8ec31f6..481875e`. Deployed tree carries it, PM2 restarted
**after** the install (`Starting PM2 service: cardtable` 00:16:33.839Z, deploy
complete 00:16:33.917Z), friend gate still 401 anonymous, play healthy
(`spare-warm bootMs:3537`). Gate re-run by the tracker: **1,773 passed / 5
skipped**, exit 0 — matching the manager's number exactly.

| lane | commit | verdict |
| --- | --- | --- |
| Step 0 | `bc54f99` | rooms 0.38.111 → **0.38.115** in all six `package.json`, re-checked by grep |
| A | `12fefad` | four eras, 6 decks each — **verified, mutation-tested by the tracker** |
| B | `481875e` | builder works; drafted decks with basics blocked by a **server bug** — confirmed in code and at runtime |
| C | `0f19af4` | run dirs bounded — **verified live and mutation-tested by the tracker** |
| D | `d40f92a` | settled "cannot" — **central claim re-derived from the tarball independently** |

### The window now has a collection in all six eras

49 decks across 8 collections. New: SCG Orlando 2011-05-14 (NPH), SCG Richmond
2011-08-14 (M12), SCG Indianapolis 2012-06-16 (AVR), SCG Kansas City 2012-08-11
(M13) — 6 decks each, five colours per era, one deck per archetype label rather
than a Top 8 full of Caw-Blade and Delver mirrors. SCG Opens over GPs because
the GP Top 8s failed the five-colour rule.

**Mutation-tested by the tracker, not accepted:** swapped `Augur of Bolas|M13`
for `Sphinx's Revelation|RTR` (a set *after* that era) in Prokop's UW Delver →
**1 failed / 229 passed**, naming
`scg-kansas-city-2012-1-mike-prokop is legal in its own era's frozen pool`.
Restored → **230 passed**. The pool genuinely bites.

### Lane B found a real bug and correctly refused to fix it

**A drafted deck with basic lands cannot be played.** The builder works, a
drafted deck reaches Forge, and a match was created (`m-…`, 201) —
but only with **zero basics**. Add 17 Islands and the server refuses with
*"plays 17x Island but drafted 0"*.

The tracker confirmed the mechanism by execution, not by reading:
`deckFromDeckFile` returns `basics: []` and leaves the Islands in `main`
(printed directly), `poolOf` is `main + sideboard`, and the draft arm
(`gate.ts:346`) compares that whole thing against the drafted pool.
`deckIssues` has **no** basic-land exemption on the pool arm — it only checks
`deck.basics` for *"is in the basics pile but is not a basic land"*, and that
pile is always empty on this path.

**The fix is already in the repo**: `isBasicLand` / `BASIC_LAND_NAMES`
(`deck.ts:119`, `:40`). Split basics out of `main` before `deckIssues` in the
draft arm. It sits in `apps/server/src/http/**`, which **no lane owned this
wave**, so declining it was right — a lane that reached outside its files would
have been the worse outcome. **First item of Wave 13.**

### Incident: a test server swept production's run directory

Lane C's new boot sweep is correct. Lane B started a test server **without**
`CARDTABLE_PLAY_WORK_DIR`, so it defaulted to production's
`/tmp/cardtable-play` and removed **173 dead directories**. The live-process
guard held and production's running JVM was untouched, which is the part that
matters — but **old crash diagnostics among those 173 are gone**.

The cause is a default that points at production, not a bug in the sweep. The
manager had B restart with the var set and saved
`dev-servers-need-play-work-dir` to memory so future waves brief it. Worth a
stronger fix than a memory: a dev server that boot-sweeps a directory it did
not create is a footgun with one safe configuration and no warning.

### Lane C, mutation-tested by the tracker

Disabled the clean-end `rmSync` (`host.ts:619`) → **2 failed / 12 passed**;
restored → **14/14**. One of the two names its own hazard:
*"a finished match's directory is gone — and Forge's res behind its symlink is
untouched"*. A recursive delete that followed that symlink would have eaten the
vendored Forge resources.

Live: production's `/tmp/cardtable-play` holds **1** directory (its own spare),
down from 174, and the boot sweep logged
`run-dirs-swept … removed:2 crashRecordsRemoved:0`.

### Lane D — re-derived independently, and it is worse than "no types"

The tracker re-packed `@wolffm/watchparty-ui@0.38.115` and checked the tarball
without reading the lane's numbers first: **0 `.d.ts`**, no `exports` map, no
`peerDependencies` — and `types` is set to `./dist/index.d.ts`, **a file the
tarball does not contain**. The package advertises types it does not ship,
which is a packaging bug on their side, not a preference of ours.

The 34 `data:image/png` URIs are confirmed and the tracker's own first count of
68 was the sloppy one — 34 in the `.js` that ships, 34 more in sourcemaps. The
three chunks named (`cover`, `GameModule`, `MapEditor`) are right.

`docs/requests/WATCHPARTY_ROOM_CHROME.md` asks for `RoomChrome` on
`@wolffm/watchparty-ui/room-chrome`, contracts C1–C10, target **0.39.0**. It is
written and **not sent** — sending is the tracker's call, and it is an operator
decision because it commits us to a dependency. **See O9.**

### Corrections the tracker owes

**The AI-attribution trailers were mine and they were wrong.** `AGENTS.md`
forbids them, the harness reminder that supplies them explicitly yields to the
user's own instructions, and `git-identity-and-attribution` was already in
memory saying so. Three pushed commits carry them — `367f963`, `41878d6`,
`8ec31f6` — and the manager was right to rebuild the unpushed `cfa4e76` as
`ccf6aef` without them. Not rewriting pushed history unasked; stopping.

## Previously verified (2026-09-18 — tracker, closing Wave 11 from artifacts)

**The w11 worktree, branch and directory are all gone, and the closing notes
were never pasted.** That cost nothing. The protocol's own rule is that the
commits, the gates and the deployed tree *are* the report and the prose never
was — so this close is built entirely from artifacts I re-ran myself.

All four lanes landed on `main`, and **every lane stayed inside its declared
files** (checked with `git show --name-only` per commit):

| lane | commit | done-when | verdict |
| --- | --- | --- | --- |
| A | `fe17cfd` | resyncs proportional to genuine gaps, before/after both quoted | **met — and better than the target.** See below |
| B | `0100177` | two contexts play a real match, prompts answered from both seats | **met.** `play.spec.ts` passes in 35.6 s |
| C | `ce9fe9c` | the guard's status settled and stated; flicker fixed or explained | **met**, and honestly — see below |
| D | `debd2c2` | a constructed match starts from the UI with a validated deck | **met**, narrower than its row |

### Lane A — measured, not accepted

The done-when needed live data, so the tracker ran `pnpm e2e` and read
`e2e/.run/summary.json` directly rather than taking a number on trust:

```
serverPicks: 90, serverResyncs: 0
```

Before was **90/90** — every round a gap, a dropped update and a snapshot
request. It is now **90/0**. Not "proportional to genuine gaps" but zero of
them, because with `carries: 'full-state'` on the envelope there are no genuine
gaps in a draft. `passDirections` still alternates (`alice→bob, bob→alice,
alice→bob`), so the wheel and the pass order survived the change.

### Lane D fixed a sharper bug than its title

"The deck the gate checks is the deck Forge plays" is a **format-gate bypass**.
`parseDck` and Forge's own reader disagree about where a section ends on certain
characters (tab, LF and friends), so a crafted `.dck` could be validated as one
deck and played as another. The fix refuses the text wherever the two readers
would split it differently, rather than patching either parser to match.

Its row also allocated `apps/ui/src/screens/**` and the lane touched none of it.
**Not a miss** — the constructed screens landed in Wave 10 (`0a92f13`), so only
the server half was outstanding. The wave file over-allocated; the lane was
right to leave it alone.

### Lane C said what it could not prove

Wave 10's finding 3 was that the refresh guard is never exercised in a real
browser — the seat reservation does the work, and on loopback the old socket's
close lands *before* the new join. C did not manufacture a test to hide that. It
documented that the guard still earns its place for the ordering it protects
against, fixed the flicker via the reservation path, and left the guard covered
by its unit test. That is the correct outcome for a "settled and stated"
done-when.

### The suite, re-run by the tracker

`pnpm e2e` — **4 passed (1.8m)**, plus `isolation.test.ts` 8/8 with all six
mutations failing as designed. The play run used **real Standard decks**: Ben
Stark's Mystic Caw-Go v Naoki Nakada's Mystic Caw-Go, PT Paris 2011, format
`2011-02-13`. It reached turn 5, cast `Mana Leak` and `Spreading Seas`, answered
a real coin-toss prompt from Forge, took 39 and 40 acts from the two seats, and
finished with `serverRefused: []` and **`jvmsLeft: []`**.

CI green on `367f963`; the local gate is 1,645 passing / 5 skipped.

## Verified this pass (2026-09-18 — tracker, Forge jar install)

**Play is live in production.** The half hadoku_site assigned to us is done, and
the 503 on `POST /api/play/matches` is gone.

### The jar

Built from the submodule pin `2ad70eb4` in the scratch clone `~/.cache/w7b-forge`,
which `git status --porcelain` confirmed clean at that sha. Installed to
`~/.local/share/cardtable/forge.jar` (hadoku_site's chosen path: outside every
checkout, so no deploy's reset can touch it; no version in the name, so the path
never changes). sha256 `4935b266bce3f098…`, 39,686,151 bytes.

**The vendored `forge/` tree was never built in and is still pristine** — D2
holds: `git submodule status forge` unchanged, no `target/` dirs.

### The clean build was not a formality

The first build I ran was incremental (`mvn package`, no `clean`) and produced a
jar byte-identical to lane B's 2026-09-16 scratch build. The clean rebuild from
the same sha produced a **different** sha256. So an incremental build across a
checkout change does not reproduce, and `clean` is now a documented requirement
in `docs/FORGE_JAR.md` rather than caution. The clean artifact is what is
installed.

### What proves it works

| claim | evidence |
| --- | --- |
| the jar carries `2ad70eb4` (`forge server`) | `unzip -p … forge/view/Main.class \| strings \| grep -x server` hits; `java -jar … server --help` prints our own `DedicatedServer` usage and exits |
| the jar carries `1f19a230` (Sentry DSN stripped) | no `sentry` string in the compiled `Main.class` — so **our crashes do not report to the upstream Forge project** |
| the 503 is gone | `index.ts:239`'s `play: no Forge` warning is **absent** from `cardtable-error.log` after the restart. The route 503s iff `deps.host === null` (`play/socket.ts:218`), and `host` is `forge.ok ? jvmHostFactory(…) : null` — no warning means `forge.ok`, so that branch is unreachable |
| Forge actually launches | `{"evt":"jvm-spawned","pid":2240909,"spare":true}` then `{"evt":"spare-warm","bootMs":3828}`. `pgrep` shows the JVM running `-cp /home/hadoku/.local/share/cardtable/forge.jar`, headless, `-Xmx1g`. A config that resolved but could not launch would have died here |

Restarted through **mgmt-api** (`POST http://127.0.0.1:4000/api/cardtable/restart`
→ 200), never raw `pm2`, per `services/mgmt-api/CLAUDE.md`.

Gate re-run after the doc change: **1,645 passing / 5 skipped**, typecheck and
lint clean — unchanged from `8940bcf`.

### hadoku_site's ask-1 landed, and the error message proved it

Before the jar existed the warning read `CARDTABLE_FORGE_JAR is not set`; after
their wrapper change it read `does not exist: /home/hadoku/.local/share/cardtable/forge.jar`.
That flip is the proof their `tunnel.pathEnv` wiring is live — the var is being
passed, the file simply was not there yet. The generated wrapper
(`~/srv/hadoku_site/services/pm2/cardtable-wrapper.mjs:42-43`) carries both vars
in the child's `env:` block.

### Correction to my own ask-3 premise

I told hadoku_site there was no service-tier upload path. There is. Tiers rank
`public < friend < service < wife < admin` and `requireUploader` is
`tierAtLeast(auth,'friend')`, so a **service** key clears a friend floor. I read
that as friend-only. cardtable lacks an *identity*, not a path — which is why O6
stays open as a credential item and not a code one.

### Found: match run dirs are never cleaned up (new, low)

`stageRunDir` (`apps/server/src/play/host.ts:274`) `rmSync`s a run dir *before*
creating it, and nothing removes it afterwards. Every match gets a fresh random
id, so `/tmp/cardtable-play/` grows without bound — 78 dirs / 16 MB from one
day's testing, ~205 KB per match. `/tmp` is **tmpfs**, so this is RAM, though
13 G is free and a reboot clears it. Not urgent at friend-group volume; it is a
leak with no ceiling, so it gets a row rather than a shrug. Fix belongs wherever
the match's `stop()`/`overGrace` path already runs.

## Previously verified (2026-09-18 — tracker, closing Wave 10)

**All four lanes landed.** Gate **1,596 passed / 64 files**; CI and redeploy
green on `edf1847`; production 401; submodule intact; worktree and branch gone.

**PR-2's four-wave gap is closed. Two humans drafted a whole pod.** Lane D's e2e
drives two independent browser contexts — separate cookie jars — through join,
pick, pass, wheel, refresh and finish, 45 picks each, and **isolation holds over
every envelope received**. Ran it myself: **2 passed in 1.2 minutes**. Final
pools are reproducible across runs (digests `2a2131959181e76f` /
`2efa3f8728daeed8`).

**I ran every gated test rather than trusting the skip count.**

- `apps/server/src/play/` with the JVM gate on: **90 passed**, and the live leak
  control holds again — **144→0, 142→0, 140→0, 145→0** secrets per seat.
- `prompts.jvm.test.ts`: **2 passed**, twelve prompt types answered against a
  real Forge match with real counts (`getAbilityToPlay×19`, `getChoices×3`, …)
  — and the line that matters: **"0 state frames arrived while an ask was
  open"**. That is the desync failure mode the wave asked for, measured.
- **The 3 fixture-only prompts have checkable reasons, and I checked the
  sharpest.** `showOptionDialog` has **0 callers** in `forge-game`/`forge-ai` —
  it lives on `AutoUpdater` and `FServerManager`, lobby paths, not game code.
  `chooseEntitiesForEffect` is not reached (Forge prefers a card-pointing
  input); `sideboard` is answered by the bridge itself
  (`PlayBridge.java:150`). Those are findings, not gaps.

### Lane D found three real problems and correctly fixed none of them

It was a measurement lane and said so. All three are now owned by Wave 11.

1. **Every round is a gap followed by a resync — the recovery path is the
   normal path.** Root-caused and confirmed here in the code: the engine bumps
   `seq` on *every* state change, `runBots` takes six bot picks in one call, and
   the room emits **one** update — so the client sees `seq` jump by ~7,
   classifies a `gap`, drops the update and asks for a snapshot. Measured:
   **serverPicks 90, serverResyncs 90**, 45 resync requests per browser. The
   draft completes and costs an extra round trip every round. The deeper issue
   is conceptual: **`classifySeq` is built for a delta stream and the room emits
   full state**, where a gap is irrelevant.
2. **A real refresh does not exercise the `leaveRoom` guard.** On loopback the
   old socket closes 36 ms *before* the new one joins, so the seat is held by
   the **reservation**, not the guard. The guard is covered only by its unit
   test, and for ~80 ms the other player sees the seat empty.
3. **Dev-only: `/health` is green while every page 404s** when the server runs
   from a path containing a dot-directory — which is every agent worktree.
   express's `send` uses `dotfiles: 'ignore'`; `checkBasePath` uses
   `readFileSync` and does not care. Production is unaffected (no dot segment),
   but it will waste an agent's afternoon.

## Previously verified (2026-09-18 — tracker, closing Wave 9)

**All four lanes plus the integration check landed.** Gate **1,523 passed / 61
files**, CI and redeploy green on `e795cfc`, production 401, submodule intact.

**The big unknown is closed, positively.** A browser answers Forge's
`showConfirmDialog` mid-match — **5.8 ms median**, board state after the answer
matching the server. That loop had never run inside a live game before this
wave, and it was the single largest risk left in PR-4.

### I ran the two skipped tests rather than accepting the skip

`pnpm check` reported **2 skipped**, gated on `CARDTABLE_FORGE_JAR`. The gate is
honest — the test title carries its own skip reason — but a test that never runs
is not evidence. Wave 7 lane B's scratch build is still on disk, so I pointed
the env at it and ran them. **Both pass**, and the output is the strongest
evidence this project has produced:

- a real Forge match in a child JVM, **Forge boot 3.8 s**, two seats opened
- **seat 0: 142 secrets in Forge's raw stream, 0 in what was emitted**;
  seat 1: 148 → 0. Then 170 → 0 and 162 → 0 on a second pairing.
  **That is the hidden-information control measured against live game data**, not
  a fixture — the strongest form of it in the repo.
- a real ask answered in ~52 ms, across a fixed seed and random precons

**They still do not run in CI**, and that is the right trade (a 1 GB Maven build
does not belong in CI) — but it means the per-seat leak control is only ever
proven by someone running them deliberately. Recorded as a watch, not a defect.

### O3 is answered, and the answer is forced rather than chosen

**One JVM per match** — not a preference. `FServerManager` is a per-JVM
singleton holding one lobby; a second match dies with
`IllegalArgumentException: Hook previously registered` at
`FServerManager.java:276`, and **upstream's own test suite spawns one JVM per
networked game "to avoid the FServerManager singleton limitation"**
(`MultiProcessGameExecutor.java`). Both architectures were measured anyway —
shared would have been ~10 MB of live heap per match against **~730 MB of RSS**
for a separate JVM — so the cheaper option is the one that does not exist. The
spike still recommends putting a `matchId` on every Node↔JVM message, so the
architecture does not foreclose sharing if the singleton is ever fixed. Open
since Wave 1, deferred twice; closed with measurements.

### The remaining shape of PR-4

Fourteen prompt components exist **on fixtures** (lane C); one is wired live
(lane B). The gap between those two states is Wave 10.

## Previously verified (2026-09-17 — tracker, closing Wave 8)

**All four lanes landed; worktree and branch gone.** Gate **1,298 tests / 46
files** (was 1,143 / 37). CI and redeploy green on `c757a98`; production 401.

- **The submodule survived the close-out slip.** The manager reported git
  refusing to remove the worktree. Checked the failure mode a `submodule deinit`
  would have caused — **the deploy tree IS this checkout** — and it is intact:
  registered in `.git/config`, populated (19 entries), pinned at `2ad70eb4`,
  tree clean. The fix held.
- **Tier C's refusal is gone** — `grep -c 'z.never|tierCRefusal'` on `tier-c.ts`
  → **0** — and replaced with a schema validated against real captures.
- **The events arm is 41 modelled + 17 refused = 58**, not the 36/22 the wave
  predicted. More events fired than the 12-game sample had shown, which is the
  right direction to be wrong in. The 17 refuse **by name**, as instructed.
- **The cross-lane check exists and bites.** `tier-c.fixture.test.ts` parses all
  27 packets of the UI's board fixture under `DeltaPacketSchema`. Mutation-tested
  here: corrupting one numeric value in the real fixture **fails** it; restored,
  3/3 pass. That is the A↔C integration the wave asked the manager to run, and
  it is a committed test rather than a one-off.
- **The board renders from a real game's packet stream** and imports no socket —
  the fixture discipline held.

### Correcting my own framing, prompted by the operator

I wrote "~14 prompt components" without saying what a prompt component *is*, and
the operator rightly asked whether Forge doesn't run on discrete rules. It does,
and that is the reason the number is small: **the client decides nothing.** The
count is the SERVER→client methods that **return a value** — re-derived from
`ProtocolMethod.java`, it is **15**:

`showConfirmDialog` · `confirm` · `showOptionDialog` · `showInputDialog` ·
`getChoices` · `chooseSingleEntityForEffect` · `chooseEntitiesForEffect` ·
`getAbilityToPlay` · `assignCombatDamage` · `assignGenericAmount` · `order` ·
`manipulateCardList` · `sideboard` · `openZones` · `tempShowZones`

They are **UI affordances, not rules**. The rules stay Forge's, and the set is
closed because the enum is closed — which is the only reason the work was
sizeable at all.

## Previously verified (2026-09-16 — tracker, closing Wave 7)

**All four lanes landed; worktree gone.** Gate **1,143 tests / exit 0** (was
635). CI and redeploy green on `40060fa`; production 401 to anonymous.

- **Tier C is settled, and it is good news.** 48 delta packets from the stock
  harness, **658 over 12 captured games**, and **73,549 of 73,549 values
  round-trip through JSON — zero failures, zero unrepresentable.** The `mutate`
  target requires all three mutations to exit non-zero, so the control can fail.
  Lane F's week/month/quarter question resolves to **the state channel is days**.
- **The pin moved to `2ad70eb4`, and no count drifted — because lane B branched
  from `2cd497c` rather than upstream tip.** Verified the parent chain
  (`2ad70eb4 → 1f19a230 → 2cd497cfbeb`) and re-derived every documented figure at
  the new pin myself: **ProtocolMethod 45 SERVER / 15 CLIENT = 60**, **ApiType
  202 constants / 199 distinct / 206 files**. All unchanged. That was the wave's
  condition on moving the pin and it was met properly.
- **The Sentry DSN is genuinely gone.** `grep -cE '^\s*Sentry\.init'` → **0**,
  no DSN string anywhere in `Main.java`, and the removal is explained in a
  comment rather than silently blanked. `case "server":` now calls
  `DedicatedServer.start(args)` where it used to print "Not implemented."
- **The `ReplyPool` correction is right, and I read the source rather than the
  note.** `ReplyPool.java:54` is `private static final class CompletableFuture
  extends FutureTask<Object>` and `java.util.concurrent.CompletableFuture` is
  **never imported** — a nested class shadowing the JDK name. Wave 6 had the
  right mechanism and the wrong name; the correction had the right name and
  invites the wrong semantics. Both are now recorded with the trap named.
- **The events arm is the new long pole, and the finding is subtler than a
  count.** 32,604 event items survived base64 with 0 byte differences — and lane
  A says plainly that **a clean byte count is not "events round-trip"**: the
  payload is a Java object stream, so a browser that decodes it holds bytes it
  cannot read. It needs **36 per-event JSON schemas** (36 distinct `GameEvent`
  classes fired across 12 games, of 58 declared). Sized 1–2 days.

### The deploy tree's submodule — closed by accident, and it WILL recur

The manager reported ` M forge` on the deploy tree and correctly refused to
write to production. **That tree is this checkout** — `deploy-config.json:143`
is `"localPath": "hadoku-cardtable"` — and it is **clean now**, because syncing
the submodule earlier in this pass was the same one-liner.

**It is not durably fixed.** `buildCommand` is `pnpm install && pnpm build` with
**no submodule step**, and mgmt-api's `git pull` does not update submodules — so
every future pin move re-dirties the deploy tree, and eventually a `git pull`
refuses with *"local changes would be overwritten"*. **Operator item O8**; the
durable fix is in hadoku_site, not here.

### D12 note, recorded rather than actioned

The Wave 7 manager read `ReplyPool.java`, and `docs/FORGE_ANALYSIS.md` now
documents its mechanism. That is fine — P4 (`room-ask`) was already built clean
in Wave 5, and D12 already forbids a P4 clean-room agent from reading
`FORGE_ANALYSIS.md`. But **that manager, and this session, are contaminated for
any future P4 work.** A fresh agent is required if P4 is ever reopened.

## Previously verified (2026-09-16 — tracker, closing Wave 6 + PR-4 unblock)

**Wave 6 landed: all six lanes on `main`, worktree gone.** Gate **635 tests / 37
files** (was 473 / 28). The manager's three self-corrections and four handoffs
were re-derived here, not taken from the note.

- **`forge/` is genuinely clean after the incident.** The manager ran a Maven
  build inside the vendored tree, created 6 `target/` dirs, and removed them:
  **0 target dirs, 0 tracked changes, HEAD still `2cd497c`.** Confirmed.
- **The fifth vacuous gate is real, and is now fixed.** `git status --porcelain`
  on `forge/` cannot see build output — Forge's own `.gitignore` covers
  `target` — so §F.3's pristine check reported clean throughout. Proved it:
  with a `target/` dir present, **git reports 0 changes** while the new check
  fails. `scripts/spike/itoclient/run.sh` now uses `pwd -P` (the guard compared
  logical paths, so a worktree symlink never matched and waved the build
  through — reproduced: the fixed guard exits **2** through a symlink) and
  `assert_forge_pristine` checks for `target/` dirs as well as asking git.
- **The repealed-D13 survivor was ONE, not two.** `packages/shared/src/semantics.ts:59`
  carried it live and is fixed — the control stays, because what it guards
  changed rather than ended: the *payload* must carry an id, not a URL.
  `CLAUDE.md:17`'s mention is correctly **historical** ("until then this rule
  read…") and was not a survivor.
- **`CLAUDE.md`'s "Maven ✗" was stale and actively misleading** — Maven 3.9.16
  and Temurin JDK 21 have been under `~/.local/opt` since Wave 1 (D14),
  deliberately off `PATH`. It has now cost two sessions. Rewritten to say where
  to look before concluding the toolchain is absent.
- **Corpus is 118,026**, not the board's 117,941. Recounted.
- **"6 cards absent from Scryfall, all OM1" is WRONG and is now corrected.** OM1
  is in the corpus: **189 printings, all 189 `digital: true`.** They are not
  absent — they are digital-only, which the resolver refuses. That is the *same
  root cause* as the original 47, one layer down: `default_cards` fixed the
  cards whose representative printing was digital, and cannot fix a set whose
  every printing is.
- **`@hadoku/room-ask` MIT / D6 contradiction: both closed.** D16 amends D2 with
  the carve-out (clean-room, MIT destination, `room-store` GPL as the contrast);
  D17 supersedes D6's mechanism and keeps its layout intent.
- **PR-4 is unblocked.** `WolffM/forge` forked (1038 MB, master `994c5d9`);
  `forge/` is now a **submodule pinned at `2cd497c`** — the commit every
  verified number in `docs/` was measured against. CI does **not** fetch it
  (`actions/checkout` defaults to `submodules: false`, and no workflow overrides
  it), so the 1 GB costs CI nothing.

### Numbering collision, flagged

`docs/DECISIONS.md` has its own **O5** (how much card art to host) which is a
*different item* from this board's O5 (the MIT carve-out, now closed as D16).
The two documents number their open questions independently. Worth reconciling
before a third one appears.

## Previously verified (2026-09-16 — tracker, closing Waves 4 and 5)

Re-derived from artifacts, not from closing notes. **Both waves landed; all
eight lanes are on `main`; both worktrees are gone.** Gate: install 0, check 0,
**473 tests / 28 files** (was 242 / 15). CI and `Redeploy on hadoku_site` both
green on `fca12a9`. Production answers **401 to anonymous** on `/`, `/health`
and `/api/whoami` — the friend gate holds.

- **The hidden-information control bites, and I proved it rather than read it.**
  Injected a leak into `apps/server/src/room/emit.ts` — every recipient built
  from seat 0's view instead of their own — and `two sockets in one room > each
  receive ONLY their own seat's cards` failed by name, catching **45 cards** of
  another seat's pool arriving at the wrong socket. Restored: **16/16 pass**.
  `broadcastToRoom` is not reachable from that file.
- **The P4 clean-room firewall held.** `grep -rniE 'forge|replypool'` over
  `packages/room-ask/` returns **nothing**. Lane F's note: *"Written clean room
  from `docs/requests/P4_ASK_REGISTRY.md` and nothing else."*
- **The art swap requirement is asserted, not asserted-to.** Three tests in
  `games/magic/packages/carddata/src/art/index.test.ts`: repointing one card, rolling a card
  back from `cdn` to `scryfall`, and adding a row for an unlisted card — each
  checking every *other* id is byte-identical, with the compared count pinned so
  deleting a fixture cannot shrink the test to nothing.
- **The D13 gate's new arms are correct.** Mutation-tested all three: a
  same-origin `/cardtable/assets/leak.jpg` **fires**; a `cdn.hadoku.me` URL is
  **allowed**; the clean bundle ships **0** image files and **0** disallowed-host
  URLs.
- **D15 supersedes D13's image clause properly** — D13's text left intact as the
  record, the repeal dated and attributed, and the placeholder constraint
  written down as the load-bearing part.
- **The CDN upload has NOT run.** `art-manifest.json` holds **0 entries**, so
  every card still renders from Scryfall through the fallback. Lane B said so in
  bold rather than implying otherwise — *"It has not been run against the real
  CDN. There is no friend-tier credential on this host and none was invented."*
  That is the right call and it is the wave's one open item.

### Found — a settled decision was contradicted and not recorded

**`packages/room-ask` declares `"license": "MIT"`, and D2's "rules out" line
still reads: *"an MIT room layer living in this repo (see D11)"*.**

Lane F handled the code side carefully — SPDX header, its own `LICENSE`, and a
module comment calling itself *"the single carve-out in a repo that is otherwise
GPL-3.0-or-later"*, written clean-room so it is not a derivative of Forge. The
licences are also internally coherent: `room-ask` is MIT because D12 clean-roomed
P4 precisely so it *could* go upstream to watchparty's MIT packages, while
`room-store` is GPL-3.0-or-later because it is ours and merely consumes their
primitives.

What is missing is the record. `grep -c 'room-ask' docs/DECISIONS.md` returns
**0**. A decision log that says a thing is ruled out, beside a package that does
it, is how the question gets re-litigated in three months — and this repo has
already watched a rule flip back for exactly that reason. **Operator item O5.**

## Previously verified (2026-09-16 — tracker, closing Wave 5)

Nothing below is taken from a closing note. Each line names the command that
produced it, and every mutation test reports **reverted fails N / restored
passes N** or it does not appear.

**The wave landed and is running.**

- **Seven commits, one push.** `b2917ac..5cc9773`, 46 files, +9582/−34. One push
  and not four, because `redeploy.yml` sets `concurrency: redeploy-cardtable,
  cancel-in-progress: true` — lane-by-lane pushes would have been four deploy
  chains cancelling each other.
- **Gates on `main`, exit codes read directly:** `pnpm install --frozen-lockfile`
  **0** (what CI runs) · `pnpm run typecheck` **0** · `pnpm check` **0** →
  **28 files, 473 tests** · `pnpm -r build` **0** · `bash scripts/d13-gate.sh
  apps/ui/dist` **0** · `--self-test` **65 fixtures, 65 as expected** · CI green
  on `5cc9773`.
- **DEPLOY confirmed, not assumed.** Deployed tree HEAD `5cc9773` ==
  `origin/main`. `apps/server/dist/index.js` rebuilt **06:42:19Z** (push was
  06:42:01Z) and contains `draft:c2s` and `emitPerRecipient`. The serving
  process started 06:42:19Z, **after** the install. `restart_time` reads 0
  because the PM2 wrapper does delete+start, which resets that counter — the
  **uptime** is the evidence, not the counter.
- **Re-checked 11 h later:** the PID had changed (host-side restart, no new
  redeploy run), but the bundle mtime is unchanged and still carries the wave.
  Still landed.
- **Production, anonymous:** `/cardtable/`, `/cardtable/health`,
  `/cardtable/api/whoami` and
  `/cardtable/socket.io/?EIO=4&transport=polling` all → **HTTP 401**. A socket
  path is a path, and the edge treats it as one.
- **The deploy tree IS `/home/hadoku/repos/hadoku-cardtable`** — the repo's own
  main checkout, not a separate clone. That makes "never work in the main
  checkout" a **production** rule here, not hygiene. Worth knowing before the
  next wave scaffolds anything.

**Mutation tests, all four lanes, counts both ways.**

| Guard | Broken | Restored |
| --- | --- | --- |
| E — per-seat leak (`emit.ts`, leak the neighbour's pack into a new view field) | **1 failed / 15 passed**, by name: `expected [ '$.view.neighbourPack[0]', …(14) ] to deeply equal []` | byte-identical, **44 pass** |
| E — refresh guard (`draftRooms.ts`) | **3 failed / 41 passed**; socket-level one fails `expected null to be +0` — the seat really went null | byte-identical, **44 pass** |
| F — requirement 8 drop counter (`registry.ts:413`) | **7 failed / 16 passed** — A-3, A-4, A-11, A-12, A-16, A-17, A-20, i.e. every requirement-8 test | byte-identical, **23 pass** |
| G — §4.5 unknown `storeVersion` (`snapshot.ts:325`) | **2 failed / 67 passed** | byte-identical, **69 pass** |
| G — §4.1 save-before-load (`persistence.ts:340`) | **2 failed / 67 passed** | byte-identical, **69 pass** |
| H — duplicate-never-resyncs (`socket.ts:399`) | **2 failed / 26 passed** | byte-identical, **28 pass** |

**Three mutation attempts were INVALID and looked exactly like success.** Worth
recording as a method, because all three produced a red suite:

1. A `perl` substitution on G's §4.1 guard silently did not match the source
   line. Empty diff, 69 passing, exit 0 — indistinguishable from a decorative
   guard, in the *other* direction.
2. Three attempts at E's leak used `room.app.packs`, but `DraftApp` is
   `{ state: DraftState | null }`. The build callback threw, `emitPerRecipient`
   fail-closed, no envelope reached anyone, and every test **timed out**. Red
   suite, zero evidence.

The rule that falls out: **assert the mutation diff is non-empty before trusting
the run, and read HOW the test failed, not just that it did.** A timeout is not
an assertion.

**Claims the tracker re-ran independently, not the lanes' own tests.**

- **The wire schema** (before lane E was unblocked): a client message carrying
  `participantId` is rejected **and named by key**; an honest pick parses; a
  forged envelope cursor disagreeing with its payload is rejected; a Scryfall
  `image_uris` blob **inside** the embedded view is rejected at
  `$.view.viewer.pack[0].image_uris`; all five engine `PickRejection` codes are
  carryable and exactly those five.
- **A precise limit on that control, found by probing it:**
  `safeParseServerMessage` **accepts** a card-shaped object in a *new* field, and
  accepts bare card names as strings. `semanticIssues` walks `viewer.pack` and
  `viewer.pool` and applies D13 **there**; it does not hunt card-shaped objects
  in arbitrary fields. The positional hidden-information control lives in the
  **tests** (`leakedCardPaths`) and in `apps/ui/src/draft/hiddenInfo.ts` — not in
  the shipped validator. That is defensible (the envelope's type design means a
  leak requires *adding a field*, which a reviewer sees) but it is not what
  "the parser rejects leaks" would imply, and the board should not imply it.
- **P6's headline, on the tracker's own driver** rather than lane G's fixtures:
  20 real picks, `flushAll`, then a fresh `FileRoomStore` over the same
  directory in a second `RoomPersistence` → same roomId · same seat · **pool
  identical card-for-card (20 cards)** · **epoch CHANGED** · next pick accepted
  and the pool grew by exactly 1 · no other seat's cards anywhere in the view
  (**20 ids checked**). The first run of that last check read `checked 0 ids`
  and *passed* — vacuous, the same shape as the D13 test that kept passing
  because its fixtures had no ids. It only became real once the restore
  actually restored.
- **`tsc` genuinely cannot emit `apps/server` any more.** Rebuilt the old
  emit-to-`dist` tsconfig against the new sources: exit 2, **16×TS5097**; with
  tests excluded the errors move into `games/magic/packages/draft/src` itself
  (**13×TS5097**), because the workspace packages export TypeScript source whose
  imports carry `.ts`. Adding `allowImportingTsExtensions` then demands `noEmit`
  (TS5096). So `build` is now `tsc --noEmit && esbuild --bundle`. **The external
  contract is unchanged**: `main`, `start` and `dist/index.js` are byte-identical
  in intent, and the PM2 wrapper
  (`hadoku_site/services/pm2/cardtable-wrapper.mjs`) runs
  `node <repo>/apps/server/dist/index.js` — read directly, confirming the
  choice. Bundle externalises exactly `express`, `socket.io` and the two
  `@wolffm` packages; `zod` is inlined because pnpm's strict layout will not
  expose a transitive next to `dist/`.
- **`esbuild@0.28.2` clears the supply-chain gate** — published 2026-08-08, 38
  days old against `minimumReleaseAge: 10080` (7 days).
- **The pool resolves on the deploy host** — lane E listed this as
  unverifiable; the deployed process logs `draft socket ready — MTGO Vintage
  Cube 2025-12: 534 cards`. Production also shows **no** `EDGE_AUTH_SECRET
  unset` warning, so provenance verification is live there.

**Still NOT verified — these stay on the board.**

- **Two browsers drafting one pod** (§H.5 / §E.6). No lane claimed it; all of
  them said so. Needs two friend-authenticated browser contexts. Settle with:
  open `https://hadoku.me/cardtable/` in two contexts → Source → "Server" → same
  draft id → pick in one, assert the other's pack updates without a reload →
  refresh one mid-draft, assert it returns to the same seat with its pool intact.
- **P5's acceptance criterion** is a four-player *match* with a board and a
  hand. There is no match engine in this repo (O2 put the draft in-process), so
  every P5 clause is tested against a room with four seated participants and an
  opaque `TApp`. Not a gap in the lane; a gap in what exists to test against.
- **"No filesystem call during a full lifecycle"** is asserted as an empty temp
  directory, not by stubbing `node:fs`. Lane G's own test comment says so.
- **W4's art gate proved nothing on this artifact.** `d13-gate.sh` says so
  itself: arms 2–4 examined **zero** references because the art manifest is
  empty until the upload CLI runs. Arms 1 and 5 ran; the 65-fixture `--self-test`
  is what shows the arms bite. **If the count stays 0 after an upload, the gate
  has stopped seeing the artifact** — the script says that too.

**Found, and now owed to someone.**

- **`markDirty` is a silent-loss edge.** A host that mutates `room.app` and
  forgets `persistence.markDirty(roomId)` flushes nothing and loses everything;
  `flushAll()` returns `[]` and nothing complains. The tracker hit it writing
  the restore test. It is the standard explicit-dirty contract and it is
  documented — and `apps/server` is not a consumer yet, so nothing depends on it
  today. It will the day P6 is wired in.
- **Two pieces of P5/P6 are built but not wired**, both correctly declined as
  out-of-lane rather than quietly skipped: cancelling pending asks on service
  `lost` (needs `@hadoku/room-ask`, lane F's package) and `collectGC` →
  `RoomPersistence.destroy`. Lane E deliberately runs **no GC at all** — rooms
  live for the process lifetime, a slow leak — because `collectGC` reaps on
  `clients.size === 0`, which for a 45-minute draft is every room the moment the
  last connection blips.
- **A false claim shipped in production and was corrected mid-wave.**
  `App.tsx`'s footer and `apps/ui/package.json`'s description both said this
  project "never loads, caches or proxies a card image" / "Never renders a card
  image", false since `aea07a6` shipped card art — `CardTile.tsx:105` renders
  `<img src={imageUrl}>`. Lane H fixed the footer and missed the manifest line
  it had rewritten in the same commit; the manager sent it back (`9a99fa3`). On
  the rebase the tracker resolved it a third time, because W4's **D15** landed
  underneath and made H's own correction wrong too — art comes from
  `cdn.hadoku.me`, not Scryfall. Repo-wide grep now finds no surviving copy.
- **Both waves bumped `@hadoku/ui` to 0.2.0 independently** and git auto-merged
  the collision silently. Resolved by taking main's and re-bumping to **0.3.0**,
  rather than letting one version number cover two waves' content.
- **This board contradicted itself.** The header said "Wave 2 LANDED" while a
  Wave 3 closing ledger sat 170 lines below it; a 39-line ledger block appeared
  **twice**, byte-identical; two different Wave 2 ledgers shared one heading;
  and the epoch (W4) row said "wave-3 lane A" in PR-3 while the same row in PR-2
  already said DONE. All corrected this pass. **Wave 4's closing notes were
  never recorded at all** and are not invented here.

## Verified this pass (2026-09-14 evening — tracker, closing Wave 3)

- **`ApiType` is 199 distinct, 7 unnamed — and my 200 was wrong.** Re-derived:
  `ApiType.java:137` is `//NoteCounters (CountersNoteEffect.class),`, commented
  out; my unanchored grep matched inside it. Anchored → **199**. The 7 unnamed,
  listed: `AnimateEffectBase`, `CountersNoteEffect`, `DamageBaseEffect`,
  `DetachedCardEffect`, `ManifestBaseEffect`, `PermanentEffect`,
  `TokenEffectBase`. And 202 − 3 `CharmEffect` duplicates = 199 on its own.
- **Lane C's docs document the trap rather than just the number.** `CLAUDE.md`
  now carries the derivation commands inline and names both of my grep failures
  — the `Mode.` off-by-one at `ProtocolMethod.java:136` and the unanchored
  `.class` at `ApiType.java:137`. `WASM_AND_PORTING.md:91` explicitly says the
  unanchored form "yields exactly the old pair — 200 distinct, six unnamed".
- **P2 is untested, not passed** — the manager is right. Lane B's lockfile delta
  is **6 lines and one workspace link** (`@hadoku/carddata: link:../carddata`);
  `grep -rn '@wolffm' pnpm-lock.yaml packages/*/package.json` returns **nothing**
  repo-wide. `gh secret list` still empty. CI green proves nothing about it: no
  cold runner has tried to resolve an `@wolffm/*` tarball yet. Lane A was that
  first dependency, and lane A did not run.
- **P1 still open, third wave.** `NODE_AUTH_TOKEN` unset; bare `npm view` → E401.
- **Lane D delivered.** `origin/cardtable-w2-requests` at `ccfeab46`, upstream
  set, **0 behind** their `main`, 5 files, commit *"re-read P3-P6 against
  0.38.110, and answer the seat question"*. Committed is now pushed.
- **W3 is genuinely moving, and shaped to our asks.** Their worktree
  `.claude/worktrees/rooms-resv` on `rooms/seat-reservations` is **0 commits
  ahead of main with 7 dirty files** — in progress, uncommitted, so nothing is
  verifiable as shipped. Read-only, their `seats.ts` already carries
  `SeatReservation`, an opt-in **`reservationTtlMs`** (our ask: configurable,
  not a constant), the note that a reservation *"survives the case nothing else
  can"* when a server restarts (our restart argument), that it is **data** so it
  persists with the table (P6), and that it **blocks other humans, not bots** so
  `padWithBots` fills the held seat — which is the botted-and-reclaimable
  behaviour our ask #2 wanted. **Do not record any of this as shipped.**
- **W5 may be moving too** — a new untracked `apps/server/test/emit-payload-types.test-d.ts`
  sits beside a modified `emit.ts` in that same worktree. A *type* test is what
  fixing the `unknown | typeof SKIP` collapse would need.
- **Gate on `main`:** install **0**, check **0**, **187 passed / 11 files**, up
  from Wave 2's 138 / 9.

## Verified in the previous pass (2026-09-14 morning — tracker, closing Wave 2)

Re-derived rather than read. **Every one of the manager's five corrections to
the board is right, including the two I initially failed to reproduce.**

- **Four lane commits are ancestors of `origin/main`** (`df716ef` D, `169cb9c`
  E, `ae5a076` A, `1a7a2f4` C; lane E is three commits, not one). Worktree
  removed, tree clean, `pnpm install --frozen-lockfile` **0**, `pnpm check` **0**.
- **`forge/` pristine** — HEAD still `2cd497c`, **0** dirty lines, after a wave
  that built `forge-gui-desktop`.
- **`Booster: 15 Any` is 91.** My 92 was an addition error over my own
  `uniq -c` buckets, which trailing whitespace had split three ways.
- **The corpus is 49,345 / 388, and my 47,315 / 375 was wrong twice over.**
  Reproduced the whole chain: `^[0-9]+\s+` silently drops **1,958** card lines
  that carry no leading count, across exactly three cubes — `Old School 93-94
  Magic Full Set 878 Card Cube` (878, the entire cube), and both Grixis cubes
  (540 each). 47,315 + 1,958 + 72 bare names = **49,345**. Set codes by field
  `[1]` = **388**; by last field = **720**, which is the wrong answer the
  manager reports getting first, reproduced exactly.
- **`ProtocolMethod` is 60.** 61 lines mention `Mode.SERVER`/`Mode.CLIENT`, but
  line **136** is inside a method body (`if (mode == Mode.SERVER && ...)`), not
  a constant. So **45 SERVER / 15 CLIENT**. `CLAUDE.md`'s "62-method enum" is
  wrong and is still uncorrected.
- **`ApiType` is 206 / 202 / 200 — all three confirmed.** I first read 204 and
  doubted the 206: it is **204 `*Effect.java` plus `AnimateEffectBase.java` and
  `TokenEffectBase.java`**, i.e. 206 `.java` files in `effects/`. 202 constants,
  200 distinct, `CharmEffect.class` named **4×**, and **every** class ApiType
  names has a file on disk.
  > **SUPERSEDED 2026-09-14 by Wave 3 lane C — the tracker was wrong here.**
  > The distinct count is **199**, not 200, and **7** files are unnamed, not 6.
  > `ApiType.java:137` is `//NoteCounters (CountersNoteEffect.class),` — a
  > **commented-out** constant, and the tracker's unanchored
  > `grep -oE '[A-Za-z0-9_]+\.class'` matched inside the comment. Anchoring on
  > the line start gives 199. **The old pair was self-refuting on its face:**
  > 202 constants with `CharmEffect` named 4× removes 3 duplicates, so
  > 202 − 3 = **199**, never 200 — and the tracker asserted both facts in the
  > same sentence. Same failure class as the `^[0-9]+\s+` regex that dropped
  > 1,958 card lines: a pattern that silently matched the wrong thing.
- **`rankings` is a directory**, beside `rankings_cubecobra.txt`.
- **Mutation-tested the hidden-info control myself, with counts.** Injected one
  card-shaped object at `seats[0].lastPick` in `spectator-pack2-pick5.json`:
  **4 failed / 134 passed, exit 1**, the failure naming the exact path
  `$.seats[0].lastPick`. Restored: **138 passed, exit 0**, tree clean. The
  control is positional, not nominal — it walks the whole payload — and it bites.
- **W1 and W2 are genuinely shipped at `0.38.110`**, read from the published
  tarballs, not their source: `emit.d.ts:63 emitPerRecipient`, `:71 emitToRole`,
  `:43 SKIP`; `rooms-protocol/dist/resync.d.ts` exporting `SeqCursor`,
  `classifySeq`, `missedCount`, `needsResync`, `resolveIdentityReassert`.
- **W3 is real and still open.** `rooms-server@0.38.110` `state.d.ts:11` is
  `socketId: string`. Singular, as lane E found.
- **Lane B genuinely did not run.** `games/magic/packages/draft` does not exist;
  `packages/shared/src` holds only `.gitkeep`. The manager obeyed the wave
  plan's own "do not dispatch B on E401" instruction rather than routing around
  a credential — the right call.
- **P1, P2, P3 all still open**, each re-checked: `NODE_AUTH_TOKEN` unset and
  bare `npm view` → **E401**; `gh secret list` **empty**;
  `cardtable-w2-requests` at `fd584664` with `upstream=[]` and **2 behind**
  their `main`.

## Watches the tracker holds

- ~~**Watchparty P0→P2.**~~ **Closed 2026-09-14.** `@wolffm/rooms-protocol`,
  `@wolffm/rooms-server` and `@wolffm/watchparty-ui` all resolve at
  **`0.38.109`**. Note the watch was checking the **wrong name** — `@wolffm/rooms`
  is still E404 and always will be; it shipped as `rooms-protocol`. Had the token
  in `~/.npmrc` been live, the E401 would have said "exists" three days sooner.
- **Watchparty P2-full.** They shipped P0–P2-**core**, now at **`0.38.115`**.
  Closes when the rest of P2 lands or they confirm P2 complete.
- **`KEY_SERVICE_CARDTABLE` (new).** **Settled 2026-09-16, and the answer is
  "unset".** `gh secret list` has no such secret, so `redeploy.yml`'s
  `report-job` step receives an empty `service-key`. It does **not** fail the
  job: `report-job@v1` guards it and emits `##[warning]service key unset —
  cardtable:redeploy outcome not reported`, observed verbatim on this wave's own
  redeploy run for `5cc9773`. So every cardtable redeploy goes green while
  monitoring-api never hears about it — the exact "a red run is seen by nobody"
  failure the workflow's own header was written about, half-open. Closes when
  the operator seeds it from hadoku_site (`administration.py github-secrets
  child-repos`) or decides cardtable does not report.
- **Our `ParticipantId` bytes vs. watchparty's (new).** `deriveParticipantId`
  is **not published** — `rooms-protocol` ships only the format half — and the
  digest input is undocumented (`P5_SERVICE_PARTICIPANT.md` §7.2's open ask).
  Lane E minted its own: `sha256("hadoku.cardtable.participant.v1" ␟ tier ␟
  material)` truncated to 16 hex, pinned by a test. Ids minted here agree with
  ids minted here, and this process is the only minter for our rooms, so it is
  not a live bug. It becomes one the day anything else mints an id for a
  cardtable room. Closes when they publish the derivation or we agree one.
- ~~**`emitPerRecipient` (W1).**~~ **Closed 2026-09-14** — they exported it
  (`emit.ts:121`) in `e58e3005`. See the PR-3 row.
- ~~**`@wolffm/rooms-client` (W2).**~~ **Closed 2026-09-14** — they shipped the
  resync/identity contract into `rooms-protocol` (`resync.ts`), which is what we
  asked for instead of the client. See the PR-3 row.
- **`ClientMeta.socketId` (W3).** **Still open upstream; we now route around
  it.** Re-reproduced 2026-09-16 against the shipped `0.38.111`, replaying
  `state.js`'s own call order: after a refresh the drafter is `roleOf ==
  'spectator'` with their seat empty, a live reservation held for them, and
  `remembered` intact. `leaveRoom` still calls `unseatParticipant`
  unconditionally. Wave 5 lane E took **option (c)** — the hosting app guards
  the call: after `leaveRoom`, if `clientByParticipant` still finds a live
  client for that id, `seatParticipant` puts them back in the remembered seat.
  Mutation-tested: delete the guard → 3 tests fail, the socket-level one as
  `expected null to be +0`. **Closes when they fix it upstream**; until then
  every consumer of `rooms-server` has this bug unless it writes the same guard.
- ~~**`0.38.110` publication.**~~ **Closed 2026-09-16.** `npm view
  @wolffm/rooms-protocol version` → **`0.38.115`**, exit 0. They are five
  releases past the version this watch was opened on. `rooms-server` lists
  `0.38.108`…`0.38.115`. We pin **`0.38.111`** everywhere, deliberately and
  consistently — that is the version every Wave 5 claim was verified against.
- **`HADOKU_NPM_READ_TOKEN` (P2).** **Half closed 2026-09-16.** `gh secret
  list` is non-empty and the repo now really depends on two `@wolffm/*`
  packages, so the first half is met and the path is no longer structurally
  dead. The second half is **not** proven: the self-hosted runner is warm
  (`reused 299` of 307), so the install can be served from a cached store
  without authenticating. Closes on a cold runner, or `pnpm store prune`
  before `pnpm install --frozen-lockfile`.
- **`CLAUDE.md` — two of three fixed, one still wrong.** Re-verified against
  the tree 2026-09-16, after Wave 4 lane D rewrote the file: **(2) FIXED** —
  line 57 now reads "60-method enum: 45 server→client, 15 client→server", with
  the derivation and the `Mode.SERVER`-in-a-method-body off-by-one spelled out;
  **(3) FIXED** — line 67 now reads "202 constants naming 199 effect classes".
  **(1) STILL WRONG** — `CLAUDE.md:101` still says *"**Maven ✗** — hokon has no
  `mvn`"*, but `command -v mvn` → `/home/hadoku/.local/bin/mvn`, **Apache Maven
  3.9.16**. W4 rewrote the licensing half of the file and did not touch the
  build-prerequisites half. Closes when a wave owns `CLAUDE.md` and fixes line
  101.
- ~~**`docs/LICENSING.md` §3.**~~ **Closed 2026-09-14 by Wave 2 lane E**
  (`62b1e64`). §3 is rewritten from a live `200` fetch, not a relayed claim, and
  carries both required halves — verified in the committed file: the no-images
  rule is *"stricter than Scryfall [requires] … driven by **WotC's IP**"*
  (lines 185-187), and §3.2 *"The anti-paywall clause, and the tension we are
  not resolving"* quotes the clause verbatim and records that we offer
  **neither** anonymous access **nor** free accounts, unresolved, ending "do not
  fix this by opening a public tier". E also caught that their list gates on
  *"join chat servers, or follow channels"* — social gates, not only payment.
  The original ask, kept for the record:
  **(1)** Scryfall's image rules govern *presentation*, not redistribution —
  they publish no blanket no-caching prohibition, so our no-images rule is
  **stricter than they require and stays**, because it is driven by WotC's IP.
  Say so, or someone will later relax D13 on the grounds Scryfall didn't forbid
  it. **(2)** Their anti-paywall clause says end-users "should be able to access
  card data anonymously or with free accounts"; we take no money so the paywall
  proper isn't engaged, but we offer neither. Write the tension down.
- ~~**D7 / the spike.**~~ **Closed 2026-09-12: NO-GO.**

## Verified in the previous pass (2026-09-14 morning — tracker, closing Wave 2, second ledger)

Every line was re-run by the tracker against live state, not taken from the
manager's note. **Five of them correct the board's own prior numbers.**

- **All four landed lanes are green on `main`.** `gh run list --branch main`:
  `df716ef` · `169cb9c` · `ae5a076` · `1a7a2f4`, each **completed success**.
  Worktree `w2-manager` and branch `w2` are gone; `git worktree list` shows only
  the main checkout.
- **`forge/` is byte-for-byte pristine**, checked again at closing: `git -C
  forge status --porcelain` **0 lines**, HEAD still `2cd497c`, **0** `target/`
  dirs. Two lanes built and ran Forge; both did it in a `cp -a` copy the manager
  made under `~/.cache` and never told them the real path.
- **`ProtocolMethod` is 60, not 62.** Re-derived independently of lane D's tool:
  `grep -cE '^\s+\w+\s*\(Mode\.(SERVER|CLIENT)'` → **60** (45 SERVER, 15
  CLIENT). `CLAUDE.md` and the Wave 2 plan both said 62. The 2 "dead" constants
  really are absent from `IGuiGame.java` (grep exit 1).
- **`15 Any` is 91 recipes, not 92.** `grep -h '^Booster:' | sed 's/ *$//' |
  sort | uniq -c` → 91 `15 Any`, 1 `16 Any`, 1 `9 Any`, 1 rarity. **The board's
  92 came from not trimming trailing whitespace** — one recipe writes `15 Any  `
  and splits off as its own bucket. The O2 argument is unaffected.
- **The corpus is 49,345 lines over 388 set codes — and the board's 47,315/375
  were wrong for a findable reason.** The tracker first *reproduced* 47,315,
  then found why: three cubes (`MTGO Grixis Cube`, `MTGO Grixis Cube 2019-09`,
  `Old School 93-94 … 878 Card Cube`) write card lines **with no leading
  count** — `Abbot of Keral Keep|ORI`, not `1 Abbot …`. Any regex requiring
  `^\d+\s+` silently drops all three, i.e. **1,958 lines and an entire 878-card
  cube**. 47,387 − 72 bare = 47,315 exactly. Lane A's parser handles the
  countless form, which is why its number is the right one. Likewise **388**
  set codes, not 375, and not 720: **3,991 lines carry a third
  collector-number field**, so splitting on the *last* `|` counts collector
  numbers as sets. Take field `[1]`.
- **`res/draft/`'s extra entries are a `rankings/` DIRECTORY plus
  `rankings_cubecobra.txt`**, not "1 `.rankings` + 1 `.txt`" as the board said.
  `ls -F` shows the trailing slash.
- **`ApiType` is three counts, not two** (lane E's refinement, re-counted here):
  **206** `.java` files in `effects/`, **202** `ApiType` constants, **200**
  *distinct* classes. 202 > 200 because `CharmEffect.class` is named **4×**
  (lines 47, 216, 217, 218); 206 > 199 because **seven** files are never named
  — the seventh being `CountersNoteEffect`, whose constant is commented out at
  `ApiType.java:137`. *(Corrected 2026-09-14: this line said 200/six.)* The
  board previously said "202, not 206", which reads as a 202-of-206 subset and
  is not one.
- **W1 and W2 are both closed by watchparty's own `e58e3005`, landed mid-wave.**
  `emit.ts:121 export function emitPerRecipient` (plus `emitToRole:148`) and
  `rooms-protocol/src/resync.ts` exporting `classifySeq`/`needsResync`/
  `resolveIdentityReassert`, re-exported at `index.ts:15`. Their `main` moved
  `624091b8` → `98610f42` **while lane E was writing the delivery**, which is
  the same staleness lane E was correcting P3 for.
- **Lane E's delivery is committed but has never been sent.** `git
  for-each-ref` on `cardtable-w2-requests` shows **`upstream=[]`**; their `main`
  is untouched by us. Committed ≠ delivered.
- **P1 and P2 are both still open**, re-checked at closing: `NODE_AUTH_TOKEN`
  **unset**, bare `npm view @wolffm/rooms-protocol version` → **E401**, `gh
  secret list` → **empty**.
- **No TODO/FIXME/XXX in source** (`grep -rn` over `packages/ apps/ scripts/`,
  exit **1** read directly, not through `head`). **No open issues.** Tree clean.
- **Both safety controls bite** — the tracker re-ran the mutations, it did not
  take the counts on trust. D13 no-images: injecting `image_uris`/`.jpg` into
  `resolve.ts` flips the grep to exit 0 **and** fails the test; restored, grep 1
  / test 0. Spectator leak: injecting seat 3's 19-card pool into the spectator
  fixture fails the suite (exit 1); restored, exit 0. Lane D's
  `run.sh verify-pristine`: clean 0, dirtied **1**, restored 0.

## Verified in the previous pass (2026-09-14 — tracker, planning Wave 2)

Every line below was run by the tracker at planning time, not taken from a
report. Four of them contradict the board as it stood.

- **The remote exists and CI is green.** `WolffM/hadoku-cardtable`, **private**,
  created 07:26 on 2026-09-12; `origin/main == local main` (`df26cbd`);
  `gh run list` shows **4 runs, all success**. The board said "no remote" and
  "workflow has never run". O1's repo half is done.
- **…but `gh secret list` is EMPTY.** `HADOKU_NPM_READ_TOKEN` is not set. CI is
  green only because no `@wolffm/*` dependency exists. **The row was true and
  vacuous at the same time**, which is the exact failure class watchparty's own
  closing note warns about — a gate reporting success while doing nothing.
- **Watchparty published.** `rooms-protocol`, `rooms-server`, `watchparty-ui`
  all at **`0.38.109`**, read from the tarballs. **`@wolffm/rooms` was renamed
  `@wolffm/rooms-protocol`** — the old name is still E404, which is why the
  watch read as blocked.
- **The E401 is an unsubstituted env var, not a dead token.** `~/.npmrc` line 1
  is `//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}` and the variable is
  **unset**, so npm sends the placeholder string as the credential. pnpm warns
  `Failed to replace env in config: ${NODE_AUTH_TOKEN}` on every install.
  `NODE_AUTH_TOKEN=$(gh auth token) npm view @wolffm/rooms-protocol version`
  → **`0.38.109`**. Also worth keeping: **E401 ≠ E404** — a 401 means the
  package exists, which is what disproved the "still blocked" reading.
- **`SKIP` is exported without `emitPerRecipient`.** `rooms-server@0.38.109`
  `emit.d.ts:34` declares the sentinel and points at a function that is in
  neither `emit.d.ts` nor `index.d.ts`. → W1.
- **They shipped our P3 correction.** `EmitPolicy`'s own doc comment says the
  hardcoded list *"would have silently dropped a card game's state deltas as
  'low priority'"*, and `lowPriorityOrder` is documented *"An event in neither
  list is never dropped"* — the D11 correction, now in their code. `thresholdBytes`
  **is** the queue bound our corrected P3 §2.2 asked for. **So P3 must be trimmed
  before delivery**, or we ask them for what they already shipped.
- **O2, settled on evidence.** `BoosterDraft.java` = 925 lines in **`forge-gui`**,
  17 `SGuiChoose`/`SOptionPane` call sites, `FModel` singleton. Reusable core is
  5 methods. Cube pack recipes across all 94 files: ~~92~~ **91
  `Booster: 15 Any`** (corrected above — trailing whitespace on one recipe),
  93/94 singleton, 93/94 3×8, **1** with rarity slots, 7 keys total — and an
  8th, `CustomRankings`, which lane A found in `CustomLimited.java:123`. The O2
  conclusion is unchanged.
- ~~**Card resolution is the real lane-A risk:** **47,315** set-qualified card
  lines vs **72** bare names, over **375 distinct set codes**.~~ **The risk call
  was right; two of the three numbers were wrong.** Corrected in the Wave 2
  ledger above to **49,345** lines / **49,273** set-qualified / **388** set
  codes. Only the **72** bare names survived re-counting.
- **`SimulateMatch.java` is the headless precedent** — 404 lines, `case "sim":`
  implemented right beside the unimplemented `case "server":` at `Main.java:111`.
- **`GameModule.tsx` is 1,341 lines, not 1,344**, and lines 129-133 state the
  iframe *"can't touch this app's Socket.io connection"*. That is what settles W2.
- **No TODO/FIXME in source, no open issues, no stale worktrees, tree clean.**

## Verified in the previous pass (2026-09-12 — Wave 1 manager, re-run from artifacts)

Every one of these was re-run by the manager, not taken from a lane's report.

- **`pnpm check` bites.** Not vacuous: typecheck→exit 2, lint→exit 1, test→exit 1
  under injected faults, all restored to 0.
- **The D13 no-images control is real, both halves.** Sneaking `'image_uris'`
  onto the allowlist fails 1/7; making `projectCard` a `{...raw}` pass-through
  *also* fails 1/7. The second is the one that matters — a static allowlist
  assertion alone would pass while the projection leaked everything.
- **TeaVM NO-GO reproduces.** `run.sh wasm` exit 1, exactly 30 distinct missing
  APIs, 0 tinylog-attributable, 11 in `java.util.concurrent`, 7 Guava.
- **`teavm-classlib-0.15.0.jar` has 0 entries under `java/util/concurrent/locks/`**
  and 14 types in `java.util.concurrent` — read out of the jar.
- **`ApiType` is 202 constants**, not 206. `docs/WASM_AND_PORTING.md` still says
  206 and was owned by nobody this wave — ~~**stale, needs fixing.**~~ **Fixed
  2026-09-14 by Wave 2 lane E (`e5102de`)**, and refined: it is **three** counts
  (206 files / 202 constants / **199** distinct), not two. `CLAUDE.md` still carries
  the old 206 — see the watch.
- **`res/cube/` = 95 `.dck`**, not 96; `res/draft/` = 96 entries (94 `.draft`).
- **Scryfall:** no UA/Accept → 400 with Scryfall's own error text; honest UA +
  Accept → 200; `server: cloudflare`.
- **watchparty `safeEmit.ts:32-48`:** unlisted events take `idx === -1` and reach
  `socket.emit` at line 48. **Never shed.** Their §4 and our D11 were wrong.
- **`forge/` is byte-for-byte pristine** after the whole spike — 0 dirty lines,
  HEAD still `2cd497c`. Every build ran against a `cp -a` copy in `~/.cache`.
- **No AI attribution** in any of the six commits; all authored `WolffM`.

## Verified in the previous pass (2026-09-11)

- `@wolffm/rooms` and `@wolffm/rooms-server` → **E404**. Pre-package confirmed.
- Watchparty `rooms/p0-participant-identity` worktree is at `39e47007`, same as
  main — their "P0 is underway" means scaffolded, **not** started.
- `mvn` absent; Maven installable user-local without sudo (D14).
- `forge/` is stock upstream, untracked, unmodified — nothing to fork from yet.
- Forge module LOC re-measured correctly after a bad `xargs`/`tail` count:
  `forge-game` 127,083 · `forge-gui-mobile` 103,038 · all-but-mobile-platforms
  516,450.

## Wave 92 (platform phase 2, UI track) — scaffolded 2026-11-07, concurrent with w91

`docs/planning/wave92-2026-11-07.md`, branch `w92`, worktree `.claude/worktrees/w92-manager`. A new MIT
`packages/ui-shell` (subpath exports, `configureShell({ appId })`) takes the game-neutral UI. Four lanes plus a
sweep; no player-visible change:
- **A** — chrome, trim, RoomShell, the embed mount.
- **B** — theme seed, stylesheet, the settings frame, UI scale, usage.
- **C** — the sound mixer, with its role list injected (Magic's matrix stays).
- **D** — Modal, Reveal and reduced motion from the fleet or the shell; avatars from the server's roster, deleting
  the read of watchparty's prefs cache row and the constants quoted from its minified bundle.
- **Z** — after A–D: rewrite importers, delete the re-export stubs.

Files are disjoint from w91's (server, room-store, `scripts/layers`, licence docs). No w92 lane lands before D26 is on
main. Queued behind them: **w93**, phase 2's server half (`packages/service-kernel`), cut once w91-C's gate is on
main; and a single watchparty session for room steps 1–2 (the character pool into rooms-protocol, presence into
rooms-server).

## Platform waves 91–92, verified by the tracker 2026-11-07

**w91 (phase 1): CLOSED, all three lanes on PPE.** It took 1 h 16 min with 3 Sonnet lanes in parallel. Its notes are in
`wave91-2026-11-06.md` (56235449).
- **A** — the layer fence (`464ada37d`) and D26 (`0c0163a8e`). The tracker re-ran the ratchet on main: 7/7. A planted
  `@hadoku/deck` import in `stream/alloc.ts` fails it, naming only that edge; reverted, it passes 7/7.
- **B** — `play/browser/` deleted and room-store trimmed (`478b9216e`), then room-store relicensed MIT (`b4f826d9b`,
  after D26). B reddened main's CI install for ~25 min (lockfile); the fix was `da4466017`, and land.sh now refuses a
  stale lockfile (`b8ebdc366`).
- **C** — one handshake gate (`521ea50aa`). `gate.test.ts` passes on main; removing any surface's gate call fails it
  3/16.

**w92 (phase 2, UI track): PARTIAL.** Step 0, B, A and C are landed and on PPE: `845caf8c5`, `1ffceafc1`, `9aed15158`
(CI 42423486861 green). Its notes are in `wave92-2026-11-07.md` (32f2b8284).
- The tracker checked on main: `packages/ui-shell` is MIT, 39 files, imports nothing from `@hadoku/*`, and its tests
  pass (106/106 with the fence). No w92 commit changes a `data-testid` or class outside unit-test fixtures.
- **D and Z carried over** to a single session (brief: `~/.cache/cardtable-manager/w92-carry-D-Z.md`; branches
  `origin/carry/w92-D` and `origin/carry/w92-Z`). It lost about 2 h to a claw outage: jdk21 workload proofs lapsed on
  2026-11-07. Fixed in fleet-manager 6d43f90…211eb9b and cardtable `dd2da62b3`.
- **D's known behaviour change:** a pick made in another hadoku.me tab redraws only after a reload. Its gap, now in
  the carry brief, is a spec that presses the real AvatarPicker.

**Watchparty room steps 1–2: DONE** (single session).
- `@hadoku/rooms-protocol` 0.45.55 has the pool and `pickAvatar` (4030a40d).
- `@hadoku/rooms-server` 0.45.56 has `PresenceTracker` (69d5ce6b), which watchparty's app does not adopt yet.
- Mutation-tested: 27 pool tests, 19 presence tests.

**Open items from these waves** (no owner yet):
- Stale references to w91-B's deletions: `room/draftRooms.ts:454` and `room/lobby.ts:22` (`RoomPersistence`),
  `shared/src/match-wire.ts:31`, and `scripts/ci/jvm-seconds.json`'s `browser.jvm.test.ts`.
- `scripts/layers/*.ts` is never typechecked (like all of `scripts/`).
- eslint does not lint `packages/*/src/**/*.tsx`.
- Fleet asks:
  - a head-safe theme seed export from `@wolffm/themes`;
  - the sprite URL builder (`WATCHPARTY_AVATAR_ACCESSOR.md` §3);
  - a fleet Modal with our DOM contract, or claim `components/OverPage.tsx` and `dom.ts`.
- E2E gaps: usage counting, trim, `#/sounds/queue`, the settings sound testids.
- Watches:
  - the ratchet's first 48 h on main;
  - saved settings across B's and A's deploys (`scripts/telemetry/watch.ts`);
  - `cp-lethal-blow.spec:322`, red once in a cancelled hokon shard and unattributed.
- Tell watchparty that room-store is MIT (plan step 3: storage).
- **Next real wave: w93, the service kernel** (phase 2's server half). Its blocker, w91-C's gate, is on main.

## Wave 93 (platform phase 2, server track) — scaffolded 2026-11-07

`docs/planning/wave93-2026-11-07.md`, branch `w93`, worktree `.claude/worktrees/w93-manager`. A new MIT
`packages/service-kernel` takes the server parts any game keeps, as thin adapters at the old paths, so `index.ts` is
not restructured. Three lanes plus a sweep; nothing visible changes:
- **K1** — edge auth, the gate, the base path.
- **K2** — health, busy, boot clock, announce, shutdown flush, logger, state dir.
- **K3** — telemetry, capacity, request helpers with `perCallerLimit`, the relays, the erase registry. It cuts the
  `request.ts → lobby` edge.
- **Z** — repoint importers, and leave one binding file, `kernel.ts`.

It runs beside the single session w92-D-Z (`apps/ui/**`, `e2e/**`). Next after it is **w94**: `createGameServer`, with
boot phases and an event bus.

## Platform phases 2–3 and the 2026-11-08 deploy stall, verified by the tracker

All of the following are on PPE, verified from artifacts. Prod moves on the next `/cutrelease`.
- **w93 (phase 2, server): DONE.** `packages/service-kernel` (MIT): K1 `0d01c363e`, K2 `9348a21b4`, K3 `17bc74019`,
  sweep Z `431fa9c7d`. PPE `/health` keys are identical to the baseline; `scripts/telemetry/watch.ts` exits 0 with every
  section. K3's `perCallerLimit` mutation fails 5 tests and passes 131 restored.
- **w92 carry (D, Z): DONE.** D `7cebb3f74` (avatars from the account and the fleet's event) with the spec that presses the
  real AvatarPicker mid-match (`a0440aaed`), Z `02c0ddf5d`. **w92 closes at +40 non-test lines**, every line
  a named injection seam. It is recorded as an exception to the net-negative rule, not a pass.
- **w94 (phase 2, last step): DONE.** `createGameServer`, fixed boot phases and an event bus (`011c66c17`); cardtable
  boots through it (`3a2df3e61`; `index.ts` 1,213 → 106 lines, 14 plugins), with a route-table fixture (`2abb49bf7`).
  On PPE: `/health` keys identical, the same 13 boot phases in order, and the shutdown events unchanged. **Process
  miss:** step 2 landed before its full Forge run. That run's one red was attributed elsewhere (below).
- **w95a (phase 3, wire): DONE.** `packages/platform-wire` (MIT): `d76ac4546`, `4ca3dcf50`, `060379e9a`. `@hadoku/shared`
  re-exports everything, so no importer changed.
- **w95b (phase 3, room game blob and codec v2): DONE.** It landed by the tracker as `5fb0799a2` after a green full Forge
  run (42450654886). room-store is retired to `@wolffm/rooms-server/store` (watchparty 0.45.58). PPE restart:
  `lobby-open rooms:17` (baseline 17) and zero quarantine lines; 6 rooms already rewritten at appVersion 2, and 11 v1
  rooms read through the v1 decoder.
- **Watchparty room steps 1–3: DONE.** rooms-protocol 0.45.55 (the pool), rooms-server 0.45.56 (`PresenceTracker`) and
  0.45.58 (the store at `./store`, byte-compatible with files cardtable wrote).

**Two regressions reverted by the tracker, each proven failing with the commit and passing without it:**
- art-unify `c000e7371`: deck tiles painted before their art (w88f). Reverted `6bd29776c`; re-land is #45.
- `fe9beb23b`: the next cast's press died after a reveal shown at once (two-arrows). Reverted `86762c584`; re-land is #47.

**The deploy stall, about 2026-11-08 02:56–05:24Z** (no green main CI, so PPE stuck at `24132c69`):
- the art red above;
- main CI starved of runners: GitHub hands a runner minted for main's CI to any queued cardtable job, which was
  usually a `verify/*` proof. The fix is fleet-manager's CI/Forge lane labels, awaiting the operator; cardtable's
  half follows;
- CI shards on a loaded hokon passed their 15-minute timeout.

Mitigated by pausing new proof dispatches and cancelling push-triggered Forge runs on main (which gate nothing).

**Also from the night:** the jdk21 workload proofs lapsed and were re-proven (fleet-manager fixed the scheduled
re-prove); `forge.yml` keys an aimed proof by its node (`dd2da62b3`); a `--dry-run` flag dropped by
`land-worktree.sh` pushed a draft `land.sh` (reverted `0cd200769`; #46); load-sensitive unit tests are #44.

**Next:**
- phase 3's remainder: publish the kernel; bomberman and `templates/game` swap their edge-auth copies;
- the reader sweep from the top-level room fields to `game.*`;
- the Forge upstream sync, before phase 5 (the operator's call);
- cardtable's lane labels, after fleet-manager's;
- re-lands #45 and #47.


## Wave 99 (platform fence cleanup) — scaffolded 2026-11-10

Worktree `.claude/worktrees/w99-manager`, branch `w99` off origin/main c1f8ee5d3 (CI green). Wave file `docs/planning/wave99-2026-11-10.md`; handoff `docs/handoff/w99.md` (gitignored). Base gate log `~/.cache/cardtable-manager/w99-base-check.log`. Lanes:
- **W**, the wire: 16 edges, rebinding to `@hadoku/platform-wire` and making `room-view.ts` generic;
- **U**, the UI: 26 edges; rally, Banner and sound/queue move to magic, plus seams for Settings, sound, Avatar, ConnectionBanner and route;
- **R**, server play: 20 edges; recording moves to magic, plus seams for placement, host, trim and agent;
- **L**, the lobby: 8 importer edges, and `lobby.ts` split to ≤ 3,400 lines (the long pole);
- **step 0** (manager): `ratchet.test.ts` fails on any new edge key regardless of count, and the baseline is lowered to the live 59/11.

**Found while scaffolding:** `baseline.json` still read 69/12 from w91 (2026-11-07); nobody had lowered it. The slack let in `sound/index.ts→registry.ts` (02c0ddf5d), `room-view.ts→magic-room.ts` (ab83586e4) and `watching.ts→lobby.js` (d1a512e46) with the ratchet green. `baseline.ts` refused to regenerate ("2 pair(s) rose").
**Base gate:** 13596 passed, 1 failed (`library.test.ts:668`, a 5 s timeout at load ~38; it passes alone in 1.3 s; CI on c1f8ee5d3 is green; added to #44).


## Wave 99, verified by the tracker 2026-11-11

All five closing notes (`~/.cache/cardtable-manager/w99-{0,W,U,R,L}-closing.md`) were checked against artifacts at origin/main 11fb96678:
- **The live scan** (`collectEdges` + `isViolation`): **2 platform→magic, 0 platform→tangled**, exactly the two survivors R named (`play/host.ts:125 → @hadoku/forge-wire`, `play/placement/coordinator.ts:72 → ./draftbot.js`). `baseline.json` reads `{platform→magic: 2}`.
- **The ratchet:** 8/8, including `no violating edge is new, whatever the count` (`ratchet.test.ts:101`). Step 0's baseline read 60/11, not 59/11, because a fourth leaked edge (`room/seatsOpen.tsx`, 3c0ed3370) landed after the scaffold.
- **`lobby.ts`:** 3,386 lines (≤ 3,400). `lobby.test.ts`, `lobby-ledger.test.ts` and `codec.test.ts` are byte-identical to cbdf3afe8 (`git diff` is empty).
- **Deploy:** CI is green on 11fb96678. PPE `/health` is at 11fb96678, which contains every w99 land (the last was 8d0d6adfc). Prod is ce20cc51f (v0.66.0) and gets w99 at the next `/cutrelease`.
- **R's open item, the agent wiring without a full run, is settled:** the scheduled full Forge run on 11fb96678 at 2026-11-11 10:22Z was green.
- **A red investigated:** the 10:03Z scheduled run's one red was `multi-match.jvm.test.ts:200`, where the thread dump saw one `Game-N` thread, not two (claw-10, run 43000394258). It went green on the same sha at 10:22Z. No w99 commit touched the bridge or that test. Recorded on #51.
- **Base-gate flake:** `library.test.ts:668` timed out under load ~38 (on #44).

**Left over:**
- the 2 survivors (w100 item 3);
- `lobby.ts` stays `tangled`: its room CRUD (`:628-1063`) and FileLobby's core (`:1345-3386`) need a generic room store with Magic injected, which is phase 5 or 6;
- no rally-embed e2e spec exists (U);
- the watchparty request for room provisioning was not filed (w100 item 4);
- `templates/game` pins `@wolffm/service-kernel` 0.1.0 while bomberman is at 0.1.14 (hadoku_site's to bump).

**Size check:** 4 lanes ran in parallel for about 2 h, and U escalated to Opus mid-wave. Wall-clock was 20:43Z → 23:56Z, 3 h 13 m. knip and jscpd stayed flat across the wave.

## Wave 100 (platform phase 3, the `game.*` reader sweep) — scaffolded 2026-11-11, a single session

A single session, not a wave: one wire contract, so there is no third independent lane. Worktree `.claude/worktrees/w100-game-sweep`, branch `w100` off 11fb96678. Brief `docs/planning/wave100-2026-11-11.md`. Base gate log `~/.cache/cardtable-manager/w100-base-check.log`.
Items:
1. readers to `game.*` (measured: UI 47 source reads in 8 files, server about 27 in about 11, about 660 test reads, 13 e2e JSON reads);
2. drop the top-level copies, **gated on prod carrying item 1** (open tabs would otherwise read defaults); otherwise left on `carry/w100-drop-copies` for the tracker;
3. the two w99 survivors;
4. `docs/requests/WATCHPARTY_ROOM_PROVISIONING.md`.

## Wave 101 (platform phase 5, part 1: the match host seams) — scaffolded 2026-11-11

Worktree `.claude/worktrees/w101-manager`, branch `w101` off 170e6826c. Lane S's worktree is `~/repos/hadoku-watchparty/.claude/worktrees/w101-S`, with a link-farm node_modules so workspace packages resolve to the worktree. Wave file `docs/planning/wave101-2026-11-11.md`; handoff `docs/handoff/w101.md`. Base gate logs `~/.cache/cardtable-manager/w101-base-check.log` and `w101-S-base-test.log`. Lanes:
- **R:** EngineRuntime split out of local-jvm; a runtime-typed, additive LaunchSpec; `remote/wire.ts` moves to a package, and deploy.sh follows it; L2 `Durable`. Dispatch is gated on w100 releasing `play/` and `plugins`.
- **M:** `match.ts` pure moves, `game-adapter.ts`, and the member map that is w102's brief.
- **S** (watchparty): `GameBundleContext.match`/`channel`, `MatchChannel` and a reference channel.
- **F:** one full Forge run.

**Measured at scaffold:**
- the Forge upstream sync precondition is met (c7f569e9e, 2026-11-09);
- `class Match` is `match.ts:1269-4961`;
- the server never checks the agent's version, so an additive launch spec needs no coordinated claw deploy;
- `deploy.sh build` imports `remote/wire.ts` by path, so R owns it.
## Wave 100, verified by the tracker 2026-11-11

Every commit named in `~/.cache/cardtable-manager/w100-closing.md` is on origin/main.
- **Item 1:** 446e96fdf, fb3c30deb, c8795b60f, and the follow-up 7922ceada. CI 43065339110 green; PPE carried c8795b60f; prod v0.66.1 (03bef3035) carries 7922ceada.
- **Item 3.1:** 53c58f37b. Fence platform→magic 2 → 1. Item 3.2 (host.ts generic) is deferred to w103.
- **Item 4:** 10ee38dc4.

**Item 2** (drop the top-level copies) sits on `carry/w100-drop-copies`. The tracker is landing it now that prod carries item 1: worktree `w100-carry`, rebased to bd648d786, with proof shards 1, 3, 4 and 5 on `verify/w100-carry`.

**Open red, no cause named yet:** `play.spec.ts:941` failed twice on w100's pre-rebase sha, then passed twice. Main passed it twice too.

## Wave 101, closing (manager wrapping up, 2026-11-11)

- **Landed:** M (c31162d59, e0e321410; `match.ts` 5,245 → 4,797, member map), S (watchparty c784ffa5, rooms-protocol 0.45.76) and R re-cut (d2d68f95a: `EngineRuntime`, additive `LaunchSpec.runtime`, decode-old tests). F's full run 43054537675 was green except one shard cut off by its time cap.
- **CI red on d2d68f95a,** `w90e-editor-desktop.spec.ts:16`. The manager named the cause from the artifact: a helper race at the pack handover. `openSoloDeckEditor` swallows a failed click (`e2e/w90e-editor.ts:33`) and then polls 20 s instead of re-clicking. Not R. **Open:** fix the helper to re-click on poll timeout.
- **Deferred:** §R.3 (wire package) → w102h; §R.4 (host.ts generic, `Durable`) → w103.

## Waves 102, 102h, 104 — scaffolded 2026-11-11, run side by side

The operator ruled 2026-11-11 that the tracker chains the platform waves through phase 6 without asking for confirmation. The operator reviews two things: live bomberman, and a final code analysis.
- **w102** (one session): `class Match` → `MatchShell` (platform) + `ForgeSession` (magic), from `docs/planning/w102-match-split-map.md`. Wave file `wave102-2026-11-11.md`.
- **w102h** (one session): `remote/wire.ts` → `packages/host-wire`, and deploy.sh follows it. Wave file `wave102h-2026-11-11.md`.
- **w104** (wave, lanes P/B/X): the platform room screen out of `ConstructedScreen.tsx`; watchparty's bundle host moves into `@wolffm/rooms-client` and cardtable gets a `BundleSlot`; bomberman as a cardtable room type. The Magic board through the slot moves to phase 6. Wave file `wave104-2026-11-11.md`.
- **Next:** w103 (runtimes, plus host.ts generic) after w102, then phase 6.

## Wave 100 item 2, wave 102h and wave 104, verified by the tracker 2026-11-11

- **w100 item 2 is landed: 3c75ea0d2.** Main's first CI on it was cancelled when the e2e job hit its 15-minute `timeout-minutes` on a loaded runner. No test had failed, so the tracker re-ran the failed jobs; the rerun was green and PPE took 3c75ea0d2.
  - PPE before and after for r-25bebe1203c9: exactly the six top-level Magic keys are gone (`clientMode`, `draftStartedAt`, `format`, `mode`, `modeOptions`, `pod`); the other 18 keys and `game.*` are identical (`~/.cache/cardtable-manager/w100-view-{before,after-ppe}.json`).
  - **Phase 3 is done in code.** Prod gets it at the next `/cutrelease`.
- **The streamed-live red was a harness bug, fixed in ecfbed621.** The spec's precondition saw `CARDTABLE_FORGE_RES`, but the harness's server didn't, so every provision was refused with "no Forge res". It reproduced on main on hokon. After the fix, 2/2 pass on main and on 3c75ea0d2.
- **w102h is landed and verified:** 05ebda1c1 and e4e4c4982 (`packages/host-wire`, MIT, platform). PPE carries e4e4c4982; no importer of `remote/wire` is left. A mutation of `RELAY_PROTOCOL` survived at first, which is why e4e4c4982 pins the deployed agent's wire. streamed-live passes 2/2 on main after it.
- **w104:**
  - B landed (watchparty 85d1bea7, rooms-client 0.45.81; cardtable fdd7fb541 `BundleSlot`). The CSP already allows `/bomberman/embed/`.
  - P landed step 1 (34c6783a5, the game-setup registry). Step 2 is on `carry/w104-P2`, because its proof was cut off at the time cap with board-motion reds.
  - X is on `carry/w104-X`. The bomberman room mounts its bundle in CI; the leave step is red. Both carries go to **w104b**, a single session (`wave104b-2026-11-11.md`).
- **Open (infra):**
  - ci.yml's e2e job has a 15-minute cap that a loaded runner can hit (first case 43108363941).
  - `e2e-rerun.ts` counts a self-skip as red, so a claw dispatch that picks up `streamed-live.spec.ts` is always red.
  - Failures of GitHub's artifact upload can eat a shard's 45-minute cap.
  - forge.yml's selector never picks non-Forge e2e specs (bomberman.spec runs only in ci.yml).
- **Open (platform):** `room/pods.ts` `isStoredPodSeats` refuses a stored pod of fewer than 8 seats, so a registered type with `seats.max` < 8 quarantines on restart. w104b item 1 fixes it. `isSameOriginPath` is duplicated in rooms-client and watchparty's shared package (watchparty's).

## wleak verified 2026-11-11, and the w105 queue

**wleak is landed.** 7991ef606 (spec), 8fe1dd2eb (fix), 36a9fccd4 (art rows).
- The prompts.jvm "Arc Lightning leak" (run 43111143068) was the oracle, not the product: `secretsFor` never counted the Stack as a shown zone. The red row was read in the ~2 s the spell sat on the stack.
- Claw proof 43122276720: "seat 1: 4 secrets, 0 emitted".
- Mutations: dropping the Stack read → 1 failed / 500 passed; a projection that really leaks hands → 4 red.

**The w105 queue.** Items the tracker has already committed to w105, besides w103's deferrals (streamed under the host, checkpoint parking, the relay's client half, dropping the flat launch fields):
- **The oracle's face-down blind spot** (operator: "put it in w105").
  - `secretsFor` (`apps/server/src/play/fixtures/transcript.ts`) now counts any card on the Stack as shown, face down or not, as it already did for the Battlefield. So a face-down spell's (morph's) name reaching the opponent would not go red end to end.
  - The projection handles it (`visibility.ts:283`, Stack in `PEEKABLE_FACE_DOWN_ZONES`), but no unit test pins a face-down spell on the stack. `visibility.test.ts` covers face-down permanents only (`:633`, `:1027`, `:1463`).
  - Fix: the oracle skips face-down cards in every public zone. Add a `visibility.test.ts` case where a face-down stack item reaches the opponent as its face only. Mutation: drop the Stack entry from `PEEKABLE_FACE_DOWN_ZONES` → red.

## w104b, wavatar and w103 verified by the tracker 2026-11-11, and w105 dispatched

- **w104b is landed:**
  - bomberman rooms 3c2f0ca5f and ecbd82117 (ci.yml `bomberman.spec` green, including the leave through the header);
  - the room shell out of `ConstructedScreen` 471561515: the HTML of all 177 test states is identical;
  - PPE e33724e8e carries both.
- **wavatar is landed (b0c8a4c71):** `OpenLobbyOptions.avatarDraw` makes tests independent of rooms-server 0.45.82's random `pickAvatar`.
- **Release:** the operator was told PPE e33724e8e is ready for `/cutrelease`. After it is live, the operator tests bomberman on prod.
- **w103 is landed.** One note per lane is in `~/.cache/cardtable-manager/w103-{H,G,R,A}-closing.md`, and the wave file's own closing section has them too.
  - **H:** b813cda9b and e308cdf9b.
    - `baseline.json` `edgeCounts {}`, so **platform→magic is 0**, the plan's fence goal for the server.
    - Mutation: dropping a `readJvmRecord` field → 1 failed / 3; restored, 3 pass.
  - **G:** ccf8957c8.
    - `HostedMatch` runs over any `GameSession`; there is an in-process runtime, and a toy game plays a whole match.
    - The new `restart-replay-auto-pass` spec kills w102's surviving mutation in real Forge (17 vs 20 life), red twice.
  - **R:** 3d0663062, the relay's server half, 25/25. Dropping the watcher guard → 1 failed / 11.
  - **A:**
    - claw-10 runs agent 36a9fccd46ae and passed prod's canary.
    - claw-9 and claw-8 are **held** on a74385c73200. The cause is a found agent bug: `+memory` on the unit cgroup's root `subtree_control` with a live JVM leaf makes systemd refuse to restart the agent ("Device or resource busy").
    - One quarantine alert was raised on claw-10; no match was affected.
- **w103's full Forge run (43144801512 on ccf8957c8) is red, and every red is carried into w105 by name:**
  - `chosen-sets` "Shard Convergence": already red before G. The likely cause is 6572346a0 (a library search is not a reveal).
  - `priority.jvm`: Q7 failed, and on a re-run a different test failed. Both passed at e308cdf9b. **Not explained.** The A/B below settles it.
  - `scenario-start.jvm` lone-spell seed 1009: new, and the manager's note missed it.
  - `draft.spec.ts:1112` "the AI wears its character".
- **The tracker's A/B, both on the same claws at the same time:**
  - priority + scenario-start at c408d9445 (before G): 43156159135;
  - the same at ccf8957c8 (G): 43156161461.
- **w105 is dispatched** (`docs/planning/wave105-2026-11-11.md`, 5 lanes):
  - **K:** checkpoint parking, the notice hook, `HostedMatch` out of `match.ts`, and the G fix if the A/B says G;
  - **S:** the streamed runtime under the host;
  - **C:** the relay's client half;
  - **A:** the agent cgroup fix, then the manager's rollout to claw-9, claw-8 and claw-10, then the flat-field drop;
  - **Q:** the reds that are not G's, the oracle's face-down blind spot, and three CI items.
  - Not in w105: forge.yml's selector skipping non-Forge specs (ci.yml covers them), and `isSameOriginPath` (watchparty's to dedupe).

## w105 verified by the tracker 2026-11-12: phase 5 is done; w106 (phase 6, part 1) dispatched

- **Release:** v0.67.0 is on prod at fadd8029b. It includes e33724e8e (bomberman rooms) and was cut by the cardtable manager session `hadoku-cardtable-b2` for the operator; prod `/health` confirms. The operator's bomberman check on prod is still open.
- **w105 is landed.** All 11 commits are on main, PPE de9bbf0f7 has CI green, and `baseline.json` has `edgeCounts {}` with tangled 11. One note per lane is in `~/.cache/cardtable-manager/w105-{K,S,C,A,Q}-closing.md`.
  - **K** (11888c5da, 2b266de6a):
    - a game's checkpoint parks with its match, and the toy game parks at 2–1 and finishes from it on a fresh host;
    - `HostedMatch` moved to `match/hosted.ts` (platform), so `match.ts` went 828 → 711;
    - `GameSession.notice`;
    - mutation: restoreSpec set to identity → 2 failed / 20.
  - **S** (e955dac12):
    - the streamed desktop runs under `runtimes/streamed.ts`, and `LocalJvm` spawns through `forgeEngineRuntime`;
    - streamed-live passed 2/2 on hokon;
    - mutation: skipping the teardown → 1 failed / 12.
  - **C** (f76bd1439, 40ab556f9):
    - the relay's client half: `RelayMatch` plus `ctx.channel`;
    - the two-browser `relay-fixture.spec` passed on a claw;
    - 3 mutations went red.
  - **A** (d87623c6f, dc6eaacb3):
    - the agent cgroup restart fix;
    - **all claws run agent 40ab556f956b**;
    - the flat launch fields are gone;
    - the live restart with a JVM and the capped draft bot works on claw-9 and claw-8;
    - a real JVM launched on claw-10 from the runtime-only spec.
    - The crash path still needs fleet-manager's `DelegateSubgroup=`; the tracker filed it as hadoku-fleet-manager#88.
  - **Q** (fda2b0838, 31525d141, 7f701ac1c, de9bbf0f7):
    - CI: the e2e cap is 23 min (p99 × 1.5), upload steps are bounded, and a self-skip is not a red;
    - the oracle treats a face-down card in a public zone as hidden (mutation: 1 failed / 95);
    - Shard Convergence: the product is right and the test was fixed;
    - fixed priority.jvm and auto.jvm test races.
- **Tracker error, corrected by the wave:** the tracker's ×1 A/B blamed G for the priority and scenario-start reds, but both reds predate G (ecbd82117, d24d741e4). This cost lane K about an hour. A memory now says to search the run history before blaming a commit.
- **Carried into w106 (lane R):**
  - scenario-start "any push lost 1", about 4 losses in 26 starts; possibly a `resyncSeats` regression in PlayBridge;
  - priority Q7 "turn 3";
  - draft.spec's AI character collision (the `freeAiAvatar` hypothesis).
- **Unverified, not in a lane:**
  - a streamed room on prod: does the container's argv match `streamedEngineConfig()`?
  - a full match on agent 40ab556f956b: settles with prod's next placed match;
  - relay matches don't survive a server restart (by design for now).
- **w105's full run (43172986362 on 40ab556f9):** the tracker judges it when it finishes.
- **w106 dispatched** (`docs/planning/wave106-2026-11-12.md`, 4 lanes):
  - **N:** bomberman native on the relay; it spans two repos, and bomberman deploys first;
  - **M:** Magic's room UI registers from its own module through a game-clients context, aiming to take `ConstructedScreen.tsx` off the tangled list;
  - **F:** Forge parks through its `Checkpoint`, one restore path;
  - **R:** the carried reds.
- **Then:** w107 moves Magic → `games/magic/`; w108 does `templates/game` plus the devkit; then the operator's code analysis.

## w106 and w107n verified by the tracker 2026-11-12: bomberman plays through cardtable's relay

- **w106** (notes in `~/.cache/cardtable-manager/w106-{N,M,F,R}-closing.md`; the lanes' own reports are in `w106-{F,M}-lane-report.md`):
  - **M** d10c55c49: Magic's room UI registers once, from `screens/magic-room-ui.tsx`, and reads its clients from the platform `rooms/game-clients.tsx`.
    - `ConstructedScreen.tsx` went 3,132 → 93 lines and is off the tangled list, which is now **10**.
    - DOM: 16/181 states differ before vs after, against a noise floor of 18/181 between two runs of the same code.
  - **F** 0c1da2f02: Forge parks and restores through its `Checkpoint`, with one restore path.
    - Mutation: 4 tests red.
    - The 13 park/restart specs are green on a claw.
  - **R** 8b87c1b8b: an AI never wears a member's character before that member's look resolves (release note pending), and `scenario.ts` owns the cleanup-discard helper.
  - **N** was carried. It lost 4.5 h to symlinked bomberman node_modules (memory `bomberman-worktree-install`), and the manager left a guarded `rm` prompt unanswered.
- **The b2 session's fixes during w106:**
  - 1be892c08: the priority.jvm "stuck seat" was a test wait, not the product;
  - play.spec:658: the test's quiet check counted heartbeats, plus a real SeatGui wait-text thread race (8382088c0 et al.);
  - ada98ba7f: a parked.test race.
- **w107n is landed. Bomberman native on the relay is on PPE.**
  - bomberman 00b3ddc (deployed; the served chunk carries `start-request`) and cardtable bce885d65 (PPE).
  - Its proofs:
    - bomberman's two-page channel e2e;
    - cardtable's `bomberman.spec` on a claw;
    - mutations red on both sides.
  - **Players get it at the next `/cutrelease`**, and the operator's live check is the first lines of `~/.cache/cardtable-manager/w107n-closing.md`.
  - **Known limits:**
    - one match per room;
    - a screen that loads after the end shows no result;
    - the real WASM over the channel has only been proven by the stub game, and the operator's check is the first real run.
- **w107b (PlayBridge races) is still running.** Its first two items have fixes on its branch, and its third is named: a CME in Forge's input stop, already fixed by show-latch a817eb50d, with 0 recurrences since.
- **Next:** w108 moves Magic → `games/magic/` once main is quiet after w107b; then `templates/game`; then the operator's code analysis.
- **Open, not in a lane:**
  - hadoku-fleet-manager#88;
  - a streamed room's argv on prod;
  - the main checkout's `forge` submodule sits at a6d4830a (`cardtable/alt-cost-met`), away from its pin. Some session checked it out there; the main checkout is never served, so it's harmless, but it isn't clean.

## w107b, w108r and w108l verified by the tracker 2026-11-12: main's Forge e2e is green; w109 (Magic moves home, stage 1) dispatched

- **w107b** (the bridge's races):
  - bc8c97e4e: a seat's composed wait is no input's prompt. Lost pushes went ~3/50 → 0/60, and the mutation reproduces CI's signature.
  - 69aaeb39e: acts run on the seat's own ui thread. It came with an audit of all 9 tracker readers.
  - The silent idle pass was real, but it was already fixed by show-latch a817eb50d; 0 recurrences since.
- **w108r**:
  - 795de052f: a seat's actionable set goes out only with its window. It fixes ei-end-turn-interrupt AND cascade-discover, which were the same leak.
  - 72f2c10cd: an act that Forge throws on fails its match visibly, never silently. Mutation: red as a timeout.
  - wresolve-chain is green on main; it was load-only.
  - **The full run 43286902211 on 72f2c10cd has all forge-jvm and forge-e2e green**, apart from w69-chip-shape:95. That one is a claw-dependent art-wait race in `placed.ts`, red on main since 11-11 and queued.
- **w108l** (0c6ca847e, dd4baf5e5, 69e65ceda, 312218d0a):
  - a bomberman room plays a rematch;
  - the result survives a reload;
  - only the leader's `over` ends a match.
  - Proven on claws, with each mutation red. The operator's live check is the first lines of `~/.cache/cardtable-manager/w108l-closing.md`.
- **Release notes pending for the next `/cutrelease`:**
  - bomberman through the room;
  - rematch;
  - result on reload;
  - leader ends;
  - no card flicker on passed windows;
  - an engine error ends the game;
  - the AI doesn't borrow your face;
  - relay seats.
- **w109 dispatched** (`docs/planning/wave109-2026-11-12.md`, one session):
  - the four Magic packages move to `games/magic/packages/`;
  - the corpus's host step. The tracker measured no runtime reader of the in-tree `cards.jsonl`.
  - The layer map counts ~482k magic lines against ~41k platform, so the move is staged: packages (w109), then the server's Magic as a package, then the UI's.
- **Queue for later:** `~/.cache/cardtable-manager/next-wave-queue.md` (w69-chip-shape's art race, wresolve-chain if it recurs, hadoku-fleet-manager#88).

## w109–w118 verified by the tracker (2026-11-12 → 2026-11-16): Magic moved home, templates/game and the devkit, v0.68.0–v0.68.2, npmjs

- **w109** (Magic moves home, stage 1 — the four Magic packages to `games/magic/packages/`): 879515d89..d2e409af2
  (move 6f0c583ce, gauntlet-arrive fix b1c08b5d8). 177 renames (136 at 100%). Key number: the layer ratchet and
  select-forge-tests both went blind on the moved packages until fixed (two new classes of "a move leaves a
  scanner's view"). Carried: `tf-thopter-sword.spec.ts`'s 1200 ms `NEXT_OFFER_BUDGET_MS` flakes on main under claw
  load (A/B'd, not this move's); 54 stale `.partial` scryfall cache files; worktrees cut before the move need
  main's link script.
- **w110** (stage 2a — tangled list to zero, 3 lanes H/L/S): tangled 10 → 0 (`baseline.json` edgeCounts {}).
  Order L→S→L→H, each CI green and on PPE before the next; ≈1 h 52 m dispatch to deployed. Full Forge run after
  last land: every job green. H moved the generic `/api/rooms` routes to `http/room-core.ts` (rooms.ts 816→509);
  its own mutation caught a double `PATCH /api/rooms/:id` registration before land. L split lobby/socket's
  generic pieces into platform (membership, room-list, avatar, watchparty-link) — net +162 lines, accepted as a
  seam exception. S gave `@hadoku/shared` a platform entry (`/platform`) and found the ratchet resolves imports
  per-package, not per-subpath — carried as a tracker item (later fixed in w113v).
- **w111** (stage 2b(i) — apps/server's platform code to `packages/game-server`): 0d85dd8f7. 116 files moved
  (112 renames at 100%). `@hadoku/game-server` (MIT). Codemod rewrote 330 specifiers + 64 path mentions.
  Ratchet byte-identical to main after the move. CI full=true green except one flaky (`w80c-common-unlock`,
  judged as main's own load-sensitive flake by A/B ×5: verify 5/5 green, main 2 failed/3 passed). Carried:
  main's own `yield-cancel.jvm` red (unrelated, fixed in w113t).
- **w112** (stage 2b(ii) — `apps/server` → `games/magic/server`, thin site left behind): 8bacf61ff..1c1ee38a4
  ..2febc0119. `@hadoku/magic-server` (GPL); new `apps/server` = `@hadoku/server` (GPL, site, 147 source lines).
  933 files touched, 715 renames (712 ≥90%). Key number: main's CI went red on the move itself — `packageDir`
  called an uncached `repo.list('games')` on every import resolve, turning a directory walk into a perf
  regression once Magic's server lived under `games/`; fixed (2febc0119), file's test time 102 s → 22 s. Also
  caught: vitest's `include` and eslint's test rule would have silently stopped covering Magic's 213 suites.
  A jar-timing jvm red (`endturn.jvm`) was judged a loaded-host flake by A/B.
- **w113t** (flaky-spec lane, 3 items): landed c54d190f6, 06ac823b6, f959b046a. (1) `yield-cancel.jvm`: real race
  — a Cancel press could re-arm an already-ended yield bar and steal a different window; fixed in PlayBridge,
  proved 10/10 (one real race caught live). (2) `w69-chip-shape`: two real mechanisms (path-dependent squaring,
  and measuring a hover-transformed box) — fixed with layout reads instead of `getBoundingClientRect`; 16/16 ×2
  pinned-core runs. (3) `w80c-common-unlock`: the *test's* wall-clock share measure was wrong, not the product —
  switched to reading the pacer's own `input-held`; pinned-core A/B base 5/5 red vs fix 5/5 green. full=true
  green after all three landed; one unrelated flaky `w47-pace` named as a tracker item (same clock-reading class).
- **w113v** (room view asks its game; ratchet resolves imports by subpath): landed b339ee45c (+ art rows
  e85512dd8), e41ca3f5a, 3182c194a. `Lobby.useGameView` hook moves Magic's `game`/`ai` fields off every room's
  view into a per-type registry; ~460 test sites typed `game!`. 16/16 prod room records and 18/18 PPE records
  round-tripped byte-equal. Ratchet's `exports.ts` now follows `exports` maps to the real file per subpath, and
  a second blind spot (`export * as ns from`, invisible to `ts.preProcessFile`) was found and fixed with a full
  AST walk — edge count unchanged (2647) but a previously invisible platform→magic edge became visible. Carried:
  `draft.spec.ts:1037` intermittent one red (unpinned cause); dated drop of the top-level `ai` field after
  `roomAiOf` ships a release.
- **w114** (room record goes generic — platform `PlatformRoomRecord`/seats): landed 7f3f824e9 (design note
  56b5cee2b first). A type-checked codemod rewrote 309 reads (lobby.ts 237, pods.ts 58, magic-view.ts 14).
  Write-both strategy (new shape + `RollbackCopies`) chosen over quarantine. 16/16 prod + 18/18 PPE room records
  round-tripped with 0 quarantined on old-build reads of new-build writes. `pnpm run check` 13921 passed.
  Carried: dated drop of `RollbackCopies` after this ships a release; next step (w115) is moving the lobby's
  logic itself, mapped file by section with line numbers.
- **w115** (lobby core moves to the platform — any game gets rooms via hooks): landed 12ab93cf4 (one commit,
  steps 1–5 together — core and Magic's lobby are one class split along the hook interface). `games/magic/server
  /src/room/lobby.ts` 3335 → 2475; new platform `packages/game-server/src/room/lobby.ts` 1049 lines
  (`RoomTypeHooks<G,I>`, the seed of `templates/game`'s room checklist). Net +141 lines (~76 over the brief's
  ≤0 budget — accounted to `plainRoomType`/`hostedRoomType` and new guard types). Toy-room test with **no Magic
  import** proves create/seat/ready/leadership-handoff/restore/sweep. 16/16 prod + 18/18 PPE records equal.
  full=true: one jvm red (`seed.jvm`) also red on main's base commit — not this change, carried to w116r.
  Deliberate departure: bomberman's blob is empty rather than Magic-shaped, which broke some tests' assumptions
  on purpose (documented, not an oversight).
- **w116r** (main's reds + RoomView made honest): 5 items landed (cfc224aab, ede45cdf5, ca04d19b7, 97d17d3da,
  5968f11a3). `seed.jvm`: named mechanism (cross-seat frame interleaving, a wait on *any* seat read against
  *seat 0*'s view) but not reproduced in 24 starved repro runs — read point fixed to seat 0's own first prompt,
  proved 3/3. `RoomView` honesty: `magicView()` narrowing collapsed 7 hand-written guards into one.
  `draft.spec.ts:1037`: both standing hypotheses killed by evidence; real cause unpinned — a seat's view missed
  `GameView.Turn` for a whole turn; added turn/phase to the frame-trace probe so the next recurrence names its
  layer. `w47-pace`: switched from runner-poll timing to a DOM-mutation timestamp (w113t item 3's class).
  `w83a-chess-clock`: genuine product bug (a flag timer that could fail to re-arm when it fired early) — fixed
  with a release note, past the brief's scope but justified as player-visible. **full=true after all 5 landed
  came back red**: shard 4 hit its 75-min job cap mid-run (carried as a rebalance item) and `wait-names.jvm`
  showed a one-off frame reorder on loaded hokon (A/B'd 3/3 both sides — not this session's change).
- **w116u** (stage 3(i) — apps/ui's platform code to `packages/game-ui`): landed 9680cc338 (one commit, df2d6454e).
  `@hadoku/game-ui` (MIT), 53 modules + 8 sheets + 19 tests (81 paths). Key proof: the built SPA bundle was
  **byte-identical** to main's build (143 files, same content hashes) — the gate for a UI move, not the test
  suite, per this note's own conclusion. Caught by that same byte comparison: a CSS `url()` font reference
  (Cinzel) silently broke across the move (vite built anyway) and the UI-scale px-rewrite tool had never covered
  non-`apps/*` sheets. `select-forge-tests`' land-history lookup didn't follow git renames — every prior move had
  silently weakened it. Carried: `tf-thopter-sword` flaky on main (confirmed by A/B, not this change).
- **w117** (stage 3(ii) — `apps/ui` → `games/magic/ui`, thin site left behind): landed 4c6df5740..8793ca523
  ..2e1e7396c. `@hadoku/magic-ui` (GPL), new thin `apps/ui` = `@hadoku/ui` (22 source files / 1,652 lines).
  Built SPA again byte-identical (272 files) after fixing the font-url and segment-built-path misses the codemod
  initially made. This closes "Magic moves home": final split is `apps/{server,ui,agent}` (GPL, thin),
  `games/magic/{server,ui,packages/*}` (GPL), and 7 MIT platform packages (platform-wire, host-wire, room-ask,
  service-kernel, ui-shell, game-server, game-ui). Two jvm reds on the push run (`seed.jvm`, `fs-top-known`)
  judged as unrelated Forge timing (same tree's scheduled full run was green on both shards) — named as a
  "didn't repeat" item rather than chased further.
- **w118t** (templates/game rebuilt on the platform packages, cardtable + hadoku_site): cardtable 45ea6b9a7
  publishes the 7 MIT packages from one matrix workflow (`publish-kernel.yml`); hadoku_site b5c1439ac rebuilds
  `templates/game` on them. Published to GitHub Packages first (platform-wire/host-wire 0.1.0, room-ask 0.1.2,
  service-kernel 0.1.33, ui-shell/game-server/game-ui 0.1.0); a same-day devkit land republished all seven
  lockstep to 0.1.1/0.1.3/0.1.34 by design. A hydrated template game (counter-to-10 toy) installed the packages
  via the GitHub-Packages read token, ran `pnpm run check` (protocol 3/3, server 10/10) and `pnpm run e2e`
  (2/2); a mutation (leader sends `state` instead of `over`) correctly failed 1/2 then passed restored.
  Carried: seven "still cardtable-shaped" items in game-server/game-ui (below) and the npmjs request.
- **w118d** (the devkit, parameterised by app id): landed 690f074a2, 3ff239ffe. `packages/devkit` (MIT) replaces
  cardtable-hardcoded `scripts/lanes/*`, `scripts/land.sh`, `scripts/telemetry/*`, `scripts/release/*` with
  `devkit.config.json`-driven entry points. Proved against a **fake second app** (bare git remote, its own
  claims/ledger/releases/state) end to end: claim/overlap-refusal, `land.sh --dry-run` then a real push with a
  numbered ledger row, a telemetry-watch stub call scoped to the fake app's own path/service/key. Mutations:
  pointing the fake app's claims file at the real one's state correctly broke the claim test; dropping
  cardtable's `proof` block correctly dropped `--plan`'s dispatch. 13959 passed / 418 skipped, +15 new tests,
  every moved test kept its case count.

**Releases:**
- **v0.68.0 — "Undo"** (tag `release/v0.68.0` @ 37f285f12): Undo lands beside Restart turn (asks the opponent,
  AI always allows); Bomberman plays through the room on cardtable's own relay, with rematch-in-room.
- **v0.68.1 — "Steadier clocks and stacks"** (tag `release/v0.68.1` @ efc5af4e8): the stack-chip-shape and
  chess-clock-at-zero fixes, plus "Magic's code now lives in its own home" (w109–w112's stage 1/2) and "rooms run
  on a shared lobby any game can use" (w113v/w114 groundwork) as fixes-only notes.
- **v0.68.2 — "Hits in order"** (tag `release/v0.68.2` @ ea0893b50): trigger-chain and die-roll timing fixes for
  slower screens; "the parts every game shares are published, and a new game's starter is built on them" (w118t);
  "the tools that land and release changes work for any game" (w118d).

**npmjs:** the six platform packages (platform-wire, host-wire, room-ask, ui-shell, game-server, game-ui) are now
live on npmjs as `@hadoku/*`, published by `publish-kernel.yml` with provenance (publish run 43779028285:
platform-wire/host-wire/ui-shell/game-server/game-ui at 0.1.6, room-ask at 0.1.8). The leak gate refused fleet
host names in code comments (host-wire 1 line, game-server 9 lines); reworded before the first publish.
`game-server`'s `play/placement/` and `play/remote/` are left out of the published package via `publishLeaveOut`
(5ed24a59e) — they're cardtable's draftbot/hosting wiring, not platform. Trusted publisher set via `npm trust`.

Separately: main went red after an unrelated `@wolffm/*` auto-update (6700e6083) — two copies of `prefs-client`
pulled in by a zod peer mismatch; fixed by pinning zod 4.5.4 in `apps/ui` and `game-ui` (ea0893b50).

**hadoku-fleet-manager#88 VERIFIED 2026-11-16:** `kill -9` of the agent on claw-9 (01:50Z), claw-8 (01:53Z) and
claw-10 (02:01Z), each under a lease drain: every one respawned in 2 s into the `agent/` leaf, re-adopted its
JVM, draftbot re-capped, and reconnected prod's relay in under 1 s — no failover observed. Proof comment posted
on the issue. Lesson recorded: a fixed 30-minute lease lapsed under a 75-minute scheduled Forge shard once during
this proof; the fix is a 2-hour lease and waiting on "drained OR lease gone", not a fixed sleep.

**Open** (from `next-wave-queue.md`, items not marked DONE):

*Dated drops (time-gated on a release going out):*
- w113v: drop the top-level `ai` field (`magic-view.ts`'s `MagicViewPart.ai`, `RoomBodySchema.ai`,
  `roomAiOf`'s fallback) in the first release *after* the one that ships `roomAiOf` (b339ee45c).
- w114/w115: drop `RollbackCopies` (top-level `settings`/`tables`/`matchId`/`matches`, `game.podSeats`) and its
  fallback reads — including `hostedRoomType`'s `game.podSeats` read/write — in the first release after the one
  that ships 7f3f824e9/12ab93cf4.

*Flaky tests with named causes (not yet fixed):*
- `draft.spec.ts:1037` "both seats reach turn 1": a seat's view missed `GameView.Turn` for a whole turn once;
  the probe now logs turn/phase in forge-frame/wire-frame rows — read the next red's fields to name the layer.
- `w83b-draft-rope.spec.ts:265`: a wall-clock flake; make it read the code's own clock.
- `wait-names.jvm`: one frame-reorder seen on loaded jit-hokon (A/B 3/3 both sides inconclusive).
- `socket.test.ts` "a burst of starts": a 1.2 s wall-clock timeout tripped once by a stalled claw; read the
  code's own clock (same class as the above).
- forge-e2e shard 4 runs 55–65 min against its 75-min cap and was cancelled once on a shared claw — rebalance
  shards or raise the cap.
- `challenge.spec.ts` never closes its own browser context (the harness closes it at the next stack start) — the
  leftover page in one draft.spec:1037 failure screenshot is still unexplained.

*Platform shape — w118t's "still cardtable-shaped" items in game-server/game-ui:*
1. The room socket (roster/chat/presence, `/room`) still lives in `magic-server`'s `room/serve.ts`; the template
   has no chat column. Move it into game-server so the template can mount game-ui's `RoomShell`.
2. `config.ts`/`kernel.ts`/`edge-auth.ts`/`telemetry.ts` read `CARDTABLE_*` env at import time, and
   `edge-auth.ts` asserts the cardtable tier floor at import — a game can't configure these yet.
3. `PARTICIPANT_ID_DOMAIN` (`hadoku.cardtable.participant.v1`) and `UNNAMED = 'friend'` put every game's
   participant ids in cardtable's own domain.
4. `LobbyCore` (room-core) calls `roomOfMatch`/`setGameType`, which the platform `RoomLobby` doesn't have;
   the template has to subclass. Candidate: carry both on `RoomLobby` itself.
5. Not in the published build: game-ui's `BundleSlot.tsx` + `relay-test-fixture.tsx` relatively import
   `packages/shared/src/game-type-spec.ts` (move it to platform-wire); game-server's `announce.ts`,
   `play/placement/*`, `play/remote/*` are cardtable-only wiring not meant to publish.
6. Relay `input` messages carry a self-declared `seat`; the server doesn't stamp the sender — fine for a toy,
   not for a real game (`fromSeat` should be stamped by `relay-socket.ts`).
7. Lockstep republish: any push under the seven packages republishes all seven (including the kernel to npmjs).
   Consider skipping a leg whose tarball already equals the registry's newest.

*Follow-ups:*
- Add `@hadoku/devkit` to `publish-kernel.yml`'s matrix (it's `private: true` today), then wire the devkit into
  `templates/game` per w118d's note.
- `fleet ci-watch --write` so ci-watch covers the new `cardtable:publish-<name>` jobs.
- Mark hadoku_site's `docs/requests/2026-11-14-platform-packages-npmjs.md` done (npmjs is now live).
- A lockfile gate against two peer-variants of one `@hadoku`/`@wolffm` package in the same tree (the class fix
  for the zod/prefs-client auto-update red above).

**Next:** the operator's live bomberman check on prod (still open from w107n/w108l), then the top-level code
analysis.

## w119–w120 verified by the tracker (2026-11-17, bomberman programme stage 1)

| wave | lane | landed | evidence the tracker checked |
| --- | --- | --- | --- |
| w119 | P | watchparty d02dbdfb, rooms-protocol 0.45.95 | removeFromSeat/replaceWithBot; seats.test 47/47, mutation red 2 |
| w119 | C | 169a12a10 | createConfig({envPrefix}); CI 43971435017 green |
| w119 | U | 771e4a1d2 | 1a fixed (non-Magic room opens); L3a in game-ui/seats; bomberman = one flag-gated config entry; claw 21/21 |
| w119 | S | e7913f63c + 676fb6253 | /room socket in game-server; leader remove/capacity/bot routes; main red ~5 min (route table), fixed |
| w120 | P2 | watchparty 5075e839, rooms-protocol 0.45.99 | closed seats + seatBot/unseatBot; 76/76; mutations 4 and 2 red |
| w120 | S2 | 1f8a65b82 + 368a12a60 | seat-eviction.ts gone (`git ls-tree` 0); ops on SeatTable; 1v1 remove/capacity; UI Remove/Bot/Fewer seats wired; claw 30/30 |
| w120 | F | 028a4236d, game-ui 0.1.18 | RoomFront in game-ui (specifier `front/RoomFront.tsx`); lobby DOM byte-identical 5/5 |
| w120 | K | 3c7646640 | MatchSpec Forge fields → Magic; ArchiveBot → apps/server; index.test.ts @reads game-server http |

PPE `/health` 368a12a60 (03:09Z 11-17), CI green on it. Prod v0.69.0 (aecb02fd1); S, S2, F, K reach prod at the next `/cutrelease`.
Incidents: w120's manager symlinked into ~/srv/hadoku-cardtable-ppe node_modules (~01:10Z, healed by redeploy 01:36Z); main red 01:05Z–02:17Z (rooms-protocol 0.45.99's `closed` field in two raw seatRows tests).

Carried (next cardtable wave): config built at boot rather than a lazy Proxy; Magic TableSeats per-round pairing onto SeatTable (1v1 seats/bot 409 'no-bot-seat'); why watchparty's publish did not fire update-wolffm; S2's spec-level mutation on a claw.
Done in s3: `configureParticipantIdDomain`, the RoomFront rename and the extensionless exports.

## bm1 + s3 verified by the tracker (2026-11-17, bomberman programme stages 2 and 3)

| wave | lane | landed | evidence the tracker checked |
| --- | --- | --- | --- |
| bm1 | all | bomberman d0be70c + e0f0743 | bomberman on game-server rooms; RoomFront front page; overlay over full-size art; bots are seats |
| s3 | P3 | watchparty 9e69cea6, rooms-protocol 0.45.100 | `SeatInfo.sprite?` |
| s3 | G | 35defc017, game-server 0.1.24, game-ui 0.1.24 | id domain, /room handshake floor, relay host-over/readmit/serialised start/consumer gate, SeatList leader-only; CI + Forge + publish green on 35defc017; PPE `/health` 35defc017 |
| s3 | B | bomberman 296f7f1, e1fd879, 7610cc1, 78a7783, f40c6c1 | prod `/health` f40c6c1 bundle ok; `patches/` empty, no patchedDependencies; `configureParticipantIdDomain` called; CI + redeploy green |
| s3 | W | watchparty f9bebdac | e2e/game-bundle-seats.spec green on bomberman 78a7783 (not in CI: needs a bomberman checkout); watchparty CI + deploy green |

Not verified: the live check on production (no second signed-in account; operator steps in `~/.cache/cardtable-manager/s3-closing.md`); match stats reaching monitoring-api (no production round played).
Carried: bomberman concurrent double Start → two matches (client `beginMatch`); a server-side observable for a non-leader host's `over`; game-ui `avatarSquareUrl` hard-wires `/watchparty/media/`; closed seats render like open ones; toy relay host-over/double-start have no e2e (unit + mutation only); Magic TableSeats per-round pairing; config at boot; update-wolffm not firing on watchparty publishes. Incident: W's sub-agent ran one pattern `pkill -f` (nothing in production hit).

## Library programme — w125 landed 2026-11-24 (w126 queued)

Operator, 2026-11-23: one Library for decks, cubes and card art; covers on every deck; untouched
draft decks sorted to the bottom by last played; favourites on top; per-card art picks and an
"always use oldest art" toggle that follow the card's owner, locked while a draft deck's
tournament runs; new decks built in the existing builder. Design: artifact
EUaqBZnr7wQQa8V7vZeFR7. Rulings: `docs/planning/wave125-2026-11-23.md` "Settled".

| row | what | status | owner | evidence |
| --- | --- | --- | --- | --- |
| L1 | Deck covers always draw | **landed** d9abd7874, PPE ✓ 138f6007d | w125-A | measured 103/174 prod draft seats rank an uncreditable card first → blank tile (snapshot 2026-11-23); target 0 |
| L2 | Catalog `releasedAt`, printings + search endpoints, per-player art pins in the spec and replays | **landed** d9abd7874 + socket 5936e3a61 (in dfa395328); catalog swapped, PPE printings serve releasedAt (Lightning Bolt 67, LEA 1993-08-05 first); claw 45294042618 ✓. OPEN: prod's old refresh strips releasedAt from the shared catalog until prod gets the release | w125-B | reads art prefs from C's self-hosted `UserStore` (operator 2026-11-23: nothing new on Cloudflare) |
| L3 | Library screen: Decks/Cubes/Cards tabs, sections, favourites, last played | **landed** dfa395328 (operator: "buttons look good, ship it"), PPE ✓ dfa395328; backfill wrote 154 decks / 11 files on prod; claws 45301664789, 45306380294, 45331892674 ✓ | w125-C | builds the self-hosted per-person store first; last played stamped at match end (bot games count: 216/292 matches are unrated), one-time backfill from prefs-api |
| L4 | New deck in the existing builder, stored in the per-person store | **landed** d9abd7874 (operator: "looks good") | w125-D | — |
| L5 | Cards tab, art picker, settings toggle | queued (w126) | — | waits on L2 + L3 on main |
| L6 | Telemetry and state inventory; one source of truth for several servers | done 6ca85a81b | tracker | doc + review artifact YGDHaJSjV7ViyxGeAowVrM. Operator 2026-11-23: no history in D1, everything self-hosted; room history wanted |
| L8 | Members-lookup flake (w72-pod, draft-pools, pt-toolbar, draftActions.ts): reads /api/rooms members right after draft-lobby shows | unverified | — | w72-pod red once on 45306380294, passed on re-run; no server log on green runs |
| L9 | Site-wide button unification (`.button`, `.ct-action`, sound-builder__btn, room-filters__btn, ct-round-button, per-screen buttons) into one; net-negative | queued (operator ask 2026-11-23) | — | `.ct-action` centring landed dfa395328 |
| L7 | History programme: match history + a room-history record in a self-hosted SQL store | queued (after w125) | — | operator 2026-11-23; store choice is an open question to the operator |

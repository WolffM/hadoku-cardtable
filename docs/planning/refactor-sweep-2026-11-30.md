# Refactor sweep, 2026-11-30: 216 findings, where each goes

> **Renumbered 2026-11-30:** the waves below were consolidated from twelve to six. Old → new: w137 + w138 → **w130**
> · w131 + w132 → **w131** · w130 + w134 → **w132** · w133 + w135 → **w133** · w136 → **w134** · w139 + w140 + w141 →
> **w135**. The board (`workstreams.md`) has the current table; the numbers in this file are the old ones.

The operator, 2026-11-30: *"dispatch several agents to assess situations that are good for refactor. we're looking for
dead code, duplicate code, similar code paths, divergent sources of truth, performance optimizations, and places where
abstracting to utility functions makes sense. then after that, fold those findings into the board where it makes sense."*

Seven read-only agents, one area each, over a clean checkout of main at d4a29b555, with one shared brief
(`refactor-2026-11-30/BRIEF.md`) and one shared baseline: jscpd source 0.28% duplicated (34 clones in 173k lines),
tests 2.34% (398 clones), knip 97 "unused files" (each agent ruled out e2e, harness and script entry points before
calling anything dead). The reports, with file:line evidence for every row, are beside this file:

| report | ids | findings |
| --- | --- | --- |
| `refactor-2026-11-30/magic-server.md` | MS-1…49 | 49 |
| `refactor-2026-11-30/platform.md` | PL-1…53 | 53 |
| `refactor-2026-11-30/magic-ui.md` | MU-1…33 | 33 |
| `refactor-2026-11-30/performance.md` | PF-1…26 | 26 |
| `refactor-2026-11-30/magic-packages-scripts.md` | MP-1…19 | 19 |
| `refactor-2026-11-30/sources-of-truth.md` | ST-1…18 | 18 |
| `refactor-2026-11-30/tests-e2e.md` | TE-1…18 | 18 |

The tracker re-checked one claim per report against main and prod data before writing this; each held:
PF-1 (newest prod recordings use game ids 17, 16, 10 and 9, never 1), MU-4 (the snapshot path leaves 24 fields
`dropOpenInput` clears), MS-3 (the `/pod/*` seat routes have no rate limit, core's `/seats/*` do), MP-2 (the last
`ui x.y.z` bump commit is 2026-11-01; zero in the 2,000 commits the selector reads), ST-2 (`ARCHITECTURE.md` says 95/94
cubes and recipes, `WASM_AND_PORTING.md` 60 methods and 202 constants, against AGENTS.md's 97/96, 57 and 204), TE-6 (only
the play harness sets `CARDTABLE_CATALOG`), PL-50 (`defaultJava` lives in `engine-runtime.ts`, not the `local-jvm.ts` the
stress script imports). The reports carry no account ids, names or IPs.

## Bugs the sweep found (w137, first)

| id | what | effect today |
| --- | --- | --- |
| **PF-1** | `history.ts:58`, `stats/facts.ts:99`, `forge-frames.ts:141` key the game object as game id 1; a shared JVM numbers games 4, 7, 17 … | per-turn history compaction never runs (every seat and the watcher keep the whole game's frames: the likely bulk of Draft Major #1's 310 → 815 MB heap), the stack-top lookup misses, and stats lose turns, draws and spells for every match on a shared JVM |
| **PF-3** | finished matches' bridge streams and dead claw JVM dirs are never deleted (`host.ts:899`) | 131 MB in tmpfs `/tmp/cardtable-play-claws` since 11-28, counted against pm2's MemoryHigh (memory: MemoryHigh stalls the tunnel) |
| **PL-22** | the placement coordinator never prunes `userKeys` (user keys, secrets) and other per-participant maps | unbounded, and holds credentials for every past participant |
| **MS-8** | the match ceiling is checked twice and disagrees: bot games always use 50 | the configured ceiling is not the one bots obey |
| **PL-53** | `readJvmRecord` drops any match with more than two seats on re-attach | a multi-seat match is lost on restart |
| **MS-3 / PL-6** | `/pod/{sit,stand,ai,close}` duplicate core's `/seats/*` with no rate limit and a different status for a taken seat (409 vs 400) | an unlimited seat-op path |
| **MU-4** | reconnect's `adoptSnapshot` misses 24 resets `dropOpenInput` does (`prompt`, `buttons`, `waitingOn`, `refused`, `offerHold` …) | suspected stale prompt or "waiting" after a resync: spec first |
| **MP-2** | Forge test selection's "landed with" signal splits history at version-bump commits, which stopped on 2026-11-01 | the signal has selected nothing for a month; tests pass on injected history |
| **TE-6** | the draft-spec e2e server leaves `CARDTABLE_CATALOG` unset | draft specs read hokon's real catalog and none on a claw |
| **PF-2 / PL-19 / PL-24** | every room change is saved with a synchronous fsync on the event loop; a rename or avatar change saves and bumps `updatedAt` though neither is stored | the Major's 119 ms worst stall candidate; stale rooms resurface |
| **PF-7** | every turn or life change re-reads the whole room for every follower | 7,678 GETs of the Major's room in 76 min, 86% of that window's HTTP log |
| **PL-50** | `scripts/stress/agent/scale.ts` imports a name `local-jvm.ts` does not export | the stress script fails on load |

## Where every finding goes

Folded into waves already planned, because those waves own the files:

| wave | findings folded in |
| --- | --- |
| w130 rooms and flow | ST-5 (Create-event form restates `ROOM_SETTINGS`; "Decks" vs "Tournament decks"; three pick-timer scales), PL-5, PL-35, PL-43, PL-51, MU-16, PL-23, MS-17, MS-18, MS-33, MS-35 |
| w131 board UI | PF-19 (browser refolds the whole state per frame), PF-20, PF-21/MU-11, PF-22, PF-23, PF-24, PF-26, MU-9, MU-10, MU-12, MU-13, MU-15, MU-26, MU-28, MU-29, MU-30 |
| w132 spectators and front page | PF-12, PF-13, MS-41, MU-22, MU-33, PL-25, PL-29 |
| w133 draft and deckbuilding | PF-8, PF-9, MS-26, MS-27, MS-37, MS-39, MS-38, MS-44, MU-6, MU-17 |
| w134 stats and replays | ST-6 (`draft:<roomId>` built or parsed in 6 places: w134 reads it), ST-8, MS-1 (operator ruling below), MS-16, MS-47, PF-4, PF-17, PF-25, PL-26, PL-32, MS-22, MU-19, MU-32 |
| w135 rulesets I | ST-3/MS-9 (era id parsed five ways, labels already differ), ST-4/MU-25, MS-40/MU-24, MS-49, MP-11, MP-13 |

New waves:

| wave | what | findings | gate |
| --- | --- | --- | --- |
| **w137** sweep bugs | the table above, four lanes: A server play memory (PF-1, PF-6, PF-14/MS-45, PF-15, PF-16/MS-7) · B host and placement (PF-3, PL-20, PL-22, PL-53, MS-8) · C room persistence and feed (PF-2, PL-19, PL-24, PF-7, MS-3/PL-6) · D CI and harness (MP-2, TE-6, PL-50, MU-4 spec-first) | 20 | each bug's first commit is a test RED on the base |
| **w138** deletion | A scripts: MP-1 (ten finished spikes, −59k lines; keep `spike/stream`, `spike/tierc/out`), MP-4 (−54k generated), MP-6, MP-7, MP-8, MU-7 · B forge-wire: MP-3 (Forge game events never forwarded, −1.9k + −2.75k tests), MP-14, MP-15, MP-16, MS-14, MS-42 · C server shims: PL-1, PL-7/MS-10, PL-8, PL-10, PL-15, PL-17, PL-18, PL-49, MS-6 (after proof), MS-29, MS-30, MS-43 · D UI and docs: PL-9, MU-5, MU-8, MU-18, MU-20, MU-31, PL-3, ST-2, ST-15, ST-16 | 42 | every lane lands net negative (non-test shortstat), knip/jscpd before and after in the note |
| **w139** consolidation I: server | MS-4, MS-11, MS-12, MS-13, MS-25, MS-28, MS-46, PL-12, PL-48 (route and socket guards) · MS-20 · PL-14/MS-15 (one atomic write) · MS-5, MS-19, MS-31, MS-32 (Match/ForgeSession seams, after w129) · PL-39, PL-40, PL-41, PL-42, PL-44, PL-45 · MS-21/MU-27, PF-5, PF-11, MS-36, MS-48, MP-10 (priority and frame hot paths) | 32 | net negative except where a row says why not |
| **w140** consolidation II: UI and shared truth | MU-1, MU-2, MU-3 (one `useLoad`/`readJson`/error reader in game-ui) · ST-1 (table API zod schemas in shared) · ST-7, ST-9, ST-10, ST-11, ST-12, ST-13, ST-14, ST-17, ST-18 · MS-23, MS-24, MS-34 · PL-4, PL-13, PL-28, PL-30, PL-31, PL-33, PL-34, PL-36, PL-37, PL-38, PL-46, PL-47 · MU-14, MU-23 · MP-9, MP-12, MP-17, MP-18, MP-19 · PF-10, PF-18, PL-21, PL-27, MP-5 | 42 | as w139 |
| **w141** test suite | TE-1 (one Forge-spec fixture, ≈ −3.9k: a codemod across 357 files with a full Forge run) · TE-2/PL-1 tests, TE-3, TE-5, TE-7, TE-8, TE-9, TE-10, TE-11, TE-12, TE-15, TE-16, TE-17, TE-18, TE-14 · TE-4 and TE-13 measured first (one JVM per test file; one UI copy per run) | 18 | full Forge run green before and after |

Order: w137 first (bugs; touches no file w129 owns). w138 any time after w137 (it deletes, so it conflicts with little;
its lane C waits for w137 B on `host.ts`). w139 after w129 lands (`forge-session.ts`, `auto.ts`, `match.ts`). w140 after
w130 and w134 (rooms UI, stats). w141 last: TE-1 touches 357 spec files and would collide with every wave's specs.

## Operator decisions (each has a recommendation; the lane builds it unless told otherwise)

1. **MS-1, replay rebuild.** With streams now kept a year and logs two, rebuild only serves games older than a year or
   from before 2026-11-23, and only on the jar each was played on. Recommendation: keep it for now, because it is the
   one way back to the October games (#55 in w134); revisit once w134 shows whether anyone opens those.
2. **PL-2, `packages/room-ask`** (728 lines, never imported, published on npmjs; `docs/DECISIONS.md` O5 keeps unused
   packages on purpose). Recommendation: keep, per O5.
3. **MS-2, the two backfill CLIs.** Recommendation: delete; their prod runs are done (confirm PPE needs neither).
4. **MU-21, the two manual harness pages** under `apps/ui/src/play/`. Recommendation: delete unless you use them by hand.
5. **PL-11, the sound-volume migration.** Deleting it resets volume for anyone who has not visited since 2026-10-30.
   Recommendation: delete.
6. **PL-16, `legacy-ids.done.json` on prod** (it maps old ids to account ids). Recommendation: delete the file and its
   erase step.
7. **PL-52, the room list panel's colour** (a dead CSS hook; fixing it changes what you see). Recommendation: leave it
   to the board-look wave with an artifact first.

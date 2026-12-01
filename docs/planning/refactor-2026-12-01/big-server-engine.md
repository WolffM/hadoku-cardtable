# big-server-engine: refactor findings

Scan checkout: `.claude/worktrees/refactor-scan-2` (detached at origin/main e0b1c4dae). Read-only: nothing was built, run or
edited. Every path below is relative to `games/magic/` unless it starts with `packages/`, `scripts/` or `e2e/`.

| file | total | comment | blank | code |
| --- | ---: | ---: | ---: | ---: |
| server/src/play/bridge/PlayBridge.java | 10235 | 3153 | 582 | 6500 |
| server/src/play/match/forge-session.ts | 3983 | 1495 | 163 | 2325 |
| server/src/play/auto.ts | 1784 | 1139 | 83 | 562 |
| server/src/play/visibility.ts | 1443 | 473 | 89 | 881 |
| packages/forge-wire/src/tier-b.ts | 1205 | 612 | 61 | 532 |

These five files hold very little dead code. The protocol is fully wired: every command PlayBridge handles is sent by the TS
side, every line it emits has a handler, and no Java method is unreferenced except Forge's `@Subscribe`/`@Override`
callbacks. My own shingle script found negligible textual duplication in PlayBridge. The value is in three places: one dead
launch mode (BE-1), one over-modelled wire family (BE-2), and the splits (BE-10, BE-11), which are mostly a navigation win at
a net line cost.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
| --- | --- | --- | --- | --- | --- | ---: | --- | --- |
| BE-1 | dead | server/src/play/bridge/PlayBridge.java:223-231,391-394,446-449,782-785,830-833,9400-9418,9436-9485,9605-9614,9808-9838 (startMatch's `if (hostMode)` ×2, `Callable<Booted>`),9956-9960 | The one-match JVM modes: cold start `PlayBridge <config.json>` and the warm spare `PlayBridge --spare <id>`. This covers the `hostMode` flag, `readConfig`, `bootServerOrExit`, the `!hostMode` branches in `MatchContext.fail`/`fatal` and `uncaught`, `play`'s own stdin reader, and the javadoc, which still says "host.ts still runs one JVM per match" | Every launcher passes `--host`: `apps/agent/src/jvm.ts:113`, `packages/game-server/src/play/local-jvm.ts:701`, host.ts. `git grep -- --spare` matches only PlayBridge itself (9403, 9441, 9474), outside the `scripts/ci/fixtures` snapshots. No jvm test spawns a config path. The TS half was found by PL-15 (run dirs `m-`/`spare-`) | Delete both branches and the flag. `main` keeps only `--host`. `startMatch` loses its `Callable<Booted>`, `if (hostMode)` and `fail`/`fatal` lose their one-match exits | about −100 | low (dead path; a bridge change reruns every Forge suite anyway) | verified |
| BE-2 | dead / truth | packages/forge-wire/src/tier-b.ts:126 (`applyYieldUpdate` in TIER_B_METHODS),163-225 (YieldStateSnapshot, 12-arm YieldUpdate),562-597; packages/forge-wire/src/examples.ts:139-143; packages/forge-wire/src/index.ts:136-146,181 | Eleven of the twelve `YieldUpdate` arms, `YieldStateSnapshotSchema` and `ApplyYieldUpdateSchema` are never produced and never accepted | The bridge never sends `applyYieldUpdate` (PlayBridge header 207-211; it has no `notify("applyYieldUpdate"`). Its `sendYieldUpdate` takes only the `triggerDecision` arm (`setTriggerDecision` 7074-7085). The server sends only that arm (`forge-session.ts:2628`). Only tier-b.test.ts:114-235 and envelope.test.ts:45-50 exercise the rest | Narrow `SendYieldUpdateSchema` to `triggerDecision`, drop `applyYieldUpdate` and the snapshot from tier-b, the census and examples, update envelope.test's 19/38 counts, and drop the stale 77-100 history | about −100 non-test (−80 test) | low technically; it breaks forge-wire's "mirror Forge's census" principle | verified (dead); **operator decision** |
| BE-3 | dup | server/src/play/visibility.ts:1306-1325 vs 1331-1349 | `project()` builds the same 14-entry sibling block (stackTargetSpells … journalSeen) for `setGameView` and for `applyDelta` | Both copies read: identical expressions in identical order. The shape is forge-wire's `StateSiblingsSchema` (tier-c.ts:912-926), which both frames already `.extend` | Add one `siblingsSeen(payload)` and spread it in both arms | −18 | low (unit tests pin projection) | verified |
| BE-4 | truth | server/src/play/auto.ts:1108-1110 (TURN_OWNER, STACK_EMPTY, PHASE_LINE); server/src/play/forge-frames.ts:24-29 (`windowMark`) | Forge's priority status block (`Turn:` / `Phase:` / `Stack: Empty`) is parsed by two separate regex sets | Both read: `/^Turn: (\d+)/m`, `/^Phase: (.+)$/m`, `/^Stack: Empty$/m` in forge-frames, with near-identical patterns in auto.ts. forge-wire truths.ts already owns `PRIORITY_PROMPT`/`isPriorityPrompt` for the same message | Add one `priorityStatus(message)` in forge-wire truths.ts beside `PRIORITY_PROMPT`, used by both | about −5 | low | verified |
| BE-5 | dead (docs) | server/src/play/auto.ts:107-150,222-223; packages/forge-wire/src/tier-b.ts:77-100,520,1036; PlayBridge.java:258-271 (FAULT doc lacks `act-throw`),1462,2827,3991,4015,5058,6589,7115,10027; forge-session.ts:1220,3092,3247,3337,3704 | Stale or orphaned docs. auto.ts's "What the next wave must add" cites `PlayBridge.java:1172`, a "23 Tier B methods" census (it is 19) and the deleted `toYieldUpdates`. auto.ts:223 still says `{@link toYieldUpdates} maps it`. Javadocs are stacked above the wrong declaration (e.g. 7115 SeatPlayer's doc sits above DieRoll; 10027 forceDraw's doc sits above Impersonation; 1462 addStackFacts's doc sits above orNull) | auto.ts:18,116 says `toYieldUpdates` was deleted in wave 64 §S. envelope.test.ts:48 pins 19 Tier B methods | Delete the stale sections, re-seat each orphaned doc on its declaration, add `act-throw` to the FAULT list | about −50 | none (comments only; a Java comment edit still changes the bridge digest, so ride with BE-1) | verified |
| BE-6 | dup | PlayBridge.java:9542-9562 (playHeadless) vs 9917-9936 (play); 782-785 vs 830-833 | `play` and `playHeadless` build the same `ready` line and per-seat info (seat/ai/deck/removed). `MatchContext.fail` and `fatal` build the same fatal line | Both pairs read | One `readyLine(match, seats)` and one `fatalLine(...)` | −20 | low | verified |
| BE-7 | dup | server/src/play/visibility.ts:923-926 (`nameOf`); server/src/play/forge-frames.ts:110-118 (`cardName`) | Two "name of a card in a wire object table" helpers | Both read. They differ only in the fallback when a face has an empty name | Keep forge-frames' `cardName`, with the fallback as a parameter | −8 | low | verified |
| BE-8 | dead | server/src/play/match/forge-session.ts (`autoAnswered`, `autoPassed` fields and their `++` sites) | Counters that only tests read | Read only at auto.test.ts:1196,1209,1227. No route, log or stat reads them | Delete; the tests assert the `auto-*` log events instead | −6 | low | verified |
| BE-9 | dup | PlayBridge.java:3623,4289,5465,6864,7048,7078 (SeatGui); 4597,5137 (SeatController variant) | The same prologue, `liveSelf(liveGame())` then `humanOf(mine) instanceof PlayerControllerHuman`, appears 6+2 times | 8 call sites counted | One `liveHuman()` returning the controller or null | −8 | low | verified |
| BE-10 | split | PlayBridge.java (whole file) | A 10,235-line single class whose nested classes already follow real seams (section below) | Map below. `bridgeVersion` (`packages/game-server/src/play/local-jvm.ts:411`) already hashes every sibling `.java`. `javac -sourcepath` (`local-jvm.ts:324-380`) compiles siblings. `layers.json`'s `games/magic/server/**` glob classes new files as magic | Phase A: move the self-contained nested classes to sibling top-level files (mechanical). Phase B: split SeatGui. Prerequisites: `bridgeDigest` hashes all siblings; delete the source-launcher fallback | +300 to +400 (imports and GPL headers); code itself 0 | Phase A low with a bytecode-diff proof; Phase B medium | verified (feasibility); **operator decision** |
| BE-11 | split | server/src/play/match/forge-session.ts | A 3,983-line class: 2,325 code lines, ~80-field SeatState, eight jobs | Map below | `seat-state.ts`, `watcher-channel.ts`, `autopilot.ts`, `window-pairing.ts`, `game-log.ts` (section below) | about +40 | medium (`this.` state is shared across the deciders; typecheck catches every break) | likely |
| BE-12 | dup | server/src/play/visibility.ts:1151-1270 | 13 `*Seen` filters with the same "keep entries whose card ids this viewer has seen" shape. `tokensSeen`'s declared return type wrongly includes `cantBlock?` | All 13 read; each is `(x) => x === undefined ? {} : { key: filter(x) }` over a card-id field | Table-driven: `seenBy(key, idsOf)` × 13 | about −25 | low | likely |
| BE-13 | dup | forge-session.ts:3353-3398 (`maybeConfirm*` ×3); `command({t:'act', … selectButtonOk})` ×7 | Three deciders share gate → log `auto-confirmed` → press OK. The OK act literal is built seven times | All read | `pressOk(s, why)` | −6 | low | verified |
| BE-14 | param | PlayBridge.java:519-523 (`SeatGui.field`) used by top-level statics 2632,2634,2738,2759,2795; reflection sites 1611,2423,2432,2441,2846-2849,4521,7723,9254,9352 | 50 `ReflectiveOperationException` sites read 27 distinct private Forge fields (most often `InputPayMana.manaCost` ×4, `InputSelectTargets.sa` ×4, `InputConfirm.sa` ×3) into a fork we own | Counted with `grep -oE 'field\(…\)'`; `forge/` HEAD af9c446d044 is the fork | Move `field` to a util now (needed for BE-10 anyway). Later, add public accessors in the fork for the top fields and delete the reflection with its silent-degrade catches | −40 to −80 once the fork has accessors | medium (jar pin) | likely; **operator decision** |
| BE-15 | truth | server/src/play/auto.ts:1211 (`readPromptFacts`) | phase, myTurn and stackEmpty are read from the prompt prose, while the seat's projector already holds `phase()`, `activePlayer()` and the stack | Both sources read; it is not known whether they ever disagree at decision time (the prompt can lead the delta) | Measure agreement in the match logs before replacing the prose | unknown | medium | suspect |

## BE-1: the dead one-match modes

`main` (9420-9485) has three arms. `--host` (9425-9437) is the only live one. The other two, the `--spare` arm (9441-9465)
and the `args.length == 1` cold start (9466-9471), plus their shared tail (9476-9484), exist for the per-match JVMs that
many-matches-per-JVM replaced on 2026-10-27 (17d639719, see PL-15). Removing them takes these with them:

- `hostMode` (20 occurrences) and its stale javadoc 223-231.
- `readConfig` 446-449 and `bootServerOrExit` 9605-9614.
- The one-match halt in `uncaught` 391-394, and in `MatchContext.fail` 782-785 and `fatal` 830-833.
- `startMatch`'s `Callable<Booted>` and its two `if (hostMode)` checks.
- `play`'s private stdin reader 9956-9960.
- The usage string in main's javadoc 9400-9418.

Land it with BE-5 and BE-6, because any bridge edit reruns every Forge suite (`scripts/ci/select-forge-tests.ts:158,1238`).
Three bridge edits should cost one full run, not three.

## BE-2: YieldUpdate is modelled for a direction nobody uses

`tier-b.ts` mirrors Forge's whole yield model: twelve `YieldUpdate` arms, the snapshot, and both the server→client
`applyYieldUpdate` and the client→server `sendYieldUpdate`. Cardtable runs its own autopilot (auto.ts) instead of Forge's
yields. The single yield fact that crosses the wire is the trigger decision. The census principle is deliberate (envelope.test
"16 + 19 + 3 = 38"), so this needs an operator ruling. The choices:

- (a) Keep the census and leave this as is.
- (b) Narrow it to what the bridge carries, with the census tests counting "what we carry".

Option (b) also removes the never-sent `requestResync`/`nextGameDecision` question below.

## BE-10: the PlayBridge split

**Map (nested classes and their jobs):**

| lines | piece | size |
| --- | --- | ---: |
| 1-441 | statics, process plumbing: GSON, MATCHES, FAULT, CutoffWatch 323-353, `emit`/`line`/`fatal`/`dropped` | 441 |
| 442-981 | MatchContext 466-884, deck parsing, `forgeCardName` (PoolService.java uses it), `randomPrecon` ×2 | 540 |
| 982-1219 | JSON encoding: `ref`/`refs`/`str`/`zones`/`delayedReveal`/`tagged`/`encode` | 238 |
| 1220-2817 | board facts: object table, stack text/targets, printed types/PT, block facts, ConditionsOn 1834-2447 (614), KeywordGrants 2494-2578, token sources, waiting effects, pending triggers, `packetJson` | 1598 |
| 2818-2928 | CostSteps 2835-2904, PendingAsk | 111 |
| 2929-7106 | SeatGui (186 methods, 2,779 body lines): transport 2929-3316 · Tier C state 3317-3521 · Tier A/B notifies and offer facts 3522-5228 · the 15 asks 5229-6803 · no-op overrides 6804-6825 · acts 6826-7106 | 4178 |
| 7107-7268 | DieRoll, CoinFlip, SeatPlayer | 162 |
| 7269-7941 | SeatController (39 methods): cost decisions, the act gate and applied-act echo, actionable/held-back cards | 673 |
| 7979-9385 | BridgeGui: `hostMatch` 8070-8189, EffectJournal 8214-8417, CombatSync, TurnSnapshot, Rewound, GameLogForward 8606-9217 (612), ModeCounts, `resyncSeats`, `refreshActionable`, empty IGuiBase stubs | 1407 |
| 9386-9807 | main and boot, MatchRandom, RiggedCoinToss | 422 |
| 9808-10235 | `startMatch`, `play`, `endGame` 9984, Impersonation, `forceDraw`, `watchForGameOver`, `readCommands`, `handle`, `probe` | 428 |

**Proposed files.** All are top-level classes in the same unnamed package, each with the GPL header.

| file | takes | about |
| --- | --- | ---: |
| `PlayBridge.java` | statics, main/boot, the command loop, `startMatch`/`play` | 1,200 (after BE-1) |
| `MatchContext.java` | MatchContext, MatchFailed, SeatConfig, deck parsing, `forgeCardName` (update PoolService's one call) | 560 |
| `BridgeJson.java` | encoding statics 982-1219 plus `field` (BE-14) | 260 |
| `BoardFacts.java` | 1220-2817 minus ConditionsOn and KeywordGrants | 900 |
| `ConditionsOn.java`, `KeywordGrants.java` | as named | 614, 85 |
| `Recording.java` | EffectJournal, TurnSnapshot, Rewound, CombatSync, ModeCounts | 420 |
| `GameLogForward.java` | as named | 612 |
| `SeatController.java` | SeatController, CastCostDecision, CostSteps, PendingAsk | 790 |
| `BridgeGui.java` | BridgeGui with `hostMatch`, `resyncSeats`, `refreshActionable` | 420 |
| `MatchEnd.java` | `endGame`, `forceDraw`, `watchForGameOver`, Impersonation | 250 |
| `Chance.java` | DieRoll, CoinFlip, MatchRandom, RiggedCoinToss | 240 |
| `SeatGui.java` (phase B) | split into a chain, `SeatGuiFrames` (transport and state, ~600) → `SeatGuiOffers` (notifies and offer facts, ~1,700) → `SeatGui` (asks and acts, ~1,900), or hoist its 47 static helpers (480 lines) into `PromptFacts.java` | 4,178 across 2 to 4 files |

**What makes Phase A mechanical:**

- Every moved class is already a `static` nested class. None captures `PlayBridge` instance state; the file has none.
- Stack-frame inspection matches only Forge class names, so renaming `PlayBridge$X` to `X` is invisible to it.
- TS references to `PlayBridge.SeatGui.*` are in comments only.

**Proof.** Compile before and after, run `javap -p -c` on every class, normalise `PlayBridge$X` to `X` and the newly
qualified static calls, then diff. An empty diff plus one `full=true` forge.yml run on the claws proves it. That is one
full Forge run for the whole of Phase A if it lands as one commit.

**Costs to accept:**

1. Unqualified PlayBridge static uses must be qualified (`PlayBridge.ref(...)`), because nothing can be imported from the
   unnamed package. Counts: SeatGui ≈190, SeatController ≈40, MatchContext 18, ConditionsOn 16, BridgeGui ≈16, DieRoll 8,
   GameLogForward 2, and EffectJournal, KeywordGrants and CostSteps 0. The alternative is to move them into a named package,
   which is a bigger change.
2. About 8 `private` members become package-private: SeatGui's `field`, `couldAttackBeforeAttacks`, `tapsOneOf`,
   `sourceName`, and SeatController's `handTappers`, `unaffordable`, `decidingCostOf`, `lastActionable`.
3. Each file repeats a subset of the 135 imports, plus a header. Net about +300 to +400 lines.
4. `bridgeDigest` (`server/src/play/recording/recorder.ts:77-80`) hashes PlayBridge.java alone. It must hash every sibling,
   or recordings stop noticing bridge changes. Its callers are rebuild.ts:125 and plugins/recordings.ts:40, and the
   `bridgeSource` config would become a directory.
5. The single-file source-launcher fallback (`local-jvm.ts:325`, JEP 330) cannot run a multi-file bridge. PoolService
   already needs javac, and D14 guarantees javac fleet-wide, so the fallback should be deleted (a further negative line
   count) rather than kept.
6. Blame continuity. The file changed 26 times since 2026-11-01, so in-flight lanes will conflict. Take a claim on
   `server/src/play/bridge/**` and land it in a quiet window.
7. `packRuntime` (`packages/game-server/src/play/remote/artifacts.ts:89-94`) packs the compiled classes directory, so
   more classes need no change there.

**Safe now:** Phase A, file by file, in this order: Chance, MatchContext, ConditionsOn and KeywordGrants, GameLogForward
and Recording, BridgeJson, BoardFacts, SeatController, BridgeGui, MatchEnd. Each is a cut-and-paste plus qualification, with
zero logic change. **Not mechanical:** Phase B. SeatGui's fields are touched from all five of its sections, so a chain needs
`protected` state and a reviewer's eye. Do it only once Phase A has settled.

## BE-11: the forge-session split

Map:

- 140-198: trace gists.
- 206-628: SeatState (~80 fields).
- 704-882: constructor.
- 937-1311: act watch and snapshot/identities/waitingOn.
- 1400-1677: `fromClient`, `resendPending`, `probe`, `live`.
- 1678-1933: send/emit, the look hold, coin toss, `sendState`, watchers.
- 1934-2220: `onFrame`.
- 2221-2588: window pairing, stuck windows, held clicks, offers.
- 2589-2763: the wave 19 policy setters.
- 2764-2892: game log.
- 2893-2905: undo.
- 2908-3021: notes and gates.
- 3022-3450: the auto deciders.
- 3459-3770: payment, `openView`, asks, reveals.
- 3771-3862: lifecycle.
- 3863-3974: `onLine`.

Proposed files:

- `seat-state.ts`: SeatState and the constructor's seat factory (~550).
- The trace gists move to forge-frames.ts.
- `watcher-channel.ts`: a class owning `watcher`, `watcherGate`, `toWatchers`/`tellWatchers`/`releaseWatcherLog`/`closeWatcherReveal` (~250).
- `autopilot.ts`: the policy setters and deciders 2589-3450 as functions over `(session, s)` (~860).
- `window-pairing.ts` (~370) and `game-log.ts` (~130).

Behaviour is pinned by match.test.ts and auto.test.ts, and tsc catches every broken reference. The cost is about +40 lines
of signatures and imports. This is a TS-only change, so no Forge rerun is needed unless a jvm spec imports a moved name
(grep first).

## Covered elsewhere (not re-reported)

- MS-19/20/21 (CHECKED_ACTS, WINDOW_FRAMES, STALE_ACT, PRIORITY_PROMPT, applyPacket in truths.ts): landed.
- MS-14 (`decideStop` moved to auto.testing.ts): landed.
- PF-5 (zonesNow caching): landed.
- MP-3 (the events/ dir): gone.
- PL-15 is the TS half of BE-1 (run dirs, legacyPid). BE-1 is the Java half and is new.
- MS-7 (tally) and MS-36: not touched here.
- MS-1 (recordings): BE-10's digest point is new; the rest is covered.
- TRACE_STOPS/TRACE_FRAMES sharing `MAGIC_CONFIG.playProbe`: known, from the first sweep.

## Checked and NOT a finding

- **PlayBridge's command set** (reply, abort, act, cancel-payment, rewind, resend-pending, probe, draw, stop; host-level
  start and stop): every one has a TS sender.
- **`probe`:** live (`socket.ts:955`, jvm tests, `e2e/play.spec.ts:1665`).
- **Lines the bridge emits:** every one is in `LINE_TYPES` (`host.ts:419`) or is alive/cutoff/warm/stopped, and every one
  has a case in `forge-session.ts` `onLine` 3863-3974.
- **The act arms in `act()` 6934-6999:** all have senders except `requestResync` and `nextGameDecision`, which appear only
  in examples.ts:265-266, the tier-a schemas 355-367 and match.test.ts:1424. They are Forge census members, so they stand
  or fall with BE-2's ruling.
- **SeatController's `undoLastAction`/`alphaStrike` overrides:** reachable through Forge's own controller paths
  (`PlayerControllerHuman.java:3032`, `InputProxy.java:165`), not only the desktop UI.
- **FAULT kinds** (game-throw, oom, match-throw, slow-view, slow-scan, slow-apply, life-throw, act-throw): each is used by a
  jvm test.
- **Unreferenced Java methods:** none outside `@Subscribe`/`@Override` callbacks.
- **The empty `IGuiBase` stubs** (BridgeGui 9363-9384) and the no-op `IGuiGame` overrides (6804-6825): interface
  obligations, not dead code.
- **Textual duplication in PlayBridge** beyond BE-6 and BE-9: negligible.
- **`takeBack` in forge-session:** used through the `GameSession` interface (`shell.ts:649,742`).
- **`INPUT_ACTS` (forge-frames.ts:72) vs `CHECKED_ACTS`:** different on purpose (server-side input acts vs bridge-checked
  acts).
- **`EVERY_PRIORITY_POLICY`, `STRICT_PAYMENT_POLICY`, `FULL_CONTROL_POLICY`:** live (`NAMED_STOP_POLICIES`, socket's
  `forge:stop-preference`). The `'arena'` alias is just a name.
- **visibility.ts exports with no production importer** (`cardVisibility`, `Visibility`, `CarriedKnowledge`): used inside
  the file and by its tests. Not worth an export trim.
- **`withArt` and `WireObj`:** used by `ui/src/play/art.testing.ts:12`.
- **auto.ts's `fewestManaToPay` and `isStopPhase`:** exported only for tests but used inside the file. Not dead.
- **The precon loaders (`randomPrecon` ×2):** an overload pair (the directory listing and the seeded sort), not a duplicate.

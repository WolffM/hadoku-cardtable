# large-server (LS): refactor findings (sweep III, 6e4b63310)

**Scope.** This scan covers four groups of files:
- every non-generated, non-test file over 1,000 lines outside `games/magic/ui` (19 files, `big-files.txt`);
- the seven `*.generated.ts` files;
- the seven server test files over 2,000 lines, read for CI time and fixture reuse only.

It was read-only, in `.claude/worktrees/refactor-scan-3`. Nothing was built, run or edited.

**How it was done.** Three forks did the first read of the Java/forge-wire/scenario slice, the platform/socket/draft slice and the generated/catalog/scripts/tests slice. I re-read the headline claim of every row before it went in. A row marked "fork" was re-read only at its key line.

**Path shorthands** used in the tables:

| prefix | means |
| --- | --- |
| `server/` | `games/magic/server/src/` |
| `bridge/` | `server/play/bridge/` |
| `gs/` | `packages/game-server/src/` |
| `deck/` | `games/magic/packages/deck/src/` |
| `carddata/` | `games/magic/packages/carddata/src/` |

**Comment / blank / code lines per file** (comment = `//`, `/*`, `*` lines):

| file | total | comment | code |
| --- | ---: | ---: | ---: |
| server/room/lobby.ts | 2,620 | 935 | 1,534 |
| server/http/routes.ts | 2,350 | 952 | 1,276 |
| server/play/auto.ts | 1,764 | **1,103** | **577** |
| server/play/match/forge-session.ts | 1,661 | 438 | 1,126 |
| server/play/socket.ts | 1,539 | 591 | 868 |
| server/room/draftRooms.ts | 1,508 | 713 | 712 |
| server/play/visibility.ts | 1,354 | 468 | 805 |
| gs/play/placement/coordinator.ts | 1,295 | 228 | 987 |
| gs/room/lobby.ts | 1,261 | 316 | 846 |
| gs/play/host.ts | 1,215 | 309 | 837 |
| bridge/SeatGuiOffers.java | 1,625 | 561 | 998 |
| bridge/BridgeGui.java | 1,495 | 456 | 952 |
| bridge/PlayBridge.java | 1,450 | 455 | 894 |
| bridge/SeatGui.java | 1,414 | 340 | 1,018 |
| forge-wire/src/tier-b.ts | 1,093 | 573 | — |
| server/play/scenario.ts (testSupport) | 1,074 | 342 | — |
| scripts/stress/src/ForgeScale.java | 1,056 | 98 | — |
| deck/library/catalog.ts | 3,054 | 157 | — |
| scripts/ci/select-forge-tests.ts | 1,427 | — | — |
| e2e/play/board.ts (e2e driver) | 1,406 | — | — |

The jscpd report (a2cc9c098) has **no clone** inside any of these source files. One exception is scenario.ts, whose clones are with jar suites (LS-4). Their duplication is structural, not textual.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
| --- | --- | --- | --- | --- | --- | ---: | --- | --- |
| LS-1 | dup / shape | carddata/formats/{legacy,vintage,modern}-history.generated.ts (73,535 + 71,254 + 13,106 lines, 2.65 MB); carddata/formats/gen-format-history.ts:139 | Each row repeats the whole legal-set, banned and restricted lists, one string per line. About 99 % of the 157,895 lines repeat the row before. **Nothing loads them at runtime**, server or browser | (1) Entries stored vs as deltas: legacy 69,918 vs 683, vintage 67,133 vs 704, modern 11,921 vs 211 (fork, by a python read). (2) Production importers of `@hadoku/carddata/formats` are type-only: `packages/shared/src/room-modes.ts:22`, `deck/library/catalog.ts:45`. (3) carddata's `.` entry does not re-export `formats`. (4) Value importers are three hand-run tools (`build-pool-fixture.ts:56`, `build-tournament-library.ts:70`, `validate-library.ts:63`) and tests | Generator writes each row as a delta (`setsAdded/Removed`, `bannedAdded/Removed`, `restrictedAdded/Removed`), with `effective`/`name`/`source` kept per row. `legacy.ts`/`vintage.ts`/`modern.ts` fold the deltas on first use into the same `*_HISTORY` type. The generator asserts fold(delta) == parse at write time. Standard (3,367) stays | ≈ −149,000 generated (≈ 2.4 MB of TS no longer typechecked or vitest-transformed) | low: only tools and tests read them | verified (readers, counts); likely (exact net) |
| LS-2 | generic | server/play/socket.ts:411-455 (`keepLast`, `perSecond`), 952-1032 (identity, one controller per seat), 1064-1104 (join/claim/takeover/same-tab), 1215-1240 (`onSeated`), 1449-1473 (disconnect); server/play/per-match.ts:1-19; vs gs/play/relay-socket.ts:242-325 | **Two seat-socket implementations.** Magic's has ONE controlling socket per seat, the newest; the older is told `elsewhere`; the same tab rejoins. The platform relay keeps a `Set<Socket>` per seat (relay-socket.ts:274-276), and any socket of a seat may send (:287-306). Bomberman therefore breaks the operator's one-controller rule, quoted at socket.ts:973-984 (2026-09-30, 2026-11-05) | Both read. Magic bits to cut out of the ≈220 generic lines: the c2s Forge envelope, placement-on-selectCard, the `forge:*` preference events, `offeredToOthers` | `gs/play/seat-sockets.ts`: controller per seat, tab rejoin, watcher fallback, `onSeated`, `keepLast`/`perSecond`, per-match keyed maps, disconnect. Magic's socket.ts and relay-socket.ts both use it | ≈ −40 to −60, and ≈ 220 lines cross to platform (MIT) | medium | likely. **Operator decision:** bomberman seats become one-controller (behaviour change) |
| LS-3 | split | server/http/routes.ts (2,350; `attachTables` is one 1,705-line closure 646-2350) | BR-23's four seams are all still there. Precedent for the shape: `http/table-actions.ts` (`attachTableActions(api, deps)`) and `http/gauntlet.ts` were already cut this way | Map below. BR-5 and BR-4 landed (w146), so `TablesRooms` is a `Pick<Lobby>` and `refuse()` is used 42 times; the closure state is now just `rooms, library, log, deps, context, gauntlets, random` | `http/table-library.ts` (/formats /decks /legal /check, 668-757, ≈95) · `http/table-state.ts` (module helpers 412-645, ≈235, pure move) · `http/table-hooks.ts` (magicHooks + bot-deck helpers 816-995, ≈180) · `http/table-start.ts` (play gate, `startFromRoom` 1856-2151 is one 296-line function, 1816-2225, ≈410). routes.ts keeps ≈1,430 | ≈ +40 (ctx) | low-med: 46 commits touched lobby.ts + routes.ts since 11-20, so take a claim | verified (seams) |
| LS-4 | dup (test kit, diverged) | server/play/scenario.ts:707-743; recording/rebuild.jvm.test.ts:216-255; auto.jvm.test.ts:352-393, 681-722, 1062-1103; socket-thoughtseize.jvm.test.ts:72-113 | The "answer any ask with its default" switch (confirm→true, option→0, input→'0', getChoices first, … assignGenericAmount→[]) is written **six times**. **The copies have diverged:** `order` replies from `sourceChoices` in scenario.ts:736 and socket-thoughtseize:97, but from `destChoices` in rebuild.jvm:249 and auto.jvm:377,706,1087 | All six read (same 13 arms). tier-b.ts:862-863 has both fields; the ordered list is the source items | One `defaultReply(frame)` exported from scenario.ts (testSupport); the five suites call it. Settle `order` on one field with a jar case | ≈ −190 test | low (jar suites) | verified |
| LS-5 | dead (docs) / truth | play/auto.ts (1,103 comment lines of 1,764; 708 in blocks citing a wave, date, §, "the operator", AF or item); routes.ts 260 of 952; lobby.ts 213 of 935; socket.ts 250 of 591; draftRooms.ts 212 of 713; visibility.ts 223 of 468; tier-b.ts 204 of 573; gs host.ts 130 / coordinator.ts 82 / lobby.ts 73 | CS-9's rule (comments state the present-tense reason; history lives in git) was applied to the sheets, LiveBoard.tsx/match.ts (w155/w157, guarded by `games/magic/ui/src/code-history.test.ts`) and the bridge (w158 B). It was **never applied to the server's large TS files**. auto.ts is the extreme: `StopPolicy` 182-449 is 268 lines with 22 code lines, and 11 cites say `match.ts` for code now in `match/autopilot.ts`/`seat-state.ts` (e.g. auto.ts:32-33, 82, 438, 1510 `match.ts`'s `openAsk`, which is `autopilot.openAsk`) | Counted by a block scan (marker regex); the `match.ts` cites by grep | A lane per file group rewrites the comments; add the files to `code-history.test.ts`'s `FILES` (it reads any `.ts` path) | ≈ −400 (calibrated on w157 C −61/410 and w158 B −22/138 rewritten lines) | none (comments only); a bridge-free change reruns no Forge suite | verified (counts); likely (net) |
| LS-6 | dead (exports) | deck/library/catalog.ts:144-2906 (92 `export const POWER_SUMMER_*`/`TOURNAMENT_*`), 2907-3003 (`LIBRARY` re-lists all 92) | After BR-3, 90 eras are `powerSummer(...)` calls, each bound to an exported name that nothing imports | `git grep -w` on the names outside catalog.ts: no TS importer (library.test.ts:136 declares its own local `POWER_SUMMER_2008`). The only reader is `catalog_sync.py:16`'s BLOCK regex, keyed on the names | `LIBRARY = [powerSummer(...), …]` inline; key catalog_sync.py on `powerSummer('<fam>', <year>, {` | ≈ −95 (92 knip exports go) | low (catalog-ids.test pins every id) | verified |
| LS-7 | shape | deck/library/deck-costs.generated.ts (4,842 lines / 156 KB), deck-styles.generated.ts (1,928 / 113 KB); apps/ui/chunks.ts:5 | About 270 KB of data source rides in the main game chunk. chunks.ts's DATA group gives `/src/draft/*.json` their own chunk, but not these two | Browser importers: LibraryScreen.tsx:40, deckChooser.tsx:21, deckArt.ts:28, libraryPeek.ts:23, gauntlet/decks.ts:7 (fork). The server already holds both tables (routes.ts:167, socket.ts:127) | (a) Emit JSON and add both to DATA (cached apart from code); or (b) `/api/tables/decks` carries each deck's colours/style/costs and the browser drops both tables | (a) 0 / (b) ≥ −50 | low / medium (wire change) | likely |
| LS-8 | split | bridge/BridgeGui.java:716-1348 (`GameLogForward`, 633), 325-544 (`EffectJournal`, 220) | The GUI-host class holds Forge's game-log translator and the effect journal; neither is GUI | Class lines read. Outside BridgeGui, code refs are only MatchContext.java:174, :288 and SeatGuiFrames.java:92 (fork) | `GameLogForward.java`, `EffectJournal.java`; BridgeGui ≈ 640. Same whole-class move w149 proved with javap | ≈ +70 (headers) | low; one full Forge run | verified (map); likely (refs) |
| LS-9 | paths (bug) | scripts/draft/gen-cube-rankings.ts:21 | `OUT` is `<repo>/packages/draft/src/cube-rankings.generated.ts`. That directory has not existed since 6f0c583ce (2026-11-12) moved draft to `games/magic/packages/draft`, so a re-run fails with ENOENT. The header at :2 was moved; OUT was not | Read :21; `ls packages` has no `draft`; no test runs the script | `resolve(REPO, 'games', 'magic', 'packages', 'draft', 'src', …)` | 0 | none | verified |
| LS-10 | split / paths | scripts/ci/select-forge-tests.ts:240 (EVERYTHING), :231 (module-level `run-all.txt` read); games/magic/ui/src/css-ownership.test.ts:43 | BR-29, still open, plus two new facts. (1) A UI unit test imports `GUARDS` from the whole selector, loading the import graph and the run-all read. (2) EVERYTHING lists `^scripts\/ci\/select-forge-tests\.ts$`, so any split must widen it to `scripts/ci/selector/` or a selector edit stops running everything | Read :236-242 and css-ownership.test.ts:43 | BR-29's cut (repo / keys / reach / rules+CLI), `guards.ts` first (css-ownership imports only it), and the EVERYTHING pattern in the same commit | ≈ +30 | low (select-forge-tests.test replays) | verified |
| LS-11 | truth (doc) | routes.ts:342 (`play/match.ts:3497`; the file has 837 lines); match/forge-session.ts:529, 583, 594 (`./each-type.ts`, `./arrange.ts`, `./modes.ts`, which are `../` since BE-11); auto.ts ×11 `match.ts`; draftRooms.ts:780 (`draftRestore.test.ts`, which does not exist) | Stale file and line cites in large server files. w158 B's stale-cite guard (`bridge-source.test.ts`) covers bridge members only | A mechanical scan of backticked cites against `git ls-files` and file lengths, over the ten large TS files | Fix the cites, and extend the guard to "a backticked relative path resolves" for `server/**` | ≈ 0 | none | verified |
| LS-12 | dead (exports) | forge-wire/src/index.ts:125-174 | 23 tier-b re-exports have no reader by name, e.g. `TierBMethod`, `UpdateButtonsSchema`, `ConfirmSchema`/`ConfirmReplySchema`, `OrderReplySchema`, `SelectCardSchema`. They are reached through `TIER_B_SERVER_FRAMES`/`TIER_B_REPLIES` | git grep -lw over every tracked file: doc comments only (fork) | Drop the re-export lines. The DC/knip scan should confirm | −23 | none | likely (DC cross-check) |
| LS-13 | test cost | 17 `loadTablesLibrary(REPO_ROOT)` calls in 15 test files, e.g. room/lobby.test.ts:66, room/format-id.test.ts:17 | Each parses all 92 pool JSONs (decks/pools is 77 MB) at import. Those two only read `formats.map(({id, family}))`. Production loads pools lazily (`plugins/library.ts:19`, `{ pools: 'later' }`) | Fork read; the lazy option is real | Tests pass `{ pools: 'later' }`, except tables.test.ts:126 ("no faults") and library-eras' eager-vs-lazy case | 0 lines; ≤ 1 s per file | low | likely |
| LS-14 | dup (test kit) | `OPENING`/`PROBE_AT`/`PROBE_ASK`/`AFTER_PROBE` derived in 6 files (tables.test:272, play/socket.test:43-46, match.test:61-63, parked.test:48, watcher-channel.test:62, window-facts.test:25-28); `waitUntil` ×9 (play/socket.test:232 and room/socket.test:299 byte-identical); 15 local `call()` fetch helpers (tables.test:642, rooms.test:208, …) | BT-6/BT-9 landed; these are what is left | Fork read; match.testing.ts:46 already exports `OPENING` | Export the four probes from match.testing; one `waitUntil` and one `httpCall` beside game-server's `edge-headers.testing.ts` | ≈ −120 test | low | verified (first two); likely (`call`) |
| LS-15 | seam | server/http/routes.ts:1703-1771 (`/tables/rooms/:id/sit`, `/stand`), 1632-1702 (`/ready`); server/room/lobby.ts:1105-1186; vs gs/http/room-core.ts:541-542 (`seats/sit`, `seats/stand`), gs/room/lobby.ts:862, 887-903 | A 1v1 constructed room has **two seat write paths**: Magic's table routes (sit/stand/ready; the UI uses them, magic-room-ui.tsx:1387, 1400, via screens/tables.ts:269-270), and the platform's `seats/*`, which refuse `'not-draft'` for it apart from remove/capacity/bot through `extraSeatTarget` (lobby.ts:815-838). A plain-room game (bomberman) uses only `seats/*` | Read. The Magic table sit carries real rules (Gauntlet hold, deck state, the table lock), so this is not a pure duplicate | NS scan to judge: the 1v1 table's seats become the room's seats (`usesSeats`), its rules become `seatsChanged`/`ready` hooks. With BR-6 decided (the only maker of a second constructed table), `?table=` serves pod tables only | ≈ −100 if done | med-high | suspect |
| LS-16 | dup | ui/src/play/live/jvm-harness.ts:160-169 vs server/play/scenario.ts:349-358 | The same 25 ms `waitUntil`. jvm-harness already imports scenario.ts (:65) | Fork read both | Call scenario's with `() => dumpOnTimeout(dump, label)` | −10 | low | likely |
| LS-17 | dup / perf | server/play/socket.ts:1015-1019 (`enterEpoch`) | BR-19's per-match prefix scans have one more site: an epoch change walks five whole maps (`arrangements, placements, placed, grips, offered`) by `startsWith` | Read 1010-1019 | Same fix as BR-19 (a two-level map, or `perMatch.of(matchId)`) | −6 | low | verified |
| LS-18 | split (optional) | play/auto.ts | After LS-5, 577 code lines in three jobs: stop policy (types and named policies, 162-700), prompt facts (`SeatNotes`, `PromptFacts`, `priorityStatus`, `readPromptFacts`, 817-1245), judgement and answerability (1246-1764) | Map read | `stop-policy.ts`, `prompt-facts.ts`, `auto.ts` (judge, pay, answerability), only once the comments are cut | ≈ +15 | low | likely |
| LS-19 | dead (doc) | server/room/lobby.ts:501-509; gs/room/lobby.ts:66 | Orphaned docs. Lobby's `dropHolds` doc ("Every readiness flag and deck hold…") sits above `entrantUsers` (:510); the platform lobby's `LobbyMember` doc sits above `TESTING_STAND_IN_ID` | Read | Re-seat each | 0 | none | verified |
| LS-20 | dup (small) | draftRooms.ts:1145, 1188, 1204 (`seatOf(...) ?? finishedSeatOf(...)` ×3); e2e/play/board.ts:1228 `pressEnterGame` vs :1378 `pressIntoGame2`; bridge/SeatGuiOffers.java:1529-1544 (`owedInPayment` re-reads `manaCost`/player by reflection beside `paymentCost()`/`paymentPayer()`) | Three small copies | Fork read | `anySeatOf`; merge the two presses with the door gate as an option; the SeatGuiOffers one rides with BE-14 | ≈ −12 | low | likely |

## LS-1: the format histories, and the other generated files

| file | lines / bytes | generator (in repo) | regenerated (commits) | runtime readers | right shape? |
| --- | --- | --- | ---: | --- | --- |
| legacy-history | 73,535 / 1.24 MB | `carddata/formats/gen-format-history.ts --subtype=Legacy` (yes) | 4 | none (tools, tests) | **No.** Deltas, not snapshots (LS-1) |
| vintage-history | 71,254 / 1.18 MB | same, `--subtype=Vintage` | 5 | none | **No** (LS-1) |
| modern-history | 13,106 / 226 KB | same, `--subtype=Modern` | 4 | none | **No** (LS-1) |
| standard-history | 3,367 / 62 KB | same, `--subtype=Standard` | 4 | none | yes (448 deltas vs 1,682 entries is little gain) |
| deck-costs | 4,842 / 156 KB | `deck/library/build-deck-costs.ts` (yes) | 10 | server **and browser** | data in the code chunk (LS-7) |
| deck-styles | 1,928 / 113 KB | `deck/library/build-deck-styles.ts` (yes) | 5 | browser | same (LS-7) |
| cube-rankings | 4,013 / 87 KB | `scripts/draft/gen-cube-rankings.ts` (yes, but **broken**, LS-9) | 2 | server only (`draft/bot.ts:18`), map built lazily | yes |

On JSON versus TS for the histories:
- Since nothing reads them at runtime, "a JSON file read at boot" buys nothing.
- What they cost is typecheck, vitest transform and git diff noise. Each regeneration rewrites tens of thousands of lines, four or five times so far.
- A delta form is the fix that removes the bulk. A plain one-array-per-line form is the fallback: same bytes, about −150k lines.
- Committed outputs also name pre-move paths: `carddata/formats/standard-pool.json:2,5` and the `$comment`/`command` of the 92 `decks/pools/*.generated.json`. Fix those on the next regeneration; they are not worth a commit alone.

## LS-2: one seat-socket for every game

What a second game copies or lacks without this:
- one controller per seat (a second tab of the same player otherwise acts too);
- same-tab rejoin after a cut socket;
- the per-match "what a joiner missed" maps with `keepLast`'s cap;
- `onSeated`'s gate (seated, controlling, parsed).

The relay already has its own join/watch/disconnect, so the merge is a net delete, and it moves the mechanism to MIT `gs/`. The Magic remainder is socket.ts's Forge envelope, the `forge:*` preference events and the placement relays.

This changes bomberman's behaviour (a second socket of a seated player stops being able to send), so it needs the operator's ruling. Cross-reference NS (networking at the capability level).

## LS-3: the routes.ts map

| lines | piece |
| --- | --- |
| 1-163 | header (route list 11-23 restates `apps/server/src/route-table.json`) and 49 imports |
| 214-411 | types: `TablesRooms`, `TablesMatches`, `TablesDeps`, `TablesHandle`, `GameOverMatch` |
| 412-645 | module helpers: `draftPoolForMember`, deck and player state, body parsers, `playersOf`, `relayAvatarToMatch` |
| 646-815 | closure setup, the library routes 668-757, `param`/avatar 758-782, `attachGauntlet` 783-815 |
| 816-995 | deck verdicts and bot decks, `magicHooks` 893-993 |
| 996-1553 | table helpers: `tableFor`, `resolveTable`, `answerTable`, `recordGame`, `endTableMatch`, `liveMatchId`, `tableView`, deals, random pools, sideboard checks |
| 1554-1815 | table routes: GET room, my-deck, PUT deck, ready, sit, stand, add/remove table (BR-6) |
| 1816-2225 | the play gate: `seatPlayers`, `startFromRoom` 1856-2151, `artPinSeatsOf`, POST /matches |
| 2226-2350 | the returned handle |

Two more points:
- BR-9 is still open. The PUT deck/ready/sit/stand routes open with the same 8-line sequence (tableFor → wrongGameType → parse → resolveTable → live-match 409; `'the match has already started'` ×4 at 1586, 1644, 1712, 1751). The two table routes 1772-1814 inline `tableFor`.
- BR-6 (operator) still stands: no UI caller. The only non-unit caller is e2e/w71-boards.spec.ts:135. Deleting it removes ≈ −110 (lobby.ts 1923-1981, routes.ts 1772-1814, 2 result types, 2 route-table rows).

## File-level maps and splits for the rest

### server/room/lobby.ts (2,620)

**Map:**

| lines | piece |
| --- | --- |
| 1-118 | header, 26 imports |
| 119-293 | view and result types, idle constants |
| 294-342 | `OpenLobbyOptions` |
| 343-407 | view part, `WATCHPARTY_ROOM`, `MAGIC_ROOM_BUSY` |
| 409-509 | the codec halves `storedMagicGame`/`restoredGame` (BR-8, open) |
| 510-624 | hold, lock and Gauntlet helpers |
| 628-997 | class: ctor/open, the `#magicType` hooks 710-872, `#newMagicGame`, plan checks |
| 998-1104 | match index, `seatMark`, `#carryPlayers` |
| 1105-1243 | seats, ready, table match |
| 1244-1550 | results: record, abandon, drop, award, pick timer, replay, forfeit, dq, endAfterRound, resets |
| 1551-1796 | pod rounds: finish, advance, bot games, `#pairRound`, `#newPodTable` |
| 1797-1922 | series settle |
| 1923-1981 | add/remove table |
| 1982-2151 | startDraft, split, lock |
| 2152-2241 | setGameType/Format/Mode |
| 2242-2280 | archive |
| 2281-2392 | hooks, departed, Gauntlet state |
| 2393-2617 | pod deal, plan, playPod, nextDeck, deck edits |

**Split:** BR-25(c)'s `room/pod-rounds.ts` (1551-1796 + 1982-2151 + 2242-2280 + 2393-2617, ≈ 720) over a `PodHost`. BR-8's codec halves go to lobby-codec.ts (−45). lobby.ts ends near 1,800.

The tournament round driver is the generic part, but it is welded to Magic's tables, series and AI entrants. It goes with GS-8's relicensing ruling (Swiss pairing), so it is not proposed here.

### server/play/match/forge-session.ts (1,661)

BE-11 landed (880fdac29: seat-state, watcher-channel, autopilot, window-pairing, game-log).

**Map:**

| lines | piece |
| --- | --- |
| 80-132 | constants |
| 133-199 | class fields and ctor |
| 200-339 | act watch (`command`, `armActWatch`, `resendWindow`, `endClick`) |
| 340-468 | snapshots, roster, resend |
| 469-671 | `fromClient` (act/reply/abort) |
| 672-748 | probe, live, ai |
| 749-930 | send/emit, look hold, `sendState`, watchers |
| 931-1200 | `onFrame` |
| 1201-1238 | frames ring |
| 1239-1313 | policy setters (four one-line delegations to `autopilot`, the session's public surface for socket.ts:1281-1327) |
| 1314-1447 | openView, asks, reveals |
| 1448-1539 | lifecycle |
| 1540-1652 | `onLine` |

**Optional next cut:** `seat-input.ts` (act watch + `fromClient`, ≈ 340) leaves ≈ 1,320. It is low value, so do it only with a lane in the file.

### server/play/visibility.ts (1,354)

BE-3, BE-12 and BE-4 landed (w146 D: `siblingRules` table at :1132, `priorityStatus` in auto.ts:1080).

**Map:**

| lines | piece |
| --- | --- |
| 1-223 | header |
| 224-339 | wire types, zone tables |
| 340-357 | fold |
| 358-547 | the visibility rule, redaction, art |
| 548-634 | `SeatProjector` |
| 635-1354 | the `createProjector` closure (knowledge 672-943, looks 944-1040, projection 1041-1209, API 1210-1354) |

**No split:** the closure's state is shared across all four parts. Not generic: per-recipient projection is a generic idea, but this is Forge's `canBeShownTo` over Forge's wire.

One leftover of BE-4: scenario.ts:877, 932, 1056 still test `/^Stack: Empty$/m` by hand instead of calling `priorityStatus(msg).stack`. That is 3 sites in testSupport, 0 net, so it is noted, not a row.

### server/play/socket.ts (1,539)

**Map:**

| lines | piece |
| --- | --- |
| 1-150 | header |
| 151-332 | deps, types |
| 333-455 | helpers |
| 456-577 | seat names, `parseStartBody` (Magic) |
| 578-621 | stop-policy env |
| 623-747 | setup |
| 748-946 | `/play` HTTP: POST /matches and GET deck are Magic's; queue and report are generic |
| 948-1473 | socket: identity, controller, join/claim, `onSeated`, `forge:*` events 1241-1335, relays 1336-1447, disconnect |
| 1475-1539 | adoption |

**Split:** BR-26 (`start-body.ts` ≈ 120, `stop-policy-env.ts` ≈ 45, `play-routes.ts` ≈ 200), plus LS-2's generic seat-socket. socket.ts ends near 900.

### server/room/draftRooms.ts (1,508)

**Map:**

| lines | piece |
| --- | --- |
| 1-204 | header |
| 205-576 | types, params |
| 577-687 | sync IO, presence key, people scrub, index |
| 688-1099 | `createDraftRooms` facade (codec, registry, grace drain, restore/unload/load) |
| 1100-1247 | reseat, views, notes, bot pool |
| 1248-1472 | seat lifecycle |
| 1473-1508 | built decks |

**Split:** BR-27 (`draft-seats.ts` ≈ 225, `draft-views.ts` ≈ 165, `draft-persist.ts` ≈ 90; the facade keeps ≈ 1,030).

The held-seat-through-a-grace part (≈ 90 code lines, 1330-1467) is generic but has no second caller. Leave it until a game needs it.

### gs/play/host.ts (1,215), the Forge JVM pool (platform, Forge-shaped)

**Map:**

| lines | piece |
| --- | --- |
| 135-253 | record, constants, paths |
| 255-362 | types |
| 395-512 | persistence/streams |
| 515-665 | boot, liveness, line routing |
| 667-849 | endings, refill, start/stop |
| 850-1035 | placement face, factory |
| 1036-1160 | re-attach |
| 1160-1215 | going down |

**Split:** navigation only: `jvm-record.ts` (≈ 120, pure) and `match-stream.ts` (≈ 120), net +15. BR-10 is open.

### gs/play/placement/coordinator.ts (1,295)

**Map:**

| lines | piece |
| --- | --- |
| 1-118 | header, constants |
| 121-312 | types (Draftbot* is Magic vocabulary in the platform, GS-12) |
| 314-367 | canary, set-aside sweep |
| 369-690 | closure: pools, bars, cutoffs, slices, contract audit |
| 691-939 | matches and failover |
| 940-1151 | hosts, backstop, poll |
| 1152-1295 | face |

**Split:** `contract-watch.ts` (625-680 + state 400-406; BR-30's separable half; `askSlices` is not separable), `placement-types.ts` (≈ 190). Net +15.

### gs/room/lobby.ts (1,261)

BR-28 landed (`room/room-type.ts`). The seat ops 831-1075 already go through `#seatRoom`/`#seatOpRoom`.

Only `room-app-codec.ts` (≈ 90) could move: low value, not proposed. GS-11 (`'not-draft'` in 7 result unions, 24 non-test sites across 6 files; `pod-sit`/`pod-stand` events) is open.

### Java

- **PlayBridge.java (1,450):** after w149/w152 it is one job, the JVM process and match lifecycle. Its 7-80-line nested types stay by w149's decision. Moving DieRoll/CoinFlip/MatchRandom/RiggedCoinToss would cost about +140 in headers, so there is no split. Protocol is complete both ways: 10 stdin commands, 26 line types, each with a TS peer.
- **BridgeGui.java:** see LS-8.
- **SeatGuiOffers.java (1,625):**
  - Map: notifies/waits 57-183, prompt parts 184-716, input access 717-790, selectables and offer facts 791-1383, selection/flash 1384-1516, payment readers 1517-1608.
  - An optional fourth link, `SeatGuiPrompt` (184-716), needs 45 privates widened, net +40. Do it only with a lane there.
- **SeatGui.java (1,414):** asks 75-1182, interface no-ops 1183-1273, acts 1274-1414. One job; no split.
- **BE-14** is not landed (w158 A blocked). On today's tree: 50 `ReflectiveOperationException` sites, 43 `field(` calls over 27 private Forge fields, and 11 more direct `getDeclared*` uses.
- **ForgeScale.java (1,056):** live (scripts/stress/run.sh:40,110, soak.sh:46, agent/scale.ts:34-40; ForgeReplay.java calls into it). It is a standalone harness compiled on its own, so there is no split.

### tier-b.ts (1,093) and scenario.ts (1,074, testSupport)

- **tier-b.ts:** BE-2 landed (8a4d29057). It is one job (Tier B schemas), so there is no split. Its exports are LS-12.
- **scenario.ts:**
  - Map: jar gate and JVM pool 1-163, timeout dumps 211-320, types 369-509, `startScenario` 510-842 (333 lines), drivers 843-1074.
  - `startScenario` is named in 127 files, so a split rewrites 100+ jar suites' imports and selects every jar suite. Not proposed.

### catalog.ts, select-forge-tests.ts, e2e/play/board.ts

- **catalog.ts:** BR-3 landed (4,193 → 3,054). What is left is LS-6. A `catalog-model.ts` split (≈ 195) is navigation only.
- **select-forge-tests.ts:**
  - Map: classifiers 1-297, Repo 298-426, import graph 427-515, UI keys 516-704, spec scan 705-827, reach 828-1086, `select` 1087-1390 (304 lines), CLI.
  - BR-15 is open (`versionBumpOnly` :251, :1192; 0 version-only commits since 11-15).
  - BR-29 is open; LS-10 adds the new facts.
- **e2e/play/board.ts:**
  - Map: taps 1-100, reads 101-286, Forge's buttons 287-408, casting 409-1043, rooms, permanents, doors 1215-1385.
  - It has 453 importers, and the selector is declaration-level, so a split buys no precision. Not proposed. One small duplicate is in LS-20.

## Server test files over 2,000 lines (CI time, fixtures)

| file | lines | describes / its | measured s (`scripts/ci/unit-seconds.json`) |
| --- | ---: | --- | ---: |
| play/match.test.ts | 5,972 | 66 / 337 | 5.0 |
| room/lobby.test.ts | 5,308 | 58 / 238 | 4.5 |
| http/tables.test.ts | 4,150 | 19 / 156 | 26.4 (before decb84098) |
| play/auto.test.ts | 3,299 | 34 / 221 | 2.4 |
| http/rooms.test.ts | 3,135 | 39 / 108 | 11.2 |
| play/socket.test.ts | 2,617 | 30 / 107 | 16.5 |
| room/socket.test.ts | 2,083 | 22 / 63 | 12.8 |

- **None is a long pole.** Together they are ≈ 79 s of ≈ 2,438 s over two shards. The poles are UI: LiveBoard.test 342 s, gestures.test 303 s, Board.test 172 s. The heaviest server file is `room/tournament-state-matrix.test.ts` at 130.5 s, which is outside this list. **No split is warranted for CI time.**
- The board's open row says tables.test's era-filter case takes 14–20 s and 139 s under load. **That is already fixed:** decb84098 (w156 C) cut it to one legal pair per era and deck, < 0.3 s; the case is now :215. Close that row and refit `unit-seconds.json` before judging tables.test.
- Fixture reuse: see LS-4, LS-13 and LS-14.

## Checked and NOT a finding

- **The bridge protocol** has no dead command or line. Every stdin command has a TS sender, and every emitted line type has a TS reader.
- **Interface obligations:** the no-op `IGuiGame`/`IGuiBase` overrides (SeatGui 1186-1204, BridgeGui 1489).
- **Live code:** `resyncSeats`/`refreshActionable` (BridgeGui.java:294-295, 705) and `playHeadless` (bot games).
- **BE-6/BE-9 leftovers:**
  - PoolService.java:150-178 keeps its own `line`/`fatal`; it is a separate process with no `match` key, so ≈ 6 lines.
  - SeatGuiOffers.java:378-380 keeps the `liveSelf`/`humanOf` prologue, because it needs `mine` again at :410.
- **ForgeScale's `Counting` vs PlayBridge's `CutoffWatch`:** the same frame parse, but ForgeScale compiles alone against the jar.
- **forge-session's four policy delegations** (1253-1279): the `GameSession` surface socket.ts calls (socket.ts:1281, 1303, 1310, 1327), not wrappers to delete.
- **Test-only exports used inside their own file:**
  - lobby.ts's idle constants and `MIN_DRAFT_TOURNAMENT_PEOPLE` (:2247);
  - routes.ts's `relayAvatarToMatch` (BR-22).
- **Draft rooms:**
  - `withoutPeople` vs `unnamedPeople` (draftRooms 636/647) differ on purpose.
  - `JoinOutcome` (draftRooms) is a different type from the UI's.
- **Generated files that are the right shape:** cube-rankings.generated.ts; casual-formats.generated.ts (small, in the browser on purpose).
- **Generator paths:** build-deck-costs.ts:53, build-deck-styles.ts:43 and gen-format-history.ts:68 resolve the repo root correctly.
- **catalog.ts's helpers** (`slugifyForLibrary`, `eraDirectory`, `deckPath`, `poolFixturePath`, `POOL_FIXTURE_KEYS`, …) all have readers.
- **The socket.io `connect()` helpers** in play/socket.test:181 and room/socket.test:256 are different channels.
- **jscpd:** no clone inside any large server source file.

## Covered already (id, board status on 6e4b63310)

- **Landed:**
  - **Bridge:** BE-1, BE-5, BE-6, BE-9, BE-10 phase A (w149 c2d70e14c); BE-10 A2 and SeatGui to its own file (w152 2cbb32545, 4c2b6e83d); PromptFacts (w154 a9a2c57f3); the SeatGui chain (w156 539dfec63); stale bridge cites (w158 B 7a0f94426).
  - **Engine:** BE-2 (w149 B 8a4d29057); BE-8 and BE-13 (w149 C); BE-3, BE-4 and BE-12 (w146 D); BE-7 and BE-15 (w152); BE-11 (w154 C 880fdac29).
  - **Rooms and routes:** BR-1 and BR-3 (w146 D/C); BR-4 (w146 A `refuse`); BR-5, BR-7, BR-13 and BR-14 (w146 B); BR-2 (28319eceb); BR-24 and BR-25(a) (w147 A); BR-28 (w151 B).
  - **Tests:** BT-6 (w150 B); BT-9 and BT-12 (w156 D).
- **Open, never waved, re-checked as still true:**
  - BR-8 (lobby codec halves, lobby.ts:409-509);
  - BR-9 (routes.ts seat-route prologue ×4, inline `tableFor` ×2);
  - BR-10 (host.ts `Hosted` literal 961-975 vs 1050-1064; let-go ×3);
  - BR-11, restore half only (coordinator.ts:822-832 vs 924-933);
  - BR-16 (socket.ts PLACED 1356-1373 vs `letGo` 1398-1412; `letGo` skips `keepLast`'s 512 cap at 1408-1409);
  - BR-18 (`devIdentity`, socket.ts:631-633);
  - BR-19 (plus LS-17);
  - BR-20 (draftRooms.ts:123-130, 434-439, 1006-1008 say `delete` is unreachable; plugins/rooms.ts:143 calls it);
  - BR-22 (13 coordinator, 3 socket and 2 host exports with no outside reader; DC cross-check);
  - BR-23 (LS-3), BR-25(b)(c), BR-26, BR-27, BR-29 (plus LS-10), BR-30 (half), BR-15;
  - GS-11, GS-12.
- **Operator, still pending:** BR-6 (leader add/remove table, ≈ −110); BE-14 (fork accessors, blocked in w158 A); relicensing (GS-8 and others), which gates LS-3's tournament-driver note.
- **Tracker's call, kept:** BR-17 (`/api/play/hosts`).
- **Board row to close:** "tables.test.ts 'checkSeat answers the era filter' 14–20 s": fixed by decb84098.

# big-ui-components: refactor findings

Scope: the five Magic UI files over 1,000 lines, read in full in the scan checkout
`.claude/worktrees/refactor-scan-2` (e0b1c4dae). Paths are relative to `games/magic/ui/src/` unless they start with
`packages/`, `apps/`, `e2e/` or `games/`.
- `play/Board.tsx`: 5627 lines, 18 production importers
- `play/live/LiveBoard.tsx`: 3908 lines, 6 production importers
- `screens/magic-room-ui.tsx`: 3331 lines, 3 production importers
- `play/adapter.ts`: 2462 lines, 39 production importers
- `components/DraftScreen.tsx`: 1212 lines, 4 production importers

Method: every file was read in full. Each name was traced with `git grep -w` over games, apps, packages, e2e, scripts
and .github, plus dynamic `import(` and `vi.spyOn(Module…)` sites. Two read-only `python3 -I` scans also ran:
- a normalised 4- and 6-line window index against all of games/magic/ui/src, packages/game-ui, packages/ui-shell and
  apps/ui. It found only 4 literal clones, so most duplication here is structural and was found by reading;
- every className each file emits, checked against every `*.css`.

Nothing was built or run. The line numbers are e0b1c4dae's. w139 lanes A and B are still in flight and will move
magic-room-ui.tsx's numbers.

**Already landed in this checkout, so do not queue:**
- MU-9: one `viewerGeometry` at Board.tsx:1691, one `endOfRow` at :1471.
- MU-30: `placeOver` at Board.tsx:1964.
- MU-26: LiveBoard uses `ZOOM_EVENT` and `dispatchZoomReset/Step`.
- PF-23's interaction memo: Board.tsx:5140.
- ST-7: `MANA_WORD` at Board.tsx:3865.
- MU-10's listener leak: `letGoOfLanes` at Board.tsx:4321.

**Still open from those rows:**
- MU-10's perf half: the scroll handler still runs the full `measurePortraitLane`, Board.tsx:4341.
- MU-12's cast half: `previewPlayedTo` re-measures on every move, Board.tsx:1990.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| BC-1 | dead · truth | components/DraftScreen.tsx:166-169,575,764,819,829,842,856,943; screens/PodScreen.tsx:346-364; draft/connection.ts (133); draft/socket.ts:378 `connectionFacts`; packages/game-ui/src/components/ConnectionBanner.{tsx,css} (60+77), connection-state.ts (38) | **The draft's connection banner and its "no pick into a dead socket" guard have never been live.** No production caller passes `connection`, so `<ConnectionBanner>` never draws and `stalled` is always false. `connectionState()` and `connectionFacts()` are called only from DraftStates.test and connection.test. Commit 27132ac34 (2026-09-16) says it was wired, but the only `connectionState(connectionFacts` it added is in a test | PodScreen's only `<DraftScreen>` (:346) passes 13 props and no `connection`; the fit pages pass neither; `git grep 'connectionState(\|connectionFacts('` gives tests only; `git log -S` | **Operator decision.** (a) Wire it: PodScreen passes `connection={draft && connectionState(connectionFacts(draft))}`, +1, plus a spec that a pick is held while offline. (b) Delete the chain: about −340 non-test plus tests. ConnectionBanner is a published game-ui component, so check other repos before deleting it. socket.io buffers emits while offline, so today's harm is a silent stall, not a lost pick | (a) +1 · (b) ≈ −340 | (a) low · (b) med | verified |
| BC-2 | dup | play/live/LiveBoard.tsx:721-797 (WaitingPop's step-aside effect, `STACK_CHECK_MS`, `STACK_GAP_PX`, `Rect`, `offsetOf`, `overlaps`, `clearOfStack`) vs play/live/movable.tsx:101 `KEEP_CLEAR`, 194 `clearOffset`, 233 `offsetOf`, 277-310 | WaitingPop moves itself off stack cards on a 250 ms loop. Since eb03a9b4c (11-30), `QuestionHost` does the same for every centred question, against `[data-placed-spell]` and via a MutationObserver. Both clear the same cards (placed.ts:1179-1180 sets both attributes on one element), so their translates can stack. `offsetOf` is byte-identical in both files | read both; `clearOfStack` landed in 5401fce1d (10-30), `KEEP_CLEAR` in eb03a9b4c | Delete WaitingPop's own step-aside and its helpers, plus LiveBoard.test.ts:6791-6818. Prove with `e2e/w87c-prompt-chrome.spec.ts:236-247` ("the waiting pop covers no stack card"), including a pop opened at a remembered spot before a stack arrives (QuestionHost only clamps those). **Supersedes PF-24** (the 250 ms layout loop goes away) | −60 (−28 test) | med | likely |
| BC-3 | split | play/Board.tsx (whole file); play/card-menu/CardMenu.tsx:23, card-menu/actions.ts:17 | Board.tsx is about 10 modules in one file: input contract, pure arrangement model, arrangement store, snap geometry, placement store, arrange drag, the card, the seat, portrait HUD, and portrait hooks. **It is also a runtime import cycle**: Board.tsx:442 → CardMenu.tsx:23 → actions.ts:17, which imports the values `group`, `sameCard`, `withMove` from Board.tsx | read the imports; Board.test.ts:36-64 imports 30 names, 12 of them pure | Split along the seams in §BC-3. Board.tsx drops to ≈1,500-1,650 lines. The pure model (`arrangement.ts`, `snap.ts`, ≈820 lines) is then testable without jsdom, and the cycle ends | ≈0 (+60 imports, offset by BC-16/17) | med (two test files spy on the module namespace) | verified |
| BC-4 | dead · perf | play/adapter.ts:154, 1065-1103 (`printedPTIndex`, `POOL_PRINTED_PT`), 957/2177 (`AdaptOptions.printedPT`), header 103-109; draft/pool.json (316,881 bytes); play/live/art-preload.ts:18 | The board's printed P/T base still has a fallback that indexes the whole cube `pool.json`. The bridge has sent Forge's own printed base since 2026-10-17 (`PlayBridge.java:1570 printedPTJson`, read at adapter.ts:2232 `printedPTs`), and `printed` is read only to colour `buffed` (Board.tsx:2271). adapter.ts is the only runtime importer of pool.json in the UI; the other is the `fit/deck.tsx` test page. The `printedPT` option override is passed by none of the 52 `toBoardView(` calls. art-preload.ts:18 says nothing at runtime imports pool.json, which is false | `git grep pool.json` (UI: adapter.ts:154 and apps/ui/src/fit/deck.tsx:18 only); `git grep -E "printedPT\s*:\|printedPT,"` | Delete the index, the option and the import; `printed` comes from `printedPTs` only. Cost: static fixtures and replays recorded before 2026-10-17 lose the buff colour on cube cards; adapter.test:907-1013 (4 tests) are rewritten with `printedPTs`. Measure the play chunk before and after | ≈ −55; −317 KB from the play bundle | med | likely |
| BC-5 | split | play/adapter.ts (whole file); 74 importers (39 production) | 34 of adapter's 39 production importers take only types, view queries or keyword words, yet each pulls in the wire builder (and, until BC-4, pool.json). Board.tsx imports 12 types and 6 functions, none of them the builder | importer list resolved per file (relative, `@hadoku/magic-ui/…`, dynamic) | `play/board-view.ts` (≈790: the BoardView/BoardCard/BoardPlayer types, `viewerOf`, `opponentOf`, `seatOfCard`, `attackLockedIn`, `drawnCards`, `drawsFaceUp`, `seatRenamer`, no runtime imports); `play/card-words.ts` (≈126: keyword and counter words); `manaCostTokens` and `SHARD_TOKEN` to `games/magic/packages/forge-wire/src/mana-cost.ts` (a wire decode used by adapter and match.ts:4097). adapter.ts keeps ≈1,450 lines of builder | ≈0 (74 import lines rewritten, no shim) | low (types only; codemod) | verified |
| BC-6 | split · truth | play/live/LiveBoard.tsx (whole file); :289 ↔ live/series/GameResultScreen.tsx:58 | The 1,820-line `LiveBoard` function (L2087-3908) sits beside about 1,700 lines of pure helpers and small components that close over nothing. **Import cycle**: LiveBoard imports GameResultScreen (:289), and GameResultScreen imports `gameOutcome`, `lostPlayers` and `GameOutcome` back (:58). LiveBoard itself calls `gameOutcome` once (:3903) and `lostPlayers` never. matchRoom.test.ts's `vi.mock` returns `{LiveBoard}` only, which would leave GameResultScreen's `gameOutcome` undefined | read; `grep -n "lostPlayers\|gameOutcome("` | Split along the seams in §BC-6. LiveBoard.tsx drops to ≈2,300-2,500. Moving L1843-1897 into GameResultScreen.tsx alone ends the cycle (−4). **eslint.config.js:194-211 names LiveBoard.tsx in a per-file rule; widen its `files`** | ≈ −4 (+30 imports) | low | verified |
| BC-7 | dup | screens/magic-room-ui.tsx:2062-2071, 2282-2291, 2305-2314, 2327-2336 (four table writes); 2117-2135 vs 2349-2365; 2456-2462 vs 2774-2780; 2592-2605, 2621-2634, 2799-2842; 2095-2098 vs 2406-2409; 2490-2494 vs 2565-2569 | Inside `RoomTableScreen`:<br>• `loadDeckRef`, `setReady`, `sitDown` and `standUp` share one 10-line body: queue, busy, clear error, `client.X().then(apply).catch().finally()`. MU-17 covers the queue only.<br>• `writeRoom` and `setDraftReady` share a flow that differs only in its error sink.<br>• Two identical `<GauntletScreen>` blocks.<br>• Three "freePlay ? picker : DeckChooser" sites repeat four props.<br>• Random-resolve plus `deckRefOf` is written twice.<br>• The `table-error` paragraph is written twice | read every pair (my 4-line scan flagged 2095 ≡ 2406) | `tableWrite(again, call)`, `writeRoom(write, settled?, onError)`, one `gauntletBoard` element, `pickDeck(value, disabled, onChoose)`, `refFor(value)`, one `errorLine`. Land after w139 A (same file) | ≈ −69 | low | verified |
| BC-8 | dup · generic | screens/magic-room-ui.tsx:2677-2753 (seat strip), 3175-3258 (`PlayerRow`), 3170 `readyLabel` vs packages/game-ui/src/seats/SeatChip.tsx:94-208 (`SeatList`), components/StatusPill.tsx:19-25 | The constructed table's two seats re-draw the platform's `SeatList` markup by hand:<br>• the open seat with its "+" svg is byte-identical to SeatChip.tsx:111-116 (the only cross-file 6-line literal clone my scan found);<br>• the AI seat is SeatList's bot branch;<br>• the member seat's avatar-wrap, crown, PlayerName, StatusPill and make-leader button match.<br>The pod lobby already uses `SeatList` through `pod/PodSeats.tsx`. Differences: testids (`room-seat-N[-empty\|-ready]`, `seat-sit`, `play-vs-bot`, `room-leader`, `room-seat-make-leader`), the own seat's Ready as an in-pill button, and AI starting a match rather than seating a bot | read both; testids pinned by e2e: `room-seat-` in 10 files, `play-vs-bot` 10, `seat-sit"` 6 | `SeatList` gains a testid prefix and a `mineAction` slot (a pressable StatusPill), and the 1v1 table goes through a thin adapter like PodSeats.tsx. A second game's table gets the same strip for free | ≈ −60 (−8 more if StatusPill gains `onPress`) | med-high (e2e testid churn, or keep the old ids via the prefix) | likely |
| BC-9 | split | screens/magic-room-ui.tsx after w139 A (≈2,520 lines left) | `RoomTableScreen` is 1,866 lines (1095-2960). Its room read/join half (1323-1483) is already exercised by bomberman rooms (`roomTableOtherGame.test.ts`) | read | §BC-9: `StreamedSeats.tsx` (110), `roomTable.ts` (45, pure: `startStateText`, `joinRefused`, `startInto`), `TableSeats.tsx` (230, or 120 after BC-8), plus hooks `useRoomReads` (175, generic), `useRoomDeckOptions` (265), `useGauntletRoom` (85) and `useRoundDeck` (45). magic-room-ui drops to ≈1,560 | ≈0 | med (18 props for TableSeats) | verified |
| BC-10 | dead | components/DraftScreen.tsx:141-142,160,547,552,926,996-1008 (`nextPayload`/`onAdvance` and the "Next payload (seq N)" button); :175-176,555,895 (`title`); screens/PodScreen.tsx:359 | The fixture stepper is used only by DraftScreen.test.ts:86-87,388; PodScreen passes `nextPayload={null}` and the fit pages pass neither. No caller passes `title` at all | grep of all 3 production callers and 3 test files | Drop both props and the button; the test's `OnFixtures` harness draws its own advance control. Inline "Draft" | −21 | low | verified |
| BC-11 | dup | play/live/LiveBoard.tsx:2788-2822 vs packages/game-ui/src/popover.ts:24-40 (`useDismiss`) | Hand-rolled capture-phase pointerdown + Escape dismissal for the log, the menu and the ⋯ sheet. `useDismiss` is the platform copy, already used by PileView, CardMenu, own-deck and Popover | read both | three `useDismiss(close, keeps)` | −15 | low | verified |
| BC-12 | dup | play/live/LiveBoard.tsx:1566-1605, 1617-1636, 1647-1666 (three `.live__ask` sheets); 686-706 vs prompts/ConfirmPrompt.tsx:424-457; 3270-3280 vs 3757-3770 and 3243-3268 vs 3836-3847; 3211-3221 vs 3329-3339 | Repeated answer and sheet markup:<br>• three `div.live__ask` + Escape + `ConfirmPrompt role=alertdialog` wrappers;<br>• `BarAnswer`'s button copies ConfirmPrompt's (ManaPip label, `data-confirm-key`, tip wrapper);<br>• the desktop ConfirmPrompts repeat `confirmAnswer`/`decisionAnswer` field for field;<br>• the status `<p>` is written twice | read each pair | `AskSheet`, an exported `AnswerButton`, `{...confirmAnswer}` spreads, `StatusLine` | −52 | low | verified |
| BC-13 | dead | play/live/LiveBoard.tsx:3006-3007 (`fastModeNow`), 1176-1191 (orphan `PHASE_ORDER` doc), 3659-3663 + play/live/live.css:2230-2242 (`action-chat-badge`, always `hidden`, never filled), 3528/3651/3671 (classes `live__end-turn`, `action-bar__chat`, `action-bar__menu-toggle`), 291-293 (test-only re-export) | A ref written and never read (gestures stopped taking fastMode in 77746730c); a doc attached to nothing; an unread-chat badge waiting on "a cross-repo ask" that docs/requests does not hold; three classes no sheet or test reads; a re-export kept only for LiveBoard.test | `grep -cw fastModeNow` = 2 (declare, write); `git grep action-chat-badge` = LiveBoard only; my className scan plus `git grep` of each class | delete; the test imports from series/GameResultScreen.tsx | −42 | none | verified |
| BC-14 | dead | play/Board.tsx:1567-1600 (carried-cast store), 5149-5153, 4791 `data-carried`; play/live/gestures/install.ts:1149,1295,1359 | The carried-cast store exists only to set `data-carried`, and its own doc (4776-4782) says nothing visual depends on it. Readers: Board.test:712-717, gestures.test:3868-3899, e2e/played-card.spec.ts:129,402. board.css:1922 mentions it only in a comment | `git grep data-carried\|carryCastOffStack` | Delete the store, the three install.ts calls and the assertions, or keep it as a declared test hook and say so | ≈ −30 | med (an e2e signal goes) | likely |
| BC-15 | dup | play/Board.tsx:1863-1886 vs 2036-2046; 1203-1212 vs 1277-1285; 5028-5042 vs 2673-2677; 1113-1115 ≡ 1137; wake loop at 985/1025/1723/1767/1818/2127; 1021 ≡ 5388; 1722-1723 ≡ 1766-1767; slot and column selectors at 1665/1692/1694/1747/1753/1909/1912/1942/1944; 3116-3118 ≡ play/live/placed.ts:1013-1014 | Board's model and store dups:<br>• `withExpectedGap` is `withMove`'s column insertion; its own doc says "by `withMove`'s own arithmetic";<br>• `rootHost` and `rootOf` are the same cycle-safe chain walk;<br>• `groupedStack` is `sameMarks`' order-preserving group-by;<br>• the attached-ids Set is written twice;<br>• `for (wake of MOUNTED_BOARDS)` is written 6 times;<br>• `notePlayedTo` repeats `expectPlacement`'s body;<br>• the DOM selectors are written out 9 times;<br>• `loopPhase`'s golden-ratio phase also appears in placed.ts | read every pair | `placeInto`, `chainRoot`, `sameMarks(...).map`, `attachedIds`, `wakeBoards()`, `notePlayedTo` → `expectPlacement`, `cardsOf`/`REAL_COLUMNS`/`VIEWER_SLOTS`, one `loopPhase` in motion.ts | ≈ −35 | med (placement e2e) | verified |
| BC-16 | dup · dead | play/Board.tsx:3581-3587 vs 3326-3334; 3470-3476 ≡ 3504-3510; 4083-4099 vs 4855-4869; 3952 vs 4822; 2130-2147 (`Arranging`, 20 uses); 1188, 3409-3411, 3979, 2435, 2515, 719-720, 668, 5513, 5163 | Board's markup dups and dead options:<br>• `HiddenHand` hand-writes `ZoneShell`;<br>• Battlefield opens the same ZoneShell in both layouts;<br>• the library count is written twice (desktop seat, portrait chip), and so is the counters-but-poison filter;<br>• `Arranging` is a `{enabled:true}` marker that carries only presence;<br>• parameter defaults no caller relies on, `ROW_LABEL`'s unread front/back, `ZoneOwner`'s unused `'table'`, a redundant `portrait &&`, `?? undefined` | read each call site | ZoneShell gets a `className` prop; hoist the shell; `LibraryCount` and `playerCounters(p)`; a boolean prop; drop the dead defaults | ≈ −34 | low | verified |
| BC-17 | dead | play/Board.tsx:3483 `data-tiers`, `data-portrait-lanes`; :5512 `data-portrait`; :3092 `data-copies`; :3709 `data-poison`; :3770 `data-emblems`; doc 3429-3431 | Six data attributes written that nothing reads: no CSS, no test, no e2e, no `dataset.` read. `portraitLanesIn` (:4317) finds lanes by `[data-testid^="lane-"]`, so the doc's claim about `data-portrait-lanes` is false | `git grep -l` per attribute over games, apps, packages, e2e and scripts: Board.tsx only (I re-ran it) | delete them and the false doc | −4 | none | verified |
| BC-18 | dup · dead | play/adapter.ts:1317-1331 (`KEYWORD_GLYPH`); 873/2423 (`BoardView.phaseLabel`); 199-200/1983 (`arrivedThisTurn`); 989-1019 + 2183-2194, live/match.ts:3734,3850-3862, play/fold.ts:56-82 (13 bridge facts listed 4×); 1425-1438 vs 1447-1458; 2312-2314/2368 vs 2208-2211/1590-1592; 1610 vs 2013 | Inside adapter:<br>• every `KEYWORD_GLYPH` value is its key with spaces turned to `-` (a Set + replace);<br>• `phaseLabel` is written and never read in production; LiveBoard reads `PHASE_LABEL` directly (:1239);<br>• `arrivedThisTurn` has no production reader;<br>• the 13 bridge-fact options are re-listed in 4 places and already drift (`printedPT` in the fold vs `printedPTs` in the adapter);<br>• `tuckHidden` and `holdCards` each walk every exile card;<br>• four player-name resolvers;<br>• `cardStateKey(id,0)` duplicates `ORIGINAL_STATE` | `git grep phaseLabel` (UI: adapter.ts only; the server's is a different field); `git grep arrivedThisTurn`; read the rest | Set + replace (−12); drop `phaseLabel` and move `PHASE_LABEL` to live/phase-segments.ts (−2, tests −20); drop `arrivedThisTurn` (−3); `AdaptOptions.facts?: BridgeFacts` as a `Pick<FoldResult,…>` (−30, 88 test option sites); one exile pass (−5); one name resolver (−3) | ≈ −55 | low (facts: med churn) | verified |
| BC-19 | dup | play/adapter.ts:1368-1379 vs games/magic/packages/draft/src/actions/card-text.ts:29-41; :710 vs games/magic/server/src/play/art-ids.ts:87; :1409-1413 vs games/magic/server/src/stats/facts.ts:93-98; :1130-1134; :2072,2077,2110 + server visibility.ts:391,406,411, forge-session.ts:1752; live/match.ts:4088-4091; live/match.ts:2401-2412, live/mill.ts:79-88; :666-672 vs packages/shared/src/match-wire.ts:612; play/wire.ts:33-56 vs games/magic/packages/forge-wire/src/tier-c.ts:125-139 | adapter against the rest of Magic. All GPL Magic code, so no fence issue:<br>• two printed-keyword parsers; they differ on `:` lines and in their lists;<br>• `EMBLEM_NAME` regex twice;<br>• the `Counters` read twice;<br>• `readEntityId` is forge-wire's `intOf` plus `-1` → null;<br>• `PlayerMayLook` read 7×;<br>• `sameGrants` is a special case of `sameValue`;<br>• two re-lists of `drawnCards`' six zones;<br>• `PlayerClock` is `SeatIdentity.clock` plus `at`;<br>• `Tagged` drifts from forge-wire's `TaggedValue` (no `short`, though adapter.ts:1158 tests it), forcing 4 casts | read each pair | `printedKeywords` in @hadoku/carddata; `EMBLEM_NAME`, `countersOf`, `refOf`, `mayLook` in forge-wire `state.ts`; call `sameValue`; `drawnCards(p)`; a derived `PlayerClock`; alias `TaggedValue` | ≈ −30 | low | verified |
| BC-20 | dup | components/DraftScreen.tsx:335-360 vs packages/ui-shell/src/storage/index.ts:4-21; DraftScreen.tsx:1144-1174 vs components/PackView.tsx:320-352,625; screens/RoomSpectators.tsx:1-21 | Three platform-shaped copies:<br>• `packShare`/`choosePackShare` re-implement `remembered`/`remember` (w139-c landed that store);<br>• `PackSkeleton` repeats PackView's geometry chain, and both `mode` lines reduce to `layout` before measuring;<br>• RoomSpectators.tsx is a pure pass-through of game-ui's `SpectatorRow` with 2 callers | read both copies of each | Use the ui-shell storage (two `console.warn`s go); `usePackFit(layout, count)` in PackView.tsx with PackSkeleton beside it; import SpectatorRow directly and delete the shim | ≈ −53 | low | verified (PackView: likely) |
| BC-21 | split | components/DraftScreen.tsx (1212) | The fit/divider machinery, pack tools and skeletons are separate units, and 3 of the 4 production importers take something other than `DraftScreen` (RallyEmbed takes only tools and the skeleton) | importer list | §BC-21: `draftFit.tsx` (≈235: scrollBoxOf, askNeed, fitToWindow, pack-share state, PackDivider; they share module state, so one module), `PackTools.tsx` (≈110), `DraftSkeleton.tsx` (≈90), PackSkeleton → PackView.tsx. DraftScreen.tsx keeps ≈650 | ≈0 | low | verified |
| BC-22 | truth | play/adapter.ts:914-917 (`seatOfCard`); play/live/LiveBoard.tsx:3844 | `seatOfCard` says "…or shown hand" but checks `p.hand`, which is null for every non-viewer. A card in another seat's `handShown` or `libraryTop` gets no seat, so SelectionPrompt draws no seat face for a revealed card | read; 1 caller | `players.find((p) => drawnCards(p).some((c) => c.id === cardId))` | 0 | low | verified |
| BC-23 | truth | play/prompts/lookup.ts:76-82 vs play/adapter.ts:1594-1611,1864-1874; adapter.ts:717,1464,2108,2340,2343 | A prompt names a card off `currentFace` (no blank→null, a Room is not "A // B", a looked-at face-down card shows nothing), while the board names it off `drawnFace`. Five `toBoardCard` calls also pass no `playerName`, so a library-top, held or emblem card's chosen player shows Forge's name, not the seat's | read | export `cardName(state,id)` and use it in lookup.ts; make `playerName` a required parameter | 0 | med (prompt text changes for Rooms) | likely (playerName: suspect, rare cards) |
| BC-24 | truth | play/Board.tsx:19-20, 68, 72-78, 151, 274-275, 306-312, 337, 888-889, 1613-1620, 5449-5452 (+ 11 docs on the wrong declaration); play/live/LiveBoard.tsx:14-15, 135, 213-219, 386, 808, 1425-1426; play/live/match.ts:2961-2971; screens/magic-room-ui.tsx:287-294, 3011-3028, 377-386 (w139 range), 1259, 1636, 1722-1752, 1828-1833, 2103-2111, 2421; play/adapter.ts:1560-1567 | Stale and misplaced docs:<br>• Board's header describes `Regroup` and `[data-arrange-reset]`, which no longer exist (tests assert their absence);<br>• it says arrangements never leave the browser, but arrangement-sync.ts sends them;<br>• it says only the viewer's rows are stored, says the layout always draws four rows, and says nothing wakes a board after `notePlayedTo`; all three are wrong;<br>• LiveBoard's header names a `ConfirmDialog` that no longer exists and counts 5/6/7 statuses against 9;<br>• match.ts's `genuinelyAsked` doc names the wrong input;<br>• magic-room-ui has 3 orphan doc blocks and 7 docs on the wrong declaration;<br>• adapter has 1 orphan | read; `git grep "ConfirmDialog\b"` = comments only | fix or move each; delete the orphans | ≈ −70 | none | verified |
| BC-25 | paths | play/Board.tsx:3692-3700; play/live/series/GameResultScreen.tsx:53 | Board.tsx never uses `POISON_TO_LOSE`. GameResultScreen imports the whole Board module (CSS and the inspector included) for `poisonOf` and `POISON_TO_LOSE` | grep | move `POISON`, `POISON_TO_LOSE` and `poisonOf` beside `BoardPlayer.counters` (board-view.ts after BC-5) | 0 | none | verified |
| BC-26 | dup | play/live/LiveBoard.tsx:490-492 (16 calls `reportClient(match.transport, match.matchId, …)`) vs play/live/match.ts:1610,2498,2524,3625,4004, pace.ts:630 | The client-event emit literal is a private helper here and is written 5 more times in match.ts | `grep -c` = 16 | `reportClient(match, kind, data)` exported from match.ts | −12 | low | verified |
| BC-27 | dead | play/Board.tsx:1327 `Box`, 1357 `Snap`, 1846 `landingDrawnByPlay`, 4898 `designationsOf`, 5012 `StackGroup`; LiveBoard.tsx:1547 `PASS_WITH_MANA_GLOBAL`, 1674 `restartPress`, 1686 `undoPress`, 1987 `LiveBoardProps`; magic-room-ui.tsx:283 `STREAM_PROBE_MS`, 446 `SetBlockGroup`; adapter.ts `BoardHeldCard`, `BoardPT`, `ManaInPool`, `CombatDefender`, `AdaptOptions`, `PrintedPTIndex`; DraftScreen.tsx:138 `DraftScreenProps`, 229 `fitToWindow`, 370 `PackDivider` | Surplus `export` keywords: each is used in its own file and imported nowhere, tests included. Board's `StackGroup` comment says "Exported for Board.test.ts only", but Board.test doesn't import it, and card-menu/actions.ts:21 defines a different `StackGroup` | `git grep -lw` per name, outside the file = 0 (I re-ran it) | Drop `export`; rename Board's to `StackRow`. Not in w140 D's 11-file list | 0 | none | verified |
| BC-28 | design | screens/magic-room-ui.tsx:140-151, 2466-2475, 2860, 2871, 2876, 2954-2955, 2962-3009 | The game-room registry is a self-loop. RoomTableScreen builds `draftUi`/`constructedUi`, publishes them in a context, and registers 4 wrapper components that read the context back, so `gameRoomUiFor` returns them to the same component. RoomTableScreen is the registry's only production reader | `git grep gameRoomUiFor`: magic-room-ui plus one game-ui test | Not a delete. Either the generic room shell moves into game-ui (BC-9's `useRoomReads` is its first piece) and the registry becomes a real seam, or Magic branches on its own two types (≈ −80). **Hand to the generic-ui agent and the operator** | 0 / ≈ −80 | med (platform direction) | verified |

**Totals.** Without BC-1(b) and BC-28: about −700 non-test lines. BC-1(b) would add about −340 and BC-28's delete
about −80. The four splits (BC-3, 5, 6, 9 and 21) are about 0 net, plus about 120 import lines. Splits and dups in the
same file should land together, so the import cost is paid once.

## BC-1: the draft connection banner (operator decision)

`DraftScreen` has a whole offline story. A `connection` prop draws `ConnectionBanner`. A `stalled` flag
(DraftScreen.tsx:575) stops the cards responding, "so a pick is not emitted into a dead socket". There are 133 lines
of state derivation (`draft/connection.ts`) and a socket projection (`socket.ts:378 connectionFacts`). The production
caller never passes it: PodScreen.tsx:346-364 has no `connection`. So none of this has run for a player since
2026-09-16. The tests mount DraftScreen with `connection` set by hand, and that is why it looked done.

The choice is the operator's. If the banner is wanted, it is a one-prop wire-up plus a spec that a pick is held
while offline (memory: a report becomes a failing spec first). If not, the chain goes. ConnectionBanner and
connection-state.ts are in `packages/game-ui`, which is published, so check consumers outside this repo before
deleting the platform half. The Magic half (connection.ts, connectionFacts and the DraftScreen props) can go either way.

## BC-2: WaitingPop and QuestionHost both step aside from the stack

WaitingPop's step-aside (10-30) predates `KEEP_CLEAR` (11-30). The newer mechanism covers every centred question
through `QuestionHost`, and placed.ts marks each stack card as both `data-placed-spell` and `data-stack-id`. So on a
waiting pop both code paths react to the same cards: WaitingPop translates its inner `<section>` and QuestionHost
translates the frame. Delete the older one. That also removes PF-24's 250 ms forced layout without the fix PF-24
proposed. The one case to prove first: QuestionHost only *clamps* a frame the player dragged to a remembered spot. If a
stack card then lands under a remembered waiting pop, the old loop would have moved it and the new host will not. Pin
that behaviour in w87c-prompt-chrome before deleting.

## BC-3: Board.tsx split

All new files go in `play/`. Sizes are approximate, after the move:

| file | takes (e0b1c4dae lines) | ≈ lines |
|---|---|---|
| `interaction.ts` | 457-665 (HeldTags, BoardInteraction, doomedMark) | 215 |
| `arrangement.ts` (pure) | 674-848 except laneTestId and ROW_LABEL; 1051-1294; DropTarget 1319-1324; withExpectedGap 1858-1886; withMove, handOrder, withHandMove 1993-2111; withTucked, untucked, unheld 3374-3400 | 580 |
| `arrangement-store.ts` | 850-1049; LIVE_VIEWER_ID, LIVE_MATCH_KEY 1639-1642; commitHandMove 2113-2128; new `wakeBoards`, `mountBoard`, `heldHandSlot()` accessors | 240 |
| `snap.ts` (pure) | 1326-1565 except DropTarget | 240 |
| `placement.ts` | 1567-1857, 1887-1991 | 395 (360 after BC-14) |
| `useArrangeDrag.ts` | doc 4221-4255, 4535-4741 | 245 |
| `CardOnBoard.tsx` | 2149-3192 except StormArt | 1065 |
| `seat.tsx` | 3602-3970 except ExtraTurnArt and the poison helpers | 355 |
| `PortraitHud.tsx` | 4794-4901, 4960-5076 | 225 |
| `portrait.ts` (exists, 209) | 4257-4517 (lane, peek and zoom hooks) | 470 |
| `marks.tsx` (exists, 32) | StormArt, ExtraTurnArt, 4903-4958 | 105 |
| `Board.tsx` | Zone, ZoneShell, Battlefield, HiddenHand, PlayerArea, StagingArea, StackView, Board | 1,500-1,650 |

What it costs:
- **Test spies.** gestures.test.ts:47 and hand.test.ts:12 use `import * as BoardModule` with `vi.spyOn`: about 20
  spy or call sites on `notePlayedTo`, `previewPlayedTo`, `expectPlacement`, `pendingPlacementFor`, `holdHandSlot`
  and `commitHandMove`. They must spy on the new module. A re-export would silently stop intercepting, so move them
  with no shim.
- **Module state becomes accessors.** `HELD_HAND_SLOT` (read at :3267), `ARRANGED.set` (:5484), and the expired
  pending entries read at :3438 and :5463.
- **CSS stays put.** `./card.css` must stay imported by Board.tsx, because css-ownership.test:377 pins board.css and
  card.css to the same owners.
- **Header.** About 300 lines of it move into the new modules' headers, fixed per BC-24 as they move.
- **No layers.json entries.** `games/magic/ui/**` is a glob there.

What it buys:
- About 820 lines of pure model (`arrangement.ts` and `snap.ts`) that actions.ts, hand.ts and about 15 of
  Board.test's describe blocks can reach without jsdom.
- The CardOnBoard memo can be rendered alone (card-memo.test).
- The Board → CardMenu → actions → Board cycle ends.

Generic (for the generic-ui agent):
- `snapTo`, `withColumnsToWidth`, `virtualColumns` and `distanceTo`: drop-snapping for any grid of piles.
- `withMove`, `handOrder` and `group`'s keep-the-gaps core: a per-seat layout of ids in slots.
- The arrangement store: memory, a sessionStorage mirror per tab and seat, and cross-seat apply.
- `useArrangeDrag`.
- `usePortraitZoom`: nothing like it exists in game-ui or ui-shell.
- `usePortraitHandPeek`.
- The store-plus-wake-set pattern, which is written three times here.

## BC-5: adapter.ts split

- **What moves:**
  - `board-view.ts` takes the view model: L172-347, 371-685, 727-952, 1053-1063, 1568-1587 and 2437-2462. Its only
    imports are types (`@hadoku/shared`, and `TileCard`/`FacePart` from components/faceCrop.ts); that type-only
    cycle is harmless and already exists.
  - `card-words.ts` takes L1275-1407 and exports `keywordName`, which adapter uses at :1684 and :2218.
  - `manaCostTokens` goes to forge-wire, because it decodes Forge's `\u0006` serialisation. Update the comments in
    ManaPip.tsx:38 and ManaPip.test.ts:57.
- **No shim.** The repo rule is that a move deletes what it replaces, so the 74 import sites are rewritten by codemod.
  Most are `import type`.
- **Value.** Board.tsx and 33 other production files stop importing the builder. The header's "the components under
  Board.tsx cannot tell fixture from live" becomes true at the import level. The keyword words become a pure module.
- **Generic pieces:**
  - `sameValue`, a structural deep-equal also used by LiveBoard's `useSame`;
  - the `readLog` Proxy with the `BUILDS` WeakMap, a cache valid while every key it read is the same object;
  - `seatRenamer`;
  - `balancedEnd`.

## BC-6: LiveBoard.tsx split

All files go in `play/live/`. LiveBoard.tsx is left at about 2,500 lines, or about 2,280 with BC-2, BC-11, BC-12 and
BC-13. About 30 import lines are added. LiveBoard.test.ts moves about 8 import lines to the new homes.

1. **`status.ts`** (≈140, pure): L386-422 and L900-996. `LiveStatus`, `MATCH_GONE_*`, `refusalOf`, `isMatchGone`,
   `liveStatus` and `statusText`. It reads only generic LiveMatch fields, so it is a connection state machine a second
   game could take. replay/player.test.ts also imports `liveStatus`.
2. **`waiting.ts`** (≈171, pure): L577-641 and L799-898. `theirWaitingOn`, `waitingSentence`, `isWaitingForOpponent`,
   `opponentHoldsAWindow` and `isWaitingForPregameDecision`. It imports match.ts only, so there is no cycle.
3. **`PhaseRail.tsx`** (≈282): L1193-1328 and L1404-1538, with `whoseTurn`, `nextStepName` and `useCrawlGuard`. It
   takes three props and closes over nothing.
4. **`live-report.ts`** (≈156): L485-547 and L1999-2081, the telemetry, sound reports and `pressWithSound`. It must
   land before step 5, because PaymentWindow calls `pressWithSound`. With BC-26, `reportClient` goes to match.ts
   instead.
5. **`LiveSheets.tsx`** (≈335 after BC-2). It takes:
   - `BarAnswer` L645-697 and `WaitingPop` L699-753;
   - `PromptBoundary`, `LivePrompt` and `abilityLabelsOf` L998-1064 (`PromptBoundary` is the only error boundary in
     games/ and packages/);
   - `offersSecondButton` L1066-1110;
   - `ManaFloatingAsk` L1549-1605;
   - `ConcedeAsk` and `RestartAsk` L1607-1666;
   - `PaymentWindow` L1750-1835.

   The eslint per-file rule must cover this file.
6. **`board-sound.ts`** (≈90): L1900-1984, `afterTheHits`, `fromTheBoard`, `useGameEnded` and `useAfterTheBoard`.
   These wait for the board's Stage to go still, which is generic in shape.
7. **GameResultScreen.tsx** takes L1843-1897, which ends the cycle.
8. **`ActionBar.tsx`** (≈140): the JSX at L3605-3704 plus the `chatOpen`, `zoom` and `moreOpen` state and their
   effects. It takes five props. `menuOpen` stays in LiveBoard, because `.live__menu-items` reads it.
9. **Phase 2:** `decisions.ts` as `decisionsOf(match)`, from L2170-2470 (the `paying`, `playOrDraw`, `confirmPrompt`,
   `selectionPopup` and `route` flags). This is the biggest testability gain, since every flag is reachable today only
   through a full render. It touches the most lines, so it goes last.

## BC-9: magic-room-ui.tsx split (what remains after w139 A)

w139 A moves L302-1083, `SkeletonTiles` and `CROWN` (788 lines), and MU-1 removes about 25 more. About 2,520 lines are
left. None of the new files imports magic-room-ui.tsx, so there is no cycle. Tests still reach RoomTableScreen through
ConstructedScreen and roomTableOtherGame.test.ts.

1. **`screens/StreamedSeats.tsx`** (≈110): L282-283 and L3029-3127. It knows nothing of Magic (a per-seat iframe with a
   reachability probe), so it is a game-ui candidate as is.
2. **`screens/roomTable.ts`** (≈45, pure): L3129-3168. `joinRefused` and `startStateText` are reachable today only
   through the 191-case constructed.test.ts.
3. **`screens/TableSeats.tsx`** (≈230, or ≈120 after BC-8): `PlayerRow`, `readyLabel`, the seat strip L2677-2763,
   `RoomSkeleton`, `DeckCardSkeleton` and `ROOM_SKELETON_TILES`. It takes about 18 props and must import
   `pod/PodSeats.css` and the `lobby` sheet (css-ownership rule B). `ROOM_SKELETON_TILES` = 12 is also written as
   `pendingTiles={12}` at constructed-mode/FreePlayPicker.tsx:121, so export it.
4. **Hooks**, each taking `onError` in place of the shared `setActionError`:
   - `useRoomReads.ts` (≈175: L1111-1123, 1167-1194, 1323-1483) is the generic room read, join and password retry
     that bomberman rooms already use;
   - `useRoomDeckOptions.ts` (≈265);
   - `gauntlet/useGauntletRoom.ts` (≈85);
   - `useRoundDeck` (≈45).

The `draftUi` and `constructedUi` render closures (2466-2850) read about 60 locals. Moving them would be prop
threading with no reuse, so leave them.

## BC-21: DraftScreen.tsx split

- **`components/draftFit.tsx`** (≈235 after BC-20's storage swap): L187-436. `sharedShare` and `innerOf` are module
  state shared by `fitToWindow` and `PackDivider`, so they stay in one module. It imports `./draft.css`, because each
  component file is its own css-ownership tree. DraftScreen.test.ts:59 moves its `PACK_SHARE_KEY` import.
- **`components/PackTools.tsx`** (≈110): L438-542, `usePackLayout`, `PackLayoutControl`, `PackHelp` and `PackTools`.
  Importers: RallyEmbed, PodScreen, fit/draft-load and the test.
- **`components/DraftSkeleton.tsx`** (≈90): L1055-1135. `PackSkeleton` (L1137-1212) goes into PackView.tsx with
  `usePackFit` (BC-20).
- **What stays:** DraftScreen, FaceUpCards and DraftLog, about 650 lines after BC-10.
- **Cost:** 4 importer lines and 3 css imports. No cycle.
- **Generic:** `fitToWindow` with `PackDivider` (a two-row split whose share is remembered), `scrollBoxOf`, and
  `PackLayoutControl` (game-ui's RadioCards already has a segmented mode).

## Checked and NOT a finding

- **Literal duplication across the five files is rare.** The normalised 6-line window scan over games/magic/ui/src
  and the platform UI packages found one clone (BC-8). The 4-line scan found three more: adapter.ts 894-903 ≡
  1021-1033 (parallel doc comments on `BoardView` and `AdaptOptions`, covered by BC-18's BridgeFacts),
  magic-room-ui.tsx 2095 ≡ 2406 (BC-7), and SpectatorRow (BC-8).
- **Unstyled classes the scan flagged that are live:**
  - `face__avatar` is live/recoil.ts:24's `RECOIL_ART` selector, and tests and e2e read it;
  - `pod-seats--table` is read by e2e/w90b-ready-ring*.spec.ts;
  - `ms-ability-`, `ms-counter-` and `zone--` are prefixes built at runtime.
- **Unstyled classes that are dead** (BC-13 and BC-20 cover them): `live__end-turn`, `action-bar__chat`,
  `action-bar__menu-toggle`, `draft--skeleton` and `pool__color-n` (DraftScreen.tsx:1105, and PoolView.tsx:209 emits it too;
  no sheet styles it).
- **Board.tsx's testids and data attributes are all read**, apart from BC-17's six. Read by e2e and tests:
  `data-tucked`, `data-door-side`, `data-hand-gap`, `data-mana-count`, `data-virtual`, `data-designation`,
  `data-storm` and `data-extra-turns`. Read by tests only: `data-poisoned`.
- **`BoardInteraction`'s fields and Board's props:** LiveBoard sets every one and Board reads every one (checked per
  field).
- **LiveBoard testids with no reader** (`live-coin-toss-host`, `live-concede-sheet`, `live-mana-stay`): the usage
  counter names a press by its nearest `data-testid` (packages/ui-shell/src/usage/index.ts:110-112), so they are live.
- **Look-alikes that are not duplicates:**
  - `INERT_CLICKABLES` vs match.ts `nothingClickable`: they differ on `selectionOpen` on purpose.
  - `useIdleNudge` vs prompts/idle.ts `useIdleMark`: different triggers.
  - LiveBoard's two ResizeObservers: different outputs.
- **adapter look-alikes elsewhere that do different jobs:**
  - carddata `manaTokens`: Scryfall's `{2}{W}`, not Forge's `\u0006`.
  - carddata `rarityOf`: Scryfall vocabulary.
  - forge-wire `coreTypes(state,id)`: current face only.
  - server visibility.ts: decides what to send. Only the one-line `PlayerMayLook` read is shared (BC-19).
  - `DESIGNATION_CARD` vs `DESIGNATIONS`: different questions.
  - replay/load.ts `facesOf`: a different zone set.
  - `ZONE_LISTS`: already in magic-ui.md.
- **magic-room-ui:**
  - Every import is used (scripted check).
  - `namedArt` is in a memo's deps but not read in its body: it forces a recompute on purpose (:1785).
  - `dealAttempt`: the retry trigger.
  - `onDownloadDeck`: a test seam.
  - `MagicRoomClients`' optional fields: all supplied.
  - MU-31's `podDealable` re-export: already gone.
- **DraftScreen:** the three `draft__faceup` lists draw different data. `scrollBoxOf` vs row-drag.ts `scrollerOf`
  use different predicates. DraftLobby.tsx and screens/pod/ share no markup or logic with DraftScreen. PodScreen's own
  `PodSeats` (:375-409) is a different component from pod/PodSeats.tsx.
- **Listener and timer balance** in Board.tsx and LiveBoard.tsx: every add has a remove (MU-10's leak is fixed).
- **Covered elsewhere:**
  - magic-room-ui `let live` effects: MU-1 / w139 A.
  - Join-outcome and start duplicates: MU-16.
  - Write queue: MU-17.
  - Deck chooser move: MU-14 / w139 A (its detached PoolSets and DeckChooser docs at 478-500 and 741-794 should be
    reattached by that lane).
  - GameLog always mounted: MU-11 / PF-21.
  - toBoardView cost: PF-20, and PF-22 (its build cache landed in f1dfb622a).
  - The Priority regex: MU-27 (landed in forge-wire by w137-c). LiveBoard.tsx:550's "Stack:" line parse vs
    server forge-frames.ts:25-31 is its follow-on; the client's regex is stricter. It should move to forge-wire with
    it (≈ −2, likely).

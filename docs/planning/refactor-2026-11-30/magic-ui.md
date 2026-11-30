# magic-ui: refactor findings

Scope: `games/magic/ui/` and `apps/ui/` in the scan checkout (`.claude/worktrees/refactor-scan`, d4a29b555).
Paths below are relative to `games/magic/ui/src/` unless they start with `apps/`, `packages/`, `e2e/` or `games/`.
Method: read the baseline jscpd/knip reports, then ran scoped jscpd (`--min-lines 6 --min-tokens 50`, 18 clones in non-test
source) and a token-index scan of every export in the area against games/apps/packages/e2e/scripts/.github (637 exports
with no outside or only test references; nearly all are used in their own file or are test seams; the real ones are below).
Read only, nothing built or run.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| MU-1 | util | screens/magic-room-ui.tsx (12 sites), screens/DeckScreen.tsx:145,176,315,346,384, screens/LibraryCards.tsx:65,80,98, stats/Tournaments.tsx:33-42, stats/UnfinishedGames.tsx:96-105, rally/RallyEmbed.tsx:255-263, settings/GameSettings.tsx:130-137, about 15 more single sites | the `let live = true; p.then(v => live && set(v)).catch(e => live && setErr(e instanceof Error ? e.message : String(e))); return () => { live = false }` effect, written about 35 times; the error line alone 26× in screens/components/rooms (59× repo-wide) | jscpd clones DeckScreen.tsx:152-160 vs magic-room-ui.tsx:1312-1327 and Tournaments.tsx:36-45 vs UnfinishedGames.tsx:99-108 are two instances; no `useLoad`/`useAsync` exists in game-ui or ui-shell | `useLoad(fn, deps) → {value, error}` in `packages/game-ui` (platform, generic) plus `messageOf(err)`; convert only the sites with exactly that shape | −100 to −150 | med (some sites reset state on dep change; check each) | likely |
| MU-2 | util | rooms/api.ts (13 sites incl. 644-653), deck/builtDecks.ts (4, incl. 88-99,106-112,120-127), deck/deckStore.ts (2), deck/favourites.ts (2, 48-71), deck/artRules.ts:52-79, deck/myDecks.ts:21-31, replay/transport.ts (2) | `try { res = await getJson/sendJson } catch { 'Could not reach the server.' }` + `bodyOf` + `serverMessage` + `safeParse`, 6-10 lines per call, about 27 times; artRules.ts and myDecks.ts each grew a private half of the helper | baseline jscpd builtDecks.ts:89-97 ≡ favourites.ts:50-58 ≡ rooms/api.ts:644-652; builtDecks.ts:120-127 ≡ favourites.ts:64-71; artRules.ts:73-79 ≡ builtDecks.ts:106-112 | `readJson(url, schema, what)` / `writeJson(...)` in `packages/game-ui/src/http.ts` beside `bodyOf`/`serverMessage`; delete the per-file copies. Wording is pinned by tests, keep it identical | −80 to −100 | low | verified |
| MU-3 | truth | packages/game-ui/src/http.ts:65-77, screens/tables.ts:293-315, screens/pod/client.ts:195-205, screens/tableActions.ts:89-95 | four readers of a server error body; fallbacks ALREADY disagree: "the server answered HTTP N" / "the server answered N" (+ "…without a JSON body") / "The server refused that (N)." | tables.ts `readJson`/`errorOf` used 12×, pinned by tables.test.ts:86; pod/client.ts `postRoom` is tableActions.ts `post` with a different return shape; pod routes return a RoomBody the `core` client at pod/client.ts:241 already parses | delete tables.ts `readJson`/`errorOf` (use `bodyOf`/`serverMessage`/`isRecord`), route `postRoom` through `core.write`; update tables.test.ts:86 | −25 | low (a visible fallback string changes) | verified |
| MU-4 | truth | play/live/match.ts:3678-3737 (`adoptSnapshot`), 4406-4448 (`dropOpenInput`) | the snapshot reset re-lists 18 of `dropOpenInput`'s fields by hand (jscpd 3692-3710 ≡ 4422-4434) and ALREADY disagrees: after a snapshot `prompt`, `promptCard`, `promptTrigger`, `promptParts`, `promptMulligans`, `promptPool*`, `promptMana*`, `manaIntent`, `buttons`, `attackIntent`, `lastSelectedCard`, `actCard`, `refused`, `offerHold`, `deferredSelect`, `promptTargetMore`, `promptSelection`, `sameTarget`, `waitingOn`, `othersHold`, `coinToss` survive from before | `dropOpenInput` is called from finishGame (4309), the end notice (4319) and `discardLocal` (4469), never from `adoptSnapshot`; the snapshot's own comment says the server re-sends the window and asks | `adoptSnapshot` calls `dropOpenInput(match)` and keeps only its extra resets (state, says, hits, over/ended…). First confirm with a reconnect spec whether a stale `waitingOn`/`refused`/`offerHold` across a resync is reachable (that part is a possible bug, not proven) | −15 | med (reconnect path) | verified (dup); suspect (bug) |
| MU-5 | dead | front/roomFilters.ts:23-27 (`hasActiveFilter`), 39-46 (`orderByMatch`), 86-104 (`TESTING_FOLDED_KEY`, `loadTestingFolded`, `saveTestingFolded`) | superseded copies: the platform's `RoomFront` has its own private `orderByMatch` (packages/game-ui/src/front/RoomFront.tsx:237) and testing-fold store (:241,249), and RoomList passes the key as a prop (rooms/RoomList.tsx:373) | `git grep -w` for each name: no importer outside roomFilters.ts and its test; RoomList.tsx:62 imports only `loadRoomFilters`, `matchesRoomFilters`, `saveRoomFilters`, `RoomFilters`. The key string `cardtable.rooms.testingFolded` is now written twice (roomFilters.ts:86 dead, RoomList.tsx:373 live) | delete the five exports and their tests | −35 (+ tests) | none | verified |
| MU-6 | paths | deck/favourites.ts:44-61, deck/builtDecks.ts:88-99, rooms/api.ts:644-653, screens/LibraryScreen.tsx:193,213,482, draft/poolFavourites.ts:35 | one `GET /api/me/library` document, three fetchers; the Library screen fetches it twice per mount (`libraryClient.library()` and `usePoolFavourites` → `poolFavourites()`), and `libraryOf` already returns `built` | `getJson` has no dedupe; `readOnce` (packages/game-ui/src/http.ts:21) is unused here | one `meLibrary()` reader; `builtDecksClient.list` and `poolFavourites` read from it; the screen hands its read to `usePoolFavourites` | −20 | low | verified |
| MU-7 | dead | play/live/mutate-seq.sh (73), play/live/mutate-asks.sh (93) | two hand-run mutation scripts; nothing invokes either (no package script, workflow, devkit or doc outside wave64 jscpd JSON), and mutate-asks.sh is already broken: anchors M1 (`if (i < 0) match.asks.push(frame);\n else match.asks[i] = frame;`, now braced at match.ts:4170-4173) and M5 (`foldFrames(match, [frame]);\n}`, gone) no longer match, so it exits 1 with "mutation anchor not found" | checked each anchor against the current source (M2-M4 and both mutate-seq anchors still match) | delete both; if the mutation guarantee is still wanted, express M1/M2 of mutate-seq as ordinary vitest cases | −166 | none | verified |
| MU-8 | dead | play/live/gestures/targets.ts:10-34 | `edgePointNearest(el, from)` has no caller anywhere (src, tests, e2e); it is `edgeNearest(el.getBoundingClientRect(), from)` from play/live/gestures/arrow.ts:683-699 line for line | `git grep edgePointNearest` → definition only; jscpd arrow.ts:686-699 ≡ targets.ts:21-34 | delete it | −25 | none | verified |
| MU-9 | dup | play/Board.tsx:1703-1715 (`liveViewerGeometry`), 4561-4575 (`geometry` in `useArrangeDrag`); play/Board.tsx:1467-1479 vs 1495-1498 | the viewer's slot geometry is built twice, differing only in the root (`documentScope()` + `.board` vs `board`) and the `size` field; `snapTo` builds the same "end of row" result twice | jscpd Board.tsx:1705-1711 ≡ 4563-4569 and 1467-1479 ≡ 1495-1498; `size` is harmless on the `liveViewerGeometry` path (`snapTo` there gets no `dragging`, so `own` never reads it) | one `viewerGeometry(root)` with `size`; a local `endOfRow(slot, box)` in `snapTo` | −20 | low (arrange/cast drop e2e: table-fit, arrangement specs) | verified |
| MU-10 | perf | play/Board.tsx:4328-4343 (`usePortraitLanes`), 4280-4317 (`measurePortraitLane`) | in portrait every lane's `scroll` listener runs the full measurement: two `getComputedStyle`, a `querySelectorAll`, `portraitLaneFit`, `uiPx` ×2, a document-level style write for the hand; only `measureEdgeCue` depends on scroll position. The listeners are never removed and `attached` (a Set of lane elements) is never pruned, so lanes from an unmounted board stay referenced | the platform's own doc says a scroll "fires every frame while a finger drags it" (packages/game-ui/src/components/edgeCue.ts:1-5) and uses a bare `measureEdgeCue` per scroll there (:41) | scroll listener calls `measureEdgeCue(lane)` only; add/remove listeners in the effect (or a WeakSet + cleanup on `enabled` false). Measure: Performance panel "Recalculate Style"/layout per scroll frame while swiping a lane at phone width | ~0 | low | likely |
| MU-11 | perf | play/live/log/GameLog.tsx:282-291, play/live/LiveBoard.tsx:3306,3339, play/adapter.ts:1986 | the game log is always mounted (`hidden={!logOpen}`) and every memo in it misses on every view: `view.players` is a new array each view (`keepUnchangedCards` maps it), so `players` → `buildLog` over all `says` (up to `SAYS_KEPT` = 2000) reruns, `names` is a new Map, and `cardIdsNamedInView(view)` is a new Map, so every memoised `Row` of the open turns re-renders on every frame Forge sends | read the deps: `[view?.players]`, `[view]`, `[players]`; `Row` takes `ids` and `names` | key `players` on an id/name/life signature string, key `ids` on the drawn card names, or skip the log's work while `!logOpen`. Measure: React Profiler commits of `GameLog` per view late in a long game | ±5 | low | likely |
| MU-12 | perf | play/Board.tsx:4576-4579 (`draw` → `geometry()`), 1997-2007 (`previewPlayedTo` → `liveViewerGeometry()`), 1671 (`columnPitch`) | an arrange drag and a cast drag rebuild the whole viewer geometry on every pointermove: `querySelectorAll` over every slot, `getBoundingClientRect` per pile, `columnPitch` per slot (a forced layout each move) | read the call chain; nothing caches between moves | measure the geometry once on lift and invalidate it on a frame/`relayout`. Measure: forced-layout count per pointermove on a full battlefield in a trace | +5 | med (snap must follow a board that moves mid-drag) | likely |
| MU-13 | perf | deck/pan.ts:229,271, deck/DeckEditor.tsx:615-630,673,769 | each pan/pinch/wheel move calls `setView` with no frame throttle; `DeckEditor` re-maps the pool and piles; `EditorCard` is not memoised and gets new `toMain`/`flash` closures; build mode calls `copiesOf(deck, name)` twice per result per render | read the handlers | write the surface transform from a ref (like edgeCue), or memoise the cards so only the transform node changes; one name→count map per render. Measure: Profiler commits/s while panning a 45-card pool | +5 | med (deck-build-layout, w90e-editor e2e) | likely |
| MU-14 | paths | screens/ConstructedScreen.tsx:22-34, screens/magic-room-ui.tsx:329-1100 | a re-export barrel: 11 production files (DeckTile, LibraryCards, LibraryScreen, TableCard, five gauntlet/*, pod/PodSpectators, stats/StatsDecks) import the deck chooser (`DeckChooser`, `DeckArt`, `CROWN`, `draftedDeckOf`…) via ConstructedScreen from the 3,358-line magic-room-ui.tsx | read both files | move :329-1100 to `screens/deckChooser.tsx`, point importers at it, delete the barrel block. Grep built paths after the move (memory: move codemods miss built paths) | −15 (and splits the largest file) | low | verified |
| MU-15 | util | play/live/match.ts:1876-1893, 1915-1928, 1996-2007, 3591-3593, 3944-3955, 3987-3988, 4084-4085 | `match.lastInvalid = …; match.stats.invalid += 1; notify(match); return;` 11 times, and "for match X, not Y" three times | read each site | `refuse(match, errors)` and `otherMatch(match, what, id)` | −25 | low | verified |
| MU-16 | dup | screens/magic-room-ui.tsx:1401-1420 vs 1473-1488; 1961-1977 vs 2026-2038 | the join-outcome handling (refused → `need`/`wrong`, rate-limited, else message) is written twice in one component; so is the start-match `.then(ok → openNewMatch / else refusal)` | jscpd both pairs; read both | local `onJoin(join, fallback)` and `runStart(promise)` | −22 | low | verified |
| MU-17 | dup | screens/magic-room-ui.tsx:1138-1149, screens/pod/PodLobby.tsx:60-77 | two hand-written "one write at a time" queues (`busyRef`/`later` vs `inFlight`/`later`/`act`) for the same rule (a press during a write waits) | read both | one `useSerialWrites()` hook | −15 | low | verified |
| MU-18 | dead | screens/pod/wire.ts:62-73 | `parsePodView` is used only by pod/wire.test.ts and constructed.test.ts; room bodies are parsed whole by rooms/api.ts `parseRoomView` | `git grep -w parsePodView` | delete it and its tests | −12 (+ tests) | low | verified |
| MU-19 | dead | replay/transport.ts:33-37, front/FeaturedMatch.tsx:71,82-83,212,266 | `REPLAYS_ON = true` is a finished kill switch: its only reader is FeaturedMatch's `replayFallback` default, and `replayFallback: false` is passed only by FeaturedMatch.test.ts:85 | `git grep REPLAYS_ON\|replayFallback` | drop the constant and the prop; the fallback is always on | −6 (+ one test) | none | verified |
| MU-20 | dead | games/magic/ui/package.json:23,29; apps/ui/package.json:25 | `@wolffm/rooms-client` and `socket.io-client` are imported nowhere in games/magic/ui (the four hits are comments: match.ts:1121, replay-server.ts:7, match.test.ts:3, BundleSlot.test.ts:232); game-ui declares both itself. `@wolffm/watchparty-ui` is reached only by apps/ui/src/room/RoomShell.test.ts:53-55 (`vi.mock`) | grepped `from`/`import(` for both names; shared-vendor's list does not name them | remove the two from magic-ui; move watchparty-ui to devDependencies in apps/ui (do NOT delete: the mock needs it resolvable) | −2 | low (lockfile churn) | verified |
| MU-21 | dead | apps/ui/src/play/harness.{html,tsx}, apps/ui/src/play/live/harness.{html,tsx}, play/fixtures.ts:81-86 (`boardFromFixture`) | two manual dev pages (124 lines); reached only by their own html and one README line (games/magic/server/src/play/README.md:772); no e2e, script or workflow opens them. The fixture harness is `boardFromFixture`'s only caller; its header still says "this lane does not own App.tsx". `pnpm dev` (whole app on :9300 with zero keys) now covers looking at a live board | `git grep` for every path form (`play/harness`, `live/harness`, `harness.html`); the only other hits are scripts/codemods/magic-ui-move.ts:59-63 (a finished codemod's path list) | delete both pages, `boardFromFixture`, the README line. Ask the operator first: a manual workflow is invisible to grep | −130 | low | likely |
| MU-22 | dup | front/UpcomingCard.tsx:62-73, front/WildcardCard.tsx:332-343,352-357, packages/game-ui/src/front/Gallery.tsx:56-70 | both skeletons hand-copy `Gallery`'s header/arrow markup with ghost spans; WildcardCard also copies the dots foot | baseline jscpd; read all three | `GallerySkeleton` beside `Gallery` (platform, generic) | −12 | low (front-podium e2e reads the ghosts) | verified |
| MU-23 | truth | screens/tableActions.ts (`LiveSeat`/`LiveTable`), games/magic/server/src/http/table-actions.ts:483, games/magic/server/src/play/match.ts:683 | the admin live-table shape is mirrored by hand and cast unchecked (`body.tables as LiveTable[]`); ALREADY drifted: `unshown` optional in UI, required on server; UI omits `players`, `series`, `life`, `restoreLossy` | read both | a zod schema in `@hadoku/shared`, only if the admin tools grow | +10 | low | verified |
| MU-24 | truth | screens/pod/wire.ts:22,25, packages/shared/src/pod.ts:208, packages/platform-wire/src/seats.ts:9,12 | `POD_AI = 'ai'`, `POD_CLOSED = 'closed'` and `isPodAi`'s literal copy the platform's `AI_SEAT`/`CLOSED_SEAT` (agree today) | read all | import the platform constants | −2 | low | verified |
| MU-25 | truth | screens/tables.ts:50 vs games/magic/packages/carddata/src/formats/format-family.ts:27; screens/DraftLobby.tsx:109-113 vs packages/shared/src/pool.ts:20-23 | `FormatFamily` declared twice; `sourcesEqual` is the shared (private) `sameSource` plus a null check (both agree today) | read both pairs | type-only import; export `sameSource` and use it | −5 | none | verified |
| MU-26 | truth | play/live/LiveBoard.tsx:2696-2697,2699-2704, play/portrait.ts:98,116,128,135 | LiveBoard listens on the literal `'cardtable:zoom'` instead of `ZOOM_EVENT`, and builds the reset/step `CustomEvent`s inline while portrait.ts has `dispatchZoomEvent` for the third event (agree today) | grep | use `ZOOM_EVENT`; add `dispatchZoomReset`/`dispatchZoomStep` beside `dispatchZoomEvent` | 0 | none | verified |
| MU-27 | truth | play/live/LiveBoard.tsx:509-515, games/magic/server/src/play/auto.ts:1109 | Forge's "Priority: " prompt sentence is matched by a regex on each side (agree today) | grep `^Priority` | one export in `@hadoku/forge-wire` (both sides are Magic, GPL; no fence issue) | −1 | low | verified |
| MU-28 | util | play/live/presence.ts:513-528 vs 592-610 | `send` and `sendHandMove` build the same `PresenceMessage` | jscpd 516-525 ≡ 599-608 | `messageAt(pointer, {arranging, handMove})` | −8 | low | verified |
| MU-29 | dup | screens/pod/swiss.ts:235-241 vs 264-271 | the same get-or-create on `byNet`, twice | jscpd | hoist `groupFor` | −6 | low | verified |
| MU-30 | util | play/live/departures.ts:519-530, play/live/mill.ts:241-249, play/live/pt-impact.ts:145, play/live/gestures/marquee.ts:22, play/Board.tsx:1980 | an overlay stand-in placed at a card's box relative to the overlay (`left/top/width = at - box`, `--card-w`) is written five times | jscpd departures.ts:522-528 ≡ mill.ts:243-248; grep | `placeOver(el, at, box)` | −8 | low | verified |
| MU-31 | dead | screens/DraftLobby.tsx:92, apps/ui/src/embed/contract.ts:14,16, apps/ui/stylesheet.ts:27, sound/queue.ts:98 | surplus exports: `export { podDealable }` exists only so magic-room-ui.tsx:192 can import it via DraftLobby (import from pod/wire.ts); `GameBundleIdentity`/`MountedGameBundle` re-exports nobody imports; `STYLESHEET_MODULE` used only in its own file; `QUEUE_CHOICES`/`emptyCells`/`queueCells` test-only | `git grep -w` each | drop the exports/re-exports | −4 | none | verified |
| MU-32 | perf | screens/SoundSandbox.tsx:97,125 | the `setTimeout` that ends playback is not pushed into `timers.current`, so unmount/stop does not clear it | read | push it into `timers.current` | 0 | none | verified |
| MU-33 | perf | front/FeaturedMatch.tsx:130-140 | the featured-match camera reads two rects and a `querySelector` and writes `transform`/`dataset.captureRegion` every frame even when nothing changed (batched by `everyFrame`, stopped while paused) | read | skip unchanged writes. Measure `paint_ms`/style recalcs on the idle front page | +2 | low | suspect |

## MU-1 and MU-2: the two utility extractions carry most of the lines

These two are separate jobs. MU-1 is React lifecycle: a mounted flag around a promise. MU-2 is HTTP: reach the server,
read the body, validate it, and put the server's sentence into the error. Many sites do both: an effect calls an
api.ts function. Land MU-2 first. It is pure functions with tests that pin the wording, and it leaves each MU-1 site
shorter and more uniform before the hook is written. Neither helper exists anywhere in the platform today. Both are
generic, so they belong in `packages/game-ui` (MIT): no Magic import and no GPL header. `scripts/layers/ratchet.test.ts`
will hold that line.

## MU-4: the snapshot reset

`adoptSnapshot` is the reconnect/resync path. It hand-maintains a list of what to forget, and `dropOpenInput` is the
canonical list for "everything this seat could still answer or press". The two lists already differ by 22 fields,
listed in the table. Each field the snapshot keeps is either re-sent by the server after the snapshot, so keeping it
does no harm, or it is a stale-UI bug after a reconnect, for example a "Waiting for X…" line (`waitingOn`), a refused
shake (`refused`) or a held offer (`offerHold`) that outlives a resync. The refactor is mechanical: call
`dropOpenInput` first, then the snapshot's own extra resets. It changes behaviour exactly where the lists disagree, so
it needs a reconnect spec that pins which of those fields should survive. Write that spec first (memory: a report
becomes a failing spec first).

## MU-10 to MU-12: the board's perf candidates, all unmeasured

None of these is measured, and the brief forbids guessing numbers. Each gives the hot path and what to measure:
- **MU-10:** a portrait lane fires `scroll` every frame of a swipe.
- **MU-11:** the hidden logbook rebuilds on every Forge frame, because Forge frames are the main source of
  `match.revision`. `notify` runs from 47 sites; `relayout` wakes subscribers without a new revision and does not
  re-render.
- **MU-12:** every pointermove of a drag forces a layout.

The board already reports its own share of a slow stretch (`addWork('board', …)` at play/Board.tsx:5323). So MU-11's
effect, at least, shows up in the existing `frames` telemetry before and after the change.

## MU-7: the mutation scripts

They were written as "a control is decorative until it has been watched failing", and that is a good rule. As shell
scripts nobody runs, though, they have already rotted: mutate-asks.sh cannot apply 2 of its 5 mutations against
today's match.ts. Delete them, and make the two sequencing guarantees (duplicate drops, gap resyncs) explicit vitest
cases if they are not already.

## Checked and NOT a finding

- **`apps/ui/src/fit/{deck,pod,draft-load}.{html,tsx}`:** knip lists them as unused, but they are live. e2e serves
  them through the app's own Vite config (`e2e/fit-pages.ts:25,102`, and the specs deck-build-layout, pod-fit,
  draft-fan-fit, draft-layout-modes, draft-pick-flight, w79e-draft-visuals and wperf3-draft-open). The jscpd clone
  fit/deck.tsx:78-86 ≡ fit/pod.tsx:31-41 is six lines of page boot, not worth a helper.
  - Trivia: `e2e/fit-pages.ts:2` and `:95` say `games/magic/ui/src/fit/*.html`, but the pages are in
    `apps/ui/src/fit/`.
- **Test infrastructure inside `src/` is not dead:** `play/live/jvm-harness.ts`, `replay-server.ts`,
  `prompt-driver.ts`, `game-driver.ts`, `*.testing.ts` and `play/prompts/{fixtures,testing}.ts` are reached by the
  `*.test.ts` and `*.jvm.test.ts` suites.
- **Test-only exports are test seams:** for example `forgetPlacements`, `forgetPendingPlaced`,
  `forgetHeldArrangements`, `resetCubeArtForTests`, `setHoldClock`, `warmMatchesWith`, `visibleCopies`,
  `forgetOpponentsRevealed`, and about 200 timing constants (`*_MS`) exported so tests pin them. Keep them.
- **`ANSWER_TESTID` (play/prompts/answer-table.ts:62):** used by `prompt-driver.ts` throughout.
- **Listener balance in play/:** play/Board.tsx's resize, zoom, touch, keydown and pointer listeners are all removed
  in their cleanups (4351-4355, 4398-4402, 4494-4506, 4619/4679, 4719-4729). play/inspect/index.ts:937-945 removes
  its scope listeners. The listeners at inspect/index.ts:651,710 and placed.ts:1249,1518,1560 sit on elements those
  modules create and discard. The only leak is MU-10.
- **rAF loops without `cancelAnimationFrame`:** all are bounded. arrow.ts:493-509 ends at `CLOSE_MS` and when the svg
  is disconnected; presence.ts `seek(frames-1)` counts down; the rest are one-shot.
- **`CardOnBoard` memo (play/Board.tsx:2786-2843):** a deliberate per-card comparator. Card objects are kept by
  identity (`keepUnchangedCards`), and the LiveBoard callbacks are `useCallback` (LiveBoard.tsx:2530,2536). One risk
  remains: `cardFacts` must list everything `CardOnBoard` reads off `interaction`, and the code says so in a comment.
  It is a documented hazard, not a drifted copy.
- **Growth of the match's arrays:** they are bounded. `says` is capped at `SAYS_KEPT` = 2000 (match.ts:4459), hits
  and faceHits at 64 (3842-3851), and rolls and flips at 8. `settled` is cleared on every join ack (3608).
- **The two `ZONE_LISTS`:** play/adapter.ts:1999 and replay/player.ts:157 hold different zone lists for different
  jobs: the stack's "card left" check, and the replay's drawn zones.
- **Same-named helpers across files:** `rectOf`, `overlaps`, `pct`, `faceOf`, `seatOf`, `spotOf`, `turnOf`, `within`,
  `ART_WAIT_MS`, `ZOOM_MIN`/`ZOOM_MAX`, `refusalOf` and `useFitScale` share a name but have different signatures or
  semantics. The `ZOOM_*` pair in deck/pan.ts and in play/portrait.ts are different surfaces.
- **`defaultFetch`:** defined four times (front/events.ts:23, replay/transport.ts:277, rooms/event-forms.ts:25,
  packages/game-ui/src/front/polls.ts:16). Each is one line, so a shared export would not save anything.
- **knip "Unlisted dependency `@hadoku/themes`" in screens/tokens.test.ts:** a false positive. The file reads
  `node_modules/@wolffm/themes/src/style.css` through a `URL`, and `@wolffm/themes` is declared.
- **`warmRoom` vs the room screen's catalogue load:** one path. rooms/warm.ts prefetches and hands the result in as
  `warm`.
- **`SeatBar.tsx` vs game-ui `SeatChip`:** different jobs.
- **Pack, pool and card lists:** `CardTile` is memoised (4× `memo(`), and PackView's scroll handler is throttled by
  `everyFrame` and cancelled on cleanup.
- **`draft/connection.ts` vs `draft/socket.ts`:** a documented projection of the socket's state, not a second source.
- **Timers and listeners outside play/:** checked and balanced, except MU-32. Those checked: deck/pan.ts:295-307,
  stats/StatsDecks.tsx:172, rally/RallyEmbed.tsx:73,104, front/WildcardCard.tsx:191,287, replay/player.ts:364-433
  (one interval, cleared at 384), draft/socket.ts (cleared at 333 and 401), rooms/warm.ts:90.
- **Inline style objects in TSX:** the 6 `style={{` in play/Board.tsx and those in deck/DeckEditor.tsx:615-859 are
  per-value dynamic (transforms, flex-grow, bar heights). There is no repeated static style object.
  `filter(Boolean).join(' ')` class builders appear only twice in the area.
- **`SET_BLOCKS` (magic-room-ui.tsx:427):** the only set-to-block table in the repo, so nothing can drift. It is
  sparse, which is a product gap rather than a refactor.
- **`sound/queue.ts`:** not a shim; it is the Magic half `createSoundQueue` needs.

## Count per kind

dead 8 (MU-5, 7, 8, 18, 19, 20, 21, 31) · dup 6 (MU-9, 16, 17, 22, 29, 30) · paths 2 (MU-6, 14) ·
truth 7 (MU-3, 4, 23, 24, 25, 26, 27) · perf 6 (MU-10, 11, 12, 13, 32, 33) · util 4 (MU-1, 2, 15, 28).
Total 33. Estimated net if all are taken: about −700 to −800 non-test lines, most of it MU-1, MU-2, MU-7 and MU-21.

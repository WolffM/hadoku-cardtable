# performance: refactor findings

Scope: kind 5 (performance) across the runtime code, tests excluded. Read in
`.claude/worktrees/refactor-scan` (d4a29b555). Production facts below come from read-only
sources only: the `capacity` service events (monitoring D1, 2026-11-29 19:00Z to 11-30 06:45Z),
the prod PM2 log (`~/.pm2/logs/cardtable-out__2026-11-29_17-31-10.log`, 00:15Z to 01:31Z, the
middle of Draft Major #1), the recordings and draft snapshots under `~/srv-data/cardtable/`, and
`/tmp/cardtable-play-claws/`. No process was touched.

## What the RSS growth actually was (from `capacity`, prod)

| when (UTC) | matches | heapMb | heapTotalMb | rssMb | externalMb |
| --- | --- | --- | --- | --- | --- |
| 11-29 22:58 | 0 | 386 | 398 | 619 | 16 |
| 11-29 23:43 | 3 | 470 | 588 | 870 | 24 |
| 11-30 00:18 | 3 | 725 | 822 | 1120 | 18 |
| 11-30 00:23 | 3 | 815 | 915 | 1293 | 19 |
| 11-30 01:53 | 2 | 727 | 838 | 1500 | 19 |
| 11-30 02:13 | 0 | 667 | 814 | 1248 | 17 |
| 11-30 04:13 | 0 | 360 | 492 | 1246 | 17 |
| 11-30 04:40 (after the 04:35 restart) | 0 | 306 | 312 | 516 | 13 |

- **Live matches cost ~100 to 150 MB of V8 heap each, and the cost grows over a match's life**
  (3 matches: 470 MB at 23:43, 815 MB at 00:23). After the last match ended the heap fell back
  to ~360 MB within two hours; RSS stayed at ~1245 MB until the restart. So the 575 MB to 1.5 GB
  RSS is a peak live heap that V8/malloc did not hand back, not a leak. `external`/`arrayBuffers`
  never moved (13 to 40 MB): Buffers and native memory are not it.
- **The idle heap is ~310 MB** (0 matches, 24 to 27 rooms, 40 to 41 drafts).
- PF-1 explains the per-match growth: the history compaction that was built to keep each
  channel at one turn's frames does not run in production.

## Findings

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PF-1 | perf (+truth) | `games/magic/server/src/play/history.ts:58,122`; `games/magic/server/src/stats/facts.ts:99,168,226,247`; `games/magic/server/src/play/match/forge-frames.ts:141` | The game object's key is hardcoded as game id 1. Since many matches share a JVM (2026-10-27) the id is not 1: history compaction never runs, the stats tally counts nothing, `stackTopHostCardId` is always null | Prod recordings' `setGameView` game ids: m-69d2611fdd99 = 4, m-b31ee2acaa1e = 7, m-a55bfa30a67d = 17. With no game at key `game:1`, `now` is always 0 (history.ts:122), so `compact()` (its only caller) never fires | One `gameOf(state)` in forge-wire `state.ts` (the one `_type === game` object, or the key the first `setGameView` names); delete the three constants and the six scans of PF-6 | -6 | medium: compaction turns on for the first time on non-first games, so any bug in `compact()` goes live; stats change meaning (turns, play counts, onPlay come back) | verified |
| PF-19 | perf | `games/magic/ui/src/play/live/match.ts:3752-3779` (`statePacket`), `:3793-3794`; `games/magic/ui/src/play/fold.ts:102-125,147-153` | In the browser, every state frame turns the whole held state back into a packet (`Object.fromEntries(match.state)` plus 13 side tables as arrays) and refolds it from nothing. That is a copy of every object, `withoutNulls` on each, and a rebuild of every side Map, so the cost grows with the game, not with the delta | read (the doc at `:3745-3750` says so on purpose) | Move `foldPackets`' per-packet body into `fold.ts` as `applyPacket(state, tables, packet)`; the live path applies new packets onto `new Map(match.state)`; delete `statePacket` | -30 | low/medium (fold rules unchanged, one owner) | verified |
| PF-2 | perf | `packages/game-server/src/room/lobby.ts:520-565`; `@hadoku/rooms-server` `dist/store/fileStore.js:73-85` | Every room mutation is written with `openSync`/`writeSync`/`fsyncSync`/`renameSync` on the event loop | `~/srv-data` is btrfs, 78% full; fsync latency there is unbounded. 21 `persist(` call sites in lobby.ts | Queue through the existing `SnapshotWriter` (`packages/game-server/src/persist/snapshot-writer.ts`, async, coalesced per file, `drainSync` on exit), as drafts already do | +4 | low/medium: a crash between change and write loses that change (same trade drafts already make) | verified (code); stall share likely |
| PF-3 | perf (host RAM) | `packages/game-server/src/play/host.ts:674-682` (append), `:899-929` (`matchEnded` closes, never unlinks); `packages/game-server/src/play/placement/coordinator.ts:9,369` | A match's bridge stream (`<workDir>-claws/<node>/<hostId>/<matchId>.jsonl`) outlives the match, and a claw JVM's mirror dir outlives its JVM. Nothing sweeps `-claws` | Now: 120 `.jsonl`, 131 MB on tmpfs (`/tmp/cardtable-play-claws`), dirs back to 2026-11-28, 1.0 to 5.3 MB per match. tmpfs is RAM charged to the cgroup, not to node RSS | Unlink the stream in `matchEnded` unless handed over or degraded; remove a remote JVM's dir when it exits or retires; at boot sweep `-claws` dirs whose `jvm.json` names no match | +8 | low (a handed-over match keeps its stream) | verified |
| PF-20 | perf | `games/magic/ui/src/play/live/match.ts:3812-3815,4347,4191`; `games/magic/ui/src/play/adapter.ts:1985-1998` | Every non-state frame (prompt, buttons, selectables, highlight, message) still runs `redraw`: a full `toBoardView` plus `keepUnchangedCards`, which always returns a new view and new `players` arrays. So every view-keyed consumer reruns 4+ times per priority window. A `showPromptMessage` with a new card redraws twice (`:4191` and `:4347`) | read | Return without redrawing when `!changed`; redraw explicitly where `dropOpenInput` relies on the fall-through; have `redraw` keep `before` when nothing changed | +3 | medium (check every adapter input `redraw` reads) | verified |
| PF-4 | perf | `packages/game-server/src/play/recording/writer.ts:296-310` (buffer), `:222-225` (stringify all at end); `games/magic/server/src/play/recording/recorder.ts:148,417-438` | The recorder keeps every public line as live objects until the match ends; 61 to 69% of it is the pointer at 10 lines/s, each carrying `matchId`, nulls and 17-digit floats | m-b31ee2acaa1e.public: 6.03 MB JSON, 12,571 lines, presence 4.14 MB / 10,349 lines; m-698f5e98eb6a: 4.16 MB, presence 2.54 MB | Pipe each line through `createGzip()` to a temp file and rename at finish (no buffer, no end-of-match stringify); drop `matchId` and round x/y to 4 places in presence lines | ~0 | low: the replay reader is unchanged except the dropped field | verified |
| PF-5 | perf | `games/magic/server/src/play/visibility.ts:1178,1192,1199,1206,1213,1220,1230,1237,1245,1252,1262,1272,1282,1304,1398,1403,1440` | 14 sibling filters and `visibilityOf`/`cardAt`/`learn` rebuild the zone index from the whole raw table, though `zonesNow` (`:917-919`) is always current after `project()` | Every applyDelta carries all 12 siblings (346/346 in m-b31ee2acaa1e). Runs once per projector, 3 projectors per raw state frame. `raw` changes only at `:1139` and `:1321-1329` | `const zones = zonesNow ?? indexZones(raw)` in one `zones()` helper; reuse `visibilities`' faces instead of the second `cardsAndFaces()` (`:925`, `:1144`) | -12 | low | verified |
| PF-6 | perf | `games/magic/server/src/play/visibility.ts:942,1425,1431,1473,1477,1480` | `turnNumber`, `phase`, `activePlayer`, `stackTop*`, `gameNow` each spread every raw object into an array to find the one game object | Called per state frame (`noteLive` → `live()`, forge-session.ts:1619-1622), per frame per seat (`watchedSeat`, :1857), per pointer message (play/socket.ts:1382 → `activeSeat` :1863, up to 40/s per seat), per log line (:2831), per window (`notesOf` :2899) | Same change as PF-1: `raw.get(gameKey)` | (in PF-1) | low | verified |
| PF-7 | perf | `games/magic/server/src/plugins/play.ts:131-135`; `packages/game-server/src/room/watching.ts:53-60`; `games/magic/ui/src/screens/magic-room-ui.tsx:1440-1448`; `games/magic/ui/src/screens/matchFollow.ts:33-50` | Every turn or life change in any table pings the room feed, and every follower (the room screen and every board) re-reads the whole room | Prod 00:15 to 01:31Z: `GET /api/rooms/r-f7a9fa976da4` 7,678 times (avg 4.6 ms, max 15), `GET /api/tables/rooms/:id` 1,909; together 86% of the window's HTTP lines. The feed coalesces only within one tick (`rooms-server` `book/feed.js` `setImmediate`) | Coalesce per room in `attachRoomFeed` (trailing 250 to 500 ms); put a table's live facts on the feed message so a board need not GET the room for them | +10 | low (a screen learns of a change ≤0.5 s later) | verified |
| PF-21 | perf | `games/magic/ui/src/play/live/LiveBoard.tsx:3339`; `games/magic/ui/src/play/live/log/GameLog.tsx:283-291` | The game log is always mounted (only `hidden`), and its `players` memo is keyed on `view?.players`, which is new every redraw. So `buildLog` over ≤2,000 lines and `cardIdsNamedInView` run on every envelope with the log closed | read | Key `players` on an `id:name:life` string; mount `GameLog` only while `logOpen` (`e2e/lg-gamelog.spec.ts` opens it first) | +1 | low | verified |
| PF-22 | perf | `games/magic/ui/src/play/adapter.ts:2034,2080-2112,2165-2172,1958-1999` | `toBoardView` rebuilds every visible card (mana parse, oracle regex, relations) and then deep-compares each one against the old card to keep its identity. It also spreads the whole state to find the game object (`:2034`, same pattern as PF-6) | read | After PF-19 an untouched `WireObject` keeps its identity: cache `BoardCard` by (card object, face object, its side facts) and skip both build and compare. Use the PF-1 `gameOf` for `:2034` | +20 | medium (`toBoardCard` reads other objects too) | likely |
| PF-8 | perf | `games/magic/server/src/room/draftRooms.ts:669-672,709-713` | Each pick runs `JSON.stringify` of the whole draft in the `state` setter; the writer coalesces the write, not the stringify | 41 draft snapshots on disk, ~400 KB each (15 MB). An 8-human pod is ~360 human picks | `writer.write(file, () => text)`: serialize when the job starts, so a burst stringifies once | +3 | low | verified (cost per pick unmeasured) |
| PF-9 | perf (idle heap) | `games/magic/server/src/room/draftRooms.ts:116-122` (No GC), `:889-897` (`delete` unreachable) | Every draft ever dealt stays in memory and is restored at every boot | `capacity` drafts = 40 to 41 all day; 15 MB of JSON on disk, part of the ~310 MB idle heap | Unload a draft once its room is past deck building (keep the file; load on `find`) | +15 | medium (a late reader must reload) | verified (share of heap unmeasured) |
| PF-10 | perf | `games/magic/server/src/http/preview.ts:507-520,604,627-632` | Each new link-preview card is rasterised on the event loop, and resvg reloads the 20 MB `NotoSansCJK-Bold.ttc` on every render | Font file is 20,050,760 bytes; `@resvg/resvg-js` exports `renderAsync` (index.d.ts:50) | `await renderAsync(svg, opts)` (libuv pool) | 0 | low | verified (ms unmeasured) |
| PF-11 | perf | `games/magic/server/src/play/match/forge-session.ts:2339,2402,2543,3146,3244,3262,3349,3366,3383,3413` (+`:2242,2272`) | `notesOf` + `readPromptFacts` are recomputed by each decider for the same window, up to ~8 times; the doc at `:2940-2957` says once | ~5,000 windows per 76 min in prod (`prompt-withheld` 3,865 + `prompt-forwarded` 1,114). `notesOf` spreads raw (PF-6), walks the battlefield, and for an own spell calls `cardAt` per actionable id (PF-5) | Compute once in `decideWindow` and pass it to the deciders | -5 | low | likely |
| PF-12 | perf | `games/magic/server/src/play/match/forge-session.ts:1354`; `forge-frames.ts:101` | A reconnect re-sends every `says` frame (≤2,000 per seat) as its own envelope, each through `emitPerRecipient` and a `socket.emit` encode | 206 `joined` per 76 min in prod | One batched envelope (or the snapshot) for the log | ~+5 | medium (wire change) | likely |
| PF-13 | perf | `games/magic/server/src/play/socket.ts:671-679`; `rooms-server` `dist/emit.js:102-117` | The watcher channel is encoded once per watcher socket | `emitPerRecipient` calls `socket.emit` per client, and every watcher gets the same envelope | `io.to(watcherRoom).emit` (encoded once) for `WATCHER_SEAT` | +5 | low | likely |
| PF-23 | perf | `games/magic/ui/src/play/live/LiveBoard.tsx:2038,2542`; `Board.tsx:5132,5347-5352,3437-3439,2790-2808` | `Board` re-renders on every envelope: `interaction` and four handlers are new objects per render, so `Board`'s `interaction` memo misses and `placed.notify` → `zonesOf` reruns every commit; `sameCardProps` allocates two 16-entry arrays per card per commit | read | `useCallback`/`useMemo` the handlers, `interaction` and `subscribe`; PF-20 removes most commits anyway | +8 | low | verified |
| PF-24 | perf | `games/magic/ui/src/play/live/LiveBoard.tsx:680-702,713` | While the other seat decides (about half a game), `WaitingPop` forces layout every 250 ms: two `getBoundingClientRect` plus one per stack element | read | Run `step` from the match's relayout signal, or only while the stack is non-empty | -3 | low | verified |
| PF-25 | perf | `games/magic/ui/src/replay/player.ts:377-381,410` | Replay playback scans the frame times from 0 on every 50 ms tick | read | Start the scan at `delivered` | 0 | none | verified |
| PF-26 | perf | `games/magic/ui/src/play/live/frame-watch.ts:83,306-309` | The frame watcher's `MutationObserver` watches every attribute and text change in the document; a running match clock changes once a second against `QUIET_MS = 1000`, so the rAF loop may rarely sleep in clocked games | not measured | `attributeFilter`, or ignore mutations under `.match-clock` | +2 | low (telemetry only) | suspect |
| PF-14 | perf (leak) / truth | `games/magic/server/src/play/socket.ts:612-621` vs `:974-976`, `:1462-1470`, `:1552-1558` | `forget` clears four of the six `matchId#…` maps; `grips` (no cap) and `offered` (cap 512) are left, and `letGo` never runs for a freed match | read | Add both maps to `forget`'s list | 0 | low | verified (tiny) |
| PF-15 | perf / truth | `games/magic/server/src/play/match/forge-session.ts:2856`; `history.ts:145` | The watcher history keeps every log line of the match (non-state frames survive compaction) while a seat keeps ≤2,000 (`SAYS_KEPT`) | read | Same bound as `SAYS_KEPT` | +2 | low | verified |
| PF-16 | perf | `forge-session.ts:1807`; `stats/facts.ts:224-234` | Every seat folds its own `PlayTally` per state frame; `matchFacts` reads one | read | One tally per match, fed from the watcher source | -3 | low | verified |
| PF-17 | perf | `games/magic/server/src/http/replays.ts:458-486` | A replay's detail route parses the whole recording and `res.json`s it per request (6 MB for the longest) | Edge-cached by `replayCache`, so only cache misses pay | Cache the body per (id, mtime), or stream the stored lines | +10 | low | likely (rare) |
| PF-18 | perf | `games/magic/server/src/pools/catalog.ts:179-183,341` | `swap()` parses the 36 MB catalog with `readFileSync` + `JSON.parse` + a Zod pass on the event loop | Only when Scryfall changed: one swap in 7 days (11-24); the 24 h timer runs from boot, so it can land mid-event | Parse in the build worker and post the state back | +10 | low | verified (rare) |

## PF-1: the game key, and why the heap grows during a match

`history.ts` was written (2026-11-02, d9f5f9830) to keep each channel's snapshot at one turn:
*"2.08 MB at the end of a 26-minute game, sent again on every join, reconnect and resync, for a
board that is 167 KB folded"*. It decides a new turn by reading `board.get(GAME_KEY)` with
`GAME_KEY = deltaKey(DELTA_TYPE.game, 1)`. Forge numbers games per JVM, and since 2026-10-27 a
JVM plays up to `MATCHES_PER_JVM` matches. Prod recordings show game ids 4, 7 and 17. For those
the key misses, `now` is 0 forever, and the history keeps every state frame of the game on both
seats and on the watcher channel. That is three whole-game copies per match, built from fresh
objects per projector, and every join, resync and new watcher is sent the whole game.

The same constant breaks the stats facts: `createPlayTally` returns early on `turn < 1`, so
`cardsDrawn`, `landsPlayed`, `lifeLost`, `spellsCast` are 0, `turns` is null and `onPlay` is absent
for every match whose game is not id 1. `forge-frames.ts:141` (`stackTopHostCardId`) is always
null for them, so a "waiting for X to decide" line loses its card name.

**Measure:** frames and JSON bytes of each snapshot in the `joined` log line; heapMb per live
match before and after the fix (expect most of the 100 to 150 MB to go); stats rows with
`turns: null` since 2026-10-27.

## PF-2: sync fsync per room write

`Lobby.persist` → `FileRoomStore.saveSync` does mkdir, open, write, **fsync**, close and rename
on the event loop for every join, ready, deck, table, pod round and series change. On a busy
btrfs volume one fsync can take tens to hundreds of milliseconds, the same size as the 119 ms
worst stall of the event. **Measure:** wrap `saveSync` with `performance.now()` and log ms per
room write (p50/p99 and count per minute) beside `loopMaxMs`.

## PF-3: tmpfs streams

`persist()` appends every bridge line for a match to `<dir>/<matchId>.jsonl` so a restarted server
can replay it. `matchEnded` closes the descriptor but leaves the file, and claw JVM dirs under
`<workDir>-claws/` are never removed (the coordinator's header says the local boot sweep must not
read them; nothing else does). Read now: 131 MB in 120 files, from 2026-11-28 on. It is not node
RSS, but it is memory the PM2 cgroup is charged for. That cgroup is the one whose `MemoryHigh`
stalls the tunnel. **Measure:** `du -sh /tmp/cardtable-play-claws` daily; the cgroup's
`memory.stat` `shmem`.

## PF-4: the recorder's buffer

`createMatchRecordingWriter` holds `publicLines` (every watcher envelope, pointer line and relay)
as objects for the whole match, then stringifies them all synchronously in `flush`. The pointer is
recorded at 10 a second with every field. **Measure:** log `lines.length` and `text.length` in
`flush`; heap snapshot of a long PPE soak match, retained size of the session.

## PF-5 / PF-6: per-frame projector work

Per raw state frame, each of the three projectors makes about 20 full passes over `raw`:
`playersNow`, `indexZones`, `grantsOf`, the player loop, `tableCards`, `cardsAndFaces` twice, the
game scan, and 12 sibling `indexZones`. The game scan is also run per pointer message and per log
line. **Measure:** a counter on `indexZones` and on the game scan per `project()`, and
`performance.now()` around `sendState`, logged as a per-match p95 at match end.

## PF-7: room feed fan-out

`liveChanged` fires on every change of turn, active player or life (`forge-session.ts:1662-1669`),
which in combat is several a second per table. Each fires `roomFeed.changed(roomId)` and every
socket following the room re-reads `GET /api/rooms/:id` (and the table route). With 40 to 47
sockets on one tournament room, one combat step is a burst of ~80 requests of ~5 ms each, all in
one poll phase. **Measure:** pings per room per minute, and requests per ping (edge log by
`path` and second); `loopMaxMs` during a burst.

## PF-19 / PF-20 / PF-22: the browser's per-frame work

The board in the browser has the server's problem in a second form. Every state frame refolds the
whole held state (PF-19), and every other frame still rebuilds the whole view (PF-20). The view
build then rebuilds and deep-compares every card (PF-22). All three grow with graveyards, exile
and libraries, not with the delta, so late game is the slowest part of every match on every
screen. PF-19 deletes code and makes PF-22's identity cache possible. Order: PF-19, PF-20, then
PF-22. The table numbers these 19 to 26 because they were found after the server rows; they are
placed by value.

**Measure:** time `foldFrames` and `toBoardView` separately (`performance.now()`, or the existing
`perf` telemetry's `work` labels in `service_events`) over a replay of the longest recording, at
turn 3 and turn 15. Also count `redraw` calls per `frame.method`, and React Profiler commits where
`Board`'s `view` changed.

## Candidates for RSS growth (where it grows, where it is pruned)

| what | grows at | pruned at | bound |
| --- | --- | --- | --- |
| Seat and watcher histories (PF-1) | `history.ts:105` `frames.push` | `compact()` `:123`, which never fires when the game id is not 1; freed with the match (`match.ts:772-783`) | the whole game, ×3 channels |
| Recorder `publicLines`/`actionLines` (PF-4) | `writer.ts:300-310` | session dropped at exit (`recorder.ts:373-374,455`) | the whole game |
| Projectors' `raw`, `sent`, `known`, `sentLook`, `libraries` (×3), recorder positions (×2), boards (×3), tallies (×2) | `visibility.ts:700-728`, `position.ts:111`, `history.ts:78`, `facts.ts:137` | with the match | about 8 board-sized maps per match |
| `says` per seat | `forge-session.ts:2756` | shift at `:2757` | 2,000 frames per seat |
| Watcher log lines (PF-15) | `forge-session.ts:2856` | never within a match | whole game |
| `EndedMatch` | `match.ts:776` | `:777-780` | 256, spec only |
| Draft rooms (PF-9) | `draftRooms.ts:877` `registry.seed`, boot restore | never | every draft ever (41) |
| `realisticByDraft` | `draftRooms.ts:968-971` | `:830-831` | per open draft |
| Play socket maps `arrangements`/`placements`/`placed`/`offered` | `socket.ts:1193,1416,1449,1506` | 512 cap each; `forget` `:612-621` (not `offered`) | 512 |
| `grips` (PF-14) | `socket.ts:1413` | drop, `letGo` | none, tiny |
| `connected`/`tabOf`/`online` | `socket.ts:995,1043,1045` | disconnect `:1546-1555` | live sockets |
| Preview PNGs | `preview.ts:608` | `:609-610` | 64 |
| `sets.ts` `cardsCache` | `sets.ts:195` | never | one entry per set code asked |
| Catalog `sortedPrintings` | `catalog.ts` `printingsOf` | swap | catalog size |
| Telemetry `last` / usage `perMinute` / client-events `sent` | `telemetry.ts:138`, `usage.ts:88`, `client-events.ts:69` | `MAX_KEYS`, per minute, per second | bounded |
| Replay index | `replays.ts:325` | `:324` when files go | one row per recording |
| tmpfs streams (PF-3, host RAM) | `host.ts:677-678` | never | every match since the dir was made |

## Checked and NOT a finding

- **`ended` (EndedMatch) map**: capped at 256 and holds a spec without its scenario (`registry.ts:52-80`).
- **`reported`, `perMinute`, `sent`, telemetry `last`**: each is pruned or capped (`socket.ts:872`, `usage.ts:87-89`, `client-events.ts:67-69`, `telemetry.ts:139`).
- **`users/store.ts` and `discord-events.ts` queues**: each tail deletes itself (`store.ts:79-80`, `discord-events.ts:83-85`).
- **`appendFileSync` per bridge line** (`host.ts:678`): a synchronous write, but to tmpfs (`/tmp`); microseconds. Its cost is the retention (PF-3), not the write.
- **`writeRecord`** (`host.ts:648-668`): sync and pretty-printed, but it runs per seat claim, snapshot or clock change, not per frame. The records are 93 bytes now.
- **Draft bot picks**: batched into one state assignment per bot turn (`room/socket.ts:458-466,484-487`), so PF-8 is per human pick only.
- **Room feed `setImmediate` coalescing**: it works within a tick; the fan-out in PF-7 is distinct changes over seconds.
- **`checkWaitingOn`/`waitingOnFor`** (`forge-session.ts:1150-1300`): called on most frames but reads only the seat's own fields and one board lookup; cheap.
- **Featured pick** (`featured.ts`): re-picked on `liveChanged` and every 15 s over a handful of matches; cheap apart from `live()`'s game scans (PF-6).
- **Catalog refresh build**: already on a worker thread (`refresh.ts:43-60`); only the swap parse is not (PF-18).
- **`external`/`arrayBuffers`**: flat 13 to 40 MB through the event. Buffers, resvg and zlib are not the RSS.
- **`match-frames` log line**: 16 lines of ~70 KB per 76 min, one per match end; negligible.
- **UI envelope parse**: the envelope is parsed for its shape (`match-wire.ts:710`) and the frame once (`match.ts:3982`); nothing is parsed twice. A join folds the history in one `foldPackets` pass. The one join cost is Zod over the whole snapshot, which PF-1 shrinks.
- **UI per-card memo**: it works, because `keepUnchangedCards` keeps card identity. The waste is upstream of it (PF-20, PF-22).
- **UI gesture paints**: coalesced to one per animation frame (`install.ts:861-868`). `placed.ts` measures boxes only when the stack is drawn on.
- **UI leaks**: `card-size` drops disconnected elements (`card-size.ts:110`); the dice, arrow and row-drag loops stop with their animation. `match.settled` gains one id per answer and is cleared on resync (`match.ts:1286,3608,4470`): kilobytes.

## Counts per kind

perf 26 (PF-1, PF-14 and PF-15 also truth), dead 0, dup 0, paths 0, util 0. Server 18 (PF-1 to PF-18), browser 8 (PF-19 to PF-26).

# paths-server: refactor findings

Read on `refactor-scan-2` @ e0b1c4dae (origin/main). Prod evidence read only: `~/.pm2/logs/cardtable-out*.log` (31 files,
11-02 → 12-01), `~/srv-data/cardtable{,-ppe}/recordings/`. `packages/forge-wire` does not exist; the wire package is
`games/magic/packages/forge-wire` (its envelope is generic: `packages/platform-wire/src/envelope.ts`).

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| PS-1 | dead · paths | http/replays.ts:66-71,155-214,464; play/visibility.ts:500-532 (`restampWatcherFrame`); plugins/recordings.ts:75 | The replay route's "recording from before faces carried their art" path re-projects a stored watcher stream with a **second visibility rule** (`players.some(cardVisibility(...) === 'full')`, Forge's grant alone, none of the live projector's remembered knowledge). No stream it would act on exists or can be written again | All 132 prod and 919 PPE public streams start ≥ 11-27/11-28 (v0.57.0, which stamped art, is 11-07); every one with an `env` line carries `"ScryfallId"` (2 prod `-eN` streams lack it and have 0 envs, so the path runs and changes nothing). Retention moved to a year on 11-29, after the 7-day sweep had removed every pre-11-22 stream. `e2e/replay-art.spec.ts:45` plants an inert `ScryfallId` so it never reaches this path | Delete `withRecordedArt`, `recordedArt`, `specDecks`, `STAMP_SLICE`/`STATE_METHODS`, `ReplaysDeps.artIds`, `restampWatcherFrame`; `PublicHeaderLine.art` becomes `string[]`; tests replays.test.ts:396-457, visibility.test.ts:1630-1673 | ≈ −80 (−106 test) | low | verified |
| PS-2 | paths · bug | play/recording/rebuild.ts:185-215 (`watcherFramesFrom`) vs match/forge-session.ts:1736-1741,1826-1932,2793-2891; match/watcher-gate.ts | **The rebuilt replay has no game log.** It is built from seat 0's state lines, ask `shownCards` (added in de795807b) and `gameover`; the live watcher channel, which the recorder writes, also carries every `t:'log'` line in the active player's words (`holdWatcherLog`), the `logCut` an undo sends (`cutLog`), the watched seat's reveals with `revealOver`, dice/coin/announcement `message`s (`tellWatchers`) and the match-ended notice. Same class as the `shownCards` fix: the rebuild re-implements the channel and drops whatever it was not told about | Read both. Bridge `log` lines reach the rebuild's `timeline` (rebuild.ts:312-314) and are skipped at :206-211. Rebuild has never succeeded in prod (0 `rebuild-*` events in 31 logs; w132 C: 0 of 102 actions-only rows rebuildable), so no player sees it yet; MS-1 is kept by operator ruling for #55 (October games), which is exactly when it would show | Extract the watcher half of ForgeSession into `match/watcher-channel.ts` (projector, seq, history, log hold, open reveal, gate, snapshot) with inputs `state`, `shown`, `log`, `cut`, `tell`, `revealOver`, `end`; ForgeSession calls it live, rebuild feeds it the raw lines and pushes its envelopes. watcher-gate.ts folds in. Log, logCut and end become exact; reveals/messages follow the same `tell` rule (the live `justDiscarded` echo-drop stays ForgeSession's) | ≈ −35 (rebuild −20, gate −15; forge-session moves ~110 out, new file ~110) | med (forge-session, live channel) | verified |
| PS-3 | paths · dup | match/forge-session.ts:1023-1037 vs 1921-1932 (snapshots), 1697-1716 vs 1885-1891 (emit), 2796-2836 vs 2839-2875 (log hold), 1840-1856 (learn), 2878-2891 (cut), 824-832 + SeatState 400-401; play/socket.ts:1164-1170 vs 1199-1219 | Seat and watcher are the same channel written twice: `{projector, seq, history, heldLog, heldLogTimer}` on both, each with its own snapshot, envelope emit, log hold/release (same timer, same "hold until the board shows the card" loop), learn half and cut half; socket.ts emits seats/art/deck colours/role in two branches | Read each pair; the differences are the parameter: recipient (`seat` / `WATCHER_SEAT`), viewer (`playerId` / `EVERY_PLAYER`), whose log wording (own player / active player), what the snapshot is oriented as (itself / `watcherSource`), and seat-only extras (input, `revealOver` on its own decisions, look hold, clock) | `interface Channel { recipient; projector; seq; history; logHold }`; `SeatState extends Channel`; one `post(ch, frame, extras)`, `snapshotOf(ch, oriented)`, `releaseLog(ch, all)`, and `onGameLog`/`learnShown`/`cutLog` loop over `[...humanSeats, watcher]`. Do with or after PS-2 (same lines) | ≈ −55 | med | verified |
| PS-4 | truth · bug | match/forge-session.ts:1946-1949 (stash) before 2041-2042 (`learnShown`); 3771-3777 (`replayed`); packages/game-server/src/play/match/hosted.ts:94-101 | **A server restart forgets what reveals showed.** Adopting a match replays its bridge lines through `onFrame` with `replaying` set; an ask is stashed in `replayAsks` before `learnShown` runs, and an answered one is closed by `replayed()` without ever being learned. Every seat projector and the watcher's lose what only `learn` taught (a reveal whose look Forge granted and revoked inside one packet, every `delayedReveal`): the Thoughtseize hand goes face down again, the owner loses its "eye" marks. Restart-turn was fixed for exactly this (operator 11-11, `inheritKnowledge`); adopt is the path left. Side effect: the replay no longer reproduces the seat/watcher `seq` the handOver comment (shell.ts:574-579) relies on | Read; `learnShown` has one call site. Prod: 2 hand-overs, 1 `match-resumed` in 31 days | Learn before stashing: parse, `const shown = shownCards(frame); if (shown.length) this.learnShown(s, shown)`, then stash. Failing spec first: reload.jvm with a Thoughtseize before the reattach | +3 | low | verified (by reading; no spec covers it) |
| PS-5 | paths · bug | play/match.ts:724-741 (`create(spec, from)`, parked resume), 761-778 (`adopt`), 779-826 (`restore`); match/registry.ts:46-50 (`ResumeFrom`); play/parked.ts:99-106; packages/game-server/src/play/host.ts:296-308 (`MatchRecord`); shell.ts:265-276 (`remember`) | Three ways to start a game again carry different session state. `restore` (restart-turn, failover, admin) carries knowledge (`inheritKnowledge`) and copies fullControl, policy, autoYield, phaseStop by hand (:800-813). Parked resume carries neither. Adopt (server restart) replays lines, which rebuilds nothing of fullControl/autoYield/phaseStop (server-only state, set by socket events, no bridge line) nor the trigger-decision mirror (`replayed` reads only reply/abort, so `triggerDecisions(seat)` is empty while Forge still auto-answers) | Read all three; `setFullControl`/`setAutoYield`/`setPhaseStop` send no command (forge-session.ts:2596-2680); the client re-sends only the stop preference on mount (LiveBoard.tsx:2996). Prod: 63 snapshot restores, 1 parked resume, 1 adopt in 31 days | One `session.carry(): SessionCarry` (`CarriedKnowledge` per seat + watcher, and the four seat prefs) and `take(carry)`; `remember()` writes it into `MatchRecord`, `park()` into `ParkedRecord`; `restore`, `adopt` and `create(from)` each call `take`. The hand-copy loop goes | ≈ +10 (−14 loop, +persist) | med | verified |
| PS-6 | paths · bug | games/magic/server/src/play/recording/recorder.ts:28-33,418-422; play/socket.ts:1538-1555 (`shutdown`); packages/game-server/src/play/recording/retention.ts:38 | **A match that spans a server restart loses its recording up to the restart.** The recorder's session is in memory; `shutdown` hands matches over without finishing them; the next process's adopted match has no session (`attach` is passed through unwrapped), and the old temp files are swept after a day | Prod a prod match: handed over 11-07 18:09:11Z, its one surviving recording starts 18:14:04Z (the second restore after the adopt). Its turns 1-12 have no replay or action log | Wrap `attach` like `host`: open a session from the `MatchRecord` (startedAt, owners), and let the replayed `applied`/`rewind` lines and the replay's watcher envelopes refill it. Presence/relays before the restart stay lost, and replayed envelopes are stamped at replay time (persisted lines carry no time) | ≈ +20 | med | verified |
| PS-7 | truth | play/socket.ts:1025-1037 (`arrangements`, `placements`, `placed`, `grips`, `offered`), 1124-1135 (sent to a first join), 674-679 (`forget`), match.ts:686-697 (`when`) | After a restore the joiner echoes are the old game's. They are cleared only when the registry frees a match; a restore keeps the id, and the old match's `ended` is swallowed by `when`, so a page that joins after a restart-turn (reload, new watcher, front-page viewer) is sent the previous epoch's arrangement/placement/offered card ids, which a restore renumbers. The echoes carry no epoch and the client applies them by matchId only (arrangement-sync.ts:101-107) | Read; no clear on restore | Clear the four echo maps (not `connected`) on `match-restored`; or carry the epoch in each echo and drop a stale one client-side | +5 | low | suspect (needs a spec: restart-turn after an arrangement, reload the other seat) |
| PS-8 | dup | match/forge-session.ts:2764-2768 (`says`), 1034-1035, 2884-2886; play/history.ts:77-105 (`logKept`) | Two retention schemes for the game log: a seat keeps its log in a separate `says` ring (≤ `SAYS_KEPT`) appended after its history in the snapshot; the watcher keeps it inside its history (`createStateHistory(SAYS_KEPT)`), interleaved, trimmed by `logKept` | Read both; `cutLog` filters `says` for seats but keeps the cut frame in the watcher's history | Seat history `createStateHistory(SAYS_KEPT)`, `say` pushes into it, `says` goes; the snapshot is `history.frames()` for both (part of PS-3) | ≈ −6 | low-med (resync log order becomes the true interleaving; grep e2e for log-after-reload counts first) | verified |
| PS-9 | generic | http/replays.ts (497 lines) | After PS-1 the replay route imports nothing of Magic's: index, list, `/stored`, `/people`, `/report`, detail, `hiddenFrom`, cache rules are game-agnostic, and rebuild arrives as injected deps already | `git grep` its imports: only `../play/visibility.js` (PS-1) and `ArtIds` (PS-1), plus `@hadoku/shared`'s `REPLAY_BODY_VERSION`/`ReplaySummary` (shared is classified magic, layers.json:24) | Move to `packages/game-server/src/http/replays.ts` with `shared/src/replay.ts` into platform-wire; the recording writer/retention it reads are already there. Licence move per docs/LICENSING.md | 0 (move) | low | verified |
| PS-10 | truth | match/forge-session.ts:2839-2845 vs visibility.ts:582-591 (`EVERY_PLAYER`) | Within the one watcher channel the board and the log answer "what may a watcher see" differently: the board as the player who sees most of each card, the log in the active player's words, and a line that player is not told (`text: null`) is dropped for watchers although another player's wording exists | Read; frequency of `text: null` for the active player not measurable from stored data (public streams keep only what was sent) | Take the active player's text, else any player's; or log a count of dropped watcher lines for a week first | ±2 | low | suspect |
| PS-11 | truth | play/socket.ts:1085-1092 vs http/replays.ts:297-299 (`hiddenFrom`) | Two audience rules for the same watcher stream: a replay is hidden from non-admins for a testing room; the live watcher channel has no testing-room rule (any member with the match id watches) | Read | Pass the same `isTesting(room)` check to `snapshotFor`'s watcher branch, or accept and say so in replays.ts | +3 | low | verified (impact low: testing rooms are not listed to non-admins) |

## Every path that produces what a person sees of a match

| path | produced by | visibility step | serializer / sink |
|---|---|---|---|
| Seat stream | `ForgeSession.onFrame` forge-session.ts:1934 → `sendState` :1817 / `send` :1680 | per-seat `createProjector(null)` + `setViewer` (visibility.ts:672), `holdForLook` :1748, reveal hold, log hold `releaseLog` :2823 | `emit` :1697 → `deps.emit(seat)` → socket.ts:728-741 `emitPerRecipient` |
| Watcher / spectator stream | `tellWatchers` :1905, `toWatchers` :1826 through `createWatcherGate` (watcher-gate.ts:14), `learnShown` :1840, `holdWatcherLog`/`releaseWatcherLog` :2839-2875, `closeWatcherReveal` :1736, `cutLog` :2878 | `createProjector(EVERY_PLAYER)` (:712) | `sendWatcher` :1885 → `deps.emit(WATCHER_SEAT)` → socket.ts:732 `io.to(watchersOf)` |
| Seat catch-up (join / resync / reconnect) | `snapshotFor` socket.ts:1059 → `ForgeSession.snapshot` :1023 (history + `says`) → `resendAfterSnapshot` :1359 | the seat's own history (already projected) | ack + 8 side events socket.ts:1173-1219 |
| Watcher catch-up | `watcherSnapshot` :1921 | watcher history | ack + 4 side events socket.ts:1164-1170 |
| Live public replay stream | `recorder.onEnvelope` recorder.ts:426 (WATCHER_SEAT only), `onPresence` :436, `onRelay` :459 | the watcher channel's | `MatchRecordingWriter` game-server writer.ts:390-431 → `GET /api/replays/:id` replays.ts:441-495 |
| Rebuilt replay stream | `rebuild` rebuild.ts:222 → `watcherFramesFrom` :185 | its own `createProjector(EVERY_PLAYER)` + shared gate + `shownCards` learn | `writePublicStream` :109; served raw at replays.ts:485-490 |
| Old-stream art restamp | `withRecordedArt` replays.ts:169 → `restampWatcherFrame` visibility.ts:507 | its own rule (PS-1) | detail route :464-466 |
| Restart turn / failover / admin restore | `registry.restore` match.ts:779 (callers: `restartTurn` :707, placement/restore.ts:14-20, table-actions.ts:355) | new projectors + `inheritKnowledge` forge-session.ts:2747 | new epoch; recorder finishes the old one aside (recorder.ts:351-361) |
| Undo | `shell.restartAct(…, 'undo')` → `takeBackNow` shell.ts:723 → bridge `rewind`; `log-truncated` → `cutLog` | unchanged projectors (knowledge kept) | `logCut` frame to seats and watchers |
| Parked resume | `http/parked.ts:97-138` → `socket.start(…, from)` → `registry.create(spec, from)` match.ts:724 | fresh projectors, nothing inherited (PS-5) | new match id |
| Server restart (hand-off) | `shutdown` socket.ts:1538 → `handOver` shell.ts:579; next process `adopt` match.ts:761 → `resume` hosted.ts:94 replaying lines | projectors rebuilt by replay, asks stashed before learn (PS-4) | no recorder session (PS-6) |
| Tables page, featured, admin live, AI turn | `ForgeSession.live()` :1623 → `table-game.ts:64`, `featured.ts:73`, `Match.inspect` match.ts:405 → table-actions.ts:454 | the watcher projector, public counts only | JSON routes |
| Link preview | `http/preview.ts` | room, mode and seated faces only; no match state | PNG/HTML |
| Draft (spectator) | `viewForClient` room/draftRooms.ts:1157 | `viewFor` / `watcherView` / `spectatorView` (packages/draft/src/view.ts:171-204) | room/emit.ts:69, room/socket.ts:602 |

## PS-2 and PS-3: one watcher channel

The operator's words fit this pair exactly: the watcher stream is written once for live play and again for the rebuild,
and the seat and the watcher are the same channel written twice inside ForgeSession. w137-c already shared the gate
(MS-31), and de795807b added `shownCards` because the rebuild had missed the reveals' knowledge. The rebuild still misses
everything else the live channel tells: the whole game log, `logCut` after an undo, reveals and `revealOver`, dice and coin
`message`s, and the match-ended notice. A rebuilt October game (#55, the reason MS-1 was kept) would replay with an empty
log panel.

The parameter is a viewer descriptor:
`{ recipient: seat | WATCHER_SEAT, viewer: playerId | EVERY_PLAYER, wording: () => playerId, oriented: SeatState }`.
With it, emit, snapshot, log hold and release, learn and cut are one function each. The rebuild then builds one watcher
`Channel` with `emit = push` and feeds it the raw lines, so any future watcher rule reaches both live play and the rebuild.
Do PS-2 first: it fixes the bug, and its extraction is half of PS-3.

## PS-4 / PS-5 / PS-6: a restart of the server is the least faithful restart

| carried across | restart-turn / failover (`restore`) | parked resume (`create(from)`) | server restart (`adopt`) |
|---|---|---|---|
| board | turn snapshot (lossy, registry.ts:15-30) | turn snapshot | exact (same JVM) |
| what reveals showed | yes (`inheritKnowledge`) | no | no (PS-4) |
| full control, auto-yield, phase stop | yes (hand copy) | no | no |
| stop policy | yes | client re-sends on mount | client re-sends on mount |
| trigger-decision list | no (documented, registry.ts:28) | no | Forge keeps them, server list empty |
| recording | new epoch, old one kept aside | new match id | none until the next restore or end (PS-6) |
| joiner echoes (arrangement, …) | old epoch's (PS-7) | fresh | fresh |

One `SessionCarry` (knowledge plus seat prefs), written by `remember()` and `park()` and taken by all three, makes the
rows agree. `CarriedKnowledge` is already plain JSON (visibility.ts:667-670), and its `inherit` already refuses a carry
from another turn.

## Generic vs Magic

| piece | today | generic? |
|---|---|---|
| Cursor `{epoch, seq}` + envelope | `packages/platform-wire/src/envelope.ts` | already generic |
| Channel: seq, emit, kept history, snapshot, catch-up on join/resync | inside ForgeSession (Magic) | **generic**. A second game needs exactly this; only the history's fold and compaction (`history.ts`, forge-wire's `gameOf`) and the projector are Magic. After PS-3 the `Channel` shell (≈ 40 lines) can move to game-server with `history` injected |
| Watcher channel's rules (gate on openView, end once, log in active player's words, reveals) | watcher-gate.ts, forge-session | Magic |
| Hidden-information projection | `createProjector(viewer)`, visibility.ts | Magic (Forge's `canBeShownTo` transcribed); already parameterised by viewer |
| Recording: writer, retention, epochs, changes | game-server `play/recording/*` | generic |
| Recording capture (public channel + presence + relays, throttled) | recorder.ts (Magic) | mostly generic: `onEnvelope`, `onPresence`, `onRelay`, the session map, `finishSession`, epoch aside. Action log from `applied` echoes, `anonymousSpec`, `forgePin`/`bridgeDigest` are Magic |
| Replay route | http/replays.ts (Magic) | generic after PS-1 (PS-9) |
| Rebuild from an action log | rebuild.ts | Magic (Forge's ActGate ordinals) |
| Restore from a checkpoint, adopt replay | game-server `HostedMatch` / shell + Magic registry | generic hooks exist (`restoreSpec`, `resume`, `replayed`, `resumed`); the session carry (PS-5) belongs on `GameSession` as an optional `carry()/take()` |
| Relay runtime watchers | relay-socket.ts:156-232 | generic, with no catch-up and no recording: a late watcher sees nothing until the next message. A second relay game gets neither replays nor a watcher snapshot |
| `GameAdapter.session(out: { toSeat, toWatchers })` | game-adapter.ts:47-57 | the right generic seam, but only the toy game builds through it; ForgeSession does not |

## Checked and NOT a finding

- **Restore has one implementation.** `registry.restore` (match.ts:779) is called by restart-turn (:707), failover
  (game-server placement/restore.ts:14-20, its only call site) and the admin route (table-actions.ts:355). Not three copies.
- **One projector, already parameterised.** Seat and watcher share `createProjector(viewer)` (visibility.ts:672); `EVERY_PLAYER`
  is the only branch.
- **Public summaries are one source.** The table card (`table-game.ts:64`), the featured match (`featured.ts:73`), admin live
  (`Match.inspect`, match.ts:405) and `aiTurn` all read `live()` off the watcher projector.
- **Draft spectators** are already one function with a viewer descriptor (packages/draft/src/view.ts:171-204 via
  draftRooms.ts:1143-1163).
- **Link preview** (`http/preview.ts`) shows no match state, only the room, its mode and seated faces.
- **Watcher join without `restartState`** (socket.ts:1164-1170 vs 1202): the board never shows a spectator the take-back ask
  (LiveBoard.tsx:2909 `!spectator`).
- **Rebuilt replay body without `presence`/`relays`**: the client defaults both to `[]` (games/magic/ui/src/replay/transport.ts:219-223).
- **Recorder vs rebuild public header:** the same `artOf`/`seatDeckColors`. The names differ (`Player N` from the anonymised
  log) on purpose, and `/people` renames both.
- **Rebuild learn vs live learn:** the same `shownCards`, the same seat-0 source. The rebuild also learns from an unparsed or
  duplicate ask, which live drops before learning; learning twice is idempotent.
- **Already landed, do not re-report:** MS-31 (one gate, w137-c), MS-5 (forwarders, w138-a), MS-7 (one tally per session,
  forge-session.ts:691,1812-1815), PF-1/PF-15 (history `gameOf`, `logKept`).
- **Seat `early` vs gate `early`** (forge-session.ts:2017 vs watcher-gate.ts:17-26): both hold state until `openView`, but the
  seat's waits on its own `playerId` and has no end rule. Sharing them saves ≈ 3 lines.
- **Overlap to check at dispatch:** w140 C edits rebuild.ts (ST-9, `playWorkDir`); w141 D edits rebuild.jvm/recorder.jvm tests.

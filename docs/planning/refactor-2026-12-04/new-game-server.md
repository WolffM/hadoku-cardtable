# new-game-server (NS): refactor findings (sweep III, 6e4b63310)

The question: a second game is written tomorrow and its client could be anything, a Rust/WASM bundle included. What
server-side code does it get from the platform packages, and what must it copy out of `games/magic/server` or rewrite?

I read the code only in `.claude/worktrees/refactor-scan-3` (6e4b63310) and in bomberman at f9ba5b2, read-only. Nothing
was built or run. Net lines are non-test. Line counts come from `wc -l`. A `≈` is summed from the cited ranges, not
measured from a diff.

## The answer, in one paragraph

**A relay game (the client is authoritative, as bomberman's is) gets nearly everything for free.**
`startRelayGame(options)` (`packages/game-server/src/relay-game.ts`, 498 lines) gives it:
- the kernel, config and auth;
- the rooms, seats, Ready, leader, password, spectators, the `/room` chat, persistence and restore;
- the Start countdown, settings, the relay socket and results posting.

The evidence: bomberman deleted its own `rooms.ts` (1,023), `socket.ts` (591), `store.ts` (272) and others when it moved
onto the kit (bomberman cd0594b 2026-11-16, 8c84ac1 2026-11-18). Its whole server is now 857 lines, of which about 230 are
generic code the kit could hold (NS-2, NS-6, NS-7, NS-8).

**A server-authoritative game, one whose rules run on the server, gets the match shell but nothing to carry it.** It gets
`HostedMatch`, `GameSession`, `inProcessHost` and the clock. It does not get the match socket (join, resync, seats,
watchers, reconnect), the match registry, or a start route. Those exist only as Forge's, in Magic (NS-1).

**Cardtable itself hosts other games two ways, and the two behave differently.** A standalone relay game uses one path.
Cardtable's external-game rooms use another: Magic's `relayPlugin` plus `relayOutcomeReport`. The rooms differ in Start,
settings, results and what counts as rated (NS-2, NS-3).

## The game contract today

There is no single `GameModule` seam. There are three ways to compose a game:

| path | entry | what the game writes | Magic dependency |
|---|---|---|---|
| standalone relay game | `startRelayGame(RelayGameOptions)` (relay-game.ts:170) | id, seats, settings, `results.toReport`, its own plugins | none |
| a game hosted inside cardtable | `apps/server/src/plugins/external-games.ts` registers a `GameTypeSpec` from a manifest. Magic's `FileLobby` routes the room to game-server `hostedRoomType`. Magic's `relayPlugin` wires the relay and stats. | nothing but a `manifest.json` (label, seats, seat hold) | `plugins/relay.ts`, `state.lobby` (Magic's `roomsPlugin`), `state.statsKeys` (Magic's `statsPlugin`, `stats/keys.ts`) |
| Magic | `apps/server/src/plugins/index.ts:103-126`: 22 plugins, 19 of them Magic's | everything | all of it |

A server-authoritative game has no path (NS-1).

## Capability map

| capability | where it lives (non-test lines) | platform or Magic | free for game 2? | gap |
|---|---|---|---|---|
| kernel: express, socket.io, floor, /health, handover, erase, telemetry sink | service-kernel `createGameServer` | MIT | yes | — |
| config, auth, tier seal | game-server `createConfig`/`createGameAuth` (config.ts, auth.ts); the `CONFIG`/`kernel.ts` singletons are cardtable's | MIT | yes, through relay-game | w140 decision 1 (deferred) |
| rooms: create, join, leave, seats, Ready per member, leader, password (scrypt), spectators, persistence, quarantine, restore | game-server `room/lobby.ts` `RoomLobby` (1,261) + `room/*` + `http/room-core.ts` (591): 5,064 lines with people/erase | MIT; Magic's `FileLobby` extends it | yes | — |
| chat as the room (`/room`: admit, roster, presence) | game-server `room/serve.ts` (325) over rooms-server | MIT | yes | — |
| room wire: request bodies, room view | Zod in GPL `packages/shared` (room-requests.ts, room-view.ts). The kit hand-rolls its own copy. | split | partly | NS-4, NS-5 |
| relay match: socket, registry, seat hold, next round | game-server relay-socket.ts, relay-rooms.ts, runtimes/relay*.ts (1,490) | MIT | yes | — |
| Start countdown | game-server `room/starts.ts` (158) | MIT | standalone only; cardtable-hosted relay rooms have none | NS-3 |
| room settings (`LIVE` locks) | platform-wire `room-settings.ts` + relay-game | MIT | standalone only | NS-3 |
| hosted match: shell, lifecycle, clock, restart ask, undo | game-server `play/match/*`, match-host.ts, game-adapter.ts, in-process.ts, clock.ts (1,599). In production these serve only Forge and relay. | MIT | the shell yes; the clock and outcome only for 2 seats | NS-9 |
| hosted match: socket, registry, start route, ceiling, adopt on restart | Magic `play/socket.ts` (1,539), `play/match.ts:618-837` | **Magic** | no | **NS-1** |
| subprocess engine host (JVM pool, claws, streamed desktop) | game-server host.ts, local-jvm.ts, placement/*, remote/*, stream/*: 7,101 lines (41 % of game-server) | MIT but JVM-only (`EngineRuntime` not wired, engine-runtime.ts:4-6) | no for a non-JVM engine | not a row: no game asks |
| results and stats | game-server `stats/reporter.ts`, `relay-results.ts`; Magic `stats/report.ts` | split | yes, but the rated rule exists three times | **NS-2**, NS-8 |
| per-account store | game-server `users/store.ts` `createUserStore` (Magic uses it) | MIT | not exposed by relay-game | NS-6 |
| client telemetry (usage trail, page perf, frames) | game-server `http/usage.ts`, `http/client-events.ts`, `frames.ts`. Mounted only by Magic's `plugins/routes.ts:134-135`. | MIT | not mounted by relay-game | NS-7 |
| perCallerLimit, costly-act and rate-limit telemetry | game-server `http/request.ts:73` | MIT | yes | GS-10 covered |
| events | store: game-server `room/events.ts` (238), discord-events.ts (164). Routes: Magic `http/events.ts` (496). | split | the store yes, the routes no | GS-6 covered |
| tournaments, Swiss, standings | `@hadoku/draft` pairing.ts (642) + rng.ts (90); Magic `room/tournaments.ts` (216); tables, series and rounds in Magic lobby.ts:1059-1960 | Magic | no | GS-8 covered (operator); tables: not a row |
| link preview | Magic `http/preview.ts` (620) | Magic | no | GS-7 covered |
| recording and replays | game-server `recording/writer.ts` (Forge-shaped header); Magic recorder (500), rebuild (536), replays route (415) | split | no | GS-9 / PS-9 covered |
| account erase and merge | game-server erase/*; each store's own step | MIT | yes | — |

## Findings

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| NS-1 | seam | games/magic/server/src/play/socket.ts (1,539), generic ranges :151-183, :297-460, :623-760, :760-946, :952-1240, :1289-1302, :1450-1539 · play/match.ts:618-837 (`MatchRegistry`, `createMatchRegistry`) · game-server play/runtimes/in-process.ts (64), match/hosted.ts | A server-authoritative game has a match shell but no socket or registry. Join and resync with epochs, role and `elsewhere`, watchers, the controller check (`onSeated`), per-recipient emit, the match-gone refusal, `/matches/:id/report`, disconnect and online counts, the restart and undo asks with their limits, and the registry (create, find, the ended ring of 256, the ceiling, adopt, restore, handOver) are all Forge's. | **Generic:** ≈ 800 of socket.ts's 1,539 lines plus ≈ 200 of the registry. **Forge's own:** parseStartBody and seat names :464-577; the stop-policy hatch :579-622; full-control, auto-yield, phase-stop, trigger and stop-preference :1274-1341; the placement, arrangement, offered and placed echoes :1342-1449. `inProcessHost` has no importer outside game-server's toy fixture (`git grep`). | Add game-server `play/match-socket.ts` (`attachMatchSocket({ registry, events: { prefix }, codec: { parseClient, toSeat, seatsView }, start })`) and `play/match-registry.ts`, generic over `HostedMatch`. Magic keeps a ≈ 250-line Forge layer: the extra events and echoes, the start body, art pins, stop policy, `restoredSpec`, `takeCarry`, `inheritKnowledge`, `botGame`. **Magic semantics to cut first:** the `MATCH_EVENTS` names `'forge:*'` (shared match-wire.ts:95), `WATCHER_SEAT` (forge-session.ts), `ForgeMatchSpec` in `PlayHandle.start`, `magicUserStore`, `KeyBook`, `EndedMatch`'s `deck`/`playerId`. A second game then writes an `InProcessEngine`, a `GameSession` and a codec. Fold GS-14 (`GameAdapter`) in here, or delete it. | ≈ −50 (Magic ≈ −1,000, platform ≈ +950) | med-high (largest file, restart adopt path) | likely (ranges read, not a diff) |
| NS-2 | truth | game-server stats/relay-results.ts:121-155 (`relayOutcomeReport`, no `rated`) · games/magic/server/src/stats/report.ts:88-95, :164, :224 · bomberman apps/server/src/stats.ts:125-133, :226-263 · hadoku_site prefs-client games-contract.ts:64-65 | Three rules decide whether a round moves ratings. Magic: every seat is a signed-in user who is not `Bella` or `wp-*`. Bomberman: two or more people and no `wp-*`. Cardtable's relay rooms: no rule, so the store's default `rated: true` applies. A crossover-cards or e2e-relay round of one person against a bot, or with a test identity, moves ratings. | `relayOutcomeReport` returns no `rated`. `buildFrozenSeats` counts bots (relay-results.ts:74), so 1 human + 1 bot passes the `frozen.length < 2` check. `rated?` defaults to true (games-contract.ts:64). `CARDTABLE_EXPERIMENTAL_GAMES: "1"` is set for both cardtable rows of hadoku_site `scripts/child-apps.json`. | game-server `stats/rated.ts`: `TEST_IDENTITY` and `ratedSeats(seats)` ("two or more people, every person a user, no test identity"). `relayOutcomeReport` sets `rated`. Magic's `ranks` and bomberman's `isTestIdentity` use it. | ≈ +5 (platform +15, Magic −10); bomberman −12 | low; **it changes which relay rounds move ratings** | verified |
| NS-3 | dup | game-server relay-game.ts:190-201 (starts, settings), :277-290 (`/start`), :291-301 (`/result`) vs games/magic/server/src/plugins/relay.ts (77) + stats/keys.ts (67) · game-ui rooms/BundleSlot.tsx:24-27 · platform-wire external-game-manifest (seats and hold only) · stale cites: relay-socket.ts:7, runtimes/relay-match.ts:17, :374 (`plugins/relay.ts`'s `rosterOf`, which is relay-rooms.ts:42) | The same relay game behaves differently on its own server and in a cardtable room. Standalone: a Start countdown (`createStarts`), declared settings with `LIVE` locks, results through the game's `toReport` on `/result`, and no stats without `results`. Cardtable-hosted: no Start (BundleSlot mounts at once), no settings, results only from the leader's `over` winners (`relayOutcomeReport`), always rated (NS-2). Cardtable's path also runs through Magic: `relayPlugin` reads Magic's `FileLobby` and Magic's `KeyBook`. | **Read both, cited lines.** GS-1 measured the wiring as +3 and was not forced (w151 B). The drift is in behaviour, not lines. | Move relay-game's rooms/start, settings and results plugins into an exported `relayRoomPlugins({ starts?, settings?, results: toReport \| 'over' })`. `startRelayGame` and cardtable's external-games path both compose it. relay.ts moves to `apps/server/src/plugins/relay.ts` (the `site` layer, GPL, so **no relicensing**). `createKeyBook` moves too: game-server needs the ruling; apps/server does not. Fix the three cites. | ≈ −30 | med (live external rooms; plugin order) | verified (drift), likely (net) |
| NS-4 | truth | game-server relay-game.ts:440-498 (`relayWire`: hand-rolled `object`/`text`/`optional`) vs packages/shared/src/room-requests.ts:21-24, :186, :238-276 · game-ui front/RoomFront.tsx:206 | The room request bodies are written twice, and the limits have drifted. Relay rooms refuse a password over 100 characters (relay-game.ts:469, :473) and a watchparty id over 100 (:476). Cardtable, and game-ui's own join form (`DEFAULT_PASSWORD_MAX = 200`), allow 200. Relay names are not checked for control characters (shared :186 is). The schemas sit in GPL shared, so the MIT kit could not import them. | Read both. Bomberman passes no `passwordMaxLength` (grep in its apps/ui), so its form accepts 101–200 characters that its server refuses. | platform-wire `room-requests.ts`: `ROOM_NAME_MAX`, `ROOM_PASSWORD_MAX`, the name and password fields, Join, Ready, Empty, WatchpartyBind and a base Create body, written fresh from relay-game's MIT code with shared's limits. shared's Magic `CreateRoomBody`/`PatchRoomBody` extend them. relayWire keeps only `patchBody`. | ≈ −30 | low | verified |
| NS-5 | truth | packages/shared/src/room-view.ts (145, classified `platform` in layers.json:12, in the GPL package; one importer, magic-room.ts:22) · game-server room/lobby.ts:99-126 (`LobbyMemberView`, `PlatformRoomView`) · game-ui rooms/game-setup.ts:25-33 (`RoomViewBase`) · bomberman packages/protocol/src/wire.ts:46 | The room body every game's client reads is defined four times. The platform has no schema of its own: the Zod one is GPL-packaged. The copies already differ: `PlatformRoomView` lacks `locks`, `matchId` and `game`. | Read all four. The precedent is w147 A, which moved the platform-classified `game-type-spec.ts` from shared to platform-wire with no licence ruling. | Move room-view.ts to `platform-wire/room-view.ts`. `PlatformRoomView` and `RoomViewBase` become `z.output`/`Pick` of it. **Cut to magic-room.ts first:** `seatDecks` (Challenge) and the Magic lock controls in `ROOM_CONTROLS` (`mode`, `event`, `format`, `rules`). | ≈ −20 | low | verified |
| NS-6 | seam | game-server users/store.ts (`createUserStore`, `usersEraseStep`) · relay-game.ts `RelayGameState` (:85-99, no store) · bomberman apps/server/src/starting-pick.ts:56-130 | The relay kit exposes no per-account store. Bomberman wrote its own JSON map with atomic write queueing, erase and merge (≈ 75 lines) for one remembered preference. That is the job `createUserStore` already does for Magic (`users/index.ts`, 30 lines). | Read both. | `RelayGameOptions.users?: UserDocShape<D>`. The kit builds the store under `config.dataDir`, adds `usersEraseStep`, and exposes `ctx.state.users`. Bomberman keys by participant id and the store by userId, so its move needs a one-time re-key. | platform ≈ +12; bomberman ≈ −70 | low-med (bomberman's data move) | likely |
| NS-7 | seam | game-server http/usage.ts, http/client-events.ts, frames.ts; mounted only in games/magic/server/src/plugins/routes.ts:134-135 · relay-game.ts (no mount) · platform-wire telemetry.ts `PageEventSchema` `page: ['front','draft']` · bomberman apps/server/src/perf.ts (128) | A relay game gets no usage trail and no page-perf or frames rollup, which the daily report reads for cardtable. Bomberman built `POST /api/perf` as its own `client-perf` service events, and notes a trap there: telemetry imported from service-kernel directly went nowhere (perf.ts:19-22). | `git grep attachUsage\|attachClientEvents`: Magic's routes plugin only. | relay-game mounts `attachUsage` and `attachClientEvents`. `PageEventSchema`'s `page` list becomes the game's (this reopens PL-38's page-enum half, closed in w138). Bomberman keeps perf.ts's per-round D1 events. | ≈ +8 | low | verified |
| NS-8 | seam | game-server stats/relay-results.ts:37-42 (`RoundContext`) · bomberman apps/server/src/game.ts:62-69, :99 | A round's results context carries no room, so bomberman adds a `room-mode` plugin to keep the lobby and read the room's settings when it reports. | Read both. | `RoundContext.room: { gameType, settings }`, filled at relay-results.ts:109. | +2; bomberman −9 | low | verified |
| NS-9 | seam | game-server play/clock.ts:36-125 (`[number, number]`, `seat: 0 \| 1`) · match/outcome.ts:7, :21-28 (`winnerSeat: 0 \| 1`) · match/shell.ts:287, :332, :782 · match-host.ts:80, :149, :196 · host.ts:192 | The platform's match shell assumes two seats: the clock, the outcome, `clockMs`. Sweep II said this "rides with MS-22's header retype" (generic-server Q2, wave147:420). MS-22 landed in w132 without it, so nothing owns it now. | Read at those lines. | `clockMs: number[]`, `ChessClock` over N seats, `winnerSeat: number \| null`. A stored `[a, b]` still parses as `number[]` (host.ts:192's check widens). | ≈ 0 | low-med (jvm.json records) | verified |

## NS-1 in more detail: what a server-authoritative second game writes today vs after

**Today** it copies `play/socket.ts`'s skeleton and `match.ts`'s registry, about 1,000 lines. It renames every
`forge:*` event and strips the Forge echoes. It writes its own start route and its own ceiling. Then it wires all of that
into either a `startRelayGame` fork or its own copy of Magic's 19 plugins. A deploy ends its matches: the only persisted
checkpoint store is Magic's `play/parked.ts` (288), and the only adopt-on-restart host is the JVM one.

**After NS-1** it writes an `InProcessEngine` (the toy game's is 95 lines, `fixtures/toy-game/rules.ts`), a
`GameSession` (the toy's adapter is 78), a codec and a start body. `startRelayGame` then generalises: a `runtime`
option of `'relay'` or `{ engine, session }` picks between `wireRelayRooms` and `attachMatchSocket`. That is the smallest
`GameModule`: the existing `RelayGameOptions` plus `runtime`. It is not a new interface.

**Licence.** Every line of NS-1 sits in `games/magic/server` (GPL). A verbatim move waits on the operator's relicensing
ruling, as BL-16, GS-8, CS-1, PS-9 and BT-7 do. The alternative is w145's call 1: write it fresh from MIT sources.
relay-socket.ts already has the join, seat hold and disconnect skeleton.

## What bomberman reimplemented

Bomberman's server is 857 lines in apps/server plus 545 in packages/protocol. Its generic parts are:
- perf.ts (128): NS-7;
- the store half of starting-pick.ts (≈ 75): NS-6;
- the rated rule in stats.ts (≈ 15): NS-2;
- the `room-mode` workaround in game.ts (≈ 9): NS-8.

draft.ts (111) and the rest of stats.ts are bomberman's own. Its old rooms, socket, store, feed, config, auth, handover,
health, identity and starts files are gone, replaced by the kit (cd0594b, 8c84ac1).

## Checked and NOT a finding

- **Room core.** Seats, Ready (per member id), leader hand-over, scrypt passwords, spectators, persistence with
  quarantine, and restore are all in game-server. Magic's `FileLobby` extends `RoomLobby` (lobby.ts:628) and does not
  re-implement it.
- **Copy-paste between Magic's server and game-server.** jscpd (a2cc9c098) finds no non-test clone between
  `games/magic/server` and `packages/game-server`, `apps/server`, `packages/shared` or `platform-wire`. Magic imports 61
  distinct game-server modules. The duplication is parallel mechanisms (NS-1, NS-3), not copied text.
- **Magic's lobby.ts (2,620) has no generic room logic left** beyond the table, series and round machinery (≈ 900 lines,
  :1059-1960). That machinery is tied to decks and sideboarding (:1651, :1783, :1797). No second game has events or
  multi-table rooms, and the vision doc names none, so it needs no seam yet. GS-8 is its pairing half.
- **http/routes.ts (2,350)** is all tables, decks, pools and rulesets. Its generic room routes are already room-core's.
- **JVM, claw and stream hosting** is 7,101 of game-server's 17,437 lines and has one user. PL-38's moves were closed in
  w138. A non-JVM subprocess engine would need host.ts made generic, and no game asks for that.
- **createSeatPresence** (room/socket.ts:342-379): only its draft-key grace is Magic's. relay-game builds its own
  `PresenceTracker` inline (relay-game.ts:359). It is a few lines and was noted in GS Q1.
- **`GameSession` and `HostedMatch`** fit a non-Forge game (fixtures/toy-game/whole-match.test.ts). The gap is only what
  NS-1 names.

## Covered already

- GS-1 / GS-2: w151 B landed (8f448ebdc). GS-1's rest was measured at +3 and not forced. Still in Magic and site-only:
  plugins/room.ts (36), relay.ts (77; NS-3 moves it), routes.ts's site half (page, people, preview, rooms, events,
  discord calendar, trim, usage), and http/discord.ts (114; its schema is already in platform-wire/discord.ts). New:
  apps/server is the `site` layer (GPL), so these moves need no licence ruling.
- GS-3: w147 A landed. GS-4: w145 D landed. GS-5: w147 B landed.
- GS-6 (events routes), GS-7 (preview), GS-10 (11 `testNoRateLimits ?` spreads, re-counted 11), GS-11 (11 `'not-draft'`,
  2 `'pod-*'`), GS-12 (7 `jsonLogger('cardtable-*')` defaults), GS-14 (`GameAdapter`, re-checked: fixtures only): all on
  the board, not placed. NS-1 is where GS-14 folds.
- GS-8 (Swiss pairing), PS-9 (replays route): waiting on the operator's relicensing ruling.
- GS-9 (recording header): the tracker's call was that it waits until a second game needs replays. NS-1 is that moment.
- BR-26 (split play/socket.ts inside Magic): sweep II row, not placed. NS-1 goes further and moves the generic half to
  game-server.
- MS-24 (two key books): dropped in w139. NS-3 moves `KeyBook` only as relay.ts's dependency.
- PL-38 (Magic names in platform, including `PageEventSchema`'s `'draft'`): closed in w138. NS-7 needs the page-enum half
  reopened.
- w140 decision 1 (the `CONFIG`, `ENV_PREFIX`, edge-auth and gate singletons are cardtable's): deferred.

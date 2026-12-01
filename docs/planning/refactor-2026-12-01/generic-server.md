# generic-server: refactor findings

Read in `.claude/worktrees/refactor-scan-2` (origin/main e0b1c4dae). Paths are repo-relative. I counted
call sites with `git grep`. Net lines count non-test source only. A `≈` means the figure is summed from
the cited ranges, not measured from a diff. Rows are ordered by value: lines removed × risk lowered ×
how much the change helps a second game.

Already covered elsewhere and not repeated here: PL-4/w140 A (announce, capacity, base-path, busy,
telemetry siteOf), PL-38 (local-jvm, remote/*, streamed, bridgeConfig, playsIn, erase/drafts,
room-core.ts:461,614, config alertWebhook/backstopForceFile, platform-wire 'draft', host-wire
draftbot), PL-31/w140 C (statsReporterFor), PL-40/41/w138 D (wireRelayRooms, attachPage), MS-1/MS-22
(replay rebuild and header types), MS-24 (KeyBook), PL-18 (shared platform entry), PL-6/MS-3,
PL-13, ST-14, PF-10, and w142 A's ownership of http/events.ts.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| GS-1 | dup | packages/game-server/src/relay-game.ts:224-246, 329-340, 362-397 · games/magic/server/src/plugins/routes.ts:45-62, 150-158 · plugins/room.ts:21-30 · plugins/erase.ts:28 · plugins/play.ts:70, 156-157 · plugins/rooms.ts:65 | The site rooms kit (people plus attachPeople sweep, `/embed` 404, attachPage, attachServedRoom over a PresenceTracker, attachRoomFeed, the lobby sweep interval, roomsEraseSteps) is wired twice. relay-game's private plugins wire it for a standalone game, and Magic's plugins wire it again for cardtable. | I read both copies. The `/embed` 404 is byte-identical (routes.ts:45-47, relay-game.ts:329-331). `createPeople`+`attachPeople`+`void accounts.sweep()` appears in both (routes.ts:58-62, relay-game.ts:227-237). The sweep is `setInterval(... ,60_000)` at relay-game.ts:224 and ROOM_SWEEP_MS at play.ts:157. | Export relay-game's lobby, page and socket plugins from game-server as `roomSitePlugins({ lobby, presence, people, page, sweep })`, with hooks for Magic's extras (sessions, the match-aware sweep, the cover route). Magic's routes/room/erase plugins and part of play.ts then compose them instead of re-wiring. | ≈ −90 | med (plugin order: people goes in routes, servedRoom in sockets) | verified |
| GS-2 | split | games/magic/server/src/plugins/state.ts (123, the `Cardtable` interface and `CardtablePlugin`) · apps/server/src/index.ts · apps/server/src/plugins/{external-games,archivebot}.ts | The site's own state type and plugin type live in Magic. The site plugins (archivebot, external-games) import `CardtablePlugin` from `@hadoku/magic-server`, and the composition root takes `Cardtable` from Magic. | Fields such as pkgRoot, repoRoot, archivebot, roomsLog, events, lobby, seatPresence, people, servedRoom, roomFeed, roomClosed, roomForfeited, statsKeys and featured are generic. Fields such as library, forge, catalog, cubeStore, forgePools, setsStore, draftRooms, deckCosts, recorder, parked, draftSocket, clawHosts, localHost, play and challenges are Magic. | Add `SiteState` (generic room-site fields) in game-server next to GS-1's kit, and make `MagicState extends SiteState`. Type the site plugins as `GamePlugin<_, SiteState>`. | ≈ +10 | low | verified |
| GS-3 | dead | packages/shared/src/game-type-spec.ts:34-57, 87-94 · external-game-spec.ts:30-35 · room-modes.ts:61-63, 74-76 · shared/src/index.ts:539-541 | `GameTypeSpec.ready`, `bots` (BotFill), `canStart` (Verdict) and `gameCodec` (GameCodec) are required or declared, and every registration fills them in, but no production code reads them. | `git grep` finds no `.canStart(`, `.bots`, `bots.fill`, `.gameCodec`, `storedKeys` or `spec.ready` outside `room/game-type-spec.test.ts` and `relay-match.test.ts`. No other repo under ~/repos imports GameTypeSpec. | Delete the four fields and three types. In the same move, put game-type-spec.ts and external-game-spec.ts in platform-wire (both are already MIT-classified), so the site and a second game stop importing the GPL `@hadoku/shared` for them. | ≈ −45 | low | verified |
| GS-4 | generic | games/magic/server/src/room/lobby-codec.ts:412-421 · room/lobby.ts:1164, 1573 · room/pods.ts:124-160 · room/series.ts:58-59 · http/routes.ts:544-560 | `hostedRoomType` (a GameTypeSpec turned into `plainRoomType`) is the only way a non-Magic game gets a room, and it lives in Magic. Magic also carries "any other registered pod-using type" fallbacks that only ever answer Magic's own constants. | lobby.ts:1164: `typeOf = isMagicGameType ? magic : hostedRoomType(gameType)`. Non-Magic rooms never reach `#magicType`, so `gameTypeSpec()` reads in pods.ts `usesPod`/`podSeatCeiling`, series.ts:58 (after both Magic ids returned at :54/:57), and routes.ts tableSeatCount/bodySeatBound only ever see 'draft' or 'constructed-1v1'. hostedRoomType's one Magic tie is `initialPodSize` (pods.ts:157). | Move hostedRoomType to game-server room/ beside plainRoomType, with its own `min(8,max)` initial size. Make `RoomLobby` take `typeOf` defaulting to hosted for any registered spec. Replace the spec fallbacks with Magic literals. Spec `series` then has no reader (fold into GS-3). | ≈ −30 | low | verified |
| GS-5 | truth | packages/game-server/src/http/room-core.ts:547-551 · games/magic/server/src/http/table-actions.ts:129-151 | An operator override on room-core's seat routes (seats/remove, seats/capacity, seats/bot, leader) is not audited. Table-actions posts `admin-act` for every leader or operator act. Audit coverage depends on which route file an act happens to live in. | table-actions.ts:143-151 `acted` logs plus `post('admin-act', …)`. room-core.ts:538 passes `override` into the lobby and then only answers `res.json`, with no event. | Move `authority` and `acted` (≈30 lines) into game-server http/, and call `acted` from room-core's seatRoute when `override` is true. Table-actions imports them. One audit path. | ≈ −5 | low (adds events) | verified |
| GS-6 | generic | games/magic/server/src/http/events.ts:136-193, 226-266, 323-376 (generic) vs :195-216, 410-423, 487 (Magic) | The events and RSVP routes (rally summaries, signups, forms, GET/PATCH/DELETE) are generic, but they live in Magic. A second game with events would rewrite ~300 lines. The wire is already split (platform-wire/src/events.ts generic, shared/src/events.ts Magic). | I read events.ts. The Magic parts are kindOf/roomState, POST setup (format, plan, tournament settings) and the cancel's `draftStartedAt`/tables check. | Move it to game-server `http/events.ts` with hooks `{ kindOf, roomState, create, started, view }`. Magic keeps ≈70 lines of hooks. **Owned by w142 A this round**, so queue it after w142. | ≈ +10 | med | verified |
| GS-7 | generic | games/magic/server/src/http/preview.ts:121-188, 231-271 (Magic) vs 190-620 (generic) | The room link preview (SVG/PNG card, faces, fonts, routes, limits) is generic. relay-game has none, so a bomberman room in cardtable gets a Magic-worded unfurl or none. | describeRoom/eraParts/formatOf/playsPod and `magicView` seats are Magic. `previewFonts` reads Magic's ASSETS_DIR (games/magic/server/assets/fonts). | Move the generic half to game-server `http/preview.ts`, taking a `describe(room) → { title, line, seats }` hook and a fonts dir. Magic keeps ≈90 lines. Related to PF-10 (raster) but a different cut. | ≈ +5 | low | verified |
| GS-8 | generic | games/magic/packages/draft/src/pairing.ts (642) + rng.ts (90) · games/magic/server/src/room/tournaments.ts (216) · packages/shared/src/pod.ts:120-190 | The Swiss pairing and standings engine (pairRound, roundsFor, structureOk, cutSurvivors, rankedStandings) and the past-tournament store are game-agnostic, but they are GPL Magic. Bomberman events can't use them. | pairing.ts imports only `POD_TIEBREAKS` (shared) and `hashSeed` (rng.ts). It has 3 importers: lobby.ts:48, pods.ts:27, tournaments.ts:22. The tournaments.ts store is generic except `formatOf` (DraftSource). | Move pairing.ts and rng.ts to a platform package (MIT), and with them the generic half of TournamentSchema and the store. **Needs the operator: relicensing GPL code to MIT** (D26 says new platform code is MIT; this is not new code). | ≈ 0 | med (licence) | verified |
| GS-9 | generic | packages/game-server/src/play/recording/writer.ts:115-125 (PublicHeader), ActionsHeader `pin`/`bridge`, ActionsEndLine `boards?: [string,string]` · games/magic/server/src/http/replays.ts:169-222 | The platform recording writer has a 2-seat, Forge-shaped header (`players:[string,string]`, `ai:[bool,bool]`, `decks`, `art`, `pin`, `bridge`). The replays route is generic apart from art and restamping. A relay game cannot record. | Magic's recorder is the only writer (`git grep` for recording/writer importers). Relay lines (`PublicRelayLine`) exist, but no relay match writes a header. | Header becomes `seats: {name, ai}[]` plus an opaque `game` blob. Magic's decks, art, pin and bridge go in `game`. The replays index, list and detail move to game-server with an `{ art, restamp }` hook. Writer types overlap MS-1/MS-22. **On-disk format: needs a decoder for old files.** | ≈ −20 | med | verified |
| GS-10 | param | plugins/play.ts:96 · recordings.ts:92 · routes.ts:54, 69, 75, 110, 126, 147 · tables.ts:82, 98 · relay-game.ts:337 | `...(CONFIG.testNoRateLimits ? { x: null } : {})` is spread at 11 call sites. relay-game passes no `createRateLimit:null` to room-core (routes.ts:75 does), so a standalone game's e2e is rate-limited where cardtable's is not. | Counted with `git grep -c "testNoRateLimits ?"`: 1+1+6+2+1. | `perCallerLimit` and attachPage read one kernel switch (`ctx.limits.off`) once, and the 11 spreads go. | ≈ −12 | low | verified |
| GS-11 | paths | packages/game-server/src/room/lobby.ts:311-346, 1010, 1051, 1071, 1078-1124 · http/room-core.ts:128, 152 | The platform lobby's own vocabulary is Magic's. The refusal reasons are 'not-draft' (in 6 result types) and 'pod-full', and the log events are 'pod-sit', 'pod-stand', 'pod-ai-sit' and 'pod-seat-closed'. room-core maps them to HTTP. | Read at those lines. A second game's seat refusal reads "not-draft". | Rename to 'not-seated-room', 'seats-full' and 'seat-sit'/'seat-stand'/'seat-ai'/'seat-closed', and update room-core's map and the UI's reason strings (grep game-ui for each). The log events are read by telemetry/player.ts, so check that reader. | ≈ 0 | low | verified |
| GS-12 | paths | game-server: http/client-events.ts:31 · http/room-core.ts:342 · trim.ts:67 · persist/snapshot-writer.ts:64 · play/host.ts:610 · room/session.ts:78 (`jsonLogger('cardtable-*')` defaults) · people.ts:104 + external-game-manifests.ts:72 (UA `hadoku-cardtable-*`) · room/identity.ts:61 · placement/fleet.ts:158, 257 · alerts.ts:156 · start-queue.ts:42, 105 · host.ts:698, 891, 921-924, 1173 and coordinator.ts:540, 566, 735, 1098-1145 ("Forge" in user-facing text) · coordinator.ts:136-306, 948-990 (draftbot) | These are the platform's cardtable and Forge names that w140 A and PL-38 leave behind. | Each line was read. w140 decision 1 defers only kernel ENV_PREFIX, edge-auth, gate and CONFIG. These are outside that list. | Logger names and UAs come from `ctx.id` (`${id}-feed` as relay-game.ts:397 already does). TENANT and env names come from config. User-facing "Forge" becomes "the engine". The draftbot plumbing in coordinator moves behind a host-wire extension (extends PL-38's host-wire row). | ≈ 0 | low | verified |
| GS-13 | truth | (w140 A lane table) announce → games/magic/server/src/plugins/announce.ts | w140 A moves the release announcement into a Magic plugin. It is site behaviour, and its sibling archivebot.ts already lives in apps/server/src/plugins. warmPlugin's site console lines belong there too. | apps/server/src/plugins/{archivebot,external-games}.ts are the existing site plugins. | Correct w140 A's target before dispatch: put it in `apps/server/src/plugins/announce.ts`. | 0 | low | likely (based on the draft, not landed code) |
| GS-14 | dead | packages/game-server/src/play/game-adapter.ts:30-78 (`GameAdapter`, `ClassifiedLine`) | `GameAdapter` is implemented only by fixtures (toy-game/adapter.ts, game-adapter.test.ts). Production uses only `GameSession` (ForgeSession, RelaySession). The doc presents it as the game contract, but nothing composes it. | `git grep "GameAdapter\|ClassifiedLine"` outside tests and fixtures finds only game-adapter.ts itself. HostedMatch takes no adapter. | Either fold `classify`/`seats`/`concede`/`notice`/`restoreSpec` into the contract in §Q3 (HostedMatch takes it), or delete the interface and keep only GameSession. I recommend the fold: it is the missing match half of a native game. | ≈ −45 (if deleted) | low | verified |

## Q1: generic mechanism still in Magic, area by area

| area | generic (what a second game re-implements today) | Magic | cut line | goes to | finding |
|---|---|---|---|---|---|
| rooms/seats/watchers | Already in game-server: RoomLobby, room-core seat routes, serve, watching, presence. **But** hosted room types (lobby-codec.ts:412) and the wiring (GS-1) are in Magic. `createSeatPresence` sits in Magic's draft socket (room/socket.ts:342-379) even though its draft-key grace is the only Magic part. | `#magicType`, pods, gauntlet, decks | `typeOf` | game-server room/ | GS-1, GS-4 |
| events and tournaments | events routes; Swiss pairing and standings; past-tournament store | event room setup, DraftSource format | hooks on create/started | game-server http/events.ts; pairing in a platform package | GS-6, GS-8 |
| pods | Already: a pod is Magic's (draft deal). A bomberman "pod" is just a room with N seats. | everything in pods.ts | none needed | — | GS-4 removes the "other pod type" fiction |
| rate limits | `perCallerLimit` is already generic (game-server http/request.ts:73) | — | the test switch | kernel | GS-10 |
| chat/presence | Chat is rooms-server's. PresenceTracker is wired twice. | draft-key graces | GS-1 | game-server | GS-1 |
| replays/recording | writer, index, list, detail | decks, art, pin, bridge, restamp | header `game` blob | game-server | GS-9 |
| stats posting | Already split: createStatsReporter and relay-results (relay.ts:54 uses `relayOutcomeReport`) | matchStats toReport | — | — | covered PL-31/w140 C, MS-24 |
| tables page data | room-core `tableGames`/`featured` hooks already exist (room-core.ts:204-260). The featured picker (play/featured.ts) is generic except for `featuredScore`. | tables.ts is all Magic | a score hook | game-server, small | not worth a row (≈ −0) |
| admin | authority and acted | admin/live view | GS-5 | game-server | GS-5 |
| previews | SVG/PNG card, routes, limits | describeRoom | `describe` hook | game-server | GS-7 |
| telemetry | Already generic (monitoringSink, usage, capacity). The leftover is names. | — | — | — | GS-12; w140 A |

## Q2: platform code that still knows Magic, beyond w140 A

- GS-11: the lobby's 'not-draft' and 'pod-*' vocabulary.
- GS-12: logger, UA, env and tenant names, "Forge" in host and coordinator text, and the draftbot plumbing.
- `MatchSpec` (game-server play/host.ts:203, 209) carries `handSmoothing` (Magic) and `clockMs: [number, number]` (two seats only). shell.ts:783 reads clockMs. A generic match shape needs `clockMs: number[]` and `handSmoothing` moved into ForgeMatchSpec. ≈ 0 lines, low risk; not a separate row because it rides with MS-22's header retype.
- GS-9: writer.ts headers.
- service-kernel is clean. Its only domain word is the TIER_ORDER `'wife'`, which is a fleet tier, not a Magic term.

## Q3: the game contract

**Today a game implements four unrelated seams, and no single object names them.** The site composes
them by hand in apps/server/src/plugins/index.ts:

| part | exists? | where defined | Magic's implementation | bomberman-in-cardtable today |
|---|---|---|---|---|
| server plugins | yes | service-kernel server.ts:88-206 `GamePlugin` | the 19 plugins in plugins/index.ts | none (relay plugin is Magic's, plugins/relay.ts) |
| wire game type | yes, half dead (GS-3) | shared game-type-spec.ts | shared room-modes.ts:57-76 | apps/server external-games.ts:77 `externalGameSpec` |
| room type | yes | game-server room/lobby.ts:154-252 `RoomTypeHooks` (26 hooks, 6 required) | room/lobby.ts `#magicType` + lobby-codec.ts | `hostedRoomType` (in Magic, GS-4) |
| room-type registry | **Magic-private** | `FileLobby.#hooksByType`/`#viewParts`, `useGameType`/`useGameView` (lobby.ts:688-694, 2582-2588) | http/routes.ts:1141-1142 | not used |
| match | yes | game-server play/game-adapter.ts `GameSession`; match/hosted.ts `HostedMatch`; host.ts `MatchHostFactory`; runtimes/in-process.ts `GameHostFactory` | play/match/forge-session.ts `ForgeSession`; play/match.ts; play/index.ts JVM factory | `RelaySession` (game-server runtimes/relay.ts) via wireRelayRooms |
| stats | yes | game-server stats/ reporter + relay-results | stats/index.ts, report.ts, keys.ts | plugins/relay.ts:54 `relayOutcomeReport` |
| events | **missing** | — | http/events.ts (all of it) | none |
| preview | **missing** | — | http/preview.ts (all of it) | none |
| replays | **missing** (writer exists, Forge-shaped) | game-server recording/writer.ts | play/recorder + http/replays.ts | none |
| start/countdown | yes, relay-only | game-server room/starts.ts `createStarts` | Magic's own deal and pairing | used only by standalone relay-game.ts:189. In cardtable a relay room has no start (BundleSlot.tsx:22-27). |

**Smallest contract that lets a bomberman-shaped game plug in** (realtime, no Forge, no decks). It
goes in game-server as one module, `game-module.ts`, and the site composes a list of these:

```ts
interface GameModule<G = unknown> {
  id: string;                                  // logger/UA/tenant prefix (GS-12)
  types: GameTypeSpec[];                       // id, seats, table?, runtime?, seatRejoinGraceMs?, minTier? (GS-3 trimmed)
  roomType?(type: string): RoomTypeHooks<G>;   // default: hostedRoomType (GS-4)
  match?: { factory: GameHostFactory; session(out): GameSession };   // absent = relay
  result(outcome): StatsReport | null;         // stats; relayOutcomeReport for relay games
  events?: { kindOf; roomState; create; started };   // GS-6; absent = generic event room
  preview?: { describe(room): PreviewLines };        // GS-7; absent = name + seated faces
  replay?: { header(match): unknown; restamp?(frame) };  // GS-9; absent = relay lines only
  plugins?: GamePlugin[];                      // anything else (Magic: library, pools, drafts, forge)
}
```

Magic's implementation of each part: `types` ← shared room-modes.ts; `roomType` ← room/lobby.ts
`#magicType`; `match` ← play/index.ts + match/forge-session.ts; `result` ← stats/report.ts; `events` ←
the Magic half of http/events.ts; `preview` ← preview.ts:121-271; `replay` ← play/recorder + replays.ts:169-222;
`plugins` ← plugins/index.ts minus GS-1's kit. Bomberman needs only `id`, `types` and `result`.
Everything else falls back to the platform default, which is exactly today's external-games path,
promoted out of Magic.

## Q4: external-games vs Magic's room code

- **No copy-paste between them, but the generic path runs through Magic.** apps/server
  external-games.ts registers a spec (`@hadoku/shared`, GPL). Magic's FileLobby then routes the
  rooms to `hostedRoomType` (Magic lobby-codec.ts). Magic's `relayPlugin` (plugins/relay.ts, 77 lines)
  wires `wireRelayRooms` and stats. So turning Magic off would turn bomberman-in-cardtable off.
  GS-2 + GS-4 + moving plugins/relay.ts to apps/server or game-server fixes this.
- **The real duplicate is relay-game.ts versus Magic's plugins** (GS-1): two wirings of the same room
  kit, one for standalone games and one for cardtable.
- external-games.ts's `/api/external-games` tier filter (:137-141) and the client's EXTERNAL_GAMES
  registration (game-ui external-games.tsx) read one config (game-ui external-games-config.ts).
  That is fine and not duplicated, but the server reads a config file that lives in a UI package.
  Move it to platform-wire when GS-3 moves the spec. ≈ 0 lines.

## Checked and NOT a finding

- service-kernel: no Magic knowledge (TIER_ORDER 'wife' is a fleet tier).
- `perCallerLimit` and `createStatsReporter`: already generic. The rest is covered by PL-31/MS-24.
- `featured.ts`: a generic picker with one Magic score function. Moving it saves ~0 lines.
- tables.ts / series model: needed only by Magic. Bomberman has no tables, so no seam is needed.
- `/api/whoami` (plugins/stats.ts): a debug route, not a duplicate.
- Kernel `bus`: carries only listening and shutdown. No game events leak through it.
- No other repo (bomberman, watchparty, hadoku_site) imports GameTypeSpec, GameAdapter,
  useGameView or external-games-config, so GS-3, GS-4 and GS-14 are cardtable-only changes.
- `useGameView` has no production caller other than Magic's own default map (lobby.ts:1139). It is
  Magic-internal, not a platform seam, so it is not reported separately (GS-4/Q3 covers the registry).

# HG (hosting a new game): refactor findings (sweep III, 6e4b63310)

Read in `.claude/worktrees/refactor-scan-3` (6e4b63310) and `~/repos/hadoku-bomberman` (f9ba5b2), read-only.
Net lines are non-test source. A `≈` is summed from the cited ranges, not measured from a diff.

## What hosting a non-Magic game takes today (the answer)

There is ONE path and it already works: an **external game**, a room type made from configuration.
- **Host half:** one entry in `EXTERNAL_GAMES` (`packages/game-ui/src/rooms/external-games-config.ts:56-77`: id,
  `embedSrc`, optional `runtime: 'relay'`, `minTier`). Today it lists `bomberman`, `crossover-cards` (the friend's
  game, friend tier, relay) and the e2e toy `e2e-toy-relay`.
- **Game half:** the game's own `manifest.json` beside its embed entry (label, seats, seat hold), read by the server
  through the edge at boot and every 10 min (`apps/server/src/plugins/external-games.ts:77-103`,
  `@hadoku/game-server/external-game-manifests`), cached under the data dir.
- **Server:** registered only when `CARDTABLE_EXPERIMENTAL_GAMES=1` (`external-games.ts:109`). PPE has it
  (hadoku_site 3c2c7ab8f); **prod does not** (`docs/requests/SITE_EXTERNAL_GAME_HOSTING_REPLY.md:10-14`). Rooms
  persist in Magic's `FileLobby` through the platform's `hostedRoomType` (`games/magic/server/src/room/lobby.ts:663-665`).
- **Two runtimes:** `relay` (cardtable's `RelaySession`, wired by Magic's `plugins/relay.ts`, stats posted under the
  game's id) or none (the bundle plays on the game's OWN server, keyed by `ctx.roomKey`). Bomberman is the second
  kind since 2026-11-30 (its `apps/ui/src/embed/index.tsx:15-22`): a cardtable bomberman room is a doorway (chat,
  presence, list entry) around bomberman's own room on bomberman's own PM2 process.
- **Client:** every entry's room UI is a `BundleSlot` (registered at import, `external-games.tsx:26-32`); the create
  radio offers `GET /api/external-games`'s list only inside Magic's `RoomList` and only with the user's
  Settings → Experimental features on (`games/magic/ui/src/rooms/RoomList.tsx:189-205`).
- **Outside this repo:** the edge serves the bundle same-origin (hadoku_site `game-bundles.json` row or bomberman's
  own route), the games-host gallery is hadoku_site's `/games/` page, PM2 rows are hadoku_site's wrappers.

**Bomberman rooms in prod cardtable** ("could be cool to allow creating bomberman rooms instead of
constructed/draft rooms"): no new code is required. It takes (1) `CARDTABLE_EXPERIMENTAL_GAMES: "1"` on the prod
`cardtable` row in hadoku_site's `scripts/child-apps.json` (operator), and (2) a product call on whether members must
still switch on Experimental features to see it (HG-2). HG-3 (two seat lists) is what a player will notice first.

Nothing in the boot, the build, `redeploy.yml`/`release.yml` or PM2 blocks a second game: a hosted game is config
in the same process, and an own-server game is its own PM2 process. The claw agent, `host-wire` and the streamed
runtime host only JVM/Forge engines (`packages/host-wire/src/wire.ts:252` `kind: 'jvm'`;
`packages/game-server/src/play/runtimes/streamed.ts:37-60`), which no browser-engine game needs.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| HG-1 | truth | packages/game-ui/src/rooms/external-games-config.ts:19-49,56-77 · external-games.tsx:22-32 · packages/platform-wire/src/external-game-spec.ts:15-20 · apps/server/src/plugins/external-games.ts:42,44,134-144 · apps/server/package.json:17 · games/magic/ui/src/rooms/RoomList.tsx:65,139-141 | The site's game list is a hardcoded TS array inside the MIT platform UI package. Adding or removing a hosted game is a cardtable commit, not data. The server reads it from a UI package (its only production `@hadoku/game-ui` import). `game-ui` publishes it, so bomberman's `node_modules` carries cardtable's list. The prod client registers the e2e toy too: the loop at external-games.tsx:26 has no `e2eOnly` filter. `ExternalGameConfig` re-declares `HostedGame`'s three fields (id, runtime, minTier). | `git grep EXTERNAL_GAMES` (non-test): 3 readers (the server plugin, external-games.tsx, RoomList's `friendsOnlyGame`). external-games.ts:44's re-export is read only by its test. `publishLeaveOut` (game-ui package.json:15-18) leaves out BundleSlot.tsx and external-games.tsx but not the config. | Move the list to site data, `apps/server/src/plugins/external-games.json`. `ExternalGameConfig = HostedGame & { embedSrc, e2eOnly?, manifest? }` goes in platform-wire. `/api/external-games` answers `{id,label,embedSrc,relay,friendsOnly}`. game-ui keeps `registerHostedGames(list)`, called once from that answer (the room screen awaits it for an external `gameType`). Delete external-games-config.ts and RoomList's `friendsOnlyGame`. Drop `@hadoku/game-ui` from apps/server's deps. Rewrite the 4 tests that name real games (game-ui external-games.test.ts:16-23, magic codec.test.ts:33, server external-games.test.ts:255,306) onto a fixture list. | ≈ −40 | med (an invite link to an external room now waits on one fetch) | verified |
| HG-2 | seam | games/magic/ui/src/rooms/RoomList.tsx:189-205 · games/magic/ui/src/rooms/api.ts:245-248,384-386 · games/magic/ui/src/play/live/prefs.ts:107,166 · apps/server/src/plugins/external-games.ts:109 | Creating a hosted-game room lives in Magic's code, behind two gates. The fetch is in Magic's rooms client, the radio is composed in Magic's `RoomList`, and the client gate is Magic's `experimental` play pref. The server gate is an env flag, off in prod. A site without Magic, or with a second front page, has no way to create one. | RoomList.tsx:205 builds `experimental ? [...MAGIC_GAME_TYPES, ...externalTypes, CHALLENGE_TYPE] : MAGIC_GAME_TYPES`. `externalGames()` has one caller (RoomList.tsx:197). | Move `externalGames()` and the hosted-games radio entries into game-ui's `RoomFront`: it takes `hostGameTypes` and appends what the server hosts. Magic passes only its own kinds and Challenge. **Operator:** keep or drop the Experimental gate for hosted games, and flip prod's `CARDTABLE_EXPERIMENTAL_GAMES` (hadoku_site, one line). | ≈ 0 (≈ −12 Magic, +12 platform) | low | verified |
| HG-3 | truth | packages/game-server/src/room/room-type.ts:256-279 · packages/game-ui/src/rooms/BundleSlot.tsx:13-20,189-203 · (bomberman) apps/ui/src/embed/index.tsx:15-22, EmbedApp.tsx:13,71 | An own-server game's room has two seat lists. Cardtable opens `min(8, manifest max)` seats and auto-sits joiners. The bundle gets those seats as `ctx.match`, but bomberman never reads `ctx.match`: it binds its own room (`POST /api/rooms/watchparty` from `roomKey`) with its own seats, bots and Start. Cardtable's room card, seat row and spectator row describe a list the game ignores. | `hostedRoomType` adds `relaySeats` only for `runtime === 'relay'` (room-type.ts:275). For bomberman (no runtime) the plain seats still open (:273-274). The PPE reply saw the leader Start a one-player round before the second seat joined. | **Operator decision (product):** either (a) an own-server type's host room seats nobody (`hostedRoomType` with 0 seats when `runtime` is absent; everyone is in the room and its chat, and the game seats them), or (b) a rooms-protocol addition so the bundle reports its seats to the host (watchparty and bomberman too). (a) is the smallest move. | (a) ≈ +3 · (b) ≈ +40 across three repos | med | verified (the two lists); likely (what players see) |
| HG-4 | generic | games/magic/server/src/plugins/relay.ts:16-77 · games/magic/server/src/plugins/state.ts:41,54 · packages/game-server/src/room-site.ts:14-27 · games/magic/server/src/stats/keys.ts (67) | The relay runtime's site plugin has no Magic semantics but sits in Magic's plugin set. It imports only platform-wire, service-kernel and game-server, plus `./state.js` for its type. It reads `lobby` and `roomsLog` (both in `SiteState`) and `statsKeys` (Magic's `Cardtable` only). No Magic game type is a relay type (lobby.ts:663-665), so this plugin exists only for hosted games, and dropping Magic's plugins drops relay hosting. | Read all 77 lines. `statsKeys` is the one non-`SiteState` field. `KeyBook` (keys.ts) is generic, and so is MS-24's second key book (game-server relay-game.ts:96,202,383-391). | Move relay.ts and its two tests (relay.test.ts, relay-stats.test.ts) to `apps/server/src/plugins/` beside external-games.ts (site, GPL: no licence change), still typed on `Cardtable` for `statsKeys`. Typing it `SitePlugin` additionally needs MS-24's KeyBook in game-server: GPL→MIT, **operator**. | ≈ 0 (a move) | low | verified |
| HG-5 | truth | games/magic/ui/src/front/roomCard.ts:121-124 · apps/server/src/plugins/external-games.ts:77-81 | A hosted room's mode chip reads `capitalize(room.gameType)` ("Crossover-cards"), not the label the game's manifest gives. The server holds that label (`offered`) and shows it on the create radio, so one game is named two ways. | roomCard.ts:124. The label is read at external-games.ts:79 and served only by `/api/external-games`. | Rides on HG-1: the chip reads the label from the hosted-games list the client now holds, falling back to the id. | ≈ +1 | low | verified |

## HG-1 in more detail

The ruling behind the list ("no bomberman code in cardtable"; "deleting that one entry removes bomberman", wave
119) holds after the move, because the entry becomes a JSON row in the site rather than TS in the platform. The
vision doc's own target (`games-platform-vision.md`, section E) is "a game list that is data, not a hardcoded GAMES
array".

The comment at external-games.tsx:8-14 says the client registers unconditionally "so a room already made keeps
rendering whatever today's deployment flag says". That buys nothing: with the flag off the server never registers
the type, and the server quarantines that type's saved rooms (external-games.ts:126). Registering from the
server's answer is therefore at least as correct.

A bigger alternative: the room view of a hosted type carries `bundle: {src, relay}`. Then
`PlatformRoomScreen` mounts `BundleSlot` from the view, with no client registry for hosted games at all (deleting
external-games.tsx). That is a wire change (RoomBody), so it is not the smallest move.

## Checked and NOT a finding

- **Bomberman consumes the platform, it does not copy it.** It depends on `@wolffm/game-server`, `game-ui`,
  `ui-shell`, `platform-wire` and `service-kernel` (npm aliases of `@hadoku/*`). Its server is game-server's
  `startRelayGame` (`apps/server/src/index.ts:3`), its embed is ui-shell's `mountEmbed`/`embedBuild`, and its stats
  use game-server's `stats/relay-results`. Its source cites cardtable in comments only. `room.css:4` says its look
  is copied from cardtable's CSS (cosmetic, its own).
- **Embed and mount contract:** cardtable's embed (`apps/ui/src/embed/index.tsx`, `vite.embed.config.ts`) and
  bomberman's use the same ui-shell preset. `BundleSlot` and watchparty's `GameBundleSlot` both sit on rooms-client's
  `useGameBundle`. No duplicate. `BundleSlot` is left out of the published game-ui (`publishLeaveOut`) on purpose,
  since only cardtable hosts.
- **The PPE reply's "the form offers Bomberman whatever the server registered"** was fixed by a7603b4b2: the
  radio is now `/api/external-games`.
- **Build, deploy and PM2:** `apps/server`'s build bundles Magic's catalog worker and runs `warm-bridges`
  (package.json:9). That is the site being Magic's, and it does not block config-hosted games. `redeploy.yml` only
  restarts `cardtable-ppe`.
- **In-process runtime** (`runtimes/in-process.ts`): its only production reference is a type import in
  `relay-match.ts`, with no live game on it. It is kept for a native TS engine, and no hosting gap follows from it.
- **The relay runtime is not dead:** `crossover-cards` (relay, friend tier) and the e2e toy use it.
  `e2e/external-game-room.spec.ts` and `relay-fixture.spec.ts` prove the mechanism on the toy, never on a real game.
- **The games-host gallery** is hadoku_site's `/games/` page. Nothing in cardtable lists games for it.

## Covered already

- GS-1 (the rooms kit wired twice): w151 B; "measured +3, not forced" (closed).
- GS-2 (`SiteState`): landed w151 B 8f448ebdc.
- GS-3 (the spec in platform-wire): landed w147 A 9a4bbf57b.
- GS-4 (`hostedRoomType` in game-server): landed w145 D 14b716659.
- GS-7 (a Magic-worded link preview for a hosted room): **open, not placed** (wave155 notes:470). Re-verified:
  `describeRoom` (games/magic/server/src/http/preview.ts:170-188) has no non-Magic branch, so a bomberman room
  unfurls as "1v1"/"Tournament".
- GS-9, GS-12 (incl. `placement/fleet.ts:158` `TENANT = 'cardtable'`), GS-14: open, not placed.
- MS-24 (two key books): planned in sweep I's w140 row, and both books are still there on 6e4b63310. It blocks only
  HG-4's `SitePlugin` typing.
- PL-38 (Forge names in host-wire, local-jvm, streamed): closed by the tracker (w138 decision 1). PL-39: queued.
  PL-4's rest: queued.
- PL-9 (two relay fixtures): landed (relay-test-fixture.tsx is gone).
- GU-2 (`screens/route.ts` in game-ui knows Magic's routes): open, not placed.
- ST-14: landed w139 C.

## Out of scope (bomberman's own, one line each)

- `docs/PORT_BRIEF.md` is dated 2026-10-10 and still describes the watchparty-era state (the iframe, `game/` in
  watchparty).
- Bomberman binds its room from `roomKey` alone (EmbedApp.tsx:13). Whether a cardtable room id and a watchparty
  room id can collide on its server is unchecked (suspect).
- The leader can Start a one-player round before a second player's embed joins (PPE reply).

# NU (a new game, client side): refactor findings (sweep III, 6e4b63310)

Scan tree: `.claude/worktrees/refactor-scan-3` (detached 6e4b63310). Read-only: git grep, wc, reading files. Nothing
built or run. Every count is a `git grep` on this tree. Paths without a prefix are under `games/magic/ui/src/`.

**The answer in one paragraph.** A second game today has two ways in, and both work. (1) **A hosted bundle**, which
is how a Rust/WASM canvas game fits: it implements `GameBundleModule.mount(el, ctx)` (`@wolffm/rooms-protocol`,
`docs/GAME_AUTHORS.md`), gets one data row in `EXTERNAL_GAMES` (`packages/game-ui/src/rooms/external-games-config.ts:56`),
and cardtable draws the room around it: name, Leave, password, chat, seats in `ctx.match`, and a relay `ctx.channel`.
(2) **A standalone app** in its own repo on the published `@hadoku/ui-shell` (4,378 non-test lines) and `@hadoku/game-ui`
(9,969). That is bomberman's route: app frame, header, lobby (`LobbyShell`/`RoomFront`), room screen (`useRoomJoin` +
`PlatformRoomScreen`, landed in w145), `SeatList`/`SpectatorRow`, chat (`RoomChrome`), settings shell, sound engine, the
motion kit, usage counter and embed mount (`mountEmbed`).

What is still missing on both routes:
- the room path itself runs through Magic's screen (NU-1). A hosted room's leader also gets a Reset button that always fails (NU-2);
- frame-rate reporting is Magic's (NU-3);
- the relay channel tells a bundle nothing about its connection (NU-4);
- the effects the operator named are still Magic files: flights, impacts, shakes and arrows (NU-5);
- platform components are styled only by Magic sheets, beyond CS-1 (NU-6);
- a bundle never learns the player's motion and sound switches (NU-7);
- the leader's Close and make-leader confirm are Magic's (NU-8).

There is no in-process client game contract. `apps/ui` imports Magic by name, and that is fine only if every new game
is a bundle (NU-9, operator).

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| NU-1 | seam | `apps/ui/src/screens/Screen.tsx:107-108`; `screens/ConstructedScreen.tsx:41-77`; `screens/magic-room-ui.tsx:285-372,410,529,579,1841-1858`; `screens/roomSounds.ts` (49); `rooms/joined.ts` (115); `packages/game-ui/src/rooms/screen/PlatformRoomScreen.tsx:34-72` | `PlatformRoomScreen` has one caller: Magic's `RoomTableScreen`, at `magic-room-ui.tsx:1849`. Every `#/room/<id>` loads Magic's `ConstructedScreen` chunk. It builds a tables client, parses the room with Magic's `roomsClient()`, and runs every hook in lines 285-1846 before it hands a non-Magic room to the platform screen. Three room behaviours a hosted room gets only because Magic's screen runs them: join/leave/ready sounds (`useRoomSounds`, `:613`, file has no Magic in it), the tab's joined mark that gates chat (`markJoined`/`clearJoined`, `:360-364`, GU-8), and the leader's Close (`:1854`, NU-8). A standalone game on `PlatformRoomScreen` gets none of the three. | read both; `git grep PlatformRoomScreen` → 1 non-test caller; `roomSounds.ts` imports only react + game-ui `playRole` | Add a site `apps/ui/src/screens/RoomRoute.tsx` (~60). It reads once with game-ui `useRoomJoin` over `roomCoreClient`, gives a Magic type to `ConstructedScreen` with that read as `initial` (the `takeWarmRoom` shape already exists), and gives any other type to `PlatformRoomScreen`. Move `roomSounds.ts` into game-ui and call it from `PlatformRoomScreen`, and the same for `joined.ts` (GU-8). Magic deletes its non-Magic branch (1841-1858), the `isKnownNonMagicRoom` gates (410, 529, 579) and `shouldJoin`. Magic semantics to cut first: none in the moved files. | ≈ +50 (site +60, platform +25, Magic −35). It grows: the platform room screen becomes reachable without Magic, which is the operator's ask. | high: every room e2e spec; a Magic room's join-on-refusal must stay on the table route | verified (gap), likely (net) |
| NU-2 | truth (bug) | `screens/magic-room-ui.tsx:1854`; `screens/tableActions.ts:19-21`; `games/magic/server/src/room/lobby.ts:395-399,1052-1056,1527-1530`; `server/src/http/table-actions.ts:97,217-223` | The leader of a hosted-game room (bomberman, crossover-cards) is shown **Reset**. `resettable={draftStartedAt === null}` is true there, because `magicGame()` of a non-Magic room is `NO_MAGIC_GAME`, whose `draftStartedAt` catches to null. Reset posts Magic's `rooms/:id/tables/reset`. `Lobby.#room` returns undefined for any non-Magic room, so the server answers 404 "no such room" every time. | read the client path and the server path; no e2e presses `room-reset` in a hosted room | Pass `resettable={false}` in the non-Magic branch (1 line), or, with NU-8, give the platform room screen Close only. Prove it with a unit test on the branch. | ≈ 0 | low | likely (read, not run) |
| NU-3 | generic | `play/live/frame-watch.ts` (721); `play/live/work-meter.ts` (44); `rooms/page-frames.ts` (49); `rooms/scroll-watch.ts` (153); `packages/platform-wire/src/telemetry.ts:26`; `packages/service-kernel/src/relays/frames.ts` | The browser half of frame-rate telemetry is Magic's, though its server half (`relays/frames.ts`, the daily `DEGRADED` line) is platform. The Magic parts are small: `boardFacts(BoardView)` (`frame-watch.ts:237-252`, 16 lines, already injected as `host.board`), the `.match-clock` selector (`:305`), the `WorkLabel` names (`work-meter.ts:17`), and the `ClientEvent` type from `@hadoku/shared` (`:39`), which is platform-wire's `ClientDataSchema`. `PageEventSchema.page` (platform-wire) lists Magic's `'draft'` page. A second game copies ~950 lines or reports no frame rate. | read; `watchFrames` callers: `LiveBoard.tsx:797`, `page-frames.ts:36`; history is all our own commits | Move `frame-watch.ts` (minus `boardFacts`), `work-meter.ts` (string labels), `scroll-watch.ts` and `page-frames.ts` (page name as a parameter) to `packages/ui-shell/src/perf/`. Add a `quiet?: (node) => boolean` host seam for the clock. Tests move with them (`frame-watch.test.ts` 641, `scroll-watch.test.ts` 135). Make `page` a string in platform-wire, or let each game extend the enum. | ≈ +5 (≈ 950 move across the fence) | low; GPL→MIT relicense of our own code (operator) | verified |
| NU-4 | seam + dup | `packages/game-ui/src/rooms/relay-channel.ts:24-90`; `rooms/BundleSlot.tsx:97-116`; `draft/connection.ts:29-134`; `draft/socket.ts:265-300`; `play/live/match.ts:1405-1435`; `packages/game-ui/src/restart-notice.ts`; `components/connection-state.ts` | A hosted bundle's channel (`openRelayChannel`) rejoins on reconnect but tells nobody it dropped, and it does not listen for a planned restart. Neither the bundle nor `BundleSlot` can say "Reconnecting…" or "Updating…". The phase function `connectionState` is still Magic's (`connection.ts:57`, no Magic in it; GU-5's move, queued in w145's closing notes). The draft and match drivers each hand-write the same block: connect, rejoin if ever connected, disconnect, and `watchRestart`. | read all three; the relay has no `disconnect`/`watchRestart` listener | Add game-ui `trackConnection(transport, onRejoin)` → `ConnectionFacts` (~45), over `watchRestart`. Use it in the relay channel (exposed as `onConnection`), `draft/socket.ts` and `match.ts`. Move `connectionState` beside `connection-state.ts`. `BundleSlot` draws `ConnectionBanner` over a relay slot. | ≈ +10 (platform +60, Magic −50) | medium: match reconnect is load-bearing; the w145 C red came from this area | verified (gap), likely (dup size) |
| NU-5 | generic | `play/live/projectile.ts` (334: `fly`, `impact`, `slingFrames`, `along`); `play/live/crash.ts` (133: `crash`, `shake`); `play/live/gestures/arrow.ts:51-450` (`arrowShape`, `newArrow`, `positionArrow`, `breathe`, `removeArrow`, `aimBetween`, `edgeNearest`); `play/motion.ts:59-90` (`damagePower`, `damageSize`); CSS `projectile.css` (296), `crash.css` (100), `arrow.css` (229) | The effects the operator named (object flights, impacts, shakes, arrows) are DOM effects on an overlay with no card in them. The Magic bits: `hue: ManaColor` (`projectile.ts:139,227`; the CSS colour map `projectile.css:23-48`) and arrow's stack/auto-target half (`arrow.ts:536-815`). `blowContext`/`seedOf` are MO-11. A non-card game copies ~900 TS + ~600 CSS lines. | imports read: projectile imports only the kit, `ManaColor` (type) and `damageSize`; crash imports the kit + projectile; arrow imports `centreOf` (`lift.ts`) and types | After MO-3 (recipes return `Running`, so the platform API is not born with positional `tempo`), move them to `packages/ui-shell/src/effects/`. `hue` becomes `colour: string` (written as `data-colour`; Magic keeps its WUBRG rules); `damageSize` moves; arrow splits at ~:450. | ≈ 0 (≈ 1,500 move) | medium: fx e2e (`fx-effects`, `arrow.spec`, `projectile-trail`); licence (operator) | verified (no Magic beyond the named bits) |
| NU-6 | generic | platform emitters `packages/game-ui/src/front/PatchNotesCard.tsx`, `front/Gallery.tsx`, `front/RoomFront.tsx` (`ct-error` ×2), `rooms/screen/RoomShell.tsx` (`ct-error`), `packages/ui-shell/src/sound/GainSlider.tsx`; their only stylers `front/front.css:21-32,56-71,83-290` (≈ 236), `styles.css:299-302`, `screens/SoundBuilder.css:115-131` | Beyond CS-1 (the room screen's classes): the platform's patch-notes card and gallery (bomberman-ready front-page parts) draw `front-card*`, `patch-notes*` and `gallery*` classes, styled only by Magic's `front.css`, through Magic's alias tokens (`--bg-raised`, `--line`, `--radius`, `--accent`). `.ct-error` and `.sound-gain` are the same case. `.room-leave__ask` is styled nowhere. | every `className` literal in `packages/*/src/**/*.tsx` against every sheet: 36 classes have no platform rule, and these are the platform-owned ones (`discord-chat`, drawn by Magic's `WildcardCard`, is Magic's own) | `packages/game-ui/src/front/front-card.css` (the frame, patch notes and gallery; tokens rewritten to fleet `--color-*`/`--hdk-*`) imported by the two components. Move `.ct-error` into game-ui `Button.css`'s sibling and `.sound-gain` into `ui-shell/src/sound/GainSlider.css`. Magic keeps `--upcoming`/`--wildcard`/events/podium. | ≈ +5 (≈ 255 move) | medium: `css-ownership`/`css-truths` rules, cascade order; licence (operator, same as CS-1) | verified |
| NU-7 | seam | `packages/game-ui/src/rooms/BundleSlot.tsx:97-111`; `docs/GAME_AUTHORS.md:39-56`; `apps/ui/src/App.tsx` (`useMotion(documentRoot)`); `packages/ui-shell/src/motion/index.ts:31,66-71` | A hosted bundle's `ctx` carries theme, identity, seats, channel, `close` and `setLive`, but none of the player's switches: Card motion / Screen shake / Ambient (the operator's 2026-11-21 ADHD ruling), mute, volume. The switches are written as `data-motion`/`data-shake`/`data-ambient` on `<html>`, which a shadow root's CSS cannot select portably (no `:host-context` in Safari/Firefox). This is undocumented, so every outside game ignores them. | read; `GAME_AUTHORS.md` has no line on motion or sound | Widen `ctx` locally as `setLive` already is (`GameBundleContextWithLive`, `BundleSlot.tsx:118-124`) with `prefs: { motion: MotionState; muted: boolean; level: number }`, re-sent on change, and document it. Later ask rooms-protocol for the field. | ≈ +25 (grows: the only way a bundle honours the ruling) | low | verified (gap) |
| NU-8 | dup + generic | `rooms/CloseRoom.tsx` (99) + `CloseRoom.css` (23); `screens/leader/LeaderAsk.tsx` (55) on `play/prompts/ConfirmPrompt.tsx` (469, Forge prompt, imports `CardTile`/`ManaPip`); `packages/game-ui/src/rooms/screen/RoomShell.tsx:170-212` (`RoomLeave`) | "Button → Cancel / danger confirm → error line" is written twice: `RoomLeave` (platform) and `CloseRoom` (Magic, Close + Reset). The leader hand-off confirm, which every game wiring `SeatList.onMakeLeader` needs, is built on Magic's Forge prompt. Callers: `CloseRoom` ×3 (`magic-room-ui.tsx:1854,1933`, `PodScreen.tsx:286`); `useLeaderAsk` ×2 (`magic-room-ui.tsx:1389`, `PodLobby.tsx:82`). | read all three | game-ui `AskButton` (~45) used by `RoomLeave` and a game-ui `CloseRoom` (Close via `core.close`; Reset stays Magic's, passed in `headerTools`); `LeaderAsk` moves to game-ui on `Modal`. Keep testids (`room-close*`, 18 e2e hits; `leader-ask*`). | ≈ −30 | medium: e2e on the asks (`w123b-button-roles.spec.ts`) | verified |
| NU-9 | seam | `apps/ui/src/screens/Screen.tsx:11-36,80-121`; `apps/ui/src/composition.tsx:10-20`; `apps/ui/src/screens/LobbyScreen.tsx:49-57`; `apps/ui/src/App.tsx:47-48`; `packages/game-ui/src/screens/route.ts:92-121` | There is no client-side game module. `apps/ui/src` has 49 import lines from `@hadoku/magic-ui` in 9 files (32 outside the `fit/` harness pages), and the route union is cardtable's, living in a platform file (GU-2). An in-process second game would edit `route.ts` (platform), `Screen.tsx`, `composition.tsx` and `LobbyScreen.tsx`. The bundle row (`EXTERNAL_GAMES` + `registerGameRoomUi`) is the contract that exists, and it fits "a Rust client package". | `git grep -c @hadoku/magic-ui -- apps/ui/src` (non-test) → 49 | No `GameUiModule` registry now. Settle that every new game is a bundle, then: finish GU-2 (route out of game-ui), GU-6/GU-7 (defaults, so `composeGame` registrations are optional) and NU-1. | 0 | none | verified |
| NU-10 | paths | `packages/game-ui/src/rooms/external-games-config.ts:56-79`; `rooms/external-games.tsx:26-32`; `apps/server/src/plugins/external-games.ts:42,111`; `rooms/RoomList.tsx:65,140` | Cardtable's own list of hosted games (bomberman, crossover-cards, an e2e toy) is data in the MIT package published to npm, and it registers `BundleSlot`s as an import side effect. It is one source of truth (server and client read it), but it is the site's data shipping in every game's dependency. | read | Keep `ExternalGameConfig` in game-ui. Move the array to the site (`apps/ui` composition hands it to a `registerExternalGames`; `apps/server` imports the same file). Magic's `RoomList` reads the registry. | ≈ +5 | low | verified |
| NU-11 | paths | `settings/TrimScreen.test.ts` (141); `room/floatingChat.test.ts` (67) | Tests of platform code that live in Magic's tree. The first imports only game-ui/ui-shell; the second only watchparty-ui `RoomChrome`. They guard the published packages from outside them. | imports read | Move to `packages/game-ui/src/settings/` and `packages/game-ui/src/room/`. | 0 | low | verified |
| NU-12 | truth | `packages/ui-shell/src/motion/flip.ts:4` ↔ `motion/index.ts:99` | An import cycle in the motion kit: `flip.ts` takes `prefersReducedMotion` from `index.ts`, which re-exports `flip` (vibeCheck `no-circular`, still true on 6e4b63310). | read | Move the three switches (`index.ts:22-93`) into `motion/switches.ts`; `index.ts` re-exports. | ≈ +3 | low | verified |
| NU-13 | truth | `packages/game-ui/src/room/RoomShell.tsx:20-22` | The chat chrome's header says the `/room` namespace is `games/magic/server/src/room/serve.ts`. It is `packages/game-server/src/room/serve.ts`: chat is already platform. | `ls` | Fix the cite. | 0 | none | verified |

## The checklist: what a second game gets, and from where

| capability | lives in | layer | missing / finding |
| --- | --- | --- | --- |
| room: read + join on refusal, password | `game-ui rooms/screen/useRoomJoin.ts` (198), `RoomShell.tsx` (213) | platform | reached only through Magic's route (NU-1); the shell's classes are styled in Magic's `screens.css` (CS-1) |
| room: seats, ready, make-leader, AI seats | `game-ui seats/SeatChip.tsx` (`SeatList`, `onReady` slot, `onMakeLeader`) | platform | the leader confirm is Magic's (NU-8) |
| room: leave | `game-ui rooms/screen/room-exit.tsx`, `RoomLeave` | platform | — |
| room: leader Close / Reset | `rooms/CloseRoom.tsx` | Magic | NU-8; a hosted room's Reset always fails (NU-2) |
| room: spectator row | `game-ui seats/SpectatorRow.tsx` | platform | — (GU-9's shim is gone) |
| room: chat (joining a room = joining its chat) | `game-ui room/RoomShell.tsx` → watchparty-ui `RoomChrome`; server `game-server/room/serve.ts` | platform | chat is gated by Magic's `rooms/joined.ts` (GU-8) |
| room: join/leave/ready sounds | `screens/roomSounds.ts` | Magic, no Magic semantics | NU-1 |
| room-type registry | `game-ui rooms/game-setup.ts` | platform | one reader, reached via Magic (NU-1) |
| room socket client | `game-ui rooms/room-core-client.ts`, `feed.ts`, `room/socket-options.ts` | platform | — |
| match socket client (seq/epoch, rejoin, resync) | `draft/socket.ts` (544), `play/live/match.ts` (4,395) | Magic | a hosted game uses the relay instead; the connect/rejoin block is duplicated (NU-4) |
| relay channel (hosted bundles) | `game-ui rooms/relay-channel.ts` | platform | no connection state (NU-4) |
| connection status | `game-ui components/ConnectionBanner.tsx`, `connection-state.ts` (type); `draft/connection.ts` (function) | split | GU-5's move queued; NU-4 |
| restart notice ("Updating…") | `game-ui restart-notice.ts` | platform | the relay doesn't listen (NU-4) |
| presence (who is here) | `game-ui seats/platform.ts` `membersHere`; RoomChrome roster | platform | — |
| presence (shared pointers, in-game) | `play/live/presence.ts` (1,617), card-shaped; the hands model `placed.ts:336-400` is generic | Magic | BL-16 (operator) |
| latency | — | — | nothing measures RTT on any client socket; absent, not duplicated |
| embed / watchparty mount | `ui-shell embed/mount.tsx` (`mountEmbed`), `game-ui embed/bound-room.tsx` | platform | `render` returns a ReactNode: a WASM canvas wraps one component. `apps/ui/src/embed/EmbedApp.tsx`'s `NOT_A_TABLE` list is cardtable's (composition root) |
| motion kit: animate, Stage, flip, frames, particles, stand-in, switches, `motionCss` | `ui-shell motion/` (≈ 1,000) | platform | NU-12 cycle; `card()`/`--card-w` naming (MO-11, ruled keep) |
| flights, impacts, crash, shake, arrows | `play/live/projectile.ts`, `crash.ts`, `gestures/arrow.ts` | Magic, generic | NU-5 (after MO-3) |
| damage numbers, placed stack, gestures, pacing | `numbers.ts` (1,623), `placed.ts` (2,058), `gestures/install.ts` (2,377), `pace.ts` (1,004) | Magic, card/Forge-shaped | not portable: `BoardView`, battlefield, stack; `pace.ts:199` reads forge-wire `INPUT_FRAMES`/`DELTA_TYPE`. The generic half of pacing is the kit's `Stage` (unlock clock), and "a real-time game asks for neither" (`stage.ts:4`) |
| reduced motion | kit `prefersReducedMotion`, `screenShakeAllowed`, `motionCss` | platform | a bundle never sees the switches (NU-7) |
| sound engine, mixer, mute, queue | `ui-shell sound/`, `game-ui sound/index.ts` (silent fallback) | platform | Sound tab in Magic (GU-7); `hoverControl` checks `data-card-id` (GU-10) |
| settings shell, Display/Motion/keys | `game-ui settings/Settings.tsx` | platform | `Game`/`Sound` parts required (GU-7) |
| prefs | `@wolffm/prefs-client`, `DisplayPrefs` | platform | — |
| themes / tokens | fleet `--color-*`/`--hdk-*` read directly by platform CSS; Magic aliases them (`styles.css:88-174`) | platform | platform components styled in Magic sheets (NU-6, CS-1); z scale fallbacks match Magic's values |
| toasts | — | — | none exist; each surface draws its own status line. Nothing to move |
| usage telemetry | `ui-shell usage/index.ts`; `game-ui usage.ts` | platform / cardtable wiring | `game-ui usage.ts` reads cardtable's route (GU-2) |
| frame-rate reporting | `play/live/frame-watch.ts` | Magic | NU-3 |
| app frame, header | `ui-shell chrome/AppChrome.tsx`, `game-ui app/GameAppShell.tsx` (`GameHeader`) | platform | `GameAppShell` has 0 cardtable callers (bomberman's) |
| router | `game-ui screens/router.ts` (generic), `screens/route.ts` (cardtable's union) | platform file, site content | GU-2 |
| front page / game picker | `game-ui front/LobbyShell.tsx`, `RoomFront.tsx`, `PatchNotesCard`, `Gallery` | platform | NU-6 (styles); Magic's `RoomList` composes the picker |
| stats screen | `@wolffm/game-stats-ui` (hadoku_site) | fleet | — |
| admin console | — | — | none in the client: tournaments are a CLI, friend tools check their own tier |
| player mark | `play/marks.tsx` | Magic, no Magic semantics | GU-6 (no default) |
| game plug-in contract | bundle: `EXTERNAL_GAMES` row + `GameBundleModule`; in-process: none | platform / site | NU-9, NU-10 |

## NU-1 in detail: why the route matters more than the screen

w145 built the right kit (`useRoomJoin`, `PlatformRoomScreen`, `SeatList` slots), but it wired it from the inside: Magic's
screen reads the room, then delegates. Three consequences, each checked:

1. A hosted room's first paint waits for Magic's room chunk (`ConstructedScreen` → `magic-room-ui.tsx`, 2,156 lines, plus
   its imports: deck chooser, pod screen, gauntlet, tables client).
2. The room record is parsed by Magic's composition (`rooms/api.ts` → `@hadoku/shared` `RoomView`). A future game's own
   room fields would have to pass Magic's schema.
3. The room-level behaviours that are not Magic (sounds, joined mark, Close) live in Magic's hooks above the branch. A
   standalone game on `PlatformRoomScreen` silently lacks them; the hosted path has them only by accident of hook order.

The cut: `RoomRoute` (site) owns the one read. For a Magic type, its result goes to `ConstructedScreen` as the warm
`initial` view (the shape `takeWarmRoom` already hands in). A Magic room's join-on-refusal must stay on the table route
(`magic-room-ui.tsx` header, "A draft room does not touch the tables API … the table READ still runs"), so `RoomRoute`
reads without joining when the type is Magic's, as `shouldJoin` does today. Prove it with the room specs on a claw and
`EmbedApp.test.ts` (it waits on `constructed`).

## NU-3 in detail: what moves and what stays

| moves (platform) | stays (Magic) |
| --- | --- |
| `watchFrames`, buckets, histogram, stretch/loaf/summary/phases/env reports, `pageFacts`, `envFacts`, `gpuRenderer`, `pageActivity` (with a `quiet` seam) | `boardFacts(BoardView)` (16 lines), `.match-clock` as the quiet selector |
| `work-meter.ts` with `string` labels | the labels `'forge' \| 'board' \| 'effects' \| 'gestures'` |
| `scroll-watch.ts`, `page-frames.ts` (page as a parameter) | `RoomList.tsx`'s and `DraftScreen`'s calls |

Bomberman's canvas has the same need: a frame loop it does not want to instrument by hand. The service-kernel relay
already rolls up any surface's `perf` lines; only `PageEventSchema.page`'s enum (`'front' | 'draft'`) stands in the way of
a new surface name.

## Checked and NOT a finding

- **`numbers.ts`, `presence.ts`, `placed.ts` (outside BL-16's hands model), `gestures/install.ts`, `tempo.ts`, `dice.ts`,
  `pace.ts`**: card- or Forge-shaped (`BoardView`, battlefield, stack, forge-wire packets). Nothing a canvas game reuses
  beyond what the kit already holds.
- **`mountEmbed` / `bound-room.tsx` / `HOST_CSS`**: generic and used by both games; React-only `render` is no barrier, since
  a bundle can be anything.
- **Chat**: platform end to end (`RoomChrome`, `game-server/room/serve.ts`).
- **`ui-shell/usage`**: generic; only game-ui's wiring is cardtable's (GU-2).
- **Sound engine**: platform, with a silent fallback for a game that registers nothing.
- **Platform CSS tokens**: read the fleet's `--color-*`/`--hdk-*` directly. No platform sheet reads a Magic alias
  (`--danger`, `--ink`, `--bg`: 0 hits in `packages/**/*.css`). The four `--z-*` fallbacks (`Modal.css:6`, `Popover.css:13`,
  `RoomFront.css:578`, `top-layer.css:12`) equal Magic's scale.
- **`GameAppShell`**: 0 callers in cardtable, but bomberman consumes it from npm; not dead.
- **`external-games.tsx:8-9` stale comment** (w145 closing notes): fixed on 6e4b63310.
- **Toasts, admin console, latency display**: none exist on the client, so there is nothing to unify.
- **`pod/PodSeats.css` vars read by `SeatChip.css`** (`--seat-width`, `--seat-list-margin`, `--seat-label-max`): hooks with
  fallbacks, Magic customising a platform component as designed.

## Covered already

- **GU-1** (platform room screen): landed w145 (dab0c78b4, a83da65a0). NU-1 is new: its only caller is Magic's screen.
- **GU-2** (platform files bound to cardtable's route): **open, not on the board**. Still 5 platform importers
  (`pageToolbar.tsx:8`, `toolbarPage.tsx:21`, `SessionPrompt.tsx:16`, `TrimScreen.tsx:12`, `usage.ts:9`), 40 importers in
  all.
- **GU-3**: landed w145; "GU-3's collapse" queued in w145's closing notes.
- **GU-4**: landed w145.
- **GU-5**: the draft's 'updating' re-landed (board, 22300ff2d..7489a7034); the `connectionState` move is queued in w145's
  closing notes. NU-4 adds the relay channel and the two drivers' blocks.
- **GU-6** (`PlayerMark` default; `registered.ts` error names `./composition.tsx`): open, not on the board.
- **GU-7** (Sound tab, required `Game`/`Sound`): open, not on the board.
- **GU-8** (`joined.ts`/`latest.ts`/`roomName.ts` to game-ui): open, not on the board; folded into NU-1 for `joined.ts`.
- **GU-9**: done (`RoomSpectators.tsx` gone).
- **GU-10** (`hoverControl`'s `data-card-id`, `game-ui sound/index.ts:60-62`): open, not on the board.
- **GU-11** (Magic `setSettings` re-wrap, `rooms/api.ts:412`): open, not on the board.
- **CS-1** (RoomShell's classes styled in `screens.css`): board row "operator: relicense…" (workstreams.md:293).
- **BL-16** (shared-hands drag model, `placed.ts:336-400`): same operator row.
- **BL-4 / BL-7 / BL-8** (`restartMark`, `throttle`, `perFrame`): landed (kit and `game-ui/throttle.ts`).
- **MO-1 / MO-2 / MO-4 / MO-9**: landed w144. **MO-3, MO-5–MO-8, MO-10**: queued (workstreams.md:249). NU-5 waits on MO-3.
- **MO-11** (`blowContext`/`seedOf` in Magic; `cardMotion` naming ruled keep): the code half is open, not on the board.

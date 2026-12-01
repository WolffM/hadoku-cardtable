# generic-ui: refactor findings

Scan tree: `.claude/worktrees/refactor-scan-2` (origin/main e0b1c4dae). Second game read for evidence:
`~/repos/hadoku-bomberman` (consumes `@wolffm/game-ui` 0.1.199, `@wolffm/ui-shell` 0.1.203). Read-only; nothing
built or run. Every "used by" count is a quote-agnostic `git grep` (a single-quote pattern missed DraftScreen's
double-quoted imports once; re-checked).

Bottom line: the platform packages already carry most of the client a second game needs (app frame, header,
lobby/front page, room chat chrome, seats rows, settings shell, sound engine, motion stage, usage, embed mount),
and bomberman uses them. **The one large gap is the room screen itself**: join, password, leader, leave, ready and
the game-type switch live inside Magic's `RoomTableScreen` (GPL), so bomberman wrote its own (430 lines), and a
bomberman room opened inside cardtable is drawn by the Magic screen. Second gap: five platform files are bound to
cardtable's own route singleton, so another game cannot use them at all.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GU-1 | generic | `games/magic/ui/src/screens/magic-room-ui.tsx:1167-1171,1229,1245-1247,1424-1481,2316-2330,2877-2943,3147-3170`; `packages/game-ui/src/rooms/game-setup.ts:1-88`; bomberman `apps/ui/src/screens/RoomScreen.tsx` (203), `room/RoomPage.tsx` (227) | The platform has a room *registry* (`registerGameRoomUi`) but no room *screen*: the read-and-join, password gate state, leader, make-leader ask, leave, game-type picker and spectators row all live in Magic's `RoomTableScreen`. `gameRoomUiFor` has one caller, Magic's (`magic-room-ui.tsx:2871,2954,2955`) | `game-setup.ts` header says "the room screen owns join, password, leader…" but that screen is GPL Magic code; bomberman re-implements join/leave in `game/connection.ts:506-528,782-822` and its own page | game-ui `useRoomJoin(roomId, core)` (read via `room-core-client`, join on refusal, password, `joinRefused`) + `PlatformRoomScreen` that renders `rooms/screen/RoomShell` and calls `gameRoomUiFor(gameType)`; Magic's table/deck/streamed state becomes its `setup`/`game` parts | cardtable ≈ −100 (move ≈ 250 out of magic-room-ui, ≈ 150 in); bomberman ≈ −250 once adopted | high (biggest file, e2e on every room spec; publish + bomberman bump) | verified (gap); likely (net) |
| GU-2 | truth | `packages/game-ui/src/chrome/pageToolbar.tsx:8,17`; `chrome/toolbarPage.tsx:21,70-72`; `room/SessionPrompt.tsx:16,58`; `settings/TrimScreen.tsx:12,20`; `usage.ts:9,121-125`; `screens/route.ts:1-333` | Five MIT platform files import cardtable's `navigate`/`locationRoute` singleton from `screens/route.ts` (cardtable's whole Route union: draft, deck, match, sounds, stats, library, rally-embed…). A second game's router (bomberman builds its own with `createHashRouter`) is a different singleton, so these navigate the wrong router or read `{kind:'lobby'}` forever | bomberman imports none of the five; `SessionPrompt`'s "No" does `navigate({ kind: 'lobby' })` (SessionPrompt.tsx:58); `usage.ts` `screenOf` matches `room`/`table`/`step` kinds (121-125) | register `{ home(): void; screenOf(): string }` via `registered()` (fallback: `location.hash = ''` / `'other'`); move `route.ts` to `apps/ui/src/` (33 importers, all Magic/apps). PL-38 listed route.ts as a move and wave138 closed it as ~0 net; **new here**: the five platform importers, which make the files unusable by a second game — the reason to do it is correctness, not lines | ≈ −5 (+12 registration, −17 cardtable bindings); 33 import-path edits | medium (import churn) | verified |
| GU-3 | param | `packages/game-ui/src/rooms/screen/RoomShell.tsx:19-58,88,106-115`; bomberman `room/RoomPage.tsx` | `RoomShell`'s streamed (Forge desktop, D19a) and password props are all required, and its root is `data-testid="constructed"` (a Magic format name). Bomberman passes 11 stubs: `shellRef={noop} settled streamed={false} streamedSubLine={null} resolved pending={false} pendingBody={null} streamedBody={null} locked={null} password="" onPasswordChange={noop} onPasswordSubmit={noop} roomMissingMessage={null}` | only cardtable caller `magic-room-ui.tsx:2877`; 17 streamed refs in game-ui are all this file; testid `constructed` has 76 hits in cardtable | make streamed/pending/password props optional (default off), collapse `streamed`+`streamedBody` into one optional `body` override; keep the testid (rename = 76 e2e hits, not worth it) | ≈ −4 here, −11 bomberman | low | verified |
| GU-4 | dup | `magic-room-ui.tsx:3190-3266` (PlayerRow) vs `packages/game-ui/src/seats/SeatChip.tsx:170-205` (SeatList member seat) | Same `<li class="pod-seats__seat">` markup twice: avatar, crown with `SEAT_CROWN_PATH`, `PlayerName`, ready `StatusPill`, make-leader `ActionButton`. PlayerRow adds only the own-seat ready button | read both; differences are testids (`room-seat-N`, `room-leader`, `room-seat-make-leader` vs `pod-seat-N…`) and the own ready toggle (`ready-toggle`, 166 hits / 54 files — kept) | `SeatList` gains `onReady` for `mySeat` and a `testIdPrefix` (default `pod-seat`); Magic passes `room-seat`; delete PlayerRow | ≈ −60 | medium (`room-leader` 4 files, `room-seat-make-leader` 1 file change name) | verified |
| GU-5 | truth | `games/magic/ui/src/draft/connection.ts:60-133`; `packages/game-ui/src/components/ConnectionBanner.tsx` (60), `connection-state.ts` (38); `packages/game-ui/src/restart-notice.ts`; `play/live/match.ts:262`; `play/live/LiveBoard.tsx:947-990`; `pod/PodScreen.tsx:397-399` | Four connection-status implementations. Only the board listens for planned restarts (`watchRestart`, one caller `match.ts:262`), so during a deploy the board says "Updating…" while the draft banner and pod dot say the connection dropped. `connectionState` itself has no Magic in it but lives in Magic's draft folder | read all four; bomberman hand-rolls "Reconnecting…" pills | move `connectionState` to game-ui beside `ConnectionBanner`, add the `updating` phase fed by `watchRestart`; LiveBoard/PodScreen/DraftScreen read it | ≈ −40 | low-medium (status text in e2e: grep `Reconnecting` first) | verified (mechanism); likely (user-visible: not observed in telemetry) |
| GU-6 | generic | `packages/game-ui/src/components/Avatar.tsx:17-18`; `games/magic/ui/src/play/marks.tsx:15-32`; `apps/ui/src/composition.tsx:26`; bomberman `apps/ui/src/main.tsx:49`, `embed/index.tsx:71`, 2 tests | The player mark is registered with no fallback, so every game must register one or `Avatar` throws. Magic's `PlayerMark` is a plain silhouette with no Magic in it. Also `registered.ts:8`'s error text names cardtable's `./composition.tsx`, wrong for any other app | read `marks.tsx` (32 lines, SVG plate + head/shoulders) | move `PlayerMark` into game-ui as the fallback; drop cardtable's registration; fix the error text to say "the app's composition root" | cardtable ≈ −3; bomberman −4 (+2 tests) | low | verified |
| GU-7 | generic | `games/magic/ui/src/settings/SoundSettings.tsx` (93); `packages/game-ui/src/settings/Settings.tsx:58-67`; `sound/match-music.ts:35-38` | The Sound tab is entirely generic (mute, volume and music sliders, track picker) except `trackName` stripping `^[WUBRG]{1,2} · `. `SettingsParts.Game`/`Sound` are required with no fallback, so a game must write its own Sound tab | bomberman has its own `VolumeControl` (46) + `audio.ts` instead of the tab | move SoundSettings to game-ui as `Sound`'s default with an optional `trackName`; make `Game` optional (no tab when absent) | ≈ −5 cardtable (move); lets bomberman drop VolumeControl later | low | verified |
| GU-8 | generic | `games/magic/ui/src/rooms/joined.ts` (115), `rooms/latest.ts`, `rooms/roomName.ts` | Three Magic-folder utilities with no Magic: tab membership (`sessionStorage`, gates chat in `apps/ui/src/App.tsx:266-267`), latest-wins reads (6 importers), default room names (bomberman has its own `defaultRoomName`, `LobbyScreen.tsx:53`) | imports: react only / nothing / nothing | move to `packages/game-ui/src/rooms/`; bomberman can drop its name list | 0 cardtable; bomberman ≈ −20 | low | verified |
| GU-9 | dead | `games/magic/ui/src/screens/RoomSpectators.tsx` (21) | Pure forwarding shim to game-ui `SpectatorRow` | callers `magic-room-ui.tsx:232,2755`, `pod/PodLobby.tsx:25,150` | import `SpectatorRow` at the 2 callers, delete | −21 | low | verified |
| GU-10 | generic | `packages/game-ui/src/sound/index.ts:60-65` | `hoverControl` checks `data-card-id` and plays `ui.hover-card`: Magic in a platform file | one caller, `LiveBoard.tsx:300,3309`; role defined in `packages/shared/src/sounds.ts:260` | move it next to its caller in `play/live/` | 0 (moves 6) | low | verified |
| GU-11 | dup | `games/magic/ui/src/rooms/api.ts:411` vs `packages/game-ui/src/rooms/room-core-client.ts` `setSettings` | Magic's `setSettings` re-wraps `core.write` with its own message ("Could not change the room settings") instead of `core.setSettings` ("Could not change the settings"), which bomberman uses | read both | call `core.setSettings`; pick one wording | ≈ −3 | low (e2e on the message: none found) | verified |

Totals: 11 findings (1 dead, 2 dup, 1 param, 2 truth, 5 generic). Estimated net in cardtable ≈ −235 non-test
lines if all land, ≈ −310 more in bomberman after it adopts GU-1/3/6/8.

## GU-1: the platform room screen

What a second game re-implements today, all inside `RoomTableScreen` (`magic-room-ui.tsx` 1095-2972):

- **Read and join a room the viewer is not in.** For a non-Magic room: 1424-1481 (`rooms.get`, `rooms.join` with the
  password, `joinRefused` 3147 → `locked`/`genericJoinError`). For a Magic room the same dance runs through the Magic
  table route (1340-1414) because a draft room's invite link must make a membership. The cut: the generic part is
  "read the room record; on refusal join once with the password; map the refusal" — no table in it.
- **Password gate state**: 1167-1171, submit 2936-2941 (the markup is already in game-ui `RoomShell` 117-142).
- **Leader**: `iAmLeader` 1245, leader member 1247, make-leader ask `leaderAsk`/`passRoomLeader` 2316-2330.
- **Game type**: `isKnownNonMagicRoom` 1229 and the header's game-type picker (2489, 2536).
- **Chrome**: `CloseRoom` 2929, `SettingsGear` 2930, spectators 2755, all handed to game-ui `RoomShell` at 2877-2943.

Magic part that stays: the table read, deck chooser, streamed (Forge desktop) mode, constructed/draft/tournament
modes, `MatchRules`, `writeRoom` (2117) for Magic writes, seats 2-max.

Target: `packages/game-ui/src/rooms/screen/` — `useRoomJoin.ts` and `PlatformRoomScreen.tsx`. `GameRoomUi`
(`game-setup.ts`) is already the right seam: the screen draws the generic frame and the registered `setup`
(pre-match) or `game` (match) for the room's `gameType`. Bomberman's `RoomScreen`+`RoomPage` would become a
`registerGameRoomUi('bomberman', { setup: ModeCard + SeatList, game: Board })`. **Do not do this as a split of
magic-room-ui.tsx** (other agents own that file's split); this is the target the split should cut toward.

## GU-2: platform files bound to cardtable's router

`createHashRouter` (`screens/router.ts`, 209 lines) is generic and bomberman uses it. `screens/route.ts` is not: it
is cardtable's own route table and singleton. The five platform importers each need one thing — "go home" (three),
"what screen is this" (usage), "is this a match/deck/step page" (toolbarPage, which is a cardtable layout choice and
belongs in `apps/ui`). A `registered<{home, screenOf}>` with a fallback keeps every file MIT and game-free.
`RoomHomeProvider`/`leaveRoomThen` (`rooms/screen/room-exit.tsx`) already do this right for leaving a room: a
context the app provides, not an import.

## GU-5: one connection phase

| surface | file | listens for restart | says during a deploy |
| --- | --- | --- | --- |
| board | `LiveBoard.tsx:947-990` via `match.ts:262` | yes | "Updating…" |
| draft | `DraftScreen.tsx:87,764` → game-ui `ConnectionBanner`, state from `draft/connection.ts:66` | no | dropped / reconnecting |
| pod | `PodScreen.tsx:397-399` inline dot | no | dropped |
| bomberman | its own pills | no | "Reconnecting…" |

Not observed in telemetry (no field for it); the mechanism is read from code.

## The four questions

### 1. Generic UI living in games/magic/ui

| surface | generic part | Magic part | cut line | target | net |
| --- | --- | --- | --- | --- | --- |
| app frame | already platform: `GameAppShell`, `GameHeader`, `AppChrome`, game-ui `room/RoomShell` (chat) | `apps/ui/src/App.tsx` route→room mapping (105-165) | done | — | 0 |
| room shell, header, modes | join/password/leader/leave/game type (GU-1) | table, decks, streamed, constructed/draft/tournament modes | GU-1 | game-ui `rooms/screen` | ≈ −100 |
| lobby / front page | already platform: `LobbyShell`, `RoomFront` (bomberman uses both) | RoomList, Banner, cards, podium | done | — | 0 |
| tables page, events, tournaments | `UpcomingCard`/`Signups` calendar, `PodStandings`/`PodBracket`/`swiss.ts` import no card code | they read `@hadoku/shared` (Magic layer) event/pod wire and Magic server `pods.ts`; `EventKind` is Magic's | server first: platform-wire already has `eventViewSchema`/`eventListSchema` factories; the pod wire is not split | later; not a client move | 0 now |
| seats / watchers rows | `SeatList`, `SpectatorRow` platform | PlayerRow copy (GU-4), shim (GU-9) | GU-4, GU-9 | game-ui seats | −81 |
| chat | platform (`room/RoomShell` chat chrome) | — | done | — | 0 |
| settings | shell, Display tab, keybinds platform; Sound tab generic but in Magic (GU-7) | Game tab, `BOARD_KEYS`, play prefs | GU-7 | game-ui settings | ≈ −5 |
| presence | remote cursor idea | `play/live/presence.ts` (1650) is card backs, placements, zones | none worth cutting for a canvas game | — | 0 |
| toasts / prompts | `Modal`, `StatusPill`, `ActionButton` platform | `PromptShell` (587) is Forge asks | none | — | 0 |
| replay chrome | `TransportBar.tsx` (94), `ReplayClock` (`player.ts:46-86`) | `player.ts`/`load.ts`/`transport.ts` read forge-wire | move only when a second game records | — | 0 now |
| sound engine | platform (`ui-shell/sound`, game-ui `sound/index.ts` with `SILENT_SOUND` fallback) | builder, sandbox, music review, colour layers; `hoverControl` (GU-10) | GU-10 | magic | 0 |
| motion stage (M3) | platform (`ui-shell/motion/stage.ts`, "a real-time game asks for neither") | board beats | done; M3 in flight elsewhere | — | 0 |
| usage telemetry | platform (`ui-shell/usage`, game-ui `usage.ts`) | `usage.ts` reads cardtable's route (GU-2) | GU-2 | — | in GU-2 |
| hand-off / rejoin | `SessionPrompt`/`useRoomSession` platform (route-bound, GU-2); `rooms/joined.ts` (GU-8); connection phase (GU-5) | — | GU-2, GU-5, GU-8 | game-ui | ≈ −40 |

### 2. Platform or site code that knows Magic

Leaks (platform code a second game would trip on): GU-2 (route singleton in 5 files), GU-3 (`streamed` props,
`data-testid="constructed"`), GU-10 (`hoverControl`), `registered.ts:8` error text (GU-6), `front/icons.tsx` (7 of
10 glyphs Magic-only: DraftIcon, TrophyIcon, SwordsIcon, StaircaseIcon, DieIcon, PodScene, DecksFacingScene, used
only by `RoomList.tsx`/`WildcardCard.tsx`; `RoomFront.tsx:443` skeleton draws `ConstructedIcon`) — same class as
PL-38, closed in wave138 as ~0 net; listed, not re-proposed. Naming only, not worth the churn:
`CARDTABLE_SETTINGS_TABS`/`CardtableSettings` (`Settings.tsx:73,98`), "Card animations" label (`:263`),
`pod-seats` classes/testids (`SeatChip.tsx:98-198`, bomberman 4 hits), `.cardtable-chrome` frame class
(`ui-shell/chrome/AppChrome.tsx:80`, `shell.ts:17`, `OverPage.tsx:22`, chrome.css), `stand-in.ts`'s `card()` /
`--card-w`, `ui-scale.ts:91` plugin name.

Composition roots doing their job (not findings): `apps/ui/src/composition.tsx` (registers settings parts, mark,
embed address, sound, external games), `screens/Screen.tsx` (route switch over Magic screens), `LobbyScreen.tsx`
(Magic RoomList, WotC disclaimer), `App.tsx` (match→room lookup 105-131, route kinds 153-165, 189),
`embed/EmbedApp.tsx:62` (`NOT_A_TABLE`), `chunks.ts` (Magic data tables `pool|related|deck-art-traits`.json),
`apps/ui/src/fit/deck.tsx:18`.

### 3. The UI game contract

What a game registers today (cardtable's `composition.tsx` and bomberman's `main.tsx`):

| part | API | exists | cardtable/Magic implementer | bomberman |
| --- | --- | --- | --- | --- |
| app frame + header | `GameAppShell`, `GameHeader` (game-ui `app/`) | yes | `apps/ui/src/App.tsx` (uses `AppChrome` directly) | uses |
| routes | `createHashRouter<R>` | yes (generic) | `game-ui/screens/route.ts` (should be apps', GU-2) | own |
| home / current screen for platform files | — | **missing** (GU-2) | `navigate({kind:'lobby'})`, `locationRoute` | n/a |
| lobby | `LobbyShell` + `RoomFront` props (client, gameTypes, createFields, rowExtras, defaultName, …) | yes | `front/RoomList.tsx` | `LobbyScreen.tsx` |
| room client | `roomCoreClient({ parse })`, `roomFrontClient` | yes | `rooms/api.ts:349-414` | `lib/rooms-client.ts:213-216` |
| room screen (join, password, leader, ready, start, leave) | — | **missing** (GU-1) | `magic-room-ui.tsx` RoomTableScreen | `RoomScreen.tsx` + `RoomPage.tsx` |
| room parts per game type | `registerGameRoomUi(type, { setup?, game })`, `GameClientsProvider` | yes, one consumer | `magic-room-ui.tsx:3002,3006`; `rooms/external-games.tsx:26` | not used (no platform screen to call it) |
| room shell chrome | `rooms/screen/RoomShell` | yes, Magic-shaped props (GU-3) | `magic-room-ui.tsx:2877` | 11 stub props |
| seats / watchers | `SeatList`, `SpectatorRow`, `seats/platform` | yes | PodSeats, PlayerRow (GU-4) | uses |
| room settings | `RoomSettingsPanel`, `RadioCards`, platform-wire `room-settings` | yes | `MatchRules.tsx` | `ModeCard`, `settings.ts` |
| player mark | `registerPlayerMark` | yes, **no default** (GU-6) | `play/marks.tsx` | registers twice |
| settings tabs | `registerSettings({ Game, Sound, keys, prefs, defaultScale, onScaled })` | yes, Game+Sound **required** (GU-7) | `settings/GameTab`, `SoundSettings` | not used |
| sound | `registerSound({ registry, client })` | yes, silent fallback | `SOUND_REGISTRY` | own `audio.ts` |
| connection phase | `ConnectionBanner` | partial (GU-5) | `draft/connection.ts` | own pills |
| embed | `mountEmbed`, `registerEmbedAddress` | yes | `apps/ui/src/embed/*` | `embed/index.tsx` |
| external bundle in a room | `GameBundleModule.mount(el, ctx)` (`@hadoku/rooms-protocol`, `docs/GAME_AUTHORS.md`) | yes | `BundleSlot` via `external-games-config.ts` | is one |
| server side | `GameTypeSpec`/`registerGameType` (`shared/game-type-spec.ts:100`) | yes | Magic server | own |

Smallest contract for a bomberman-shaped game (canvas, realtime, no cards), once GU-1/2/3/6/7 land:

```ts
// the app's composition root
registerRoutes({ home, screenOf });                       // GU-2 (missing)
registerGameRoomUi('bomberman', { setup: ModeAndSeats, game: Canvas }); // exists
const core = roomCoreClient({ parse });                   // exists
<GameAppShell><LobbyShell><RoomFront client={roomFrontClient(core, toRow)} … /></LobbyShell></GameAppShell>
<PlatformRoomScreen roomId={id} core={core} />            // GU-1 (missing)
// optional: registerSettings({ Game? }), registerSound(...), registerPlayerMark(...)  (defaults after GU-6/7)
```

### 4. Copies between packages/game-ui and games/magic/ui

Read both copies each time:

- **PlayerRow ≈ SeatList member seat** — GU-4.
- **RoomSpectators → SpectatorRow** — a shim, not a copy (GU-9).
- **Magic `setSettings` ≈ core `setSettings`** — GU-11.
- **Connection status** — GU-5 (four renderers, one state function in the wrong package).
- **CROWN** (`magic-room-ui.tsx:3174`) vs `SEAT_CROWN_PATH` — covered by w139 A.
- **CreateRoomDialog vs Modal** — covered by PL-5 (w142 B1). **polls vs events store** — PL-43 (w142 B2).

## Checked and NOT a finding

- `components/SpectatorNotice.tsx`, `ConnectionBanner.tsx`: not dead (`DraftScreen.tsx:87,125,764,765`, double-quoted).
- `pod/PodSpectators.tsx` (48): a one-line names list, a different look from `SpectatorRow`; not a copy.
- `MatchRules.tsx` (212): composes game-ui `RoomSettings`; not a copy.
- `pod/ReadyToggle.tsx` (28): the pod's own-seat toggle; folds into GU-4 only if SeatList's `onReady` takes it.
- Motion stage / stand-in (`ui-shell/motion`): already generic; M3 is in flight elsewhere.
- Presence, prompts, replay player, tournament screens: Magic or Magic-wire-bound; cut not worth it for a canvas game (table above).
- Stats: composed from `@wolffm/game-stats-ui`; Magic's `stats/*` are its Magic parts.
- `RoomFront`/`LobbyShell`: a working contract, used by both games.
- `apps/ui` composition roots (`composition.tsx`, `Screen.tsx`, `LobbyScreen.tsx`, `EmbedApp.tsx`, `chunks.ts`, `App.tsx`): doing their job.
- Layer fence: the ratchet checks imports, not names, so every leak above passes it; that is expected, not a fence bug.
- Covered elsewhere: MU-1 (useLoad, w139 A), MU-14 (deck chooser, w139 A), MU-17 (`useSerialWrites`), MU-5, MU-20, MU-22, PL-5, PL-29, PL-36/PL-47/ST-13 (w139 C), PL-38 (closed wave138), PL-43, PL-49, PL-51.

## Needs an operator decision

1. **GU-1**: is a platform room screen wanted now? It is the change that makes "build a second game on the platform"
   true, but it rewrites the room flow under every room e2e spec and needs a published game-ui + a bomberman bump.
2. **GU-2**: move `route.ts` out of game-ui (33 import edits) for correctness, after wave138 closed it as ~0 net lines.
3. **GU-4**: three testids change (`room-leader`, `room-seat-make-leader`, optionally `room-seat-N`) if PlayerRow
   goes; or keep them through a `testIdPrefix`.

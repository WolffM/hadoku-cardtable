# DC: refactor findings (sweep III, 6e4b63310)

Scope: knip's 177 `exports`, 25 `types`, 3 `duplicates`, 4 dependency rows and PMD's 4 unused-member rows, every one re-checked on 6e4b63310. Then beyond knip:
- a reverse-import map over 1,398 unimported files, 88 of them non-test;
- exports whose only readers are tests;
- the 146-route table against every client;
- socket events and message unions;
- wire fields;
- env vars, prefs and room settings;
- Java bridge members;
- `scripts/`;
- 102 CSS sheets (1,395 classes);
- the `*.generated.ts` tables.

Read-only; nothing was built or run. "net lines" is non-test source unless marked (gen = generated data).

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| DC-1 | dead (format) | `games/magic/packages/carddata/src/formats/{legacy,vintage,modern,standard}-history.generated.ts` (73,535 + 71,254 + 13,106 + 3,367 lines, 2.7 MB); generator `gen-format-history.ts:139` | 161k lines of one-name-per-line arrays that no runtime reads. Only 3 hand-run CLIs and 2 tests import them. | Runtime importers of `@hadoku/carddata/formats`: `build-pool-fixture.ts:56`, `validate-library.ts:63`, `build-tournament-library.ts:70` (all CLIs). Everything else is `import type` (`catalog.ts:45`, `shared/room-modes.ts:22`). Tests: `library.test.ts:32,212`, `standard.test.ts:15`. No UI or server import. Every pool fixture already carries the pinned dates' format block (`decks/pools/*.json` keys `name, effective, source, sets, banned`). | (a) Have the generator write each snapshot's `sets` / `banned` / `restricted` on one line (`gen-format-history.ts:139`) and regenerate at the tables' own Forge commit, as MP-4 did. (b) Or write the tables as JSON that the CLIs read with `readFileSync`, which takes 2.7 MB out of every `tsc` program. | gen ≈ −158,000 (a); 0 non-test | none (no runtime reader) | verified (reach); bytes and typecheck time unmeasured (no tsc on hokon) |
| DC-2 | dead | `packages/shared/src/presence.ts:56-73,96-97,100,118,138-139,160-161,174-178` | Accept-and-drop shims for tabs from before a deploy: a spot's `owner`, `handRows`, `over`, and `arranging`'s whole-board `at` branch. | No writer since 56d8d544d (2026-10-16). Readers: none, because the schema drops them on parse. Replays are safe: presence recording began 2026-10-29 (c4d84e1b4), and the server records the parsed value (`play/socket.ts:1341-1345`). | Delete the shims and the header paragraph. Tests to change: `presence.test.ts:75-79`, `play/socket.test.ts:972,987`. | −32 | low | verified |
| DC-3 | dead (catalog) | `games/magic/packages/deck/src/library/catalog.ts:144-2875` (92 `export const POWER_SUMMER_*` / `TOURNAMENT_*`), `:2908-3000` (`LIBRARY`) | knip's 130 catalog rows: 92 named exports whose only reader is the `LIBRARY` list in the same file. | `git grep` finds each name only at its definition and in `LIBRARY`. | Write the `powerSummer(...)` calls inside `LIBRARY` and drop the 92 names. Order is kept because the list order is the file order. | −92 | low | verified |
| DC-4 | dead (flag) | `games/magic/server/src/play/socket.ts:571-621,636-653` | `CARDTABLE_PLAY_STOP_POLICY`, an env override of the stop policy. | Read once (`:617`). Set only by `socket.test.ts:1495,1662,1711,1728`. Its doc says "unset in production". `scenarios/README.md:164` calls it a manual hatch. | OPERATOR: keep it as a hand-started-server hatch, or delete it (BR-26 splits this same block). | −69 | low | suspect (hadoku_site wrapper not read) |
| DC-5 | dead (flag) | `games/magic/server/src/plugins/rooms.ts:118-131`; `room/challenge.ts:105-126`; `plugins/state.ts:77-78`; `plugins/listen.ts:29` | The standing Challenge room behind `CARDTABLE_CHALLENGE_{COLLECTION,PLAYER,FIELD}`. | Read only at `rooms.ts:124,126,128`. Set by nothing in this repo: no e2e, workflow, script or `docs/requests`. With COLLECTION unset, the seed returns at once. | OPERATOR: does prod's wrapper set it? If not, delete the seeding. The rest of `challenge.ts` stays, because the challenge route uses it. | −39 | low | suspect |
| DC-6 | dead (seam) | `packages/platform-wire/src/room-settings.ts:53-59,66,95-110`; `packages/game-ui/src/components/RoomSettings.tsx:152-170`; `RoomSettings.css:71,76-85` | The `kind:'number'` room setting (`bounded()`, `NumberField`). | No game declares one: `ROOM_SETTINGS` (`room-requests.ts:141-161`) uses toggle, choice and custom. The scanner reports that bomberman imports only `ChoiceField`. | OPERATOR or a second-game call: keep it as published MIT API for future games, or delete it. | −54 | low | likely |
| DC-7 | dead (route) | `games/magic/server/src/http/sounds.ts:18,598-605`; `musicReviewStore.ts:23,62-69`; `shared/src/music-review.ts:126-130`; `shared/src/index.ts:149,161`; `route-table.json:56` | Admin `GET /api/sounds/music-review` (list every review). | The UI client calls only `/mine` and POST (`builderClient.ts:214-224`). There is no e2e or script caller. Only `docs/planning/audio.md:250` mentions it. Tests: `sounds.test.ts:620,679,700`. | OPERATOR: is it a curl tool you use? If not, delete it. | −26 | low | suspect |
| DC-8 | dead (feature gap) | `games/magic/ui/src/deck/builtDecks.ts:60,66,102-105,121-123`; `server/src/http/me.ts:8,203-222`; `route-table.json:6` | A built deck cannot be deleted from the UI, yet the cap is 200 (`users/document.ts:25`; PUT answers 409 at the cap, `me.ts:197`). `DELETE /api/me/built/:id` and `deleteBuiltDeck` have no caller. | `git grep deleteBuiltDeck`: definition only. `git grep "me/built"` in the UI and e2e: PUT only (`e2e/play/vs-bot.ts:25`). | OPERATOR: add a Delete control to the deck screen (product), or delete the route and client. | −32 if deleted | low | verified |
| DC-9 | dead | `games/magic/packages/forge-wire/src/tier-a.ts:64,85-89,357`; `index.ts:94`; `examples.ts:55`; `bridge/SeatGuiOffers.java:78` | The `afterGameEnd` notify frame is sent by the bridge and read by nobody. | No `afterGameEnd` reader in the server or UI. The Java override must stay (it is `IGuiGame`), but its body can stop sending. | Drop the schema, the method-list entry and the example. Make the Java body empty. | −9 TS, ±0 Java | low (touches the bridge digest) | likely |
| DC-10 | dead | `draft/src/actions/kit.ts:254-256` (`isCreature`, and the `meetsNeed` import at :22); `shared/src/ruleset.ts:47` (`DRAFT_STEP_KINDS`); `ui/src/deck/favourites.ts:63-66` (`listFavourites`); `scripts/layers/classify.ts:19` (`LAYER_NAMES`), `:177-179` (`toRepoRelative`); `shared/src/replay.ts:42` (`ReplayPace`, which replays.ts:124 derives locally); `shared/src/draft.ts:529-530` (`MyDeck.concludedAt`, written at `decks.ts:196`, read by tests only); `game-server/src/config.ts:138-139,203` (`GameServerConfig.stateDir`, read by `kernel.test.ts:132,142` only); `platform-wire/src/events.ts:117` (`RallyAvailability.lengthMin`) | Exports and fields with zero non-test readers. | `git grep -w` per name, outside the defining file: 0 hits, or test-only hits as listed. | Delete. | −23 | none | verified |
| DC-11 | truth | `shared/src/draft.ts:378` vs `magic/ui/src/draft/table.ts:89`; `shared/src/draft.ts:527-528` (`inTournament`, always `!concluded`, `decks.ts:195`) | Two spellings of one fact: the UI re-derives `DraftStepView` instead of importing it, and `inTournament` and `concluded` are one bit sent twice. | 4 readers of `inTournament` (`LibraryScreen.tsx:169,355,362`, `deckFilter.ts:102`); 1 of `concluded` (`DeckManage.tsx:95`). | Import shared's type. Readers use `!concluded` and the field goes. | −4 | low | likely |
| DC-12 | truth (bundle) | `deck/src/library/deck-costs.generated.ts` (155,864 B), `deck-styles.generated.ts` (113,480 B) via `@hadoku/deck/library` → `ui/src/screens/{libraryPeek.ts:23, deckChooser.tsx:21, deckArt.ts:28, gauntlet/decks.ts:7, LibraryScreen.tsx:40}` | 270 KB of source tables reach the browser in the room UI's chunk (`magic-room-ui.tsx:234,258`, `rooms/warm.ts:32`), not only the lazy Library screen. The server holds the same costs (`play/deck-colors.ts:12`, `routes.ts:167`). | Import chain read by hand. Chunk sizes unmeasured, because no build is allowed on hokon. | Measure on a claw first. If it is material, send each library deck's colours and style with the library listing and drop both tables from the UI. | ±0 to −30 | medium (deck chooser, gauntlet, art) | likely |
| DC-13 | dead (flag) | `game-server/src/config.ts:200-204`; `magic/server/src/config.ts:70-71,123,137`; `apps/server/src/plugins/{archivebot.ts:16, external-games.ts:114}`; `cli/tournaments.ts:66`; `service-kernel/src/capacity/host-pressure.ts:32`; `PlayBridge.java:185,221` | Overrides that nothing sets: `CARDTABLE_{MONITORING_BASE_URL, WATCHPARTY_BASE_URL, CALLERS_SEEN_FILE, EVENTS_FILE, TOURNAMENTS_FILE, ARCHIVEBOT_URL, EXTERNAL_GAMES_ORIGIN, STATE_ROOT, PLAY_RESTART_GRACE_MS}`, `HADOKU_HOST_PRESSURE_FILE`, `-Dcardtable.{aliveMs,undoBudgetMb}`. | `git grep -w` finds each only at its read. `PLAY_RESTART_GRACE_MS`'s default repeats `coordinator.ts:95`. | Check hadoku_site's PM2 wrapper, then inline what it does not set. | ≈ −5 | low | suspect |
| DC-14 | dead (script) | `scripts/stress/predeadline.py` (25), `soak.sh` (64), `soak-summary.py` (54) | Manual stress helpers reached only by history docs (`docs/spikes/forge-scale.md:194`, `hosting-test-plan.md:108`). | No package.json, workflow, script or AGENTS reference. | OPERATOR: keep them with the ForgeScale toolkit, or delete them. | −143 | none | suspect |
| DC-15 | dead (seam) | `packages/game-ui/src/seats/platform.ts:19-52,60-95` (`platformSeats`, 3 interfaces); `front/polls.ts:49,55` (`setPollsClient`, `subscribePolls`); `rooms/room-core-client.ts:180` (PL-49's half) | Published game-ui exports that only tests use in this repo. a4239391d built `platformSeats` "so a plain-room game (bomberman) imports it". | `git grep -w platformSeats\|PlatformSeat*`: its own file and test only. `membersHere` (`:54`) is live. | Grep bomberman before touching them (the platform.md caveat). Delete only if it does not import them. | up to −75 | medium (external consumer) | suspect |
| DC-16 | dead (param) | `bridge/PromptFacts.java:230` (`mine`), `scripts/stress/src/ForgeScale.java:474` (`s0`); `apps/ui/package.json:37` (`@wolffm/watchparty-ui`) | Unused parameters (PMD's old SeatGui:1866 row moved to `PromptFacts` in the split), and a devDependency only `vi.mock` names (`RoomShell.test.ts:54-56`). | One caller each (`SeatGuiOffers.java:1112`, `ForgeScale.java:260`). | Drop them. | −1 | low | verified (params) / likely (dep) |

## DC-1: the format histories

Earlier sweeps found no reader in any bundle (MP note in `magic-packages-scripts.md:64`), and that is still true. What is new is the size and who reads it:
- 161k of the repo's tracked TS lines are these four tables.
- Their only consumers are 3 CLIs that need the real Scryfall corpus anyway, so they always run where `forge/` is checked out, plus 2 tests.
- The library test (`library.test.ts:205-222`) checks that the history agrees with the pool fixtures. For the pinned dates that is two generated copies of one Forge file.

Option (a) changes only the generator's array layout (`gen-format-history.ts:139`, one name per line), so it carries no data or behaviour risk. Option (b) goes further. The header's premise still holds: CI checks out no submodules (`ci.yml` has no `submodules:`, and `.gitmodules` sets `fetchRecurseSubmodules = false`). So the committed copy stays, but it does not need to be TypeScript. The same one-per-line pattern is in `deck-costs` (4,842), `cube-rankings` (4,013) and `deck-styles` (1,928); cube-rankings is server-only (`draft/src/bot.ts:18`, and the UI value-imports nothing from `@hadoku/draft`).

## DC-12: deck tables in the browser

`libraryPeek.ts` imports `LIBRARY_CARD_COSTS`, and three non-lazy room modules import `libraryPeek` (`magic-room-ui.tsx`, `rooms/warm.ts`, `own-deck.tsx`). So the costs table rides in whatever chunk the room page loads, not only in `LibraryScreen`'s lazy chunk (`apps/ui/src/screens/Screen.tsx:26`). `catalog.ts` (114 KB) may be tree-shaken, since the UI value-imports only the two tables. Measure with a claw build before acting.

## Checked and NOT a finding

- **knip's e2e and scripts export rows (≈70):** every name is used in its own file, so dropping `export` saves 0 lines. `e2e/play/fixture.ts:36` `store` is live through `e2e/play/make-fixture.ts:17`, which knip does not treat as an entry.
- **knip dependencies:**
  - `@resvg/resvg-js` in apps/server is live: it is `--external` in the esbuild bundle (`apps/server/package.json:10`) and imported at `preview.ts:35`.
  - magic-server's `tsx` is live: `play/dev/seat.ts:7` says to run with it.
  - `@hadoku/themes` is listed (`games/magic/ui/package.json:24`).
- **knip `duplicates`:** documented aliases (`SkinPropSchema`, `DEFAULT_GAME_TYPE`, `SESSION_WRITE_HOLD_MS`).
- **knip's shared and forge-wire schemas** (`AnswerAsk`, `UseCard`, `RoomLock`, `DraftBots`, `ManaMarks`, `OrderDestination`, `DraftStepView`) describe live messages: sent at `draft/socket.ts:321,327` and handled at `room/socket.ts:965,968`.
- **PMD:** `askSource()` and `syncMulliganFlagNow()` (now `SeatGuiFrames.java:324,590`) are called through method references at `:297` and `:587`.
- **Java bridge:**
  - every command arm (`PlayBridge.java:1387`) and every SeatGui act has a TS sender;
  - every bridge output line has a TS reader;
  - the only one-hit names are Guava `@Subscribe` handlers and `@Override`s.
- **CSS:** no dead class in 102 sheets (1,395 selectors). 21 classes are built dynamically and each value is in its domain (for example `conn--${phase}` at `ConnectionBanner.tsx:41` and `pack--${mode}` at `PackView.tsx:627`). Every sheet is imported. `settings-popout__tabpanel` is drawn by `@hadoku/task-ui-components`.
- **Routes:** every route except DC-7, DC-8, BR-6 and BR-17 has a UI, e2e, runbook or external caller.
  - Rally: `http/rally.ts:11`.
  - prefs-api erase/merge: `service-kernel/src/erase/erase.ts:19`.
  - `/health/busy`: mgmt-api.
  - `/cover`: the watchparty tile.
  - `draft/timer` and `pick-for`: `TOURNAMENT_RUNBOOK.md:51,200,243`.
- **Socket events:** every `MATCH_EVENTS` key, `draft:c2s`/`s2c` (8 client message types), host-wire's 10 `ToAgent` ops and 6 `FromAgent` types, and `relay:*` each have an emit and a handler.
- **Prefs and settings:** all 13 `PlayPrefsSchema` keys (`play/live/prefs.ts:79-109`) and all 10 `ROOM_SETTINGS` are written and read.
- **Whole files:** none orphaned. Unimported non-test files are entries (vite/html, playwright configs, promo and tour specs, CLIs with `import.meta.main` and a package.json script or a doc'd command), fixtures, or `docs/requests/UI_COMPONENTS_TRIM_KIT` (868 lines, an outbound kit for hadoku-task with no reply yet).
- **Scripts:** none with zero references. Doc-only ones are documented manual tools.
- **`scripts/ci/fixtures/at/**` (71k lines):** the selector's replay snapshots, read by `select-forge-tests.test.ts`. They are deliberate (`snapshot-fixtures.ts:1-15`), and they pollute every `git grep` (exclude them).
- **`games/magic/ui/src/draft/hiddenInfo.ts` (77 lines):** only tests and `e2e/isolation.ts:32` use it. It pins the hidden-information contract, so it stays. Its "dev-mode boot assertion" doc (`:69`, and `shared/src/draft.ts:19`) is false: nothing asserts at runtime.
- **Generated tables:**
  - `set-codes.generated.ts` (789) is read by the server (`art-ids.ts:44`).
  - `casual-formats.generated.ts` (200) is read by the UI (`RulesetFields.tsx:13`).
  - `cube-rankings` is read by the server (draft bots).
  - All are live.

## Covered already

- **BR-1** Tier C spike: landed in w146 D (0d83fa4f5). `scripts/spike/tierc/src` and `run.sh` are gone. `tierc/out/` stays: `tier-c.test.ts` and `fold.test.ts` read 4 files, and `FORGE_ANALYSIS.md:620` keeps the rest as evidence.
- **BR-3** catalog ids: landed in w146 C (de2ce8c97). What it left is DC-3.
- **BR-6** leader add/remove-table routes: still present (`routes.ts:1772,1790`; e2e `w71-boards.spec.ts:135` only). This is the operator's call (board line 293).
- **BR-13:** landed in w146 B.
- **BR-15** `versionBumpOnly`: still present (`select-forge-tests.ts:250-255,1192-1195`). It is not on the board, so it needs a row.
- **BR-17** `/api/play/hosts`: settled, it stays as a diagnostic (w146:73).
- **BR-22** exports: still present, 0 lines to save, and not on the board.
- **BT-4** forgeDescribe: landed in w150 A (70c78b327).
- **BE-1, BE-2, BE-5, BE-8:** landed in w149.
- **BL-14:** `export type { Rect }` is still present at `install.ts:2377` and not on the board.
- **GS-14** `GameAdapter`: still only the toy-game fixture implements it (`game-adapter.ts:17-92`). The board lists GS-6…GS-14 as not placed (w155:470).
- **GU-9:** landed (`RoomSpectators.tsx` is gone).
- **PL-2** room-ask: kept by the operator.
- **PL-49:** half remains (`roomFrontClient`, folded into DC-15).
- **MP-1, MP-4, MP-6, MP-7, MP-14:** landed in w130.
- **PL-50:** fixed.
- **CS-8, CS-9, CS-14:** landed 12-04.
- **BC-1, BC-4, BC-10, BC-13, BC-14, BC-16, BC-17, BC-18, BC-27:** placed in w145–w157 (landed). BC-18 and BC-27's last rows are queued (board line 285).
- **PS-1:** w143.
- **knip leftovers** (w140, "unused exported types (47)"): queued (board line 236). This sweep finds them 0-line except those in DC-10.

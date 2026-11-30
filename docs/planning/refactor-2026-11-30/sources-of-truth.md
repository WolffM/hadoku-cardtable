# sources-of-truth: refactor findings

Scope: kind 4 (divergent sources of truth) across the whole repo, plus kind 3 where two paths each keep
their own copy of a fact. Read in `.claude/worktrees/refactor-scan` at d4a29b555. Forge counts were taken
from the pinned submodule commit `7294a52c` (read from `~/.cache/w129-forge`, the one local clone that has
that commit; the main checkout's `forge/` is at a different HEAD). Line counts are estimates of non-test
source lines; nothing was built or run.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| ST-1 | truth | games/magic/ui/src/screens/tables.ts:49-230,354-384 · games/magic/server/src/http/routes.ts:798-852,622,1341 · games/magic/server/src/http/gate.ts:57-90 | The whole `/api/tables/*` wire contract (format row, deck row, verdict, issue, DeckRef/DeckRules/SeatChoice, the table answer) is typed only by hand in the UI, and the server types it as inline literals or `Record<string, unknown>` | UI casts every answer: `as TableFormat[]`, `as TableDeck[]`, `body as unknown as Verdict`, `body as unknown as RoomTable`. Server `tableView(...)`: `Record<string, unknown>`. `DeckRef`/`DeckRules` are restated verbatim in gate.ts:57-58 and tables.ts:156-157. **Already disagree**: `WireIssue.kind` is a union on the server and `string` in the UI. The UI's own `RoomTable` (tables.ts:217) is a different shape from shared's `RoomTable` (room-tables.ts:25), so magic-room-ui imports one as `SharedRoomTable` | Add `packages/shared/src/table-wire.ts` with zod schemas for these rows. The server types its outputs from them, the UI parses with them, and both sets of hand copies go. Rename the table-call answer so it no longer collides with `RoomTable` | about −40 (≈−120 interfaces and copies, +80 schemas) | med | verified |
| ST-2 | truth | AGENTS.md "Where things are in Forge" · docs/FORGE_ANALYSIS.md:10,16,18,22,37,78,117,134,184-196,264,348 · docs/ARCHITECTURE.md:64,66,187-188,257,259 · docs/WASM_AND_PORTING.md:40-51,135 · games/magic/packages/forge-wire/src/envelope.ts:54-56,103,116 · forge-wire/src/index.ts:4 · forge-wire/package.json description | Forge counts are stated in five places and **already disagree** | Pin 7294a52c, using AGENTS.md's own commands: 38 SERVER / 16 CLIENT / 3 MACRO = 57; TrackableProperty 211; ApiType 204 constants naming 201 classes; 97 cubes, 96 recipes. AGENTS.md matches. FORGE_ANALYSIS says 60 (45/15), 214, 95/94. ARCHITECTURE says 214, 95/94. WASM says 202/199 and "60-method", although AGENTS.md says WASM §0 "has the full derivation". forge-wire's comments say "the 41 ProtocolMethods" and "41+17+2=60", but `REQUIRED_METHODS` is 16+19+3 = **38** (envelope.test.ts:50) and package.json says 38 | Keep the numbers only in AGENTS.md's command table. The other docs say "see AGENTS.md" or mark theirs as dated to the Forge they were counted on. forge-wire comments name `REQUIRED_METHODS.length`, not a number | ≈0 (doc and comment edits) | low | verified |
| ST-3 | truth | packages/shared/src/room-modes.ts:154-161 · games/magic/server/src/http/preview.ts:123-143,152-199 · games/magic/ui/src/front/formatLabel.ts:17-35 · games/magic/ui/src/front/roomCard.ts:94-150 · e2e/play/pool.ts:9-15 · games/magic/ui/src/screens/constructed-mode/ModeRow.tsx:24-28 | The era-id grammar `(modern\|legacy-)?YYYY-MM-DD` (minted once by `deck/library/catalog.ts:88 formatIdOf`) is parsed in 5 places. Family and mode display names are restated in two room describers, the server link preview and the UI room card | Four regexes plus roomCard's `startsWith('modern')`, which is looser. FAMILY_NAMES/MODE_NAMES (preview.ts:123-132) duplicate FORMAT_TABS (tables.ts:56) and MODE_CARDS (ModeRow.tsx:24). `capitalize` is copied (formatLabel.ts:20, roomCard.ts:119). **Wording already differs**: an unplanned draft reads "Cube Draft" in the preview but "Draft" on the card; a Gauntlet with no family is omitted vs "Any era"; random/full is omitted vs "Full" | Export `eraParts(id)` and `FAMILY_LABELS`/`MODE_LABELS` from shared room-modes.ts (beside the private `ERA_ID`). preview.ts, formatLabel.ts, roomCard.ts and e2e/pool.ts use them | about −25 | low | verified |
| ST-4 | truth | games/magic/packages/carddata/src/formats/format-family.ts:27 · packages/shared/src/room-modes.ts:95-103 · games/magic/ui/src/screens/tables.ts:50 · games/magic/ui/src/front/roomCard.ts:68 · e2e/play/pool.ts:9 | `FormatFamily` is restated. shared's copy is compile-checked against carddata; the UI's is not ("Mirrors the server's own … over the wire") | Same three literals in each copy; agree today | The UI imports the type from `@hadoku/shared` (re-export it next to `FormatFamilySchema`); roomCard's type becomes `FormatFamily \| 'draft' \| 'other'` | −2 | low | verified |
| ST-5 | truth | games/magic/ui/src/rooms/RoomFields.tsx:150-166,220,239-246 · games/magic/ui/src/rooms/MatchRules.tsx:39-45 · packages/shared/src/room-requests.ts:114-147 · games/magic/ui/src/screens/magic-room-ui.tsx:1264,1281 · games/magic/server/src/http/routes.ts:1197 | Room settings: the room popover reads `ROOM_SETTINGS`, but the Create-event form restates labels, choices and defaults. The pick timer's speeds exist in three vocabularies | `DECKS_CARDS` copies `tournamentDecks.labels` verbatim. `CLOCK_CARDS` restates `CLOCK_SETTINGS`. Captions "Chess clock", "Hand smoothing" and "Pick timer" are hardcoded. **Already disagree**: the caption "Decks" vs the declared label "Tournament decks"; the create form's pace Off/Normal/Fast (speed 1, 2) vs the popover's ½×/1×/2×/4× vs the schema's 0.25-4 (a stored 0.25 has no chip: `speed` = null). Default literals `?? true`, `?? 'locked'` and `?? 'auto'` sit beside `?? DEFAULT_ROOM_SETTINGS.x` in the same files | Declare speeds on the `pickTimer` field. RoomFields draws its rows through `SettingControl`/`fields.*.label` as MatchRules does. Replace the 3 literal defaults with `DEFAULT_ROOM_SETTINGS` | about −10 | low | verified |
| ST-6 | truth | games/magic/server/src/http/routes.ts:2428,2507,2510 · games/magic/server/src/http/decks.ts:72 · games/magic/ui/src/screens/LibraryScreen.tsx:93 · games/magic/ui/src/stats/StatsDecks.tsx:116 · games/magic/server/src/users/document.ts:23-35 · games/magic/ui/src/deck/builtDecks.ts:27-47 · games/magic/ui/src/screens/DeckScreen.tsx:488 | Deck ids: the drafted-deck id `draft:<podId>` is built or parsed in 6 places. It is the same string as `DRAFT_POOL_PREFIX` (room-requests.ts:169) but means something else and is never routed through it. The built-deck prefix and schema are copied server↔UI | routes.ts:2428 does `drafted.slice('draft:'.length)` with no `ROOM_ID_RE` check, unlike `draftIdOfPool` (lobby.ts:191). `BUILT_ID_PREFIX` (server) vs `BUILT_PREFIX` (UI). `BuiltDeckDocSchema` vs the UI's `BuiltDeckSchema` plus an interface `BuiltDeck` identical to its inferred type. Name max 60 appears as `BUILT_NAME_MAX` and as `maxLength={60}`. Agree today | Add shared `deck-ids.ts`: `draftedDeckId(podId)`, `podOfDeckId(id)` (validating), `BUILT_DECK_PREFIX`, `BUILT_NAME_MAX`, and the built-deck row schema | about −12 | low | verified |
| ST-7 | truth | packages/shared/src/draft.ts:70 · games/magic/ui/src/components/ColorSymbol.tsx:23 · games/magic/ui/src/play/Board.tsx:3867-3874 · games/magic/ui/src/screens/DeckFilterBar.tsx:21-27 · games/magic/packages/deck/src/colors.ts:10 · games/magic/ui/src/stats/Colours.tsx:14 · games/magic/packages/carddata/src/draft-card.ts:17 | Colour names and the WUBRG order restated | `HUE` in ColorSymbol is byte-identical to `COLOR_NAMES`. `MANA_WORD` is the same plus C. DeckFilterBar has the same words capitalised. `PIE` copies `DECK_COLORS` ("the one list of them every package reads"). Agree today | ColorSymbol/Board/DeckFilterBar derive from `COLOR_NAMES`; Colours.tsx uses `DECK_COLORS` | about −8 | low | verified |
| ST-8 | truth | games/magic/ui/src/front/events.ts:14-18 · games/magic/ui/src/stats/Leaderboard.tsx:17-21 · games/magic/ui/src/stats/StatsDecks.tsx:53-70 · games/magic/ui/src/stats/magic.tsx:49-57 · games/magic/ui/src/front/roomCard.ts:138 · games/magic/server/src/http/routes.ts:806,1308-1313,2581 · games/magic/server/src/plugins/recordings.ts:91 · games/magic/server/src/http/gate.ts:371 | Room-kind and pool labels. "Draft pod" appears ×4 and "Free pick" ×8. The stats `format` attr vocabulary (`'draft'`, `'free'`, family, `'unknown'`) is bare literals on both ends | Leaderboard's `SHOW` is StatsDecks' `ROOMS` plus "All". The server already sends "Free pick" as the `/formats` row's `name` (routes.ts:806), yet the UI restates it. **Server pool namers disagree**: `poolName` gives "their own pool from <id>" while recordings' `formatName` gives "Draft" for the same pool | Shared exports `MATCH_FORMAT = { draft, free, unknown }`. The UI keeps one `ROOM_KIND_LABELS` in stats/magic.tsx and Leaderboard reuses `ROOMS`. The server has one `poolName(pool, style)` | about −10 | low | verified |
| ST-9 | truth | games/magic/server/src/config.ts:162-173 · packages/game-server/src/play/local-jvm.ts:63,264 · games/magic/server/src/plugins/library.ts:25 · games/magic/server/src/play/scenario.ts:32,156 · games/magic/server/src/play/recording/rebuild.ts:129 | The JVM work dir default is defined twice with the identical expression `resolve(env.CARDTABLE_PLAY_WORK_DIR ?? join(tmpdir(), 'cardtable-play'))` | config.ts's comment says the platform file "knows no game's own env var names". In fact local-jvm.ts reads `CARDTABLE_PLAY_WORK_DIR`, `CARDTABLE_FORGE_JAR`/`RES` and others (local-jvm.ts:250-270). 19 jvm tests call `jvmHostConfig(BRIDGE_SOURCE)` with no workDir and get the platform copy. Agree today | Delete `playWorkDir` and pass nothing (one copy), or make `workDir` required and delete the platform fallback. Either way one definition | −12 (first option) | low | verified |
| ST-10 | truth | games/magic/ui/src/play/live/MistakeBubble.tsx:24-26 · games/magic/ui/src/play/live/match.ts:4363-4365,4381 · games/magic/ui/src/play/live/mistake.css:58 | The mistake-bubble timing is two exported constant pairs (3200/260), with 260 repeated in CSS | MistakeBubble's own comment says it is "mirrored by match.ts". The bubble's fade and the clear that ends it run on separate clocks that only agree by copy | Keep one pair in `mistakes.ts`; both import it | −3 | low | verified |
| ST-11 | truth | scripts/art/build-deck-art-traits.ts:43-53 · games/magic/ui/src/screens/deckArt.ts:95-103 | The art trait code `<rarity>[L][C][P]` is encoded twice: the script generates `LIBRARY_ART_TRAITS`, and the UI computes the same code live for draft cards | **Already differ at the edges**: the script reads `card_faces[0].type_line` and defaults rarity to `common`; the UI splits on `' // '` and has no rarity default | One exported `artTraits(rarity, frontTypeLine)` in deckArt.ts (or carddata) that the script imports | −8 | low | verified |
| ST-12 | truth | packages/shared/src/semantics.ts:24-36 · packages/shared/src/match-wire.ts:629-641 · games/magic/packages/forge-wire/src/envelope.ts:219-262 · packages/shared/src/wire.ts:554-614 | The `{path, message}` issue type is defined 3 times (`ValidationFailure`, shared `WireIssue`, forge-wire `WireIssue`), with 2 `formatPath` copies and 3 identical "parse or throw with detail" wrappers | shared already depends on forge-wire (shared/package.json), so the lower copy can own it. Agree today | forge-wire exports `WireIssue`, `formatPath` and `orThrow(result, label, type)`; shared re-exports them | about −20 | low | verified |
| ST-13 | truth | packages/service-kernel/src/auth/index.ts:162-176 · packages/game-ui/src/room/whoami.ts:41-55 | The member→friend promotion is written twice. The server's (platform kernel) is unconditional; the page's is opt-in, registered by cardtable | Both say `member ? 'friend'`. A second game on the platform would get a server gate that promotes and a page that does not | `effectiveTier()` in platform-wire/tiers.ts, one policy, read by both | −2 | low | verified |
| ST-14 | truth | packages/shared/src/room-requests.ts:236 · packages/shared/src/game-type-spec.ts:84 · packages/shared/src/external-game-spec.ts:18 · apps/server/src/plugins/external-games.ts:64 · games/magic/ui/src/rooms/api.ts:194 · packages/game-ui/src/rooms/external-games-config.ts:32 | A room's own tier floor is written as the literal type `'friend'` 6 times | Agree today | `ROOM_FLOOR_TIERS = ['friend'] as const` plus its type in platform-wire/tiers.ts | 0 | low | verified |
| ST-15 | truth | .nvmrc · package.json:9 · .github/workflows/{ci.yml:112,212, forge.yml:168,380,700,809, forge-monkey.yml:102,193,254, publish-kernel.yml:77,268, update-wolffm.yml:57} · devkit.config.json:9 · docs/WAVE_WORKTREE.md:15,76 · e2e/promo/shoot.sh:9 · packages/devkit/src/lib.sh:16 | Node 24 is pinned 12 times as `node-version: '24'`, and the exact `v24.18.0` path 4 times | devkit's lib.sh already discovers the newest fnm Node dynamically. A host Node upgrade breaks the hardcoded paths, not lib.sh | Workflows use `node-version-file: .nvmrc`; shoot.sh sources lib.sh; devkit.config's `nodeBin` becomes discovered | 0 | low | verified |
| ST-16 | truth | docs/guide/features.md:13 · docs/guide/wiki.yml:9,11 · packages/shared/src/pod.ts:40-50 | The guide says "Up to eight seats". A room grows to `POD_MAX_SEATS = 64` and splits into pods of at most 8 | magic-room-ui.tsx:1566 confirms "a room past one pod's seats drafts as several". The wiki page is generated from this guide | Say "eight a pod; a bigger room drafts as several pods" | 0 | low | likely |
| ST-17 | truth | games/magic/server/src/play/monkey/wire-transport.ts:34 · games/magic/ui/src/play/live/match.ts:342 | `DEFAULT_ACK_TIMEOUT_MS = 10_000` exists twice; the monkey transport imitates the browser's | wire-transport.ts already imports `MatchTransport` from match.ts | Export it from match.ts and import it | −1 | low | verified |
| ST-18 | truth | scripts/ci/pick-e2e-ports.mjs:22 · e2e/ports.ts:17 | The four e2e port env names are listed twice | Same set, different order; agree | ports.ts calls the picker with no names and parses whatever it prints for the unset ones (or the picker exports its list) | −1 | low | verified |

## ST-1: the table API is typed nowhere shared

`games/magic/ui/src/screens/tables.ts` opens by saying "the server is the authority". It then declares
every response shape itself and casts into it:

```ts
formats: async () => ((await catalogue('tables/formats')).formats ?? []) as TableFormat[],
decks:   async () => ((await catalogue('tables/decks')).decks ?? []) as TableDeck[],
check:   ...  return body as unknown as Verdict;
table:   ...  { ok: true, table: body as unknown as RoomTable }
```

The server side has no type for these answers either. `/formats` (routes.ts:798-826) and `/decks`
(routes.ts:834-852) are object literals, the seat row is `ownDeckView` (routes.ts:622), and
`tableView` (routes.ts:1341) returns `Record<string, unknown>`. The deck-choice types are copied
verbatim (`DeckRef`/`DeckRules`, gate.ts:57-58 = tables.ts:156-157), and `SeatVerdict`/`WireIssue`
(gate.ts:77-90) = `Verdict`/`WireIssue` (tables.ts:140-154). Only the UI's `kind: string` is looser.
Meanwhile the Gauntlet view in the same file is parsed with `GauntletViewSchema`, so the pattern to
follow already exists. A field renamed on the server today compiles on both sides and fails only at
runtime. The server's internal `TableFormat`/`TableDeck` (http/library.ts:82-98) share names with
the UI's wire types but are different shapes. Name the wire rows `TableFormatRow`/`TableDeckRow`.

## ST-2: the Forge numbers

AGENTS.md insists on "count enum constants, not matching lines" and gives the commands. Run against
the pinned Forge they reproduce its own table exactly. Every other copy is a count from an older Forge
or an older method census:

| fact | pin 7294a52c | AGENTS.md | FORGE_ANALYSIS | ARCHITECTURE | WASM_AND_PORTING | forge-wire src |
|---|---|---|---|---|---|---|
| protocol methods | 38+16+3 = 57 | 57 (38/16/3) | 60 (45/15) | — | 60 | "41 … +17+2 = 60" |
| TrackableProperty | 211 | 211 | 214 | 214 | — | — |
| ApiType constants / classes | 204 / 201 | 204 / 201 | — | — | 202 / 199 | — |
| cubes / recipes | 97 / 96 | 97 / 96 | 95 / 94 | 95 / 94 | — | — |
| required browser methods | `REQUIRED_METHODS` = 38 | — | — | — | — | comments 41, test 38, package.json 38 |

## ST-3: two room describers

`preview.ts` (the Discord card) and `roomCard.ts`/`formatLabel.ts` (the front page) each turn a room's
mode, options and format into words. Each has its own era-id parse, its own family and mode names, and its own
`capitalize`. The era id is minted in one place (`formatIdOf`) and shared already holds the
inverse regex privately (`ERA_ID`, used to read legacy `{era}` Gauntlet options). Exporting
`eraParts` from there, plus a label table each for families and modes, lets both describers keep
their deliberately different sentences and lose the parsing. The wording differences listed in the
table may be intentional per surface. The parsing differences are not: roomCard's
`startsWith('modern')` accepts ids the other four refuse.

## ST-5: room settings outside the declaration

`ROOM_SETTINGS` (room-requests.ts:133-149) was built so "the panel draws its plain rows from it", and
`MatchRules.tsx` does. The Create-event form (`TournamentFields` in RoomFields.tsx) predates it or
bypassed it. It restates the tournament-decks labels, the clock choices and the row captions, and it
adds a third pick-timer vocabulary. A label change in the declaration moves the room popover and leaves the
event form on the old one. "Decks" vs "Tournament decks" is that drift, and it has already happened.

## Checked and NOT a finding

- **`TIER_RANK`** does not exist. The ladder is one list, `TIER_ORDER` in platform-wire/tiers.ts:12,
  re-exported by the kernel and game-server. Every gate in src goes through `rankOf` (sounds.ts:549,
  trim.ts:71-75, whoami.ts:59-67, auth/index.ts:255-260). No hand-kept tier list was found outside it.
- **`FORMAT_FAMILIES`** in shared (room-modes.ts:95) is a second copy of carddata's `FormatFamily`, but
  the `SameFamilies` check refuses to compile if they differ. That is intended (zod needs values).
- **Newest-era default**: server `lobby.ts:209` and UI `tables.ts:438` both call shared's
  `newestStandardEra`. They are already unified and differ only in their fallback value.
- **Room-settings popover** (`MatchRules.tsx`) reads labels from `ROOM_SETTINGS.fields`; only the
  create form restates them (ST-5).
- **forge-wire ↔ PlayBridge.java**: every frame is parsed at runtime with `safeParseServerFrame`
  (forge-session.ts, unparsed.ts, match.ts, replay transport). All 13 `BLOCKING_METHODS` names appear
  as string literals in PlayBridge.java, and the frame kinds (`notify`/`ask`/`act`) match. The mirror is
  enforced; only the counts in comments drift (ST-2).
- **`@wolffm/*` pins**: the same version is in 10 package.json files, kept in step by
  `update-wolffm.yml`. The `>=0.45.0` in service-kernel is a peer range on purpose.
- **Ports 9008/9011/9300**: one default each (game-server config.ts:194, devkit.config.json `health`,
  scripts/dev.ts:43). The other hits are comments and a dev CLI's default.
- **MTR Appendix B table** is restated in `e2e/w83b-draft-rope.spec.ts:34` "not imported, so the spec
  pins the table too". That is deliberate.
- **`SEATS_OPEN_BEFORE_MS`** is defined once (platform-wire events.ts:31). The guide's "30 minutes"
  matches, and `SEATS_SHUT` derives its text from it.
- **Guide pick-timer speeds** "½×, 1×, 2× or 4×" match MatchRules' `SPEEDS`.
- **Paths in AGENTS.md and docs/guide**: every backticked repo path exists. The misses are Forge
  submodule paths, bare file names and sibling-repo paths.
- **Same name, different fact**: `ART_WAIT_MS` (5000/1500/4000), `HOLD_MS`, `HEARTBEAT_MS`, `IDLE_MS`,
  and `DISCONNECT_GRACE_MS` (server 5 s room grace vs client 100 ms hang-up flush) each time different
  things. They are not copies.
- **`GAME_TYPES` in ui rooms/api.ts:73** carries labels for shared's `GAME_TYPES` values. It is typed
  by `GameType`, holds only the labels and has no other copy.
- **`PoolColorSchema` → `ManaColorSchema` → `DECK_COLORS`/`POOL_COLORS`** are derived from each other,
  not copied.
- **jscpd cross-package clones** (13): none is a constant, label or schema table. They are codemods,
  Java spikes and agent scripts, which are other areas' business.

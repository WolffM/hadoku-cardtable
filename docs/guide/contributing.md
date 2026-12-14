# Card Table: contributing

How to run, change and ship Card Table. What it does for a player is in
[features.md](features.md). The rules every change must keep are in the
repo's own [`AGENTS.md`](../../AGENTS.md) and
[`docs/ARCHITECTURE.md`](../ARCHITECTURE.md) — read those first; they are
short, and written from the actual Forge source rather than its reputation
([`docs/FORGE_ANALYSIS.md`](../FORGE_ANALYSIS.md)).

## Run it locally

```sh
git clone --recurse-submodules https://github.com/WolffM/hadoku-cardtable.git
cd hadoku-cardtable
pnpm install --frozen-lockfile
pnpm dev
```

Then open <http://127.0.0.1:9300/cardtable/>, signed in as a stand-in admin
with no account, service key or vault needed. Drafts and matches need a
Forge build: with a JDK 21, Maven and git on `PATH`, `pnpm dev` builds and
caches the submodule's jar the first time (a few minutes); with no JDK the
app still starts, just without drafts or matches. `README.md` has the full
table of dev env vars, and `docs/FORGE_JAR.md` covers the Forge build in
depth.

The first start also downloads Scryfall's card data, about 200 MB; card
art itself is never bundled, only looked up live from Scryfall's image
CDN. Everything the dev server writes goes under `.dev/` (logs in
`.dev/logs/server.log`). Room chat, sign-in and match stats are other
hadoku.me services and stay empty locally. Every browser window signs in
as the same local admin, so a two-person draft needs the e2e suite
(`pnpm e2e`), which signs each window in separately.

## Building

```sh
pnpm install --frozen-lockfile
pnpm run build
```

Builds from a fresh clone with no credentials — Node 24 and pnpm (pinned
by the `packageManager` field). The shared fleet packages it imports as
`@wolffm/*` (themes, prefs, the room layer and others) install from the
public npm registry as version-pinned `@hadoku/*` aliases in
`package.json`'s `dependencies`; the source of those packages lives in
other repos, some private, but nothing here needs it.

## How it fits together

```mermaid
flowchart LR
    Browser["Browser (member tier)"] --> Edge["hadoku.me/cardtable/"]
    Edge --> Server["apps/server (Node, room layer)"]
    Server --> Forge["forge/ (headless JVM, the rules)"]
```

- **Two processes on purpose.** The Node side never has to understand
  Magic; the JVM never has to understand rooms, chat or auth.
  [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md) has the seam it is built on:
  Forge already factors "a player whose GUI lives elsewhere" into one class
  (`RemoteClientGuiGame`), so a browser client is that, wired through JSON
  instead of Java serialization.
- **Magic's own code lives under `games/magic/`**: packages for card data,
  decks and drafts, `server/` for the bridge and rooms, `ui/` for the board,
  draft and deck screens. It moved there from `apps/server` and `apps/ui` to
  leave room for more than one small game on the same room layer
  (`6f0c583`, `1c1ee38a4`, `8793ca5`; see
  [history.md#magic-moves-home](history.md#magic-moves-home)).
- **The room, chat and presence layer underneath `apps/server`** comes from
  a private companion repo's own code, not reimplemented here.
- **The draft bot** (`games/magic/server/src/room/draftbot.ts`) asks a
  private companion repo's hosted service for picks, with a local heuristic
  as its fallback — see
  [features.md#cube-drafting](features.md#cube-drafting).
- **`packages/`** is the generic, game-agnostic half of the hosting
  platform — `game-server`/`game-ui` (the room, match-hosting and UI shell
  any hosted game shares), `service-kernel` (edge auth, health, lifecycle),
  `host-wire`/`platform-wire`/`room-ask` (the wire formats), `shared`
  (the draft envelope's own schema) and `devkit` (release tooling and the waves board's CLI). None
  of it knows Magic exists; `games/magic/` is what plugs into it.
- **A room's settings are a game's declaration, not code.** A game lists
  its fields once with `defineRoomSettings` (`platform-wire/room-settings`:
  a toggle, a choice, a bounded number, each with a default, a label and
  maybe a lock such as `LIVE`, "lobby only"). The server stores them with
  the room, sends them in every room body and lets the leader change them
  with `PATCH /api/rooms/:id { settings }`; a relay game gets all of it by
  passing the declaration to `startRelayGame({ settings })`. The page draws
  them with `game-ui`'s `RoomSettingsPanel`. Magic's own six settings are
  declared the same way (`shared`'s `ROOM_SETTINGS`). A relay game also gets
  a per-account document by declaring its shape (`users`, read and written
  as `ctx.state.users`, erased and merged with the account), the usage trail
  and client events (`/api/usage`, `/api/client-events`; a page event is
  taken only for a page `PageEventSchema` names), and round results that see
  the room's game type and settings (`RoundContext.room`).
- **`cubes/`, `decks/` and `drafts/`** are the data the deck library and
  cube drafting draw on: `.dck` cube and preconstructed-deck lists (one
  era per `decks/` subdirectory, back to 1995) and their matching
  `.draft` records — see
  [features.md#the-deck-library](features.md#the-deck-library).
- **Licensing is split, not one blanket GPL.** `forge/` and anything that
  touches Magic stays GPL-3.0-or-later; new platform code is MIT by
  default. [`docs/LICENSING.md`](../LICENSING.md) has the reasoning, and
  `scripts/layers/layers.json` (checked by a ratchet test in `pnpm run
  check`) is the actual record of which file is which — don't relicense a
  package by editing its `package.json` alone.
- **No card art ever enters the repo.** `.gitignore` refuses image files
  outright; a card's art is a lookup to a CDN mirror or Scryfall at request
  time, never a file here (`docs/LICENSING.md` §3.1).
- **The page carries no react or shared `@wolffm` packages of its own.** It
  loads the one copy every hadoku page runs, through the import map the
  edge puts in it (`@wolffm/shared-vendor`), so the header, settings and
  themes are the platform's, not this build's. A built page therefore runs
  only behind the edge, or the e2e stand-in edge (`e2e/edge.ts`), which
  serves the same files and map. The embed bundle keeps its own.

## Gates

`pnpm run check` is what CI runs: lint, typecheck, unit tests, and
`scripts/layers/ratchet.test.ts`, which fails the build the moment an
import crosses a forbidden licence boundary, or a package's declared
licence stops matching what its files actually are.

`pnpm e2e` runs the specs under `e2e/`, driving a real multi-player draft
and match against a real Forge build through Playwright. It needs the
Forge jar and a JDK 21, which a plain clone does not have until `pnpm
dev` has built one.

CI runs the e2e suite nightly and on demand (a `forge.yml` dispatch), not
on every push: a push gets lint, typecheck, unit tests and the image
boundary, and a red nightly is fixed by whoever landed the change.

Every CI job that runs tests posts every test, red runs included, to the
fleet's test store through `WolffM/hadoku-actions/report-tests`: each unit
shard (vitest writes `reports/vitest.json`, set in `vitest.config.ts`), each
`forge-jvm` shard, each `forge-e2e` shard and `e2e-nightly` (Playwright JSON
plus the e2e checker's node:test JUnit, `e2e/reports/node-test.xml`). A
refused post is a warning, never a red job.

The unit shards and `e2e-nightly` are gated by the store's burn-in: a
red run on `main` whose every failure is a test still new, or flaky on
`main`, is cleared by the store and the job passes. The job summary names
each such test for whoever wrote it. Anything else red stays red, and so does
a run where the store gives no answer. A unit file stays on its shard from run
to run (`scripts/ci/unit-shards.ts`), because the store reads a test missing
from its shard as a reason not to clear. `forge-e2e` and `forge-jvm` run a
selection of specs that follows the changed paths, so they are not gated yet
(the store cannot yet tell a test that went missing from one that was not
selected).

## Deploy

Every green `check` on `main` redeploys PPE automatically — a
continuously-updated preview instance at `hadoku.me/cardtable-ppe/`, friend
tier. Production moves only on a manual, versioned release (`release.yml`),
which refuses to run unless that sha's `check` is green and a matching
`docs/releases/vX.Y.Z.md` exists. [`docs/RELEASE.md`](../RELEASE.md) and
[`docs/planning/release-process.md`](../planning/release-process.md) have
the exact steps. The one exception is the shared layer above: a change
to the header, settings or themes reaches production with hadoku.me's own
deploy, with no release here.

The MIT platform packages (`packages/platform-wire`, `service-kernel`,
`game-server`, `game-ui` and the rest that other hadoku games build on) are
published to npmjs the same way: after a green CI on `main`, and only when
something a package ships changed since its last version. A dependency bump
alone publishes nothing. Each names its `@wolffm/*` dependencies as caret
ranges, and a range's floor moves only when the package's own code changes.

## Bring your own game

A room can run a game that isn't cardtable's: one ES module, built and
released from its author's own repo, served from `hadoku.me/games/<id>/`.
cardtable seats the players and relays their messages; the game does the
rest. The room also tells the game the player's motion and sound
switches, and every change to them.
[`docs/GAME_AUTHORS.md`](../GAME_AUTHORS.md) is the whole contract for an
author, with a two-seat local harness and the release workflow. A game
whose rules run on the server instead gets its match socket and registry
from game-server, as Magic's do. A game's client also gets flights, impacts,
the crash and the shake from ui-shell's effects, and click, drag and touch
handling, the tile layout, shared hands, pointer presence and the
frame-rate watch from game-ui.

## Trivia

A Forge source file's method-counting `grep` once miscounted the net
protocol's enum as 59 methods instead of 57: a `Mode.SERVER` and a
`Mode.MACRO` sit inside method bodies, not the enum itself, and an
unanchored `grep -c 'Mode\.'` counts them anyway. Re-deriving the table's
counts for the 2026-11-08 Forge pin caught it (`0e638b5a4`).

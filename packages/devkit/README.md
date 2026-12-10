# @hadoku/devkit

A game repo's landing and release discipline, parameterised by app id: claims, land,
prove-and-land, run watching, release notes, the build version and the weekly telemetry watch.
Every app-specific value comes from the repo's `devkit.config.json`; the app's own steps plug in
as hooks the config names. MIT. Private until it joins the publish list.

## What a repo provides

1. **`devkit.config.json`** at its root (schema: `src/config.ts`; check one with
   `node packages/devkit/src/config.ts check`). A bad field stops every tool with the field and
   what is wrong.
2. **Entry points** at fixed paths, each a one-line exec of the package's file with
   `DEVKIT_ROOT` set to the repo. `land-worktree.sh` runs the lane's own `scripts/land.sh`, so
   that one path is required; the rest are convention:

   | entry point | runs |
   | --- | --- |
   | `scripts/lanes/claim.sh` | `src/lanes/claim.sh` |
   | `scripts/lanes/watch-run.sh` | `src/lanes/watch-run.sh` |
   | `scripts/lanes/land-worktree.sh` | `src/lanes/land-worktree.sh` |
   | `scripts/lanes/prove-and-land.sh` | `src/lanes/prove-and-land.sh` |
   | `scripts/land.sh` | `src/lanes/land.sh` |
   | `scripts/telemetry/weekly.sh` | `src/telemetry/weekly.sh` |
   | `scripts/telemetry/watch.ts` | `main` of `src/telemetry/watch.ts` |
   | `scripts/telemetry/player.ts` | `main` of `src/telemetry/player.ts` |
   | `scripts/release/collect.ts`, `credits.ts` | `main` of `src/release/*.ts` |
   | `scripts/board/board.ts` | `main` of `src/board/board.ts` |
   | `scripts/board/sync.sh` | `src/board/sync.sh` |

   ```sh
   #!/bin/bash
   exec env DEVKIT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)" bash "$(dirname "$0")/../../packages/devkit/src/lanes/claim.sh" "$@"
   ```
3. **Node 24** somewhere `src/lib.sh` finds it (`$DEVKIT_NODE`, `PATH`, or fnm), and `zod`.

## The config, and what each field replaced

Step 1 of wave 118d tabled every app-specific value the scripts hardcoded (lines as of
93413b1bc); each became a field. `scripts/devkit-config.test.ts` pins cardtable's config to them.

| field | cardtable's value | replaced |
| --- | --- | --- |
| `appId` | `cardtable` | `cardtable` in watch.ts's report title (:543), digest (:636), attachment name (:730) |
| `repo` | `WolffM/hadoku-cardtable` | watch-run.sh:20, prove-and-land.sh:20, land.sh:209; runner-name trim watch-run.sh:100 |
| `envPrefix` | `CARDTABLE` | `CARDTABLE_CLAIMS` claim.sh:21, `CARDTABLE_REPO` watch-run.sh:20 / prove-and-land.sh:20, `CARDTABLE_VERSION` build-version.ts:40, `CARDTABLE_TELEMETRY_KEY(_FILE)` watch.ts:694-708 / weekly.sh:32-48 |
| `stateDir` | `~/.local/state/cardtable` | the root of claim.sh:21 and weekly.sh:33 |
| `claimsFile` | `~/.local/state/cardtable/claims.tsv` | claim.sh:21 |
| `scratchDir` | `/tmp/claude-1000` | watch-run.sh:25, prove-and-land.sh:31, land.sh:48 |
| `nodeBin` | `~/.local/share/fnm/node-versions/v24.18.0/installation/bin` | land.sh:24, land-worktree.sh:25, weekly.sh:34 |
| `trees.deploy`, `trees.ppe` | `~/srv/hadoku-cardtable`, `~/srv/hadoku-cardtable-ppe` | named for tools and docs; cardtable's link script still reads its own copy (`land.linkDeps`) |
| `ci.workflow`, `ci.name`, `ci.checkJob` | `ci.yml`, `CI`, `check` | land.sh's check on the claws (dispatched on `verify/land-<branch>`, gated on `checkJob`; `--local-check` checks on this host instead) and its run-list hint |
| `proof.workflow` | `forge.yml` | prove-and-land.sh:49, :54, :58 |
| `proof.maxInFlight` | `3` | prove-and-land.sh:51 (three jdk21 claws) |
| `proof.select` | `scripts/ci/select-forge-tests.ts` | new: the hook `--plan` runs to show what the proof would pick |
| `releases.dir` | `docs/releases` | build-version.ts:42, credits.ts:16 |
| `ledger` | `docs/planning/playtest-ledger.md` | land.sh:64, collect.ts:20 |
| `board` | `docs/planning/workstreams.md` | new: the waves board `src/board/` reads (below) |
| `land.lock` | `/tmp/claude-1000/land.lock` | land.sh:23 |
| `land.devVault` | `~/repos/hadoku_site/scripts/secrets/dev-vault.mjs` | land-worktree.sh:27 (`../hadoku_site/…` from the main checkout) |
| `land.linkDeps` | `scripts/link-worktree-node-modules.sh` | land.sh:121-123 |
| `land.unsetEnv` | `CARDTABLE_FORGE_JAR`, `CARDTABLE_FORGE_RES` | land.sh:197 |
| `land.botCommits` | `^chore: auto-update @wolffm/` | land.sh:213 |
| `land.tests.runAllList` | `scripts/ci/run-all.txt` | land.sh:161 |
| `land.tests.whole` | `^packages/`, `^games/[^/]+/packages/`, `^apps/ui/src/test-setup\.ts$` | land.sh:161 |
| `land.tests.relatedOnly` | `^packages/game-(server\|ui)/src/` | land.sh:161 |
| `land.hooks.beforeCheck` | `scripts/art/land-art-rows.sh` | land.sh:131-146, the Magic art rows, now cardtable's own script |
| `telemetry.service` | `cardtable` | watch.ts:753 |
| `telemetry.path` | `/cardtable` | watch.ts:752, the site split at :210 |
| `telemetry.keyFile` | `/home/hadoku/repos/hadoku-cardtable/.devvault.local.json` | weekly.sh:32 |
| `telemetry.outDir` | `/home/hadoku/.local/state/cardtable/telemetry` | weekly.sh:33 |
| `telemetry.backupJob` | `cardtable:state-backup` | watch.ts:53 |
| `telemetry.battletestJob` | `site:e2e-members` | watch.ts:54 |
| `telemetry.tourUserId` | `c8c59a87-…` | watch.ts:46 |
| `telemetry.discordWebhookSecret` | `DISCORD_CARDTABLE_ALERT_WEBHOOK` | watch.ts:805-814 |
| `health.prod`, `health.ppe` | `9008`, `9011` | the ports docs and skills curl (`node packages/devkit/src/config.ts get health.ppe`) |

Left in cardtable because they are Magic or Forge: `scripts/lanes/build-jar.sh` (the jar),
`scripts/art/land-art-rows.sh` (a land hook), `scripts/ci/select-forge-tests.ts` (the proof's
selection hook) and `scripts/link-worktree-node-modules.sh` (its deploy trees' node_modules).

## The board

`board` names the repo's waves board: a markdown file whose `## ` sections each hold a table, read
by header names (`id`, `what`, `key`, `match`, `expires`), so any repo's board with those columns
works. The queue is the table under the first heading starting "Queue"; a table with an `expires`
column is parked work. `key` is a ci-autofix key (`<repo>/<workflow-stem-or-job>/<slug>`) and the
only join to GitHub: a row's issue is the newest one whose body has the exact line
`ci-autofix-key: <key>`, never a stored number (a key closed over 30 days ago is filed again as a
new issue). `match` holds backticked test paths, job names, source paths or error words, `*`/`**`
globs allowed.

```sh
node scripts/board/board.ts match --text "<test path | job | error line>"   # rows the text names
node scripts/board/board.ts riders <path>…                                   # parked rows on those files
node scripts/board/board.ts sync   [--write] [--today YYYY-MM-DD]            # the board from its issues
node scripts/board/board.ts expire [--write] [--today YYYY-MM-DD]            # expiry alone, no GitHub
```

`match` and `riders` are read-only and print JSON. They import node built-ins only and read
`devkit.config.json` as plain JSON, so any checkout runs them with Node 24 and nothing installed
(ci-autofix runs them on a fleet checkout of origin/main; `--root <checkout>` points at one from
outside it):

```json
[{ "id": "B-W16", "section": "Watch", "key": "hadoku-cardtable/forge/w69-hidden-hover-inspector-missing",
   "match": "e2e/w69-hidden.spec.ts", "what": "…", "patterns": ["e2e/w69-hidden.spec.ts"] }]
```

A row matches when the text holds its key, or names one of its patterns as a whole name (not
inside a longer file or word); a path pattern also matches a text naming only its file. `riders`
prints the same fields plus `expires` and `paths` (the given paths that overlap: a glob match, a
directory either way, or a file named by its tail), and lists parked rows only.

`sync` lists every issue in the config's `repo` once (filtered locally: the search index lags a
new issue) and, per keyed row: an open issue that is not `ci-autofix:held` or `ci-autofix:weekly`,
and that ci-autofix filed or signed a comment on (`— ci-autofix`) after the row was parked, moves
the row to the queue as R (open alone is not dispatched: a person's issue stays parked); an issue closed as completed removes the row, naming the
commit that closed it when the issue does; closed not planned removes it with the closing
comment's first line. A parked row was touched 30 days before its `expires`, so an issue closed
before then is older than the row and changes nothing, and activity on the issue since then is a
sighting that renews `expires` to 30 days after it. Last, every parked row past `expires` with no
sighting is removed. Every change prints; only `--write` writes.

`scripts/board/sync.sh` is the trigger, in hadoku's crontab beside the telemetry watch, from the PPE
tree. Without `--write` it logs to `<stateDir>/board/<date>.txt` and changes nothing; with it, it
makes a sparse shallow clone of main in `scratchDir`, writes there and pushes a commit touching the
board alone (`git push origin HEAD:main`).

## Leaving a block out

- no `proof`: prove-and-land rebases and lands with no proof run;
- no `ledger`: land numbers nothing and collect lists commits only;
- no `board`: board.ts and sync.sh refuse, naming the missing field;
- no `land.linkDeps`: land always runs a frozen install;
- no `telemetry`: weekly.sh and watch.ts refuse, naming the missing block;
- no `telemetry.battletestJob` / `tourUserId` / `discordWebhookSecret`: no battletest set aside,
  no tour account, no `--post`.

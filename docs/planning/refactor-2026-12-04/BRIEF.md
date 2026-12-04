# Refactor sweep III, 2026-12-04: the brief every scan agent works under

You assess ONE area of hadoku-cardtable. You change nothing.

## What the operator asked (2026-12-04, verbatim)

> let's do another refactor pass. let's take a look at all the code locations and boundaries. we really want to
> make sure that cardtable can be used as a generic tool to build new games, and to hosted new games. ideally things
> like animations, networking, rooms and other generic capabilities can easily be plugged together for anything
> building something new.
>
> additionally, look at dead code, duplicate code and large code files

Standing rulings that shape the answer, from `docs/planning/games-platform-vision.md` ("Cardtable as a platform"):
- The next game "could be literally anything. might be a rust client package like bomberman." There is no card kit:
  card-shaped code is Magic's.
- Licence: "whatever is least restrictive". MIT by default; GPL only for Forge and the Magic layer (D26).
- "watchparty and cardtable really should share essentially all the same code here. some custom css and ui elements
  is fine, but all the logic should be exactly the same."
- "joining a room should be the same as joining the chat."
- Bomberman is the second user of every seam.

## Where

- Read code ONLY in the clean checkout `/home/hadoku/repos/hadoku-cardtable/.claude/worktrees/refactor-scan-3`
  (detached at origin/main 6e4b63310). Never the main checkout, never `~/srv/*` (production), never another worktree.
- First read that checkout's `AGENTS.md` (the layer fence and the licence split: `scripts/layers/layers.json`),
  `docs/ARCHITECTURE.md` and `docs/planning/games-platform-vision.md`.
- **Already found, do not re-report:** the first sweep `docs/planning/refactor-2026-11-30/*.md` and the second
  `docs/planning/refactor-2026-12-01/*.md` (ids GS, GU, BC, BL, CS, BE, BR, BT, PC, PS, MO). Waves w143–w158 executed
  many of them. `docs/planning/workstreams.md` is the board: grep it for an id to see whether it landed, queued or was
  declined. If a finding is covered, say "covered by <id>, <status on the board>" in one line. Report it again only if
  it is still open AND you found more (bigger scope, wrong premise, a new caller); say what is new.
- Shared inputs in `/home/hadoku/.cache/cardtable-manager/refactor-2026-12-04/`:
  - `big-files.txt`: every tracked .ts/.tsx/.java/.css file over 1,000 lines, from `wc -l` on 6e4b63310;
  - `vibecheck/`: the nightly vibeCheck scan of a2cc9c098 (2026-12-03 22:26Z, about 60 commits behind, mostly
    comments and tests): `findings-all.json` (knip `exports` 177 and `types` 25, jscpd `duplicate-code` 459, with
    paths and lines) and `jscpd-report.json` (481 clones, 4,499 duplicated lines). Treat every row as a lead,
    re-checked on 6e4b63310, never as a fact.

## Rules

- READ-ONLY. No edits, commits, branches, worktrees, installs, builds or test runs. This host (hokon) runs production:
  do NOT run jscpd, knip, tsc, eslint, vitest, playwright, mvn, java or `pnpm` anything. `grep`, `git grep`, `git log`,
  `wc` and reading files are fine. Never `pkill`/`killall`, never signal a process.
- The only file you write is your report (below).
- **Verify before you claim.**
  - "Dead" means you grepped every way it can be reached: static and dynamic imports, string refs in route tables,
    `data-testid`, registries, JSON, path building with join/resolve/import.meta.url, e2e specs, `scripts/`,
    `.github/`, `apps/*`, the embed bundle, and Java reflection.
  - "Duplicate" means you read both copies and they do the same job.
  - "Generic but stuck in Magic" means you name what a second game would have to copy or rewrite without it, and
    show the file has no Magic semantics (or name the Magic bits that would have to be cut out).
  - A finding without file:line evidence is not a finding.
- Count call sites; don't estimate. The last two sweeps' queues held a wrong row in every wave (wrong caller lists,
  already-fixed bugs, savings 3x too large).
- Prefer findings that DELETE code or MOVE it across the fence to `platform`. Give each an expected net non-test line
  change. One that grows the tree says why it is worth it.

## Output

Write `/home/hadoku/.cache/cardtable-manager/refactor-2026-12-04/<your-area>.md`:

```
# <area>: refactor findings (sweep III, 6e4b63310)
| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
```

- `id` is `<AREA>-<n>`.
- `kind` is one of: generic (belongs on the platform) · seam (a missing contract a second game needs) · split · dead ·
  dup · paths · truth (two sources of one fact).
- `confidence` is verified / likely / suspect.
- Order by value (lines removed × risk lowered × how much it helps a second game), best first.
- Then one short section per finding worth more than a row, a "Checked and NOT a finding" list, and a "Covered
  already" list with each id and its board status.

Reply to the tracker in under 20 lines: counts, the top 5, and anything that needs an operator decision (licence moves,
product behaviour, deleting a feature nobody uses).

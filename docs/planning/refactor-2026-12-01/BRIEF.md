# Refactor assessment II, 2026-12-01: the brief every scan agent works under

You assess ONE area of hadoku-cardtable. You change nothing.

## Where
- Read code ONLY in the clean checkout `/home/hadoku/repos/hadoku-cardtable/.claude/worktrees/refactor-scan-2`
  (detached at origin/main e0b1c4dae). Never the main checkout (stale), never `~/srv/*` (production).
- First read that checkout's `AGENTS.md` (layer fence, licence split: `scripts/layers/layers.json`), `docs/ARCHITECTURE.md`,
  and `docs/planning/games-platform-vision.md` (the operator wants new games built on this platform).
- Already found, do not re-report: the first sweep's findings in `docs/planning/refactor-2026-11-30/*.md` (ids MS/PL/MU/PF/MP/ST/TE-n)
  and the queued wave drafts `/home/hadoku/.cache/cardtable-manager/wave1{39,40,41,42}-draft.md` (w142 may still be in progress).
  If you find something they already cover, say "covered by <id/wave>" in one line, or report it only if you found more
  (a bigger scope, a wrong premise) and say what is new.

## Rules
- READ-ONLY. No edits, commits, branches, worktrees, installs, builds, test runs. This host (hokon) runs production and CI:
  do NOT run jscpd, knip, tsc, vitest, playwright, mvn or java. `grep`, `git grep`, `git log`, `wc`, reading files are fine.
- Never `pkill`/`killall`, never signal a process.
- **Verify before you claim.** "Dead" = you grepped every way it can be reached (static/dynamic imports, string refs in route tables,
  data-testid, registries, JSON, path building with join/resolve/import.meta.url, e2e specs, scripts/, .github/, Java reflection).
  "Duplicate" = you read both copies and they do the same job. A finding without file:line evidence is not a finding.
- Prefer findings that DELETE code. Give each an expected net non-test line change; one that grows the tree says why it is worth it.
- Count call sites; don't estimate. The last sweep's queue held a wrong row in every wave (wrong caller lists, already-fixed bugs,
  costs that didn't reproduce, savings 3x too large).

## Output
Write `/home/hadoku/.cache/cardtable-manager/refactor-2026-12-01/<your-area>.md`:
```
# <area>: refactor findings
| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
```
`id` is `<AREA>-<n>`; `kind` is one of generic · split · dead · dup · paths · param · truth; `confidence` verified / likely / suspect.
Order by value (lines removed × risk lowered × how much it helps a second game), best first. Then one short section per finding
worth more than a row, and a "Checked and NOT a finding" list. Reply to the tracker in under 15 lines: counts, the top 5, and
anything that needs an operator decision.

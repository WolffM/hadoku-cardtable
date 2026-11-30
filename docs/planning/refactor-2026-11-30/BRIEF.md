# Refactor assessment, 2026-11-30: the brief every scan agent works under

You are assessing ONE area of hadoku-cardtable for refactor opportunities. You change nothing.

## Where

- Read code ONLY in the clean checkout `/home/hadoku/repos/hadoku-cardtable/.claude/worktrees/refactor-scan`
  (detached at origin/main d4a29b555). Never the main checkout, never `~/srv/*` (production runs there).
- First read that checkout's `AGENTS.md` (the layer fence and licensing split matter: a move between
  `platform` and `magic` code must respect `scripts/layers/layers.json`) and `docs/ARCHITECTURE.md`.
- Shared baseline reports (already run over the whole repo, read them, do not re-run them repo-wide):
  `/home/hadoku/.cache/cardtable-manager/refactor-2026-11-30/jscpd.txt` (+ `jscpd/jscpd-report.json`) for
  duplicates, `/home/hadoku/.cache/cardtable-manager/refactor-2026-11-30/knip.txt` for unused files, exports,
  types and dependencies. You may run either scoped to your area with `npx --no-install`.

## Rules

- READ-ONLY. No edits, no commits, no branches, no `pnpm install`, no builds, no e2e, no test runs that
  start Forge/JVMs. Plain `grep`, `git grep`, `git log`, reading files, and the two tools above are fine.
- Production runs on this host: never `pkill`/`killall`, never signal any process.
- **Verify before you claim.** "Dead" means you grepped for every way it can be reached: static imports,
  dynamic `import()`, string references (route tables, `data-testid`, registries, JSON), `import.meta.url`
  / `join(` / `resolve(` path building, e2e specs, `scripts/`, workflow files `.github/`, Java reflection
  in `PlayBridge.java`. knip has false positives (entry points it does not know); say how you ruled each out.
  "Duplicate" means you read both copies and they do the same thing, not just look alike.
- A finding without file:line evidence is not a finding.
- Prefer findings that DELETE code. Every proposed change gives its expected net non-test line change; a
  consolidation that grows the tree must say why it is still worth it (memory: wave 64's "consolidation"
  wave was +6074/−2303).

## What to look for (all six, in your area)

1. **dead code**: unreachable files, exports nobody imports, branches behind flags that are always one value,
   compatibility shims whose migration finished, commented-out blocks.
2. **duplicate code**: copies of the same logic (jscpd clones in your area, and ones jscpd misses because
   names differ).
3. **similar code paths**: two or more ways the program does the same job (two start paths, two
   serialisers, two ways to read a setting) that could become one.
4. **divergent sources of truth**: one fact defined in more than one place (a constant, a list of
   settings, a schema mirrored by hand, a label table, a default) where the copies can drift or already have.
   Say whether they ALREADY disagree.
5. **performance**: work done per frame, per priority, per request or per render that could be done once,
   cached, batched or skipped; unbounded growth (maps/sets never pruned, listeners never removed); sync disk
   I/O on hot paths; re-renders. Cite the hot path and why it is hot; do not guess numbers, say what to measure.
6. **utility extraction**: the same few lines repeated across files where one well-named helper would read
   better AND cut lines.

## Output

Write `/home/hadoku/.cache/cardtable-manager/refactor-2026-11-30/<your-area>.md`:

```
# <area>: refactor findings
| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
```
then one short section per finding worth more than a table row. `id` is `<AREA>-<n>`. `kind` is one of
dead · dup · paths · truth · perf · util. `confidence` is verified / likely / suspect. Order by value
(lines removed × risk lowered), best first. At the end: "Checked and NOT a finding" (things that looked
like one and are not, with why), so nobody re-checks them.

Your final message: the top 5 findings in one line each, the file path, and the count per kind.

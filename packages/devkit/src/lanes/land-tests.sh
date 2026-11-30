#!/bin/bash
# The unit suites a land runs, as the one command that runs them (land.sh's check).
#
#   land-tests.sh [run-all-list] < changed-paths
#
# Run in the land's own worktree: the changed paths are repo paths, one a line. The config's
# `land.tests.whole` and `land.tests.relatedOnly` arrive as DK_TESTS_WHOLE and DK_TESTS_RELATED_ONLY
# (one alternation each, as lib.sh's devkit_load exports them); the `land.tests.runAllList` file is
# the argument, a repo path.
#
# The unit suites run only where the change reaches (`vitest related`: the test files whose import
# graph holds a changed file) — CI's `check` on the pushed commit runs every suite anyway. Whole
# when the change is to what every suite runs on — `land.tests.whole` (cardtable: a package, the
# test setup) or a line of the `land.tests.runAllList` file (cardtable: `scripts/ci/run-all.txt`'s
# config and dependencies) — or a deleted module, which `related` cannot follow to the suites that
# still import it. Paths matching `land.tests.relatedOnly` are the exception (cardtable: the
# platform's server and UI packages' source, which `related` follows through its
# `@hadoku/game-server/*` and `@hadoku/game-ui/*` imports as it did when it lived in apps/server
# and apps/ui). Every ratchet runs on every land, whatever changed.
set -euo pipefail
RUN_ALL=${1:-}
CHANGED=$(cat)

TESTS="pnpm run test"
GONE=$({ grep -E '\.tsx?$' <<<"$CHANGED" || true; } | while read -r f; do [ -f "$f" ] || echo "$f"; done)
whole() {   # reads paths on stdin: true when one runs every suite
  local paths; paths=$(cat)
  { [ -n "${DK_TESTS_WHOLE:-}" ] && grep -qE -e "$DK_TESTS_WHOLE" <<<"$paths"; } && return 0
  [ -n "$RUN_ALL" ] && grep -qE -f <(grep -v '^#' "$RUN_ALL") <<<"$paths"
}
relatedOnly() { if [ -n "${DK_TESTS_RELATED_ONLY:-}" ]; then grep -vE "$DK_TESTS_RELATED_ONLY" || true; else cat; fi; }
if [ -z "$GONE" ] && ! relatedOnly <<<"$CHANGED" | whole; then
  mapfile -t RELATED < <(grep -E '\.(tsx?|css|json)$' <<<"$CHANGED" | while read -r f; do [ -f "$f" ] && echo "$f"; done)
  # Suites that read the tree from disk, not through an import, are out of `related`'s reach, so
  # they say what they read: a `// @reads <path>…` line (repo paths; `*` spans directories, a
  # trailing `/` is everything under it). A changed path matching one runs the suite.
  while IFS= read -r hit; do
    read -ra pats <<<"${hit#*@reads}"
    for pat in "${pats[@]}"; do
      [[ $pat == */ ]] && pat+='*'
      while IFS= read -r f; do
        # shellcheck disable=SC2053 # the declared path is a pattern on purpose
        [[ $f == $pat ]] && { RELATED+=("${hit%%:*}"); continue 3; }
      done <<<"$CHANGED"
    done
  done < <(git grep -E '^\s*(//|\*)\s*@reads\s' -- '*.test.ts' '*.test.tsx' || true)
  # A suite that reads a file by name (`readFileSync(resolve(dir, 'board.css'))`) runs when that
  # file changes, with or without an `@reads` line: a1b97799 changed board.css and reddened
  # zone-box.test.ts, which names it and never imports it. Only non-code files, whose readers
  # `related` cannot see; the name must stand as a whole string or its last path segment. Not
  # markdown: a `README.md` is named by fixtures all over, and no suite reads prose by name.
  while IFS= read -r f; do
    [ -f "$f" ] || continue
    name=$(basename "$f" | sed 's/[.[\*^$]/\\&/g')
    mapfile -t -O "${#RELATED[@]}" RELATED < <(git grep -lE "[\"'\`/]${name}[\"'\`]" -- '*.test.ts' '*.test.tsx' || true)
  done < <(grep -vE '\.(tsx?|md)$' <<<"$CHANGED" || true)
  # A ratchet — a suite named `ratchet.test.ts` or `<name>.ratchet.test.ts` — counts the whole tree
  # from disk (imports that cross a fence, calls that may only fall), so any change can move it and
  # `related` reaches it from none. Every one runs on every land: they are fast, and a land that
  # skipped one went green and turned main red for twenty minutes.
  mapfile -t -O "${#RELATED[@]}" RELATED < <(git ls-files -- '*ratchet.test.ts' '*ratchet.test.tsx' | grep -E '(^|/|\.)ratchet\.test\.tsx?$' || true)
  mapfile -t RELATED < <(printf '%s\n' "${RELATED[@]}" | awk 'NF && !seen[$0]++')
  if [ ${#RELATED[@]} = 0 ]; then
    TESTS="echo 'land: no source file changed — no unit suite to run'"
  else
    TESTS="pnpm exec vitest related --run --passWithNoTests ${RELATED[*]}"
  fi
fi
printf '%s\n' "$TESTS"

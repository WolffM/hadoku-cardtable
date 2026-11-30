#!/bin/bash
# Land a wave's verified commits on main, from the wave's own worktree, without the tracker.
#
#   scripts/land.sh                 # land every commit on this branch that main does not have yet
#   scripts/land.sh --dry-run       # everything but the push to main
#   scripts/land.sh --local-check   # check on this host instead of the claws (the old way)
#
# Lanes share the manager's worktree and leave uncommitted files in it while another lane
# lands, so this never rebases the wave branch. It builds a throwaway worktree on the latest
# origin/main, cherry-picks the commits main lacks (by patch id, so a second land skips what
# the first one already pushed), numbers any `| AF??? |` ledger rows they add (re-adding them
# on main's ledger when the ledger is a commit's only conflict), checks the lockfile, runs the
# app's hooks (cardtable: the art rows for any card they add), and has that tree checked:
#
# - By default, on the claws: it pushes the tree to `verify/land-<branch>`, dispatches the
#   config's CI workflow (`ci.workflow`) there and waits for its `ci.checkJob`, with no lock held
#   and nothing run on this host (it runs production: typecheck, lint and vitest here took it
#   to load 114 on 12 cores, 2026-11-30). Green, it takes the lock, fetches, and when main has
#   not moved pushes that exact checked sha; when it has, it cherry-picks the same commits onto
#   the new main (numbering the ledger again) and pushes that if every pick is clean. CI on main
#   re-checks it, and a deploy only ever takes a sha whose check is green.
# - With `--local-check`, as before: under the lock, typecheck, lint and the unit suites the
#   change reaches (land-tests.sh, with every ratchet) on this host, then the push.
#
# It edits no version: a build's version is derived from the tree
# (packages/devkit/src/release/build-version.ts). The lock is held from the last fetch to the
# push, so two lands never number the same ledger row or push over each other.
#
# What is the app's comes from devkit.config.json: the lock (`land.lock`), Node (`nodeBin`), the
# ledger (`ledger`; none, and nothing is numbered), how dependencies arrive (`land.linkDeps`, else
# a frozen install), the CI workflow and its gating job (`ci.workflow`, `ci.checkJob`), which
# changes run every suite in a local check (`land.tests`), the env a local check must not see
# (`land.unsetEnv`), the bot commits a push may rebase over (`land.botCommits`), and the app's own
# steps before the check (`land.hooks.beforeCheck`: cardtable's art rows). Each repo path in the
# config runs as the land's own copy, on the latest main with this branch's commits.
#
# It never waits on CI inside the lock (memory: never wait inside a lock).
#
# `--dry-run` and `--local-check` are the only arguments, each at most once; anything else is
# refused with exit 2 before anything runs, because a misspelt `--dry-run` would otherwise be a
# real land. Exit 0 landed (or nothing to land), 2 refused, 3 lock, 4 a pick does not apply,
# 5 a step or the check failed, 6/7 the push, 8 the claws' check could not be dispatched or read.
set -euo pipefail
usage() { echo "usage: land.sh [--dry-run] [--local-check]" >&2; exit 2; }
DRY=0; LOCAL=0
for a in "$@"; do
  case $a in
    --dry-run) [ $DRY = 0 ] || usage; DRY=1 ;;
    --local-check) [ $LOCAL = 0 ] || usage; LOCAL=1 ;;
    *) usage ;;
  esac
done
# shellcheck source=../lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"; devkit_load

MAIN=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
LOCK=$DK_LAND_LOCK
NODE_BIN=$DK_NODE_BIN
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# A config path inside the repo, as a path relative to it: run in the land's worktree, not this one.
rel() { [ -n "$1" ] && printf '%s' "${1#"$DK_ROOT"/}"; }

SRC=$(git rev-parse --show-toplevel)
BRANCH=$(git -C "$SRC" rev-parse --abbrev-ref HEAD)
[ "$BRANCH" = main ] && { echo "land: run this from a wave branch, not main" >&2; exit 2; }
[ "$SRC" = "$MAIN" ] && { echo "land: never from the main checkout (every worktree hangs off it)" >&2; exit 2; }
LEDGER=$(rel "$DK_LEDGER" || true)

hold_lock() {
  mkdir -p "$(dirname "$LOCK")"
  exec 9>"$LOCK"
  echo "land: waiting for $LOCK"
  flock -w 3600 9 || { echo "land: lock not acquired in 60 min" >&2; exit 3; }
  echo "land: lock held $(date -u +%T)"
}

# Ledger rows are numbered here, not in the lane: two lanes that each took "the next AF" on
# their own base collided eight times in a week. A commit may add rows as `| AF??? |`; once it
# is on the latest main, each placeholder becomes the next free number (max + 1, in file
# order), in the file and the commit's message, and the commit is amended. The lock makes the
# numbers final. Explicit ids are left as they are.
#
# Every lane appends its rows at the table's end, so two lanes' ledger edits conflict. When the
# ledger is a pick's only conflict, main's ledger wins and the rows the commit adds go back in
# after main's last AF row as `| AF??? |`, to be numbered like any other; the commit's other
# ledger edits are dropped (only the operator writes ✅). Any other conflict refuses.
pick_all() {
  local c max ids
  for c in "$@"; do
    if ! git cherry-pick -x "$c" >/dev/null 2>"$TMP.pick.log"; then
      if [ -z "$LEDGER" ] || [ "$(git diff --name-only --diff-filter=U)" != "$LEDGER" ]; then
        cat "$TMP.pick.log" >&2; git cherry-pick --abort || true
        echo "land: a commit does not apply on the latest main — merge origin/main into $BRANCH, resolve, and land again" >&2
        exit 4
      fi
      git checkout -q HEAD -- "$LEDGER"
      # A `-` row paired with a `+` row is the commit editing a row its branch added earlier, which
      # an earlier pick has already numbered: rewrite that row in place, keeping its number.
      git diff "$c~1" "$c" -- "$LEDGER" > "$TMP.diff"
      perl -e '
        my ($diff, $f, $rows) = @ARGV; open my $d, "<", $diff or die; my (@gone, @new);
        while (<$d>) { push @gone, $1 if /^-\| AF[0-9?]+ \|(.*)$/; push @new, $1 if /^\+\| AF[0-9?]+ \|(.*)$/ }
        open my $in, "<", $f or die; my @l = <$in>; close $in; my @add;
        for my $text (@new) {
          my $old = shift @gone; my $hit;
          if (defined $old) { for (@l) { if (/^(\| AF\d+ \|)\Q$old\E$/) { $_ = "$1$text\n"; $hit = 1; last } } }
          push @add, "| AF??? |$text\n" unless $hit;
        }
        my $last; for my $i (0 .. $#l) { $last = $i if $l[$i] =~ /^\| AF\d+ \|/ }
        defined $last or die "land: no AF row in the ledger\n";
        splice @l, $last + 1, 0, @add; open my $out, ">", $f or die; print $out @l; close $out or die;
        open my $r, ">", $rows or die; print $r @add; close $r or die' "$TMP.diff" "$LEDGER" "$TMP.rows"
      git add "$LEDGER"
      if git diff --cached --quiet; then
        git cherry-pick --skip; echo "land: $(git rev-parse --short "$c") only edited ledger rows main has since changed — skipped"; continue
      fi
      GIT_EDITOR=true git cherry-pick --continue >/dev/null
      echo "land: ledger conflict in $(git rev-parse --short "$c") — took main's ledger, re-added $(grep -c . "$TMP.rows") row(s)"
    fi
    [ -n "$LEDGER" ] && grep -q '^| AF??? |' "$LEDGER" 2>/dev/null || continue
    max=$(grep -oE '^\| AF[0-9]+ ' "$LEDGER" | grep -oE '[0-9]+' | sort -n | tail -1)
    ids=$(perl -ne 'BEGIN { $n = shift } print "AF", ++$n, " " if /^\| AF\?\?\? \|/' "${max:-0}" "$LEDGER")
    perl -i -pe 'BEGIN { $n = shift } s/^\| AF\?\?\? \|/sprintf("| AF%d |", ++$n)/e' "${max:-0}" "$LEDGER"
    git log -1 --format=%B | perl -pe 'BEGIN { @ids = split " ", shift } s{AF\?\?\?}{shift(@ids) // $&}ge' "$ids" > "$TMP.msg"
    git commit -q --amend -F "$TMP.msg" -- "$LEDGER"
    echo "land: ledger ${ids% }"
  done
}

if [ $LOCAL = 1 ]; then hold_lock; fi
git -C "$SRC" fetch -q origin main
mapfile -t PICKS < <(git -C "$SRC" cherry origin/main HEAD | sed -n 's/^+ //p')
# Merge commits cannot be cherry-picked and carry nothing of their own here.
mapfile -t PICKS < <(for c in "${PICKS[@]}"; do [ "$(git -C "$SRC" rev-list --parents -n1 "$c" | wc -w)" = 2 ] && echo "$c"; done)
# A commit this script amended (ledger numbering, below) no longer shares its patch id with
# main's copy, but that copy's -x trailer still names it.
[ ${#PICKS[@]} = 0 ] || mapfile -t PICKS < <(printf '%s\n' "${PICKS[@]}" | grep -vxFf <(git -C "$SRC" log -1000 --format=%B origin/main \
  | sed -n 's/^(cherry picked from commit \([0-9a-f]\{40\}\))$/\1/p') || true)
[ ${#PICKS[@]} = 0 ] && { echo "land: nothing to land — main already has every commit on $BRANCH"; exit 0; }
echo "land: ${#PICKS[@]} commit(s) from $BRANCH:"; git -C "$SRC" log --oneline --no-walk "${PICKS[@]}"

mkdir -p "$DK_SCRATCH_DIR"
TMP=$(mktemp -d "$DK_SCRATCH_DIR/land-XXXXXX")
V=verify/land-$BRANCH
# shellcheck disable=SC2317 # run by the EXIT trap
cleanup() {
  [ $LOCAL = 1 ] || git -C "$SRC" push -q origin ":refs/heads/$V" 2>/dev/null || true
  git -C "$MAIN" worktree remove --force "$TMP" 2>/dev/null || rm -rf "$TMP"
}
trap cleanup EXIT
BASE=$(git -C "$SRC" rev-parse origin/main)
git -C "$MAIN" worktree add -q --detach "$TMP" "$BASE"
cd "$TMP"
pick_all "${PICKS[@]}"
PICKED=$(git rev-parse HEAD)

# The lockfile must agree with every package.json before anything else runs. The link below
# borrows a deploy tree's node_modules whenever the two lockfiles match, so a land that edits a
# package.json and not the lockfile passed every local step and failed CI's frozen install
# (ERR_PNPM_OUTDATED_LOCKFILE). `--lockfile-only` reads the manifests and the lockfile and
# needs no node_modules, so it runs here, before the link.
PATH="$NODE_BIN:$PATH" pnpm install --frozen-lockfile --lockfile-only > "$TMP.lockfile.log" 2>&1 \
  || { tail -20 "$TMP.lockfile.log"
       echo "land: pnpm-lock.yaml is out of date with a package.json — nothing pushed (log $TMP.lockfile.log)" >&2; exit 5; }

# Dependencies first: the hooks below run code that imports them. With a `land.linkDeps` script,
# linking borrows a deploy tree's node_modules, which match that tree's lockfile, not this one.
# When the two lockfiles differ (an auto-update landed since the last deploy, or the
# land itself changes dependencies), a linked check typechecks against the wrong versions, so
# install for real instead. The temp worktree has no node_modules of its own, so nothing here
# writes through a symlink into the deploy tree. The link script names that tree (`--source`):
# $MAIN is the git common dir's checkout, which may lag. With no link script, always install.
LINK=$(rel "$DK_LINK_DEPS" || true)
DEPS=''; [ -z "$LINK" ] || DEPS=$(bash "$LINK" --source)
if [ -n "$DEPS" ] && cmp -s "$DEPS/pnpm-lock.yaml" pnpm-lock.yaml; then
  bash "$LINK" "$TMP"
else
  if [ -n "$DEPS" ]; then echo "land: lockfile differs from $DEPS's — pnpm install --frozen-lockfile"
  else echo "land: no land.linkDeps — pnpm install --frozen-lockfile"; fi
  PATH="$NODE_BIN:$PATH" pnpm install --frozen-lockfile --prefer-offline > "$TMP.install.log" 2>&1 \
    || { tail -20 "$TMP.install.log"
         echo "land: install FAILED — nothing pushed" >&2; exit 5; }
fi

# The app's own steps (`land.hooks.beforeCheck`), in order, in the land's worktree, before the
# check: each may commit derived data for what this land adds (cardtable: the art rows for a new
# scenario's cards). A hook sees NODE_BIN and LAND_LOG (a log path prefix of its own); a non-zero
# exit refuses the land, and the hook says why.
while IFS= read -r hook; do
  [ -n "$hook" ] || continue
  NODE_BIN=$NODE_BIN LAND_LOG="$TMP.$(basename "$hook" .sh)" bash "$(rel "$hook")" \
    || { echo "land: hook $(rel "$hook") FAILED — nothing pushed" >&2; exit 5; }
done <<<"$DK_HOOKS_BEFORE_CHECK"

if [ $LOCAL = 1 ]; then
  CHANGED=$(git diff --name-only origin/main..HEAD)

  # Typecheck and lint run whole; the unit suites are land-tests.sh's choice for these paths.
  TESTS=$(DK_TESTS_WHOLE=$DK_TESTS_WHOLE DK_TESTS_RELATED_ONLY=$DK_TESTS_RELATED_ONLY \
    bash "$(dirname "${BASH_SOURCE[0]}")/land-tests.sh" "$(rel "$DK_TESTS_RUN_ALL" || true)" <<<"$CHANGED")
  echo "land: typecheck, lint, $TESTS $(date -u +%T)"
  # Without `land.unsetEnv` (cardtable: the jar env, with which check runs every jvm suite —
  # memory: check-with-jar-env-runs-all-jvm).
  # CI=1: the same check CI gates a deploy on — its timeouts and its 4-worker cap. This host
  # runs production and every lane at once; the local 5 s/1 s budgets measured its load instead.
  # NO_COLOR: CI=1 turns vitest's colour on, and the Tests-line grep below must read plain text.
  UNSET=(); for v in $DK_UNSET_ENV; do UNSET+=(-u "$v"); done
  if ! env "${UNSET[@]}" CI=1 NO_COLOR=1 PATH="$NODE_BIN:$PATH" \
    bash -c "pnpm run typecheck && pnpm run lint && $TESTS" > "$TMP.check.log" 2>&1; then
    tail -40 "$TMP.check.log"; echo "land: check FAILED — nothing pushed (log $TMP.check.log)" >&2; exit 5
  fi
  { grep -E 'Tests +[0-9]' "$TMP.check.log" || true; } | tail -1
else
  # On the claws: the exact tree to land, pushed to its own verify branch (ci.yml runs on a push
  # to main only, so the dispatch is its one run), checked with no lock held.
  out=$(git push -q -f origin "HEAD:refs/heads/$V" 2>&1) || { echo "$out" >&2; echo "land: could not push $V — nothing landed" >&2; exit 8; }
  SHA=$(git rev-parse HEAD)
  since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  gh workflow run "$DK_CI_WORKFLOW" -R "$DK_REPO" --ref "$V" >/dev/null || { echo "land: $DK_CI_WORKFLOW dispatch refused — nothing landed" >&2; exit 8; }
  id=''
  for _ in 1 2 3 4 5 6 7 8; do
    sleep 15
    id=$(gh run list -R "$DK_REPO" --workflow "$DK_CI_WORKFLOW" --branch "$V" --event workflow_dispatch --limit 5 \
      --json databaseId,createdAt,headSha --jq "[.[] | select(.createdAt >= \"$since\" and .headSha == \"$SHA\")][0].databaseId // empty")
    [ -n "$id" ] && break
  done
  [ -n "$id" ] || { echo "land: dispatched $DK_CI_WORKFLOW, but no run for $V at ${SHA:0:12} appeared in 2 min — nothing landed" >&2; exit 8; }
  echo "land: checking ${SHA:0:12} on the claws — run $id https://github.com/$DK_REPO/actions/runs/$id $(date -u +%T)"
  set +e; bash "$HERE/watch-run.sh" "$id"; set -e
  verdict=$(gh api "repos/$DK_REPO/actions/runs/$id/jobs?per_page=100&filter=latest" \
    --jq "[.jobs[] | select(.name == \"$DK_CI_CHECK_JOB\")][0].conclusion // \"missing\"") || verdict=unreadable
  [ "$verdict" = success ] || { echo "land: check FAILED on the claws ($DK_CI_CHECK_JOB: $verdict, run $id) — nothing pushed" >&2; exit 5; }
  echo "land: $DK_CI_CHECK_JOB green on the claws for ${SHA:0:12} (run $id)"

  hold_lock
  git fetch -q origin main
  if [ "$(git rev-parse origin/main)" != "$BASE" ]; then
    # Main moved while the claws checked: the same commits again on the new main, the ledger
    # numbered again under the lock, then the hooks' own commits; any conflict refuses.
    HOOKED=$(git rev-list --reverse "$PICKED..$SHA")
    git checkout -q --detach origin/main
    pick_all "${PICKS[@]}"
    for c in $HOOKED; do
      git cherry-pick "$c" >/dev/null 2>"$TMP.pick.log" \
        || { cat "$TMP.pick.log" >&2; git cherry-pick --abort || true; echo "land: a hook's commit does not apply on the latest main — land again" >&2; exit 4; }
    done
    echo "land: main moved during the check — the checked commits picked again onto $(git rev-parse --short origin/main) as $(git rev-parse --short HEAD) (CI on main checks it)"
  fi
fi

if [ $DRY = 1 ]; then echo "land: dry run — would push $(git rev-parse --short HEAD)"; exit 0; fi
# The lock keeps other waves out, but the auto-update bot can still move main. Its commits
# (`land.botCommits`) touch only dependency pins, so rebase over them; anything else means start over.
for _ in 1 2 3; do
  if git push -q origin HEAD:main; then
    echo "land: pushed $(git rev-parse HEAD) to main $(date -u +%T)"
    echo "land: CI — gh run list -R $DK_REPO --workflow $DK_CI_WORKFLOW --commit $(git rev-parse HEAD) (job $DK_CI_CHECK_JOB gates the deploy)"
    exit 0
  fi
  git fetch -q origin main
  if git log --format=%s HEAD..origin/main | grep -vE "$DK_BOT_COMMITS" >/dev/null; then
    echo "land: main moved with a non-bot commit — run land again" >&2; exit 6
  fi
  git rebase -q origin/main
done
echo "land: push rejected 3 times" >&2; exit 7

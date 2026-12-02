# Sourced by every devkit shell script: finds a Node that runs .ts (24+), then reads the repo's
# devkit.config.json through config.ts (the schema) into `DK_*` variables.
#
#   . "$(dirname "$0")/../lib.sh"; devkit_load        # in a script one directory below src/
#
# The repo is $DEVKIT_ROOT (an app's entry point sets it to its own checkout), else the checkout
# the working directory is in. A config that does not validate stops the script with its issues.
# shellcheck shell=bash
DK_SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# The first Node >= 24: $DEVKIT_NODE, the one on PATH, then fnm's newest. A cron's PATH and a
# host's /usr/local/bin node can be older, and an older one cannot run the .ts files.
dk_pick_node() {
  local n major
  for n in ${DEVKIT_NODE:-} "$(command -v node || true)" \
    $(ls -d "$HOME"/.local/share/fnm/node-versions/v*/installation/bin/node 2>/dev/null | sort -rV); do
    [ -x "$n" ] || continue
    major=$("$n" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
    [ "$major" -ge 24 ] && { echo "$n"; return 0; }
  done
  echo "devkit: no Node 24 or newer found (set DEVKIT_NODE)" >&2
  return 1
}

devkit_load() {
  local root vars
  DK_NODE=$(dk_pick_node) || exit 2
  root=${DEVKIT_ROOT:-$(git rev-parse --show-toplevel 2>/dev/null || true)}
  [ -n "$root" ] || { echo "devkit: not in a git checkout; set DEVKIT_ROOT to the repo that holds devkit.config.json" >&2; exit 2; }
  # A checkout fast-forwarded past a dependency change without an install fails below as
  # ERR_MODULE_NOT_FOUND; name the two ways to give it one instead.
  [ -e "$DK_SRC/../node_modules/zod" ] || {
    echo "devkit: $(realpath "$DK_SRC/..") has no node_modules/zod. A worktree: scripts/link-worktree-node-modules.sh <its absolute path>; a checkout with its own install: pnpm install --frozen-lockfile there" >&2
    exit 2
  }
  vars=$("$DK_NODE" "$DK_SRC/config.ts" --root "$root" shell) || exit 2
  eval "$vars"
  # The scripts this one runs read the same repo's config.
  export DEVKIT_ROOT=$DK_ROOT DEVKIT_NODE=$DK_NODE
}

# An override named after the app: `dk_env CLAIMS` reads $<envPrefix>_CLAIMS.
dk_env() { local v="${DK_ENV_PREFIX}_$1"; printf '%s' "${!v:-}"; }

# Dispatches workflow $2 of repo $1 on ref $3 at commit $4 (more `gh workflow run` arguments
# after), waits up to 2 min for the run it started and prints its id: empty when none appeared,
# a non-zero status when the dispatch itself was refused. The run is the one for that ref and
# commit that was not in the workflow's list before the dispatch, picked out here rather than by
# the API: its `branch`/`event` filters lagged new runs by minutes on 2026-12-02 (a land's run was
# in the plain list and in neither filtered one, and land.sh gave up), and a `created` time would
# be compared with this host's clock, 23 s ahead of GitHub's that day.
dk_dispatch() {
  local repo=$1 workflow=$2 ref=$3 sha=$4 before id=''
  shift 4
  local list=(gh run list -R "$repo" --workflow "$workflow" --limit 50 --json databaseId,headSha,headBranch,event)
  local mine="select(.headSha == \"$sha\" and .headBranch == \"$ref\" and .event == \"workflow_dispatch\")"
  before=$("${list[@]}" --jq "[.[] | $mine | .databaseId]") || return 1
  gh workflow run "$workflow" -R "$repo" --ref "$ref" "$@" >/dev/null || return 1
  for _ in 1 2 3 4 5 6 7 8; do
    sleep 15
    id=$("${list[@]}" --jq "[.[] | $mine | select(.databaseId | IN($before[]) | not)][0].databaseId // empty") || id=''
    [ -n "$id" ] && break
  done
  printf '%s' "$id"
}

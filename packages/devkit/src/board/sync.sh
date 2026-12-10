#!/usr/bin/env bash
# The board's daily sync with GitHub: board.ts sync over the config's `board`, one log per run.
#
#   scripts/board/sync.sh           # log what sync would change; writes nothing
#   scripts/board/sync.sh --write   # apply it as a docs-only commit to main
#   scripts/board/sync.sh --help    # this text and the paths it would use; runs nothing
#
#   <stateDir>/board/<YYYY-MM-DD>.txt   the run's output: every change, one line each
#   <stateDir>/board/latest.txt         -> this run's
#
# Without --write it reads the board of the tree it runs in (the crontab runs it from the PPE
# tree, which tracks main) and changes nothing. With --write it makes a sparse, shallow clone of
# origin/main in the config's scratchDir (only devkit.config.json and the board), runs sync
# --write there, and pushes a commit that touches the board alone with `git push origin
# HEAD:main`; no checkout anyone works in is touched. A push that loses a race fails the run, and
# the next run tries again. Logs older than 90 days are deleted.
set -uo pipefail
# shellcheck source=../lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"; devkit_load

[ -n "$DK_BOARD" ] || { echo "board sync: devkit.config.json has no board field" >&2; exit 2; }
BOARD_TS="$DK_SRC/board/board.ts"
OUT="$DK_STATE_DIR/board"
WRITE=0
case "${1:-}" in
	--write) WRITE=1 ;;
	--help)
		sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'
		echo; printf '%s: %s\n' app "$DK_APP_ID" tree "$DK_ROOT" board "$DK_BOARD" repo "$DK_REPO" out "$OUT" scratch "$DK_SCRATCH_DIR" node "$DK_NODE"
		exit 0 ;;
	'') ;;
	*) echo "usage: $0 [--write | --help]" >&2; exit 2 ;;
esac

mkdir -p "$OUT"
day=$(date -u +%F)
log="$OUT/$day.txt"
ln -sfn "$day.txt" "$OUT/latest.txt"
find "$OUT" -name '20??-??-??.txt' -mtime +90 -delete

if [ "$WRITE" = 0 ]; then
	"$DK_NODE" "$BOARD_TS" --root "$DK_ROOT" sync > "$log" 2>&1
	code=$?
	cat "$log"
	exit "$code"
fi

rel=${DK_BOARD#"$DK_ROOT"/}
mkdir -p "$DK_SCRATCH_DIR"
clone=$(mktemp -d "$DK_SCRATCH_DIR/board-sync.XXXXXX")
trap 'rm -rf "$clone"' EXIT
{
	git clone -q --depth 1 --filter=blob:none --no-checkout "https://github.com/$DK_REPO.git" "$clone" &&
	git -C "$clone" sparse-checkout set --no-cone /devkit.config.json "/$rel" &&
	git -C "$clone" checkout -q main &&
	"$DK_NODE" "$BOARD_TS" --root "$clone" sync --write > "$clone.out" 2>&1
} >> "$log" 2>&1
code=$?
cat "$clone.out" >> "$log" 2>/dev/null; rm -f "$clone.out"
if [ "$code" != 0 ]; then cat "$log"; exit "$code"; fi
if git -C "$clone" diff --quiet -- "$rel"; then
	cat "$log"
	exit 0
fi
{
	git -C "$clone" add -- "$rel" &&
	git -C "$clone" commit -q -F - <<-MSG &&
	board: sync with ci-autofix's issues ($day)

	$(grep -E '^(promote|remove|renew) ' "$log")
	MSG
	git -C "$clone" push -q origin HEAD:main &&
	echo "board sync: pushed $(git -C "$clone" rev-parse --short HEAD)"
} >> "$log" 2>&1
code=$?
cat "$log"
exit "$code"

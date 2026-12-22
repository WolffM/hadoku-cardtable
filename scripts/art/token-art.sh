#!/usr/bin/env bash
# Our own art for tokens nobody printed: frame every picture MOSS dropped in the exchange folder, upload
# each, and write its art-manifest.json row. Run from a worktree, then commit the manifest.
#
#   scripts/art/token-art.sh [--dry-run]
#
# Pictures: ~/.local/share/cardtable/token-art/incoming/<script>.png (docs/requests/PROMPTSMITH_TOKEN_ART.md).
# Token rules text comes from the deploy tree's pinned Forge (CARDTABLE_FORGE_RES overrides).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DIR=${CARDTABLE_TOKEN_ART_DIR:-$HOME/.local/share/cardtable/token-art}
RES=${CARDTABLE_FORGE_RES:-$HOME/srv/hadoku-cardtable/forge/forge-gui/res}
rm -rf "$DIR/framed"
python3 -I "$ROOT/scripts/art/frame-tokens.py" "$DIR/incoming" "$DIR/framed" --forge-res "$RES"
node "$ROOT/games/magic/packages/carddata/src/cli/token-art.ts" --framed "$DIR/framed" "$@"

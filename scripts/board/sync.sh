#!/bin/bash
# Entry point: the devkit's board sync (packages/devkit/src/board/sync.sh), run with this repo's devkit.config.json.
exec env DEVKIT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)" bash "$(dirname "$0")/../../packages/devkit/src/board/sync.sh" "$@"

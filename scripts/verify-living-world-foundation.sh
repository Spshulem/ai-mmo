#!/usr/bin/env bash
set -euo pipefail
REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
BUN_BIN="${BUN_BIN:-bun}"
LUA_BIN="${LUA_BIN:-lua5.2}"
LUAC_BIN="${LUAC_BIN:-luac5.2}"
cd "$REPO_ROOT"
for file in lua/scripts/*.lua; do "$LUAC_BIN" -p "$file"; done
for file in lua/tests/living_world_test.lua lua/tests/soul_observe_test.lua lua/tests/playerbot_program_test.lua; do
    "$LUA_BIN" "$file"
done
cd sidecar
"$BUN_BIN" run typecheck
"$BUN_BIN" test
# Database tests require an explicit disposable schema and configured MYSQL_*
# credentials. They never use the running application's database name.
if [[ -n "${LIVING_WORLD_TEST_DB:-}" ]]; then
    "$BUN_BIN" scripts/test-living-world-db.ts
else
    echo "SKIP: isolated MySQL integration (LIVING_WORLD_TEST_DB not set)"
fi

#!/usr/bin/env bash
# Bring up the canonical AI MMO Playerbots stack.
# First run will build images and import the database (~10–20 min).
#
# Requires:
#   - Docker running
#   - client-data/ populated (see docs/CLIENT_SETUP.md)
#
# Usage: ./scripts/up.sh [service...]
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -f "$PROJECT_ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$PROJECT_ROOT/.env"
  set +a
fi
"$PROJECT_ROOT/scripts/setup-playerbots-runtime.sh"
"$PROJECT_ROOT/scripts/initialize-playerbots-db.sh" --apply
cd "$PROJECT_ROOT/azerothcore"

if [[ $# -eq 0 ]]; then
  docker compose --env-file "$PROJECT_ROOT/.env" -p aimmopb up -d --build ac-database ai-mmo-sidecar ac-authserver ac-worldserver
else
  docker compose --env-file "$PROJECT_ROOT/.env" -p aimmopb up -d --build "$@"
fi

echo
echo "Status:"
docker compose --env-file "$PROJECT_ROOT/.env" -p aimmopb ps

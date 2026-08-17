#!/usr/bin/env bash
# Stop the canonical AI MMO Playerbots stack.
# WARNING: passing --volumes also removes its database volume.
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_ROOT/azerothcore"
docker compose --env-file "$PROJECT_ROOT/.env" -p aimmopb down "$@"

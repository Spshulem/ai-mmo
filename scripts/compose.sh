#!/usr/bin/env bash
# Canonical Compose entry point for the pinned Playerbots + soul stack.
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

exec docker compose --env-file "$PROJECT_ROOT/.env" -p aimmopb \
  -f "$PROJECT_ROOT/azerothcore/docker-compose.yml" \
  -f "$PROJECT_ROOT/azerothcore/docker-compose.override.yml" \
  -f "$PROJECT_ROOT/runtime/community-policy.override.yml" "$@"

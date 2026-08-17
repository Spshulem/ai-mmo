#!/usr/bin/env bash
# Backward-compatible name for the guarded canonical bring-up.

set -euo pipefail

if [ "$#" -ne 0 ]; then
  echo "ERROR: up-playerbots.sh no longer accepts an alternate STACK_DIR." >&2
  echo "       The only supported runtime is ./azerothcore in the ai-mmo repo." >&2
  exit 2
fi

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec "$PROJECT_ROOT/scripts/bring-up.sh"

#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
API_URL="${AIMMO_INSPECTOR_URL:-http://127.0.0.1:8787}"

if [[ ! -f "$PROJECT_ROOT/.env" ]]; then
  echo "ERROR: .env is missing." >&2
  exit 1
fi

# shellcheck disable=SC1091
set -a; source "$PROJECT_ROOT/.env"; set +a
: "${SIDECAR_INTERNAL_TOKEN:?SIDECAR_INTERNAL_TOKEN must be set}"

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
curl --silent --show-error --fail \
  --header "Authorization: Bearer $SIDECAR_INTERNAL_TOKEN" \
  "$API_URL/inspector/api/snapshot?hours=${AIMMO_INSPECTOR_HOURS:-24}&limit=50" > "$tmp"

if command -v jq >/dev/null 2>&1; then
  jq '{generated_at,window_hours,counts,online_souls:([.souls[]|select(.online)]|length),evidence}' "$tmp"
else
  echo "Soul Inspector responded successfully. Install jq for the formatted summary."
fi

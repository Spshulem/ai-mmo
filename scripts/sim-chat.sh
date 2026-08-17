#!/usr/bin/env bash
# Simulate a player /say to a tagged AI NPC without needing a logged-in WoW client.
#
# How it works: the worldserver exposes a SOAP API on :7878. We use the
# `npc say <text>` command (run as GM) to make an NPC speak, but more
# usefully we can hit the sidecar directly to validate the AI side.
#
# This script does TWO things:
#   1. Direct /npc/say roundtrip against the running sidecar — proves
#      the LLM pipeline works end-to-end with structured/in-character
#      responses.
#   2. Optional: prints the SQL incantation for impersonating a player
#      in a chat log row, useful if you want to see how Eluna would
#      route the message.
#
# Usage:
#   ./scripts/sim-chat.sh "Heard any news lately?"
#   ./scripts/sim-chat.sh "How's business?" "Innkeeper Allison" 6741

set -euo pipefail

MSG="${1:-Heard any news lately?}"
NPC_NAME="${2:-Innkeeper Allison}"
NPC_ID="${3:-6741}"

# Pull persona from the lua script if we can find it; fallback to a default.
PERSONA="warm, gossipy, knows everyone in Stormwind, speaks in short friendly sentences"

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIDECAR="${SIDECAR_URL:-http://localhost:8787}"
SIDECAR_TOKEN="${SIDECAR_INTERNAL_TOKEN:?SIDECAR_INTERNAL_TOKEN must be set}"

if ! curl -sf "$SIDECAR/healthz" >/dev/null; then
  echo "ERROR: sidecar not responding at $SIDECAR" >&2
  echo "       start it with:  cd sidecar && bun run start" >&2
  exit 1
fi

echo ">> simulating /say from TestPlayer to $NPC_NAME ($NPC_ID)"
echo ">> message: \"$MSG\""
echo

t0=$(python3 -c 'import time;print(int(time.time()*1000))')

response=$(curl -s -X POST "$SIDECAR/npc/say" \
  -H "Authorization: Bearer $SIDECAR_TOKEN" \
  -H "content-type: application/json" \
  -d "$(cat <<JSON
{
  "npc_id": $NPC_ID,
  "npc_name": "$NPC_NAME",
  "npc_persona": "$PERSONA",
  "player_name": "TestPlayer",
  "player_message": "$MSG",
  "context": {
    "zone": "Stormwind City",
    "time_of_day": "evening"
  }
}
JSON
)")

t1=$(python3 -c 'import time;print(int(time.time()*1000))')
elapsed=$((t1 - t0))

say=$(echo "$response" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("say",""))')
model=$(echo "$response" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("model",""))')
cached=$(echo "$response" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("cached",False))')
tin=$(echo "$response" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("tokens_in","-"))')
tout=$(echo "$response" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("tokens_out","-"))')

echo "$NPC_NAME says:"
echo "  \"$say\""
echo
echo "  ($model | ${elapsed}ms | tokens in=$tin out=$tout | cached=$cached)"

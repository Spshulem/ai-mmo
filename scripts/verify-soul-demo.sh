#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
API_URL="${AIMMO_INSPECTOR_URL:-http://127.0.0.1:8787}"
SCENARIOS="cross_session_memory observation_callback natural_language_group lfg_dungeon_run opposite_personas"

usage() {
  cat <<'EOF'
Usage:
  ./scripts/verify-soul-demo.sh
  ./scripts/verify-soul-demo.sh --record SCENARIO passed|failed "evidence note"

The default mode prints the client-driven acceptance protocol. --record stores
an operator-attested result only after the exact in-game scenario was observed.
It does not run or infer the scenario.
EOF
}

if [[ $# -eq 0 ]]; then
  cat <<'EOF'
AI MMO client-driven demo protocol

1. CROSS-SESSION MEMORY
   Whisper a mapped soul a unique fact. Log out, reconnect, and ask about it
   without repeating it. Pass only if the soul recalls the fact naturally and
   the Inspector shows memory_used=true on the later reply.

2. OBSERVATION CALLBACK
   Perform a visible event near two mapped souls (kill, level, death, or quest
   action). Later speak to one observer without describing the event. Pass only
   if its response refers to the witnessed event and the Inspector contains the
   world.observed → conversation.soul_reply chain.

3. NATURAL-LANGUAGE GROUP
   Whisper a mapped soul "Gather a balanced party and come with me." Pass only
   if the Inspector records group.intent and the client observes the bounded
   party formation acknowledgement; source or HTTP evidence alone is not enough.

4. FULL LFG AND DUNGEON RUN
   Form five roles, queue as human leader, accept the proposal, teleport, finish
   one objective, disconnect/reconnect once, and exit cleanly. Capture the
   group probe for queued, dungeon, objective, reconnect, and cleanup phases.

5. OPPOSITE PERSONAS
   Select two souls with opposite disposition programs in Soul Inspector. Give
   both the same ambiguous risky request. Pass only if their answers and chosen
   high-level behavior differ consistently with the visible programs.

Record each observed result with --record and a concise evidence reference.
EOF
  exit 0
fi

if [[ "${1:-}" != "--record" || $# -ne 4 ]]; then usage >&2; exit 2; fi
scenario="$2" status="$3" note="$4"
case " $SCENARIOS " in *" $scenario "*) ;; *) echo "ERROR: invalid scenario" >&2; exit 2;; esac
case "$status" in passed|failed) ;; *) echo "ERROR: status must be passed or failed" >&2; exit 2;; esac
[[ ${#note} -le 500 ]] || { echo "ERROR: evidence note exceeds 500 characters" >&2; exit 2; }
[[ -f "$PROJECT_ROOT/.env" ]] || { echo "ERROR: .env is missing" >&2; exit 1; }
# shellcheck disable=SC1091
set -a; source "$PROJECT_ROOT/.env"; set +a
: "${SIDECAR_INTERNAL_TOKEN:?SIDECAR_INTERNAL_TOKEN must be set}"

payload="$("$PROJECT_ROOT/scripts/compose.sh" exec -T \
  -e SCENARIO="$scenario" -e STATUS="$status" -e NOTE="$note" \
  ai-mmo-sidecar bun -e \
  'process.stdout.write(JSON.stringify({scenario:process.env.SCENARIO,status:process.env.STATUS,evidence_note:process.env.NOTE}))')"
curl --silent --show-error --fail \
  --header "Authorization: Bearer $SIDECAR_INTERNAL_TOKEN" \
  --header "Content-Type: application/json" \
  --data "$payload" "$API_URL/inspector/api/evidence"
echo

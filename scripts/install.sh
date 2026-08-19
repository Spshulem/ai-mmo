#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mode="${1:---check}"
case "$mode" in --check|--run) ;; *) echo "Usage: ./scripts/install.sh [--check|--run]" >&2; exit 2;; esac

[[ -f "$PROJECT_ROOT/.env" ]] || {
  echo "ERROR: .env is missing. Run: cp .env.example .env && chmod 600 .env" >&2
  exit 1
}

# shellcheck disable=SC1091
set -a; source "$PROJECT_ROOT/.env"; set +a
required=(WOW_CLIENT_PATH OPENAI_API_KEY MYSQL_PASSWORD SIDECAR_INTERNAL_TOKEN RTS_INTERNAL_TOKEN RTS_RUNTIME_TOKEN RTS_OPS_TOKEN)
for name in "${required[@]}"; do
  [[ -n "${!name:-}" ]] || { echo "ERROR: $name is empty" >&2; exit 1; }
done
[[ -d "$WOW_CLIENT_PATH" ]] || { echo "ERROR: WOW_CLIENT_PATH is not a directory" >&2; exit 1; }
[[ -d "$WOW_CLIENT_PATH/Data" ]] || { echo "ERROR: WOW_CLIENT_PATH/Data is missing" >&2; exit 1; }
for mpq in common.MPQ expansion.MPQ lichking.MPQ patch.MPQ; do
  [[ -f "$WOW_CLIENT_PATH/Data/$mpq" ]] || { echo "ERROR: missing required client file: Data/$mpq" >&2; exit 1; }
done

tokens=("$SIDECAR_INTERNAL_TOKEN" "$RTS_INTERNAL_TOKEN" "$RTS_RUNTIME_TOKEN" "$RTS_OPS_TOKEN")
for token in "${tokens[@]}"; do
  [[ ${#token} -ge 32 ]] || { echo "ERROR: each bearer token must be at least 32 characters" >&2; exit 1; }
done
for ((i=0;i<${#tokens[@]};i++)); do
  for ((j=i+1;j<${#tokens[@]};j++)); do
    [[ "${tokens[$i]}" != "${tokens[$j]}" ]] || { echo "ERROR: bearer tokens must be distinct" >&2; exit 1; }
  done
done
[[ "${RTS_V2_ENABLED:-0}" == "0" || "${RTS_V2_ENABLED:-0}" == "1" ]] || {
  echo "ERROR: RTS_V2_ENABLED must be 0 or 1" >&2; exit 1;
}

for command in git docker openssl curl; do command -v "$command" >/dev/null || { echo "ERROR: missing command: $command" >&2; exit 1; }; done
docker compose version >/dev/null
echo "AI MMO install preflight passed. Secrets were not printed."

[[ "$mode" == "--run" ]] || exit 0
cd "$PROJECT_ROOT"
./scripts/setup-playerbots-runtime.sh
./scripts/extract-client.sh all
./scripts/bring-up.sh

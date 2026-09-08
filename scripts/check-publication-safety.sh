#!/usr/bin/env bash
# Source-only publication guard. Reports detector names and paths, never values.
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_ROOT"

failures=0
history_ref=""

if [[ "${1:-}" == "--history-ref" && -n "${2:-}" && -z "${3:-}" ]]; then
  history_ref="$2"
  git rev-parse --verify "${history_ref}^{commit}" >/dev/null 2>&1 || {
    echo "ERROR: not a commit or branch: $history_ref" >&2
    exit 2
  }
elif [[ $# -ne 0 ]]; then
  echo "Usage: $0 [--history-ref COMMIT_OR_BRANCH]" >&2
  exit 2
fi

report_matches() {
  local detector="$1" pattern="$2"
  local matches
  if [ -n "$history_ref" ]; then
    matches="$(git rev-list "$history_ref" | while IFS= read -r commit; do
      git grep -I -l -E "$pattern" "$commit" -- . 2>/dev/null || true
    done | sed -E 's/^[0-9a-f]+://' | sort -u)"
  else
    matches="$(git grep -I -l -E "$pattern" -- . 2>/dev/null || true)"
  fi
  # The scanner necessarily contains the detector expressions themselves.
  matches="$(printf '%s\n' "$matches" | grep -v '^scripts/check-publication-safety\.sh$' || true)"
  if [ -n "$matches" ]; then
    echo "FAIL [$detector]"
    printf '%s\n' "$matches" | sed 's/^/  /'
    failures=$((failures + 1))
  fi
}

if [ -n "$history_ref" ]; then
  tracked_paths="$(git ls-tree -r --name-only "$history_ref")"
else
  tracked_paths="$(git ls-files)"
fi
tracked_forbidden="$(printf '%s\n' "$tracked_paths" | grep -E -i '(^|/)(\.env($|\.)|Data/|WTF/|Cache/|client-data/|runtime-data/|backups/)|\.(mpq|dbc|db2|blp|m2|wmo|adt|wdt|map|vmtree|vmtile|mmap|mmtile|exe|dll|dmg|iso|pem|p12|pfx|sqlite3?|dump|sql\.gz|tar\.gz)$' | grep -v '^\.env\.example$' || true)"
if [ -n "$tracked_forbidden" ]; then
  echo "FAIL [forbidden-tracked-artifact]"
  printf '%s\n' "$tracked_forbidden" | sed 's/^/  /'
  failures=$((failures + 1))
fi

report_matches "private-key-material" 'BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY'
report_matches "credential-shape" '(sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,})'
report_matches "personal-absolute-path" '(/Users/[^/]+/|/home/[^/]+/|/Volumes/[^/]+/)'
report_matches "tailnet-address" '100\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}'

# Deployment labels are portability concerns, not leaked credentials. Enforce
# them on current source without invalidating deliberately retained history.
if [ -z "$history_ref" ]; then
  report_matches "operator-host-reference" '[Bb][Uu][Ii][Ll][Dd][Bb][Oo][Tt]([[:space:]_-]*[0-9]+)?'
  report_matches "private-network-address" '(^|[^0-9])(10\.[0-9]{1,3}|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9]{1,3}\.[0-9]{1,3}([^0-9]|$)'
fi

if { [ -n "$history_ref" ] && git cat-file -e "${history_ref}:.env" 2>/dev/null; } ||
   { [ -z "$history_ref" ] && git ls-files --error-unmatch .env >/dev/null 2>&1; }; then
  echo "FAIL [tracked-environment-file]"
  echo "  .env"
  failures=$((failures + 1))
fi

if [ "$failures" -ne 0 ]; then
  echo "Publication safety scan failed with $failures detector(s)." >&2
  exit 1
fi

if [ -n "$history_ref" ]; then
  echo "Publication history safety scan passed for $history_ref."
else
  echo "Publication safety scan passed."
fi

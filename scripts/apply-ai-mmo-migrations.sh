#!/usr/bin/env bash
# Apply AI MMO migrations exactly once, in filename order, with SHA-256 checksums.
# Existing pre-ledger installs must be audited and explicitly baselined once:
#   ./scripts/apply-ai-mmo-migrations.sh --baseline-through 017_soul_program.sql

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$PROJECT_ROOT/.env" ]; then
  # shellcheck disable=SC1091
  set -a; source "$PROJECT_ROOT/.env"; set +a
fi
SQL_DIR="$PROJECT_ROOT/sql/ai_mmo"
DB_CONTAINER="${DB_CONTAINER:-ac-pb-database}"
WORLDSERVER_CONTAINER="${WORLDSERVER_CONTAINER:-ac-pb-worldserver}"
MYSQL_ROOT_PW="${MYSQL_ROOT_PW:-${MYSQL_PASSWORD:-}}"
if [ -z "$MYSQL_ROOT_PW" ]; then
  echo "ERROR: set MYSQL_ROOT_PW or configure MYSQL_PASSWORD in .env." >&2
  exit 1
fi
BASELINE_THROUGH=""

usage() {
  echo "Usage: $0 [--baseline-through NNN_filename.sql]" >&2
}

while (($#)); do
  case "$1" in
    --baseline-through)
      [[ $# -ge 2 ]] || { usage; exit 2; }
      BASELINE_THROUGH="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      usage
      exit 2
      ;;
  esac
done

if ! docker ps --format '{{.Names}}' | grep -Fxq "$DB_CONTAINER"; then
  echo "ERROR: database container is not running: $DB_CONTAINER" >&2
  exit 1
fi

mysql_exec() {
  docker exec -e MYSQL_PWD="$MYSQL_ROOT_PW" -i "$DB_CONTAINER" \
    mysql --default-character-set=utf8mb4 --protocol=TCP -uroot --batch --skip-column-names "$@"
}

checksum_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

sql_quote() {
  printf '%s' "$1" | sed "s/'/''/g"
}

mysql_exec -e "CREATE DATABASE IF NOT EXISTS ai_mmo DEFAULT CHARACTER SET utf8mb4 DEFAULT COLLATE utf8mb4_unicode_ci;"
mysql_exec < "$SQL_DIR/018_schema_migrations.sql"

MIGRATIONS=()
while IFS= read -r migration; do
  MIGRATIONS+=("$migration")
done < <(find "$SQL_DIR" -maxdepth 1 -type f -name '[0-9][0-9][0-9]_*.sql' -print | LC_ALL=C sort)

if ((${#MIGRATIONS[@]} == 0)); then
  echo "ERROR: no migrations found in $SQL_DIR" >&2
  exit 1
fi

ledger_count="$(mysql_exec ai_mmo -e 'SELECT COUNT(*) FROM schema_migration;')"
legacy_count="$(mysql_exec -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='ai_mmo' AND table_name <> 'schema_migration';")"

if [[ "$ledger_count" == "0" && "$legacy_count" != "0" && -z "$BASELINE_THROUGH" ]]; then
  echo "ERROR: existing AI MMO schema has no migration ledger." >&2
  echo "Audit it, then rerun with --baseline-through 017_soul_program.sql (or the verified migration)." >&2
  exit 1
fi

if [[ -n "$BASELINE_THROUGH" ]]; then
  found_baseline=0
  for migration in "${MIGRATIONS[@]}"; do
    filename="$(basename "$migration")"
    checksum="$(checksum_file "$migration")"
    quoted_filename="$(sql_quote "$filename")"
    mysql_exec ai_mmo -e "INSERT INTO schema_migration (filename, checksum_sha256, execution_ms, applied_by) VALUES ('$quoted_filename','$checksum',0,'audited-baseline') ON DUPLICATE KEY UPDATE checksum_sha256=IF(checksum_sha256=VALUES(checksum_sha256),checksum_sha256,checksum_sha256);"
    if [[ "$filename" == "$BASELINE_THROUGH" ]]; then
      found_baseline=1
      break
    fi
  done
  if [[ "$found_baseline" != "1" ]]; then
    echo "ERROR: baseline migration not found: $BASELINE_THROUGH" >&2
    exit 1
  fi
fi

# Migration 019 rewrites character names and must never run underneath the
# worldserver's in-memory player/name caches. Idempotent ledger verification is
# still safe after 019 has already been recorded.
name_migration_recorded="$(mysql_exec ai_mmo -e \
  "SELECT COUNT(*) FROM schema_migration WHERE filename='019_playerbot_name_normalization.sql';")"
if [[ "$name_migration_recorded" == "0" ]] && \
   docker ps --format '{{.Names}}' | grep -Fxq "$WORLDSERVER_CONTAINER"; then
  echo "ERROR: stop $WORLDSERVER_CONTAINER before applying pending migration 019." >&2
  exit 1
fi

for migration in "${MIGRATIONS[@]}"; do
  filename="$(basename "$migration")"
  checksum="$(checksum_file "$migration")"
  quoted_filename="$(sql_quote "$filename")"
  recorded="$(mysql_exec ai_mmo -e "SELECT checksum_sha256 FROM schema_migration WHERE filename='$quoted_filename' LIMIT 1;")"

  if [[ -n "$recorded" ]]; then
    if [[ "$recorded" != "$checksum" ]]; then
      echo "ERROR: checksum mismatch for $filename" >&2
      exit 1
    fi
    echo "SKIP  $filename"
    continue
  fi

  echo "APPLY $filename"
  started="$(date +%s)"
  mysql_exec ai_mmo < "$migration"
  elapsed_ms="$(( ($(date +%s) - started) * 1000 ))"
  mysql_exec ai_mmo -e "INSERT INTO schema_migration (filename, checksum_sha256, execution_ms) VALUES ('$quoted_filename','$checksum',$elapsed_ms);"
done

echo "OK: ${#MIGRATIONS[@]} ordered migrations verified."

#!/usr/bin/env bash
# Check or apply the offline mapped-Playerbot canonical-name backfill.

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$PROJECT_ROOT/.env" ]; then
  # shellcheck disable=SC1091
  set -a; source "$PROJECT_ROOT/.env"; set +a
fi
DB_CONTAINER="${DB_CONTAINER:-ac-pb-database}"
WORLDSERVER_CONTAINER="${WORLDSERVER_CONTAINER:-ac-pb-worldserver}"
MYSQL_ROOT_PW="${MYSQL_ROOT_PW:-${MYSQL_PASSWORD:-}}"
if [ -z "$MYSQL_ROOT_PW" ]; then
  echo "ERROR: set MYSQL_ROOT_PW or configure MYSQL_PASSWORD in .env." >&2
  exit 1
fi
MODE="${1:---check}"

if [[ "$MODE" != "--check" && "$MODE" != "--apply" ]]; then
  echo "Usage: $0 [--check|--apply]" >&2
  exit 2
fi
if ! docker ps --format '{{.Names}}' | grep -Fxq "$DB_CONTAINER"; then
  echo "ERROR: database container is not running: $DB_CONTAINER" >&2
  exit 1
fi

mysql_exec() {
  docker exec -e MYSQL_PWD="$MYSQL_ROOT_PW" -i "$DB_CONTAINER" \
    mysql --protocol=TCP -uroot --batch --skip-column-names "$@"
}

online_count="$(mysql_exec -e \
  "SELECT COUNT(*) FROM ai_mmo.soul_playerbot sp JOIN acore_characters.characters c ON c.guid=sp.character_guid WHERE c.online<>0;")"
noncanonical_count="$(mysql_exec -e \
  "SELECT COUNT(*) FROM ai_mmo.soul_playerbot sp JOIN acore_characters.characters c ON c.guid=sp.character_guid WHERE BINARY c.name<>BINARY CONCAT(UPPER(LEFT(c.name,1)),LOWER(SUBSTRING(c.name,2)));" )"

echo "mapped_online=$online_count"
echo "mapped_noncanonical=$noncanonical_count"
mysql_exec -e \
  "SELECT c.guid,c.name,CONCAT(UPPER(LEFT(c.name,1)),LOWER(SUBSTRING(c.name,2))) AS canonical_name,c.online FROM ai_mmo.soul_playerbot sp JOIN acore_characters.characters c ON c.guid=sp.character_guid ORDER BY c.guid;"

if [[ "$MODE" == "--check" ]]; then
  [[ "$online_count" == "0" && "$noncanonical_count" == "0" ]]
  exit
fi

if docker ps --format '{{.Names}}' | grep -Fxq "$WORLDSERVER_CONTAINER"; then
  echo "ERROR: stop $WORLDSERVER_CONTAINER before changing character names." >&2
  exit 1
fi
if [[ "$online_count" != "0" ]]; then
  echo "ERROR: $online_count mapped character(s) are still marked online." >&2
  exit 1
fi

mysql_exec < "$PROJECT_ROOT/sql/ai_mmo/019_playerbot_name_normalization.sql"

remaining="$(mysql_exec -e \
  "SELECT COUNT(*) FROM ai_mmo.soul_playerbot sp JOIN acore_characters.characters c ON c.guid=sp.character_guid WHERE c.online<>0 OR BINARY c.name<>BINARY CONCAT(UPPER(LEFT(c.name,1)),LOWER(SUBSTRING(c.name,2)));" )"
[[ "$remaining" == "0" ]] || {
  echo "ERROR: normalization postcondition failed ($remaining unsafe rows)." >&2
  exit 1
}
echo "OK: mapped Playerbot names are canonical and safe for a cold worldserver start."

#!/usr/bin/env bash
# Apply all ai_mmo schema migrations in order into the MySQL container.
#
# Idempotent-ish: re-running CREATE TABLE that already exists will error per
# file, but we keep going (|| true) so new migrations land. For a clean apply,
# point at a fresh DB.
#
# Usage:
#   ./scripts/apply-ai-mmo-sql.sh                      # defaults to the pb stack
#   DB_CONTAINER=ac-database ./scripts/apply-ai-mmo-sql.sh   # vanilla stack
#   MYSQL_ROOT_PW=<override> ./scripts/apply-ai-mmo-sql.sh
#
# Env:
#   DB_CONTAINER  MySQL container name      (default: ac-pb-database)
#   MYSQL_ROOT_PW optional root-password override; defaults to .env

set -uo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_ROOT"

if [ -f .env ]; then
  # shellcheck disable=SC1091
  set -a; source .env; set +a
fi

DB_CONTAINER="${DB_CONTAINER:-ac-pb-database}"
MYSQL_ROOT_PW="${MYSQL_ROOT_PW:-${MYSQL_PASSWORD:-}}"
if [ -z "$MYSQL_ROOT_PW" ]; then
  echo "ERROR: set MYSQL_ROOT_PW or configure MYSQL_PASSWORD in .env." >&2
  exit 1
fi
SQL_DIR="sql/ai_mmo"

if ! docker ps --format '{{.Names}}' | grep -qx "$DB_CONTAINER"; then
  echo "ERROR: container '$DB_CONTAINER' is not running." >&2
  echo "       Start the DB first, or set DB_CONTAINER=<name>." >&2
  exit 1
fi

echo "==> ensuring ai_mmo database exists on $DB_CONTAINER"
docker exec -e MYSQL_PWD="$MYSQL_ROOT_PW" -i "$DB_CONTAINER" mysql -uroot \
  -e "CREATE DATABASE IF NOT EXISTS ai_mmo;" || {
    echo "ERROR: could not reach MySQL on $DB_CONTAINER" >&2; exit 1; }

echo "==> applying $SQL_DIR/*.sql in order"
applied=0
for f in "$SQL_DIR"/[0-9]*.sql; do
  [ -f "$f" ] || continue
  echo "    -> $(basename "$f")"
  # Each migration begins with USE ai_mmo; cross-db statements are fine.
  if docker exec -e MYSQL_PWD="$MYSQL_ROOT_PW" -i "$DB_CONTAINER" mysql -uroot < "$f"; then
    applied=$((applied+1))
  else
    echo "       (warning: $(basename "$f") returned non-zero — may already be applied)"
  fi
done

echo "==> done. $applied file(s) applied without error."
echo "    Verify with an authenticated local MySQL client: SHOW TABLES;"
echo "    Expect soul, memory, insight, soul_playerbot, soul_goal, soul_program, ..."

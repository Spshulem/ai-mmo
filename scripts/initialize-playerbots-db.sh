#!/usr/bin/env bash
# Initialize the canonical AI MMO Playerbots databases without starting either
# game server. Existing tables are never replayed through Playerbots base SQL,
# because those upstream files contain DROP TABLE statements.

set -euo pipefail
export LC_ALL=C

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ ! -f "$PROJECT_ROOT/.env" ]; then
  echo "ERROR: .env is missing. Copy .env.example and configure it first." >&2
  exit 1
fi
# shellcheck disable=SC1091
set -a; source "$PROJECT_ROOT/.env"; set +a
STACK_DIR="${STACK_DIR:-$PROJECT_ROOT/azerothcore}"
COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-aimmopb}"
DB_SERVICE="ac-database"
DB_IMPORT_SERVICE="ac-db-import"
DB_CONTAINER="ac-pb-database"
PLAYERBOTS_DB="acore_playerbots"
MARKER_TABLE="_ai_mmo_bootstrap"
MODE="apply"

MYSQL_ROOT_PW="${MYSQL_ROOT_PW:-${DOCKER_DB_ROOT_PASSWORD:-${MYSQL_PASSWORD:-}}}"
if [ -z "$MYSQL_ROOT_PW" ]; then
  echo "ERROR: MYSQL_PASSWORD must be set in .env." >&2
  exit 1
fi
if [ -n "${DOCKER_DB_ROOT_PASSWORD:-}" ] && [ -n "${MYSQL_ROOT_PW:-}" ] && \
   [ "$DOCKER_DB_ROOT_PASSWORD" != "$MYSQL_ROOT_PW" ]; then
  echo "ERROR: MYSQL_ROOT_PW and DOCKER_DB_ROOT_PASSWORD disagree." >&2
  exit 1
fi
export DOCKER_DB_ROOT_PASSWORD="${DOCKER_DB_ROOT_PASSWORD:-$MYSQL_ROOT_PW}"

usage() {
  cat <<'EOF'
Usage: ./scripts/initialize-playerbots-db.sh [--apply | --status | --dry-run]

  --apply     Start only the database service and initialize missing schemas
              (default). Never starts authserver or worldserver.
  --status    Read-only inspection of an already-running database container.
  --dry-run   Validate the local layout and print the initialization plan.

Environment:
  STACK_DIR                 AzerothCore runtime directory (default: ./azerothcore)
  COMPOSE_PROJECT_NAME      Compose project (default: aimmopb)
  MYSQL_ROOT_PW             Optional override; defaults to MYSQL_PASSWORD from .env
  DOCKER_DB_ROOT_PASSWORD   Must match MYSQL_ROOT_PW when both are set
EOF
}

case "${1:-}" in
  ""|--apply) MODE="apply" ;;
  --status) MODE="status" ;;
  --dry-run) MODE="dry-run" ;;
  -h|--help) usage; exit 0 ;;
  *) echo "ERROR: unknown argument: $1" >&2; usage >&2; exit 2 ;;
esac

die() {
  echo "ERROR: $*" >&2
  exit 1
}

compose() {
  (cd "$STACK_DIR" && docker compose --env-file "$PROJECT_ROOT/.env" -p "$COMPOSE_PROJECT_NAME" "$@")
}

require_layout() {
  [ -f "$STACK_DIR/docker-compose.yml" ] || \
    die "missing $STACK_DIR/docker-compose.yml"
  [ -d "$STACK_DIR/modules/mod-playerbots/data/sql" ] || \
    die "missing mod-playerbots SQL under $STACK_DIR/modules/mod-playerbots"
  [ -x "$PROJECT_ROOT/scripts/apply-ai-mmo-migrations.sh" ] || \
    die "missing executable scripts/apply-ai-mmo-migrations.sh"

  local dir
  for dir in \
    "$STACK_DIR/modules/mod-playerbots/data/sql/world/base" \
    "$STACK_DIR/modules/mod-playerbots/data/sql/world/updates" \
    "$STACK_DIR/modules/mod-playerbots/data/sql/characters/base" \
    "$STACK_DIR/modules/mod-playerbots/data/sql/characters/updates" \
    "$STACK_DIR/modules/mod-playerbots/data/sql/playerbots/base" \
    "$STACK_DIR/modules/mod-playerbots/data/sql/playerbots/updates"
  do
    [ -d "$dir" ] || die "missing SQL directory: $dir"
  done
}

require_docker() {
  command -v docker >/dev/null 2>&1 || die "docker is not installed"
  docker info >/dev/null 2>&1 || die "Docker daemon is not running"
  compose config --quiet
}

container_running() {
  [ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER" 2>/dev/null || true)" = "true" ]
}

mysql_server_query() {
  docker exec -e MYSQL_PWD="$MYSQL_ROOT_PW" "$DB_CONTAINER" \
    mysql --default-character-set=utf8mb4 -uroot --batch --skip-column-names --execute="$1"
}

mysql_db_query() {
  local db="$1" sql="$2"
  docker exec -e MYSQL_PWD="$MYSQL_ROOT_PW" "$DB_CONTAINER" \
    mysql --default-character-set=utf8mb4 -uroot --batch --skip-column-names --database="$db" --execute="$sql"
}

wait_for_database() {
  local attempt
  echo "==> waiting for $DB_CONTAINER/MySQL"
  for attempt in $(seq 1 60); do
    if docker exec -e MYSQL_PWD="$MYSQL_ROOT_PW" "$DB_CONTAINER" \
      mysqladmin ping -uroot --silent >/dev/null 2>&1; then
      echo "    MySQL is ready"
      return
    fi
    sleep 2
  done
  die "MySQL did not become ready within 120 seconds"
}

database_exists() {
  [ "$(mysql_server_query "SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name = '$1';")" = "1" ]
}

table_exists() {
  local db="$1" table="$2"
  [ "$(mysql_server_query "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$db' AND table_name = '$table';")" = "1" ]
}

column_exists() {
  local db="$1" table="$2" column="$3"
  [ "$(mysql_server_query "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = '$db' AND table_name = '$table' AND column_name = '$column';")" = "1" ]
}

database_table_count() {
  mysql_server_query "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$1';"
}

count_expected_tables() {
  local db="$1"
  shift
  local sql="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$db' AND table_name IN ("
  local separator="" table
  for table in "$@"; do
    sql="${sql}${separator}'${table}'"
    separator=","
  done
  sql="${sql});"
  mysql_server_query "$sql"
}

sha1_file() {
  shasum -a 1 "$1" | awk '{ print toupper($1) }'
}

tracked_file_matches() {
  local db="$1" file="$2" state="$3" name hash
  name="$(basename "$file")"
  hash="$(sha1_file "$file")"
  [ "$(mysql_db_query "$db" "SELECT COUNT(*) FROM updates WHERE name = '$name' AND hash = '$hash' AND state = '$state';")" = "1" ]
}

all_files_tracked() {
  local db="$1" state="$2"
  shift 2
  local dir file
  for dir in "$@"; do
    for file in "$dir"/*.sql; do
      [ -f "$file" ] || continue
      tracked_file_matches "$db" "$file" "$state" || return 1
    done
  done
}

record_file() {
  local db="$1" file="$2" state="$3" name hash
  name="$(basename "$file")"
  hash="$(sha1_file "$file")"
  mysql_db_query "$db" \
    "INSERT INTO updates (name, hash, state, speed) VALUES ('$name', '$hash', '$state', 0);" \
    >/dev/null
}

require_tracking_names_available() {
  local db="$1"
  shift
  local dir file name
  table_exists "$db" updates || \
    die "$db.updates is missing; refusing to begin a tracked module import"
  for dir in "$@"; do
    for file in "$dir"/*.sql; do
      [ -f "$file" ] || continue
      name="$(basename "$file")"
      [ "$(mysql_db_query "$db" "SELECT COUNT(*) FROM updates WHERE name = '$name';")" = "0" ] || \
        die "$db.updates already contains $name while module tables are absent; refusing a destructive replay"
    done
  done
}

import_directory() {
  local db="$1" dir="$2" state="$3" record="$4" file
  for file in "$dir"/*.sql; do
    [ -f "$file" ] || continue
    echo "    -> $db/$(basename "$file")"
    docker exec -i -e MYSQL_PWD="$MYSQL_ROOT_PW" "$DB_CONTAINER" \
      mysql --default-character-set=utf8mb4 -uroot --database="$db" < "$file"
    if [ "$record" = "yes" ]; then
      record_file "$db" "$file" "$state"
    fi
  done
}

ensure_marker_table() {
  mysql_db_query "$1" "
    CREATE TABLE IF NOT EXISTS $MARKER_TABLE (
      component VARCHAR(64) NOT NULL PRIMARY KEY,
      module_ref VARCHAR(64) NOT NULL,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;" >/dev/null
}

marker_ref() {
  local db="$1" component="$2"
  if ! table_exists "$db" "$MARKER_TABLE"; then
    return 0
  fi
  mysql_db_query "$db" \
    "SELECT module_ref FROM $MARKER_TABLE WHERE component = '$component' LIMIT 1;"
}

mark_component() {
  local db="$1" component="$2" ref="$3"
  ensure_marker_table "$db"
  mysql_db_query "$db" \
    "INSERT INTO $MARKER_TABLE (component, module_ref) VALUES ('$component', '$ref');" \
    >/dev/null
}

core_status() {
  local db="$1" sentinel="$2" tables
  if ! database_exists "$db"; then
    echo "    $db: absent"
    return 2
  fi
  tables="$(database_table_count "$db")"
  if [ "$tables" = "0" ]; then
    echo "    $db: empty"
    return 2
  fi
  if ! table_exists "$db" "$sentinel"; then
    echo "    $db: partial/unknown ($tables tables; missing $sentinel)"
    return 1
  fi
  echo "    $db: ready ($tables tables)"
  return 0
}

ensure_core_databases() {
  local needs_import=0 result
  echo "==> inspecting AzerothCore schemas"
  for pair in "acore_auth:account" "acore_characters:characters" "acore_world:creature_template"; do
    local db="${pair%%:*}" sentinel="${pair#*:}"
    if core_status "$db" "$sentinel"; then
      continue
    else
      result=$?
    fi
    if [ "$result" = "1" ]; then
      die "$db contains data but lacks core sentinel $sentinel; refusing a base import"
    fi
    needs_import=1
  done

  if [ "$needs_import" = "1" ]; then
    echo "==> importing/updating core schemas with $DB_IMPORT_SERVICE"
    echo "    (this service does not start authserver or worldserver)"
    compose run --rm --no-deps --build -T \
      -e AC_DISABLE_INTERACTIVE=1 "$DB_IMPORT_SERVICE"
  else
    echo "==> core schemas already present; base import not needed"
  fi

  for pair in "acore_auth:account" "acore_characters:characters" "acore_world:creature_template"; do
    local db="${pair%%:*}" sentinel="${pair#*:}"
    database_exists "$db" && table_exists "$db" "$sentinel" || \
      die "core initialization did not produce $db.$sentinel"
  done
}

ensure_component() {
  local db="$1" component="$2" base_dir="$3" updates_dir="$4" state="$5" track_base="$6" ref="$7"
  shift 7
  local expected=("$@")
  local present total existing_ref other_tables
  total="${#expected[@]}"
  present="$(count_expected_tables "$db" "${expected[@]}")"
  existing_ref="$(marker_ref "$db" "$component")"

  echo "==> $component: $present/$total expected tables present"
  if [ -n "$existing_ref" ]; then
    [ "$existing_ref" = "$ref" ] || \
      die "$component was initialized from $existing_ref, not pinned ref $ref"
    [ "$present" = "$total" ] || \
      die "$component marker exists but required tables are missing"
    if [ "$track_base" = "yes" ]; then
      all_files_tracked "$db" "$state" "$base_dir" "$updates_dir" || \
        die "$component marker exists but its SQL tracking records are incomplete or stale"
    else
      all_files_tracked "$db" "$state" "$updates_dir" || \
        die "$component marker exists but its update tracking records are incomplete or stale"
    fi
    echo "    already initialized at $ref"
    return
  fi

  if [ "$present" = "$total" ]; then
    if [ "$track_base" = "yes" ]; then
      all_files_tracked "$db" "$state" "$base_dir" "$updates_dir" || \
        die "$component tables exist without complete pinned SQL tracking; refusing to replay destructive base SQL"
    else
      all_files_tracked "$db" "$state" "$updates_dir" || \
        die "$component tables exist without complete pinned update tracking; refusing to replay destructive base SQL"
    fi
    mark_component "$db" "$component" "$ref"
    echo "    adopted verified existing schema at $ref"
    return
  fi

  [ "$present" = "0" ] || \
    die "$component is partially initialized ($present/$total tables); refusing to drop or overwrite recovered data"

  if [ "$db" = "$PLAYERBOTS_DB" ]; then
    other_tables="$(database_table_count "$db")"
    [ "$other_tables" = "0" ] || \
      die "$PLAYERBOTS_DB contains unknown tables; refusing to initialize over them"
  fi

  if [ "$track_base" = "yes" ]; then
    require_tracking_names_available "$db" "$base_dir" "$updates_dir"
  fi

  echo "    importing base SQL in lexical order"
  import_directory "$db" "$base_dir" "$state" "$track_base"
  echo "    importing update SQL in lexical order"
  import_directory "$db" "$updates_dir" "$state" "yes"

  present="$(count_expected_tables "$db" "${expected[@]}")"
  [ "$present" = "$total" ] || \
    die "$component import completed without all expected tables ($present/$total)"
  mark_component "$db" "$component" "$ref"
  echo "    initialized at $ref"
}

ai_mmo_ready() {
  database_exists ai_mmo || return 1
  column_exists ai_mmo soul is_adventurer || return 1
  column_exists ai_mmo memory embedding || return 1
  column_exists ai_mmo insight embedding || return 1
  column_exists ai_mmo rts_building level || return 1
  column_exists ai_mmo soul_program program_json || return 1
  table_exists ai_mmo soul_playerbot || return 1
  table_exists ai_mmo soul_goal || return 1
  table_exists ai_mmo schema_migration || return 1
  table_exists ai_mmo soul_activity_event || return 1
  table_exists ai_mmo demo_acceptance_evidence || return 1
  table_exists ai_mmo soul_player_profile || return 1
  table_exists ai_mmo soul_population_state || return 1
  table_exists ai_mmo soul_public_chat_state || return 1
  table_exists ai_mmo soul_public_chat_delivery || return 1
  table_exists ai_mmo soul_public_chat_message || return 1
  table_exists ai_mmo model_budget_daily || return 1
  table_exists ai_mmo soul_activity_execution_lease || return 1
  [ "$(mysql_db_query ai_mmo "SELECT COUNT(*) FROM schema_migration WHERE filename = '024_population_scale_budget.sql';")" = "1" ] || return 1
  [ "$(mysql_db_query ai_mmo "SELECT COUNT(*) FROM schema_migration WHERE filename = '026_soul_duel_commitments.sql';")" = "1" ] || return 1
  [ "$(mysql_db_query ai_mmo "SELECT COUNT(*) FROM schema_migration WHERE filename = '041_continuous_soul_execution_leases.sql';")" = "1" ] || return 1
  [ "$(mysql_db_query ai_mmo "SELECT COUNT(*) FROM schema_migration WHERE filename = '042_continuous_soul_runtime_indexes.sql';")" = "1" ] || return 1
}

ensure_ai_mmo() {
  echo "==> applying/verifying ordered ai_mmo migrations"
  DB_CONTAINER="$DB_CONTAINER" MYSQL_ROOT_PW="$MYSQL_ROOT_PW" \
    "$PROJECT_ROOT/scripts/apply-ai-mmo-migrations.sh"
  ai_mmo_ready || die "ordered migration runner returned without the required AI MMO schema"
}

print_dry_run() {
  cat <<EOF
Dry run: no containers or databases will be changed.

Validated local inputs:
  stack:          $STACK_DIR
  compose project: $COMPOSE_PROJECT_NAME
  DB service:     $DB_SERVICE
  DB container:   $DB_CONTAINER

Apply plan:
  1. Start only Compose service $DB_SERVICE and wait for MySQL.
  2. Inspect acore_auth, acore_characters, and acore_world. Run the
     one-shot $DB_IMPORT_SERVICE service only for absent/empty core schemas.
  3. Verify or import mod-playerbots world and characters SQL in lexical order.
  4. Create/verify canonical database $PLAYERBOTS_DB and import its base and
     update SQL in lexical order.
  5. Apply and checksum-verify sql/ai_mmo migrations via
     scripts/apply-ai-mmo-migrations.sh.

Any partial Playerbots schema, stale SQL hash, or mismatched marker causes a
hard stop. Authserver and worldserver are never started by this helper.
EOF
}

print_status() {
  local failed=0 ref
  echo "==> core database status"
  for pair in "acore_auth:account" "acore_characters:characters" "acore_world:creature_template"; do
    local db="${pair%%:*}" sentinel="${pair#*:}"
    core_status "$db" "$sentinel" || failed=1
  done

  ref="$(git -C "$STACK_DIR/modules/mod-playerbots" rev-parse HEAD)"
  echo "==> Playerbots status (pinned module ref $ref)"
  for spec in \
    "acore_world:mod-playerbots-world:charsections_dbc,emotetextsound_dbc,playerbots_rpg_races" \
    "acore_characters:mod-playerbots-characters:playerbots_arena_team_names,playerbots_guild_names,playerbots_names" \
    "$PLAYERBOTS_DB:mod-playerbots-playerbots:ai_playerbot_texts,updates,updates_include,version_db_playerbots,playerbots_random_bots,playerbots_travelnode,playerbots_weightscales"
  do
    local db="${spec%%:*}" rest="${spec#*:}" component="${rest%%:*}" csv="${rest#*:}"
    if ! database_exists "$db"; then
      echo "    $component: database absent"
      failed=1
      continue
    fi
    local old_ifs="$IFS"
    IFS=',' read -r -a tables <<< "$csv"
    IFS="$old_ifs"
    local count marker
    count="$(count_expected_tables "$db" "${tables[@]}")"
    marker="$(marker_ref "$db" "$component")"
    echo "    $component: $count/${#tables[@]} sentinels; marker=${marker:-absent}"
    [ "$count" = "${#tables[@]}" ] && [ "$marker" = "$ref" ] || failed=1
  done

  if ai_mmo_ready; then
    echo "    ai_mmo: latest required schema shape present"
  else
    echo "    ai_mmo: absent or incomplete"
    failed=1
  fi
  return "$failed"
}

main() {
  require_layout
  command -v shasum >/dev/null 2>&1 || die "shasum is required"

  if [ "$MODE" = "dry-run" ]; then
    command -v docker >/dev/null 2>&1 || die "docker is not installed"
    print_dry_run
    return
  fi

  require_docker
  if [ "$MODE" = "status" ]; then
    container_running || die "$DB_CONTAINER is not running; status mode does not start it"
    wait_for_database
    print_status
    return
  fi

  echo "==> starting database only (project=$COMPOSE_PROJECT_NAME, service=$DB_SERVICE)"
  compose up -d "$DB_SERVICE"
  wait_for_database
  ensure_core_databases

  local module_root="$STACK_DIR/modules/mod-playerbots"
  local module_ref
  module_ref="$(git -C "$module_root" rev-parse HEAD)"

  ensure_component \
    acore_world mod-playerbots-world \
    "$module_root/data/sql/world/base" "$module_root/data/sql/world/updates" \
    MODULE yes "$module_ref" \
    charsections_dbc emotetextsound_dbc playerbots_rpg_races

  ensure_component \
    acore_characters mod-playerbots-characters \
    "$module_root/data/sql/characters/base" "$module_root/data/sql/characters/updates" \
    MODULE yes "$module_ref" \
    playerbots_arena_team_names playerbots_guild_names playerbots_names

  mysql_server_query \
    "CREATE DATABASE IF NOT EXISTS $PLAYERBOTS_DB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;" \
    >/dev/null
  ensure_component \
    "$PLAYERBOTS_DB" mod-playerbots-playerbots \
    "$module_root/data/sql/playerbots/base" "$module_root/data/sql/playerbots/updates" \
    RELEASED no "$module_ref" \
    ai_playerbot_texts ai_playerbot_texts_chance updates updates_include version_db_playerbots \
    playerbots_account_keys playerbots_account_links playerbots_account_type \
    playerbots_custom_strategy playerbots_db_store playerbots_dungeon_suggestion_abbrevation \
    playerbots_dungeon_suggestion_definition playerbots_dungeon_suggestion_strategy \
    playerbots_enchants playerbots_equip_cache playerbots_guild_tasks playerbots_item_info_cache \
    playerbots_preferred_mounts playerbots_random_bots playerbots_rarity_cache \
    playerbots_rnditem_cache playerbots_speech playerbots_speech_probability \
    playerbots_tele_cache playerbots_travelnode playerbots_travelnode_link \
    playerbots_travelnode_path playerbots_weightscale_data playerbots_weightscales

  ensure_ai_mmo
  echo "==> database initialization complete; authserver and worldserver were not started"
}

main

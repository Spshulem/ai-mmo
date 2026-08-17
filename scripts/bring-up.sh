#!/usr/bin/env bash
# Guarded end-to-end bring-up for the canonical AI MMO Playerbots stack.
# Paid soul/program generation stays explicit: this script stops with the
# exact containerized command when generated data is missing.

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB_CONTAINER="ac-pb-database"
if [ ! -f "$PROJECT_ROOT/.env" ]; then
  echo "ERROR: .env is missing. Copy .env.example and configure it first." >&2
  exit 1
fi

# shellcheck disable=SC1091
set -a; source "$PROJECT_ROOT/.env"; set +a
MYSQL_ROOT_PW="${MYSQL_PASSWORD:?MYSQL_PASSWORD must be set in .env}"

cd "$PROJECT_ROOT"

command -v docker >/dev/null 2>&1 || {
  echo "ERROR: docker is not installed." >&2
  exit 1
}

compose() {
  docker compose --env-file "$PROJECT_ROOT/.env" -p aimmopb \
    -f "$PROJECT_ROOT/azerothcore/docker-compose.yml" \
    -f "$PROJECT_ROOT/azerothcore/docker-compose.override.yml" "$@"
}

for directory in dbc maps vmaps mmaps; do
  if [ ! -d "$PROJECT_ROOT/client-data/$directory" ] ||
     [ -z "$(find "$PROJECT_ROOT/client-data/$directory" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
    echo "ERROR: client-data/$directory is missing or empty." >&2
    echo "       Restore/extract client data before building the worldserver." >&2
    exit 1
  fi
done

echo "==> validating the pinned Playerbots runtime"
./scripts/setup-playerbots-runtime.sh

echo "==> initializing database schemas (auth/world are not started yet)"
./scripts/initialize-playerbots-db.sh --apply

mysql_value() {
  local sql="$1"
  docker exec -e MYSQL_PWD="$MYSQL_ROOT_PW" "$DB_CONTAINER" \
    mysql -uroot --batch --skip-column-names --database=ai_mmo --execute="$sql"
}

souls="$(mysql_value 'SELECT COUNT(*) FROM soul;')"
if [ "$souls" = "0" ]; then
  cat >&2 <<EOF
STOP: the historical 99-soul database was not recoverable and this new schema
has no souls. Generate and review a replacement cohort explicitly (paid model
calls), persist it, then rerun this script:

  mkdir -p "$PROJECT_ROOT/runtime-data"
  "$PROJECT_ROOT/scripts/compose.sh" run --rm --build ai-mmo-sidecar bun run scripts/generate-souls.ts \
    --zone Goldshire --count 99 --out /runtime-data/souls-goldshire.json
  "$PROJECT_ROOT/scripts/compose.sh" run --rm ai-mmo-sidecar bun run scripts/persist-souls.ts \
    /runtime-data/souls-goldshire.json
EOF
  exit 2
fi

echo "==> materializing the mapped adventurer cohort from $souls souls"
compose run --rm ai-mmo-sidecar bun run scripts/materialize-adventurers.ts --dry-run
compose run --rm ai-mmo-sidecar bun run scripts/materialize-adventurers.ts

mappings="$(mysql_value 'SELECT COUNT(*) FROM soul_playerbot;')"
programs="$(mysql_value 'SELECT COUNT(*) FROM soul_program;')"
if [ "$mappings" = "0" ]; then
  echo "ERROR: no soul_playerbot mappings were produced." >&2
  exit 1
fi
if [ "$programs" -lt "$mappings" ]; then
  cat >&2 <<EOF
STOP: $programs/$mappings mapped souls have compiled behavior programs.
Start the persistent sidecar, precompile the missing programs, then rerun:

  "$PROJECT_ROOT/scripts/compose.sh" up -d --build ac-database ai-mmo-sidecar
  "$PROJECT_ROOT/scripts/compose.sh" run --rm --no-deps ai-mmo-sidecar bun run compile:playerbots
EOF
  exit 2
fi

echo "==> building and starting the complete persistent stack"
./scripts/up.sh

echo "==> canonical stack status"
compose ps

cat <<EOF

AI MMO Playerbots and its sidecar are running from $PROJECT_ROOT.
Set the client realmlist to this host on port 3725 and complete the in-game
checklist in docs/playerbots-consolidation-runbook.md.
EOF

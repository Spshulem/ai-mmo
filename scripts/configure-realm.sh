#!/usr/bin/env bash
# Point AzerothCore's realm handoff at a Tailscale/LAN-reachable world port.
set -euo pipefail

ADDRESS="${1:-}"
WORLD_PORT="${2:-${AIMMO_WORLD_PORT:-8086}}"
DB_CONTAINER="ac-pb-database"
PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ ! -f "$PROJECT_ROOT/.env" ]; then
  echo "ERROR: .env is missing. Copy .env.example and configure it first." >&2
  exit 1
fi
# shellcheck disable=SC1091
set -a; source "$PROJECT_ROOT/.env"; set +a
MYSQL_ROOT_PW="${MYSQL_PASSWORD:?MYSQL_PASSWORD must be set in .env}"

if [[ ! "$ADDRESS" =~ ^[A-Za-z0-9._:-]+$ ]]; then
  echo "usage: $0 <realm-address> [world-port]" >&2
  exit 2
fi
if [[ ! "$WORLD_PORT" =~ ^[0-9]+$ ]] || (( WORLD_PORT < 1 || WORLD_PORT > 65535 )); then
  echo "ERROR: world-port must be between 1 and 65535." >&2
  exit 2
fi

docker exec -e MYSQL_PWD="$MYSQL_ROOT_PW" "$DB_CONTAINER" \
  mysql -uroot --database=acore_auth --execute="
    UPDATE realmlist
    SET name = 'AI MMO',
        address = '$ADDRESS',
        localAddress = '127.0.0.1',
        localSubnetMask = '255.255.255.0',
        port = $WORLD_PORT
    WHERE id = 1;"

echo "Realm 1 now hands clients to $ADDRESS:$WORLD_PORT."

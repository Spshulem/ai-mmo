#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Container entrypoint for WoW Forever (TrinityCore Classic 1.60 + PlayerbotV2 + AiSoulBridge).
set -euo pipefail

ROOT="/opt/trinitycore"
ETC="$ROOT/etc"
CONF_D="$ETC/worldserver.conf.d"
CERTS="$ROOT/certs"
OVERRIDES="$ROOT/overrides"
SRC_DIR="/src/TrinityCore"

: "${DB_HOST:=forever-mysql}"
: "${DB_PORT:=3306}"
: "${DB_USER:=trinity}"
: "${DB_PASSWORD:?DB_PASSWORD must be set}"
: "${PUBLIC_ADDRESS:=127.0.0.1}"
: "${REALM_LOCAL_ADDRESS:=127.0.0.1}"
: "${REALM_LOCAL_SUBNET_MASK:=255.255.255.0}"
: "${REALM_NAME:=Forever Soul}"
: "${REALM_ID:=70}"
: "${LOGIN_HOSTNAME:=trinity.actual.battle.net}"

setkey() {
  local file="$1" tmp
  tmp="$(mktemp)"
  K="$2" V="$3" awk '
    BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"]; found = 0 }
    index($0, k) == 1 && substr($0, length(k) + 1) ~ /^[ \t]*=/ { print k " = " v; found = 1; next }
    { print }
    END { if (!found) { print ""; print k " = " v } }
  ' "$file" > "$tmp"
  cat "$tmp" > "$file"
  rm -f "$tmp"
}

apply_overrides() {
  local file="$1" src="$OVERRIDES/$2.conf" line key value
  [ -f "$src" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    key="$(echo "${line%%=*}" | xargs)"
    value="$(echo "${line#*=}" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')"
    setkey "$file" "$key" "$value"
  done < "$src"
}

db_info() { echo "\"${DB_HOST};${DB_PORT};${DB_USER};${DB_PASSWORD};$1\""; }

mysql_q() {
  MYSQL_PWD="$DB_PASSWORD" mysql -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" -N -B -e "$1"
}

wait_for_mysql() {
  echo "[forever-entrypoint] waiting for MySQL at ${DB_HOST}:${DB_PORT}..."
  until mysql_q "SELECT 1" >/dev/null 2>&1; do
    sleep 2
  done
}

ensure_playerbot_shared_db() {
  local shared_schema="${PLAYERBOT_SHARED_DB:-playerbot}"
  local table_count
  table_count="$(mysql_q "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='${shared_schema}'" 2>/dev/null || echo 0)"
  if [ "${table_count:-0}" -gt 0 ]; then
    return 0
  fi
  echo "[forever-entrypoint] seeding ${shared_schema} from sql/playerbot_shared/..."
  MYSQL_PWD="$DB_PASSWORD" mysql -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" < "$SRC_DIR/sql/playerbot_shared/playerbot_shared_schema.sql"
  MYSQL_PWD="$DB_PASSWORD" mysql -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" "$shared_schema" < "$SRC_DIR/sql/playerbot_shared/playerbot_shared_data.sql"
}

dbc_locale() {
  local name="${DBC_LOCALE:-}" i
  local -a names=(enUS koKR frFR deDE zhCN zhTW esES esMX ruRU none ptBR itIT)
  if [ -z "$name" ]; then
    if [ -d "$ROOT/data/dbc/enUS" ]; then
      name=enUS
    else
      name="$(ls "$ROOT/data/dbc" 2>/dev/null | head -n1 || true)"
    fi
  fi
  for i in "${!names[@]}"; do
    [ "${names[$i]}" = "$name" ] && { echo "$i"; return; }
  done
  echo 0
}

configure_worldserver() {
  local f="$ETC/worldserver.conf"
  cp "$ETC/worldserver.conf.dist" "$f"
  setkey "$f" LoginDatabaseInfo     "$(db_info auth)"
  setkey "$f" WorldDatabaseInfo     "$(db_info world)"
  setkey "$f" CharacterDatabaseInfo "$(db_info characters)"
  setkey "$f" HotfixDatabaseInfo    "$(db_info hotfixes)"
  setkey "$f" RealmID               "${REALM_ID}"
  setkey "$f" Expansion             0
  setkey "$f" BindIP                '"0.0.0.0"'
  setkey "$f" DataDir               "\"$ROOT/data\""
  setkey "$f" LogsDir               "\"$ROOT/logs\""
  setkey "$f" SourceDirectory       "\"$SRC_DIR\""
  setkey "$f" MySQLExecutable       '"/usr/bin/mysql"'
  setkey "$f" Network.SkipBuildAuthKeyCheck 1
  setkey "$f" Network.EnterEncryptedModeRegionGroup 8
  setkey "$f" Realm.CfgContentSetID 137
  setkey "$f" Realm.SuperDistrictID 2
  setkey "$f" Updates.EnableDatabases 15
  setkey "$f" Updates.AutoSetup 1
  setkey "$f" DBC.Locale "$(dbc_locale)"
  setkey "$f" mmap.enablePathFinding "${MMAP_PATHFINDING:-0}"
  setkey "$f" Logger.sql.sql "5,DBErrors"
  setkey "$f" Ra.Enable 0
  setkey "$f" SOAP.Enabled "${SOAP_ENABLED:-0}"
  setkey "$f" Classic.GuildFinder 1
  setkey "$f" Classic.Shop.Enabled 1
  setkey "$f" AccountInstancesPerHour 5
  setkey "$f" PlayerSave.Stats.MinLevel 1
  # Warsong PvP (F18): the soul's match completion is read from pvpstats_battlegrounds / pvpstats_players.
  setkey "$f" Battleground.StoreStatistics.Enable 1

  mkdir -p "$CONF_D"
  if [ ! -f "$CONF_D/playerbot.conf" ] && [ -f "$CONF_D/playerbot.conf.dist" ]; then
    cp "$CONF_D/playerbot.conf.dist" "$CONF_D/playerbot.conf"
  fi
  if [ ! -f "$CONF_D/zz-ai-soul-bridge.conf" ] && [ -f "$CONF_D/ai_soul_bridge.conf.dist" ]; then
    cp "$CONF_D/ai_soul_bridge.conf.dist" "$CONF_D/zz-ai-soul-bridge.conf"
  fi

  apply_overrides "$f" worldserver
}

configure_bnetserver() {
  local f="$ETC/bnetserver.conf"
  cp "$ETC/bnetserver.conf.dist" "$f"
  setkey "$f" LoginDatabaseInfo        "$(db_info auth)"
  setkey "$f" BindIP                   '"0.0.0.0"'
  setkey "$f" LoginREST.ExternalAddress "$LOGIN_HOSTNAME"
  setkey "$f" LoginREST.LocalAddress    "$LOGIN_HOSTNAME"
  setkey "$f" CertificatesFile         "\"$CERTS/${FOREVER_CERT_FILE:-forever.cert.pem}\""
  setkey "$f" PrivateKeyFile           "\"$CERTS/${FOREVER_KEY_FILE:-forever.key.pem}\""
  setkey "$f" LogsDir                  "\"$ROOT/logs\""
  setkey "$f" Realm.CfgContentSetID    137
  setkey "$f" Realm.SuperDistrictID    2
  apply_overrides "$f" bnetserver
}

check_data() {
  local missing=0 d
  for d in dbc maps vmaps; do
    [ -d "$ROOT/data/$d" ] || { echo "[forever-entrypoint] ERROR: $ROOT/data/$d is missing" >&2; missing=1; }
  done
  if [ "$missing" = 1 ]; then
    echo "[forever-entrypoint] Extract dbc, gt, maps, and vmaps from a Classic 1.60 client into FOREVER_DATA_DIR." >&2
    exit 1
  fi
}

update_realmlist_async() {
  (
    until [ "$(mysql_q "SELECT COUNT(*) FROM auth.realmlist WHERE id=${REALM_ID}" 2>/dev/null || echo 0)" = "1" ]; do
      sleep 5
    done
    mysql_q "UPDATE auth.realmlist SET name='${REALM_NAME//\'/\'\'}', address='${PUBLIC_ADDRESS}', localAddress='${REALM_LOCAL_ADDRESS}', localSubnetMask='${REALM_LOCAL_SUBNET_MASK}' WHERE id=${REALM_ID}"
  ) &
}

OVERRIDE_SQL="$SRC_DIR/sql/custom/auth/2099_12_31_99_auth_client_build_override.sql"
write_client_build_override() {
  if [ -z "${CLIENT_BUILD:-}" ]; then
    rm -f "$OVERRIDE_SQL"
    return 0
  fi
  if ! [[ "$CLIENT_BUILD" =~ ^[0-9]+$ ]]; then
    echo "[forever-entrypoint] ERROR: CLIENT_BUILD must be numeric, got '$CLIENT_BUILD'" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$OVERRIDE_SQL")"
  cat > "$OVERRIDE_SQL" <<SQL
-- Generated by forever-entrypoint.sh from CLIENT_BUILD
DELETE FROM \`build_info\` WHERE \`build\` IN (70450, 70532, 70630, 70634, 70658, 70685, 70707, 70755, ${CLIENT_BUILD});
INSERT INTO \`build_info\` (\`build\`,\`majorVersion\`,\`minorVersion\`,\`bugfixVersion\`,\`hotfixVersion\`) VALUES
(70450,1,60,1,NULL),
(70707,1,60,1,NULL),
(70755,1,60,1,NULL);
INSERT IGNORE INTO \`build_info\` (\`build\`,\`majorVersion\`,\`minorVersion\`,\`bugfixVersion\`,\`hotfixVersion\`) VALUES
(${CLIENT_BUILD},1,60,1,NULL);
UPDATE \`realmlist\` SET \`gamebuild\`=${CLIENT_BUILD} WHERE \`id\` IN (70,71,72,73);
SQL
  echo "[forever-entrypoint] CLIENT_BUILD=${CLIENT_BUILD} override configured"
}

case "${1:-worldserver}" in
  worldserver)
    shift || true
    configure_worldserver
    write_client_build_override
    check_data
    wait_for_mysql
    ensure_playerbot_shared_db
    update_realmlist_async
    if [ -z "${AI_MMO_SOUL_NATIVE_CONSENT_IPV4:-}" ]; then
      AI_MMO_SOUL_NATIVE_CONSENT_IPV4="$(getent ahostsv4 ai-mmo-forever-sidecar 2>/dev/null | awk '{print $1; exit}' || true)"
      export AI_MMO_SOUL_NATIVE_CONSENT_IPV4
    fi
    : "${AI_MMO_SOUL_NATIVE_CONSENT_PORT:=8788}"
    export AI_MMO_SOUL_NATIVE_CONSENT_PORT
    exec "$ROOT/bin/worldserver" "$@"
    ;;
  bnetserver)
    shift || true
    configure_bnetserver
    wait_for_mysql
    exec "$ROOT/bin/bnetserver" "$@"
    ;;
  *)
    exec "$@"
    ;;
esac

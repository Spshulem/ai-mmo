#!/usr/bin/env bash
# Read-only evidence collector for the mapped-soul party/LFG/dungeon gate.
# It never sends chat/console commands, mutates SQL, or restarts containers.

set -euo pipefail
export LC_ALL=C

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME="$PROJECT_ROOT/azerothcore"
LOCK="$PROJECT_ROOT/runtime/playerbots.lock"
DB_CONTAINER="${DB_CONTAINER:-ac-pb-database}"
WORLD_CONTAINER="${WORLD_CONTAINER:-ac-pb-worldserver}"
TARGET="local"
PHASE="static"
PLAYER=""
BOTS_CSV=""
BASELINE=""
OUTPUT="-"
SINCE="30m"
STRICT=0

usage() {
  cat <<'EOF'
Usage:
  ./scripts/verify-playerbot-group-dungeon.sh [options]

Static pinned-surface verification (default):
  ./scripts/verify-playerbot-group-dungeon.sh --phase static --strict

Read-only live evidence (the tester performs actions in the WoW client):
  ./scripts/verify-playerbot-group-dungeon.sh \
    --target dev@<server-address> \
    --phase party \
    --player Testplayer \
    --bots Testtank,Testhealer,Testmelee,Testranged \
    --baseline /tmp/ai-mmo-group-preflight.json \
    --output /tmp/ai-mmo-group-party.json

Options:
  --target TARGET    local (default) or an SSH target such as dev@demo-host
  --phase PHASE      static, preflight, party, queued, dungeon, tank-lead, objective,
                     disconnect, reconnect, or cleanup
  --player NAME      Real-player character name for live phases
  --bots CSV         Expected mapped Playerbot character names
  --baseline FILE    Earlier JSON capture used for delta/persistence checks
  --since DURATION   Docker log window (default: 30m)
  --output FILE      JSON output path; '-' writes stdout (default)
  --strict           Exit nonzero for incomplete checks as well as failures
  -h, --help         Show this help

This probe is deliberately observational. It never drives the client, sends a
Playerbots command, changes an account, writes SQL, or restarts a container.
EOF
}

die() {
  echo "ERROR: $*" >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --target) TARGET="${2:-}"; shift 2 ;;
    --phase) PHASE="${2:-}"; shift 2 ;;
    --player) PLAYER="${2:-}"; shift 2 ;;
    --bots) BOTS_CSV="${2:-}"; shift 2 ;;
    --baseline) BASELINE="${2:-}"; shift 2 ;;
    --since) SINCE="${2:-}"; shift 2 ;;
    --output) OUTPUT="${2:-}"; shift 2 ;;
    --strict) STRICT=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

case "$PHASE" in
  static|preflight|party|queued|dungeon|tank-lead|objective|disconnect|reconnect|cleanup) ;;
  *) die "unsupported phase '$PHASE'" ;;
esac

command -v jq >/dev/null 2>&1 || die "jq is required"
command -v rg >/dev/null 2>&1 || die "ripgrep is required"
[ -f "$LOCK" ] || die "missing $LOCK"
[[ "$DB_CONTAINER" =~ ^[A-Za-z0-9_.-]+$ ]] || die "invalid database container name"
[[ "$WORLD_CONTAINER" =~ ^[A-Za-z0-9_.-]+$ ]] || die "invalid world container name"
[[ "$SINCE" =~ ^[0-9A-Za-z:._+-]+$ ]] || die "invalid --since value"

# shellcheck source=/dev/null
source "$LOCK"

CHECKS='[]'
add_check() {
  local id="$1" status="$2" detail="$3"
  CHECKS="$(jq -c \
    --arg id "$id" \
    --arg status "$status" \
    --arg detail "$detail" \
    '. + [{id: $id, status: $status, detail: $detail}]' <<<"$CHECKS")"
}

check_command() {
  local id="$1" detail="$2"
  shift 2
  if "$@"; then add_check "$id" pass "$detail"; else add_check "$id" fail "$detail"; fi
}

check_source_anchor() {
  local id="$1" file="$2" pattern="$3" detail="$4"
  if [ -f "$file" ] && rg -F --quiet "$pattern" "$file"; then
    add_check "$id" pass "$detail"
  else
    add_check "$id" fail "$detail"
  fi
}

core_ref="missing"
module_ref="missing"
if [ -d "$RUNTIME/.git" ]; then
  core_ref="$(git -C "$RUNTIME" rev-parse HEAD 2>/dev/null || printf missing)"
fi
if [ -d "$RUNTIME/modules/mod-playerbots/.git" ]; then
  module_ref="$(git -C "$RUNTIME/modules/mod-playerbots" rev-parse HEAD 2>/dev/null || printf missing)"
fi

check_command pinned.core_ref "AzerothCore matches runtime/playerbots.lock" \
  test "$core_ref" = "$AZEROTHCORE_REF"
check_command pinned.mod_playerbots_ref "mod-playerbots matches runtime/playerbots.lock" \
  test "$module_ref" = "$MOD_PLAYERBOTS_REF"

COMMAND_SOURCE="$RUNTIME/modules/mod-playerbots/src/Ai/Base/Strategy/ChatCommandHandlerStrategy.cpp"
LFG_SOURCE="$RUNTIME/modules/mod-playerbots/src/Ai/Base/Actions/InviteToGroupAction.cpp"
LFG_PACKET_SOURCE="$RUNTIME/modules/mod-playerbots/src/Ai/Base/Actions/LfgActions.cpp"
GROUP_PACKET_SOURCE="$RUNTIME/modules/mod-playerbots/src/Ai/Base/Strategy/WorldPacketHandlerStrategy.cpp"
SECURITY_SOURCE="$RUNTIME/modules/mod-playerbots/src/Mgr/Security/PlayerbotSecurity.cpp"
SETUP_SCRIPT="$PROJECT_ROOT/scripts/setup-playerbots-runtime.sh"
GROUP_LUA="$PROJECT_ROOT/lua/scripts/playerbot_group.lua"
BRIDGE_LUA="$PROJECT_ROOT/lua/scripts/playerbot_bridge.lua"
GROUP_TS="$PROJECT_ROOT/sidecar/src/playerbot-group.ts"
COORDINATION_LUA="$PROJECT_ROOT/lua/scripts/06_playerbot_coordination.lua"
DELEGATED_LEADER_PATCH="$PROJECT_ROOT/runtime/patches/mod-playerbots-delegated-dungeon-leader.patch"
SURFACE_DOC="$PROJECT_ROOT/docs/playerbots-group-dungeon-surface.md"
PLAYERBOTS_DIST="$RUNTIME/modules/mod-playerbots/conf/playerbots.conf.dist"

check_source_anchor surface.command_invite "$COMMAND_SOURCE" 'supported.push_back("invite")' \
  "pinned chat surface exposes invite"
check_source_anchor surface.command_lfg "$COMMAND_SOURCE" 'supported.push_back("lfg")' \
  "pinned chat surface exposes role-balanced lfg [5] party fill"
check_source_anchor surface.command_follow "$COMMAND_SOURCE" 'new TriggerNode("follow"' \
  "pinned chat surface exposes follow"
check_source_anchor surface.command_leave "$COMMAND_SOURCE" 'supported.push_back("leave")' \
  "pinned chat surface exposes leave"
check_source_anchor surface.group_invite_accept "$GROUP_PACKET_SOURCE" 'NextAction("accept invitation"' \
  "bots deterministically accept eligible normal group-invite packets"
check_source_anchor surface.role_tank "$LFG_SOURCE" 'allowedRoles[BOT_ROLE_TANK] = 1' \
  "five-player fill reserves one tank"
check_source_anchor surface.role_healer "$LFG_SOURCE" 'allowedRoles[BOT_ROLE_HEALER] = 1' \
  "five-player fill reserves one healer"
check_source_anchor surface.role_damage "$LFG_SOURCE" 'allowedRoles[BOT_ROLE_DPS] = 3' \
  "five-player fill reserves three damage roles"
check_source_anchor surface.lfg_single_receiver "$LFG_SOURCE" 'Invite(requester, bot)' \
  "each pinned lfg command acts on only its addressed bot"
check_source_anchor surface.follow_allow_all "$SECURITY_SOURCE" 'PLAYERBOT_SECURITY_ALLOW_ALL' \
  "secured commands require Playerbots ALLOW_ALL"
check_source_anchor surface.lfg_role_check "$LFG_PACKET_SOURCE" 'CMSG_LFG_SET_ROLES' \
  "bots answer Dungeon Finder role checks"
check_source_anchor surface.lfg_proposal "$LFG_PACKET_SOURCE" 'CMSG_LFG_PROPOSAL_RESULT' \
  "bots answer Dungeon Finder proposals"
check_source_anchor surface.urgent_lfg "$RUNTIME/modules/mod-playerbots/src/Bot/PlayerbotAI.cpp" \
  'Role checks and proposals have short server-side deadlines' \
  "role checks and proposals wake the addressed bot immediately"
check_source_anchor surface.urgent_ready_check "$RUNTIME/modules/mod-playerbots/src/Bot/PlayerbotAI.cpp" \
  'A ready check is a time-sensitive native group packet' \
  "ready checks wake the addressed bot immediately"
check_source_anchor surface.lfg_teleport "$LFG_PACKET_SOURCE" 'CMSG_LFG_TELEPORT' \
  "bots expose the pinned Dungeon Finder teleport path"
check_source_anchor surface.group_module "$GROUP_LUA" 'AI_MMO.playerbot_group' \
  "bounded Lua group adapter is present"
check_source_anchor surface.group_allowlist "$GROUP_LUA" '["lfg 5"] = true' \
  "Lua adapter uses a closed Playerbots command allowlist"
check_source_anchor surface.group_fanout "$GROUP_LUA" 'MAX_PARTY_BOTS = 4' \
  "Lua adapter explicitly bounds party-fill fanout to four bots"
check_source_anchor surface.group_async_mapping "$GROUP_LUA" 'find_playerbot_soul_async' \
  "party-fill candidates use asynchronous authoritative mapping"
check_source_anchor surface.group_native_lfg "$GROUP_LUA" 'IsUsingLfg' \
  "Lua acknowledgement observes native Playerbots LFG state"
check_source_anchor surface.group_native_dungeon "$GROUP_LUA" 'InRandomLfgDungeon' \
  "Lua acknowledgement observes native dungeon state"
check_source_anchor surface.group_native_leader "$GROUP_LUA" 'IsLeader' \
  "Lua adapter checks native group leadership before secured follow"
check_source_anchor surface.tank_lead_intent "$COORDINATION_LUA" "kind='tank_lead'" \
  "party coordination recognizes an explicit tank-lead handoff"
check_source_anchor surface.tank_lead_native "$COORDINATION_LUA" 'group:SetLeader(tank:GetGUID())' \
  "tank leadership uses the native group operation"
check_source_anchor surface.tank_lead_observed "$COORDINATION_LUA" "observed and 'completed' or 'rejected'" \
  "tank leadership is reported only after observing the native leader"
check_source_anchor surface.tank_follow_anchor "$DELEGATED_LEADER_PATCH" 'master != delegatedLeader' \
  "Playerbots re-anchor followers to the delegated dungeon leader"
check_source_anchor surface.group_ownership "$GROUP_LUA" 'allow_all_proven' \
  "Lua adapter gates follow on conservative ALLOW_ALL proof"
check_source_anchor surface.conversation_async "$BRIDGE_LUA" 'sidecar_post_async' \
  "registered Playerbot conversation hooks use ALE HttpRequest"
check_source_anchor surface.conversation_ordered "$BRIDGE_LUA" 'StartNextConversation' \
  "directed soul conversations serialize memory writeback"
check_source_anchor surface.group_types "$GROUP_TS" 'PlayerbotGroupIntentSchema' \
  "bounded TypeScript group contract is present"
check_source_anchor surface.documentation "$SURFACE_DOC" "$MOD_PLAYERBOTS_REF" \
  "verified command/config surface is documented at the pinned ref"

while IFS='|' read -r key value; do
  check_source_anchor "config.$key" "$SETUP_SCRIPT" "set_conf \"$key\" \"$value\"" \
    "$key is pinned to $value by setup-playerbots-runtime.sh"
  check_source_anchor "surface.config.$key" "$PLAYERBOTS_DIST" "$key =" \
    "$key exists in the pinned mod-playerbots distribution"
done <<'EOF'
AiPlayerbot.GroupInvitationPermission|1
AiPlayerbot.KeepAltsInGroup|1
AiPlayerbot.RandomBotGroupNearby|1
AiPlayerbot.RandomBotInvitePlayer|1
AiPlayerbot.InviteChat|1
AiPlayerbot.SummonWhenGroup|0
AiPlayerbot.SyncQuestWithPlayer|1
AiPlayerbot.ApplyInstanceStrategies|1
AiPlayerbot.RandomBotJoinLfg|1
AiPlayerbot.RandomBotSuggestDungeons|0
AiPlayerbot.EnablePeriodicOnlineOffline|0
AiPlayerbot.DisabledWithoutRealPlayer|0
EOF

STATIC_JSON="$(jq -n \
  --arg expected_core_ref "$AZEROTHCORE_REF" \
  --arg actual_core_ref "$core_ref" \
  --arg expected_mod_playerbots_ref "$MOD_PLAYERBOTS_REF" \
  --arg actual_mod_playerbots_ref "$module_ref" \
  '{expected_core_ref: $expected_core_ref,
    actual_core_ref: $actual_core_ref,
    expected_mod_playerbots_ref: $expected_mod_playerbots_ref,
    actual_mod_playerbots_ref: $actual_mod_playerbots_ref}')"

LIVE_STATE='null'
BASELINE_STATE='null'

if [ "$PHASE" != "static" ]; then
  [ -n "$PLAYER" ] || die "--player is required for live phases"
  [ -n "$BOTS_CSV" ] || die "--bots is required for live phases"
  [[ "$PLAYER" =~ ^[A-Za-z][A-Za-z0-9]{0,31}$ ]] || die "invalid player name '$PLAYER'"

  IFS=',' read -r -a BOT_NAMES <<<"$BOTS_CSV"
  [ "${#BOT_NAMES[@]}" -gt 0 ] || die "--bots did not contain a name"
  ACTOR_SQL="'$PLAYER'"
  ACTOR_JSON="$(jq -n --arg name "$PLAYER" '[$name]')"
  for bot in "${BOT_NAMES[@]}"; do
    [[ "$bot" =~ ^[A-Za-z][A-Za-z0-9]{0,31}$ ]] || die "invalid bot name '$bot'"
    [ "$bot" != "$PLAYER" ] || die "player name also appears in --bots"
    ACTOR_SQL="$ACTOR_SQL,'$bot'"
    ACTOR_JSON="$(jq -c --arg name "$bot" '. + [$name]' <<<"$ACTOR_JSON")"
  done
  EXPECTED_ACTORS="$(jq 'unique | length' <<<"$ACTOR_JSON")"
  [ "$EXPECTED_ACTORS" -eq "$(( ${#BOT_NAMES[@]} + 1 ))" ] || die "--bots contains duplicate names"

  if [ -n "$BASELINE" ]; then
    [ -r "$BASELINE" ] || die "cannot read baseline '$BASELINE'"
    BASELINE_STATE="$(jq -ce '.live.state // .state // empty' "$BASELINE")" || \
      die "baseline does not contain .live.state"
  fi

  run_host() {
    local command="$1"
    if [ "$TARGET" = "local" ]; then
      bash -lc "$command"
    else
      ssh -o BatchMode=yes -o ConnectTimeout=8 "$TARGET" "bash -lc $(printf %q "$command")"
    fi
  }

  mysql_query() {
    local sql="$1"
    local command="docker exec -i $DB_CONTAINER sh -lc 'exec mysql -uroot -p\"\$MYSQL_ROOT_PASSWORD\" --batch --raw --skip-column-names'"
    if [ "$TARGET" = "local" ]; then
      printf '%s\n' "$sql" | bash -lc "$command" 2>/dev/null
    else
      printf '%s\n' "$sql" | ssh -o BatchMode=yes -o ConnectTimeout=8 "$TARGET" "$command" 2>/dev/null
    fi
  }

  CONTAINER_LINES="$(run_host '
    for c in ac-pb-database ac-pb-authserver ac-pb-worldserver ai-mmo-sidecar; do
      docker inspect -f "{{.Name}}|{{.State.Status}}|{{.RestartCount}}|{{.State.StartedAt}}" "$c" 2>/dev/null || printf "%s|missing|0|\n" "$c"
    done')"
  CONTAINERS_JSON="$(jq -Rn --arg lines "$CONTAINER_LINES" '
    $lines | split("\n") | map(select(length > 0) | split("|") |
      {name: (.[0] | ltrimstr("/")), state: .[1], restarts: (.[2] | tonumber), started_at: .[3]})')"

  LIVE_SQL="$(cat <<SQL
SELECT JSON_OBJECT(
  'captured_at_utc', DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%sZ'),
  'actors', (
    SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
      'guid', x.guid, 'name', x.name, 'level', x.level, 'class_id', x.class_id,
      'map', x.map, 'instance_id', x.instance_id, 'instance_type', x.instance_type,
      'online', x.online, 'account', x.username, 'last_login', x.last_login,
      'group_guid', x.group_guid, 'leader_guid', x.leader_guid,
      'role_mask', x.role_mask, 'lfg_state', x.lfg_state, 'lfg_dungeon', x.lfg_dungeon,
      'soul_id', x.soul_id, 'soul_name', x.soul_name,
      'rewarded_quests', x.rewarded_quests)), JSON_ARRAY())
    FROM (
      SELECT c.guid,c.name,c.level,c.class AS class_id,c.map,c.instance_id,
             COALESCE(md.InstanceType,0) AS instance_type,c.online,a.username,
             DATE_FORMAT(a.last_login,'%Y-%m-%dT%H:%i:%sZ') AS last_login,
             gm.guid AS group_guid,g.leaderGuid AS leader_guid,COALESCE(gm.roles,0) AS role_mask,
             COALESCE(ld.state,0) AS lfg_state,COALESCE(ld.dungeon,0) AS lfg_dungeon,
             sp.soul_id,s.name AS soul_name,
             (SELECT COUNT(*) FROM acore_characters.character_queststatus_rewarded qr WHERE qr.guid=c.guid) AS rewarded_quests
      FROM acore_characters.characters c
      JOIN acore_auth.account a ON a.id=c.account
      LEFT JOIN acore_characters.group_member gm ON gm.memberGuid=c.guid
      LEFT JOIN acore_characters.groups g ON g.guid=gm.guid
      LEFT JOIN acore_characters.lfg_data ld ON ld.guid=c.guid
      LEFT JOIN acore_world.map_dbc md ON md.ID=c.map
      LEFT JOIN ai_mmo.soul_playerbot sp ON sp.character_guid=c.guid
      LEFT JOIN ai_mmo.soul s ON s.id=sp.soul_id
      WHERE c.name IN ($ACTOR_SQL)
      ORDER BY c.guid
    ) x
  ),
  'party_rows', (
    SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
      'group_guid', p.group_guid, 'leader_guid', p.leader_guid,
      'guid', p.guid, 'name', p.name, 'online', p.online, 'account', p.username,
      'mapped_soul', p.mapped_soul, 'role_mask', p.role_mask,
      'is_tank', p.is_tank, 'is_healer', p.is_healer, 'is_damage', p.is_damage,
      'map', p.map, 'instance_id', p.instance_id)), JSON_ARRAY())
    FROM (
      SELECT gm.guid AS group_guid,g.leaderGuid AS leader_guid,c.guid,c.name,c.online,a.username,
             IF(sp.soul_id IS NULL,0,1) AS mapped_soul,COALESCE(gm.roles,0) AS role_mask,
             IF((COALESCE(gm.roles,0) & 2)<>0,1,0) AS is_tank,
             IF((COALESCE(gm.roles,0) & 4)<>0,1,0) AS is_healer,
             IF((COALESCE(gm.roles,0) & 8)<>0,1,0) AS is_damage,
             c.map,c.instance_id
      FROM acore_characters.group_member gm
      JOIN acore_characters.groups g ON g.guid=gm.guid
      JOIN acore_characters.characters c ON c.guid=gm.memberGuid
      JOIN acore_auth.account a ON a.id=c.account
      LEFT JOIN ai_mmo.soul_playerbot sp ON sp.character_guid=c.guid
      WHERE gm.guid IN (
        SELECT selected.guid
        FROM acore_characters.group_member selected
        JOIN acore_characters.characters sc ON sc.guid=selected.memberGuid
        WHERE sc.name IN ($ACTOR_SQL)
      )
      ORDER BY gm.guid,c.guid
    ) p
  ),
  'aggregates', JSON_OBJECT(
    'mapped_total', (SELECT COUNT(*) FROM ai_mmo.soul_playerbot),
    'mapped_online', (SELECT COUNT(*) FROM ai_mmo.soul_playerbot sp JOIN acore_characters.characters c ON c.guid=sp.character_guid WHERE c.online=1),
    'baseline_persisted', (SELECT COUNT(DISTINCT sp.character_guid) FROM ai_mmo.soul_playerbot sp JOIN acore_playerbots.playerbots_db_store ps ON ps.guid=sp.character_guid AND ps.key='nc' WHERE FIND_IN_SET('+new rpg',ps.value)>0),
    'mapped_grouped', (SELECT COUNT(DISTINCT sp.character_guid) FROM ai_mmo.soul_playerbot sp JOIN acore_characters.group_member gm ON gm.memberGuid=sp.character_guid),
    'mixed_human_soul_groups', (
      SELECT COUNT(DISTINCT sm.guid)
      FROM acore_characters.group_member sm
      JOIN ai_mmo.soul_playerbot sp ON sp.character_guid=sm.memberGuid
      JOIN acore_characters.group_member hm ON hm.guid=sm.guid
      JOIN acore_characters.characters hc ON hc.guid=hm.memberGuid
      JOIN acore_auth.account ha ON ha.id=hc.account
      WHERE UPPER(ha.username) NOT LIKE 'AIMSOULS%'
    ),
    'mapped_lfg_rows', (SELECT COUNT(*) FROM ai_mmo.soul_playerbot sp JOIN acore_characters.lfg_data ld ON ld.guid=sp.character_guid WHERE ld.state<>0 OR ld.dungeon<>0),
    'mapped_in_instance_map', (SELECT COUNT(*) FROM ai_mmo.soul_playerbot sp JOIN acore_characters.characters c ON c.guid=sp.character_guid JOIN acore_world.map_dbc md ON md.ID=c.map WHERE md.InstanceType<>0)
  )
) AS evidence;
SQL
)"

  DB_JSON="$(mysql_query "$LIVE_SQL")"
  jq -e . >/dev/null <<<"$DB_JSON" || die "database did not return valid JSON evidence"

  WORLD_LOG="$(run_host "docker logs --since '$SINCE' '$WORLD_CONTAINER' 2>&1 | grep -Ei 'ai-mmo|playerbot|lfg|dungeon|fatal|segmentation|crash|abort' | tail -n 200 || true")"
  SIDECAR_LOG="$(run_host "docker logs --since '$SINCE' ai-mmo-sidecar 2>&1 | grep -Ei 'playerbot|group|conversation|fatal|segmentation|crash|abort' | tail -n 200 || true")"
  WORLD_LOG_JSON="$(jq -Rn --arg text "$WORLD_LOG" '$text | split("\n") | map(select(length > 0))')"
  SIDECAR_LOG_JSON="$(jq -Rn --arg text "$SIDECAR_LOG" '$text | split("\n") | map(select(length > 0))')"

  LIVE_STATE="$(jq -n \
    --arg target "$TARGET" \
    --argjson expected_names "$ACTOR_JSON" \
    --argjson database "$DB_JSON" \
    --argjson containers "$CONTAINERS_JSON" \
    --argjson world_log "$WORLD_LOG_JSON" \
    --argjson sidecar_log "$SIDECAR_LOG_JSON" \
    '$database + {
      target: $target,
      expected_names: $expected_names,
      containers: $containers,
      recent_world_log: $world_log,
      recent_sidecar_log: $sidecar_log
    }')"

  jq_check() {
    local id="$1" detail="$2" expression="$3"
    if jq -e "$expression" >/dev/null <<<"$LIVE_STATE"; then
      add_check "$id" pass "$detail"
    else
      add_check "$id" fail "$detail"
    fi
  }

  baseline_check() {
    local id="$1" detail="$2" expression="$3"
    if [ "$BASELINE_STATE" = "null" ]; then
      add_check "$id" incomplete "$detail; provide --baseline"
    elif jq -e --argjson baseline "$BASELINE_STATE" "$expression" >/dev/null <<<"$LIVE_STATE"; then
      add_check "$id" pass "$detail"
    else
      add_check "$id" fail "$detail"
    fi
  }

  jq_check live.containers "database, authserver, worldserver, and sidecar are running" \
    '([.containers[] | select(.state == "running")] | length) == 4'
  jq_check live.actors_present "every named player/bot actor exists" \
    "(.actors | length) == $EXPECTED_ACTORS"
  jq_check live.bots_mapped "every expected bot has a mapped soul" \
    "([.actors[] | select(.name != \"$PLAYER\" and .soul_id != null)] | length) == $((EXPECTED_ACTORS - 1))"
  jq_check live.no_fatal "recent scoped world/sidecar logs contain no fatal/crash signature" \
    '([(.recent_world_log + .recent_sidecar_log)[] | select(test("fatal|segmentation|crash|abort"; "i"))] | length) == 0'

  case "$PHASE" in
    preflight)
      jq_check preflight.online "the player and all expected bots are online" \
        "([.actors[] | select(.online == 1)] | length) == $EXPECTED_ACTORS"
      jq_check preflight.clean_group "selected actors start outside a party" \
        '([.actors[] | select(.group_guid != null)] | length) == 0'
      jq_check preflight.clean_lfg "selected actors start outside LFG" \
        '([.actors[] | select(.lfg_state != 0 or .lfg_dungeon != 0)] | length) == 0'
      jq_check preflight.clean_instance "selected actors start outside instance maps" \
        '([.actors[] | select(.instance_type != 0 or .instance_id != 0)] | length) == 0'
      ;;
    party)
      jq_check party.same_group "the player and every expected bot share one group" \
        "(.actors | length) == $EXPECTED_ACTORS and ([.actors[].group_guid] | map(select(. != null)) | unique | length) == 1"
      jq_check party.human_leader "the real player is the party leader" \
        ".actors as \$a | (\$a[] | select(.name == \"$PLAYER\") | .guid) as \$pg | ([\$a[].leader_guid] | unique) == [\$pg]"
      jq_check party.members_visible "the persisted group contains every selected actor" \
        ". as \$state | (\$state.party_rows | map(.name)) as \$present | ([\$state.expected_names[] | select(. as \$name | \$present | index(\$name))] | length) == $EXPECTED_ACTORS"
      ;;
    queued)
      jq_check queued.same_group "the role-balanced party remains intact" \
        "(.actors | length) == $EXPECTED_ACTORS and ([.actors[].group_guid] | map(select(. != null)) | unique | length) == 1"
      jq_check queued.lfg_entry "selected actors have persisted Dungeon Finder state" \
        '([.actors[] | select(.lfg_state != 0 or .lfg_dungeon != 0)] | length) > 0'
      jq_check queued.one_tank "party role masks include at least one tank" \
        '([.party_rows[] | select(.is_tank == 1)] | length) >= 1'
      jq_check queued.one_healer "party role masks include at least one healer" \
        '([.party_rows[] | select(.is_healer == 1)] | length) >= 1'
      jq_check queued.three_damage "party role masks include at least three damage roles" \
        '([.party_rows[] | select(.is_damage == 1)] | length) >= 3'
      ;;
    dungeon)
      jq_check dungeon.same_group "the selected party remains intact" \
        "(.actors | length) == $EXPECTED_ACTORS and ([.actors[].group_guid] | map(select(. != null)) | unique | length) == 1"
      jq_check dungeon.entry "every selected actor is on an instance map" \
        "([.actors[] | select(.instance_type != 0 and .instance_id != 0)] | length) == $EXPECTED_ACTORS"
      jq_check dungeon.same_instance "every selected actor shares one map and instance" \
        '([.actors[].map] | unique | length) == 1 and ([.actors[].instance_id] | unique | length) == 1'
      ;;
    tank-lead)
      jq_check tank_lead.same_instance "the complete party shares one dungeon instance" \
        "(.actors | length) == $EXPECTED_ACTORS and ([.actors[] | select(.instance_type != 0 and .instance_id != 0)] | length) == $EXPECTED_ACTORS and ([.actors[].map] | unique | length) == 1 and ([.actors[].instance_id] | unique | length) == 1"
      jq_check tank_lead.native_tank "the exact native group leader has the Dungeon Finder tank role" \
        '([.actors[].leader_guid] | unique | length) == 1 and .actors[0].leader_guid as $lead | ([.party_rows[] | select(.guid == $lead and .mapped_soul == 1 and .is_tank == 1)] | length) == 1'
      jq_check tank_lead.human_followable "leadership moved away from the human to an online mapped soul" \
        ".actors as \$a | (\$a[] | select(.name == \"$PLAYER\") | .guid) as \$pg | ([\$a[].leader_guid] | unique)[0] != \$pg and ([\$a[] | select(.guid == ([\$a[].leader_guid] | unique)[0] and .online == 1 and .soul_id != null)] | length) == 1"
      ;;
    objective)
      jq_check objective.in_dungeon "the party remains on one dungeon instance" \
        "([.actors[] | select(.instance_type != 0 and .instance_id != 0)] | length) == $EXPECTED_ACTORS and ([.actors[].instance_id] | unique | length) == 1"
      baseline_check objective.progress "the selected party's rewarded-quest total increased" \
        '([.actors[].rewarded_quests] | add) > ([$baseline.actors[].rewarded_quests] | add)'
      ;;
    disconnect)
      jq_check disconnect.player_offline "the real player is offline" \
        ".actors[] | select(.name == \"$PLAYER\") | .online == 0"
      jq_check disconnect.bots_available "mapped party bots remain online while the player is disconnected" \
        "([.actors[] | select(.name != \"$PLAYER\" and .online == 1)] | length) == $((EXPECTED_ACTORS - 1))"
      baseline_check disconnect.group_persisted "the baseline group identity remains persisted" \
        ".actors as \$now | (\$baseline.actors[] | select(.name == \"$PLAYER\") | .group_guid) as \$group | \$group != null and ([\$now[] | select(.group_guid == \$group)] | length) == $EXPECTED_ACTORS"
      ;;
    reconnect)
      jq_check reconnect.online "the real player and mapped bots are online again" \
        "([.actors[] | select(.online == 1)] | length) == $EXPECTED_ACTORS"
      baseline_check reconnect.group_recovered "the baseline group identity survives reconnect" \
        ".actors as \$now | (\$baseline.actors[] | select(.name == \"$PLAYER\") | .group_guid) as \$group | \$group != null and ([\$now[] | select(.group_guid == \$group)] | length) == $EXPECTED_ACTORS"
      ;;
    cleanup)
      jq_check cleanup.group "no selected actor has residual group membership" \
        '([.actors[] | select(.group_guid != null)] | length) == 0'
      jq_check cleanup.lfg "no selected actor has residual LFG state" \
        '([.actors[] | select(.lfg_state != 0 or .lfg_dungeon != 0)] | length) == 0'
      jq_check cleanup.instance "no selected actor remains on an instance map" \
        '([.actors[] | select(.instance_type != 0 or .instance_id != 0)] | length) == 0'
      ;;
  esac
fi

FAILED="$(jq '[.[] | select(.status == "fail")] | length' <<<"$CHECKS")"
INCOMPLETE="$(jq '[.[] | select(.status == "incomplete")] | length' <<<"$CHECKS")"
if [ "$FAILED" -gt 0 ]; then VERDICT="fail"
elif [ "$INCOMPLETE" -gt 0 ]; then VERDICT="incomplete"
else VERDICT="pass"
fi

RESULT="$(jq -n \
  --arg phase "$PHASE" \
  --arg verdict "$VERDICT" \
  --argjson static "$STATIC_JSON" \
  --argjson live_state "$LIVE_STATE" \
  --argjson checks "$CHECKS" \
  '{schema_version: 1, phase: $phase, verdict: $verdict,
    static: $static, live: (if $live_state == null then null else {state: $live_state} end),
    checks: $checks}')"

if [ "$OUTPUT" = "-" ]; then
  jq . <<<"$RESULT"
else
  umask 077
  jq . <<<"$RESULT" >"$OUTPUT"
  echo "Wrote $OUTPUT ($VERDICT)"
fi

if [ "$FAILED" -gt 0 ] || { [ "$STRICT" -eq 1 ] && [ "$INCOMPLETE" -gt 0 ]; }; then
  exit 1
fi

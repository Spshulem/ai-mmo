#!/usr/bin/env bash
# Stage or verify the WoW Forever (TrinityCore Classic 1.60 + PlayerbotV2)
# source tree with AI MMO's AiSoulBridge module, PlayerbotV2 Soul hooks patch,
# and Docker build files. Safe to rerun idempotently.
#
# Usage:
#   ./scripts/setup-forever-runtime.sh [--apply|--check|--download]

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCK_FILE="$PROJECT_ROOT/runtime/forever/forever.lock"
PATCH_DIR="$PROJECT_ROOT/runtime/forever/patches"
PATCH_FILES=(
  "$PATCH_DIR/0001-playerbot-v2-soul-hooks.patch"
  "$PATCH_DIR/0002-playerbot-v2-bot-instance-serial.patch"
  "$PATCH_DIR/0003-playerbot-v2-soul-command-gate.patch"
  "$PATCH_DIR/0004-playerbot-v2-soul-coordination-time.patch"
  "$PATCH_DIR/0005-playerbot-v2-soul-lease.patch"
  "$PATCH_DIR/0006-playerbot-v2-soul-quest-focus.patch"
  "$PATCH_DIR/0007-playerbot-v2-soul-gather-nodes.patch"
  "$PATCH_DIR/0008-playerbot-v2-soul-duel.patch"
  "$PATCH_DIR/0009-playerbot-v2-soul-queue-gate.patch"
  "$PATCH_DIR/0010-trinitycore-spell-finish-observer.patch"
  "$PATCH_DIR/0011-playerbot-v2-soul-trade-commit-witness.patch"
  "$PATCH_DIR/0012-trinitycore-soul-encounter-hooks.patch"
  "$PATCH_DIR/0013-trinitycore-soul-auction-mail-witness.patch"
  "$PATCH_DIR/0014-playerbot-v2-soul-dungeon-finder.patch"
)
MODULE_SRC_DIR="$PROJECT_ROOT/runtime/forever/modules/AiSoulBridge"
DOCKERFILE_SRC="$PROJECT_ROOT/runtime/forever/Dockerfile"
ENTRYPOINT_SRC="$PROJECT_ROOT/runtime/forever/entrypoint.sh"
COMPOSE_FILE="$PROJECT_ROOT/runtime/forever/docker-compose.forever.yml"

# Preserve explicit caller environment overrides before reading .env (if present).
CALLER_RUNTIME_DIR="${FOREVER_RUNTIME_DIR-}"
CALLER_SOURCE_DIR="${FOREVER_SOURCE_DIR-}"

if [ -f "$PROJECT_ROOT/.env" ]; then
  set -a
  # shellcheck source=/dev/null
  source "$PROJECT_ROOT/.env"
  set +a
fi

# shellcheck source=/dev/null
source "$LOCK_FILE"

if [ -n "$CALLER_RUNTIME_DIR" ]; then
  FOREVER_RUNTIME_DIR="$CALLER_RUNTIME_DIR"
fi
if [ -n "$CALLER_SOURCE_DIR" ]; then
  FOREVER_SOURCE_DIR="$CALLER_SOURCE_DIR"
fi

FOREVER_RUNTIME_DIR="${FOREVER_RUNTIME_DIR:-$PROJECT_ROOT/forever-runtime}"
FOREVER_SOURCE_DIR="${FOREVER_SOURCE_DIR:-$FOREVER_RUNTIME_DIR/$WOW_FOREVER_SUBDIR}"

MODE="${1:---apply}"
if [ $# -gt 1 ]; then
  echo "Usage: $0 [--apply|--check|--download]" >&2
  exit 2
fi

PATCHED_FILES=(
  "src/modules/PlayerbotV2/CMakeLists.txt"
  "src/modules/PlayerbotV2/PlayerbotV2.cpp"
  "src/modules/PlayerbotV2/Bot/BotChatReactor.h"
  "src/modules/PlayerbotV2/Bot/BotChatReactor.cpp"
  "src/modules/PlayerbotV2/Bot/BotRegistry.cpp"
  "src/modules/PlayerbotV2/Bot/ChannelChat.cpp"
  "src/modules/PlayerbotV2/Bot/BotCommandParser.h"
  "src/modules/PlayerbotV2/Bot/BotCommandParser.cpp"
  "src/modules/PlayerbotV2/Bot/States/State_InGroup.cpp"
  "src/modules/PlayerbotV2/Session/AddonControl.cpp"
  "src/server/game/Chat/Channels/Channel.h"
  "src/server/game/Chat/Channels/Channel.cpp"
  "src/modules/PlayerbotV2/Bot/BotAI.h"
  "src/modules/PlayerbotV2/Bot/BotAI.cpp"
  "src/modules/PlayerbotV2/Bot/IdleRule.h"
  "src/modules/PlayerbotV2/Bot/IdleRule.cpp"
  "src/modules/PlayerbotV2/Bot/States/State_Idle.cpp"
  "src/modules/PlayerbotV2/Fleet/BotPool.cpp"
  "src/modules/PlayerbotV2/Api/PlayerbotAPI.cpp"
  "src/modules/PlayerbotV2/Bot/Battleground/BgTeamCoordinator.h"
  "src/server/game/Entities/Unit/Unit.h"
  "src/server/game/Entities/Unit/Unit.cpp"
  "src/server/game/Spells/Spell.h"
  "src/server/game/Spells/Spell.cpp"
  "src/modules/PlayerbotV2/Api/PlayerbotAPI.h"
  "src/modules/PlayerbotV2/Bot/BotIntentExecutor.cpp"
  "src/modules/PlayerbotV2/Bot/BotSnapshotBuilder.cpp"
  "src/modules/PlayerbotV2/Bot/States/Rules/AmbientRules.cpp"
  "src/modules/PlayerbotV2/Bot/States/Rules/GatheringRules.cpp"
  "src/modules/PlayerbotV2/Bot/States/Rules/QuestRules.cpp"
  "src/modules/PlayerbotV2/DungeonFinder.cpp"
  "src/modules/PlayerbotV2/DungeonFinderPlan.h"
  "src/modules/PlayerbotV2/Fleet/BotGroupBuilder.cpp"
  "src/modules/PlayerbotV2/Fleet/BotPool.h"
  "src/modules/PlayerbotV2/Fleet/WorldBotSpawner.cpp"
  "src/modules/PlayerbotV2/LfgBotFill.h"
  "src/server/game/AuctionHouse/AuctionHouseMgr.h"
  "src/server/game/AuctionHouse/AuctionHouseMgr.cpp"
  "src/server/game/Entities/Player/Player.cpp"
  "src/server/game/Entities/Player/TradeData.h"
  "src/server/game/Handlers/MailHandler.cpp"
  "src/server/game/Handlers/TradeHandler.cpp"
  "src/server/game/Mails/Mail.cpp"
)

MODULE_FILES=(
  "LICENSE"
  "CMakeLists.txt"
  "AiSoulHttpClient.h"
  "AiSoulHttpClient.cpp"
  "AiSoulAdapter.h"
  "AiSoulAdapter.cpp"
  "AiSoulLeases.h"
  "AiSoulChatCore.h"
  "AiSoulChat.h"
  "AiSoulChat.cpp"
  "AiSoulLeaseGate.h"
  "AiSoulLeaseGate.cpp"
  "AiSoulRecoveryCore.h"
  "AiSoulRecovery.cpp"
  "AiSoulPartyCore.h"
  "AiSoulParty.cpp"
  "AiSoulCoordinationCore.h"
  "AiSoulCoordination.h"
  "AiSoulCoordination.cpp"
  "AiSoulNativeTimeCore.h"
  "AiSoulNativeTime.h"
  "AiSoulNativeTime.cpp"
  "AiSoulSnapshots.h"
  "AiSoulSnapshots.cpp"
  "AiSoulWorldTick.h"
  "AiSoulBridge.h"
  "AiSoulBridge.cpp"
  "AiSoulBridgeScripts.cpp"
  "AiSoulMaterialTradeCore.h"
  "AiSoulMaterialTrade.h"
  "AiSoulMaterialTrade.cpp"
  "AiSoulInterrupts.h"
  "AiSoulInterrupts.cpp"
  "AiSoulZoneAssist.h"
  "AiSoulZoneAssist.cpp"
  "AiSoulGatheringCore.h"
  "AiSoulGathering.h"
  "AiSoulGathering.cpp"
  "AiSoulQuestCore.h"
  "AiSoulQuest.h"
  "AiSoulQuest.cpp"
  "AiSoulDuelCore.h"
  "AiSoulDuel.h"
  "AiSoulDuel.cpp"
  "AiSoulProfessionsCore.h"
  "AiSoulProfessions.h"
  "AiSoulProfessions.cpp"
  "AiSoulRendezvousCore.h"
  "AiSoulRendezvous.h"
  "AiSoulRendezvous.cpp"
  "AiSoulWarsongCore.h"
  "AiSoulWarsong.h"
  "AiSoulWarsong.cpp"
  "AiSoulAuctionCore.h"
  "AiSoulAuction.h"
  "AiSoulAuction.cpp"
  "AiSoulDungeonCore.h"
  "AiSoulDungeon.h"
  "AiSoulDungeon.cpp"
  "AiSoulDungeonEncounterCore.h"
  "AiSoulDungeonEncounter.h"
  "AiSoulDungeonEncounter.cpp"
  "conf/ai_soul_bridge.conf.dist"
  "conf/zz-ai-soul-bridge.conf"
)

sha256_file() {
  local target="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print $1}'
  else
    sha256sum "$target" | awk '{print $1}'
  fi
}

git_apply_in_source() {
  local parent_dir
  parent_dir="$(cd "$FOREVER_SOURCE_DIR/.." && pwd)"
  (
    cd "$FOREVER_SOURCE_DIR"
    GIT_CEILING_DIRECTORIES="$parent_dir" git apply "$@"
  )
}

normalize_lf_if_needed() {
  local file="$1"
  if LC_ALL=C grep -q $'\r' "$file"; then
    local tmp="${file}.lf.$$"
    tr -d '\r' < "$file" > "$tmp"
    mv "$tmp" "$file"
  fi
}

check_ini_header() {
  local conf_file="$1"
  if ! grep -Eq '^\[[A-Za-z0-9_.-]+\][[:space:]]*$' "$conf_file"; then
    echo "ERROR: missing [section] INI header in $conf_file" >&2
    return 1
  fi
}

download_source_archive() {
  mkdir -p "$FOREVER_RUNTIME_DIR/wow-forever-source"
  local zip_path="$FOREVER_RUNTIME_DIR/wow-forever-source/wow-forever-source-${WOW_FOREVER_SOURCE_VERSION}.zip"
  if [ ! -f "$zip_path" ]; then
    echo "Downloading WoW Forever source ${WOW_FOREVER_SOURCE_VERSION}..."
    curl -fL --retry 3 -o "$zip_path" "$WOW_FOREVER_SOURCE_URL"
  fi
  local actual_sha
  actual_sha="$(sha256_file "$zip_path")"
  if [ "$actual_sha" != "$WOW_FOREVER_SOURCE_SHA256" ]; then
    echo "ERROR: SHA256 mismatch for $zip_path" >&2
    echo "  expected: $WOW_FOREVER_SOURCE_SHA256" >&2
    echo "  actual:   $actual_sha" >&2
    exit 1
  fi
  if [ ! -d "$FOREVER_SOURCE_DIR/src/modules/PlayerbotV2" ]; then
    unzip -q -o "$zip_path" -d "$FOREVER_RUNTIME_DIR/wow-forever-source"
  fi
  echo "Verified and extracted WoW Forever ${WOW_FOREVER_SOURCE_VERSION} at $FOREVER_SOURCE_DIR"
}

require_source_tree() {
  if [ ! -f "$FOREVER_SOURCE_DIR/src/modules/CMakeLists.txt" ] ||
     [ ! -f "$FOREVER_SOURCE_DIR/src/modules/PlayerbotV2/CMakeLists.txt" ]; then
    echo "ERROR: WoW Forever source tree not found at: $FOREVER_SOURCE_DIR" >&2
    echo "       Set FOREVER_RUNTIME_DIR or run: $0 --download" >&2
    exit 1
  fi
}

verify_patch_stack_applied() {
  local tmp_dir parent_dir i patch rel
  tmp_dir="$(mktemp -d)"
  parent_dir="$(cd "$tmp_dir/.." && pwd)"
  for rel in "${PATCHED_FILES[@]}" \
    "src/modules/PlayerbotV2/Bot/SoulLease.h" \
    "src/modules/PlayerbotV2/Bot/SoulQuestFocus.h" \
    "src/server/game/Entities/Player/TradeCommitWitness.h" \
    "src/server/game/Mails/SoulAuctionWitness.h"; do
    if [ -f "$FOREVER_SOURCE_DIR/$rel" ]; then
      mkdir -p "$tmp_dir/$(dirname "$rel")"
      cp "$FOREVER_SOURCE_DIR/$rel" "$tmp_dir/$rel"
    fi
  done
  for (( i=${#PATCH_FILES[@]}-1; i>=0; i-- )); do
    patch="${PATCH_FILES[$i]}"
    if ! (cd "$tmp_dir" && GIT_CEILING_DIRECTORIES="$parent_dir" git apply --reverse --check "$patch" >/dev/null 2>&1); then
      rm -rf "$tmp_dir"
      echo "$patch"
      return 1
    fi
    (cd "$tmp_dir" && GIT_CEILING_DIRECTORIES="$parent_dir" git apply --reverse "$patch" >/dev/null 2>&1) || {
      rm -rf "$tmp_dir"
      echo "$patch"
      return 1
    }
  done
  rm -rf "$tmp_dir"
  return 0
}

apply_stage() {
  require_source_tree

  for rel in "${PATCHED_FILES[@]}"; do
    normalize_lf_if_needed "$FOREVER_SOURCE_DIR/$rel"
  done

  if verify_patch_stack_applied >/dev/null 2>&1; then
    echo "[setup-forever] All ${#PATCH_FILES[@]} patches already applied."
  else
    local patch
    for patch in "${PATCH_FILES[@]}"; do
      if git_apply_in_source --reverse --check "$patch" >/dev/null 2>&1; then
        echo "[setup-forever] $(basename "$patch") already applied."
      else
        git_apply_in_source --check "$patch"
        git_apply_in_source "$patch"
        echo "[setup-forever] Applied $(basename "$patch")."
      fi
    done
  fi

  local dst_mod="$FOREVER_SOURCE_DIR/src/modules/AiSoulBridge"
  mkdir -p "$dst_mod/conf"
  for rel in "${MODULE_FILES[@]}"; do
    cp "$MODULE_SRC_DIR/$rel" "$dst_mod/$rel"
  done

  mkdir -p "$FOREVER_SOURCE_DIR/docker"
  cp "$ENTRYPOINT_SRC" "$FOREVER_SOURCE_DIR/docker/forever-entrypoint.sh"
  chmod +x "$FOREVER_SOURCE_DIR/docker/forever-entrypoint.sh"
  cp "$DOCKERFILE_SRC" "$FOREVER_SOURCE_DIR/Dockerfile.ai-mmo-forever"

  echo "[setup-forever] Staged AiSoulBridge and Docker build files into $FOREVER_SOURCE_DIR."
}

check_stage() {
  require_source_tree

  check_ini_header "$MODULE_SRC_DIR/conf/ai_soul_bridge.conf.dist"
  check_ini_header "$MODULE_SRC_DIR/conf/zz-ai-soul-bridge.conf"

  local failed_patch
  if ! failed_patch="$(verify_patch_stack_applied)"; then
    echo "ERROR: $(basename "$failed_patch") is not applied in $FOREVER_SOURCE_DIR" >&2
    exit 1
  fi

  local dst_mod="$FOREVER_SOURCE_DIR/src/modules/AiSoulBridge"
  for rel in "${MODULE_FILES[@]}"; do
    if [ ! -f "$dst_mod/$rel" ]; then
      echo "ERROR: missing staged module file: $dst_mod/$rel" >&2
      exit 1
    fi
    if ! cmp -s "$MODULE_SRC_DIR/$rel" "$dst_mod/$rel"; then
      echo "ERROR: staged module file differs from tracked source: $rel" >&2
      exit 1
    fi
  done

  if [ ! -f "$FOREVER_SOURCE_DIR/docker/forever-entrypoint.sh" ] ||
     ! cmp -s "$ENTRYPOINT_SRC" "$FOREVER_SOURCE_DIR/docker/forever-entrypoint.sh"; then
    echo "ERROR: docker/forever-entrypoint.sh missing or out of sync in $FOREVER_SOURCE_DIR" >&2
    exit 1
  fi

  if [ ! -f "$FOREVER_SOURCE_DIR/Dockerfile.ai-mmo-forever" ] ||
     ! cmp -s "$DOCKERFILE_SRC" "$FOREVER_SOURCE_DIR/Dockerfile.ai-mmo-forever"; then
    echo "ERROR: Dockerfile.ai-mmo-forever missing or out of sync in $FOREVER_SOURCE_DIR" >&2
    exit 1
  fi

  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    local tmp_env
    tmp_env="$(mktemp)"
    cat > "$tmp_env" <<EOF
MYSQL_PASSWORD=check_only_password
SIDECAR_INTERNAL_TOKEN=check_only_token
FOREVER_SOURCE_DIR=$FOREVER_SOURCE_DIR
EOF
    docker compose \
      --project-directory "$PROJECT_ROOT/runtime/forever" \
      --env-file "$tmp_env" \
      -f "$COMPOSE_FILE" \
      config --quiet
    rm -f "$tmp_env"
  fi

  echo "WoW Forever runtime check passed ($FOREVER_SOURCE_DIR)."
}

case "$MODE" in
  --download)
    download_source_archive
    ;;
  --apply)
    apply_stage
    check_stage
    ;;
  --check)
    check_stage
    ;;
  *)
    echo "Usage: $0 [--apply|--check|--download]" >&2
    exit 2
    ;;
esac

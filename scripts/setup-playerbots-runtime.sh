#!/usr/bin/env bash
# Reconstruct or validate the ignored Playerbots AzerothCore runtime at the
# exact revisions used by AI MMO, apply the tracked runtime patches, and install
# the canonical Compose/config overlay. Safe to rerun.

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME="$PROJECT_ROOT/azerothcore"
LOCK="$PROJECT_ROOT/runtime/playerbots.lock"

if [[ -f "$PROJECT_ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$PROJECT_ROOT/.env"
  set +a
fi

# shellcheck source=/dev/null
source "$LOCK"

checkout_repo() {
  local path="$1" url="$2" ref="$3"
  if [ ! -d "$path/.git" ]; then
    git clone "$url" "$path"
    git -C "$path" checkout --detach "$ref"
    return
  fi

  local actual
  actual="$(git -C "$path" rev-parse HEAD)"
  if [ "$actual" != "$ref" ]; then
    echo "ERROR: $path is at $actual; expected $ref." >&2
    echo "       Move it aside explicitly before reconstructing the pinned runtime." >&2
    exit 1
  fi
}

apply_once() {
  local repo="$1" patch="$2"
  local marker_path="${3:-}" marker="${4:-}"
  if [ -n "$marker_path" ] && grep -Fq -- "$marker" "$repo/$marker_path"; then
    return
  fi
  if git -C "$repo" apply --reverse --check "$patch" >/dev/null 2>&1; then
    return
  fi
  git -C "$repo" apply --check "$patch"
  git -C "$repo" apply "$patch"
}

# Insert-only patches can still apply after their binding context moves. Check
# every definition and binding, not just reverse applicability or one marker.
# Partial/duplicate installs require explicit repair; never add to them blindly.
apply_once_complete() {
  local repo="$1" patch="$2"
  shift 2
  local -a apply_options=()
  if [ "${1:-}" = "--unidiff-zero" ]; then
    apply_options=(--unidiff-zero)
    shift
  fi
  local path marker count present=0 expected=$(($# / 2))
  if [ "$#" -eq 0 ] || [ $(($# % 2)) -ne 0 ]; then
    echo "ERROR: complete patch check requires path/marker pairs" >&2
    return 1
  fi
  local -a checks=("$@")
  while [ "$#" -gt 0 ]; do
    path="$1" marker="$2"
    shift 2
    [ -f "$repo/$path" ] || return 1
    count=$(grep -Fc -- "$marker" "$repo/$path" || true)
    case "$count" in
      0) ;;
      1) present=$((present + 1)) ;;
      *) echo "ERROR: duplicate native patch marker in $path" >&2; return 1 ;;
    esac
  done
  if [ "$present" -eq "$expected" ]; then return; fi
  if [ "$present" -ne 0 ]; then
    echo "ERROR: partial native patch installation: $(basename "$patch")" >&2
    return 1
  fi
  git -C "$repo" apply --check "${apply_options[@]}" "$patch"
  git -C "$repo" apply "${apply_options[@]}" "$patch"
  # Validate both the method and Lua registration after a fresh installation.
  set -- "${checks[@]}"
  while [ "$#" -gt 0 ]; do
    count=$(grep -Fc -- "$2" "$repo/$1" || true)
    if [ "$count" != 1 ]; then
      echo "ERROR: native patch postcondition failed in $1" >&2
      return 1
    fi
    shift 2
  done
}

# Patch payloads are themselves checked by `git diff --check`, so an added
# patch file cannot contain whitespace-only context lines. This narrow helper
# is reserved for exact-line replacements against the locked Playerbots ref.
apply_once_unidiff_zero() {
  local repo="$1" patch="$2" marker_path="$3" marker="$4"
  if grep -Fq -- "$marker" "$repo/$marker_path"; then
    return
  fi
  if git -C "$repo" apply --reverse --check --unidiff-zero "$patch" >/dev/null 2>&1; then
    return
  fi
  git -C "$repo" apply --check --unidiff-zero "$patch"
  git -C "$repo" apply --unidiff-zero "$patch"
}

if [ ! -d "$RUNTIME/.git" ]; then
  checkout_repo "$RUNTIME" "$AZEROTHCORE_URL" "$AZEROTHCORE_REF"
else
  actual="$(git -C "$RUNTIME" rev-parse HEAD)"
  if [ "$actual" != "$AZEROTHCORE_REF" ]; then
    echo "ERROR: runtime is at $actual; expected $AZEROTHCORE_REF." >&2
    echo "       Move it aside explicitly before reconstructing the pinned runtime." >&2
    exit 1
  fi
fi

checkout_repo "$RUNTIME/modules/mod-playerbots" "$MOD_PLAYERBOTS_URL" "$MOD_PLAYERBOTS_REF"
checkout_repo "$RUNTIME/modules/mod-ale" "$MOD_ALE_URL" "$MOD_ALE_REF"
checkout_repo "$RUNTIME/modules/mod-ah-bot" "$MOD_AHBOT_URL" "$MOD_AHBOT_REF"

install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoSoulAuthority.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoSoulAuthority.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoGathering.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoGathering.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoNativeTime.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoNativeTime.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoNativeMeleeImpactNative.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoNativeMeleeImpactNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoNativeCombatTimeNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoNativeCombatTimeNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoNativeTimeNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoNativeTimeNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoNativeFollowTimeNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoNativeFollowTimeNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoNativeTimeLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoNativeTimeLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoContinuousDuel.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoContinuousDuel.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoChatDeliveryLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoChatDeliveryLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCoordinationBinding.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoCoordinationBinding.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCoordinationTime.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoCoordinationTime.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCoordinationNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoCoordinationNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCoordinationLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoCoordinationLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCoordinationFollow.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoCoordinationFollow.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCoordinationFollowLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoCoordinationFollowLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCoordinationAttack.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoCoordinationAttack.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCoordinationAttackNative.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoCoordinationAttackNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCoordinationAttackLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoCoordinationAttackLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonAuthority.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonAuthority.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonMailbox.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonMailbox.h"
for header in AiMmoDungeonEncounterAuthority AiMmoDungeonEncounterMailbox AiMmoDungeonEncounterGate AiMmoDungeonEncounterTransport AiMmoDungeonEncounterReplay; do
  install -m 644 "$PROJECT_ROOT/runtime/native/$header.h" "$RUNTIME/src/server/game/Entities/Player/$header.h"
done
for header in AiMmoDungeonLoot AiMmoDungeonLootReplay AiMmoDungeonLootConsent; do
  install -m 644 "$PROJECT_ROOT/runtime/native/$header.h" "$RUNTIME/src/server/game/Entities/Player/$header.h"
done
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonReplay.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonReplay.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonGate.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonGate.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonProposal.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonProposal.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoContinuousDuelReceipt.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoContinuousDuelReceipt.h"
apply_once_unidiff_zero "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-soul-authority.patch" \
  "src/server/game/Entities/Player/Player.h" "AiMmoSoulAuthority::Ledger soulChatAuthority;"
apply_once_unidiff_zero "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-soul-authority.patch" \
  "src/LuaEngine/methods/PlayerMethods.h" "int IssueSoulGroupCommand"
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-soul-authority.patch" \
  "src/Bot/PlayerbotAI.cpp" "bool PlayerbotAI::HandleSoulChatCommand"

apply_once "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-docker-lua52.patch"
apply_once_unidiff_zero "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-bounded-build-jobs.patch" \
  "apps/docker/Dockerfile" 'cmake --build . --config "$CTYPE" -j 8'
apply_once "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-docker-runtime-curl.patch"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoSpellCompletion.h" "$RUNTIME/src/server/game/Spells/AiMmoSpellCompletion.h"
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-spell-completion.patch" \
  "src/server/game/Spells/Spell.h" '#include "AiMmoSpellCompletion.h"' \
  "src/server/game/Spells/Spell.h" 'std::shared_ptr<AiMmoSpellCompletion const> ObserveAiMmoCompletion()' \
  "src/server/game/Spells/Spell.h" 'std::shared_ptr<AiMmoSpellCompletion> m_aiMmoCompletion;' \
  "src/server/game/Spells/Spell.cpp" 'm_aiMmoCompletion->Complete(ok);'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoTradeCompletion.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoTradeCompletion.h"
apply_once "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-trade-completion.patch"
apply_once "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-lfg-solo-fast-match.patch" \
  "src/server/game/DungeonFinding/LFGQueue.cpp" "AI MMO solo fast match formed an authoritative five-player proposal"
apply_once_unidiff_zero "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-lfg-teleport-outcome.patch" \
  "src/server/game/DungeonFinding/LFGMgr.cpp" "AI MMO LFG teleport outcome=denied reason=invalid_dungeon"
apply_once_unidiff_zero "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-lfg-instance-reentry.patch" \
  "src/server/game/DungeonFinding/LFGMgr.cpp" "require an exact leader-instance match before using it"
apply_once_unidiff_zero "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-lfg-join-outcome.patch" \
  "src/server/game/DungeonFinding/LFGMgr.cpp" "AI MMO LFG join outcome=denied result={}"
apply_once "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-update-time-thread-safety.patch" \
  "src/server/game/Time/UpdateTime.cpp" "std::recursive_mutex updateTimeMutex;"
apply_once "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-channel-chat.patch" \
  "src/server/game/Chat/Channels/Channel.h" "bool CanSay(ObjectGuid who) const;"
apply_once "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-channel-moderation.patch" \
  "src/server/game/Chat/Channels/Channel.cpp" "_moderation && !member->second.IsModerator()"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-lua-headers.patch"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-channel-chat.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '"SendChatMessageToChannel"'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-whisper-delivery.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '"SendWhisperToPlayer"'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-whisper-eligibility.patch" \
  "src/LuaEngine/methods/UnitMethods.h" "target->isAcceptWhispers()"
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-directed-chat-witness.patch" \
  "src/LuaEngine/methods/UnitMethods.h" '#include "AiMmoChatDeliveryLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulDirectedChatContext",' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SendSoulDirectedChat",'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-coordination-binding.patch" \
  "src/LuaEngine/methods/UnitMethods.h" '#include "AiMmoCoordinationLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulCoordinationContext",' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "IssueSoulCoordinationCommand",'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-coordination-follow.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulCoordinationFollow",'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-coordination-attack.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulCoordinationAttack",'
apply_once_complete "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-coordination-binding.patch" \
  "src/Ai/Base/Actions/AttackAction.cpp" 'AiMmoCoordinationNative::TakeLeader' \
  "src/Ai/Base/Actions/FollowActions.cpp" 'AiMmoCoordinationNative::TakeLeader' \
  "src/Ai/Base/Actions/FollowActions.cpp" 'distance = bot->GetDistance(leader);'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-chat-audience.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '"SharesChatChannel"'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-preserve-progress.patch"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-native-cohort-initialization.patch" \
  "src/Bot/RandomPlayerbotMgr.cpp" 'GetEventValue(botId, "ai_mmo_initialize")'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-activity-diagnostics.patch"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-objective-snapshot.patch" \
  "src/Bot/PlayerbotAI.cpp" "format=native-objective-v1"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-travel-snapshot.patch" \
  "src/Bot/PlayerbotAI.cpp" 'out << " travel_set="'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-load-diagnostics-upgrade.patch"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoObjectiveSnapshot.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoObjectiveSnapshot.h"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-objective-snapshot-cadence.patch" \
  "src/Bot/PlayerbotAI.cpp" 'std::getenv("AI_MMO_OBJECTIVE_PRIORITY_GUIDS")'
if grep -Fq 'Keep the two explicitly selected living-world participants hydrated' \
  "$RUNTIME/modules/mod-playerbots/src/Bot/PlayerbotAI.cpp"; then
  git -C "$RUNTIME/modules/mod-playerbots" apply --check \
    "$PROJECT_ROOT/runtime/patches/mod-playerbots-remove-objective-priority-activity.patch"
  git -C "$RUNTIME/modules/mod-playerbots" apply \
    "$PROJECT_ROOT/runtime/patches/mod-playerbots-remove-objective-priority-activity.patch"
fi
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-objective-priority-activity.patch" \
  "src/Bot/PlayerbotAI.cpp" 'Keep only the exact two configured meeting actors hydrated'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-bot-party-leader.patch" \
  "src/Bot/PlayerbotAI.cpp" 'std::getenv("AI_MMO_BOT_PARTY_LEADER_GUID")'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-delegated-dungeon-leader.patch" \
  "src/Bot/PlayerbotAI.cpp" 'A real player can deliberately hand native party leadership'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonFormation.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoDungeonFormation.h"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-tank-anchor.patch" \
  "src/Bot/PlayerbotAI.cpp" 'Player* botOnlyTank = AiMmoDungeonFormation::TankAnchor'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-tank-movement.patch" \
  "src/Bot/PlayerbotAI.cpp" 'bool delegatedBotOnlyTank = false;'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-masterless-tank-movement.patch" \
  "src/Bot/PlayerbotAI.cpp" 'delegatedBotOnlyTank && !HasStrategy("grind"'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoPartyAbsence.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoPartyAbsence.h"
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-party-absence.patch" \
  "src/Bot/PlayerbotAI.cpp" 'AI MMO bounded human-party absence'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoLfgArrival.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoLfgArrival.h"
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-arrival-retry.patch" \
  "src/Bot/PlayerbotAI.cpp" 'AI MMO LFG arrival retry requested'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-instance-cohesion.patch" \
  "src/Bot/PlayerbotAI.cpp" 'AiMmoLfgArrival::ArrivedTogether'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-motion-gate.patch" \
  "src/Bot/PlayerbotAI.cpp" 'AiMmoLfgArrival::SafeToRequest('
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-ownership.patch" \
  "src/Ai/World/Rpg/NewRpgInfo.h" "std::string commitmentId;"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-progress-window.patch" \
  "src/Ai/World/Rpg/NewRpgInfo.h" "uint32 creditAtArrival{0};"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-reagent-travel.patch" \
  "src/Ai/Base/Actions/ChooseTravelTargetAction.cpp" "SelectAiMmoReagentVendor(bot, itemId)"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoQuestControl.h" "$RUNTIME/modules/mod-playerbots/src/Ai/World/Rpg/AiMmoQuestControl.h"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-cancellation.patch" \
  "src/Bot/PlayerbotAI.h" "AiMmoQuestControl::Ledger questControl;"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoQuestActivity.h" "$RUNTIME/modules/mod-playerbots/src/Ai/World/Rpg/AiMmoQuestActivity.h"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-activity.patch" \
  "src/Bot/PlayerbotAI.h" "AiMmoQuestActivity::Lease questActivity;"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-activity-atomic.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" 'One trigger performs both operations on the owning AI thread'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-reward-activity.patch" \
  "src/Bot/PlayerbotAI.cpp" 'Ready for turn-in is not rewarded'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-turnin-admission.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" 'A new soul-approved lease may finish an unrewarded quest'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-interaction-scope.patch" \
  "src/Ai/World/Rpg/Action/NewRpgBaseAction.cpp" 'One soul lease authorizes one held quest'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-reward-route.patch" \
  "src/Ai/World/Rpg/Action/NewRpgBaseAction.cpp" 'An exact leased reward objective may travel farther on this map'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-activity-retire.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" 'Retire only this actor'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-activity-enable.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" 'Enable execution only after exact native admission'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-fence-retirement.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" 'Expiry fencing must release the exact retired objective'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoQuestDispatch.h" "$RUNTIME/modules/mod-playerbots/src/Ai/World/Rpg/AiMmoQuestDispatch.h"
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-control-plane.patch" \
  "src/Bot/PlayerbotAI.cpp" 'Process bounded soul quest control before gameplay scheduling'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-solo-quest-activity.patch" \
  "src/Bot/PlayerbotAI.cpp" 'A continuous-soul lease may temporarily activate one otherwise-idle'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-activity-load-gate.patch" \
  "src/Bot/PlayerbotAI.cpp" 'AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-acquisition.patch" \
  "src/Ai/World/Rpg/Action/NewRpgBaseAction.cpp" 'Acquisition is separate, one-shot authority'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoReagentTravel.h" "$RUNTIME/modules/mod-playerbots/src/Ai/World/Rpg/AiMmoReagentTravel.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoRendezvous.h" "$RUNTIME/modules/mod-playerbots/src/Ai/World/Rpg/AiMmoRendezvous.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoRendezvousTarget.h" "$RUNTIME/modules/mod-playerbots/src/Ai/World/Rpg/AiMmoRendezvousTarget.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoMeetingPermit.h" "$RUNTIME/modules/mod-playerbots/src/Ai/World/Rpg/AiMmoMeetingPermit.h"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-reagent-activity.patch" \
  "src/Bot/PlayerbotAI.h" "std::shared_ptr<AiMmoReagentVendor> reagentVendor;"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-reagent-vendor-source.patch" \
  "src/Ai/Base/Actions/ChooseTravelTargetAction.cpp" "SelectAiMmoReagentVendor(Player* bot, uint32 item)"
# Earlier vendor-source installs can already have the marker above but still
# contain the quest-pair selector. Upgrade that exact gate without replaying the
# base activity patch or disturbing unrelated runtime changes.
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-reagent-single-buyer-upgrade.patch" \
  "src/Bot/PlayerbotAI.cpp" 'AiMmoReagentTravel::Selected(std::getenv("AI_MMO_REAGENT_ACTIVITY_GUID")'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-reagent-self-command.patch" \
  "src/Bot/PlayerbotAI.cpp" "AiMmoReagentTravel::SelfCommand(fromPlayer == bot"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-reagent-priority.patch" \
  "src/Ai/Base/Strategy/TravelStrategy.cpp" "class AiMmoReagentTravelPriority : public Multiplier"
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-rendezvous.patch" \
  "src/Ai/Base/Strategy/TravelStrategy.cpp" "class AiMmoRendezvousPriority : public Multiplier"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-rendezvous-selection.patch" \
  "src/Ai/Base/Strategy/TravelStrategy.cpp" "AiMmoRendezvous::ShouldScheduleTravel(meeting->leg.state"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-rendezvous-flying.patch" \
  "src/Ai/Base/Actions/MoveToTravelTargetAction.cpp" 'target->getDestination() != &meeting->destination'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-rendezvous-activity.patch"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-rendezvous-load-gate-upgrade.patch"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-rendezvous-solo-pause.patch"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-rendezvous-cancellation-upgrade.patch"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-reagent-approach.patch"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-reagent-expiry.patch"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-grind-activity.patch" \
  "src/Bot/PlayerbotAI.cpp" "activityType == GRIND_ACTIVITY"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-target.patch" \
  "src/Ai/Base/Value/GrindTargetValue.cpp" 'ownedQuestTarget'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoOwnedQuestTarget.h" "$RUNTIME/modules/mod-playerbots/src/Ai/Base/Value/AiMmoOwnedQuestTarget.h"
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-grind-scope.patch" \
  "src/Ai/Base/Value/GrindTargetValue.cpp" 'A soul-owned quest permits only its unfinished kill or collection'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-loot-safety.patch" \
  "src/Ai/Base/Value/GrindTargetValue.cpp" 'Direct native loot inspection never owns a shared AI context'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-spawn.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" 'An attributed kill objective needs a real spawn altitude'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-nonkill.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" 'The altitude correction owns kill targets only'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-preserve-party-login.patch" \
  "src/Bot/PlayerbotMgr.cpp" 'bool allRandomAccounts = true;'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-preserve-lfg-login.patch" \
  "src/Bot/PlayerbotMgr.cpp" 'Persisted LFG acceptance survives an offline leader at login'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-cohort-lfg-login-fence.patch" \
  "src/Bot/PlayerbotMgr.cpp" 'Stale persisted LFG groups from a prior boot have no active native'
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-collection-route.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" "Owned collection objectives route to a real item-source spawn"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-creature-collection-route.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" "Owned creature collection sources retain their native spawn altitude"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-survivor-rescue.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" "Soul-owned survivor rescue uses the native healing mechanic"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-combat-motor.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" "Supply only the missing leased motor"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-owned-quest-finisher-route.patch" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" "Owned reward routes prefer exact native finisher spawns"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-objective-clear-diagnostic.patch" \
  "src/Bot/PlayerbotAI.cpp" "Record only the exact native lease before the existing full reset"
apply_once_complete "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-acquisition-diagnostic.patch" \
  "src/Ai/World/Rpg/Action/NewRpgBaseAction.cpp" "Exact acquisition observation only; never alter action or authority state" \
  "src/Ai/World/Rpg/Action/NewRpgAction.cpp" "RecordSoulQuestAcquisition(AiMmoQuestActivity::AcquisitionStage::ActionEntered);"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-quest-reward-witness.patch" \
  "src/Ai/World/Rpg/Action/NewRpgBaseAction.cpp" "questActivity.RecordObjectiveComplete(now, questID,"
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-owned-auction.patch" \
  "src/LuaEngine/methods/PlayerMethods.h" '#include "AuctionHouseMgr.h"' \
  "src/LuaEngine/methods/PlayerMethods.h" '#include "Config.h"' \
  "src/LuaEngine/methods/PlayerMethods.h" 'int SubmitOwnedAuction(' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitOwnedAuction", &LuaPlayer::SubmitOwnedAuction }'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-craft-reagent-purchase.patch" \
  "src/LuaEngine/methods/PlayerMethods.h" 'int CraftReagentPurchase(' \
  "src/LuaEngine/methods/PlayerMethods.h" 'int QuoteCraftReagent(' \
  "src/LuaEngine/methods/PlayerMethods.h" 'int BuyCraftReagent(' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "QuoteCraftReagent", &LuaPlayer::QuoteCraftReagent }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "BuyCraftReagent", &LuaPlayer::BuyCraftReagent }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-stale-timer-guard.patch" \
  "src/LuaEngine/hooks/ServerHooks.cpp" "Dropping stale timed event ref={}"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-missing-call-stack-guard.patch" \
  "src/LuaEngine/LuaEngine.cpp" "Dropping call with missing function"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-noncallable-result-guard.patch" \
  "src/LuaEngine/LuaEngine.cpp" "Preserve the result-count contract"
# The quote upgrade changes the original training method. Check the final form
# before testing the base patch so repeated installs do not reapply either one.
if ! git -C "$RUNTIME/modules/mod-ale" apply --reverse --check "$PROJECT_ROOT/runtime/patches/mod-ale-craft-training-quote.patch" >/dev/null 2>&1; then
  # Training was inserted after ReadCraftRecipe and changes its trailing patch
  # context. An already-installed training method proves that base stage ran.
  if ! git -C "$RUNTIME/modules/mod-ale" apply --reverse --check "$PROJECT_ROOT/runtime/patches/mod-ale-craft-training.patch" >/dev/null 2>&1; then
    apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-craft-recipe.patch"
  fi
  apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-craft-training.patch"
  apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-craft-training-quote.patch"
fi
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-pvp-trial.patch"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-seed.patch" \
  "src/Bot/RandomPlayerbotMgr.cpp" "An autonomous realm may have no human already in LFG"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-compatible-types.patch" \
  "src/Bot/RandomPlayerbotMgr.cpp" "dungeon->TypeID != lfg::LFG_TYPE_DUNGEON && dungeon->TypeID != lfg::LFG_TYPE_HEROIC"
if grep -Fq 'dungeon->TypeID != lfg::LFG_TYPE_RANDOM && dungeon->TypeID != lfg::LFG_TYPE_DUNGEON' \
  "$RUNTIME/modules/mod-playerbots/src/Bot/RandomPlayerbotMgr.cpp"; then
  git -C "$RUNTIME/modules/mod-playerbots" apply --check \
    "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-deduplicate.patch"
  git -C "$RUNTIME/modules/mod-playerbots" apply \
    "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-deduplicate.patch"
fi
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-packet-cap.patch" \
  "src/Ai/Base/Actions/LfgActions.cpp" "if (list.size() >= 50)"
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-lock-aware-selection.patch" \
  "src/Ai/Base/Actions/LfgActions.cpp" "Match the core's compatibility check before consuming"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoLfgRoleReadiness.h" "$RUNTIME/modules/mod-playerbots/src/Ai/Base/Actions/AiMmoLfgRoleReadiness.h"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-role-readiness.patch" \
  "src/Ai/Base/Actions/LfgActions.cpp" "Initialize only untouched random bots"
if ! grep -Fq "stable 1/4 cohort" \
  "$RUNTIME/modules/mod-playerbots/src/Ai/Base/Actions/LfgActions.cpp"; then
  apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-tank-seed.patch" \
    "src/Ai/Base/Actions/LfgActions.cpp" "stable 1/16 cohort"
  apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-tank-cohort.patch" \
    "src/Ai/Base/Actions/LfgActions.cpp" "stable 1/4 cohort"
fi
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-tank-preserve-build.patch" \
  "src/Ai/Base/Actions/LfgActions.cpp" "Never reseed a build with existing talent points."
apply_once_complete "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-lfg-earned-cohort.patch" \
  "src/Ai/Base/Actions/LfgActions.cpp" "Stored proposal: preserve earned cohort state." \
  "src/Ai/Base/Actions/LfgActions.cpp" "Packet proposal: preserve earned cohort state."
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-cadence.patch" \
  "src/Ai/Base/Strategy/LfgStrategy.cpp" "persistent autonomous realm needs enough concurrent participants"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-telemetry.patch" \
  "src/Bot/RandomPlayerbotMgr.cpp" "LFG authoritative state: tracked={}"
if ! grep -Fq 'Synthetic Playerbots live in PlayerbotHolder rather than WorldSessionMgr' \
  "$RUNTIME/modules/mod-playerbots/src/Bot/RandomPlayerbotMgr.cpp"; then
  apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-session-telemetry.patch" \
    "src/Bot/RandomPlayerbotMgr.cpp" "sWorldSessionMgr->GetAllSessions()"
fi
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-playerbot-telemetry.patch" \
  "src/Bot/RandomPlayerbotMgr.cpp" "Synthetic Playerbots live in PlayerbotHolder rather than WorldSessionMgr"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-autonomous-lfg-proposals.patch" \
  "src/Script/Playerbots.cpp" "An autonomous realm may legitimately form a native LFG party"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-urgent-group-packets.patch" \
  "src/Bot/PlayerbotAI.cpp" "Role checks and proposals have short server-side deadlines"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-direct-ready-check.patch" \
  "src/Bot/PlayerbotAI.cpp" "Observe the packet delivered to this bot"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoCraftCast.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoCraftCast.h"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-craft-production.patch"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoMaterialTrade.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoMaterialTrade.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoMaterialTradeLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoMaterialTradeLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoMaterialTradePermit.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoMaterialTradePermit.h"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-material-trade.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "StartMaterialTrade", &LuaPlayer::StartMaterialTrade }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoRendezvousLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoRendezvousLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoSoulPvp.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoSoulPvp.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoSoulPvpLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoSoulPvpLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoGatheringObservation.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoGatheringObservation.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoGatheringObservationLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoGatheringObservationLua.h"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-soul-pvp.patch" \
  "src/Ai/Base/Actions/BattleGroundJoinAction.cpp" 'AiMmoSoulPvp::Selected'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-soul-pvp.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "QueueSoulWarsong", &LuaPlayer::QueueSoulWarsong }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-soul-pvp-idle.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulWarsongIdle", &LuaPlayer::ReadSoulWarsongIdle }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-gathering-observation.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulGatheringObservation", &LuaPlayer::ReadSoulGatheringObservation }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonObservationLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoDungeonObservationLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonProgress.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoDungeonProgress.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonRole.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoDungeonRole.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonReadiness.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoDungeonReadiness.h"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-observation.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulDungeonObservation", &LuaPlayer::ReadSoulDungeonObservation }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-instance-observation.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulDungeonInstanceObservation", &LuaPlayer::ReadSoulDungeonInstanceObservation }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-encounter-observation.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulDungeonEncounterObservation", &LuaPlayer::ReadSoulDungeonEncounterObservation }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonQueue.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoDungeonQueue.h"
apply_once_unidiff_zero "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-queue-helper.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoDungeonQueue.h"'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonMailboxLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoDungeonMailboxLua.h"
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-mailbox.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoDungeonMailboxLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitSoulDungeonAuthority", &LuaPlayer::SubmitSoulDungeonAuthority }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "DispatchSoulDungeonAuthority", &LuaPlayer::DispatchSoulDungeonAuthority }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "CancelSoulDungeonAuthority", &LuaPlayer::CancelSoulDungeonAuthority }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulDungeonAuthority", &LuaPlayer::ReadSoulDungeonAuthority }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoMeetingSite.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoMeetingSite.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoRecoveryLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoRecoveryLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoInstanceExit.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoInstanceExit.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoInstanceExitNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoInstanceExitNative.h"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-instance-exit.patch" \
  "src/Bot/PlayerbotAI.cpp" 'if (AiMmoInstanceExit::Drive(this)) return;'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoGatheringObservation.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoGatheringObservation.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoGatheringNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoGatheringNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoGatheringLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoGatheringLua.h"
apply_once_unidiff_zero "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-gathering-execution.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ExecuteSoulGathering", &LuaPlayer::ExecuteSoulGathering }'
apply_once_unidiff_zero "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-gathering-custody.patch" \
  "src/server/game/Entities/Player/Player.h" 'AiMmoGathering::Ledger soulGathering;'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-gathering-motor.patch" \
  "src/Bot/PlayerbotAI.cpp" 'if (AiMmoGathering::Drive(this)) return;'
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-continuous-duel-receipts.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.h" 'AiMmoContinuousDuel::Ledger soulDuel;' \
  "src/server/game/Entities/Player/Player.cpp" 'AiMmoContinuousDuel::NativeEnded(this, opponent, int(type));' \
  "src/server/game/Entities/Player/PlayerMisc.cpp" 'AiMmoContinuousDuel::NativeStarted(this, duel->Opponent);' \
  "src/server/game/Spells/SpellEffects.cpp" 'AiMmoContinuousDuel::NativeRequested(caster, target);' \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoContinuousDuel::NativeDamageFinish(he);'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoContinuousDuelNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoContinuousDuelNative.h"
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-dungeon-authority.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.h" '#include "AiMmoDungeonAuthority.h"' \
  "src/server/game/Entities/Player/Player.h" 'AiMmoDungeonAuthority::Ledger soulDungeon;'
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-dungeon-mailbox.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.h" '#include "AiMmoDungeonMailbox.h"' \
  "src/server/game/Entities/Player/Player.h" 'AiMmoDungeonAuthority::Mailbox soulDungeonMail;'
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-dungeon-encounter-mailbox.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.h" '#include "AiMmoDungeonEncounterMailbox.h"' \
  "src/server/game/Entities/Player/Player.h" 'AiMmoDungeonEncounterAuthority::Mailbox soulEncounterMail;'
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-dungeon-proposal-gate.patch" --unidiff-zero \
  "src/server/game/DungeonFinding/LFGQueue.cpp" 'AiMmoDungeonAuthority::AllowProposal(proposal.queues.guids, proposal.dungeonId)' \
  "src/server/game/DungeonFinding/LFGMgr.cpp" 'AiMmoDungeonAuthority::AllowProposal(soulProposalBodies, proposal.dungeonId)'
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-lfg-solo-fast-match-ready.patch" --unidiff-zero \
  "src/server/game/DungeonFinding/LFGQueue.cpp" 'Player* newPlayer = ObjectAccessor::FindConnectedPlayer(newGuid);' \
  "src/server/game/DungeonFinding/LFGQueue.cpp" 'Player* candidatePlayer = ObjectAccessor::FindConnectedPlayer(candidate);'
apply_once_complete "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-dungeon-exact-join.patch" --unidiff-zero \
  "src/Ai/Base/Actions/LfgActions.cpp" '#include "AiMmoDungeonProposal.h"' \
  "src/Ai/Base/Actions/LfgActions.cpp" 'A guarded soul may submit only its one-shot exact-content adapter.'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoContinuousDuelLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoContinuousDuelLua.h"
apply_once_complete "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-continuous-duel.patch" --unidiff-zero \
  "src/Bot/PlayerbotAI.cpp" 'if (AiMmoContinuousDuel::Drive(this)) return;' \
  "src/Ai/Base/Actions/AcceptDuelAction.cpp" 'if (bot->soulDuel.Active() || (AiMmoContinuousDuel::Enabled() &&'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonRole.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoDungeonRole.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonReadiness.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoDungeonReadiness.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonQueue.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoDungeonQueue.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonMailboxNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoDungeonMailboxNative.h"
apply_once_complete "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-dungeon-mailbox.patch" --unidiff-zero \
  "src/Bot/PlayerbotAI.cpp" '#include "AiMmoDungeonMailboxNative.h"' \
  "src/Bot/PlayerbotAI.cpp" 'AiMmoDungeonAuthority::Pulse(this);'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonEncounterNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoDungeonEncounterNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonEncounterImpact.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonEncounterImpact.h"
if ! grep -Fq 'ScopedCastImpact soulCastImpact' "$RUNTIME/src/server/game/Spells/Spell.cpp"; then
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-dungeon-encounter-impact.patch" --unidiff-zero \
  "src/server/game/Entities/Unit/Unit.cpp" '#include "AiMmoDungeonEncounterImpact.h"' \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoDungeonEncounterAuthority::AllowsMeleeImpact(attacker, victim)' \
  "src/server/game/Spells/Spell.cpp" 'if (AiMmoDungeonEncounterAuthority::GuardedOwner(m_caster)) return SPELL_FAILED_DONT_REPORT;'
fi
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonEncounterSpell.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonEncounterSpell.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonEncounterCastNative.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonEncounterCastNative.h"
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-dungeon-encounter-cast.patch" --unidiff-zero \
  "src/server/game/Spells/Spell.h" 'bool BindSoulDungeonCastAction(std::string const& id)' \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoDungeonEncounterAuthority::UpdateCastAction(this);' \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoDungeonEncounterAuthority::AllowsEncounterDamage(attacker, victim, damagetype, spellProto)' \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoDungeonEncounterAuthority::AllowsEncounterHeal(healer, victim)' \
  "src/server/game/Spells/Spell.cpp" 'ScopedCastImpact soulCastImpact' \
  "src/server/game/Spells/Spell.cpp" 'AiMmoDungeonEncounterAuthority::AllowsSpellCast(m_caster, m_spellInfo, m_soulDungeonCastAction'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonEncounterDefeatNative.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonEncounterDefeatNative.h"
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-dungeon-encounter-defeat.patch" --unidiff-zero \
  "src/server/game/Entities/Unit/Unit.cpp" '#include "AiMmoDungeonEncounterDefeatNative.h"' \
  "src/server/game/Entities/Unit/Unit.cpp" 'ScopedNativeDefeat soulNativeDefeat(killer, victim, attackType, spellProto, spell);'
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-coordination-attack.patch" \
  "src/server/game/Entities/Unit/Unit.cpp" '#include "AiMmoCoordinationAttackNative.h"' \
  "src/server/game/Entities/Unit/Unit.cpp" 'auto soulCoordinationImpact = AiMmoCoordinationAttack::BeforeDamage' \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoCoordinationAttack::AfterDamage(soulCoordinationImpact, attacker, victim); // lethal native impact' \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoCoordinationAttack::AfterDamage(soulCoordinationImpact, attacker, victim); // nonlethal native impact' \
  "src/server/game/Spells/Spell.h" 'uint64 AiMmoCreatedSteady() const' \
  "src/server/game/Spells/Spell.h" 'uint64 const m_aiMmoCreatedSteady = AiMmoSpellCompletion::ClockNow();'
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-native-melee-time.patch" --unidiff-zero \
  "src/server/game/Entities/Unit/Unit.cpp" '#include "AiMmoNativeMeleeImpactNative.h"' \
  "src/server/game/Entities/Unit/Unit.cpp" 'auto soulTimeImpact = AiMmoNativeTime::BeforeMeleeDamage' \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoNativeTime::AfterMeleeDamage(soulTimeImpact, attacker, victim); // lethal timing witness' \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoNativeTime::AfterMeleeDamage(soulTimeImpact, attacker, victim); // nonlethal timing witness'
apply_once_complete "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-dungeon-encounter-mailbox.patch" --unidiff-zero \
  "src/Bot/PlayerbotAI.cpp" '#include "AiMmoDungeonEncounterNative.h"' \
  "src/Bot/PlayerbotAI.cpp" 'if (AiMmoDungeonEncounterAuthority::Pulse(this)) return;'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonEncounterLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoDungeonEncounterLua.h"
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-encounter-mailbox.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoDungeonEncounterLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "BindSoulDungeonEncounterActor", &LuaPlayer::BindSoulDungeonEncounterActor }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitSoulDungeonEncounter", &LuaPlayer::SubmitSoulDungeonEncounter }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "AcknowledgeSoulDungeonEncounterConsume", &LuaPlayer::AcknowledgeSoulDungeonEncounterConsume }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "CancelSoulDungeonEncounter", &LuaPlayer::CancelSoulDungeonEncounter }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulDungeonEncounter", &LuaPlayer::ReadSoulDungeonEncounter }'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-loot-read.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulDungeonLoot", &LuaPlayer::ReadSoulDungeonLoot }'
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-dungeon-loot-custody.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.h" '#include "AiMmoDungeonLoot.h"' \
  "src/server/game/Entities/Player/Player.h" 'AiMmoDungeonLoot::Mailbox soulDungeonLoot;' \
  "src/server/game/Entities/Player/Player.cpp" 'soulDungeonLoot.Acquired('
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-owned-auction-loot-stack.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.cpp" 'CanStoreNewItem(INVENTORY_SLOT_BAG_0, slot, dest, item->itemid, item->count)'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonLootNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoDungeonLootNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionCollection.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoAuctionCollection.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionCollectionLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoAuctionCollectionLua.h"
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-auction-collection-witness.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.h" 'AiMmoAuctionCollection::Ledger soulAuctionCollection;' \
  "src/server/game/Handlers/MailHandler.cpp" 'player->soulAuctionCollection.Record('
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-auction-collection-witness.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoAuctionCollectionLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulAuctionCollectionWitness", &LuaPlayer::ReadSoulAuctionCollectionWitness }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionCollectNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoAuctionCollectNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionListing.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoAuctionListing.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionListingLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoAuctionListingLua.h"
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-auction-listing-witness.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.h" '#include "AiMmoAuctionListing.h"' \
  "src/server/game/Entities/Player/Player.h" 'AiMmoAuctionListing::Ledger soulAuctionListing;' \
  "src/server/game/Handlers/AuctionHouseHandler.cpp" '_player->soulAuctionListing.Record('
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-auction-listing-witness.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoAuctionListingLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulAuctionListingWitness", &LuaPlayer::ReadSoulAuctionListingWitness }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionCollectLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoAuctionCollectLua.h"
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-auction-collection-execution.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoAuctionCollectLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulAuctionCollectionOffer", &LuaPlayer::ReadSoulAuctionCollectionOffer }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitSoulAuctionCollection", &LuaPlayer::SubmitSoulAuctionCollection }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionPurchase.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoAuctionPurchase.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionPurchaseNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoAuctionPurchaseNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionPurchaseLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoAuctionPurchaseLua.h"
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-auction-purchase.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.h" '#include "AiMmoAuctionPurchase.h"' \
  "src/server/game/Entities/Player/Player.h" 'AiMmoAuctionPurchase::Ledger soulAuctionPurchase;'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-auction-purchase.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoAuctionPurchaseLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulAuctionPurchaseOffer", &LuaPlayer::ReadSoulAuctionPurchaseOffer }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitSoulAuctionPurchase", &LuaPlayer::SubmitSoulAuctionPurchase }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulAuctionPurchaseWitness", &LuaPlayer::ReadSoulAuctionPurchaseWitness }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionPickup.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoAuctionPickup.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionPickupNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoAuctionPickupNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionPickupLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoAuctionPickupLua.h"
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-auction-pickup.patch" --unidiff-zero \
  "src/server/game/Entities/Player/Player.h" '#include "AiMmoAuctionPickup.h"' \
  "src/server/game/Entities/Player/Player.h" 'AiMmoAuctionPickup::Ledger soulAuctionPickup;'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-auction-pickup.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoAuctionPickupLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulAuctionPickupOffer", &LuaPlayer::ReadSoulAuctionPickupOffer }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitSoulAuctionPickup", &LuaPlayer::SubmitSoulAuctionPickup }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulAuctionPickupWitness", &LuaPlayer::ReadSoulAuctionPickupWitness }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoDungeonLootLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoDungeonLootLua.h"
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-loot-execution.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoDungeonLootLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitSoulDungeonLoot", &LuaPlayer::SubmitSoulDungeonLoot }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "CancelSoulDungeonLoot", &LuaPlayer::CancelSoulDungeonLoot }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulDungeonLootReceipt", &LuaPlayer::ReadSoulDungeonLootReceipt }'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-encounter-melee.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitSoulDungeonMeleeAction", &LuaPlayer::SubmitSoulDungeonMeleeAction }'
apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-dungeon-encounter-approach.patch" --unidiff-zero \
  "src/server/game/Entities/Unit/Unit.cpp" 'AiMmoDungeonEncounterAuthority::UpdateApproachMovement(this);'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-encounter-approach.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitSoulDungeonApproachAction", &LuaPlayer::SubmitSoulDungeonApproachAction }'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-dungeon-encounter-cast.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '{ "SubmitSoulDungeonCastAction", &LuaPlayer::SubmitSoulDungeonCastAction }'
apply_once_unidiff_zero "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-continuous-duel.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ExecuteSoulDuelPair", &LuaPlayer::ExecuteSoulDuelPair }'
# Party departure binds immediately before the auction motor; install that
# exact prerequisite first on a clean runtime as well as an upgraded one.
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionTravel.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoAuctionTravel.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionTravelNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoAuctionTravelNative.h"
apply_once "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-auction-travel.patch" \
  "src/Bot/PlayerbotAI.cpp" 'if (AiMmoAuctionTravel::Drive(this)) return;'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoPartyDeparture.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoPartyDeparture.h"
apply_once_unidiff_zero "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-party-departure-entry-observation.patch" \
  "src/server/game/Entities/Player/Player.h" 'bool HasEntryPointTaxiPath() const'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoPartyDepartureNative.h" "$RUNTIME/modules/mod-playerbots/src/Bot/AiMmoPartyDepartureNative.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoPartyDepartureLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoPartyDepartureLua.h"
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-party-departure.patch" \
  "src/Bot/PlayerbotAI.h" 'AiMmoPartyDeparture::Ledger partyDeparture;'
apply_once_complete "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-party-departure-arrival.patch" --unidiff-zero \
  "src/Bot/PlayerbotAI.cpp" '#include "AiMmoPartyDepartureNative.h"' \
  "src/Bot/PlayerbotAI.cpp" 'if (AiMmoPartyDeparture::Drive(this)) return;'
apply_once_unidiff_zero "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-party-departure.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ExecuteSoulPartyDeparture", &LuaPlayer::ExecuteSoulPartyDeparture }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-soul-recovery.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ExecuteSoulRecovery", &LuaPlayer::ExecuteSoulRecovery }'
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoQuestExecutionLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoQuestExecutionLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionTravelLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoAuctionTravelLua.h"
install -m 644 "$PROJECT_ROOT/runtime/native/AiMmoAuctionVisitLua.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoAuctionVisitLua.h"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-quest-execution-observation.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadOwnedQuestExecution", &LuaPlayer::ReadOwnedQuestExecution }'
apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-native-time.patch" \
  "src/Bot/PlayerbotAI.cpp" 'AiMmoNativeTime::Pulse(this,elapsed);'
apply_once_unidiff_zero "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-native-time.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadSoulNativeTime", &LuaPlayer::ReadSoulNativeTime }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-quest-execution-revocation.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "RevokeOwnedQuestExecution", &LuaPlayer::RevokeOwnedQuestExecution }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-auction-travel.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "StartOwnedAuctionTrip", &LuaPlayer::StartOwnedAuctionTrip }'
apply_once_complete "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-mailbox-travel.patch" --unidiff-zero \
  "src/LuaEngine/LuaFunctions.cpp" '#include "AiMmoAuctionVisitLua.h"' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadOwnedAuctioneerForLot", &LuaPlayer::ReadOwnedAuctioneerForLot }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadOwnedMailboxForAuction", &LuaPlayer::ReadOwnedMailboxForAuction }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "StartOwnedMailboxTrip", &LuaPlayer::StartOwnedMailboxTrip }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadOwnedMailboxTrip", &LuaPlayer::ReadOwnedMailboxTrip }' \
  "src/LuaEngine/LuaFunctions.cpp" '{ "EndOwnedMailboxTrip", &LuaPlayer::EndOwnedMailboxTrip }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-instance-exit.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ExecuteSoulExit", &LuaPlayer::ExecuteSoulExit }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-rendezvous.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "ReadRendezvousPair", &LuaPlayer::ReadRendezvousPair }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-rendezvous-readiness.patch"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-meeting-site.patch"
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-meeting-permit.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "InstallRendezvousPermit", &LuaPlayer::InstallRendezvousPermit }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-rendezvous-start.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "StartRendezvousPair", &LuaPlayer::StartRendezvousPair }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-rendezvous-cancellation-upgrade.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "CancelRendezvousPair", &LuaPlayer::CancelRendezvousPair }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-material-stack-upgrade.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "PrepareMaterialTradeStack", &LuaPlayer::PrepareMaterialTradeStack }'
apply_once "$RUNTIME/modules/mod-ale" "$PROJECT_ROOT/runtime/patches/mod-ale-material-trade-permit.patch" \
  "src/LuaEngine/LuaFunctions.cpp" '{ "InstallMaterialTradePermit", &LuaPlayer::InstallMaterialTradePermit }'

cp "$PROJECT_ROOT/runtime/docker-compose.override.yml" "$RUNTIME/docker-compose.override.yml"
mkdir -p "$RUNTIME/env/dist/etc/modules"
# Durable native authority refuses writable-by-group/other replay parents.
# Normalize this exact owned directory, never its contents or another target.
if [[ -L "$RUNTIME/env/dist/logs" ]]; then
  echo "Refusing symlinked native replay/log parent." >&2
  exit 1
fi
mkdir -p -m 0755 "$RUNTIME/env/dist/logs"
if [[ ! -O "$RUNTIME/env/dist/logs" ]]; then
  echo "Native replay/log parent must be owned by the runtime setup user." >&2
  exit 1
fi
chmod go-w "$RUNTIME/env/dist/logs"
for module_config in mod_ale mod_ahbot; do
  if [ ! -f "$RUNTIME/env/dist/etc/modules/${module_config}.conf" ]; then
    case "$module_config" in
      mod_ale) module_dir="mod-ale" ;;
      mod_ahbot) module_dir="mod-ah-bot" ;;
    esac
    cp "$RUNTIME/modules/${module_dir}/conf/${module_config}.conf.dist" \
      "$RUNTIME/env/dist/etc/modules/${module_config}.conf"
  fi
done
PLAYERBOTS_CONF="$RUNTIME/env/dist/etc/modules/playerbots.conf"
if [ ! -f "$PLAYERBOTS_CONF" ]; then
  cp "$RUNTIME/modules/mod-playerbots/conf/playerbots.conf.dist" "$PLAYERBOTS_CONF"
fi

set_conf() {
  local key="$1" value="$2"
  if ! awk -F= -v target="$key" '
    {
      candidate = $1
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", candidate)
      if (candidate == target) found = 1
    }
    END { exit(found ? 0 : 1) }
  ' "$PLAYERBOTS_CONF"; then
    echo "ERROR: $PLAYERBOTS_CONF has no setting named $key." >&2
    exit 1
  fi
  perl -0pi -e "s/^\\Q${key}\\E\\s*=.*\$/${key} = ${value}/m" "$PLAYERBOTS_CONF"
}

BOT_MIN="${AI_MMO_MIN_RANDOM_BOTS:-30}"
BOT_MAX="${AI_MMO_MAX_RANDOM_BOTS:-50}"
BOT_ACCOUNTS="${AI_MMO_RANDOM_BOT_ACCOUNT_COUNT:-5}"
for value in "$BOT_MIN" "$BOT_MAX" "$BOT_ACCOUNTS"; do
  if ! [[ "$value" =~ ^[0-9]+$ ]]; then
    echo "ERROR: population overrides must be non-negative integers." >&2
    exit 1
  fi
done
if (( BOT_MIN > BOT_MAX || BOT_MAX > 3000 || BOT_ACCOUNTS < 1 || BOT_ACCOUNTS > 300 || BOT_MAX > BOT_ACCOUNTS * 10 )); then
  echo "ERROR: population overrides are outside supported bounds." >&2
  exit 1
fi
set_conf "AiPlayerbot.MinRandomBots" "$BOT_MIN"
set_conf "AiPlayerbot.MaxRandomBots" "$BOT_MAX"
set_conf "AiPlayerbot.RandomBotAccountCount" "$BOT_ACCOUNTS"
set_conf "AiPlayerbot.AddClassAccountPoolSize" "0"
set_conf "AiPlayerbot.RandomBotAccountPrefix" '"aimsouls"'
set_conf "AiPlayerbot.RandomBotAutologin" "1"
set_conf "AiPlayerbot.GroupInvitationPermission" "1"
set_conf "AiPlayerbot.KeepAltsInGroup" "1"
set_conf "AiPlayerbot.RandomBotGroupNearby" "1"
set_conf "AiPlayerbot.RandomBotInvitePlayer" "1"
set_conf "AiPlayerbot.InviteChat" "1"
# Grouping must not masquerade as actual travel or cooperative progression.
set_conf "AiPlayerbot.SummonWhenGroup" "0"
set_conf "AiPlayerbot.SyncQuestWithPlayer" "1"
set_conf "AiPlayerbot.ApplyInstanceStrategies" "1"
set_conf "AiPlayerbot.RandomBotJoinLfg" "1"
set_conf "AiPlayerbot.RandomBotSuggestDungeons" "0"
# Bias only newly initialized bodies toward a useful realm-wide level spread.
# The existing persistent population is never rerolled by these settings.
set_conf "AiPlayerbot.RandomBotMinLevelChance" "0.02"
set_conf "AiPlayerbot.RandomBotMaxLevelChance" "0.15"
# Roughly 22% of the ten-class account template initializes as a healer while
# preserving tanks and every DPS class. This prevents faction-local LFG pools
# from stalling on healer scarcity at large population sizes.
set_conf "AiPlayerbot.RandomClassSpecProb.2.0" "45"
set_conf "AiPlayerbot.RandomClassSpecProb.2.1" "30"
set_conf "AiPlayerbot.RandomClassSpecProb.2.2" "25"
set_conf "AiPlayerbot.RandomClassSpecProb.5.0" "45"
set_conf "AiPlayerbot.RandomClassSpecProb.5.1" "35"
set_conf "AiPlayerbot.RandomClassSpecProb.5.2" "20"
set_conf "AiPlayerbot.RandomClassSpecProb.7.0" "25"
set_conf "AiPlayerbot.RandomClassSpecProb.7.1" "25"
set_conf "AiPlayerbot.RandomClassSpecProb.7.2" "50"
set_conf "AiPlayerbot.RandomClassSpecProb.11.0" "20"
set_conf "AiPlayerbot.RandomClassSpecProb.11.1" "20"
set_conf "AiPlayerbot.RandomClassSpecProb.11.2" "45"
set_conf "AiPlayerbot.RandomClassSpecProb.11.3" "15"
# Soul context owns social advertisements; native combat, quests and group
# mechanics remain enabled. No disconnected canned recruitment/toxic chatter.
for setting in SuggestInstance SuggestQuest SuggestGrindMaterials SuggestGrindReputation SuggestSell SuggestSomething SuggestSomethingToxic SuggestToxicLinks SuggestThunderfury; do
  set_conf "AiPlayerbot.BroadcastChance${setting}" "0"
done
set_conf "AiPlayerbot.EnablePeriodicOnlineOffline" "0"
set_conf "AiPlayerbot.DisabledWithoutRealPlayer" "0"
set_conf "AiPlayerbot.AutoDoQuests" "1"
set_conf "AiPlayerbot.EnableNewRpgStrategy" "1"
# At four-figure populations, stock scheduling can run ten decision iterations
# per due bot and stall the single world thread long enough to expire native
# evidence. Spread equivalent autonomous work across ticks; dynamic react delay
# still accelerates combat and human-owned bots relative to idle world actors.
set_conf "AiPlayerbot.IterationsPerTick" "1"
set_conf "AiPlayerbot.ReactDelay" "1000"
# The soul bridge owns conversational replies. Leaving Playerbots' independent
# responder enabled makes every public message fan out through duplicate packet
# parsing and can starve the world loop at large population sizes.
set_conf "AiPlayerbot.RandomBotTalk" "0"
set_conf "AiPlayerbot.BotActiveAloneDurationSeconds" "30"
set_conf "AiPlayerbot.BotActiveAloneForceWhenInRadius" "150"
set_conf "AiPlayerbot.BotActiveAloneForceWhenInZone" "1"
set_conf "AiPlayerbot.RandomBotLoginAtStartup" "1"
set_conf "Playerbots.Updates.EnableDatabases" "0"

docker compose \
  --project-directory "$RUNTIME" \
  --env-file "$PROJECT_ROOT/.env" \
  -f "$RUNTIME/docker-compose.yml" \
  -f "$RUNTIME/docker-compose.override.yml" \
  config --quiet
echo "Playerbots runtime is pinned, patched, configured, and Compose-valid."

// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulQuest - the F6 owned quest family on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md, "F6 owned quests").
//
// Readers  quest_snapshot, quest_pair, quest_counters, owned_quest
// Leases   quest_activity, quest_acquire (continuous soul quest execution),
//          quest_pair_focus (the pair trial's quest focus), quest_cancel (the cancellation trial)
//
// Ported from runtime/native/AiMmoQuestActivity.h, AiMmoQuestControl.h, AiMmoQuestExecutionLua.h,
// AiMmoOwnedQuestTarget.h, AiMmoNativeCombatTimeNative.h (quest combat) and the mod-playerbots quest patches.
// PlayerbotV2 executes the soul's quest with its own quest machinery under the soul quest focus of
// runtime/forever/patches/0006-playerbot-v2-soul-quest-focus.patch; this module admits, fences, observes and ends it.

#pragma once

#include <cstdint>
#include <optional>
#include <string>

class Player;

namespace AiSoul
{

class Adapter;

/** The owned quest lease that saw the reward of `questId` (player.quest_complete `lease_id`, 3.3.5 decorate_completion). */
struct OwnedQuestReward
{
    std::string   lease_id;
    std::uint64_t objective_complete_at_ms = 0;
};

/**
 * Called from Adapter::OnQuestStatusChange when `questId` was rewarded (world thread): records the native completion
 * observation of the body's current owned quest lease (3.3.5 RecordObjectiveComplete before the reward opcode) and
 * answers its identity while the lease is still admitted.
 */
std::optional<OwnedQuestReward> OwnedQuestRewarded(Player* player, std::uint32_t questId);

void RegisterQuestFamily(Adapter& adapter);

} // namespace AiSoul

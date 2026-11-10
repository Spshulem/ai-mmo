// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulCoordination - Forever engine side of the coordination family (F4).
//
// Ported from the 3.3.5 natives runtime/native/AiMmoCoordination*.h, the
// patches azerothcore-coordination-attack, mod-playerbots-coordination-binding,
// mod-ale-coordination-*, and the engine reflexes of
// lua/scripts/06_playerbot_coordination.lua (dispatch, 12 x 500 ms completion
// polling, 94 x 500 ms native witness polling). The decisions live in the
// sidecar controller sidecar/src/adapter/controllers/coordination.ts.
//
//   reader  coordination_context {speaker, command?, quest_id?}
//   action  bot.coordinate {bot, speaker, command, intent, objective?, correlation_id,
//                           decision_id?, binding_required?, binding?, expires_at_ms?}
//   action  group.set_leader {group_of, leader, require}
//   action  bot.group_chat {bot, channel, text, members?}
//   events  coordination.outcome, coordination.witness, player.chat (group channels)
//
// The closed vocabulary is the 3.3.5 command set; PlayerbotV2 equivalents:
//   do follow / do stay / do flee / do attack my target / do pull my target
//       -> the V2 owner orders follow / stay / flee / attack / pull (sender = speaker)
//   do attack enemy flag carrier / do bg protect fc
//       -> a soul BgOrder HuntEFC / EscortFC on the V2 battleground coordinator
//   do bg tactics -> V2 bg-run mode (the registered BattlegroundScript drives play)
//   go x;y;z (Arathi Basin node) -> a soul BgOrder Regroup at the node

#pragma once

#include "Define.h"

#include <cstdint>
#include <string>
#include <vector>

class Group;
class Player;
class Unit;

namespace AiSoul
{

class Adapter;

namespace Coordination
{

/** 64-bit token of a 128-bit TrinityCore guid; stands in for 3.3.5's raw 64-bit guid. */
std::uint64_t GuidToken(Unit const* unit);

/** "party" | "raid" | "battleground" for a group ChatMsg, nullptr otherwise. */
char const* GroupChannel(std::uint32_t chatType);

struct GroupChatFacts
{
    std::vector<std::uint64_t> audience;  // online members in the speaker's team/map/instance
    std::string scope;                    // "map:instance:leader"
    std::string observation_json;         // chat_observation object
};

/** Native facts the sidecar needs to classify a group line (map thread of `speaker`). */
GroupChatFacts ObserveGroupChat(Player* speaker, Group const* group, std::uint32_t chatType);

/** Registers the reader, actions, pollers and the damage observer. */
void Register(Adapter& adapter);

} // namespace Coordination
} // namespace AiSoul

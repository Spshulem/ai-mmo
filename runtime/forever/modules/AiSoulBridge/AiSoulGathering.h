// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulGathering - F11 gathering on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md).
//
//   reader  gathering_nodes {range, max, spawn_id?}   AiMmoGatheringObservationLua.h ReadSoulGatheringObservation
//   lease   gather                                    ExecuteSoulGathering + AiMmoGathering::Drive (the motor),
//                                                     step `revoke` = RevokeSoulGathering
//   custody OnLootItem                                azerothcore-gathering-custody.patch (Player::StoreLootItem)
//   time    NativeTime SoloNavigation stage           AiMmoNativeTimeNative.h Capture, the gather branch
//
// World thread only.

#pragma once

#include <string>

class Item;
class Player;

namespace AiSoul
{

class SoulProtocol;

void RegisterGatheringFamily(SoulProtocol& protocol);

namespace Gathering
{
/** adapter.config action JSON: soul_gathering {enabled, max_tick_ms}. */
void Configure(std::string const& configJson);
/** PlayerScript::OnLootItem: after the normal native inventory insertion of a looted item. */
void OnLootItem(Player* player, Item* item);
}

} // namespace AiSoul

// SPDX-License-Identifier: GPL-2.0-or-later
// F15 material trade on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md, "F15 material trade").
//
//   reader  material_trade     28_material_trade.lua measure(): the supplier/recipient pair and its fence
//   reader  body_ready         25_profession_readiness.lua AI_MMO.profession_body_ready
//   reader  item_holdings      GetItemCount / CanUseItem / GetCoinage (18_item_demand.lua, 29_material_trade_trial.lua)
//   reader  stack_candidates   the inventory stack scan of 29_material_trade_trial.lua / 38_dynamic_delivery.lua
//   reader  craft_recipe       mod-ale-craft-recipe.patch ReadCraftRecipe
//   lease   material_trade     AiMmoMaterialTrade::Execute (+ InstallMaterialTradePermit for a dynamic delivery)
//   lease   stack_prepare      AiMmoMaterialTrade::PrepareStack
//
// The trade itself runs through PlayerbotV2's trade API (patch 0011) and the normal
// TrinityCore trade handlers; its receipt is the trade commit witness the same patch
// adds to TradeData (TradeCommitWitness.h), read exactly like AiMmoTradeCompletion.h.

#pragma once

#include <cstdint>
#include <functional>
#include <string>

class Player;

namespace AiSoul
{

class SoulProtocol;

void RegisterMaterialTradeFamily(SoulProtocol& protocol);

namespace MaterialTrade
{
/**
 * The F16 meeting permit check a dynamic delivery needs (3.3.5:
 * AiMmoRendezvous::MeetingPermitRegistry().Allows(guid, body, meetingOperation, spawn, now, true)). Installed by the
 * meetings family; until then every dynamic permit / dynamic stack preparation is refused (meeting_permit_missing).
 */
using MeetingPermitCheck = std::function<bool(Player* body, std::string const& meetingOperation, std::uint32_t spawn, std::uint64_t nowMs)>;
void SetMeetingPermitCheck(MeetingPermitCheck check);
}

} // namespace AiSoul

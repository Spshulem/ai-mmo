// SPDX-License-Identifier: GPL-2.0-or-later
// F7 dungeon preparation and F8 dungeon formation/cohesion on WoW Forever
// (docs/ADAPTER_PROTOCOL_V2.md, "F7/F8 dungeon preparation and formation").
//
//   reader  dungeon_readiness    AiMmoDungeonObservationLua.h ReadSoulDungeonObservation
//   reader  dungeon_instance     AiMmoDungeonObservationLua.h ReadSoulDungeonInstanceObservation
//   lease   dungeon_preparation  AiMmoDungeonMailboxLua.h Submit/Dispatch/Cancel/Read + AiMmoDungeonMailboxNative.h Pulse
//   tick    soul finder          AiMmoDungeonQueue.h + the LFG proposal gate (AiMmoDungeonProposal.h AllowProposal):
//                                the exact five, each queued with its role, are formed and brought in by
//                                PlayerbotV2's `.bot dungeon` finder (patch 0014 DungeonFinderQueueSouls)
//   tick    arrival retry        AiMmoLfgArrival.h (mod-playerbots-lfg-arrival-retry): a member left outside is brought
//                                to its leader's instance, bounded
//   login   formed-group fence   mod-playerbots-cohort-lfg-login-fence: a cohort body that logs in inside a soul-formed
//                                party without a current preparation leaves it
//   fence   queue class          mod-playerbots-dungeon-exact-join + the proposal gate: while the family is enabled a
//                                selected cohort body never joins PlayerbotV2's own LFG / group builders
//
// The engine-free core is AiSoulDungeonCore.h. World thread only.

#pragma once

#include "AiSoulDungeonCore.h"

#include <cstdint>
#include <optional>

class Player;

namespace AiSoul
{

class SoulProtocol;

void RegisterDungeonFamily(SoulProtocol& protocol);

namespace Dungeon
{
/** AI_MMO_SOUL_DUNGEON_ENABLED == "1" (AiMmoDungeonAuthority::NativeDungeonEnabled). Any thread. */
bool NativeDungeonEnabled();
/** The process-wide all-five gate (AiMmoDungeonAuthority::NativeGate), bound to this boot. */
AiMmoDungeonAuthority::Gate& NativeGate();
/** The preparation mailbox view of the body's current login (3.3.5 p->soulDungeonMail.Read()); nullopt when none. */
std::optional<AiMmoDungeonAuthority::Mailbox::View> PreparationOf(Player* body);
/** The body's native role bits (2 tank, 4 healer, 8 damage, 0 unknown): PlayerbotV2's own role. */
std::uint32_t NativeRole(Player* body);
/** Talent points the body has spent (the active trait config's ranks; 3.3.5: the three talent tabs). */
std::uint32_t TalentPoints(Player* body);
/** Whether the group was formed by the soul finder for a run of this boot or an earlier one. */
bool SoulFormedGroup(std::uint64_t groupLow);
/** Classes the family adds to the standing fence of a body (SoulClass::kQueue for a selected cohort body while enabled). */
std::uint32_t FenceExtra(std::uint64_t guidLow);
/** A body logged in: the formed-group login fence. */
void OnLogin(Player* player);
/** A body logged out: its preparation authority is withdrawn and its finder place left (3.3.5: Player teardown). */
void OnLogout(Player* player);
}

} // namespace AiSoul

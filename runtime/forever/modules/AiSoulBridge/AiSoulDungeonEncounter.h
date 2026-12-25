// SPDX-License-Identifier: GPL-2.0-or-later
// F9 dungeon encounter motor & F10 dungeon loot custody on WoW Forever
// (docs/ADAPTER_PROTOCOL_V2.md, "F9/F10 dungeon encounter & loot").
//
//   reader  dungeon_encounter   own instance+target observation and owner mailbox view (ReadSoulDungeonEncounter)
//   lease   dungeon_encounter   SubmitSoulDungeonEncounter + steps consume_ack / melee / approach / cast + cancel
//   reader  dungeon_loot        own attributed-defeat corpse loot read and receipt (ReadSoulDungeonLoot{,Receipt})
//   lease   dungeon_loot        SubmitSoulDungeonLoot + owner loot motor + cancel
//
// The engine-free core is AiSoulDungeonEncounterCore.h.

#pragma once

#include "AiSoulDungeonEncounterCore.h"

class Item;
class Player;

namespace AiSoul
{

class SoulProtocol;

void RegisterDungeonEncounterFamily(SoulProtocol& protocol);

namespace DungeonEncounter
{
/** A body logged out: withdraw any active encounter authority and drop per-login encounter/loot state. */
void OnLogout(Player* player);
/** After the normal native inventory insertion of a looted item (Player::StoreLootItem / PlayerScript::OnLootItem). */
void OnLootItem(Player* player, Item* item);
} // namespace DungeonEncounter

} // namespace AiSoul

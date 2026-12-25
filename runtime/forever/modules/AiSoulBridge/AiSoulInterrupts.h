// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulInterrupts - Forever engine side of the `interrupts` feature
// (lua/scripts/soul_interrupts.lua on 3.3.5; docs/UNIFIED_SOUL_ADAPTER.md).
//
//   action  interrupts.config {give_xp}   sent by the sidecar controller on adapter.hello
//   event   player.give_xp {player, amount, hp_pct, mana_pct}
//                                          ALE PLAYER_EVENT_ON_GIVE_XP (12), the hook the Lua registers;
//                                          emitted only while the sidecar asked for it
//
// The low HP / low mana poll reads world.snapshot (humans and bots carry hp_pct / mana_pct);
// death and level use player.killed_by_creature / player.level, which carry the body's
// hp_pct / mana_pct at the hook like ALE's live GetHealthPct / GetPowerPct reads.

#pragma once

class Player;
class Unit;

namespace AiSoul
{

class Adapter;

namespace Interrupts
{

/** Registers interrupts.config (world thread, from Adapter::RegisterBuiltins). */
void Register(Adapter& adapter);

/** PlayerScript::OnGiveXP (map thread). */
void OnGiveXP(Player* player, unsigned int amount, Unit* victim);

} // namespace Interrupts

} // namespace AiSoul

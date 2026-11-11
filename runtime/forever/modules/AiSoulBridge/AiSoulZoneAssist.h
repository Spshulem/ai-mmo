// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulZoneAssist - Forever engine side of the `zone_assist` feature
// (lua/scripts/bot_zone_assist.lua on 3.3.5; docs/UNIFIED_SOUL_ADAPTER.md).
//
//   action  bot.teleport {bot, near, dx, dy}
//
// The sidecar picks the bots; the engine carries out the Lua's
// `b:Teleport(hMap, hx + jitter_x, hy + jitter_y, hz, 0)` against the human's
// position at execution: the bot must be a bot session, `near` a human in world,
// |dx|, |dy| <= 15 (the Lua's +-15 yd jitter). A body whose PlayerbotV2 soul
// lease slot is held (AiSoulLeaseGate) is never moved: `soul_lease_held`.

#pragma once

namespace AiSoul
{

class Adapter;

namespace ZoneAssist
{

/** Registers bot.teleport (world thread, from Adapter::RegisterBuiltins). */
void Register(Adapter& adapter);

} // namespace ZoneAssist

} // namespace AiSoul

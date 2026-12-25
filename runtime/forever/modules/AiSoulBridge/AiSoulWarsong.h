// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulWarsong - Forever engine side of the Warsong PvP family (F18,
// docs/ADAPTER_PROTOCOL_V2.md "F18 Warsong PvP").
//
// Ported from runtime/native/AiMmoSoulPvp.h, AiMmoSoulPvpLua.h and the 3.3.5
// patches mod-ale-soul-pvp(-idle) / mod-playerbots-soul-pvp:
//
//   reader  warsong_idle          ReadSoulWarsongIdle (evidence of prior execution, never permission)
//   reader  warsong_opportunity   ReadSoulWarsongOpportunity (SoulWarsongReady + snapshot)
//   reader  warsong_progress      ReadSoulWarsongProgress (native battleground + fixed-cohort scoreboard)
//   lease   warsong_queue         QueueSoulWarsong: one durable attempt per decision, the normal battleground queue
//   gate    PlayerbotV2 queue     mod-playerbots-soul-pvp BGJoinAction refusal (patch 0009 Pool::SoulQueueGated)
//
// The decisions (when to ask, consent, claims, receipts, reconciliation) live in
// the sidecar's warsong controller; this side only observes and executes.

#pragma once

namespace AiSoul
{

class Adapter;

namespace Warsong
{

/** Registers the readers, the warsong_queue lease, the PlayerbotV2 queue gate and its team tick (world thread). */
void Register(Adapter& adapter);

} // namespace Warsong
} // namespace AiSoul

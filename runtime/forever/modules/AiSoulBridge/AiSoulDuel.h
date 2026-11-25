// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulDuel - Forever engine side of the continuous duel family (F17, paired authority).
//
// Ported from the 3.3.5 natives runtime/native/AiMmoContinuousDuel{,Lua,Native,Receipt}.h and the
// patches azerothcore-continuous-duel-receipts, mod-ale-continuous-duel, mod-playerbots-continuous-duel;
// the decisions stay in the sidecar (sidecar/src/adapter/continuous-duel.ts, the port of
// lua/scripts/12_continuous_duel.lua). The ledger itself is engine-free: AiSoulDuelCore.h.
//
//   reader  duel_peers {range?, max?}   the cohort peers of 12_continuous_duel.lua D.opportunities
//           duel_peers {peer}           ReadSoulDuelObservation for one pair (+ fence snapshot)
//   lease   duel_pair                   ExecuteSoulDuelPair: both bodies' leases consumed at once, both soul
//                                       holds, the paired motor, terminal {duel_receipt, peer_duel_receipt}
//   action  bot.duel_revoke {bot, lease_id, native_generation}   RevokeSoulDuel
//   hooks   OnDuelRequest / OnDuelStart / OnDuelEnd (ScriptMgr) and the damage-finish observer
//           (runtime/forever/patches/0008): the only sites that advance a pair's receipt
//   time    NativeTime stages DuelCast / DuelMelee (AiMmoNativeTimeNative.h CaptureDuelCast/Melee)
//   fence   the duel cohort carries the PlayerbotV2 `social` class (3.3.5 AcceptDuelAction refusal)
//
// adapter.config `soul_duel {enabled, guids[]}`: the 3.3.5 AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED and the exact
// fixed duel cohort (AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS), sent by the sidecar from the soul-mapped bodies.

#pragma once

#include <string>

namespace AiSoul
{

class Adapter;

namespace Duel
{

/** Registers the reader, the lease adapter, the revoke action, the tick, duel time and the fence classes. */
void Register(Adapter& adapter);

/** adapter.config action JSON (the whole action object). */
void Configure(std::string const& configJson);

/** ScriptMgr duel hooks (AiSoulBridgeScripts.cpp registers the PlayerScript). */
void AddScripts();

} // namespace Duel
} // namespace AiSoul

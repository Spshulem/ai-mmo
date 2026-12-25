// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulNativeTime - Forever engine side of the native time family (F5).
//
// Ported from runtime/native/AiMmoNativeTimeNative.h (Capture/Pulse),
// AiMmoNativeTimeLua.h (ReadSoulNativeTime -> native-update-intervals-v5 rows),
// AiMmoNativeMeleeImpactNative.h (impact-bounded melee) and
// lua/scripts/13_native_time.lua (the per-second cohort export, now the
// `native.time` event; the sidecar records rows in-process).
//
// Sampling runs on PlayerbotV2's per-bot tick (runtime/forever/patches/0004:
// the world-thread pass after each bot's snapshot build), the Forever
// counterpart of mod-playerbots' PlayerbotAI::UpdateAI pulse. The bot's
// elapsed time is measured on the game clock between its own ticks.
//
// Activity attribution is staged exactly like AiMmoNativeTime::Capture. Each
// family owning a lease contributes its stage: duel cast/melee (F17), owned
// quest combat and quest/gather walking (F6/F11), coordination follow (F4,
// registered by AiSoulCoordination.cpp). A stage only fills scope fields when
// the sample is eligible and no earlier stage claimed it.

#pragma once

#include "AiSoulNativeTimeCore.h"

#include <cstdint>
#include <functional>
#include <optional>

class Player;
class Unit;

namespace AiSoul
{

class Adapter;

namespace NativeTime
{

enum class Stage : std::uint8_t
{
    DuelCast = 0,
    DuelMelee = 1,
    QuestCombat = 2,
    CoordinationFollow = 3,
    // Solo (ungrouped, out of combat, not in a BG or duel) quest/gather leases.
    // The contributor sets lease/adapter/target/expires/dx,dy,dz and, when
    // casting, the cast fields; Capture then reads the spline like 3.3.5.
    SoloNavigation = 4,
};

using Contributor = std::function<void(Player* bot, Sample& sample)>;

void RegisterContributor(Stage stage, Contributor contributor);

/** Steady clock in ms (AiMmoSpellCompletion::ClockNow on 3.3.5). */
std::uint64_t SteadyMs();

/** Registers the tick hook, the `native_time` reader and the cohort exporter. */
void Register(Adapter& adapter);

/** Impact-bounded melee timing witness (called by the damage observer). */
struct MeleeImpactToken
{
    Sample scope;
    std::uint32_t before = 0;
};
std::optional<MeleeImpactToken> BeforeMeleeDamage(Unit* attacker, Unit* victim, bool weaponHit);
void AfterMeleeDamage(MeleeImpactToken const& token, Unit* attacker, Unit* victim);

} // namespace NativeTime
} // namespace AiSoul

// SPDX-License-Identifier: GPL-2.0-or-later
// Engine-free core logic for Living World v3 Universal Body bridge (AiSoulBodyV3).
// Zero TrinityCore includes so tests/body-v3.test.cpp builds standalone.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace AiSoul::BodyV3Core
{

struct PostureSpec
{
    std::array<float, 5> activity_weights{ 0.5f, 0.2f, 0.1f, 0.1f, 0.1f }; // Solo, Group, Pvp, Profession, Social
    std::array<float, 3> role_affinity{ 0.f, 0.f, 1.f };                   // Tank, Healer, Dps
    std::uint8_t econ_profile = 1;                                          // 0=Hoarder, 1=Balanced, 2=Reseller
    std::uint16_t target_session_minutes = 90;
    bool has_xp_lock = false;
    bool xp_lock = false;
};

template <std::size_t N>
inline void NormalizeWeights(std::array<float, N>& w, std::array<float, N> const& fallback)
{
    float sum = 0.0f;
    for (std::size_t i = 0; i < N; ++i)
    {
        if (!std::isfinite(w[i]) || w[i] < 0.0f) w[i] = 0.0f;
        sum += w[i];
    }
    if (sum <= 1e-6f)
    {
        w = fallback;
        return;
    }
    for (std::size_t i = 0; i < N; ++i)
        w[i] /= sum;
}

inline PostureSpec SanitizePosture(PostureSpec p)
{
    NormalizeWeights(p.activity_weights, std::array<float, 5>{ 0.5f, 0.2f, 0.1f, 0.1f, 0.1f });
    NormalizeWeights(p.role_affinity, std::array<float, 3>{ 0.0f, 0.0f, 1.0f });
    if (p.econ_profile > 2) p.econ_profile = 1;
    p.target_session_minutes = std::clamp<std::uint16_t>(p.target_session_minutes, 15, 480);
    return p;
}

inline std::int32_t DynamicSellAdjustPct(std::uint16_t miss_streak, std::uint16_t fast_sell_streak,
                                         std::int32_t econ_bias, std::int32_t external_bias)
{
    std::int32_t const ext = std::clamp<std::int32_t>(external_bias, -50, 50);
    std::int32_t pct;
    if (miss_streak > 0)
        pct = -std::min<std::int32_t>(48, std::int32_t(miss_streak) * 8);
    else
        pct = 4 + std::min<std::int32_t>(32, std::int32_t(fast_sell_streak) * 6);
    return std::clamp<std::int32_t>(pct + econ_bias + ext, -50, 50);
}

struct TacticsSpec
{
    std::uint8_t risk_tolerance = 2;       // 0=Cautious, 1=Careful, 2=Normal, 3=Reckless
    std::uint8_t opener_aggression = 2;    // 0=Passive, 1=Defensive, 2=Normal, 3=Aggressive
    std::uint8_t flee_hp_pct = 0;          // 0=class default, else 12..55
    std::uint8_t health_pot_pct = 0;       // 0=default 30%, else 15..60
    std::uint8_t mana_pot_pct = 0;         // 0=default 20%, else 10..50
    std::uint8_t pull_recovery_pct = 0;    // 0=risk-tier default, else 40..92
    std::int8_t  skill_pace_bonus_pct = 0; // -12..+12 within human CastPacing bounds
    std::uint8_t target_focus = 0;         // 0=default_nearest, 1=execute_low_hp, 2=focus_healer_caster, 3=focus_assist_team
    std::uint8_t defensive_hp_pct = 0;     // 0=default_off, else 20..65
    std::int8_t  pull_level_offset = 0;    // -3..+2 relative open-world pull cap
    std::uint8_t avoid_packs = 0;          // 0=default, 1=strict_isolated_pull
};

inline TacticsSpec SanitizeTactics(TacticsSpec t)
{
    if (t.risk_tolerance > 3) t.risk_tolerance = 2;
    if (t.opener_aggression > 3) t.opener_aggression = 2;
    if (t.flee_hp_pct != 0) t.flee_hp_pct = std::clamp<std::uint8_t>(t.flee_hp_pct, 12u, 55u);
    if (t.health_pot_pct != 0) t.health_pot_pct = std::clamp<std::uint8_t>(t.health_pot_pct, 15u, 60u);
    if (t.mana_pot_pct != 0) t.mana_pot_pct = std::clamp<std::uint8_t>(t.mana_pot_pct, 10u, 50u);
    if (t.pull_recovery_pct != 0) t.pull_recovery_pct = std::clamp<std::uint8_t>(t.pull_recovery_pct, 40u, 92u);
    t.skill_pace_bonus_pct = std::clamp<std::int8_t>(t.skill_pace_bonus_pct, std::int8_t(-12), std::int8_t(12));
    if (t.target_focus > 3) t.target_focus = 0;
    if (t.defensive_hp_pct != 0) t.defensive_hp_pct = std::clamp<std::uint8_t>(t.defensive_hp_pct, 20u, 65u);
    t.pull_level_offset = std::clamp<std::int8_t>(t.pull_level_offset, std::int8_t(-3), std::int8_t(2));
    t.avoid_packs = t.avoid_packs ? 1u : 0u;
    return t;
}

inline bool ValidBgType(std::uint16_t bg_type, std::uint8_t level)
{
    if (bg_type == 2) return level >= 10; // Warsong Gulch
    if (bg_type == 3) return level >= 20; // Arathi Basin
    if (bg_type == 1) return level >= 51; // Alterac Valley
    return false;
}

} // namespace AiSoul::BodyV3Core

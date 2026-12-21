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

inline bool ValidBgType(std::uint16_t bg_type, std::uint8_t level)
{
    if (bg_type == 2) return level >= 10; // Warsong Gulch
    if (bg_type == 3) return level >= 20; // Arathi Basin
    if (bg_type == 1) return level >= 51; // Alterac Valley
    return false;
}

} // namespace AiSoul::BodyV3Core

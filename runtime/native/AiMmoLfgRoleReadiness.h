#pragma once

#include <cstdint>

namespace AiMmoLfgRoleReadiness
{
inline bool ShouldInitializeTalents(bool randomBot, std::uint8_t level,
                                    std::uint32_t tab0, std::uint32_t tab1, std::uint32_t tab2)
{
    return randomBot && level >= 10 && tab0 + tab1 + tab2 == 0;
}

inline int TankSpecForSeed(bool randomBot, std::uint8_t level, std::uint8_t classId,
                           std::uint32_t guid, bool alreadyTank,
                           std::uint32_t tab0, std::uint32_t tab1, std::uint32_t tab2)
{
    // Queue eligibility is not consent to replace an earned or chosen build.
    // Callers supply the talent snapshot taken BEFORE ordinary initialization.
    if (!ShouldInitializeTalents(randomBot, level, tab0, tab1, tab2) ||
        level < 15 || alreadyTank || guid % 4 != 0)
        return -1;

    switch (classId)
    {
        case 1:  // Warrior: protection PvE
            return 2;
        case 2:  // Paladin: protection PvE
        case 11: // Druid: bear PvE
            return 1;
        default:
            return -1;
    }
}
} // namespace AiMmoLfgRoleReadiness

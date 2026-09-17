#pragma once

#include <cstdint>

namespace AiMmoLfgRoleReadiness
{
inline bool ShouldInitializeTalents(bool randomBot, std::uint8_t level,
                                    std::uint32_t tab0, std::uint32_t tab1, std::uint32_t tab2)
{
    return randomBot && level >= 10 && tab0 + tab1 + tab2 == 0;
}
} // namespace AiMmoLfgRoleReadiness

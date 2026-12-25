#pragma once

#include <cstdint>
#include <string_view>

namespace AiMmoObjectiveSnapshot
{
constexpr std::uint32_t PriorityIntervalMs = 1000;
constexpr std::uint32_t BackgroundIntervalMs = 30000;

constexpr bool Number(std::string_view text, std::uint64_t& value)
{
    if (text.empty() || text.size() > 10) return false;
    value = 0;
    for (char character : text)
    {
        if (character < '0' || character > '9') return false;
        value = value * 10 + static_cast<std::uint64_t>(character - '0');
        if (value > 4294967295ULL) return false;
    }
    return value != 0;
}

// Exactly two distinct body IDs. Malformed configuration safely selects none.
constexpr bool Priority(char const* config, std::uint64_t guid)
{
    if (!config) return false;
    std::string_view value(config);
    auto const comma = value.find(',');
    std::uint64_t first = 0, second = 0;
    return comma != std::string_view::npos && comma == value.rfind(',') && value.size() <= 21 &&
        Number(value.substr(0, comma), first) && Number(value.substr(comma + 1), second) &&
        first != second && (guid == first || guid == second);
}

constexpr std::uint32_t Interval(char const* config, std::uint64_t guid)
{
    return Priority(config, guid) ? PriorityIntervalMs : BackgroundIntervalMs;
}

// Spread the first background capture across the full interval. Priority actors
// hydrate immediately, while the remaining population avoids a boot-time burst.
constexpr bool Due(bool captured, std::uint32_t capturedMs, std::uint32_t nowMs,
    std::uint32_t startedMs, char const* config, std::uint64_t guid)
{
    auto const interval = Interval(config, guid);
    if (captured) return static_cast<std::uint32_t>(nowMs - capturedMs) >= interval;
    if (interval == PriorityIntervalMs) return true;
    return static_cast<std::uint32_t>(nowMs - startedMs) >= guid % interval;
}
}

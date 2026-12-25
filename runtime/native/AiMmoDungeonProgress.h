#pragma once
#include <algorithm>
#include <cstdint>
#include <optional>
#include <set>
#include <vector>

namespace AiMmoDungeonProgress
{
// Value-only copy of the catalog used by Map::UpdateEncounterState. This
// validates observations; it cannot change an encounter, lease or permission.
struct Encounter
{
    uint32_t id, index, creditType, creditEntry, lastDungeon;
};
struct Catalog
{
    std::vector<Encounter> encounters;
    uint32_t requiredMask = 0, finalMask = 0, completedMask = 0;
};
inline std::optional<Catalog> Validate(std::vector<Encounter> entries, uint32_t completed)
{
    if (entries.empty() || entries.size() > 32) return std::nullopt;
    std::sort(entries.begin(), entries.end(), [](auto const& a, auto const& b) { return a.index < b.index; });
    Catalog result; result.encounters = std::move(entries); result.completedMask = completed;
    std::set<uint32_t> ids;
    for (auto const& e : result.encounters)
    {
        if (!e.id || !ids.insert(e.id).second || e.index >= 32 || e.creditType > 1 || !e.creditEntry ||
            (e.lastDungeon != 0 && e.lastDungeon != 6)) return std::nullopt;
        uint32_t bit = uint32_t(1) << e.index;
        if (result.requiredMask & bit) return std::nullopt;
        result.requiredMask |= bit;
        if (e.lastDungeon == 6)
        {
            if (result.finalMask) return std::nullopt;
            result.finalMask = bit;
        }
    }
    if (!result.finalMask || (completed & ~result.requiredMask)) return std::nullopt;
    return result;
}
}

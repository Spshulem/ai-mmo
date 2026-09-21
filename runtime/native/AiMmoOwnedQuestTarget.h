#pragma once
#include <algorithm>
#include <cstdint>
#include <iterator>

namespace AiMmoOwnedQuestTarget
{
// Pure objective matching. Native callers retain lease, target safety and
// self-defense checks; XP value alone cannot expand a soul's approved scope.
template<class Quest, class Status, class Sources>
bool Needed(Quest const& quest, Status const& status, uint32_t entry, Sources&& sources)
{
    for (std::size_t i=0; i<std::size(quest.RequiredNpcOrGo); ++i)
        if (quest.RequiredNpcOrGo[i]>0 && uint32_t(quest.RequiredNpcOrGo[i])==entry &&
            quest.RequiredNpcOrGoCount[i]>status.CreatureOrGOCount[i]) return true;
    for (std::size_t i=0; i<std::size(quest.RequiredItemId); ++i)
    {
        if (!quest.RequiredItemId[i] || quest.RequiredItemCount[i]<=status.ItemCount[i]) continue;
        auto const drops=sources(quest.RequiredItemId[i]);
        if (std::find(drops.begin(),drops.end(),int32_t(entry))!=drops.end()) return true;
    }
    return false;
}
inline bool Proactive(bool scoped, bool active, bool needed, bool xp)
{
    return scoped ? active && needed : xp;
}
}

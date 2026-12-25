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
        if (sources(quest.RequiredItemId[i],entry)) return true;
    }
    return false;
}
// Inspect the candidate's immutable native loot template directly. The legacy
// global-value accessor owns temporary contexts and cannot safely be used here.
template<class Loot>
bool DropsItem(Loot const* loot, uint32_t item)
{
    if (!loot || !item) return false;
    for (auto const* drop : loot->Entries)
        if (drop && !drop->reference && drop->itemid==item) return true;
    return false;
}
inline bool Proactive(bool scoped, bool active, bool needed, bool xp)
{
    return scoped ? active && needed : xp;
}
template<class Quest, class Status, class Loot>
int CollectionIndex(Quest const& quest, Status const& status, Loot const* loot)
{
    for (std::size_t i=0; i<std::size(quest.RequiredItemId); ++i)
        if (quest.RequiredItemCount[i]>status.ItemCount[i] && DropsItem(loot,quest.RequiredItemId[i]))
            return int(std::size(quest.RequiredNpcOrGo)+i);
    return -1;
}
}

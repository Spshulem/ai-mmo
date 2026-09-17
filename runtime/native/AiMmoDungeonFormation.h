#pragma once
#include <cstdint>

// Execution of an already formed native LFG party, not consent to join content.
// Never changes Group ownership, roles, roster, queue state or human masters.
namespace AiMmoDungeonFormation
{
template<class Player, class Group, class IsBot, class IsTank>
Player* TankAnchor(Group* group, Player* actor, bool enabled, IsBot isBot, IsTank isTank)
{
    if (!enabled || !group || !actor || !group->isLFGGroup() || group->isRaidGroup() ||
        group->isBGGroup() || group->isBFGroup() || group->GetMembersCount() != 5 ||
        !actor->GetMap() || !actor->GetMap()->IsDungeon() || actor->InBattleground())
        return nullptr;
    Player* tank = nullptr;
    unsigned count = 0;
    bool actorPresent = false;
    for (auto* ref = group->GetFirstMember(); ref; ref = ref->next())
    {
        auto* member = ref->GetSource();
        if (++count > 5 || !member || !member->IsInWorld() || !isBot(member) ||
            member->InBattleground() || member->GetMap() != actor->GetMap() ||
            member->GetPhaseMask() != actor->GetPhaseMask())
            return nullptr;
        actorPresent = actorPresent || member == actor;
        if (isTank(member))
        {
            // Ambiguous role composition must not pick a random leader.
            if (tank || !member->IsAlive()) return nullptr;
            tank = member;
        }
    }
    return count == 5 && actorPresent ? tank : nullptr;
}
}

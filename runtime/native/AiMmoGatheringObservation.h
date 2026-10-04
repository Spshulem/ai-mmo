#ifndef AI_MMO_GATHERING_OBSERVATION_H
#define AI_MMO_GATHERING_OBSERVATION_H
#include <algorithm>
#include <cstdint>
#include <optional>

namespace AiMmoGatheringObservation
{
struct Requirement { std::uint32_t skill, value; };

// Describe only ordinary herb/mining locks. Keys and mixed/unknown lock
// mechanisms need their own native capability audit, not an inferred permit.
template<class Lock, class SkillForLock>
std::optional<Requirement> ResourceRequirement(Lock const* lock, unsigned skillKey,
    unsigned herbalism, unsigned mining, SkillForLock skillForLock)
{
    if (!lock) return std::nullopt;
    std::optional<Requirement> result;
    for (unsigned i = 0; i < 8; ++i)
    {
        if (!lock->Type[i]) continue;
        if (lock->Type[i] != skillKey) return std::nullopt;
        unsigned const skill = skillForLock(lock->Index[i]);
        if (skill != herbalism && skill != mining) return std::nullopt;
        if (result && result->skill != skill) return std::nullopt;
        if (!result) result = Requirement{skill, lock->Skill[i]};
        else result->value = std::max(result->value, std::uint32_t(lock->Skill[i]));
    }
    return result;
}
}
#endif

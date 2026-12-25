#pragma once
#include "AiMmoDungeonGate.h"
#include "AiMmoContinuousDuel.h"

namespace AiMmoDungeonAuthority
{
inline Gate& NativeGate()
{
    // Player observers can outlive other static destructors at shutdown.
    static Gate* gate = new Gate(AiMmoContinuousDuel::Selected);
    return *gate;
}
inline bool NativeDungeonEnabled()
{
    char const* value = std::getenv("AI_MMO_SOUL_DUNGEON_ENABLED");
    return value && std::string(value) == "1";
}
inline std::string NativeBoot()
{
    std::lock_guard<std::mutex> lock(AiMmoContinuousDuel::bootMutex);
    return AiMmoContinuousDuel::currentBoot;
}
inline bool AllFiveCurrent(Request const& r, uint64_t now)
{ return NativeDungeonEnabled() && AiMmoContinuousDuel::BootMatches(r.boot) && NativeGate().Allows(r, now); }
template<class Guids>
bool AllowProposal(Guids const& guids, uint32_t dungeon)
{
    if (!NativeDungeonEnabled()) return true;
    bool affected = false, exactPlayers = true;
    std::array<uint32_t, 5> bodies{};
    unsigned count = 0;
    for (auto const& guid : guids)
    {
        if (guid.IsEmpty()) continue;
        if (guid.IsPlayer() && AiMmoContinuousDuel::Selected(guid.GetCounter())) affected = true;
        if (!guid.IsPlayer() || count >= 5) { exactPlayers = false; continue; }
        bodies[count++] = guid.GetCounter();
    }
    if (!affected) return true;
    return exactPlayers && count == 5 && NativeGate().AllowsProposal(bodies, dungeon,
        AiMmoContinuousDuel::Now(), NativeBoot());
}
}

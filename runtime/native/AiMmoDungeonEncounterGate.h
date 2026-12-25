#pragma once
#include "AiMmoDungeonEncounterAuthority.h"
#include "AiMmoContinuousDuel.h"

namespace AiMmoDungeonEncounterAuthority
{
inline Gate& NativeGate()
{
    // Player ledgers may be destroyed after other static shutdown objects.
    static Gate* gate=new Gate(AiMmoContinuousDuel::Selected);return *gate;
}
inline bool Enabled()
{
    auto* value=std::getenv("AI_MMO_SOUL_DUNGEON_ENABLED");return value&&std::string(value)=="1";
}
inline std::string NativeBoot()
{
    std::lock_guard<std::mutex> lock(AiMmoContinuousDuel::bootMutex);return AiMmoContinuousDuel::currentBoot;
}
}

#pragma once
#include <cstdint>
#include <string>

namespace AiMmoInstanceExit
{
struct Lease
{
    std::string id, phase = "idle";
    uint32_t map = 0, instance = 0, trigger = 0, destination = 0;
    uint64_t generation = 0, expires = 0, progressAt = 0, triggerAt = 0;
    float x = 0, y = 0, z = 0;
    unsigned segments = 0;
    bool Active() const { return phase == "walking" || phase == "crossing"; }
    bool Current(uint64_t now, uint32_t currentMap, uint32_t currentInstance, uint64_t currentGeneration) const
    {
        return Active() && now < expires && map == currentMap && instance == currentInstance && generation == currentGeneration;
    }
};
}

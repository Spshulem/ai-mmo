#pragma once
#include <cstdint>
#include <string>

namespace AiMmoAuctionTravel
{
struct Lease
{
    std::string id, phase = "idle";
    uint32_t spawn = 0, map = 0, phaseMask = 0, arrivalGuid = 0;
    uint64_t generation = 0, expires = 0, progressAt = 0;
    float x = 0, y = 0, z = 0;
    unsigned segments = 0;
    std::string targetKind = "auctioneer";
    bool Active() const { return phase == "walking" || phase == "arrived"; }
};
}

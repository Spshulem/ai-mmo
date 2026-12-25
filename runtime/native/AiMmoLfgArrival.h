#pragma once

#include <cstdint>

namespace AiMmoLfgArrival
{
inline bool LeaderReady(bool selfIsLeader, bool leaderOnline, bool leaderOnDungeonMap,
                        std::uint32_t leaderInstance)
{
    return selfIsLeader || (leaderOnline && leaderOnDungeonMap && leaderInstance != 0);
}

inline bool ArrivedTogether(bool selfIsLeader, std::uint32_t botMap, std::uint32_t botInstance,
                            std::uint32_t dungeonMap, bool leaderReady, std::uint32_t leaderInstance)
{
    if (!dungeonMap || botMap != dungeonMap || botInstance == 0)
        return false;
    return selfIsLeader || (leaderReady && botInstance == leaderInstance);
}

inline bool SafeToRequest(bool alive, bool inCombat, bool beingTeleported,
                          bool removing, bool falling, bool jumping)
{
    return alive && !inCombat && !beingTeleported && !removing && !falling && !jumping;
}

// A formed LFG group has already accepted the dungeon. This lease only retries
// native entrance delivery when an eligible bot remains outside the assigned
// dungeon; it never chooses content or bypasses the core's teleport checks.
struct Lease
{
    // A follower can remain temporarily ineligible while its world state is
    // settling after the group teleport. Keep retries bounded, but cover a
    // full ten-minute recovery window rather than abandoning it after 2m30s.
    static constexpr std::uint8_t MaxAttempts = 20;

    std::uint64_t group = 0;
    std::uint64_t retryAt = 0;
    std::uint8_t attempts = 0;

    bool Update(std::uint64_t groupId, std::uint64_t now, bool eligible,
                bool arrived, bool safeToRequest)
    {
        if (!eligible || !groupId || arrived)
        {
            *this = {};
            return false;
        }
        if (group != groupId)
        {
            group = groupId;
            retryAt = now;
            attempts = 0;
        }
        if (!safeToRequest || attempts >= MaxAttempts || now < retryAt)
            return false;
        ++attempts;
        retryAt = now + 30;
        return true;
    }
};
}

#pragma once

#include <cstdint>

namespace AiMmoPartyAbsence
{
// Monotonic seconds, scoped to one native party. Never infer absence from
// distance: a human in another zone still owns a live group commitment.
struct Lease
{
    std::uint64_t party = 0;
    std::uint64_t started = 0;
    std::uint64_t retryAt = 0;
    bool waiting = false;

    bool Update(std::uint64_t group, std::uint64_t now, bool eligible,
                bool hasHuman, bool humanOnline, bool safeToLeave)
    {
        if (!eligible || !group || !hasHuman || humanOnline)
        {
            *this = {};
            return false;
        }
        if (!waiting || party != group || now < started)
        {
            party = group;
            started = now;
            retryAt = 0;
            waiting = true;
        }
        if (!safeToLeave || now - started < 300 || now < retryAt)
            return false;
        // Native session delivery can be delayed. Retry a leave request at
        // most once every 30 seconds; do not flood the packet queue.
        retryAt = now + 30;
        return true;
    }
};
}

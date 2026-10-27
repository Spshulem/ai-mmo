#include "../runtime/native/AiMmoLfgArrival.h"
#include <cassert>

int main()
{
    using AiMmoLfgArrival::ArrivedTogether;
    using AiMmoLfgArrival::LeaderReady;

    assert(LeaderReady(true, false, false, 0));
    assert(!LeaderReady(false, true, false, 91));
    assert(!LeaderReady(false, true, true, 0));
    assert(LeaderReady(false, true, true, 91));
    assert(ArrivedTogether(true, 33, 91, 33, true, 91));
    assert(ArrivedTogether(false, 33, 91, 33, true, 91));
    assert(!ArrivedTogether(false, 33, 92, 33, true, 91));
    assert(!ArrivedTogether(false, 33, 91, 33, false, 0));
    assert(!ArrivedTogether(false, 0, 0, 33, true, 91));
    using AiMmoLfgArrival::SafeToRequest;
    assert(SafeToRequest(true, false, false, false, false, false));
    assert(!SafeToRequest(true, false, false, false, true, false));
    assert(!SafeToRequest(true, false, false, false, false, true));
    assert(!SafeToRequest(true, true, false, false, false, false));

    AiMmoLfgArrival::Lease lease;
    assert(lease.Update(10, 100, true, false, true));
    assert(!lease.Update(10, 101, true, false, true));
    assert(!lease.Update(10, 130, true, false, false));
    // A falling bot does not spend its bounded retry; it can request after landing.
    assert(lease.Update(10, 130, true, false, true));
    assert(lease.Update(10, 160, true, false, true));
    assert(lease.Update(10, 190, true, false, true));
    assert(lease.Update(10, 220, true, false, true));
    for (std::uint8_t attempt = 6; attempt <= AiMmoLfgArrival::Lease::MaxAttempts; ++attempt)
        assert(lease.Update(10, 100 + (attempt - 1) * 30, true, false, true));
    assert(!lease.Update(10, 100 + AiMmoLfgArrival::Lease::MaxAttempts * 30, true, false, true));
    // Arrival, leaving LFG, and changing groups reset the bounded lease.
    assert(!lease.Update(10, 251, true, true, true));
    assert(lease.attempts == 0);
    assert(!lease.Update(0, 260, false, false, true));
    assert(lease.Update(11, 270, true, false, true));
    // Monotonic clock rollback does not create a retry storm.
    assert(!lease.Update(11, 1, true, false, true));
}

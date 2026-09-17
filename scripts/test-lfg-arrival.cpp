#include "../runtime/native/AiMmoLfgArrival.h"
#include <cassert>

int main()
{
    AiMmoLfgArrival::Lease lease;
    assert(lease.Update(10, 100, true, false, true));
    assert(!lease.Update(10, 101, true, false, true));
    assert(!lease.Update(10, 130, true, false, false));
    assert(lease.Update(10, 130, true, false, true));
    assert(lease.Update(10, 160, true, false, true));
    assert(lease.Update(10, 190, true, false, true));
    assert(lease.Update(10, 220, true, false, true));
    assert(!lease.Update(10, 250, true, false, true));
    // Arrival, leaving LFG, and changing groups reset the bounded lease.
    assert(!lease.Update(10, 251, true, true, true));
    assert(lease.attempts == 0);
    assert(!lease.Update(0, 260, false, false, true));
    assert(lease.Update(11, 270, true, false, true));
    // Monotonic clock rollback does not create a retry storm.
    assert(!lease.Update(11, 1, true, false, true));
}

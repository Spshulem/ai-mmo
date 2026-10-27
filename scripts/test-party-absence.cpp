#include "../runtime/native/AiMmoPartyAbsence.h"
#include <cassert>

int main()
{
    AiMmoPartyAbsence::Lease lease;
    assert(!lease.Update(1, 0, true, true, false, true));
    assert(!lease.Update(1, 299, true, true, false, true));
    assert(lease.Update(1, 300, true, true, false, true));
    assert(!lease.Update(1, 301, true, true, false, true));
    assert(lease.Update(1, 330, true, true, false, true));
    // Reconnection and a different human still online both cancel absence.
    assert(!lease.Update(1, 340, true, true, true, true));
    assert(!lease.waiting);
    assert(!lease.Update(1, 350, true, true, false, true));
    assert(!lease.Update(1, 650, true, true, false, false));
    assert(lease.Update(1, 651, true, true, false, true));
    // New party gets its own grace; bot-only parties and protected modes reset.
    assert(!lease.Update(2, 900, true, true, false, true));
    assert(!lease.Update(2, 1200, true, false, false, true));
    assert(!lease.waiting);
    assert(!lease.Update(2, 1300, true, true, false, true));
    assert(!lease.Update(2, 1600, false, true, false, true));
    assert(!lease.Update(0, 1700, true, true, false, true));
    // Clock rollback restarts the grace without unsigned underflow.
    assert(!lease.Update(3, 1000, true, true, false, true));
    assert(!lease.Update(3, 1, true, true, false, true));
    assert(!lease.Update(3, 300, true, true, false, true));
    assert(lease.Update(3, 301, true, true, false, true));
}

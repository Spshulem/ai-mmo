#include "AiMmoRendezvous.h"
#include <cassert>
#include <limits>
using namespace AiMmoRendezvous;
int main()
{
    std::string const id = "11111111-1111-4111-8111-111111111111";
    Command command;
    assert(Parse("go rendezvous " + id + " 123", command));
    assert(command.operation == id && command.spawn == 123);
    for (auto const& suffix : {"0", "-1", "+1", "1 extra", "4294967296", "1;go home", "1.0", " 1", "1 "})
        assert(!Parse("go rendezvous " + id + " " + suffix, command));
    assert(!Parse("go rendezvous nonsense 123", command));
    assert(!Parse("go travel " + id + " 123", command));
    assert(!Uuid("11111111x1111-4111-8111-111111111111"));
    assert(!Selected(nullptr, "2", 1));
    assert(!Selected("1", "1", 1));
    assert(!Selected("1", "2", 3));
    assert(Selected("1", "2", 1) && Selected("1", "2", 2));
    Leg leg;
    assert(!leg.AllowsActivity(1000, true, true, true, 100));
    assert(!leg.Start(1000, std::numeric_limits<float>::quiet_NaN()));
    assert(!leg.Start(1000, 5001));
    assert(leg.Start(1000, 500));
    assert(leg.AllowsActivity(1001, true, true, true, 200));
    assert(!leg.AllowsActivity(1001, false, true, true, 100));
    assert(!leg.AllowsActivity(1001, true, false, true, 100));
    assert(!leg.AllowsActivity(1001, true, true, false, 100));
    assert(!leg.AllowsActivity(1001, true, true, true, 201));
    assert(!leg.AllowsActivity(301000, true, true, true, 100));
    assert(!leg.Start(2000, 400));
    assert(leg.Observe(80000, 499, true) == Leg::State::Traveling);
    assert(leg.Observe(91000, 499, true) == Leg::State::Stalled);
    assert(!leg.AllowsActivity(91000, true, true, true, 100));
    assert(leg.Observe(92000, 4, true) == Leg::State::Stalled);
    assert(!leg.Start(92000, 4));
    Leg progress;
    assert(progress.Start(1000, 500));
    assert(progress.Observe(80000, 497, true) == Leg::State::Traveling);
    assert(progress.Observe(100000, 496, true) == Leg::State::Traveling);
    assert(progress.Observe(110000, 5, true) == Leg::State::Waiting);
    assert(std::string(progress.Name()) == "waiting" && progress.checked == 110000);
    assert(progress.arrived == 110000);
    assert(progress.AllowsActivity(139999, true, true, true, 100));
    assert(!progress.AllowsActivity(140000, true, true, true, 100));
    assert(progress.Observe(139999, 4, true) == Leg::State::Waiting);
    assert(progress.Observe(140000, 4, true) == Leg::State::WaitExpired);
    assert(progress.Observe(140001, 0, true) == Leg::State::WaitExpired);
    assert(std::string(progress.Name()) == "wait_expired" && progress.checked == 140000);
    assert(!progress.Start(150000, 4));
    Leg displaced;
    assert(displaced.Start(1000, 5));
    assert(displaced.Observe(1001, 5, true) == Leg::State::Waiting);
    assert(displaced.Observe(1002, 6, true) == Leg::State::Interrupted);
    Leg waitingCombat;
    assert(waitingCombat.Start(1000, 5));
    assert(waitingCombat.Observe(1001, 5, true) == Leg::State::Waiting);
    assert(waitingCombat.Observe(1002, 5, false) == Leg::State::Interrupted);
    Leg deadline;
    assert(deadline.Start(1000, 500));
    assert(deadline.Observe(301000, 4, true) == Leg::State::Expired);
    Leg interrupted;
    assert(interrupted.Start(1000, 500));
    assert(interrupted.Observe(1001, 490, false) == Leg::State::Interrupted);
    Leg wrap;
    assert(wrap.Start(0xfffffff0u, 500));
    assert(wrap.AllowsActivity(10, true, true, true, 100));
    assert(wrap.Observe(10, 497, true) == Leg::State::Traveling);
    assert(wrap.Observe(uint32_t(0xfffffff0u + 300000u), 490, true) == Leg::State::Expired);
}

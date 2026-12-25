// Standalone tests for the engine-free F16 pieces (AiSoulRendezvousCore.h): the travel schedule gate, the shared
// meeting site, the meeting permit registry, the cancellation tombstone, the load gate, the actor-owned leg and the
// ground-route cursor. Ports every native assertion of the 3.3.5 realm's runtime/native/rendezvous.test.cpp except
// the chat command parser and the solo-quest pause (Forever has no `go rendezvous` self-whisper: the pair lease
// installs both legs directly, and the PlayerbotV2 soul hold pauses the body's own quest pursuit instead) and the
// material trade permit (tests/material-trade.test.cpp).
//
// Build (forever-dev container):
//   g++ -std=c++20 -Wall -Wextra -Werror -I /src/src/modules/AiSoulBridge rendezvous.test.cpp -o /tmp/rendezvous-test && /tmp/rendezvous-test

#include "AiSoulRendezvousCore.h"

#include <cassert>
#include <iostream>
#include <limits>

using namespace AiSoul::Rendezvous;

namespace
{

void Schedule()
{
    using State = Leg::State;
    assert(ShouldScheduleTravel(State::Traveling, true, true, true, true));
    assert(!ShouldScheduleTravel(State::Waiting, true, true, true, true));
    assert(!ShouldScheduleTravel(State::Traveling, false, true, true, true));
    assert(!ShouldScheduleTravel(State::Traveling, true, false, true, true));
    assert(!ShouldScheduleTravel(State::Traveling, true, true, false, true));
    assert(!ShouldScheduleTravel(State::Traveling, true, true, true, false));
}

void Site()
{
    SitePoint a{ 0, 0, 0, 0 }, b{ 0, 4000, 0, 0 }, site{ 0, 2000, 0, 0 };
    assert(SharedSite(a, b, site, true, true, true));
    assert(!SharedSite(a, b, site, true, true, false));
    assert(!SharedSite(a, { 1, 4000, 0, 0 }, site, true, true, true));
    assert(!SharedSite(a, b, site, false, true, true));                  // 3.3.5: disjoint phase masks
    assert(!SharedSite(a, { 0, 8001, 0, 0 }, site, true, true, true));
    assert(!SharedSite(a, b, { 0, std::numeric_limits<double>::quiet_NaN(), 0, 0 }, true, true, true));
}

std::string const kId = "11111111-1111-4111-8111-111111111111";

void Permits()
{
    MeetingPermits permits;
    using Grant = MeetingPermits::GrantResult;
    MeetingPermit permit{ kId, 70, 80, 30, 700, 800, 2000 };
    unsigned claims = 0;
    auto claim = [&]() { ++claims; return true; };
    assert(permits.Grant(permit, 1000, claim) == Grant::Granted);
    assert(permits.Grant(permit, 1100, claim) == Grant::Duplicate && claims == 1);
    assert(permits.Allows(70, 700, kId, 30, 1999, true));
    assert(!permits.Allows(70, 701, kId, 30, 1999, true));   // a relogged body (Forever: a new login generation)
    assert(!permits.Allows(70, 700, kId, 31, 1999, true));
    assert(!permits.Allows(70, 700, kId, 30, 2000, true));
    assert(permits.Allows(70, 700, kId, 30, 0, false));      // Terminal observation after expiry.
    auto changed = permit;
    changed.expires = 2500;
    assert(permits.Grant(changed, 1100, claim) == Grant::Rejected && claims == 1);
    assert(permits.Grant(permit, 2000, claim) == Grant::Rejected);
    changed.operation = "22222222-2222-4222-8222-222222222222";
    assert(permits.Grant(changed, 1500, claim) == Grant::Rejected);
    assert(permits.Grant(changed, 2000, []() { return false; }) == Grant::Rejected);
    assert(permits.Allows(70, 700, kId, 30, 0, false));      // Failed durable claim preserves scope.
    assert(permits.Grant(changed, 2000, claim) == Grant::Granted && claims == 2);
    assert(!permits.Allows(70, 700, kId, 30, 0, false));     // Old scope cannot return.
    assert(permits.Allows(70, 700, changed.operation, 30, 2001, true));
    MeetingPermits restartedPermits;
    assert(restartedPermits.Grant(changed, 2001, []() { return false; }) == Grant::Rejected);
    assert(!restartedPermits.HasActor(70));
    for (unsigned invalid = 0; invalid < 5; ++invalid)
    {
        auto bad = permit;
        if (invalid == 0) bad.operation = "../../escape";
        if (invalid == 1) bad.second = bad.first;
        if (invalid == 2) bad.secondBody = bad.firstBody;
        if (invalid == 3) bad.expires = 301001;
        if (invalid == 4) bad.spawn = 0;
        assert(restartedPermits.Grant(bad, 1000, claim) == Grant::Rejected && claims == 2);
    }
}

void Tombstones()
{
    Cancellation cancellation;
    assert(!cancellation.Matches(kId, 30));
    assert(!cancellation.Record("invalid", 30, 100));
    assert(!cancellation.Record(kId, 0, 100));
    assert(cancellation.Record(kId, 30, 100));
    assert(cancellation.Matches(kId, 30));   // Also fences a leg that never started.
    assert(cancellation.Record(kId, 30, 200) && cancellation.checked == 100);
    assert(!cancellation.Record(kId, 31, 200));
    assert(!cancellation.Record("22222222-2222-4222-8222-222222222222", 30, 200));
    assert(cancellation.Matches(kId, 30));   // Duplicate cancellation never rearms.
    assert(!Uuid("11111111x1111-4111-8111-111111111111"));
    assert(!Selected(nullptr, "2", 1));
    assert(!Selected("1", "1", 1));
    assert(!Selected("1", "2", 3));
    assert(Selected("1", "2", 1) && Selected("1", "2", 2));
    std::uint32_t n = 0;
    for (char const* bad : { "0", "-1", "+1", "1 extra", "4294967296", "1.0", " 1", "1 " })
        assert(!Number(bad, n));
    assert(Number("123", n) && n == 123);
}

void Load()
{
    assert(!LoadReady(0, 100) && !LoadReady(100, 0));
    assert(LoadReady(1, 1) && LoadReady(200, 200));
    assert(!LoadReady(201, 100) && !LoadReady(100, 201));
    // A rare historical spike is intentionally absent from this robust gate:
    // safe current and p95 samples must not starve a bounded rendezvous.
    assert(LoadReady(120, 180));
}

void Legs()
{
    Leg leg;
    assert(!leg.Active() && !leg.Terminal());
    assert(!leg.AllowsActivity(1000, true, true, true, 100, 100));
    assert(!leg.Start(1000, std::numeric_limits<float>::quiet_NaN()));
    assert(!leg.Start(1000, 5001));
    assert(leg.Start(1000, 500));
    assert(leg.Active() && !leg.Terminal());
    assert(leg.AllowsActivity(1001, true, true, true, 200, 200));
    assert(!leg.AllowsActivity(1001, true, true, true, 0, 100));
    assert(!leg.AllowsActivity(1001, true, true, true, 100, 0));
    assert(!leg.AllowsActivity(1001, false, true, true, 100, 100));
    assert(!leg.AllowsActivity(1001, true, false, true, 100, 100));
    assert(!leg.AllowsActivity(1001, true, true, false, 100, 100));
    assert(!leg.AllowsActivity(1001, true, true, true, 201, 100));
    assert(!leg.AllowsActivity(1001, true, true, true, 100, 201));
    assert(!leg.AllowsActivity(301000, true, true, true, 100, 100));
    assert(!leg.Start(2000, 400));
    assert(leg.Observe(80000, 499, true) == Leg::State::Traveling);
    assert(leg.Pause(90000) == Leg::State::Traveling);
    assert(leg.Observe(179999, 499, true) == Leg::State::Traveling);
    assert(leg.Observe(180000, 499, true) == Leg::State::Stalled);
    assert(!leg.Active() && leg.Terminal());
    assert(!leg.AllowsActivity(91000, true, true, true, 100, 100));
    assert(leg.Observe(92000, 4, true) == Leg::State::Stalled);
    assert(!leg.Start(92000, 4));
    Leg progress;
    assert(progress.Start(1000, 500));
    assert(progress.Observe(80000, 497, true) == Leg::State::Traveling);
    assert(progress.Observe(100000, 496, true) == Leg::State::Traveling);
    assert(progress.Observe(110000, 5, true) == Leg::State::Waiting);
    assert(progress.Active() && !progress.Terminal());
    assert(std::string(progress.Name()) == "waiting" && progress.checked == 110000);
    assert(progress.arrived == 110000);
    assert(progress.AllowsActivity(139999, true, true, true, 100, 100));
    assert(!progress.AllowsActivity(140000, true, true, true, 100, 100));
    assert(progress.Observe(139999, 4, true) == Leg::State::Waiting);
    assert(progress.Observe(140000, 4, true) == Leg::State::WaitExpired);
    assert(!progress.Active() && progress.Terminal());
    assert(progress.Observe(140001, 0, true) == Leg::State::WaitExpired);
    assert(std::string(progress.Name()) == "wait_expired" && progress.checked == 140000);
    assert(!progress.Start(150000, 4));
    Leg displaced;
    Leg replaced;
    assert(replaced.Start(1000, 500));
    replaced.CheckOwnership(1001, true, false);
    assert(replaced.state == Leg::State::Interrupted && replaced.checked == 1001);
    assert(replaced.Observe(1002, 0, true) == Leg::State::Interrupted);
    replaced.CheckOwnership(1003, true, true);
    assert(!replaced.AllowsActivity(1003, true, true, true, 100, 100));
    assert(!replaced.Start(1003, 0));
    Leg revoked;
    assert(revoked.Start(1000, 5));
    revoked.CheckOwnership(1001, true, true);
    assert(revoked.Observe(1001, 5, true) == Leg::State::Waiting);
    revoked.CheckOwnership(1002, false, true);
    assert(revoked.Observe(1003, 5, true) == Leg::State::Interrupted);
    Leg uninstalled;
    uninstalled.CheckOwnership(1000, false, false);
    assert(uninstalled.state == Leg::State::Unstarted);
    assert(displaced.Start(1000, 5));
    assert(displaced.Observe(1001, 5, true) == Leg::State::Waiting);
    assert(displaced.Observe(1002, 6, true) == Leg::State::Interrupted);
    Leg waitingCombat;
    assert(waitingCombat.Start(1000, 5));
    assert(waitingCombat.Observe(1001, 5, true) == Leg::State::Waiting);
    assert(waitingCombat.Pause(30000) == Leg::State::Waiting);
    assert(waitingCombat.Observe(59999, 5, true) == Leg::State::Waiting);
    assert(waitingCombat.Observe(60000, 5, true) == Leg::State::WaitExpired);
    Leg busyDeadline;
    assert(busyDeadline.Start(1000, 500));
    assert(busyDeadline.Pause(301000) == Leg::State::Expired);
    Leg deadline;
    assert(deadline.Start(1000, 500));
    assert(deadline.Observe(301000, 4, true) == Leg::State::Expired);
    Leg interrupted;
    assert(interrupted.Start(1000, 500));
    assert(interrupted.Observe(1001, 490, false) == Leg::State::Interrupted);
    Leg wrap;
    assert(wrap.Start(0xfffffff0u, 500));
    assert(wrap.AllowsActivity(10, true, true, true, 100, 100));
    assert(wrap.Observe(10, 497, true) == Leg::State::Traveling);
    assert(wrap.Observe(std::uint32_t(0xfffffff0u + 300000u), 490, true) == Leg::State::Expired);
}

void Route()
{
    // Nodes on a line at x = 0, 50, 100, 400, 450; the body stands at `at`.
    std::vector<float> route{ 0, 50, 100, 400, 450 };
    float at = 0;
    std::function<float(float const&)> distance = [&](float const& node) { return std::fabs(node - at); };
    std::size_t cursor = 0;
    assert(SelectWaypoint(route, cursor, distance) == 1 && cursor == 1);   // farthest within 75 yd (and >= 2 yd)
    at = 49;
    assert(SelectWaypoint(route, cursor, distance) == 2 && cursor == 2);
    at = 99;
    // 400 is beyond both 75 yd and the 200 yd next-node allowance: the nearest node stays the waypoint.
    assert(SelectWaypoint(route, cursor, distance) == 2 && cursor == 2);
    at = 250;
    assert(SelectWaypoint(route, cursor, distance) == 3 && cursor == 3);   // the next node is within 200 yd
    at = 401;
    assert(SelectWaypoint(route, cursor, distance) == 4 && cursor == 4);
    at = 0;   // the cursor never walks backwards along the route
    assert(SelectWaypoint(route, cursor, distance) == 4 && cursor == 4);
    std::vector<float> empty;
    std::size_t none = 0;
    assert(SelectWaypoint(empty, none, distance) == 0);
}

} // namespace

int main()
{
    Schedule();
    Site();
    Permits();
    Tombstones();
    Load();
    Legs();
    Route();
    std::cout << "rendezvous tests passed\n";
    return 0;
}

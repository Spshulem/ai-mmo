#include "AiMmoRendezvous.h"
#include "AiMmoMeetingSite.h"
#include "AiMmoMeetingPermit.h"
#include "AiMmoMaterialTradePermit.h"
#include <cassert>
#include <limits>
using namespace AiMmoRendezvous;
int main()
{
    using State = AiMmoRendezvous::Leg::State;
    assert(AiMmoRendezvous::ShouldScheduleTravel(State::Traveling, true, true, true, true));
    assert(!AiMmoRendezvous::ShouldScheduleTravel(State::Waiting, true, true, true, true));
    assert(!AiMmoRendezvous::ShouldScheduleTravel(State::Traveling, false, true, true, true));
    assert(!AiMmoRendezvous::ShouldScheduleTravel(State::Traveling, true, false, true, true));
    assert(!AiMmoRendezvous::ShouldScheduleTravel(State::Traveling, true, true, false, true));
    assert(!AiMmoRendezvous::ShouldScheduleTravel(State::Traveling, true, true, true, false));
    SitePoint a{0,1,0,0,0},b{0,1,4000,0,0},site{0,1,2000,0,0};
    assert(SharedSite(a,b,site,true,true));
    assert(!SharedSite(a,b,site,true,false));
    assert(!SharedSite(a,{1,1,4000,0,0},site,true,true));
    assert(!SharedSite(a,{0,2,4000,0,0},site,true,true));
    assert(!SharedSite(a,{0,1,8001,0,0},site,true,true));
    assert(!SharedSite(a,b,{0,1,std::numeric_limits<double>::quiet_NaN(),0,0},true,true));
    assert(SharedSite({0,3,0,0,0},{0,2,0,0,0},{0,2,0,0,0},true,true));
    std::string const id = "11111111-1111-4111-8111-111111111111";
    MeetingPermits permits;
    using Grant = MeetingPermits::GrantResult;
    MeetingPermit permit{id,70,80,30,700,800,2000};
    unsigned claims = 0;
    auto claim = [&]() { ++claims; return true; };
    assert(permits.Grant(permit,1000,claim) == Grant::Granted);
    assert(permits.Grant(permit,1100,claim) == Grant::Duplicate && claims == 1);
    assert(permits.Allows(70,700,id,30,1999,true));
    assert(!permits.Allows(70,701,id,30,1999,true));
    assert(!permits.Allows(70,700,id,31,1999,true));
    assert(!permits.Allows(70,700,id,30,2000,true));
    assert(permits.Allows(70,700,id,30,0,false)); // Terminal observation after expiry.
    auto changed = permit; changed.expires = 2500;
    assert(permits.Grant(changed,1100,claim) == Grant::Rejected && claims == 1);
    assert(permits.Grant(permit,2000,claim) == Grant::Rejected);
    changed.operation = "22222222-2222-4222-8222-222222222222";
    assert(permits.Grant(changed,1500,claim) == Grant::Rejected);
    assert(permits.Grant(changed,2000,[]() { return false; }) == Grant::Rejected);
    assert(permits.Allows(70,700,id,30,0,false)); // Failed durable claim preserves scope.
    assert(permits.Grant(changed,2000,claim) == Grant::Granted && claims == 2);
    assert(!permits.Allows(70,700,id,30,0,false)); // Old scope cannot return.
    assert(permits.Allows(70,700,changed.operation,30,2001,true));
    MeetingPermits restartedPermits;
    assert(restartedPermits.Grant(changed,2001,[]() { return false; }) == Grant::Rejected);
    assert(!restartedPermits.HasActor(70));
    AiMmoMaterialTrade::TradePermits trades;
    AiMmoMaterialTrade::TradePermit trade{"33333333-3333-4333-8333-333333333333",
        "44444444-4444-4444-8444-444444444444",id,"55555555-5555-4555-8555-555555555555",
        70,80,30,100,2589,5,20,2,100,700,800,1900};
    using TradeGrant=AiMmoMaterialTrade::TradePermits::GrantResult;
    unsigned tradeClaims=0;
    assert(trades.Grant(trade,1000,[&](){++tradeClaims;return true;})==TradeGrant::Granted);
    assert(trades.Grant(trade,1100,[&](){++tradeClaims;return true;})==TradeGrant::Duplicate&&tradeClaims==1);
    assert(trades.AllowsExecution(trade.commitment,700,800,100,2589,5,20,2,100,1899));
    assert(!trades.AllowsExecution(trade.commitment,701,800,100,2589,5,20,2,100,1899));
    assert(!trades.AllowsExecution(trade.commitment,700,800,100,2589,5,21,2,100,1899));
    assert(trades.ConsumeExecution(trade.commitment,700,800,100,2589,5,20,2,100,1899));
    assert(!trades.ConsumeExecution(trade.commitment,700,800,100,2589,5,20,2,100,1899));
    AiMmoMaterialTrade::TradePermits restartedTrades;
    assert(restartedTrades.Grant(trade,1000,[](){return false;})==TradeGrant::Rejected);
    for (unsigned invalid = 0; invalid < 5; ++invalid)
    {
        auto bad = permit;
        if (invalid == 0) bad.operation = "../../escape";
        if (invalid == 1) bad.second = bad.first;
        if (invalid == 2) bad.secondBody = bad.firstBody;
        if (invalid == 3) bad.expires = 301001;
        if (invalid == 4) bad.spawn = 0;
        assert(restartedPermits.Grant(bad,1000,claim) == Grant::Rejected && claims == 2);
    }
    Command command;
    Cancellation cancellation;
    assert(!cancellation.Matches(id, 30));
    assert(!cancellation.Record("invalid", 30, 100));
    assert(!cancellation.Record(id, 0, 100));
    assert(cancellation.Record(id, 30, 100));
    assert(cancellation.Matches(id, 30)); // Also fences a leg that never started.
    assert(cancellation.Record(id, 30, 200) && cancellation.checked == 100);
    assert(!cancellation.Record(id, 31, 200));
    assert(!cancellation.Record("22222222-2222-4222-8222-222222222222", 30, 200));
    assert(cancellation.Matches(id, 30)); // Duplicate cancellation never rearms.
    SoloPause solo;
    assert(!solo.Capture(123, false)); // Shared commitments may not yield.
    assert(!solo.Capture(0, true));
    assert(solo.Capture(123, true));
    assert(!solo.Capture(456, true));
    assert(solo.Finish(true, true, true) == 123);
    assert(solo.Finish(true, true, true) == 0); // No terminal replay.
    assert(solo.Capture(123, true));
    assert(solo.Finish(false, true, true) == 0); // Same-tick replacement wins.
    assert(solo.Capture(123, true));
    assert(solo.Finish(true, false, true) == 0); // Combat/group/human interruption.
    assert(solo.Capture(123, true));
    assert(solo.Finish(true, true, false) == 0); // Completed/abandoned quest.
    SoloPause restarted;
    assert(restarted.Finish(true, true, true) == 0);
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
    assert(!LoadReady(0, 100) && !LoadReady(100, 0));
    assert(LoadReady(1, 1) && LoadReady(200, 200));
    assert(!LoadReady(201, 100) && !LoadReady(100, 201));
    // A rare historical spike is intentionally absent from this robust gate:
    // safe current and p95 samples must not starve a bounded rendezvous.
    assert(LoadReady(120, 180));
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
    assert(wrap.Observe(uint32_t(0xfffffff0u + 300000u), 490, true) == Leg::State::Expired);
}

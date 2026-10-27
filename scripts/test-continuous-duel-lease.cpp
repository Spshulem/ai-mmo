#include "../runtime/native/AiMmoContinuousDuel.h"
#include <cassert>
using namespace AiMmoContinuousDuel;
Request request(uint32_t body, uint32_t peer, bool second = false)
{
    return {"00000000-0000-4000-8000-000000000001",
        second ? "00000000-0000-4000-8000-000000000003" : "00000000-0000-4000-8000-000000000002",
        second ? "00000000-0000-4000-8000-000000000002" : "00000000-0000-4000-8000-000000000003",
        "00000000-0000-4000-8000-000000000004", body, peer, 0, 1, 1,
        uint64_t(body + 10), uint64_t(peer + 10), 10000};
}
void start(Ledger& a, Ledger& b)
{
    assert(a.Admit(request(1, 2), 100, true)); assert(b.Admit(request(2, 1, true), 100, true));
    assert(CurrentPair(a,b,200,11,12,0,0,1,1));
    RequestedPair(a,b,200,1000); StartedPair(a,b,3200);
    assert(a.phase == "started" && b.phase == "started");
}
int main()
{
    assert(!BindBoot("invalid")); assert(!BootMatches(request(1,2).boot));
    assert(BindBoot(request(1,2).boot)); assert(BootMatches(request(1,2).boot));
    assert(BindBoot("00000000-0000-4000-8000-000000000005")); assert(!BootMatches(request(1,2).boot));
    std::string cohort;
    for (unsigned id = 1; id <= 100; ++id) cohort += (id == 1 ? "" : ",") + std::to_string(id);
    assert(Cohort(cohort.c_str()).size() == 100 && !Cohort(cohort.c_str()).count(101));
    for (auto const& text : {std::string("1,2"), cohort + ",100", cohort + ",101", cohort + ",", "0," + cohort,
        "4294967296," + cohort, "x," + cohort}) assert(Cohort(text.c_str()).empty());
    assert(Cohort(nullptr).empty());
    Ledger a,b;
    assert(!a.Admit(request(1,2),100,false));
    auto r = request(1,2); r.peer = 1; assert(!a.Admit(r,100,true));
    r = request(1,2); r.peerLease = r.lease; assert(!a.Admit(r,100,true));
    r = request(1,2); r.generation = 0; assert(!a.Admit(r,100,true));
    r = request(1,2); r.peerPhase = 2; assert(!a.Admit(r,100,true));
    r = request(1,2); r.expires = 120101; assert(!a.Admit(r,100,true));
    r = request(1,2); r.expires = 100; assert(!a.Admit(r,100,true));
    r = request(1,2); r.boot = "old"; assert(!a.Admit(r,100,true));
    start(a,b);
    assert(!CurrentPair(a,b,99,11,12,0,0,1,1));
    assert(!CurrentPair(a,b,10000,11,12,0,0,1,1));
    assert(!CurrentPair(a,b,4000,13,12,0,0,1,1));
    assert(!CurrentPair(a,b,4000,11,13,0,0,1,1));
    assert(!CurrentPair(a,b,4000,11,12,1,0,1,1));
    assert(!CurrentPair(a,b,4000,11,12,0,0,3,1));
    // A native WON receipt also covers surrender. It is not a fought duel win.
    EndPair(a,b,4000,1,1); assert(a.phase == "failed" && !a.damageFinish);
    assert(!a.Admit(request(1,2),4100,true)); // Terminal lease cannot replay.
    EndPair(a,b,4200,1,1); assert(a.endedAt == 4000);
    a = Ledger{}; b = Ledger{}; start(a,b);
    a.damageFinish = b.damageFinish = true; EndPair(a,b,4000,1,1);
    assert(a.phase == "completed" && b.phase == "completed" && a.reason == "native_duel_damage_win");
    for (int kind : {0,2}) {
        a = Ledger{}; b = Ledger{}; start(a,b); a.damageFinish = b.damageFinish = true;
        EndPair(a,b,4000,kind,1); assert(a.phase == "failed" && b.phase == "failed");
    }
    a = Ledger{}; b = Ledger{};
    assert(a.Admit(request(1,2),100,true)); assert(b.Admit(request(2,1,true),100,true));
    StartedPair(a,b,200); assert(a.phase == "admitted"); // No request evidence.
    RequestedPair(a,b,200,0); assert(a.phase == "admitted");
    RequestedPair(a,b,200,1000); a.Fail(300,"soul_plan_revoked");
    StartedPair(a,b,3200); EndPair(a,b,4000,1,1); assert(a.phase == "failed" && a.endedAt == 300);
    a = Ledger{}; b = Ledger{};
    assert(a.Admit(request(1,2),100,true)); assert(b.Admit(request(2,1,true),100,true));
    b.request.boot = "00000000-0000-4000-8000-000000000005";
    RequestedPair(a,b,200,1000); assert(a.phase == "admitted");
}

#include "../runtime/native/AiMmoQuestActivity.h"
#include <cassert>
#include <iostream>

int main()
{
    using namespace AiMmoQuestActivity;
    std::string first="00000000-0000-4000-8000-000000000001";
    std::string second="00000000-0000-4000-8000-000000000002";
    for(auto cause : {ObjectiveClearCause::SpawnUnavailable,ObjectiveClearCause::ObjectivePoiUnavailable,
        ObjectiveClearCause::RewardPoiUnavailable,ObjectiveClearCause::ObjectiveVisitNoProgress,
        ObjectiveClearCause::RewardVisitNoProgress,ObjectiveClearCause::QuestStatusEnded,ObjectiveClearCause::FullAiReset})
    {
        Lease lease;Request a{first,10,0,200},b{second,20,0,400};
        assert(lease.Admit(a,100,true,10,0,first));
        assert(!lease.RecordObjectiveClear(99,10,0,first,cause));
        assert(!lease.RecordObjectiveClear(200,10,0,first,cause));
        assert(!lease.RecordObjectiveClear(110,11,0,first,cause));
        assert(!lease.RecordObjectiveClear(110,10,1,first,cause));
        assert(!lease.RecordObjectiveClear(110,10,0,second,cause));
        assert(!lease.RecordObjectiveClear(110,10,0,first,static_cast<ObjectiveClearCause>(999)));
        assert(lease.RecordObjectiveClear(110,10,0,first,cause));
        assert(lease.Active(111,true,10,0,first)); // Diagnostics never alter authority.
        assert(std::string(lease.ObserveRetirementReason(a))=="none");
        assert(lease.ObserveObjectiveClearAt(a)==0);
        assert(lease.RecordObjectiveClear(112,10,0,first,ObjectiveClearCause::FullAiReset));
        assert(!lease.Active(113,true,0,0,"")); // Existing objective mismatch retires it.
        assert(std::string(lease.ObserveRetirementReason(a))==ObjectiveClearReason(cause));
        assert(lease.ObserveObjectiveClearAt(a)==110);
        Request changed=a;changed.expires=201;assert(lease.ObserveObjectiveClearAt(changed)==0);
        assert(!lease.RecordObjectiveClear(114,10,0,first,cause));
        assert(!lease.Admit(a,114,true,10,0,first));
        assert(lease.Admit(b,114,true,20,0,second));
        assert(!lease.RecordObjectiveClear(115,10,0,first,cause));
        assert(lease.Active(115,true,20,0,second));
        assert(lease.RetireExpired(400,20,0,second));
        assert(std::string(lease.ObserveRetirementReason(a))==ObjectiveClearReason(cause));
        assert(lease.ObserveObjectiveClearAt(a)==110);
    }
    for(bool schedulerAlreadyExpired : {false,true})
    {
        Lease lease;
        Request a{first,10,0,200}, b{second,20,0,400};
        assert(lease.Admit(a,100,true,10,0,first));
        assert(!lease.RetireExpired(199,10,0,first));
        assert(!lease.RetireExpired(200,11,0,first));
        assert(!lease.RetireExpired(200,10,1,first));
        assert(!lease.RetireExpired(200,10,0,second));
        if(schedulerAlreadyExpired) assert(!lease.Active(200,true,10,0,first));
        assert(lease.RetireExpired(200,10,0,first));
        assert(!lease.Admit(a,201,true,10,0,first));
        a.expires=500;
        assert(!lease.Admit(a,201,true,10,0,first));
        assert(lease.Admit(b,201,true,20,0,second));
        assert(!lease.RetireExpired(250,10,0,first));
        assert(lease.Active(250,true,20,0,second));
        assert(!lease.RetireExpired(399,20,0,second));
        assert(lease.RetireExpired(400,20,0,second));
    }
    std::cout << "Exact expired quest retirement and replay fencing PASS\n";
}

#include "AiMmoQuestActivity.h"
#include <cassert>
using namespace AiMmoQuestActivity;
int main()
{
    std::string id="11111111-1111-4111-8111-111111111111";
    auto r=Parse("activity "+id+" 21 5 20000");assert(r);
    auto solo=Parse("activity "+id+" 21 0 20000");assert(solo&&solo->group==0);
    assert(!Parse("activity "+id+" 0 5 20000"));
    assert(!Parse("activity "+id+" 21 5 20000 extra"));
    assert(Selected("42,43",42)&&Selected("42,43",43));
    for(auto config:{"42","42,42","0,42","42,43,44","042,43"}) assert(!Selected(config,42));
    assert(!Selected(nullptr,42)&&!Selected("42,43",44));
    assert(LoadLimit(nullptr)==325&&LoadLimit("")==325&&LoadLimit("199")==325);
    assert(LoadLimit("325")==325&&LoadLimit("500")==500&&LoadLimit("501")==325);
    assert(LoadReady(228,304,325));
    assert(!LoadReady(0,304,325)&&!LoadReady(228,0,325));
    assert(!LoadReady(326,304,325)&&!LoadReady(228,326,325));
    Lease soloLease;
    assert(soloLease.Admit(*solo,10000,true,21,0,id));
    assert(soloLease.Active(11000,true,21,0,id));
    auto bad=*solo;bad.quest++;
    assert(!soloLease.Revoke(bad));
    assert(soloLease.Active(11000,true,21,0,id));
    assert(soloLease.Revoke(*solo));
    assert(soloLease.Revoke(*solo));
    assert(std::string(soloLease.Observe(*solo))=="revoked");
    assert(!soloLease.Active(11000,true,21,0,id));
    assert(!soloLease.Admit(*solo,11000,true,21,0,id));
    Lease pending;
    assert(pending.Revoke(*solo));
    assert(!pending.Admit(*solo,11000,true,21,0,id));
    auto replacement=*solo;replacement.commitment="33333333-3333-4333-8333-333333333333";
    assert(pending.Admit(replacement,11000,true,21,0,replacement.commitment));
    assert(pending.Revoke(*solo));
    assert(pending.Active(12000,true,21,0,replacement.commitment));
    Lease lease;
    assert(std::string(lease.Observe(*r))=="unobserved");
    assert(std::string(lease.ObserveRetirementReason(*r))=="unknown");
    assert(!lease.Admit(*r,10000,false,21,5,id));
    assert(!lease.Admit(*r,10000,true,22,5,id));
    assert(!lease.Admit(*r,10000,true,21,6,id));
    assert(!lease.Admit(*r,20000,true,21,5,id));
    auto far=*r;far.expires=910001;assert(!lease.Admit(far,10000,true,21,5,id));
    assert(lease.Admit(*r,10000,true,21,5,id));
    assert(std::string(lease.Observe(*r))=="admitted");
    assert(std::string(lease.ObserveRetirementReason(*r))=="none");
    for(int field=0;field<5;++field) {
        auto other=*r;
        if(field==0) other.quest++;
        if(field==1) other.group++;
        if(field==2) other.expires++;
        if(field==3) other.acquire=true;
        if(field==4) other.commitment="22222222-2222-4222-8222-222222222222";
        assert(std::string(lease.Observe(other))=="unobserved");
        assert(std::string(lease.ObserveRetirementReason(other))=="unknown");
    }
    assert(lease.Active(11000,true,21,5,id));
    assert(lease.Admit(*r,11000,true,21,5,id));
    auto changed=*r;changed.expires++;assert(!lease.Admit(changed,11000,true,21,5,id));
    assert(!lease.Active(20000,true,21,5,id));
    assert(std::string(lease.Observe(*r))=="retired");
    assert(std::string(lease.ObserveRetirementReason(*r))=="lease_expired");
    assert(!lease.Admit(*r,11000,true,21,5,id));
    char const* expected[]={"clock_regressed","native_ineligible","quest_changed","group_changed","owner_changed"};
    for(int mode=0;mode<5;++mode){
        Lease fault;assert(fault.Admit(*r,10000,true,21,5,id));
        assert(!fault.Active(mode==0?9999:11000,mode!=1,mode==2?22:21,mode==3?6:5,mode==4?"":id));
        assert(std::string(fault.ObserveRetirementReason(*r))==expected[mode]);
        assert(!fault.Active(12000,true,21,5,id));
        assert(std::string(fault.ObserveRetirementReason(*r))==expected[mode]);
        assert(!fault.Admit(*r,12000,true,21,5,id));
    }
    Lease deadline;assert(deadline.Admit(*r,10000,true,21,5,id));
    assert(!deadline.RetireExpired(19999,21,5,id));
    assert(std::string(deadline.ObserveRetirementReason(*r))=="none");
    assert(deadline.RetireExpired(20000,21,5,id));
    assert(std::string(deadline.ObserveRetirementReason(*r))=="lease_expired");
    assert(deadline.Revoke(*r));
    assert(std::string(deadline.ObserveRetirementReason(*r))=="revoked");
}

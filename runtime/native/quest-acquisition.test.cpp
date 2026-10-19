#include "AiMmoQuestActivity.h"
#include <cassert>
using namespace AiMmoQuestActivity;
int main()
{
    Request r{"11111111-1111-4111-8111-111111111111",21,0,20000,true};
    Lease lease;
    assert(!lease.RecordObjectiveComplete(10000,21,0,r.commitment,true));
    assert(lease.ObserveObjectiveCompleteAt(r)==0);
    assert(!lease.ObserveAcquisition(r));
    assert(!lease.RecordAcquisition(10000,21,0,r.commitment,AcquisitionStage::ActionEntered));
    assert(lease.Admit(r,10000,true,21,0,r.commitment));
    auto initial=lease.ObserveAcquisition(r);assert(initial);
    assert(initial->stage==AcquisitionStage::Admitted&&initial->observed==10000&&initial->counts[0]==1);
    assert(initial->counts[1]==0&&lease.AllowsAcceptance());
    for(int field=0;field<5;++field){
        auto wrong=r;
        if(field==0)wrong.quest++;
        if(field==1)wrong.group++;
        if(field==2)wrong.expires++;
        if(field==3)wrong.acquire=false;
        if(field==4)wrong.commitment="22222222-2222-4222-8222-222222222222";
        assert(!lease.ObserveAcquisition(wrong));
    }
    for(auto stage:{AcquisitionStage::ActionEntered,AcquisitionStage::GiverUnavailable,
        AcquisitionStage::ApproachRequested,AcquisitionStage::InteractionReady,
        AcquisitionStage::AcceptCalled,AcquisitionStage::AcceptRejected})
        assert(lease.RecordAcquisition(11000,21,0,r.commitment,stage,7,8,1234));
    auto trace=lease.ObserveAcquisition(r);assert(trace&&trace->giver==7&&trace->entry==8&&trace->distanceMilli==1234);
    for(int i=0;i<7;++i)assert(trace->counts[i]==1);
    assert(trace->counts[7]==0&&lease.AllowsAcceptance());
    assert(std::string(lease.Observe(r))=="admitted");
    // Wrong ownership, time, stage or malformed diagnostic cannot mutate authority or trace.
    assert(!lease.RecordAcquisition(11000,22,0,r.commitment,AcquisitionStage::ActionEntered));
    assert(!lease.RecordAcquisition(11000,21,1,r.commitment,AcquisitionStage::ActionEntered));
    assert(!lease.RecordAcquisition(11000,21,0,"other",AcquisitionStage::ActionEntered));
    for(auto now:{9999,10999,20000,20001})assert(!lease.RecordAcquisition(now,21,0,r.commitment,AcquisitionStage::ActionEntered));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::Admitted));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,static_cast<AcquisitionStage>(99)));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered,0,8,1));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered,7,0,1));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered,0,0,1));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered,7,8,-2));
    assert(lease.ObserveAcquisition(r)->counts==trace->counts);
    assert(lease.Active(12000,true,21,0,r.commitment));
    assert(!lease.RecordObjectiveComplete(12000,21,0,r.commitment,false));
    assert(!lease.RecordObjectiveComplete(9999,21,0,r.commitment,true));
    assert(!lease.RecordObjectiveComplete(20000,21,0,r.commitment,true));
    assert(!lease.RecordObjectiveComplete(12000,22,0,r.commitment,true));
    assert(!lease.RecordObjectiveComplete(12000,21,1,r.commitment,true));
    assert(!lease.RecordObjectiveComplete(12000,21,0,"other",true));
    assert(lease.RecordObjectiveComplete(12000,21,0,r.commitment,true));
    assert(lease.RecordObjectiveComplete(12001,21,0,r.commitment,true));
    assert(lease.ObserveObjectiveCompleteAt(r)==12000);
    for(int field=0;field<5;++field){
        auto wrong=r;
        if(field==0)wrong.quest++;
        if(field==1)wrong.group++;
        if(field==2)wrong.expires++;
        if(field==3)wrong.acquire=false;
        if(field==4)wrong.commitment="22222222-2222-4222-8222-222222222222";
        assert(lease.ObserveObjectiveCompleteAt(wrong)==0);
    }
    assert(lease.RecordAcquisition(12001,21,0,r.commitment,AcquisitionStage::Accepted,7,8,2000));
    auto accepted=lease.ObserveAcquisition(r);assert(accepted->counts[7]==1);
    assert(lease.AllowsAcceptance()); // The diagnostic does not consume authority either.
    assert(!lease.RecordAcquisition(12002,21,0,r.commitment,AcquisitionStage::ActionEntered));
    lease.Accepted();assert(!lease.AllowsAcceptance());
    assert(!lease.Active(20000,true,21,0,r.commitment));
    assert(lease.ObserveAcquisition(r)->counts==accepted->counts);
    assert(!lease.Admit(r,12003,true,21,0,r.commitment));
    assert(lease.Revoke(r)&&std::string(lease.Observe(r))=="revoked");
    assert(lease.ObserveObjectiveCompleteAt(r)==12000);
    assert(!lease.RecordObjectiveComplete(12003,21,0,r.commitment,true));
    assert(lease.ObserveAcquisition(r)->counts==accepted->counts);
    assert(!lease.RecordAcquisition(12003,21,0,r.commitment,AcquisitionStage::AcceptCalled));
    Lease idle;assert(idle.Admit(r,10000,true,21,0,r.commitment));
    assert(idle.ObserveAcquisition(r)->stage==AcquisitionStage::Admitted);
    assert(idle.RetireExpired(20000,21,0,r.commitment));
    assert(idle.ObserveAcquisition(r)->counts[1]==0); // Distinguish never executed from a failed interaction.
    Lease held;r.acquire=false;assert(held.Admit(r,10000,true,21,0,r.commitment));
    assert(!held.ObserveAcquisition(r));
    assert(!held.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered));
    Lease saturated;r.acquire=true;assert(saturated.Admit(r,10000,true,21,0,r.commitment));
    for(int i=0;i<65540;++i)assert(saturated.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered));
    assert(saturated.ObserveAcquisition(r)->counts[1]==65535);
}

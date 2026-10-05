#include "../runtime/native/AiMmoDungeonEncounterMailbox.h"
#include <cassert>
#include <memory>
#include <thread>
#include <iostream>
#include <stdexcept>
using namespace AiMmoDungeonEncounterAuthority;
static std::string Id(unsigned n){auto t=std::to_string(n);return "11111111-1111-4111-8111-"+std::string(12-t.size(),'0')+t;}
static bool Selected(uint32_t body){return body>=101&&body<=200;}
static Request RequestFor(unsigned index){
    Request r;r.run=Id(1);r.dispatch=Id(2);r.boot=Id(3);r.body=101+index;r.dungeon=6;r.map=36;
    r.instance=44;r.group=55;r.phase=1;r.targetPhase=1;r.targetEntry=644;r.targetGuid=0xf130000284000064ULL;r.expires=110000;
    for(unsigned i=0;i<5;++i){r.roster[i]={101+i,i==0?2U:i==1?4U:8U,22+i,i,Id(10+i)};}return r;
}
static Snapshot SnapshotFor(Request const& r){
    Snapshot s;s.body=r.body;s.boot=r.boot;s.map=r.map;s.instance=r.instance;s.group=r.group;s.phase=r.phase;
    s.targetPhase=r.targetPhase;s.targetEntry=r.targetEntry;s.targetGuid=r.targetGuid;s.ready=true;
    for(unsigned i=0;i<5;++i){auto const& m=r.roster[i];s.roster[i]=m.body;if(m.body==r.body){
        s.role=m.role;s.nativeGeneration=m.nativeGeneration;s.actorGeneration=m.actorGeneration;}}return s;
}
struct Fixture{
    Gate gate{Selected};std::array<std::unique_ptr<Mailbox>,5> mail;
    std::set<std::string> durable;unsigned reservations=0;
    Fixture(){assert(gate.BindBoot(Id(3)));for(unsigned i=0;i<5;++i){mail[i]=std::make_unique<Mailbox>();Bind(i);}}
    void Bind(unsigned i){auto r=RequestFor(i);assert(mail[i]->BindActor({r.boot,22+i,i},[&](Request const& v){gate.Withdraw(v);}));}
    bool Submit(unsigned i){auto r=RequestFor(i);return mail[i]->Submit(r,10000,r.body,22+i,r.boot,Selected);}
    void Advance(unsigned i,uint64_t now=10000){auto r=RequestFor(i);mail[i]->Advance(SnapshotFor(r),now,gate,Selected,
        [&](Request const& exact,Member const& own){assert(Exact(exact,r));++reservations;return durable.insert(own.lease).second;});}
    bool Ack(unsigned i,bool consumed=true){return mail[i]->Acknowledge(RequestFor(i),22+i,consumed,[&](Request const& v){gate.Withdraw(v);});}
    void ConsumeAll(){for(unsigned i=0;i<5;++i){assert(Submit(i));Advance(i);assert(Ack(i));Advance(i);}}
};
int main(){
    for(bool cast:{false,true})for(unsigned fault=0;fault<9;++fault){
     Fixture f;f.ConsumeAll();auto r=RequestFor(0);auto& m=*f.mail[0];
     if(cast){assert(m.SubmitCast(r,Id(90),686,r.targetGuid,false,18000,10000));
      assert(m.BeginCast(r,SnapshotFor(r),10000,f.gate,true));
      if(fault!=2)assert(m.BeginCastImpact(r,Id(90),686,r.targetGuid,10000,f.gate));
     }else{assert(m.SubmitMelee(r,Id(90),12000,10000));
      if(fault!=2)assert(m.BeginMelee(r,SnapshotFor(r),10000,f.gate));}
     auto exact=r;auto id=Id(90);uint32_t spell=cast?686:0;uint64_t now=10000;
     if(fault==1)id=Id(91);
     if(fault==3)exact.targetGuid++;
     if(fault==4)spell=cast?687:686;
     if(fault==5){now=cast?18000:12000;for(unsigned i=0;i<5;++i)f.Advance(i,now);assert(f.gate.Allows(r,now));}
     if(fault==6)assert(f.mail[4]->Cancel(RequestFor(4),26,[&](Request const& v){f.gate.Withdraw(v);}));
     if(fault==7)assert(m.BindActor({r.boot,22,1},[&](Request const& v){f.gate.Withdraw(v);}));
     assert(m.RecordNativeDefeat(exact,id,spell,fault!=8,now,f.gate)==(fault==0));
     if(fault==0){auto receipt=m.ReadNativeDefeat();assert(receipt&&Exact(receipt->request,r)&&receipt->action==Id(90));
      assert(m.Read()->phase=="consumed"); // No invented terminal settlement.
      assert(!m.RecordNativeDefeat(r,Id(90),spell,true,10001,f.gate));
      assert(m.BindActor({r.boot,22,1},[&](Request const& v){f.gate.Withdraw(v);}));assert(!m.ReadNativeDefeat());}
    }
    {Fixture f;f.ConsumeAll();auto r=RequestFor(1);auto& m=*f.mail[1];
     assert(m.SubmitCast(r,Id(90),2050,101,true,18000,10000));assert(m.BeginCast(r,SnapshotFor(r),10000,f.gate,true));
     assert(m.BeginCastImpact(r,Id(90),2050,101,10000,f.gate));
     assert(!m.RecordNativeDefeat(r,Id(90),2050,true,10000,f.gate));}
    for(bool heal:{false,true}){
     Fixture f;f.ConsumeAll();unsigned i=heal?1:0;auto r=RequestFor(i);uint64_t recipient=heal?101:r.targetGuid;
     assert(!f.mail[i]->SubmitCast(r,Id(70),2050,recipient,heal,18001,10000));
     if(heal)assert(f.mail[i]->SubmitCast(r,Id(70),2050,recipient+1,true,18000,10000)); // another approved peer
     else assert(!f.mail[i]->SubmitCast(r,Id(70),2050,recipient+1,false,18000,10000));
     if(heal){f.mail[i]->BeginCast(r,SnapshotFor(r),10000,f.gate,false);f.mail[i]->FinishCast(Id(70));}
    }
    {Fixture f;f.ConsumeAll();auto r=RequestFor(1);auto& m=*f.mail[1];
     assert(!m.SubmitCast(r,Id(70),2050,999,true,18000,10000));
     assert(!m.SubmitCast(r,Id(70),2050,r.targetGuid,false,18000,10000));
     assert(m.SubmitCast(r,Id(70),2050,101,true,18000,10000));
     assert(!m.BeginCast(r,SnapshotFor(r),10000,f.gate,false));assert(m.ReadCast()->spent);
     assert(!m.BeginCast(r,SnapshotFor(r),10000,f.gate,true));
     assert(m.SubmitCast(r,Id(71),2050,101,true,18000,10000));
     assert(m.BeginCast(r,SnapshotFor(r),10000,f.gate,true));
     assert(!m.SubmitApproach(r,Id(72),12000,10000));
     assert(!m.CastEffectCurrent(r,2050,101,true,10000,f.gate));
     assert(!m.BeginCastImpact(r,Id(72),2050,101,10000,f.gate));
     assert(!m.BeginCastImpact(r,Id(71),2051,101,10000,f.gate));
     assert(!m.BeginCastImpact(r,Id(71),2050,102,10000,f.gate));
     assert(m.BeginCastImpact(r,Id(71),2050,101,10000,f.gate));
     assert(!m.BeginCastImpact(r,Id(71),2050,101,10000,f.gate));
     assert(m.CastEffectCurrent(r,0,101,true,10000,f.gate));
     assert(!m.CastEffectCurrent(r,2050,101,false,10000,f.gate));
     assert(f.mail[4]->Cancel(RequestFor(4),26,[&](Request const& v){f.gate.Withdraw(v);}));
     assert(!m.CastEffectCurrent(r,0,101,true,10000,f.gate));m.EndCastImpact(Id(71));m.FinishCast(Id(71));
     assert(!m.CastCurrent(r,Id(71),2050,101,10000,f.gate));}
    {Fixture f;f.ConsumeAll();auto r=RequestFor(0);auto& m=*f.mail[0];
     assert(!m.SubmitCast(r,Id(70),686,101,false,18000,10000));
     assert(m.SubmitCast(r,Id(70),686,r.targetGuid,false,18000,10000));
     assert(!m.SubmitMelee(r,Id(71),12000,10000));
     assert(m.BeginCast(r,SnapshotFor(r),10000,f.gate,true));
     auto result=std::make_shared<AiMmoSpellCompletion>();assert(m.AttachCastCompletion(Id(70),result));
     assert(!m.AttachCastCompletion(Id(70),result));assert(m.ReadCast()->completion->Read()==AiMmoSpellCompletion::State::Pending);
     assert(!m.CastCurrent(r,Id(70),686,r.targetGuid,18000,f.gate));
     assert(!m.SubmitCast(r,Id(71),686,r.targetGuid,false,20000,18000));
     result->Complete(false);assert(m.ReadCast()->completion->Read()==AiMmoSpellCompletion::State::Failed);
     m.FinishCast(Id(70));assert(!m.BeginCastImpact(r,Id(70),686,r.targetGuid,10000,f.gate));
     assert(!m.SubmitApproach(r,Id(70),12000,10000));}
    // Separate finite path ticket: all five consumed owners, current native
    // scope, no overlapping motor, no cross-kind replay or expiry replacement.
    {Fixture f;auto r=RequestFor(1);assert(!f.mail[1]->SubmitApproach(r,Id(60),12000,10000));
     f.ConsumeAll();assert(!f.mail[1]->SubmitApproach(r,Id(60),12001,10000));
     assert(f.mail[1]->SubmitApproach(r,Id(60),12000,10000));
     assert(!f.mail[1]->ApproachCurrent(r,10000,f.gate));
     assert(f.mail[1]->BeginApproach(r,SnapshotFor(r),10000,f.gate));
     assert(f.mail[1]->ApproachCurrent(r,10000,f.gate));
     assert(!f.mail[1]->BeginApproach(r,SnapshotFor(r),10000,f.gate));
     auto changed=r;changed.targetGuid++;assert(!f.mail[1]->ApproachCurrent(changed,10000,f.gate));
     assert(!f.mail[1]->ApproachCurrent(r,12000,f.gate));
     assert(!f.mail[1]->SubmitApproach(r,Id(61),14000,12000)); // old running spline must stop first
     f.mail[1]->FinishApproach();assert(!f.mail[1]->ApproachCurrent(r,10000,f.gate));
     assert(!f.mail[1]->SubmitApproach(r,Id(60),12000,10000));}
    {Fixture f;f.ConsumeAll();auto r=RequestFor(0);
     assert(f.mail[0]->SubmitApproach(r,Id(60),12000,10000));
     assert(!f.mail[0]->SubmitMelee(r,Id(61),12000,10000));
     assert(f.mail[0]->BeginApproach(r,SnapshotFor(r),10000,f.gate));
     assert(!f.mail[0]->MeleeImpact(r,10000,f.gate));
     assert(f.mail[4]->Cancel(RequestFor(4),26,[&](Request const& v){f.gate.Withdraw(v);}));
     assert(!f.mail[0]->ApproachCurrent(r,10000,f.gate));f.mail[0]->FinishApproach();
     assert(!f.mail[0]->SubmitMelee(r,Id(60),12000,10000));}
    for(unsigned fault=0;fault<4;++fault){Fixture f;f.ConsumeAll();auto r=RequestFor(0);
     assert(f.mail[0]->SubmitApproach(r,Id(60),12000,10000));auto s=SnapshotFor(r);
     switch(fault){case 0:s.nativeGeneration++;break;case 1:s.targetPhase++;break;
         case 2:s.roster[4]++;break;case 3:s.ready=false;break;}
     assert(!f.mail[0]->BeginApproach(r,s,10000,f.gate));assert(f.mail[0]->ReadApproach()->spent);
     assert(!f.mail[0]->BeginApproach(r,SnapshotFor(r),10000,f.gate));}
    // No native navigation is a failure, not a looping authorization request.
    {Fixture f;f.ConsumeAll();auto r=RequestFor(0);
     assert(f.mail[0]->SubmitApproach(r,Id(60),12000,10000));
     assert(f.mail[0]->BeginApproach(r,SnapshotFor(r),10000,f.gate));
     f.mail[0]->FailApproach(r,10001,[&](Request const& v){f.gate.Withdraw(v);});
     assert(f.mail[0]->Read()->phase=="failed");assert(f.mail[0]->Read()->reason=="native_encounter_path_unavailable");
     assert(!f.mail[0]->ReadApproach()->executing);assert(!f.gate.Allows(RequestFor(4),10001));}
    // A DB-current response alone never opens the impact gate. Each native
    // owner requires consumed ledger currency and one exact finite action.
    {Fixture f;auto r=RequestFor(0);assert(!f.mail[0]->SubmitMelee(r,Id(50),12000,10000));
     f.ConsumeAll();assert(!f.mail[1]->SubmitMelee(RequestFor(1),Id(50),12000,10000));
     assert(!f.mail[0]->SubmitMelee(r,Id(50),12001,10000));
     assert(f.mail[0]->SubmitMelee(r,Id(50),12000,10000));
     assert(!f.mail[0]->MeleeImpact(r,10000,f.gate));
     assert(f.mail[0]->BeginMelee(r,SnapshotFor(r),10000,f.gate));
     assert(f.mail[0]->MeleeImpact(r,10000,f.gate));
     assert(!f.mail[0]->BeginMelee(r,SnapshotFor(r),10000,f.gate));
     auto changed=r;changed.targetGuid++;assert(!f.mail[0]->MeleeImpact(changed,10000,f.gate));
     assert(!f.mail[0]->MeleeImpact(r,12000,f.gate));f.mail[0]->FinishMelee();
     assert(!f.mail[0]->MeleeImpact(r,10000,f.gate));assert(!f.mail[0]->SubmitMelee(r,Id(50),12000,10000));}
    {Fixture f;f.ConsumeAll();auto r=RequestFor(0);assert(f.mail[0]->SubmitMelee(r,Id(50),12000,10000));
     assert(f.mail[0]->BeginMelee(r,SnapshotFor(r),10000,f.gate));
     assert(f.mail[4]->Cancel(RequestFor(4),26,[&](Request const& v){f.gate.Withdraw(v);}));
     assert(!f.mail[0]->MeleeImpact(r,10000,f.gate));f.mail[0]->FinishMelee();}
    {Fixture f;f.ConsumeAll();auto r=RequestFor(0);assert(f.mail[0]->SubmitMelee(r,Id(50),12000,10000));
     auto s=SnapshotFor(r);s.nativeGeneration++;
     assert(!f.mail[0]->BeginMelee(r,s,10000,f.gate));assert(f.mail[0]->ReadMelee()->spent);
     assert(!f.mail[0]->BeginMelee(r,SnapshotFor(r),10000,f.gate));}
    // All five owners independently reserve before DB acknowledgment. Neither
    // enqueue nor admission nor a partial set can authorize the shared gate.
    {Fixture f;for(unsigned i=0;i<5;++i){assert(f.Submit(i));assert(!f.Ack(i));f.Advance(i);
        assert(f.mail[i]->Read()->phase=="native_reserved");assert(!f.gate.Allows(RequestFor(i),10000));}
     for(unsigned i=0;i<5;++i){assert(f.Ack(i));assert(!f.Ack(i));f.Advance(i);
        assert(f.mail[i]->Read()->phase=="consumed");if(i<4)assert(!f.gate.Allows(RequestFor(0),10000));}
     assert(f.gate.Allows(RequestFor(0),10000));assert(f.reservations==5);f.Advance(0);assert(f.reservations==5);
     assert(f.Submit(0));assert(f.reservations==5);assert(!f.gate.Allows(RequestFor(0),15001));}
    // Binding is independent of the wire and supports valid epoch zero.
    {Mailbox m;auto r=RequestFor(0);assert(!m.Submit(r,10000,r.body,22,r.boot,Selected));
     assert(!m.BindActor({r.boot,0,0},[](Request const&){}));assert(!m.BindActor({"bad",22,0},[](Request const&){}));
     assert(m.BindActor({r.boot,22,1},[](Request const&){}));assert(!m.BindActor({r.boot,22,0},[](Request const&){}));
     assert(!m.BindActor({r.boot,21,2},[](Request const&){}));assert(!m.Submit(r,10000,r.body,22,r.boot,Selected));}
    // A wrong owner, boot, generation, dispatch, target or lease cannot ack.
    for(unsigned fault=0;fault<7;++fault){Fixture f;assert(f.Submit(0));f.Advance(0);auto r=RequestFor(0);
        switch(fault){case 0:r.body++;break;case 1:r.boot=Id(40);break;case 2:r.dispatch=Id(41);break;
            case 3:r.targetGuid++;break;case 4:r.roster[0].lease=Id(42);break;case 5:r.roster[0].actorGeneration++;break;
            case 6:r.targetPhase=3;break;}
        assert(!f.mail[0]->Acknowledge(r,22,true,[&](Request const& v){f.gate.Withdraw(v);}));
        assert(f.mail[0]->Read()->phase=="native_reserved");assert(f.Ack(0));f.Advance(0);assert(f.reservations==1);
    }
    // Uncertain DB response cancels immediately, never retries a consumption.
    {Fixture f;assert(f.Submit(0));f.Advance(0);assert(!f.Ack(0,false));assert(!f.Ack(0));
     f.Advance(0);assert(f.mail[0]->Read()->phase=="cancelled");assert(!f.Submit(0));assert(f.reservations==1);}
    // A native replay failure/exception burns the mailbox identity. A new
    // process-style mailbox still encounters the same durable reserve marker.
    {Fixture f;assert(f.Submit(0));f.Advance(0);f.mail[0]=std::make_unique<Mailbox>();f.Bind(0);assert(f.Submit(0));
     f.Advance(0);assert(f.mail[0]->Read()->phase=="denied"||f.mail[0]->Read()->phase=="failed");assert(!f.Ack(0));}
    {Fixture f;assert(f.Submit(0));auto r=RequestFor(0);f.mail[0]->Advance(SnapshotFor(r),10000,f.gate,Selected,
        [](Request const&,Member const&)->bool{throw std::runtime_error("synthetic fsync failure");});
     assert(f.mail[0]->Read()->phase=="failed");assert(!f.Submit(0));}
    // Every owner snapshot refresh rechecks exact native state; all-five gate
    // withdraws immediately and no successful refresh restores the burned run.
    for(unsigned fault=0;fault<10;++fault){Fixture f;f.ConsumeAll();auto r=RequestFor(2);auto s=SnapshotFor(r);
        switch(fault){case 0:s.ready=false;break;case 1:s.nativeGeneration++;break;case 2:s.actorGeneration++;break;
            case 3:s.instance++;break;case 4:s.group++;break;case 5:s.phase++;break;case 6:s.targetPhase++;break;
            case 7:s.targetGuid++;break;case 8:s.role=2;break;case 9:s.roster[4]++;break;}
        f.mail[2]->Advance(s,10001,f.gate,Selected,[](Request const&,Member const&){return true;});
        assert(f.mail[2]->Read()->phase=="failed");assert(!f.gate.Allows(RequestFor(0),10001));f.Advance(2,10002);
        assert(!f.gate.Allows(RequestFor(0),10002));assert(f.reservations==5);
    }
    {Fixture f;f.ConsumeAll();assert(f.mail[3]->BindActor({Id(3),25,4},[&](Request const& r){f.gate.Withdraw(r);}));
     assert(!f.gate.Allows(RequestFor(0),10000));f.Advance(3);assert(f.mail[3]->Read()->phase=="cancelled");}
    {Fixture f;f.ConsumeAll();auto r=RequestFor(0);assert(f.mail[0]->Cancel(r,22,[&](Request const& v){f.gate.Withdraw(v);}));
     assert(!f.gate.Allows(RequestFor(0),10000));f.Advance(0);assert(f.mail[0]->Read()->phase=="cancelled");}
    {Fixture f;f.ConsumeAll();f.Advance(4,110000);assert(f.mail[4]->Read()->phase=="expired");assert(!f.gate.Allows(RequestFor(0),110000));}
    // Concurrent HTTP callbacks cannot acknowledge one owner twice.
    {Fixture f;assert(f.Submit(0));f.Advance(0);bool a=false,b=false;
     std::thread x([&]{a=f.Ack(0);}),y([&]{b=f.Ack(0);});x.join();y.join();assert(a!=b);f.Advance(0);assert(f.reservations==1);}
    std::cout<<"Owner-thread encounter reserve/DB acknowledgment, epoch fencing, replay and cancellation PASS; not combat\n";
}

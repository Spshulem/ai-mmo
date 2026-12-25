#include "../runtime/native/AiMmoDungeonEncounterAuthority.h"
#include <cassert>
#include <memory>
#include <stdexcept>
using namespace AiMmoDungeonEncounterAuthority;
static std::string Id(unsigned n)
{ auto text = std::to_string(n); return "11111111-1111-4111-8111-" + std::string(12-text.size(),'0') + text; }
static bool Selected(uint32_t body) { return body >= 101 && body <= 200; }
static Request RequestFor(unsigned index)
{
    Request r; r.run=Id(1); r.dispatch=Id(2); r.boot=Id(3); r.body=101+index;
    r.dungeon=6; r.map=36; r.instance=44; r.group=55; r.phase=1;
    r.targetPhase=1; r.targetEntry=644; r.targetGuid=0xf130000284000064ULL; r.expires=110000;
    for (unsigned i=0;i<5;++i) r.roster[i]={101+i,i==0?2U:i==1?4U:8U,22+i,7+i,Id(10+i)};
    return r;
}
static Snapshot SnapshotFor(Request const& r)
{
    Snapshot s; s.body=r.body; s.boot=r.boot; s.map=r.map; s.instance=r.instance; s.group=r.group;
    s.phase=r.phase; s.targetPhase=r.targetPhase; s.targetEntry=r.targetEntry; s.targetGuid=r.targetGuid; s.ready=true;
    for (unsigned i=0;i<5;++i) {
        auto const& m=r.roster[i]; s.roster[i]=m.body;
        if (m.body==r.body) { s.role=m.role; s.nativeGeneration=m.nativeGeneration; s.actorGeneration=m.actorGeneration; }
    }
    return s;
}
struct Fixture
{
    Gate gate{Selected};
    std::array<std::unique_ptr<Ledger>,5> owners;
    std::array<Request,5> requests;
    std::array<Snapshot,5> snapshots;
    std::set<std::string> durable;
    Fixture()
    {
        assert(gate.BindBoot(Id(3)));
        for (unsigned i=0;i<5;++i) {
            owners[i]=std::make_unique<Ledger>(gate); requests[i]=RequestFor(i); snapshots[i]=SnapshotFor(requests[i]);
        }
    }
    bool Consume(unsigned i, uint64_t now=10000)
    {
        return owners[i]->Consume(requests[i],snapshots[i],now,[&](Request const& r,Member const& m) {
            return durable.insert(r.boot+":"+r.run+":"+r.dispatch+":"+m.lease).second;
        });
    }
    void AdmitAll() { for(unsigned i=0;i<5;++i) assert(owners[i]->Admit(requests[i],snapshots[i],10000,Selected)); }
    void ConsumeAll() { for(unsigned i=0;i<5;++i) assert(Consume(i)); }
};
int main()
{
    // Five independently owning native ledgers, not a preparation or group row.
    { Fixture f; f.AdmitAll(); assert(!f.gate.Allows(f.requests[0],10000));
      assert(!f.owners[0]->Allows(f.requests[0],f.snapshots[0],10000));
      for(unsigned i=0;i<4;++i) { assert(f.Consume(i)); assert(!f.gate.Allows(f.requests[0],10000)); }
      assert(f.Consume(4)); assert(f.gate.Allows(f.requests[0],10000));
      assert(f.owners[0]->Allows(f.requests[0],f.snapshots[0],10000));
      auto unrelated=f.requests[0]; unrelated.targetGuid++;
      assert(!f.owners[0]->Allows(unrelated,f.snapshots[0],10000));
      assert(!f.Consume(4)); assert(f.durable.size()==5);
      assert(f.gate.Allows(f.requests[0],15000)); assert(!f.gate.Allows(f.requests[0],15001));
      for(unsigned i=0;i<5;++i) assert(f.owners[i]->Refresh(f.snapshots[i],15001));
      assert(f.gate.Allows(f.requests[0],15001));
      assert(!f.gate.Allows(f.requests[0],9999)); assert(!f.gate.Allows(f.requests[0],110000)); }
    // No broad content, renewed lifetime, duplicate owner/lease or outside cohort.
    for(unsigned fault=0;fault<20;++fault) {
        Fixture f; auto r=f.requests[0];
        switch(fault) {
        case 0:r.dungeon=7;break; case 1:r.map=35;break; case 2:r.instance=0;break;
        case 3:r.group=0;break; case 4:r.phase=0;break; case 5:r.targetEntry=0;break;
        case 6:r.targetGuid=0;break; case 7:r.expires=130001;break; case 8:r.expires=10000;break;
        case 9:r.roster[1].body=r.roster[0].body;break; case 10:r.roster[4].body=201;break;
        case 11:r.roster[1].lease=r.roster[0].lease;break; case 12:r.roster[0].nativeGeneration=0;break;
        case 13:r.roster[0].role=6;break; case 14:r.roster[1].role=2;break;
        case 15:r.run="preparation";break; case 16:r.dispatch="";break; case 17:r.boot="";break;
        case 18:r.targetPhase=0;break; case 19:r.targetPhase=2;break;
        }
        assert(!Valid(r,10000,Selected)); assert(!f.owners[0]->Admit(r,SnapshotFor(r),10000,Selected));
    }
    // Admission and every later native refresh revalidate actual own identity.
    for(unsigned fault=0;fault<14;++fault) {
        Fixture f; auto s=f.snapshots[2];
        switch(fault) {
        case 0:s.body++;break; case 1:s.role=2;break; case 2:s.map++;break; case 3:s.instance++;break;
        case 4:s.group++;break; case 5:s.phase++;break; case 6:s.targetEntry++;break;
        case 7:s.targetGuid++;break; case 8:s.nativeGeneration++;break; case 9:s.actorGeneration++;break;
        case 10:s.boot=Id(4);break; case 11:s.roster[4]++;break; case 12:s.ready=false;break;
        case 13:s.targetPhase=3;break;
        }
        assert(!f.owners[2]->Admit(f.requests[2],s,10000,Selected));
        f.AdmitAll(); f.ConsumeAll(); assert(f.gate.Allows(f.requests[0],10000));
        assert(!f.owners[2]->Refresh(s,10001)); assert(!f.gate.Allows(f.requests[0],10001));
        assert(!f.owners[0]->Allows(f.requests[0],f.snapshots[0],10001));
        assert(!f.owners[2]->Admit(f.requests[2],f.snapshots[2],10002,Selected));
    }
    // One owner's delayed/mismatched request cannot cancel a newer exact scope.
    { Fixture f; f.AdmitAll(); f.ConsumeAll(); auto old=f.requests[2]; old.targetGuid++;
      assert(!f.owners[2]->Revoke(old)); f.gate.Withdraw(old); assert(f.gate.Allows(f.requests[0],10000));
      assert(f.owners[2]->Revoke(f.requests[2])); assert(!f.gate.Allows(f.requests[0],10000));
      assert(!f.owners[2]->Revoke(f.requests[2])); }
    // Destruction withdraws the participant's actual authority, not its party.
    { Fixture f; f.AdmitAll(); f.ConsumeAll(); f.owners[3].reset(); assert(!f.gate.Allows(f.requests[0],10000)); }
    // Every shared field must match all five; no similar-group or target alias.
    for(unsigned fault=0;fault<11;++fault) {
        Fixture f; auto& r=f.requests[4];
        switch(fault) {
        case 0:r.run=Id(90);break; case 1:r.dispatch=Id(91);break; case 2:r.instance++;break;
        case 3:r.group++;break; case 4:r.phase=3;break; case 5:r.targetEntry++;break;
        case 6:r.targetGuid++;break; case 7:r.expires++;break; case 8:r.roster[0].actorGeneration++;break;
        case 9:r.roster[0].lease=Id(92);break;
        case 10:r.targetPhase=3;break;
        }
        f.snapshots[4]=SnapshotFor(r); f.AdmitAll(); f.ConsumeAll(); assert(!f.gate.Allows(f.requests[0],10000));
    }
    // Model/callback failure is not permission, retry, or a fabricated receipt.
    for(bool throwing:{false,true}) {
        Fixture f; f.AdmitAll();
        try { assert(!f.owners[0]->Consume(f.requests[0],f.snapshots[0],10000,
            [&](Request const&,Member const&)->bool { if(throwing) throw std::runtime_error("uncertain persistence"); return false; })); }
        catch(std::runtime_error const&) { assert(throwing); }
        assert(!f.Consume(0)); assert(!f.owners[0]->Admit(f.requests[0],f.snapshots[0],10001,Selected));
        assert(!f.gate.Allows(f.requests[0],10000));
    }
    // Restart requires a new boot. Durable dispatch markers also deny replay
    // if an integration mistakenly attempts to consume the original boot.
    { Fixture f; f.AdmitAll(); f.ConsumeAll(); assert(f.gate.BindBoot(Id(4)));
      assert(!f.gate.Allows(f.requests[0],10000)); assert(!f.owners[0]->Refresh(f.snapshots[0],10000));
      Gate fresh{Selected}; assert(fresh.BindBoot(Id(3))); Ledger restarted(fresh);
      assert(restarted.Admit(f.requests[0],f.snapshots[0],10000,Selected));
      assert(!restarted.Consume(f.requests[0],f.snapshots[0],10000,[&](Request const& r,Member const& m) {
          return f.durable.insert(r.boot+":"+r.run+":"+r.dispatch+":"+m.lease).second;
      })); }
    { Fixture f; f.AdmitAll(); f.ConsumeAll(); assert(!f.owners[0]->Refresh(f.snapshots[0],9999));
      assert(!f.gate.Allows(f.requests[0],10000)); }
    { Fixture f; f.AdmitAll(); f.ConsumeAll(); assert(!f.owners[0]->Refresh(f.snapshots[0],110000));
      assert(!f.gate.Allows(f.requests[0],109999)); }
}

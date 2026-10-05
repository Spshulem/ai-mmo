#include "../runtime/native/AiMmoDungeonProposal.h"
#include <cassert>
#include <memory>
#include <thread>
#include <vector>

using namespace AiMmoDungeonAuthority;
bool Selected(uint32_t body) { return body >= 10 && body <= 109; }
std::string Id(unsigned n) { auto s = std::to_string(n); return "00000000-0000-4000-8000-" + std::string(12-s.size(), '0') + s; }
Request Fixture()
{
    Request r; r.run=Id(1); r.dispatch=Id(2); r.boot=Id(3); r.body=10; r.dungeon=6; r.map=36; r.expires=301000;
    for (unsigned i=0;i<5;++i) r.roster[i]={10+i,i==0?2u:i==1?4u:8u,50+i,Id(10+i)};
    return r;
}
void PublishFive(Gate& gate, Request const& r, uint64_t now, bool queued)
{ for(auto const& m:r.roster){auto actor=r;actor.body=m.body;assert(gate.Publish(actor,now,queued));} }
struct Guid { uint32_t body; bool player=true; bool IsEmpty()const{return !body;} bool IsPlayer()const{return player;}uint32_t GetCounter()const{return body;} };
int main()
{
    std::array<uint32_t,5> bodies{{14,13,12,11,10}}; auto r=Fixture();
    Gate gate(Selected); assert(!gate.Publish(r,1000,false)); assert(gate.BindBoot(r.boot));
    std::array<std::unique_ptr<Ledger>,5> actors;
    for(unsigned i=0;i<5;++i){actors[i]=std::make_unique<Ledger>();assert(actors[i]->ObserveWith(gate));
        auto owner=r;owner.body=10+i;assert(actors[i]->Admit(owner,1000,10+i,50+i,r.boot,true,Selected));
        assert(actors[i]->ObserveWith(gate));
        Gate other(Selected);assert(!actors[i]->ObserveWith(other));
        assert(!gate.AllowsProposal(bodies,6,1000,r.boot));}
    assert(gate.Allows(r,1001));assert(!gate.Allows(r,6001));assert(!gate.Allows(r,999));
    for(unsigned i=0;i<5;++i){auto owner=r;owner.body=10+i;
        assert(actors[i]->Consume(owner,1001,10+i,50+i,r.boot,true,[](auto const&,auto const&){return true;}));
        assert(!gate.AllowsProposal(bodies,6,1001,r.boot));
        assert(actors[i]->RefreshNative(1002,50+i,r.boot,true,true));}
    assert(gate.AllowsProposal(bodies,6,1002,r.boot));assert(!gate.AllowsProposal(bodies,7,1002,r.boot));
    auto duplicate=bodies;duplicate[0]=13;assert(!gate.AllowsProposal(duplicate,6,1002,r.boot));
    assert(!gate.AllowsProposal(bodies,6,r.expires,r.boot));assert(!gate.AllowsProposal(bodies,6,1002,Id(99)));
    assert(actors[0]->RefreshNative(1003,50,r.boot,true));assert(gate.AllowsProposal(bodies,6,1003,r.boot));
    assert(actors[1]->Revoke(Id(11),51));assert(!gate.Allows(r,1004));
    assert(!actors[1]->RefreshNative(1005,51,r.boot,true,true));assert(!gate.Publish(r,1005,true));
    for(auto& actor:actors)actor.reset();
    // Known native-generation contradiction burns the original shared run.
    Gate changed(Selected);assert(changed.BindBoot(r.boot));PublishFive(changed,r,1000,true);
    auto contradiction=r;contradiction.roster[0].generation++;
    assert(!changed.Publish(contradiction,1001,true));assert(!changed.Allows(r,1001));assert(!changed.Publish(r,1002,true));
    // Teardown withdraws authority, including after one-shot consumption.
    Gate lifetime(Selected);assert(lifetime.BindBoot(r.boot));PublishFive(lifetime,r,1000,true);
    {Ledger owner;assert(owner.ObserveWith(lifetime));assert(owner.Admit(r,1000,10,50,r.boot,true,Selected));}
    assert(!lifetime.Allows(r,1001));
    Gate failed(Selected);assert(failed.BindBoot(r.boot));PublishFive(failed,r,1000,true);
    {Ledger owner;assert(owner.ObserveWith(failed));assert(owner.Admit(r,1000,10,50,r.boot,true,Selected));
        assert(!owner.Consume(r,1001,10,50,r.boot,true,[](auto const&,auto const&){return false;}));}
    assert(!failed.Allows(r,1001));
    Gate fresh(Selected);assert(fresh.BindBoot(r.boot));PublishFive(fresh,r,1000,true);
    assert(fresh.BindBoot(Id(99)));assert(!fresh.AllowsProposal(bodies,6,1001,r.boot));assert(!fresh.Publish(r,1001,true));
    // Concurrent owner refreshes and reads are serialized; revoke cannot revive.
    Gate concurrent(Selected);assert(concurrent.BindBoot(r.boot));PublishFive(concurrent,r,1000,true);
    std::vector<std::thread> threads;
    for(unsigned i=0;i<5;++i)threads.emplace_back([&,i]{auto owner=r;owner.body=10+i;
        for(unsigned j=0;j<100;++j)concurrent.Publish(owner,1001,true);});
    threads.emplace_back([&]{concurrent.Withdraw(r);});for(auto& thread:threads)thread.join();
    assert(!concurrent.Allows(r,1001));assert(!concurrent.Publish(r,1002,true));
    // Native proposal wrapper is cohort-only and default-off, not an expansion.
    std::string ids;for(unsigned i=10;i<=109;++i){if(i>10)ids+=",";ids+=std::to_string(i);}
    setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",ids.c_str(),1);
    std::array<Guid,5> guids{{{10},{11},{12},{13},{14}}};
    unsetenv("AI_MMO_SOUL_DUNGEON_ENABLED");assert(AllowProposal(guids,7));
    setenv("AI_MMO_SOUL_DUNGEON_ENABLED","1",1);assert(!AllowProposal(guids,6));
    assert(AiMmoContinuousDuel::BindBoot(r.boot));assert(NativeGate().BindBoot(r.boot));
    r.expires=AiMmoContinuousDuel::Now()+200000;PublishFive(NativeGate(),r,AiMmoContinuousDuel::Now(),true);
    assert(AllowProposal(guids,6));assert(!AllowProposal(guids,7));
    guids[4]={200};assert(!AllowProposal(guids,6));
    for(auto& guid:guids){guid={200};}assert(AllowProposal(guids,7));
}

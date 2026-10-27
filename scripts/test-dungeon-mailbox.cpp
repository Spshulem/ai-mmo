#include "../runtime/native/AiMmoDungeonMailbox.h"
#include <cassert>
#include <thread>
#include <atomic>

using namespace AiMmoDungeonAuthority;
std::string Id(unsigned n)
{
    auto s = std::to_string(n);
    return "00000000-0000-4000-8000-" + std::string(12-s.size(),'0') + s;
}
Request Fixture(unsigned n = 0)
{
    Request r; r.run=Id(100+n); r.dispatch=Id(200+n); r.boot=Id(3);
    r.body=10; r.dungeon=6; r.map=36; r.expires=2000;
    for (unsigned i=0;i<5;++i) r.roster[i]={10+i,i==0?2u:i==1?4u:8u,50+i,Id(1000+5*n+i)};
    return r;
}
std::string Encode(Request const& r)
{
    std::string out;
    for (auto const& m:r.roster) {
        if (!out.empty()) out+=';';
        out+=std::to_string(m.body)+":"+std::to_string(m.generation)+":"+std::to_string(m.role)+":"+m.lease;
    }
    return out;
}
int main()
{
    auto selected=[](uint32_t b){return b>=10&&b<=109;};
    auto r=Fixture(); auto text=Encode(r); std::array<Member,5> roster;
    assert(ParseRoster(text,roster)&&roster==r.roster);
    for (auto const& bad: {std::string(),text+";",text+"junk",text.substr(1),std::string(1025,'1')})
        assert(!ParseRoster(bad,roster));
    for (auto const& prefix: {"4294967296:50:2:","10:9007199254740992:2:","10:50:9:",
         "10:50:18446744073709551615:","0:50:2:","10:0:2:","-10:50:2:","10:50:3:"})
        assert(!ParseRoster(std::string(prefix)+text.substr(text.find(Id(1000))),roster));
    Mailbox mail;
    assert(!mail.Read()); assert(!mail.Command(Id(1000),50,false));
    assert(!mail.Submit(r,1000,11,50,r.boot,selected));
    assert(!mail.Submit(r,1000,10,51,r.boot,selected));
    assert(!mail.Submit(r,1000,10,50,Id(4),selected));
    assert(!mail.Submit(r,2000,10,50,r.boot,selected));
    auto outside=r; outside.roster[4].body=110;
    assert(!mail.Submit(outside,1000,10,50,r.boot,selected));
    assert(mail.Submit(r,1000,10,50,r.boot,selected));
    assert(mail.Submit(r,1001,10,50,r.boot,selected));
    assert(!mail.Submit(Fixture(1),1000,10,50,r.boot,selected));
    assert(!mail.Command(Id(1001),50,false)); assert(!mail.Command(Id(1000),51,false));
    assert(mail.Command(Id(1000),50,false));
    assert(mail.Read()->dispatch);
    // Native owner work may publish after a cancellation arrived. The stale
    // receipt cannot drop that command or allow a second dispatch command.
    std::thread cancel([&]{assert(mail.Command(Id(1000),50,true));}); cancel.join();
    assert(mail.Update(r,1002,"admitted","native_ready"));
    assert(mail.Read()->cancel); assert(!mail.Command(Id(1000),50,false));
    assert(!mail.Submit(r,1002,10,50,r.boot,selected));
    assert(mail.Update(r,1003,"cancelled","native_cancelled"));
    assert(!mail.Update(r,1004,"queued","stale"));
    assert(!mail.Command(Id(1000),50,true));
    assert(!mail.Submit(r,1004,10,50,r.boot,selected));
    auto next=Fixture(1);
    assert(mail.Submit(next,1004,10,50,r.boot,selected));
    assert(!mail.Update(r,1005,"failed","old_owner"));
    auto copy=mail.Read(); copy->cancel=true;
    assert(!mail.Read()->cancel); // Readers receive values, not writable state.
    for (unsigned i=1;i<128;++i) {
        auto exact=Fixture(i);
        if (i>1) assert(mail.Submit(exact,1004,10,50,r.boot,selected));
        assert(mail.Update(exact,1005,"preparation_ended","finite_scope"));
    }
    assert(!mail.Submit(Fixture(128),1004,10,50,r.boot,selected));
    // A command waits on the same mutex as the native pulse. Its gate
    // withdrawal is part of the acknowledged cancellation, never a later
    // read/withdraw race that can target or resurrect another request.
    Mailbox serialized;
    assert(serialized.Submit(r,1000,10,50,r.boot,selected));
    std::atomic<bool> entered{false}, release{false}, withdrawn{false};
    std::thread owner([&]{serialized.Process([&](Mailbox::View& v){
        entered=true; while(!release.load()) std::this_thread::yield();
        v.phase="admitted"; v.reason="owner_published";
    });});
    while(!entered.load()) std::this_thread::yield();
    std::thread canceller([&]{assert(serialized.Command(Id(1000),50,true,[&](Request const& exact){
        assert(exact==r); withdrawn=true;
    }));});
    release=true; owner.join(); canceller.join();
    assert(withdrawn&&serialized.Read()->cancel);
}

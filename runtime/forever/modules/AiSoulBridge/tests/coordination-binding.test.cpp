// Port of runtime/native/coordination-binding.test.cpp against AiSoulCoordinationCore.h (Forever).
// Build: c++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge runtime/forever/modules/AiSoulBridge/tests/coordination-binding.test.cpp -o /tmp/coordination-binding-test
#include "AiSoulCoordinationCore.h"
#include <cassert>
using namespace AiSoul::CoordinationBinding;
Request request(uint32_t body=1,uint64_t generation=2)
{
    return {"00000000-0000-4000-8000-000000000001","00000000-0000-4000-8000-000000000002",
        "do attack my target","original-native-scope",body,9,generation,8,42,1000,46000};
}
int main()
{
    auto r=request();
    assert(Valid(r,1100));
    for(int fault=0;fault<14;fault++){
        auto x=r;
        if(fault==0)x.decision="invalid";
        if(fault==1)x.boot="invalid";
        if(fault==2)x.command="do anything";
        if(fault==3)x.snapshot="";
        if(fault==4)x.snapshot=std::string(1001,'x');
        if(fault==5)x.body=0;
        if(fault==6)x.peer=x.body;
        if(fault==7)x.generation=0;
        if(fault==8)x.peerGeneration=0;
        if(fault==9)x.target=0;
        if(fault==10)x.observed=1101;
        if(fault==11)x.observed=0;
        if(fault==12)x.expires=1100;
        if(fault==13)x.expires=46101;
        assert(!Valid(x,1100));
    }
    auto stale=r;stale.observed=1;stale.expires=70000;assert(!Valid(stale,60001));
    ReplayLedger history;assert(history.Consume(r,1100));assert(!history.Consume(r,1100));
    auto replacement=r;replacement.generation++;assert(history.Consume(replacement,1100));
    assert(!history.Consume(r,1100));assert(!history.Consume(replacement,1100));
    ReplayLedger bounded;
    for(uint32_t i=10;i<110;i++)assert(bounded.Consume(request(i),1100));
    assert(!bounded.Consume(request(110),1100));
    {Dispatch denied(r,1100,false);assert(!denied.Admitted()&&!current);}
    {Dispatch d(r,1100,true);assert(d.Admitted()&&!d.Succeeded());
        assert(!Current(r.body+1,r.generation,r.command));
        assert(!Current(r.body,r.generation,"do follow"));
        auto* b=Current(r.body,r.generation,r.command);assert(b);
        Dispatch nested(request(2),1100,true);assert(!nested.Admitted());
        assert(Attempt(*b,1101,true));assert(!Attempt(*b,1102,true));
        Returned(*b,true);assert(d.Succeeded());Returned(*b,false);assert(d.Succeeded());
    }
    assert(!current);
    {Dispatch replayed(r,1100,true);assert(!replayed.Admitted());}
    {auto q=request(3);Dispatch d(q,1100,true);auto* b=Current(3,2,q.command);assert(b);
        assert(!Attempt(*b,1101,false));Returned(*b,true);assert(!d.Succeeded());assert(!Attempt(*b,1102,true));}
    {auto q=request(4);Dispatch d(q,1100,true);auto* b=Current(4,2,q.command);assert(b);
        assert(!Attempt(*b,q.expires,true));assert(!d.Succeeded());}
    // A throw or permission rejection before the action cannot leave authority
    // behind or turn a completed transport call into native action success.
    try{auto q=request(5);Dispatch d(q,1100,true);assert(d.Admitted());throw 1;}catch(int){}
    assert(!current);
    {auto q=request(5);Dispatch d(q,1100,true);assert(!d.Admitted());}
    {auto q=request(6);Dispatch d(q,1100,true);auto* b=Current(6,3,q.command);assert(b);
        assert(!Attempt(*b,1101,true));Returned(*b,true);assert(!d.Succeeded());}
}
